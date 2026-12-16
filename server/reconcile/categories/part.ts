// A line smaller than one open bill of its party: part of it (match.ts partOf), the bill with the smallest gap first. Tried only after no
// combination of bills adds up (bills.ts comes first in the order of precedence), as the app always did.
import { partOf } from '../match.ts';
import { billsNot, billsSaid, billWise, openBills, post } from './bills.ts';
import { itemFor, lower, rupees, type Category, type Subject, type Work } from './kit.ts';

const noneBigger = (x: Subject, w: Work) => (x.kind === 'line' && x.party ? `no open bill of ${x.party.ledger.name} is more than ${rupees(x.line.paise)}` : '');

export const part: Category = {
  key: 'part', label: 'Part payment', on: 'line',
  possible: (x, w) => { const b = billWise(x); return !!b && openBills(b.party, w).some((o) => o.due > b.paise); },
  unlikely: (x, w) => billsNot(x, w) || noneBigger(x, w),
  strategies: [{
    key: 'one-bill', label: 'Part of one open bill', said: billsSaid,
    about: 'The amount is less than one open bill of the party: part of that bill, the closest in amount first.',
    run: (x, w) => {
      const b = billWise(x);
      if (!b) return billsNot(x, w) || null;
      const p = b.party;
      const parts = partOf(b.paise, openBills(p, w));
      if (!parts.length) return noneBigger(x, w);
      return { ...itemFor(x), group: 'suggested', category: 'part', confidence: lower(p.confidence, 'medium'), method: `${p.how}+bills`, proposal: post(p, [{ name: parts[0].name, paise: b.paise }]),
        reason: `${p.who}. ${parts[0].why}.`, evidence: `${p.ledger.name} (${p.how}); ${parts[0].why}`,
        alternatives: [...parts.slice(1).map((q) => ({ proposal: post(p, [{ name: q.name, paise: b.paise }]), reason: q.why })), { proposal: post(p), reason: '' }] };
    },
  }],
};
