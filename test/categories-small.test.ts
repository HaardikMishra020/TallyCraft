// The tie, typo, duplicate and pending categories (server/reconcile/categories/) against the old settling (test/legacy/resolve.ts), case by
// case: each category's chain must give the very item the old code gave, and find nothing where the old code went on to something else.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Line } from '../server/bank/lines.ts';
import type { Ledger } from '../server/tally/client.ts';
import { exactMatch, type Book } from '../server/reconcile/match.ts';
import { chainOf, type Category, type Subject, type Work } from '../server/reconcile/categories/kit.ts';
import { tie } from '../server/reconcile/categories/tie.ts';
import { typo } from '../server/reconcile/categories/typo.ts';
import { duplicate } from '../server/reconcile/categories/duplicate.ts';
import { pending } from '../server/reconcile/categories/pending.ts';
import { resolveEntry, resolveLine } from './legacy/resolve.ts';

let row = 1;
const line = (date: string, rupees: number, reference = ''): Line =>
  ({ row: ++row, date, narration: 'UPI/SOMEONE', reference, paise: Math.round(Math.abs(rupees) * 100), direction: rupees < 0 ? 'out' : 'in', balance: null });
let id = 0;
const entry = (date: string, rupees: number, o: Partial<Book> = {}): Book =>
  ({ guid: `g${++id}`, masterId: id, type: rupees < 0 ? 'Payment' : 'Receipt', number: String(id), date, paise: Math.round(Math.abs(rupees) * 100), direction: rupees < 0 ? 'out' : 'in',
    others: ['Sharma Traders'], narration: '', numbers: [], bankDate: '', ...o });

/** The work as graph.ts's 'exact' node makes it. */
function workOf(lines: Line[], book: Book[], periodTo = '20250131'): Work {
  const x = exactMatch(lines, book);
  return { lines, ledgers: [], bank: {} as Ledger, book, suggested: [], receivable: [], payable: [], periodTo,
    tieRows: new Map(x.ties.map((t) => [t.row, t.guids])), leftLines: x.lines, leftBook: x.book, matchedBook: book.filter((b) => x.matched.some((m) => m.guid === b.guid)) };
}
const lineOf = (w: Work, l: Line): Subject => ({ kind: 'line', row: l.row, line: w.leftLines.find((y) => y.row === l.row)!, party: null });
const entryOf = (w: Work, b: Book): Subject => ({ kind: 'entry', guid: b.guid, entry: w.leftBook.find((y) => y.guid === b.guid)! });
async function run(c: Category, x: Subject, w: Work) {
  const r = await chainOf(c).invoke({ subject: x, work: w });
  return { possible: c.possible(x, w), found: r.found, strategy: r.strategy, tried: r.tried };
}
/** The category found the old item, by the strategy named. */
async function same(c: Category, x: Subject, w: Work, strategy: string) {
  const r = await run(c, x, w);
  const old = x.kind === 'line' ? resolveLine(x.row, w) : resolveEntry(x.guid, w);
  assert.equal(r.possible, true);
  assert.deepStrictEqual(r.found, old);
  assert.equal(r.strategy, strategy);
  return old;
}
/** The category finds nothing, and the old code did not give this category either. */
async function none(c: Category, x: Subject, w: Work, possible: boolean) {
  const r = await run(c, x, w);
  assert.equal(r.possible, possible);
  assert.equal(r.found, null);
  const old = x.kind === 'line' ? resolveLine(x.row, w) : resolveEntry(x.guid, w);
  assert.notEqual(old.category, c.key);
}

test('tie: several entries fit equally', async () => {
  const l = line('20250105', 1000);
  const w = workOf([l], [entry('20250104', 1000), entry('20250106', 1000)]);
  const old = await same(tie, lineOf(w, l), w, 'Several entries fit equally');
  assert.equal(old.group, 'unsure'); assert.equal(old.alternatives.length, 2);
});

test('tie: not possible when the line has no equal fits', async () => {
  const l = line('20250105', 1000);
  const w = workOf([l], [entry('20250120', 1000)]);
  await none(tie, lineOf(w, l), w, false);
});

test('typo: two digits swapped, and one digit different', async () => {
  const l = line('20250105', 1234);
  let w = workOf([l], [entry('20250107', 1243)]);
  assert.equal((await same(typo, lineOf(w, l), w, 'Two digits swapped')).category, 'typo');
  w = workOf([l], [entry('20250107', 1235)]);
  const old = await same(typo, lineOf(w, l), w, 'One digit different');
  assert.match(old.evidence, /one digit different/);
  // Outgoing too.
  const o = line('20250105', -5600);
  w = workOf([o], [entry('20250112', -6500)]);
  await same(typo, lineOf(w, o), w, 'Two digits swapped');
});

test('typo: two fits of different kinds, or of the same kind, give nothing', async () => {
  const l = line('20250105', 1234);
  let w = workOf([l], [entry('20250107', 1243), entry('20250108', 1235)]);
  const r = await run(typo, lineOf(w, l), w);
  assert.deepEqual(r.tried, ['Two digits swapped', 'One digit different']);
  await none(typo, lineOf(w, l), w, true);
  w = workOf([l], [entry('20250107', 1235), entry('20250108', 1239)]);
  await none(typo, lineOf(w, l), w, true);
});

test('typo: not possible without an entry of as many digits, the same way, near', async () => {
  const l = line('20250105', 1234);
  let w = workOf([l], [entry('20250107', 12345)]);
  await none(typo, lineOf(w, l), w, false);
  w = workOf([l], [entry('20250107', -1243)]);
  await none(typo, lineOf(w, l), w, false);
  w = workOf([l], [entry('20250125', 1243)]);
  await none(typo, lineOf(w, l), w, false);
  // As many digits but no slip: possible, nothing found.
  w = workOf([l], [entry('20250107', 9876)]);
  await none(typo, lineOf(w, l), w, true);
});

test('duplicate: same date, and dates close', async () => {
  const l = line('20250110', -500, 'CHQ 123456');
  const m = entry('20250110', -500, { numbers: ['123456'] });
  let b = entry('20250110', -500);
  let w = workOf([l], [m, b]);
  let old = await same(duplicate, entryOf(w, b), w, 'Same date');
  assert.match(old.reason, /amount and date as/);
  b = entry('20250112', -500);
  w = workOf([l], [m, b]);
  old = await same(duplicate, entryOf(w, b), w, 'Dates close');
  assert.match(old.reason, /dates close/);
});

test('duplicate: the first twin in order decides the words, even with a later one on the same day', async () => {
  const l1 = line('20250109', -500, 'CHQ 111111'), l2 = line('20250110', -500, 'CHQ 222222');
  const m1 = entry('20250109', -500, { numbers: ['111111'] }), m2 = entry('20250110', -500, { numbers: ['222222'] });
  const b = entry('20250110', -500);
  const w = workOf([l1, l2], [m1, m2, b]);
  assert.equal(w.matchedBook.length, 2);
  const old = await same(duplicate, entryOf(w, b), w, 'Dates close');
  assert.match(old.reason, /dates close as Payment 1/);
});

test('duplicate: nothing when the other side differs, not possible when no matched entry has the amount', async () => {
  const l = line('20250110', -500, 'CHQ 123456');
  const m = entry('20250110', -500, { numbers: ['123456'] });
  let b = entry('20250110', -500, { others: ['Someone Else'] });
  let w = workOf([l], [m, b]);
  await none(duplicate, entryOf(w, b), w, true);
  b = entry('20250120', -500);
  w = workOf([l], [m, b]);
  await none(duplicate, entryOf(w, b), w, true);
  b = entry('20250110', -501);
  w = workOf([l], [m, b]);
  await none(duplicate, entryOf(w, b), w, false);
  b = entry('20250110', 500);
  w = workOf([l], [m, b]);
  await none(duplicate, entryOf(w, b), w, false);
});

test('pending: a cheque, near the end of the month, and anything else', async () => {
  const cheque = entry('20250105', -700, { numbers: ['654321'] });
  const lateCheque = entry('20250129', -700, { numbers: ['654322'] });
  const late = entry('20250127', -800);
  const early = entry('20250105', -900, { numbers: ['12345678'] });
  const after = entry('20250201', 900);
  const w = workOf([], [cheque, lateCheque, late, early, after]);
  let old = await same(pending, entryOf(w, cheque), w, 'A cheque the bank has not cleared');
  assert.equal(old.confidence, 'high');
  await same(pending, entryOf(w, lateCheque), w, 'A cheque the bank has not cleared');
  old = await same(pending, entryOf(w, late), w, 'Near the end of the month');
  assert.equal(old.confidence, 'high'); assert.match(old.reason, /Near the end/);
  old = await same(pending, entryOf(w, early), w, 'Not on this statement: check it');
  assert.equal(old.confidence, 'low');
  // An entry after the period is never sent to be settled (graph.ts), but the category still gives pending()'s answer.
  await same(pending, entryOf(w, after), w, 'Not on this statement: check it');
  const r = await run(pending, entryOf(w, early), w);
  assert.deepEqual(r.tried, ['A cheque the bank has not cleared', 'Near the end of the month', 'Not on this statement: check it']);
});

test('line categories find nothing for an entry, and entry categories nothing for a line', async () => {
  const l = line('20250105', 1000);
  const b = entry('20250120', -300);
  const w = workOf([l], [b]);
  for (const c of [tie, typo]) assert.equal((await run(c, entryOf(w, b), w)).found, null);
  for (const c of [duplicate, pending]) assert.equal((await run(c, lineOf(w, l), w)).found, null);
});
