// The "Settles bills" and "Part payment" categories (server/reconcile/categories/bills.ts, part.ts), each run as its own chain and compared
// with the old code (test/legacy/resolve.ts) on the same work: the item must be the same, field for field.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Line } from '../server/bank/lines.ts';
import type { Suggested } from '../server/bank/suggest.ts';
import { bills } from '../server/reconcile/categories/bills.ts';
import { chainOf, confidenceOf, type Category, type Party, type Subject, type Work } from '../server/reconcile/categories/kit.ts';
import { part } from '../server/reconcile/categories/part.ts';
import type { Bill, Ledger } from '../server/tally/client.ts';
import { resolveLine } from './legacy/resolve.ts';

const ledger = (guid: string, name: string, over: Partial<Ledger> = {}) => ({ guid, name, group: 'Sundry Debtors', billWise: false, balance: 0, kind: 'other', builtIn: '', names: [name], opening: null, dutyHead: '', alterId: 1, openingBills: false, ...over }) as Ledger;
const LEDGERS = [ledger('bank', 'City Bank', { kind: 'bank', group: 'Bank Accounts' }), ledger('cash', 'Cash', { kind: 'cash', group: 'Cash-in-Hand' }),
  ledger('sharma', 'Sharma Traders', { billWise: true }), ledger('gupta', 'Gupta Supplies', { billWise: true, group: 'Sundry Creditors' }), ledger('plain', 'Plain Party')];

type Case = { paise: number; direction?: 'in' | 'out'; guid?: string; type?: Suggested['type']; how?: Suggested['how']; receivable?: Bill[]; payable?: Bill[] };
/** One line with its suggestion, the work around it, and the party as the party subgraph would give it. */
function setup(c: Case) {
  const direction = c.direction ?? 'in';
  const line: Line = { row: 3, date: '20261205', narration: 'NEFT SHARMA TRADERS', reference: '', paise: c.paise, direction, balance: null };
  const s = { ...line, type: c.type ?? (direction === 'in' ? 'Receipt' : 'Payment'), counterGuid: c.guid ?? 'sharma', how: c.how ?? 'name', note: '', state: 'ready', duplicate: null, ruleWords: '', key: '', sure: null, tick: false, sureEnough: false } as Suggested;
  const w = { lines: [line], ledgers: LEDGERS, bank: LEDGERS[0], book: [], suggested: [s], receivable: c.receivable ?? [], payable: c.payable ?? [], periodTo: '20261231',
    tieRows: new Map(), leftLines: [line], leftBook: [], matchedBook: [] } as Work;
  const l = LEDGERS.find((x) => x.guid === s.counterGuid)!;
  const party: Party = { s, ledger: l, how: s.how, confidence: confidenceOf(s), who: `${l.name}, from its name in the narration`, strategy: 'test' };
  const subject: Subject = { kind: 'line', row: line.row, line, party };
  return { w, subject, legacy: resolveLine(line.row, w) };
}
async function run(c: Category, x: ReturnType<typeof setup>) {
  return { possible: c.possible(x.subject, x.w), ...(await chainOf(c).invoke({ subject: x.subject, work: x.w })) };
}
const sharma = (name: string, rupees: number): Bill => ({ name, party: 'Sharma Traders', due: Math.round(rupees * 100) });

test('one bill, exactly: same item as before, high confidence only when it is the one way', async () => {
  const x = setup({ paise: 1200000, receivable: [sharma('INV-1', 12000), sharma('INV-2', 5000), { name: 'X-9', party: 'Someone Else', due: 1200000 }] });
  const r = await run(bills, x);
  assert.ok(r.possible);
  assert.deepEqual(r.found, x.legacy);
  assert.equal(r.strategy, 'Bills add up exactly');
  assert.deepEqual(r.tried, ['Bills add up exactly']);
  assert.equal(r.found!.method, 'name+bills');
  assert.equal(r.found!.category, 'unrecorded');
});

test('two bills, exactly: a lump sum', async () => {
  const x = setup({ paise: 1700000, receivable: [sharma('INV-1', 12000), sharma('INV-2', 5000)] });
  const r = await run(bills, x);
  assert.deepEqual(r.found, x.legacy);
  assert.equal(r.found!.category, 'lump');
});

test('less TDS of 2%: found by the TDS step, the TDS off the last bill', async () => {
  const x = setup({ paise: 98000, direction: 'out', guid: 'gupta', payable: [{ name: 'P-7', party: 'Gupta Supplies', due: 100000 }] });
  const r = await run(bills, x);
  assert.deepEqual(r.found, x.legacy);
  assert.equal(r.strategy, 'Bills add up after TDS');
  assert.deepEqual(r.tried, ['Bills add up exactly', 'Bills add up after TDS']);
  assert.deepEqual((r.found!.proposal as any).bills, [{ name: 'P-7', paise: 98000 }]);
});

test('less a round-off', async () => {
  const x = setup({ paise: 100000, receivable: [sharma('INV-1', 1000.5)] });
  const r = await run(bills, x);
  assert.deepEqual(r.found, x.legacy);
  assert.equal(r.strategy, 'Bills add up after a round-off');
  assert.equal(r.found!.confidence, 'medium');
});

test('round-off and TDS both fit: the best of them wins whatever its kind, the others follow in the old order', async () => {
  // One bill less a round-off beats one bill less TDS (the smaller gap).
  const a = setup({ paise: 8000000, receivable: [sharma('R-1', 80000.5), sharma('T-1', 81632.65)] });
  const ra = await run(bills, a);
  assert.deepEqual(ra.found, a.legacy);
  assert.equal(ra.strategy, 'Bills add up after a round-off');
  assert.equal(ra.found!.alternatives.length, 2);
  // One bill less TDS beats two bills less a round-off (fewer bills): a step that tried round-offs first would pick the wrong one.
  const b = setup({ paise: 8000000, receivable: [sharma('R-1', 40000), sharma('R-2', 40000.5), sharma('T-1', 81632.65)] });
  const rb = await run(bills, b);
  assert.deepEqual(rb.found, b.legacy);
  assert.equal(rb.strategy, 'Bills add up after TDS');
});

test('several ways to settle it: alternatives in the old order, on account last', async () => {
  const x = setup({ paise: 8000000, receivable: [sharma('A', 50000), sharma('B', 30000), sharma('C', 80000), sharma('D', 20000), sharma('E', 10000), sharma('F', 60000)] });
  const r = await run(bills, x);
  assert.deepEqual(r.found, x.legacy);
  assert.ok(r.found!.alternatives.length >= 3);
  assert.deepEqual(r.found!.alternatives.at(-1), { proposal: { action: 'post', type: 'Receipt', counterGuid: 'sharma', bills: [] }, reason: '' });
});

test('learned and sure: the confidence of the party is kept down by the fit, never raised', async () => {
  const sure = setup({ paise: 1200000, how: 'rule', receivable: [sharma('INV-1', 12000)] });
  (sure.subject as any).party.s.sureEnough = true; (sure.subject as any).party.confidence = 'high';
  sure.w.suggested[0].sureEnough = true;
  const legacy = resolveLine(3, sure.w);
  const r = await run(bills, sure);
  assert.deepEqual(r.found, legacy);
  assert.equal(r.found!.confidence, 'high');
});

test('part of one open bill: bills find nothing, part does, same item as before', async () => {
  const x = setup({ paise: 500000, receivable: [sharma('INV-1', 12000), sharma('INV-2', 8000), sharma('INV-3', 30000), sharma('INV-4', 40000)] });
  const rb = await run(bills, x);
  assert.ok(rb.possible);
  assert.equal(rb.found, null);
  assert.deepEqual(rb.tried, ['Bills add up exactly', 'Bills add up after TDS', 'Bills add up after a round-off']);
  const rp = await run(part, x);
  assert.ok(rp.possible);
  assert.deepEqual(rp.found, x.legacy);
  assert.equal(rp.strategy, 'Part of one open bill');
  assert.equal(rp.found!.category, 'part');
  assert.deepEqual((rp.found!.proposal as any).bills, [{ name: 'INV-2', paise: 500000 }]);
  assert.equal(rp.found!.alternatives.length, 3);
});

test('neither applies: not bill-wise, a contra, no open bills, or a line larger than every bill', async () => {
  const cases: Case[] = [
    { paise: 1200000, guid: 'plain', receivable: [{ name: 'INV-1', party: 'Plain Party', due: 1200000 }] },
    { paise: 1200000, type: 'Contra', receivable: [sharma('INV-1', 12000)] },
    { paise: 1200000, receivable: [] },
    { paise: 1200000, direction: 'out', payable: [], receivable: [sharma('INV-1', 12000)] },
  ];
  for (const c of cases) {
    const x = setup(c);
    for (const cat of [bills, part]) {
      const r = await run(cat, x);
      assert.equal(r.possible, false, JSON.stringify(c));
      assert.equal(r.found, null);
    }
    assert.equal(x.legacy.category, 'unrecorded', 'the old code fell through to "not in Tally" too');
  }
  const big = setup({ paise: 9000000, receivable: [sharma('INV-1', 12000)] });
  assert.equal(bills.possible(big.subject, big.w), true);
  assert.equal((await run(bills, big)).found, null);
  assert.equal(part.possible(big.subject, big.w), false);
  assert.equal(big.legacy.category, 'unrecorded');
});

test('no party: neither is possible', () => {
  const x = setup({ paise: 1200000, receivable: [sharma('INV-1', 12000)] });
  const none: Subject = { ...(x.subject as Extract<Subject, { kind: 'line' }>), party: null };
  assert.equal(bills.possible(none, x.w), false);
  assert.equal(part.possible(none, x.w), false);
});
