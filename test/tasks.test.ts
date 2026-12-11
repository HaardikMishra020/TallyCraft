// The assistant's other tasks: new masters, other vouchers, and changes. As for receipts, only the user's own words may fill a form,
// records are matched here, and a doubt leaves the field empty with a reason.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftTasks, type Books, type Task } from '../server/assistant/drafts.ts';
import { KINDS, SCHEMA } from '../server/assistant/reader.ts';
import type { Inventory, Ledger, Setup, Voucher } from '../server/tally/client.ts';

const led = (name: string, group: string, kind: Ledger['kind'] = 'other'): Ledger => ({ guid: `g-${name}`, name, group, billWise: false, balance: 0, kind, builtIn: '', names: [name], opening: 0, dutyHead: '', alterId: 3, openingBills: false });
const LEDGERS = [led('Cash', 'Cash-in-Hand', 'cash'), led('HDFC Bank', 'Bank Accounts', 'bank'), led('Sharma Traders', 'Sundry Debtors'), led('Verma Supplies', 'Sundry Creditors'),
  led('Sales', 'Sales Accounts'), led('Purchases', 'Purchase Accounts'), led('Office Rent', 'Indirect Expenses'), led('Capital', 'Capital Account')];
const group = (name: string, builtIn = name) => ({ guid: `gr-${name}`, name, parent: '', builtIn, revenue: false, names: [name] });
const type = (name: string, base = name) => ({ guid: `t-${name}`, name, base, own: name !== base, active: true, numbering: 'Automatic', optional: false });
const SETUP: Setup = {
  types: [type('Receipt'), type('Payment'), type('Contra'), type('Journal'), type('Sales'), type('Purchase'), type('Stock Journal'), type('Sales Order')],
  groups: [group('Sundry Debtors'), group('Sundry Creditors'), group('Indirect Expenses'), group('Mumbai Debtors', 'Sundry Debtors')],
  items: [{ guid: 'i-shirt', name: 'Blue Shirt', unit: 'pcs', decimals: 0, problem: '' }, { guid: 'i-cloth', name: 'Cotton Cloth', unit: 'mtr', decimals: 2, problem: '' }],
  godowns: [{ guid: 'gd-main', name: 'Main Location' }, { guid: 'gd-shop', name: 'Andheri Shop' }],
};
const master = (guid: string, name: string, under = '') => ({ guid, name, names: [name], under });
const INVENTORY: Inventory = {
  groups: [master('sg-fab', 'Fabrics'), master('sg-ready', 'Readymade')], categories: [master('sc-brand', 'Brand A')], godowns: [master('gd-main', 'Main Location'), master('gd-shop', 'Andheri Shop')],
  units: [{ guid: 'u-pcs', name: 'pcs', names: ['pcs'], formalName: 'Pieces', simple: true, decimals: 0 }, { guid: 'u-mtr', name: 'mtr', names: ['mtr'], formalName: 'Metres', simple: true, decimals: 2 }], items: [],
};
const saved = (masterId: number, type: string, party: string, total: number, date = '20261201', number = String(masterId)): Voucher => ({
  guid: `v-${masterId}`, masterId, alterId: 10 + masterId, type, number, date, party, narration: '', lines: [], total, reference: '', items: [], cancelled: false, optional: false, postDated: false, ref: {} as any, extras: [] as any,
});
const VOUCHERS = [saved(1, 'Receipt', 'Sharma Traders', 500000), saved(2, 'Receipt', 'Sharma Traders', 700000, '20261202'), saved(3, 'Payment', 'Office Rent', 800000), saved(4, 'Sales', 'Sharma Traders', 1200000, '20261031')];
let asked: string[] = [];
const books = (): Books => ({
  edition: 'full', today: '20261210', ledgers: LEDGERS, openBills: async () => [],
  setup: async () => { asked.push('setup'); return SETUP; }, inventory: async () => { asked.push('inventory'); return INVENTORY; },
  vouchers: async (from, to) => { asked.push(`vouchers ${from}-${to}`); return VOUCHERS.filter((v) => v.date >= from && v.date <= to); },
});
const answer = (over: object) => ({
  kind: 'other', quote: '', party: null, partyLatin: null, account: null, accountLatin: null, mode: 'unsaid', amount: null, amountQuote: null, date: null, dateQuote: null,
  reference: null, bills: [], narration: null, voucherType: null, name: null, under: null, unit: null, category: null, formalName: null, decimals: null, side: 'unsaid',
  lines: [], items: [], target: { record: 'none', voucherType: null, party: null, partyLatin: null, amount: null, amountQuote: null, date: null, dateQuote: null, number: null }, ...over,
});
async function one(words: string, over: object): Promise<Task> {
  asked = [];
  const [t] = await draftTasks({ tasks: [answer(over)] }, words, books());
  return t;
}
const of = <T extends Task['type']>(t: Task, kind: T) => { assert.equal(t.type, kind, JSON.stringify(t)); return t as Extract<Task, { type: T }>; };
const labels = (t: { notes: { label: string; from: string }[] }, from: string) => t.notes.filter((n) => n.from === from).map((n) => n.label);

test('the AI is asked for every kind the app can make or change, in a strict shape', () => {
  for (const k of ['voucher', 'ledger', 'group', 'unit', 'stock-group', 'category', 'godown', 'stock-item', 'edit', 'cancel', 'delete']) assert.ok(KINDS.includes(k as any), k);
  const item = SCHEMA.properties.tasks.items;
  assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort()); // strict outputs need every field listed
});

test('a new ledger is filled in from the words, with its group and opening balance', async () => {
  const t = of(await one('Make ledger Mehta Traders under Sundry Debtors, opening 5,000 debit', { kind: 'ledger', name: 'Mehta Traders', under: 'Sundry Debtors', amount: '5000', amountQuote: '5,000', side: 'debit' }), 'Master');
  assert.equal(t.master, 'Ledger');
  assert.deepEqual(t.values, { name: 'Mehta Traders', groupGuid: 'gr-Sundry Debtors', billWise: true, opening: '5000.00', openingSide: 'Dr', dutyHead: '' });
  assert.deepEqual(labels(t, 'missing'), []);
  assert.deepEqual(asked, ['setup']); // nothing about stock is read for a ledger
});

test('a name or group the user did not write is left out, and a loose group is only suggested', async () => {
  const t = of(await one('new ledger for rent', { kind: 'ledger', name: 'Rent Expense', under: 'Indirect Expenses' }), 'Master');
  assert.equal(t.values.name, '');
  assert.equal(t.values.groupGuid, '');
  assert.deepEqual(labels(t, 'missing'), ['Name', 'Group']);
  const two = of(await one('ledger Joshi under debtors', { kind: 'ledger', name: 'Joshi', under: 'debtors' }), 'Master');
  assert.equal(two.values.groupGuid, ''); // Sundry Debtors and Mumbai Debtors both fit
  assert.match(two.notes.find((n) => n.label === 'Group')!.text, /2 groups fit/);
});

test('an opening balance without a side is a suggestion, from the group', async () => {
  const t = of(await one('ledger Verma Co under Sundry Creditors opening 2000', { kind: 'ledger', name: 'Verma Co', under: 'Sundry Creditors', amount: '2000', amountQuote: '2000' }), 'Master');
  assert.equal(t.values.openingSide, 'Cr');
  assert.equal(t.notes.find((n) => n.label === 'Opening balance')!.from, 'suggested');
  const wrong = of(await one('ledger Verma Co under Sundry Creditors', { kind: 'ledger', name: 'Verma Co', under: 'Sundry Creditors', amount: '2000', amountQuote: '2000' }), 'Master');
  assert.equal(wrong.values.opening, ''); // the AI made up an amount
});

test('a stock item gets its group, unit, category and opening stock, matched here', async () => {
  const t = of(await one('Make stock item Red Shirt under Readymade in pcs, brand A, opening 20 at 350 in Andheri Shop', {
    kind: 'stock-item', name: 'Red Shirt', under: 'Readymade', unit: 'pcs', category: 'brand A', items: [{ item: null, quantity: '20', rate: '350', rateQuote: '350', godown: 'Andheri Shop', direction: 'unsaid' }],
  }), 'Stock');
  assert.equal(t.stock, 'StockItem');
  assert.deepEqual(t.values, { name: 'Red Shirt', underGuid: 'sg-ready', formalName: '', decimals: '0', categoryGuid: 'sc-brand', unitGuid: 'u-pcs', godownGuid: 'gd-shop', quantity: '20', rate: '350.00' });
  assert.deepEqual(labels(t, 'missing'), []);
});

test('an unknown unit is left for the user, and nothing is invented for it', async () => {
  const t = of(await one('stock item Steel Rod in kg', { kind: 'stock-item', name: 'Steel Rod', unit: 'kg' }), 'Stock');
  assert.equal(t.values.unitGuid, '');
  assert.match(t.notes.find((n) => n.label === 'Counted in')!.text, /No unit is called “kg”/);
});

test('a unit needs a short symbol, and a thing to stock is pointed to the stock item form', async () => {
  const t = of(await one('make a iphone duo stock unit', { kind: 'unit', name: 'iphone duo' }), 'Stock');
  assert.equal(t.stock, 'Unit');
  assert.match(t.notes.find((n) => n.label === 'Symbol' && n.from === 'missing')!.text, /make it a stock item instead/);
  const ok = of(await one('new unit box, full name Boxes, 0 decimals', { kind: 'unit', name: 'box', formalName: 'Boxes', decimals: '0' }), 'Stock');
  assert.deepEqual([ok.values.name, ok.values.formalName, ok.values.decimals], ['box', 'Boxes', '0']);
  assert.deepEqual(labels(ok, 'missing'), []);
});

test('godowns, stock groups and categories go under what was named, or the main level', async () => {
  const g = of(await one('New godown Pune Store', { kind: 'godown', name: 'Pune Store' }), 'Stock');
  assert.deepEqual([g.stock, g.values.name, g.values.underGuid], ['Godown', 'Pune Store', '']);
  const s = of(await one('stock group Denim under Fabrics', { kind: 'stock-group', name: 'Denim', under: 'Fabrics' }), 'Stock');
  assert.deepEqual([s.stock, s.values.underGuid], ['StockGroup', 'sg-fab']);
});

test('a contra and a journal get their lines and sides from the words', async () => {
  const c = of(await one('Moved 5,000 from cash to HDFC on 1 Dec', {
    kind: 'voucher', voucherType: 'contra', date: '2026-12-01', dateQuote: '1 Dec', amount: '5000', amountQuote: '5,000',
    lines: [{ ledger: 'cash', side: 'credit', amount: '5000', amountQuote: '5,000' }, { ledger: 'HDFC', side: 'debit', amount: null, amountQuote: null }],
  }), 'Voucher');
  assert.equal(c.typeName, 'Contra');
  assert.deepEqual(c.values.lines, [{ ledgerGuid: 'g-Cash', side: 'Cr', amount: '5000.00', less: false }, { ledgerGuid: 'g-HDFC Bank', side: 'Dr', amount: '5000.00', less: false }]);
  assert.equal(c.notes[0].from, 'suggested'); // "contra" was not written: it is how the AI read "moved"
  const j = of(await one('journal: debit Office Rent 3000, credit Capital 3000', {
    kind: 'voucher', voucherType: 'journal', lines: [{ ledger: 'Office Rent', side: 'debit', amount: '3000', amountQuote: '3000' }, { ledger: 'Capital', side: 'credit', amount: '3000', amountQuote: '3000' }],
  }), 'Voucher');
  assert.deepEqual(j.values.lines.map((l) => [l.ledgerGuid, l.side, l.amount]), [['g-Office Rent', 'Dr', '3000.00'], ['g-Capital', 'Cr', '3000.00']]);
});

test('a journal does not take a cash ledger, and a side that was not said is asked for', async () => {
  const j = of(await one('journal cash 100 rent 100', {
    kind: 'voucher', voucherType: 'journal', lines: [{ ledger: 'cash', side: 'unsaid', amount: '100', amountQuote: '100' }, { ledger: 'rent', side: 'unsaid', amount: '100', amountQuote: '100' }],
  }), 'Voucher');
  assert.equal(j.values.lines[0].ledgerGuid, '');
  assert.deepEqual(labels(j, 'missing'), ['Line 1', 'Line 1', 'Line 2']);
});

test('a sale without goods books the amount to the ledger named, with the bill', async () => {
  const s = of(await one('Sold 40,000 to Sharma, booked to Sales, bill S-12', { kind: 'voucher', voucherType: 'sales', party: 'Sharma', account: 'Sales', amount: '40000', amountQuote: '40,000', bills: ['S-12'] }), 'Voucher');
  assert.deepEqual([s.values.partyGuid, s.values.bill], ['g-Sharma Traders', 'S-12']);
  assert.deepEqual(s.values.lines, [{ ledgerGuid: 'g-Sales', side: 'Cr', amount: '40000.00', less: false }]);
  const lined = of(await one('Sold 40,000 to Sharma, booked to Sales', { kind: 'voucher', voucherType: 'sales', party: 'Sharma', amount: '40000', amountQuote: '40,000', lines: [{ ledger: 'Sales', side: 'credit', amount: null, amountQuote: null }] }), 'Voucher');
  assert.deepEqual(lined.values.lines, [{ ledgerGuid: 'g-Sales', side: 'Cr', amount: '40000.00', less: false }]);
});

test('a sale of goods matches each item, its quantity and rate, and asks for the sales ledger', async () => {
  const s = of(await one('Sold 10 blue shirt at 450 to Sharma from Andheri Shop', {
    kind: 'voucher', voucherType: 'sales', party: 'Sharma', items: [{ item: 'blue shirt', quantity: '10', rate: '450', rateQuote: '450', godown: 'Andheri Shop', direction: 'unsaid' }],
  }), 'Voucher');
  assert.deepEqual(s.values.items, [{ itemGuid: 'i-shirt', quantity: '10', rate: '450.00', godownGuid: 'gd-shop', side: 'in' }]);
  assert.deepEqual(labels(s, 'missing'), ['Booked to']);
  const made = of(await one('Sold 12 blue shirt to Sharma', { kind: 'voucher', voucherType: 'sales', party: 'Sharma', items: [{ item: 'blue shirt', quantity: '15', rate: '450', rateQuote: '450', godown: null, direction: 'unsaid' }] }), 'Voucher');
  assert.deepEqual([made.values.items[0].quantity, made.values.items[0].rate], ['', '']); // neither 15 nor 450 was written
});

test('a voucher type that is not offered here is declined with the reason', async () => {
  const t = await one('payroll for December', { kind: 'voucher', voucherType: 'payroll' });
  assert.equal(t.type, null);
  assert.match((t as any).reason, /No voucher type here fits/);
  assert.match((await one('make a voucher', { kind: 'voucher' }) as any).reason, /Say which kind/);
});

test('an edit finds the one voucher described, and carries only the new values', async () => {
  const t = of(await one('Change Sharma’s receipt of 5,000 to 6,000', {
    kind: 'edit', amount: '6000', amountQuote: '6,000',
    target: { record: 'voucher', voucherType: 'receipt', party: 'Sharma', partyLatin: null, amount: '5000', amountQuote: '5,000', date: null, dateQuote: null, number: null },
  }), 'Change');
  assert.deepEqual(t.found.map((v) => v.masterId), [1]);
  assert.deepEqual(t.changes, { amount: '6000.00' });
  assert.ok(asked.includes('vouchers 20260401-20261210')); // this financial year, up to today
  const copied = of(await one('Change Sharma’s receipt of 5,000 to 6,000', { // the AI copied the amount into the number, as Groq did once
    kind: 'edit', amount: '6000', amountQuote: '6,000',
    target: { record: 'voucher', voucherType: 'receipt', party: 'Sharma', partyLatin: null, amount: '5000', amountQuote: '5,000', date: null, dateQuote: null, number: '5,000' },
  }), 'Change');
  assert.deepEqual(copied.found.map((v) => v.masterId), [1]);
  const left = of(await one('Change the receipt of 7,000 to 7,500', { // Groq left out the old amount once
    kind: 'edit', amount: '7500', amountQuote: '7,500', target: { record: 'voucher', voucherType: 'receipt', party: null, partyLatin: null, amount: null, amountQuote: null, date: null, dateQuote: null, number: null },
  }), 'Change');
  assert.deepEqual([left.found.map((v) => v.masterId), left.changes], [[2], { amount: '7500.00' }]);
  const bare = of(await one('Change the receipt of 7,000 to 7,500', { kind: 'edit', target: { record: 'voucher', voucherType: 'receipt', party: null, partyLatin: null, amount: null, amountQuote: null, date: null, dateQuote: null, number: null } }), 'Change');
  assert.deepEqual([bare.found.map((v) => v.masterId), bare.changes], [[2], { amount: '7500.00' }]);
  assert.equal(bare.notes.find((n) => n.label === 'New amount')!.from, 'suggested');
});

test('several vouchers that fit are offered to choose, newest first, and none is a reason', async () => {
  const t = of(await one('delete the receipt from Sharma', { kind: 'delete', target: { record: 'voucher', voucherType: 'receipt', party: 'Sharma', partyLatin: null, amount: null, amountQuote: null, date: null, dateQuote: null, number: null } }), 'Change');
  assert.equal(t.action, 'Delete');
  assert.deepEqual(t.found.map((v) => v.masterId), [2, 1]);
  assert.equal(t.notes[0].from, 'missing');
  const none = await one('cancel the payment to Verma', { kind: 'cancel', target: { record: 'voucher', voucherType: 'payment', party: 'Verma', partyLatin: null, amount: null, amountQuote: null, date: null, dateQuote: null, number: null } });
  assert.match((none as any).reason, /No saved voucher payment with Verma was found in this financial year/);
});

test('a voucher described only by its type is not guessed', async () => {
  const t = await one('delete the sales voucher', { kind: 'delete', target: { record: 'voucher', voucherType: 'sales', party: null, partyLatin: null, amount: null, amountQuote: null, date: null, dateQuote: null, number: null } });
  assert.match((t as any).reason, /Say which voucher to delete/);
});

test('a ledger can be renamed or moved, but not deleted', async () => {
  const t = of(await one('rename ledger Office Rent to Shop Rent', { kind: 'edit', name: 'Shop Rent', target: { record: 'ledger', voucherType: null, party: 'Office Rent', partyLatin: null, amount: null, amountQuote: null, date: null, dateQuote: null, number: null } }), 'Change');
  assert.deepEqual([t.record, t.ledger?.name, t.changes.name], ['ledger', 'Office Rent', 'Shop Rent']);
  const gone = await one('delete ledger Office Rent', { kind: 'delete', target: { record: 'ledger', voucherType: null, party: 'Office Rent', partyLatin: null, amount: null, amountQuote: null, date: null, dateQuote: null, number: null } });
  assert.match((gone as any).reason, /cannot be deleted in this app/);
});

test('old answers without the new fields still work for receipts', async () => {
  const [t] = await draftTasks({ tasks: [{ kind: 'receipt', quote: 'Received 500 from Sharma in cash', party: 'Sharma', amount: '500', amountQuote: '500', mode: 'cash' }] }, 'Received 500 from Sharma in cash', books());
  assert.equal(t.type, 'Receipt');
});
