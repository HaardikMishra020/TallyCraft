// Reading made-up statement PDFs (tools/bank-samples.ts) with pdf.js in Node: the legacy build, which needs no browser or worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { isLocked } from '../server/bank/locked.ts';
import { pagesOf, readPdf } from '../server/bank/pdf-read.ts';
import type { PdfItem, PdfPage } from '../server/bank/pdf-types.ts';

const dir = path.resolve(import.meta.dirname, 'bank-samples');
const read = (name: string) => readPdf(pdfjs, new Uint8Array(fs.readFileSync(path.join(dir, name))));
const find = (page: PdfPage, str: string) => page.items.find((i) => i.str === str);
const has = (page: PdfPage, str: string): PdfItem => {
  const it = find(page, str);
  assert.ok(it, `"${str}" not found`);
  return it;
};
const near = (a: number, b: number, by = 0.5) => assert.ok(Math.abs(a - b) <= by, `${a} is not near ${b}`);
const A4 = { width: 595.28, height: 841.89 };

const SCANNED = 'This PDF is a scanned image, so its text cannot be read. Download the statement from net banking as Excel, CSV or PDF.';
const UNREADABLE = 'This PDF could not be read. Download the statement again, or as Excel or CSV.';

function sane(pages: PdfPage[]) {
  for (const p of pages) {
    assert.equal(p.width, A4.width); assert.equal(p.height, A4.height);
    for (const i of p.items) {
      assert.ok(i.str.trim(), 'no empty items');
      assert.ok(i.x >= 0 && i.x + i.width <= p.width && i.y >= 0 && i.y + i.height <= p.height, `${JSON.stringify(i)} is on the page`);
      assert.ok(i.width > 0 && i.height > 0);
    }
  }
}

test('SBI style PDF: title at the top, heading on every page, wrapped details, right-aligned amounts, summary on the last page', async () => {
  const pages = await read('sbi.pdf');
  assert.equal(pages.length, 4);
  sane(pages);
  const [first] = pages, last = pages[pages.length - 1];
  const title = has(first, 'Account Statement');
  near(title.y, 36); near(title.height, 14); near(title.x, 36); // y is the top, measured down from the top of the page
  assert.ok(first.items.every((i) => i.y >= title.y), 'nothing above the title');
  const period = has(first, 'Statement From : 31-10-2026 to 02-12-2026');
  assert.ok(period.y > title.y && period.y < 200);
  for (const [n, p] of pages.entries()) {
    const details = has(p, 'Details'), balance = has(p, 'Balance');
    near(balance.y, details.y); near(balance.x + balance.width, 559); // right-aligned to the column's edge
    assert.ok(details.y < (n ? 60 : 210));
    const foot = has(p, `Page ${n + 1} of 4`);
    assert.ok(foot.y > 800);
  }
  // The first line: the date on the first of three narration lines, amounts on that line, right-aligned.
  const d = has(first, '31 Oct 2026'), heading = has(first, 'Details');
  near(d.x, 36); assert.ok(d.y > heading.y);
  const n1 = has(first, 'NEFT CR-KKBK0000958-SHARMA'), n2 = has(first, 'TRADERS-TALLY CRAFT DEMO-');
  near(n1.y, d.y); near(n1.x, 92); near(n2.y - n1.y, 10); near(n2.x, 92);
  const credit = has(first, '45,000.00');
  near(credit.y, d.y); near(credit.x + credit.width, 480);
  near(has(first, '2,95,000.00').x + has(first, '2,95,000.00').width, 559);
  // The summary's real figures sit under the amount columns.
  const sum = has(last, 'Statement Summary : 31-10-2026 To 02-12-2026');
  const closing = has(last, '2,55,512.00CR');
  assert.ok(closing.y > sum.y); near(closing.x + closing.width, 559);
  has(last, '3,45,969.50'); has(last, '3,51,481.50'); has(last, '2,50,000.00CR');
  assert.ok(has(last, '**This is a computer generated statement**').y > closing.y);
});

test('HDFC style PDF: two-line headings on page 1 only, dates as dd/mm/yy', async () => {
  const pages = await read('hdfc.pdf');
  assert.equal(pages.length, 3);
  sane(pages);
  const [first, second] = pages;
  near(has(first, 'Page No .: 1').y, 24);
  const withdrawal = has(first, 'Withdrawal'), value = has(first, 'Value'), dt = has(first, 'Dt');
  near(withdrawal.y, value.y); near(dt.y - value.y, 9); near(dt.x, value.x);
  const amt = first.items.filter((i) => i.str === 'Amt.');
  assert.equal(amt.length, 2);
  for (const a of amt) near(a.y, dt.y);
  near(amt[0].x + amt[0].width, withdrawal.x + withdrawal.width); // "Amt." under "Withdrawal", both right-aligned
  // Later pages carry on with lines straight under the page number, without a heading.
  for (const p of pages.slice(1)) for (const h of ['Withdrawal', 'Narration', 'Closing']) assert.equal(find(p, h), undefined, `no ${h} heading on later pages`);
  const lines = second.items.filter((i) => /^\d\d\/\d\d\/26$/.test(i.str)).sort((a, b) => a.y - b.y);
  assert.ok(lines.length > 20);
  assert.ok(lines[0].y < 60, 'page 2 starts with lines near its top');
  assert.ok(first.items.some((i) => i.str === '31/10/26' && i.x === 30));
  has(pages[2], 'STATEMENT SUMMARY :-');
});

test('Kotak style PDF: newest first, Amount with Dr / Cr, single-line cells centred down a multi-line row', async () => {
  const pages = await read('kotak.pdf');
  assert.equal(pages.length, 4);
  sane(pages);
  const [first] = pages;
  near(has(first, 'Account Statement').y, 30);
  has(first, 'Dr / Cr'); has(first, 'Amount');
  const dates = first.items.filter((i) => /^\d\d-\d\d-2026$/.test(i.str) && i.x === 62).sort((a, b) => a.y - b.y);
  assert.equal(dates[0].str, '02-12-2026'); // newest first
  assert.equal(pages[pages.length - 1].items.filter((i) => /^\d\d-\d\d-2026$/.test(i.str)).sort((a, b) => b.y - a.y)[0].str, '31-10-2026');
  // A two-line description: the date is level with neither line, half way between them.
  const l1 = has(first, 'UPI-RANDOM SHOP-shop@ybl-'), l2 = has(first, 'YESB0000002-633602118899-MISC');
  const row = first.items.filter((i) => i.y > l1.y && i.y < l2.y);
  const date = row.find((i) => i.x === 62);
  assert.equal(date?.str, '02-12-2026');
  near(date.y, (l1.y + l2.y) / 2);
  assert.ok(row.some((i) => i.str === 'DR') && row.some((i) => i.str === '350.00'));
  for (const p of pages) has(p, 'Balance'); // the heading on every page
});

test('a document already opened by pdf.js reads the same through pagesOf', async () => {
  const task = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(path.join(dir, 'kotak.pdf'))), verbosity: 0 });
  try {
    const pages = await pagesOf(await task.promise);
    assert.deepEqual(pages, await read('kotak.pdf'));
  } finally {
    await task.destroy();
  }
});

test('a scanned statement and something not a PDF are refused with plain words, and a locked one asks for its password', async () => {
  await assert.rejects(read('scanned.pdf'), { message: SCANNED });
  await assert.rejects(readPdf(pdfjs, new TextEncoder().encode('Date,Narration,Amount\r\n01/11/2026,RENT,-25000\r\n')), { message: UNREADABLE });
  await assert.rejects(readPdf(pdfjs, new Uint8Array(0)), { message: UNREADABLE });
  await assert.rejects(readPdf(pdfjs, encrypted()), (e) => isLocked(e) && !e.wrong, 'a password is asked for (test/pdf-password.test.ts)');
});

test('more than 100 pages is refused', async () => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 0; n < 101; n++) doc.addPage([300, 300]).drawText(`Page ${n + 1}`, { x: 20, y: 250, size: 10, font });
  await assert.rejects(readPdf(pdfjs, await doc.save()), { message: 'This PDF has more than 100 pages. Download a shorter period.' });
});

test('blank text is dropped, and a turned page is read the way its text reads', async () => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const plain = doc.addPage([400, 600]);
  plain.drawText('   ', { x: 20, y: 500, size: 10, font });
  plain.drawText('Opening Balance', { x: 20, y: 550, size: 10, font });
  // A landscape statement: a portrait page shown turned (/Rotate 90), its text drawn turned so it reads level when shown.
  const turned = doc.addPage([400, 600]);
  turned.setRotation(degrees(90));
  turned.drawText('Closing Balance', { x: 50, y: 30, size: 10, font, rotate: degrees(90) });
  // The same drawn sideways with no /Rotate: read as if turned.
  const sideways = doc.addPage([400, 600]);
  sideways.drawText('Closing Balance', { x: 50, y: 30, size: 10, font, rotate: degrees(90) });
  const pages = await readPdf(pdfjs, await doc.save());
  assert.deepEqual(pages[0].items.map((i) => i.str), ['Opening Balance']);
  near(pages[0].items[0].y, 600 - 550 - 10, 1); // baseline at 550 from the bottom: top is 40 from the top
  for (const p of pages.slice(1)) {
    assert.equal(p.width, 600); assert.equal(p.height, 400);
    assert.equal(p.items.length, 1);
    const [it] = p.items;
    assert.equal(it.str, 'Closing Balance'); near(it.height, 10); near(it.width, font.widthOfTextAtSize('Closing Balance', 10), 1);
    assert.ok(it.x >= 0 && it.x + it.width <= 600 && it.y >= 0 && it.y + it.height <= 400);
  }
});

/** The smallest PDF that needs a password: an /Encrypt dictionary whose check value no empty password matches. */
function encrypted(): Uint8Array {
  const hex = (b: number) => b.toString(16).padStart(2, '0').repeat(32);
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>',
    `<< /Filter /Standard /V 1 /R 2 /O <${hex(0x11)}> /U <${hex(0x22)}> /P -44 >>`];
  let s = '%PDF-1.4\n';
  const at: number[] = [];
  objects.forEach((o, n) => { at.push(s.length); s += `${n + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = s.length;
  s += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  s += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 4 0 R /ID [<${hex(0x33).slice(0, 32)}> <${hex(0x33).slice(0, 32)}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(s);
}
