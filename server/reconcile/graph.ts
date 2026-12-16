// Bank reconciliation as a LangGraph workflow (docs/RECONCILE_PLAN.md, Part A). The order of the steps is fixed here, never chosen by an AI:
//   load → exact → sort → resolve (one branch per item left) → check → review (waits for the person) → close (waits for what was posted) → END
// Phase 1 has no AI at all: every suggestion comes from plain code and the person's own decisions, and the checker verifies each before
// it is shown. The graph's state lives in memory only (MemorySaver): the statement is never written anywhere. What is kept is the audit
// trail and the decisions, by row number and Tally GUID (knowledge/db.ts), so the same file chosen again picks up where the person left off.
import { randomUUID } from 'node:crypto';
import { Annotation, Command, END, interrupt, MemorySaver, Send, START, StateGraph } from '@langchain/langgraph';
import type { Line } from '../bank/lines.ts';
import type { Closeness } from '../knowledge/db.ts';
import type { BankType, Suggested } from '../bank/suggest.ts';
import type { Bill, Ledger } from '../tally/client.ts';
import { exactMatch, type Book } from './match.ts';
import { settle } from './categories/flow.ts';
import { blank, rupees, type Found, type Shape, type Subject, type Work } from './categories/kit.ts';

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
  /** How it was settled: which category and strategy (categories/flow.ts). Shown on the screen and in the live steps, not kept. */
  found?: Found;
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
  /** The key of the run's work in `works` (reconcileGraph): only the key is in the state, so the branches do not each carry a copy. */
  work: Annotation<string>({ reducer: (_a, b) => b, default: () => '' }),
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
    // The checker's word, as the last step of "How it decided".
    const checked = (ok: boolean, text: string, leftOut?: string) => (it.found ? { found: { ...it.found, trail: [...it.found.trail, { stage: 'Checked', ok, text }], ...(leftOut ? { leftOut } : {}) } } : {});
    if (!it.proposal) return { ...it, alternatives };
    const wrong = why(it.proposal, it);
    const record = it.confidence === 'high' ? w.lowered?.get(it.method) : undefined;
    const passed = 'Everything it names is in Tally, as it says';
    if (!wrong && record) {
      const note = `you kept ${record.kept} of the last ${record.high} suggestions found this way`;
      return { ...it, alternatives, confidence: 'medium' as const, reason: `${it.reason}. Check it: ${note}`, evidence: `${it.evidence} (check: ${note})`,
        ...checked(true, `${passed}. Lowered to "Check": ${note}`) };
    }
    if (!wrong) return { ...it, alternatives, ...checked(true, passed) };
    // Left out by the checker: what was found is kept for "How it decided", but it no longer says how what is shown was found.
    return { ...it, ...checked(false, `Left out: ${wrong}`, wrong), group: it.group === 'tally' ? 'tally' : 'unsure', proposal: null, confidence: null, alternatives, reason: `Checked and left out: ${wrong}. ${it.reason}`, evidence: `dropped: ${wrong}` };
  });
}

/** The exact matches, and the work the items left are settled with. Shared with the Playground's runs (server/playground/run.ts). */
export function exactStep(loaded: Loaded): { matched: Item[]; work: Work } {
  const x = exactMatch(loaded.lines, loaded.book);
  const matched = x.matched.map((m): Item => {
    const b = loaded.book.find((y) => y.guid === m.guid)!;
    return { ...blank(`row:${m.row}`, m.row, m.guid), group: 'matched', category: 'exact', proposal: { action: 'clear', guid: m.guid }, confidence: 'high', method: 'exact',
      reason: `${m.why}: ${b.type} ${b.number}, ${b.others[0] ?? ''}${b.bankDate ? `. Bank Date in Tally: ${b.bankDate.slice(6)}-${b.bankDate.slice(4, 6)}` : ''}`, evidence: `${m.why}: ${b.type} ${b.number}` };
  });
  const matchedBook = loaded.book.filter((b) => x.matched.some((m) => m.guid === b.guid));
  return { matched, work: { ...loaded, tieRows: new Map(x.ties.map((t) => [t.row, t.guids])), leftLines: x.lines, leftBook: x.book, matchedBook } };
}

/** The items left after the exact matches, each settled on its own: the statement's lines, then Tally's entries up to the period's end. */
export const subjectsOf = (w: Work): Subject[] => [
  ...w.leftLines.map((line): Subject => ({ kind: 'line', row: line.row, line, party: null })),
  ...w.leftBook.filter((b) => b.date <= w.periodTo).map((entry): Subject => ({ kind: 'entry', guid: entry.guid, entry })),
];

/** The workflow, with its own memory of runs in progress. `record` writes the audit trail; it is the only thing that leaves memory. */
export function reconcileGraph(record: (runId: number, s: { items: Item[]; decisions: Decided[]; results: Applied[] }) => void) {
  /**
   * The work of each run being settled, by a key kept in the state. Passing the work itself to every branch made LangGraph keep a copy per item
   * (the time grew with the square of the statement); the branches now carry only the key. Each entry lives only while start() runs.
   */
  const works = new Map<string, Work>();
  /**
   * LangGraph starts every branch at once, and each item's graph is a couple of milliseconds of plain work: all together they would hold the
   * server for seconds. Items take turns instead, with a pause between each in which the server's other requests are answered.
   */
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
    const mine = turn.then(() => new Promise((ok) => setImmediate(ok))).then(f);
    turn = mine.catch(() => {});
    return mine;
  };
  const graph = new StateGraph(State)
    .addNode('exact', (s: S) => {
      const { matched, work } = exactStep(s.loaded);
      const key = randomUUID();
      works.set(key, work);
      return { matched, work: key };
    })
    // Each item is settled by its own graph, by category (categories/flow.ts).
    .addNode('resolve', async (u: { kind: 'line' | 'entry'; key: number | string; work: string }) => {
      const work = works.get(u.work)!;
      const subject: Subject = u.kind === 'line'
        ? { kind: 'line', row: u.key as number, line: work.leftLines.find((l) => l.row === u.key)!, party: null }
        : { kind: 'entry', guid: u.key as string, entry: work.leftBook.find((b) => b.guid === u.key)! };
      const { item, found } = await inTurn(() => settle(subject, work));
      return { items: [{ ...item, found }] };
    })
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
      const sends = subjectsOf(works.get(s.work)!).map((x) => new Send('resolve', { kind: x.kind, key: x.kind === 'line' ? x.row : x.guid, work: s.work }));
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
      works.delete((await app.getState(cfg(thread))).values.work as string);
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
    /** The fixed steps as LangGraph describes them, for drawing (server/playground/graphs.ts). */
    shape: () => app.getGraph() as unknown as Shape,
  };
}
