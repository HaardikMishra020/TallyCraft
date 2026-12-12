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
  /** Rows that are not transactions: titles, totals, "Opening balance", notes, the statement's summary. Blank rows are not counted. */
  skipped: number;
  /** Rows that look like transactions but could not be read. Nothing is imported until they are fixed or the columns changed. */
  problems: string[];
  /** The statement was newest first, so it was turned round. */
  reversed: boolean;
  /** From the balance column: what the statement starts and ends with, and the first line where it does not add up. */
  balance: { opening: number; closing: number; brokenAt: number | null } | null;
  /** The rows left out and why, so a person can see nothing real was dropped. At most MAX_LEFT_OUT; `skipped` counts them all. */
  leftOut: LeftOut[];
  /** What agreed with the statement's own summary ("17 debits", "total credits"…), when it prints one and all of it agreed. */
  summary: string[] | null;
  /** The period the statement says it covers, when it says. */
  period: { from: string; to: string } | null;
};
export type LeftOut = { row: number; text: string; why: string };
export const MAX_LEFT_OUT = 200;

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
  let s = raw.trim().toLowerCase().replace(/inr|rs\.?|₹|,|\s/g, '').replace(/(dr|cr)\.$/, '$1'); // "20.00 Dr." as "20.00 Dr"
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

/** Words of a statement's summary rows: totals, balances brought or carried forward, opening and closing figures. */
const SUMMARY = /total|balance|brought|carried|forward|\b[bc] ?\/ ?f\b|\bopening\b|\bclosing\b|summary|statement of account/i;
/** A title that starts the statement's summary: "Statement Summary : 01-11-2026 To 30-11-2026", "ACCOUNT SUMMARY". */
const SUMMARY_TITLE = /\b(statement|account|transaction)s? summary\b|^summary\b|\bsummary of (the )?(account|statement|transactions)/i;
/** A narration that is a summary even with a date beside it. "BALANCE TRANSFER TO SAVINGS" is not one. */
const SUMMARY_START = /^(opening|closing) bal|^bal(ance)?\.? ?(b ?\/? ?f|c ?\/? ?f|brought|carried|forward|as on)\b|^[bc] ?\/ ?f\b|^(brought|carried) (forward|over)\b|^(grand |sub ?)?total\b/i;
/** Words of a column heading, in a table after the transactions. */
const HEADING_WORDS = /balance|bal\b|total|count|debit|credit|\bdr\b|\bcr\b|opening|closing|brought|forward|withdraw|deposit|amount|date|narration|particulars|description/i;
const MONTH_WORD = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i;
const DATE_TOKEN = /\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[\s-]*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]*\d{2,4}/gi;

const cell = (row: string[], i: number) => (i >= 0 ? String(row[i] ?? '').replace(/\s+/g, ' ').trim() : '');
const cells = (row: string[]) => row.map((x) => String(x ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A cell a person would call a date, even one that cannot be read (31/13/2026) or that lost its format (46500). Never an amount or a rate. */
function dateLike(raw: string): boolean {
  if (/^\d{5}(\.\d+)?$/.test(raw)) return Number(raw) > 30_000 && Number(raw) < 80_000;
  return /^\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}\b/.test(raw) || (MONTH_WORD.test(raw) && /\d/.test(raw) && readMoney(raw) === null);
}
/** Words only: no date and no amount in it. */
const wordy = (s: string) => /[a-z]/i.test(s) && readMoney(s) === null && !readDate(s);

/** The period a statement says it covers, from its title rows or its summary: "Statement From : 01-11-2026 to 30-11-2026". */
export function findPeriod(rows: string[][]): { from: string; to: string } | null {
  let from = '', to = '';
  for (const row of rows) {
    const text = cells(row).join(' ');
    const dates = (text.match(DATE_TOKEN) ?? []).map(readDate).filter(Boolean);
    if (dates.length === 2 && /\b(from|period|between|statement|summary)\b/i.test(text) && /\bto\b|–/i.test(text) && dates[0] <= dates[1]) return { from: dates[0], to: dates[1] };
    if (dates.length === 1 && /\bfrom\b/i.test(text) && !/\bto\b/i.test(text)) from ||= dates[0];
    else if (dates.length === 1 && /\bto\b/i.test(text) && !/\bfrom\b/i.test(text) && /date|period/i.test(text)) to ||= dates[0];
  }
  return from && to && from <= to ? { from, to } : null;
}

type Figures = Partial<Record<'opening' | 'closing' | 'outCount' | 'inCount' | 'outTotal' | 'inTotal', number>>;
/** Which summary figure a label names. Counts are tested before totals: "Total Debit Count" is a count. */
const FIGURES: [keyof Figures, RegExp][] = [
  ['outCount', /\b(dr|debit|withdrawal)s? ?(count|no\.?|number)\b|\b(no\.?|number|count) of (dr|debit|withdrawal)s?\b/i],
  ['inCount', /\b(cr|credit|deposit)s? ?(count|no\.?|number)\b|\b(no\.?|number|count) of (cr|credit|deposit)s?\b/i],
  ['outTotal', /\btotal ?(dr|debit|withdrawal)s?\b|\b(dr|debit|withdrawal)s? total\b|^(debits|withdrawals)\b/i],
  ['inTotal', /\btotal ?(cr|credit|deposit)s?\b|\b(cr|credit|deposit)s? total\b|^(credits|deposits)\b/i],
  ['opening', /brought forward|^b ?\/ ?f\b|opening bal/i],
  ['closing', /closing bal|carried forward|^c ?\/ ?f\b/i],
];
const figureOf = (label: string) => (label.length <= 60 ? FIGURES.find(([, re]) => re.test(label))?.[0] : undefined);
const valueOf = (k: keyof Figures, raw: string) => (k === 'outCount' || k === 'inCount' ? (/^\d{1,6}$/.test(raw.trim()) ? Number(raw) : null) : readMoney(raw));

/** The figures of a statement's own summary: a row of headings over a row of figures, a label beside its figure, or "Label : figure". */
export function summaryFigures(rows: string[][]): Figures {
  const f: Figures = {};
  const put = (k: keyof Figures | undefined, raw: string) => {
    if (!k || f[k] !== undefined) return;
    const v = valueOf(k, raw);
    if (v !== null) f[k] = v;
  };
  rows.forEach((row, i) => {
    const r = row.map((x) => String(x ?? '').replace(/\s+/g, ' ').trim());
    const labels = r.map((x) => (x && wordy(x) ? figureOf(x.split(':')[0].trim()) : undefined));
    if (labels.filter(Boolean).length >= 2 && r.every((x) => !x || wordy(x))) {
      const next = rows.slice(i + 1).find((n) => cells(n).length);
      if (next) labels.forEach((k, j) => put(k, cell(next, j)));
      return;
    }
    r.forEach((x, j) => {
      if (!x) return;
      const colon = /^([^:]{2,60}):\s*(.+)$/.exec(x);
      if (colon && figureOf(colon[1].trim())) put(figureOf(colon[1].trim()), colon[2]);
      else if (wordy(x) && figureOf(x)) { const v = r.slice(j + 1).find(Boolean); if (v) put(figureOf(x), v); }
    });
  });
  return f;
}

/** Reads the rows after the header. `first` is the file row number of rows[0], counted from 1.
 * `period` is the one the title rows above the header give (`findPeriod`), when they give one.
 * `places` names where each of `rows` is in a PDF ("Page 2, line 14"), where a row number would mean nothing. */
export function readLines(rows: string[][], c: Columns, first: number, period: { from: string; to: string } | null = null, places: string[] | null = null): Read {
  const where = (at: number) => places?.[at - first] ?? `Row ${at}`;
  const whereIn = (at: number) => (places?.[at - first] ? `on ${places[at - first].replace(/^P/, 'p')}` : `at row ${at}`);
  if (!enough(c)) return { lines: [], skipped: 0, problems: ['Choose the date, narration and amount columns.'], reversed: false, balance: null, leftOut: [], summary: null, period: null };
  const lines: Line[] = [];
  const problems: string[] = [];
  const leftOut: LeftOut[] = [];
  let skipped = 0;
  const leave = (at: number, row: string[], why: string) => {
    skipped++;
    if (leftOut.length < MAX_LEFT_OUT) leftOut.push({ row: at, text: cells(row).join(' · ').slice(0, 120), why });
  };
  const sameHeading = (row: string[]) => { const g = guessColumns(row); return enough(g) && g.date === c.date && g.narration === c.narration; };
  const signedOf = (direction: 'in' | 'out', paise: number) => (direction === 'in' ? paise : -paise);
  // Once a summary or another table starts after the transactions, the rows that follow are its, not transactions.
  let ended: { at: number; why: string } | null = null;
  const after: string[][] = [];
  const noAmount: { at: number; balance: number; next: number }[] = [];
  rows.forEach((row, i) => {
    const at = first + i;
    const filled = cells(row);
    if (!filled.length) return; // a blank row: a gap between pages or before a summary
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
      // "118.00 DR" under Debit and "100.00 CR" under Credit only confirm the side. "CR" under Debit, "DR" under Credit or a minus sign contradict it.
      const rawW = cell(row, c.withdrawal), rawD = cell(row, c.deposit);
      let w = readMoney(rawW);
      const d = readMoney(rawD);
      const signed = (raw: string) => /^\s*[-(]/.test(raw), marked = (raw: string, side: 'dr' | 'cr') => new RegExp(`${side}\\.?$`, 'i').test(raw);
      if (w !== null && marked(rawW, 'dr') && !signed(rawW)) w = Math.abs(w);
      if (w !== null && (w < 0 || marked(rawW, 'cr') || (signed(rawW) && marked(rawW, 'dr')))) bad = true;
      if (d !== null && (d < 0 || (signed(rawD) && marked(rawD, 'cr')))) bad = true;
      out = w ?? 0; inn = d ?? 0;
    }
    const hasAmount = out > 0 || inn > 0;
    const heading = filled.length >= 3 && filled.every(wordy) && filled.filter((x) => x.length <= 40 && HEADING_WORDS.test(x)).length >= 2;

    if (sameHeading(row)) { ended = null; leave(at, row, 'the column headings again'); return; } // a new page: the transactions go on
    if (ended) {
      if (date && hasAmount && !bad && !(out && inn)) {
        // A dated row after the summary is taken only when its balance carries on from the last line; otherwise it stops the import.
        const bal = c.balance >= 0 ? readMoney(cell(row, c.balance)) : null, last = lines[lines.length - 1];
        const s = signedOf(out ? 'out' : 'in', out || inn);
        const carriesOn = bal !== null && last?.balance != null && (bal === last.balance + s || last.balance === bal + signedOf(last.direction, last.paise));
        if (!carriesOn) { problems.push(`${where(at)}: it looks like a transaction, but it comes after ${ended.why} ${whereIn(ended.at)}. Check the file, or download it again.`); return; }
        ended = null;
      } else { after.push(row); leave(at, row, filled.length === 1 && !figureOf(filled[0]) && !SUMMARY_TITLE.test(filled[0]) ? 'a note' : `part of ${ended.why}`); return; }
    }
    if (!date && (heading || filled.some((x) => SUMMARY_TITLE.test(x)))) {
      if (!lines.length) { leave(at, row, 'headings'); return; }
      ended = { at, why: filled.some((x) => SUMMARY_TITLE.test(x)) || filled.some((x) => figureOf(x)) ? "the statement's summary" : 'another table' };
      after.push(row); leave(at, row, `the start of ${ended.why}`); return;
    }
    if (!date) {
      // A row without a date is a title, a total or a note, unless it holds an amount and something that looks like a date.
      // An amount or a rate there ("4,75,399.62 CR", "7.5%") is never a date. The balance check still catches a real line left out.
      const raw = cell(row, c.date);
      if (hasAmount && dateLike(raw) && !SUMMARY.test(row.join(' '))) problems.push(`${where(at)}: the date "${raw}" could not be read.`);
      else leave(at, row, filled.length === 1 ? 'a note' : hasAmount ? 'a total or balance' : 'no date');
      return;
    }
    const narration = cell(row, c.narration);
    if (SUMMARY_START.test(narration)) { leave(at, row, 'an opening, closing or total row'); return; }
    if (bad || (out > 0 && inn > 0)) { problems.push(`${where(at)}: it is not clear whether money came in or went out.`); return; }
    if (!hasAmount) {
      // A dated line with a balance but no amount is a transaction whose amount was lost, unless the balance stays as it was. Checked below.
      const balance = c.balance >= 0 ? readMoney(cell(row, c.balance)) : null;
      if (balance !== null && narration) noAmount.push({ at, balance, next: lines.length });
      leave(at, row, 'no amount');
      return;
    }
    const balance = c.balance >= 0 ? readMoney(cell(row, c.balance)) : null;
    if (c.balance >= 0 && balance === null) { problems.push(`${where(at)}: the balance "${cell(row, c.balance)}" could not be read.`); return; }
    if (!narration) { problems.push(`${where(at)}: the narration is empty.`); return; }
    lines.push({ row: at, date, narration, reference: cell(row, c.reference).replace(/^0+$/, ''), paise: out || inn, direction: out ? 'out' : 'in', balance });
  });
  if (lines.length > MAX_LINES) return { lines: [], skipped, problems: [`This statement has ${lines.length} lines. Import at most ${MAX_LINES} at a time: download a shorter period.`], reversed: false, balance: null, leftOut: [], summary: null, period: null };
  // A line without an amount is harmless only when its balance is the one beside it, in either order of the statement.
  // Otherwise an amount was lost: the first line of a statement is the one the balance check alone would never miss.
  for (const n of noAmount) {
    const near = [lines[n.next - 1]?.balance, lines[n.next]?.balance];
    if (!near.includes(n.balance)) problems.push(`${where(n.at)}: it has a date and a balance, but no amount could be read. The amount may be printed on another line: check the file, or download it as Excel or CSV.`);
  }
  const reversed = lines.length > 1 && lines[0].date > lines[lines.length - 1].date;
  if (reversed) lines.reverse();
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].date < lines[i - 1].date) { problems.push(`${where(lines[i].row)}: the dates are not in order. Check that the file is one statement.`); break; }
  }
  let balance: Read['balance'] = null;
  if (c.balance >= 0 && lines.length) {
    const signed = (l: Line) => signedOf(l.direction, l.paise);
    // A bank shows a balance in credit as positive. In the books that is a debit, but here the statement's own sign is kept.
    let brokenAt: number | null = null;
    for (let i = 1; i < lines.length && brokenAt === null; i++) if (lines[i].balance !== lines[i - 1].balance! + signed(lines[i])) brokenAt = lines[i].row;
    balance = { opening: lines[0].balance! - signed(lines[0]), closing: lines[lines.length - 1].balance!, brokenAt };
  }

  // The statement's own period: a line dated outside it is not from this statement.
  const within = period ?? findPeriod(after);
  if (within) {
    const outside = lines.filter((l) => l.date < within.from || l.date > within.to);
    for (const l of outside.slice(0, 5)) problems.push(`${where(l.row)}: it is dated ${showDay(l.date)}, outside the statement's period ${showDay(within.from)} to ${showDay(within.to)}.`);
    if (outside.length > 5) problems.push(`And ${outside.length - 5} more lines outside the statement's period.`);
  }

  // The statement's own summary, when it prints one: what was read must agree with every figure in it.
  const f = summaryFigures(after);
  const outs = lines.filter((l) => l.direction === 'out'), ins = lines.filter((l) => l.direction === 'in');
  const sum = (ls: Line[]) => ls.reduce((s, l) => s + l.paise, 0);
  const agreed: string[] = [];
  const check = (found: number | undefined, read: number, ok: string, wrong: (found: number) => string) => {
    if (found === undefined) return;
    if (found === read) agreed.push(ok); else problems.push(wrong(found));
  };
  if (lines.length) {
    check(f.outCount, outs.length, plural(outs.length, 'debit'), (n) => `The statement's summary counts ${plural(n, 'debit')}, but ${outs.length} ${outs.length === 1 ? 'was' : 'were'} read. A line may be missing or left out: check the file.`);
    check(f.inCount, ins.length, plural(ins.length, 'credit'), (n) => `The statement's summary counts ${plural(n, 'credit')}, but ${ins.length} ${ins.length === 1 ? 'was' : 'were'} read. A line may be missing or left out: check the file.`);
    check(f.outTotal === undefined ? undefined : Math.abs(f.outTotal), sum(outs), 'total debits', (n) => `The statement's summary gives total debits of ${rupees(n)}, but the lines read add up to ${rupees(sum(outs))}.`);
    check(f.inTotal === undefined ? undefined : Math.abs(f.inTotal), sum(ins), 'total credits', (n) => `The statement's summary gives total credits of ${rupees(n)}, but the lines read add up to ${rupees(sum(ins))}.`);
    // Balances are compared without their sign: some banks mark one in credit with CR, others with nothing.
    const opening = balance?.opening ?? null, closing = balance?.closing ?? (f.opening !== undefined ? f.opening + sum(ins) - sum(outs) : null);
    if (opening !== null) check(f.opening === undefined ? undefined : Math.abs(f.opening), Math.abs(opening), 'opening balance', (n) => `The statement's summary gives an opening balance of ${rupees(n)}, but the lines read start from ${rupees(Math.abs(opening))}.`);
    if (closing !== null) check(f.closing === undefined ? undefined : Math.abs(f.closing), Math.abs(closing), 'closing balance', (n) => `The statement's summary gives a closing balance of ${rupees(n)}, but the lines read end at ${rupees(Math.abs(closing))}.`);
  }
  const summary = agreed.length && Object.keys(f).length === agreed.length ? agreed : null;
  return { lines, skipped, problems, reversed, balance, leftOut, summary, period: within };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const showDay = (d: string) => `${d.slice(6)}/${d.slice(4, 6)}/${d.slice(0, 4)}`;
