import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { isDate, latestAllowed } from '../../server/entries.ts';
import type { Target } from '../../server/changes.ts';
import { Amount } from './Amount.tsx';
import { Approval, useFlow, writing } from './Approval.tsx';
import {
  figure, fromInput, money, showDate, toInput, toPaise, useData, type Bill, type EntryDraft, type Edition, type EntryType, type Field, type Issue, type Ledger, type Note, type OpenCompany,
} from './api.ts';
import { Key, useKeys } from './keys.tsx';
import { LedgerPicker } from './Picker.tsx';
import { Mark } from './Mark.tsx';
import { Rosette } from './Rosette.tsx';
import { gaps, sameForm, today, type Form } from './work.ts';
import { inWords } from './words.ts';

/** Words that differ between the two vouchers. */
export const WORDS = {
  Receipt: { noun: 'receipt', party: 'Received from', account: 'Into' },
  Payment: { noun: 'payment', party: 'Paid to', account: 'From' },
};

type Props = {
  /** Set when a saved record is changed or copied. */
  target?: Target | null; heading?: string;
  type: EntryType; company: OpenCompany; edition: Edition; offline: boolean; visible: boolean;
  ledgers: Ledger[] | null; ledgerError: string;
  form: Form; setForm: (change: Partial<Form>) => void;
  draft: EntryDraft | null; setDraft: (d: EntryDraft | null) => void;
  /** Takes the result of a check, unless the entry was changed or opened for approval in the meantime. */
  checked: (d: EntryDraft, sent: Form) => void; onPosted: () => void;
  /** Leaves this screen, and what to do once it is posted. */
  back: () => void; next: { label: string; go: () => void };
  /** Set for an entry prepared by the assistant. `settle` is called when the user changes a field. */
  task?: { quote: string; notes: Partial<Record<Field, Note>>; remarks: string[]; auto: boolean; stopAuto: () => void; settle: (f: Field) => void; skip: (() => void) | null; remove: () => void };
};

export function Entry({ type, company, edition, offline, visible, ledgers, ledgerError, form, setForm, draft, setDraft, checked, onPosted, back, next, task, target = null, heading }: Props) {
  const id = useId();
  const notes = task?.notes ?? {};
  const w = WORDS[type];
  const [issues, setIssues] = useState<Issue[]>([]);
  const flow = useFlow({ draft, setDraft, noun: w.noun, onPosted, finish: task?.remove ?? next.go });
  const { busy, error, setError } = flow;
  const el = useRef<HTMLFormElement>(null);
  const aim = useRef<string | null>(null); // the field to go to when the form opens
  const tried = useRef(false);
  const missing = gaps(form, edition, notes);

  const focus = (field: string | undefined) => {
    const box = el.current?.querySelector<HTMLElement>(`[data-field="${field}"] :is(input, button)`) ?? el.current?.querySelector<HTMLElement>('input');
    box?.focus();
  };
  const editing = visible && !draft && !!ledgers && !(task?.auto);
  useEffect(() => {
    if (editing && !writing() && (aim.current || !el.current?.contains(document.activeElement))) focus(aim.current ?? missing[0]);
    if (editing) aim.current = null;
  }, [editing]);
  // After a failed review, start at the first problem on the screen. Later changes only clear messages and must not move the cursor.
  const toFix = useRef(false);
  useEffect(() => {
    if (!toFix.current) return;
    toFix.current = false;
    (el.current?.querySelector<HTMLElement>('[aria-invalid=true]') ?? el.current?.querySelector<HTMLElement>('[data-field=bills] :is(input, button)'))?.focus();
  }, [issues]);

  const p = ledgers?.find((l) => l.guid === form.partyGuid);
  const a = ledgers?.find((l) => l.guid === form.accountGuid);
  const open = useData<Bill[]>(!draft && p?.billWise && isDate(form.date) ? `companies/${company.guid}/bills?type=${type}&date=${form.date}${target ? `&except=${target.masterId}` : ''}` : null, `${company.masters}|${company.vouchers}`);
  const due = (open.data ?? []).filter((b) => b.party === p?.name);
  const total = toPaise(form.amount);
  const settled = form.bills.reduce((s, b) => s + toPaise(b.amount), 0);
  const issue = (f: string) => issues.filter((i) => i.field === f && i.level === 'error').map((i) => i.message).join(' ');
  const clear = (field: Field) => { if (issue(field)) setIssues((x) => x.filter((i) => i.field !== field)); task?.settle(field); };
  /** The bills may no longer fit, but a bill the user mentioned and nobody has chosen yet stays in view. */
  const recheckBills = () => { if (notes.bills?.from === 'missing') setIssues((x) => x.filter((i) => i.field !== 'bills')); else clear('bills'); };

  const newest = useRef(form);
  newest.current = form;
  async function check() {
    if (busy || offline) return;
    const sent = form;
    const r = await flow.prepare({
      ...form, type, target, companyGuid: company.guid, neftReference: a?.kind === 'bank' ? form.neftReference : '', bills: p?.billWise ? form.bills : [],
    }, () => sameForm(newest.current, sent));
    if (r === 'changed') return;
    if (r) { toFix.current = !r.draft; setIssues(r.issues); }
    if (r?.draft) checked(r.draft, sent); else task?.stopAuto();
  }
  // A complete entry goes straight to approval. Checking it only reads from Tally.
  useEffect(() => {
    if (!visible || draft || !task?.auto || !ledgers || tried.current) return;
    if (missing.length || offline) { task.stopAuto(); return; }
    tried.current = true;
    void check();
  });

  const edit = (field: string | null) => { aim.current = field; task?.stopAuto(); setError(''); setDraft(null); };
  useKeys({ 'Ctrl+A': () => void check(), F2: () => focus('date'), Escape: back, 'Ctrl+Q': back, 'Alt+D': task?.remove }, editing);

  if (draft) {
    return <Review draft={draft} flow={flow} offline={offline} visible={visible} edit={edit} next={next} task={task} />;
  }
  if (!company.writable) return <div className="empty"><h2>{company.name} is view only</h2><p>This app can only post to companies listed in config.json.</p></div>;
  if (!ledgers) return <p className="empty" role="status">{ledgerError || 'Loading ledgers from Tally…'}</p>;
  if (task?.auto) return <div className={`note wait ${type}`}><Rosette /><p role="status">Checking this {w.noun} with Tally…</p></div>;

  const addBill = (b?: Bill) => {
    const left = Math.max(0, total - settled);
    const take = b ? Math.min(b.due, left || b.due) : left;
    clear('bills');
    setForm({ bills: [...form.bills, { name: b?.name ?? '', type: b ? 'Agst Ref' : 'New Ref', amount: take ? (take / 100).toFixed(2) : '' }] });
  };
  const changeBill = (i: number, v: Partial<Form['bills'][number]>) => { clear('bills'); setForm({ bills: form.bills.map((b, j) => (j === i ? { ...b, ...v } : b)) }); };
  // As in Tally: Enter goes to the next field, and after the last one the voucher is ready to accept.
  const onEnter = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement) || e.nativeEvent.isComposing || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const boxes = [...el.current!.querySelectorAll('input')];
    const following = boxes[boxes.indexOf(e.target) + 1];
    if (following) { following.focus(); following.select(); } else void check();
  };
  const usable = isDate(form.date) ? latestAllowed(edition, form.date > today() ? today() : form.date) : latestAllowed(edition, today());
  const wrongDate = missing.includes('date');

  return (
    <form className="voucher" ref={el} noValidate onSubmit={(e) => { e.preventDefault(); void check(); }} onKeyDown={onEnter} aria-label={`${type} form`}>
      {task?.remarks.map((x) => <p className="alert warn" key={x}>{x}</p>)}
      <div className={`note ${type}`}>
        <Rosette />
        <h2>{heading ?? type}</h2>
        <div className="field amount" data-field="amount">
          <label htmlFor={`${id}-amount`}>Amount<Mark note={notes.amount} /></label>
          <div className="figure"><span aria-hidden="true">₹</span>
            <Amount id={`${id}-amount`} value={form.amount} invalid={!!issue('amount')} describedBy={`${id}-amount-hint`} onChange={(amount) => { setForm({ amount }); clear('amount'); recheckBills(); }} />
          </div>
          <p id={`${id}-amount-hint`} className={issue('amount') ? 'hint bad' : 'spoken'}>{issue('amount') || inWords(total) || notes.amount?.text || 'The amount in words appears here'}</p>
        </div>
        <div className="sides">
          <LedgerPicker field="party" label={w.party} ledgers={ledgers.filter((l) => l.kind === 'other' && l.group !== 'Primary')} value={form.partyGuid}
            onChange={(partyGuid) => { setForm({ partyGuid, bills: [] }); clear('party'); recheckBills(); }} error={issue('party')} note={notes.party} />
          <LedgerPicker field="account" label={w.account} ledgers={ledgers.filter((l) => l.kind !== 'other')} value={form.accountGuid}
            onChange={(accountGuid) => { setForm({ accountGuid }); clear('account'); clear('neftReference'); }} error={issue('account')} note={notes.account} />
        </div>
      </div>

      <div className="below">
        <div className="stack">
          <div className="field" data-field="date">
            <label htmlFor={`${id}-date`}>Date<Mark note={notes.date} /> <Key>F2</Key></label>
            <input id={`${id}-date`} type="date" value={toInput(form.date)} aria-invalid={!!issue('date')} aria-describedby={`${id}-date-hint`}
              onChange={(e) => { setForm({ date: fromInput(e.target.value) }); clear('date'); recheckBills(); }} />
            <p id={`${id}-date-hint`} className={issue('date') ? 'hint bad' : 'hint'}>
              {issue('date') || notes.date?.text || (edition === 'education' ? 'Education mode: 1st, 2nd or 31st only' : '')}
            </p>
            {wrongDate && <div className="chips"><button type="button" onClick={() => { setForm({ date: usable }); clear('date'); recheckBills(); focus('date'); }}>Use {showDate(usable)}</button></div>}
          </div>
          {a?.kind === 'bank' && (
            <div className="field" data-field="neftReference">
              <label htmlFor={`${id}-neft`}>NEFT reference <i>optional</i></label>
              <input id={`${id}-neft`} autoComplete="off" value={form.neftReference} aria-invalid={!!issue('neftReference')} aria-describedby={`${id}-neft-hint`}
                onChange={(e) => { setForm({ neftReference: e.target.value }); clear('neftReference'); }} />
              <p id={`${id}-neft-hint`} className="hint bad">{issue('neftReference')}</p>
            </div>
          )}
          <div className="field" data-field="narration">
            <label htmlFor={`${id}-narration`}>Narration <i>optional</i></label>
            <input id={`${id}-narration`} autoComplete="off" value={form.narration} aria-invalid={!!issue('narration')} aria-describedby={`${id}-narration-hint`}
              onChange={(e) => { setForm({ narration: e.target.value }); clear('narration'); }} />
            <p id={`${id}-narration-hint`} className="hint bad">{issue('narration')}</p>
          </div>
        </div>
        <div className="stack">
          {p?.billWise && (
            <div className="bills" role="group" aria-label="Bills settled" data-field="bills">
              <h3>Bills settled<Mark note={notes.bills} /></h3>
              {open.error && <p className="hint bad">{open.error}</p>}
              {form.bills.map((b, i) => (
                <div className="bill" key={i}>
                  {b.type === 'Agst Ref' ? <span>{b.name}<small>{open.data ? `${money(due.find((d) => d.name === b.name)?.due ?? 0)} due` : ' '}</small></span>
                    : <input aria-label="New reference" placeholder="New reference" value={b.name} onChange={(e) => changeBill(i, { name: e.target.value })} />}
                  <Amount label={`Amount for ${b.name || 'new reference'}`} value={b.amount} onChange={(amount) => changeBill(i, { amount })} />
                  <button type="button" className="quiet" aria-label={`Remove ${b.name || 'reference'}`}
                    onClick={() => { clear('bills'); setForm({ bills: form.bills.filter((_, j) => j !== i) }); focus('bills'); }}>Remove</button>
                </div>
              ))}
              <div className="chips">
                {due.filter((d) => !form.bills.some((b) => b.name === d.name)).slice(0, 12).map((d) => (
                  <button type="button" key={d.name} onClick={() => addBill(d)}>{d.name}, {money(d.due)}</button>
                ))}
                <button type="button" onClick={() => addBill()}>New reference</button>
              </div>
              <p className={issue('bills') ? 'hint bad' : 'hint'}>
                {issue('bills') || [notes.bills?.text, form.bills.length ? `${money(settled)} of ${money(total)} matched to bills` : notes.bills?.from !== 'missing' && 'Optional. Leave empty if it is not for a particular bill.'].filter(Boolean).join(' ')}
              </p>
            </div>
          )}
          <Lines type={type} account={a?.name ?? 'Cash or bank'} party={p?.name ?? 'Party'} paise={total} />
          {task?.quote && <p className="quote"><span>Your words</span> “{task.quote}”</p>}
        </div>
      </div>
      {error && <p className="alert bad" role="alert">{error}</p>}
      <p className="sr" role="status">{issues.filter((i) => i.level === 'error').length > 0 && `${issues.filter((i) => i.level === 'error').length} to fix`}</p>
      <div className="actions">
        <button className="primary" aria-disabled={busy || offline}>{busy ? 'Checking…' : target ? 'Review changes' : `Review ${w.noun}`} <Key>Ctrl A</Key></button>
        <button type="button" onClick={back}>Back <Key>Esc</Key></button>
        {task?.skip && <button type="button" onClick={task.skip}>Skip for now <Key>PgDn</Key></button>}
        {task && <button type="button" className="quiet" onClick={task.remove}>Remove <Key>Alt D</Key></button>}
        <span className="aside">Nothing is saved until you approve it.</span>
      </div>
    </form>
  );
}

function Lines({ type, account, party, paise }: { type: EntryType; account: string; party: string; paise: number }) {
  const [debit, credit] = type === 'Receipt' ? [account, party] : [party, account];
  return (
    <table className="lines" aria-label="Effect on the books">
      <thead><tr><th>Ledger</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
      <tbody>
        <tr><td>{debit}</td><td className="num">{money(paise)}</td><td /></tr>
        <tr><td>{credit}</td><td /><td className="num">{money(paise)}</td></tr>
      </tbody>
    </table>
  );
}

/** A guessed value keeps its dashed outline and its reason until the entry is approved or the value is changed. */
const Value = ({ note, children }: { note?: Note; children: ReactNode }) =>
  (note?.from === 'suggested' ? <><b className="guess">{children}</b><span className="why">Guessed. {note.text}</span></> : <b>{children}</b>);

function Review({ draft: d, flow, offline, visible, edit, next, task }: {
  draft: EntryDraft; flow: ReturnType<typeof useFlow>; offline: boolean; visible: boolean; edit: (field: string | null) => void; next: Props['next']; task: Props['task'];
}) {
  const m = d.message;
  const w = WORDS[m.type];
  const reviewing = d.state === 'review';
  const notes = reviewing ? task?.notes ?? {} : {};
  const forgotten = reviewing && notes.bills?.from === 'missing'
    && (m.bills.length || !notes.bills.said ? notes.bills.text : `You mentioned ${notes.bills.said.join(', ')}. This ${w.noun} is not matched to ${notes.bills.said.length > 1 ? 'those bills' : 'that bill'}.`);
  return (
    <Approval draft={d} name={m.type} tone={m.type} flow={flow} offline={offline} visible={visible} edit={edit} next={next} skip={task?.skip} remove={task?.remove}
      notices={<>
        {forgotten && <p className="alert warn">{forgotten} <button onClick={() => edit('bills')}>Choose a bill</button></p>}
        {reviewing && task?.remarks.map((x) => <p className="alert warn" key={x}>{x}</p>)}
      </>}
      facts={<>
        <p><span>Date</span><Value note={notes.date}>{showDate(m.date)}</Value></p>
        <div>
          <p><span>{m.bills.length > 1 ? 'Settles bills' : 'Settles bill'}</span>
            {m.bills.length ? <Value note={notes.bills}>{m.bills.map((b) => <span className="line" key={b.name}>{b.name}, {money(b.paise)}{b.type === 'New Ref' && ' (new reference)'}</span>)}</Value> : 'None'}</p>
          {m.narration && <p><span>Narration</span>{m.narration}</p>}
          {task?.quote && <p><span>Your words</span>“{task.quote}”</p>}
        </div>
        <div><Lines type={m.type} account={m.account} party={m.party} paise={m.paise} /><p className="books"><span>In the books of</span> {d.company}</p></div>
      </>}>
      <div className="sum"><Value note={notes.amount}>{figure(m.paise)}</Value></div>
      <p className="spoken">{inWords(m.paise)}</p>
      <div className="sides">
        <p><span>{w.party}</span><Value note={notes.party}>{m.party}</Value></p>
        <p><span>{w.account}</span><Value note={notes.account}>{m.account}</Value>{m.neftReference && <span>by NEFT, {m.neftReference}</span>}</p>
      </div>
    </Approval>
  );
}
