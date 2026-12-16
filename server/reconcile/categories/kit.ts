// What every category of the reconciliation graph is made of (docs/RECONCILE_PLAN.md, "As built (the graph by category)").
//
// An item left after the exact matches (a statement line, or an entry in Tally the statement does not show) is settled by its own small graph
// (flow.ts): the categories it could be are ranked, the two most likely are tried side by side, and the best answer wins; if neither finds
// one, the next two are tried. Each category is itself a subgraph: a chain of strategies, most certain first, that stops at the first one
// that finds something. Plain code only: no AI anywhere in here, and every answer still passes the checker (graph.ts) before it is shown.
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { Line } from '../../bank/lines.ts';
import type { Suggested } from '../../bank/suggest.ts';
import type { Ledger } from '../../tally/client.ts';
import type { Confidence, Item, Loaded } from '../graph.ts';
import type { Book } from '../match.ts';

/** What the run holds once the exact matches are made: everything a strategy may read. Nothing else, and nothing from Tally afresh. */
export type Work = Loaded & { tieRows: Map<number, string[]>; leftLines: Line[]; leftBook: Book[]; matchedBook: Book[] };

/** Who a statement line is with, as the party subgraph found it (party.ts). */
export type Party = {
  /** The bank import's suggestion for the line, with the ledger found (possibly by meaning). */
  s: Suggested; ledger: Ledger;
  /** How it was found, as the method recorded in the trail: suggest()'s `how`, or 'meaning'. Never change these words: trust records use them. */
  how: string; confidence: Confidence;
  /** The ledger's name with what said so, for the reason shown: "Sharma Traders, from its name in the narration". */
  who: string;
  /** The party strategy that found it, for "found by". */
  strategy: string;
};

/** The item being settled. A line carries its party once the party subgraph has run (null: nobody found, or the date is not allowed). */
export type Subject =
  | { kind: 'line'; row: number; line: Line; party: Party | null }
  | { kind: 'entry'; guid: string; entry: Book };

/**
 * One way of settling an item in a category. Returns the item as it should be shown, or, when it found nothing, why not in a sentence (or
 * null): the next is tried. `said` puts what it found in a sentence for "How it decided"; without it, the item's reason is used.
 */
export type Strategy = {
  key: string; label: string;
  /** What it looks for, in a sentence, for the Playground's drawing (server/playground/graphs.ts). */
  about: string;
  run: (x: Subject, w: Work) => Item | string | null; said?: (it: Item) => string;
};

export type CategoryKey = 'tie' | 'typo' | 'bills' | 'part' | 'unrecorded' | 'duplicate' | 'pending';
/**
 * A category: what it is called, which side it settles, a quick test of whether it could apply at all, and its strategies in order.
 * `possible` must be true whenever a strategy could find something: it only saves running the chain, it never decides an answer.
 */
export type Category = {
  key: CategoryKey; label: string; on: 'line' | 'entry'; possible: (x: Subject, w: Work) => boolean; strategies: Strategy[];
  /** Why it could not apply, in a few words, for "How it decided" when `possible` is false: "no open bills". */
  unlikely: (x: Subject, w: Work) => string;
};

/**
 * One step of "How it decided": the stage (the exact match, who it is with, a category, ...), whether it found something (true), found
 * nothing (false) or only says what happened (null), and a sentence. Names and amounts are in it: shown on screen only, never kept.
 */
export type Step = { stage: string; ok: boolean | null; text: string };
/**
 * How an item was settled, shown on the review screen and in the live steps. Not kept in the database. `leftOut`: the checker left the
 * proposal out (graph.ts check), so what was found is not what is shown.
 */
export type Found = { category: CategoryKey | 'none'; label: string; strategy: string; tried: string[]; rounds: number; ms: number; trail: Step[]; leftOut?: string };

export const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const blank = (id: string, row: number | null, guid: string | null): Item => ({ id, row, guid, group: 'unsure', category: 'unknown', proposal: null, confidence: null, method: '', reason: '', evidence: '', alternatives: [] });
export const lower = (a: Confidence, b: Confidence): Confidence => (a === 'low' || b === 'low' ? 'low' : a === 'medium' || b === 'medium' ? 'medium' : 'high');
/** How sure a suggestion from the bank import's own suggest() is: the person's rule or their own sure decisions are high; names and keywords medium. */
export function confidenceOf(s: Suggested): Confidence {
  if ((s.how === 'rule' || s.how === 'learned') && s.sureEnough) return 'high';
  if (s.how === 'shared' || s.how === 'ai') return 'low';
  return 'medium';
}
/** "₹11,800.00 coming in" or "going out". */
export const amountOf = (paise: number, direction: 'in' | 'out') => `${rupees(paise)} ${direction === 'in' ? 'coming in' : 'going out'}`;
export const itemFor = (x: Subject) => (x.kind === 'line' ? blank(`row:${x.row}`, x.row, null) : blank(`tally:${x.guid}`, null, x.guid));

const Chain = Annotation.Root({
  input: Annotation<unknown>({ reducer: (_a, b) => b }),
  found: Annotation<unknown>({ reducer: (_a, b) => b, default: () => null }),
  strategy: Annotation<string>({ reducer: (_a, b) => b, default: () => '' }),
  tried: Annotation<string[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  steps: Annotation<Tried[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
});
type C = typeof Chain.State;

/** A compiled graph's own description of its nodes and edges (LangGraph's getGraph()), for drawing it (server/playground/graphs.ts). */
export type Shape = { nodes: Record<string, { id: string }>; edges: { source: string; target: string; conditional?: boolean }[] };

/**
 * One link of a chain: what it is called, and what it finds for the input. Nothing found: why not, in a sentence (or null): the next is
 * tried. `said`: what it found, in a sentence.
 */
export type Link<I, O> = { key: string; label: string; run: (input: I) => O | string | null; said?: (found: O) => string };
/** A link that ran: its label, whether it found something, and what it found or why not. */
export type Tried = { label: string; ok: boolean; text: string };
/** What a chain found, the label of the link that found it, the labels of the links run, in order, and what each said. */
export type Chained<O> = { found: O | null; strategy: string; tried: string[]; steps: Tried[] };

/**
 * A chain of strategies as a LangGraph subgraph: one node per link, in order, each followed by a conditional edge that ends the chain once
 * something is found. Compiled once, without a checkpointer: it runs inside a node of another graph and keeps nothing. Used for every
 * category (chainOf) and for finding a line's party (party.ts).
 */
export function chain<I, O>(name: string, links: Link<I, O>[]): { invoke(input: I): Promise<Chained<O>>; graph(): Shape } {
  if (!links.length) throw new Error(`The chain ${name} has no strategies.`);
  const g = new StateGraph(Chain);
  for (const l of links) {
    g.addNode(l.key, (st: C) => {
      const found = l.run(st.input as I);
      // An answer is never a string (O is an item or a party), so a string is always why nothing was found.
      if (found == null || typeof found === 'string') return { tried: [l.label], steps: [{ label: l.label, ok: false, text: (found as string | null) || 'found nothing' }] };
      return { found, strategy: l.label, tried: [l.label], steps: [{ label: l.label, ok: true, text: l.said?.(found as O) ?? '' }] };
    });
  }
  const keys = links.map((l) => l.key);
  // The node names are only known at run time, so the builder is driven through its untyped face; each edge is still checked by LangGraph.
  const b = g as unknown as { addEdge(a: string, b: string): void; addConditionalEdges(a: string, f: (s: C) => string, ends: string[]): void; compile(o: object): { invoke(s: object): Promise<C>; getGraph(): Shape } };
  b.addEdge(START, keys[0]);
  keys.forEach((k, i) => {
    const next = keys[i + 1];
    if (next) b.addConditionalEdges(k, (st) => (st.found != null ? END : next), [next, END]);
    else b.addEdge(k, END);
  });
  const compiled = b.compile({ checkpointer: false });
  return { graph: () => compiled.getGraph(), invoke: async (input) => { const r = await compiled.invoke({ input }); return { found: (r.found ?? null) as O | null, strategy: r.strategy, tried: r.tried, steps: r.steps }; } };
}

/** A category as a chain of its strategies, each given the item and the run's work. */
export const chainOf = (c: Category) =>
  chain<{ subject: Subject; work: Work }, Item>(c.key, c.strategies.map((s) => ({ key: s.key, label: s.label, run: (u) => s.run(u.subject, u.work), said: s.said ?? ((it: Item) => it.reason) })));
