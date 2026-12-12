// What the bank import has learned, worked out from the person's own decisions every time it is needed, so it can always be explained
// and rebuilt. A decision is a line the person posted: its payee words, money in or out, and the ledger they chose. Nothing here posts.
import type { BankType } from '../bank/suggest.ts';

export type Source = 'posted' | 'history' | 'undo';
export type Decision = {
  id: number; at: number; source: Source;
  /** For an undo: the decision it cancels. */
  undoes: number | null;
  key: string; direction: 'in' | 'out'; type: BankType; ledgerGuid: string; ledgerName: string;
  /** What the app had suggested, and how. Empty when it suggested nothing. */
  suggestedGuid: string; suggestedHow: string;
  paise: number; day: number;
};
/** One ledger the person has chosen for some payee words. */
export type Match = {
  ledgerGuid: string; ledgerName: string; type: BankType;
  /** How many times it was chosen, not weighted. */
  times: number;
  /** 0 to 1: how sure the app is that this is the ledger next time. */
  sure: number;
  /** How many of the latest decisions for these words, in a row, chose it. */
  streak: number;
  last: number;
};

export const LEARN = {
  /** A decision counts half after this many days. */
  halfLifeDays: 180,
  /** Each newer decision for the same words makes the older ones count this much less, so a change of mind wins quickly. */
  recency: 0.85,
  /** Read from Tally's past vouchers rather than decided here. */
  history: 0.5,
  /** Suggested (not ticked) from this sureness, if no other ledger is close. */
  suggest: 0.6,
  /** Ticked from this sureness, with this many choices of it in a row. */
  tick: 0.7, streak: 3,
  /** How far ahead of the next ledger the best one must be. */
  lead: 0.15,
};

export const learnedKey = (direction: 'in' | 'out', key: string) => `${direction}|${key}`;

/**
 * The ledgers chosen for each payee words and direction, surest first.
 *
 * Every decision has a weight: it halves every `halfLifeDays`, and shrinks with each newer decision for the same words. A choice of ledger L
 * counts for L. It counts against every other ledger chosen for the same words, and against the ledger the app had suggested if the person
 * corrected it. Then `sure = (for + 1) / (for + against + 2)`: a first choice gives 0.67, a correction pulls the old ledger down at once.
 */
export function learned(decisions: Decision[], now: number): Map<string, Match[]> {
  const undone = new Set(decisions.filter((d) => d.source === 'undo' && d.undoes != null).map((d) => d.undoes));
  const groups = new Map<string, Decision[]>();
  for (const d of decisions) {
    if (d.source === 'undo' || undone.has(d.id) || !d.key) continue;
    const k = learnedKey(d.direction, d.key);
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  const out = new Map<string, Match[]>();
  for (const [k, list] of groups) {
    list.sort((a, b) => a.at - b.at || a.id - b.id);
    const pro = new Map<string, number>(), con = new Map<string, number>();
    const add = (m: Map<string, number>, g: string, w: number) => m.set(g, (m.get(g) ?? 0) + w);
    list.forEach((d, i) => {
      const age = Math.max(0, now - d.at) / 864e5;
      const w = 0.5 ** (age / LEARN.halfLifeDays) * LEARN.recency ** (list.length - 1 - i) * (d.source === 'history' ? LEARN.history : 1);
      add(pro, d.ledgerGuid, w);
      if (d.suggestedGuid && d.suggestedGuid !== d.ledgerGuid) add(con, d.suggestedGuid, w);
    });
    const total = [...pro.values()].reduce((a, b) => a + b, 0);
    const matches = [...pro.keys()].map((g): Match => {
      const mine = list.filter((d) => d.ledgerGuid === g);
      const latest = mine[mine.length - 1];
      let streak = 0;
      for (let i = list.length - 1; i >= 0 && list[i].ledgerGuid === g; i--) streak++;
      const p = pro.get(g)!, against = total - p + (con.get(g) ?? 0);
      return { ledgerGuid: g, ledgerName: latest.ledgerName, type: latest.type, times: mine.length, sure: (p + 1) / (p + against + 2), streak, last: latest.at };
    });
    out.set(k, matches.sort((a, b) => b.sure - a.sure));
  }
  return out;
}
