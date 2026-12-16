// A statement line that an entry in Tally matches but for a typing slip in the amount: two digits swapped, or one digit different, on a date
// up to WIDE days away. Suggested as a correction of that entry to the bank's amount, never more than medium.
//
// Why two strategies are still the old answer: typos() only answers when exactly one entry fits, counting both kinds of slip together, so a
// line with one swapped fit and one different-digit fit gets nothing. Each strategy therefore asks typos() for that single fit over both
// kinds, and only keeps it when it is its own kind. The two can never both find something, and between them they find exactly what
// typos() finds, so the item is the same as before whichever runs first.
import type { Item } from '../graph.ts';
import { days, slip as slipBetween, typos, WIDE } from '../match.ts';
import { itemFor, rupees, type Category, type Subject, type Work } from './kit.ts';

const KIND = { swapped: 'two neighbouring digits swapped', digit: 'one digit different' };

const slipOf = (kind: 'swapped' | 'digit') => (x: Subject, w: Work): Item | string | null => {
  if (x.kind !== 'line') return null;
  const slip = typos([x.line], w.leftBook)[0];
  if (!slip) {
    const near = w.leftBook.filter((b) => b.direction === x.line.direction && days(x.line.date, b.date) <= WIDE && slipBetween(x.line.paise, b.paise)).length;
    return near > 1 ? `${near} entries are a typing slip away, so none is picked` : `no entry within ${WIDE} days has ${KIND[kind]}`;
  }
  if (slip.kind !== kind) return `the one near miss has ${KIND[slip.kind]}`;
  const b = w.leftBook.find((y) => y.guid === slip.guid)!;
  return { ...itemFor(x), group: 'suggested', category: 'typo', proposal: { action: 'correct', guid: slip.guid, paise: x.line.paise }, confidence: 'medium', method: 'typo',
    reason: `${slip.why}. Correct ${b.type} ${b.number} to the bank's amount.`, evidence: `${b.type} ${b.number}: ${rupees(b.paise)} in Tally, ${slip.kind === 'swapped' ? 'two digits swapped' : 'one digit different'}` };
};

export const typo: Category = {
  key: 'typo', label: 'Typing slip', on: 'line',
  // A slip keeps the number of digits, so with no entry of that length, direction and near date there is nothing to look for.
  possible: (x, w) => x.kind === 'line'
    && w.leftBook.some((b) => b.direction === x.line.direction && days(x.line.date, b.date) <= WIDE && String(b.paise).length === String(x.line.paise).length),
  unlikely: () => `no entry within ${WIDE} days has an amount of the same number of digits`,
  strategies: [
    { key: 'swapped', label: 'Two digits swapped', run: slipOf('swapped'), about: `The one entry within ${WIDE} days whose amount has two neighbouring digits swapped: corrected to the bank's amount.` },
    { key: 'digit', label: 'One digit different', run: slipOf('digit'), about: `The one entry within ${WIDE} days whose amount differs in one digit: corrected to the bank's amount.` },
  ],
};
