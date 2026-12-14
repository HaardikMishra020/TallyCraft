// Writes made-up bank statements in the layouts of six common Indian banks, for tests and for trying the import on the practice app.
// Every name, number and amount here is invented. Never put a real statement in the repository.
// It also writes text PDFs laid out like those banks' own (sbi.pdf, hdfc.pdf, kotak.pdf, centred.pdf) and a PDF with no text (scanned.pdf),
// and locked copies (tools/pdf-lock.ts), as banks email them: see tools/locked-samples.ts for their made-up passwords.
// node tools/bank-samples.ts   (writes test/bank-samples/)
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import { utils, write } from 'xlsx';
import { LOCKED } from './locked-samples.ts';
import { lockPdf } from './pdf-lock.ts';

const out = path.resolve(import.meta.dirname, '../test/bank-samples');
fs.mkdirSync(out, { recursive: true });

/** [day, month, narration, reference, amount in rupees: negative is money out]. October to December 2026. */
const base: [number, number, string, string, number][] = [
  [31, 10, 'NEFT CR-KKBK0000958-SHARMA TRADERS-TALLY CRAFT DEMO-KKBKN30310001', 'KKBKN30310001', 45000],
  [31, 10, 'ATM WDL-SBI ATM MG ROAD BANGALORE-4421', '000000004421', -10000],
  [31, 10, 'SMS CHARGES FOR QTR SEP-26', '', -15],
  [31, 10, 'IGST ON SMS CHARGES', '', -2.7],
  [1, 11, 'UPI-GUPTA ELECTRONICS-gupta.elec@okicici-ICIC0001234-630101112233-INV 2231', '630101112233', 18250.5],
  [1, 11, 'NEFT DR-HDFC0000123-VERMA AND SONS-NETBANK-N305261100001', 'N305261100001', -12500],
  [1, 11, 'BESCOM ELECTRICITY BILL PAYMENT 1102345678', '1102345678', -6842],
  [1, 11, 'SALARY NOV 2026 RAMESH KUMAR', '', -28000],
  [1, 11, 'CASH DEPOSIT BY SELF CDM MG ROAD', '', 25000],
  [2, 11, 'RENT NOV 2026 - KAPOOR PROPERTIES', '000201', -25000],
  [2, 11, 'POS 512345XXXXXX9876 AMAZON PAY INDIA', '', -3499],
  [2, 11, 'IMPS-630202113344-SHARMA STEEL-UTIB-XXXXXXXX4455-STEEL RODS', '630202113344', -64000],
  [2, 11, 'TRF TO HDFC CURRENT A/C 50200012345678', '', -50000],
  [3, 11, 'UPI/630303114455/PAYMENT FROM PHONEPE/rohit.m@ybl/Yes Bank', '630303114455', 1200],
  [4, 11, 'NEFT CR-ICIC0000456-MEHTA AND CO-TALLY CRAFT DEMO-ICICN30411', 'ICICN30411', 32000],
  [5, 11, 'CHQ BOOK ISSUE CHARGES 25 LVS', '', -100],
  [5, 11, 'GST ON CHQ BOOK CHARGES', '', -18],
  [6, 11, 'UPI-SWIGGY-swiggy@icici-ICIC0000001-630606117788-ORDER', '630606117788', -642],
  [7, 11, 'CLG CHQ 000214 VERMA AND SONS', '000214', -8000],
  [8, 11, 'NEFT CR-SBIN0004321-GUPTA ELECTRONICS-TALLY CRAFT DEMO-SBIN30811', 'SBIN30811', 20000],
  [10, 11, 'ACH D- HDFC LTD LOAN EMI 4455', '', -21500],
  [12, 11, 'UPI-SHARMA TRA-sharma.tr@okaxis-UTIB0000789-631212119900-PAYMENT', '631212119900', 15000],
  [14, 11, 'ATM WDL-HDFC ATM KORAMANGALA-7712', '7712', -5000],
  [15, 11, 'INTERNET BILL ACT FIBERNET 445566', '', -1179],
  [16, 11, 'TDS PAYMENT 26Q CHALLAN 00321', '00321', -4200],
  [18, 11, 'NEFT CR-YESB0000111-NEW CUSTOMER PVT LTD-INV 2240', 'YESB30118', 54000],
  [20, 11, 'UPI-OFFICE CHAI POINT-chai@ybl-YESB0000001-632020110011-TEA', '632020110011', -480],
  [21, 11, 'MIN BAL CHARGES NOV', '', -0],
  [22, 11, 'CASH DEPOSIT BY SELF', '', 12000],
  [25, 11, 'IMPS-632525112233-VERMA AND SONS-HDFC-XXXX1122-ADVANCE', '632525112233', -15000],
  [27, 11, 'NEFT CR-KKBK0000958-SHARMA TRADERS-TALLY CRAFT DEMO-KKBKN32711', 'KKBKN32711', 30000],
  [28, 11, 'SB INT CREDIT 01-08-2026 TO 31-10-2026', '', 1873],
  [30, 11, 'SMS CHARGES NOV', '', -5.9],
  [1, 12, 'NEFT CR-KKBK0000958-SHARMA TRADERS-PART INV-101-KKBKN30112', 'KKBKN30112', 20000],
  [1, 12, 'UPI-GUPTA ELECTRONICS-gupta.elec@okicici-ICIC0001234-633301114455-INV 2251', '633301114455', 9800],
  [1, 12, 'BESCOM ELECTRICITY BILL PAYMENT 1102345678', '1102345678', -7120],
  [1, 12, 'SALARY DEC 2026 RAMESH KUMAR', '', -28000],
  [1, 12, 'ATM WDL-SBI ATM MG ROAD BANGALORE-4421', '4421', -8000],
  [2, 12, 'RENT DEC 2026 - KAPOOR PROPERTIES', '000215', -25000],
  [2, 12, 'NEFT DR-HDFC0000123-VERMA AND SONS-NETBANK-N336121200002', 'N336121200002', -9600],
  [2, 12, 'UPI-RANDOM SHOP-shop@ybl-YESB0000002-633602118899-MISC', '633602118899', -350],
  [2, 12, 'IGST ON IMPS CHARGES', '', -0.9],
  [2, 12, 'IMPS CHARGES', '', -5],
];
// Repeat the busy days a little so the statement has about 80 lines, the size the first version is tried with.
const extra: typeof base = [];
for (let i = 0; i < 37; i++) {
  const day = [3, 4, 6, 9, 11, 13, 17, 19, 23, 24, 26, 29][i % 12];
  extra.push(i % 3 === 0 ? [day, 11, `UPI-WALK IN CUSTOMER-cust${i}@ybl-YESB0000003-63${1000 + i}-COUNTER SALE`, `63${1000 + i}`, 500 + i * 37]
    : i % 3 === 1 ? [day, 11, `POS 512345XXXXXX9876 PETROL PUMP ${i}`, '', -(800 + i * 11)]
    : [day, 11, `UPI-SHARMA TRADERS-sharma.tr@okaxis-UTIB0000789-63${2000 + i}-PAYMENT`, `63${2000 + i}`, 2500 + i * 100]);
}
const rows = [...base, ...extra].filter((r) => r[4] !== 0).sort((a, b) => (a[1] - b[1]) || (a[0] - b[0]));
let balance = 250000;
const lines = rows.map(([d, m, narration, ref, amount]) => {
  balance = Math.round((balance + amount) * 100) / 100;
  return { d, m, narration, ref, out: amount < 0 ? -amount : 0, in: amount > 0 ? amount : 0, balance };
});
// The figures a statement's own summary prints, so the import can check what it read against them.
const outs = lines.filter((l) => l.out), ins = lines.filter((l) => l.in);
const total = (ls: typeof lines, k: 'out' | 'in') => Math.round(ls.reduce((s, l) => s + l[k], 0) * 100) / 100;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');
const money = (n: number) => (n ? n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '');
const csv = (table: (string | number)[][]) => table.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\r\n') + '\r\n';

// HDFC style: a real .xls, a title block, dates as dd/mm/yy text, separate withdrawal and deposit columns.
{
  const t: (string | number)[][] = [['HDFC BANK Ltd.'], ['TALLY CRAFT DEMO'], ['Statement of accounts'], ['Account No :50100000000001'], [],
    ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'], ['********', '********', '********', '********', '********', '********', '********'],
    ...lines.map((l) => [`${p2(l.d)}/${p2(l.m)}/26`, l.narration, l.ref, `${p2(l.d)}/${p2(l.m)}/26`, l.out || '', l.in || '', l.balance]),
    [], ['STATEMENT SUMMARY :-'], ['Opening Balance', 'Dr Count', 'Cr Count', 'Debits', 'Credits', 'Closing Bal'], [250000, outs.length, ins.length, total(outs, 'out'), total(ins, 'in'), balance]];
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet(t), 'Sheet1');
  fs.writeFileSync(path.join(out, 'hdfc.xls'), write(book, { type: 'buffer', bookType: 'biff8' }));
}
// SBI style: a text file with tabs saved as .xls, dates like "1 Nov 2026", amounts with commas. After the lines, a summary
// whose figures sit under the date and amount columns, then notes: the layout that once stopped an import.
{
  const t = [['Account Name', ':', 'TALLY CRAFT DEMO'], ['Account Number', ':', '_00000000001'], ['Interest Rate  :  2.50 % p.a.'],
    ['Statement From  :  31-10-2026  to  02-12-2026'], [],
    ['Txn Date', 'Value Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'],
    ...lines.map((l) => [`${l.d} ${MON[l.m - 1]} 2026`, `${l.d} ${MON[l.m - 1]} 2026`, l.narration, l.ref, money(l.out), money(l.in), money(l.balance)]),
    [], ['Statement Summary : 31-10-2026  To  02-12-2026'],
    ['Brought Forward (₹)', 'Dr Count', 'Cr Count', 'Total Debits (₹)', 'Total Credits (₹)', 'Closing Balance (₹)'],
    [`${money(250000)}CR`, outs.length, ins.length, money(total(outs, 'out')), money(total(ins, 'in')), `${money(balance)}CR`], [],
    ['Please do not share your card number, PIN or OTP with anyone. The bank never asks for them.'],
    ['**This is a computer generated statement**']];
  fs.writeFileSync(path.join(out, 'sbi.xls'), t.map((r) => r.join('\t')).join('\n') + '\n');
}
// ICICI style: .xlsx with real Excel dates and numbers, transaction date after value date.
{
  const t: unknown[][] = [['DETAILED STATEMENT'], ['Transactions List - TALLY CRAFT DEMO (INR) - 000000000001'], [],
    ['S No.', 'Value Date', 'Transaction Date', 'Cheque Number', 'Transaction Remarks', 'Withdrawal Amount (INR )', 'Deposit Amount (INR )', 'Balance (INR )'],
    ...lines.map((l, i) => [i + 1, new Date(Date.UTC(2026, l.m - 1, l.d)), new Date(Date.UTC(2026, l.m - 1, l.d)), l.ref || '-', l.narration, l.out, l.in, l.balance])];
  const sheet = utils.aoa_to_sheet(t, { cellDates: true, dateNF: 'dd/mm/yyyy', UTC: true });
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'OpTransactionHistory');
  fs.writeFileSync(path.join(out, 'icici.xlsx'), write(book, { type: 'buffer', bookType: 'xlsx' }));
}
// Axis style: CSV, DR and CR columns, dates dd-mm-yyyy.
fs.writeFileSync(path.join(out, 'axis.csv'), csv([['Tran Date', 'CHQNO', 'PARTICULARS', 'DR', 'CR', 'BAL', 'SOL'],
  ...lines.map((l) => [`${p2(l.d)}-${p2(l.m)}-2026`, l.ref, l.narration, l.out ? l.out.toFixed(2) : '', l.in ? l.in.toFixed(2) : '', l.balance.toFixed(2), '1234'])]));
// Kotak style: newest first, one amount column with Dr/Cr, and a balance with Cr.
fs.writeFileSync(path.join(out, 'kotak.csv'), csv([['Sl. No.', 'Transaction Date', 'Value Date', 'Description', 'Chq / Ref No.', 'Amount', 'Dr / Cr', 'Balance', 'Dr / Cr'],
  ...lines.map((l, i) => [i + 1, `${p2(l.d)}-${p2(l.m)}-2026`, `${p2(l.d)}-${p2(l.m)}-2026`, l.narration, l.ref, money(l.out || l.in), l.out ? 'DR' : 'CR', money(l.balance), 'CR']).reverse()]));
// Any other bank: one signed amount, ISO dates.
fs.writeFileSync(path.join(out, 'generic.csv'), csv([['Date', 'Description', 'Amount', 'Balance'],
  ...lines.map((l) => [`2026-${p2(l.m)}-${p2(l.d)}`, l.narration, (l.in - l.out).toFixed(2), l.balance.toFixed(2)])]));
console.log(`${lines.length} lines in 6 files in ${out}; closing balance ${balance}`);

await pdfs();

// Text PDFs from the same lines, each piece of text placed where a bank's own PDF puts it (standard Helvetica, so no rupee sign).
// Written without dates or a producer, so running this again gives the same bytes.
async function pdfs() {
  const W = 595.28, H = 841.89; // A4 in points
  const gray = rgb(0.6, 0.6, 0.6);
  const open = async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    return { doc, font: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  };
  // `top` is the top of the text measured down from the top of the page, as pdf-read.ts gives it back; the baseline is one size lower.
  const put = (page: PDFPage, font: PDFFont, size: number, s: string, x: number, top: number, align: 'left' | 'right' | 'center' = 'left') => {
    const w = font.widthOfTextAtSize(s, size);
    page.drawText(s, { x: align === 'right' ? x - w : align === 'center' ? x - w / 2 : x, y: H - top - size, size, font, color: rgb(0, 0, 0) });
  };
  const rule = (page: PDFPage, x1: number, x2: number, top: number) => page.drawLine({ start: { x: x1, y: H - top }, end: { x: x2, y: H - top }, thickness: 0.5, color: gray });
  // A narration broken to fit a column: after a space, hyphen or slash where one fits, else in the middle of a word.
  const wrap = (s: string, font: PDFFont, size: number, width: number): string[] => {
    const parts: string[] = [];
    let rest = s;
    while (font.widthOfTextAtSize(rest, size) > width) {
      let fit = 1;
      while (fit < rest.length && font.widthOfTextAtSize(rest.slice(0, fit + 1), size) <= width) fit++;
      const at = Math.max(rest.lastIndexOf(' ', fit - 1), rest.lastIndexOf('-', fit - 1), rest.lastIndexOf('/', fit - 1));
      const cut = at > fit / 2 ? at + 1 : fit;
      parts.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    return [...parts, rest];
  };
  // Blocks of given heights onto pages: the first page's blocks start at `first`, later pages' at `next`, none past `bottom`.
  const paginate = <T>(blocks: { h: number; v: T }[], first: number, next: number, bottom: number) => {
    const pages: { top: number; v: T }[][] = [[]];
    let top = first;
    for (const b of blocks) {
      if (top + b.h > bottom) { pages.push([]); top = next; }
      pages[pages.length - 1].push({ top, v: b.v });
      top += b.h;
    }
    return pages;
  };
  const summary = { opening: money(250000), dr: String(outs.length), cr: String(ins.length), debits: money(total(outs, 'out')), credits: money(total(ins, 'in')), closing: money(balance) };
  const files: [string, Uint8Array][] = [];

  // SBI style: title block, then Date | Details | Ref No./Cheque No. | Debit | Credit | Balance. Details wrap in a narrow column with
  // the date on the first line, amounts right-aligned, the heading on every page, "Page n of m" at the foot. After the lines
  // a blank band and the statement summary, whose figures sit under the date and amount columns, then two notes.
  {
    const { doc, font, bold } = await open();
    const S = 8, STEP = 10, DETAILS = 150;
    const col = { date: 36, details: 92, ref: 250, debit: 405, credit: 480, balance: 559 };
    type Block = { kind: 'line'; l: (typeof lines)[number]; text: string[] } | { kind: 'summary' };
    const blocks: { h: number; v: Block }[] = lines.map((l) => {
      const text = wrap(l.narration, font, S, DETAILS);
      return { h: text.length * STEP + 6, v: { kind: 'line', l, text } };
    });
    blocks.push({ h: 104, v: { kind: 'summary' } });
    const heading = (page: PDFPage, top: number) => {
      rule(page, 36, 559, top);
      put(page, bold, S, 'Date', col.date, top + 4); put(page, bold, S, 'Details', col.details, top + 4); put(page, bold, S, 'Ref No./Cheque No.', col.ref, top + 4);
      put(page, bold, S, 'Debit', col.debit, top + 4, 'right'); put(page, bold, S, 'Credit', col.credit, top + 4, 'right'); put(page, bold, S, 'Balance', col.balance, top + 4, 'right');
      rule(page, 36, 559, top + 16);
    };
    const plan = paginate(blocks, 214, 64, 790);
    plan.forEach((onPage, i) => {
      const page = doc.addPage([W, H]);
      if (i === 0) {
        put(page, bold, 14, 'Account Statement', 36, 36);
        const details = [['Account Name', 'TALLY CRAFT DEMO'], ['Address', '12 DEMO STREET, BENGALURU 560001'], ['Date', '03-12-2026'], ['Account Number', '00000000001'],
          ['Account Description', 'CURRENT ACCOUNT'], ['Branch', 'DEMO BRANCH'], ['IFS Code', 'DEMO0000001'], ['Interest Rate', '2.50 % p.a.']];
        details.forEach(([k, v], n) => { put(page, font, 9, k, 36, 62 + n * 13); put(page, font, 9, ':', 140, 62 + n * 13); put(page, font, 9, v, 150, 62 + n * 13); });
        put(page, bold, 9, 'Statement From : 31-10-2026 to 02-12-2026', 36, 172);
      }
      heading(page, i === 0 ? 194 : 44);
      for (const { top, v } of onPage) {
        if (v.kind === 'line') {
          const { l, text } = v;
          put(page, font, S, `${l.d} ${MON[l.m - 1]} 2026`, col.date, top + 3);
          text.forEach((t, n) => put(page, font, S, t, col.details, top + 3 + n * STEP));
          if (l.ref) put(page, font, S, l.ref, col.ref, top + 3);
          if (l.out) put(page, font, S, money(l.out), col.debit, top + 3, 'right');
          if (l.in) put(page, font, S, money(l.in), col.credit, top + 3, 'right');
          put(page, font, S, money(l.balance), col.balance, top + 3, 'right');
          rule(page, 36, 559, top + text.length * STEP + 6);
        } else {
          const t = top + 24; // the blank band
          put(page, bold, 9, 'Statement Summary : 31-10-2026 To 02-12-2026', 36, t);
          const at: [number, 'left' | 'right'][] = [[36, 'left'], [130, 'left'], [185, 'left'], [col.debit, 'right'], [col.credit, 'right'], [col.balance, 'right']];
          ['Brought Forward', 'Dr Count', 'Cr Count', 'Total Debits', 'Total Credits', 'Closing Balance'].forEach((h, n) => put(page, bold, S, h, at[n][0], t + 20, at[n][1]));
          [`${summary.opening}CR`, summary.dr, summary.cr, summary.debits, summary.credits, `${summary.closing}CR`].forEach((f, n) => put(page, font, S, f, at[n][0], t + 34, at[n][1]));
          put(page, font, 7, 'Please do not share your card number, PIN or OTP with anyone. The bank never asks for them.', 36, t + 58);
          put(page, font, 7, '**This is a computer generated statement**', 36, t + 70);
        }
      }
      put(page, font, 8, `Page ${i + 1} of ${plan.length}`, W / 2, 812, 'center');
    });
    files.push(['sbi.pdf', await doc.save()]);
  }

  // HDFC style: smaller type, dates as dd/mm/yy, a value date column, headings over two lines ("Withdrawal" over "Amt.").
  // The heading is printed on page 1 only; later pages carry on with lines under the page number. A summary at the end.
  {
    const { doc, font, bold } = await open();
    const S = 7, STEP = 9, NARRATION = 190;
    const col = { date: 30, narration: 66, ref: 262, value: 330, out: 432, in: 497, balance: 565 };
    const dmy = (l: (typeof lines)[number]) => `${p2(l.d)}/${p2(l.m)}/26`;
    const blocks: { h: number; v: { l: (typeof lines)[number] | null; text: string[] } }[] = lines.map((l) => {
      const text = wrap(l.narration, font, S, NARRATION);
      return { h: text.length * STEP + 3, v: { l, text } };
    });
    blocks.push({ h: 90, v: { l: null, text: [] } });
    const plan = paginate(blocks, 232, 46, 795);
    plan.forEach((onPage, i) => {
      const page = doc.addPage([W, H]);
      put(page, font, 7, `Page No .: ${i + 1}`, col.balance, 24, 'right');
      if (i === 0) {
        ['TALLY CRAFT DEMO', '12 DEMO STREET', 'NEAR DEMO PARK', 'BENGALURU 560001', 'KARNATAKA INDIA', 'JOINT HOLDERS :'].forEach((t, n) => put(page, n ? font : bold, 8, t, 30, 44 + n * 11));
        [['Account Branch', 'DEMO BRANCH'], ['Address', '1 DEMO ROAD'], ['City', 'BENGALURU 560001'], ['Currency', 'INR'], ['Account No', '50100000000001'], ['A/C Open Date', '01/04/2020'],
          ['Account Status', 'Regular'], ['RTGS/NEFT IFSC', 'DEMO0000001']].forEach(([k, v], n) => { put(page, font, 7, k, 330, 44 + n * 10); put(page, font, 7, `: ${v}`, 400, 44 + n * 10); });
        put(page, bold, 9, 'Statement of account', W / 2, 140, 'center');
        put(page, font, 8, 'From : 31/10/2026   To : 02/12/2026', W / 2, 154, 'center');
        rule(page, 30, 565, 186);
        const top1 = 190, top2 = 199;
        put(page, bold, S, 'Date', col.date, top1); put(page, bold, S, 'Narration', col.narration, top1); put(page, bold, S, 'Chq./Ref.No.', col.ref, top1);
        put(page, bold, S, 'Value', col.value, top1); put(page, bold, S, 'Dt', col.value, top2);
        put(page, bold, S, 'Withdrawal', col.out, top1, 'right'); put(page, bold, S, 'Amt.', col.out, top2, 'right');
        put(page, bold, S, 'Deposit', col.in, top1, 'right'); put(page, bold, S, 'Amt.', col.in, top2, 'right');
        put(page, bold, S, 'Closing', col.balance, top1, 'right'); put(page, bold, S, 'Balance', col.balance, top2, 'right');
        rule(page, 30, 565, 212);
      }
      for (const { top, v } of onPage) {
        const { l, text } = v;
        if (l) {
          put(page, font, S, dmy(l), col.date, top);
          text.forEach((t, n) => put(page, font, S, t, col.narration, top + n * STEP));
          if (l.ref) put(page, font, S, l.ref, col.ref, top);
          put(page, font, S, dmy(l), col.value, top);
          if (l.out) put(page, font, S, money(l.out), col.out, top, 'right');
          if (l.in) put(page, font, S, money(l.in), col.in, top, 'right');
          put(page, font, S, money(l.balance), col.balance, top, 'right');
        } else {
          const t = top + 18;
          put(page, bold, 8, 'STATEMENT SUMMARY :-', 30, t);
          const at: [number, 'left' | 'right'][] = [[30, 'left'], [130, 'left'], [180, 'left'], [col.out, 'right'], [col.in, 'right'], [col.balance, 'right']];
          ['Opening Balance', 'Dr Count', 'Cr Count', 'Debits', 'Credits', 'Closing Bal'].forEach((h, n) => put(page, bold, S, h, at[n][0], t + 16, at[n][1]));
          [summary.opening, summary.dr, summary.cr, summary.debits, summary.credits, summary.closing].forEach((f, n) => put(page, font, S, f, at[n][0], t + 27, at[n][1]));
          put(page, font, S, 'Generated On: 03/12/2026 10:15:00', 30, t + 46);
          put(page, font, S, 'This is a computer generated statement and does not require signature.', 30, t + 57);
        }
      }
      put(page, font, 6, 'Contents of this statement will be considered correct if no error is reported within 30 days of receipt of statement.', 30, 815);
    });
    files.push(['hdfc.pdf', await doc.save()]);
  }

  // Kotak style: newest first, one Amount column with a Dr / Cr column. Descriptions wrap, and every other cell of the row
  // (number, date, reference, amount, Dr / Cr, balance) is centred down the row's height, so on a two-line row the date sits
  // between the description's lines. The heading on every page.
  {
    const { doc, font, bold } = await open();
    const S = 8, STEP = 10, DESCRIPTION = 140;
    const col = { sl: 30, date: 62, description: 116, ref: 266, amount: 420, drcr: 432, balance: 560 };
    const rows = lines.map((l, i) => ({ l, sl: i + 1, text: wrap(l.narration, font, S, DESCRIPTION) })).reverse();
    const blocks = rows.map((r) => ({ h: r.text.length * STEP + 8, v: r }));
    const heading = (page: PDFPage, top: number) => {
      rule(page, 30, 560, top);
      put(page, bold, S, 'Sl. No.', col.sl, top + 4); put(page, bold, S, 'Date', col.date, top + 4); put(page, bold, S, 'Description', col.description, top + 4);
      put(page, bold, S, 'Chq / Ref No.', col.ref, top + 4); put(page, bold, S, 'Amount', col.amount, top + 4, 'right'); put(page, bold, S, 'Dr / Cr', col.drcr, top + 4);
      put(page, bold, S, 'Balance', col.balance, top + 4, 'right');
      rule(page, 30, 560, top + 16);
    };
    const plan = paginate(blocks, 156, 60, 790);
    plan.forEach((onPage, i) => {
      const page = doc.addPage([W, H]);
      if (i === 0) {
        put(page, bold, 14, 'Account Statement', 30, 30);
        ['TALLY CRAFT DEMO', 'Account No. 0000000001', 'Period: 31-10-2026 to 02-12-2026', 'Currency: INR', 'Branch: DEMO BRANCH, BENGALURU'].forEach((t, n) => put(page, n ? font : bold, 9, t, 30, 56 + n * 12));
      }
      heading(page, i === 0 ? 136 : 40);
      for (const { top, v } of onPage) {
        const { l, sl, text } = v;
        const mid = top + 4 + ((text.length - 1) * STEP) / 2; // single-line cells centred down the row
        put(page, font, S, String(sl), col.sl, mid);
        put(page, font, S, `${p2(l.d)}-${p2(l.m)}-2026`, col.date, mid);
        text.forEach((t, n) => put(page, font, S, t, col.description, top + 4 + n * STEP));
        if (l.ref) put(page, font, S, l.ref, col.ref, mid);
        put(page, font, S, money(l.out || l.in), col.amount, mid, 'right');
        put(page, font, S, l.out ? 'DR' : 'CR', col.drcr, mid);
        put(page, font, S, money(l.balance), col.balance, mid, 'right');
        rule(page, 30, 560, top + text.length * STEP + 8);
      }
      if (i === plan.length - 1) put(page, font, S, 'End of Statement', W / 2, onPage[onPage.length - 1].top + 60, 'center');
      put(page, font, 8, `Page ${i + 1} of ${plan.length}`, 560, 812, 'right');
    });
    files.push(['kotak.pdf', await doc.save()]);
  }

  // Centred style, as some banks print it: every cell centred across its column and down its row. Description lines are centred,
  // so a wrapped line does not start where the first one does, and the date sits between them. Amounts carry DR or CR inside the
  // Debit and Credit columns, an empty cell holds "-", and a long amount wraps in its narrow column ("45000.00" over "CR") around
  // the date. On some rows the amount sits on the description's first line instead. Headings on every page, two-line "Ref/Cheque No.".
  {
    const { doc, font, bold } = await open();
    const S = 8, STEP = 10, DESCRIPTION = 128, AMOUNT = 46;
    const mid = { date: 50, value: 110, description: 225, ref: 335, debit: 400, credit: 462, balance: 530 };
    const plain = (n: number) => n.toFixed(2);
    // An amount and its side, on one line where it fits, else the amount over the side.
    const amountLines = (n: number, side: 'DR' | 'CR') => (font.widthOfTextAtSize(`${plain(n)} ${side}`, S) <= AMOUNT ? [`${plain(n)} ${side}`] : [plain(n), side]);
    const rows = lines.map((l, i) => ({ l, i, text: wrap(l.narration, font, S, DESCRIPTION) }));
    const blocks = rows.map((r) => ({ h: Math.max(r.text.length, 2) * STEP + 10, v: r }));
    const heading = (page: PDFPage, top: number) => {
      rule(page, 26, 569, top);
      for (const [k, t] of [['date', 'Txn Date'], ['value', 'Value Date'], ['description', 'Description'], ['ref', 'Ref/Cheque'], ['debit', 'Debit'], ['credit', 'Credit'], ['balance', 'Balance']] as const) put(page, bold, S, t, mid[k], top + 4, 'center');
      put(page, bold, S, 'No.', mid.ref, top + 12, 'center');
      rule(page, 26, 569, top + 24);
    };
    const plan = paginate(blocks, 200, 70, 790);
    plan.forEach((onPage, p) => {
      const page = doc.addPage([W, H]);
      put(page, font, 8, `Page No. : ${p + 1}`, 569, 24, 'right');
      put(page, bold, 11, 'DEMO BANK OF INDIA', W / 2, 36, 'center');
      put(page, bold, 9, 'STATEMENT OF ACCOUNT', W / 2, 50, 'center');
      if (p === 0) {
        [['Account Name', 'TALLY CRAFT DEMO'], ['Account Number', '00000000002'], ['Branch', 'DEMO BRANCH'], ['IFS Code', 'DEMO0000002'], ['Currency', 'INR']]
          .forEach(([k, v], n) => { put(page, font, 9, k, 30, 76 + n * 13); put(page, font, 9, `: ${v}`, 140, 76 + n * 13); });
      }
      heading(page, p === 0 ? 166 : 40);
      for (const { top, v } of onPage) {
        const { l, i, text } = v;
        const height = Math.max(text.length, 2) * STEP;
        const centre = top + 5 + (height - STEP) / 2; // the top of a one-line cell centred down the row
        const block = (k: keyof typeof mid, parts: string[], at = centre) => parts.forEach((t, n) => put(page, font, S, t, mid[k], at - ((parts.length - 1) * STEP) / 2 + n * STEP, 'center'));
        block('date', [`${p2(l.d)}-${p2(l.m)}-26`]);
        block('value', [`${p2(l.d)}-${p2(l.m)}-26`]);
        block('description', text);
        block('ref', [l.ref || '000000']);
        const firstLine = text.length > 1 && i % 7 === 3 ? centre - ((text.length - 1) * STEP) / 2 : centre; // the amount on the first line
        block('debit', l.out ? amountLines(l.out, 'DR') : ['-'], l.out ? firstLine : centre);
        block('credit', l.in ? amountLines(l.in, 'CR') : ['-'], l.in ? firstLine : centre);
        block('balance', [`${plain(l.balance)} CR`]);
        rule(page, 26, 569, top + height + 10);
      }
    });
    files.push(['centred.pdf', await doc.save()]);
  }

  // A scanned statement: shapes where text would be, and no text at all.
  {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const page = doc.addPage([W, H]);
    page.drawRectangle({ x: 36, y: H - 80, width: 120, height: 40, color: rgb(0.8, 0.8, 0.85) });
    for (let n = 0; n < 50; n++) {
      const top = 120 + n * 13;
      for (const [x, w] of [[36, 40], [84, 140 - (n % 4) * 20], [260, 50], [380, 40], [450, 40], [510, 48]]) {
        page.drawRectangle({ x, y: H - top - 6, width: w, height: 6, color: rgb(0.25, 0.25, 0.25) });
      }
      page.drawLine({ start: { x: 36, y: H - top - 9 }, end: { x: 559, y: H - top - 9 }, thickness: 0.3, color: gray });
    }
    files.push(['scanned.pdf', await doc.save()]);
  }

  // Locked copies of three of them. The passwords are made up for the tests, in the shapes banks use.
  for (const [name, from, lock] of LOCKED) files.push([name, await lockPdf(files.find(([n]) => n === from)![1], lock)]);
  for (const [name, bytes] of files) fs.writeFileSync(path.join(out, name), bytes);
  console.log(`${files.length} PDFs in ${out}: ${files.map(([n]) => n).join(', ')}`);
}

