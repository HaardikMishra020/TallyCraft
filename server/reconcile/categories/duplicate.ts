// An entry in Tally the statement does not show that repeats one it does: same other ledgers, amount and direction, within NEAR days.
// Suggested for deletion, never more than medium.
//
// Why two strategies are still the old answer: duplicates() takes the first matched entry that fits, in the book's order, and its reason says
// "date" or "dates close" by that one alone. Each strategy asks duplicates() for that same first twin and keeps it only when it is its own
// kind, so a later twin on the very same day never takes over from an earlier one a day away. Between them they find exactly what
// duplicates() finds, with the same words.
import type { Item } from '../graph.ts';
import { duplicates, NEAR } from '../match.ts';
import { itemFor, type Category, type Subject, type Work } from './kit.ts';

const twinOf = (sameDay: boolean) => (x: Subject, w: Work): Item | string | null => {
  if (x.kind !== 'entry') return null;
  const dup = duplicates([x.entry], w.matchedBook)[0];
  if (!dup) return `no entry the statement shows has the same ledgers and amount within ${NEAR} days`;
  const twin = w.matchedBook.find((m) => m.guid === dup.of)!;
  if ((twin.date === x.entry.date) !== sameDay) return sameDay ? 'its twin is on another date' : 'its twin is on the same date';
  return { ...itemFor(x), group: 'suggested', category: 'duplicate', proposal: { action: 'remove', guid: x.guid }, confidence: 'medium', method: 'duplicate', reason: `${dup.why}. Likely entered twice.`, evidence: dup.why };
};

export const duplicate: Category = {
  key: 'duplicate', label: 'Entered twice', on: 'entry',
  possible: (x, w) => x.kind === 'entry' && w.matchedBook.some((m) => m.paise === x.entry.paise && m.direction === x.entry.direction),
  unlikely: () => 'no entry the statement shows has the same amount',
  strategies: [
    { key: 'sameDate', label: 'Same date', run: twinOf(true), said: (it) => it.evidence, about: 'An entry the statement already shows has the same ledgers, amount and date: likely entered twice.' },
    { key: 'closeDates', label: 'Dates close', run: twinOf(false), said: (it) => it.evidence, about: `The same, a few days apart (up to ${NEAR}).` },
  ],
};
