// Made-up reconciliation cases from a seeded generator: a statement, Tally's entries, open bills, the bank import's suggestions and meaning
// scores. Used by test/categories.test.ts (the graph by category against the old code) and test/playground-run.test.ts (the Playground's
// built-in template against the graph by category). The same seed always gives the same case.
import type { How, Suggested } from '../server/bank/suggest.ts';
import type { Line } from '../server/bank/lines.ts';
import type { Closeness } from '../server/knowledge/db.ts';
import type { Loaded } from '../server/reconcile/graph.ts';
import { slip, type Book } from '../server/reconcile/match.ts';
import type { Bill, Ledger } from '../server/tally/client.ts';

// ---------------------------------------------------------------------------------------------------------------------------------------
// A small seeded generator (mulberry32): the same seed always gives the same statement, books, bills, suggestions and meaning scores.

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const chance = (p: number) => next() < p;
  const weighted = <T extends string>(w: Record<T, number>): T => {
    const all = Object.entries(w) as [T, number][];
    let x = next() * all.reduce((s, [, n]) => s + n, 0);
    for (const [k, n] of all) { x -= n; if (x < 0) return k; }
    return all[all.length - 1][0];
  };
  return { next, int, pick, chance, weighted };
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10).replaceAll('-', '');
const addDays = (d: string, n: number) => ymd(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6)) + n * 864e5);

export const ledger = (guid: string, name: string, over: Partial<Ledger> = {}) =>
  ({ guid, name, group: 'Sundry Debtors', billWise: false, balance: 0, kind: 'other', builtIn: '', names: [name], opening: null, dutyHead: '', alterId: 1, openingBills: false, ...over }) as Ledger;

export const HOWS: How[] = ['rule', 'learned', 'transfer', 'name', 'keyword', 'shared', 'ai', 'none'];
const PARTY_NAMES = ['Sharma Traders', 'Gupta & Sons', 'Mehta Steel', 'Iyer Textiles', 'Patel Agencies', 'Rao Electricals', 'Khan Brothers', 'Nair Foods', 'Bose Paper', 'Das Logistics'];
const EXPENSE_NAMES = ['Office Rent', 'Electricity Charges', 'Staff Welfare', 'Bank Charges', 'Broadband Charges'];
const WORDS = ['NEFT CR', 'UPI', 'IMPS', 'RTGS', 'NEFT DR', 'ACH', 'BY TRANSFER', 'TO TRANSFER'];

/** What the generator meant each line or entry to be: checked against what the old code made of it, so the corpus is known to hit each branch. */
type Tag = string;
export type Case = { seed: number; loaded: Loaded; tags: Map<string, Tag> };

export function makeCase(seed: number): Case {
  const r = rng(seed);
  const year = r.pick([2025, 2026]), month = r.int(1, 12);
  const from = `${year}${pad(month)}01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const periodTo = `${year}${pad(month)}${pad(last)}`;
  const day = (n: number) => addDays(from, n - 1);

  const bank = ledger('L-bank', 'City Bank', { kind: 'bank', group: 'Bank Accounts', builtIn: 'Bank Accounts' });
  const cash = ledger('L-cash', 'Cash', { kind: 'cash', group: 'Cash-in-Hand', builtIn: 'Cash-in-Hand' });
  const other = ledger('L-hdfc', 'HDFC Bank', { kind: 'bank', group: 'Bank Accounts', builtIn: 'Bank Accounts' });
  const primary = ledger('L-suspense', 'Suspense', { group: 'Primary' });
  const parties = PARTY_NAMES.slice(0, r.int(6, PARTY_NAMES.length)).map((n, i) =>
    ledger(`L-p${i}`, n, { group: r.chance(0.5) ? 'Sundry Debtors' : 'Sundry Creditors', billWise: r.chance(0.75) }));
  const expenses = EXPENSE_NAMES.slice(0, r.int(2, EXPENSE_NAMES.length)).map((n, i) => ledger(`L-e${i}`, n, { group: 'Indirect Expenses' }));
  const ledgers = [bank, cash, other, ...parties, ...expenses, primary];
  const eligible = [...parties, ...expenses]; // what meaning may pick: kind other, not under Primary

  // Every amount on either side is new and no typing slip of another, unless the case means it to be: the branches stay the ones intended.
  const used: number[] = [];
  const ok = (p: number, allow: number[] = []) => p > 0 && used.every((u) => allow.includes(u) || (u !== p && !slip(u, p)));
  const fresh = (): number => {
    for (;;) {
      const p = r.chance(0.5) ? r.int(100, 500000) * 100 : r.int(10000, 50000000);
      if (ok(p)) { used.push(p); return p; }
    }
  };
  const swapped = (p: number): number | null => {
    const s = String(p);
    const at = [...s].map((_, i) => i).filter((i) => i < s.length - 1 && s[i] !== s[i + 1] && !(i === 0 && s[1] === '0'));
    if (!at.length) return null;
    const i = r.pick(at);
    return +(s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2));
  };
  const digit = (p: number): number => {
    const s = String(p);
    const i = r.int(0, s.length - 1);
    let d = r.int(i === 0 ? 1 : 0, 9);
    if (String(d) === s[i]) d = d === 9 ? (i === 0 ? 1 : 0) : d + 1;
    if (i === 0 && d === 0) d = 1;
    return String(d) === s[i] ? digit(p) : +(s.slice(0, i) + d + s.slice(i + 1));
  };

  let k = 0;
  const book: Book[] = [];
  const entry = (date: string, paise: number, direction: 'in' | 'out', party: string, numbers: string[] = []): Book => {
    k++;
    const b: Book = { guid: `G${seed}-${k}`, masterId: k, type: direction === 'in' ? 'Receipt' : 'Payment', number: String(k), date, paise, direction,
      others: [party], narration: '', numbers, bankDate: r.chance(0.2) ? date : '' };
    book.push(b);
    return b;
  };
  const tags = new Map<string, Tag>();
  const lineTags = new Map<Line, Tag>();
  const lines: Line[] = [];
  const newLine = (date: string, paise: number, direction: 'in' | 'out', narration: string, tag: Tag): Line => {
    const l: Line = { row: 0, date, narration, reference: '', paise, direction, balance: null };
    lines.push(l); lineTags.set(l, tag);
    return l;
  };
  const dir = () => (r.chance(0.5) ? 'in' : 'out') as 'in' | 'out';
  const someParty = () => r.pick(parties).name;
  const narration = () => `${r.pick(WORDS)}/${r.pick([...PARTY_NAMES, 'SOMEONE', 'CHAI POINT', 'AMAZON']).toUpperCase()}`;
  const cheque = () => String(r.int(100000, 999999));

  // Statement lines and the entries they go with.
  const n = r.int(4, 9);
  for (let i = 0; i < n; i++) {
    const kind = r.weighted({ exact: 3, exactNum: 1, dupClose: 1, dupSame: 1, dupOther: 0.6, tie: 1.5, tieSameDay: 0.5, typoSwap: 1, typoDigit: 1, typo2: 0.8, plain: 7 });
    const d = r.int(1, last), date = day(d), direction = dir(), party = someParty();
    if (kind === 'plain') { newLine(date, 0, direction, narration(), 'plain'); continue; } // amount set with its suggestion and bills
    const p = fresh();
    if (kind === 'exact') {
      newLine(date, p, direction, narration(), 'exact'); entry(addDays(date, r.int(-3, 3)), p, direction, party);
    } else if (kind === 'exactNum') {
      const c = cheque();
      newLine(date, p, direction, `CHQ ${c}`, 'exact'); entry(addDays(date, r.int(-10, 10)), p, direction, party, [c]);
    } else if (kind === 'dupClose') {
      // Matched on the very day; the copy a few days off is left over, the same in all else.
      newLine(date, p, direction, narration(), 'exact'); entry(date, p, direction, party);
      tags.set(`tally:${entry(addDays(date, r.pick([-3, -2, -1, 1, 2, 3])), p, direction, party).guid}`, 'duplicate');
    } else if (kind === 'dupSame') {
      // Matched by its cheque number; the copy on the same day without it is left over.
      const c = cheque();
      newLine(date, p, direction, `CHQ ${c}`, 'exact'); entry(date, p, direction, party, [c]);
      tags.set(`tally:${entry(date, p, direction, party).guid}`, 'duplicate');
    } else if (kind === 'dupOther') {
      // The same amount a day off, but with another party: not a copy, so pending.
      newLine(date, p, direction, narration(), 'exact'); entry(date, p, direction, party);
      const elsewhere = parties.find((x) => x.name !== party)!.name;
      tags.set(`tally:${entry(addDays(date, r.pick([-2, -1, 1, 2])), p, direction, elsewhere).guid}`, 'pending');
    } else if (kind === 'tie' || kind === 'tieSameDay') {
      newLine(date, p, direction, narration(), 'tie');
      const offs = kind === 'tieSameDay' ? [0, 0] : [r.pick([-3, -2, -1]), r.pick([1, 2, 3]), ...(r.chance(0.3) ? [r.pick([-3, -2, -1, 1, 2, 3])] : [])];
      for (const o of offs) entry(addDays(date, o), p, direction, r.chance(0.7) ? party : someParty());
    } else {
      // Typing slips: one entry whose amount is two digits swapped or one digit different; or two such entries, when none is picked.
      const variants: number[] = [];
      const want = kind === 'typo2' ? 2 : 1;
      for (let tries = 0; variants.length < want && tries < 50; tries++) {
        const v = kind === 'typoSwap' || (kind === 'typo2' && variants.length === 0 && r.chance(0.5)) ? swapped(p) : digit(p);
        if (v != null && !variants.includes(v) && ok(v, [p, ...variants])) variants.push(v);
      }
      if (variants.length < want) { newLine(date, p, direction, narration(), 'other'); for (const v of variants) { used.push(v); entry(addDays(date, r.int(-10, 10)), v, direction, party); } continue; }
      newLine(date, p, direction, narration(), want === 2 ? 'typo2' : 'typo');
      for (const v of variants) { used.push(v); entry(addDays(date, r.int(-10, 10)), v, direction, party); }
    }
  }
  // Entries in Tally the statement does not show.
  for (let i = r.int(0, 4); i > 0; i--) {
    const kind = r.weighted({ cheque: 1, late: 1, early: 1, before: 0.5, after: 0.5 });
    const p = fresh(), direction = dir(), party = r.chance(0.8) ? someParty() : r.pick(expenses).name;
    if (kind === 'cheque') tags.set(`tally:${entry(day(r.int(1, last)), p, direction, party, [cheque()]).guid}`, 'pending:likely');
    else if (kind === 'late') tags.set(`tally:${entry(day(r.int(last - 6, last)), p, direction, party, r.chance(0.3) ? [String(r.int(10000000, 99999999))] : []).guid}`, 'pending:likely');
    else if (kind === 'early') tags.set(`tally:${entry(day(r.int(1, last - 8)), p, direction, party, r.chance(0.3) ? [String(r.int(1000, 9999))] : []).guid}`, 'pending:check');
    else if (kind === 'before') tags.set(`tally:${entry(addDays(from, -r.int(1, 20)), p, direction, party).guid}`, 'pending:check');
    else entry(addDays(periodTo, r.int(1, 5)), p, direction, party); // after the period: never settled
  }

  // Statement order, rows counted from 2 (row 1 is the heading).
  lines.sort((a, b) => a.date.localeCompare(b.date));

  // Suggestions, bills and meaning. Bills are planned for a party no other line of the case planned bills for, so the plan holds.
  const receivable: Bill[] = [], payable: Bill[] = [];
  const meant = new Map<number, Closeness[]>();
  const meaningOn = r.chance(0.8); // finding by meaning is off in some companies: then there are no scores at all
  const suggested: Suggested[] = [];
  const billed = new Set<string>();
  let bn = 0;
  const addBills = (list: Bill[], party: string, dues: number[]) => {
    for (const due of dues) list.push({ name: `${r.pick(['INV', 'SB', 'PB'])}/${++bn}`, party, due });
    if (r.chance(0.2)) list.push({ name: `OLD/${++bn}`, party, due: 0 });
  };
  const split = (total: number, parts: number) => {
    const cuts = Array.from({ length: parts - 1 }, () => r.int(1, total - 1)).sort((a, b) => a - b);
    const out = [...cuts, total].map((c, i) => c - (i ? cuts[i - 1] : 0));
    return out.some((x) => x <= 0) ? null : out;
  };
  /** The amount of a line whose party's bills are planned, with the bills; `tag` is what the old code should make of it. */
  const billPlan = (party: string): { paise: number; dues: number[]; tag: Tag } => {
    for (;;) {
      const kind = r.weighted({ single: 2, combo2: 1.5, combo3: 1, tds1: 1, tds2: 1, tds10: 1, roundoff: 1, several: 1, part: 1.5, partMany: 1, none: 1, nobills: 0.7 });
      if (kind === 'single') { const p = fresh(); return { paise: p, dues: [p], tag: 'bills:unrecorded' }; }
      if (kind === 'combo2' || kind === 'combo3') {
        const p = fresh(), dues = split(p, kind === 'combo2' ? 2 : 3);
        if (!dues || dues.length !== new Set(dues).size) continue;
        return { paise: p, dues, tag: 'bills:lump' };
      }
      if (kind === 'tds1' || kind === 'tds2' || kind === 'tds10' || kind === 'roundoff') {
        const total = r.int(50000, 50000000);
        const p = kind === 'roundoff' ? total - r.int(1, 100) : Math.round(total * (100 - +kind.slice(3)) / 100) + r.int(-60, 60);
        if (!ok(p)) continue;
        used.push(p);
        const dues = r.chance(0.5) ? [total] : split(total, 2);
        if (!dues) continue;
        return { paise: p, dues, tag: dues.length > 1 ? 'bills:lump' : 'bills:unrecorded' };
      }
      if (kind === 'several') {
        const x = r.int(5000, 20000000), y = r.int(5000, 20000000);
        if (x === y || !ok(x + y)) continue;
        used.push(x + y);
        return { paise: x + y, dues: [x, y, x + y, ...(r.chance(0.5) ? [r.int(1000, x + y)] : [])], tag: 'bills:unrecorded' };
      }
      if (kind === 'part' || kind === 'partMany') {
        const p = fresh();
        const dues = Array.from({ length: kind === 'part' ? 1 : r.int(2, 4) }, () => p + r.int(Math.ceil(p * 0.3), p * 3));
        return { paise: p, dues, tag: 'part' };
      }
      if (kind === 'none') {
        const p = fresh();
        if (p < 1000) continue;
        return { paise: p, dues: Array.from({ length: r.int(1, 3) }, () => r.int(1, Math.floor(p / 10))), tag: 'plain' };
      }
      return { paise: fresh(), dues: [], tag: 'plain' };
    }
  };
  /** Meaning scores for a line nothing placed: a clear pick, a few to choose from, or nothing above the floor. */
  const meaningPlan = (row: number): { pick: Ledger | null; tag: Tag } => {
    const kind = r.weighted({ pick: 2, choices: 2, below: 1, empty: 0.5, ineligible: 0.5 });
    const s = (l: Ledger, score: number): Closeness => ({ ref: l.guid, kind: 'ledger', score });
    const shuffled = [...eligible].sort(() => r.next() - 0.5);
    const noise = r.chance(0.5) ? [s(r.pick([bank, cash, primary]), 0.99)] : []; // records the field cannot take never count
    if (kind === 'pick') {
      const top = 0.7 + r.next() * 0.25;
      meant.set(row, [...noise, s(shuffled[0], top), ...shuffled.slice(1, r.int(1, 4)).map((l) => s(l, top - 0.06 - r.next() * 0.3)), { ref: 'item-x', kind: 'item', score: 0.2 }]);
      return { pick: shuffled[0], tag: 'meaning:pick' };
    }
    if (kind === 'choices') {
      const top = 0.65 + r.next() * 0.25;
      const close = [s(shuffled[0], top), s(shuffled[1], top - r.next() * 0.04)];
      const more = shuffled.slice(2, 2 + r.int(0, 3)).map((l) => s(l, 0.6 + r.next() * (top - 0.6)));
      meant.set(row, [...noise, ...more, ...close]);
      return { pick: null, tag: 'meaning:choices' };
    }
    if (kind === 'below') meant.set(row, [...noise, ...shuffled.slice(0, 3).map((l) => s(l, r.next() * 0.59))]);
    else if (kind === 'empty') meant.set(row, []);
    else meant.set(row, [s(bank, 0.95), s(primary, 0.9), s(cash, 0.85)]);
    return { pick: null, tag: 'unknown' };
  };

  let row = 1;
  for (const l of lines) {
    l.row = ++row;
    const tag = lineTags.get(l)!;
    const plainType = l.direction === 'in' ? 'Receipt' : 'Payment';
    const base = { type: plainType, counterGuid: '', duplicate: null, ruleWords: '', key: '', sure: null, tick: false } as const;
    const isPlain = tag === 'plain';
    let rowTag: Tag = tag;
    const roll = r.next();
    if (roll < 0.07) { if (isPlain) { l.paise = fresh(); rowTag = 'date'; } }
    else if (roll < 0.14) {
      if (isPlain) { l.paise = fresh(); rowTag = 'date'; }
      suggested.push({ ...l, ...base, how: r.pick(HOWS), note: r.chance(0.5) ? '' : `Before the books begin on 01-04-${year}.`, state: 'date', sureEnough: false });
    } else {
      const how = r.pick(HOWS);
      let counter: Ledger | null = null, type: 'Receipt' | 'Payment' | 'Contra' = plainType;
      if (how === 'none' || r.chance(0.15)) counter = null;
      else if (how === 'transfer') { counter = r.pick([cash, other]); type = 'Contra'; if (r.chance(0.1)) counter = r.pick(parties); }
      else { counter = r.chance(0.75) ? r.pick(parties) : r.pick(expenses); if (r.chance(0.04)) type = 'Contra'; }
      const note = counter ? r.pick(['', '', `${counter.name}, from your rule "${counter.name.split(' ')[0].toUpperCase()}".`, 'Paid this way before.', counter.name])
        : r.pick(['', 'No ledger fits these words.', `Could be ${parties[0].name} or ${parties[1].name}. Choose one.`]);
      let chosen = counter, chosenType = type;
      if (isPlain) {
        let meaningTag: Tag | null = null;
        if (!counter && meaningOn && r.chance(0.7)) { const m = meaningPlan(l.row); chosen = m.pick; chosenType = plainType; meaningTag = m.tag; }
        if (chosen && chosen.billWise && chosenType !== 'Contra' && !billed.has(chosen.name)) {
          billed.add(chosen.name);
          const b = billPlan(chosen.name);
          l.paise = b.paise;
          addBills(chosenType === 'Receipt' ? receivable : payable, chosen.name, b.dues);
          rowTag = b.tag === 'plain' ? (meaningTag ?? 'unrecorded') : b.tag;
        } else {
          l.paise = fresh();
          rowTag = meaningTag ?? (chosen ? (chosen.billWise && chosenType !== 'Contra' ? 'unrecorded?' : 'unrecorded') : 'unknown');
        }
      }
      suggested.push({ ...l, ...base, type, counterGuid: counter?.guid ?? '', how, note, state: counter ? 'ready' : 'needs', sureEnough: r.chance(0.5) });
    }
    tags.set(`row:${l.row}`, rowTag);
  }
  // Bills of other parties, and on the other side, that must never be used.
  for (let i = r.int(0, 3); i > 0; i--) {
    const p = r.pick(parties).name;
    if (billed.has(p)) continue;
    addBills(r.chance(0.5) ? receivable : payable, p, [r.int(1000, 10000000)]);
  }
  book.sort((a, b) => a.date.localeCompare(b.date) || a.masterId - b.masterId);
  const loaded: Loaded = { lines, ledgers, bank, book, suggested, receivable, payable, periodTo, ...(meaningOn ? { meant } : {}) };
  return { seed, loaded, tags };
}
