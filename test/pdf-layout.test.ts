// Reading the text of a PDF statement into rows: lines, columns, wrapped narrations, pages and summaries.
// The pages are built by hand, piece by piece, as pdf.js would give them. Every name, number and amount is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findHeader, findPeriod, guessColumns, readLines } from '../server/bank/lines.ts';
import { rowsFromPages } from '../server/bank/pdf.ts';
import type { PdfItem, PdfPage } from '../server/bank/pdf-types.ts';

const H = 8; // text height in points
const wide = (s: string, h = H) => s.length * h * 0.5;
/** A piece of text with its left edge at x and its top at y. */
const at = (str: string, x: number, y: number, h = H): PdfItem => ({ str, x, y, width: wide(str, h), height: h });
/** A piece of text with its right edge at x1. */
const right = (str: string, x1: number, y: number): PdfItem => at(str, x1 - wide(str), y);
const page = (...items: PdfItem[][]): PdfPage => ({ width: 595, height: 842, items: items.flat() });

// An HDFC-like table: date, narration, reference, value date, then withdrawal, deposit and balance right-aligned.
const X = { date: 30, narration: 75, ref: 230, value: 292, out: 400, in: 465, balance: 545 };
const HEADINGS = ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'];
const heading = (y: number, dx = 0) => [at('Date', X.date + dx, y), at('Narration', X.narration + dx, y), at('Chq./Ref.No.', X.ref + dx, y),
  at('Value Dt', X.value + dx, y), right('Withdrawal Amt.', X.out + dx, y), right('Deposit Amt.', X.in + dx, y), right('Closing Balance', X.balance + dx, y)];

type Txn = { date: string; narration: string[]; ref?: string[]; out?: string; in?: string; balance: string };
/** One transaction's pieces. Its narration lines are 10 points apart; the date and amounts go on the first line, or in the middle. */
function txn(t: Txn, y: number, o: { middle?: boolean; dx?: number } = {}): PdfItem[] {
  const dx = o.dx ?? 0, lines = Math.max(t.narration.length, t.ref?.length ?? 0);
  const yd = o.middle ? y + (lines - 1) * 5 : y;
  const items = [at(t.date, X.date + dx, yd), at(t.date, X.value + dx, yd), right(t.balance, X.balance + dx, yd)];
  if (t.out) items.push(right(t.out, X.out + dx, yd));
  if (t.in) items.push(right(t.in, X.in + dx, yd));
  t.narration.forEach((n, k) => items.push(at(n, X.narration + dx, y + k * 10)));
  t.ref?.forEach((r, k) => items.push(at(r, X.ref + dx, y + k * 10)));
  return items;
}
/** Transactions one under another, `gap` points between the last line of one and the first of the next (2 is the gap of a wrapped line). */
function table(ts: Txn[], y: number, o: { middle?: boolean; dx?: number; gap?: number } = {}): { items: PdfItem[]; y: number } {
  const items: PdfItem[] = [];
  for (const t of ts) {
    items.push(...txn(t, y, o));
    y += Math.max(t.narration.length, t.ref?.length ?? 0) * 10 + (o.gap ?? 8) - 2;
  }
  return { items, y };
}
const titles = (y: number) => [at('TALLY CRAFT DEMO', 30, y, 10), at('Account No : 50100000000001', 30, y + 16),
  at('Statement From :', 300, y + 16), at('01-11-2026 to 30-11-2026', 300 + wide('Statement From :') + 2, y + 16)];

/** Reads rows as the import does: the heading, then the lines under it. */
function readRows(rows: string[][]) {
  const h = findHeader(rows);
  assert.ok(h >= 0, 'a heading row is found');
  return readLines(rows.slice(h + 1), guessColumns(rows[h]), h + 2, findPeriod(rows.slice(0, h)));
}
const plain = (r: ReturnType<typeof readRows>) => r.lines.map((l) => [l.date, l.narration, l.reference, l.direction, l.paise]);

const T1: Txn[] = [
  { date: '01/11/26', narration: ['NEFT CR-KKBK0000958-SHARMA TRADERS'], ref: ['KKBKN30310001'], in: '45,000.00', balance: '55,000.00' },
  { date: '02/11/26', narration: ['ATM WDL-MG ROAD-4421'], ref: ['000000004421'], out: '10,000.00', balance: '45,000.00' },
  { date: '03/11/26', narration: ['SMS CHARGES'], out: '15.00', balance: '44,985.00' },
];

test('a simple one-page table becomes the title rows, the heading and one cell per column', () => {
  const t = table(T1, 110);
  const { rows, places } = rowsFromPages([page(titles(40), heading(90), t.items)]);
  assert.deepEqual(rows, [
    ['TALLY CRAFT DEMO'],
    ['Account No : 50100000000001', 'Statement From : 01-11-2026 to 30-11-2026'],
    [],
    HEADINGS,
    ['01/11/26', 'NEFT CR-KKBK0000958-SHARMA TRADERS', 'KKBKN30310001', '01/11/26', '', '45,000.00', '55,000.00'],
    ['02/11/26', 'ATM WDL-MG ROAD-4421', '000000004421', '02/11/26', '10,000.00', '', '45,000.00'],
    ['03/11/26', 'SMS CHARGES', '', '03/11/26', '15.00', '', '44,985.00'],
  ]);
  assert.deepEqual(places, ['Page 1, line 1', 'Page 1, line 2', 'Page 1', 'Page 1, line 3', 'Page 1, line 4', 'Page 1, line 5', 'Page 1, line 6']);
  const r = readRows(rows);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.period, { from: '20261101', to: '20261130' });
  assert.deepEqual(plain(r), [
    ['20261101', 'NEFT CR-KKBK0000958-SHARMA TRADERS', 'KKBKN30310001', 'in', 4500000],
    ['20261102', 'ATM WDL-MG ROAD-4421', '000000004421', 'out', 1000000],
    ['20261103', 'SMS CHARGES', '', 'out', 1500],
  ]);
  assert.deepEqual(r.balance, { opening: 1000000, closing: 4498500, brokenAt: null });
});

const WRAPPED: Txn[] = [
  { date: '01/11/26', narration: ['UPI-GUPTA ELECTRONICS-gupta.elec@ok', 'icici-ICIC0001234-630101112233-INV', '2231'], ref: ['630101112233'], in: '18,250.50', balance: '28,250.50' },
  { date: '01/11/26', narration: ['BESCOM ELECTRICITY BILL PAYMENT'], out: '6,842.00', balance: '21,408.50' },
  { date: '02/11/26', narration: ['NEFT DR-HDFC0000123-VERMA AND SONS-', 'NETBANK'], ref: ['N3052611', '00001'], out: '12,500.00', balance: '8,908.50' },
];
const WRAPPED_READ = [
  ['20261101', 'UPI-GUPTA ELECTRONICS-gupta.elec@ok icici-ICIC0001234-630101112233-INV 2231', '630101112233', 'in', 1825050],
  ['20261101', 'BESCOM ELECTRICITY BILL PAYMENT', '', 'out', 684200],
  ['20261102', 'NEFT DR-HDFC0000123-VERMA AND SONS-NETBANK', 'N305261100001', 'out', 1250000],
];

test('a narration wrapped under its date is joined, and so is a wrapped reference', () => {
  for (const gap of [8, 2]) { // a wider gap between transactions than between wrapped lines, and the same gap everywhere
    const t = table(WRAPPED, 70, { gap });
    const { rows, places } = rowsFromPages([page(heading(50), t.items)]);
    assert.equal(rows.length, 4, `gap ${gap}`);
    assert.deepEqual(places, ['Page 1, line 1', 'Page 1, line 2', 'Page 1, line 5', 'Page 1, line 6'], `gap ${gap}`);
    const r = readRows(rows);
    assert.deepEqual(r.problems, []);
    assert.deepEqual(plain(r), WRAPPED_READ);
    assert.equal(r.balance?.brokenAt, null);
    assert.equal(r.skipped, 0);
  }
});

test('a narration wrapped around a date printed in the middle is joined, above and below the date', () => {
  const ts: Txn[] = [
    WRAPPED[0], // three lines: the date on the second
    { date: '01/11/26', narration: ['BESCOM ELECTRICITY BILL PAYMENT', '1102345678'], out: '6,842.00', balance: '21,408.50' }, // two lines: the date between them
    { date: '02/11/26', narration: ['SMS CHARGES'], out: '15.00', balance: '21,393.50' }, // one line
    WRAPPED[2],
    { date: '03/11/26', narration: ['CASH DEPOSIT BY SELF', 'CDM MG ROAD', 'BRANCH 0042'], in: '5,000.00', balance: '13,893.50' },
  ];
  ts[3] = { ...WRAPPED[2], balance: '8,893.50' };
  for (const gap of [8, 2]) {
    const t = table(ts, 70, { middle: true, gap });
    const { rows, places } = rowsFromPages([page(heading(50), t.items)]);
    assert.equal(rows.length, 6, `gap ${gap}: ${JSON.stringify(rows)}`);
    assert.deepEqual(places.slice(1), ['Page 1, line 2', 'Page 1, line 5', 'Page 1, line 8', 'Page 1, line 9', 'Page 1, line 12'], `gap ${gap}`);
    const r = readRows(rows);
    assert.deepEqual(r.problems, []);
    assert.deepEqual(plain(r), [
      WRAPPED_READ[0],
      ['20261101', 'BESCOM ELECTRICITY BILL PAYMENT 1102345678', '', 'out', 684200],
      ['20261102', 'SMS CHARGES', '', 'out', 1500],
      WRAPPED_READ[2],
      ['20261103', 'CASH DEPOSIT BY SELF CDM MG ROAD BRANCH 0042', '', 'in', 500000],
    ], `gap ${gap}`);
    assert.equal(r.balance?.brokenAt, null);
  }
});

test('a heading printed over two lines becomes one heading row', () => {
  // The second line adds to the headings above it.
  const below = [at('Date', X.date, 50), at('Narration', X.narration, 50), at('Chq./Ref.No.', X.ref, 50), at('Value', X.value, 50),
    right('Withdrawal', X.out, 50), right('Deposit', X.in, 50), right('Closing', X.balance, 50),
    at('Dt', X.value, 59), right('Amt.', X.out, 59), right('Amt.', X.in, 59), right('Balance', X.balance, 59)];
  // The first line holds only some headings: "Value" over "Date", and so on.
  const above = [at('Value', X.value, 50), right('Withdrawal', X.out, 50), right('Deposit', X.in, 50),
    at('Txn Date', X.date, 59), at('Narration', X.narration, 59), at('Ref No.', X.ref, 59), at('Date', X.value, 59),
    right('Amount', X.out, 59), right('Amount', X.in, 59), right('Balance', X.balance, 59)];
  const t = table(T1, 80);
  const one = rowsFromPages([page(below, t.items)]);
  assert.deepEqual(one.rows[0], ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance']);
  assert.deepEqual(one.places.slice(0, 2), ['Page 1, line 1', 'Page 1, line 3']);
  const two = rowsFromPages([page(above, t.items)]);
  assert.deepEqual(two.rows[0], ['Txn Date', 'Narration', 'Ref No.', 'Value Date', 'Withdrawal Amount', 'Deposit Amount', 'Balance']);
  for (const { rows } of [one, two]) {
    const r = readRows(rows);
    assert.deepEqual(r.problems, []);
    assert.equal(r.lines.length, 3);
    assert.equal(r.balance?.brokenAt, null);
  }
});

const MANY: Txn[] = [];
{
  let balance = 1000000; // paise
  const money = (p: number) => (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
  for (let i = 0; i < 8; i++) {
    const amount = 10000 + i * 2550, out = i % 3 === 1;
    balance += out ? -amount : amount;
    MANY.push({ date: `${String(i + 4).padStart(2, '0')}/11/26`, narration: i % 2 ? [`UPI-WALK IN CUSTOMER-cust${i}@ybl-YESB000`, `0003-COUNTER SALE ${i}`] : [`POS 512345XXXXXX9876 PETROL PUMP ${i}`],
      [out ? 'out' : 'in']: money(amount), balance: money(balance) });
  }
}

test('a page break: the footer and the repeated heading are rows, and page 2 may shift its columns', () => {
  for (const dx of [0, 5]) {
    const p1 = table(MANY.slice(0, 4), 70);
    const p2 = table(MANY.slice(4), 90, { dx });
    const { rows, places } = rowsFromPages([
      page(heading(50), p1.items, [at('Page 1 of 2', 270, 800)]),
      page([at('HDFC BANK LTD', 30 + dx, 40, 10)], heading(60, dx), p2.items, [at('Page 2 of 2', 270, 800)]),
    ]);
    const footer = rows.findIndex((r) => r.includes('Page 1 of 2'));
    assert.deepEqual(rows.slice(footer - 1, footer + 4), [[], ['', '', '', 'Page 1 of 2', '', '', ''], [], ['HDFC BANK LTD'], HEADINGS]);
    assert.deepEqual(places.slice(footer - 1, footer + 4), ['Page 1', 'Page 1, line 8', 'Page 2', 'Page 2, line 1', 'Page 2, line 2']);
    const r = readRows(rows);
    assert.deepEqual(r.problems, [], `dx ${dx}`);
    assert.equal(r.lines.length, 8);
    assert.equal(r.lines[5].narration, 'UPI-WALK IN CUSTOMER-cust5@ybl-YESB000 0003-COUNTER SALE 5');
    assert.equal(r.balance?.brokenAt, null);
    assert.deepEqual(r.leftOut.map((l) => l.why), ['a note', 'a note', 'the column headings again', 'a note']);
  }
});

test('a second page without a heading keeps the columns of the first', () => {
  const p1 = table(MANY.slice(0, 5), 70);
  const p2 = table(MANY.slice(5), 40);
  const { rows, places } = rowsFromPages([page(titles(10), heading(50), p1.items), page(p2.items)]);
  assert.equal(places.filter((p) => p.startsWith('Page 2,')).length, 3);
  const t = MANY[5]; // the first line on page 2, wrapped onto two lines
  assert.deepEqual(rows[rows.length - 3], [t.date, t.narration.join(' '), '', t.date, t.out ?? '', t.in ?? '', t.balance]);
  assert.deepEqual(rows[rows.length - 4], []);
  assert.equal(places[places.length - 4], 'Page 2');
  const r = readRows(rows);
  assert.deepEqual(r.problems, []);
  assert.equal(r.lines.length, 8);
  assert.deepEqual(r.lines.map((l) => l.narration), MANY.map((t) => t.narration.join(' ')));
  assert.equal(r.balance?.brokenAt, null);
});

test('an empty debit or credit cell stays empty, and amounts land under their own heading', () => {
  const t = table(T1, 70);
  const { rows } = rowsFromPages([page(heading(50), t.items)]);
  assert.deepEqual(rows.slice(1).map((r) => [r[4], r[5]]), [['', '45,000.00'], ['10,000.00', ''], ['15.00', '']]);
});

test('a summary after the lines: its title, its heading row and its figures are split at wide gaps, and the notes stay notes', () => {
  const t = table(T1, 110);
  const y = t.y + 30;
  const labels = ['Opening Balance', 'Dr Count', 'Cr Count', 'Total Debits', 'Total Credits', 'Closing Balance'];
  const figures = ['10,000.00', '2', '1', '10,015.00', '45,000.00', '44,985.00'];
  const xs = [30, 130, 200, 270, 360, 460];
  const { rows } = rowsFromPages([page(titles(40), heading(90), t.items,
    [at('STATEMENT SUMMARY :-', 30, y)], labels.map((l, k) => at(l, xs[k], y + 14)), figures.map((f, k) => at(f, xs[k], y + 26)),
    [at('This is a computer generated statement and needs no signature.', 30, y + 60)])]);
  assert.deepEqual(rows.slice(-6), [[], ['STATEMENT SUMMARY :-'], labels, figures, [], ['This is a computer generated statement and needs no signature.']]);
  const r = readRows(rows);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.summary, ['2 debits', '1 credit', 'total debits', 'total credits', 'opening balance', 'closing balance']);
  assert.deepEqual(r.leftOut.map((l) => l.why), ["the start of the statement's summary", "part of the statement's summary", "part of the statement's summary", 'a note']);
});

test('a line with an amount right under a transaction is never joined to it, nor is a note after a gap', () => {
  const items = [...heading(50), ...txn(T1[2], 70),
    at('SERVICE CHARGE', X.narration, 80), right('5.00', X.out, 80), right('44,980.00', X.balance, 80), // no date: not part of the line above
    at('Charges as per schedule', X.narration, 110)]; // a note after a gap
  const { rows } = rowsFromPages([page(items)]);
  assert.deepEqual(rows.slice(1), [
    ['03/11/26', 'SMS CHARGES', '', '03/11/26', '15.00', '', '44,985.00'],
    ['', 'SERVICE CHARGE', '', '', '5.00', '', '44,980.00'],
    [],
    ['', 'Charges as per schedule', '', '', '', '', ''],
  ]);
  // A wrapped line that does not start where the narration starts is left alone too.
  const off = rowsFromPages([page(heading(50), txn(T1[2], 70), [at('REVERSED', X.narration + 40, 80)])]);
  assert.equal(off.rows.length, 3);
});

test('letter-spaced titles and words or amounts split into pieces are joined', () => {
  const spaced = [...'STATEMENT'].map((c, k) => at(c, 200 + k * 7, 20)).concat([...'OF'].map((c, k) => at(c, 200 + 9 * 7 + 2 + k * 7, 20)));
  const items = [...spaced, ...heading(50),
    at('04/11/26', X.date, 70), at('NEFT CR-KKBK00', X.narration, 70), at('00958-SHARMA', X.narration + wide('NEFT CR-KKBK00'), 70),
    right('456.78', X.in, 70), right('1,23,', X.in - wide('456.78'), 70), right('1,33,456.78', X.balance, 70)];
  // Amounts written digit by digit
  [...'500.00'].forEach((c, k) => items.push(at(c, X.out - wide('500.00') + k * 4, 84)));
  items.push(at('05/11/26', X.date, 84), at('ATM', X.narration, 84), right('1,32,956.78', X.balance, 84));
  const { rows } = rowsFromPages([page(items)]);
  assert.deepEqual(rows[0], ['STATEMENT OF']);
  assert.deepEqual(rows.slice(-2), [
    ['04/11/26', 'NEFT CR-KKBK0000958-SHARMA', '', '', '', '1,23,456.78', '1,33,456.78'],
    ['05/11/26', 'ATM', '', '', '500.00', '', '1,32,956.78'],
  ]);
  const r = readRows(rows);
  assert.deepEqual(r.problems, []);
  assert.equal(r.balance?.brokenAt, null);
});

test('no pages, or pages with no table, give plain rows', () => {
  assert.deepEqual(rowsFromPages([]), { rows: [], places: [] });
  const { rows, places } = rowsFromPages([page([at('Nothing here', 30, 30)]), page([])]);
  assert.deepEqual(rows, [['Nothing here'], []]);
  assert.deepEqual(places, ['Page 1, line 1', 'Page 2']);
});

test('when unsure, lines are left apart: a title just above the heading, a line before the first dated one, a copy drawn for bold', () => {
  const items = [at('Transaction Details', X.date + 10, 41), ...heading(50),
    at('OPENING BALANCE BROUGHT FORWARD', X.narration, 62), // a line above the first transaction, where dates come first
    ...txn(T1[2], 72), at('SMS CHARGES', X.narration + 0.3, 72)]; // the narration drawn twice, a hair apart
  const { rows } = rowsFromPages([page(items)]);
  assert.deepEqual(rows, [
    ['Transaction Details'],
    HEADINGS,
    ['', 'OPENING BALANCE BROUGHT FORWARD', '', '', '', '', ''],
    ['03/11/26', 'SMS CHARGES', '', '03/11/26', '15.00', '', '44,985.00'],
  ]);
});
