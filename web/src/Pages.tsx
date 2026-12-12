// Long lists stay one size: each shows a page of rows in a box that scrolls under its own headings, with page buttons below.
// Use it for anything that grows with time (vouchers, ledgers, what was learned, the activity log...), never for a report's totals.
import { useEffect, useRef, useState } from 'react';
import { pageList } from './pageList.ts';

/**
 * One page of `all`, with the box to scroll and the buttons to change page. The page goes back to the first when `reset` changes
 * (a new filter or period), and stays in range when the list shrinks.
 */
export function usePages<T>(all: T[], { size = 50, reset = '', what = 'rows' }: { size?: number; reset?: string; what?: string } = {}) {
  const [page, setPage] = useState(1);
  const box = useRef<HTMLDivElement>(null);
  const pages = Math.max(1, Math.ceil(all.length / size));
  const at = Math.min(page, pages);
  useEffect(() => { setPage(1); }, [reset]);
  const go = (p: number) => { setPage(p); box.current?.scrollTo({ top: 0 }); };
  const first = (at - 1) * size;
  return {
    shown: all.slice(first, first + size),
    first: at === 1, last: at === pages,
    /** For the `<div className="scroll">` around the table, which scrolls inside, under its headings. */
    box,
    pager: pages > 1 && (
      <div className="pager" role="navigation" aria-label={`Pages of ${what}`}>
        <span>{first + 1}–{Math.min(first + size, all.length)} of {all.length.toLocaleString('en-IN')}</span>
        <button type="button" className="quiet" disabled={at === 1} onClick={() => go(at - 1)} aria-label="Previous page">
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M12 5l-5 5 5 5" /></svg></button>
        {pageList(at, pages).map((p, i) => p === null ? <span key={`gap${i}`} className="gap" aria-hidden="true">…</span>
          : <button type="button" key={p} className="quiet" aria-current={p === at ? 'page' : undefined} aria-label={`Page ${p}`} onClick={() => go(p)}>{p}</button>)}
        <button type="button" className="quiet" disabled={at === pages} onClick={() => go(at + 1)} aria-label="Next page">
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M8 5l5 5-5 5" /></svg></button>
      </div>
    ),
  };
}
