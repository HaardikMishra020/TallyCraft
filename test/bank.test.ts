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
import { findHeader, findPeriod, guessColumns, readDate, readLines, readMoney, summaryFigures, type Line } from '../server/bank/lines.ts';
import { tooBroad } from '../server/bank/payee.ts';
import { entryBody, inNarration, keyOf, ruleText, ruleWordsOf, suggest, type Facts } from '../server/bank/suggest.ts';
import type { Reader } from '../server/assistant/reader.ts';
import type { Ledger, Voucher } from '../server/tally/client.ts';
import { FakeTally } from './fake-tally.ts';

const SAMPLES = path.join(import.meta.dirname, 'bank-samples');
const readSample = (name: string) => {
  const rows = rowsOf(new Uint8Array(fs.readFileSync(path.join(SAMPLES, name))));
  const h = findHeader(rows);
  return readLines(rows.slice(h + 1), guessColumns(rows[h]), h + 2, findPeriod(rows.slice(0, h)));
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
  // HDFC and SBI print a summary after the lines; SBI also its period above them. Both agree with what was read.
  assert.deepEqual(all[0].summary, ['41 debits', '38 credits', 'total debits', 'total credits', 'opening balance', 'closing balance']);
  assert.deepEqual([all[1].summary?.length, all[1].period], [6, { from: '20261031', to: '20261202' }]);
  assert.deepEqual(all[1].leftOut.map((l) => l.why), ["the start of the statement's summary", "part of the statement's summary", "part of the statement's summary", 'a note', 'a note']);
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
  assert.deepEqual([readMoney('20.00 Dr.'), readMoney('20.00 Cr.')], [-2000, 2000]);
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

// A made-up statement in the layout of one Indian bank's download: account details, the lines, a blank row, a summary whose
// figures sit under the date and amount columns, then notes.
const HEAD = ['Date', 'Details', 'Ref No/Cheque No', 'Debit', 'Credit', 'Balance'];
const C = guessColumns(HEAD);
const LINES = [['03/11/2026', 'UPI A', '', '48.00', '', '1,000.00'], ['06/11/2026', 'NEFT B', '', '', '500.00', '1,500.00'], ['07/11/2026', 'ATM C', '', '200.00', '', '1,300.00']];
const SUMMARY = (dr = '2', cr = '1', debits = '248.00', credits = '500.00', closing = '1,300.00CR') => [
  ['', '', '', '', '', ''], ['Statement Summary : 01-11-2026  To  30-11-2026', '', '', '', '', ''],
  ['Brought Forward (₹)', 'Dr Count', 'Cr Count', 'Total Debits (₹)', 'Total Credits (₹)', 'Closing Balance (₹)'],
  ['1,048.00CR', dr, cr, debits, credits, closing], ['', '', '', '', '', ''],
  ['Please do not share your PIN or OTP with anyone.'], ['This is a computer generated statement.']];

test('the rows after the lines are read by the shape of the file: a summary ends the transactions, notes are left out', () => {
  const top = [['Name value', 'Some Bank'], ['Date of Statement  :  12-12-2026', ''], ['Interest Rate  :  2.50 % p.a.', ''], ['Account Open Date  :  18/11/2020', ''],
    ['Statement From  :  01-11-2026  to  30-11-2026', '']];
  const file = [...top, HEAD, ...LINES, ...SUMMARY()];
  const h = findHeader(file);
  const period = findPeriod(file.slice(0, h));
  assert.deepEqual([h, period], [5, { from: '20261101', to: '20261130' }], 'the open date and the statement date are not the period');
  const r = readLines(file.slice(h + 1), C, h + 2, period);
  assert.deepEqual([r.lines.map((l) => l.narration), r.problems, r.skipped], [['UPI A', 'NEFT B', 'ATM C'], [], 5]);
  assert.deepEqual(r.summary, ['2 debits', '1 credit', 'total debits', 'total credits', 'opening balance', 'closing balance']);
  assert.deepEqual(r.leftOut.map((l) => [l.row, l.why]), [[11, "the start of the statement's summary"], [12, "part of the statement's summary"],
    [13, "part of the statement's summary"], [15, 'a note'], [16, 'a note']], 'blank rows are not listed');
  assert.equal(r.leftOut[2].text, '1,048.00CR · 2 · 1 · 248.00 · 500.00 · 1,300.00CR', 'the row that once stopped an import');
  // The summary's period counts when the title rows give none.
  assert.deepEqual(readLines([...LINES, ...SUMMARY()], C, 2).period, { from: '20261101', to: '20261130' });
});

test("what was read must agree with the statement's own summary and period", () => {
  const read = (rows: string[][], period: { from: string; to: string } | null = null) => readLines(rows, C, 2, period);
  assert.deepEqual(read([...LINES, ...SUMMARY('3')]).problems, ["The statement's summary counts 3 debits, but 2 were read. A line may be missing or left out: check the file."]);
  assert.match(read([...LINES, ...SUMMARY('2', '1', '248.00', '600.00')]).problems[0], /total credits of ₹600\.00, but the lines read add up to ₹500\.00/);
  assert.match(read([...LINES, ...SUMMARY('2', '1', '248.00', '500.00', '9,999.00CR')]).problems[0], /closing balance of ₹9,999\.00, but the lines read end at ₹1,300\.00/);
  assert.equal(read([...LINES, ...SUMMARY('3')]).summary, null, 'nothing is shown as agreeing when one figure does not');
  // A summary figure that cannot be read (here hidden) is simply not checked.
  assert.deepEqual(read([...LINES, ...SUMMARY('2', '1', '248.00', '500.00', '1,3xx.00CR')]).summary?.includes('closing balance'), false);
  assert.deepEqual(read(LINES, { from: '20261101', to: '20261105' }).problems,
    ["Row 3: it is dated 06/11/2026, outside the statement's period 01/11/2026 to 05/11/2026.", "Row 4: it is dated 07/11/2026, outside the statement's period 01/11/2026 to 05/11/2026."]);
});

test('a dated row after the summary stops the import, unless the balance shows the transactions simply go on', () => {
  const after = ['08/11/2026', 'LATE D', '', '100.00', '', '5,000.00'];
  assert.deepEqual(readLines([...LINES, ...SUMMARY().slice(0, 4), after], C, 2).problems,
    ["Row 9: it looks like a transaction, but it comes after the statement's summary at row 6. Check the file, or download it again."]);
  // A table of headings mid-way whose next line carries the balance on: the transactions go on.
  const goesOn = readLines([...LINES, ['Opening Balance', 'Total Debit', 'Total Credit'], ['08/11/2026', 'NEXT E', '', '100.00', '', '1,200.00']], C, 2);
  assert.deepEqual([goesOn.lines.length, goesOn.problems], [4, []]);
  // The column headings again (a new page) bring the transactions back, whatever came between.
  const page = readLines([...LINES, ['Page 1 of 2'], ['Statement Summary'], HEAD, ['08/11/2026', 'NEXT E', '', '100.00', '', '1,200.00']], C, 2);
  assert.deepEqual([page.lines.length, page.problems, page.leftOut.map((l) => l.why)], [4, [], ['a note', "the start of the statement's summary", 'the column headings again']]);
  // A second heading row right under the first is not a summary: no line has been read yet.
  assert.equal(readLines([['', 'Particulars', '', 'Amount (INR)', 'Amount (INR)', 'Amount (INR)'], ...LINES], C, 2).lines.length, 3);
});

test('summary rows, rates and notes are never transactions, even with a date or an amount, and real lines stay', () => {
  const head = ['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance'];
  const c = guessColumns(head);
  const real = ['01/11/2026', 'UPI-SHOP', '100.00', '', '900.00'];
  const cases: [string, string[][], string[], number][] = [
    ['figures under the date', [real, ['4,75,399.62CR', 'Brought forward', '12,000.00', '15,500.00', ''], ['(1,250.00)', 'B/F', '1,250.00', '', '']], ['UPI-SHOP'], 2],
    ['a rate under the date', [real, ['12.50', 'Rate of interest', '', '3.00', ''], ['7.5%', 'Interest rate', '', '3.00', '']], ['UPI-SHOP'], 2],
    ['a dated total', [real, ['30/11/2026', 'Total', '100.00', '', ''], ['30/11/2026', 'Grand Total', '100.00', '50.00', '']], ['UPI-SHOP'], 2],
    ['a dated balance brought forward', [['01/11/2026', 'Balance B/F', '', '1000.00', '1000.00'], ['01/11/2026', 'Opening Balance', '', '', '1000.00'], real], ['UPI-SHOP'], 2],
    ['words that only start like a summary', [['01/11/2026', 'BALANCE TRANSFER TO SAVINGS', '100.00', '', '900.00'], ['01/11/2026', 'TOTALENERGIES FUEL', '50.00', '', '850.00']], ['BALANCE TRANSFER TO SAVINGS', 'TOTALENERGIES FUEL'], 0],
  ];
  for (const [name, rows, kept, left] of cases) {
    const r = readLines(rows, c, 2);
    assert.deepEqual([r.lines.map((l) => l.narration), r.problems, r.skipped], [kept, [], left], name);
  }
  // Without a balance column a dated total would have become a payment.
  assert.deepEqual(readLines([['01/11/2026', 'UPI-SHOP', '100.00', ''], ['30/11/2026', 'Total', '100.00', '']], guessColumns(head.slice(0, 4)), 2).lines.length, 1);
  // A real date that does not exist is still a problem, and so is a lost Excel date: neither is a summary figure.
  assert.deepEqual(readLines([['31/13/2026', 'C', '5.00', '', '1.00'], ['46500', 'D', '5.00', '', '1.00']], c, 2).problems,
    ['Row 2: the date "31/13/2026" could not be read.', 'Row 3: the date "46500" could not be read.']);
});

test('in a PDF, problems name the page and line instead of a row number', () => {
  const places = ['Page 1, line 9', 'Page 1, line 11', 'Page 2, line 4', 'Page 2', 'Page 2, line 6', 'Page 2, line 7', 'Page 2, line 8', 'Page 2, line 9'];
  const rows = [...LINES, ...SUMMARY().slice(0, 4), ['08/11/2026', 'LATE D', '', '100.00', '', '5,000.00']];
  assert.deepEqual(readLines(rows, C, 2, null, places).problems,
    ["Page 2, line 9: it looks like a transaction, but it comes after the statement's summary on page 2, line 6. Check the file, or download it again."]);
});

test('a CSV in UTF-8 keeps ₹ and names in other scripts as written', () => {
  const rows = rowsOf(new TextEncoder().encode('\uFEFFDate,Details,Debit,Credit,Balance\n01/12/2026,UPI-राम ट्रेडर्स,48.00,,"₹1,000.00"\n'));
  assert.deepEqual(rows.slice(0, 2), [['Date', 'Details', 'Debit', 'Credit', 'Balance'], ['01/12/2026', 'UPI-राम ट्रेडर्स', '48.00', '', '₹1,000.00']]);
});

test('DR under Debit and CR under Credit only confirm the side; a contradicting one is still a problem', () => {
  const head = ['Date', 'Details', 'Ref No', 'Debit', 'Credit', 'Balance'];
  const c = guessColumns(head);
  const r = readLines([['01/11/2026', 'A', '', '118.00 DR', '-', '882.00 CR'], ['01/11/2026', 'B', '', '-', '100.00 CR', '982.00 CR'], ['02/11/2026', 'C', '', '20.00 Dr.', '', '962.00 CR']], c, 2);
  assert.deepEqual([r.lines.map((l) => [l.direction, l.paise]), r.problems, r.balance?.brokenAt], [[['out', 11800], ['in', 10000], ['out', 2000]], [], null]);
  for (const bad of [['01/11/2026', 'D', '', '118.00 CR', '', '1.00'], ['01/11/2026', 'E', '', '', '100.00 DR', '1.00'], ['01/11/2026', 'F', '', '-118.00 DR', '', '1.00']]) {
    assert.match(readLines([bad], c, 2).problems[0] ?? '', /not clear whether money came in or went out/, bad[1]);
  }
});

test('a dated line with a balance but no amount stops the import, unless the balance stays as it was', () => {
  const head = ['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance'];
  const c = guessColumns(head);
  // The first line's amount printed elsewhere: the balance check alone would never miss it, as the opening is worked out from line 2.
  assert.deepEqual(readLines([['01/11/2026', 'NEFT IN', '', '-', '1,000.00'], ['01/11/2026', 'UPI OUT', '100.00', '', '900.00']], c, 2).problems,
    ['Row 2: it has a date and a balance, but no amount could be read. The amount may be printed on another line: check the file, or download it as Excel or CSV.']);
  assert.equal(readLines([['01/11/2026', 'UPI OUT', '100.00', '', '900.00'], ['02/11/2026', 'CHEQUE', '', '', '400.00'], ['03/11/2026', 'UPI', '10.00', '', '390.00']], c, 2).problems.length, 1, 'in the middle');
  // A note with the balance unchanged is harmless, oldest first or newest first.
  const note = ['01/11/2026', 'KYC UPDATED', '', '', '900.00'];
  assert.deepEqual(readLines([['01/11/2026', 'UPI OUT', '100.00', '', '900.00'], note], c, 2).problems, []);
  assert.deepEqual(readLines([['02/11/2026', 'UPI', '10.00', '', '890.00'], note, ['01/11/2026', 'UPI OUT', '100.00', '', '900.00']], c, 2).problems, []);
});

test('summary figures are found as headings over figures, as a label beside its figure, or as "label : figure"', () => {
  assert.deepEqual(summaryFigures([['Opening Balance', 'Dr Count', 'Cr Count', 'Debits', 'Credits', 'Closing Bal'], ['250000', '48', '31', '100.50', '20', '1,000.00 Dr']]),
    { opening: 25000000, outCount: 48, inCount: 31, outTotal: 10050, inTotal: 2000, closing: -100000 });
  assert.deepEqual(summaryFigures([['Total Withdrawals', '', '1,234.00'], ['No. of Deposits', '7'], ['Closing Balance : 5,000.00 CR']]), { outTotal: 123400, inCount: 7, closing: 500000 });
  assert.deepEqual(summaryFigures([['Please read the terms. Balance enquiries: call us.']]), {}, 'a note is not a figure');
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

test('a name split by the bank stays whole, and business words alone never say who', () => {
  // Some banks put a / or - inside the name itself. "ACME" was dropped as too short, so "TRADERS" was learned for ACME TRADERS.
  for (const n of ['UPI/ACME/TRADERS/483920112345', 'UPI-483920112345-ACME-TRADERS', 'UPI/DR/483920112345/ACME/TRADERS/HDFC', 'UPI/CR/41234/M/S ACME/TRADERS/SBIN',
    'UPI/483920112345/ACME TRADERS', 'NEFT CR-HDFC0001234-ACME TRADERS-OUR CO-UTR123']) assert.equal(keyOf(n), 'ACME TRADERS', n);
  assert.equal(ruleWordsOf('UPI/RAVI/KUMAR/412345678901/SBIN'), 'RAVI KUMAR', 'a short first name goes on into the next part');
  assert.equal(ruleWordsOf('IMPS/P2A/412345/RAJ & SONS/ICIC'), 'RAJ & SONS', 'an & inside a name');
  // Never across a number or onto a bank's code, and the old shapes are as they were.
  assert.equal(ruleWordsOf('RENT NOV 2026 - KAPOOR PROPERTIES'), 'KAPOOR PROPERTIES');
  assert.equal(ruleWordsOf('UPI/AMIT/SBIN/412345678901'), 'AMIT');
  assert.equal(ruleWordsOf('UPI/CR/412345678901/ACME TRAD/SBIN/acme@oksbi/Payment'), 'ACME TRAD');
  assert.equal(ruleWordsOf('NEFT CR-KKBK0000958-SHARMA TRADERS-TALLY CRAFT DEMO-KKBKN30310001'), 'SHARMA TRADERS');
  // Business words alone, or a bank's code, are no payee: nothing is learned from such a line.
  for (const n of ['UPI/412345678901/TRADERS/okaxis', 'UPI-412345678901-ENTERPRISES', 'IMPS/412345/& SONS/ICIC']) assert.equal(keyOf(n), '', n);
  assert.deepEqual(['TRADERS', 'traders', 'M/S TRADERS & SONS', 'Enterprises Pvt Ltd', ''].map(tooBroad), [true, true, true, true, true]);
  assert.deepEqual(['ACME TRADERS', 'SHARMA', 'BAJAJ FINANCE LTD'].map(tooBroad), [false, false, false]);
  // A rule saved before this (business words alone) is not used: Verma & Sons is found by its name instead.
  const rules = [{ contains: 'SONS', ledgerGuid: 'g-Salary', ledgerName: 'Salary' }];
  assert.deepEqual([one('UPI/412345/VERMA & SONS/ICIC', -500, facts({ rules })).how, one('UPI/412345/VERMA & SONS/ICIC', -500, facts({ rules })).ledger], ['name', 'Verma & Sons']);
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
