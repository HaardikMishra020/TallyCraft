// A statement line that several entries in Tally fit equally (same amount and direction, within NEAR days): the exact step would not pick
// one, so neither does this. The person chooses; the item stays unsure, with each entry as a choice.
import type { Item } from '../graph.ts';
import { itemFor, type Category, type Subject, type Work } from './kit.ts';

function equalFits(x: Subject, w: Work): Item | string | null {
  if (x.kind !== 'line') return null;
  const ties = w.tieRows.get(x.row);
  if (!ties) return 'no two entries in Tally fit it equally';
  return { ...itemFor(x), category: 'tie', method: 'exact', reason: `${ties.length} entries in Tally fit equally. Choose the one this is.`, evidence: `${ties.length} entries of the same amount within 3 days`,
    alternatives: ties.map((guid) => { const b = w.leftBook.find((y) => y.guid === guid)!; return { proposal: { action: 'clear', guid }, reason: `${b.type} ${b.number}, ${b.others[0] ?? ''}, ${b.date.slice(6)}-${b.date.slice(4, 6)}` }; }) };
}

export const tie: Category = {
  key: 'tie', label: 'Equal fits', on: 'line',
  possible: (x, w) => x.kind === 'line' && w.tieRows.has(x.row),
  unlikely: () => 'no two entries in Tally fit it equally',
  strategies: [{ key: 'equal', label: 'Several entries fit equally', run: equalFits,
    about: 'Several entries in Tally fit the line equally: the same amount and direction, within 3 days. None is picked: you choose.' }],
};
