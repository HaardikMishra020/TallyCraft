// Bank reconciliation, the exact part (server/reconcile/match.ts): made-up statement lines against made-up Tally entries.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { guessColumns } from '../server/bank/lines.ts';
import { FakeTally } from './fake-tally.ts';
import type { Line } from '../server/bank/lines.ts';
import { brsOf, billCombinations, bookOf, duplicates, exactMatch, numbersIn, partOf, pending, proof, slip, typos, type Book } from '../server/reconcile/match.ts';
import type { Voucher } from '../server/tally/client.ts';
import { check, type Item, type Loaded, type Proposal } from '../server/reconcile/graph.ts';
import { lowered, recordOf, savedChoices, summaryOf, trailFor } from '../server/reconcile/trail.ts';
import type { Trail } from '../server/knowledge/db.ts';

let row = 1;
const line = (date: string, rupees: number, narration = 'UPI/123/SOMEONE', reference = ''): Line =>
  ({ row: ++row, date, narration, reference, paise: Math.round(Math.abs(rupees) * 100), direction: rupees < 0 ? 'out' : 'in', balance: null });
let id = 0;
const book = (date: string, rupees: number, other = 'Sharma Traders', numbers: string[] = []): Book =>
  ({ guid: `v${++id}`, masterId: id, type: rupees < 0 ? 'Payment' : 'Receipt', number: String(id), date, paise: Math.round(Math.abs(rupees) * 100), direction: rupees < 0 ? 'out' : 'in', others: [other], narration: '', numbers, bankDate: '' });

test('the bank ledger\'s entries: money in and out, numbers from the reference and the bank details, cancelled ones left out', () => {
  const v = (over: Partial<Voucher>): Voucher => ({
    guid: 'g', masterId: 1, alterId: 1, type: 'Receipt', number: '1', date: '20261201', party: '', narration: '', total: null, reference: '', items: null,
    cancelled: false, optional: false, postDated: false, ref: {} as Voucher['ref'], extras: [],
    lines: [{ ledger: 'City Bank', paise: -500000, bills: [], bank: [{ mode: '', reference: '000123456', kind: 'Cheque', bankDate: '20261202' }] }, { ledger: 'Sharma Traders', paise: 500000, bills: [], bank: [] }], ...over,
  });
  const [b] = bookOf([v({}), v({ guid: 'x', cancelled: true }), v({ guid: 'y', lines: [{ ledger: 'Cash', paise: -1, bills: [], bank: [] }, { ledger: 'Rent', paise: 1, bills: [], bank: [] }] })], 'City Bank');
  assert.deepEqual([b.paise, b.direction, b.others, b.numbers, b.bankDate], [500000, 'in', ['Sharma Traders'], ['123456'], '20261202']);
  assert.equal(bookOf([v({})], 'City Bank').length, 1);
  assert.deepEqual(numbersIn('CHQ 000456789 UTR HDFC0001 12 ab 2026'), ['456789', '2026']);
});

test('exact matches: one fit on each side, by number first, then amount and near date; ties are left for the person', () => {
  const l1 = line('20261201', 5000, 'CHQ DEP 456789'), l2 = line('20261202', -1200), l3 = line('20261203', -300), l4 = line('20261203', -300), l5 = line('20261205', 999), l6 = line('20261210', 700), l7 = line('20261211', 700);
  const b1 = book('20261128', 5000, 'Sharma Traders', ['456789']), b2 = book('20261201', -1200, 'Fuel'), b3 = book('20261203', -300, 'Tea'), b4 = book('20261203', -300, 'Tea'),
    b6 = book('20261211', 700, 'Walk-in'), b7 = book('20261209', 700, 'Walk-in'), b8 = book('20261212', 700, 'Walk-in');
  const r = exactMatch([l1, l2, l3, l4, l5, l6, l7], [b1, b2, b3, b4, b6, b7, b8]);
  const got = Object.fromEntries(r.matched.map((m) => [m.row, [m.guid, m.why]]));
  assert.deepEqual(got[l1.row], [b1.guid, 'Same amount and number 456789'], 'a cheque cleared 3 days later still matches by its number');
  assert.deepEqual(got[l2.row], [b2.guid, 'Same amount, 02-12 in the bank and 01-12 in Tally']);
  assert.deepEqual([got[l3.row][0], got[l4.row][0]].sort(), [b3.guid, b4.guid].sort(), 'two of the same on the same day pair either way');
  assert.equal(got[l5.row], undefined, 'nothing in Tally for it');
  // Two ₹700 lines and three ₹700 entries within 3 days. The one on the 11th has the only entry of that day; the one on the 10th has
  // two equally near (9th and 12th), so it is left as a tie.
  assert.deepEqual(got[l7.row], [b6.guid, 'Same amount and date']);
  assert.equal(got[l6.row], undefined);
  assert.deepEqual(r.ties, [{ row: l6.row, guids: [b7.guid, b8.guid] }]);
  assert.deepEqual(r.lines.map((l) => l.row).sort(), [l5.row, l6.row]);
  assert.deepEqual(r.book.map((b) => b.guid), [b7.guid, b8.guid]);
});

test('typing slips: two digits swapped or one digit different, only when one entry fits', () => {
  assert.equal(slip(543000, 534000), 'swapped');
  assert.equal(slip(543000, 543100), 'digit');
  assert.equal(slip(543000, 345000), null);
  assert.equal(slip(543000, 54300), null);
  const l = line('20261205', -5430);
  const t = typos([l], [book('20261204', -5340, 'Rent'), book('20261204', 5340, 'Rent'), book('20261130', -5431.75, 'Rent')]);
  assert.deepEqual(t.map((x) => [x.kind, x.why]), [['swapped', '₹5,340.00 in Tally, ₹5,430.00 in the bank: two digits swapped']]);
  assert.deepEqual(typos([l], [book('20261204', -5340), book('20261205', -5420)]), [], 'two could be it: none is said');
});

test('a duplicate in the books, and entries the bank has not shown yet', () => {
  const shown = book('20261210', -2500, 'Electricity'), twin = book('20261211', -2500, 'Electricity'), other = book('20261211', -2500, 'Rent');
  assert.deepEqual(duplicates([twin, other], [shown]).map((d) => [d.guid, d.of]), [[twin.guid, shown.guid]]);
  const late = book('20261229', -900, 'Rent'), cheque = book('20261205', -4000, 'Rent', ['123456']), odd = book('20261205', -100, 'Rent');
  assert.deepEqual(pending([late, cheque, odd], '20261231').map((p) => [p.likely, p.why]), [
    [true, 'Near the end of the month: likely clears next month'], [true, 'A cheque the bank has not cleared yet'], [false, 'Not on this statement. Check it.']]);
});

test('a lump sum: the bills it settles, also less TDS or a round-off; part of one bill when smaller', () => {
  const bills = [{ name: 'INV-141', party: 'P', due: 1200000 }, { name: 'INV-142', party: 'P', due: 1160000 }, { name: 'INV-150', party: 'P', due: 4000000 }];
  const [best] = billCombinations(2360000, bills);
  assert.deepEqual([best.bills.map((b) => b.name), best.less, best.why], [['INV-141', 'INV-142'], 0, 'Bills INV-141 + INV-142: ₹23,600.00 exactly']);
  const tds = billCombinations(3920000, bills);
  assert.deepEqual([tds[0].bills.map((b) => b.name), tds[0].tds, tds[0].why], [['INV-150'], 2, 'Bill INV-150: ₹40,000.00 less 2% (often TDS)']);
  assert.deepEqual(billCombinations(1199950, bills).map((c) => [c.bills[0].name, c.less]), [['INV-141', 50]], 'a 50 paise round-off');
  assert.deepEqual(billCombinations(1000, bills), []);
  assert.deepEqual(partOf(1000000, bills).map((p) => p.name), ['INV-142', 'INV-141', 'INV-150']);
  assert.equal(billCombinations(100, Array.from({ length: 40 }, (_, i) => ({ name: `B${i}`, party: 'P', due: 7 }))).length, 0, 'at most 12 bills are tried');
});

test('the BRS proof: Tally\'s balance with what is pending on each side comes to the bank\'s closing balance', () => {
  // ₹1,00,000 in Tally (a debit). A ₹4,000 cheque issued is not cleared; the bank charged ₹118 not yet in Tally.
  const p = proof({ tallyClosing: -10000000, bankClosing: 10388200, pendingIn: 0, pendingOut: 400000, unpostedIn: 0, unpostedOut: 11800 });
  assert.deepEqual(p, { tally: 10000000, expected: 10388200, bank: 10388200, difference: 0 });
  assert.equal(proof({ tallyClosing: -10000000, bankClosing: 10000100, pendingIn: 0, pendingOut: 0, unpostedIn: 0, unpostedOut: 0 }).difference, 100);
});

test('the reconciliation statement: lines not cleared are not yet in Tally, entries of the period not cleared not yet in the bank', () => {
  const r = brsOf({
    lines: [{ row: 1, paise: 50000, direction: 'in' }, { row: 2, paise: 20000, direction: 'out' }, { row: 3, paise: 5000, direction: 'in' }],
    entries: [
      { guid: 'g1', date: '20261205', paise: 50000, direction: 'in' }, { guid: 'g2', date: '20261220', paise: 30000, direction: 'out' },
      { guid: 'old', date: '20261125', paise: 7000, direction: 'out' }, { guid: 'carried', date: '20261128', paise: 1000, direction: 'out' },
      { guid: 'next', date: '20270102', paise: 5000, direction: 'in' },
    ],
    cleared: [{ row: 1, guid: 'g1' }, { row: 3, guid: 'next' }],
    period: { from: '20261201', to: '20261231' }, carried: ['carried'], tallyClosing: -100000, bankClosing: 116000,
  });
  assert.deepEqual(r.pending, ['g2', 'carried'], 'an earlier entry only if carried; a later one is not in the closing balance');
  assert.deepEqual(r.unposted, [2, 3], 'the line cleared by an entry after the period is not in Tally by its end');
  assert.deepEqual([r.tally, r.expected, r.difference], [100000, 116000, 0]);
});

// Through the web service, on the pretend Tally: a made-up December statement of City Bank.
test('a month reconciled: exact matches, a lump sum against two bills, a typo, a duplicate and a pending payment; recorded and picked up again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-reconcile-'));
  const tally = new FakeTally();
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250 });
  const base = `http://127.0.0.1:${await app.listen()}`;
  const call = async (url: string, body?: unknown) => {
    const r = await fetch(`${base}/api/${url}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any };
  };
  const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`, SHARMA = `${G}-3`;
  try {
    await call('settings', { edition: 'full' });
    const entry = (date: string, type: 'Receipt' | 'Payment', party: string, rupees: string) => tally.save(tally.co, { date, vouchertypename: type, narration: `${type} ${party}`, allledgerentries: [
      { ledgername: 'City Bank', amount: type === 'Receipt' ? `-${rupees}` : rupees }, { ledgername: party, amount: type === 'Receipt' ? rupees : `-${rupees}` }] });
    tally.bill('INV-141', 'Sharma Traders', '12000.00', '20261101');
    tally.bill('INV-142', 'Sharma Traders', '11600.00', '20261102');
    const receipt = entry('20261201', 'Receipt', 'Sharma Traders', '5000.00');
    const paid = entry('20261202', 'Payment', 'Walk-in', '1200.00');
    const twice = entry('20261203', 'Payment', 'Walk-in', '1200.00');
    const slipped = entry('20261207', 'Payment', 'Walk-in', '5340.00');
    const notYet = entry('20261206', 'Payment', 'Walk-in', '900.00');
    // Reconciled in Tally before this statement: its Bank Date says it was on the last one (R31).
    const earlier = entry('20261128', 'Payment', 'Walk-in', '300.00');
    earlier.body.allledgerentries[0].bankallocations = [{ amount: '300.00', bankersdate: '20261130', transactiontype: 'Others' }];
    receipt.body.allledgerentries[0].bankallocations = [{ amount: '-5000.00', bankersdate: '20261201', transactiontype: 'Others' }];
    const head = ['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance'];
    const rows = [
      ['01/12/2026', 'NEFT CR-HDFC0001-SHARMA TRADERS-OUR CO-UTR1', '', '5000.00', '105000.00'],
      ['02/12/2026', 'UPI/412345678901/WALK IN', '1200.00', '', '103800.00'],
      ['05/12/2026', 'NEFT CR-HDFC0001-SHARMA TRADERS-OUR CO-UTR2', '', '23600.00', '127400.00'],
      ['06/12/2026', 'SMS ALERT CHG', '11.80', '', '127388.20'],
      ['07/12/2026', 'UPI/412345678902/WALK IN', '5430.00', '', '121958.20'],
    ];
    const body = { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(head), first: 2 };
    const r = await call('reconcile/start', body);
    assert.equal(r.code, 200, JSON.stringify(r.body));
    const by = Object.fromEntries(r.body.items.map((it: any) => [it.id, it]));
    assert.deepEqual([by['row:2'].group, by['row:2'].proposal], ['matched', { action: 'clear', guid: receipt.guid }]);
    assert.match(by['row:2'].reason, /Bank Date in Tally: 01-12$/);
    assert.equal(by[`tally:${earlier.guid}`], undefined, 'reconciled before this statement');
    assert.equal(r.body.entries[earlier.guid], undefined);
    assert.deepEqual([by['row:3'].group, by['row:3'].proposal.guid], ['matched', paid.guid], 'the entry on the same day, not its twin');
    const lump = by['row:4'];
    assert.deepEqual([lump.group, lump.category, lump.proposal], ['suggested', 'lump', { action: 'post', type: 'Receipt', counterGuid: SHARMA, bills: [{ name: 'INV-141', paise: 1200000 }, { name: 'INV-142', paise: 1160000 }] }]);
    assert.match(lump.reason, /Bills INV-141 \+ INV-142: ₹23,600\.00 exactly/);
    assert.deepEqual(lump.alternatives.at(-1).proposal.bills, [], 'or on account');
    assert.deepEqual([by['row:5'].group, by['row:5'].proposal], ['unsure', null], 'no ledger for the bank\'s charge: the person chooses');
    assert.deepEqual([by['row:6'].category, by['row:6'].proposal], ['typo', { action: 'correct', guid: slipped.guid, paise: 543000 }]);
    assert.match(by['row:6'].reason, /two digits swapped/);
    assert.deepEqual([by[`tally:${twice.guid}`].category, by[`tally:${twice.guid}`].proposal.action], ['duplicate', 'remove']);
    assert.deepEqual([by[`tally:${notYet.guid}`].group, by[`tally:${notYet.guid}`].confidence], ['tally', 'high']);
    assert.equal(r.body.items.length, 7, 'the corrected entry is not shown again as missing from the statement');
    assert.equal(r.body.balances.bank, 12195820);
    assert.equal(tally.writes.length, 0, 'reconciling only reads Tally');

    // The review: the lump sum accepted on account instead, the duplicate rejected, the rest as suggested.
    const decisions = r.body.items.filter((it: any) => it.proposal).map((it: any) => it.id === 'row:4' ? { id: it.id, choice: 'accept', proposal: it.alternatives.at(-1).proposal }
      : it.category === 'duplicate' ? { id: it.id, choice: 'reject', proposal: null } : { id: it.id, choice: 'accept', proposal: it.proposal });
    const ids = { companyGuid: G, bankGuid: BANK, runId: r.body.runId };

    // Part-way: two choices saved, nothing sent to Tally. The same file another day puts them back; saving again repeats nothing.
    const some = decisions.filter((x: any) => x.id === 'row:4' || x.choice === 'reject');
    assert.deepEqual((await call('reconcile/save', { ...ids, decisions: some })).body, { saved: 2 });
    const steps = async () => (await call(`reconcile/trail?run=${r.body.runId}&company=${G}&bank=${BANK}`)).body.trail.length;
    const afterSave = await steps();
    const resumed = await call('reconcile/start', body);
    assert.equal(resumed.body.runId, r.body.runId);
    const saved = Object.fromEntries(resumed.body.items.filter((it: any) => it.saved).map((it: any) => [it.id, [it.saved.choice, it.saved.proposal]]));
    assert.deepEqual(saved, { 'row:4': ['accept', lump.alternatives.at(-1).proposal], [`tally:${twice.guid}`]: ['reject', null] });
    assert.equal((await call('reconcile/save', { ...ids, decisions: some })).code, 200);
    assert.equal(await steps(), afterSave, 'the same choices saved again add nothing');
    assert.equal(tally.writes.length, 0);
    let runs = (await call(`reconcile/runs?company=${G}&bank=${BANK}`)).body.runs;
    assert.deepEqual([runs.length, runs[0].closed, runs[0].changed, runs[0].rejected, runs[0].undecided], [1, null, 1, 1, 5]);

    assert.equal((await call('reconcile/close', { ...ids, results: [] })).code, 409, 'not before the review');
    assert.equal((await call('reconcile/review', { ...ids, decisions })).code, 200);
    assert.equal((await call('reconcile/close', { ...ids, results: [{ id: 'row:4', outcome: 'posted', detail: 'Receipt 7' }, { id: `tally:${notYet.guid}`, outcome: 'pending', detail: '' }] })).code, 200);
    const trail = (await call(`reconcile/trail?run=${r.body.runId}&company=${G}&bank=${BANK}`)).body.trail;
    const of = (item: string) => trail.filter((t: any) => t.item === item).map((t: any) => t.decision);
    assert.deepEqual(of('row:4'), ['suggested', 'changed', 'posted']);
    assert.deepEqual(of(`tally:${twice.guid}`), ['suggested', 'rejected']);
    assert.deepEqual(of(`tally:${notYet.guid}`), ['suggested', 'accepted', 'pending']);
    assert.ok(trail.every((t: any) => !JSON.stringify(t).includes('UTR2') && !JSON.stringify(t).includes('127400')), 'no narration or statement balance in the trail');
    const named = (await call(`reconcile/trail?run=${r.body.runId}&company=${G}&bank=${BANK}`)).body;
    assert.equal(named.named, true);
    assert.match(named.entries[twice.guid], /^Payment \d+ of 03-12-2026/);
    assert.equal(named.ledgers[SHARMA], 'Sharma Traders');
    runs = (await call(`reconcile/runs?company=${G}&bank=${BANK}`)).body.runs;
    assert.deepEqual([runs[0].posted, runs[0].pending, !!runs[0].closed], [1, 0, true], 'the posted line\'s last word is posted; the pending entry was accepted as pending');

    // The same file again: the same run, and what was decided shows by each item.
    const again = await call('reconcile/start', body);
    assert.equal(again.body.runId, r.body.runId);
    assert.ok(again.body.closed);
    assert.equal(again.body.items.find((it: any) => it.id === 'row:4').before.decision, 'posted');
    assert.equal(again.body.items.find((it: any) => it.id === 'row:4').saved, null, 'a line already posted never gets its choice back, so it cannot be posted twice');
    assert.equal((await call('reconcile/start', { ...body, bankGuid: SHARMA })).code, 409, 'only a bank ledger');
  } finally { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

let step = 0;
const t = (item: string, decision: string, over: Partial<Trail> = {}): Trail => ({ id: ++step, at: step, item, category: 'unrecorded', method: 'learned', confidence: '', proposal: null, evidence: '', decision: decision as Trail['decision'], detail: '', ...over });
const item = (id: string, over: Partial<Item> = {}): Item => ({ id, row: id.startsWith('row:') ? Number(id.slice(4)) : null, guid: null, group: 'suggested', category: 'unrecorded', proposal: null, confidence: 'high', method: 'learned', reason: 'r', evidence: 'e', alternatives: [], ...over });
const POST: Proposal = { action: 'post', type: 'Payment', counterGuid: 'L1', bills: [] };
const OTHER: Proposal = { action: 'post', type: 'Payment', counterGuid: 'L2', bills: [] };

test('the audit trail adds only what is new: a suggestion or a choice that changed, and every outcome', () => {
  const it = item('row:2', { proposal: POST });
  const first = trailFor([], { items: [it], decisions: [{ id: 'row:2', choice: 'accept', proposal: OTHER }], results: [] });
  assert.deepEqual(first.map((x) => x.decision), ['suggested', 'changed']);
  const had = first.map((x, i) => ({ ...x, id: i, at: i, proposal: x.proposal ?? null }) as Trail);
  assert.deepEqual(trailFor(had, { items: [it], decisions: [{ id: 'row:2', choice: 'accept', proposal: OTHER }], results: [] }), [], 'saved again: nothing');
  assert.deepEqual(trailFor(had, { items: [it], decisions: [{ id: 'row:2', choice: 'accept', proposal: POST }], results: [] }).map((x) => x.decision), ['accepted']);
  assert.deepEqual(trailFor(had, { items: [{ ...it, confidence: 'medium' }], decisions: [{ id: 'row:2', choice: 'accept', proposal: OTHER }], results: [] }).map((x) => x.decision), ['suggested', 'changed'], 'a new suggestion is followed by the choice again');
  assert.deepEqual(trailFor(had, { items: [], decisions: [{ id: 'row:9', choice: 'leave', proposal: null }], results: [{ id: 'row:2', outcome: 'posted', detail: 'x' }] }).map((x) => x.decision), ['posted'], 'a choice on an item not shown is ignored');
});

test('saved choices come back only where they still fit, and never once the work was done in Tally', () => {
  const trail = [t('row:2', 'suggested', { proposal: POST }), t('row:2', 'changed', { proposal: OTHER }), t('row:3', 'suggested', { proposal: POST }), t('row:3', 'accepted', { proposal: POST }), t('row:3', 'posted', { category: '' }),
    t('row:4', 'suggested'), t('row:4', 'rejected'), t('row:5', 'suggested'), t('row:5', 'pending'), t('row:6', 'suggested', { proposal: POST }), t('row:6', 'changed', { proposal: OTHER })];
  const items = [item('row:2', { proposal: POST }), item('row:3', { proposal: POST }), item('row:4'), item('row:5'), item('row:6', { group: 'matched', proposal: { action: 'clear', guid: 'g' } })];
  const back = savedChoices(trail, items, (g) => g === 'L2');
  assert.deepEqual(Object.fromEntries([...back].map(([k, v]) => [k, [v.choice, v.proposal]])), { 'row:2': ['accept', OTHER], 'row:4': ['reject', null], 'row:5': ['leave', null] });
  assert.equal(savedChoices(trail, items, () => false).has('row:2'), false, 'a ledger since deleted');
  assert.deepEqual(summaryOf(trail), { items: 5, undecided: 0, accepted: 1, changed: 2, rejected: 1, pending: 1, posted: 1, cleared: 0, failed: 0 });
});

test('a way of finding the person often changes is no longer called likely', () => {
  const run = (kept: number, of: number) => Array.from({ length: of }, (_, i) => [t(`row:${i}`, 'suggested', { confidence: 'high' }), t(`row:${i}`, i < kept ? 'accepted' : 'changed')]).flat();
  const r = recordOf([run(18, 20), [t('row:1', 'suggested', { confidence: 'high', method: 'exact' }), t('row:1', 'rejected')], [t('row:1', 'suggested', { confidence: 'high', method: 'rule' }), t('row:1', 'pending')]]);
  assert.deepEqual([...r], [['learned', { high: 20, kept: 18 }]], 'exact matches and items left for later do not count');
  assert.equal(lowered(recordOf([run(19, 20)])).size, 0, '95% kept is enough');
  assert.equal(lowered(recordOf([run(10, 19)])).size, 0, 'too few to say');
  const loaded = { lines: [], ledgers: [], bank: {} as Loaded['bank'], book: [{ guid: 'g' } as Book], suggested: [], receivable: [], payable: [], periodTo: '20261231', lowered: lowered(r) } as Loaded;
  const [x] = check([item('tally:g', { group: 'tally', category: 'pending', guid: 'g', proposal: { action: 'pending', guid: 'g' }, method: 'learned' })], loaded);
  assert.equal(x.confidence, 'medium');
  assert.match(x.reason, /Check it: you kept 18 of the last 20 suggestions found this way$/);
});

test('a typing slip corrected and an entry made twice deleted, as the reconcile screen does it: each through the approval steps, read back and recorded', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-reconcile-'));
  const tally = new FakeTally();
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, embedder: null });
  const base = `http://127.0.0.1:${await app.listen()}`;
  const call = async (url: string, body?: unknown) => {
    const r = await fetch(`${base}/api/${url}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any };
  };
  const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`;
  tally.licensed = true; // the full version: any day, as the settings below say
  try {
    await call('settings', { edition: 'full' });
    const entry = (date: string, rupees: string) => tally.save(tally.co, { date, vouchertypename: 'Payment', narration: 'Payment Walk-in', allledgerentries: [
      { ledgername: 'City Bank', amount: rupees }, { ledgername: 'Walk-in', amount: `-${rupees}` }] });
    const paid = entry('20261202', '1200.00');
    const twice = entry('20261203', '1200.00');
    const slipped = entry('20261207', '5340.00');
    const rows = [['02/12/2026', 'UPI/412345678901/WALK IN', '1200.00', '', '98800.00'], ['07/12/2026', 'UPI/412345678902/WALK IN', '5430.00', '', '93370.00']];
    const r = await call('reconcile/start', { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    const by = Object.fromEntries(r.body.items.map((it: any) => [it.id, it]));
    assert.deepEqual(by['row:3'].proposal, { action: 'correct', guid: slipped.guid, paise: 543000 });
    assert.match(by['row:3'].reason, /Correct Payment \d+ to the bank's amount\.$/);
    assert.deepEqual(by[`tally:${twice.guid}`].proposal, { action: 'remove', guid: twice.guid });
    const ids = { companyGuid: G, bankGuid: BANK, runId: r.body.runId };
    const decisions = r.body.items.filter((it: any) => it.proposal).map((it: any) => ({ id: it.id, choice: 'accept', proposal: it.proposal }));
    assert.equal((await call('reconcile/review', { ...ids, decisions })).code, 200);

    // As the screen does it: the voucher opened as Tally has it now, then only the amount (and the Bank Date) changed, or the whole voucher deleted.
    const open = async (guid: string) => (await call(`companies/${G}/voucher?id=${r.body.entries[guid].masterId}`)).body;
    const o = await open(slipped.guid);
    assert.equal(o.opened.type, 'Payment');
    const fix = await call('entries/prepare', { ...o.opened.form, type: 'Payment', companyGuid: G, target: o.target, amount: '5430.00', bankDate: '20261207' });
    assert.equal(fix.code, 200, JSON.stringify(fix.body));
    assert.ok(fix.body.draft, JSON.stringify(fix.body.issues));
    const gone = await call('entries/prepare', { companyGuid: G, type: 'Delete', target: (await open(twice.guid)).target });
    assert.ok(gone.body.draft, JSON.stringify(gone.body));
    assert.equal(gone.body.draft.action, 'delete');
    assert.equal(tally.writes.length, 0, 'nothing sent before approval');
    const fixed = await call(`entries/${fix.body.draft.id}/approve`, { fingerprint: fix.body.draft.fingerprint });
    assert.equal(fixed.body.state, 'posted', JSON.stringify(fixed.body));
    const deleted = await call(`entries/${gone.body.draft.id}/approve`, { fingerprint: gone.body.draft.fingerprint });
    assert.equal(deleted.body.state, 'posted', JSON.stringify(deleted.body));
    assert.equal(tally.writes.length, 2, 'one request each, sent once');

    // Tally now has the bank's amount with its Bank Date, and the twin is gone; the paid one is untouched.
    const now = (await call(`companies/${G}/vouchers?from=20261201&to=20261231`)).body;
    const list = Array.isArray(now) ? now : now.vouchers;
    const after = list.find((v: any) => v.guid === slipped.guid);
    assert.equal(Math.abs(after.total), 543000);
    assert.equal(list.find((v: any) => v.guid === twice.guid), undefined);
    assert.ok(list.find((v: any) => v.guid === paid.guid));
    assert.equal((await open(slipped.guid)).opened.form.bankDate, '20261207');

    assert.equal((await call('reconcile/close', { ...ids, results: [{ id: 'row:2', outcome: 'cleared', detail: '' }, { id: 'row:3', outcome: 'cleared', detail: 'Corrected in Tally to ₹5,430.00.' }, { id: `tally:${twice.guid}`, outcome: 'posted', detail: 'Deleted in Tally.' }] })).code, 200);
    const trail = (await call(`reconcile/trail?run=${r.body.runId}&company=${G}&bank=${BANK}`)).body.trail;
    const of = (item: string) => trail.filter((t: any) => t.item === item).map((t: any) => t.decision);
    assert.deepEqual(of('row:3'), ['suggested', 'accepted', 'cleared']);
    assert.deepEqual(of(`tally:${twice.guid}`), ['suggested', 'accepted', 'posted']);
    const again = await call('reconcile/start', { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 });
    // The same file again: the corrected entry now matches its line exactly, the twin is not there to delete again.
    assert.deepEqual(again.body.items.map((it: any) => [it.id, it.category, it.saved?.choice ?? null]), [['row:2', 'exact', null], ['row:3', 'exact', null]]);
  } finally { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
