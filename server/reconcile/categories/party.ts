// Who a statement line is with, before any category is tried (kit.ts, Party). A small LangGraph subgraph of party strategies, most certain
// first, that stops at the first one that finds a party: what the bank import already found (the person's rule, their decisions, the ledger's
// name in the narration, ...), then the closest ledger by meaning, which is never more than low. When nobody is found it says what to show
// instead, if no category finds anything either. Plain code only, and nothing read from Tally afresh.
import { meantOf } from '../../assistant/meaning.ts';
import type { Line } from '../../bank/lines.ts';
import type { Suggested } from '../../bank/suggest.ts';
import type { Confidence, Item } from '../graph.ts';
import { blank, chain, confidenceOf, type Party, type Step, type Work } from './kit.ts';

/** What a party strategy found: a party, or the item to fall back to (a few ledgers to choose from, or nobody), or nothing: the next is tried. */
type Found = { party: Party } | { fallback: Item } | null;
/** A strategy finds a party, or something to show instead, or says why not (a sentence, for "How it decided"). */
type PartyStrategy = { key: string; label: string; run: (line: Line, s: Suggested, w: Work) => Found | string };

const itemOf = (line: Line) => blank(`row:${line.row}`, line.row, null);

/** Nobody found: the bank import's note if it has one, else ask for the ledger. */
const nobody = (line: Line, s: Suggested): Item =>
  ({ ...itemOf(line), reason: s.note || 'Nothing in Tally or in what you taught the app says who this is. Choose the ledger.', evidence: s.note ? s.how : 'nothing found' });

/**
 * The party once the ledger is known. `who` is the ledger's name with what said so, for the reason shown: the note often starts with the
 * name already. A ledger that is not in the list (it cannot happen from the bank import, but nothing here may crash) means nobody found.
 */
function partyFor(line: Line, s: Suggested, w: Work, how: string, confidence: Confidence, strategy: string): Found {
  const ledger = w.ledgers.find((l) => l.guid === s.counterGuid);
  if (!ledger) return { fallback: nobody(line, s) };
  const said = s.note || `${ledger.name}, from its name in the narration.`;
  const who = said.includes(ledger.name) ? said.replace(/\.$/, '') : `${ledger.name}: ${said.replace(/\.$/, '')}`;
  return { party: { s, ledger, how, confidence, who, strategy } };
}

const STRATEGIES: PartyStrategy[] = [
  {
    // The bank import's own suggest(): its `how` is the method recorded in the trail, and says how sure it is.
    key: 'suggested', label: 'What the bank import found',
    run: (line, s, w) => (s.counterGuid ? partyFor(line, s, w, s.how, confidenceOf(s), 'What the bank import found') : 'no rule of yours, past decision or ledger name in the narration says who'),
  },
  {
    // Last, by meaning: never more than low, so never ticked, and the person checks it. Not clearly one: a few to choose from.
    key: 'meaning', label: 'Closest by meaning',
    run: (line, s, w) => {
      const type = line.direction === 'in' ? 'Receipt' : 'Payment';
      const m = meantOf(w.meant?.get(line.row), w.ledgers.filter((l) => l.kind === 'other' && l.group !== 'Primary'));
      if (m?.pick) {
        const meant: Suggested = { ...s, type, counterGuid: m.pick.guid, note: `Closest by meaning to what the narration says: ${m.pick.name}. Check it.` };
        return partyFor(line, meant, w, 'meaning', 'low', 'Closest by meaning');
      }
      if (!m) return w.meant ? 'no ledger is close enough by meaning' : 'finding by meaning is off on this server';
      const names = m.choices.map((l) => l.name).join(', ');
      return { fallback: { ...itemOf(line), method: 'meaning', reason: `Nothing in Tally or in what you taught the app says who this is. Close by meaning: ${names}. Choose one.`,
        evidence: `close by meaning: ${names}`, alternatives: m.choices.map((l) => ({ proposal: { action: 'post' as const, type, counterGuid: l.guid, bills: [] }, reason: 'Close by meaning' })) } };
    },
  },
];

/** The party strategies as a chain (kit.ts): it ends at the first that found a party, or something to show instead. */
const parties = chain<{ line: Line; s: Suggested; w: Work }, NonNullable<Found>>('party', STRATEGIES.map((p) => ({ key: p.key, label: p.label, run: (u) => p.run(u.line, u.s, u.w),
  said: (f) => ('party' in f ? f.party.who : f.fallback.reason) })));

/** The party strategies as LangGraph describes them, for drawing (server/playground/graphs.ts). */
export const partyShape = () => parties.graph();

/**
 * The party of a line: `party` when one is found; otherwise `fallback`, the item to show if no category finds anything either (the date is
 * not allowed, nobody found, or a few ledgers close by meaning to choose from). `tried`: the party strategies run, in order.
 */
export async function partyOf(line: Line, w: Work): Promise<{ party: Party | null; fallback: Item | null; tried: string[]; steps: Step[] }> {
  const s = w.suggested.find((x) => x.row === line.row);
  if (!s || s.state === 'date') {
    const reason = s?.note || 'Tally will not take this date.';
    return { party: null, fallback: { ...itemOf(line), category: 'date', reason, evidence: 'Date not allowed' }, tried: [],
      steps: [{ stage: 'Who it is with', ok: false, text: `Not looked for: ${reason.replace(/\.$/, '')}` }] };
  }
  const r = await parties.invoke({ line, s, w });
  const party = r.found && 'party' in r.found ? r.found.party : null;
  // A link that found only something to show instead (a few ledgers to choose from, or nobody) did not find who it is with.
  const steps = r.steps.map((t): Step => ({ stage: 'Who it is with', ok: t.ok && t.label === party?.strategy ? true : t.ok ? null : false, text: `${t.label}: ${t.text.replace(/\.$/, '')}` }));
  return { party, fallback: party ? null : r.found && 'fallback' in r.found ? r.found.fallback : nobody(line, s), tried: r.tried, steps };
}
