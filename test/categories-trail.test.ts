// "How it decided" (server/reconcile/categories/flow.ts): the steps an item's graph took, in order, with what each found or why not, and the
// checker's word at the end (graph.ts check). The suggestions themselves are compared with the old code in categories.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Line } from '../server/bank/lines.ts';
import type { Suggested } from '../server/bank/suggest.ts';
import { settle } from '../server/reconcile/categories/flow.ts';
import type { Step, Work } from '../server/reconcile/categories/kit.ts';
import { categorySteps } from '../server/reconcile/categories/summary.ts';
import { check } from '../server/reconcile/graph.ts';
import type { Bill, Ledger } from '../server/tally/client.ts';

const ledger = (guid: string, name: string, over: Partial<Ledger> = {}) => ({ guid, name, group: 'Sundry Debtors', billWise: false, balance: 0, kind: 'other', builtIn: '', names: [name], opening: null, dutyHead: '', alterId: 1, openingBills: false, ...over }) as Ledger;
const LEDGERS = [ledger('bank', 'City Bank', { kind: 'bank', group: 'Bank Accounts' }), ledger('sharma', 'Sharma Traders', { billWise: true })];
const sharma = (name: string, rupees: number): Bill => ({ name, party: 'Sharma Traders', due: Math.round(rupees * 100) });

function work(paise: number, counterGuid: string, receivable: Bill[]): { w: Work; line: Line } {
  const line: Line = { row: 3, date: '20261202', narration: 'NEFT CR-SHARMA TRADERS-BILLS', reference: '', paise, direction: 'in', balance: null };
  const s = { ...line, type: 'Receipt', counterGuid, how: 'name', note: counterGuid ? 'Sharma Traders, from its name in the narration.' : '', state: counterGuid ? 'ready' : 'needs',
    duplicate: null, ruleWords: '', key: '', sure: null, tick: false, sureEnough: false } as Suggested;
  const w = { lines: [line], ledgers: LEDGERS, bank: LEDGERS[0], book: [], suggested: [s], receivable, payable: [], periodTo: '20261231',
    tieRows: new Map(), leftLines: [line], leftBook: [], matchedBook: [] } as Work;
  return { w, line };
}
const decide = async (paise: number, counterGuid: string, receivable: Bill[]) => {
  const { w, line } = work(paise, counterGuid, receivable);
  return { w, ...(await settle({ kind: 'line', row: line.row, line, party: null }, w)) };
};
const show = (t: Step[]) => t.map((s) => `${s.stage} ${s.ok === true ? '✓' : s.ok === false ? '✗' : '·'} ${s.text}`);

test('a part payment: from the exact match to the category chosen, every strategy with what it found or why not', async () => {
  const r = await decide(1180000, 'sharma', [sharma('INV-101', 25000)]);
  assert.equal(r.item.category, 'part');
  assert.deepEqual(show(r.found.trail), [
    'Exact match ✗ No entry in Tally of ₹11,800.00 coming in within 3 days (or 10 with the same cheque or reference number)',
    'Who it is with ✓ What the bank import found: Sharma Traders, from its name in the narration',
    'Sorted · Could be Settles bills, Part payment, Not in Tally, tried in that order, 2 at a time',
    'Sorted · Ruled out: Equal fits (no two entries in Tally fit it equally); Typing slip (no entry within 10 days has an amount of the same number of digits)',
    'Settles bills ✗ Bills add up exactly: no open bill of Sharma Traders comes to ₹11,800.00 exactly',
    'Settles bills ✗ Bills add up after TDS: no open bill of Sharma Traders comes to ₹11,800.00 after TDS of 1, 2 or 10%',
    'Settles bills ✗ Bills add up after a round-off: no open bill of Sharma Traders comes to ₹11,800.00 after a round-off of up to ₹1',
    'Part payment ✓ Part of one open bill: Part of bill INV-101 (₹25,000.00 due): ₹13,200.00 would stay open',
    'Chosen ✓ Part payment',
  ]);
});

test('two categories find an answer side by side: the earlier one in the order is chosen, and the trail says so', async () => {
  const r = await decide(1200000, 'sharma', [sharma('INV-1', 12000), sharma('INV-3', 30000)]);
  assert.equal(r.found.label, 'Settles bills');
  const t = show(r.found.trail);
  assert.ok(t.includes('Settles bills ✓ Bills add up exactly: Bill INV-1: ₹12,000.00 exactly'), t.join('\n'));
  assert.ok(t.some((s) => s.startsWith('Part payment ✓ Part of one open bill: Part of bill INV-3')), t.join('\n'));
  assert.equal(t.at(-1), 'Chosen ✓ Settles bills: Part payment also found an answer, but comes later in the order');
});

test('nobody found: why each way of finding who it is with failed, then nothing to try, left for the person', async () => {
  const r = await decide(45000, '', []);
  assert.equal(r.found.category, 'none');
  assert.deepEqual(show(r.found.trail).slice(1), [
    'Who it is with ✗ What the bank import found: no rule of yours, past decision or ledger name in the narration says who',
    'Who it is with ✗ Closest by meaning: finding by meaning is off on this server',
    'Sorted ✗ No category could apply',
    'Sorted · Ruled out: Equal fits (no two entries in Tally fit it equally); Typing slip (no entry within 10 days has an amount of the same number of digits); Settles bills (who it is with is not known); Part payment (who it is with is not known); Not in Tally (who it is with is not known)',
    'Nothing found ✗ Left for you to choose: Nothing in Tally or in what you taught the app says who this is. Choose the ledger',
  ]);
});

test('the checker has the last word: passed, or left out, and then it no longer counts as found by its category', async () => {
  const r = await decide(1180000, 'sharma', [sharma('INV-101', 25000)]);
  const it = { ...r.item, found: r.found };
  const [kept] = check([it], r.w);
  assert.deepEqual(show(kept.found!.trail).at(-1), 'Checked ✓ Everything it names is in Tally, as it says');
  assert.equal(kept.found!.leftOut, undefined);
  const [dropped] = check([it], { ...r.w, receivable: [] });
  assert.equal(dropped.proposal, null);
  assert.equal(dropped.found!.leftOut, 'bill INV-101 is not open');
  assert.deepEqual(show(dropped.found!.trail).at(-1), 'Checked ✗ Left out: bill INV-101 is not open');
  assert.deepEqual(categorySteps([dropped]), []);
});
