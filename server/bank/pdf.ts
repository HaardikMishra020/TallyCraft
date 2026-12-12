// Turns the text of a PDF bank statement into the rows of cells a spreadsheet export would give, so lines.ts reads it unchanged.
// A text PDF has no table, only pieces of text with positions. Lines are found by their height on the page, columns from the
// column headings, and a narration wrapped onto more lines is joined back. Plain code: it runs in the browser and in the tests.
import { findHeader, guessColumns, readDate, readMoney, type Columns } from './lines.ts';
import type { PdfItem, PdfPage, PdfRows } from './pdf-types.ts';

// Distances are counted in text heights, so a statement printed small reads like one printed large.
/** Pieces whose middles are closer than this are on the same line. */
const SAME_LINE = 0.4;
/** Pieces closer than this are one word: a word or an amount the PDF wrote in parts. */
const TOUCH = 0.15;
/** Outside the table, a wider gap than this starts a new cell. "Account No : 1234" printed as one run stays one cell. */
const CELL_GAP = 0.8;
/** In a column heading, a wider gap than this starts the next heading. Headings often sit close together. */
const HEADING_GAP = 0.5;
/** A wrapped line, or the second line of a heading, sits at most this far under the line before it (bottom of one to top of the next). */
const WRAP_GAP = 0.8;
/** A wrapped line starts at most this far from where the rest of the narration (or reference) starts. */
const ALIGN = 1;
/** A gap of at least this many text heights, and well above the page's usual gap, is a break: before a summary, or a footer. */
const BAND = 2;

// As in lines.ts: a title that starts the statement's summary, and words of a column heading in a table after the transactions.
const SUMMARY_TITLE = /\b(statement|account|transaction)s? summary\b|^summary\b|\bsummary of (the )?(account|statement|transactions)/i;
const HEADING_WORDS = /balance|bal\b|total|count|debit|credit|\bdr\b|\bcr\b|opening|closing|brought|forward|withdraw|deposit|amount|date|narration|particulars|description/i;
/** The words a heading printed over two or three lines is made of: "Withdrawal" over "Amt.", "Value" over "Date". */
const HEADING_PART = new Set(['amt', 'amount', 'date', 'dt', 'bal', 'balance', 'no', 'number', 'ref', 'reference', 'chq', 'cheque', 'withdrawal',
  'withdrawals', 'deposit', 'deposits', 'debit', 'debits', 'credit', 'credits', 'dr', 'cr', 'narration', 'particulars', 'description', 'details',
  'remarks', 'value', 'txn', 'tran', 'trans', 'transaction', 'posting', 'post', 'book', 'closing', 'opening', 'inr', 'rs', 'in', 'out', 'paid',
  'money', 'type', 's', 'sl', 'sr', 'serial', 'utr', 'instrument', 'mode', 'branch', 'code', 'of', 'the', 'and', 'or']);

/** Text with where it starts and ends across the page. */
type Piece = { text: string; x0: number; x1: number };
/** One line of a page, its pieces left to right. `no` counts the lines on the page from 1. */
type Line = { no: number; top: number; bottom: number; h: number; items: PdfItem[]; words: Piece[] };
type Heading = { cells: Piece[]; columns: Columns };
/** A row on its way out, with the lines it came from. */
type Entry = {
  kind: 'title' | 'heading' | 'table'; cells: string[]; first: Line; last: Line;
  /** A table row: a transaction (it has a date), a wrapped line (only narration or reference), or anything else. */
  type?: 'dated' | 'wrapped' | 'other';
  /** Where each cell's text starts, and the wrapped lines joined to this transaction. */
  starts?: number[]; ends?: number[]; columns?: Columns; joined?: Entry[]; gone?: boolean;
};

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
const texts = (ps: Piece[]) => ps.map((p) => p.text);
/** Words only: no date and no amount in it. As in lines.ts. */
const wordy = (s: string) => /[a-z]/i.test(s) && readMoney(s) === null && !readDate(s);
/** An amount as a bank prints one, "1,234.00" or "15.50 Dr". A bare number in a narration ("INV 2231") is not one. */
const amountLike = (s: string) => readMoney(s) !== null && /\d\.\d\d?\b|\d,\d\d/.test(s);
const gapOf = (a: Entry, b: Entry) => b.first.top - a.last.bottom;
/** "DR" or "CR" on its own: the rest of an amount that wrapped in a narrow column ("150000.00" over "DR"). */
const MARKER = /^(dr|cr)\.?$/i;
/** What some banks print in an empty amount cell. */
const PLACEHOLDER = /^[-–—]$/;
/** Words of a total or balance row, which never joins a transaction, even when it holds an amount. */
const TOTAL_WORDS = /^(grand |sub ?|page )?total\b|^(opening|closing) bal|^balance\b|^[bc] ?\/ ?f\b|\b(brought|carried) forward\b/i;
/** The columns that hold money, where a centred or wrapped amount may sit on a line of its own. */
const moneyColumns = (c: Columns) => [c.withdrawal, c.deposit, c.amount, c.drcr, c.balance].filter((j) => j >= 0);

/** Reads every page into rows: the titles above the table split at wide gaps, then one cell per column, wrapped lines joined. */
export function rowsFromPages(pages: PdfPage[]): PdfRows {
  let heading: Heading | null = null;
  let ended = false;
  const read = pages.map((page) => {
    const lines = linesOf(page);
    const h = median(lines.map((l) => l.h)) || 10;
    const gaps = lines.slice(1).map((l, k) => l.top - lines[k].bottom).filter((g) => g > 0);
    const band = Math.max(BAND * h, 1.8 * median(gaps));
    const entries: Entry[] = [];
    // On a page with a heading, the lines above it are the page's titles. A page without one goes on with the last page's columns.
    const titles = Math.max(0, lines.findIndex((_, k) => headingAt(lines, k, h)));
    let bounds = heading && !ended ? boundsOf(heading.cells, datedWords(lines, 0, h)) : [];
    for (let i = 0; i < lines.length;) {
      const found = headingAt(lines, i, h);
      if (found) {
        heading = { cells: found.cells, columns: guessColumns(texts(found.cells)) };
        ended = false;
        bounds = boundsOf(found.cells, datedWords(lines, i + found.used, h));
        entries.push({ kind: 'heading', cells: texts(found.cells), first: lines[i], last: lines[i + found.used - 1] });
        i += found.used;
        continue;
      }
      const line = lines[i++];
      if (heading && !ended && i > titles && !(ended = endsTable(line))) entries.push(tableEntry(line, heading, bounds));
      else entries.push({ kind: 'title', cells: texts(runsOf(line.words, line.h, CELL_GAP)), first: line, last: line });
    }
    return { entries, h, band };
  });

  // Some banks print the date in the middle of a transaction's lines. Under a heading, such a table starts with wrapped lines,
  // then the dated one, then at least as many wrapped lines again. Each heading votes; with the date first is the default.
  let middle = 0, top = 0;
  for (const { entries, h } of read) {
    const close = (j: number) => entries[j]?.type === 'wrapped' && gapOf(entries[j - 1], entries[j]) <= WRAP_GAP * h;
    entries.forEach((e, k) => {
      if (e.kind !== 'heading') return;
      let j = k + 1;
      while (entries[j]?.type === 'wrapped' && entries[j + 1] && gapOf(entries[j], entries[j + 1]) <= WRAP_GAP * h) j++;
      if (entries[j]?.type !== 'dated') return;
      let below = 0;
      while (close(j + 1 + below)) below++;
      if (j === k + 1) top++;
      else if (below >= j - k - 1) middle++;
    });
  }

  /** A narration wrapped right after a separator ("…-TALLY CRAFT DEMO-" / "KKBKN30310001") goes on without a space, as the bank printed it. */
  const WRAP_JOIN = /[-/@_:]$/; // not ".": "MISC." ends a word
  const out: PdfRows = { rows: [], places: [] };
  const put = (cells: string[], place: string) => { out.rows.push(cells); out.places.push(place); };
  read.forEach(({ entries, h, band }, p) => {
    // Wrapped lines are joined within a stretch of table rows: a title, a line with an amount, or a wide gap ends the stretch.
    let run: Entry[] = [];
    for (const e of [...entries, null]) {
      const breaks = !e || e.kind !== 'table' || e.type === 'other' || (run.length > 0 && gapOf(run[run.length - 1], e) >= band);
      if (breaks) { joinWrapped(run, h, middle > top); run = []; }
      if (e?.kind === 'table' && e.type !== 'other') run.push(e);
    }
    for (const e of entries) {
      if (!e.joined?.length) continue;
      const all = [e, ...e.joined].sort((a, b) => a.first.no - b.first.no);
      // A reference is one code that wrapped only because its column is narrow, so its pieces join as they are.
      const ref = e.columns!.reference;
      for (const j of [e.columns!.narration, ref]) {
        if (j >= 0) e.cells[j] = all.map((x) => x.cells[j]).filter(Boolean).reduce((s, x) => (s ? s + (j === ref || WRAP_JOIN.test(s) || /^[-/@_:]/.test(x) ? '' : ' ') + x : x), '');
      }
      for (const j of moneyColumns(e.columns!)) {
        const v = moneyText(all, j);
        if (v) e.cells[j] = v;
      }
      e.first = all[0].first;
      e.last = all[all.length - 1].last;
    }
    // A blank row between pages and at a wide gap, so the reader sees the break.
    if (p > 0) put([], `Page ${p + 1}`);
    let prev: Entry | null = null;
    for (const e of entries) {
      if (e.gone) continue;
      if (prev && gapOf(prev, e) >= band) put([], `Page ${p + 1}`);
      put(e.cells, `Page ${p + 1}, line ${e.first.no}`);
      prev = e;
    }
  });
  return out;
}

/** The page's lines, top to bottom: pieces whose middles are at about the same height, left to right. */
function linesOf(page: PdfPage): Line[] {
  const usual = median(page.items.map((i) => i.height).filter((h) => h > 0)) || 10;
  const items = page.items.filter((i) => i.str.trim() !== '').map((i) => (i.height > 0 ? i : { ...i, height: usual }));
  const middle = (i: PdfItem) => i.y + i.height / 2;
  items.sort((a, b) => middle(a) - middle(b) || a.x - b.x);
  const groups: { centre: number; low: number; items: PdfItem[] }[] = [];
  for (const it of items) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(middle(it) - g.centre) <= SAME_LINE * Math.min(it.height, g.low)) { g.items.push(it); g.low = Math.min(g.low, it.height); }
    else groups.push({ centre: middle(it), low: it.height, items: [it] });
  }
  return groups.map((g, n) => {
    // Some PDFs draw bold text twice, a hair apart: the copy is left out.
    const sorted = g.items.sort((a, b) => a.x - b.x)
      .filter((it, k, all) => !all.slice(0, k).some((o) => o.str === it.str && Math.abs(o.x - it.x) < TOUCH * it.height));
    const h = median(sorted.map((i) => i.height));
    return { no: n + 1, top: Math.min(...sorted.map((i) => i.y)), bottom: Math.max(...sorted.map((i) => i.y + i.height)), h, items: sorted, words: wordsOf(sorted, h) };
  });
}

/** Joins the pieces of a line that make one word: touching pieces, and letters set apart ("S T A T E M E N T").
 * Never across `cuts`, the places where one column ends and the next begins. */
function wordsOf(items: PdfItem[], h: number, cuts: number[] = []): Piece[] {
  const single = (i: PdfItem) => i.str.trim().length === 1;
  // Letter-spaced text has about the same small gap between its letters; text written letter by letter has almost none.
  const letterGaps: number[] = [];
  for (let k = 1; k < items.length; k++) {
    const gap = items[k].x - (items[k - 1].x + items[k - 1].width);
    if (single(items[k - 1]) && single(items[k]) && gap < h) letterGaps.push(gap);
  }
  const spaced = letterGaps.length >= 2 && median(letterGaps) > TOUCH * h ? Math.min(median(letterGaps) * 1.4 + 0.05 * h, 0.8 * h) : 0;
  const words: Piece[] = [];
  items.forEach((it, k) => {
    const text = it.str.replace(/\s+/g, ' ').trim(), w = words[words.length - 1], prev = items[k - 1];
    const gap = w ? it.x - w.x1 : 0;
    const cut = w && cuts.some((b) => b >= Math.min(w.x1, it.x) && b <= Math.max(w.x1, it.x));
    const joins = w && !cut && !/\s$/.test(prev.str) && !/^\s/.test(it.str) && (gap <= TOUCH * h || (spaced > 0 && single(prev) && single(it) && gap <= spaced));
    if (joins) { w.text += text; w.x1 = Math.max(w.x1, it.x + it.width); }
    else words.push({ text, x0: it.x, x1: it.x + it.width });
  });
  return words;
}

/** Words joined into runs of text, with a space, where the gap between them is under `gap` text heights. */
function runsOf(words: Piece[], h: number, gap: number): Piece[] {
  const runs: Piece[] = [];
  for (const w of words) {
    const r = runs[runs.length - 1];
    if (r && w.x0 - r.x1 < gap * h) { r.text += ` ${w.text}`; r.x1 = Math.max(r.x1, w.x1); }
    else runs.push({ ...w });
  }
  return runs;
}

/** The column heading that starts at line i, printed on one to three lines, and how many lines it takes. Null when there is none. */
function headingAt(lines: Line[], i: number, h: number): { cells: Piece[]; used: number } | null {
  const cellsOf = (l: Line) => runsOf(l.words, l.h, HEADING_GAP);
  const plain = (l: Line) => cellsOf(l).some((c) => /[a-z]/i.test(c.text)) && cellsOf(l).every((c) => readMoney(c.text) === null && !readDate(c.text));
  for (let used = 3; used >= 1; used--) {
    const block = lines.slice(i, i + used);
    if (block.length < used || !block.every(plain)) continue;
    if (block.some((l, k) => k > 0 && l.top - block[k - 1].bottom > WRAP_GAP * h)) continue;
    // The line with the most headings is the main one; the others may only add words like "Amt." or "Date" to its headings.
    const main = block.reduce((a, b) => (cellsOf(b).length > cellsOf(a).length ? b : a));
    if (block.some((l) => l !== main && !cellsOf(l).every((c) => headingPart(c.text)))) continue;
    const cells = stack(block.map((l) => ({ top: l.top, cells: cellsOf(l), main: l === main })));
    if (cells && findHeader([texts(cells)]) === 0) return { cells, used };
  }
  return null;
}

const headingPart = (text: string) => {
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return !/\d/.test(text) && words.length <= 4 && words.every((w) => HEADING_PART.has(w)) && (words.length > 0 || /^[₹().%/\s-]+$/.test(text));
};

/** One heading per column from a heading printed over several lines: each extra piece joins the heading it sits over or under.
 * Null when a piece spans two headings, which is a title over the table, not part of it. */
function stack(lines: { top: number; cells: Piece[]; main: boolean }[]): Piece[] | null {
  const main = lines.find((l) => l.main)!;
  const cells = main.cells.map((c) => ({ x0: c.x0, x1: c.x1, parts: [{ top: main.top, text: c.text }] }));
  for (const line of lines) {
    if (line.main) continue;
    for (const c of line.cells) {
      const over = cells.filter((m) => Math.min(m.x1, c.x1) > Math.max(m.x0, c.x0));
      if (over.length > 1) return null;
      if (over.length) { over[0].parts.push({ top: line.top, text: c.text }); over[0].x0 = Math.min(over[0].x0, c.x0); over[0].x1 = Math.max(over[0].x1, c.x1); }
      else cells.push({ x0: c.x0, x1: c.x1, parts: [{ top: line.top, text: c.text }] });
    }
  }
  return cells.sort((a, b) => a.x0 - b.x0)
    .map((c) => ({ text: c.parts.sort((a, b) => a.top - b.top).map((p) => p.text).join(' '), x0: c.x0, x1: c.x1 }));
}

/** A line that ends the transactions: a summary title, or a row of other headings (a summary table). */
function endsTable(line: Line): boolean {
  const cells = texts(runsOf(line.words, line.h, HEADING_GAP));
  return cells.some((c) => SUMMARY_TITLE.test(c)) || (cells.length >= 3 && cells.every(wordy) && cells.filter((c) => c.length <= 40 && HEADING_WORDS.test(c)).length >= 2);
}

/** The words of the dated lines under a heading on this page, up to the end of the table. They show where the columns meet. */
function datedWords(lines: Line[], from: number, h: number): Piece[][] {
  const out: Piece[][] = [];
  for (let k = from; k < lines.length; k++) {
    const l = lines[k];
    if (endsTable(l) || headingAt(lines, k, h)) break;
    if (l.words.length >= 3 && [...l.words, ...runsOf(l.words, l.h, CELL_GAP)].some((w) => readDate(w.text))) out.push(l.words);
  }
  return out;
}

/** Where each column ends and the next begins: in the widest strip between two headings that no text of the transactions covers.
 * When text covers it all, halfway between the headings. */
function boundsOf(heads: Piece[], rows: Piece[][]): number[] {
  const bounds: number[] = [];
  for (let j = 0; j + 1 < heads.length; j++) {
    const lo = heads[j].x1, hi = heads[j + 1].x0;
    let at = (lo + hi) / 2;
    if (hi > lo) {
      const covered = rows.flat().filter((w) => w.x1 > lo && w.x0 < hi).map((w) => [Math.max(w.x0, lo), Math.min(w.x1, hi)]).sort((a, b) => a[0] - b[0]);
      let from = lo, widest = 0;
      for (const [a, b] of [...covered, [hi, hi]]) {
        if (a - from > widest) { widest = a - from; at = (from + a) / 2; }
        from = Math.max(from, b);
      }
    }
    bounds.push(Math.max(at, bounds[j - 1] ?? -Infinity));
  }
  return bounds;
}

/** The column a word belongs in. Amounts are usually right-aligned under their heading, so an amount goes by its right edge;
 * other text goes where most of it sits. */
function columnOf(w: Piece, bounds: number[]): number {
  const at = (x: number) => bounds.filter((b) => b <= x).length;
  if (readMoney(w.text) !== null) return at(w.x1 - 0.01);
  let best = at((w.x0 + w.x1) / 2), most = 0;
  for (let j = 0; j <= bounds.length; j++) {
    const lo = j > 0 ? bounds[j - 1] : -Infinity, hi = j < bounds.length ? bounds[j] : Infinity;
    const over = Math.min(hi, w.x1) - Math.max(lo, w.x0);
    if (over > most) { most = over; best = j; }
  }
  return best;
}

/** A line under the heading as a row with one cell per column. */
function tableEntry(line: Line, heading: Heading, bounds: number[]): Entry {
  const n = heading.cells.length, c = heading.columns;
  const cells = Array<string>(n).fill(''), starts = Array<number>(n).fill(Number.NaN), ends = Array<number>(n).fill(Number.NaN);
  for (const w of wordsOf(line.items, line.h, bounds)) {
    const j = columnOf(w, bounds);
    cells[j] = cells[j] ? `${cells[j]} ${w.text}` : w.text;
    if (Number.isNaN(starts[j])) starts[j] = w.x0;
    ends[j] = w.x1;
  }
  const filled = cells.flatMap((x, j) => (x ? [j] : []));
  // A wrapped line holds more of the narration or reference, or, in a table centred down each row, an amount printed above or below the
  // date ("164211.00 CR" on the narration's first line, or "150000.00" over "DR"). Whether it may join is decided when it is joined.
  const words = (j: number) => (j === c.narration || j === c.reference) && !amountLike(cells[j]);
  const money = (j: number) => moneyColumns(c).includes(j) && (amountLike(cells[j]) || MARKER.test(cells[j]) || PLACEHOLDER.test(cells[j]));
  const type = readDate(cells[c.date] ?? '') ? 'dated'
    : filled.length && filled.every((j) => words(j) || money(j)) && !TOTAL_WORDS.test(cells[c.narration] ?? '') ? 'wrapped' : 'other';
  return { kind: 'table', cells, first: line, last: line, type, starts, ends, columns: c, joined: [] };
}

/** Joins wrapped lines to their transaction, within a stretch of dated and wrapped lines.
 * With the date on a transaction's first line, the wrapped lines under it are its. With the date in the middle (`middle`), the lines
 * above and below it are, as many below as above. Where the gap between two transactions clearly stands out, it decides.
 * A line is joined only when it is close to the line before it and starts where the narration starts (or, centred, shares its middle);
 * otherwise it is left as a note. */
function joinWrapped(run: Entry[], h: number, middle: boolean) {
  const tight = (a: Entry, b: Entry) => gapOf(a, b) <= WRAP_GAP * h;
  const fits = (dated: Entry, line: Entry) => [dated.columns!.narration, dated.columns!.reference].every((j) => {
    if (j < 0 || !line.cells[j]) return true;
    // It starts where the narration starts, or, in a table that centres each cell, shares its middle.
    const other = [dated, ...dated.joined!].find((e) => e.cells[j]);
    if (!other) return true;
    const middle = (e: Entry) => (e.starts![j] + e.ends![j]) / 2;
    return Math.abs(line.starts![j] - other.starts![j]) <= ALIGN * h || Math.abs(middle(line) - middle(other)) <= ALIGN * h;
  }) && moneyFits(dated, line);
  // An amount joins only an empty cell, or the rest of its own amount: the cell must still read as one amount, and the transaction
  // must not end up with money both in and out. The running balance then checks every amount moved this way.
  const moneyFits = (dated: Entry, line: Entry) => {
    const c = dated.columns!;
    const joinedIn = (j: number) => moneyText([dated, ...dated.joined!, line], j);
    for (const j of moneyColumns(c)) {
      if (!line.cells[j] || PLACEHOLDER.test(line.cells[j])) continue;
      const v = joinedIn(j);
      if (readMoney(v) === null && !MARKER.test(v)) return false;
    }
    const real = (j: number) => j >= 0 && !!readMoney(joinedIn(j));
    return !(real(c.withdrawal) && real(c.deposit));
  };
  // Joins run[from], then the next line away from the transaction at run[at], and so on up to run[to]. Returns how many it joined.
  const take = (at: number, from: number, to: number, step: 1 | -1) => {
    let n = 0;
    for (let k = from; k !== to; k += step) {
      const near = run[k - step];
      if (!(step > 0 ? tight(near, run[k]) : tight(run[k], near)) || !fits(run[at], run[k])) break;
      run[at].joined!.push(run[k]);
      run[k].gone = true;
      n++;
    }
    return n;
  };
  const dated = run.flatMap((e, k) => (e.type === 'dated' ? [k] : []));
  if (!dated.length) return;
  // How many lines the last transaction took above its date; null when that is not known.
  let above: number | null = middle ? take(dated[0], dated[0] - 1, -1, -1) : 0;
  for (let d = 0; d + 1 < dated.length; d++) {
    const a = dated[d], b = dated[d + 1], k = b - a - 1;
    if (k === 0) { above = 0; continue; }
    const gaps = run.slice(a, b).map((e, x) => gapOf(e, run[a + x + 1]));
    let split = clearSplit(gaps, h);
    if (split < 0) split = middle ? (above ?? -1) : k;
    if (split < 0 || split > k) { above = null; continue; }
    take(a, a + 1, a + 1 + split, 1);
    above = middle ? take(b, b - 1, a + split, -1) : 0;
  }
  const last = dated[dated.length - 1];
  if (!middle) take(last, last + 1, run.length, 1);
  else if (above !== null) take(last, last + 1, Math.min(run.length, last + 1 + above), 1);
}

/** A money column's text over a transaction's lines, top to bottom, leaving out "-" for an empty cell: "150000.00 DR". */
function moneyText(entries: Entry[], j: number): string {
  return [...entries].sort((a, b) => a.first.no - b.first.no).map((e) => e.cells[j]).filter((x) => x && !PLACEHOLDER.test(x)).join(' ');
}

/** Where the widest of the gaps between two transactions' lines clearly stands out: the number of lines above it. -1 when none does. */
function clearSplit(gaps: number[], h: number): number {
  const widest = Math.max(...gaps), at = gaps.indexOf(widest);
  const next = Math.max(...gaps.filter((_, k) => k !== at));
  return widest - next >= Math.max(0.25 * h, 0.5 * Math.max(next, 0)) ? at : -1;
}
