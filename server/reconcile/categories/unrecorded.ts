// "Not in Tally": a statement line with a known party that no entry in Tally shows, proposed as a new voucher to that party (kit.ts).
// Settling the party's bills, in whole or in part, comes before this in precedence (bills.ts, part.ts): what is left is on account.
import type { Category } from './kit.ts';
import { itemFor } from './kit.ts';

export const unrecorded: Category = {
  key: 'unrecorded', label: 'Not in Tally', on: 'line',
  possible: (x) => x.kind === 'line' && x.party !== null,
  unlikely: () => 'who it is with is not known',
  strategies: [{
    key: 'on-account', label: 'On account to the party',
    about: 'The party is known and no bill settles it: a new receipt or payment on account.',
    said: (it) => (it.proposal?.action === 'post' ? `nothing to settle, so a new ${it.proposal.type.toLowerCase()} on account` : it.reason),
    run: (x) => {
      if (x.kind !== 'line' || !x.party) return 'who it is with is not known';
      const { s, ledger, how, confidence, who } = x.party;
      return { ...itemFor(x), group: 'suggested', method: how, confidence, category: 'unrecorded',
        proposal: { action: 'post', type: s.type, counterGuid: s.counterGuid, bills: [] }, reason: `Not in Tally. ${who}.`, evidence: `${ledger.name} (${how})` };
    },
  }],
};
