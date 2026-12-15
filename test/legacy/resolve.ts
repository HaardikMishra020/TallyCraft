// The settling of items as it was before the graph was split by category (server/reconcile/categories/), kept word for word as a test
// oracle: test/categories.test.ts checks that the new graph gives the same items for the same work. Do not change it to match new code.
import { meantOf } from '../../server/assistant/meaning.ts';
import type { Suggested } from '../../server/bank/suggest.ts';
import type { Confidence, Item, Proposal } from '../../server/reconcile/graph.ts';
import { billCombinations, duplicates, partOf, pending, typos } from '../../server/reconcile/match.ts';
import type { Work } from '../../server/reconcile/categories/kit.ts';

type S = { work: Work };
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const blank = (id: string, row: number | null, guid: string | null): Item => ({ id, row, guid, group: 'unsure', category: 'unknown', proposal: null, confidence: null, method: '', reason: '', evidence: '', alternatives: [] });

/** How sure a suggestion from the bank import's own suggest() is: the person's rule or their own sure decisions are high; names and keywords medium. */
function confidenceOf(s: Suggested): Confidence {
  if ((s.how === 'rule' || s.how === 'learned') && s.sureEnough) return 'high';
  if (s.how === 'shared' || s.how === 'ai') return 'low';
  return 'medium';
}
const lower = (a: Confidence, b: Confidence): Confidence => (a === 'low' || b === 'low' ? 'low' : a === 'medium' || b === 'medium' ? 'medium' : 'high');

/** One statement line no entry in Tally matched exactly. Code only. */
export function resolveLine(row: number, w: S['work']): Item {
  const line = w.leftLines.find((l) => l.row === row)!;
  const it = blank(`row:${row}`, row, null);
  const ties = w.tieRows.get(row);
  if (ties) {
    return { ...it, category: 'tie', method: 'exact', reason: `${ties.length} entries in Tally fit equally. Choose the one this is.`, evidence: `${ties.length} entries of the same amount within 3 days`,
      alternatives: ties.map((guid) => { const b = w.leftBook.find((x) => x.guid === guid)!; return { proposal: { action: 'clear', guid }, reason: `${b.type} ${b.number}, ${b.others[0] ?? ''}, ${b.date.slice(6)}-${b.date.slice(4, 6)}` }; }) };
  }
  const slip = typos([line], w.leftBook)[0];
  if (slip) {
    const b = w.leftBook.find((x) => x.guid === slip.guid)!;
    return { ...it, group: 'suggested', category: 'typo', proposal: { action: 'correct', guid: slip.guid, paise: line.paise }, confidence: 'medium', method: 'typo',
      reason: `${slip.why}. Correct ${b.type} ${b.number} to the bank's amount.`, evidence: `${b.type} ${b.number}: ${rupees(b.paise)} in Tally, ${slip.kind === 'swapped' ? 'two digits swapped' : 'one digit different'}` };
  }
  const found = w.suggested.find((x) => x.row === row);
  if (!found || found.state === 'date') return { ...it, category: 'date', reason: found?.note || 'Tally will not take this date.', evidence: 'Date not allowed' };
  let s = found;
  let how: string = s.how;
  if (!s.counterGuid) {
    // Last, by meaning: never more than low, so never ticked, and the person checks it.
    const type = line.direction === 'in' ? 'Receipt' : 'Payment';
    const m = meantOf(w.meant?.get(row), w.ledgers.filter((l) => l.kind === 'other' && l.group !== 'Primary'));
    if (m?.pick) { s = { ...s, type, counterGuid: m.pick.guid, note: `Closest by meaning to what the narration says: ${m.pick.name}. Check it.` }; how = 'meaning'; }
    else if (m) {
      return { ...it, method: 'meaning', reason: `Nothing in Tally or in what you taught the app says who this is. Close by meaning: ${m.choices.map((l) => l.name).join(', ')}. Choose one.`,
        evidence: `close by meaning: ${m.choices.map((l) => l.name).join(', ')}`, alternatives: m.choices.map((l) => ({ proposal: { action: 'post', type, counterGuid: l.guid, bills: [] }, reason: 'Close by meaning' })) };
    }
  }
  if (!s.counterGuid) return { ...it, reason: s.note || 'Nothing in Tally or in what you taught the app says who this is. Choose the ledger.', evidence: s.note ? s.how : 'nothing found' };
  const ledger = w.ledgers.find((l) => l.guid === s.counterGuid)!;
  let conf: Confidence = how === 'meaning' ? 'low' : confidenceOf(s);
  const post = (bills: { name: string; paise: number }[] = []): Proposal => ({ action: 'post', type: s.type, counterGuid: s.counterGuid, bills });
  const base = { ...it, group: 'suggested' as const, method: how, confidence: conf };
  const said = s.note || `${ledger.name}, from its name in the narration.`;
  /** The ledger's name once: the note often starts with it already. */
  const who = said.includes(ledger.name) ? said.replace(/\.$/, '') : `${ledger.name}: ${said.replace(/\.$/, '')}`;
  if (ledger.billWise && s.type !== 'Contra') {
    const bills = (s.type === 'Receipt' ? w.receivable : w.payable).filter((b) => b.party === ledger.name);
    const combos = billCombinations(line.paise, bills);
    if (combos.length) {
      conf = lower(conf, combos.length === 1 && combos[0].less === 0 ? 'high' : 'medium');
      const [best, ...rest] = combos;
      const settle = (c: typeof best) => c.bills.map((b, i) => ({ name: b.name, paise: i === c.bills.length - 1 ? b.paise - Math.max(0, c.less) : b.paise }));
      return { ...base, category: best.bills.length > 1 ? 'lump' : 'unrecorded', confidence: conf, method: `${how}+bills`, proposal: post(settle(best)),
        reason: `${who}. ${best.why}.${rest.length ? ` ${rest.length} other way${rest.length === 1 ? '' : 's'} to settle it below.` : ''}`,
        evidence: `${ledger.name} (${how}); ${best.why}`, alternatives: [...rest.map((c) => ({ proposal: post(settle(c)), reason: c.why })), { proposal: post(), reason: '' }] };
    }
    const parts = partOf(line.paise, bills);
    if (parts.length) {
      return { ...base, category: 'part', confidence: lower(conf, 'medium'), method: `${how}+bills`, proposal: post([{ name: parts[0].name, paise: line.paise }]),
        reason: `${who}. ${parts[0].why}.`, evidence: `${ledger.name} (${how}); ${parts[0].why}`,
        alternatives: [...parts.slice(1).map((p) => ({ proposal: post([{ name: p.name, paise: line.paise }]), reason: p.why })), { proposal: post(), reason: '' }] };
    }
  }
  return { ...base, category: 'unrecorded', proposal: post(), reason: `Not in Tally. ${who}.`, evidence: `${ledger.name} (${how})` };
}

/** One entry in Tally the statement does not show: a duplicate of one it does, or pending. */
export function resolveEntry(guid: string, w: S['work']): Item {
  const it = blank(`tally:${guid}`, null, guid);
  const b = w.leftBook.find((x) => x.guid === guid)!;
  const dup = duplicates([b], w.matchedBook)[0];
  if (dup) return { ...it, group: 'suggested', category: 'duplicate', proposal: { action: 'remove', guid }, confidence: 'medium', method: 'duplicate', reason: `${dup.why}. Likely entered twice.`, evidence: dup.why };
  const p = pending([b], w.periodTo)[0];
  return { ...it, group: 'tally', category: 'pending', proposal: { action: 'pending', guid }, confidence: p.likely ? 'high' : 'low', method: 'pending', reason: p.why, evidence: `${b.type} ${b.number}: ${p.why}` };
}

