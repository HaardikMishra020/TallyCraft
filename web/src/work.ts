import { useCallback, useEffect, useState } from 'react';
import { allowedOn, isDate, latestAllowed, parseAmount, type EntryInput } from '../../server/entries.ts';
import type { Removal, RemovalMessage, Target } from '../../server/changes.ts';
import type { MasterInput, MasterType } from '../../server/masters.ts';
import type { Changes, Found, Remark, StockForm } from '../../server/assistant/forms.ts';
import type { Ledger, StockMessage, StockType } from './api.ts';
import { kindOf, type VoucherInput } from '../../server/vouchers.ts';
import { fromInput, inputDate, type DraftView, type Edition, type EntryDraft, type MasterMessage, type VoucherMessage, type EntryType, type Field, type Note, type Task } from './api.ts';

export type Form = Omit<EntryInput, 'type' | 'companyGuid'>;
export type VoucherForm = Omit<VoucherInput, 'type' | 'companyGuid' | 'typeGuid'>;
export type MasterForm = Omit<MasterInput, 'type' | 'companyGuid'>;
export type Slot<F, D> = { form: F | null; draft: D | null };
export type VoucherSlot = Slot<VoucherForm, DraftView<VoucherMessage>>;
export type MasterSlot = Slot<MasterForm, DraftView<MasterMessage>>;
/** `auto`: check it with Tally and show it for approval straight away, until the user chooses to edit it. */
export type EntryCard = { key: string; type: EntryType; quote: string; notes: Partial<Record<Field, Note>>; remarks: string[]; form: Form; draft: EntryDraft | null; auto: boolean };
/** Any other task from the assistant. It opens the usual form, filled in, with what was understood shown above it. */
export type FormCard = { key: string; quote: string; notes: Remark[] } & (
  | { type: 'Master'; master: MasterType; form: MasterForm; draft: DraftView<MasterMessage> | null }
  | { type: 'Stock'; stock: StockType; form: StockForm; draft: DraftView<StockMessage> | null }
  | { type: 'Voucher'; typeName: string; form: VoucherForm; draft: DraftView<VoucherMessage> | null }
  /** `work` is set once the record is chosen and read from Tally. */
  | { type: 'Change'; action: 'edit' | 'Cancel' | 'Delete'; record: 'voucher' | 'ledger'; found: Found[]; ledger: Ledger | null; changes: Changes; work: ChangeWork | null }
);
export type Card = EntryCard | FormCard;
export const isEntryCard = (c: Card): c is EntryCard => c.type === 'Receipt' || c.type === 'Payment';
export const cardDraft = (c: Card): DraftView | null => (c.type === 'Change' ? c.work?.draft ?? null : c.draft);
/** A saved record being changed, copied (no target) or removed. `from` is the page to return to. The form is missing only when an unconfirmed draft was opened again. */
export type ChangeWork = { subject: string; target: Target | null; from: string } & (
  | { type: EntryType; form: Form | null; draft: EntryDraft | null }
  | { type: 'Voucher'; typeName: string; form: VoucherForm | null; draft: DraftView<VoucherMessage> | null }
  | { type: 'Ledger'; form: MasterForm | null; draft: DraftView<MasterMessage> | null }
  | { type: Removal; draft: DraftView<RemovalMessage> | null }
);
export type Work = {
  change: ChangeWork | null;
  words: string; cards: Card[]; open: string | null; declined: { key: string; quote: string; reason: string }[];
  forms: Record<EntryType, Slot<Form, EntryDraft>>;
  /** Every other voucher, by the name of its type. */
  vouchers: Record<string, VoucherSlot>;
  masters: Record<MasterType, MasterSlot>;
};

export const today = () => fromInput(inputDate(new Date()));
export const blank = (edition: Edition): Form =>
  ({ date: latestAllowed(edition, today()), partyGuid: '', accountGuid: '', amount: '', narration: '', neftReference: '', bills: [] });
const NONE = { form: null, draft: null };
export const EMPTY: Work = { change: null, words: '', cards: [], open: null, declined: [], forms: { Receipt: NONE, Payment: NONE }, vouchers: {}, masters: { Ledger: NONE, Group: NONE } };
export const plainAmount = (p: number) => (p ? (p / 100).toFixed(2) : '');
export const line = (side: 'Dr' | 'Cr', amount = ''): VoucherForm['lines'][number] => ({ ledgerGuid: '', side, amount, less: false });
export const item = (side: 'in' | 'out' = 'in'): VoucherForm['items'][number] => ({ itemGuid: '', quantity: '', rate: '', godownGuid: '', side });
/** An empty form with the rows its type starts with. Money leaves one place before it reaches another; otherwise the debit comes first. */
export function blankVoucher(base: string, date: string): VoucherForm {
  const kind = kindOf(base);
  const goods = kind?.form === 'invoice' && !!kind.goods;
  return {
    date, narration: '', partyGuid: '', accountGuid: '', reference: '', bill: '', tracking: '', dueDate: '',
    lines: kind?.form === 'lines' ? (base === 'Contra' || base === 'Receipt' ? [line('Cr'), line('Dr')] : [line('Dr'), line('Cr')]) : kind?.form === 'invoice' && !goods ? [line('Cr')] : [],
    items: kind?.form === 'stock' ? [item('out'), item('in')] : goods ? [item()] : [],
  };
}
export const blankMaster: MasterForm = { name: '', groupGuid: '', billWise: false, opening: '', openingSide: 'Dr', dutyHead: '' };

export const toCard = (t: Extract<Task, { type: EntryType }>): EntryCard =>
  ({ key: crypto.randomUUID(), type: t.type, quote: t.quote, notes: t.notes, remarks: t.remarks, form: t.values, draft: null, auto: true });

/** What still has to be filled in, judged by the values themselves and not by what the assistant said about them. */
export function gaps(form: Form, edition: Edition, notes: EntryCard['notes'] = {}): Field[] {
  const out: Field[] = [];
  if (parseAmount(form.amount) === null) out.push('amount');
  if (!form.partyGuid) out.push('party');
  if (!form.accountGuid) out.push('account');
  if (!isDate(form.date) || !allowedOn(edition, form.date) || form.date > today()) out.push('date');
  if (notes.bills?.from === 'missing') out.push('bills');
  return out;
}

export const sameForm = <T>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);
export const finished = (c: Card) => cardDraft(c)?.state === 'posted' || cardDraft(c)?.state === 'mismatch';

export const STORE = 'tally-web-work-1';
/** A draft kept from before an update lacks what was added since, and the screens read all of it. */
const whole = <T extends { draft: object | null }>(x: T): T => (x.draft ? { ...x, draft: { action: 'create', changes: [], subject: '', warnings: [], differences: [], tallySays: [], ...x.draft } } : x);
const wholeAll = <T extends object>(slots: T) => Object.fromEntries(Object.entries(slots).map(([k, x]) => [k, whole(x)])) as T;
function load(): Record<string, Work> {
  try {
    const all: Record<string, Partial<Work>> = JSON.parse(sessionStorage.getItem(STORE) ?? '{}');
    return Object.fromEntries(Object.entries(all).map(([guid, kept]) => {
      const w = { ...EMPTY, ...kept };
      const card = (c: Card): Card => (c.type === 'Change' ? { ...c, work: c.work && whole(c.work) } : whole(c));
      return [guid, { ...w, change: w.change && whole(w.change), cards: w.cards.map(card), forms: wholeAll(w.forms), vouchers: wholeAll(w.vouchers), masters: wholeAll(w.masters) }];
    }));
  } catch { return {}; }
}

/** Unfinished work for each company. It survives a reload and a change of company, and goes when the tab is closed. */
export function useWork() {
  const [all, setAll] = useState(load);
  useEffect(() => { try { sessionStorage.setItem(STORE, JSON.stringify(all)); } catch { /* kept in memory only */ } }, [all]);
  const update = useCallback((guid: string, f: (w: Work) => Work) => setAll((x) => ({ ...x, [guid]: f(x[guid] ?? EMPTY) })), []);
  return { work: (guid: string) => all[guid] ?? EMPTY, update };
}
