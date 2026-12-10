import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { nameKey } from '../server/masters.ts';
import * as catalog from '../server/tally/catalog.ts';
import { itemValue } from '../server/vouchers.ts';
import { FakeTally } from './fake-tally.ts';

let tally: FakeTally, app: ReturnType<typeof createApp>, base: string, dir: string;
const G = 'aaaaaaaa-0000-0000-0000-000000000001';
const CASH = `${G}-1`, BANK = `${G}-2`, SHARMA = `${G}-3`, WALKIN = `${G}-4`;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-web-'));
  tally = new FakeTally();
  app = createApp({ tallyPort: await tally.start(), appPort: 0, writableCompanies: [{ guid: G }] },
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

test('a group and a ledger under it are created, checked and ready to use', async () => {
  const g = await post({ type: 'Group', name: 'North Zone', groupGuid: groupGuid('Sundry Debtors') });
  assert.equal(g.message.group, 'Sundry Debtors');
  await post(ledger('Patel & Sons', 'North Zone', { billWise: true, opening: '1,200.50', openingSide: 'Dr' }));
  const saved = (await call('GET', `/api/companies/${G}/ledgers`)).body.find((l: any) => l.name === 'Patel & Sons');
  assert.deepEqual([saved.group, saved.builtIn, saved.billWise, saved.opening], ['North Zone', 'Sundry Debtors', true, -120050]);
  assert.equal(lastWrite().openingbalance, '-1200.50');
});

test('R17 a name Tally would treat as the same one is stopped before it overwrites anything', async () => {
  for (const name of ['Walk-in', 'WALK IN', 'walkin', ' W.a.l.k / in ']) {
    const r = await prepare(ledger(name, 'Sundry Creditors'));
    assert.match(problems(r), /name: Walk-in already exists/, name);
  }
  assert.match(problems(await prepare({ type: 'Group', name: 'sundry-debtors', groupGuid: groupGuid('Current Assets') })), /already exists/);
  assert.equal(tally.writes.length, 0);
  assert.notEqual(nameKey('Café'), nameKey('Cafe')); // tried on the real one
  assert.notEqual(nameKey('રામ'), nameKey('રમ'));
});

test('R17 an alias counts as a name', async () => {
  tally.co.ledgers[3].languagename = [{ name: [{ metadata: true, type: 'String' }, 'Walk-in', 'Counter sales'] }];
  tally.co.masters++;
  assert.match(problems(await prepare(ledger('Counter Sales', 'Sundry Debtors'))), /already exists/);
});

test('R17 a ledger added in Tally after the review stops the approval', async () => {
  const { draft } = await prepare(ledger('New One', 'Sundry Debtors'));
  tally.co.ledgers.push({ ...tally.co.ledgers[3], metadata: { type: 'Ledger', name: 'new-one' }, guid: `${G}-900` });
  tally.co.masters++;
  assert.match((await act(draft)).error, /already exists/);
  assert.equal(tally.writes.length, 0);
});

test('R17 a ledger that Tally changed instead of creating is never called posted', async () => {
  const { draft } = await prepare(ledger('New One', 'Sundry Debtors'));
  tally.meanwhile = () => { tally.co.ledgers.push({ ...structuredClone(tally.co.ledgers[3]), metadata: { type: 'Ledger', name: 'NEW ONE', reservedname: '' } }); };
  const d = await act(draft);
  assert.equal(d.state, 'mismatch');
  assert.match(d.note, /changed it/);
});

test('a ledger needs a real group, and its details must fit that group', async () => {
  assert.match(problems(await prepare({ type: 'Ledger', name: 'X', groupGuid: 'nope' })), /group:/);
  assert.match(problems(await prepare({ type: 'Ledger', name: ' .-', groupGuid: groupGuid('Capital Account') })), /Enter a name/);
  assert.match(problems(await prepare(ledger('Rent', 'Indirect Expenses', { opening: '5' }))), /start at zero/);
  assert.match(problems(await prepare(ledger('Rent', 'Indirect Expenses', { dutyHead: 'CGST' }))), /Duties & Taxes/);
  await post(ledger('CGST', 'Duties & Taxes', { dutyHead: 'CGST' }));
  assert.equal(lastWrite().taxtype, 'GST');
});

test('R13 a ledger stored differently, and one whose reply was lost, are told apart', async () => {
  tally.fault = 'save differently';
  let d = await act((await prepare(ledger('One', 'Sundry Debtors'))).draft);
  assert.equal(d.state, 'mismatch');
  assert.match(d.differences[0], /Group: approved Sundry Debtors/);

  tally.fault = 'lose reply after saving';
  d = await act((await prepare(ledger('Two', 'Sundry Debtors'))).draft);
  assert.equal(d.state, 'unknown');
  await call('GET', '/api/status');
  await new Promise((r) => setTimeout(r, 50));
  d = await act(d, 'check');
  assert.equal(d.state, 'posted');

  tally.fault = 'lose reply before saving';
  d = await act((await prepare(ledger('Three', 'Sundry Debtors'))).draft);
  await call('GET', '/api/status');
  d = await act(d, 'check');
  assert.deepEqual([d.state, d.canResend], ['unknown', true]);
  assert.equal((await act(d, 'resend')).state, 'posted');
});

test('a contra moves money only between cash and bank', async () => {
  const d = await post(voucher('Contra', { lines: [dr(BANK, '500'), cr(CASH, '500')] }));
  assert.equal(d.message.paise, 50000);
  assert.deepEqual(lastWrite().allledgerentries.map((l: any) => [l.ledgername, l.amount]), [['City Bank', '-500.00'], ['Cash', '500.00']]);
  assert.match(problems(await prepare(voucher('Contra', { lines: [dr(WALKIN, '5'), cr(CASH, '5')] }))), /only moves money/);
  assert.match(problems(await prepare(voucher('Contra', { lines: [dr(CASH, '5'), cr(CASH, '5')] }))), /both sides/);
});

test('a journal takes many lines, must balance, and leaves cash alone', async () => {
  await post(ledger('Rent', 'Indirect Expenses'));
  await post(ledger('Capital', 'Capital Account'));
  const rent = ledgerGuid('Rent'), capital = ledgerGuid('Capital');
  const r = await prepare(voucher('Journal', { lines: [dr(rent, '60.10'), dr(WALKIN, '39.90'), cr(SHARMA, '100')] }));
  assert.match(r.draft.warnings.join(), /Sharma Traders keeps its balance bill by bill/);
  assert.equal((await act(r.draft)).state, 'posted');
  assert.match(problems(await prepare(voucher('Journal', { lines: [dr(rent, '60'), cr(capital, '50')] }))), /must be equal/);
  assert.match(problems(await prepare(voucher('Journal', { lines: [dr(rent, '60'), cr(CASH, '60')] }))), /do not go in a journal/);
  assert.match(problems(await prepare(voucher('Journal', { lines: [dr(rent, '60')] }))), /one debit and one credit/);
  assert.match(problems(await prepare(voucher('Journal', { lines: [dr(rent, ''), cr('', '1')] }))), /lines.0: Enter an amount.*lines.1: Choose a ledger/);
});

test('a sale without stock opens a bill, and a credit note settles it', async () => {
  await post(ledger('Sales', 'Sales Accounts'));
  await post(ledger('Discount', 'Indirect Expenses'));
  const sales = ledgerGuid('Sales'), discount = ledgerGuid('Discount');
  const lines = [{ ledgerGuid: sales, amount: '1000' }, { ledgerGuid: discount, amount: '50', less: true }];
  const d = await post(voucher('Sales', { partyGuid: SHARMA, lines, bill: 'INV-1', reference: 'PO 9' }));
  assert.equal(d.message.paise, 95000);
  assert.deepEqual(lastWrite().allledgerentries.map((l: any) => [l.ledgername, l.amount]), [['Sharma Traders', '-950.00'], ['Sales', '1000.00'], ['Discount', '-50.00']]);
  assert.match(problems(await prepare(voucher('Sales', { partyGuid: SHARMA, lines, bill: 'inv-1' }))), /already an open bill/);
  const back = (amount: string) => voucher('Credit Note', { partyGuid: SHARMA, lines: [{ ledgerGuid: sales, amount }], bill: 'INV-1' });
  assert.match(problems(await prepare(back('951'))), /More than what is due/);
  await post(back('950'));
  assert.equal(lastWrite().allledgerentries[0].amount, '950.00');
  assert.match(problems(await prepare(back('1'))), /not an open bill/);
});

test('a purchase is the mirror of a sale', async () => {
  await post(ledger('Goods', 'Indirect Expenses'));
  await post(voucher('Purchase', { partyGuid: WALKIN, lines: [{ ledgerGuid: ledgerGuid('Goods'), amount: '10' }] }));
  assert.deepEqual(lastWrite().allledgerentries.map((l: any) => l.amount), ['10.00', '-10.00']);
});

test('R14 a company with GST is always told that nobody works the tax out', async () => {
  await post(ledger('Sales', 'Sales Accounts'));
  await post(ledger('CGST', 'Duties & Taxes', { dutyHead: 'CGST' }));
  tally.co.gst = true;
  const lines = [{ ledgerGuid: ledgerGuid('Sales'), amount: '100' }];
  assert.match((await prepare(voucher('Sales', { partyGuid: WALKIN, lines }))).draft.warnings.join(), /No GST is included/);
  const r = await prepare(voucher('Sales', { partyGuid: WALKIN, lines: [...lines, { ledgerGuid: ledgerGuid('CGST'), amount: '9' }] }));
  assert.match(r.draft.warnings.join(), /exactly as you typed it/);
  assert.equal(r.draft.message.paise, 10900);
});

test('R18 goods are valued exactly, and a quantity Tally would round is stopped', async () => {
  assert.deepEqual(itemValue('2.5', '66.67', 2), { quantity: '2.5', rate: 6667, paise: 16668 });
  assert.deepEqual(itemValue('02.50', '10', 1), { quantity: '2.5', rate: 1000, paise: 2500 });
  for (const q of ['1.5', '0', '', '-1', '1e3']) assert.equal(itemValue(q, '10', 0), null, q);

  const item = tally.stock('Cotton', 'kg', 2);
  const box = tally.stock('Box', 'nos', 0);
  await post(ledger('Sales', 'Sales Accounts'));
  const sale = (items: any[]) => voucher('Sales', { partyGuid: WALKIN, accountGuid: ledgerGuid('Sales'), items, lines: [] });
  const d = await post(sale([{ itemGuid: item, quantity: '2.5', rate: '40' }, { itemGuid: box, quantity: '3', rate: '10' }]));
  assert.equal(d.message.paise, 13000);
  assert.match(problems(await prepare(sale([{ itemGuid: box, quantity: '1.5', rate: '10' }]))), /no decimals/);
  assert.match(problems(await prepare({ ...sale([{ itemGuid: box, quantity: '1', rate: '10' }]), accountGuid: '' })), /account:/);
});

test('R18 R13 a quantity stored differently is noticed', async () => {
  const item = tally.stock('Cotton', 'kg', 2);
  await post(ledger('Sales', 'Sales Accounts'));
  const { draft } = await prepare(voucher('Sales', { partyGuid: WALKIN, accountGuid: ledgerGuid('Sales'), items: [{ itemGuid: item, quantity: '2.5', rate: '40' }] }));
  tally.meanwhile = () => { tally.co.units[0].decimalplaces.value = ' 0'; };
  const d = await act(draft);
  assert.equal(d.state, 'mismatch');
  assert.match(d.differences.join(), /Items: approved Cotton 2.5 kg.*Tally has Cotton 3 kg/);
});

test('a stock journal moves goods without touching any ledger', async () => {
  const a = tally.stock('Cotton', 'kg', 2), b = tally.stock('Shirt', 'nos', 0);
  await post(voucher('Stock Journal', { items: [{ itemGuid: a, quantity: '4', rate: '25', side: 'out' }, { itemGuid: b, quantity: '2', rate: '50', side: 'in' }] }));
  assert.equal(lastWrite().inventoryentriesin[0].stockitemname, 'Shirt');
  assert.equal(lastWrite().inventoryentriesin[0].amount, '-100.00');
  assert.equal(lastWrite().partyledgername, undefined);
  assert.ok(!JSON.stringify(lastWrite()).includes('ledgername'));
});

test('types that are off, unproven or numbered by hand cannot be posted', async () => {
  const lines = [dr(BANK, '5'), cr(WALKIN, '5')];
  assert.match(problems(await prepare(voucher('Memorandum', { lines }))), /Switched off/);
  assert.match(problems(await prepare(voucher('Payroll', { lines }))), /Enter it in Tally/);
  assert.match(problems(await prepare(voucher('Physical Stock', { lines }))), /refused this type/);
  const memo = tally.co.types.find((t) => t.metadata.name === 'Memorandum');
  memo.isactive.value = true; tally.co.masters++;
  const r = await prepare(voucher('Memorandum', { lines }));
  assert.match(r.draft.warnings.join(), /out of the accounts/);
  memo.numberingmethod.value = 'Manual'; tally.co.masters++;
  assert.match(problems(await prepare(voucher('Memorandum', { lines }))), /typed by hand/);
  assert.equal(tally.writes.length, 0);
});

test('a company\'s own type follows the type it is based on', async () => {
  await post(ledger('Sales', 'Sales Accounts'));
  await post(voucher('Cash Sale', { partyGuid: CASH, lines: [{ ledgerGuid: ledgerGuid('Sales'), amount: '70' }] }));
  assert.deepEqual([lastWrite().metadata.vchtype, lastWrite().vouchertypename], ['Cash Sale', 'Cash Sale']);
});

test('R19 orders and delivery notes carry their number and due date', async () => {
  for (const t of tally.co.types) t.isactive.value = true;
  const item = tally.stock('Box', 'nos', 0);
  await post(ledger('Sales', 'Sales Accounts'));
  const body = { partyGuid: WALKIN, accountGuid: ledgerGuid('Sales'), items: [{ itemGuid: item, quantity: '1', rate: '10' }] };
  assert.match(problems(await prepare(voucher('Sales Order', body))), /tracking:.*dueDate:/);
  assert.match(problems(await prepare(voucher('Sales Order', { ...body, tracking: 'SO-1', dueDate: '20260615' }))), /dueDate: Education/);
  await post(voucher('Sales Order', { ...body, tracking: 'SO-1', dueDate: '20260702' }));
  assert.equal(lastWrite().reference, 'SO-1');
  assert.deepEqual([lastWrite().allinventoryentries[0].batchallocations[0].orderno, lastWrite().allinventoryentries[0].batchallocations[0].orderduedate], ['SO-1', '2-Jul-26']);
  await post(voucher('Delivery Note', { ...body, tracking: 'DN-1' }));
  await post(voucher('Rejections In', { ...body, tracking: 'DN-1' }));
  assert.equal(lastWrite().ledgerentries, undefined);
});

test('R6 R5 the approval rules hold for every type', async () => {
  const contra = voucher('Contra', { lines: [dr(BANK, '500'), cr(CASH, '500')] });
  const { draft } = await prepare(contra);
  assert.match((await call('POST', `/api/entries/${draft.id}/approve`, { fingerprint: 'other' })).body.note, /approve again/);
  tally.fault = 'lose reply after saving';
  let d = await act(draft);
  assert.equal(d.state, 'unknown');
  await call('GET', '/api/status');
  d = await act(d, 'check');
  assert.equal(d.state, 'posted');
  assert.equal(tally.co.saved.length, 1);
  assert.match((await prepare(contra)).draft.warnings.join(), /same lines and date/);
  assert.match(problems(await prepare({ ...contra, date: '20260510' })), /Education mode/);
  const log = fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8');
  assert.ok(log.includes('create contra') && !log.includes('City Bank'));
});

test('the catalogue refuses a voucher that does not balance or was never tried', () => {
  const v: catalog.VoucherMessage = { type: 'Voucher', base: 'Journal', typeName: 'Journal', date: '20260501', narration: '', party: null, reference: '', tracking: '', dueDate: '',
    paise: 100, lines: [{ ledger: 'A', paise: -100 }, { ledger: 'B', paise: 99 }], items: [], bill: null };
  assert.throws(() => catalog.writeVoucher('Co', v, { remoteId: 'id' }), /balance/);
  assert.throws(() => catalog.writeVoucher('Co', { ...v, base: 'Payroll' as any }, { remoteId: 'id' }), /never tried/);
});
