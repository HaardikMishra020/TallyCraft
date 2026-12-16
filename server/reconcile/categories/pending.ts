// An entry in Tally the statement does not show, and no duplicate of one it does: it stays pending for next month. Always found, so it is
// the last word on an entry. The strategies follow pending()'s own reasons, in its order: a cheque number, then near the end of the period,
// then anything else, which needs a look (low). Each answers only where pending() gives its reason, so the item is pending()'s.
import type { Item } from '../graph.ts';
import { days, pending as pendingOf } from '../match.ts';
import type { Book } from '../match.ts';
import { itemFor, type Category, type Subject, type Work } from './kit.ts';

/** The same tests pending() makes, to know which of its reasons applies. */
const cheque = (b: Book) => b.numbers.some((n) => n.length === 6);
const late = (b: Book, periodTo: string) => days(b.date, periodTo) <= 7 && b.date <= periodTo;

const when = (fits: (b: Book, w: Work) => boolean, not: string) => (x: Subject, w: Work): Item | string | null => {
  if (x.kind !== 'entry') return null;
  if (!fits(x.entry, w)) return not;
  const b = x.entry;
  const p = pendingOf([b], w.periodTo)[0];
  return { ...itemFor(x), group: 'tally', category: 'pending', proposal: { action: 'pending', guid: x.guid }, confidence: p.likely ? 'high' : 'low', method: 'pending', reason: p.why, evidence: `${b.type} ${b.number}: ${p.why}` };
};

export const pending: Category = {
  key: 'pending', label: 'Not cleared yet', on: 'entry',
  possible: (x) => x.kind === 'entry',
  unlikely: () => '',
  strategies: [
    { key: 'cheque', label: 'A cheque the bank has not cleared', about: 'It carries a 6-digit cheque number: left pending for next month.', run: when((b) => cheque(b), 'no 6-digit cheque number on it') },
    { key: 'late', label: 'Near the end of the month', about: 'Within 7 days of the period\'s end: likely clears next month.', run: when((b, w) => late(b, w.periodTo), 'more than 7 days before the end of the period') },
    { key: 'check', label: 'Not on this statement: check it', about: 'Anything else the statement does not show: left pending, and worth a look.', run: when(() => true, '') },
  ],
};
