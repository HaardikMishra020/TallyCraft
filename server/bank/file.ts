// Reads a statement file into rows of text, in the browser. The file itself is never sent anywhere: only these rows go to the app.
// SheetJS reads .xls (also the HTML and text files some banks save as .xls), .xlsx and .csv. A text PDF goes through pdf-read.ts and pdf.ts.
import { read, SSF, utils, type WorkSheet } from 'xlsx';
import { findHeader } from './lines.ts';

export const FILE_TYPES = '.xls,.xlsx,.csv,.txt,.pdf';
export const MAX_BYTES = 10 * 1024 * 1024;

/**
 * A statement file's rows, and for a PDF where each row is in it. A PDF is read only when one is chosen: pdf.js is large.
 * A locked PDF throws FileLocked (locked.ts) until the right `password` is given. It is used here only, and not kept.
 */
export async function statementRows(bytes: Uint8Array, password?: string): Promise<{ rows: string[][]; places: string[] | null }> {
  if (bytes.length > MAX_BYTES) throw new Error('This file is over 10 MB. Download a shorter period.');
  const pdf = bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // %PDF
  if (!pdf) return { rows: rowsOf(bytes), places: null };
  const [{ pdfPages }, { rowsFromPages }] = await Promise.all([import('./pdf-read.ts'), import('./pdf.ts')]);
  return rowsFromPages(await pdfPages(bytes, password)); // without a heading row found, the person chooses it, as for a spreadsheet
}

/** Every sheet's rows; the one holding the statement first. Throws a plain message when the file cannot be read. */
export function rowsOf(bytes: Uint8Array): string[][] {
  if (bytes.length > MAX_BYTES) throw new Error('This file is over 10 MB. Download a shorter period.');
  let book;
  // raw: text files are not interpreted, so 05/12/2026 stays as written and is read day first later.
  // A text file (CSV, or text saved as .xls) in UTF-8 is read as UTF-8, so ₹ and names in Hindi or other scripts stay as written.
  // Excel's own files (zip or OLE) carry their encoding, and plain ASCII reads the same either way.
  const binary = (bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf);
  let text: string | null = null;
  if (!binary && bytes.some((b) => b > 0x7f)) {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''); } catch { text = null; } // not UTF-8: left to the reader
  }
  try { book = text !== null ? read(text, { type: 'string', raw: true, cellNF: true, dense: false }) : read(bytes, { type: 'array', raw: true, cellNF: true, dense: false }); } catch (e) {
    throw new Error(/password|encrypt/i.test(String((e as Error)?.message)) ? 'This file is protected by a password. Open it, save a copy without the password, and choose that.' : 'This file could not be read. Download the statement as Excel or CSV.');
  }
  const sheets = book.SheetNames.map((n) => sheetRows(book.Sheets[n]));
  const best = sheets.find((r) => findHeader(r) >= 0) ?? sheets.find((r) => r.length) ?? [];
  return best;
}

function sheetRows(ws: WorkSheet | undefined): string[][] {
  if (!ws?.['!ref']) return [];
  const range = utils.decode_range(ws['!ref']);
  const rows: string[][] = [];
  for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 20_000); r++) {
    const row: string[] = [];
    for (let c = range.s.c; c <= Math.min(range.e.c, range.s.c + 50); c++) {
      const cell = ws[utils.encode_cell({ r, c })];
      row.push(cell ? text(cell) : '');
    }
    rows.push(row);
  }
  return rows;
}

function text(cell: { t: string; v?: unknown; w?: string; z?: string | number }): string {
  // A date stored as an Excel number: its parts, not its display, which may be month first.
  if (cell.t === 'n' && cell.z !== undefined && SSF.is_date(cell.z)) {
    const d = SSF.parse_date_code(Number(cell.v));
    if (d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  if (cell.t === 'd' && cell.v instanceof Date) return cell.v.toISOString().slice(0, 10);
  if (cell.t === 'n') return String(cell.v);
  return String(cell.w ?? cell.v ?? '');
}
