// What the categories settled, as workflow steps for the live view and the audit (steps.ts): one per category that settled anything, in
// the order of CATEGORIES, then whether any item needed another round, and how many nothing was found for. Only the app's own words:
// category and strategy labels and counts, never a narration, a name or an amount, since these steps are kept with the run.
import type { Item } from '../graph.ts';
import { CATEGORIES } from './index.ts';
import type { Found } from './kit.ts';

export type CategoryStep = { kind: 'workflow'; step: string; count: number; ms: number; outcome: string };

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const items = (n: number) => `${n} item${n === 1 ? '' : 's'}`;

/** The steps to add after "Worked out the rest". Items without `found` (the exact matches) are not counted. */
export function categorySteps(all: Item[]): CategoryStep[] {
  const found = all.flatMap((it) => (it.found && !it.found.leftOut ? [it.found] : []));
  const steps: CategoryStep[] = [];
  for (const c of CATEGORIES) {
    const mine = found.filter((f) => f.category === c.key);
    if (!mine.length) continue;
    // By strategy, in the category's own order; a label the category no longer lists comes after, as it was met.
    const order = c.strategies.map((s) => s.label);
    const by = new Map<string, number>();
    for (const f of mine) by.set(f.strategy, (by.get(f.strategy) ?? 0) + 1);
    const rank = (l: string) => { const i = order.indexOf(l); return i < 0 ? order.length : i; };
    const parts = [...by].sort((a, b) => rank(a[0]) - rank(b[0])).map(([l, n]) => `${sentence(l || 'a strategy with no name')} (${n})`);
    steps.push({ kind: 'workflow', step: sentence(c.label), count: mine.length, ms: sum(mine), outcome: `${mine.length} found: ${parts.join(', ')}` });
  }
  const again = found.filter((f) => f.rounds > 1);
  if (again.length) steps.push({ kind: 'workflow', step: 'Tried again', count: again.length, ms: sum(again),
    outcome: `${items(again.length)}: ${again.length === 1 ? 'its' : 'their'} two most likely categories found nothing, so the next were tried` });
  const none = found.filter((f) => f.category === 'none');
  if (none.length) steps.push({ kind: 'workflow', step: 'Nothing found', count: none.length, ms: sum(none),
    outcome: `${items(none.length)}: no category found an answer, so ${none.length === 1 ? 'it is' : 'they are'} left for you to choose` });
  return steps;
}

const sum = (fs: Found[]) => fs.reduce((t, f) => t + f.ms, 0);
