// Bank reconciliation as a LangGraph workflow (docs/RECONCILE_PLAN.md, Part A). The order of the steps is fixed here, never chosen by an AI:
//   load → exact → sort → resolve (one branch per item left) → check → review (waits for the person) → close (waits for what was posted) → END
// Phase 1 has no AI at all: every suggestion comes from plain code and the person's own decisions, and the checker verifies each before
// it is shown. The graph's state lives in memory only (MemorySaver): the statement is never written anywhere. What is kept is the audit
// trail and the decisions, by row number and Tally GUID (knowledge/db.ts), so the same file chosen again picks up where the person left off.
import { Annotation, Command, END, interrupt, MemorySaver, Send, START, StateGraph } from '@langchain/langgraph';
import { meantOf } from '../assistant/meaning.ts';
import type { Line } from '../bank/lines.ts';
import type { Closeness } from '../knowledge/db.ts';
import type { BankType, Suggested } from '../bank/suggest.ts';
import type { Bill, Ledger } from '../tally/client.ts';
import { billCombinations, duplicates, exactMatch, partOf, pending, typos, type Book } from './match.ts';

export type Confidence = 'high' | 'medium' | 'low';
/** What the app proposes for an item. `clear`: the line and the entry are the same payment (Tally's Bank Date is set once that request is checked). */
export type Proposal =
  | { action: 'clear'; guid: string }
  | { action: 'post'; type: BankType; counterGuid: string; bills: { name: string; paise: number }[] }
  | { action: 'correct'; guid: string; paise: number }
  | { action: 'remove'; guid: string }
  | { action: 'pending'; guid: string };
export type Category = 'exact' | 'unrecorded' | 'lump' | 'part' | 'typo' | 'duplicate' | 'pending' | 'tie' | 'unknown' | 'date';
export type Item = {
  /** "row:N" for a statement line, "tally:GUID" for an entry in Tally the statement does not show. */
  id: string; row: number | null; guid: string | null;
  /** matched: exact, confirm all at once. suggested: one proposal to accept or change. unsure: options only. tally: in Tally, not on the statement. */
  group: 'matched' | 'suggested' | 'unsure' | 'tally';
  category: Category; proposal: Proposal | null; confidence: Confidence | null; method: string;
  /** One line, from facts the checker verified. `evidence` is the same with Tally's data only, for the audit trail. */
  reason: string; evidence: string;
  alternatives: { proposal: Proposal; reason: string }[];
};

/** What the graph is given by the route: the statement's lines (in memory only) and what was read from Tally for them. */
export type Loaded = {
  lines: Line[]; ledgers: Ledger[]; bank: Ledger; book: Book[]; suggested: Suggested[];
  /** Open bills by party at the end of the period: owed to us (receipts) and owed by us (payments). */
  receivable: Bill[]; payable: Bill[]; periodTo: string;
  /** Ways of finding that the person's own record says are not sure enough to call likely (trail.ts `lowered`): kept, out of how many. */
  lowered?: Map<string, { high: number; kept: number }>;
  /** For lines nothing placed: how close each ledger is in meaning to the line's payee words (assistant/meaning.ts). Absent when that is off. */
  meant?: Map<number, Closeness[]>;
};

const State = Annotation.Root({
  loaded: Annotation<Loaded>({ reducer: (_a, b) => b }),
  matched: Annotation<Item[]>({ reducer: (_a, b) => b, default: () => [] }),
  work: Annotation<Loaded & { tieRows: Map<number, string[]>; leftLines: Line[]; leftBook: Book[]; matchedBook: Book[] }>({ reducer: (_a, b) => b }),
  items: Annotation<Item[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  checked: Annotation<Item[]>({ reducer: (_a, b) => b, default: () => [] }),
  decisions: Annotation<Decided[]>({ reducer: (_a, b) => b, default: () => [] }),
  results: Annotation<Applied[]>({ reducer: (_a, b) => b, default: () => [] }),
});
type S = typeof State.State;
/** What the person chose for an item on the review screen. */
export type Decided = { id: string; choice: 'accept' | 'reject' | 'leave'; proposal: Proposal | null };
/** What happened when it was carried out: a voucher posted through the approval steps, or not. */
export type Applied = { id: string; outcome: 'posted' | 'failed' | 'cleared' | 'pending'; detail: string };

const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const blank = (id: string, row: number | null, guid: string | null): Item => ({ id, row, guid, group: 'unsure', category: 'unknown', proposal: null, confidence: null, method: '', reason: '', evidence: '', alternatives: [] });

/** How sure a suggestion from the bank import's own suggest() is: the person's rule or their own sure decisions are high; names and keywords medium. */
function confidenceOf(s: Suggested): Confidence {
  if ((s.how === 'rule' || s.how === 'learned') && s.sureEnough) return 'high';
  if (s.how === 'shared' || s.how === 'ai') return 'low';
  return 'medium';
}
const lower = (a: Confidence, b: Confidence): Confidence => (a === 'low' || b === 'low' ? 'low' : a === 'medium' || b === 'medium' ? 'medium' : 'high');

/** One statement line no entry in Tally matched exactly. Code only. */
export function resolveLine(row: number, w: S['work']): Item {
  const line = w.leftLines.find((l) => l.row === row)!;
  const it = blank(`row:${row}`, row, null);
  const ties = w.tieRows.get(row);
  if (ties) {
    return { ...it, category: 'tie', method: 'exact', reason: `${ties.length} entries in Tally fit equally. Choose the one this is.`, evidence: `${ties.length} entries of the same amount within 3 days`,
      alternatives: ties.map((guid) => { const b = w.leftBook.find((x) => x.guid === guid)!; return { proposal: { action: 'clear', guid }, reason: `${b.type} ${b.number}, ${b.others[0] ?? ''}, ${b.date.slice(6)}-${b.date.slice(4, 6)}` }; }) };
  }
  const slip = typos([line], w.leftBook)[0];
  if (slip) {
    const b = w.leftBook.find((x) => x.guid === slip.guid)!;
    return { ...it, group: 'suggested', category: 'typo', proposal: { action: 'correct', guid: slip.guid, paise: line.paise }, confidence: 'medium', method: 'typo',
      reason: `${slip.why}. Correct ${b.type} ${b.number} to the bank's amount.`, evidence: `${b.type} ${b.number}: ${rupees(b.paise)} in Tally, ${slip.kind === 'swapped' ? 'two digits swapped' : 'one digit different'}` };
  }
  const found = w.suggested.find((x) => x.row === row);
  if (!found || found.state === 'date') return { ...it, category: 'date', reason: found?.note || 'Tally will not take this date.', evidence: 'Date not allowed' };
  let s = found;
  let how: string = s.how;
  if (!s.counterGuid) {
    // Last, by meaning: never more than low, so never ticked, and the person checks it.
    const type = line.direction === 'in' ? 'Receipt' : 'Payment';
    const m = meantOf(w.meant?.get(row), w.ledgers.filter((l) => l.kind === 'other' && l.group !== 'Primary'));
    if (m?.pick) { s = { ...s, type, counterGuid: m.pick.guid, note: `Closest by meaning to what the narration says: ${m.pick.name}. Check it.` }; how = 'meaning'; }
    else if (m) {
      return { ...it, method: 'meaning', reason: `Nothing in Tally or in what you taught the app says who this is. Close by meaning: ${m.choices.map((l) => l.name).join(', ')}. Choose one.`,
        evidence: `close by meaning: ${m.choices.map((l) => l.name).join(', ')}`, alternatives: m.choices.map((l) => ({ proposal: { action: 'post', type, counterGuid: l.guid, bills: [] }, reason: 'Close by meaning' })) };
    }
  }
  if (!s.counterGuid) return { ...it, reason: s.note || 'Nothing in Tally or in what you taught the app says who this is. Choose the ledger.', evidence: s.note ? s.how : 'nothing found' };
  const ledger = w.ledgers.find((l) => l.guid === s.counterGuid)!;
  let conf: Confidence = how === 'meaning' ? 'low' : confidenceOf(s);
  const post = (bills: { name: string; paise: number }[] = []): Proposal => ({ action: 'post', type: s.type, counterGuid: s.counterGuid, bills });
  const base = { ...it, group: 'suggested' as const, method: how, confidence: conf };
  const said = s.note || `${ledger.name}, from its name in the narration.`;
  /** The ledger's name once: the note often starts with it already. */
  const who = said.includes(ledger.name) ? said.replace(/\.$/, '') : `${ledger.name}: ${said.replace(/\.$/, '')}`;
  if (ledger.billWise && s.type !== 'Contra') {
    const bills = (s.type === 'Receipt' ? w.receivable : w.payable).filter((b) => b.party === ledger.name);
    const combos = billCombinations(line.paise, bills);
    if (combos.length) {
      conf = lower(conf, combos.length === 1 && combos[0].less === 0 ? 'high' : 'medium');
      const [best, ...rest] = combos;
      const settle = (c: typeof best) => c.bills.map((b, i) => ({ name: b.name, paise: i === c.bills.length - 1 ? b.paise - Math.max(0, c.less) : b.paise }));
      return { ...base, category: best.bills.length > 1 ? 'lump' : 'unrecorded', confidence: conf, method: `${how}+bills`, proposal: post(settle(best)),
        reason: `${who}. ${best.why}.${rest.length ? ` ${rest.length} other way${rest.length === 1 ? '' : 's'} to settle it below.` : ''}`,
        evidence: `${ledger.name} (${how}); ${best.why}`, alternatives: [...rest.map((c) => ({ proposal: post(settle(c)), reason: c.why })), { proposal: post(), reason: '' }] };
    }
    const parts = partOf(line.paise, bills);
    if (parts.length) {
      return { ...base, category: 'part', confidence: lower(conf, 'medium'), method: `${how}+bills`, proposal: post([{ name: parts[0].name, paise: line.paise }]),
        reason: `${who}. ${parts[0].why}.`, evidence: `${ledger.name} (${how}); ${parts[0].why}`,
        alternatives: [...parts.slice(1).map((p) => ({ proposal: post([{ name: p.name, paise: line.paise }]), reason: p.why })), { proposal: post(), reason: '' }] };
    }
  }
  return { ...base, category: 'unrecorded', proposal: post(), reason: `Not in Tally. ${who}.`, evidence: `${ledger.name} (${how})` };
}

/** One entry in Tally the statement does not show: a duplicate of one it does, or pending. */
export function resolveEntry(guid: string, w: S['work']): Item {
  const it = blank(`tally:${guid}`, null, guid);
  const b = w.leftBook.find((x) => x.guid === guid)!;
  const dup = duplicates([b], w.matchedBook)[0];
  if (dup) return { ...it, group: 'suggested', category: 'duplicate', proposal: { action: 'remove', guid }, confidence: 'medium', method: 'duplicate', reason: `${dup.why}. Likely entered twice.`, evidence: dup.why };
  const p = pending([b], w.periodTo)[0];
  return { ...it, group: 'tally', category: 'pending', proposal: { action: 'pending', guid }, confidence: p.likely ? 'high' : 'low', method: 'pending', reason: p.why, evidence: `${b.type} ${b.number}: ${p.why}` };
}

/** The checker: a proposal is shown only if the books bear it out. One that does not is dropped, and the item asks the person instead. */
export function check(items: Item[], w: Loaded): Item[] {
  const used = new Map<string, number>();
  for (const it of items) if (it.proposal?.action === 'clear') used.set(it.proposal.guid, (used.get(it.proposal.guid) ?? 0) + 1);
  const why = (p: Proposal, it: Item): string => {
    if (p.action === 'post') {
      const ledger = w.ledgers.find((l) => l.guid === p.counterGuid);
      if (!ledger || ledger.guid === w.bank.guid) return 'the ledger is not in the company';
      const line = w.lines.find((l) => l.row === it.row);
      if (!line) return 'the line is not on the statement';
      const open = (p.type === 'Receipt' ? w.receivable : w.payable).filter((b) => b.party === ledger.name);
      for (const b of p.bills) {
        const bill = open.find((x) => x.name === b.name);
        if (!bill) return `bill ${b.name} is not open`;
        if (b.paise > bill.due || b.paise <= 0) return `bill ${b.name} has only ${rupees(bill.due)} due`;
      }
      if (p.bills.reduce((s, b) => s + b.paise, 0) > line.paise) return 'the bills come to more than the amount';
      return '';
    }
    if (!w.book.some((b) => b.guid === p.guid)) return 'the entry is not in Tally';
    if (p.action === 'clear' && (used.get(p.guid) ?? 0) > 1) return 'two lines would clear the same entry';
    return '';
  };
  // An entry a line's proposal or choices already point at (a typo to correct, one of a tie) is not shown again as missing from the statement.
  const claimed = new Set(items.filter((it) => it.row != null).flatMap((it) => [it.proposal, ...it.alternatives.map((a) => a.proposal)])
    .flatMap((p) => (p && p.action !== 'post' ? [p.guid] : [])));
  return items.filter((it) => !(it.row == null && it.guid && claimed.has(it.guid))).map((it) => {
    const alternatives = it.alternatives.filter((a) => !why(a.proposal, it));
    if (!it.proposal) return { ...it, alternatives };
    const wrong = why(it.proposal, it);
    const record = it.confidence === 'high' ? w.lowered?.get(it.method) : undefined;
    if (!wrong && record) {
      const note = `you kept ${record.kept} of the last ${record.high} suggestions found this way`;
      return { ...it, alternatives, confidence: 'medium' as const, reason: `${it.reason}. Check it: ${note}`, evidence: `${it.evidence} (check: ${note})` };
    }
    if (!wrong) return { ...it, alternatives };
    return { ...it, group: it.group === 'tally' ? 'tally' : 'unsure', proposal: null, confidence: null, alternatives, reason: `Checked and left out: ${wrong}. ${it.reason}`, evidence: `dropped: ${wrong}` };
  });
}

/** The workflow, with its own memory of runs in progress. `record` writes the audit trail; it is the only thing that leaves memory. */
export function reconcileGraph(record: (runId: number, s: { items: Item[]; decisions: Decided[]; results: Applied[] }) => void) {
  const graph = new StateGraph(State)
    .addNode('exact', (s: S) => {
      const x = exactMatch(s.loaded.lines, s.loaded.book);
      const matched = x.matched.map((m): Item => {
        const b = s.loaded.book.find((y) => y.guid === m.guid)!;
        return { ...blank(`row:${m.row}`, m.row, m.guid), group: 'matched', category: 'exact', proposal: { action: 'clear', guid: m.guid }, confidence: 'high', method: 'exact',
          reason: `${m.why}: ${b.type} ${b.number}, ${b.others[0] ?? ''}${b.bankDate ? `. Bank Date in Tally: ${b.bankDate.slice(6)}-${b.bankDate.slice(4, 6)}` : ''}`, evidence: `${m.why}: ${b.type} ${b.number}` };
      });
      const matchedBook = s.loaded.book.filter((b) => x.matched.some((m) => m.guid === b.guid));
      return { matched, work: { ...s.loaded, tieRows: new Map(x.ties.map((t) => [t.row, t.guids])), leftLines: x.lines, leftBook: x.book, matchedBook } };
    })
    .addNode('resolve', (u: { kind: 'line' | 'entry'; key: number | string; work: S['work'] }) =>
      ({ items: [u.kind === 'line' ? resolveLine(u.key as number, u.work) : resolveEntry(u.key as string, u.work)] }))
    .addNode('check', (s: S) => ({ checked: check([...s.matched, ...s.items], s.loaded) }))
    .addNode('review', (s: S) => {
      const decisions = interrupt({ step: 'review', items: s.checked }) as Decided[];
      return { decisions };
    })
    .addNode('close', (s: S) => {
      const results = interrupt({ step: 'apply', decisions: s.decisions }) as Applied[];
      return { results };
    })
    .addEdge(START, 'exact')
    // One branch per item left: each is resolved on its own, so one item's details never reach another's.
    .addConditionalEdges('exact', (s: S) => {
      const sends = [...s.work.leftLines.map((l) => new Send('resolve', { kind: 'line', key: l.row, work: s.work })),
        ...s.work.leftBook.filter((b) => b.date <= s.work.periodTo).map((b) => new Send('resolve', { kind: 'entry', key: b.guid, work: s.work }))];
      return sends.length ? sends : 'check';
    }, ['resolve', 'check'])
    .addEdge('resolve', 'check')
    .addEdge('check', 'review')
    .addEdge('review', 'close')
    .addEdge('close', END);
  const memory = new MemorySaver();
  const app = graph.compile({ checkpointer: memory });
  const cfg = (thread: string) => ({ configurable: { thread_id: thread } });
  return {
    /** Runs the fixed steps on a freshly read statement, up to the review. A run already open on this thread starts again from the file. */
    async start(thread: string, loaded: Loaded, on: (node: 'exact' | 'resolve' | 'check' | 'review', ms: number, n: number) => void = () => {}): Promise<Item[]> {
      await memory.deleteThread(thread);
      // Streamed node by node, so each fixed step is timed as it finishes (reconcile/steps.ts). The branches of "resolve" run together and are
      // counted as one step.
      let t = Date.now(), resolving = 0, resolved = 0;
      const flush = () => { if (resolving) { on('resolve', resolved - t, resolving); t = resolved; resolving = 0; } };
      for await (const chunk of await app.stream({ loaded }, { ...cfg(thread), streamMode: 'updates' })) {
        const now = Date.now();
        for (const [node, update] of Object.entries(chunk as Record<string, any>)) {
          if (node === 'resolve') { resolving++; resolved = now; continue; }
          flush();
          if (node === 'exact') on('exact', now - t, update?.matched?.length ?? 0);
          else if (node === 'check') on('check', now - t, (update?.checked as Item[] | undefined)?.filter((it) => it.evidence.startsWith('dropped:')).length ?? 0);
          else if (node === '__interrupt__') on('review', 0, 0);
          t = now;
        }
      }
      flush();
      return (await app.getState(cfg(thread))).values.checked as Item[];
    },
    async items(thread: string): Promise<Item[] | null> {
      const st = await app.getState(cfg(thread));
      return st.next.length ? (st.values.checked as Item[]) : null;
    },
    /** What the run was given, while it waits for the review: what the agent's tools may read (agent.ts). */
    async loaded(thread: string): Promise<Loaded | null> {
      const st = await app.getState(cfg(thread));
      return st.next.includes('review') ? (st.values.loaded as Loaded) : null;
    },
    /**
     * Items the agent looked at, each already through the checker, put in place of the ones it was asked about. The run still waits for the
     * review, so what the person then decides is recorded against these.
     */
    async amend(thread: string, changed: Item[]) {
      const st = await app.getState(cfg(thread));
      if (!st.next.includes('review')) throw new Error('This reconciliation is not waiting for a review. Choose the statement again.');
      const by = new Map(changed.map((it) => [it.id, it]));
      await app.updateState(cfg(thread), { checked: (st.values.checked as Item[]).map((it) => by.get(it.id) ?? it) });
    },
    /** The person's choices: the run moves on to carrying them out. */
    async review(thread: string, runId: number, decisions: Decided[]) {
      const st = await app.getState(cfg(thread));
      if (!st.next.includes('review')) throw new Error('This reconciliation is not waiting for a review. Choose the statement again.');
      await app.invoke(new Command({ resume: decisions }), cfg(thread));
      record(runId, { items: st.values.checked as Item[], decisions, results: [] });
    },
    /** What was posted or left: the run ends and is recorded. */
    async close(thread: string, runId: number, results: Applied[]) {
      const st = await app.getState(cfg(thread));
      if (!st.next.includes('close')) throw new Error('This reconciliation is not waiting to be closed. Choose the statement again.');
      await app.invoke(new Command({ resume: results }), cfg(thread));
      record(runId, { items: [], decisions: [], results });
      await memory.deleteThread(thread);
    },
    forget: (thread: string) => memory.deleteThread(thread),
  };
}
