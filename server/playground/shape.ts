// A Playground workflow's shape (docs/PLAYGROUND_PLAN.md): its kinds of node and their exits. Nothing here runs anything, so the page's
// editor can use it as it is; the checks and the compiler are in workflow.ts, on the server.
import type { CategoryKey } from '../reconcile/categories/kit.ts';

export const VERSION = 1;
export type NodeType = 'start' | 'party' | 'category' | 'branch' | 'ai' | 'end';
/** What a branch looks at: a statement line or an entry in Tally; money coming in or going out. */
export type BranchOn = 'kind' | 'direction';
export type WorkflowNode = {
  id: string; type: NodeType;
  /** A category node: which category, and which of its strategies run, in the category's own order. */
  category?: CategoryKey; strategies?: string[];
  on?: BranchOn;
  /** Where the editor last put it (phase 3); the layout is worked out when absent. */
  x?: number; y?: number;
};
/** From one node's exit (`port`) to the next node. */
export type WorkflowEdge = { from: string; port: string; to: string };
export type Workflow = { version: typeof VERSION; nodes: WorkflowNode[]; edges: WorkflowEdge[] };

/** The kinds of node, with their exits: what the palette offers (phase 3) and what the page draws. */
export const NODE_TYPES: Record<NodeType, { label: string; about: string }> = {
  start: { label: 'Start', about: 'An item left after the exact matches: a statement line, or an entry in Tally the statement does not show.' },
  party: { label: 'Who it is with', about: 'For a statement line: who the money is with, from your rules, past decisions, names in the narration, then by meaning. An entry in Tally passes straight on.' },
  category: { label: 'Category', about: 'Tries the chosen strategies of one category, in order. "found" when one finds an answer; "nothing" when none does, or the category cannot apply.' },
  branch: { label: 'Branch', about: 'Sends the item one way or the other: a statement line or an entry in Tally, or money coming in or going out.' },
  ai: { label: 'Ask the AI', about: 'For a statement line: the AI agent you chose (Claude or Groq) looks into it, only when you agree before the run, at most 20 lines a run. It is sent the line\'s date, amount and narration with long numbers hidden, and what its read-only tools find in your books. The app checks its answer, which is always low confidence; nothing it says is kept. "found" when it suggests something that passes the check; "nothing" otherwise, for an entry in Tally, or when the AI is not asked.' },
  end: { label: 'End', about: 'The answer found, if any. Otherwise the item is left for you to choose, with what "Who it is with" said.' },
};
/** Each exit in words: on its connection, in the settings and in what the checks say. */
export const PORT_WORDS: Record<string, string> = { next: 'next', found: 'found', nothing: 'found nothing', line: 'a statement line', entry: 'an entry in Tally', in: 'money in', out: 'money out' };
const BRANCH_PORTS: Record<BranchOn, string[]> = { kind: ['line', 'entry'], direction: ['in', 'out'] };
/** The exits of a node, in the order they are drawn. */
export function portsOf(n: WorkflowNode): string[] {
  if (n.type === 'end') return [];
  if (n.type === 'category' || n.type === 'ai') return ['found', 'nothing'];
  if (n.type === 'branch') return BRANCH_PORTS[n.on ?? 'kind'] ?? [];
  return ['next'];
}

