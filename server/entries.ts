// What makes a receipt or payment safe to send. Tally keeps bad entries as exceptions, so everything is checked here first (R5, R10).
import { partySign, type EntryMessage, type EntryType } from './tally/catalog.ts';
import type { Bill, Company, Ledger, Voucher } from './tally/client.ts';

export type Edition = 'education' | 'full';
/** Education mode refuses every other day. Tried on a real one: 1, 2 and 31 accepted, 10 refused. */
export const EDUCATION_DAYS = [1, 2, 31];
export const allowedOn = (edition: Edition, date: string) => edition === 'full' || EDUCATION_DAYS.includes(Number(date.slice(6)));

/** Today, or the last day before it that this version accepts. */
export function latestAllowed(edition: Edition, today: string) {
  const d = new Date(`${today.slice(0, 4)}-${today.slice(4, 6)}-${today.slice(6)}T00:00:00Z`);
  const show = () => d.toISOString().slice(0, 10).replaceAll('-', '');
  while (!allowedOn(edition, show())) d.setUTCDate(d.getUTCDate() - 1);
  return show();
}

export type EntryInput = {
  type: EntryType; companyGuid: string; date: string; partyGuid: string; accountGuid: string; amount: string; narration: string;
  neftReference: string; bills: { name: string; type: 'Agst Ref' | 'New Ref'; amount: string }[];
  /** The day the bank showed it (Bank Date), blank when not reconciled. Optional, so forms from before it still read. */
  bankDate?: string;
};
export type Issue = { field: string; level: 'error' | 'warning'; message: string };
export type Facts = {
  company: Company; ledgers: Ledger[]; sameDay: Voucher[]; edition: Edition; today: string;
  /** Bills this entry may settle, and open bills on the other side, whose references are also taken. */
  bills: Bill[]; otherBills: Bill[];
};

const MAX_PAISE = 10_000_000_000_00; // 1,000 crore: far above a real entry, far below rounding trouble

export function parseAmount(s: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s.trim().replace(/,/g, ''));
  if (!m) return null;
  const p = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return p > 0 && p <= MAX_PAISE ? p : null;
}

export function isDate(s: string) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10).replaceAll('-', '') === s;
}

export const str = (x: unknown) => (typeof x === 'string' ? x : '');
export const clean = (x: unknown) => str(x).replace(/\s+/g, ' ').trim();
export const hasControl = (s: string) => /[\u0000-\u001f\u007f]/.test(s);

/** Accepts only the known fields, whoever filled the form in. */
export function readInput(x: any): EntryInput {
  if (x?.type !== 'Receipt' && x?.type !== 'Payment') throw new SyntaxError('unknown entry type');
  return {
    type: x.type,
    companyGuid: str(x?.companyGuid), date: str(x?.date), partyGuid: str(x?.partyGuid), accountGuid: str(x?.accountGuid),
    amount: str(x?.amount), narration: clean(x?.narration), neftReference: clean(x?.neftReference), bankDate: str(x?.bankDate),
    bills: (Array.isArray(x?.bills) ? x.bills.slice(0, 100) : []).map((b: any) => ({
      name: clean(b?.name), type: b?.type === 'New Ref' ? 'New Ref' : 'Agst Ref', amount: str(b?.amount),
    })),
  };
}

/** What is wrong with a voucher date, if anything. */
export function dateProblem(date: string, f: { company: Company; edition: Edition; today: string }) {
  if (!isDate(date)) return 'Enter a valid date.';
  if (date < f.company.booksFrom) return 'This is before the company\'s books begin.';
  if (date > f.today) return 'Future dates are not supported yet.';
  return allowedOn(f.edition, date) ? '' : 'Education mode only accepts the 1st, 2nd and 31st. If your Tally is licensed, change this in Settings.';
}

export function checkEntry(input: EntryInput, f: Facts): { message: EntryMessage | null; issues: Issue[] } {
  const issues: Issue[] = [];
  const receipt = input.type === 'Receipt';
  const error = (field: string, message: string) => { issues.push({ field, level: 'error', message }); };
  const warn = (field: string, message: string) => { issues.push({ field, level: 'warning', message }); };

  const wrongDate = dateProblem(input.date, f);
  if (wrongDate) error('date', wrongDate);

  const amount = parseAmount(input.amount);
  if (amount === null) error('amount', 'Enter an amount above zero, with at most two decimals.');

  const party = f.ledgers.find((l) => l.guid === input.partyGuid && l.guid);
  if (!party) error('party', receipt ? 'Choose who paid.' : 'Choose who or what was paid.');
  else if (party.kind !== 'other') error('party', 'Choose a party, not a cash or bank ledger. Use a contra for transfers.');
  else if (party.group === 'Primary') error('party', 'This built-in ledger cannot be used here.');

  const account = f.ledgers.find((l) => l.guid === input.accountGuid && l.guid);
  if (!account) error('account', receipt ? 'Choose where the money was received.' : 'Choose where the money was paid from.');
  else if (account.kind === 'other') error('account', 'Choose a cash or bank ledger.');

  if (input.narration.length > 500 || hasControl(input.narration)) error('narration', 'Keep the narration under 500 plain characters.');

  if (input.neftReference) {
    if (account && account.kind !== 'bank') error('neftReference', 'Only a bank entry can have a NEFT reference.');
    if (!/^[A-Za-z0-9/-]{1,30}$/.test(input.neftReference)) error('neftReference', 'Use up to 30 letters, digits, / or -.');
  }

  const bills: EntryMessage['bills'] = [];
  if (input.bills.length && party && !party.billWise) error('bills', 'This party does not keep bill-by-bill balances.');
  const open = new Map(f.bills.filter((b) => b.party === party?.name).map((b) => [b.name, b.due]));
  const seen = new Set<string>();
  for (const b of input.bills) {
    const p = parseAmount(b.amount);
    if (!b.name || b.name.length > 50 || hasControl(b.name)) { error('bills', 'Every bill needs a short reference.'); continue; }
    if (p === null) { error('bills', `Enter an amount for ${b.name}.`); continue; }
    if (seen.has(b.name.toLowerCase())) { error('bills', `${b.name} is listed twice.`); continue; }
    seen.add(b.name.toLowerCase());
    if (b.type === 'Agst Ref' && p > (open.get(b.name) ?? 0)) {
      error('bills', open.has(b.name) ? `More than what is due on ${b.name}.` : `${b.name} is not an open bill for this party.`);
    }
    if (b.type === 'New Ref' && [...f.bills, ...f.otherBills].some((o) => o.party === party?.name && o.name.toLowerCase() === b.name.toLowerCase())) error('bills', `${b.name} is already an open bill.`);
    bills.push({ name: b.name, type: b.type, paise: p });
  }
  if (input.bills.length && amount !== null && bills.reduce((s, b) => s + b.paise, 0) !== amount) {
    error('bills', 'The bill amounts must add up to the total amount.');
  }

  if (party && amount !== null) {
    const twin = f.sameDay.find((v) => v.type === input.type && v.total === amount && v.lines?.some((l) => l.ledger === party.name));
    if (twin) warn('amount', `${input.type} ${twin.number || 'without a number'} has the same party, date and amount. Check that this is not a duplicate.`);
  }

  const bankDate = input.bankDate ?? '';
  if (bankDate) {
    // Tally drops a Bank Date on a day Education mode refuses, and with it any before, while saying "altered" (R31).
    if (!isDate(bankDate)) error('bankDate', 'Enter a valid bank date.');
    else if (bankDate > f.today) error('bankDate', 'The bank date cannot be in the future.');
    else if (bankDate < f.company.booksFrom) error('bankDate', 'The bank date is before the company\'s books begin.');
    else if (!allowedOn(f.edition, bankDate)) error('bankDate', 'Education mode only keeps a bank date on the 1st, 2nd or 31st. If your Tally is licensed, change this in Settings.');
  }

  if (issues.some((i) => i.level === 'error')) return { message: null, issues };
  return {
    issues,
    message: {
      type: input.type, date: input.date, party: party!.name, account: account!.name, paise: amount!, narration: input.narration,
      neftReference: input.neftReference || null, bills, bankDate: bankDate || null,
    },
  };
}

/** Every approved value, compared with what Tally stored (R13). An empty list means they match. */
export function differences(m: EntryMessage, v: Voucher): string[] {
  const out: string[] = [];
  const sign = partySign(m.type);
  const same = (what: string, want: unknown, got: unknown) => {
    if (want !== got) out.push(`${what}: approved ${want === '' ? 'blank' : want}, Tally has ${got === '' ? 'blank' : got}`);
  };
  same('Type', m.type, v.type);
  same('Date', m.date, v.date);
  same('Narration', m.narration, v.narration);
  if (!v.lines) return [...out, 'The amounts could not be read'];
  const show = (lines: { ledger: string; paise: number }[]) =>
    lines.map((l) => `${l.ledger} ${(l.paise / 100).toFixed(2)}`).sort().join(', ');
  same('Lines', show([{ ledger: m.party, paise: sign * m.paise }, { ledger: m.account, paise: -sign * m.paise }]), show(v.lines));
  const showBills = (bills: { name: string; type: string; paise: number }[]) =>
    bills.map((b) => `${b.name} ${b.type} ${(b.paise / 100).toFixed(2)}`).sort().join(', ');
  if (m.bills.length) same('Bills', showBills(m.bills.map((b) => ({ ...b, paise: sign * b.paise }))), showBills(v.lines.flatMap((l) => l.bills)));
  const bank = v.lines.flatMap((l) => l.bank);
  if (m.neftReference) same('Bank details', `NEFT ${m.neftReference}`, bank.map((b) => `${b.mode} ${b.reference}`).join(', '));
  same('Bank date', m.bankDate ?? '', bank.map((b) => b.bankDate).filter(Boolean).join(', ')); // R31: a refused one is gone, though Tally said "altered"
  return out;
}
