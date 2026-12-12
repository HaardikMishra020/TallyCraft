// Bank statement layouts: which column holds what, known by the file's heading row. Used in the browser (to find the heading and
// columns of a new file) and on the server (to remember a layout once a file read cleanly with it). Pure: no files, no network.
import { guessColumns, type Columns } from './lines.ts';

export type Bank = { code: string; name: string; ifsc: string; words: RegExp };
/** Indian banks, with the start of their IFSC codes and the words that name them in a statement's title rows. */
export const BANKS: Bank[] = [
  { code: 'HDFC', name: 'HDFC Bank', ifsc: 'HDFC', words: /\bHDFC\b/ },
  { code: 'SBI', name: 'State Bank of India', ifsc: 'SBIN', words: /\b(SBI|STATE BANK OF INDIA)\b/ },
  { code: 'ICICI', name: 'ICICI Bank', ifsc: 'ICIC', words: /\bICICI\b/ },
  { code: 'AXIS', name: 'Axis Bank', ifsc: 'UTIB', words: /\bAXIS\b/ },
  { code: 'KOTAK', name: 'Kotak Mahindra Bank', ifsc: 'KKBK', words: /\bKOTAK\b/ },
  { code: 'YES', name: 'Yes Bank', ifsc: 'YESB', words: /\bYES BANK\b/ },
  { code: 'PNB', name: 'Punjab National Bank', ifsc: 'PUNB', words: /\b(PNB|PUNJAB NATIONAL BANK)\b/ },
  { code: 'BOB', name: 'Bank of Baroda', ifsc: 'BARB', words: /\bBANK OF BARODA\b/ },
  { code: 'CANARA', name: 'Canara Bank', ifsc: 'CNRB', words: /\bCANARA\b/ },
  { code: 'UNION', name: 'Union Bank of India', ifsc: 'UBIN', words: /\bUNION BANK\b/ },
  { code: 'BOI', name: 'Bank of India', ifsc: 'BKID', words: /(?<!STATE |UNION )\bBANK OF INDIA\b/ },
  { code: 'INDIAN', name: 'Indian Bank', ifsc: 'IDIB', words: /\bINDIAN BANK\b/ },
  { code: 'IOB', name: 'Indian Overseas Bank', ifsc: 'IOBA', words: /\bINDIAN OVERSEAS\b/ },
  { code: 'CENTRAL', name: 'Central Bank of India', ifsc: 'CBIN', words: /\bCENTRAL BANK\b/ },
  { code: 'IDBI', name: 'IDBI Bank', ifsc: 'IBKL', words: /\bIDBI\b/ },
  { code: 'IDFC', name: 'IDFC First Bank', ifsc: 'IDFB', words: /\bIDFC\b/ },
  { code: 'INDUSIND', name: 'IndusInd Bank', ifsc: 'INDB', words: /\bINDUSIND\b/ },
  { code: 'FEDERAL', name: 'Federal Bank', ifsc: 'FDRL', words: /\bFEDERAL BANK\b/ },
  { code: 'RBL', name: 'RBL Bank', ifsc: 'RATN', words: /\bRBL\b/ },
  { code: 'AU', name: 'AU Small Finance Bank', ifsc: 'AUBL', words: /\bAU SMALL FINANCE\b/ },
];
export const bankName = (code: string) => BANKS.find((b) => b.code === code)?.name ?? '';

export type LayoutSource = 'person' | 'ai' | 'built-in';
export type Layout = {
  fingerprint: string;
  /** A code from BANKS, or '' when not known. */
  bank: string;
  columns: Columns;
  /** How it was first worked out: by the person, proposed by the AI and checked, or started from one the app comes with. */
  source: LayoutSource;
  /** How many statements read cleanly with it. 0 for the ones the app starts with. */
  times: number; lastUsed: number;
};

/** A heading row as layouts compare it: each heading in small letters and digits only, empty ones at the end dropped. */
export function fingerprintOf(header: string[]) {
  const cells = header.map((h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
  while (cells.length && !cells[cells.length - 1]) cells.pop();
  return cells.filter(Boolean).length >= 3 ? cells.join('|') : '';
}

/** Headings like those of common downloads, so a first statement from these banks is recognised. Made up from public examples. */
const STARTING: [string, string[]][] = [
  ['HDFC', ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance']],
  ['SBI', ['Txn Date', 'Value Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance']],
  ['ICICI', ['S No.', 'Value Date', 'Transaction Date', 'Cheque Number', 'Transaction Remarks', 'Withdrawal Amount (INR )', 'Deposit Amount (INR )', 'Balance (INR )']],
  ['AXIS', ['Tran Date', 'CHQNO', 'PARTICULARS', 'DR', 'CR', 'BAL', 'SOL']],
  ['KOTAK', ['Sl. No.', 'Transaction Date', 'Value Date', 'Description', 'Chq / Ref No.', 'Amount', 'Dr / Cr', 'Balance', 'Dr / Cr']],
];
export const BUILT_IN: Layout[] = STARTING.map(([bank, h]) => ({ fingerprint: fingerprintOf(h), bank, columns: guessColumns(h), source: 'built-in', times: 0, lastUsed: 0 }));

/** The first of the first 60 rows that is the heading row of a known layout. Earlier layouts in the list win, so put the person's own first. */
export function findLayout(rows: string[][], layouts: Layout[]): { at: number; layout: Layout } | null {
  const by = new Map<string, Layout>();
  for (const l of layouts) if (l.fingerprint && !by.has(l.fingerprint)) by.set(l.fingerprint, l);
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    const layout = by.get(fingerprintOf(rows[i]));
    if (layout) return { at: i, layout };
  }
  return null;
}

/** Columns are kept only if each is a column of this heading row, and no column is used twice. */
export function checkColumns(c: Partial<Record<keyof Columns, unknown>>, width: number): Columns {
  const out = {} as Columns;
  const used = new Set<number>();
  for (const k of ['date', 'narration', 'reference', 'withdrawal', 'deposit', 'amount', 'drcr', 'balance'] as const) {
    const v = c[k];
    out[k] = Number.isInteger(v) && (v as number) >= 0 && (v as number) < width && !used.has(v as number) ? (v as number) : -1;
    if (out[k] >= 0) used.add(out[k]);
  }
  return out;
}

/** Enough columns to read a statement: a date, a narration, and either withdrawal and deposit, or an amount. */
export const enough = (c: Columns) => c.date >= 0 && c.narration >= 0 && ((c.withdrawal >= 0 && c.deposit >= 0) || c.amount >= 0);

export type Detected = { code: string; why: 'layout' | 'title' | 'ledger' };
/**
 * Which bank a statement is from: the bank of the person's own layout for this heading row (`own`), else a single bank named in the rows above the
 * headings (its name, or one of its IFSC codes), else the bank named in the Tally ledger. Only shown as a suggestion: the person can change it.
 */
export function detectBank(title: string[][], ledgerName: string, layout: Layout | null, own = false): Detected | null {
  if (layout?.bank && own) return { code: layout.bank, why: 'layout' };
  const text = title.map((r) => r.join(' ')).join(' ').toUpperCase();
  const named = BANKS.filter((b) => b.words.test(text) || new RegExp(`\\b${b.ifsc}0[A-Z0-9]{6}\\b`).test(text));
  if (named.length === 1) return { code: named[0].code, why: 'title' };
  if (layout?.bank) return { code: layout.bank, why: 'layout' };
  const ledger = BANKS.filter((b) => b.words.test(ledgerName.toUpperCase()));
  return ledger.length === 1 ? { code: ledger[0].code, why: 'ledger' } : null;
}
