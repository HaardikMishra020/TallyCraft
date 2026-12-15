// Opening a saved voucher in a form, and what a change to a record is compared with (R8, R21).
import { differences, str, type EntryInput } from './entries.ts';
import type { EntryMessage, EntryType, MasterMessage, VoucherMessage } from './tally/catalog.ts';
import type { Ledger, Setup, Voucher, VoucherLine } from './tally/client.ts';
import { kindOf, typeProblem, voucherDifferences, type VoucherInput } from './vouchers.ts';

/** The exact version of a record that a person looked at. A ledger has no voucher number, so `masterId` is 0. */
export type Target = { guid: string; masterId: number; alterId: number };
export function readTarget(x: any): Target | null {
  if (x === undefined || x === null) return null;
  const whole = (n: unknown) => { if (!Number.isSafeInteger(n) || (n as number) < 0) throw new SyntaxError('not a record'); return n as number; };
  if (!str(x.guid)) throw new SyntaxError('not a record');
  return { guid: str(x.guid), masterId: whole(x.masterId), alterId: whole(x.alterId) };
}
export const targetOf = (v: Voucher): Target => ({ guid: v.guid, masterId: v.masterId, alterId: v.alterId });

export type Removal = 'Cancel' | 'Delete';
export type RemovalInput = { type: Removal; companyGuid: string };
/** What is about to go, as it was when it was approved. */
export type RemovalMessage = { type: Removal; typeName: string; number: string; date: string; party: string; narration: string; paise: number; lines: { ledger: string; paise: number }[]; items: string[] };
export const removalOf = (type: Removal, v: Voucher): RemovalMessage => ({
  type, typeName: v.type, number: v.number, date: v.date, party: v.party, narration: v.narration, paise: v.total ?? 0,
  lines: (v.lines ?? []).map((l) => ({ ledger: l.ledger, paise: l.paise })), items: (v.items ?? []).map((i) => `${i.item}, ${i.quantity}`),
});

type EntryForm = Omit<EntryInput, 'type' | 'companyGuid'>;
type VoucherForm = Omit<VoucherInput, 'type' | 'companyGuid' | 'typeGuid'>;
export type Opened =
  | { type: EntryType; form: EntryForm; message: EntryMessage }
  | { type: 'Voucher'; typeGuid: string; form: VoucherForm; message: VoucherMessage };

const plain = (p: number) => (Math.abs(p) / 100).toFixed(2);

/**
 * A saved voucher as the form that would make it. A problem instead, when the form could not hold all of it:
 * Tally replaces the lines as a whole, so whatever the form leaves out would be lost.
 */
export function openVoucher(v: Voucher, f: { ledgers: Ledger[]; setup: Setup }): { opened: Opened | null; problem: string } {
  const no = (problem: string) => ({ opened: null, problem });
  const type = f.setup.types.find((t) => t.name === v.type);
  if (!type) return no('Its voucher type is no longer in Tally.');
  const closed = typeProblem(type);
  const kind = kindOf(type.base);
  if (closed || !kind) return no(closed);
  if (v.cancelled) return no('It is cancelled, so nothing is left in it to change.');
  if (!v.lines || !v.items) return no('Its amounts could not be read. Change it in Tally.');
  if (v.extras.length) return no(`It has ${v.extras.join(' and ')}, which would be lost here. Change it in Tally.`);
  const ledger = (name: string) => f.ledgers.find((l) => l.name === name);
  if (v.lines.some((l) => !ledger(l.ledger))) return no('One of its ledgers could not be found. Change it in Tally.');
  const bills = v.lines.flatMap((l) => l.bills);
  const bank = v.lines.flatMap((l) => l.bank);

  if (!type.own && (type.base === 'Receipt' || type.base === 'Payment') && v.lines.length === 2 && !v.items.length && !v.reference) {
    const receipt = type.base === 'Receipt';
    const account = v.lines.find((l) => (receipt ? l.paise < 0 : l.paise > 0));
    const party = v.lines.find((l) => l !== account);
    if (account && party && ledger(account.ledger)!.kind !== 'other' && account.paise === -party.paise) {
      // NEFT details, or plain ones of the type "Others" that only hold a Bank Date (R31), are what this app writes; anything else would be lost.
      const plainBank = (b: VoucherLine['bank'][number]) => b.mode === 'NEFT' || (b.kind === 'Others' && !b.mode && !b.reference);
      if (account.bills.length || party.bank.length || bank.length > 1 || !bank.every(plainBank)) return no('It has bank details this app cannot show. Change it in Tally.');
      if (party.bills.some((b) => b.type !== 'Agst Ref' && b.type !== 'New Ref')) return no('It has an advance, which this app cannot show. Change it in Tally.');
      const message: EntryMessage = {
        type: receipt ? 'Receipt' : 'Payment', date: v.date, party: party.ledger, account: account.ledger, paise: Math.abs(party.paise), narration: v.narration,
        neftReference: bank[0]?.mode === 'NEFT' ? bank[0].reference || null : null, bills: party.bills.map((b) => ({ name: b.name, type: b.type as 'Agst Ref' | 'New Ref', paise: Math.abs(b.paise) })),
        bankDate: bank[0]?.bankDate || null,
      };
      if (differences(message, v).length) return no('It has details this app cannot show. Change it in Tally.');
      return { problem: '', opened: {
        type: message.type, message, form: {
          // Cash paid to cash is a mistake, so the party is left open for the right one.
          date: v.date, partyGuid: ledger(party.ledger)!.kind === 'other' ? ledger(party.ledger)!.guid : '', accountGuid: ledger(account.ledger)!.guid, amount: plain(party.paise),
          narration: v.narration, neftReference: message.neftReference ?? '', bills: message.bills.map((b) => ({ name: b.name, type: b.type, amount: plain(b.paise) })),
          bankDate: message.bankDate ?? '',
        },
      } };
    }
  }

  if (bank.length) return no('It has bank details, which this form cannot show. Change it in Tally.');
  const message: VoucherMessage = {
    type: 'Voucher', base: type.base as VoucherMessage['base'], typeName: type.name, date: v.date, narration: v.narration, party: null, reference: v.reference, tracking: '', dueDate: '',
    paise: 0, lines: v.lines.map((l) => ({ ledger: l.ledger, paise: l.paise })), items: [], bill: null,
  };
  const form: VoucherForm = { date: v.date, narration: v.narration, lines: [], partyGuid: '', accountGuid: '', reference: '', bill: '', tracking: '', dueDate: '', items: [] };
  for (const i of v.items) {
    const item = f.setup.items.find((x) => x.name === i.item);
    const godown = f.setup.godowns.find((x) => x.name === i.godown);
    const q = /^([\d,]+(?:\.\d+)?)\s+(.+)$/.exec(i.quantity);
    const r = /^([\d,]+(?:\.\d{1,2}0*)?)\/(.+)$/.exec(i.rate);
    if (!item || !godown || !q || !r || q[2] !== item.unit || r[2] !== item.unit) return no('Its goods have details this app cannot show. Change it in Tally.');
    const quantity = q[1].replace(/,/g, '');
    const rate = Math.round(Number(r[1].replace(/,/g, '')) * 100);
    message.items.push({ item: i.item, unit: item.unit, quantity, rate, paise: i.paise, godown: i.godown, account: i.account || null });
    form.items.push({ itemGuid: item.guid, quantity, rate: plain(rate), godownGuid: godown.guid, side: i.paise < 0 ? 'in' : 'out' });
  }

  if (kind.form === 'lines') {
    if (bills.length) return no('Its lines are matched to bills, which this form cannot show. Change it in Tally.');
    if (v.items.length || v.reference) return no('It has details this form cannot show. Change it in Tally.');
    form.lines = v.lines.map((l) => ({ ledgerGuid: ledger(l.ledger)!.guid, side: l.paise < 0 ? 'Dr' : 'Cr', amount: plain(l.paise), less: false }));
    message.paise = v.total ?? 0;
  } else if (kind.form === 'stock') {
    if (v.lines.length || v.reference) return no('It has details this form cannot show. Change it in Tally.');
    const worth = (sign: number) => message.items.reduce((s, i) => s + Math.max(0, sign * i.paise), 0);
    message.paise = Math.max(worth(1), worth(-1));
  } else {
    const party = ledger(v.party);
    const accounts = [...new Set(message.items.map((i) => i.account))];
    if (!party || accounts.length > 1) return no('It has details this form cannot show. Change it in Tally.');
    const account = accounts[0] ? ledger(accounts[0]) : undefined;
    const goods = message.items.reduce((s, i) => s + i.paise, 0);
    const rest = v.lines.filter((l) => l.ledger !== party.name && l.ledger !== account?.name);
    const own = v.lines.filter((l) => l.ledger === party.name);
    const booked = v.lines.filter((l) => l.ledger === account?.name).reduce((s, l) => s + l.paise, 0);
    const sum = own.reduce((s, l) => s + l.paise, 0);
    const noLedgers = kind.goods === 'rejection';
    if (!noLedgers && (own.length !== 1 || -kind.sign * sum <= 0 || (account ? booked !== goods : goods !== 0))) return no('Its lines do not fit this form. Change it in Tally.');
    const matched = v.lines.flatMap((l) => l.bills.map((b) => ({ ...b, ledger: l.ledger })));
    if (matched.length > 1 || matched.some((b) => b.ledger !== party.name || b.paise !== sum || b.type !== (kind.bill === 'new' ? 'New Ref' : 'Agst Ref') || !kind.bill)) {
      return no('It is matched to bills in a way this form cannot show. Change it in Tally.');
    }
    const tracking = [...new Set(v.items.map((i) => i.tracking))];
    const due = [...new Set(v.items.map((i) => i.due))];
    if (tracking.length > 1 || due.length > 1 || (!kind.goods && tracking[0])) return no('It is linked to an order or a note, which this form cannot show. Change it in Tally.');
    Object.assign(message, {
      party: party.name, tracking: tracking[0] ?? '', dueDate: kind.goods === 'order' ? due[0] ?? '' : '',
      lines: noLedgers ? [] : [...own, ...rest].map((l) => ({ ledger: l.ledger, paise: l.paise })), bill: matched[0] ? { name: matched[0].name, type: matched[0].type } : null,
    });
    message.paise = noLedgers ? Math.abs(goods) : Math.abs(sum);
    Object.assign(form, {
      partyGuid: party.guid, accountGuid: account?.guid ?? '', reference: kind.goods === 'order' ? '' : v.reference, bill: matched[0]?.name ?? '', tracking: message.tracking, dueDate: message.dueDate,
      lines: noLedgers ? [] : rest.map((l) => ({ ledgerGuid: ledger(l.ledger)!.guid, side: 'Cr', amount: plain(l.paise), less: kind.sign * l.paise < 0 })),
    });
  }
  if (voucherDifferences(message, v).length) return no('It has details this app cannot show. Change it in Tally.');
  return { problem: '', opened: { type: 'Voucher', typeGuid: type.guid, form, message } };
}

/** The same voucher again as a new one. Bills and numbers belong to the old one, so they are left out. */
export function copyOf(o: Opened, date: string): Opened {
  if (o.type !== 'Voucher') return { ...o, form: { ...o.form, date, bills: [], neftReference: '' } };
  return { ...o, form: { ...o.form, date, bill: '', reference: '', tracking: '', dueDate: '' } };
}

export type Change = { what: string; from: string; to: string };

const amount = (p: number) => `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2 }).format(Math.abs(p) / 100)}`;
const day = (d: string) => (d ? new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T00:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
const sided = (p: number) => `${amount(p)} ${p < 0 ? 'Dr' : 'Cr'}`;

const isEntry = (m: { type: string }): m is EntryMessage => m.type === 'Receipt' || m.type === 'Payment';

function facts(m: EntryMessage | VoucherMessage | MasterMessage): [string, string][] {
  if (m.type === 'Voucher') {
    return [['Total', amount(m.paise)], ['Party', m.party ?? ''], ['Date', day(m.date)], ['Due on', day(m.dueDate)], ['Order or note number', m.tracking], ['Reference', m.dueDate ? '' : m.reference], ['Bill', m.bill?.name ?? ''],
      ['Goods', m.items.map((i) => `${m.base === 'Stock Journal' ? (i.paise < 0 ? 'In: ' : 'Out: ') : ''}${i.item}, ${Number(i.quantity)} ${i.unit} at ${amount(i.rate)}, ${i.godown}`).join('; ')], ['Goods booked to', m.items[0]?.account ?? ''],
      ['Lines', m.lines.map((l) => `${l.ledger} ${sided(l.paise)}`).join('; ')], ['Narration', m.narration]];
  }
  if (isEntry(m)) {
    return [['Amount', amount(m.paise)], [m.type === 'Receipt' ? 'Received from' : 'Paid to', m.party], [m.type === 'Receipt' ? 'Into' : 'From', m.account], ['Date', day(m.date)],
      ['NEFT reference', m.neftReference ?? ''], ['Bills', m.bills.map((b) => `${b.name} ${amount(b.paise)}`).sort().join(', ')], ['Narration', m.narration], ['Bank date', day(m.bankDate ?? '')]];
  }
  return [['Name', m.name], ['Group', m.group], ['Balance kept bill by bill', m.billWise ? 'Yes' : 'No'], ['Opening balance', m.opening ? sided(m.opening) : 'None'], ['GST type', m.dutyHead ?? '']];
}

/** What a person is about to change, in words. */
export function changesBetween<M extends EntryMessage | VoucherMessage | MasterMessage>(was: M, now: M): Change[] {
  const after = new Map(facts(now));
  return facts(was).flatMap(([what, from]) => (after.get(what) === from ? [] : [{ what, from: from || 'Blank', to: after.get(what) || 'Blank' }]));
}
