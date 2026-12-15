// /api/reconcile/*: one bank ledger against one statement file, through the workflow in graph.ts. Reads Tally only: a voucher the person
// approves is posted by the browser through /api/entries like any other, and reported here afterwards for the audit trail.
import { createHash } from 'node:crypto';
import { statementOf } from '../bank/routes.ts';
import { suggest } from '../bank/suggest.ts';
import type { Edition } from '../entries.ts';
import type { Mine, NewTrail, TrailDecision } from '../knowledge/db.ts';
import { learned, trustOf } from '../knowledge/learn.ts';
import type { SharedPayee } from '../knowledge/shared.ts';
import { localToday, Refused } from '../posting.ts';
import type { TallyClient } from '../tally/client.ts';
import { reconcileGraph, type Applied, type Decided, type Item, type Proposal } from './graph.ts';
import { bookOf, NEAR, WIDE } from './match.ts';

type Deps = { client: TallyClient; edition: () => Edition; knowledge: Mine; shared: () => { payees: SharedPayee[] } };

const shift = (date: string, n: number) => {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6) + n));
  return d.toISOString().slice(0, 10).replaceAll('-', '');
};
const ACTIONS = new Set(['clear', 'post', 'correct', 'remove', 'pending']);
/** A proposal sent back by the browser: only its shape is taken here; the person's choice is checked again when it is posted. */
function proposalOf(p: any): Proposal | null {
  if (!p || !ACTIONS.has(p.action)) return null;
  if (p.action === 'post') {
    if (!['Receipt', 'Payment', 'Contra'].includes(p.type) || typeof p.counterGuid !== 'string') return null;
    const bills = Array.isArray(p.bills) ? p.bills.slice(0, 20).filter((b: any) => typeof b?.name === 'string' && Number.isInteger(b?.paise)).map((b: any) => ({ name: String(b.name).slice(0, 100), paise: b.paise })) : [];
    return { action: 'post', type: p.type, counterGuid: p.counterGuid.slice(0, 100), bills };
  }
  if (typeof p.guid !== 'string') return null;
  if (p.action === 'correct') return Number.isInteger(p.paise) && p.paise > 0 ? { action: 'correct', guid: p.guid, paise: p.paise } : null;
  return { action: p.action, guid: p.guid.slice(0, 100) } as Proposal;
}
const idOk = (id: unknown): id is string => typeof id === 'string' && /^(row:\d{1,6}|tally:[\w-]{1,100})$/.test(id);

export function reconcileRoutes(d: Deps) {
  const graph = reconcileGraph((runId, s) => {
    const trail: NewTrail[] = [];
    for (const it of s.items) trail.push({ item: it.id, category: it.category, method: it.method, confidence: it.confidence ?? '', proposal: it.proposal, evidence: it.evidence, decision: 'suggested' });
    const was = new Map(s.items.map((it) => [it.id, it]));
    for (const c of s.decisions) {
      const before = was.get(c.id);
      const decision: TrailDecision = c.choice === 'reject' ? 'rejected' : c.choice === 'leave' ? 'pending'
        : JSON.stringify(c.proposal) === JSON.stringify(before?.proposal) ? 'accepted' : 'changed';
      trail.push({ item: c.id, category: before?.category ?? '', proposal: c.proposal, decision });
    }
    for (const r of s.results) trail.push({ item: r.id, category: '', decision: r.outcome, detail: r.detail.slice(0, 300) });
    if (trail.length) d.knowledge.reconTrail(runId, trail);
  });

  async function start(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const { rows, read } = statementOf(body);
    if (!read.lines.length) throw new Refused('No lines were read from the statement. Check the columns.');
    if (read.problems.length) throw new Refused('Some rows of the statement could not be read. Fix the columns in Bank import first, then reconcile.');
    if (read.balance?.brokenAt != null) throw new Refused('The statement\'s balance does not add up. Check the columns first, then reconcile.');
    const ledgers = await d.client.ledgers(guid);
    const bank = ledgers.find((l) => l.guid === body?.bankGuid && l.kind === 'bank');
    if (!bank) throw new Refused('Choose the bank ledger this statement belongs to.');
    const company = await d.client.company(guid);
    const today = localToday();
    const lines = read.lines;
    const period = { from: read.period?.from ?? lines[0].date, to: read.period?.to ?? lines[lines.length - 1].date };
    if (period.to > today) throw new Refused('The statement ends after today. Check the dates.');

    // What this ledger's earlier runs left pending is looked at again: a cheque issued last month may clear on this statement.
    const runs = d.knowledge.reconRuns(guid, bank.guid);
    const carried = new Set<string>();
    for (const r of runs.filter((x) => x.periodTo < period.from && x.closed)) {
      const last = new Map<string, string>();
      for (const t of d.knowledge.reconTrailOf(r.id)) if (t.item.startsWith('tally:')) last.set(t.item.slice(6), t.decision);
      for (const [g, decision] of last) if (decision === 'pending') carried.add(g);
    }
    const from = shift(period.from, carried.size ? -92 : -WIDE);
    const vouchers = await d.client.vouchers(guid, from < company.booksFrom ? company.booksFrom : from, shift(period.to, NEAR) > today ? today : shift(period.to, NEAR));
    // An entry Tally shows reconciled before this statement began (its Bank Date, R31) cannot be on it.
    const book = bookOf(vouchers, bank.name).filter((b) => (b.date >= shift(period.from, -WIDE) || carried.has(b.guid)) && !(b.bankDate && b.bankDate < period.from));

    const decisions = d.knowledge.decisions(guid);
    const shared = new Map(d.shared().payees.map((p) => [`${p.direction}|${p.key}`, p]));
    const suggested = suggest(lines, { company, ledgers, bank, edition: d.edition(), today, rules: d.knowledge.rules(guid), vouchers, learned: learned(decisions, Date.now()), trust: trustOf(decisions), shared });
    const [receivable, payable] = [await d.client.openBills(guid, 'Receipt', period.to, today), await d.client.openBills(guid, 'Payment', period.to, today)];

    // Tally's bank balance on the statement's last day: today's, less what moved after it. Never a period with a ledger list (R23).
    const after = period.to < today ? bookOf(await d.client.vouchers(guid, shift(period.to, 1), today), bank.name) : [];
    const tallyClosing = bank.balance == null ? null : bank.balance + after.reduce((s, b) => s + (b.direction === 'in' ? b.paise : -b.paise), 0);

    const fingerprint = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    const run = d.knowledge.reconRun(guid, bank.guid, fingerprint, period);
    d.knowledge.book(guid, company.name);
    const items = await graph.start(String(run.id), {
      lines, ledgers, bank, book: book.filter((b) => b.date >= shift(period.from, -WIDE) && b.date <= shift(period.to, NEAR) || carried.has(b.guid)),
      suggested, receivable, payable, periodTo: period.to,
    });
    // An entry from before this statement shows only when it was carried as pending, or it matched a line here.
    const shown = items.filter((it) => !(it.group === 'tally' && it.guid && !carried.has(it.guid) && book.find((b) => b.guid === it.guid)!.date < period.from));

    // What the person decided on this file before, for each item still the same: shown again, so the work goes on where it stopped.
    const before = new Map<string, { decision: TrailDecision; proposal: unknown }>();
    for (const t of d.knowledge.reconTrailOf(run.id)) if (t.decision !== 'suggested') before.set(t.item, { decision: t.decision, proposal: t.proposal });
    return {
      runId: run.id, closed: run.closed, period, carried: [...carried],
      items: shown.map((it) => ({ ...it, before: before.get(it.id) ?? null })),
      entries: Object.fromEntries(book.map((b) => [b.guid, { type: b.type, number: b.number, date: b.date, paise: b.paise, direction: b.direction, others: b.others, narration: b.narration.slice(0, 200), masterId: b.masterId, bankDate: b.bankDate }])),
      // Tally's balance is a debit (negative) when money is in the bank; the statement's is positive then.
      balances: { tallyClosing, bank: read.balance?.closing ?? lines[lines.length - 1].balance },
      lines: lines.map((l) => ({ row: l.row, paise: l.paise, direction: l.direction })),
    };
  }

  function runOf(body: any) {
    const runId = Number(body?.runId);
    const run = Number.isInteger(runId) ? d.knowledge.reconRuns(String(body?.companyGuid ?? ''), String(body?.bankGuid ?? '')).find((r) => r.id === runId) : null;
    if (!run) throw new Refused('This reconciliation was not found. Choose the statement again.');
    return run;
  }

  async function review(body: any) {
    const run = runOf(body);
    if (!Array.isArray(body?.decisions) || body.decisions.length > 20_000) throw new Refused('Nothing was decided.');
    const decisions: Decided[] = body.decisions.filter((x: any) => idOk(x?.id) && ['accept', 'reject', 'leave'].includes(x?.choice))
      .map((x: any) => ({ id: x.id, choice: x.choice, proposal: x.choice === 'accept' ? proposalOf(x.proposal) : null }));
    try { await graph.review(String(run.id), run.id, decisions); } catch (e) { throw new Refused((e as Error).message); }
    return { reviewed: decisions.length };
  }

  async function close(body: any) {
    const run = runOf(body);
    if (!Array.isArray(body?.results) || body.results.length > 20_000) throw new Refused('Nothing to close with.');
    const results: Applied[] = body.results.filter((x: any) => idOk(x?.id) && ['posted', 'failed', 'cleared', 'pending'].includes(x?.outcome))
      .map((x: any) => ({ id: x.id, outcome: x.outcome, detail: typeof x.detail === 'string' ? x.detail : '' }));
    try { await graph.close(String(run.id), run.id, results); } catch (e) { throw new Refused((e as Error).message); }
    d.knowledge.reconClose(run.id);
    d.knowledge.backupIfDue();
    return { closed: true };
  }

  /** The audit trail of one run, for the person and the auditor. */
  function trail(url: URL) {
    const run = runOf({ runId: url.searchParams.get('run'), companyGuid: url.searchParams.get('company'), bankGuid: url.searchParams.get('bank') });
    return { run, trail: d.knowledge.reconTrailOf(run.id) };
  }

  return async (method: string, what: string | undefined, url: URL, body: any): Promise<unknown> => {
    if (method === 'POST' && what === 'start') return start(body);
    if (method === 'POST' && what === 'review') return review(body);
    if (method === 'POST' && what === 'close') return close(body);
    if (method === 'GET' && what === 'trail') return trail(url);
    return undefined;
  };
}

export type { Item };
