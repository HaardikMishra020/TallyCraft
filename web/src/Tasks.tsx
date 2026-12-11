// A task from the assistant other than a receipt or payment. It opens the same form as the menu does, already filled in, with what was
// understood listed above it. Nothing is sent to Tally until the user reviews and approves it there.
import { useEffect, useRef, useState } from 'react';
import type { Changes, Remark } from '../../server/assistant/forms.ts';
import type { Opened, Target } from '../../server/changes.ts';
import type { MasterType } from '../../server/masters.ts';
import { STOCK_NOUN } from '../../server/stock.ts';
import { api, figure, money, showDate, type Edition, type Ledger, type OpenCompany, type Setup, type StockType, type Voucher as Saved } from './api.ts';
import { Change, ledgerForm } from './Change.tsx';
import { Key } from './keys.tsx';
import { Master } from './Master.tsx';
import { Rosette } from './Rosette.tsx';
import { BLANK as BLANK_STOCK, StockFields, stockTitle } from './Stock.tsx';
import { Voucher } from './Voucher.tsx';
import { kindOf } from '../../server/vouchers.ts';
import { blankMaster, cardDraft, sameForm, type ChangeWork, type FormCard } from './work.ts';

type OpenedVoucher = { voucher: Saved; target: Target; problem: string; opened: Opened | null; copy: Opened | null };
const KINDS: (MasterType | StockType)[] = ['Ledger', 'Group', 'StockItem', 'Unit', 'StockGroup', 'StockCategory', 'Godown'];
const kindTitle = (k: MasterType | StockType) => (k === 'Ledger' || k === 'Group' ? k : stockTitle(k));

/** The short name of a task, for its tag. */
export function taskLabel(c: FormCard): string {
  if (c.type === 'Master') return c.master;
  if (c.type === 'Stock') return stockTitle(c.stock);
  if (c.type === 'Voucher') return c.typeName;
  return c.action === 'edit' ? 'Edit' : c.action;
}
/** One line about a task, for the list and the step bar. */
export function taskLine(c: FormCard, ledgers: Ledger[] | null): string {
  const d = cardDraft(c);
  if (c.type === 'Master' || c.type === 'Stock') return `${kindTitle(c.type === 'Master' ? c.master : c.stock)}${c.form.name ? ` ${c.form.name}` : ''}`;
  if (c.type === 'Voucher') {
    const party = d?.message && 'party' in d.message ? d.message.party : ledgers?.find((l) => l.guid === (c.form.partyGuid || c.form.lines[0]?.ledgerGuid))?.name;
    const paise = d?.message && 'paise' in d.message ? d.message.paise : 0;
    return `${c.typeName}${party ? `, ${party}` : ''}${paise ? `, ${figure(paise)}` : ''}`;
  }
  const what = c.record === 'ledger' ? `ledger ${c.ledger?.name ?? ''}`.trim() : c.found.length === 1 ? `${c.found[0].type} ${c.found[0].number}`.trim() : 'a voucher';
  return `${c.action === 'edit' ? 'Edit' : c.action} ${what}`;
}
export const taskGaps = (c: FormCard) => c.notes.filter((n) => n.from === 'missing').length;

/** Puts each new value the user asked for into the opened form. What cannot be placed is said, never guessed. */
export function applyChanges(w: ChangeWork, ch: Changes, setup: Setup): { work: ChangeWork; notes: Remark[] } {
  const notes: Remark[] = [];
  if (w.type === 'Ledger' && w.form) {
    return { work: { ...w, form: { ...w.form, ...(ch.name ? { name: ch.name } : {}), ...(ch.groupGuid ? { groupGuid: ch.groupGuid } : {}) } }, notes };
  }
  if ((w.type === 'Receipt' || w.type === 'Payment') && w.form) {
    const f = { ...w.form };
    if (ch.date) f.date = ch.date;
    if (ch.narration) f.narration = ch.narration;
    if (ch.partyGuid) f.partyGuid = ch.partyGuid;
    if (ch.accountGuid) f.accountGuid = ch.accountGuid;
    if (ch.amount) {
      f.amount = ch.amount;
      if (f.bills.length) notes.push({ label: 'Bills', from: 'missing', text: 'The bills it settles were left as they were. Check the amounts against them.' });
    }
    return { work: { ...w, form: f }, notes };
  }
  if (w.type === 'Voucher' && w.form) {
    const f = { ...w.form, lines: w.form.lines.map((l) => ({ ...l })) };
    if (ch.date) f.date = ch.date;
    if (ch.narration) f.narration = ch.narration;
    const invoice = kindOf(setup.types.find((t) => t.name === w.typeName)?.base ?? '')?.form === 'invoice';
    if (ch.partyGuid) { if (f.partyGuid) f.partyGuid = ch.partyGuid; else notes.push({ label: 'New party', from: 'missing', text: 'This voucher has no party. Change the lines on the form.' }); }
    if (ch.accountGuid) notes.push({ label: 'New cash or bank', from: 'missing', text: 'Change the ledger on the form.' });
    if (ch.amount) {
      if (f.lines.length === 2 && f.items.length === 0 && f.lines[0].side !== f.lines[1].side) f.lines.forEach((l) => { l.amount = ch.amount!; });
      else if (invoice && f.lines.length === 1 && f.items.length === 0) f.lines[0].amount = ch.amount;
      else notes.push({ label: 'New amount', from: 'missing', text: 'This voucher has several lines or goods, so the amount was not placed. Change it on the form.' });
    }
    return { work: { ...w, form: f }, notes };
  }
  return { work: w, notes };
}

/** What the assistant understood, each with how sure it is. */
export function Understood({ quote, notes, children }: { quote: string; notes: Remark[]; children?: React.ReactNode }) {
  if (!quote && !notes.length && !children) return null;
  return (
    <section className="understood" aria-label="What was understood">
      {quote && <p className="said-quote">From your words: “{quote}”</p>}
      {notes.length > 0 && <ul>{notes.map((n, i) => <li key={i} className={n.from}><b>{n.label}</b> <span>{n.text}</span></li>)}</ul>}
      {children}
    </section>
  );
}

type Props = {
  card: FormCard; set: (f: (c: FormCard) => FormCard) => void; company: OpenCompany; edition: Edition; offline: boolean; visible: boolean;
  ledgers: Ledger[] | null; ledgerError: string; setup: Setup | null; setupError: string; onPosted: () => void; back: () => void; next: { label: string; go: () => void };
};

export function TaskForm({ card: c, set, company, edition, offline, visible, ledgers, ledgerError, setup, setupError, onPosted, back, next }: Props) {
  if (!setup) return <p className="empty" role="status">{setupError || 'Loading from Tally…'}</p>;
  const reviewing = !!cardDraft(c);
  const switcher = (c.type === 'Master' || c.type === 'Stock') && !reviewing && (
    <p className="switch"><span>Not what you meant? Make it </span>
      {KINDS.filter((k) => k !== (c.type === 'Master' ? c.master : c.stock)).map((k) => (
        <button type="button" className="quiet" key={k} onClick={() => set((x) => {
          const name = x.type === 'Master' || x.type === 'Stock' ? x.form.name : '';
          const notes: Remark[] = [{ label: 'Kind', from: 'words', text: `Changed by you to a ${kindTitle(k).toLowerCase()}.` }];
          return k === 'Ledger' || k === 'Group' ? { key: x.key, quote: x.quote, notes, type: 'Master', master: k, form: { ...blankMaster, name }, draft: null }
            : { key: x.key, quote: x.quote, notes, type: 'Stock', stock: k, form: { ...BLANK_STOCK, name }, draft: null };
        })}>{STOCK_NOUN[k as StockType] ?? k.toLowerCase()}</button>
      ))}
    </p>
  );
  const above = !reviewing && <Understood quote={c.quote} notes={c.notes}>{switcher}</Understood>;

  if (c.type === 'Master') {
    return <>{above}
      <Master key={c.key + c.master} type={c.master} company={company} offline={offline} visible={visible} groups={setup.groups} form={c.form} draft={c.draft}
        setForm={(f) => set((x) => (x.type === 'Master' ? { ...x, form: f(x.form) } : x))} setDraft={(draft) => set((x) => (x.type === 'Master' ? { ...x, draft } : x))}
        checked={(draft, sent) => set((x) => (x.type === 'Master' && !x.draft && sameForm(x.form, sent) ? { ...x, draft } : x))} onPosted={onPosted} back={back} next={next} />
    </>;
  }
  if (c.type === 'Stock') {
    return <>{above}
      <StockFields key={c.key + c.stock} type={c.stock} company={company} offline={offline} visible={visible} onPosted={onPosted} back={back} next={next}
        slot={{ form: c.form, draft: c.draft }} setSlot={(f) => set((x) => (x.type === 'Stock' ? { ...x, ...f({ form: x.form, draft: x.draft }) } : x))} />
    </>;
  }
  if (c.type === 'Voucher') {
    const type = setup.types.find((t) => t.name === c.typeName);
    if (!type || !ledgers) return <p className="empty" role="status">{ledgerError || (type ? 'Loading from Tally…' : `There is no voucher type called ${c.typeName} any more.`)}</p>;
    return <>{above}
      <Voucher key={c.key} type={type} company={company} edition={edition} offline={offline} visible={visible} ledgers={ledgers} setup={setup} form={c.form} draft={c.draft}
        setForm={(f) => set((x) => (x.type === 'Voucher' ? { ...x, form: f(x.form) } : x))} setDraft={(draft) => set((x) => (x.type === 'Voucher' ? { ...x, draft } : x))}
        checked={(draft, sent) => set((x) => (x.type === 'Voucher' && !x.draft && sameForm(x.form, sent) ? { ...x, draft } : x))} onPosted={onPosted} back={back} next={next} />
    </>;
  }
  return <ChangeTask card={c} set={set} company={company} edition={edition} offline={offline} visible={visible} ledgers={ledgers} ledgerError={ledgerError} setup={setup} onPosted={onPosted} back={back} next={next} />;
}

function ChangeTask({ card: c, set, company, edition, offline, visible, ledgers, ledgerError, setup, onPosted, back, next }: Omit<Props, 'card' | 'setup' | 'setupError'> & { card: Extract<FormCard, { type: 'Change' }>; setup: Setup }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const tried = useRef(false);
  const put = (work: ChangeWork, more: Remark[] = []) => set((x) => (x.type === 'Change' ? { ...x, work, notes: [...x.notes, ...more] } : x));

  async function choose(i: number) {
    if (busy || offline) return;
    const v = c.found[i];
    const subject = `${v.type} ${v.number}`.trim();
    const target = { guid: v.guid, masterId: v.masterId, alterId: v.alterId };
    if (c.action !== 'edit') { put({ type: c.action, subject, target, from: 'write', draft: null }); return; }
    setBusy(true); setProblem('');
    try {
      const r = await api<OpenedVoucher>(`companies/${company.guid}/voucher?id=${v.masterId}`);
      const o = r.opened;
      if (!o) { setProblem(`This cannot be edited here. ${r.problem}`); return; }
      const about = { subject, target: r.target, from: 'write', draft: null };
      const opened: ChangeWork = o.type === 'Voucher' ? { ...about, type: o.type, typeName: o.message.typeName, form: o.form } : { ...about, type: o.type, form: o.form };
      const { work, notes } = applyChanges(opened, c.changes, setup);
      put(work, notes);
    } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
  }
  // With only one record that fits, it is opened straight away. Nothing is sent until the change is approved.
  useEffect(() => {
    if (c.work || tried.current || offline) return;
    tried.current = true;
    if (c.record === 'ledger' && c.ledger) {
      const l = c.ledger;
      const { work } = applyChanges({ type: 'Ledger', subject: l.name, target: { guid: l.guid, masterId: 0, alterId: l.alterId }, from: 'write', form: ledgerForm(l, setup), draft: null }, c.changes, setup);
      put(work);
    } else if (c.found.length === 1) void choose(0);
  });

  if (c.work) {
    return <>{!c.work.draft && <Understood quote={c.quote} notes={c.notes} />}
      <Change work={c.work} set={(f) => set((x) => (x.type === 'Change' && x.work ? { ...x, work: f(x.work) } : x))} company={company} edition={edition} offline={offline} visible={visible}
        ledgers={ledgers} ledgerError={ledgerError} setup={setup} onPosted={onPosted} leave={next.go} />
    </>;
  }
  return (
    <div className="note wait Plain">
      <Rosette />
      <h2>{c.action === 'edit' ? 'Which one to change?' : `Which one to ${c.action.toLowerCase()}?`}</h2>
      <Understood quote={c.quote} notes={c.notes} />
      {c.found.length > 1 && (
        <ul className="choose" aria-label="Vouchers that fit">{c.found.map((v, i) => (
          <li key={v.guid}><button className="open-row" disabled={offline || busy} onClick={() => void choose(i)}>
            <span className="tag Plain">{v.type}</span><span className="who"><b>{v.party || 'No party'}</b><small>{showDate(v.date)}{v.number && `, number ${v.number}`}</small></span>
            <b className="num">{v.total === null ? 'Not readable' : money(v.total)}</b>
          </button></li>
        ))}</ul>
      )}
      {c.found.length > 1 && <p className="hint">Only the 6 most recent are shown. If yours is not here, open it from Vouchers.</p>}
      {busy && <p role="status">Reading it from Tally…</p>}
      {problem && <p className="alert bad" role="alert">{problem}</p>}
      <div className="actions"><button onClick={back}>Back <Key>Esc</Key></button><a className="button" href="#vouchers">Open Vouchers</a></div>
    </div>
  );
}

