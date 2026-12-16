// What the Playground's editor does to a workflow (docs/PLAYGROUND_PLAN.md, phase 3), without React: each change gives a new workflow and
// leaves the old one as it was, for undo. These only keep the drawing tidy (one connection per exit, none to Start, none left hanging from a
// node that is gone); whether a workflow can be saved or run is for the server's checks (`validate` in server/playground/workflow.ts).
import { portsOf, VERSION, type BranchOn, type NodeType, type Workflow, type WorkflowNode } from '../../server/playground/shape.ts';
import type { CategoryKey } from '../../server/reconcile/categories/kit.ts';

/** What the server says the palette holds (GET playground/workflows). */
export type Palette = {
  nodeTypes: Record<NodeType, { label: string; about: string }>;
  categories: { key: CategoryKey; label: string; on: 'line' | 'entry'; strategies: { key: string; label: string; about: string }[] }[];
};
export type At = { x: number; y: number };

export { PORT_WORDS } from '../../server/playground/shape.ts';
export const BRANCH_WORDS: Record<BranchOn, string> = { kind: 'A statement line or an entry in Tally', direction: 'Money in or money out' };

export function labelOf(n: WorkflowNode, p: Palette): string {
  if (n.type === 'category') return p.categories.find((c) => c.key === n.category)?.label ?? 'Category';
  if (n.type === 'branch') return n.on === 'direction' ? 'Money in or out?' : 'Line or entry?';
  return p.nodeTypes[n.type]?.label ?? n.type;
}

export const blank = (): Workflow => ({
  version: VERSION, nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [{ from: 'start', port: 'next', to: 'end' }],
});

/** A name for a new node that no other node has, as the server's checks allow: lower case, digits and dashes. */
export function uniqueId(w: Workflow, base: string): string {
  const stem = base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 30) || 'node';
  const taken = new Set(w.nodes.map((n) => n.id));
  if (!taken.has(stem)) return stem;
  for (let i = 2; ; i++) if (!taken.has(`${stem}-${i}`)) return `${stem}-${i}`;
}

/** The first exit of a node with nothing connected to it, if any. */
export const freeExit = (w: Workflow, id: string): string | null => {
  const n = w.nodes.find((x) => x.id === id);
  return n ? portsOf(n).find((p) => !w.edges.some((e) => e.from === id && e.port === p)) ?? null : null;
};

/** Connects an exit to a node, in place of what it led to before. Nothing leads to Start, and nothing to itself. */
export function connect(w: Workflow, from: string, port: string, to: string): Workflow {
  const a = w.nodes.find((n) => n.id === from), b = w.nodes.find((n) => n.id === to);
  if (!a || !b || b.type === 'start' || from === to || !portsOf(a).includes(port)) return w;
  return { ...w, edges: [...w.edges.filter((e) => !(e.from === from && e.port === port)), { from, port, to }] };
}
export const disconnect = (w: Workflow, from: string, port: string): Workflow => ({ ...w, edges: w.edges.filter((e) => !(e.from === from && e.port === port)) });

/**
 * Adds a node. With `after`, its first free exit leads to the new node; when it has none, the new node goes in between: the exit that led on
 * from `after` now leads to it, and the new node's first exit to where that went (a category's "nothing", so what it does not settle goes
 * on as before). A new category's (or Ask the AI's) "found" goes to an End at once, and so does its "found nothing" when nothing came after.
 */
export function addNode(w: Workflow, type: Exclude<NodeType, 'start'>, at: At, o: { category?: Palette['categories'][number]; on?: BranchOn; after?: string } = {}): { w: Workflow; id: string } {
  const id = uniqueId(w, type === 'category' ? o.category!.key : type);
  const node: WorkflowNode = { id, type, x: Math.round(at.x), y: Math.round(at.y) };
  if (type === 'category') Object.assign(node, { category: o.category!.key, strategies: o.category!.strategies.map((s) => s.key) });
  if (type === 'branch') node.on = o.on ?? 'kind';
  // Nodes with "found" and "found nothing": a category and Ask the AI.
  const settles = (t: NodeType) => t === 'category' || t === 'ai';
  let next: Workflow = { ...w, nodes: [...w.nodes, node] };
  if (o.after && next.nodes.some((n) => n.id === o.after)) {
    const free = freeExit(next, o.after);
    if (free) next = connect(next, o.after, free, id);
    else {
      const before = next.nodes.find((n) => n.id === o.after)!;
      const port = settles(before.type) ? 'nothing' : portsOf(before)[0];
      const was = next.edges.find((e) => e.from === o.after && e.port === port);
      if (port) next = connect(next, o.after, port, id);
      const mine = settles(type) ? 'nothing' : portsOf(node)[0];
      if (was && mine) next = connect(next, id, mine, was.to);
    }
  }
  // An answer a category finds may only go to an End: its "found" is connected to one at once, the End it was put before if it was one.
  // Added at the end of a chain, what it does not settle goes to that End too: left for the person to choose.
  if (settles(type)) {
    const ahead = next.edges.find((e) => e.from === id && e.port === 'nothing')?.to;
    const end = next.nodes.find((n) => n.id === ahead && n.type === 'end') ?? next.nodes.find((n) => n.type === 'end');
    if (end) next = connect(next, id, 'found', end.id);
    if (end && !ahead) next = connect(next, id, 'nothing', end.id);
  }
  return { w: next, id };
}

/** Removes nodes (never Start) and every connection to or from them. */
export function removeNodes(w: Workflow, ids: string[]): Workflow {
  const gone = new Set(ids.filter((id) => w.nodes.find((n) => n.id === id)?.type !== 'start'));
  if (!gone.size) return w;
  return { ...w, nodes: w.nodes.filter((n) => !gone.has(n.id)), edges: w.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) };
}

function change(w: Workflow, id: string, f: (n: WorkflowNode) => WorkflowNode): Workflow {
  return { ...w, nodes: w.nodes.map((n) => (n.id === id ? f(n) : n)) };
}
/** Another category in the node: all its strategies to start with. The exits are the same, so the connections stay. */
export const setCategory = (w: Workflow, id: string, c: Palette['categories'][number]): Workflow =>
  change(w, id, (n) => ({ ...n, category: c.key, strategies: c.strategies.map((s) => s.key) }));
/** The strategies tried, always in the category's own order (most certain first), whatever order they were ticked in. */
export const setStrategies = (w: Workflow, id: string, c: Palette['categories'][number], chosen: string[]): Workflow =>
  change(w, id, (n) => ({ ...n, strategies: c.strategies.map((s) => s.key).filter((k) => chosen.includes(k)) }));
/** What a branch looks at. Its exits change with it, so the connections from the old ones go. */
export function setBranch(w: Workflow, id: string, on: BranchOn): Workflow {
  const next = change(w, id, (n) => ({ ...n, on }));
  const n = next.nodes.find((x) => x.id === id)!;
  return { ...next, edges: next.edges.filter((e) => e.from !== id || portsOf(n).includes(e.port)) };
}
/** Where nodes were put on the canvas. */
export const moveTo = (w: Workflow, at: Record<string, At>): Workflow =>
  ({ ...w, nodes: w.nodes.map((n) => (at[n.id] ? { ...n, x: Math.round(at[n.id].x), y: Math.round(at[n.id].y) } : n)) });
/** Forgets every position, for the layout to be worked out again. */
export const unplaced = (w: Workflow): Workflow => ({ ...w, nodes: w.nodes.map(({ x: _x, y: _y, ...n }) => n) });
export const placed = (w: Workflow) => w.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y));

/** The nodes a problem from the checks names ("party" (Who it is with) has nothing…), so a click on it can show them. */
export function namedIn(problem: string, w: Workflow): string[] {
  const ids = new Set(w.nodes.map((n) => n.id));
  return [...problem.matchAll(/"([a-z][a-z0-9-]{0,39})"/g)].map((m) => m[1]).filter((id, i, all) => ids.has(id) && all.indexOf(id) === i);
}
