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
import { NEAR, WIDE } from '../match.ts';
import { amountOf, chainOf, itemFor, type Shape, type Category, type CategoryKey, type Found, type Step, type Subject, type Tried, type Work } from './kit.ts';
import { partyOf } from './party.ts';

/** How many categories are tried side by side in one round. */
export const WIDTH = 2;

type Candidate = { category: CategoryKey; item: Item | null; strategy: string; tried: string[]; steps: Tried[]; ms: number };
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
  /** "How it decided", step by step, in the order it happened. */
  trail: Annotation<Step[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
});
type F = typeof Flow.State;

const byKey = new Map<CategoryKey, Category>(CATEGORIES.map((c) => [c.key, c]));
const chains = new Map(CATEGORIES.map((c) => [c.key, chainOf(c)]));
const names = (keys: CategoryKey[]) => keys.map((k) => byKey.get(k)!.label).join(keys.length === 2 ? ' and ' : ', ');

/** Why the item was left after the exact matches: the first step of "How it decided". */
export function unmatched(x: Subject, w: Work): Step {
  if (x.kind === 'entry') {
    return { stage: 'Exact match', ok: false, text: `No line on the statement of ${amountOf(x.entry.paise, x.entry.direction)} within ${NEAR} days (or ${WIDE} with the same cheque or reference number)` };
  }
  const ties = w.tieRows.get(x.row);
  return { stage: 'Exact match', ok: false, text: ties ? `${ties.length} entries in Tally fit ${amountOf(x.line.paise, x.line.direction)} equally, so none was paired on its own`
    : `No entry in Tally of ${amountOf(x.line.paise, x.line.direction)} within ${NEAR} days (or ${WIDE} with the same cheque or reference number)` };
}

/** The next round: up to WIDTH categories, each run as its own branch. None left: finish. */
const next = (s: F) => {
  const now = s.ranked.slice(0, WIDTH);
  return now.length ? now.map((k) => new Send(k, { subject: s.subject, work: s.work })) : 'finish';
};

function build() {
  const g = new StateGraph(Flow)
    .addNode('party', async (s: F) => {
      const first = unmatched(s.subject, s.work);
      if (s.subject.kind !== 'line') return { trail: [first] };
      const p = await partyOf(s.subject.line, s.work);
      return { subject: { ...s.subject, party: p.party }, fallback: p.fallback, tried: p.tried.map((t) => `Who it is with: ${t}`), trail: [first, ...p.steps] };
    })
    .addNode('categorize', (s: F) => {
      const mine = CATEGORIES.filter((c) => c.on === s.subject.kind);
      const ranked = mine.filter((c) => c.possible(s.subject, s.work));
      const out = mine.filter((c) => !ranked.includes(c)).map((c) => `${c.label} (${c.unlikely(s.subject, s.work)})`);
      const trail: Step[] = [{ stage: 'Sorted', ok: ranked.length ? null : false,
        text: !ranked.length ? 'No category could apply' : ranked.length === 1 ? `Could be ${ranked[0].label}`
          : `Could be ${names(ranked.map((c) => c.key))}, tried in that order${ranked.length > WIDTH ? `, ${WIDTH} at a time` : ''}` }];
      if (out.length) trail.push({ stage: 'Sorted', ok: null, text: `Ruled out: ${out.join('; ')}` });
      return { ranked: ranked.map((c) => c.key), round: null as unknown as Candidate[], trail };
    })
    .addNode('arbitrate', (s: F) => {
      const order = (k: CategoryKey) => CATEGORIES.findIndex((c) => c.key === k);
      const best = s.round.filter((c) => c.item).sort((a, b) => order(a.category) - order(b.category))[0];
      const done = new Set(s.round.map((c) => c.category));
      const tried = s.round.flatMap((c) => c.tried.map((t) => `${byKey.get(c.category)!.label}: ${t}`));
      const ms = s.round.reduce((t, c) => t + c.ms, 0);
      // The branches finish in any order: the trail lists them in the order of precedence.
      const ran = [...s.round].sort((a, b) => order(a.category) - order(b.category));
      const trail: Step[] = [
        ...(s.rounds ? [{ stage: 'Tried again', ok: null, text: `Next: ${names(ran.map((c) => c.category))}` }] : []),
        ...ran.flatMap((c) => c.steps.filter((t) => t.text).map((t): Step => ({ stage: byKey.get(c.category)!.label, ok: t.ok, text: `${t.label}: ${t.text.replace(/\.$/, '')}` }))),
      ];
      const others = ran.filter((c) => c.item && c !== best).map((c) => byKey.get(c.category)!.label);
      if (best) trail.push({ stage: 'Chosen', ok: true, text: `${byKey.get(best.category)!.label}${others.length ? `: ${others.join(', ')} also found an answer, but comes later in the order` : ''}` });
      else if (s.ranked.length > ran.length) trail.push({ stage: 'Chosen', ok: false, text: 'Neither found an answer, so the next categories are tried' });
      const base = { ranked: s.ranked.filter((k) => !done.has(k)), rounds: s.rounds + 1, tried, round: null as unknown as Candidate[], trail };
      if (!best) return base;
      return { ...base, result: best.item, found: { category: best.category, label: byKey.get(best.category)!.label, strategy: best.strategy, tried: [...s.tried, ...tried], rounds: s.rounds + 1, ms,
        trail: [...s.trail, ...trail] } };
    })
    .addNode('finish', (s: F) => {
      const result = s.fallback ?? itemFor(s.subject);
      const last: Step = { stage: 'Nothing found', ok: false, text: result.reason ? `Left for you to choose: ${result.reason.replace(/\.$/, '')}` : 'Left for you to choose' };
      return { result, found: { category: 'none' as const, label: 'Nothing found', strategy: '', tried: s.tried, rounds: s.rounds, ms: 0, trail: [...s.trail, last] } };
    });
  for (const c of CATEGORIES) {
    (g as unknown as { addNode(k: string, f: (u: { subject: Subject; work: Work }) => Promise<Partial<F>>): void }).addNode(c.key, async (u) => {
      const t = Date.now();
      const r = await chains.get(c.key)!.invoke(u);
      return { round: [{ category: c.key, item: r.found, strategy: r.strategy, tried: r.tried, steps: r.steps, ms: Date.now() - t }] };
    });
  }
  const keys = CATEGORIES.map((c) => c.key);
  const b = g as unknown as { addEdge(a: string, b: string): void; addConditionalEdges(a: string, f: (s: F) => unknown, ends: string[]): void; compile(o: object): { invoke(s: object, o?: object): Promise<F>; getGraph(): unknown } };
  b.addEdge(START, 'party');
  b.addEdge('party', 'categorize');
  b.addConditionalEdges('categorize', next, [...keys, 'finish']);
  for (const k of keys) b.addEdge(k, 'arbitrate');
  b.addConditionalEdges('arbitrate', (s: F) => (s.result ? END : next(s)), [...keys, 'finish', END]);
  b.addEdge('finish', END);
  return b.compile({ checkpointer: false });
}
const flow = build();

/** The item's graph and each category's chain of strategies, as LangGraph describes them: for drawing (server/playground/graphs.ts). */
export const flowShape = (): Shape => flow.getGraph() as unknown as Shape;
export const chainShape = (key: CategoryKey): Shape => chains.get(key)!.graph();

/** Settles one item: the item as it will be checked and shown, and how it was found. */
export async function settle(subject: Subject, work: Work): Promise<{ item: Item; found: Found }> {
  const s = await flow.invoke({ subject, work }, { recursionLimit: 4 * CATEGORIES.length + 10 });
  return { item: s.result!, found: s.found! };
}
