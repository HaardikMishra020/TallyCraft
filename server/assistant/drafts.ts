// Turns the AI's answer into a filled-in form. The answer is only a hint: every value must be found in the user's own words,
// and ledgers and bills are matched here, on this computer. Anything uncertain stays empty for the user to settle.
import type { Closeness } from '../knowledge/db.ts';
import { meantOf, narrationQuery } from './meaning.ts';
import { allowedOn, isDate, latestAllowed, parseAmount, type Edition, type EntryInput } from '../entries.ts';
import type { EntryType } from '../tally/catalog.ts';
import type { Bill, Inventory, Ledger, Setup, Voucher } from '../tally/client.ts';
import { draftChange, draftMaster, draftVoucher, MASTER_KINDS, type FormTask } from './forms.ts';

export type Field = 'party' | 'account' | 'amount' | 'date' | 'neftReference' | 'bills' | 'narration';
export type Note = { from: 'words' | 'suggested' | 'missing'; text: string; choices?: { guid: string; name: string }[]; /** Bills the user named. */ said?: string[] };
export type Task = { quote: string } & (
  | { type: EntryType; values: Omit<EntryInput, 'type' | 'companyGuid'>; notes: Partial<Record<Field, Note>>; remarks: string[] }
  | FormTask
  | { type: null; reason: string });
export type Books = {
  edition: Edition; today: string; ledgers: Ledger[];
  openBills: (type: EntryType, date: string) => Promise<Bill[]>;
  /** Read only when a task needs them. */
  setup: () => Promise<Setup>; inventory: () => Promise<Inventory>; vouchers: (from: string, to: string) => Promise<Voucher[]>;
  /** How close each ledger and item is in meaning to a name the AI read, worked out before drafting (meaning.ts). Absent when that is off. */
  meant?: (name: string) => Closeness[] | undefined;
};

export const MAX_TASKS = 10;

const str = (x: unknown, max = 200) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const fold = (s: string) => s.normalize('NFC').replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966)).replace(/\s+/g, ' ').trim().toLowerCase();
const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}\p{M}]/u.test(c);

/** True when the user wrote exactly this, as whole words. */
export function wrote(words: string, quote: string) {
  const [w, q] = [fold(words), fold(quote)];
  for (let i = q ? w.indexOf(q) : -1; i >= 0; i = w.indexOf(q, i + 1)) {
    if (!(isWord(q[0]) && isWord(w[i - 1])) && !(isWord(q.at(-1)) && isWord(w[i + q.length]) && !/^ji(?![\p{L}\p{N}\p{M}])/u.test(w.slice(i + q.length)))) return true;
  }
  return false;
}

const TIMES: [string, number][] = [['k|thousand|hazaa?r|हज़ार|हजार', 1e3], ['l|lakhs?|lacs?|लाख', 1e5], ['cr|crores?|karod|करोड़', 1e7]];
const UNITS = TIMES.map(([words, times]) => [words.normalize('NFC'), times] as const);
const NUMBER = new RegExp(String.raw`(?<![\p{L}\p{N}\p{M}$€£/.,#-])(?:(?:₹|rs\.?|inr)\s*)?(\d[\d,]*(?:\.\d+)?)(?:\s*(${UNITS.map(([w]) => w).join('|')}))?`
  + String.raw`(?![\p{L}\p{N}\p{M}]|[.,/-]\d|\s*(?:%|usd|dollars?|euros?|pounds?))`, 'gu');

/** Every amount written in figures, in paise: "5,000", "50k", "1.5 lakh", "1 lakh 50 thousand". */
export function amountsIn(words: string): number[] {
  const found = [...fold(words).matchAll(NUMBER)].map((m) => {
    const times = UNITS.find(([w]) => new RegExp(`^(?:${w})$`, 'u').test(m[2] ?? ''))?.[1] ?? 1;
    return { paise: Math.round(Number(m[1].replace(/,/g, '')) * times * 100), times, start: m.index, end: m.index + m[0].length };
  });
  const out: number[] = [];
  for (let i = 0; i < found.length; i++) {
    let [sum, last] = [found[i].paise, found[i]];
    out.push(sum);
    while (found[i + 1] && found[i + 1].times < last.times && !fold(words).slice(last.end, found[i + 1].start).trim()) {
      last = found[++i];
      sum += last.paise;
      if (last.times > 1) out.pop(); // "1 lakh 50 thousand" is one amount, but "1 lakh 2 Dec" may be two things
      out.push(sum);
      if (last.times === 1) break;
    }
  }
  return out;
}

const NOISE = new Set(['the', 'and', 'ms', 'mr', 'mrs', 'shri', 'ji', 'account', 'ac', 'pvt', 'ltd', 'private', 'limited', 'co', 'company', 'llp']);
const tokens = (s: string) => {
  const all = s.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/\b(a\/c|m\/s)/g, ' ').replace(/['’.]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const kept = all.filter((t) => !NOISE.has(t));
  return kept.length ? kept : all;
};

/** One changed, missing or extra letter, or two swapped. */
function nearly(a: string, b: string) {
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1 || /\d/.test(a + b)) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

/** Records that fit a name, best kind of fit only. More than one means the user must choose. */
export function matchNames<T extends { name: string; names?: string[] }>(name: string, all: T[], aliases = true): { found: T[]; sure: boolean } {
  const want = tokens(name);
  if (!want.length) return { found: [], sure: false };
  const fits = (same: (a: string, b: string) => boolean) => all.filter((l) => [l.name, ...(aliases ? l.names ?? [] : [])].some((n) => {
    const have = tokens(n);
    return want.every((w) => have.some((h) => same(w, h)));
  }));
  const whole = fits((w, h) => w === h);
  if (whole.length) return { found: whole, sure: whole.length === 1 };
  const part = fits((w, h) => w === h || (w.length >= 3 && h.startsWith(w)));
  return { found: part.length ? part : fits((w, h) => w === h || nearly(w, h)), sure: false };
}
export const matchLedgers = (name: string, ledgers: Ledger[]) => matchNames(name, ledgers, false);

const refParts = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((p) => p.replace(/^0+(?=.)/, ''));

/** "117" also finds "INV/26-27/0117". */
export function matchBills(ref: string, open: Bill[]): Bill[] {
  const exact = open.filter((b) => fold(b.name) === fold(ref));
  if (exact.length) return exact;
  const want = refParts(ref).join(' ');
  return want ? open.filter((b) => ` ${refParts(b.name).join(' ')} `.includes(` ${want} `)) : [];
}

export async function draftTasks(answer: unknown, words: string, books: Books): Promise<Task[]> {
  const list = (answer as any)?.tasks;
  if (!Array.isArray(list)) return [];
  const out: Task[] = [];
  for (const t of list.slice(0, MAX_TASKS)) out.push(await draftTask(t, words, books));
  return out;
}

async function draftTask(t: any, words: string, books: Books): Promise<Task> {
  /** What the AI says the user wrote, or nothing if they did not. */
  const said = (x: unknown) => { const s = str(x); return wrote(words, s) ? s : ''; };
  const quote = wrote(words, str(t?.quote, 2000)) ? str(t.quote, 2000) : '';
  if (MASTER_KINDS[t?.kind]) return { quote, ...await draftMaster(t, words, books, MASTER_KINDS[t.kind]) };
  if (t?.kind === 'voucher' || t?.kind === 'edit' || t?.kind === 'cancel' || t?.kind === 'delete') {
    const r = t.kind === 'voucher' ? await draftVoucher(t, words, books) : await draftChange(t, words, books, t.kind === 'edit' ? 'edit' : t.kind === 'cancel' ? 'Cancel' : 'Delete');
    return 'reason' in r ? { quote, type: null, reason: r.reason } : { quote, ...r };
  }
  if (t?.kind !== 'receipt' && t?.kind !== 'payment') {
    return { quote, type: null, reason: t?.kind === 'unclear' ? 'It is not clear whether money came in or went out. Write it again with "received" or "paid".' : 'This is not something the app can make or change. Do this one in Tally, or open Reports for figures.' };
  }
  const type: EntryType = t.kind === 'receipt' ? 'Receipt' : 'Payment';
  const values = { date: latestAllowed(books.edition, books.today), partyGuid: '', accountGuid: '', amount: '', narration: '', neftReference: '', bills: [] as EntryInput['bills'] };
  const notes: Partial<Record<Field, Note>> = {};
  const remarks: string[] = [];

  const dateQuote = said(t.dateQuote);
  const date = str(t.date).replaceAll('-', '');
  if (dateQuote && isDate(date)) {
    values.date = date;
    const ok = allowedOn(books.edition, date);
    notes.date = { from: ok ? 'words' : 'missing', text: ok ? `From “${dateQuote}”` : `You wrote “${dateQuote}”, but Education mode only accepts the 1st, 2nd and 31st.` };
  } else notes.date = { from: 'suggested', text: `${dateQuote ? `“${dateQuote}” was not understood` : 'You gave no date'}. ${values.date === books.today ? 'This is today.' : 'This is the latest day Education mode allows.'}` };

  const bills = [...new Set<string>((Array.isArray(t.bills) ? t.bills : []).slice(0, 20).map(said).filter(Boolean))];
  const reference = said(t.reference);

  // A number used as a bill or reference is not also the amount, unless it was written twice.
  const amounts = amountsIn(words);
  for (const ref of [...bills, reference]) {
    const i = amounts.findIndex((p) => amountsIn(ref).includes(p));
    if (i >= 0) amounts.splice(i, 1);
  }
  const paise = parseAmount(str(t.amount));
  const amountQuote = said(t.amountQuote);
  const inFigures = paise !== null && !!amountQuote && amounts.includes(paise);
  const inWords = paise !== null && !!amountQuote && !/\p{N}/u.test(amountQuote);
  if (inFigures || inWords) {
    values.amount = (paise / 100).toFixed(2);
    notes.amount = inFigures ? { from: 'words', text: `From “${amountQuote}”` } : { from: 'suggested', text: `Read from “${amountQuote}”. Check it.` };
  } else notes.amount = { from: 'missing', text: amountQuote ? `“${amountQuote}” could not be confirmed as an amount. Type it.` : 'You gave no amount.' };

  /**
   * Nobody named as paid, but what it was for written ("Paid 500 for petrol"): the ledger closest by meaning to the narration, always only a
   * suggestion to check. Meaning only, never text matching: a narration is a sentence, and "Rent for October" must not fill "October Sales".
   * With meaning off, or nothing close enough, the note is as it always was.
   */
  const fromNarration = (from: Ledger[], none: string) => {
    const words = narrationQuery(said(t.narration));
    const meant = words ? meantOf(books.meant?.(words), from) : null;
    const who = type === 'Receipt' ? 'You did not say who paid.' : 'You did not say who was paid.';
    if (meant?.pick) {
      notes.party = { from: 'suggested', text: `${who} Closest by meaning to “${words}”: ${meant.pick.name}. Check it.` };
      return meant.pick;
    }
    notes.party = meant
      ? { from: 'missing', text: `${who} Closest by meaning to “${words}”: ${meant.choices.map((l) => l.name).join(', ')}. Choose one.`, choices: meant.choices.map((l) => ({ guid: l.guid, name: l.name })) }
      : { from: 'missing', text: none };
    return null;
  };
  const choose = (field: 'party' | 'account', from: Ledger[], none: string) => {
    const name = said(t[field]);
    if (!name && field === 'party' && !str(t.party)) return fromNarration(from, none);
    if (!name) { notes[field] = { from: 'missing', text: str(t[field]) ? 'The name was not clear. Choose one.' : none }; return null; }
    const latin = /[^\u0000-\u024f]/.test(name) ? str(t[`${field}Latin`]) : '';
    const { found, sure } = matchLedgers(latin || name, from);
    if (found.length === 1) {
      notes[field] = sure && !latin ? { from: 'words', text: `From “${name}”` } : { from: 'suggested', text: `Closest to “${name}”. Check it.` };
      return found[0];
    }
    const meant = found.length ? null : meantOf(books.meant?.(name), from);
    if (meant?.pick) {
      notes[field] = { from: 'suggested', text: `No ledger is called “${name}”. Closest by meaning: ${meant.pick.name}. Check it.` };
      return meant.pick;
    }
    notes[field] = meant
      ? { from: 'missing', text: `No ledger is called “${name}”. Closest by meaning: ${meant.choices.map((l) => l.name).join(', ')}. Choose one.`, choices: meant.choices.map((l) => ({ guid: l.guid, name: l.name })) }
      : found.length
      ? { from: 'missing', text: `${found.length} ledgers fit “${name}”. Choose one.`, choices: found.slice(0, 6).map((l) => ({ guid: l.guid, name: l.name })) }
      : { from: 'missing', text: `No ledger fits “${name}”. Choose one, or create it in Tally first.` };
    return null;
  };
  const party = choose('party', books.ledgers.filter((l) => l.kind === 'other' && l.group !== 'Primary'), type === 'Receipt' ? 'You did not say who paid.' : 'You did not say who or what was paid.');
  let account = choose('account', books.ledgers.filter((l) => l.kind !== 'other'), type === 'Receipt' ? 'You did not say where it was received.' : 'You did not say where it was paid from.');
  const mode = t.mode === 'cash' || t.mode === 'neft' || t.mode === 'other' ? t.mode : 'unsaid';
  if (!account && mode !== 'unsaid') {
    const kind = mode === 'cash' ? 'cash' : 'bank';
    const same = books.ledgers.filter((l) => l.kind === kind);
    const named = !!said(t.account) && fold(said(t.account)) !== 'cash';
    if (same.length === 1 && !named) {
      account = same[0];
      notes.account = { from: 'suggested', text: `Your only ${kind} ledger` };
    } else if (same.length > 1 && !named) {
      notes.account = { from: 'missing', text: `You have ${same.length} ${kind} ledgers. Choose one.`, choices: same.slice(0, 6).map((l) => ({ guid: l.guid, name: l.name })) };
    }
  }
  values.partyGuid = party?.guid ?? '';
  values.accountGuid = account?.guid ?? '';

  if (reference && mode === 'neft') {
    values.neftReference = reference;
    notes.neftReference = { from: 'words', text: '' };
  } else if (reference) remarks.push(`Only NEFT references can be recorded, so “${reference}” was left out.`);

  values.narration = said(t.narration);
  if (values.narration) notes.narration = { from: 'words', text: '' };

  if (bills.length && !party) notes.bills = { from: 'missing', text: `You mentioned ${bills.join(', ')}. Choose the party first, then the bill.`, said: bills };
  else if (bills.length && !party!.billWise) remarks.push(`${party!.name} does not keep bill-by-bill balances, so ${bills.join(', ')} was left out.`);
  else if (bills.length) {
    const open = (await books.openBills(type, values.date)).filter((b) => b.party === party!.name);
    const problems: string[] = [];
    let exact = true;
    let left = inFigures || inWords ? paise! : 0;
    for (const ref of bills) {
      const found = matchBills(ref, open).filter((b) => b.due > 0 && !values.bills.some((v) => v.name === b.name));
      if (found.length !== 1) { problems.push(found.length ? `${found.length} open bills fit “${ref}”.` : `“${ref}” is not an open bill for ${party!.name}.`); continue; }
      const take = Math.min(left, found[0].due);
      left -= take;
      exact &&= fold(found[0].name) === fold(ref);
      values.bills.push({ name: found[0].name, type: 'Agst Ref', amount: take ? (take / 100).toFixed(2) : '' });
    }
    if (!problems.length && notes.amount!.from !== 'missing' && left > 0) problems.push('The amount is more than these bills have due.');
    notes.bills = problems.length ? { from: 'missing', text: problems.join(' '), said: bills } : exact ? { from: 'words', text: '' } : { from: 'suggested', text: `Closest to ${bills.map((b) => `“${b}”`).join(', ')}. Check it.` };
  }
  return { quote, type, values, notes, remarks };
}
