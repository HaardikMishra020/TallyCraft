// The assistant's answer for everything other than a receipt or payment: a new voucher of another type, a new master, or a change to a
// saved record. As in drafts.ts, a value is kept only if the user wrote it, records are matched here and not by the AI, and anything
// uncertain is left for the user with a reason. The result only fills in a form: the usual checks and approval follow.
import { allowedOn, isDate, latestAllowed, parseAmount } from '../entries.ts';
import { isPartyGroup, OWED, type MasterInput, type MasterType } from '../masters.ts';
import { isStockType, STOCK_NOUN, type StockInput } from '../stock.ts';
import type { StockType } from '../tally/catalog.ts';
import type { Inventory, Ledger, Setup, StockMaster, Voucher, VoucherType } from '../tally/client.ts';
import { kindOf, typeProblem, type VoucherInput } from '../vouchers.ts';
import { amountsIn, matchLedgers, matchNames, wrote, type Books } from './drafts.ts';
import { meantOf } from './meaning.ts';

export type Remark = { label: string; from: 'words' | 'suggested' | 'missing'; text: string };
export type MasterForm = Omit<MasterInput, 'type' | 'companyGuid'>;
export type StockForm = Omit<StockInput, 'type' | 'companyGuid'>;
export type VoucherForm = Omit<VoucherInput, 'type' | 'companyGuid' | 'typeGuid'>;
/** A saved voucher that fits what the user described. */
export type Found = { guid: string; masterId: number; alterId: number; type: string; number: string; date: string; party: string; total: number | null };
/** New values for a change, each found in the user's words. Only what is set is changed. */
export type Changes = { date?: string; amount?: string; narration?: string; partyGuid?: string; accountGuid?: string; name?: string; groupGuid?: string };
export type FormTask =
  | { type: 'Master'; master: MasterType; values: MasterForm; notes: Remark[] }
  | { type: 'Stock'; stock: StockType; values: StockForm; notes: Remark[] }
  | { type: 'Voucher'; typeName: string; values: VoucherForm; notes: Remark[] }
  | { type: 'Change'; action: 'edit' | 'Cancel' | 'Delete'; record: 'voucher' | 'ledger'; found: Found[]; ledger: Ledger | null; changes: Changes; notes: Remark[] };

export const MASTER_KINDS: Record<string, MasterType | StockType> = {
  ledger: 'Ledger', group: 'Group', unit: 'Unit', 'stock-group': 'StockGroup', category: 'StockCategory', godown: 'Godown', 'stock-item': 'StockItem',
};

const str = (x: unknown, max = 200) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const rupees = (p: number) => (p / 100).toFixed(2);
const shown = (p: number) => `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2 }).format(p / 100)}`;

/** What the AI says the user wrote, or nothing if they did not. */
const sayer = (words: string) => (x: unknown) => { const s = str(x); return wrote(words, s) ? s : ''; };

/** An amount the AI read, kept only when it is in the user's words: in figures, or (marked for checking) in words. */
function amountFrom(words: string, amount: unknown, quote: unknown): { paise: number; sure: boolean; quote: string } | null {
  const q = sayer(words)(quote);
  const p = parseAmount(str(amount));
  if (p === null || !q) return null;
  if (amountsIn(words).includes(p) && amountsIn(q).includes(p)) return { paise: p, sure: true, quote: q };
  return /\p{N}/u.test(q) ? null : { paise: p, sure: false, quote: q };
}

/** A plain number the user wrote, such as a quantity. */
function numberFrom(words: string, x: unknown): string {
  const s = str(x).replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return '';
  return amountsIn(words).includes(Math.round(Number(s) * 100)) ? s : '';
}

/** One record by name, or a note saying why none was chosen. */
function pick<T extends { guid: string; name: string }>(name: string, from: T[], label: string, what: string, notes: Remark[], none = '', meant?: Books['meant']): T | null {
  if (!name) { if (none) notes.push({ label, from: 'missing', text: none }); return null; }
  const { found, sure } = matchNames(name, from);
  if (found.length === 1) { notes.push(sure ? { label, from: 'words', text: `From “${name}”` } : { label, from: 'suggested', text: `Closest to “${name}”: ${found[0].name}. Check it.` }); return found[0]; }
  // Only when nothing is called that: by meaning, never as the person's own words.
  const m = found.length ? null : meantOf(meant?.(name), from);
  if (m?.pick) { notes.push({ label, from: 'suggested', text: `No ${what} is called “${name}”. Closest by meaning: ${m.pick.name}. Check it.` }); return m.pick; }
  if (m) { notes.push({ label, from: 'missing', text: `No ${what} is called “${name}”. Closest by meaning: ${m.choices.map((x) => x.name).join(', ')}. Choose one.` }); return null; }
  notes.push({ label, from: 'missing', text: found.length ? `${found.length} ${what}s fit “${name}”: ${found.slice(0, 4).map((x) => x.name).join(', ')}. Choose one.` : `No ${what} is called “${name}”. Choose one, or make it first.` });
  return null;
}

function dateFrom(t: any, words: string, books: Books, notes: Remark[], label = 'Date'): string {
  const said = sayer(words)(t.dateQuote);
  const date = str(t.date).replaceAll('-', '');
  const fallback = latestAllowed(books.edition, books.today);
  if (said && isDate(date)) {
    const ok = allowedOn(books.edition, date);
    notes.push({ label, from: ok ? 'words' : 'missing', text: ok ? `From “${said}”` : `You wrote “${said}”, but Education mode only accepts the 1st, 2nd and 31st.` });
    return date;
  }
  notes.push({ label, from: 'suggested', text: `${said ? `“${said}” was not understood` : 'You gave no date'}. ${fallback === books.today ? 'This is today.' : 'This is the latest day Education mode allows.'}` });
  return fallback;
}

export async function draftMaster(t: any, words: string, books: Books, as: MasterType | StockType): Promise<FormTask> {
  const said = sayer(words);
  const notes: Remark[] = [];
  const name = said(t.name);
  notes.push(name ? { label: as === 'Unit' ? 'Symbol' : 'Name', from: 'words', text: `From “${name}”` } : { label: 'Name', from: 'missing', text: str(t.name) ? 'The name was not clear. Type it.' : 'You gave no name.' });
  if (as === 'Ledger' || as === 'Group') {
    const setup = await books.setup();
    const group = pick(said(t.under), setup.groups, as === 'Ledger' ? 'Group' : 'Under', 'group', notes, as === 'Ledger' ? 'You did not say which group. Choose one.' : '');
    const values: MasterForm = { name, groupGuid: group?.guid ?? '', billWise: isPartyGroup(group ?? undefined), opening: '', openingSide: OWED.includes(group?.builtIn ?? '') ? 'Cr' : 'Dr', dutyHead: '' };
    const opening = as === 'Ledger' ? amountFrom(words, t.amount, t.amountQuote) : null;
    if (opening) {
      values.opening = rupees(opening.paise);
      const side = t.side === 'debit' ? 'Dr' : t.side === 'credit' ? 'Cr' : null;
      if (side) values.openingSide = side;
      notes.push({ label: 'Opening balance', from: opening.sure && side ? 'words' : 'suggested', text: `From “${opening.quote}”.${side ? '' : ` You did not say debit or credit, so it is ${values.openingSide === 'Dr' ? 'a debit' : 'a credit'}. Check it.`}` });
    }
    return { type: 'Master', master: as, values, notes };
  }
  const inv = await books.inventory();
  const values: StockForm = { name, underGuid: '', formalName: '', decimals: '0', categoryGuid: '', unitGuid: '', godownGuid: '', quantity: '', rate: '' };
  if (as === 'Unit') {
    if (name && !/^[\p{L}\p{N}.]{1,8}$/u.test(name)) notes[0] = ({ label: 'Symbol', from: 'missing', text: `A unit symbol is short, such as pcs or kg, with no spaces. If “${name}” is a thing you stock, make it a stock item instead.` });
    values.formalName = said(t.formalName);
    notes.push(values.formalName ? { label: 'Full name', from: 'words', text: `From “${values.formalName}”` } : { label: 'Full name', from: 'missing', text: 'You gave no full name, such as Pieces. Type it.' });
    const d = str(t.decimals);
    if (/^[0-4]$/.test(d) && wrote(words, d)) { values.decimals = d; notes.push({ label: 'Decimal places', from: 'words', text: `From “${d}”` }); }
    else notes.push({ label: 'Decimal places', from: 'suggested', text: 'Whole numbers only, as you gave no decimal places. Check it.' });
    return { type: 'Stock', stock: as, values, notes };
  }
  const unders: StockMaster[] = as === 'StockCategory' ? inv.categories : as === 'Godown' ? inv.godowns : inv.groups;
  const under = pick(said(t.under), unders, as === 'StockItem' ? 'Stock group' : 'Under', as === 'StockCategory' ? 'category' : as === 'Godown' ? 'godown' : 'stock group', notes);
  values.underGuid = under?.guid ?? '';
  if (!said(t.under)) notes.push({ label: as === 'StockItem' ? 'Stock group' : 'Under', from: 'suggested', text: 'Primary, the main level, as you named none.' });
  if (as === 'StockItem') {
    const unit = pick(said(t.unit), inv.units.filter((u) => u.simple).map((u) => ({ ...u, names: [u.name, u.formalName] })), 'Counted in', 'unit', notes, 'You did not say the unit. Choose one.');
    values.unitGuid = unit?.guid ?? '';
    values.categoryGuid = pick(said(t.category), inv.categories, 'Category', 'category', notes)?.guid ?? '';
    const o = Array.isArray(t.items) ? t.items.find((i: any) => i && (i.quantity || i.rate || i.godown)) : null;
    if (o) {
      values.quantity = numberFrom(words, o.quantity);
      const rate = amountFrom(words, o.rate, o.rateQuote);
      values.rate = rate ? rupees(rate.paise) : '';
      values.godownGuid = pick(said(o.godown), inv.godowns, 'Kept in', 'godown', notes, inv.godowns.length === 1 ? '' : 'You did not say the godown. Choose one.')?.guid ?? (inv.godowns.length === 1 ? inv.godowns[0].guid : '');
      notes.push(values.quantity && values.rate ? { label: 'Opening stock', from: rate!.sure ? 'words' : 'suggested', text: `${values.quantity} at ₹${values.rate}` }
        : { label: 'Opening stock', from: 'missing', text: `${values.quantity ? '' : 'The quantity '}${values.quantity || values.rate ? '' : 'and '}${values.rate ? '' : 'the rate '}could not be found in your words. Type ${values.quantity || values.rate ? 'it' : 'them'}.` });
    }
  }
  return { type: 'Stock', stock: as, values, notes };
}

/** A voucher type that can be made here, by the words the user used for it. */
function typeFrom(name: string, setup: Setup): VoucherType[] {
  const usable = setup.types.filter((x) => !typeProblem(x) && x.base !== 'Receipt' && x.base !== 'Payment');
  const exact = usable.filter((x) => x.name.toLowerCase() === name.toLowerCase() || (x.base.toLowerCase() === name.toLowerCase() && !x.own));
  return exact.length ? exact : matchNames(name, usable).found;
}

export async function draftVoucher(t: any, words: string, books: Books): Promise<FormTask | { reason: string }> {
  const said = sayer(words);
  const setup = await books.setup();
  // The type is how the AI reads the sentence ("sold" is a sale), so it need not be written, but is then marked for checking.
  const named = str(t.voucherType);
  if (!named) return { reason: 'Say which kind of voucher, such as sales, purchase, journal or contra.' };
  const types = typeFrom(named, setup);
  if (types.length !== 1) return { reason: types.length ? `${types.length} voucher types fit “${named}”: ${types.slice(0, 4).map((x) => x.name).join(', ')}. Write the exact name.` : `No voucher type here fits “${named}” and can be made in this app. Do this one in Tally.` };
  const type = types[0];
  const kind = kindOf(type.base)!;
  const notes: Remark[] = [said(named) && type.name.toLowerCase() === named.toLowerCase() ? { label: 'Type', from: 'words', text: `From “${named}”` } : { label: 'Type', from: 'suggested', text: `${type.name}, as read from your words. Check it.` }];
  const ledgers = books.ledgers.filter((l) => l.group !== 'Primary');
  const values: VoucherForm = { date: dateFrom(t, words, books, notes), narration: said(t.narration), partyGuid: '', accountGuid: '', reference: '', bill: '', tracking: '', dueDate: '', lines: [], items: [] };
  if (values.narration) notes.push({ label: 'Narration', from: 'words', text: `From “${values.narration}”` });
  const total = amountFrom(words, t.amount, t.amountQuote);

  if (kind.form === 'lines') {
    const fit = ledgers.filter((l) => (kind.money === 'only' ? l.kind !== 'other' : kind.money === 'none' ? l.kind === 'other' : true));
    const rows: any[] = Array.isArray(t.lines) ? t.lines.slice(0, 20) : [];
    rows.forEach((r, i) => {
      const label = `Line ${i + 1}`;
      const led = pick(said(r?.ledger), fit, label, kind.money === 'only' ? 'cash or bank ledger' : 'ledger', notes, 'The ledger was not clear. Choose one.', books.meant);
      const side = r?.side === 'debit' ? 'Dr' : r?.side === 'credit' ? 'Cr' : null;
      if (!side) notes.push({ label, from: 'missing', text: 'You did not say debit or credit. Choose one.' });
      const a = amountFrom(words, r?.amount, r?.amountQuote) ?? (rows.length === 2 ? total : null);
      if (!a) notes.push({ label, from: 'missing', text: 'The amount could not be found in your words. Type it.' });
      values.lines.push({ ledgerGuid: led?.guid ?? '', side: side ?? (i ? 'Cr' : 'Dr'), amount: a ? rupees(a.paise) : '', less: false });
    });
    if (rows.length < 2) {
      notes.push({ label: 'Lines', from: 'missing', text: 'Name the ledgers on each side. Fill in the lines.' });
      while (values.lines.length < 2) values.lines.push({ ledgerGuid: '', side: values.lines.some((l) => l.side === 'Dr') ? 'Cr' : 'Dr', amount: total ? rupees(total.paise) : '', less: false });
    }
    return { type: 'Voucher', typeName: type.name, values, notes };
  }

  const godowns = setup.godowns;
  const rows: any[] = Array.isArray(t.items) ? t.items.filter((i: any) => i && i.item).slice(0, 30) : [];
  const goodsLine = (r: any, i: number, side: 'in' | 'out') => {
    const label = `Item ${i + 1}`;
    const item = pick(said(r.item), setup.items.filter((x) => !x.problem), label, 'stock item', notes, 'The item was not clear. Choose one.', books.meant);
    const quantity = numberFrom(words, r.quantity);
    const rate = amountFrom(words, r.rate, r.rateQuote);
    if (!quantity || !rate) notes.push({ label, from: 'missing', text: `The ${!quantity ? 'quantity' : ''}${!quantity && !rate ? ' and the ' : ''}${!rate ? 'rate' : ''} could not be found in your words. Type ${!quantity && !rate ? 'them' : 'it'}.` });
    const godown = godowns.length === 1 ? godowns[0] : pick(said(r.godown), godowns, label, 'godown', notes, 'Choose the godown.');
    values.items.push({ itemGuid: item?.guid ?? '', quantity, rate: rate ? rupees(rate.paise) : '', godownGuid: godown?.guid ?? '', side });
  };

  if (kind.form === 'stock') {
    rows.forEach((r, i) => {
      const side = r.direction === 'in' ? 'in' : r.direction === 'out' ? 'out' : null;
      if (!side) notes.push({ label: `Item ${i + 1}`, from: 'missing', text: 'You did not say whether it was used or made. Choose one.' });
      goodsLine(r, i, side ?? 'in');
    });
    if (!rows.length) { notes.push({ label: 'Items', from: 'missing', text: 'Name the items used and made. Fill in the lines.' }); values.items.push({ itemGuid: '', quantity: '', rate: '', godownGuid: '', side: 'out' }, { itemGuid: '', quantity: '', rate: '', godownGuid: '', side: 'in' }); }
    return { type: 'Voucher', typeName: type.name, values, notes };
  }

  // An invoice: the party, then goods booked to one ledger, or amounts against ledgers.
  const party = pick(said(t.party), ledgers.filter((l) => l.kind === 'other'), kind.party, 'ledger', notes, `You did not say who. Choose the party.`, books.meant);
  values.partyGuid = party?.guid ?? '';
  const others = ledgers.filter((l) => l.kind === 'other' && l !== party);
  const lined = !rows.length && !kind.goods && Array.isArray(t.lines) && t.lines.some((r: any) => r && said(r.ledger) && !(party && matchNames(said(r.ledger), [party]).found.length));
  const account = lined ? null : pick(said(t.account), others, rows.length ? 'Booked to' : 'Ledger', 'ledger', notes, '', books.meant);
  rows.forEach((r, i) => goodsLine(r, i, 'in'));
  if (rows.length || kind.goods) {
    values.accountGuid = kind.goods === 'rejection' ? '' : account?.guid ?? '';
    if (!account && kind.goods !== 'rejection') notes.push({ label: 'Booked to', from: 'missing', text: 'You did not name the sales or purchase ledger. Choose one.' });
    if (!rows.length) { notes.push({ label: 'Items', from: 'missing', text: 'Name the items. Fill in the lines.' }); values.items.push({ itemGuid: '', quantity: '', rate: '', godownGuid: '', side: 'in' }); }
  } else {
    // Without goods, each amount goes against a ledger: the lines named, or else the one ledger and the total.
    const named = (Array.isArray(t.lines) ? t.lines : []).filter((r: any) => r && said(r.ledger) && !(party && matchNames(said(r.ledger), [party]).found.length)).slice(0, 20);
    if (named.length) {
      named.forEach((r: any, i: number) => {
        const label = `Line ${i + 1}`;
        const led = pick(said(r.ledger), others, label, 'ledger', notes, '', books.meant);
        const a = amountFrom(words, r.amount, r.amountQuote) ?? (named.length === 1 ? total : null);
        if (!a) notes.push({ label, from: 'missing', text: 'The amount could not be found in your words. Type it.' });
        values.lines.push({ ledgerGuid: led?.guid ?? '', side: 'Cr', amount: a ? rupees(a.paise) : '', less: false });
      });
    } else {
      values.lines.push({ ledgerGuid: account?.guid ?? '', side: 'Cr', amount: total ? rupees(total.paise) : '', less: false });
      if (!account) notes.push({ label: 'Ledger', from: 'missing', text: 'You did not name the ledger it is booked to. Choose one.' });
      notes.push(total ? { label: 'Amount', from: total.sure ? 'words' : 'suggested', text: `From “${total.quote}”` } : { label: 'Amount', from: 'missing', text: 'The amount could not be found in your words. Type it.' });
    }
  }
  const bills = (Array.isArray(t.bills) ? t.bills : []).map(said).filter(Boolean);
  const reference = said(t.reference);
  if (kind.goods) {
    values.tracking = reference || bills[0] || '';
    notes.push(values.tracking ? { label: kind.goods === 'order' ? 'Order number' : 'Note number', from: 'words', text: `From “${values.tracking}”` } : { label: kind.goods === 'order' ? 'Order number' : 'Note number', from: 'missing', text: 'Type the number.' });
    if (kind.goods === 'order') notes.push({ label: 'Due on', from: 'missing', text: 'Choose the day it is due.' });
  } else {
    if (bills[0] && kind.bill) { values.bill = bills[0]; notes.push({ label: 'Bill', from: 'words', text: `From “${bills[0]}”` }); }
    if (reference) { values.reference = reference; notes.push({ label: 'Reference', from: 'words', text: `From “${reference}”` }); }
  }
  return { type: 'Voucher', typeName: type.name, values, notes };
}

/** The financial year that holds a day: 1 April to 31 March. */
const yearOf = (day: string) => { const y = Number(day.slice(0, 4)) - (day.slice(4) < '0401' ? 1 : 0); return [`${y}0401`, `${y + 1}0331`] as const; };

export async function draftChange(t: any, words: string, books: Books, action: 'edit' | 'Cancel' | 'Delete'): Promise<FormTask | { reason: string }> {
  const said = sayer(words);
  const g = t.target ?? {};
  const notes: Remark[] = [];
  const changes: Changes = {};
  const what = action === 'edit' ? 'change' : action.toLowerCase();

  if (g.record === 'ledger') {
    if (action !== 'edit') return { reason: 'Ledgers cannot be deleted in this app. Do this one in Tally.' };
    const name = said(g.party);
    if (!name) return { reason: 'Say which ledger to change, by its name.' };
    const latin = /[^\u0000-ɏ]/.test(name) ? str(g.partyLatin) : '';
    const { found } = matchLedgers(latin || name, books.ledgers.filter((l) => l.group !== 'Primary'));
    if (!found.length) return { reason: `No ledger fits “${name}”.` };
    const rename = said(t.name);
    if (rename) { changes.name = rename; notes.push({ label: 'New name', from: 'words', text: `From “${rename}”` }); }
    const setup = await books.setup();
    const group = said(t.under) ? pick(said(t.under), setup.groups, 'New group', 'group', notes) : null;
    if (group) changes.groupGuid = group.guid;
    if (!rename && !group) notes.push({ label: 'Change', from: 'missing', text: 'You did not say what to change. Change it on the form.' });
    return { type: 'Change', action, record: 'ledger', found: [], ledger: found.length === 1 ? found[0] : null, changes, notes: found.length === 1 ? notes : [{ label: 'Ledger', from: 'missing', text: `${found.length} ledgers fit “${name}”: ${found.slice(0, 4).map((l) => l.name).join(', ')}. Change it from the Ledgers page.` }] };
  }
  if (g.record !== 'voucher') return { reason: `Say which saved voucher to ${what}: its type, party, amount or date.` };

  // Find the voucher by what was said about it. Each detail must have been written by the user.
  const day = said(g.dateQuote) && isDate(str(g.date).replaceAll('-', '')) ? str(g.date).replaceAll('-', '') : '';
  const [from, to] = day ? [day, day] : yearOf(books.today);
  const typeName = said(g.voucherType);
  const partyName = said(g.party);
  // "the contra of 4,321 to 4,500": the AI sometimes leaves out the old amount. With exactly two amounts written, the one that is not
  // the new amount is the old one; if the AI gave neither, the first written is the old one and the second the new, as English puts them.
  const written = [...new Set(amountsIn(words))];
  let newAmount = action === 'edit' ? amountFrom(words, t.amount, t.amountQuote) : null;
  let amount = amountFrom(words, g.amount, g.amountQuote);
  if (!amount && action === 'edit' && written.length === 2) {
    if (!newAmount) newAmount = { paise: written[1], sure: false, quote: '' };
    if (written.includes(newAmount.paise)) amount = { paise: written.find((p) => p !== newAmount!.paise)!, sure: false, quote: '' };
  }
  // A voucher number only when it is not the amount again: the AI may copy one into both.
  const number = said(g.number) && !(amount && amountsIn(said(g.number)).includes(amount.paise)) ? said(g.number) : '';
  if (!partyName && !amount && !number && !day) return { reason: `Say which voucher to ${what}: its party, amount, date or number.` };
  const setup = await books.setup();
  const types = typeName ? new Set([...matchNames(typeName, setup.types).found.map((x) => x.name), ...setup.types.filter((x) => x.base.toLowerCase() === typeName.toLowerCase()).map((x) => x.name)]) : null;
  const latin = partyName && /[^\u0000-ɏ]/.test(partyName) ? str(g.partyLatin) : '';
  const parties = partyName ? new Set(matchLedgers(latin || partyName, books.ledgers).found.map((l) => l.name)) : null;
  const saved = await books.vouchers(from, to > books.today ? books.today : to);
  const found = saved.filter((v: Voucher) => !v.cancelled || action === 'Delete')
    .filter((v) => !types || types.has(v.type))
    .filter((v) => !parties || parties.has(v.party) || (v.lines ?? []).some((l) => parties.has(l.ledger)))
    .filter((v) => !amount || v.total === amount.paise)
    .filter((v) => !number || v.number.toLowerCase() === number.toLowerCase())
    .sort((a, b) => b.date.localeCompare(a.date) || b.masterId - a.masterId)
    .map((v): Found => ({ guid: v.guid, masterId: v.masterId, alterId: v.alterId, type: v.type, number: v.number, date: v.date, party: v.party, total: v.total }));
  const described = [typeName, partyName && `with ${partyName}`, amount && `of ${shown(amount.paise)}`, number && `number ${number}`, day && `on ${day.slice(6)}-${day.slice(4, 6)}-${day.slice(0, 4)}`].filter(Boolean).join(' ');
  if (!found.length) return { reason: `No saved voucher ${described ? `${described} ` : ''}was found${day ? '' : ' in this financial year. Give its date if it is older'}.` };
  notes.push({ label: 'Voucher', from: found.length === 1 ? 'words' : 'missing', text: found.length === 1 ? `The only one ${described}` : `${found.length > 6 ? 'More than 6' : found.length} vouchers fit: ${described}. Choose one.` });

  if (action === 'edit') {
    const n = notes.length;
    const date = said(t.dateQuote) && isDate(str(t.date).replaceAll('-', '')) ? str(t.date).replaceAll('-', '') : '';
    if (date && date !== day) { changes.date = date; notes.push({ label: 'New date', from: allowedOn(books.edition, date) ? 'words' : 'missing', text: allowedOn(books.edition, date) ? `From “${said(t.dateQuote)}”` : 'Education mode only accepts the 1st, 2nd and 31st.' }); }
    const a = newAmount;
    if (a && a.paise !== amount?.paise) { changes.amount = rupees(a.paise); notes.push({ label: 'New amount', from: a.sure ? 'words' : 'suggested', text: a.quote ? `From “${a.quote}”` : `${shown(a.paise)}, the second amount you wrote. Check it.` }); }
    const narration = said(t.narration);
    if (narration) { changes.narration = narration; notes.push({ label: 'New narration', from: 'words', text: `From “${narration}”` }); }
    const party = said(t.party) && said(t.party) !== partyName ? pick(said(t.party), books.ledgers.filter((l) => l.kind === 'other' && l.group !== 'Primary'), 'New party', 'ledger', notes, '', books.meant) : null;
    if (party) changes.partyGuid = party.guid;
    const account = said(t.account) ? pick(said(t.account), books.ledgers.filter((l) => l.kind !== 'other'), 'New cash or bank', 'cash or bank ledger', notes) : null;
    if (account) changes.accountGuid = account.guid;
    if (notes.length === n) notes.push({ label: 'Change', from: 'missing', text: 'You did not say what to change. Change it on the form.' });
  }
  return { type: 'Change', action, record: 'voucher', found: found.slice(0, 6), ledger: null, changes, notes };
}

export const kindName = (as: MasterType | StockType) => (isStockType(as) ? STOCK_NOUN[as] : as.toLowerCase());
