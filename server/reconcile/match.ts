// Bank reconciliation, the exact part: plain functions, no AI, no Tally. The statement's lines against the bank ledger's entries in Tally
// (docs/RECONCILE_PLAN.md, Part A). Everything here can be explained in one line and checked by the person.
import type { Line } from '../bank/lines.ts';
import type { Bill, Voucher } from '../tally/client.ts';

/** One entry of the bank ledger in Tally, as reconciliation sees it. */
export type Book = {
  guid: string; masterId: number; type: string; number: string; date: string;
  /** Always above zero; `direction` says which way the money went for the bank. */
  paise: number; direction: 'in' | 'out';
  /** The other ledgers of the entry, in the order Tally lists them. */
  others: string[]; narration: string;
  /** Cheque, UTR or other numbers on the entry: its reference and the bank details' instrument numbers. Digits only. */
  numbers: string[];
  /** The Bank Date it was reconciled on in Tally (R31), or blank. */
  bankDate: string;
};

export type Pair = { row: number; guid: string; why: string };
export type Exact = {
  matched: Pair[];
  /** Statement lines that more than one entry fits equally: never picked here. */
  ties: { row: number; guids: string[] }[];
  lines: Line[]; book: Book[];
};

/** How far apart the bank's date and the entry's date may be for an exact match: a cheque or transfer often clears a day or two later. */
export const NEAR = 3;
/** For a likely typo or a reference match, entries a little further apart are still looked at. */
export const WIDE = 10;

export const days = (a: string, b: string) =>
  Math.abs(Date.UTC(+a.slice(0, 4), +a.slice(4, 6) - 1, +a.slice(6)) - Date.UTC(+b.slice(0, 4), +b.slice(4, 6) - 1, +b.slice(6))) / 864e5;

/** Numbers that can identify a payment: runs of 4 to 22 digits (cheque numbers, UTRs, UPI references), leading zeros dropped. */
export function numbersIn(text: string): string[] {
  return [...new Set((text.match(/\d{4,22}/g) ?? []).map((n) => n.replace(/^0+/, '')).filter((n) => n.length >= 4))];
}

/** The bank ledger's entries: one per voucher that moves money in or out of it. Cancelled and optional ones are left out. */
export function bookOf(vouchers: Voucher[], bankName: string): Book[] {
  const out: Book[] = [];
  for (const v of vouchers) {
    if (v.cancelled || v.optional || !v.lines) continue;
    const mine = v.lines.filter((l) => l.ledger === bankName);
    if (!mine.length) continue;
    const net = mine.reduce((s, l) => s + l.paise, 0); // debit is negative: money into the bank
    if (!net) continue;
    out.push({
      guid: v.guid, masterId: v.masterId, type: v.type, number: v.number, date: v.date, paise: Math.abs(net), direction: net < 0 ? 'in' : 'out',
      others: [...new Set(v.lines.filter((l) => l.ledger !== bankName).map((l) => l.ledger))], narration: v.narration,
      numbers: [...new Set([...numbersIn(v.reference), ...mine.flatMap((l) => l.bank.flatMap((b) => numbersIn(b.reference)))])],
      bankDate: mine.flatMap((l) => l.bank.map((b) => b.bankDate)).find(Boolean) ?? '',
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.masterId - b.masterId);
}

const lineNumbers = (l: Line) => numbersIn(`${l.reference} ${l.narration}`);
const shares = (l: Line, b: Book) => b.numbers.length > 0 && lineNumbers(l).some((n) => b.numbers.includes(n));
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d: string) => `${d.slice(6)}-${d.slice(4, 6)}`;

/**
 * Pairs each statement line with the one entry in Tally it is: the same amount and direction, and the same cheque or reference number
 * (dates up to WIDE days apart), or dates up to NEAR days apart. A pair is made only when neither side has another equal choice; lines and
 * entries of the same amount on the same day are paired in order, which comes to the same. Anything else is left for the person.
 */
export function exactMatch(lines: Line[], book: Book[]): Exact {
  const matched: Pair[] = [];
  let left = [...lines], open = [...book];
  const take = (l: Line, b: Book, why: string) => {
    matched.push({ row: l.row, guid: b.guid, why });
    left = left.filter((x) => x !== l); open = open.filter((x) => x !== b);
  };
  const same = (l: Line, b: Book) => l.paise === b.paise && l.direction === b.direction;

  // 1. The same number on both sides.
  for (const l of [...left]) {
    const fits = open.filter((b) => same(l, b) && shares(l, b) && days(l.date, b.date) <= WIDE);
    if (fits.length !== 1) continue;
    const back = left.filter((x) => same(x, fits[0]) && shares(x, fits[0]) && days(x.date, fits[0].date) <= WIDE);
    if (back.length === 1) take(l, fits[0], `Same amount and number ${lineNumbers(l).find((n) => fits[0].numbers.includes(n))}`);
  }
  // 2. Amount and date, again and again: each pair made can leave another with only one choice.
  for (let changed = true; changed;) {
    changed = false;
    for (const l of [...left]) {
      if (!left.includes(l)) continue;
      const fits = open.filter((b) => same(l, b) && days(l.date, b.date) <= NEAR);
      if (!fits.length) continue;
      const back = (b: Book) => left.filter((x) => same(x, b) && days(x.date, b.date) <= NEAR);
      if (fits.length === 1 && back(fits[0]).length === 1) {
        take(l, fits[0], fits[0].date === l.date ? 'Same amount and date' : `Same amount, ${day(l.date)} in the bank and ${day(fits[0].date)} in Tally`);
        changed = true; continue;
      }
      // Several near, but only one on the very same day, and no other line of that amount that day: that one. The others may be duplicates.
      const sameDay = fits.filter((b) => b.date === l.date);
      if (sameDay.length === 1 && back(sameDay[0]).filter((x) => x.date === l.date).length === 1) {
        take(l, sameDay[0], 'Same amount and date');
        changed = true; continue;
      }
      // Several of the same amount on the same day, on both sides and only on that day: any pairing comes to the same.
      const twins = left.filter((x) => x.paise === l.paise && x.direction === l.direction && x.date === l.date);
      if (sameDay.length === fits.length && twins.length === sameDay.length && fits.every((b) => back(b).every((x) => x.date === l.date))) {
        sameDay.forEach((b, i) => take(twins[i], b, 'Same amount and date'));
        changed = true;
      }
    }
  }
  const ties = left.map((l) => ({ row: l.row, guids: open.filter((b) => same(l, b) && days(l.date, b.date) <= NEAR).map((b) => b.guid) })).filter((t) => t.guids.length > 1);
  return { matched, ties, lines: left, book: open };
}

/** Two digits swapped, or one digit different, between two amounts: the usual typing slips. */
export function slip(a: number, b: number): 'swapped' | 'digit' | null {
  const x = String(a), y = String(b);
  if (x === y || x.length !== y.length) return null;
  const at = [...x].map((c, i) => (c === y[i] ? -1 : i)).filter((i) => i >= 0);
  if (at.length === 1) return 'digit';
  if (at.length === 2 && at[1] === at[0] + 1 && x[at[0]] === y[at[1]] && x[at[1]] === y[at[0]]) return 'swapped';
  return null;
}

export type Typo = { row: number; guid: string; kind: 'swapped' | 'digit'; why: string };
/** For each line left, an entry in Tally on a near date whose amount differs by a typing slip. Only when it is the one such entry. */
export function typos(lines: Line[], book: Book[]): Typo[] {
  const out: Typo[] = [];
  for (const l of lines) {
    const fits = book.map((b) => ({ b, kind: b.direction === l.direction && days(l.date, b.date) <= WIDE ? slip(l.paise, b.paise) : null })).filter((x) => x.kind);
    if (fits.length !== 1) continue;
    const { b, kind } = fits[0];
    out.push({ row: l.row, guid: b.guid, kind: kind!, why: `${rupees(b.paise)} in Tally, ${rupees(l.paise)} in the bank: ${kind === 'swapped' ? 'two digits swapped' : 'one digit different'}` });
  }
  return out;
}

export type Duplicate = { guid: string; of: string; why: string };
/** Entries left in Tally that repeat one already matched: same other side, amount and direction, a few days apart. */
export function duplicates(left: Book[], matched: Book[]): Duplicate[] {
  const out: Duplicate[] = [];
  for (const b of left) {
    const twin = matched.find((m) => m.paise === b.paise && m.direction === b.direction && days(m.date, b.date) <= NEAR && m.others.join('|') === b.others.join('|'));
    if (twin) out.push({ guid: b.guid, of: twin.guid, why: `Same ${b.others[0] ?? 'ledger'}, amount and ${twin.date === b.date ? 'date' : 'dates close'} as ${twin.type} ${twin.number || ''} the bank shows`.replace('  ', ' ') });
  }
  return out;
}

/**
 * Entries in Tally the statement does not show. Near the end of the period, or carrying a cheque number, they are most likely
 * not yet cleared: they stay pending for next month. Earlier ones without a number need a look.
 */
export function pending(left: Book[], periodEnd: string): { guid: string; likely: boolean; why: string }[] {
  return left.map((b) => {
    const late = days(b.date, periodEnd) <= 7 && b.date <= periodEnd;
    const cheque = b.numbers.some((n) => n.length === 6);
    return { guid: b.guid, likely: late || cheque, why: cheque ? 'A cheque the bank has not cleared yet' : late ? 'Near the end of the month: likely clears next month' : 'Not on this statement. Check it.' };
  });
}

export type Combination = {
  bills: { name: string; paise: number }[];
  /** What was taken off the bills' total: TDS at this rate, or a round-off of up to ₹1. */
  tds: 0 | 1 | 2 | 10; less: number;
  why: string;
};
/** Bills of a party whose total, less nothing, a round-off or TDS of 1, 2 or 10 per cent, is the amount. Best fits first, at most 5. */
export function billCombinations(paise: number, bills: Bill[], most = 4): Combination[] {
  const open = bills.filter((b) => b.due > 0).slice(0, 12);
  const out: Combination[] = [];
  const pick = (from: number, chosen: Bill[]) => {
    if (chosen.length) {
      const total = chosen.reduce((s, b) => s + b.due, 0);
      for (const tds of [0, 1, 2, 10] as const) {
        const expected = Math.round(total * (100 - tds) / 100);
        const less = total - paise;
        // TDS makes the amount smaller than the bills, to within ₹1 of the rate; without TDS, exactly or up to ₹1 less.
        if (tds ? less > 0 && Math.abs(paise - expected) <= 100 : less >= 0 && less <= 100) {
          const named = chosen.map((b) => b.name).join(' + ');
          out.push({
            bills: chosen.map((b) => ({ name: b.name, paise: b.due })), tds: less === 0 ? 0 : tds, less,
            why: less === 0 ? `Bill${chosen.length > 1 ? 's' : ''} ${named}: ${rupees(total)} exactly`
              : tds ? `Bill${chosen.length > 1 ? 's' : ''} ${named}: ${rupees(total)} less ${tds}% (often TDS)` : `Bill${chosen.length > 1 ? 's' : ''} ${named}: ${rupees(total)} less ${rupees(less)} round-off`,
          });
          break;
        }
      }
    }
    if (chosen.length === most) return;
    for (let i = from; i < open.length; i++) pick(i + 1, [...chosen, open[i]]);
  };
  pick(0, []);
  return out.sort((a, b) => (a.less === 0 ? 0 : 1) - (b.less === 0 ? 0 : 1) || a.bills.length - b.bills.length || Math.abs(a.less) - Math.abs(b.less)).slice(0, 5);
}

/** A payment smaller than one open bill: part of it. Each such bill, smallest gap first. */
export function partOf(paise: number, bills: Bill[]): { name: string; due: number; why: string }[] {
  return bills.filter((b) => b.due > paise).sort((a, b) => a.due - b.due).slice(0, 3)
    .map((b) => ({ name: b.name, due: b.due, why: `Part of bill ${b.name} (${rupees(b.due)} due): ${rupees(b.due - paise)} would stay open` }));
}

/**
 * The BRS proof. Tally's bank balance at the end, plus what Tally shows that the bank has not (pending), equals the bank's closing balance,
 * less what the bank shows that Tally has not (still to be posted). All in paise, debit negative as in Tally; the bank's closing balance as on its statement.
 */
export function proof(o: { tallyClosing: number; bankClosing: number | null; pendingIn: number; pendingOut: number; unpostedIn: number; unpostedOut: number }) {
  // Tally's bank balance is a debit (negative) when money is in the bank; the statement's balance is positive then.
  const tally = -o.tallyClosing;
  const expected = tally - o.pendingIn + o.pendingOut + o.unpostedIn - o.unpostedOut;
  return { tally, expected, bank: o.bankClosing, difference: o.bankClosing == null ? null : o.bankClosing - expected };
}

type Moved = { paise: number; direction: 'in' | 'out' };
/**
 * The bank reconciliation statement for the period, from what is cleared: every line not cleared is not yet in Tally, every entry of the period
 * not cleared is not yet in the bank. An entry before the period counts only if it was carried as pending or a line here clears it; one after
 * the period is not in Tally's closing balance, so the line it clears counts as not yet in Tally.
 */
export function brsOf(o: {
  lines: (Moved & { row: number })[]; entries: (Moved & { guid: string; date: string })[]; cleared: { row: number; guid: string }[];
  period: { from: string; to: string }; carried: string[]; tallyClosing: number; bankClosing: number | null;
}) {
  const rowsCleared = new Map(o.cleared.map((c) => [c.row, c.guid]));
  const guidsCleared = new Set(o.cleared.map((c) => c.guid));
  const carried = new Set(o.carried);
  const by = new Map(o.entries.map((e) => [e.guid, e]));
  const pendingList = o.entries.filter((e) => !guidsCleared.has(e.guid) && e.date <= o.period.to && (e.date >= o.period.from || carried.has(e.guid)));
  const unpostedList = o.lines.filter((l) => { const g = rowsCleared.get(l.row); return !g || (by.get(g)?.date ?? '') > o.period.to; });
  const sum = (xs: Moved[], d: 'in' | 'out') => xs.filter((x) => x.direction === d).reduce((s, x) => s + x.paise, 0);
  return {
    ...proof({ tallyClosing: o.tallyClosing, bankClosing: o.bankClosing, pendingIn: sum(pendingList, 'in'), pendingOut: sum(pendingList, 'out'), unpostedIn: sum(unpostedList, 'in'), unpostedOut: sum(unpostedList, 'out') }),
    pendingIn: sum(pendingList, 'in'), pendingOut: sum(pendingList, 'out'), unpostedIn: sum(unpostedList, 'in'), unpostedOut: sum(unpostedList, 'out'),
    pending: pendingList.map((e) => e.guid), unposted: unpostedList.map((l) => l.row),
  };
}
