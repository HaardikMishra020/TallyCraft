// A line that settles open bills of its party: one bill or several (a lump sum), exactly, less TDS or less a round-off (match.ts
// billCombinations). Every strategy gives the same item from the same combinations, best first with the others as alternatives and
// "on account" last; they differ only in what kind of fit the best one is, so the step shown names how the bills add up.
import type { Bill } from '../../tally/client.ts';
import type { Item, Proposal } from '../graph.ts';
import { billCombinations, type Combination } from '../match.ts';
import { itemFor, lower, type Category, type Party, type Strategy, type Subject, type Work } from './kit.ts';

/** A line's party when bills could settle it: a bill-wise ledger, and not a contra. */
export function billWise(x: Subject): { party: Party; paise: number } | null {
  if (x.kind !== 'line' || !x.party) return null;
  return x.party.ledger.billWise && x.party.s.type !== 'Contra' ? { party: x.party, paise: x.line.paise } : null;
}
/** The party's open bills in the line's direction: owed to us for a receipt, owed by us for a payment. */
export const openBills = (p: Party, w: Work): Bill[] => (p.s.type === 'Receipt' ? w.receivable : w.payable).filter((b) => b.party === p.ledger.name);
/** The voucher for the line, against the party, settling these bills (none: on account). */
export const post = (p: Party, bills: { name: string; paise: number }[] = []): Proposal => ({ action: 'post', type: p.s.type, counterGuid: p.s.counterGuid, bills });

/** The item for a line whose bills add up: the same for every strategy, so the answer never depends on which one found it. */
function settled(x: Subject, p: Party, combos: Combination[]): Item {
  const conf = lower(p.confidence, combos.length === 1 && combos[0].less === 0 ? 'high' : 'medium');
  const [best, ...rest] = combos;
  // What is taken off (TDS or a round-off) comes off the last bill.
  const settle = (c: Combination) => c.bills.map((b, i) => ({ name: b.name, paise: i === c.bills.length - 1 ? b.paise - Math.max(0, c.less) : b.paise }));
  return { ...itemFor(x), group: 'suggested', category: best.bills.length > 1 ? 'lump' : 'unrecorded', confidence: conf, method: `${p.how}+bills`, proposal: post(p, settle(best)),
    reason: `${p.who}. ${best.why}.${rest.length ? ` ${rest.length} other way${rest.length === 1 ? '' : 's'} to settle it below.` : ''}`,
    evidence: `${p.ledger.name} (${p.how}); ${best.why}`, alternatives: [...rest.map((c) => ({ proposal: post(p, settle(c)), reason: c.why })), { proposal: post(p), reason: '' }] };
}

/**
 * A strategy that answers when the best combination is of its kind. The kinds never overlap (a combination is exact, or less a round-off of
 * up to ₹1, or less TDS of more than ₹1: billCombinations tries the round-off first), so exactly one strategy answers whenever any combination
 * exists, and its item is the one the app always gave.
 */
const when = (key: string, label: string, fits: (best: Combination) => boolean): Strategy => ({
  key, label,
  run: (x, w) => {
    const b = billWise(x);
    if (!b) return null;
    const combos = billCombinations(b.paise, openBills(b.party, w));
    return combos.length && fits(combos[0]) ? settled(x, b.party, combos) : null;
  },
});

export const bills: Category = {
  key: 'bills', label: 'Settles bills', on: 'line',
  possible: (x, w) => { const b = billWise(x); return !!b && openBills(b.party, w).some((o) => o.due > 0); },
  strategies: [
    when('exact', 'Bills add up exactly', (c) => c.less === 0),
    when('tds', 'Bills add up after TDS', (c) => c.less !== 0 && c.tds !== 0),
    when('roundoff', 'Bills add up after a round-off', (c) => c.less !== 0 && c.tds === 0),
  ],
};
