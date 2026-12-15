// Knowledge shared by everyone on a site, worked out on every read from what each person taught the app (docs/LEARNING_PLAN.md, phase 5).
// Nothing shared is stored, so it never holds who taught it, and a person removed takes their part with them.
//   - A layout is shared once 3 different people read a statement cleanly with the same heading row and the same columns.
//   - Payee words are shared once 3 different people, in 3 different companies, posted them to the same kind of ledger (an expense, a party,
//     tax...), and at least 3 in 4 of the people who used those words agree. Only the words and the kind are shared: never whose books,
//     the ledger names, amounts or dates. In someone else's company the kind is placed on a ledger there, as an AI answer would be, and never ticked.
// On the laptop there is one person, so nothing is ever shared.
import { tooBroad } from '../bank/payee.ts';
import type { Layout } from '../bank/layouts.ts';
import type { Columns } from '../bank/lines.ts';
import type { Ledger } from '../tally/client.ts';
import { effective, type Decision } from './learn.ts';

export const SHARE = { people: 3, companies: 3, agree: 0.75 };

/** The kinds an AI answer uses too (bank/ask.ts), so a shared payee is placed in the same way. */
export type Kind = 'party' | 'expense' | 'income' | 'cash' | 'own-account' | 'bank-charges' | 'tax' | 'interest' | 'salary' | 'loan';
const BY_GROUP: Record<string, Kind> = {
  'Sundry Debtors': 'party', 'Sundry Creditors': 'party',
  'Indirect Expenses': 'expense', 'Direct Expenses': 'expense', 'Purchase Accounts': 'expense',
  'Indirect Incomes': 'income', 'Direct Incomes': 'income', 'Sales Accounts': 'income',
  'Cash-in-Hand': 'cash', 'Bank Accounts': 'own-account', 'Bank OD A/c': 'own-account',
  'Duties & Taxes': 'tax', 'Loans (Liability)': 'loan', 'Secured Loans': 'loan', 'Unsecured Loans': 'loan',
};
/** The kind of a ledger by Tally's own group, sharpened by its name for bank charges, salary and interest. '' for anything else. */
export function kindOf(l: Pick<Ledger, 'builtIn' | 'name'>): Kind | '' {
  const k = BY_GROUP[l.builtIn];
  if (k === 'expense' || k === 'income') {
    const n = l.name.toLowerCase();
    if (/bank charge/.test(n)) return 'bank-charges';
    if (/salar/.test(n)) return 'salary';
    if (/interest/.test(n)) return 'interest';
  }
  return k ?? '';
}

export type SharedPayee = { key: string; direction: 'in' | 'out'; kind: Kind; people: number; companies: number };
export const payeeKey = (p: Pick<SharedPayee, 'key' | 'direction' | 'kind'>) => `${p.key}|${p.direction}|${p.kind}`;

/** Payee words enough people agree on. `removed` holds the owner's removals (payeeKey). */
export function sharedPayees(books: { user: number; company: string; decisions: Decision[] }[], removed = new Set<string>()): SharedPayee[] {
  // For each words and direction: who used them, and for each kind who chose it and in which companies.
  const all = new Map<string, { users: Set<number>; kinds: Map<Kind, { users: Set<number>; companies: Set<string> }> }>();
  for (const b of books) {
    for (const d of effective(b.decisions).kept) {
      if (!d.key || tooBroad(d.key) || !d.kind || (d.source !== 'posted' && d.source !== 'history')) continue;
      const id = `${d.key}|${d.direction}`;
      let w = all.get(id);
      if (!w) all.set(id, w = { users: new Set(), kinds: new Map() });
      w.users.add(b.user);
      let k = w.kinds.get(d.kind as Kind);
      if (!k) w.kinds.set(d.kind as Kind, k = { users: new Set(), companies: new Set() });
      k.users.add(b.user);
      k.companies.add(`${b.user}|${b.company}`); // one company of one person: two people's books of the same company still count once each
    }
  }
  const out: SharedPayee[] = [];
  for (const [id, w] of all) {
    const [key, direction] = id.split('|') as [string, 'in' | 'out'];
    const [kind, k] = [...w.kinds].sort((a, b) => b[1].users.size - a[1].users.size)[0];
    const companies = new Set([...k.companies].map((c) => c.split('|')[1])).size;
    const p: SharedPayee = { key, direction, kind, people: k.users.size, companies };
    if (p.people >= SHARE.people && companies >= SHARE.companies && k.users.size / w.users.size >= SHARE.agree && !removed.has(payeeKey(p))) out.push(p);
  }
  return out.sort((a, b) => b.people - a.people || a.key.localeCompare(b.key));
}

export type SharedLayout = Layout & { people: number };
export const layoutKey = (l: { fingerprint: string; columns: Columns | string }) => `${l.fingerprint}\n${typeof l.columns === 'string' ? l.columns : JSON.stringify(l.columns)}`;

/** Layouts with the same heading row and the same columns, confirmed by enough people. The bank is the one most of them chose. */
export function sharedLayouts(rows: { user: number; fingerprint: string; bank: string; columns: string }[], removed = new Set<string>()): SharedLayout[] {
  const by = new Map<string, { users: Set<number>; banks: Map<string, number> }>();
  for (const r of rows) {
    const id = layoutKey(r);
    let g = by.get(id);
    if (!g) by.set(id, g = { users: new Set(), banks: new Map() });
    g.users.add(r.user);
    if (r.bank) g.banks.set(r.bank, (g.banks.get(r.bank) ?? 0) + 1);
  }
  const out: SharedLayout[] = [];
  for (const [id, g] of by) {
    if (g.users.size < SHARE.people || removed.has(id)) continue;
    const [fingerprint, columns] = id.split('\n');
    const bank = [...g.banks].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    out.push({ fingerprint, bank, columns: JSON.parse(columns) as Columns, source: 'person', times: 0, lastUsed: 0, people: g.users.size });
  }
  return out.sort((a, b) => b.people - a.people);
}
