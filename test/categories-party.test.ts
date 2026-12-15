// The party subgraph (server/reconcile/categories/party.ts) and "Not in Tally" (unrecorded.ts): the same items as the old code
// (test/legacy/resolve.ts) for lines with no tie, no typing slip and no bills to settle, and how each was found.
import assert from 'node:assert/strict';
import test from 'node:test';
import { settle } from '../server/reconcile/categories/flow.ts';
import type { Work } from '../server/reconcile/categories/kit.ts';
import { partyOf } from '../server/reconcile/categories/party.ts';
import { resolveLine } from './legacy/resolve.ts';

const led = (name: string, group: string, kind: 'cash' | 'bank' | 'other' = 'other', billWise = false) =>
  ({ guid: `g-${name}`, name, group, billWise, balance: 0, kind, builtIn: group, names: [name] });
const LEDGERS = [led('HDFC Bank', 'Bank Accounts', 'bank'), led('Staff Welfare', 'Indirect Expenses'), led('Broadband Charges', 'Indirect Expenses'),
  led('Sharma Traders', 'Sundry Debtors', 'other', true), led('Office Rent', 'Indirect Expenses'), led('Profit & Loss A/c', 'Primary')];

const line = (row: number, direction: 'in' | 'out' = 'out') => ({ row, date: '20261202', narration: `UPI/PAYEE ${row}`, reference: '', paise: 45000, direction, balance: null });
type Over = { counterGuid?: string; how?: string; note?: string; state?: string; sureEnough?: boolean; type?: string };
const suggestion = (l: ReturnType<typeof line>, o: Over) =>
  ({ ...l, type: l.direction === 'in' ? 'Receipt' : 'Payment', counterGuid: '', how: 'none', note: '', state: 'needs', duplicate: null, ruleWords: '', key: '', sure: null, tick: false, sureEnough: false, ...o });

const CASES: [string, Over | null, 'in' | 'out'][] = [
  ['the person\'s rule, sure', { counterGuid: 'g-Office Rent', how: 'rule', note: 'Your rule: RENT', state: 'ready', sureEnough: true }, 'out'],
  ['learned, not sure enough', { counterGuid: 'g-Office Rent', how: 'learned', note: 'Office Rent, as you chose 3 times.', state: 'ready' }, 'out'],
  ['the name in the narration, no note', { counterGuid: 'g-Sharma Traders', how: 'name', state: 'ready' }, 'in'],
  ['a note without the name', { counterGuid: 'g-Broadband Charges', how: 'keyword', note: 'The narration says broadband.', state: 'ready' }, 'out'],
  ['shared knowledge', { counterGuid: 'g-Staff Welfare', how: 'shared', note: 'Others put such lines in an expense', state: 'ready' }, 'out'],
  ['the date not allowed', { state: 'date', note: 'Before the books begin.' }, 'out'],
  ['the date not allowed, no note', { state: 'date' }, 'out'],
  ['no suggestion at all', null, 'out'],
  ['nobody, with a note', { how: 'ai', note: 'The AI could not tell.' }, 'out'],
  ['nobody', {}, 'out'],
  ['closest by meaning', {}, 'out'],
  ['a few close by meaning', {}, 'in'],
  ['nothing close by meaning', {}, 'out'],
];
const near = [{ ref: 'g-Staff Welfare', kind: 'ledger' as const, score: 0.92 }, { ref: 'g-Office Rent', kind: 'ledger' as const, score: 0.2 }];
const close = [{ ref: 'g-Staff Welfare', kind: 'ledger' as const, score: 0.7 }, { ref: 'g-Broadband Charges', kind: 'ledger' as const, score: 0.69 }, { ref: 'g-Profit & Loss A/c', kind: 'ledger' as const, score: 0.9 }];
const far = [{ ref: 'g-Staff Welfare', kind: 'ledger' as const, score: 0.1 }];

const lines = CASES.map((c, i) => line(i + 1, c[2]));
const work = {
  lines, ledgers: LEDGERS, bank: LEDGERS[0], book: [], receivable: [], payable: [], periodTo: '20261231',
  suggested: CASES.flatMap((c, i) => (c[1] ? [suggestion(lines[i], c[1])] : [])),
  meant: new Map([[11, near], [12, close], [13, far]]),
  tieRows: new Map(), leftLines: lines, leftBook: [], matchedBook: [],
} as unknown as Work;

test('each line gets the same item as the old code, field by field', async () => {
  for (const [i, [name]] of CASES.entries()) {
    const row = i + 1;
    const { item } = await settle({ kind: 'line', row, line: lines[i], party: null }, work);
    assert.deepEqual(item, resolveLine(row, work), name);
    assert.deepEqual(Object.keys(item), Object.keys(resolveLine(row, work)), `${name}: fields in the same order`);
  }
});

test('the party: who it is, how it was found, and what was tried', async () => {
  const at = (row: number) => partyOf(lines[row - 1], work);
  const rule = await at(1);
  assert.deepEqual([rule.party?.ledger.name, rule.party?.how, rule.party?.confidence, rule.party?.who, rule.party?.strategy, rule.fallback, rule.tried],
    ['Office Rent', 'rule', 'high', 'Office Rent: Your rule: RENT', 'What the bank import found', null, ['What the bank import found']]);
  assert.equal((await at(2)).party?.confidence, 'medium', 'learned but not sure enough');
  assert.equal((await at(3)).party?.who, 'Sharma Traders, from its name in the narration');
  assert.equal((await at(5)).party?.confidence, 'low', 'shared knowledge is never more than low');

  const date = await at(6);
  assert.deepEqual([date.party, date.fallback?.category, date.fallback?.reason, date.tried], [null, 'date', 'Before the books begin.', []]);
  assert.equal((await at(8)).fallback?.reason, 'Tally will not take this date.', 'no suggestion: as the old code');

  const meant = await at(11);
  assert.deepEqual([meant.party?.ledger.name, meant.party?.how, meant.party?.confidence, meant.party?.s.counterGuid, meant.party?.strategy, meant.tried],
    ['Staff Welfare', 'meaning', 'low', 'g-Staff Welfare', 'Closest by meaning', ['What the bank import found', 'Closest by meaning']]);
  const few = await at(12);
  assert.equal(few.party, null);
  assert.deepEqual(few.fallback?.alternatives.map((a) => a.proposal), [
    { action: 'post', type: 'Receipt', counterGuid: 'g-Staff Welfare', bills: [] }, { action: 'post', type: 'Receipt', counterGuid: 'g-Broadband Charges', bills: [] }], 'a Primary ledger is never offered');
  const none = await at(10);
  assert.deepEqual([none.party, none.fallback?.evidence, none.tried], [null, 'nothing found', ['What the bank import found', 'Closest by meaning']]);
});

test('Not in Tally: found by its one strategy once there is a party; nothing to try without one', async () => {
  const one = await settle({ kind: 'line', row: 4, line: lines[3], party: null }, work);
  assert.deepEqual([one.item.category, one.item.reason, one.item.evidence, one.found.category, one.found.strategy],
    ['unrecorded', 'Not in Tally. Broadband Charges: The narration says broadband.', 'Broadband Charges (keyword)', 'unrecorded', 'On account to the party']);
  assert.ok(one.found.tried.includes('Who it is with: What the bank import found') && one.found.tried.includes('Not in Tally: On account to the party'), one.found.tried.join(' | '));
  const nobody = await settle({ kind: 'line', row: 10, line: lines[9], party: null }, work);
  assert.equal(nobody.found.category, 'none');
  assert.ok(!nobody.found.tried.some((t) => t.startsWith('Not in Tally')));
});
