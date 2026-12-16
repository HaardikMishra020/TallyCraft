// Bank reconciliation, on a statement the Bank import page has read: the server matches it against Tally's entries of the bank ledger
// (server/reconcile/) and says what it thinks of every line and entry left over, with its reasons. The person decides each one. New vouchers,
// Bank Dates, corrected amounts and deletions of entries made twice are sent from here, through the same prepare and approve steps as any
// entry or change, one at a time, each for the exact version of the voucher that was read (a target). Choices can be saved
// part-way and are put back when the same file is chosen again. The file for the auditor is made here in the browser: the statement in it
// never goes to the server.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Suggested } from '../../server/bank/suggest.ts';
import { entryBody } from '../../server/bank/suggest.ts';
import type { Decided, Item, Proposal } from '../../server/reconcile/graph.ts';
import { brsOf } from '../../server/reconcile/match.ts';
import { api, money, showDate, type DraftView, type Issue, type Ledger, type OpenCompany } from './api.ts';
import { LedgerPicker } from './Picker.tsx';
import { StepList, stepRows, useWatch, type StepView } from './Steps.tsx';

type Entry = { type: string; number: string; date: string; paise: number; direction: 'in' | 'out'; others: string[]; narration: string; masterId: number; bankDate: string };
type Before = { decision: string; proposal: unknown; at: number } | null;
type Saved = { choice: Decided['choice']; proposal: Proposal | null; at: number } | null;
type Started = {
  runId: number; closed: number | null; period: { from: string; to: string }; carried: string[];
  items: (Item & { before: Before; saved: Saved })[]; entries: Record<string, Entry>;
  balances: { tallyClosing: number | null; bank: number | null }; lines: { row: number; paise: number; direction: 'in' | 'out' }[];
};
/** What the person has chosen for an item; none yet when absent. */
type Choice = { choice: Decided['choice']; proposal: Proposal | null };
/**
 * A new voucher for a line; the Bank Date set on the entry a line matched (a change of that one field); an entry's amount corrected to the
 * bank's, with the Bank Date; or an entry made twice deleted. `row` is null for an entry with no line (a deletion).
 */
type Posting = { id: string; row: number | null; date: string; paise: number; kind: 'post' | 'bankDate' | 'correct' | 'remove'; text: string; body: object | null; draft: DraftView | null; issues: Issue[]; state: 'checking' | 'ready' | 'posting' | 'posted' | 'failed' | 'problem'; message: string };

const GROUPS: [Item['group'], string, string][] = [
  ['suggested', 'Suggested', 'The app found what each of these is likely to be, and why. Accept, choose another, or leave it.'],
  ['unsure', 'Not sure', 'Nothing clear enough to suggest. Choose one of the options, or leave it for later.'],
  ['tally', 'In Tally, not on the statement', 'Entries of the period the bank has not shown yet.'],
  ['matched', 'Matched', 'The same amount, with the same number or date, on both sides, and only one fit each way.'],
];
const CONFIDENCE = { high: 'Likely', medium: 'Check', low: 'Unsure' } as const;
/** Which category and strategy settled an item (server/reconcile/categories/flow.ts), for "Found by". */
const foundBy = (f: NonNullable<Item['found']>) => `${f.label} → ${f.strategy}${f.rounds > 1 ? `, after ${f.rounds} rounds` : ''}`;
/** What the audit trail's last word on an item means, for "Last time". */
const LAST: Record<string, string> = { accepted: 'you accepted the suggestion', changed: 'you chose another', rejected: 'you said the suggestion was wrong', posted: 'posted to Tally', failed: 'not posted', cleared: 'matched', pending: 'left for later', closed: 'closed' };
/** The same words for the auditor's file, one per step of the trail. */
const STEP: Record<string, string> = { suggested: 'Suggested', accepted: 'Accepted', changed: 'Chose another', rejected: 'Rejected', pending: 'Left for later', posted: 'Posted to Tally', failed: 'Not done in Tally', cleared: 'Matched', closed: 'Closed' };
/** How a suggestion was found, in words, for the auditor's files. */
const methodOf = (m: string) => m.split('+').map((x) => ({ exact: 'Exact match', rule: 'Your rule', learned: 'Your past choices', transfer: 'Transfer between own accounts', name: 'Ledger name in the narration',
  keyword: 'Keyword', shared: 'What others chose', ai: 'AI', meaning: 'Closest by meaning', bills: 'open bills', typo: 'Amounts differ by a slip', duplicate: 'Same entry twice', pending: 'Not on the statement' }[x] ?? x)).join(', against ');
const CATEGORY: Record<string, string> = { exact: 'Matched', unrecorded: 'Not in Tally', lump: 'Lump sum against bills', part: 'Part payment', typo: 'Typing slip', duplicate: 'Entered twice', pending: 'Not yet in the bank', tie: 'More than one fit', unknown: 'Not sure', date: 'Date differs' };

/** Words for a proposal, with the names of the entries and ledgers it points at. */
export function describeProposal(p: Proposal, entryName: (guid: string) => string, ledgerName: (guid: string) => string, billWise: (guid: string) => boolean = () => false): string {
  if (p.action === 'clear') return `Same as ${entryName(p.guid)}`;
  // "On account" only for a party that keeps bills: an expense or income ledger has no bills to be against.
  if (p.action === 'post') return `New ${p.type.toLowerCase()}: ${ledgerName(p.counterGuid)}${p.bills.length ? `, against ${p.bills.map((b) => `${b.name} ${money(b.paise)}`).join(' and ')}` : p.type !== 'Contra' && billWise(p.counterGuid) ? ', on account' : ''}`;
  if (p.action === 'correct') return `Correct ${entryName(p.guid)} to ${money(p.paise)}`;
  if (p.action === 'remove') return `Delete ${entryName(p.guid)}: entered twice`;
  return 'Leave it: not yet in the bank';
}

/** A spreadsheet file the person saves: amounts as plain numbers, and no cell that a spreadsheet would run as a formula. */
function downloadCsv(name: string, rows: (string | number | null)[][]) {
  const cell = (v: string | number | null) => {
    if (v == null) return '';
    if (typeof v === 'number') return String(v);
    const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const blob = new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const plainDate = (d: string) => (d ? `${d.slice(6)}-${d.slice(4, 6)}-${d.slice(0, 4)}` : '');
const rupeesOf = (paise: number | null | undefined) => (paise == null ? null : Number((paise / 100).toFixed(2)));
const fileName = (bank: string, from: string, to: string, what: string) => `${what} ${bank} ${plainDate(from)} to ${plainDate(to)}.csv`.replace(/[\\/:*?"<>|]/g, '-');

export function Reconcile({ company, ledgers, bank, statement, lines, contraGuid, placeOf, offline, onPosted, ai, back, backLabel = 'Back to the lines' }: {
  company: OpenCompany; ledgers: Ledger[]; bank: Ledger; statement: object; lines: Suggested[]; contraGuid: string | null;
  placeOf: (row: number) => string; offline: boolean; onPosted: () => void; back: () => void; backLabel?: string;
  /** The AI provider chosen in Settings, if one is ready; `agent` when it can look into unsure lines (server/reconcile/agent.ts). */
  ai: { id: string; name: string; agent: boolean } | null;
}) {
  const [data, setData] = useState<Started | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState('Matching the statement with Tally…');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'review' | 'posting' | 'done'>('review');
  const [postings, setPostings] = useState<Posting[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [summary, setSummary] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, { outcome: string; detail: string }>>({});
  /** Choices put back from an earlier visit: how many, and when they were made. */
  const [restored, setRestored] = useState<{ n: number; at: number } | null>(null);
  const [savedNote, setSavedNote] = useState('');
  const [aiNote, setAiNote] = useState('');
  /** Asking the AI, which the person can stop between lines and while waiting out a limit. */
  const [asking, setAsking] = useState(false);
  const stopAsking = useRef(false);
  /** Choices changed since the last save, so going back keeps them. */
  const dirty = useRef(false);
  const ids = { companyGuid: company.guid, bankGuid: bank.guid };
  /** What the workflow and the AI are doing, followed live (Steps.tsx). */
  const watch = useWatch();

  async function start() {
    setBusy('Matching the statement with Tally…'); setError(''); setPhase('review'); setPostings([]); setSummary([]); setOutcomes({}); setSavedNote('');
    try {
      const d = await watch.follow((w) => api<Started>('reconcile/start', { ...statement, ...ids, watch: w }), true);
      setData(d);
      // Exact matches start accepted: the person can untick any of them. Choices saved before, which still fit, are put back over that.
      const back = d.items.filter((it) => it.saved);
      setChoices(Object.fromEntries([
        ...d.items.filter((it) => it.group === 'matched').map((it) => [it.id, { choice: 'accept', proposal: it.proposal }]),
        ...back.map((it) => [it.id, { choice: it.saved!.choice, proposal: it.saved!.proposal }]),
      ]));
      // Only what differs from how the page starts anyway is worth saying: an exact match ticked is the default.
      const told = back.filter((it) => !(it.group === 'matched' && it.saved!.choice === 'accept'));
      setRestored(told.length && !d.closed ? { n: told.length, at: Math.max(...told.map((it) => it.saved!.at)) } : null);
      dirty.current = false;
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  useEffect(() => { void start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const lineOf = (row: number | null) => lines.find((l) => l.row === row);
  const ledgerName = (guid: string) => ledgers.find((l) => l.guid === guid)?.name ?? 'a ledger not in the company';
  const entryName = (guid: string) => { const e = data?.entries[guid]; return e ? `${e.type} ${e.number || '(no number)'} of ${showDate(e.date)}` : 'an entry'; };
  const describe = (p: Proposal): string => describeProposal(p, entryName, ledgerName, (g) => !!ledgers.find((l) => l.guid === g)?.billWise);
  const choose = (id: string, c: Choice | null) => { dirty.current = true; setSavedNote(''); setChoices((all) => { const { [id]: _, ...rest } = all; return c ? { ...rest, [id]: c } : rest; }); };

  /** Keeps the choices made so far (only those made, nothing for the items not looked at yet), without sending anything to Tally. */
  async function save(quiet = false) {
    if (!data) return;
    const decisions: Decided[] = Object.entries(choices).map(([id, c]) => ({ id, choice: c.choice, proposal: c.choice === 'accept' ? c.proposal : null }));
    if (!quiet) { setError(''); setBusy('Saving your choices…'); }
    try {
      await api('reconcile/save', { ...ids, runId: data.runId, decisions });
      dirty.current = false;
      if (!quiet) setSavedNote(`Saved. Nothing was sent to Tally. To go on another day, choose this bank ledger and the same statement file: your choices are put back.`);
    } catch (e) { if (!quiet) setError((e as Error).message); } finally { if (!quiet) setBusy(''); }
  }
  /** The unsure lines not yet asked about, for "Ask the AI". */
  const askable = (data?.items ?? []).filter((it) => it.group === 'unsure' && it.row != null && !it.method.startsWith('agent:') && !choices[it.id]);
  /** Sends only these lines, and what the tools find for them, to the provider chosen. Nothing changes in Tally. */
  async function askAi() {
    if (!data || !ai?.agent || !askable.length) return;
    const all = askable.slice(0, 20).map((it) => it.id);
    let left = all, looked = 0, found = 0, problem = '', idle = 0;
    stopAsking.current = false;
    setError(''); setAiNote(''); setAsking(true);
    try {
      // One request for the lines left. After a short limit the provider named (Groq's free plan allows a few lines a minute), the page waits
      // it out and asks about the rest, until all are answered, the person stops, or two rounds in a row answer nothing.
      while (left.length && !stopAsking.current) {
        setBusy(`Asking ${ai.name} about ${left.length} line${left.length === 1 ? '' : 's'}, one at a time. This can take a minute each…`);
        const r = await watch.follow((w) => api<{ items: Started['items']; problem: string; asked: number; wait: number }>('reconcile/ask', { ...ids_(), provider: ai.id, ids: left, watch: w }));
        const by = new Map(r.items.map((it) => [it.id, it]));
        setData((d) => (d ? { ...d, items: d.items.map((it) => by.get(it.id) ?? it) } : d));
        looked += r.items.length; found += r.items.filter((it) => it.proposal).length;
        left = left.filter((id) => !by.has(id));
        idle = r.items.length ? 0 : idle + 1;
        problem = r.problem;
        if (!left.length || !r.wait || idle >= 2) break;
        for (let s = r.wait; s > 0 && !stopAsking.current; s--) {
          setBusy(`${ai.name}'s limit was reached after ${looked} of ${all.length}. Going on with the other ${left.length} in ${s} second${s === 1 ? '' : 's'}…`);
          await new Promise((ok) => setTimeout(ok, 1000));
        }
        problem = '';
      }
      const stopped = stopAsking.current && left.length ? ` You stopped it: ${left.length} not asked about.` : '';
      setAiNote(`${ai.name} looked at ${looked} of ${all.length}: a suggestion for ${found}. Each is marked “Unsure” and checked by the app; nothing is chosen for you.${stopped}${problem ? ` ${problem}` : ''}`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); setAsking(false); }
  }
  const ids_ = () => ({ ...ids, runId: data!.runId });

  async function leave() {
    if (dirty.current && phase === 'review') await save(true);
    back();
  }

  /** The whole reconciliation as a spreadsheet for the auditor: the statement, made here from the file in the browser, beside Tally and the decisions. */
  async function exportRun() {
    if (!data) return;
    // What happened, step by step, as kept with the run: the workflow and every step of the AI.
    let steps: StepView[] = [];
    try { steps = (await api<{ steps: StepView[] }>(`reconcile/steps?company=${encodeURIComponent(company.guid)}&bank=${encodeURIComponent(bank.guid)}&run=${data.runId}`)).steps; } catch { /* the file is made without them */ }
    const rows: (string | number | null)[][] = [
      ['Bank reconciliation'], ['Company', company.name], ['Bank ledger', bank.name], ['Statement period', plainDate(data.period.from), plainDate(data.period.to)],
      ['Made on', new Date().toLocaleString('en-IN')], [],
    ];
    const sent = Object.values(outcomes).some((o) => o.outcome === 'posted' || (o.outcome === 'cleared' && o.detail));
    if (brs) rows.push(
      ...(sent ? [['Reconciliation statement as reviewed, before anything was sent to Tally: what was posted or set is shown in the last column below']] : []),
      [`Balance in Tally on ${plainDate(data.period.to)}`, rupeesOf(brs.tally)], ['Less: in Tally, not yet in the bank (in)', rupeesOf(brs.pendingIn)], ['Less: in Tally, not yet in the bank (out)', rupeesOf(brs.pendingOut)],
      ['Add: in the bank, not yet in Tally (in)', rupeesOf(brs.unpostedIn)], ['Add: in the bank, not yet in Tally (out)', rupeesOf(brs.unpostedOut)],
      ['So the bank should show', rupeesOf(brs.expected)], ['The statement shows', rupeesOf(brs.bank)], ['Difference', rupeesOf(brs.difference)], [],
    );
    rows.push(['Group', 'Date', 'Where', 'Narration or ledgers', 'In or out', 'Amount', 'Found as', 'Found by', 'How sure', 'Why', 'Decision', 'In Tally']);
    for (const [g, title] of GROUPS) for (const it of groupItems(g)) {
      const l = lineOf(it.row), e = it.guid ? data.entries[it.guid] : undefined, c = choices[it.id], o = outcomes[it.id];
      rows.push([title, plainDate(l?.date ?? e?.date ?? ''), l ? placeOf(l.row) : e ? `${e.type} ${e.number}` : '', l ? l.narration : e ? `${e.others.join(', ')}${e.narration ? ` · ${e.narration}` : ''}` : '',
        (l ?? e)?.direction === 'in' ? 'In' : 'Out', rupeesOf(l?.paise ?? e?.paise), `${CATEGORY[it.category] ?? it.category}${it.method ? ` (${methodOf(it.method)})` : ''}`, it.found && it.found.category !== 'none' && !it.found.leftOut ? foundBy(it.found) : '', it.confidence ? CONFIDENCE[it.confidence] : '', it.reason,
        !c || c.choice === 'leave' ? 'Left for later' : c.choice === 'reject' ? 'Rejected' : describe(c.proposal!), o ? `${STEP[o.outcome] ?? o.outcome}${o.detail ? `: ${o.detail}` : ''}` : '']);
    }
    if (steps.length) rows.push([], ...stepRows(steps));
    downloadCsv(fileName(bank.name, data.period.from, data.period.to, 'Reconciliation'), rows);
  }

  // The statement as it stands with what is accepted so far.
  const brs = useMemo(() => {
    if (!data || data.balances.tallyClosing == null) return null;
    const cleared = data.items.flatMap((it) => { const c = choices[it.id]; return c?.choice === 'accept' && c.proposal?.action === 'clear' && it.row != null ? [{ row: it.row, guid: c.proposal.guid }] : []; });
    return brsOf({ lines: data.lines, entries: Object.entries(data.entries).map(([guid, e]) => ({ guid, ...e })), cleared, period: data.period, carried: data.carried, tallyClosing: data.balances.tallyClosing, bankClosing: data.balances.bank });
  }, [data, choices]);

  const accepted = (data?.items ?? []).filter((it) => choices[it.id]?.choice === 'accept' && choices[it.id].proposal);
  const toPost = accepted.filter((it) => choices[it.id].proposal!.action === 'post');
  /** Matched entries whose Bank Date in Tally is not yet the day the bank shows. */
  const toDate = accepted.filter((it) => { const p = choices[it.id].proposal!; return p.action === 'clear' && it.row != null && data!.entries[p.guid]?.bankDate !== lineOf(it.row)?.date; });
  /** Entries to correct to the bank's amount, or to delete as made twice. */
  const toFix = accepted.filter((it) => ['correct', 'remove'].includes(choices[it.id].proposal!.action));
  const undecided = (data?.items ?? []).filter((it) => !choices[it.id] && it.group !== 'matched').length;
  const fixes = (action: string) => toFix.filter((it) => choices[it.id].proposal!.action === action).length;
  const finishParts = [[toPost.length, 'new voucher', 'new vouchers'], [toDate.length, 'bank date', 'bank dates'], [fixes('correct'), 'correction', 'corrections'], [fixes('remove'), 'deletion', 'deletions']]
    .filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  const finishLabel = finishParts.length ? `Finish and check ${finishParts.length > 1 ? `${finishParts.slice(0, -1).join(', ')} and ${finishParts.at(-1)}` : finishParts[0]}` : 'Finish';

  /** The review is sent, then each new voucher is checked; nothing is posted until all pass and the person approves them. */
  async function finish() {
    if (!data) return;
    setError(''); setBusy('Saving your review…');
    const decisions: Decided[] = data.items.map((it) => ({ id: it.id, choice: choices[it.id]?.choice ?? 'leave', proposal: choices[it.id]?.choice === 'accept' ? choices[it.id].proposal : null }));
    try { await api('reconcile/review', { ...ids, runId: data.runId, decisions }); } catch (e) { setError((e as Error).message); setBusy(''); return; }
    setPhase('posting');
    const list: Posting[] = [...toPost.map((it): Posting => {
      const p = choices[it.id].proposal as Extract<Proposal, { action: 'post' }>;
      const base = entryBody({ ...lineOf(it.row)!, type: p.type, counterGuid: p.counterGuid }, { companyGuid: company.guid, bankGuid: bank.guid, contraGuid: contraGuid ?? '' });
      const body = p.type === 'Contra' ? base : { ...base, bills: p.bills.map((b) => ({ name: b.name, type: 'Agst Ref', amount: (b.paise / 100).toFixed(2) })) };
      return { id: it.id, row: it.row!, date: lineOf(it.row)!.date, paise: lineOf(it.row)!.paise, kind: 'post', text: describe(p), body, draft: null, issues: [], state: 'checking', message: '' };
    }), ...toDate.map((it): Posting => {
      const guid = (choices[it.id].proposal as Extract<Proposal, { action: 'clear' }>).guid;
      return { id: it.id, row: it.row!, date: lineOf(it.row)!.date, paise: lineOf(it.row)!.paise, kind: 'bankDate', text: `Bank Date ${showDate(lineOf(it.row)!.date)} on ${entryName(guid)}`, body: null, draft: null, issues: [], state: 'checking', message: '' };
    }), ...toFix.map((it): Posting => {
      const p = choices[it.id].proposal as Extract<Proposal, { action: 'correct' | 'remove' }>;
      const e = data.entries[p.guid];
      if (p.action === 'correct') return { id: it.id, row: it.row, date: lineOf(it.row)?.date ?? e.date, paise: p.paise, kind: 'correct', text: `${describe(p)}, Bank Date ${showDate(lineOf(it.row)?.date ?? e.date)}`, body: null, draft: null, issues: [], state: 'checking', message: '' };
      return { id: it.id, row: null, date: e.date, paise: e.paise, kind: 'remove', text: describe(p), body: null, draft: null, issues: [], state: 'checking', message: '' };
    })];
    setPostings(list);
    if (!list.length) { setBusy(''); await close([]); return; }
    if (list.some((x) => (x.body as { type: string } | null)?.type === 'Voucher') && !contraGuid) { setError('This company has no contra voucher type that can be used here.'); setBusy(''); return; }
    setBusy('Checking each one with Tally…');
    const checked: Posting[] = [];
    for (const x of list) {
      try {
        if (x.kind === 'bankDate') {
          // Opened as the Change page opens it, and changed in that one field: the rest is sent as Tally has it (R21).
          const e = data.entries[(choices[x.id].proposal as Extract<Proposal, { action: 'clear' }>).guid];
          const o = await api<{ target: object; problem: string; opened: { type: string; form: object } | null }>(`companies/${company.guid}/voucher?id=${e.masterId}`);
          if (!o.opened || (o.opened.type !== 'Receipt' && o.opened.type !== 'Payment')) {
            checked.push({ ...x, state: 'problem', message: `Set it in Tally: ${o.problem || 'the app sets bank dates only on receipts and payments so far.'}` });
            continue;
          }
          x.body = { ...o.opened.form, type: o.opened.type, companyGuid: company.guid, target: o.target, bankDate: lineOf(x.row)!.date };
        }
        if (x.kind === 'correct' || x.kind === 'remove') {
          // The voucher as Tally has it now: the change or deletion is refused if it moved since (its target), as on the Change page.
          const e = data.entries[(choices[x.id].proposal as Extract<Proposal, { action: 'correct' | 'remove' }>).guid];
          const o = await api<{ target: object; problem: string; opened: { type: string; form: { bills?: unknown[] } & object } | null }>(`companies/${company.guid}/voucher?id=${e.masterId}`);
          if (x.kind === 'remove') x.body = { companyGuid: company.guid, type: 'Delete', target: o.target };
          else {
            // Only the amount changes, with the Bank Date the bank shows; bills could no longer add up, so a voucher against bills is left to Tally.
            if (!o.opened || (o.opened.type !== 'Receipt' && o.opened.type !== 'Payment')) { checked.push({ ...x, state: 'problem', message: `Correct it in Tally: ${o.problem || 'the app corrects receipts and payments only so far.'}` }); continue; }
            if (o.opened.form.bills?.length) { checked.push({ ...x, state: 'problem', message: 'Correct it in Tally: it settles bills, which would no longer add up.' }); continue; }
            x.body = { ...o.opened.form, type: o.opened.type, companyGuid: company.guid, target: o.target, amount: (x.paise / 100).toFixed(2), ...(x.row != null ? { bankDate: lineOf(x.row)!.date } : {}) };
          }
        }
        const { issues, draft } = await api<{ issues: Issue[]; draft: DraftView | null }>('entries/prepare', x.body);
        const errors = issues.filter((i) => i.level === 'error');
        checked.push(!draft || errors.length ? { ...x, issues, state: 'problem', message: errors.map((i) => i.message).join(' ') || 'This could not be checked.' } : { ...x, issues, draft, state: 'ready' });
      } catch (e) { checked.push({ ...x, state: 'problem', message: (e as Error).message }); }
    }
    setPostings(checked); setBusy('');
    if (checked.some((x) => x.state === 'problem')) { setError('Some have a problem, shown below. Nothing was sent to Tally. Send the others, or finish without them.'); return; }
    setConfirm(true);
  }

  async function post() {
    setConfirm(false); setError('');
    const list = postings.filter((x) => x.state === 'ready');
    const done = [...postings];
    const at = (id: string, x: Partial<Posting>) => { const i = done.findIndex((p) => p.id === id); done[i] = { ...done[i], ...x }; setPostings([...done]); };
    for (const x of list) {
      at(x.id, { state: 'posting' });
      let d: DraftView;
      try { d = await api<DraftView>(`entries/${x.draft!.id}/approve`, { fingerprint: x.draft!.fingerprint }); } catch (e) { at(x.id, { state: 'failed', message: `${(e as Error).message} Nothing more was posted.` }); break; }
      if (d.state === 'posted') { at(x.id, { state: 'posted', draft: d, message: x.kind === 'remove' ? 'Deleted in Tally.' : x.kind === 'correct' ? `Corrected in Tally to ${money(x.paise)}.` : `Saved in Tally${d.voucher?.number ? ` as no. ${d.voucher.number}` : ''}.` }); continue; }
      at(x.id, { state: 'failed', draft: d, message: `${d.note || 'Tally did not confirm this.'} The ones after it were not sent.` });
      break;
    }
    onPosted();
    await close(done);
  }

  const title = useId();

  /** Ends the run with what happened, for the audit trail; and says what is left for the person to do in Tally. */
  async function close(done: Posting[]) {
    if (!data) return;
    setBusy('Closing the reconciliation…');
    const dated = new Map(done.filter((x) => x.kind === 'bankDate').map((x) => [x.id, x]));
    const fixed = done.filter((x) => (x.kind === 'correct' || x.kind === 'remove') && (x.state === 'posted' || x.state === 'failed'));
    const results = [
      // A corrected entry now matches its line; a deleted one is gone. Either way the work was done in Tally.
      ...fixed.map((x) => ({ id: x.id, outcome: x.state === 'failed' ? 'failed' : x.kind === 'correct' && x.row != null ? 'cleared' : 'posted', detail: x.message })),
      ...done.filter((x) => x.kind === 'post' && (x.state === 'posted' || x.state === 'failed')).map((x) => ({ id: x.id, outcome: x.state, detail: x.message })),
      ...accepted.filter((it) => choices[it.id].proposal!.action === 'clear').map((it) => {
        const x = dated.get(it.id);
        return { id: it.id, outcome: x?.state === 'failed' ? 'failed' : 'cleared', detail: !x ? '' : x.state === 'posted' ? 'Bank Date set in Tally' : x.message };
      }),
      ...accepted.filter((it) => choices[it.id].proposal!.action === 'pending').map((it) => ({ id: it.id, outcome: 'pending', detail: '' })),
    ];
    try { await api('reconcile/close', { ...ids, runId: data.runId, results }); } catch (e) { setError((e as Error).message); }
    setOutcomes(Object.fromEntries(results.map((r) => [r.id, { outcome: r.outcome, detail: r.detail }])));
    const posted = done.filter((x) => x.kind === 'post' && x.state === 'posted').length;
    const notPosted = done.filter((x) => x.kind === 'post' && x.state !== 'posted').length;
    const datesSet = done.filter((x) => x.kind === 'bankDate' && x.state === 'posted').length;
    const datesLeft = done.filter((x) => x.kind === 'bankDate' && x.state !== 'posted').length;
    const corrected = fixed.filter((x) => x.kind === 'correct' && x.state === 'posted').length;
    const deleted = fixed.filter((x) => x.kind === 'remove' && x.state === 'posted').length;
    const todo = toFix.filter((it) => !done.some((x) => x.id === it.id && x.state === 'posted')).map((it) => describe(choices[it.id].proposal!));
    const cleared = results.filter((r) => r.outcome === 'cleared').length;
    setSummary([
      `${cleared} line${cleared === 1 ? '' : 's'} matched with Tally${posted ? `, ${posted} new voucher${posted === 1 ? '' : 's'} posted` : ''}.`,
      ...(notPosted ? [`${notPosted} new voucher${notPosted === 1 ? ' was' : 's were'} not posted: choose the statement again to finish.`] : []),
      ...(datesSet ? [`Bank Date set in Tally on ${datesSet} entr${datesSet === 1 ? 'y' : 'ies'}.`] : []),
      ...(datesLeft ? [`${datesLeft} Bank Date${datesLeft === 1 ? ' was' : 's were'} not set: see why above, or set ${datesLeft === 1 ? 'it' : 'them'} in Tally.`] : []),
      ...(corrected ? [`${corrected} entr${corrected === 1 ? 'y' : 'ies'} corrected in Tally to the bank's amount.`] : []),
      ...(deleted ? [`${deleted} entr${deleted === 1 ? 'y' : 'ies'} made twice deleted in Tally.`] : []),
      ...todo.map((t) => `Not done, do it in Tally: ${t}.`),
    ]);
    setPhase('done'); setBusy('');
  }

  const groupItems = (g: Item['group']) => (data?.items ?? []).filter((it) => it.group === g);
  const amountOf = (it: Item) => {
    const l = lineOf(it.row);
    if (l) return <span className="num">{l.direction === 'in' ? 'In ' : 'Out '}{money(l.paise)}</span>;
    const e = it.guid ? data?.entries[it.guid] : null;
    return e ? <span className="num">{e.direction === 'in' ? 'In ' : 'Out '}{money(e.paise)}</span> : null;
  };

  return (
    <section className="reconcile" aria-labelledby={title}>
      <div className="summary">
        <h2 id={title}>Reconcile {bank.name}{data && <> · {showDate(data.period.from)} to {showDate(data.period.to)}</>}</h2>
        <button onClick={() => void leave()} disabled={!!busy || phase === 'posting'}>{backLabel}</button>
      </div>
      {busy && <p className="alert plain" role="status">{busy}</p>}
      {error && <p className="alert bad" role="alert">{error}</p>}
      {watch.steps.length > 0 && (
        <details className="recon-steps" open>
          <summary><h3>What is happening {watch.running && <span className="pill">Working…</span>}</h3></summary>
          <p className="hint">Each step of the workflow and of the AI, as it happens, with the time it took. The words the AI searched for show here only, and are not kept.</p>
          <StepList steps={watch.steps} live={watch.running} />
        </details>
      )}
      {data?.closed && phase === 'review' && <p className="alert plain">You reconciled this statement before. What you decided then is shown by each item. You can review it again.</p>}
      {restored && phase === 'review' && <p className="alert plain" role="status">Your choices from {new Date(restored.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} were put back on {restored.n} item{restored.n === 1 ? '' : 's'}. Check {restored.n === 1 ? 'it' : 'them'}, then finish.</p>}
      {data && data.carried.length > 0 && <p className="hint">{data.carried.length} entr{data.carried.length === 1 ? 'y' : 'ies'} left pending last time {data.carried.length === 1 ? 'was' : 'were'} looked for again.</p>}

      {brs && (
        <dl className="facts brs" aria-label="Bank reconciliation statement">
          <div><dt>Balance in Tally on {showDate(data!.period.to)}</dt><dd className="num">{money(brs.tally)}{brs.tally < 0 && ' overdrawn'}</dd></div>
          <div><dt>Less: in Tally, not yet in the bank</dt><dd className="num">in {money(brs.pendingIn)} · out {money(brs.pendingOut)}</dd></div>
          <div><dt>Add: in the bank, not yet in Tally</dt><dd className="num">in {money(brs.unpostedIn)} · out {money(brs.unpostedOut)}</dd></div>
          <div><dt>So the bank should show</dt><dd className="num">{money(brs.expected)}</dd></div>
          <div><dt>The statement shows</dt><dd className="num">{brs.bank == null ? 'No balance column' : money(brs.bank)}</dd></div>
          <div><dt>Difference</dt><dd>{brs.difference == null ? '—' : brs.difference === 0 ? <span className="pill good">None: it agrees</span> : <span className="pill bad">{money(brs.difference)} unexplained</span>}</dd></div>
        </dl>
      )}
      {data && data.balances.tallyClosing == null && <p className="alert warn">Tally&rsquo;s balance of {bank.name} could not be read, so the statement cannot be proved here.</p>}

      {data && phase === 'review' && GROUPS.map(([g, title, about]) => {
        const items = groupItems(g);
        if (!items.length) return null;
        const body = (
          <ul className="recon-items">
            {items.map((it) => <ItemRow key={it.id} it={it} choice={choices[it.id] ?? null} set={(c) => choose(it.id, c)} line={lineOf(it.row)} entry={it.guid ? data.entries[it.guid] : undefined}
              placeOf={placeOf} amount={amountOf(it)} describe={describe} ledgers={ledgers} bank={bank} />)}
          </ul>
        );
        return g === 'matched'
          ? <details key={g} className="recon-group"><summary><h3>{title} <small>{items.length}</small></h3><span className="hint">{about} All are accepted: open to check or untick any.</span></summary>{body}</details>
          : <div key={g} className="recon-group"><h3>{title} <small>{items.length}</small></h3><p className="hint">{about}</p>
            {g === 'unsure' && askable.length > 0 && !asking && <AskBox ai={ai} count={Math.min(askable.length, 20)} busy={!!busy || offline} ask={() => void askAi()} />}
            {g === 'unsure' && asking && <div className="row"><button onClick={() => { stopAsking.current = true; }}>Stop asking</button></div>}
            {g === 'unsure' && aiNote && <p className="alert plain" role="status">{aiNote}</p>}
            {body}</div>;
      })}

      {data && phase === 'review' && (
        <div className="approve row">
          <span>{accepted.length} accepted{toPost.length ? `, of which ${toPost.length} new voucher${toPost.length === 1 ? '' : 's'} to post` : ''}.{undecided ? ` ${undecided} left for later.` : ''}</span>
          <button disabled={!!busy || !Object.keys(choices).length} onClick={() => void save()} title="Keep what you chose so far, and go on another day with the same file.">Save and finish later</button>
          <button className="primary" disabled={!!busy || offline} onClick={() => void finish()}>{finishLabel}</button>
        </div>
      )}

      {phase === 'posting' && postings.length > 0 && (
        <div className="sheet"><table>
          <thead><tr><th>Line</th><th>In Tally</th><th className="num">Amount</th><th>State</th></tr></thead>
          <tbody>{postings.map((x) => (
            <tr key={x.id} className={x.state === 'problem' || x.state === 'failed' ? 'problem' : x.state === 'posted' ? 'posted' : ''}>
              <td className="nowrap">{showDate(x.date)}<small>{x.row != null ? placeOf(x.row) : 'In Tally'}</small></td><td>{x.text}</td><td className="num">{money(x.paise)}</td>
              <td className="state"><span className={x.state === 'posted' ? 'pill good' : x.state === 'ready' ? 'pill' : x.state === 'problem' || x.state === 'failed' ? 'pill bad' : 'pill'}>
                {{ checking: 'Checking…', ready: 'Checked', posting: 'Sending…', posted: { post: 'Posted', bankDate: 'Set', correct: 'Corrected', remove: 'Deleted' }[x.kind], failed: 'Not done', problem: 'Problem' }[x.state]}</span><small>{x.message}</small></td>
            </tr>))}</tbody>
        </table></div>
      )}
      {phase === 'posting' && !busy && postings.some((x) => x.state === 'problem') && (
        <div className="row">
          {postings.some((x) => x.state === 'ready') && <button className="primary" onClick={() => setConfirm(true)}>Send the {postings.filter((x) => x.state === 'ready').length} that passed</button>}
          <button onClick={() => void close(postings)}>Finish without sending</button>
        </div>
      )}

      {savedNote && phase === 'review' && <p className="alert good" role="status">{savedNote}</p>}

      {phase === 'done' && (
        <div className="alert good" role="status"><ul>{summary.map((s) => <li key={s}>{s}</li>)}</ul>
          <div className="row"><button onClick={() => void exportRun()} title="The statement, what is in Tally and your decisions, as a spreadsheet made here in your browser.">Download for the auditor</button>
            <button onClick={() => void start()}>Reconcile again</button></div></div>
      )}

      {confirm && <Approve company={company.name} bank={bank.name} rows={postings.filter((x) => x.state === 'ready').map((x) => ({ x, text: x.text }))}
        close={() => setConfirm(false)} approve={() => void post()} />}
    </section>
  );
}

const MARK = { true: ['✓', 'found'], false: ['✗', 'found nothing'], null: ['·', ''] } as const;

/**
 * "How it decided": every step the app took for an item, from the exact match to the checker, each with what it found or why not. Closed
 * until asked for. Built for this run only (server/reconcile/categories/flow.ts): never saved.
 */
export function HowItDecided({ trail }: { trail: NonNullable<Item['found']>['trail'] }) {
  if (!trail.length) return null;
  return (
    <details className="recon-how">
      <summary>How it decided</summary>
      <ol>
        {trail.map((t, i) => {
          const [mark, said] = MARK[String(t.ok) as 'true' | 'false' | 'null'];
          return (
            <li key={i} className={t.ok === true ? 'ok' : t.ok === false ? 'no' : ''}>
              {trail[i - 1]?.stage !== t.stage && <span className="stage">{t.stage}</span>}
              <span className="step"><span className="tick" aria-label={said || undefined} aria-hidden={said ? undefined : true}>{mark}</span><span>{t.text}</span></span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

function ItemRow({ it, choice, set, line, entry, placeOf, amount, describe, ledgers, bank }: {
  it: Item & { before: Before; saved: Saved }; choice: Choice | null; set: (c: Choice | null) => void; line?: Suggested; entry?: Entry; placeOf: (row: number) => string;
  amount: React.ReactNode; describe: (p: Proposal) => string; ledgers: Ledger[]; bank: Ledger;
}) {
  const options = [...(it.proposal ? [{ proposal: it.proposal, reason: '' }] : []), ...it.alternatives];
  const picked = choice?.choice === 'accept' ? choice.proposal : null;
  const same = (a: Proposal | null, b: Proposal | null) => JSON.stringify(a) === JSON.stringify(b);
  // A line with nothing to offer: the person chooses the other side, as on the lines.
  const own = line && !options.some((o) => o.proposal.action === 'post') && it.group !== 'matched';
  const type = line?.direction === 'in' ? 'Receipt' : 'Payment';
  const counter = ledgers.filter((l) => l.group !== 'Primary' && l.kind === 'other');
  return (
    <li className={`recon-item ${choice?.choice ?? 'open'}`}>
      <div className="what">
        <span className="nowrap">{line ? <>{showDate(line.date)} <small>{placeOf(line.row)}</small></> : entry ? <>{showDate(entry.date)} <small>{entry.type} {entry.number}</small></> : null}</span>
        <span className="narration">{line ? line.narration : entry ? `${entry.others.join(', ')}${entry.narration ? ` · ${entry.narration}` : ''}` : ''}</span>
        {amount}
      </div>
      <p className="recon-why">{it.confidence && <span className={it.confidence === 'high' ? 'pill good' : it.confidence === 'medium' ? 'pill' : 'pill warn'} title="How sure the app is, from the evidence">{CONFIDENCE[it.confidence]}</span>} {it.reason}</p>
      {it.found && it.found.category !== 'none' && !it.found.leftOut && <p className="recon-found">Found by: {foundBy(it.found)}</p>}
      {it.found && <HowItDecided trail={it.found.trail} />}
      {it.before && !it.saved && <p className="hint">Last time: {LAST[it.before.decision] ?? it.before.decision}.</p>}
      <div className="choices" role="radiogroup" aria-label={`What this is, ${line ? placeOf(line.row) : entry?.number ?? ''}`}>
        {options.map((o, i) => (
          <label key={i}><input type="radio" name={`c-${it.id}`} checked={same(picked, o.proposal)} onChange={() => set({ choice: 'accept', proposal: o.proposal })} />
            <span>{describe(o.proposal)}{o.reason && <small> · {o.reason}</small>}</span></label>
        ))}
        {own && (
          <span className="own"><span>New {type.toLowerCase()}:</span>
            <LedgerPicker field={`recon-${it.id}`} label={`Other side, ${placeOf(line.row)}`} inRow ledgers={counter} value={picked?.action === 'post' ? picked.counterGuid : ''}
              onChange={(g) => set(g ? { choice: 'accept', proposal: { action: 'post', type, counterGuid: g, bills: [] } } : null)} /></span>
        )}
        {it.group !== 'matched' && <label><input type="radio" name={`c-${it.id}`} checked={!choice || choice.choice === 'leave'} onChange={() => set({ choice: 'leave', proposal: null })} /><span>Leave for later</span></label>}
        {it.proposal && it.group !== 'matched' && <label><input type="radio" name={`c-${it.id}`} checked={choice?.choice === 'reject'} onChange={() => set({ choice: 'reject', proposal: null })} /><span>None of these: the suggestion is wrong</span></label>}
        {it.group === 'matched' && <label><input type="checkbox" checked={choice?.choice === 'accept'} onChange={(e) => set(e.target.checked ? { choice: 'accept', proposal: it.proposal } : { choice: 'reject', proposal: null })} /><span>Same payment in {bank.name}</span></label>}
      </div>
    </li>
  );
}

/** What "Ask the AI" sends, said before anything is sent (agreed with the user, docs/RECONCILE_PLAN.md phase 3). */
function AskBox({ ai, count, busy, ask }: { ai: { name: string; agent: boolean } | null; count: number; busy: boolean; ask: () => void }) {
  if (!ai) return <p className="hint">An AI can look into these lines once you choose Claude or Groq and add your key in Settings.</p>;
  if (!ai.agent) return <p className="hint">The AI agent for these lines works with Claude or Groq, which can use tools. {ai.name} cannot yet: choose one of them in Settings.</p>;
  return (
    <div className="alert plain recon-ask">
      <p>{ai.name} can look into {count === 1 ? 'this line' : `these ${count} lines`}, one at a time, and suggest what each is. For each line it is sent the date, the amount and the
        narration with long numbers hidden; and, when it asks, what the app finds in your books: ledger names, open bills with their amounts, entries in Tally near that
        amount and date, and the ledgers you chose before for similar payee words. The app checks every suggestion, and you decide. Nothing is changed in Tally.</p>
      <button disabled={busy} onClick={ask}>Ask {ai.name} about {count === 1 ? 'this line' : `these ${count} lines`}</button>
    </div>
  );
}

function Approve({ company, bank, rows, close, approve }: {
  company: string; bank: string; rows: { x: Posting; text: string }[]; close: () => void; approve: () => void;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!el.current!.open) el.current!.showModal(); }, []);
  const warnings = rows.flatMap((r) => r.x.issues.filter((i) => i.level === 'warning').map((i) => i.message));
  return (
    <dialog ref={el} aria-label="Approve these vouchers" onClose={close}>
      <h2>{(() => {
        const count = (k: Posting['kind']) => rows.filter((r) => r.x.kind === k).length;
        const n = count('post'), d = count('bankDate'), c = count('correct'), r = count('remove');
        const parts = [n && `post ${n} voucher${n === 1 ? '' : 's'}`, d && `set ${d} bank date${d === 1 ? '' : 's'}`, c && `correct ${c} entr${c === 1 ? 'y' : 'ies'}`, r && `delete ${r} entr${r === 1 ? 'y' : 'ies'}`].filter(Boolean) as string[];
        const said = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
        return `${said.charAt(0).toUpperCase()}${said.slice(1)} in Tally?`;
      })()}</h2>
      <dl className="facts"><div><dt>Company</dt><dd>{company}</dd></div><div><dt>Bank ledger</dt><dd>{bank}</dd></div></dl>
      <div className="sheet"><table>
        <thead><tr><th>Date</th><th>Voucher</th><th className="num">Amount</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.x.id}><td className="nowrap">{showDate(r.x.date)}</td><td>{r.text}</td><td className="num">{money(r.x.paise)}</td></tr>)}</tbody>
      </table></div>
      {warnings.length > 0 && <ul className="alert warn">{warnings.slice(0, 8).map((w) => <li key={w}>{w}</li>)}</ul>}
      {rows.some((r) => r.x.kind === 'bankDate' || r.x.kind === 'correct') && <p className="hint">A bank date or a corrected amount is a change of that voucher in Tally: it is sent with everything else in it as Tally has it now, and read back.</p>}
      {rows.some((r) => r.x.kind === 'remove') && <p className="alert warn">A deleted voucher cannot be brought back from here. Check that it really was entered twice.</p>}
      <p>They are sent one at a time. If Tally refuses one or does not answer, the rest are not sent.</p>
      <div className="row"><button onClick={() => el.current!.close()}>Back</button><button className="primary" autoFocus onClick={approve}>Approve and send {rows.length}</button></div>
    </dialog>
  );
}

type Run = { id: number; periodFrom: string; periodTo: string; started: number; closed: number | null; items: number; undecided: number; accepted: number; changed: number; rejected: number; pending: number; posted: number; cleared: number; failed: number };
type TrailRow = { id: number; at: number; item: string; category: string; method?: string; confidence?: string; proposal: unknown; evidence?: string; decision: string; detail?: string };

/** Earlier reconciliations of one bank ledger, from the audit trail: each at a glance, and its trail as a file for the auditor. */
export function ReconcileHistory({ company, bank }: { company: OpenCompany; bank: Ledger }) {
  const [data, setData] = useState<{ runs: Run[]; record: { high: number; kept: number } } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(0);
  /** One run's steps, shown under the list. */
  const [shown, setShown] = useState<{ run: Run; steps: StepView[] } | null>(null);
  const q = `company=${encodeURIComponent(company.guid)}&bank=${encodeURIComponent(bank.guid)}`;
  useEffect(() => {
    let live = true;
    setData(null); setError('');
    api<{ runs: Run[]; record: { high: number; kept: number } }>(`reconcile/runs?${q}`).then((d) => { if (live) setData(d); }, (e) => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [q]);
  if (error) return <p className="alert warn">The earlier reconciliations could not be read: {error}</p>;
  if (!data?.runs.length) return null;

  async function showSteps(r: Run) {
    if (shown?.run.id === r.id) { setShown(null); return; }
    setError('');
    try { setShown({ run: r, steps: (await api<{ steps: StepView[] }>(`reconcile/steps?${q}&run=${r.id}`)).steps }); } catch (e) { setError((e as Error).message); }
  }
  async function download(r: Run) {
    setBusy(r.id); setError('');
    try {
      const t = await api<{ run: Run; trail: TrailRow[]; entries: Record<string, string>; ledgers: Record<string, string>; billWise: string[]; named: boolean }>(`reconcile/trail?${q}&run=${r.id}`);
      const entry = (g: string) => t.entries[g] ?? 'an entry no longer in this period in Tally';
      const ledger = (g: string) => t.ledgers[g] ?? 'a ledger no longer in the company';
      const rows: (string | number | null)[][] = [
        ['Bank reconciliation: audit trail'], ['Company', company.name], ['Bank ledger', bank.name], ['Statement period', plainDate(r.periodFrom), plainDate(r.periodTo)],
        ['Started', new Date(r.started).toLocaleString('en-IN')], ['Closed', r.closed ? new Date(r.closed).toLocaleString('en-IN') : 'Not yet'],
        ...(t.named ? [] : [['Tally could not be read, so entries are shown by their ID']]),
        ['The statement itself is not kept by the app: its lines are shown by row number. Entries and ledgers are named as Tally has them now.'], [],
        ['When', 'Item', 'Found as', 'How found', 'How sure', 'Step', 'What', 'Evidence from Tally', 'Detail'],
      ];
      for (const x of t.trail) {
        const p = x.proposal as Proposal | null;
        rows.push([new Date(x.at).toLocaleString('en-IN'), x.item.startsWith('row:') ? `Statement row ${x.item.slice(4)}` : t.named ? entry(x.item.slice(6)) : x.item.slice(6),
          x.category ? CATEGORY[x.category] ?? x.category : '', x.method ? methodOf(x.method) : '', x.confidence ? CONFIDENCE[x.confidence as keyof typeof CONFIDENCE] ?? x.confidence : '',
          STEP[x.decision] ?? x.decision, p ? describeProposal(p, t.named ? entry : (g) => g, t.named ? ledger : (g) => g, (g) => t.billWise.includes(g)) : '', x.evidence ?? '', x.detail ?? '']);
      }
      try {
        const s = (await api<{ steps: StepView[] }>(`reconcile/steps?${q}&run=${r.id}`)).steps;
        if (s.length) rows.push([], ...stepRows(s));
      } catch { /* the file is made without them */ }
      downloadCsv(fileName(bank.name, r.periodFrom, r.periodTo, 'Audit trail'), rows);
    } catch (e) { setError((e as Error).message); } finally { setBusy(0); }
  }

  const { high, kept } = data.record;
  return (
    <details className="recon-group recon-history">
      <summary><h3>Earlier reconciliations of {bank.name} <small>{data.runs.length}</small></h3></summary>
      {high > 0 && <p className="hint">Of the suggestions the app called likely, you kept {kept} of {high} as they were.{high >= 20 && kept / high < 0.95 ? ' Some ways of finding are now marked Check until that improves.' : ''}</p>}
      <div className="sheet"><table>
        <thead><tr><th>Statement</th><th>State</th><th>Decisions</th><th>In Tally</th><th>File</th></tr></thead>
        <tbody>{data.runs.map((r) => (
          <tr key={r.id}>
            <td className="nowrap">{showDate(r.periodFrom)} to {showDate(r.periodTo)}</td>
            <td>{r.closed ? <span className="pill good">Finished {new Date(r.closed).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span> : <span className="pill">Not finished</span>}</td>
            <td>{[r.accepted && `${r.accepted} accepted`, r.changed && `${r.changed} changed`, r.rejected && `${r.rejected} rejected`, r.pending && `${r.pending} left for later`, r.undecided && `${r.undecided} not looked at`].filter(Boolean).join(', ') || 'None yet'}</td>
            <td>{[r.cleared && `${r.cleared} matched`, r.posted && `${r.posted} posted`, r.failed && `${r.failed} not done`].filter(Boolean).join(', ') || '—'}</td>
            <td><div className="run-files">
              <button disabled={busy === r.id} onClick={() => void download(r)}>{busy === r.id ? 'Preparing…' : 'Audit trail'}</button>
              <button aria-pressed={shown?.run.id === r.id} onClick={() => void showSteps(r)}>Steps</button>
            </div></td>
          </tr>))}</tbody>
      </table></div>
      {shown && <div className="recon-steps">
        <h4>Steps of {showDate(shown.run.periodFrom)} to {showDate(shown.run.periodTo)} <button className="quiet" onClick={() => setShown(null)}>Close</button></h4>
        {shown.steps.length ? <StepList steps={shown.steps} /> : <p className="empty">No steps were kept for this run: it was made before the app kept them.</p>}
      </div>}
      {!data.runs.every((r) => r.closed) && <p className="hint">To go on with one not finished, choose the same statement file again and press Reconcile with Tally.</p>}
    </details>
  );
}
