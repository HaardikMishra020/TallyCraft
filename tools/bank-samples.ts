// Writes made-up bank statements in the layouts of six common Indian banks, for tests and for trying the import on the practice app.
// Every name, number and amount here is invented. Never put a real statement in the repository.
// node tools/bank-samples.ts   (writes test/bank-samples/)
import fs from 'node:fs';
import path from 'node:path';
import { utils, write } from 'xlsx';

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
