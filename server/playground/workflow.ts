// The Playground's own workflows (docs/PLAYGROUND_PLAN.md, phase 2): how each item left after the exact matches is settled, drawn as a
// flowchart of the app's own steps, saved as JSON, and compiled into a LangGraph StateGraph.
//
//   Start → Who it is with → a category ─ found ─→ End
//                                └─ nothing ─→ the next category … ─ nothing ─→ End (left for you to choose)
//
// The built-in Reconcile tries the categories that could apply two at a time, in a fixed order of precedence, and the earliest that finds an
// answer wins (categories/flow.ts). That is the same answer as trying them one by one in that order, which is what the built-in template does,
// and test/playground-run.test.ts proves it on the oracle's generated cases. A workflow only chooses which steps run and in what order: every
// step is the app's own code, nothing here reaches Tally, and every answer still passes the checker (run.ts) before it is shown.
import { END, START, StateGraph, Annotation } from '@langchain/langgraph';
import type { Item } from '../reconcile/graph.ts';
import { CATEGORIES } from '../reconcile/categories/index.ts';
import { unmatched } from '../reconcile/categories/flow.ts';
import { chainOf, itemFor, type Category, type CategoryKey, type Found, type Shape, type Step, type Subject, type Work } from '../reconcile/categories/kit.ts';
import { partyOf } from '../reconcile/categories/party.ts';
import type { Line } from '../bank/lines.ts';

import { NODE_TYPES, PORT_WORDS, portsOf, VERSION, type Workflow, type WorkflowEdge, type WorkflowNode } from './shape.ts';

export { NODE_TYPES, PORT_WORDS, portsOf, VERSION } from './shape.ts';
export type { BranchOn, NodeType, Workflow, WorkflowEdge, WorkflowNode } from './shape.ts';

/** The built-in Reconcile as a workflow: every category in its order of precedence, with all its strategies. */
export function template(): Workflow {
  const nodes: WorkflowNode[] = [{ id: 'start', type: 'start' }, { id: 'party', type: 'party' },
    ...CATEGORIES.map((c): WorkflowNode => ({ id: c.key, type: 'category', category: c.key, strategies: c.strategies.map((s) => s.key) })), { id: 'end', type: 'end' }];
  const edges: WorkflowEdge[] = [{ from: 'start', port: 'next', to: 'party' }, { from: 'party', port: 'next', to: CATEGORIES[0].key }];
  CATEGORIES.forEach((c, i) => {
    edges.push({ from: c.key, port: 'found', to: 'end' }, { from: c.key, port: 'nothing', to: CATEGORIES[i + 1]?.key ?? 'end' });
  });
  return { version: VERSION, nodes, edges };
}

const LIMITS = { nodes: 60, edges: 200 };
const ID = /^[a-z][a-z0-9-]{0,39}$/;
const byKey = new Map<CategoryKey, Category>(CATEGORIES.map((c) => [c.key, c]));
/** What a person sees for a node in a sentence: "Settles bills", "Branch (line or entry)". */
export function labelOf(n: WorkflowNode): string {
  if (n.type === 'category') return byKey.get(n.category!)?.label ?? 'Category';
  if (n.type === 'branch') return n.on === 'direction' ? 'Money in or out?' : 'Line or entry?';
  return NODE_TYPES[n.type]?.label ?? n.type;
}

/**
 * A workflow from untrusted JSON (a saved one, an imported file, the browser), with everything wrong with it in sentences. Only a workflow with
 * no problems is compiled. Unknown fields are dropped; nothing outside this shape is kept.
 */
export function validate(raw: unknown): { workflow: Workflow | null; problems: string[] } {
  const problems: string[] = [];
  const w = raw as any;
  if (!w || typeof w !== 'object') return { workflow: null, problems: ['This is not a workflow.'] };
  if (w.version !== VERSION) return { workflow: null, problems: [`This workflow is of version ${String(w.version)}; this app reads version ${VERSION}.`] };
  if (!Array.isArray(w.nodes) || !Array.isArray(w.edges)) return { workflow: null, problems: ['A workflow needs its nodes and edges.'] };
  if (w.nodes.length > LIMITS.nodes || w.edges.length > LIMITS.edges) return { workflow: null, problems: [`A workflow may have at most ${LIMITS.nodes} nodes and ${LIMITS.edges} connections.`] };

  const nodes: WorkflowNode[] = [];
  const ids = new Set<string>();
  for (const n of w.nodes) {
    const id = typeof n?.id === 'string' ? n.id : '';
    if (!ID.test(id)) { problems.push(`A node's name "${String(n?.id).slice(0, 40)}" is not allowed: lower-case letters, digits and dashes, starting with a letter.`); continue; }
    if (ids.has(id)) { problems.push(`Two nodes are called "${id}".`); continue; }
    ids.add(id);
    if (!(n.type in NODE_TYPES)) { problems.push(`"${id}" is of an unknown kind.`); continue; }
    const node: WorkflowNode = { id, type: n.type };
    if (Number.isFinite(n.x) && Number.isFinite(n.y)) Object.assign(node, { x: Math.round(n.x), y: Math.round(n.y) });
    if (n.type === 'category') {
      const c = byKey.get(n.category);
      if (!c) { problems.push(`"${id}" names no category of the app.`); continue; }
      const chosen = Array.isArray(n.strategies) ? n.strategies.filter((s: unknown) => typeof s === 'string') as string[] : [];
      const unknown = chosen.filter((s) => !c.strategies.some((x) => x.key === s));
      if (unknown.length) problems.push(`"${id}" (${c.label}) has no strategy called ${unknown.map((s) => `"${s.slice(0, 40)}"`).join(', ')}.`);
      // Kept in the category's own order: a chain is most certain first.
      const strategies = c.strategies.filter((s) => chosen.includes(s.key)).map((s) => s.key);
      if (!strategies.length) problems.push(`"${id}" (${c.label}) has no strategy chosen.`);
      Object.assign(node, { category: c.key, strategies });
    }
    if (n.type === 'branch') {
      if (n.on !== 'kind' && n.on !== 'direction') { problems.push(`"${id}" does not say what it branches on.`); continue; }
      node.on = n.on;
    }
    nodes.push(node);
  }
  const of = new Map(nodes.map((n) => [n.id, n]));
  const name = (id: string) => (of.get(id) ? `"${id}" (${labelOf(of.get(id)!)})` : `"${id}"`);

  const edges: WorkflowEdge[] = [];
  const out = new Map<string, Map<string, string>>();
  for (const e of w.edges) {
    const [from, port, to] = [e?.from, e?.port, e?.to].map((x) => (typeof x === 'string' ? x : ''));
    const a = of.get(from), b = of.get(to);
    if (!a || !b) { problems.push(`A connection from "${from.slice(0, 40)}" to "${to.slice(0, 40)}" joins a node that is not there.`); continue; }
    if (!portsOf(a).includes(port)) { problems.push(`${name(from)} has no exit "${port.slice(0, 40)}".`); continue; }
    if (b.type === 'start') { problems.push(`Nothing may lead back to Start (from ${name(from)}).`); continue; }
    if (out.get(from)?.has(port)) { problems.push(`${name(from)} has two connections from "${PORT_WORDS[port]}": one only.`); continue; }
    out.set(from, (out.get(from) ?? new Map()).set(port, to));
    edges.push({ from, port, to });
  }
  if (problems.length) return { workflow: null, problems };

  const starts = nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) problems.push(starts.length ? 'A workflow has one Start.' : 'A workflow needs a Start.');
  if (!nodes.some((n) => n.type === 'end')) problems.push('A workflow needs an End.');
  // A line is never sent to the AI twice in one run.
  if (nodes.filter((n) => n.type === 'ai').length > 1) problems.push('A workflow may ask the AI in one place only: keep one "Ask the AI".');
  for (const n of nodes) {
    for (const p of portsOf(n)) if (!out.get(n.id)?.has(p)) problems.push(`${name(n.id)} has nothing connected to "${PORT_WORDS[p]}".`);
    // An answer found is the answer: it goes to an End, never through another category that could find a second one.
    if ((n.type === 'category' || n.type === 'ai') && out.get(n.id)?.get('found') && of.get(out.get(n.id)!.get('found')!)!.type !== 'end') problems.push(`${name(n.id)}: "found" must lead to an End.`);
  }
  if (problems.length) return { workflow: null, problems };

  // Every node reachable from Start, and no way round in a circle: every item reaches an End after a bounded number of steps.
  const seen = new Set<string>(), onPath = new Set<string>();
  let loop = '';
  const visit = (id: string) => {
    if (onPath.has(id)) { loop ||= id; return; }
    if (seen.has(id)) return;
    seen.add(id); onPath.add(id);
    for (const to of out.get(id)?.values() ?? []) visit(to);
    onPath.delete(id);
  };
  visit(starts[0].id);
  if (loop) problems.push(`The connections go round in a circle through ${name(loop)}.`);
  const unreached = nodes.filter((n) => !seen.has(n.id));
  if (unreached.length) problems.push(`Nothing leads to ${unreached.map((n) => name(n.id)).join(', ')}.`);
  if (problems.length) return { workflow: null, problems };
  return { workflow: { version: VERSION, nodes, edges }, problems: [] };
}

const Run = Annotation.Root({
  subject: Annotation<Subject>({ reducer: (_a, b) => b }),
  work: Annotation<Work>({ reducer: (_a, b) => b }),
  /** The exit the last node took: what the conditional edges read. */
  port: Annotation<string>({ reducer: (_a, b) => b, default: () => '' }),
  fallback: Annotation<Item | null>({ reducer: (_a, b) => b, default: () => null }),
  result: Annotation<Item | null>({ reducer: (_a, b) => b, default: () => null }),
  found: Annotation<{ category: CategoryKey | 'ai'; strategy: string } | null>({ reducer: (_a, b) => b, default: () => null }),
  /** Asks the AI about a line (run.ts), when the person agreed to it for this run; null otherwise. */
  ask: Annotation<Asker | null>({ reducer: (_a, b) => b, default: () => null }),
  tried: Annotation<string[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  trail: Annotation<Step[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  /** The workflow's nodes, in the order the item went through them: for the live view (phase 4). */
  path: Annotation<string[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  categories: Annotation<number>({ reducer: (a, b) => a + b, default: () => 0 }),
});
type R = typeof Run.State;
/** LangGraph's node names are the workflow's, prefixed so they never clash with a name of the state. */
const nodeName = (id: string) => `n_${id}`;

/**
 * The "Ask the AI" node's work, given by the run: the agent's answer for one line, checked by the app. `found` when it suggests something that
 * passed the check; otherwise `item` may hold its options (left unsure), and `note` says why in the app's own words, never the AI's.
 */
export type Asker = (line: Line, before: Item) => Promise<{ found: boolean; item: Item | null; note: string }>;

export type Compiled = {
  /** Settles one item, as categories/flow.ts `settle` does, and says which nodes it went through. `ask`: only when the person agreed. */
  settle(subject: Subject, work: Work, ask?: Asker | null): Promise<{ item: Item; found: Found; path: string[] }>;
  /** The compiled graph as LangGraph describes it. */
  graph(): Shape;
};

/** A checked workflow as a LangGraph StateGraph: one node per workflow node, one conditional edge per node reading the exit it took. */
export function compile(w: Workflow): Compiled {
  const g = new StateGraph(Run) as unknown as {
    addNode(k: string, f: (s: R) => Promise<Partial<R>> | Partial<R>): void; addEdge(a: string, b: string): void;
    addConditionalEdges(a: string, f: (s: R) => string, ends: string[]): void; compile(o: object): { invoke(s: object, o?: object): Promise<R>; getGraph(): Shape };
  };
  for (const n of w.nodes) g.addNode(nodeName(n.id), stepOf(n));
  const start = w.nodes.find((n) => n.type === 'start')!;
  g.addEdge(START, nodeName(start.id));
  for (const n of w.nodes) {
    if (n.type === 'end') { g.addEdge(nodeName(n.id), END); continue; }
    const to = new Map(w.edges.filter((e) => e.from === n.id).map((e) => [e.port, nodeName(e.to)]));
    g.addConditionalEdges(nodeName(n.id), (s) => to.get(s.port)!, [...new Set(to.values())]);
  }
  const compiled = g.compile({ checkpointer: false });
  return {
    graph: () => compiled.getGraph(),
    async settle(subject, work, ask = null) {
      const t = Date.now();
      const s = await compiled.invoke({ subject, work, ask }, { recursionLimit: 2 * w.nodes.length + 10 });
      const c = s.found && s.found.category !== 'ai' ? byKey.get(s.found.category)! : null;
      const found: Found = s.found?.category === 'ai'
        ? { category: 'none', label: 'Ask the AI', strategy: s.found.strategy, tried: s.tried, rounds: s.categories, ms: Date.now() - t, trail: s.trail }
        : c
        ? { category: c.key, label: c.label, strategy: s.found!.strategy, tried: s.tried, rounds: s.categories, ms: Date.now() - t, trail: s.trail }
        : { category: 'none', label: 'Nothing found', strategy: '', tried: s.tried, rounds: s.categories, ms: 0, trail: s.trail };
      return { item: s.result!, found, path: s.path.map((p) => p.slice(2)) };
    },
  };
}

/** What each kind of node does. Each is the app's own code: the same that categories/flow.ts runs. */
function stepOf(n: WorkflowNode): (s: R) => Promise<Partial<R>> | Partial<R> {
  const path = [nodeName(n.id)];
  switch (n.type) {
    case 'start': return (s) => ({ port: 'next', path, trail: [unmatched(s.subject, s.work)] });
    case 'party': return async (s) => {
      if (s.subject.kind !== 'line') return { port: 'next', path };
      const p = await partyOf(s.subject.line, s.work);
      return { port: 'next', path, subject: { ...s.subject, party: p.party }, fallback: p.fallback, tried: p.tried.map((t) => `Who it is with: ${t}`), trail: p.steps };
    };
    case 'ai': return async (s) => {
      // Lines only: an entry in Tally is never sent. And only when the person agreed before this run.
      if (s.subject.kind !== 'line') return { port: 'nothing', path };
      if (!s.ask) return { port: 'nothing', path, trail: [{ stage: 'Ask the AI', ok: false, text: 'Not asked: the run was started without asking the AI' }] };
      const r = await s.ask(s.subject.line, s.fallback ?? itemFor(s.subject));
      if (!r.found) return { port: 'nothing', path, tried: ['Ask the AI'], trail: [{ stage: 'Ask the AI', ok: false, text: r.note }], ...(r.item ? { fallback: r.item } : {}) };
      return { port: 'found', path, tried: ['Ask the AI'], result: r.item, found: { category: 'ai', strategy: r.item!.method }, trail: [{ stage: 'Ask the AI', ok: true, text: r.note }, { stage: 'Chosen', ok: true, text: 'Ask the AI' }] };
    };
    case 'branch': return (s) => ({ path, port: n.on === 'direction' ? (s.subject.kind === 'line' ? s.subject.line.direction : s.subject.entry.direction) : s.subject.kind });
    case 'end': return (s) => {
      if (s.result) return { path };
      const result = s.fallback ?? itemFor(s.subject);
      return { path, result, trail: [{ stage: 'Nothing found', ok: false, text: result.reason ? `Left for you to choose: ${result.reason.replace(/\.$/, '')}` : 'Left for you to choose' }] };
    };
    case 'category': {
      const c = byKey.get(n.category!)!;
      const chain = chainOf({ ...c, strategies: c.strategies.filter((x) => n.strategies!.includes(x.key)) });
      return async (s) => {
        // Not this item's side, or it cannot apply: on to "nothing", as the built-in never tries it.
        if (c.on !== s.subject.kind) return { port: 'nothing', path };
        if (!c.possible(s.subject, s.work)) return { port: 'nothing', path, trail: [{ stage: c.label, ok: false, text: `Ruled out: ${c.unlikely(s.subject, s.work)}` }] };
        const r = await chain.invoke({ subject: s.subject, work: s.work });
        const steps = r.steps.filter((t) => t.text).map((t): Step => ({ stage: c.label, ok: t.ok, text: `${t.label}: ${t.text.replace(/\.$/, '')}` }));
        const tried = r.tried.map((t) => `${c.label}: ${t}`);
        if (!r.found) return { port: 'nothing', path, tried, trail: steps, categories: 1 };
        return { port: 'found', path, tried, categories: 1, result: r.found, found: { category: c.key, strategy: r.strategy }, trail: [...steps, { stage: 'Chosen', ok: true, text: c.label }] };
      };
    }
  }
}
