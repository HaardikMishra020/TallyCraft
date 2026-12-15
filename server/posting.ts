// The only path that writes to Tally: check, preview, approve, send once, read back (R4 to R7, R13).
import { createHash, randomUUID } from 'node:crypto';
import type { ApprovalLog, LogEvent } from './log.ts';
import { changesBetween, openVoucher, readTarget, removalOf, type Change, type RemovalInput, type RemovalMessage, type Target } from './changes.ts';
import { allowedOn, checkEntry, differences, isDate, readInput, type Edition, type EntryInput, type Issue } from './entries.ts';
import { checkMaster, masterDifferences, messageOf, readMaster, type MasterInput } from './masters.ts';
import { checkStock, isStockType, readStock, STOCK_NOUN, stockDifferences, type StockInput } from './stock.ts';
import { changeLedger, createMaster, createStock, removeVoucher, writeEntry, writeVoucher, type EntryMessage, type MasterMessage, type StockMessage, type VoucherMessage, type VoucherRef } from './tally/catalog.ts';
import { dateRefusedIn, tallyWords, type Bill, type Company, type Ledger, type TallyClient, type Voucher } from './tally/client.ts';
import { masterVerdict, writeVerdict } from './tally/reply.ts';
import { NotSent } from './tally/transport.ts';
import { checkVoucher, kindOf, readVoucher, voucherDifferences, type VoucherInput } from './vouchers.ts';

export type Message = EntryMessage | VoucherMessage | MasterMessage | RemovalMessage | StockMessage;
/** `target` is the record to change. Without one, a new record is made. */
type Input = (EntryInput | VoucherInput | MasterInput | RemovalInput | StockInput) & { target: Target | null };
const isMaster = <T extends { type: string }>(x: T): x is Extract<T, { type: 'Ledger' | 'Group' }> => x.type === 'Ledger' || x.type === 'Group';
/** Inventory masters can only be created here. */
const isStock = <T extends { type: string }>(x: T): x is Extract<T, { type: StockMessage['type'] }> => isStockType(x.type);
const isRemoval = <T extends { type: string }>(x: T): x is Extract<T, { type: 'Cancel' | 'Delete' }> => x.type === 'Cancel' || x.type === 'Delete';
function readAny(x: any): Input {
  const target = readTarget(x?.target);
  if (x?.type === 'Cancel' || x?.type === 'Delete') {
    if (!target) throw new SyntaxError('nothing to remove');
    return { type: x.type, companyGuid: String(x.companyGuid ?? ''), target };
  }
  if (x?.type === 'Group' && target) throw new SyntaxError('groups cannot be changed here');
  if (isStockType(x?.type)) {
    if (target) throw new SyntaxError('inventory masters cannot be changed here');
    return { ...readStock(x), target: null };
  }
  return { ...(x?.type === 'Voucher' ? readVoucher(x) : x?.type === 'Ledger' || x?.type === 'Group' ? readMaster(x) : readInput(x)), target };
}
const compare = (m: EntryMessage | VoucherMessage, v: Voucher) => (m.type === 'Voucher' ? voucherDifferences(m, v) : differences(m, v));

export type DraftState = 'review' | 'posting' | 'posted' | 'refused' | 'exception' | 'unknown' | 'mismatch';
export type Action = 'create' | 'edit' | 'cancel' | 'delete';
export type DraftView<M extends Message = Message> = {
  action: Action;
  /** For an edit: what it replaces. */
  changes: Change[]; subject: string;
  id: string; state: DraftState; company: string; companyGuid: string; message: M; warnings: string[]; fingerprint: string;
  note: string; voucher: { number: string; date: string } | null; differences: string[]; canResend: boolean;
  /** Tally reported it as saved, but a search no longer finds it. */
  missing: boolean;
  /** Set when Tally turned the entry down because of its date: seen in its log, or only likely. */
  dateRefused: 'yes' | 'likely' | null;
  /** What Tally wrote in its Event Log when it refused this or kept it as an exception (R29). Empty when it wrote nothing, or was not asked. */
  tallySays: string[];
};
type Draft = DraftView & {
  input: Input;
  remoteId: string; // made once, and kept for any resend so Tally updates instead of duplicating
  baseline: number | null; // Tally's voucher counter just before the first send
  masterId: number | null;
  /** The voucher being changed, as last read. */
  ref: VoucherRef | null;
  /** The ledger being changed, as last read. */
  was: MasterMessage | null;
  /** The date it had, because Tally can silently keep it (R21). */
  oldDate: string;
  /** Tally reported the change as done. */
  applied: boolean;
};
export type Settings = { edition: Edition };

/** The request cannot be carried out. The message is for the user. */
/** A request the app will not carry out, with a plain reason. `reply` adds fields to the answer, such as `wide` for a rule that may be saved anyway. */
export class Refused extends Error {
  readonly reply?: Record<string, unknown>;
  constructor(message: string, reply?: Record<string, unknown>) { super(message); this.reply = reply; }
}

export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};

export class Posting {
  #client: TallyClient;
  #log: ApprovalLog;
  #settings: Settings;
  #drafts = new Map<string, Draft>();
  #busy = '';

  constructor(client: TallyClient, log: ApprovalLog, settings: Settings) {
    this.#client = client;
    this.#log = log;
    this.#settings = settings;
  }

  /** Entries that may or may not be in Tally. The user must settle these before entering them again. */
  unconfirmed() { return [...this.#drafts.values()].filter((d) => d.state === 'unknown').map(view); }
  /** Where a draft stands now, for a page that was reloaded. */
  get(id: string): DraftView | null {
    const d = this.#drafts.get(id);
    return d ? { ...view(d), state: this.#busy === id ? 'posting' : d.state } : null;
  }
  has(remoteId: string) { return [...this.#drafts.values()].some((d) => d.remoteId === remoteId); }

  async #evaluate(input: Input) {
    const company = await this.#client.company(input.companyGuid);
    const about: Pick<Draft, 'ref' | 'was' | 'changes' | 'subject' | 'oldDate'> = { ref: null, was: null, changes: [], subject: '', oldDate: '' };
    let result: { message: Message | null; issues: Issue[] };
    if (isStock(input)) {
      result = checkStock(input, await this.#client.inventory(company.guid));
    } else if (isMaster(input)) {
      const facts = { groups: await this.#client.groups(company.guid), ledgers: await this.#client.ledgers(company.guid) };
      const self = input.target && this.#sameLedger(input.target, facts.ledgers);
      const was = self && messageOf(self);
      if (self && !was) throw new Refused('Its opening balance could not be read. Change this ledger in Tally.');
      const checked = checkMaster(input, facts, self);
      if (self && was) Object.assign(about, { was, subject: self.name, changes: checked.message ? changesBetween(was, checked.message) : [] });
      result = checked;
    } else {
      const old = input.target && await this.#sameVoucher(input.target, company);
      if (old) Object.assign(about, { ref: old.ref, subject: `${old.type} ${old.number}`.trim(), oldDate: old.date });
      if (isRemoval(input)) {
        if (input.type === 'Cancel' && old!.cancelled) throw new Refused('This voucher is already cancelled.');
        result = { message: removalOf(input.type, old!), issues: [] };
      } else {
        const opened = old && openVoucher(old, { ledgers: await this.#client.ledgers(company.guid), setup: await this.#client.setup(company.guid) });
        if (opened && !opened.opened) throw new Refused(`This voucher cannot be changed here. ${opened.problem}`);
        const before = opened?.opened;
        if (before && (before.type !== input.type || (before.type === 'Voucher' && input.type === 'Voucher' && before.typeGuid !== input.typeGuid))) throw new Refused('A change cannot give a voucher another type.');
        const checked = input.type === 'Voucher' ? await this.#checkVoucher(input, company, old) : await this.#checkEntry(input, company, old);
        if (before && checked.message) about.changes = changesBetween(before.message, checked.message);
        result = checked;
        const m = checked.message;
        const bill = m && (m.type === 'Voucher' ? m.bill ? [m.bill] : [] : m.bills).find((b) => b.type === 'New Ref');
        if (old && m && bill && m.date !== old.date) { // R21: Tally ignores a new date for a bill
          result = { message: null, issues: [...checked.issues, { field: 'date', level: 'error', message: `Tally would leave bill ${bill.name} on the old date. Keep the date, or duplicate this voucher and delete the old one.` }] };
        }
      }
      if (old && result.message) result.issues = [...result.issues, ...await this.#settled(old, result.message as EntryMessage | VoucherMessage | RemovalMessage, company)];
    }
    if (input.target && !isRemoval(input) && result.message && !about.changes.length) throw new Refused('Nothing has been changed yet.');
    const warnings = result.issues.filter((i) => i.level === 'warning').map((i) => i.message);
    const fingerprint = createHash('sha256').update(JSON.stringify([company.guid, company.name, result.message, warnings, input.target, about.changes])).digest('hex');
    return { company, ...result, warnings, fingerprint, about };
  }

  // Tally makes a deleted voucher or an unknown ledger again when told to change it, so both are read again right before (R8, R21).
  async #sameVoucher(t: Target, company: Company): Promise<Voucher> {
    const v = await this.#client.voucher(company.guid, t.masterId);
    if (!v || v.guid !== t.guid) throw new Refused('This voucher is no longer in Tally.');
    if (v.alterId !== t.alterId) throw new Refused('This voucher was changed after you opened it. Open it again to see how it is now.');
    return v;
  }
  #sameLedger(t: Target, ledgers: Ledger[]): Ledger {
    const l = ledgers.find((x) => x.guid === t.guid);
    if (!l) throw new Refused('This ledger is no longer in Tally.');
    if (l.alterId !== t.alterId) throw new Refused('This ledger was changed after you opened it. Open it again to see how it is now.');
    if (l.group === 'Primary') throw new Refused('This built-in ledger cannot be changed.');
    return l;
  }

  /** Payments that were matched to a bill this voucher opened lose that match without a word (R22). */
  async #settled(old: Voucher, m: EntryMessage | VoucherMessage | RemovalMessage, company: Company): Promise<Issue[]> {
    const opened = old.cancelled ? [] : (old.lines ?? []).flatMap((l) => l.bills.filter((b) => b.type === 'New Ref').map((b) => ({ ...b, party: l.ledger })));
    const kept = isRemoval(m) ? [] : m.type === 'Voucher' ? (m.bill ? [{ party: m.party, name: m.bill.name, paise: m.paise }] : []) : m.bills.map((b) => ({ party: m.party, name: b.name, paise: b.paise }));
    const touched = opened.filter((b) => !kept.some((k) => k.party === b.party && k.name === b.name && k.paise === Math.abs(b.paise)));
    if (!touched.length) return [];
    const today = localToday();
    const open = { Receipt: await this.#client.openBills(company.guid, 'Receipt', today, today), Payment: await this.#client.openBills(company.guid, 'Payment', today, today) };
    return touched.filter((b) => (open[b.paise < 0 ? 'Receipt' : 'Payment'].find((o) => o.party === b.party && o.name === b.name)?.due ?? 0) < Math.abs(b.paise))
      .map((b) => ({ field: 'bill', level: 'warning', message: `Bill ${b.name} of ${b.party} is already settled in part or in full. The entries that settled it stay, but may no longer match.` }));
  }

  async #checkVoucher(input: VoucherInput, company: Company, old: Voucher | null) {
    const setup = await this.#client.setup(company.guid);
    const ledgers = await this.#client.ledgers(company.guid);
    const kind = kindOf(setup.types.find((t) => t.guid === input.typeGuid)?.base ?? '');
    const today = localToday();
    const dated = isDate(input.date);
    const bills = async (other: boolean) => (dated && input.bill && kind?.form === 'invoice'
      ? notOwn(old, await this.#client.openBills(company.guid, (kind.owed === 'Receipt') !== other ? 'Receipt' : 'Payment', input.date, today, old)) : []);
    return checkVoucher(input, {
      company, ledgers, setup, edition: this.#settings.edition, today, bills: await bills(false), otherBills: await bills(true),
      sameDay: dated ? (await this.#client.vouchers(company.guid, input.date, input.date)).filter((v) => v.guid !== old?.guid) : [],
    });
  }

  async #checkEntry(input: EntryInput, company: Company, old: Voucher | null) {
    const ledgers = await this.#client.ledgers(company.guid);
    const dated = isDate(input.date);
    const today = localToday();
    const bills = async (type: EntryInput['type']) =>
      (dated && input.bills.length ? notOwn(old, await this.#client.openBills(company.guid, type, input.date, today, old)) : []);
    return checkEntry(input, {
      company, ledgers, edition: this.#settings.edition, today,
      bills: await bills(input.type), otherBills: await bills(input.type === 'Receipt' ? 'Payment' : 'Receipt'),
      sameDay: dated ? (await this.#client.vouchers(company.guid, input.date, input.date)).filter((v) => v.guid !== old?.guid) : [],
    });
  }

  /** Checks the form. Sends nothing to be saved. */
  async prepare(raw: unknown): Promise<{ issues: Issue[]; draft: DraftView | null }> {
    const input = readAny(raw);
    const e = await this.#evaluate(input);
    if (!e.message) return { issues: e.issues, draft: null };
    const id = randomUUID();
    const draft: Draft = {
      id, action: !input.target ? 'create' : isRemoval(input) ? input.type === 'Cancel' ? 'cancel' : 'delete' : 'edit', state: 'review', company: e.company.name, message: e.message, warnings: e.warnings, fingerprint: e.fingerprint,
      note: '', voucher: null, differences: [], canResend: false, missing: false, dateRefused: null, tallySays: [], input, companyGuid: e.company.guid,
      remoteId: `tallyweb-${randomUUID()}`, baseline: null, masterId: null, applied: false, ...e.about,
    };
    for (const [k, d] of this.#drafts) if (this.#drafts.size >= 200 && d.state !== 'unknown' && d.state !== 'posting') this.#drafts.delete(k);
    this.#drafts.set(id, draft);
    return { issues: e.issues, draft: view(draft) };
  }

  /** A person approved exactly this version. Anything different goes back for review. */
  async approve(id: string, fingerprint: string): Promise<DraftView> {
    return this.#exclusive(id, async (d) => {
      if (d.state !== 'review') throw new Refused('This entry has already been handled.');
      if (await this.#stillAsApproved(d, fingerprint)) await this.#post(d);
    });
  }

  /** Looks in Tally for an entry whose outcome is unknown. Read-only. */
  async check(id: string): Promise<DraftView> {
    return this.#exclusive(id, async (d) => {
      if (d.state !== 'unknown') throw new Refused('There is nothing to check for this entry.');
      await this.#search(d);
    });
  }

  /** Allowed only after a search found nothing, and it searches again first. Uses the same ID. */
  async resend(id: string, fingerprint: string): Promise<DraftView> {
    return this.#exclusive(id, async (d) => {
      if (d.state !== 'unknown' || !d.canResend) throw new Refused('Check Tally for this entry first.');
      await this.#search(d);
      if (d.state !== 'unknown' || !d.canResend) return;
      const e = await this.#evaluate(d.input);
      Object.assign(d, e.about);
      if (!e.message || fingerprint !== d.fingerprint || JSON.stringify(e.message) !== JSON.stringify(d.message)) {
        throw new Refused('Something in Tally changed since you approved this. Start a new entry instead.');
      }
      await this.#post(d);
    });
  }

  /** The user has looked in Tally for an entry that was saved and is now gone. Nothing is sent. */
  settle(id: string) {
    const d = this.#drafts.get(id);
    if (!d || d.state !== 'unknown' || !d.missing || this.#busy === id) throw new Refused('Look for this entry in Tally first.');
    this.#record(d, 'checked by user');
    this.#drafts.delete(id);
  }

  // One write at a time, so "what changed since we sent it" can only be this write or someone working in Tally.
  async #exclusive(id: string, job: (d: Draft) => Promise<void>): Promise<DraftView> {
    const d = this.#drafts.get(id);
    if (!d) throw new Refused('This draft is no longer available. Fill in the form again.');
    if (this.#busy) throw new Refused('Another entry is being posted. Wait a moment.');
    this.#busy = id;
    try { await job(d); } finally { this.#busy = ''; }
    return view(d);
  }

  async #stillAsApproved(d: Draft, fingerprint: string) {
    const e = await this.#evaluate(d.input);
    if (!e.message) throw new Refused(`This can no longer be posted. ${e.issues.filter((i) => i.level === 'error').map((i) => i.message).join(' ')}`);
    if (fingerprint === d.fingerprint && e.fingerprint === d.fingerprint) return true;
    Object.assign(d, { ...e.about, message: e.message, warnings: e.warnings, fingerprint: e.fingerprint, company: e.company.name,
      note: 'Something changed since you reviewed this. Check it and approve again.' });
    return false;
  }

  /**
   * R30: Tally finds a voucher this app made only by the ID it was made with, and reports its GUID instead. Sent with the GUID, a change
   * makes a second voucher. The approval log on this computer keeps which ID made which voucher.
   */
  #ownRef(ref: VoucherRef): VoucherRef {
    const made = this.#log.entries().findLast((e) => e.voucher === ref.guid && e.action.startsWith('create ') && (e.event === 'posted' || e.event === 'mismatch'));
    return made ? { ...ref, remoteId: made.recordId } : ref;
  }

  #record(d: Draft, event: LogEvent, voucher?: string) {
    this.#log.add({ company: d.companyGuid, action: `${d.action} ${noun(d)}`, recordId: d.remoteId, event, ...(voucher ? { voucher } : {}) });
  }

  // After a send, a full disk must not turn a saved entry into an error message.
  #finish(d: Draft, state: DraftState, note: string, voucher?: Voucher, guid = voucher?.guid) {
    Object.assign(d, { state, note, canResend: false, missing: false, voucher: voucher ? { number: voucher.number, date: voucher.date } : null });
    try { this.#record(d, state as LogEvent, guid); } catch { d.note += ' The result could not be written to the approval log.'; }
  }

  async #post(d: Draft) {
    const before = await this.#client.company(d.companyGuid);
    const previous = { state: d.state, canResend: d.canResend };
    try { this.#record(d, 'approved'); } catch { throw new Refused('The approval could not be saved to the log, so nothing was sent.'); }
    d.baseline ??= before.vouchers;
    d.state = 'posting';
    d.note = '';
    d.tallySays = [];
    let reply: unknown;
    const sentAt = Date.now();
    try {
      const ref = d.ref && this.#ownRef(d.ref);
      const to = ref ?? { remoteId: d.remoteId };
      reply = await this.#client.send(isRemoval(d.message) ? removeVoucher(before.name, d.message.type, ref!)
        : isStock(d.message) ? createStock(before.name, d.message)
        : isMaster(d.message) ? d.was ? changeLedger(before.name, d.was, d.message) : createMaster(before.name, d.message)
          : d.message.type === 'Voucher' ? writeVoucher(before.name, d.message, to) : writeEntry(before.name, d.message, to));
    } catch (e) {
      if (e instanceof NotSent) {
        Object.assign(d, previous, { note: `Nothing was sent. ${e.message}` });
        if (previous.state === 'review') d.baseline = null;
        this.#record(d, previous.state === 'unknown' ? 'unknown' : 'not sent');
        return;
      }
      this.#finish(d, 'unknown', `${(e as Error).message} ${d.action === 'create' ? `This ${noun(d)} may or may not have been saved. Do not enter it again yet.` : 'This may or may not have been done. Look for the result first.'}`);
      return;
    }
    // Tally's reply never says why, but its log does for a refusal, and names the record for an exception (R29).
    const plain = d.action === 'create' && !isMaster(d.message) && !isStock(d.message) && !isRemoval(d.message);
    const failed = plain ? ['refused', 'exception'].includes(writeVerdict(reply).kind) : ['refused', 'exception'].includes(masterVerdict(reply));
    let logged: string[] = [];
    if (failed) {
      try { logged = await this.#client.logSince(before, sentAt, localToday()); } catch { /* the reason is only a help */ }
      d.tallySays = tallyWords(logged);
    }
    if (d.action !== 'create') return this.#changeSent(d, masterVerdict(reply));
    if (isMaster(d.message) || isStock(d.message)) return this.#masterSent(d, masterVerdict(reply));
    if (isRemoval(d.message)) return;
    const verdict = writeVerdict(reply);
    if (verdict.kind === 'refused') return this.#finish(d, 'refused', `Tally refused this ${noun(d)}. Nothing was added to the books.`);
    if (verdict.kind === 'exception') {
      const dated = dateRefusedIn(logged, d.message.type === 'Voucher' ? d.message.typeName : d.message.type);
      d.dateRefused = dated ? 'yes' : allowedOn('education', d.message.date) ? null : 'likely';
      const reason = !d.dateRefused ? 'Tally did not add this to the books.'
        : `${dated ? 'Tally refused the date' : 'Tally did not add this to the books, most likely because of the date'}. Check whether your Tally is a full version or in Education mode, which only accepts the 1st, 2nd and 31st.`;
      return this.#finish(d, 'exception', `${reason} Tally may have kept a copy: press Alt+O in Tally, open Exceptions, and remove it there.`);
    }
    if (verdict.kind !== 'unclear') d.masterId = verdict.masterId;
    d.state = 'unknown';
    d.note = verdict.kind === 'unclear' ? `${verdict.why}.` : `Tally saved this ${noun(d)}, but it has not been confirmed yet.`;
    try { await this.#search(d); } catch { /* stays unknown, and the user can check again */ }
    if (d.state === 'unknown') try { this.#record(d, 'unknown'); } catch { /* "approved" already marks it as unresolved */ }
  }

  async #masterSent(d: Draft, verdict: ReturnType<typeof masterVerdict>) {
    if (verdict === 'refused') return this.#finish(d, 'refused', `Tally refused this ${noun(d)}. Nothing was added. The name may already be in use.`);
    if (verdict === 'exception') {
      return this.#finish(d, 'exception', `Tally did not add this ${noun(d)}. It may have kept a copy: press Alt+O in Tally, open Exceptions, and remove it there.`);
    }
    if (verdict === 'altered') {
      return this.#finish(d, 'mismatch', `A ${noun(d)} with this name was added in Tally at the same moment, and Tally changed it to match what you approved. Check it in Tally.`);
    }
    if (verdict === 'created') d.masterId = 0; // Tally gives no ID for these
    d.state = 'unknown';
    d.note = verdict === 'created' ? `Tally saved this ${noun(d)}, but it has not been confirmed yet.` : 'Tally did not report clearly what it did.';
    try { await this.#search(d); } catch { /* stays unknown, and the user can check again */ }
    if (d.state === 'unknown') try { this.#record(d, 'unknown'); } catch { /* "approved" already marks it as unresolved */ }
  }

  async #changeSent(d: Draft, verdict: ReturnType<typeof masterVerdict>) {
    if (verdict === 'refused') return this.#finish(d, 'refused', `Tally refused this. The ${noun(d)} is as it was.`);
    if (verdict === 'exception') return this.#finish(d, 'exception', `Tally did not do this. It may have kept a copy: press Alt+O in Tally, open Exceptions, and remove it there.`);
    if (verdict === 'created') return this.#finish(d, 'mismatch', `Tally made a new ${noun(d)} instead of changing this one. That happens when it was deleted in Tally at the same moment, or was made by this app on another computer (R30). Look in Tally: delete whichever copy is not wanted.`);
    d.applied = verdict === (d.action === 'delete' ? 'deleted' : 'altered');
    d.state = 'unknown';
    d.note = d.applied ? 'Tally reported this as done, but it has not been confirmed yet.' : 'Tally did not report clearly what it did.';
    try { await this.#searchChange(d); } catch { /* stays unknown, and the user can check again */ }
    if (d.state === 'unknown') try { this.#record(d, 'unknown'); } catch { /* "approved" already marks it as unresolved */ }
  }

  /** Reads the record itself again: is it still as it was, or as approved? */
  async #searchChange(d: Draft) {
    const t = d.input.target!;
    const m = d.message;
    const untouched = () => {
      d.canResend = !d.applied;
      d.missing = d.applied;
      d.note = d.applied ? `Tally reported this as done, but the ${noun(d)} looks the same. Check it in Tally.` : `The ${noun(d)} is as it was, so nothing was done. You can send this again safely.`;
    };
    const gone = () => { d.canResend = false; d.missing = true; d.note = `This ${noun(d)} is no longer in Tally. Someone may have deleted it.`; };
    if (isMaster(m)) {
      const ledgers = await this.#client.ledgers(d.companyGuid);
      const now = ledgers.find((l) => l.guid === t.guid);
      if (!now) return gone();
      if (now.alterId === t.alterId) return untouched();
      d.differences = masterDifferences(m, { groups: [], ledgers }, t.guid)!.differences;
      return this.#finish(d, d.differences.length ? 'mismatch' : 'posted', d.differences.length ? 'Tally saved this ledger with different details. Correct it in Tally.' : 'Changed in Tally and checked against what you approved.', undefined, t.guid);
    }
    if (isStock(m)) return gone(); // never sent as a change
    const now = await this.#client.voucher(d.companyGuid, t.masterId);
    if (m.type === 'Delete') {
      if (!now) return this.#finish(d, 'posted', 'Deleted from Tally. It is no longer there.', undefined, t.guid);
      if (now.alterId === t.alterId) return untouched();
      return this.#finish(d, 'mismatch', 'This voucher was changed at the same moment and is still in Tally. Open it again.', now);
    }
    if (!now) return gone();
    if (now.alterId === t.alterId) return untouched();
    if (isRemoval(m)) return now.cancelled ? this.#finish(d, 'posted', 'Cancelled in Tally. The number stays, with no amounts.', now)
      : this.#finish(d, 'mismatch', 'This voucher was changed at the same moment and is not cancelled. Open it again.', now);
    d.differences = compare(m, now);
    if (!d.differences.length) return this.#finish(d, 'posted', 'Changed in Tally and checked against what you approved.', now);
    const keptDate = now.date !== m.date && now.date === d.oldDate; // R21: an edit never becomes an exception because of its date
    if (keptDate && !allowedOn('education', m.date)) d.dateRefused = 'likely';
    this.#finish(d, 'mismatch', keptDate ? `Tally saved the other changes but kept the old date.${d.dateRefused ? ' Check whether your Tally is a full version or in Education mode, which only accepts the 1st, 2nd and 31st.' : ''}`
      : `Tally saved this ${noun(d)} with different details. Correct it in Tally.`, now);
  }

  // The name was free just before sending, so a record with that name is this one.
  async #searchMaster(d: Draft, m: MasterMessage) {
    const found = masterDifferences(m, { groups: await this.#client.groups(d.companyGuid), ledgers: await this.#client.ledgers(d.companyGuid) });
    if (!found) return this.#notFound(d);
    d.differences = found.differences;
    if (found.differences.length) this.#finish(d, 'mismatch', `Tally saved this ${noun(d)} with different details. Correct it in Tally.`, undefined, found.guid);
    else this.#finish(d, 'posted', 'Saved in Tally and checked against what you approved.', undefined, found.guid);
  }

  async #searchStock(d: Draft, m: StockMessage) {
    this.#client.forget(d.companyGuid); // inventory is kept until the master counter moves, and a new record must be read whole
    const found = stockDifferences(m, await this.#client.inventory(d.companyGuid));
    if (!found) return this.#notFound(d);
    d.differences = found.differences;
    if (found.differences.length) this.#finish(d, 'mismatch', `Tally saved this ${noun(d)} with different details. Correct it in Tally.`, undefined, found.guid);
    else this.#finish(d, 'posted', 'Saved in Tally and checked against what you approved.', undefined, found.guid);
  }

  #notFound(d: Draft) {
    d.canResend = d.masterId === null;
    d.missing = !d.canResend;
    d.note = !d.canResend ? `Tally reported this ${noun(d)} as saved, but it is not there now. Someone may have deleted it. Check in Tally.`
      : `No matching ${noun(d)} was found in Tally. You can send it again safely${isMaster(d.message) || isStock(d.message) ? '.' : ': it keeps the same ID.'}`;
  }

  async #search(d: Draft) {
    if (d.action !== 'create') return this.#searchChange(d);
    if (isMaster(d.message)) return this.#searchMaster(d, d.message);
    if (isStock(d.message)) return this.#searchStock(d, d.message);
    if (isRemoval(d.message)) return;
    const message = d.message;
    const company: Company = await this.#client.company(d.companyGuid);
    const changed = await this.#client.changedSince(company, d.baseline!);
    const found = d.masterId !== null
      ? changed.find((v) => v.masterId === d.masterId)
      : changed.find((v) => compare(message, v).length === 0);
    if (!found) return this.#notFound(d);
    d.differences = compare(message, found);
    if (!found.guid.startsWith(d.companyGuid)) d.differences.push('Company: the entry belongs to another company');
    if (d.differences.length) this.#finish(d, 'mismatch', `Tally saved this ${noun(d)} with different details. Correct it in Tally.`, found);
    else this.#finish(d, 'posted', 'Saved in Tally and checked against what you approved.', found);
  }
}

/** A bill that the voucher opened itself may keep its name, even when part of it was settled since. */
const notOwn = (old: Voucher | null, bills: Bill[]) => bills.filter((b) => !old?.lines?.some((l) => l.ledger === b.party && l.bills.some((o) => o.name === b.name && o.type === 'New Ref')));

const noun = (d: Draft) => (isStock(d.message) ? STOCK_NOUN[d.message.type] : ('typeName' in d.message ? d.message.typeName : d.message.type).toLowerCase());

function view(d: Draft): DraftView {
  const { id, action, changes, subject, state, company, companyGuid, message, warnings, fingerprint, note, voucher, differences: diff, canResend, missing, dateRefused, tallySays } = d;
  return { id, action, changes, subject, state, company, companyGuid, message, warnings, fingerprint, note, voucher, differences: diff, canResend, missing, dateRefused, tallySays };
}
