// A Playground run (docs/PLAYGROUND_PLAN.md, phases 2 and 4): a workflow of the person's own on a statement, read-only. The steps around it are
// the built-in Reconcile's own code, so the two can be compared: the same work (reconcile/routes.ts loadStatement), the same exact matches,
// then each item left settled by the person's workflow instead of categories/flow.ts, and every answer through the same checker. The built-in
// Reconcile then settles the same items its own way (`settle`), and each item says whether the two differ. Nothing is saved: no
// reconciliation run, no audit trail, no steps. The results live in the reply only; the progress, in memory while it runs.
//
// Phase 5: an "Ask the AI" node is the reconciliation agent itself (reconcile/agent.ts: the same question, tools, limits and checks), run only
// when the person agreed before this run, with the provider they chose, for at most MAX_ITEMS lines. What the AI typed is never kept, and here
// not even its steps: only how many lines were asked.
import { AiProblem, type AgentChat, type AgentJob } from '../assistant/reader.ts';
import type { Match } from '../knowledge/learn.ts';
import { askAgent, itemFrom, jobFor, MAX_ITEMS } from '../reconcile/agent.ts';
import { check, exactStep, subjectsOf, type Item, type Loaded } from '../reconcile/graph.ts';
import { settle } from '../reconcile/categories/flow.ts';
import type { CategoryKey } from '../reconcile/categories/kit.ts';
import type { Asker, Compiled } from './workflow.ts';

/** What the built-in Reconcile made of an item: enough to show it beside the workflow's, without its steps. */
export type BuiltIn = Pick<Item, 'group' | 'category' | 'proposal' | 'reason'> & {
  /** The category of the workflow that found it (the item's own category can differ: a bill found for a payment not in Tally). */
  found: { category: CategoryKey; label: string; strategy: string } | null;
};
/** What differs from the built-in Reconcile: the outcome (matched, suggested, unsure), the category, the suggestion. */
export type Difference = 'outcome' | 'category' | 'suggestion';
export type RunItem = Item & { path: string[]; builtIn?: BuiltIn | null; differs?: Difference[] };

/**
 * How far a run has got, for the page to follow (GET playground/progress). Counts only: how many items went through each node and along each
 * connection (`from>to`), never what the items are.
 */
export type Progress = {
  phase: 'reading' | 'workflow' | 'built-in' | 'done' | 'failed';
  /** Items matched exactly before the workflow, and items the workflow settles. */
  exact: number; total: number;
  /** Items the workflow has settled, and the built-in Reconcile. */
  done: number; builtInDone: number;
  nodes: Record<string, number>; edges: Record<string, number>;
  /** Lines sent to the AI so far, and why it stopped being asked (a provider's limit or failure, in the app's words), if it did. */
  asked: number; aiStopped: string;
};
export const newProgress = (): Progress => ({ phase: 'reading', exact: 0, total: 0, done: 0, builtInDone: 0, nodes: {}, edges: {}, asked: 0, aiStopped: '' });

/** The AI agent for this run, when the person agreed: the provider they chose, its model, and their own past choices for the past_choices tool. */
export type AgentSetup = { chat: (job: AgentJob) => AgentChat; provider: string; model: string; learned: Map<string, Match[]> };

/**
 * The "Ask the AI" node's work for one run: each line through the agent and its answer through the checker, as reconcile/routes.ts `ask`
 * does, one at a time. A provider's limit or failure stops the asking for the rest of the run (never retried); the lines after it go on
 * through the workflow without it.
 */
function askerFor(loaded: Loaded, setup: AgentSetup, claimed: Set<string>, p: Progress): Asker {
  return async (line, before) => {
    if (p.aiStopped) return { found: false, item: null, note: `Not asked: ${p.aiStopped}` };
    if (p.asked >= MAX_ITEMS) return { found: false, item: null, note: `Not asked: at most ${MAX_ITEMS} lines are asked in one run` };
    p.asked++;
    const context = { line, loaded, learned: setup.learned, claimed };
    try {
      const r = await askAgent(setup.chat(jobFor(line, !!loaded.meant?.get(line.row)?.length)), context);
      const [checked] = check([itemFrom(before, context, r, setup.provider, setup.model)], loaded);
      if (!checked.proposal) {
        return { found: false, item: checked, note: checked.evidence.startsWith('dropped:') ? `Its answer was left out by the app's check: ${checked.evidence.slice(9)}` : `No clear answer: ${r.stop || 'it was not sure'}` };
      }
      if (checked.proposal.action !== 'post') claimed.add(checked.proposal.guid);
      return { found: true, item: checked, note: `${setup.model} suggested it; it passed the app's check. Low confidence: for you to decide` };
    } catch (e) {
      if (!(e instanceof AiProblem)) throw e;
      p.aiStopped = e.message;
      return { found: false, item: null, note: `Not answered: ${e.message}` };
    }
  };
}

const nextTurn = () => new Promise((ok) => setImmediate(ok));

/** Runs a compiled workflow on loaded work: the exact matches, each item left through the workflow, one after another, then the checker. */
export async function runWorkflow(loaded: Loaded, flow: Compiled, p: Progress = newProgress(), agent: AgentSetup | null = null): Promise<RunItem[]> {
  const { matched, work } = exactStep(loaded);
  const subjects = subjectsOf(work);
  Object.assign(p, { phase: 'workflow', exact: matched.length, total: subjects.length, done: 0 });
  const settled: RunItem[] = [];
  // Entries another item already points at are not offered to the AI, as in Reconcile.
  const claimed = new Set(matched.flatMap((it) => (it.proposal && it.proposal.action !== 'post' ? [it.proposal.guid] : [])));
  const ask = agent ? askerFor(loaded, agent, claimed, p) : null;
  for (const subject of subjects) {
    const { item, found, path } = await flow.settle(subject, work, ask);
    if (item.proposal && item.proposal.action !== 'post') claimed.add(item.proposal.guid);
    settled.push({ ...item, found, path });
    path.forEach((id, i) => {
      p.nodes[id] = (p.nodes[id] ?? 0) + 1;
      if (i) p.edges[`${path[i - 1]}>${id}`] = (p.edges[`${path[i - 1]}>${id}`] ?? 0) + 1;
    });
    p.done++;
    // Let the server answer its other requests between items (the page asking how far it has got among them), as the built-in does.
    await nextTurn();
  }
  const paths = new Map(settled.map((it) => [it.id, it.path]));
  return check([...matched, ...settled], loaded).map((it) => ({ ...it, path: paths.get(it.id) ?? [] }));
}

/** The built-in Reconcile on the same loaded work, from fresh: its exact matches, `settle` for each item left, the checker. */
export async function runBuiltIn(loaded: Loaded, p: Progress = newProgress()): Promise<Item[]> {
  const { matched, work } = exactStep(loaded);
  p.phase = 'built-in'; p.builtInDone = 0;
  const settled: Item[] = [];
  for (const subject of subjectsOf(work)) {
    const { item, found } = await settle(subject, work);
    settled.push({ ...item, found });
    p.builtInDone++;
    await nextTurn();
  }
  return check([...matched, ...settled], loaded);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Each of the workflow's items with what the built-in Reconcile made of it, and what differs. An item only one of them has differs in all. */
export function compare(mine: RunItem[], theirs: Item[]): RunItem[] {
  const of = new Map(theirs.map((it) => [it.id, it]));
  return mine.map((it) => {
    const b = of.get(it.id);
    if (!b) return { ...it, builtIn: null, differs: ['outcome', 'category', 'suggestion'] };
    const differs: Difference[] = [];
    if (it.group !== b.group) differs.push('outcome');
    if (it.category !== b.category) differs.push('category');
    if (!same(it.proposal, b.proposal)) differs.push('suggestion');
    return {
      ...it, differs,
      builtIn: { group: b.group, category: b.category, proposal: b.proposal, reason: b.reason, found: b.found && b.found.category !== 'none' ? { category: b.found.category, label: b.found.label, strategy: b.found.strategy } : null },
    };
  });
}
