// Turns the rows of a bank statement into uniform lines. Runs in the browser (to show the columns) and on the server (to read them).
// No Node modules here. Indian banks write the day first, so 05/12/2026 is 5 December; a date that cannot be read is never guessed.

export type Columns = {
  date: number; narration: number; reference: number;
  /** Either separate withdrawal and deposit columns, or one amount column with a Dr/Cr column or a sign. -1 when absent. */
  withdrawal: number; deposit: number; amount: number; drcr: number; balance: number;
};
export const NO_COLUMNS: Columns = { date: -1, narration: -1, reference: -1, withdrawal: -1, deposit: -1, amount: -1, drcr: -1, balance: -1 };
export const COLUMN_NAMES: Record<keyof Columns, string> = {
  date: 'Date', narration: 'Narration', reference: 'Cheque or reference no.', withdrawal: 'Withdrawal (money out)', deposit: 'Deposit (money in)',
  amount: 'Amount (one column)', drcr: 'Dr / Cr', balance: 'Balance',
};

export type Line = {
  /** Row number in the file, counted from 1, so the person can find it. */
  row: number; date: string; narration: string; reference: string;
  /** Always above zero; `direction` says which way the money went. */
  paise: number; direction: 'in' | 'out';
  /** The statement's balance after this line, debit negative as elsewhere in the app. Null without a balance column. */
  balance: number | null;
};
export type Read = {
  lines: Line[];
  /** Rows that are not transactions: titles, totals, "Opening balance", page footers. */
  skipped: number;
  /** Rows that look like transactions but could not be read. Nothing is imported until they are fixed or the columns changed. */
  problems: string[];
  /** The statement was newest first, so it was turned round. */
  reversed: boolean;
  /** From the balance column: what the statement starts and ends with, and the first line where it does not add up. */
  balance: { opening: number; closing: number; brokenAt: number | null } | null;
};

export const MAX_LINES = 2000;
const fold = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z/]+/g, ' ').trim();

/** Guesses which column is which from a header row. */
export function guessColumns(header: string[]): Columns {
  const c = { ...NO_COLUMNS };
  const names = header.map(fold);
  const used = (i: number) => Object.values(c).includes(i);
  const find = (test: (n: string) => boolean, from = 0) => names.findIndex((n, i) => i >= from && n !== '' && !used(i) && test(n));
  const take = (k: keyof Columns, ...tests: ((n: string) => boolean)[]) => {
    for (const t of tests) { const i = find(t); if (i >= 0) { c[k] = i; return; } }
  };
  take('date', (n) => /^(txn|tran|transaction|trans|posting|post|book) ?date$/.test(n), (n) => /^date$/.test(n), (n) => /date/.test(n) && !/value/.test(n), (n) => /date/.test(n));
  take('narration', (n) => /narration|description|particulars|remarks|details/.test(n));
  take('reference', (n) => /chq|cheque|ref|utr|instrument/.test(n));
  take('withdrawal', (n) => /withdraw|debit|paid out/.test(n) && !/credit/.test(n), (n) => /^dr$/.test(n));
  take('deposit', (n) => /deposit|credit|paid in/.test(n) && !/debit/.test(n), (n) => /^cr$/.test(n));
  if (c.withdrawal < 0 || c.deposit < 0) {
    c.withdrawal = c.deposit = -1;
    take('amount', (n) => /amount|amt/.test(n));
    if (c.amount >= 0) {
      const i = find((n) => /^(dr ?\/ ?cr|cr ?\/ ?dr|type|dr cr|debit ?\/ ?credit)$/.test(n), c.amount + 1);
      if (i >= 0) c.drcr = i;
    }
  }
  take('balance', (n) => /balance|^bal$/.test(n));
  return c;
}

const enough = (c: Columns) => c.date >= 0 && c.narration >= 0 && ((c.withdrawal >= 0 && c.deposit >= 0) || c.amount >= 0);

/** The header row: the first one in which a date, a narration and the amounts can all be named. -1 when there is none. */
export function findHeader(rows: string[][]): number {
  for (let i = 0; i < Math.min(rows.length, 60); i++) if (enough(guessColumns(rows[i]))) return i;
  return -1;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** YYYYMMDD, or '' when it is not a date this reader is sure of. Day first. */
export function readDate(raw: string): string {
  const s = raw.trim().toLowerCase();
  let y = 0, m = 0, d = 0, x: RegExpExecArray | null;
  if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t].*)?$/.exec(s))) [y, m, d] = [Number(x[1]), Number(x[2]), Number(x[3])];
  else if ((x = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/.exec(s))) [d, m, y] = [Number(x[1]), Number(x[2]), Number(x[3])];
  else if ((x = /^(\d{1,2})[\s/.-]*([a-z]{3})[a-z]*[\s/.,-]*(\d{2}|\d{4})(?:\s.*)?$/.exec(s)) && MONTHS.includes(x[2])) [d, m, y] = [Number(x[1]), MONTHS.indexOf(x[2]) + 1, Number(x[3])];
  else return '';
  if (y < 100) y += 2000;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d || y < 2000 || y > 2100) return '';
  return `${y}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}`;
}

/** Paise, with a sign: "1,23,456.78", "1234.5", "-500", "(500)", "500.00 Dr", "₹ 500". Null when empty or not an amount. */
export function readMoney(raw: string): number | null {
  let s = raw.trim().toLowerCase().replace(/inr|rs\.?|₹|,|\s/g, '');
  if (s === '' || s === '-' || s === '--' || s === 'nil') return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  if (/(dr|d)$/.test(s)) { sign = -sign; s = s.replace(/(dr|d)$/, ''); } else s = s.replace(/(cr|c)$/, '');
  if (s.startsWith('-')) { sign = -sign; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  const m = /^(\d{1,13})(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const decimals = (m[2] ?? '').replace(/0+$/, '');
  if (decimals.length > 2) return null; // more than paise: never rounded silently
  return sign * (Number(m[1]) * 100 + Number(decimals.padEnd(2, '0')));
}

const cell = (row: string[], i: number) => (i >= 0 ? String(row[i] ?? '').replace(/\s+/g, ' ').trim() : '');

/** Reads the rows after the header. `first` is the file row number of rows[0], counted from 1. */
export function readLines(rows: string[][], c: Columns, first: number): Read {
  if (!enough(c)) return { lines: [], skipped: 0, problems: ['Choose the date, narration and amount columns.'], reversed: false, balance: null };
  const lines: Line[] = [];
  const problems: string[] = [];
  let skipped = 0;
  rows.forEach((row, i) => {
    const at = first + i;
    const date = readDate(cell(row, c.date));
    let out = 0, inn = 0, bad = false;
    if (c.amount >= 0) {
      const v = readMoney(cell(row, c.amount));
      const side = fold(cell(row, c.drcr));
      if (v !== null) {
        const dir = /^(dr|d|debit|withdrawal)$/.test(side) ? -1 : /^(cr|c|credit|deposit)$/.test(side) ? 1 : c.drcr >= 0 ? 0 : Math.sign(v);
        if (dir === 0) bad = true;
        else if (dir < 0) out = Math.abs(v); else inn = Math.abs(v);
      }
    } else {
      const w = readMoney(cell(row, c.withdrawal)), d = readMoney(cell(row, c.deposit));
      if ((w !== null && w < 0) || (d !== null && d < 0)) bad = true;
      out = w ?? 0; inn = d ?? 0;
    }
    const hasAmount = out > 0 || inn > 0;
    if (!date) {
      // A row without a date is a title, a total or a footer, unless it holds an amount and some text that looks like a transaction.
      // A plain number there is a total, unless it is in the range of Excel's day numbers, which is a date that lost its format.
      const raw = cell(row, c.date);
      const looksLikeDate = /[/.-]|[a-z]{3}/i.test(raw) || (/^\d{5}(\.\d+)?$/.test(raw) && Number(raw) > 30_000 && Number(raw) < 80_000);
      if (hasAmount && looksLikeDate && !/total|balance/i.test(row.join(' '))) problems.push(`Row ${at}: the date "${raw}" could not be read.`);
      else skipped++;
      return;
    }
    if (bad || (out > 0 && inn > 0)) { problems.push(`Row ${at}: it is not clear whether money came in or went out.`); return; }
    if (!hasAmount) { skipped++; return; }
    const balance = c.balance >= 0 ? readMoney(cell(row, c.balance)) : null;
    if (c.balance >= 0 && balance === null) { problems.push(`Row ${at}: the balance "${cell(row, c.balance)}" could not be read.`); return; }
    const narration = cell(row, c.narration);
    if (!narration) { problems.push(`Row ${at}: the narration is empty.`); return; }
    lines.push({ row: at, date, narration, reference: cell(row, c.reference).replace(/^0+$/, ''), paise: out || inn, direction: out ? 'out' : 'in', balance });
  });
  if (lines.length > MAX_LINES) return { lines: [], skipped, problems: [`This statement has ${lines.length} lines. Import at most ${MAX_LINES} at a time: download a shorter period.`], reversed: false, balance: null };
  const reversed = lines.length > 1 && lines[0].date > lines[lines.length - 1].date;
  if (reversed) lines.reverse();
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].date < lines[i - 1].date) { problems.push(`Row ${lines[i].row}: the dates are not in order. Check that the file is one statement.`); break; }
  }
  let balance: Read['balance'] = null;
  if (c.balance >= 0 && lines.length) {
    const signed = (l: Line) => (l.direction === 'in' ? l.paise : -l.paise);
    // A bank shows a balance in credit as positive. In the books that is a debit, but here the statement's own sign is kept.
    let brokenAt: number | null = null;
    for (let i = 1; i < lines.length && brokenAt === null; i++) if (lines[i].balance !== lines[i - 1].balance! + signed(lines[i])) brokenAt = lines[i].row;
    balance = { opening: lines[0].balance! - signed(lines[0]), closing: lines[lines.length - 1].balance!, brokenAt };
  }
  return { lines, skipped, problems, reversed, balance };
}
