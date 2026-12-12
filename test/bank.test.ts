// Bank statement import: reading the six sample layouts, suggestions that never guess, duplicates, rules, the AI, and posting a line.
// The samples in test/bank-samples/ are made up (tools/bank-samples.ts). Never put a real statement here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { job, masked, placeAnswer } from '../server/bank/ask.ts';
import { rowsOf } from '../server/bank/file.ts';
import { findHeader, guessColumns, readDate, readLines, readMoney, type Line } from '../server/bank/lines.ts';
import { entryBody, inNarration, ruleText, ruleWordsOf, suggest, type Facts } from '../server/bank/suggest.ts';
import type { Reader } from '../server/assistant/reader.ts';
import type { Ledger, Voucher } from '../server/tally/client.ts';
import { FakeTally } from './fake-tally.ts';

const SAMPLES = path.join(import.meta.dirname, 'bank-samples');
const readSample = (name: string) => {
  const rows = rowsOf(new Uint8Array(fs.readFileSync(path.join(SAMPLES, name))));
  const h = findHeader(rows);
  return readLines(rows.slice(h + 1), guessColumns(rows[h]), h + 2);
};

test('the six bank layouts give the same 79 lines, and their balances add up', () => {
  const files = ['hdfc.xls', 'sbi.xls', 'icici.xlsx', 'axis.csv', 'kotak.csv', 'generic.csv'];
  const all = files.map(readSample);
  for (const [i, r] of all.entries()) {
    assert.deepEqual(r.problems, [], files[i]);
    assert.equal(r.lines.length, 79, files[i]);
    assert.deepEqual(r.balance, { opening: 25000000, closing: 25551200, brokenAt: null }, files[i]);
  }
  const plain = (r: (typeof all)[number]) => r.lines.map((l) => [l.date, l.paise, l.direction, l.narration]);
  for (const r of all.slice(1)) assert.deepEqual(plain(r), plain(all[0]));
  assert.equal(all[4].reversed, true, 'Kotak is newest first, and is turned round');
  assert.deepEqual(all[0].lines[3], { row: 11, date: '20261031', narration: 'IGST ON SMS CHARGES', reference: '', paise: 270, direction: 'out', balance: 28498230 });
});

test('dates are read day first, and nothing unsure is guessed', () => {
  assert.equal(readDate('05/12/2026'), '20261205');
  assert.equal(readDate('5-12-26'), '20261205');
  assert.equal(readDate('05.12.2026 10:22:31'), '20261205');
  assert.equal(readDate('5 Dec 2026'), '20261205');
  assert.equal(readDate('05-DEC-26'), '20261205');
  assert.equal(readDate('2026-12-05'), '20261205');
  for (const bad of ['12/31/2026', '31/02/2026', 'Opening Balance', '20261205', '46361', '']) assert.equal(readDate(bad), '', bad);
});

test('amounts are read in paise with their sign, and never rounded', () => {
  assert.equal(readMoney('1,23,456.78'), 12345678);
  assert.equal(readMoney('₹ 500'), 50000);
  assert.equal(readMoney('500.00 Dr'), -50000);
  assert.equal(readMoney('500.00Cr'), 50000);
  assert.equal(readMoney('(1,000.50)'), -100050);
  assert.equal(readMoney('-2.7'), -270);
  assert.equal(readMoney('12.500'), 1250);
  for (const bad of ['12.345', 'abc', '', '-', '1.2.3']) assert.equal(readMoney(bad), null, bad);
});

test('a missing line shows as a balance that does not add up, and a broken row stops the import', () => {
  const rows = [
    ['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance'],
    ['01/11/2026', 'A', '', '100.00', '1100.00'],
    ['02/11/2026', 'B', '50.00', '', '1050.00'],
    ['03/11/2026', 'C', '', '10.00', '1070.00'], // 1060 if nothing were missing
  ];
  const c = guessColumns(rows[0]);
  assert.deepEqual(readLines(rows.slice(1), c, 2).balance, { opening: 100000, closing: 107000, brokenAt: 4 });
  const broken = readLines([...rows.slice(1, 3), ['31/13/2026', 'D', '5.00', '', '1045.00'], ['Closing balance', '', '', '', '1045.00']], c, 2);
  assert.deepEqual(broken.problems, ['Row 4: the date "31/13/2026" could not be read.']);
  assert.equal(broken.skipped, 1, 'the closing balance row is not a transaction');
  assert.match(readLines([['01/11/2026', 'E', '5.00', '6.00', '']], c, 2).problems[0], /not clear whether money came in or went out/);
});

const led = (name: string, kind: Ledger['kind'] = 'other', builtIn = ''): Ledger =>
  ({ guid: `g-${name}`, name, group: builtIn || 'Group', billWise: false, balance: 0, kind, builtIn, names: [name], opening: 0, dutyHead: '', alterId: 1, openingBills: false });
const LEDGERS = [led('Cash', 'cash'), led('City Bank', 'bank'), led('HDFC Current A/c', 'bank'), led('Sharma Traders'), led('Sharma Steel'), led('Verma & Sons'),
  led('Bank Charges'), led('Input IGST', 'other', 'Duties & Taxes'), led('Electricity Expenses'), led('Salary'), led('Interest Received')];
const company = { guid: 'c', name: 'Test Co', booksFrom: '20260401', masters: 1, vouchers: 1, gst: true };
const facts = (over: Partial<Facts> = {}): Facts => ({ company, ledgers: LEDGERS, bank: LEDGERS[1], edition: 'full', today: '20261212', rules: [], vouchers: [], ...over });
const line = (narration: string, rupees: number, date = '20261101', reference = ''): Line =>
  ({ row: 2, date, narration, reference, paise: Math.abs(rupees) * 100, direction: rupees < 0 ? 'out' : 'in', balance: null });
const one = (narration: string, rupees: number, f = facts()) => {
  const [s] = suggest([line(narration, rupees)], f);
  return { type: s.type, ledger: LEDGERS.find((l) => l.guid === s.counterGuid)?.name ?? '', state: s.state, how: s.how, note: s.note };
};

test('each line gets the voucher and ledger a bank line usually means, or none with the reason', () => {
  assert.deepEqual(one('NEFT CR-KKBK0000958-SHARMA TRADERS-OUR CO-KKBKN123', 45000), { type: 'Receipt', ledger: 'Sharma Traders', state: 'ready', how: 'name', note: '' });
  assert.equal(one('UPI-SHARMA TRA-sharma@okaxis-UTIB0000789-631212119900-PAYMENT', 1500).ledger, 'Sharma Traders', 'a name cut short still fits only one ledger');
  assert.equal(one('IMPS-630202113344-VERMA AND SONS-HDFC-XXXX1122', -15000).ledger, 'Verma & Sons');
  assert.deepEqual(one('ATM WDL-SBI ATM MG ROAD-4421', -10000), { type: 'Contra', ledger: 'Cash', state: 'ready', how: 'transfer', note: '' });
  assert.deepEqual(one('CASH DEPOSIT BY SELF', 12000).type, 'Contra');
  assert.deepEqual(one('TRF TO HDFC CURRENT A/C 502000123', -50000), { type: 'Contra', ledger: 'HDFC Current A/c', state: 'ready', how: 'transfer', note: '' });
  assert.equal(one('SMS CHARGES FOR QTR SEP-26', -15).ledger, 'Bank Charges');
  assert.equal(one('BESCOM ELECTRICITY BILL PAYMENT', -6842).ledger, 'Electricity Expenses');
  assert.equal(one('SALARY NOV 2026 RAMESH KUMAR', -28000).ledger, 'Salary');
  assert.equal(one('SB INT CREDIT 01-08-2026 TO 31-10-2026', 1873).ledger, 'Interest Received');
  const unknown = one('UPI/630303114455/PAYMENT FROM PHONEPE/rohit.m@ybl/Yes Bank', 1200);
  assert.deepEqual([unknown.type, unknown.ledger, unknown.state], ['Receipt', '', 'needs']);
  assert.deepEqual([one('NEFT CR-SHARMA-REF 1', 100).ledger, one('NEFT CR-SHARMA-REF 1', 100).state], ['', 'needs'], 'only part of a name: could be any Sharma');
  const two = one('UPI-GUPTA ELEC-g@ybl', 100, facts({ ledgers: [...LEDGERS, led('Gupta Electronics'), led('Gupta Electricals')] }));
  assert.deepEqual([two.ledger, two.state, two.note], ['', 'needs', 'Could be Gupta Electronics or Gupta Electricals. Choose one.']);
});

test('GST on a bank charge goes to input tax only with a warning, and otherwise stays with bank charges; a line is never split', () => {
  const gst = one('IGST ON SMS CHARGES', -2.7);
  assert.equal(gst.ledger, 'Input IGST');
  assert.match(gst.note, /only if the bank's GST invoice shows your GSTIN/);
  const noInput = one('IGST ON SMS CHARGES', -2.7, facts({ ledgers: LEDGERS.filter((l) => l.name !== 'Input IGST') }));
  assert.equal(noInput.ledger, 'Bank Charges');
  assert.match(noInput.note, /kept with Bank Charges/);
  assert.equal(one('GST ON CHQ BOOK CHARGES', -18).ledger, 'Bank Charges', 'plain "GST" does not say which tax, so no tax ledger is picked');
});

test('Education mode blocks other dates, and a line already in Tally is found once', () => {
  assert.deepEqual(suggest([line('NEFT CR-SHARMA TRADERS', 100, '20261110'), line('NEFT CR-SHARMA TRADERS', 100, '20261101')], facts({ edition: 'education' })).map((s) => s.state), ['date', 'ready']);
  const v = (guid: string, date: string, paise: number, reference = ''): Voucher => ({
    guid, masterId: 1, alterId: 1, type: 'Receipt', number: guid, date, party: 'Sharma Traders', narration: '', reference, total: paise, items: null, cancelled: false, optional: false,
    postDated: false, ref: {} as any, extras: [], lines: [{ ledger: 'City Bank', paise: -paise, bills: [], bank: [] }, { ledger: 'Sharma Traders', paise, bills: [], bank: [] }],
  });
  const lines = [line('NEFT CR-SHARMA TRADERS', 500, '20261101'), line('NEFT CR-SHARMA TRADERS', 500, '20261103', 'UTR777'), line('NEFT CR-SHARMA TRADERS', 500, '20261110')];
  const found = suggest(lines, facts({ vouchers: [v('1', '20261102', 50000), v('2', '20261104', 50000, 'UTR777')] }));
  assert.deepEqual(found.map((s) => [s.state, s.duplicate?.number ?? '']), [['entered', '1'], ['entered', '2'], ['ready', '']]);
  assert.equal(suggest([line('PAID TO SHARMA TRADERS', -500, '20261102')], facts({ vouchers: [v('1', '20261102', 50000)] }))[0].state, 'ready', 'money out is not the receipt');
});

test('rules come first, and match whatever separates the words', () => {
  const rules = [{ contains: 'AMAZON PAY INDIA', ledgerGuid: 'g-Bank Charges', ledgerName: 'Bank Charges' }, { contains: 'HDFC', ledgerGuid: 'g-HDFC Current A/c', ledgerName: 'HDFC Current A/c' }];
  assert.equal(one('POS 512345XXXX AMAZON-PAY-INDIA', -3499, facts({ rules })).how, 'rule');
  assert.deepEqual([one('NEFT TO HDFC', -100, facts({ rules })).type, one('NEFT TO HDFC', -100, facts({ rules })).ledger], ['Contra', 'HDFC Current A/c']);
  assert.equal(ruleText('upi-Amazon  pay/india'), 'UPI AMAZON PAY INDIA');
  assert.equal(ruleWordsOf('NEFT CR-KKBK0000958-SHARMA TRADERS-TALLY CRAFT DEMO-KKBKN30310001'), 'SHARMA TRADERS');
  assert.equal(ruleWordsOf('RENT NOV 2026 - KAPOOR PROPERTIES'), 'KAPOOR PROPERTIES');
  assert.deepEqual(inNarration('UPI-HDFC-x@okhdfcbank', LEDGERS.filter((l) => l.kind === 'other')), [], 'a bank name never names a party');
});

test('the AI gets only narrations, numbers hidden, and its answer is kept only where the narration says it', () => {
  const sent = job(['UPI-KAPOOR PROPERTIES-kp@ybl-630101112233-RENT', 'POS 5123XXXX9876 SWIGGY']).content;
  assert.equal(masked('A/C 50200012345678 UTR 123'), 'A/C # UTR 123');
  assert.doesNotMatch(sent, /630101112233|5123/);
  const ledgers = [...LEDGERS, led('Office Rent')];
  const answers = placeAnswer({ lines: [
    { n: 1, kind: 'expense', name: 'RENT' }, { n: 2, kind: 'party', name: 'Sharma Traders' }, { n: 3, kind: 'cash', name: null }, { n: 4, kind: 'unknown', name: null },
  ] }, ['UPI-KAPOOR PROPERTIES-RENT', 'POS SWIGGY', 'ATM WDL', 'XYZ'], ['out', 'out', 'out', 'in'], ledgers, 'g-City Bank');
  assert.deepEqual(answers.map((a) => [a.type, ledgers.find((l) => l.guid === a.counterGuid)?.name ?? '']), [['Payment', 'Office Rent'], ['Payment', ''], ['Contra', 'Cash'], [null, '']]);
  assert.match(answers[1].note, /AI read this as party\./, 'a name not in the narration was made up, and is dropped');
});

// Through the web service, on the pretend Tally.
let tally: FakeTally, app: ReturnType<typeof createApp>, base: string, dir: string, asked: string[];
const G = 'aaaaaaaa-0000-0000-0000-000000000001';
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-bank-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  asked = [];
  const reader = { check: async () => {}, read: async () => ({ tasks: [] }), ask: async (_k: string, j: { content: string }) => { asked.push(j.content); return { lines: [{ n: 1, kind: 'party', name: 'SHARMA TRADERS' }] }; } } as unknown as Reader;
  tally = new FakeTally();
  app = createApp({ tallyPort: await tally.start(), appPort: 0 }, {
    webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, readers: { claude: reader, groq: reader },
  });
  base = `http://127.0.0.1:${await app.listen()}`;
});
afterEach(() => { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
async function call(url: string, body?: unknown) {
  const r = await fetch(`${base}/api/${url}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}
const STATEMENT = [['Date', 'Narration', 'Chq./Ref.No.', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
  ['01/12/2026', 'NEFT CR-KKBK0000958-SHARMA TRADERS-PART INV-101', 'KKBKN1', '', '20000.00', '120000.00'],
  ['02/12/2026', 'ATM WDL-SBI ATM MG ROAD', '4421', '5000.00', '', '115000.00'],
  ['02/12/2026', 'NEFT CR-ICIC0000456-SHARMA TRADERS-INV 2240', 'ICICN9', '', '7500.50', '122500.50']];

test('a statement is read against the books, and its lines post like typed entries', async () => {
  await call('settings', { edition: 'full' });
  const bankGuid = `${G}-2`; // City Bank in the pretend Tally
  assert.match((await call('bank/read', { companyGuid: G, bankGuid: `${G}-3`, rows: STATEMENT.slice(1), columns: guessColumns(STATEMENT[0]), first: 2 })).body.error, /bank ledger/);
  const read = await call('bank/read', { companyGuid: G, bankGuid, rows: STATEMENT.slice(1), columns: guessColumns(STATEMENT[0]), first: 2 });
  assert.equal(read.code, 200, JSON.stringify(read.body));
  const r = read.body;
  assert.deepEqual(r.lines.map((l: any) => [l.type, l.counterGuid, l.state]), [['Receipt', `${G}-3`, 'ready'], ['Contra', `${G}-1`, 'ready'], ['Receipt', `${G}-3`, 'ready']]);
  assert.ok(r.contraGuid);
  assert.equal(fs.existsSync(path.join(dir, 'bank-rules.json')), false, 'the statement is not written anywhere');
  for (const l of r.lines.slice(1)) {
    const prepared = await call('entries/prepare', entryBody(l, { companyGuid: G, bankGuid, contraGuid: r.contraGuid }));
    assert.deepEqual(prepared.body.issues.filter((i: any) => i.level === 'error'), []);
    const done = await call(`entries/${prepared.body.draft.id}/approve`, { fingerprint: prepared.body.draft.fingerprint });
    assert.equal(done.body.state, 'posted', JSON.stringify(done.body));
  }
  const saved = tally.co.saved.slice(-2);
  assert.deepEqual(saved.map((v: any) => v.type), ['Contra', 'Receipt']);
  assert.match(JSON.stringify(saved[1]), /INV 2240 \(Ref ICICN9\)/, 'the reference is kept in the narration');
  const again = await call('bank/read', { companyGuid: G, bankGuid, rows: STATEMENT.slice(1), columns: guessColumns(STATEMENT[0]), first: 2 });
  assert.deepEqual(again.body.lines.map((l: any) => l.state), ['ready', 'entered', 'entered'], 'reading it again finds what was just posted');
});

test('rules are saved per company, and the AI is asked only with the user\'s provider and only narrations', async () => {
  const rule = await call('bank/rules', { companyGuid: G, contains: ' upi-sharma traders ', ledgerGuid: `${G}-3` });
  assert.deepEqual(rule.body, [{ contains: 'UPI SHARMA TRADERS', ledgerGuid: `${G}-3`, ledgerName: 'Sharma Traders' }]);
  assert.deepEqual((await call(`bank/rules?company=${G}`)).body.length, 1);
  assert.match((await call('bank/rules', { companyGuid: G, contains: 'ab', ledgerGuid: `${G}-3` })).body.error, /3 to 60 letters/);
  assert.deepEqual((await call('bank/rules', { companyGuid: G, contains: 'UPI SHARMA TRADERS', ledgerGuid: null })).body, []);

  const lines = [{ narration: 'IMPS-630202113344-SHARMA TRADERS-UTIB', direction: 'in' }];
  assert.match((await call('bank/ask', { companyGuid: G, bankGuid: `${G}-2`, provider: 'groq', lines })).body.error, /Choose an AI provider/);
  await call('settings', { provider: 'groq' });
  await call('assistant/key', { provider: 'groq', key: 'gsk_' + 'k'.repeat(40) });
  assert.match((await call('bank/ask', { companyGuid: G, bankGuid: `${G}-2`, provider: 'claude', lines })).body.error, /provider was changed/);
  const answer = await call('bank/ask', { companyGuid: G, bankGuid: `${G}-2`, provider: 'groq', lines });
  assert.deepEqual(answer.body.map((a: any) => [a.type, a.counterGuid]), [['Receipt', `${G}-3`]]);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /SHARMA TRADERS/);
  assert.doesNotMatch(asked[0], /630202113344|City Bank|Cash/, 'no numbers and no ledger names');
});
