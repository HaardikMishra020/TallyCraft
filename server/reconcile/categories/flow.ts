// One item left after the exact matches, settled by its own graph (kit.ts says what a category is):
//
//   party (lines only) → categorize → the two most likely categories, side by side → arbitrate ─ found ─→ END
//                                  ↑                                                   │
//                                  └──────────── neither found: the next two ──────────┘ (none left: what the party step said, → END)
//
// The ranking is a fixed order of precedence among the categories that could apply, so the answer is the same as trying them one by one:
// the first category in that order that finds something wins, even when a later one ran beside it.
import { Annotation, END, Send, START, StateGraph } from '@langchain/langgraph';
import type { Item } from '../graph.ts';
import { CATEGORIES } from './index.ts';
import { chainOf, itemFor, type Category, type CategoryKey, type Found, type Subject, type Work } from './kit.ts';
import { partyOf } from './party.ts';

/** How many categories are tried side by side in one round. */
export const WIDTH = 2;

type Candidate = { category: CategoryKey; item: Item | null; strategy: string; tried: string[]; ms: number };
const Flow = Annotation.Root({
  subject: Annotation<Subject>({ reducer: (_a, b) => b }),
  work: Annotation<Work>({ reducer: (_a, b) => b }),
  /** Categories still to try, most likely first. */
  ranked: Annotation<CategoryKey[]>({ reducer: (_a, b) => b, default: () => [] }),
  /** What the categories of the current round found: each branch adds its own. */
  round: Annotation<Candidate[]>({ reducer: (a, b) => (b === null ? [] : [...a, ...b]), default: () => [] }),
  rounds: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
  tried: Annotation<string[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  /** What to show when no category finds anything: the party step's reason (the date, nobody found, close by meaning), or a blank item. */
  fallback: Annotation<Item | null>({ reducer: (_a, b) => b, default: () => null }),
  result: Annotation<Item | null>({ reducer: (_a, b) => b, default: () => null }),
  found: Annotation<Found | null>({ reducer: (_a, b) => b, default: () => null }),
});
type F = typeof Flow.State;

const byKey = new Map<CategoryKey, Category>(CATEGORIES.map((c) => [c.key, c]));
const chains = new Map(CATEGORIES.map((c) => [c.key, chainOf(c)]));

/** The next round: up to WIDTH categories, each run as its own branch. None left: finish. */
const next = (s: F) => {
  const now = s.ranked.slice(0, WIDTH);
  return now.length ? now.map((k) => new Send(k, { subject: s.subject, work: s.work })) : 'finish';
};

function build() {
  const g = new StateGraph(Flow)
    .addNode('party', async (s: F) => {
      if (s.subject.kind !== 'line') return {};
      const p = await partyOf(s.subject.line, s.work);
      return { subject: { ...s.subject, party: p.party }, fallback: p.fallback, tried: p.tried.map((t) => `Who it is with: ${t}`) };
    })
    .addNode('categorize', (s: F) => ({
      ranked: CATEGORIES.filter((c) => c.on === s.subject.kind && c.possible(s.subject, s.work)).map((c) => c.key),
      round: null as unknown as Candidate[],
    }))
    .addNode('arbitrate', (s: F) => {
      const order = (k: CategoryKey) => CATEGORIES.findIndex((c) => c.key === k);
      const best = s.round.filter((c) => c.item).sort((a, b) => order(a.category) - order(b.category))[0];
      const done = new Set(s.round.map((c) => c.category));
      const tried = s.round.flatMap((c) => c.tried.map((t) => `${byKey.get(c.category)!.label}: ${t}`));
      const ms = s.round.reduce((t, c) => t + c.ms, 0);
      const base = { ranked: s.ranked.filter((k) => !done.has(k)), rounds: s.rounds + 1, tried, round: null as unknown as Candidate[] };
      if (!best) return base;
      return { ...base, result: best.item, found: { category: best.category, label: byKey.get(best.category)!.label, strategy: best.strategy, tried: [...s.tried, ...tried], rounds: s.rounds + 1, ms } };
    })
    .addNode('finish', (s: F) => ({
      result: s.fallback ?? itemFor(s.subject),
      found: { category: 'none' as const, label: 'Nothing found', strategy: '', tried: s.tried, rounds: s.rounds, ms: 0 },
    }));
  for (const c of CATEGORIES) {
    (g as unknown as { addNode(k: string, f: (u: { subject: Subject; work: Work }) => Promise<Partial<F>>): void }).addNode(c.key, async (u) => {
      const t = Date.now();
      const r = await chains.get(c.key)!.invoke(u);
      return { round: [{ category: c.key, item: r.found, strategy: r.strategy, tried: r.tried, ms: Date.now() - t }] };
    });
  }
  const keys = CATEGORIES.map((c) => c.key);
  const b = g as unknown as { addEdge(a: string, b: string): void; addConditionalEdges(a: string, f: (s: F) => unknown, ends: string[]): void; compile(o: object): { invoke(s: object, o?: object): Promise<F> } };
  b.addEdge(START, 'party');
  b.addEdge('party', 'categorize');
  b.addConditionalEdges('categorize', next, [...keys, 'finish']);
  for (const k of keys) b.addEdge(k, 'arbitrate');
  b.addConditionalEdges('arbitrate', (s: F) => (s.result ? END : next(s)), [...keys, 'finish', END]);
  b.addEdge('finish', END);
  return b.compile({ checkpointer: false });
}
const flow = build();

/** Settles one item: the item as it will be checked and shown, and how it was found. */
export async function settle(subject: Subject, work: Work): Promise<{ item: Item; found: Found }> {
  const s = await flow.invoke({ subject, work }, { recursionLimit: 4 * CATEGORIES.length + 10 });
  return { item: s.result!, found: s.found! };
}
