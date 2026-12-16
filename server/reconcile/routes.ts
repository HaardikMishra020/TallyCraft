// /api/reconcile/*: one bank ledger against one statement file, through the workflow in graph.ts. Reads Tally only: a voucher the person
// approves is posted by the browser through /api/entries like any other, and reported here afterwards for the audit trail.
import { queryOf } from '../assistant/meaning.ts';
import { createHash } from 'node:crypto';
import { statementOf } from '../bank/routes.ts';
import { suggest } from '../bank/suggest.ts';
import type { Edition } from '../entries.ts';
import { AiProblem, type Reader } from '../assistant/reader.ts';
import type { Closeness, Mine } from '../knowledge/db.ts';
import { learned, trustOf } from '../knowledge/learn.ts';
import type { SharedPayee } from '../knowledge/shared.ts';
import { localToday, Refused } from '../posting.ts';
import type { Ledger, TallyClient } from '../tally/client.ts';
import { reconcileGraph, type Applied, type Decided, type Item, type Loaded, type Proposal } from './graph.ts';
import { bookOf, NEAR, WIDE, type Book } from './match.ts';
import { lowered, recordOf, savedChoices, summaryOf, trailFor } from './trail.ts';
import { askAgent, itemFrom, jobFor, MAX_ITEMS } from './agent.ts';
import { check } from './graph.ts';
import { Live, recorder, watchOk } from './steps.ts';
import { categorySteps } from './categories/summary.ts';

export type Deps = {
  client: TallyClient; edition: () => Edition; knowledge: Mine; shared: () => { payees: SharedPayee[] };
  /** The AI provider the person chose, with its key, or a refusal; as for the bank import's Ask. */
  ai: (provider: unknown) => Promise<{ reader: Reader; key: string; id: string; name: string }>;
  /** Finding ledgers by meaning (assistant/meaning.ts): makes the vectors again when needed, and scores texts. Null when it is off. */
  refreshMeaning?: (companyGuid: string, ledgers: Ledger[]) => void;
  meantFor?: (companyGuid: string, texts: string[]) => Promise<Map<string, Closeness[]> | null>;
};

/** The longest wait after a provider's limit that the page waits out by itself before asking about the rest. */
export const MAX_WAIT = 60;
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

/**
 * Reads a statement and what Tally holds near it, for one bank ledger: the work a reconciliation is given (graph.ts `Loaded`). Reads only: Tally,
 * and the person's own knowledge (rules, decisions, earlier runs). Shared with the Playground (server/playground/), which runs its own workflows
 * on exactly the same work, so the two can be compared.
 */
export async function loadStatement(d: Deps, body: any, rec: Pick<ReturnType<typeof recorder>, 'add'>) {
  const t0 = Date.now();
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
  rec.add({ kind: 'workflow', step: 'Read Tally', count: book.length, ms: Date.now() - t0,
    outcome: `${book.length} entr${book.length === 1 ? 'y' : 'ies'} of ${bank.name} near the statement's ${lines.length} line${lines.length === 1 ? '' : 's'}${carried.size ? `, and ${carried.size} left pending before` : ''}` });

  // The person's own record: a way of finding they often changed is no longer called likely.
  const record = recordOf(runs.filter((r) => r.closed).map((r) => d.knowledge.reconTrailOf(r.id)));
  const decisions = d.knowledge.decisions(guid);
  const shared = new Map(d.shared().payees.map((p) => [`${p.direction}|${p.key}`, p]));
  let t = Date.now();
  const suggested = suggest(lines, { company, ledgers, bank, edition: d.edition(), today, rules: d.knowledge.rules(guid), vouchers, learned: learned(decisions, Date.now()), trust: trustOf(decisions), shared });
  const placed = suggested.filter((x) => x.counterGuid).length;
  rec.add({ kind: 'workflow', step: 'Placed lines', count: placed, ms: Date.now() - t, outcome: `${placed} of ${lines.length} placed by names, rules and what it learned` });
  t = Date.now();
  const [receivable, payable] = [await d.client.openBills(guid, 'Receipt', period.to, today), await d.client.openBills(guid, 'Payment', period.to, today)];
  rec.add({ kind: 'workflow', step: 'Read open bills', count: receivable.length + payable.length, ms: Date.now() - t, outcome: `${receivable.length} to receive, ${payable.length} to pay` });
  t = Date.now();
  // Lines nothing placed are looked up by meaning on this server (assistant/meaning.ts): only by the app, never sent to an AI or kept.
  d.refreshMeaning?.(guid, ledgers);
  const unplaced = suggested.filter((s) => !s.counterGuid && s.state !== 'date').map((s) => ({ row: s.row, text: queryOf(s.key, s.narration) })).filter((x) => x.text);
  const scores = await d.meantFor?.(guid, unplaced.map((x) => x.text));
  const meant = scores ? new Map(unplaced.flatMap((x) => (scores.get(x.text) ? [[x.row, scores.get(x.text)!] as const] : []))) : undefined;
  if (scores) rec.add({ kind: 'workflow', step: 'Looked up by meaning', count: meant!.size, ms: Date.now() - t, outcome: `${unplaced.length} line${unplaced.length === 1 ? '' : 's'} looked up on this server` });

  // Tally's bank balance on the statement's last day: today's, less what moved after it. Never a period with a ledger list (R23).
  const after = period.to < today ? bookOf(await d.client.vouchers(guid, shift(period.to, 1), today), bank.name) : [];
  const tallyClosing = bank.balance == null ? null : bank.balance + after.reduce((s, b) => s + (b.direction === 'in' ? b.paise : -b.paise), 0);

  const loaded: Loaded = {
    lines, ledgers, bank, book: book.filter((b) => b.date >= shift(period.from, -WIDE) && b.date <= shift(period.to, NEAR) || carried.has(b.guid)),
    suggested, receivable, payable, periodTo: period.to, lowered: lowered(record), meant,
  };
  return { guid, rows, read, lines, ledgers, bank, company, period, carried, book, loaded, tallyClosing };
}

/** An entry from before the statement shows only when it was carried as pending, or it matched a line here. */
export const shownOf = (items: Item[], book: Book[], carried: Set<string>, periodFrom: string) =>
  items.filter((it) => !(it.group === 'tally' && it.guid && !carried.has(it.guid) && book.find((b) => b.guid === it.guid)!.date < periodFrom));

export function reconcileRoutes(d: Deps) {
  // Only what is new is added, so a review after a save, or the same file reviewed again, does not repeat a step (trail.ts).
  const write = (runId: number, s: { items: Item[]; decisions: Decided[]; results: Applied[] }) => {
    const trail = trailFor(d.knowledge.reconTrailOf(runId), s);
    if (trail.length) d.knowledge.reconTrail(runId, trail);
  };
  const graph = reconcileGraph(write);
  /** What is happening now, for the screen to follow (steps.ts). In memory only; what is kept goes with the run. */
  const live = new Live();
  const recorderFor = (body: any) => recorder(live, watchOk(body?.watch) ? body.watch : null);

  async function start(body: any) {
    const rec = recorderFor(body);
    const { guid, rows, read, lines, ledgers, bank, company, period, carried, book, loaded, tallyClosing } = await loadStatement(d, body, rec);
    const fingerprint = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    const run = d.knowledge.reconRun(guid, bank.guid, fingerprint, period);
    d.knowledge.book(guid, company.name);
    let review: number | null = null;
    const items = await graph.start(String(run.id), loaded, (node, ms, n) => node === 'review' ? (review = ms) : rec.add({ kind: 'workflow', ms, count: n, ...{
      exact: { step: 'Exact matches', outcome: `${n} line${n === 1 ? '' : 's'} matched on amount with the same number or date` },
      resolve: { step: 'Worked out the rest', outcome: `${n} line${n === 1 ? '' : 's'} and entr${n === 1 ? 'y' : 'ies'} left, each on its own` },
      check: { step: 'Checked every suggestion', outcome: n ? `${n} left out by the checker` : 'all passed' },
    }[node] }));
    const shown = shownOf(items, book, carried, period.from);
    // How each item shown was settled, by category (categories/summary.ts), then the wait for the review.
    for (const s of categorySteps(shown)) rec.add(s);
    if (review != null) rec.add({ kind: 'workflow', ms: review, step: 'Waiting for your review', count: null, outcome: 'nothing changes in Tally until you approve' });
    d.knowledge.reconSteps(run.id, rec.kept);

    // What the person decided on this file before: the last word on each item is shown, and a choice that still fits is put back,
    // so the work goes on where it stopped (trail.ts `savedChoices`).
    const old = d.knowledge.reconTrailOf(run.id);
    const before = new Map<string, { decision: string; proposal: unknown; at: number }>();
    for (const t of old) if (t.decision !== 'suggested') before.set(t.item, { decision: t.decision, proposal: t.proposal, at: t.at });
    const saved = savedChoices(old, shown, (g) => ledgers.some((l) => l.guid === g && l.guid !== bank.guid));
    return {
      runId: run.id, closed: run.closed, period, carried: [...carried],
      items: shown.map((it) => ({ ...it, before: before.get(it.id) ?? null, saved: saved.get(it.id) ?? null })),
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

  const decisionsOf = (body: any): Decided[] => {
    if (!Array.isArray(body?.decisions) || body.decisions.length > 20_000) throw new Refused('Nothing was decided.');
    return body.decisions.filter((x: any) => idOk(x?.id) && ['accept', 'reject', 'leave'].includes(x?.choice))
      .map((x: any) => ({ id: x.id, choice: x.choice, proposal: x.choice === 'accept' ? proposalOf(x.proposal) : null }))
      .filter((x: Decided) => x.choice !== 'accept' || x.proposal);
  };

  async function review(body: any) {
    const run = runOf(body);
    const decisions = decisionsOf(body);
    try { await graph.review(String(run.id), run.id, decisions); } catch (e) { throw new Refused((e as Error).message); }
    return { reviewed: decisions.length };
  }

  /** The choices made so far, kept without moving on, so the person can stop and choose the same file again another day. */
  async function save(body: any) {
    const run = runOf(body);
    const items = await graph.items(String(run.id));
    if (!items) throw new Refused('This reconciliation is no longer open here. Choose the statement again: the choices you saved before are put back.');
    const decisions = decisionsOf(body).filter((x) => items.some((it) => it.id === x.id));
    write(run.id, { items, decisions, results: [] });
    return { saved: decisions.length };
  }

  /**
   * "Ask the AI" for statement lines left unsure: each goes through the agent (agent.ts) on its own, one after another, and its answer through
   * the checker. Only what the person asked about is sent, and only with the provider they chose. Nothing reaches Tally.
   */
  async function ask(body: any) {
    const run = runOf(body);
    const { reader, key, id, name } = await d.ai(body?.provider);
    if (!reader.agent) throw new Refused(`The AI agent works with Claude or Groq, which can use tools. ${name} cannot yet: choose Claude or Groq in Settings to ask about these.`);
    const thread = String(run.id);
    const [items, loaded] = [await graph.items(thread), await graph.loaded(thread)];
    if (!items || !loaded) throw new Refused('This reconciliation is no longer open here. Choose the statement again.');
    const wanted = new Set(Array.isArray(body?.ids) ? body.ids.filter(idOk) : []);
    const targets = items.filter((it) => wanted.has(it.id) && it.group === 'unsure' && it.row != null).slice(0, MAX_ITEMS);
    if (!targets.length) throw new Refused('Choose lines the app was not sure about.');

    // What the app itself made of them is recorded first, so the trail shows the AI's answer beside it.
    write(run.id, { items: targets, decisions: [], results: [] });
    const learnedNow = learned(d.knowledge.decisions(String(body?.companyGuid ?? '')), Date.now());
    const claimed = new Set(items.flatMap((it) => (it.proposal && it.proposal.action !== 'post' ? [it.proposal.guid] : [])));
    const done: Item[] = [];
    let problem = '', wait = 0;
    const rec = recorderFor(body);
    const model = reader.model ?? name;
    try {
    for (const it of targets) {
      const line = loaded.lines.find((l) => l.row === it.row)!;
      const context = { line, loaded, learned: learnedNow, claimed };
      const ai = { kind: 'ai' as const, row: it.row, provider: id, model };
      const t = Date.now();
      try {
        rec.add({ ...ai, step: 'Asked', outcome: `line ${it.row}: its date, amount and narration with long numbers hidden` });
        const r = await askAgent(reader.agent(key, jobFor(line, !!loaded.meant?.get(line.row)?.length)), context, Date.now, (x) => rec.add({ ...ai, ...x }));
        const [checked] = check([itemFrom(it, context, r, id, model)], loaded);
        if (checked.proposal && checked.proposal.action !== 'post') claimed.add(checked.proposal.guid);
        done.push(checked);
        rec.add({ ...ai, step: 'Done', ms: Date.now() - t, outcome: checked.evidence.startsWith('dropped:') ? `its answer was left out by the app's check: ${checked.evidence.slice(9)}`
          : checked.proposal ? 'a suggestion, passed the app\'s check: marked Unsure for you to decide' : `no clear answer: ${r.stop || 'it was not sure'}` });
      } catch (e) {
        // A provider's limit or failure stops the rest: what was answered so far is kept.
        if (!(e instanceof AiProblem)) throw e;
        rec.add({ ...ai, step: e.wait ? 'Limit' : 'Stopped', ms: Date.now() - t, outcome: e.message });
        problem = `${e.message} ${done.length === 1 ? 'The first was answered.' : done.length ? `The first ${done.length} were answered.` : 'None were answered.'}`;
        // A short wait the provider named is passed on: the page waits it out and asks about the rest (never a write, and only when the person asked).
        wait = e.wait > 0 && e.wait <= MAX_WAIT ? Math.ceil(e.wait) : 0;
        break;
      }
    }
    } finally { d.knowledge.reconSteps(run.id, rec.kept); }
    if (done.length) {
      await graph.amend(thread, done);
      write(run.id, { items: done, decisions: [], results: [] });
    }
    return { items: done.map((it) => ({ ...it, before: null, saved: null })), problem, asked: targets.length, wait };
  }

  /** Earlier runs of this bank ledger, newest first, each at a glance, and how often the person kept what the app called likely. */
  function runs(url: URL) {
    const all = d.knowledge.reconRuns(String(url.searchParams.get('company') ?? ''), String(url.searchParams.get('bank') ?? ''));
    const trails = new Map(all.map((r) => [r.id, d.knowledge.reconTrailOf(r.id)]));
    const record = [...recordOf(all.filter((r) => r.closed).map((r) => trails.get(r.id)!)).values()].reduce((s, x) => ({ high: s.high + x.high, kept: s.kept + x.kept }), { high: 0, kept: 0 });
    return {
      record,
      runs: all.sort((a, b) => b.periodTo.localeCompare(a.periodTo) || b.started - a.started)
        .map((r) => ({ id: r.id, periodFrom: r.periodFrom, periodTo: r.periodTo, started: r.started, closed: r.closed, ...summaryOf(trails.get(r.id)!) })),
    };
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

  /**
   * The audit trail of one run, for the person and the auditor, with the Tally entries and ledgers it names as Tally has them now.
   * If Tally cannot be read, the trail comes without them and says so.
   */
  async function trail(url: URL) {
    const guid = String(url.searchParams.get('company') ?? '');
    const run = runOf({ runId: url.searchParams.get('run'), companyGuid: guid, bankGuid: url.searchParams.get('bank') });
    const list = d.knowledge.reconTrailOf(run.id);
    const entries: Record<string, string> = {}, ledgerNames: Record<string, string> = {}, billWise: string[] = [];
    let named = true;
    try {
      const [company, ledgers] = [await d.client.company(guid), await d.client.ledgers(guid)];
      const today = localToday();
      const from = shift(run.periodFrom, -92), to = shift(run.periodTo, NEAR) > today ? today : shift(run.periodTo, NEAR);
      const wanted = new Set(list.flatMap((t) => [t.item.startsWith('tally:') ? t.item.slice(6) : '', (t.proposal as any)?.guid ?? '']).filter(Boolean));
      for (const v of await d.client.vouchers(guid, from < company.booksFrom ? company.booksFrom : from, to)) {
        if (wanted.has(v.guid)) entries[v.guid] = `${v.type} ${v.number || '(no number)'} of ${v.date.slice(6)}-${v.date.slice(4, 6)}-${v.date.slice(0, 4)}${v.party ? `, ${v.party}` : ''}`;
      }
      for (const l of ledgers) { ledgerNames[l.guid] = l.name; if (l.billWise) billWise.push(l.guid); }
    } catch { named = false; }
    return { run, trail: list, entries, ledgers: ledgerNames, billWise, named };
  }

  return async (method: string, what: string | undefined, url: URL, body: any): Promise<unknown> => {
    if (method === 'POST' && what === 'start') return start(body);
    if (method === 'POST' && what === 'review') return review(body);
    if (method === 'POST' && what === 'save') return save(body);
    if (method === 'POST' && what === 'ask') return ask(body);
    if (method === 'GET' && what === 'runs') return runs(url);
    if (method === 'POST' && what === 'close') return close(body);
    if (method === 'GET' && what === 'trail') return trail(url);
    // What is happening now, as the screen follows it; what happened in a run; and the AI's latest steps in a company.
    if (method === 'GET' && what === 'live') {
      const watch = url.searchParams.get('watch');
      if (!watchOk(watch)) throw new Refused('Nothing to follow.');
      return { steps: live.since(watch, Number(url.searchParams.get('since')) || 0) };
    }
    if (method === 'GET' && what === 'steps') {
      const run = runOf({ runId: url.searchParams.get('run'), companyGuid: url.searchParams.get('company'), bankGuid: url.searchParams.get('bank') });
      return { steps: d.knowledge.reconStepsOf(run.id) };
    }
    if (method === 'GET' && what === 'ai-log') return { steps: d.knowledge.aiSteps(String(url.searchParams.get('company') ?? ''), 300) };
    return undefined;
  };
}

export type { Item };
