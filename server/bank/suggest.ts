// Suggests a voucher for each statement line, and finds lines already in Tally. Everything here is a suggestion: the person checks every
// line, and each approved one goes through posting.ts like a typed entry. When unsure, the ledger is left empty and the reason given.
import { isBusinessWord, tooBroad } from './payee.ts';
import { dateProblem, type Edition } from '../entries.ts';
import type { Company, Ledger, Voucher } from '../tally/client.ts';
import { clear, fit, LEARN, learnedKey, type Match, type Trust } from '../knowledge/learn.ts';
import type { SharedPayee } from '../knowledge/shared.ts';
import { placeKind } from './ask.ts';
import type { Line } from './lines.ts';

export type BankType = 'Receipt' | 'Payment' | 'Contra';
export type Rule = { contains: string; ledgerGuid: string; ledgerName: string };
export type How = 'rule' | 'learned' | 'transfer' | 'name' | 'keyword' | 'shared' | 'ai' | 'none';
export type Suggested = Line & {
  type: BankType;
  /** The other side: the party, expense or income ledger, or for a contra the cash or other bank ledger. '' when the person must choose. */
  counterGuid: string;
  how: How; note: string;
  /** `entered`: a voucher already in Tally fits it. `date`: Tally will not take this date. */
  state: 'ready' | 'needs' | 'entered' | 'date';
  duplicate: { type: string; number: string; date: string } | null;
  /** Words from the narration that could make a rule, for the person to edit. */
  ruleWords: string;
  /** The payee words the app learns by. '' when the narration has none. */
  key: string;
  /** How sure the app is, from the person's own decisions (1 for their rule). null when it is a guess from names or keywords. */
  sure: number | null;
  /** Sure enough to come ticked. The person still approves. */
  tick: boolean;
  /** Sure enough by the person's own decisions or rule, even when ticking is held back because such lines were often changed lately. */
  sureEnough: boolean;
};
export type Facts = {
  company: Company; ledgers: Ledger[]; bank: Ledger; edition: Edition; today: string; rules: Rule[];
  /** Vouchers from a few days before the first line to a few days after the last. */
  vouchers: Voucher[];
  /** What was learned from this person's decisions in this company (knowledge/learn.ts). */
  learned?: Map<string, Match[]>;
  /** How often the person changed lines the app was sure of (knowledge/learn.ts). */
  trust?: Trust;
  /** Payee words enough people on the site agree on, by `direction|key` (knowledge/shared.ts). Used only when nothing else placed a line. */
  shared?: Map<string, SharedPayee>;
};

const KIND_WORDS: Record<SharedPayee['kind'], string> = {
  party: 'a customer or supplier', expense: 'an expense', income: 'an income', cash: 'cash', 'own-account': 'another of their bank accounts',
  'bank-charges': 'bank charges', tax: 'a tax ledger', interest: 'interest', salary: 'salary', loan: 'a loan',
};

/** Words in a narration that say nothing about who or what. */
const NOISE = new Set(['upi', 'neft', 'imps', 'rtgs', 'cr', 'dr', 'by', 'to', 'from', 'for', 'transfer', 'trf', 'tfr', 'payment', 'pay', 'paid', 'ref', 'inb', 'mb', 'ib', 'txn',
  'chq', 'cheque', 'clg', 'clearing', 'inward', 'outward', 'ach', 'nach', 'ecs', 'bank', 'the', 'and', 'ltd', 'pvt', 'private', 'limited', 'llp', 'co', 'mr', 'mrs', 'ms',
  'shri', 'sri', 'smt', 'no', 'via', 'mob', 'net', 'online', 'cms', 'ft', 'p2a', 'p2m', 'collect', 'ok', 'okaxis', 'okhdfcbank', 'okicici', 'oksbi', 'ybl', 'paytm',
  'ibl', 'axl', 'apl', 'idfcbank', 'own', 'self', 'wdl', 'dep']);
/** Bank names fill UPI handles and IFSC codes, so they never name a party. They do name the company's other bank accounts. */
const BANKS = new Set(['icici', 'hdfc', 'sbi', 'axis', 'kotak', 'yes', 'idfc', 'pnb', 'bob', 'canara', 'union', 'boi', 'indusind', 'federal', 'rbl', 'utib', 'kkbk', 'icic', 'barb']);
/** Words of a ledger name that do not have to be in the narration. */
const OPTIONAL = new Set(['expenses', 'expense', 'exp', 'account', 'ac', 'income', 'a', 'c', 'current', 'savings', 'saving', 'od', 'cc', 'sundry', 'and', 'the', 'of',
  'ltd', 'pvt', 'private', 'limited', 'llp', 'co', 'company', 'mr', 'mrs', 'ms', 'm', 's', 'shri', 'sri', 'smt']);

const IFSC = /^[a-z]{4}0[a-z0-9]{6}$/;
export function words(narration: string, banks = false): string[] {
  return narration.toLowerCase().replace(/\b(a\/c|m\/s)\b/g, ' ').split(/[^a-z0-9]+/).filter((t) => t && !/\d/.test(t) && !IFSC.test(t) && !NOISE.has(t) && (banks || !BANKS.has(t)));
}
const nameWords = (name: string) => name.toLowerCase().replace(/\b(a\/c|m\/s)\b/g, ' ').replace(/['’.]/g, '').split(/[^a-z0-9]+/).filter(Boolean);

/** Ledgers whose name is in the narration, best fit only. Banks cut names short ("SHARMA TRA"), so the last word may be a start. */
export function inNarration(narration: string, ledgers: Ledger[], banks = false): Ledger[] {
  const have = words(narration, banks);
  let best: Ledger[] = [], top = 0;
  for (const l of ledgers) {
    for (const name of [l.name, ...l.names]) {
      const all = nameWords(name);
      const need = all.filter((w) => !OPTIONAL.has(w));
      if (!need.length || !need.some((w) => w.length >= 3)) continue;
      let score = 0, exact = false;
      const ok = need.every((w) => {
        if (have.includes(w)) { score += w.length; exact ||= w.length >= 4 || need.length > 1; return true; }
        const part = have.find((h) => h.length >= 3 && w.startsWith(h));
        if (part) { score += part.length; return true; }
        return false;
      });
      // The optional words that are there count too, so "Bank Charges" beats "Charges".
      for (const w of all.filter((x) => OPTIONAL.has(x))) score += have.find((h) => h === w || (h.length >= 3 && w.startsWith(h)))?.length ?? 0;
      if (!ok || !exact) continue;
      if (score > top) { best = [l]; top = score; } else if (score === top && !best.includes(l)) best.push(l);
    }
  }
  return best;
}

const has = (n: string, re: RegExp) => re.test(n.toLowerCase());
const CASH = /\b(atm|atw|cash|cwdr|nfs|self|cdm)\b/;
const GST = /\b(gst|igst|cgst|sgst|utgst)\b/;
const CHARGES = /\b(charges?|chgs?|chrgs?|fee|fees|commission|comm|amc|sms|mab|minbal|penalty|penal|service ch)\b|min(imum)? bal|chq ?book|cheque ?book/;
const TRANSFER = /\b(trf|tfr|transfer|own|self|sweep)\b|a\/c|\bac\b/;
const INTEREST = /\b(int|interest|intpd|int\.pd|sbint|int\.coll|int cr)\b/;

/** Ledgers for the usual bank lines, by their name. */
function byName(ledgers: Ledger[], re: RegExp, builtIn?: string) {
  return ledgers.filter((l) => l.kind === 'other' && l.group !== 'Primary' && re.test(l.name.toLowerCase()) && (!builtIn || l.builtIn === builtIn));
}

export function suggest(lines: Line[], f: Facts): Suggested[] {
  const parties = f.ledgers.filter((l) => l.kind === 'other' && l.group !== 'Primary');
  const cash = f.ledgers.filter((l) => l.kind === 'cash');
  const banks = f.ledgers.filter((l) => l.kind === 'bank' && l.guid !== f.bank.guid);
  // A rule of business words alone ("TRADERS") would catch every trader: kept on the list to be deleted, but not used.
  const rules = f.rules.filter((r) => !tooBroad(r.contains)).sort((a, b) => b.contains.length - a.contains.length);
  const taken = new Set<string>();

  return lines.map((line): Suggested => {
    const n = line.narration;
    const flat = ` ${ruleText(n)} `;
    const plain: BankType = line.direction === 'in' ? 'Receipt' : 'Payment';
    const s: Suggested = { ...line, type: plain, counterGuid: '', how: 'none', note: '', state: 'ready', duplicate: null, ruleWords: ruleWordsOf(n), key: keyOf(n), sure: null, tick: false, sureEnough: false };
    const use = (l: Ledger | undefined, how: How, note = '') => { if (l) { s.counterGuid = l.guid; s.how = how; s.note = note; } return !!l; };
    const one = (found: Ledger[], how: How, note = '', unsure = '') => {
      if (found.length === 1) return use(found[0], how, note);
      if (found.length > 1) { s.how = how; s.note = `Could be ${found.slice(0, 3).map((l) => l.name).join(' or ')}. Choose one.`; return true; }
      if (unsure) { s.how = how; s.note = unsure; return true; }
      return false;
    };

    /** The person's own past choices for these payee words, if any are still ledgers in the company. */
    const fromLearning = () => {
      const known = (s.key && f.learned?.get(learnedKey(line.direction, s.key))?.filter((m) => f.ledgers.some((l) => l.guid === m.ledgerGuid))) || [];
      if (!known.length) return false;
      const [top] = known;
      if (!clear(known)) {
        s.how = 'learned';
        s.note = `You chose different ledgers for "${s.key}" before: ${known.slice(0, 3).map((m) => m.ledgerName).join(', ')}. Choose one.`;
        return true;
      }
      const ledger = f.ledgers.find((l) => l.guid === top.ledgerGuid)!;
      s.type = ledger.kind === 'other' ? plain : 'Contra';
      // The amount and day nudge how sure it is; the run of the same choice is still needed to tick.
      const nudge = fit(top, line.paise, Number(line.date.slice(6)));
      const record = f.trust?.learned;
      s.sure = Math.min(0.99, Math.max(0, top.sure + nudge.delta));
      s.sureEnough = s.sure >= LEARN.tick && top.streak >= (record?.level === 'good' ? LEARN.streak - 1 : LEARN.streak);
      s.tick = s.sureEnough && record?.level !== 'poor';
      const when = new Date(top.last).toLocaleDateString('en-GB');
      const held = s.sureEnough && !s.tick ? ` Not ticked: you changed ${record!.changed} of the last ${record!.checked} lines the app was sure of.` : '';
      const said = s.sureEnough ? `You chose this for "${s.key}" ${top.streak} times in a row, last on ${when}.`
        : top.tally === top.times ? `Your past ${top.times === 1 ? 'entry' : `${top.times} entries`} in Tally used this for "${s.key}", last on ${when}. Check it.`
        : `You chose this for "${s.key}" ${top.times === 1 ? 'once' : `${top.times} times`}, last on ${when}. Check it.`;
      use(ledger, 'learned', `${said}${nudge.why ? ` ${nudge.why}` : ''}${held}`);
      return true;
    };

    const rule = rules.find((r) => flat.includes(` ${r.contains} `));
    const ruled = rule && f.ledgers.find((l) => l.guid === rule.ledgerGuid);
    if (ruled && rule) {
      if (ruled.kind !== 'other') s.type = 'Contra';
      const record = f.trust?.rule;
      s.sure = 1; s.sureEnough = true; s.tick = record?.level !== 'poor';
      use(ruled, 'rule', `Your rule: "${rule.contains}".${s.tick ? '' : ` Not ticked: you changed ${record!.changed} of the last ${record!.checked} lines your rules chose. Check the rule.`}`);
    } else if (fromLearning()) {
      // learned from the person's own decisions
    } else if (line.direction === 'out' && has(n, GST) && !has(n, CASH)) {
      // GST a bank charges on its fees. It is input tax only if the bank's GST invoice carries the company's GSTIN, so this is checked by a person.
      const tax = has(n, /\bigst\b/) ? 'igst' : has(n, /\bcgst\b/) ? 'cgst' : has(n, /\b(sgst|utgst)\b/) ? 'sgst' : '';
      const input = tax ? byName(f.ledgers, new RegExp(`\\b${tax}\\b`), 'Duties & Taxes') : [];
      const inputFirst = input.filter((l) => /input/i.test(l.name));
      const charges = byName(f.ledgers, /bank charge/);
      if (!one(inputFirst.length ? inputFirst : input, 'keyword', 'GST on a bank charge. Keep it as input tax only if the bank\'s GST invoice shows your GSTIN; otherwise choose Bank Charges.'))
        one(charges, 'keyword', 'GST on a bank charge, kept with Bank Charges: no input GST ledger for it was found.', 'GST on a bank charge. Make a Bank Charges ledger under Indirect Expenses, or choose your input GST ledger.');
    } else if (line.direction === 'out' && has(n, CHARGES) && !has(n, /\b(salary|rent)\b/)) {
      one(byName(f.ledgers, /bank charge/), 'keyword', '', 'A bank charge. Make a Bank Charges ledger under Indirect Expenses, or choose one.');
    } else if (has(n, INTEREST) && !inNarration(n, parties).length) {
      one(line.direction === 'in' ? byName(f.ledgers, /interest (received|income|earned)|bank interest|^interest$/) : byName(f.ledgers, /interest (paid|on loan|expense)|bank interest|^interest$/),
        'keyword', '', line.direction === 'in' ? 'Interest from the bank. Choose your interest income ledger.' : 'Interest charged by the bank. Choose your interest ledger.');
    } else if (has(n, CASH)) {
      s.type = 'Contra';
      one(cash.length > 1 ? cash.filter((l) => /^cash$/i.test(l.name)) : cash, 'transfer', '', cash.length ? 'Cash withdrawn or deposited. Choose the cash ledger.' : 'Cash withdrawn or deposited, but this company has no cash ledger.');
    } else {
      // A party's name wins: the narration may also name the party's bank. Own accounts need a word that says so.
      const party = inNarration(n, parties);
      const bank = !party.length && has(n, TRANSFER) ? inNarration(n, banks, true) : [];
      if (bank.length) { s.type = 'Contra'; one(bank, 'transfer'); }
      else one(party, 'name');
    }
    const common = s.how === 'none' && s.key ? f.shared?.get(`${line.direction}|${s.key}`) : undefined;
    if (common) {
      const placed = placeKind(common.kind, s.key, line.direction, f.ledgers, f.bank.guid, `${common.people} people on this site posted "${s.key}" to ${KIND_WORDS[common.kind]}.`);
      if (placed.type) s.type = placed.type;
      s.counterGuid = placed.counterGuid; s.how = 'shared'; s.note = placed.note;
    }
    if (!s.counterGuid && !s.note) s.note = line.direction === 'in' ? 'Choose who paid, or what it is for.' : 'Choose who was paid, or what it was for.';

    const problem = dateProblem(line.date, { company: f.company, edition: f.edition, today: f.today });
    const twin = problem ? null : findTwin(line, f, taken);
    if (problem) { s.state = 'date'; s.note = problem; }
    else if (twin) {
      taken.add(twin.guid);
      s.state = 'entered';
      s.duplicate = { type: twin.type, number: twin.number, date: twin.date };
      s.note = `Already in Tally: ${twin.type} ${twin.number ? `no. ${twin.number} ` : ''}of ${twin.date.slice(6)}/${twin.date.slice(4, 6)}.`;
    } else if (!s.counterGuid) s.state = 'needs';
    return s;
  });
}

const days = (a: string, b: string) => Math.abs(Date.UTC(+a.slice(0, 4), +a.slice(4, 6) - 1, +a.slice(6)) - Date.UTC(+b.slice(0, 4), +b.slice(4, 6) - 1, +b.slice(6))) / 864e5;
export const NEAR_DAYS = 3;

/** A voucher already in Tally for this line: the same bank ledger, the same amount the same way, within a few days. Each is used once. */
function findTwin(line: Line, f: Facts, taken: Set<string>): Voucher | null {
  const want = line.direction === 'in' ? -line.paise : line.paise; // money in is a debit to the bank, and debit is negative
  const fits = f.vouchers.filter((v) => !v.cancelled && !v.optional && !taken.has(v.guid) && days(v.date, line.date) <= NEAR_DAYS
    && v.lines?.some((l) => l.ledger === f.bank.name && l.paise === want));
  if (!fits.length) return null;
  const ref = line.reference.replace(/^0+/, '').toLowerCase();
  const byRef = ref.length >= 4 ? fits.find((v) => [v.reference, v.narration, ...(v.lines ?? []).flatMap((l) => l.bank.map((b) => b.reference))].some((x) => x?.toLowerCase().includes(ref))) : undefined;
  return byRef ?? fits.sort((a, b) => days(a.date, line.date) - days(b.date, line.date))[0];
}

/** The name-like part of a narration, as the starting point of a rule. */
export function ruleWordsOf(narration: string): string {
  // Banks put the other party's name in the first part that holds plain words: "NEFT CR-IFSC-SHARMA TRADERS-OUR NAME-UTR".
  // A run of plain words inside one part, so that the rule is found in the narration again.
  // For each part, also whether its run fills it from the start and to the end: only then can a name go on into the next part.
  const runs = narration.toUpperCase().split(/[/\-|:]+/).map((part) => {
    const tokens = part.split(/\s+/).filter(Boolean);
    let best = { words: [] as string[], from: 0 }, run: string[] = [];
    tokens.forEach((t, i) => {
      if ((/^[A-Z&.]{2,}$/.test(t) || (t === '&' && run.length)) && !RUN_NOISE.has(t.toLowerCase())) run.push(t); // "RAJ & SONS" is one name
      else run = [];
      if (run.join(' ').length > best.words.join(' ').length) best = { words: [...run], from: i - run.length + 1 };
    });
    return { words: best.words, fromStart: best.from === 0, toEnd: best.from + best.words.length === tokens.length };
  });
  // Some banks split the name itself: "UPI/ACME/TRADERS/4839…", "UPI-4839-RAVI-KUMAR". A short part, or one followed by a part of business
  // words only, is joined with the part right after it, never across a number or a bank's code, and to at most 3 words.
  const joined: string[][] = [];
  for (let i = 0; i < runs.length; i++) {
    let words = runs[i].words;
    const next = () => runs[i + 1];
    while (words.length && words.length < 3 && runs[i].toEnd && next()?.words.length && next().fromStart && !next().words.some(isBankWord)
      && (words.join(' ').length < 5 || next().words.every(isBusinessWord))) words = [...words, ...runs[++i].words];
    joined.push(words.slice(0, 3));
  }
  // A bank's code ("OKAXIS", "ICIC") is never the payee, nor business words alone.
  const names = joined.map((w) => (w.at(-1) === '&' ? w.slice(0, -1) : w)).filter((w) => w.length && !w.every(isBankWord)).map((w) => w.join(' ')).filter((r) => !tooBroad(r));
  return names.find((r) => r.length >= 5 && !/\bBANK\b/.test(r)) ?? names.sort((a, b) => b.length - a.length)[0] ?? '';
}
const RUN_NOISE = new Set(['upi', 'neft', 'imps', 'rtgs', 'cr', 'dr', 'by', 'to', 'from', 'pos', 'ach', 'nach', 'ecs', 'inb', 'mb', 'ib', 'txn', 'chq', 'clg', 'trf', 'tfr', 'ft', 'ref', 'no', 'payment', 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']);
/** Banks' names and the first letters of their IFSC codes, which follow the name in UPI and NEFT lines: never joined to a name. */
const BANK_CODES = new Set(['sbin', 'hdfc', 'icic', 'utib', 'kkbk', 'barb', 'punb', 'cnrb', 'ubin', 'ioba', 'idib', 'mahb', 'yesb', 'indb', 'fdrl', 'ratn', 'idfb', 'aubl', 'bkid', 'cbin', 'ucba', 'psib', 'jaka', 'kvbl', 'sibl', 'tmbl', 'csbk', 'dbss', 'scbl', 'hsbc', 'citi', 'ybl', 'paytm', 'okaxis', 'oksbi', 'okicici', 'okhdfcbank']);
const isBankWord = (w: string) => BANK_CODES.has(w.toLowerCase()) || BANKS.has(w.toLowerCase());

/** The payee words a line is learned by: the same words a rule would start from. */
export function keyOf(narration: string) {
  const k = ruleText(ruleWordsOf(narration));
  return k.length >= 3 && !tooBroad(k) ? k : '';
}

/** Text as rules compare it: capitals, and letters and digits only, so "SHARMA TRADERS" is found in "-SHARMA TRADERS-". */
export const ruleText = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

/** What a line is sent as to /api/entries/prepare, the same as a receipt, payment or contra typed in its form. The reference goes in the
 * narration: it may be a cheque number, so it is not sent as a NEFT reference. */
export function entryBody(l: Pick<Suggested, 'type' | 'counterGuid' | 'date' | 'paise' | 'direction' | 'narration' | 'reference'>, to: { companyGuid: string; bankGuid: string; contraGuid: string }) {
  const amount = (l.paise / 100).toFixed(2);
  const narration = `${l.narration}${l.reference && !l.narration.includes(l.reference) ? ` (Ref ${l.reference})` : ''}`.slice(0, 500);
  if (l.type !== 'Contra') return { type: l.type, companyGuid: to.companyGuid, date: l.date, partyGuid: l.counterGuid, accountGuid: to.bankGuid, amount, narration, neftReference: '', bills: [] };
  const [dr, cr] = l.direction === 'in' ? [to.bankGuid, l.counterGuid] : [l.counterGuid, to.bankGuid];
  return {
    type: 'Voucher', companyGuid: to.companyGuid, typeGuid: to.contraGuid, date: l.date, narration, partyGuid: '', accountGuid: '', reference: '', bill: '', tracking: '', dueDate: '', items: [],
    lines: [{ ledgerGuid: dr, side: 'Dr', amount, less: false }, { ledgerGuid: cr, side: 'Cr', amount, less: false }],
  };
}
