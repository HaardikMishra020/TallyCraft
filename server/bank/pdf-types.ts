// The shapes passed between the PDF loader (pdf-read.ts, uses pdf.js) and the layout reader (pdf.ts, plain code).
// No Node modules and no pdf.js here: both sides run in the browser, and the tests run them in Node.

/** One piece of text as the PDF placed it. Units are PDF points. `y` is the top of the text, measured down from the top of the page. */
export type PdfItem = { str: string; x: number; y: number; width: number; height: number };
/** One page: its size and every non-empty piece of text on it, in no particular order. */
export type PdfPage = { width: number; height: number; items: PdfItem[] };
/** The rows of cells a spreadsheet would have given, and where each row is in the PDF ("Page 2, line 14"), one label per row. */
export type PdfRows = { rows: string[][]; places: string[] };
