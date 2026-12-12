// Which page buttons a long list shows (Pages.tsx). Kept apart so the tests can run it.

/** Page numbers to show: the first, the last, and the ones around the current page, with a gap marked by null. */
export function pageList(page: number, pages: number): (number | null)[] {
  const near = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  if (page <= 3) [2, 3, 4].forEach((p) => p <= pages && near.add(p));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((p) => p >= 1 && near.add(p));
  const sorted = [...near].sort((a, b) => a - b);
  // A gap of one page shows that page: "…" must stand for at least two.
  return sorted.flatMap((p, i) => (!i || p - sorted[i - 1] === 1 ? [p] : p - sorted[i - 1] === 2 ? [p - 1, p] : [null, p]));
}
