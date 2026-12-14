// Reads the text of a PDF statement and where each piece sits on its page, in the browser. Uses pdf.js (Mozilla), which is large,
// so file.ts imports this module only when a PDF is chosen, and this module loads pdf.js only when it is first used.
// The file stays in the browser. Only text is read: nothing is drawn, no fonts are loaded and nothing is fetched from the network.
//
// pdfPages(bytes, pw)    the browser: loads pdf.js and its worker the Vite way, then readPdf.
// readPdf(pdfjs, bytes, pw)  any pdf.js build. The tests pass pdfjs-dist/legacy/build/pdf.mjs, which runs in Node without a worker.
// pagesOf(doc)           an already opened pdf.js document.
// Nothing here imports pdf.js at the top, so Node can import this module.
import type * as PdfJsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { FileLocked } from './locked.ts';
import type { PdfItem, PdfPage } from './pdf-types.ts';

export const MAX_PAGES = 100;

const SCANNED = 'This PDF is a scanned image, so its text cannot be read. Download the statement from net banking as Excel, CSV or PDF.';
const UNREADABLE = 'This PDF could not be read. Download the statement again, or as Excel or CSV.';
const TOO_LONG = `This PDF has more than ${MAX_PAGES} pages. Download a shorter period.`;
const NO_READER = 'The PDF reader could not be loaded. Check the connection, reload the page and try again.';

/** What readPdf needs from pdf.js: the main build in the browser, the legacy build in Node. */
export type PdfJs = Pick<typeof PdfJsLib, 'getDocument'>;

let loading: Promise<PdfJs> | null = null;

/** The browser's way in: every page's text with its place. Throws an Error with a plain message the person can act on. */
export async function pdfPages(bytes: Uint8Array, password?: string): Promise<PdfPage[]> {
  return readPdf(await browserPdfJs(), bytes, password);
}

// The legacy build: the main build needs JavaScript only the newest browsers have (Map.getOrInsertComputed). Vite puts both
// imports in their own files, loaded on first use; `?url` copies the worker into the build as it is and gives its address.
function browserPdfJs(): Promise<PdfJs> {
  loading ??= Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')])
    .then(([lib, worker]) => {
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      return lib;
    })
    .catch(() => {
      loading = null; // a failed download (often a new version of the app was put up meanwhile) can be tried again
      throw new Error(NO_READER);
    });
  return loading;
}

/**
 * Opens the PDF with the given pdf.js and reads every page. A PDF locked with a password throws FileLocked: `wrong` when the given
 * password did not open it. A PDF with only an owner password (it limits printing or copying) opens without one.
 */
export async function readPdf(pdfjs: PdfJs, bytes: Uint8Array, password?: string): Promise<PdfPage[]> {
  const task = pdfjs.getDocument({
    // A copy every time: pdf.js hands its buffer to the worker, which empties the original, so a second try after a wrong
    // password would read nothing. Node's Buffer is refused too.
    data: new Uint8Array(bytes),
    ...(password ? { password } : {}),
    // Safe and quiet: nothing fetched (no CMap, standard font, ICC or wasm addresses), no system or web fonts, no forms.
    // (Older pdf.js had isEvalSupported for font code; this version has no eval-based font code and no such option.)
    useSystemFonts: false, disableFontFace: true, useWorkerFetch: false, useWasm: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, enableXfa: false, verbosity: 0,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy().catch(() => {});
    // pdf.js: code 1 when a password is needed, 2 when the one given is wrong. Neither message holds the password.
    if ((e as Error | null)?.name === 'PasswordException') throw new FileLocked(!!password && (e as { code?: number }).code === 2);
    throw new Error(UNREADABLE);
  }
  try {
    return await pagesOf(doc);
  } finally {
    await task.destroy().catch(() => {});
  }
}

/** Every page of an opened document: its size and its text, upright and measured from the top-left corner. */
export async function pagesOf(doc: PDFDocumentProxy): Promise<PdfPage[]> {
  if (doc.numPages > MAX_PAGES) throw new Error(TOO_LONG);
  const pages: PdfPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    let page: PDFPageProxy, content: Awaited<ReturnType<PDFPageProxy['getTextContent']>>;
    try {
      page = await doc.getPage(n);
      content = await page.getTextContent();
    } catch {
      throw new Error(UNREADABLE);
    }
    const runs = content.items.flatMap((it) => ('str' in it && it.str.trim() ? [{ str: it.str, width: it.width, transform: it.transform as number[] }] : []));
    pages.push(placed(page, runs));
    page.cleanup();
  }
  if (pages.every((p) => !p.items.length)) throw new Error(SCANNED);
  return pages;
}

type Run = { str: string; width: number; transform: number[] };

// The page as it is shown (its own /Rotate applied), unless most of its text would then not read left to right: some banks
// draw a landscape statement sideways on a portrait page, or turn the page the wrong way. Then the turn under which most
// text reads left to right is used. Text that still does not (a slanted watermark, a note up the margin) is left out.
function placed(page: PDFPageProxy, runs: Run[]): PdfPage {
  let best = layout(page, runs, page.rotate);
  if (best.items.length * 2 < runs.length) {
    for (const turn of [0, 90, 180, 270]) {
      const other = layout(page, runs, (page.rotate + turn) % 360);
      if (other.items.length > best.items.length) best = other;
    }
  }
  return best;
}

function layout(page: PDFPageProxy, runs: Run[], rotation: number): PdfPage {
  const view = page.getViewport({ scale: 1, rotation });
  const items: PdfItem[] = [];
  for (const r of runs) {
    // Text space to the shown page, whose y runs down from the top: the viewport's transform, then the text's own.
    const [a, b, c, d, e, f] = times(view.transform, r.transform);
    const height = Math.hypot(c, d); // the font size as drawn
    if (!(a > 0) || Math.abs(b) > a * 0.1 || !(d < 0) || !height) continue; // not upright, left to right
    // f is the baseline: the top of the text is one font size above it, so y + height is the baseline.
    items.push({ str: r.str, x: round(e), y: round(f - height), width: round(r.width), height: round(height) });
  }
  return { width: round(view.width), height: round(view.height), items };
}

/** Matrix product m1 × m2 in PDF's [a b c d e f] form (as pdf.js's Util.transform). */
function times(m1: number[], m2: number[]): number[] {
  return [m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1], m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5]];
}

const round = (n: number) => Math.round(n * 100) / 100;
