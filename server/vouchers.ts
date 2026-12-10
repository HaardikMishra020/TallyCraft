// Every voucher type other than the simple receipt and payment: what each one needs, and what makes it safe to send.
import { allowedOn, clean, dateProblem, hasControl, isDate, parseAmount, str, type Edition, type Issue } from './entries.ts';
import type { Base, ItemLine, VoucherMessage } from './tally/catalog.ts';
import type { Bill, Company, Ledger, Setup, Voucher, VoucherType } from './tally/client.ts';

type Kind =
  /** Debit and credit lines. `money`: which side cash and bank ledgers belong on. */
  | { form: 'lines'; money: 'only' | 'none' | 'any' | 'debit' | 'credit' }
  /** A party, goods and other ledgers. `sign` is Tally's sign of the goods: positive when they are credited. */
  | { form: 'invoice'; sign: 1 | -1; party: string; bill: 'new' | 'against' | null; owed: 'Receipt' | 'Payment'; goods?: 'order' | 'note' | 'rejection' }
  /** Goods used up and goods made or moved. No ledgers. */
  | { form: 'stock' };

export const KINDS: Record<Base, Kind> = {
  Contra: { form: 'lines', money: 'only' },
  Journal: { form: 'lines', money: 'none' },
  Memorandum: { form: 'lines', money: 'any' },
  Receipt: { form: 'lines', money: 'debit' },
  Payment: { form: 'lines', money: 'credit' },
  Sales: { form: 'invoice', sign: 1, party: 'Sold to', bill: 'new', owed: 'Receipt' },
  Purchase: { form: 'invoice', sign: -1, party: 'Bought from', bill: 'new', owed: 'Payment' },
  'Credit Note': { form: 'invoice', sign: -1, party: 'Credit given to', bill: 'against', owed: 'Receipt' },
  'Debit Note': { form: 'invoice', sign: 1, party: 'Debited to', bill: 'against', owed: 'Payment' },
  'Sales Order': { form: 'invoice', sign: 1, party: 'Ordered by', bill: null, owed: 'Receipt', goods: 'order' },
  'Purchase Order': { form: 'invoice', sign: -1, party: 'Ordered from', bill: null, owed: 'Payment', goods: 'order' },
  'Delivery Note': { form: 'invoice', sign: 1, party: 'Delivered to', bill: null, owed: 'Receipt', goods: 'note' },
  'Receipt Note': { form: 'invoice', sign: -1, party: 'Received from', bill: null, owed: 'Payment', goods: 'note' },
  'Rejections In': { form: 'invoice', sign: -1, party: 'Returned by', bill: null, owed: 'Receipt', goods: 'rejection' },
  'Rejections Out': { form: 'invoice', sign: 1, party: 'Returned to', bill: null, owed: 'Payment', goods: 'rejection' },
  'Stock Journal': { form: 'stock' },
};
export const kindOf = (base: string): Kind | undefined => (Object.hasOwn(KINDS, base) ? KINDS[base as Base] : undefined);

const NOT_HERE: Record<string, string> = {
  'Physical Stock': 'Tally refused this type when it was tried from outside. Enter it in Tally.',
  'Reversing Journal': 'It needs an "applicable up to" date, which has not been tried yet. Enter it in Tally.',
};
/** Why a voucher of this type cannot be made here, or nothing. */
export function typeProblem(t: VoucherType): string {
  if (!kindOf(t.base)) return NOT_HERE[t.base] ?? 'Needs payroll or job work details that this app does not have. Enter it in Tally.';
  if (!t.active) return 'Switched off in Tally. Turn it on there, and it appears here by itself.';
  if (t.numbering === 'Manual') return 'Its numbers are typed by hand. Enter it in Tally.';
  return '';
}

export type VoucherInput = {
  type: 'Voucher'; companyGuid: string; typeGuid: string; date: string; narration: string;
  /** For debit and credit lines `side` counts. On an invoice, `less` takes the amount off. */
  lines: { ledgerGuid: string; side: 'Dr' | 'Cr'; amount: string; less: boolean }[];
  partyGuid: string; accountGuid: string; reference: string; bill: string; tracking: string; dueDate: string;
  items: { itemGuid: string; quantity: string; rate: string; godownGuid: string; side: 'in' | 'out' }[];
};
export type VoucherFacts = {
  company: Company; ledgers: Ledger[]; setup: Setup; sameDay: Voucher[]; edition: Edition; today: string;
  /** Open bills on the side this voucher deals with, and on the other. */
  bills: Bill[]; otherBills: Bill[];
};

const MAX_ROWS = 100;
const rowsOf = (x: unknown): any[] => {
  if (!Array.isArray(x)) return [];
  if (x.length > MAX_ROWS) throw new SyntaxError('too many lines'); // never leave some out silently
  return x;
};

export function readVoucher(x: any): VoucherInput {
  return {
    type: 'Voucher', companyGuid: str(x?.companyGuid), typeGuid: str(x?.typeGuid), date: str(x?.date), narration: clean(x?.narration),
    lines: rowsOf(x?.lines).map((l) => ({ ledgerGuid: str(l?.ledgerGuid), side: l?.side === 'Cr' ? 'Cr' : 'Dr', amount: str(l?.amount), less: l?.less === true })),
    partyGuid: str(x?.partyGuid), accountGuid: str(x?.accountGuid), reference: clean(x?.reference), bill: clean(x?.bill), tracking: clean(x?.tracking), dueDate: str(x?.dueDate),
    items: rowsOf(x?.items).map((i) => ({ itemGuid: str(i?.itemGuid), quantity: str(i?.quantity), rate: str(i?.rate), godownGuid: str(i?.godownGuid), side: i?.side === 'out' ? 'out' : 'in' })),
  };
}

/** A quantity as Tally writes it, and its value in paise. Null when it has more decimals than the unit allows: Tally would round it (R18). */
export function itemValue(quantity: string, rate: string, decimals: number): { quantity: string; rate: number; paise: number } | null {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(quantity.trim().replace(/,/g, ''));
  const r = parseAmount(rate);
  const part = (m?.[2] ?? '').replace(/0+$/, '');
  if (!m || r === null || part.length > decimals) return null;
  const scale = 10n ** BigInt(part.length);
  const q = BigInt(m[1] + part);
  if (q === 0n) return null;
  const paise = Number((2n * q * BigInt(r) + scale) / (2n * scale)); // half a paisa goes up
  return paise > 0 && paise <= 10_000_000_000_00 ? { quantity: `${BigInt(m[1])}${part && `.${part}`}`, rate: r, paise } : null;
}

export function checkVoucher(input: VoucherInput, f: VoucherFacts): { message: VoucherMessage | null; issues: Issue[] } {
  const issues: Issue[] = [];
  const error = (field: string, message: string) => { issues.push({ field, level: 'error', message }); };
  const warn = (field: string, message: string) => { issues.push({ field, level: 'warning', message }); };
  const type = f.setup.types.find((t) => t.guid && t.guid === input.typeGuid);
  const kind = type && kindOf(type.base);
  const closed = !type ? 'This voucher type is no longer in Tally.' : typeProblem(type);
  if (!type || !kind || closed) { error('type', closed); return { message: null, issues }; }

  const wrongDate = dateProblem(input.date, f);
  if (wrongDate) error('date', wrongDate);
  if (input.narration.length > 500 || hasControl(input.narration)) error('narration', 'Keep the narration under 500 plain characters.');
  const short = (field: string, s: string, what: string) => { if (s.length > 50 || hasControl(s)) error(field, `Keep the ${what} under 50 plain characters.`); };
  const ledger = (guid: string) => f.ledgers.find((l) => l.guid && l.guid === guid);

  const m: VoucherMessage = {
    type: 'Voucher', base: type.base as Base, typeName: type.name, date: input.date, narration: input.narration, party: null, reference: '', tracking: '', dueDate: '',
    paise: 0, lines: [], items: [], bill: null,
  };

  if (kind.form === 'lines') {
    const sides = new Map<string, string>();
    input.lines.forEach((l, i) => {
      const led = ledger(l.ledgerGuid);
      const p = parseAmount(l.amount);
      const at = `lines.${i}`;
      if (!led) error(at, 'Choose a ledger.');
      else if (led.group === 'Primary') error(at, 'This built-in ledger cannot be used here.');
      else if (kind.money === 'only' && led.kind === 'other') error(at, 'A contra only moves money between cash and bank ledgers.');
      else if (kind.money === 'none' && led.kind !== 'other') error(at, 'Cash and bank ledgers do not go in a journal. Use a receipt, payment or contra.');
      else if (sides.has(led.name)) error(at, sides.get(led.name) === l.side ? `${led.name} is already on another line. Put the amounts together.` : `${led.name} is on both sides.`);
      else if (p === null) error(at, 'Enter an amount above zero, with at most two decimals.');
      if (led) sides.set(led.name, l.side);
      if (led && p !== null) m.lines.push({ ledger: led.name, paise: l.side === 'Dr' ? -p : p });
      if (led?.billWise) warn(at, `${led.name} keeps its balance bill by bill. This amount is saved on account, not against a bill.`);
    });
    const sum = (sign: number) => m.lines.reduce((s, l) => s + Math.max(0, sign * l.paise), 0);
    if (!input.lines.some((l) => l.side === 'Dr') || !input.lines.some((l) => l.side === 'Cr')) error('lines', 'Add at least one debit and one credit.');
    else if (!issues.some((i) => i.level === 'error' && i.field.startsWith('lines')) && sum(-1) !== sum(1)) error('lines', 'The debits and credits must be equal.');
    if (kind.money === 'debit' || kind.money === 'credit') {
      const side = kind.money === 'debit' ? 'Dr' : 'Cr';
      if (!input.lines.some((l) => l.side === side && ledger(l.ledgerGuid) && ledger(l.ledgerGuid)!.kind !== 'other')) error('lines', `Put a cash or bank ledger on the ${kind.money} side.`);
    }
    m.paise = sum(-1);
  }

  const goods = (side: (i: VoucherInput['items'][number]) => 1 | -1, account: string | null) => input.items.forEach((i, n) => {
    const at = `items.${n}`;
    const item = f.setup.items.find((x) => x.guid && x.guid === i.itemGuid);
    const only = f.setup.godowns.length === 1 ? f.setup.godowns[0] : undefined;
    const godown = f.setup.godowns.find((g) => g.guid && g.guid === i.godownGuid) ?? (i.godownGuid ? undefined : only);
    if (!item) return error(at, 'Choose a stock item.');
    if (item.problem) return error(at, `${item.name} cannot be used here. ${item.problem}`);
    if (!godown) return error(at, 'Choose a godown.');
    const v = itemValue(i.quantity, i.rate, item.decimals);
    if (!v) return error(at, `Enter a quantity with ${item.decimals ? `at most ${item.decimals} decimals` : 'no decimals'}, and a rate with at most 2.`);
    const line: ItemLine = { item: item.name, unit: item.unit, quantity: v.quantity, rate: v.rate, paise: side(i) * v.paise, godown: godown.name, account };
    m.items.push(line);
  });

  if (kind.form === 'invoice') {
    const party = ledger(input.partyGuid);
    const noLedgers = kind.goods === 'rejection';
    if (!party) error('party', 'Choose the party.');
    else if (party.group === 'Primary') error('party', 'This built-in ledger cannot be used here.');
    else m.party = party.name;
    const account = ledger(input.accountGuid);
    if (kind.goods && !input.items.length) error('items', 'Add at least one stock item.');
    if (input.items.length && !noLedgers) {
      if (!account) error('account', 'Choose the ledger the goods are booked to.');
      else if (account.kind !== 'other' || account.group === 'Primary' || account === party) error('account', 'Choose a sales or purchase ledger.');
    }
    goods(() => kind.sign, noLedgers ? null : account?.name ?? null);
    const seen = new Set<string>([party?.name ?? '', input.items.length ? account?.name ?? '' : ''].filter(Boolean));
    if (!noLedgers) {
      input.lines.forEach((l, i) => {
        const led = ledger(l.ledgerGuid);
        const p = parseAmount(l.amount);
        const at = `lines.${i}`;
        if (!led) error(at, 'Choose a ledger.');
        else if (led.kind !== 'other' || led.group === 'Primary') error(at, 'Choose a ledger other than cash or bank.');
        else if (seen.has(led.name)) error(at, `${led.name} is already used in this voucher.`);
        else if (p === null) error(at, 'Enter an amount above zero, with at most two decimals.');
        if (led) seen.add(led.name);
        if (led && p !== null) m.lines.push({ ledger: led.name, paise: kind.sign * (l.less ? -p : p) });
      });
      if (!input.items.length && !input.lines.length) error('lines', 'Add at least one line.');
    }
    const total = kind.sign * [...m.items, ...m.lines].reduce((s, l) => s + l.paise, 0);
    if (total <= 0 && !issues.some((i) => i.level === 'error')) error('lines', 'The total must be above zero.');
    m.paise = total;
    if (party && !noLedgers) m.lines.unshift({ ledger: party.name, paise: -kind.sign * total });

    short('reference', input.reference, 'reference');
    m.reference = input.reference;
    if (kind.goods) {
      short('tracking', input.tracking, 'number');
      if (!input.tracking) error('tracking', kind.goods === 'order' ? 'Enter the order number.' : 'Enter the note number. The invoice is linked to it later.');
      m.tracking = input.tracking;
      if (kind.goods === 'order') {
        if (!isDate(input.dueDate) || input.dueDate < input.date) error('dueDate', 'Enter the day it is due, on or after the order date.');
        else if (!allowedOn(f.edition, input.dueDate)) error('dueDate', 'Education mode only accepts the 1st, 2nd and 31st here too.');
        m.dueDate = input.dueDate;
        m.reference = input.tracking; // Tally refuses an order whose reference is not its number (R19)
      }
    }
    if (kind.bill && input.bill) {
      short('bill', input.bill, 'bill reference');
      const same = (b: Bill) => b.party === party?.name && b.name.toLowerCase() === input.bill.toLowerCase();
      if (party && !party.billWise) error('bill', 'This party does not keep bill-by-bill balances.');
      else if (kind.bill === 'new') {
        if ([...f.bills, ...f.otherBills].some(same)) error('bill', `${input.bill} is already an open bill.`);
        m.bill = { name: input.bill, type: 'New Ref' };
      } else {
        const open = f.bills.find((b) => b.party === party?.name && b.name === input.bill);
        if (!open) error('bill', `${input.bill} is not an open bill for this party.`);
        else if (total > open.due) error('bill', `More than what is due on ${input.bill}.`);
        m.bill = { name: input.bill, type: 'Agst Ref' };
      }
    } else if (kind.bill && party?.billWise) {
      warn('bill', `${party.name} keeps its balance bill by bill. Without a bill reference, this is saved on account.`);
    }
    if (f.company.gst && kind.bill) {
      const taxed = input.lines.some((l) => ledger(l.ledgerGuid)?.builtIn === 'Duties & Taxes');
      warn('gst', `${taxed ? 'The tax is saved exactly as you typed it. Neither this app nor Tally checks it' : 'No GST is included. Neither this app nor Tally adds it'}, and no GST details are sent, so check this voucher in Tally before filing returns.`);
    }
    const twin = party && f.sameDay.find((v) => v.type === type.name && v.total === total && v.party === party.name);
    if (twin) warn('lines', `${type.name} ${twin.number || 'without a number'} has the same party, date and amount. Check that this is not a duplicate.`);
  }

  if (kind.form === 'stock') {
    if (!input.items.length) error('items', 'Add at least one stock item.');
    goods((i) => (i.side === 'in' ? -1 : 1), null);
    const worth = (sign: number) => m.items.reduce((s, i) => s + Math.max(0, sign * i.paise), 0);
    m.paise = Math.max(worth(1), worth(-1));
    if (m.items.some((i) => i.paise > 0) && m.items.some((i) => i.paise < 0) && worth(1) !== worth(-1)) warn('items', 'The goods used and the goods made have different values. The difference changes your stock value.');
  }
  if (kind.form === 'lines') {
    const key = (lines: { ledger: string; paise: number }[]) => lines.map((l) => `${l.ledger} ${l.paise}`).sort().join('|');
    const twin = f.sameDay.find((v) => v.type === type.name && v.lines && key(v.lines) === key(m.lines));
    if (twin) warn('lines', `${type.name} ${twin.number || 'without a number'} has the same lines and date. Check that this is not a duplicate.`);
  }
  if (type.base === 'Memorandum' || type.optional) warn('type', 'Tally keeps this type out of the accounts until you convert it there.');

  return { message: issues.some((i) => i.level === 'error') ? null : m, issues };
}

/** Every approved value, compared with what Tally stored (R13). */
export function voucherDifferences(m: VoucherMessage, v: Voucher): string[] {
  const out: string[] = [];
  const same = (what: string, want: string, got: string) => { if (want !== got) out.push(`${what}: approved ${want || 'blank'}, Tally has ${got || 'blank'}`); };
  same('Type', m.typeName, v.type);
  same('Date', m.date, v.date);
  same('Narration', m.narration, v.narration);
  if (m.party) same('Party', m.party, v.party);
  same('Reference', m.reference, v.reference);
  if (!v.lines || !v.items) return [...out, 'The amounts could not be read'];
  const rupees = (p: number) => (p / 100).toFixed(2);
  // Tally may join lines of one ledger, so each ledger is compared by its total.
  const totals = (lines: { ledger: string; paise: number }[]) => {
    const by = new Map<string, number>();
    for (const l of lines) by.set(l.ledger, (by.get(l.ledger) ?? 0) + l.paise);
    return [...by].map(([name, p]) => `${name} ${rupees(p)}`).sort().join(', ');
  };
  same('Lines', totals([...m.lines, ...m.items.flatMap((i) => (i.account ? [{ ledger: i.account, paise: i.paise }] : []))]), totals(v.lines));
  const measure = (s: string) => { const x = /^([\d,.]+)\s*(.*)$/.exec(s); return x ? `${Number(x[1].replace(/,/g, ''))} ${x[2]}` : s; };
  const price = (s: string) => { const [a, unit] = s.split('/'); return `${Number(a.replace(/,/g, '')).toFixed(2)}/${unit ?? ''}`; };
  same('Items',
    m.items.map((i) => `${i.item} ${measure(`${i.quantity} ${i.unit}`)} at ${price(`${rupees(i.rate)}/${i.unit}`)} = ${rupees(i.paise)}, ${i.godown}${m.tracking && `, ${m.tracking}`}`).sort().join('; '),
    v.items.map((i) => `${i.item} ${measure(i.quantity)} at ${price(i.rate)} = ${rupees(i.paise)}, ${i.godown}${i.tracking && `, ${i.tracking}`}`).sort().join('; '));
  if (m.bill) {
    same('Bill', `${m.bill.name} ${m.bill.type} ${rupees(m.lines[0].paise)}`,
      v.lines.flatMap((l) => l.bills).map((b) => `${b.name} ${b.type} ${rupees(b.paise)}`).join(', '));
  }
  return out;
}
