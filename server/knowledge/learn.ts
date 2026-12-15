// What the bank import has learned, worked out from the person's own decisions every time it is needed, so it can always be explained
// and rebuilt. A decision is a line the person posted: its payee words, money in or out, and the ledger they chose. Nothing here posts.
import { tooBroad } from '../bank/payee.ts';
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
  /** What kind of ledger it went to, by Tally's own group (`kindOf` in shared.ts): what may be shared once 3 people agree. '' when not known. */
  kind?: string;
  /** The entry's date in Tally, YYYYMMDD. */
  entryDate: string;
  /** The app would have ticked the line: sure enough by its own decisions or a rule. */
  sureEnough: boolean;
};
/** One ledger the person has chosen for some payee words. */
export type Match = {
  ledgerGuid: string; ledgerName: string; type: BankType;
  /** How many times it was chosen, not weighted; and how many of those were past entries read from Tally. */
  times: number; tally: number;
  /** 0 to 1: how sure the app is that this is the ledger next time. */
  sure: number;
  /** How many of the latest decisions for these words, in a row, chose it. */
  streak: number;
  last: number;
  /** The amounts and days of the month of the latest choices of it, newest last. */
  amounts: number[]; days: number[];
};

export const LEARN = {
  /** A decision counts half after this many days. */
  halfLifeDays: 180,
  /** Each newer decision for the same words makes the older ones count this much less, so a change of mind wins quickly. */
  recency: 0.85,
  /** Read from Tally's past vouchers rather than decided here. */
  history: 0.5,
  /** With more than one ledger chosen for the same words, the best is suggested (not ticked) from this sureness, if no other is close.
   * With only one ever chosen, it is always suggested. */
  suggest: 0.6,
  /** Ticked from this sureness, with this many choices of it in a row. */
  tick: 0.7, streak: 3,
  /** How far ahead of the next ledger the best one must be. */
  lead: 0.15,
  /** The app's own record: how many of its latest sure lines of one kind are looked at, and when that record is too poor to tick. */
  window: 20, poorAfter: 5, poorRate: 0.1,
};

/** The decisions that still count: those not undone. An undo that is itself undone does not count either. */
export function effective(decisions: Decision[]): { kept: Decision[]; undone: Set<number> } {
  const undone = new Set<number>();
  for (const u of decisions.filter((d) => d.source === 'undo' && d.undoes != null).sort((a, b) => b.id - a.id)) {
    if (!undone.has(u.id)) undone.add(u.undoes!);
  }
  return { kept: decisions.filter((d) => d.source !== 'undo' && !undone.has(d.id)), undone };
}

export const learnedKey = (direction: 'in' | 'out', key: string) => `${direction}|${key}`;

/**
 * The ledgers chosen for each payee words and direction, surest first.
 *
 * Every decision has a weight: it halves every `halfLifeDays`, and shrinks with each newer decision for the same words. A choice of ledger L
 * counts for L. It counts against every other ledger chosen for the same words, and against the ledger the app had suggested if the person
 * corrected it. Then `sure = (for + 1) / (for + against + 2)`: a first choice gives 0.67, a correction pulls the old ledger down at once.
 */
export function learned(decisions: Decision[], now: number): Map<string, Match[]> {
  const groups = new Map<string, Decision[]>();
  for (const d of effective(decisions).kept) {
    if (!d.key || tooBroad(d.key)) continue; // learned before business words alone were left out ("TRADERS")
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
      const recent = mine.slice(-12);
      return { ledgerGuid: g, ledgerName: latest.ledgerName, type: latest.type, times: mine.length, tally: mine.filter((d) => d.source === 'history').length, sure: (p + 1) / (p + against + 2), streak, last: latest.at,
        amounts: recent.map((d) => d.paise), days: recent.map((d) => d.day) };
    });
    out.set(k, matches.sort((a, b) => b.sure - a.sure));
  }
  return out;
}

export type Ways = 'rule' | 'learned';
/** How the app's sure lines of each kind fared: of the latest it was sure of, how many the person then changed. */
export type TrackRecord = { checked: number; changed: number; level: 'poor' | 'normal' | 'good' };
export type Trust = Record<Ways, TrackRecord>;

/**
 * The app judging itself. A posted line the app was sure of counts as kept if the person posted the ledger it suggested, and as changed if not.
 * Ticked or not makes no difference, so the record keeps growing while ticking is held back. With more than 1 in 10 of the latest changed,
 * that kind of line is no longer ticked. Learned lines that were never changed in the last 20 tick after 2 choices in a row instead of 3.
 */
export function trustOf(decisions: Decision[]): Trust {
  const kept = effective(decisions).kept.filter((d) => d.source === 'posted' && d.sureEnough).sort((a, b) => a.at - b.at || a.id - b.id);
  const one = (how: Ways): TrackRecord => {
    const last = kept.filter((d) => d.suggestedHow === how).slice(-LEARN.window);
    const changed = last.filter((d) => d.suggestedGuid !== d.ledgerGuid).length;
    const level = last.length >= LEARN.poorAfter && changed / last.length > LEARN.poorRate ? 'poor'
      : how === 'learned' && last.length >= LEARN.window && changed === 0 ? 'good' : 'normal';
    return { checked: last.length, changed, level };
  };
  return { rule: one('rule'), learned: one('learned') };
}

const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

/**
 * How the amount and day of a line fit what was posted to this ledger before. They only nudge how sure the app is, never enough alone
 * to tick a line: ticking still needs the same choice several times in a row.
 */
export function fit(m: Match, paise: number, day: number): { delta: number; why: string } {
  let delta = 0;
  const why: string[] = [];
  if (m.amounts.length >= 2) {
    const usual = median(m.amounts);
    const r = paise / usual;
    if (Math.abs(r - 1) <= 0.1) { delta += 0.05; why.push(`The amount is about the usual ${rupees(usual)}.`); }
    else if (m.amounts.length >= 3 && (r > 3 || r < 1 / 3)) { delta -= 0.1; why.push(`The amount is far from the usual ${rupees(usual)}.`); }
  }
  if (m.days.length >= 3) {
    const count = new Map<number, number>();
    for (const d of m.days) count.set(d, (count.get(d) ?? 0) + 1);
    const [usual, times] = [...count].sort((a, b) => b[1] - a[1])[0];
    const apart = Math.min(Math.abs(day - usual), 31 - Math.abs(day - usual));
    if (times / m.days.length >= 0.6 && apart <= 2) { delta += 0.03; why.push('It is on the usual day of the month.'); }
  }
  return { delta, why: why.join(' ') };
}

/** Whether the best match is clear enough to suggest: the only ledger ever chosen, or well ahead of the others. */
export const clear = (known: Match[]) => known.length === 1 || (known[0].sure >= LEARN.suggest && known[0].sure - known[1].sure >= LEARN.lead);
