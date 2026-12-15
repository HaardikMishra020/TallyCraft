import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import * as catalog from '../server/tally/catalog.ts';
import { FakeTally } from './fake-tally.ts';

let tally: FakeTally, app: ReturnType<typeof createApp>, base: string, dir: string;
const G = 'aaaaaaaa-0000-0000-0000-000000000001';
const CASH = `${G}-1`, BANK = `${G}-2`, SHARMA = `${G}-3`, WALKIN = `${G}-4`;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-web-'));
  tally = new FakeTally();
  app = createApp({ tallyPort: await tally.start(), appPort: 0 },
    { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250 });
  base = `http://127.0.0.1:${await app.listen()}`;
});
afterEach(() => { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

async function call(method: string, url: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}
const prepare = async (body: any) => {
  const r = await call('POST', '/api/entries/prepare', { companyGuid: G, ...body });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  return r.body;
};
const act = async (d: any, what = 'approve') => (await call('POST', `/api/entries/${d.id}/${what}`, { fingerprint: d.fingerprint })).body;
const problems = (r: any) => r.issues.filter((i: any) => i.level === 'error').map((i: any) => `${i.field}: ${i.message}`).join(' | ');
async function post(body: any) {
  const r = await prepare(body);
  assert.ok(r.draft, problems(r));
  const d = await act(r.draft);
  assert.equal(d.state, 'posted', JSON.stringify([d.note, d.differences]));
  return d;
}
const typeGuid = (name: string) => tally.co.types.find((t) => t.metadata.name === name).guid.value;
const groupGuid = (name: string) => tally.co.groups.find((g) => g.metadata.name === name).guid.value;
const ledgerGuid = (name: string) => tally.co.ledgers.find((l) => l.metadata.name === name).guid.value;
const voucher = (name: string, over: any) => ({ type: 'Voucher', typeGuid: typeGuid(name), date: '20260501', narration: 'n', ...over });
const ledger = (name: string, group: string, over = {}) => ({ type: 'Ledger', name, groupGuid: groupGuid(group), ...over });
const dr = (ledgerGuid: string, amount: string) => ({ ledgerGuid, side: 'Dr', amount });
const cr = (ledgerGuid: string, amount: string) => ({ ledgerGuid, side: 'Cr', amount });
const lastWrite = () => tally.writes.at(-1)!.body.tallymessage[0];


const receipt = (over = {}) => ({ type: 'Receipt', date: '20260501', partyGuid: WALKIN, accountGuid: CASH, amount: '100', narration: 'n', neftReference: '', bills: [], ...over });
const saved = () => tally.co.saved.at(-1)!;
const open = async (v = saved()) => {
  const r = await call('GET', `/api/companies/${G}/voucher?id=${v.master}`);
  assert.equal(r.code, 200, JSON.stringify(r.body));
  return r.body;
};
/** The form a voucher opens in, changed and ready to check. */
const edited = (o: any, over = {}) => ({ type: o.opened.type, typeGuid: o.opened.typeGuid, ...o.opened.form, target: o.target, ...over });
const refusal = async (body: any) => {
  const r = await call('POST', '/api/entries/prepare', { companyGuid: G, ...body });
  assert.equal(r.code, 409, JSON.stringify(r.body));
  return r.body.error as string;
};
const log = () => fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((e) => `${e.action}: ${e.event}`);

test('a receipt is changed in place, after showing what changes', async () => {
  await post(receipt());
  const o = await open();
  assert.equal(o.problem, '');
  const r = await prepare(edited(o, { amount: '250', accountGuid: BANK, neftReference: 'N1', narration: '' }));
  assert.equal(tally.writes.length, 1);
  assert.deepEqual([r.draft.action, r.draft.subject], ['edit', 'Receipt 1']);
  assert.deepEqual(r.draft.changes.map((c: any) => `${c.what}: ${c.from} > ${c.to}`), ['Amount: ₹100.00 > ₹250.00', 'Into: Cash > City Bank', 'NEFT reference: Blank > N1', 'Narration: n > Blank']);
  const d = await act(r.draft);
  assert.equal(d.state, 'posted', JSON.stringify(d));
  assert.equal(tally.co.saved.length, 1);
  assert.equal(saved().body.allledgerentries[0].amount, '250.00');
  assert.equal(lastWrite().metadata.action, 'Alter');
  assert.deepEqual(log().slice(-2), ['edit receipt: approved', 'edit receipt: posted']);
  assert.deepEqual((await open()).opened.form.neftReference, 'N1');
});

test('R8 a voucher that changed or went away since it was opened is never written to', async () => {
  await post(receipt());
  const o = await open();
  const change = edited(o, { amount: '250' });
  const { draft } = await prepare(change);
  tally.co.saved[0].alter = ++tally.co.vouchers;
  assert.match((await call('POST', `/api/entries/${draft.id}/approve`, { fingerprint: draft.fingerprint })).body.error, /changed after you opened it/);
  assert.match(await refusal(change), /changed after you opened it/);
  tally.co.saved.pop();
  assert.match(await refusal(change), /no longer in Tally/);
  assert.match(await refusal({ type: 'Delete', target: o.target }), /no longer in Tally/);
  assert.equal(tally.writes.length, 1);
});

test('nothing is sent when nothing was changed, and an edit needs a company that is open in Tally', async () => {
  await post(receipt());
  const o = await open();
  assert.match(await refusal(edited(o)), /Nothing has been changed/);
  assert.match(await refusal({ ...edited(o, { amount: '5' }), companyGuid: 'x' }), /not open in Tally/);
  for (const target of [{}, { guid: 'x', masterId: -1, alterId: 1 }, { guid: 'x', masterId: '1 OR 1', alterId: 1 }]) {
    assert.equal((await call('POST', '/api/entries/prepare', { companyGuid: G, type: 'Delete', target })).code, 400);
  }
  assert.equal((await call('GET', `/api/companies/${G}/voucher?id=1%20OR%201`)).code, 409);
  assert.equal(tally.writes.length, 1);
});

test('R21 Tally keeps the old date when it refuses a new one, and the app says so', async () => {
  await post(receipt());
  await call('POST', '/api/settings', { edition: 'full' });
  const { draft } = await prepare(edited(await open(), { amount: '70', date: '20260510' }));
  const d = await act(draft);
  assert.equal(d.state, 'mismatch');
  assert.match(d.note, /kept the old date.*Education mode/);
  assert.equal(d.dateRefused, 'likely');
  assert.equal(d.differences.length, 1);
});

test('R6 after a lost reply the voucher itself shows whether the change was made', async () => {
  await post(receipt());
  let { draft } = await prepare(edited(await open(), { amount: '70' }));
  tally.fault = 'lose reply after saving';
  let d = await act(draft);
  assert.equal(d.state, 'unknown');
  d = await act(draft, 'check');
  assert.equal(d.state, 'posted', d.note);

  ({ draft } = await prepare(edited(await open(), { amount: '80' })));
  tally.fault = 'lose reply before saving';
  await act(draft);
  d = await act(draft, 'check');
  assert.deepEqual([d.state, d.canResend], ['unknown', true]);
  d = await act(draft, 'resend');
  assert.equal(d.state, 'posted', d.note);
  assert.equal(tally.co.saved.length, 1);

  ({ draft } = await prepare({ type: 'Delete', target: (await open()).target }));
  tally.fault = 'lose reply after saving';
  await act(draft);
  assert.equal((await act(draft, 'check')).state, 'posted');
  assert.equal(tally.co.saved.length, 0);
});

test('a difference between the approved change and the saved one is reported', async () => {
  await post(receipt());
  const { draft } = await prepare(edited(await open(), { amount: '70' }));
  tally.fault = 'save differently';
  const d = await act(draft);
  assert.equal(d.state, 'mismatch');
  assert.match(d.differences.join(), /Narration/);
});

test('R22 cancelling keeps the number and empties the voucher, deleting removes it', async () => {
  await post(receipt());
  let o = await open();
  let { draft } = await prepare({ type: 'Cancel', target: o.target });
  assert.deepEqual([draft.action, draft.message.number, draft.message.paise], ['cancel', '1', 10000]);
  assert.equal(tally.writes.length, 1);
  assert.equal((await act(draft)).state, 'posted');
  o = await open();
  assert.equal(o.voucher.cancelled, true);
  assert.match(o.problem, /cancelled/);
  assert.match(await refusal({ type: 'Cancel', target: o.target }), /already cancelled/);
  ({ draft } = await prepare({ type: 'Delete', target: o.target }));
  assert.equal((await act(draft)).state, 'posted');
  assert.equal(tally.co.saved.length, 0);
  assert.deepEqual(log().slice(-4), ['cancel receipt: approved', 'cancel receipt: posted', 'delete receipt: approved', 'delete receipt: posted']);
});

test('a voucher does not count against itself: its own bills stay available, and it is not its own duplicate', async () => {
  tally.bill('B1', 'Sharma Traders', '100.00');
  await post(receipt({ partyGuid: SHARMA, amount: '100', bills: [{ name: 'B1', type: 'Agst Ref', amount: '100' }] }));
  const o = await open();
  const bills = async (q = '') => (await call('GET', `/api/companies/${G}/bills?type=Receipt&date=20260501${q}`)).body;
  assert.deepEqual(await bills(), []);
  assert.deepEqual(await bills(`&except=${o.target.masterId}`), [{ name: 'B1', party: 'Sharma Traders', due: 10000 }]);
  const r = await prepare(edited(o, { narration: 'same amount' }));
  assert.ok(r.draft, problems(r));
  assert.deepEqual(r.draft.warnings, []);
  const more = await prepare(edited(o, { amount: '120', bills: [{ name: 'B1', type: 'Agst Ref', amount: '120' }] }));
  assert.match(problems(more), /More than what is due on B1/);
  assert.equal((await act(r.draft)).state, 'posted');
});

test('R22 removing a voucher whose bill was settled gives a warning', async () => {
  await post(ledger('Sales', 'Sales Accounts'));
  await post(voucher('Sales', { partyGuid: SHARMA, bill: 'S1', lines: [cr(ledgerGuid('Sales'), '100')], items: [] }));
  const sale = saved();
  const before = await prepare({ type: 'Delete', target: (await open(sale)).target });
  assert.deepEqual(before.draft.warnings, []);
  await post(receipt({ partyGuid: SHARMA, amount: '40', bills: [{ name: 'S1', type: 'Agst Ref', amount: '40' }] }));
  const o = await open(sale);
  assert.match((await prepare({ type: 'Delete', target: o.target })).draft.warnings.join(), /S1 of Sharma Traders is already settled/);
  assert.match((await prepare(edited(o, { lines: [{ ...o.opened.form.lines[0], amount: '30' }] }))).draft.warnings.join(), /already settled/);
  assert.deepEqual((await prepare(edited(o, { narration: 'other' }))).draft.warnings, []);
});

test('an invoice with goods and tax opens in its form, and lines can be added and removed', async () => {
  const cotton = tally.stock();
  for (const [n, g] of [['Sales', 'Sales Accounts'], ['Freight', 'Indirect Expenses'], ['Discount', 'Indirect Expenses']]) await post(ledger(n, g));
  await post(voucher('Sales', { partyGuid: SHARMA, accountGuid: ledgerGuid('Sales'), bill: 'S1', reference: 'R1',
    items: [{ itemGuid: cotton, quantity: '2.5', rate: '40' }, { itemGuid: cotton, quantity: '1', rate: '10' }], lines: [cr(ledgerGuid('Freight'), '20'), { ...cr(ledgerGuid('Discount'), '5'), less: true }] }));
  const o = await open();
  assert.equal(o.problem, '');
  assert.deepEqual(o.opened.form.items.map((i: any) => [i.quantity, i.rate]), [['2.50', '40.00'], ['1.00', '10.00']]);
  assert.deepEqual(o.opened.form.lines.map((l: any) => [l.amount, l.less]), [['20.00', false], ['5.00', true]]);
  const r = await prepare(edited(o, { items: [o.opened.form.items[0]], lines: [], reference: '' }));
  assert.ok(r.draft, problems(r));
  const d = await act(r.draft);
  assert.equal(d.state, 'posted', JSON.stringify(d.differences));
  assert.equal(saved().body.reference, '');
  assert.equal(saved().body.allinventoryentries.length, 1);
});

test('every other form opens and saves again', async () => {
  const cotton = tally.stock();
  await post(ledger('Rent', 'Indirect Expenses'));
  await post(voucher('Journal', { lines: [dr(ledgerGuid('Rent'), '10'), cr(WALKIN, '10')] }));
  let o = await open();
  let r = await prepare(edited(o, { lines: o.opened.form.lines.map((l: any) => ({ ...l, amount: '12' })) }));
  assert.equal((await act(r.draft)).state, 'posted');
  await post(voucher('Stock Journal', { items: [{ itemGuid: cotton, quantity: '2', rate: '5', side: 'out' }, { itemGuid: cotton, quantity: '1', rate: '10', side: 'in' }] }));
  o = await open();
  r = await prepare(edited(o, { items: o.opened.form.items.map((i: any) => ({ ...i, rate: '20' })) }));
  assert.ok(r.draft, problems(r));
  assert.equal((await act(r.draft)).state, 'posted');
});

test('cash paid to cash opens with the party left open, so it can be corrected', async () => {
  tally.save(tally.co, { date: '20260401', vouchertypename: 'Payment', narration: '', partyledgername: 'Cash', allledgerentries: [{ ledgername: 'Cash', amount: '-40.00' }, { ledgername: 'Cash', amount: '40.00' }] });
  const o = await open();
  assert.deepEqual([o.problem, o.opened.form.partyGuid, o.opened.form.accountGuid], ['', '', CASH]);
  const r = await prepare(edited(o, { partyGuid: WALKIN }));
  assert.ok(r.draft, problems(r));
  assert.equal((await act(r.draft)).state, 'posted');
});

test('R21 a voucher with details the form cannot hold is not opened for a change, but can be deleted', async () => {
  const line = (over = {}) => [{ ledgername: 'Walk-in', amount: '40.00', ...over }, { ledgername: 'Cash', amount: '-40.00' }];
  const make = (lines: any[], vouchertypename = 'Receipt') => tally.save(tally.co, { date: '20260401', vouchertypename, narration: '', partyledgername: 'Walk-in', allledgerentries: lines });
  for (const [over, why] of [
    [{ categoryallocations: [{ category: 'Primary', costcentreallocations: [{ name: 'Delhi', amount: '40.00' }] }] }, /cost centres/],
    [{ ratedetails: [{ gstratedutyhead: 'CGST', gstrate: ' 9' }] }, /GST rates/],
    [{ billallocations: [{ name: 'A1', billtype: 'Advance', amount: '40.00' }] }, /advance/],
    [{ somethingnew: [{ note: 'x' }] }, /does not know/],
  ] as const) {
    const o = await open(make(line(over)));
    assert.match(o.problem, why);
    assert.match(await refusal({ ...receipt({ amount: '1' }), target: o.target }), /cannot be changed here/);
    assert.ok((await prepare({ type: 'Delete', target: o.target })).draft);
  }
  const cheque = make(line());
  cheque.body.allledgerentries[1].bankallocations = [{ transactiontype: 'Cheque', instrumentnumber: '9', amount: '-40.00' }];
  assert.match((await open(cheque)).problem, /bank details/);
  assert.equal((await open(make(line({ ratedetails: [{ gstratedutyhead: 'CGST', gstrate: '0' }], billallocations: [{ billtype: 'On Account', amount: '40.00' }] })))).problem, '');
  assert.equal(tally.writes.length, 0);
});

test('a copy leaves out the numbers and bills of the old voucher, and is saved as a new one', async () => {
  tally.bill('B1', 'Sharma Traders', '100.00');
  await post(receipt({ partyGuid: SHARMA, amount: '60', bills: [{ name: 'B1', type: 'Agst Ref', amount: '60' }] }));
  const { copy } = await open();
  assert.deepEqual([copy.form.bills, copy.form.amount], [[], '60.00']);
  await post({ type: copy.type, ...copy.form, date: '20260502' });
  assert.equal(tally.co.saved.length, 3);
});

const ledgers = async () => (await call('GET', `/api/companies/${G}/ledgers`)).body;
const ledgerForm = async (name: string, over = {}) => {
  const l = (await ledgers()).find((x: any) => x.name === name);
  return { type: 'Ledger', name: l.name, groupGuid: groupGuid(l.group), billWise: l.billWise, opening: (Math.abs(l.opening) / 100).toFixed(2), openingSide: l.opening > 0 ? 'Cr' : 'Dr', dutyHead: l.dutyHead,
    target: { guid: l.guid, masterId: 0, alterId: l.alterId }, ...over };
};

test('R21 a ledger is renamed and moved by sending only what changed', async () => {
  await post(receipt());
  const r = await prepare(await ledgerForm('Walk-in', { name: 'Counter sales', groupGuid: groupGuid('Sundry Creditors'), opening: '50', openingSide: 'Cr' }));
  assert.deepEqual(r.draft.changes.map((c: any) => `${c.what}: ${c.from} > ${c.to}`), ['Name: Walk-in > Counter sales', 'Group: Sundry Debtors > Sundry Creditors', 'Opening balance: None > ₹50.00 Cr']);
  assert.match(r.draft.warnings.join(), /moves with it/);
  const d = await act(r.draft);
  assert.equal(d.state, 'posted', JSON.stringify(d));
  const { metadata, ...sent } = lastWrite();
  assert.deepEqual([metadata.action, metadata.name, sent], ['Alter', 'Walk-in', { name: 'Counter sales', parent: 'Sundry Creditors', openingbalance: '50.00' }]);
  assert.ok((await ledgers()).some((l: any) => l.name === 'Counter sales' && l.guid === WALKIN));
});

test('R21 a ledger change is stopped by a taken name, a newer version or a missing ledger', async () => {
  const form = await ledgerForm('Walk-in', { name: 'sharma-traders' });
  assert.match(problems(await prepare(form)), /already exists/);
  assert.ok((await prepare({ ...form, name: 'WALK IN' })).draft); // its own name in another spelling
  assert.match(await refusal({ ...form, name: 'Walk-in' }), /Nothing has been changed/);
  assert.match(await refusal({ ...form, name: 'X', target: { ...form.target, alterId: 999 } }), /changed after you opened it/);
  assert.match(await refusal({ ...form, name: 'X', target: { ...form.target, guid: 'gone' } }), /no longer in Tally/);
  assert.match(await refusal({ ...form, name: 'X', target: { guid: `${G}-5`, masterId: 0, alterId: 5 } }), /built-in/);
  assert.equal((await call('POST', '/api/entries/prepare', { ...form, companyGuid: G, type: 'Group' })).code, 400);
  assert.equal(tally.writes.length, 0);
});

test('an opening balance that is split into bills can only be changed in Tally', async () => {
  const l = tally.co.ledgers.find((x) => x.metadata.name === 'Sharma Traders');
  Object.assign(l, { openingbalance: { type: 'Amount', value: '-100.00' }, billallocations: [{ name: 'OB1', openingbalance: '-100.00' }] });
  tally.co.masters++;
  assert.match(problems(await prepare(await ledgerForm('Sharma Traders', { opening: '150' }))), /split into bills/);
  assert.ok((await prepare(await ledgerForm('Sharma Traders', { name: 'Sharma and Sons' }))).draft);
});

const statement = async (guid: string, from: string, to: string) => (await call('GET', `/api/companies/${G}/statement?ledger=${guid}&from=${from}&to=${to}`));
test('R23 a statement is added up from vouchers, without asking Tally for balances in a period', async () => {
  const cash = tally.co.ledgers.find((l) => l.metadata.name === 'Cash');
  cash.openingbalance = { type: 'Amount', value: '-500.00' };
  const save = (date: string, amount: string, over = {}, vouchertypename = 'Receipt') => tally.save(tally.co, { date, vouchertypename, narration: '', partyledgername: 'Walk-in', allledgerentries: [{ ledgername: 'Walk-in', amount }, { ledgername: 'Cash', amount: `-${amount}` }], ...over });
  save('20260501', '100.00');
  save('20260601', '30.00');
  save('20260602', '7.00');
  save('20260601', '1000.00', { isoptional: true });
  save('20260601', '1000.00', { ispostdated: true, date: '20991231' });
  save('20260601', '1000.00', {}, 'Memorandum');
  save('20260601', '1000.00', {}, 'Delivery Note');
  Object.assign(save('20260601', '1000.00'), { cancelled: true });
  cash.closingbalance.value = '-637.00';
  tally.co.masters++;
  const s = (await statement(CASH, '20260601', '20260601')).body;
  assert.deepEqual([s.opening, s.debit, s.credit, s.closing, s.agrees], [-60000, 3000, 0, -63000, true]);
  assert.deepEqual(s.rows.map((r: any) => [r.other, r.debit, r.balance]), [['Walk-in', 3000, -63000]]);
  cash.closingbalance.value = '-600.00';
  tally.co.masters++;
  assert.equal((await statement(CASH, '20260601', '20260601')).body.agrees, false);
  assert.equal((await statement(`${G}-5`, '20260601', '20260601')).code, 409);
  for (const p of tally.posts.filter((x) => x.body.tdlmessage?.[0].definitions[0].attributes[0].Type === 'Ledger')) assert.ok(!JSON.stringify(p.body.static_variables).includes('svFromDate'));
});

test('the catalogue refuses a change without the voucher it is for, or to another type', () => {
  const m = { type: 'Payment', date: '20260501', party: 'P', account: 'A', paise: 1, narration: '', neftReference: null, bills: [] } as any;
  const ref = { guid: 'g', remoteId: 'r', key: 'k', view: 'v', type: 'Payment' };
  assert.throws(() => catalog.writeEntry('C', m, { ...ref, guid: '' }), /voucher it is for/);
  assert.throws(() => catalog.writeEntry('C', m, { ...ref, type: 'Receipt' }), /another type/);
  assert.throws(() => catalog.removeVoucher('C', 'Delete', { ...ref, key: '' }), /voucher it is for/);
  assert.throws(() => catalog.voucherById('C', NaN), /whole number/);
});

test('R21 a voucher that opens a bill keeps its date, because Tally would leave the bill on the old one', async () => {
  await post(receipt({ partyGuid: SHARMA, bills: [{ name: 'N1', type: 'New Ref', amount: '100' }] }));
  const o = await open();
  assert.match(problems(await prepare(edited(o, { date: '20260601' }))), /date: Tally would leave bill N1 on the old date/);
  assert.ok((await prepare(edited(o, { date: '20260601', bills: [] }))).draft);
  assert.ok((await prepare(edited(o, { narration: 'x' }))).draft);
});

test('R24 a period may start and end on any day, although Education mode reads most days as blank', async () => {
  for (const date of ['20260531', '20260601', '20260602', '20260701']) tally.save(tally.co, { date, vouchertypename: 'Receipt', narration: '', allledgerentries: [] });
  const list = async (from: string, to: string) => (await call('GET', `/api/companies/${G}/vouchers?from=${from}&to=${to}`)).body.map((v: any) => v.date);
  assert.deepEqual(await list('20260602', '20260630'), ['20260602']);
  assert.deepEqual(await list('20260515', '20260615'), ['20260602', '20260601', '20260531']);
  assert.deepEqual(await list('20261205', '20261215'), []);
});

test('R29 a refusal shows the reason Tally logged', async () => {
  await post(receipt());
  const { draft } = await prepare({ type: 'Delete', target: (await open()).target });
  tally.fault = 'cannot be deleted';
  const d = await act(draft);
  assert.equal(d.state, 'refused');
  assert.deepEqual(d.tallySays, ['Cannot be deleted!']);
});

test('R30 a voucher this app made is changed in place, by the ID it was made with', async () => {
  await post(receipt());
  const made = saved();
  assert.match(made.remote, /^tallyweb-/);
  const { draft } = await prepare(edited(await open(), { amount: '150' }));
  assert.equal((await act(draft)).state, 'posted');
  assert.equal(lastWrite().metadata.remoteid, made.remote);
  assert.equal(tally.co.saved.length, 1);
  tally.save(tally.co, { ...made.body }, 'Receipt'); // one made in Tally itself has its GUID as its ID
  const own = saved();
  const r = await prepare({ type: 'Delete', target: (await open(own)).target });
  assert.equal((await act(r.draft)).state, 'posted');
  assert.equal(lastWrite().metadata.remoteid, own.guid);
});

test('R30 without its ID in the log, a change that makes a second voucher is reported, not called done', async () => {
  await post(receipt());
  fs.writeFileSync(path.join(dir, 'log.jsonl'), ''); // as on another computer
  const { draft } = await prepare(edited(await open(), { amount: '150' }));
  const d = await act(draft);
  assert.equal(d.state, 'mismatch');
  assert.match(d.note, /made a new receipt instead of changing this one/);
});

test('R31 a Bank Date is set as a change of that voucher, only on a day Tally keeps, read back, and kept through later changes', async () => {
  await post(receipt({ accountGuid: BANK }));
  let o = await open();
  assert.ok(o.opened, o.problem);
  assert.equal(o.opened.form.bankDate, '');
  let r = await prepare(edited(o, { bankDate: '20260510' }));
  assert.match(problems(r), /^bankDate: Education mode only keeps a bank date on the 1st, 2nd or 31st/);
  assert.match(problems(await prepare(edited(o, { bankDate: '20990102' }))), /bank date cannot be in the future/);

  r = await prepare(edited(o, { bankDate: '20260502' }));
  assert.deepEqual(r.draft.changes.map((c: any) => `${c.what}: ${c.from} > ${c.to}`), ['Bank date: Blank > 02 May 2026']);
  assert.equal((await act(r.draft)).state, 'posted');
  assert.deepEqual(lastWrite().allledgerentries[1].bankallocations, [{ amount: '-100.00', bankersdate: '20260502' }], 'only the amount and the date: Tally makes them details of the type "Others"');

  o = await open();
  assert.equal(o.opened.form.bankDate, '20260502');
  assert.equal((await act((await prepare(edited(o, { narration: 'rent' }))).draft)).state, 'posted');
  assert.equal(lastWrite().allledgerentries[1].bankallocations[0].bankersdate, '20260502', 'a later change keeps it, since bank details are replaced as a whole');

  // Tally drops a Bank Date on a refused day while reporting "altered"; the read-back catches it.
  await call('POST', '/api/settings', { edition: 'full' });
  const d = await act((await prepare(edited(await open(), { bankDate: '20260510' }))).draft);
  assert.equal(d.state, 'mismatch');
  assert.ok(d.differences.some((x: string) => /^Bank date: approved 20260510, Tally has blank/.test(x)), JSON.stringify(d.differences));
});

test('R31 bank details with a Bank Date set in Tally: NEFT ones open with it, a cheque does not open', async () => {
  const made = (bank: object) => tally.save(tally.co, { date: '20260501', vouchertypename: 'Receipt', narration: 'n', partyledgername: 'Walk-in', allledgerentries: [
    { ledgername: 'Walk-in', amount: '100.00' }, { ledgername: 'City Bank', amount: '-100.00', bankallocations: [{ amount: '-100.00', bankersdate: '20260502', ...bank }] }] }, 'Receipt');
  let o = await open(made({ transactiontype: 'Inter Bank Transfer', transfermode: 'NEFT', instrumentnumber: 'N9' }));
  assert.deepEqual([o.opened.form.neftReference, o.opened.form.bankDate], ['N9', '20260502']);
  o = await open(made({ transactiontype: 'Cheque', instrumentnumber: '000123' }));
  assert.equal(o.opened, null);
  assert.match(o.problem, /bank details this app cannot show/);
});
