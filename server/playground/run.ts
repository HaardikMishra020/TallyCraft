// A Playground run (docs/PLAYGROUND_PLAN.md, phase 2): a workflow of the person's own on a statement, read-only. The steps around it are the
// built-in Reconcile's own code, so the two can be compared: the same work (reconcile/routes.ts loadStatement), the same exact matches, then
// each item left settled by the person's workflow instead of categories/flow.ts, and every answer through the same checker. Nothing is saved:
// no reconciliation run, no audit trail, no steps. The results live in the reply only.
import { check, exactStep, subjectsOf, type Item, type Loaded } from '../reconcile/graph.ts';
import type { Compiled } from './workflow.ts';

export type RunItem = Item & { path: string[] };

/** Runs a compiled workflow on loaded work: the exact matches, each item left through the workflow, one after another, then the checker. */
export async function runWorkflow(loaded: Loaded, flow: Compiled): Promise<RunItem[]> {
  const { matched, work } = exactStep(loaded);
  const settled: RunItem[] = [];
  for (const subject of subjectsOf(work)) {
    const { item, found, path } = await flow.settle(subject, work);
    settled.push({ ...item, found, path });
    // Let the server answer its other requests between items, as the built-in does.
    await new Promise((ok) => setImmediate(ok));
  }
  const paths = new Map(settled.map((it) => [it.id, it.path]));
  return check([...matched, ...settled], loaded).map((it) => ({ ...it, path: paths.get(it.id) ?? [] }));
}
