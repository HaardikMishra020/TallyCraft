// categorySteps (server/reconcile/categories/summary.ts): the steps kept with a run that say how the items left after the exact matches were settled.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categorySteps } from '../server/reconcile/categories/summary.ts';
import type { Found } from '../server/reconcile/categories/kit.ts';
import type { Item } from '../server/reconcile/graph.ts';

const NARRATION = 'NEFT-SHARMA TRADERS-INV 4471';
let n = 0;
function item(found?: Found): Item {
  n++;
  return { id: `row:${n}`, row: n, guid: null, group: 'suggested', category: 'unknown', proposal: null, confidence: 'medium', method: 'name',
    reason: `Sharma Traders, from its name in the narration "${NARRATION}", ₹12,500.00`, evidence: '', alternatives: [], ...(found ? { found } : {}) };
}
const f = (category: Found['category'], label: string, strategy: string, rounds = 1, ms = 2): Found => ({ category, label, strategy, tried: [strategy], rounds, ms, trail: [] });

test('one step per category that settled something, in the order of the categories, then tried again and nothing found', () => {
  const steps = categorySteps([
    item(),                                                        // an exact match: no `found`, not counted
    item(f('unrecorded', 'Not in Tally', 'a new voucher to the party', 1, 4)),
    item(f('bills', 'Settles bills', 'bills add up exactly', 1, 3)),
    item(f('bills', 'Settles bills', 'bills add up after TDS or a round-off', 2, 5)),
    item(f('bills', 'Settles bills', 'bills add up exactly', 1, 1)),
    item(f('none', 'Nothing found', '', 3, 0)),
  ]);
  assert.deepEqual(steps.map((s) => [s.step, s.count, s.ms]), [
    ['Settles bills', 3, 9], ['Not in Tally', 1, 4], ['Tried again', 2, 5], ['Nothing found', 1, 0],
  ]);
  assert.equal(steps[0].outcome.startsWith('3 found: '), true);
  assert.match(steps[0].outcome, /Bills add up exactly \(2\)/);
  assert.match(steps[0].outcome, /Bills add up after TDS or a round-off \(1\)/);
  assert.equal(steps[2].outcome, '2 items: their two most likely categories found nothing, so the next were tried');
  assert.equal(steps[3].outcome, '1 item: no category found an answer, so it is left for you to choose');
  for (const s of steps) {
    assert.equal(s.kind, 'workflow');
    assert.doesNotMatch(s.outcome, /SHARMA|Sharma|NEFT|4471/i, 'no narration or name');
    assert.doesNotMatch(s.outcome, /₹|12,500|\d+\.\d{2}/, 'no amount');
  }
});

test('nothing at all when every item was an exact match', () => {
  assert.deepEqual(categorySteps([item(), item()]), []);
});

test('no "Tried again" when every item was settled in the first round', () => {
  const steps = categorySteps([item(f('tie', 'Equal fits', 'two entries fit equally'))]);
  assert.deepEqual(steps.map((s) => s.step), ['Equal fits']);
  assert.equal(steps[0].outcome, '1 found: Two entries fit equally (1)');
});
