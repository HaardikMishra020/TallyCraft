// One ledger's account over a period, added up here from its vouchers.
// Asking Tally for ledger balances in a period made it hang (R23), so only voucher lists are used.
import type { Company, Ledger, Setup, Voucher } from './tally/client.ts';

/** Types that Tally keeps out of the accounts, although they can have ledger lines. */
const OUTSIDE = ['Memorandum', 'Reversing Journal', 'Sales Order', 'Purchase Order', 'Delivery Note', 'Receipt Note', 'Rejections In', 'Rejections Out',
  'Job Work In Order', 'Job Work Out Order', 'Material In', 'Material Out', 'Physical Stock', 'Attendance'];

/** Debit is negative in every amount except `debit` and `credit`. */
export type Row = { voucher: Voucher; other: string; debit: number; credit: number; balance: number };
export type Statement = {
  ledger: Ledger; from: string; to: string; opening: number; debit: number; credit: number; closing: number; rows: Row[];
  /** Income and expenses start again at zero each year. */
  since: string;
  /** Whether everything added up here comes to the balance Tally shows for this ledger. Null when that cannot be compared. */
  agrees: boolean | null;
};

/** 1 April on or before this day. */
const yearStart = (day: string) => `${day.slice(4) >= '0401' ? day.slice(0, 4) : Number(day.slice(0, 4)) - 1}0401`;

/** `vouchers` must hold everything from the start of the books up to `to` and to today. Null when an amount could not be read. */
export function statementOf(f: { company: Company; ledger: Ledger; revenue: boolean; setup: Setup; vouchers: Voucher[]; from: string; to: string; today: string }): Statement | null {
  const { ledger, from, to, today } = f;
  if (ledger.opening === null) return null;
  const base = new Map(f.setup.types.map((t) => [t.name, t.base]));
  const counted = f.vouchers.filter((v) => !v.cancelled && !v.optional && !(v.postDated && v.date > today) && !OUTSIDE.includes(base.get(v.type) ?? ''));
  if (counted.some((v) => !v.lines)) return null;
  const all = counted.filter((v) => v.lines!.some((l) => l.ledger === ledger.name)).sort((a, b) => a.date.localeCompare(b.date) || a.masterId - b.masterId);
  const net = (v: Voucher) => v.lines!.reduce((s, l) => s + (l.ledger === ledger.name ? l.paise : 0), 0);
  const start = f.revenue && yearStart(from) > f.company.booksFrom ? yearStart(from) : f.company.booksFrom;
  const opening = ledger.opening + all.filter((v) => v.date >= start && v.date < from).reduce((s, v) => s + net(v), 0);
  let balance = opening;
  const rows = all.filter((v) => v.date >= from && v.date <= to).map((voucher): Row => {
    const own = voucher.lines!.filter((l) => l.ledger === ledger.name);
    const others = [...new Set(voucher.lines!.filter((l) => l.ledger !== ledger.name).map((l) => l.ledger))];
    balance += net(voucher);
    return {
      voucher, other: others.length > 1 ? `${others[0]} and ${others.length - 1} more` : others[0] ?? ledger.name, balance,
      debit: own.reduce((s, l) => s + Math.max(0, -l.paise), 0), credit: own.reduce((s, l) => s + Math.max(0, l.paise), 0),
    };
  });
  const sum = (k: 'debit' | 'credit') => rows.reduce((s, r) => s + r[k], 0);
  const whole = ledger.opening + all.reduce((s, v) => s + net(v), 0);
  const oneYear = !f.revenue || yearStart(today) <= f.company.booksFrom;
  return { ledger, from, to, opening, debit: sum('debit'), credit: sum('credit'), closing: balance, rows, since: f.revenue ? start : '', agrees: ledger.balance === null || !oneYear ? null : whole === ledger.balance };
}
