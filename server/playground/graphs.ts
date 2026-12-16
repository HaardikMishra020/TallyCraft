// The built-in workflows, as the Playground draws them (docs/PLAYGROUND_PLAN.md, phase 1). Every node and edge comes from LangGraph's own
// description of the compiled graph (getGraph()), so the picture is the code and cannot drift from it. This file only adds words: a label
// and a sentence for each node, a few edge labels, and which node opens which graph (an item's graph runs inside "Settle each item", a
// category's chain of strategies inside its node). Nothing here reads Tally or runs a graph.
import { CATEGORIES } from '../reconcile/categories/index.ts';
import { chainShape, flowShape } from '../reconcile/categories/flow.ts';
import type { Shape } from '../reconcile/categories/kit.ts';
import { partyShape } from '../reconcile/categories/party.ts';
import { reconcileGraph } from '../reconcile/graph.ts';

export type NodeKind = 'start' | 'end' | 'step' | 'pause' | 'category' | 'strategy';
export type DiagramNode = { id: string; label: string; kind: NodeKind; about: string; opens?: string };
export type DiagramEdge = { from: string; to: string; conditional: boolean; label?: string };
export type Diagram = { id: string; title: string; about: string; nodes: DiagramNode[]; edges: DiagramEdge[]; parent?: { diagram: string; node: string } };

type Words = Record<string, { label: string; about: string; kind?: NodeKind; opens?: string }>;
const START = '__start__', END = '__end__';

/** A diagram from a graph's shape: every node and edge LangGraph lists, with the words given for them. A node without words is a mistake. */
function drawn(id: string, title: string, about: string, shape: Shape, words: Words, labels: Record<string, string> = {}, parent?: Diagram['parent']): Diagram {
  const nodes = Object.keys(shape.nodes).map((n): DiagramNode => {
    if (n === START) return { id: n, label: 'Start', kind: 'start', about: 'Where the graph begins.' };
    if (n === END) return { id: n, label: 'End', kind: 'end', about: 'Where the graph ends.' };
    const w = words[n];
    if (!w) throw new Error(`The node "${n}" of ${id} has no words in server/playground/graphs.ts.`);
    return { id: n, label: w.label, kind: w.kind ?? 'step', about: w.about, ...(w.opens ? { opens: w.opens } : {}) };
  });
  const edges = shape.edges.map((e): DiagramEdge => {
    const label = labels[`${e.source}>${e.target}`];
    return { from: e.source, to: e.target, conditional: !!e.conditional, ...(label ? { label } : {}) };
  });
  return { id, title, about, nodes, edges, ...(parent ? { parent } : {}) };
}

let built: Diagram[] | null = null;

/** The reconciliation's graph, each item's graph, the party chain and each category's chain of strategies, in that order. */
export function builtInGraphs(): Diagram[] {
  if (built) return built;
  const out: Diagram[] = [];
  out.push(drawn('reconcile', 'Reconcile a statement', 'The fixed steps of a reconciliation (server/reconcile/graph.ts). One run per statement; it pauses twice for you.',
    reconcileGraph(() => {}).shape(), {
      exact: { label: 'Exact matches', about: 'Pairs each statement line with the one entry in Tally of the same amount and direction, by cheque or reference number, or by a near date. Ties are left for later.' },
      resolve: { label: 'Settle each item', about: 'Each line and entry left gets its own graph, run one after another. Open it to see that graph.', opens: 'item' },
      check: { label: 'Checker', about: 'Every proposal is checked against Tally: the ledger, the bills and the entries it names must be there. One that fails is left out.' },
      review: { label: 'Your review', kind: 'pause', about: 'The run pauses here. You accept, change or leave each suggestion. Nothing changes in Tally before this.' },
      close: { label: 'Carry out and record', kind: 'pause', about: 'Pauses again while what you approved goes through the approval steps one by one, then records the outcome.' },
    }, { [`exact>resolve`]: 'one branch per item left', [`exact>check`]: 'nothing left' }));

  const categories: Words = Object.fromEntries(CATEGORIES.map((c) => [c.key, {
    label: c.label, kind: 'category' as const, opens: `category:${c.key}`,
    about: `${c.on === 'line' ? 'For a statement line' : 'For an entry in Tally the statement does not show'}. ${c.strategies.length === 1 ? 'One strategy' : `${c.strategies.length} strategies, tried in order`}: ${c.strategies.map((s) => s.label).join(', ')}.`,
  }]));
  out.push(drawn('item', 'Settle one item', 'Each line or entry left after the exact matches is settled by this graph (server/reconcile/categories/flow.ts). The categories that could apply are tried two at a time, in a fixed order; the first that finds an answer wins.',
    flowShape(), {
      party: { label: 'Who it is with', about: 'For a statement line: who the money is with, from what the bank import found, then by meaning. Open it to see its strategies.', opens: 'party' },
      categorize: { label: 'Sort into categories', about: 'Keeps the categories that could apply to this item, in their order of precedence, and sends the first two out side by side.' },
      arbitrate: { label: 'Arbitrate', about: 'Takes the earliest category in the order that found an answer. If none did, the next two categories are tried.' },
      finish: { label: 'Nothing found', about: 'No category found an answer: the item is left for you to choose, with what the party step said.' },
      ...categories,
    }, { [`arbitrate>${END}`]: 'found', 'arbitrate>finish': 'none left', 'categorize>finish': 'none could apply' }, { diagram: 'reconcile', node: 'resolve' }));

  out.push(drawn('party', 'Who it is with', 'A chain of strategies for a statement line, most certain first; it stops at the first that finds the party (server/reconcile/categories/party.ts).',
    partyShape(), {
      suggested: { label: 'What the bank import found', kind: 'strategy', about: 'Your rules, your past decisions, a ledger\'s name in the narration, and what others taught the app.' },
      meaning: { label: 'Closest by meaning', kind: 'strategy', about: 'The ledger closest in meaning to the narration, from the local model. Never more than "Check".' },
    }, chainLabels(['suggested', 'meaning']), { diagram: 'item', node: 'party' }));

  for (const c of CATEGORIES) {
    out.push(drawn(`category:${c.key}`, c.label, `A chain of strategies, tried in order; it stops at the first that finds an answer (server/reconcile/categories/${c.key}.ts).`,
      chainShape(c.key), Object.fromEntries(c.strategies.map((s) => [s.key, { label: s.label, kind: 'strategy' as const, about: s.about }])),
      chainLabels(c.strategies.map((s) => s.key)), { diagram: 'item', node: c.key }));
  }
  return (built = out);
}

/** In a chain, each strategy goes on to the next when it finds nothing, and ends when it finds something. */
function chainLabels(keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.flatMap((k, i) => [[`${k}>${END}`, 'found'], ...(keys[i + 1] ? [[`${k}>${keys[i + 1]}`, 'found nothing']] : [])]));
}
