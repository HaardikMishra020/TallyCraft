// A text PDF read end to end: pdf.js gives the placed text (pdf-read.ts), the layout reader rebuilds the table (pdf.ts), and the
// statement reader takes over as for a spreadsheet (lines.ts). The PDFs are made up (tools/bank-samples.ts). Never put a real statement here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { rowsOf } from '../server/bank/file.ts';
import { findHeader, findPeriod, guessColumns, readLines } from '../server/bank/lines.ts';
import { rowsFromPages } from '../server/bank/pdf.ts';
import { readPdf } from '../server/bank/pdf-read.ts';

const SAMPLES = path.join(import.meta.dirname, 'bank-samples');
const bytes = (name: string) => new Uint8Array(fs.readFileSync(path.join(SAMPLES, name)));
async function readSamplePdf(name: string) {
  const { rows, places } = rowsFromPages(await readPdf(pdfjs, bytes(name)));
  const h = findHeader(rows);
  return { h, places, read: readLines(rows.slice(h + 1), guessColumns(rows[h]), h + 2, findPeriod(rows.slice(0, h)), places.slice(h + 1)) };
}

test('the four PDF layouts give the same 79 lines as the spreadsheets, and every check agrees', async () => {
  const csv = rowsOf(bytes('generic.csv'));
  const same = (l: { date: string; paise: number; direction: string; narration: string }) => [l.date, l.paise, l.direction, l.narration];
  const expected = readLines(csv.slice(1), guessColumns(csv[0]), 2).lines.map(same);
  const hdfcXls = rowsOf(bytes('hdfc.xls')), hh = findHeader(hdfcXls);
  const references = readLines(hdfcXls.slice(hh + 1), guessColumns(hdfcXls[hh]), hh + 2).lines.map((l) => l.reference);
  for (const name of ['sbi.pdf', 'hdfc.pdf', 'kotak.pdf', 'centred.pdf']) {
    const { read } = await readSamplePdf(name);
    assert.deepEqual(read.problems, [], name);
    // The centred sample cuts one long word in two ("oka" / "xis"); a space is the safer guess there, so spaces are not compared.
    const words = (l: unknown[]) => (name === 'centred.pdf' ? l.map((x) => (typeof x === 'string' ? x.replace(/ /g, '') : x)) : l);
    assert.deepEqual(read.lines.map(same).map(words), expected.map(words), `${name}: wrapped narrations are joined as the bank printed them`);
    assert.deepEqual(read.balance, { opening: 25000000, closing: 25551200, brokenAt: null }, name);
    if (name === 'centred.pdf') { assert.ok(read.leftOut.every((l) => !/\d\.\d\d/.test(l.text)), 'no amount is left behind'); continue; }
    assert.deepEqual(read.period, { from: '20261031', to: '20261202' }, name);
    if (name !== 'kotak.pdf') assert.equal(read.summary?.length, 6, `${name}: the statement's own summary agrees`);
    if (name === 'hdfc.pdf') assert.deepEqual(read.lines.map((l) => l.reference), references, 'references are read whole');
  }
});

test('in a table centred down each row, amounts above or below the date, and DR or CR wrapped under them, join their line', async () => {
  const { read } = await readSamplePdf('centred.pdf');
  const big = read.lines.filter((l) => l.paise >= 1000000); // five figures: these wrap as "45000.00" over "CR" in the sample
  assert.ok(big.length >= 20);
  assert.ok(read.lines.every((l) => l.balance !== null) && read.balance?.brokenAt === null, 'every moved amount still makes the balance add up');
});

test('in a PDF, every line and every row left out says its page and line', async () => {
  const { read, places, h } = await readSamplePdf('sbi.pdf');
  assert.equal(places[h], 'Page 1, line 11');
  assert.ok(read.lines.every((l) => /^Page \d, line \d+$/.test(places[l.row - 1])));
  const why = (re: RegExp) => read.leftOut.filter((l) => re.test(l.text)).map((l) => `${places[l.row - 1]}: ${l.why}`);
  assert.deepEqual(why(/^Page \d of 4$/), ['Page 1, line 55: a note', 'Page 2, line 57: a note', 'Page 3, line 59: a note', 'Page 4, line 13: a note']);
  assert.deepEqual(why(/^Date · Details/), ['Page 2, line 1: the column headings again', 'Page 3, line 1: the column headings again', 'Page 4, line 1: the column headings again']);
});
