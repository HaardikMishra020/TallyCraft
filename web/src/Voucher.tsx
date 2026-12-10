import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { isDate, latestAllowed, type Issue } from '../../server/entries.ts';
import { itemValue, kindOf } from '../../server/vouchers.ts';
import type { Target } from '../../server/changes.ts';
import { Amount } from './Amount.tsx';
import { Approval, useFlow } from './Approval.tsx';
import {
  figure, fromInput, money, nounOf, showDate, toInput, toPaise, useData, type Bill, type DraftView, type Edition, type Ledger, type OpenCompany, type Setup, type VoucherMessage, type VoucherType,
} from './api.ts';
import { Key, useKeys } from './keys.tsx';
import { LedgerPicker, Picker } from './Picker.tsx';
import { Rosette } from './Rosette.tsx';
import { item, line, plainAmount, sameForm, today, type VoucherForm } from './work.ts';
import { inWords } from './words.ts';

type Line = VoucherForm['lines'][number];
type Item = VoucherForm['items'][number];
const first = <T,>(all: T[], is: (x: T) => boolean) => [...all.filter(is), ...all.filter((x) => !is(x))];

type Props = {
  /** Set when a saved record is changed or copied. */
  target?: Target | null; heading?: string;
  type: VoucherType; company: OpenCompany; edition: Edition; offline: boolean; visible: boolean; ledgers: Ledger[]; setup: Setup;
  form: VoucherForm; setForm: (f: (x: VoucherForm) => VoucherForm) => void;
  draft: DraftView<VoucherMessage> | null; setDraft: (d: DraftView<VoucherMessage> | null) => void;
  checked: (d: DraftView<VoucherMessage>, sent: VoucherForm) => void; onPosted: () => void; back: () => void; next: { label: string; go: () => void };
};

/** Every voucher except the simple receipt and payment. What it asks for depends on the type. */
export function Voucher({ type, company, edition, offline, visible, ledgers, setup, form, setForm, draft, setDraft, checked, onPosted, back, next, target = null, heading }: Props) {
  const id = useId();
  const kind = kindOf(type.base)!;
  const noun = nounOf(type.name);
  const [issues, setIssues] = useState<Issue[]>([]);
  const flow = useFlow({ draft, setDraft, noun, onPosted, finish: next.go });
  const { busy, error, setError } = flow;
  const el = useRef<HTMLFormElement>(null);
  const aim = useRef<string | null>(null); // the field to go to when the form opens
  const focus = (field: string | null) => (el.current?.querySelector<HTMLElement>(`[data-field="${field}"] input`) ?? el.current?.querySelector<HTMLElement>('input'))?.focus();
  const editing = visible && !draft;
  useEffect(() => {
    if (editing && (aim.current || !el.current?.contains(document.activeElement))) focus(aim.current);
    if (editing) aim.current = null;
  }, [editing]);
  // Where to go after the next change: a row that was just added, or the first problem after a failed review.
  const wanted = useRef<string | null>(null);
  useEffect(() => {
    const at = wanted.current;
    if (!at) return;
    wanted.current = null;
    if (at !== 'problem') { focus(at); return; }
    (el.current?.querySelector<HTMLElement>('[aria-invalid=true]') ?? el.current?.querySelector('.problem')?.closest('.rows')?.querySelector<HTMLElement>('input, button'))?.focus();
  });

  const problems = issues.filter((i) => i.level === 'error');
  const issue = (f: string) => problems.filter((i) => i.field === f).map((i) => i.message).join(' ');
  const set = (change: Partial<VoucherForm>, ...fields: string[]) => {
    setForm((x) => ({ ...x, ...change }));
    setIssues((x) => x.filter((i) => !fields.some((f) => i.field === f || i.field.startsWith(`${f}.`))));
  };
  const solved = (list: string, i: number) => setIssues((x) => x.filter((y) => y.field !== `${list}.${i}` && y.field !== list));
  const changeLine = (i: number, v: Partial<Line>) => { setForm((x) => ({ ...x, lines: x.lines.map((l, j) => (j === i ? { ...l, ...v } : l)) })); solved('lines', i); };
  const changeItem = (i: number, v: Partial<Item>) => { setForm((x) => ({ ...x, items: x.items.map((l, j) => (j === i ? { ...l, ...v } : l)) })); solved('items', i); };
  const dropLine = (i: number) => { set({ lines: form.lines.filter((_, j) => j !== i) }, 'lines'); wanted.current = `lines.${Math.max(0, i - 1)}`; };
  const dropItem = (i: number) => { set({ items: form.items.filter((_, j) => j !== i) }, 'items'); wanted.current = `items.${Math.max(0, i - 1)}`; };

  const stockOf = (i: Item) => setup.items.find((x) => x.guid === i.itemGuid);
  const valueOf = (i: Item) => { const s = stockOf(i); return (s && itemValue(i.quantity, i.rate, s.decimals)?.paise) ?? 0; };
  const sum = (side: Line['side']) => form.lines.reduce((s, l) => s + (l.side === side ? toPaise(l.amount) : 0), 0);
  const [debit, credit] = [sum('Dr'), sum('Cr')];
  const worth = (side?: Item['side']) => form.items.reduce((s, i) => s + (!side || i.side === side ? valueOf(i) : 0), 0);
  const total = kind.form === 'lines' ? Math.max(debit, credit) : kind.form === 'stock' ? Math.max(worth('in'), worth('out'))
    : worth() + form.lines.reduce((s, l) => s + (l.less ? -1 : 1) * toPaise(l.amount), 0);

  const addLine = () => {
    const side = debit < credit ? 'Dr' : 'Cr';
    set({ lines: [...form.lines, line(side, kind.form === 'lines' ? plainAmount(Math.abs(debit - credit)) : '')] }, 'lines');
    wanted.current = `lines.${form.lines.length}`;
  };
  const addItem = (side: Item['side'] = 'in') => { set({ items: [...form.items, item(side)] }, 'items'); wanted.current = `items.${form.items.length}`; };

  const invoice = kind.form === 'invoice' ? kind : null;
  const party = invoice ? ledgers.find((l) => l.guid === form.partyGuid) : undefined;
  const against = invoice?.bill === 'against' && !!party?.billWise;
  const open = useData<Bill[]>(!draft && against && isDate(form.date) ? `companies/${company.guid}/bills?type=${invoice.owed}&date=${form.date}${target ? `&except=${target.masterId}` : ''}` : null, `${company.masters}|${company.vouchers}`);
  const due = (open.data ?? []).filter((b) => b.party === party?.name);

  const newest = useRef(form);
  newest.current = form;
  async function check() {
    if (busy || offline) return;
    const sent = form;
    // Rows nobody touched are not part of the voucher.
    const lines = form.lines.filter((l) => l.ledgerGuid || l.amount);
    const items = form.items.filter((i) => i.itemGuid || i.quantity || i.rate);
    const r = await flow.prepare({ ...form, lines, items, bill: party?.billWise ? form.bill : '', type: 'Voucher', target, companyGuid: company.guid, typeGuid: type.guid }, () => sameForm(newest.current, sent));
    if (!r || r === 'changed') return;
    const onScreen = (f: string) => {
      const [list, n] = f.split('.');
      if (n === undefined) return f;
      return `${list}.${list === 'lines' ? form.lines.indexOf(lines[Number(n)]) : form.items.indexOf(items[Number(n)])}`;
    };
    if (!r.draft) wanted.current = 'problem';
    setIssues(r.issues.map((i) => ({ ...i, field: onScreen(i.field) })));
    if (r.draft) checked(r.draft, sent);
  }
  const edit = (field: string | null) => { aim.current = field; setError(''); setDraft(null); };
  useKeys({ 'Ctrl+A': () => void check(), F2: () => focus('date'), Escape: back, 'Ctrl+Q': back }, editing);

  if (draft) return <Review draft={draft} flow={flow} offline={offline} visible={visible} edit={edit} next={next} />;

  // As in Tally: Enter goes to the next field, and a voucher that does not balance yet gets another line.
  const onEnter = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement) || e.nativeEvent.isComposing || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const last = form.lines.length - 1;
    if (kind.form === 'lines' && debit !== credit && e.target.matches(`[data-row="lines.${last}"] > input`) && form.lines.every((l) => l.ledgerGuid && l.amount)) { addLine(); return; }
    const boxes = [...el.current!.querySelectorAll('input')];
    const following = boxes[boxes.indexOf(e.target) + 1];
    if (following) { following.focus(); following.select(); } else void check();
  };

  const usable = latestAllowed(edition, isDate(form.date) && form.date <= today() ? form.date : today());
  const usableLedgers = ledgers.filter((l) => l.group !== 'Primary');
  const forLines = usableLedgers.filter((l) => {
    if (kind.form !== 'lines' || kind.money === 'none') return l.kind === 'other';
    return kind.money !== 'only' || l.kind !== 'other';
  });
  const sides = type.base === 'Contra' ? { Dr: 'Into', Cr: 'From' } : { Dr: 'Debit', Cr: 'Credit' };
  const noLedgers = invoice?.goods === 'rejection';
  const withGodown = setup.godowns.length > 1;

  const text = (field: 'reference' | 'tracking' | 'narration' | 'bill', label: string, hint = '', optional = true) => (
    <div className="field" data-field={field}>
      <label htmlFor={`${id}-${field}`}>{label}{optional && <i> optional</i>}</label>
      <input id={`${id}-${field}`} autoComplete="off" value={form[field]} aria-invalid={!!issue(field)} aria-describedby={`${id}-${field}-hint`} onChange={(e) => set({ [field]: e.target.value }, field)} />
      <p id={`${id}-${field}-hint`} className={issue(field) ? 'hint bad' : 'hint'}>{issue(field) || hint}</p>
    </div>
  );
  const choice = (label: string, options: [string, boolean, () => void][]) => (
    <div className="segments" role="group" aria-label={label}>{options.map(([name, on, go]) => <button type="button" key={name} aria-pressed={on} onClick={go}>{name}</button>)}</div>
  );
  /** A line of the voucher: which side, which ledger, how much. */
  const lineRow = (l: Line, i: number) => (
    <div className="entry-row" data-row={`lines.${i}`} key={i}>
      {kind.form === 'lines' ? choice(`Side of line ${i + 1}`, [[sides.Dr, l.side === 'Dr', () => changeLine(i, { side: 'Dr' })], [sides.Cr, l.side === 'Cr', () => changeLine(i, { side: 'Cr' })]])
        : choice(`Add or take off line ${i + 1}`, [['Add', !l.less, () => changeLine(i, { less: false })], ['Less', l.less, () => changeLine(i, { less: true })]])}
      <LedgerPicker inRow field={`lines.${i}`} label={`Ledger ${i + 1}`} ledgers={forLines} value={l.ledgerGuid} error={issue(`lines.${i}`)} elsewhere={!!l.ledgerGuid && !toPaise(l.amount)} onChange={(ledgerGuid) => {
        const rest = l.side === 'Dr' ? credit - debit : debit - credit; // what would make both sides equal
        changeLine(i, { ledgerGuid, ...(kind.form === 'lines' && ledgerGuid && !l.amount && rest > 0 ? { amount: plainAmount(rest) } : {}) });
      }} />
      <Amount label={`Amount ${i + 1}`} placeholder="Amount" value={l.amount} invalid={!!issue(`lines.${i}`) && !!l.ledgerGuid && !toPaise(l.amount)} onChange={(amount) => changeLine(i, { amount })} />
      <button type="button" className="quiet" aria-label={`Remove line ${i + 1}`} disabled={kind.form === 'lines' && form.lines.length <= 2} onClick={() => dropLine(i)}>Remove</button>
    </div>
  );
  const itemRow = (x: Item, i: number) => {
    const s = stockOf(x);
    const number = !!issue(`items.${i}`) && !!s && !s.problem && !valueOf(x); // the item is fine, its quantity or rate is not
    const badQuantity = number && !itemValue(x.quantity, '1', s.decimals);
    return (
    <div className={withGodown ? 'entry-row goods stored' : 'entry-row goods'} data-row={`items.${i}`} key={i}>
      <Picker inRow field={`items.${i}`} label={`Item ${i + 1}`} what="stock item" value={x.itemGuid} error={issue(`items.${i}`)} elsewhere={number} onChange={(itemGuid) => changeItem(i, { itemGuid })}
        options={setup.items.map((o) => ({ guid: o.guid, name: o.name, detail: o.problem ? `Cannot be used here. ${o.problem}` : `Counted in ${o.unit}` }))} />
      {withGodown && (
        <select aria-label={`Godown for item ${i + 1}`} value={x.godownGuid} onChange={(e) => changeItem(i, { godownGuid: e.target.value })}>
          <option value="">Godown</option>{setup.godowns.map((g) => <option key={g.guid} value={g.guid}>{g.name}</option>)}
        </select>
      )}
      <div className="unit"><Amount label={`Quantity of item ${i + 1}`} placeholder="Quantity" value={x.quantity} invalid={badQuantity} onChange={(quantity) => changeItem(i, { quantity })} /><span>{stockOf(x)?.unit}</span></div>
      <Amount label={`Rate of item ${i + 1}`} placeholder="Rate" value={x.rate} invalid={number && !badQuantity} onChange={(rate) => changeItem(i, { rate })} />
      <b className="num">{money(valueOf(x))}</b>
      <button type="button" className="quiet" aria-label={`Remove item ${i + 1}`} onClick={() => dropItem(i)}>Remove</button>
    </div>
    );
  };
  const goods = (title: string, side?: Item['side']) => (
    <div className="rows" role="group" aria-label={title} key={title}>
      <h3>{title}</h3>
      {form.items.map((x, i) => (!side || x.side === side) && itemRow(x, i))}
      {setup.items.length > 0 && <div className="chips"><button type="button" onClick={() => addItem(side)}>Add item</button></div>}
      {side !== 'out' && issue('items') && <p className="problem hint bad">{issue('items')}</p>}
    </div>
  );
  const balanceNote = issue('lines') || (kind.form !== 'lines' ? (company.gst && invoice?.bill ? 'GST is not worked out for you. Add each tax ledger with its amount.' : '')
    : debit !== credit && type.base === 'Contra' ? `${money(debit - credit)} more has to ${debit > credit ? 'come from' : 'go into'} an account`
    : debit !== credit ? `${sides.Dr} ${money(debit)}, ${sides.Cr.toLowerCase()} ${money(credit)}. ${money(debit - credit)} is still missing on the ${(debit > credit ? sides.Cr : sides.Dr).toLowerCase()} side.`
      : debit ? `Both sides come to ${money(debit)}` : 'Both sides must come to the same total');

  if (!setup.items.length && (kind.form === 'stock' || invoice?.goods)) {
    return <div className="empty"><h2>{company.name} has no stock items</h2><p>A {noun} is about goods. Make the stock items in Tally, and this form opens by itself.</p></div>;
  }
  return (
    <form className="voucher" ref={el} noValidate onSubmit={(e) => { e.preventDefault(); void check(); }} onKeyDown={onEnter} aria-label={`${type.name} form`}>
      <div className="note Plain">
        <Rosette />
        <h2>{heading ?? type.name}</h2>
        <div className="sum"><b>{figure(Math.max(0, total))}</b></div>
        <p className="spoken">{inWords(total) || 'The total appears here in words'}</p>

        {invoice && (
          <div className="sides">
            <LedgerPicker field="party" label={invoice.party} value={form.partyGuid} error={issue('party')} onChange={(partyGuid) => set({ partyGuid, bill: '' }, 'party', 'bill')}
              ledgers={first(usableLedgers, (l) => l.builtIn === (invoice.owed === 'Receipt' ? 'Sundry Debtors' : 'Sundry Creditors'))} />
            {form.items.length > 0 && !noLedgers && (
              <LedgerPicker field="account" label="Goods booked to" value={form.accountGuid} error={issue('account')} onChange={(accountGuid) => set({ accountGuid }, 'account')}
                ledgers={first(usableLedgers.filter((l) => l.kind === 'other'), (l) => l.builtIn === (invoice.owed === 'Receipt' ? 'Sales Accounts' : 'Purchase Accounts'))} />
            )}
          </div>
        )}
        {invoice && setup.items.length > 0 && goods('Goods')}
        {kind.form === 'stock' && <>{goods('Goods used or moved out', 'out')}{goods('Goods made or moved in', 'in')}</>}
        {kind.form !== 'stock' && !noLedgers && (
          <div className="rows" role="group" aria-label="Lines">
            {invoice && <h3>{form.items.length ? 'Tax, charges and discounts' : 'Amounts'}</h3>}
            {form.lines.map(lineRow)}
            <div className="balance">
              <button type="button" onClick={addLine}>Add line</button>
              <p className={issue('lines') ? 'problem hint bad' : 'hint'} role="status">{balanceNote}</p>
            </div>
          </div>
        )}
      </div>

      <div className="below">
        <div className="stack">
          <div className="field" data-field="date">
            <label htmlFor={`${id}-date`}>Date <Key>F2</Key></label>
            <input id={`${id}-date`} type="date" value={toInput(form.date)} aria-invalid={!!issue('date')} aria-describedby={`${id}-date-hint`} onChange={(e) => set({ date: fromInput(e.target.value) }, 'date', 'bill')} />
            <p id={`${id}-date-hint`} className={issue('date') ? 'hint bad' : 'hint'}>{issue('date') || (edition === 'education' ? 'Education mode: 1st, 2nd or 31st only' : '')}</p>
            {form.date !== usable && <div className="chips"><button type="button" onClick={() => { set({ date: usable }, 'date'); focus('date'); }}>Use {showDate(usable)}</button></div>}
          </div>
          {invoice?.goods === 'order' && (
            <div className="field" data-field="dueDate">
              <label htmlFor={`${id}-due`}>Due on</label>
              <input id={`${id}-due`} type="date" value={toInput(form.dueDate)} aria-invalid={!!issue('dueDate')} aria-describedby={`${id}-due-hint`} onChange={(e) => set({ dueDate: fromInput(e.target.value) }, 'dueDate')} />
              <p id={`${id}-due-hint`} className="hint bad">{issue('dueDate')}</p>
            </div>
          )}
          {!invoice && text('narration', 'Narration')}
        </div>
        {invoice && (
          <div className="stack">
            {invoice.goods && text('tracking', invoice.goods === 'order' ? 'Order number' : 'Note number', '', false)}
            {invoice.goods !== 'order' && text('reference', type.base === 'Purchase' ? 'Supplier invoice number' : 'Reference number')}
            {invoice.bill === 'new' && party?.billWise && text('bill', 'Bill reference', form.bill ? 'Later receipts and payments can be matched to it.' : 'Without one, the amount is kept on account.')}
            {against && (
              <div className="field" data-field="bill" role="group" aria-label="Against bill">
                <h3>Against bill</h3>
                {due.length > 0 && (
                  <div className="chips">{due.slice(0, 12).map((b) => (
                    <button type="button" key={b.name} aria-pressed={form.bill === b.name} onClick={() => set({ bill: form.bill === b.name ? '' : b.name }, 'bill')}>{b.name}, {money(b.due)}</button>
                  ))}</div>
                )}
                <p className={issue('bill') || open.error ? 'hint bad' : 'hint'}>
                  {issue('bill') || open.error || (!open.data ? 'Loading bills from Tally…' : due.length ? 'Choose none to keep it on account.' : `${party.name} has no open bills, so the amount is kept on account.`)}</p>
              </div>
            )}
            {text('narration', 'Narration')}
          </div>
        )}
      </div>
      {issue('type') && <p className="alert bad" role="alert">{issue('type')}</p>}
      {error && <p className="alert bad" role="alert">{error}</p>}
      <p className="sr" role="status">{problems.length > 0 && `${problems.length} to fix`}</p>
      <div className="actions">
        <button className="primary" aria-disabled={busy || offline}>{busy ? 'Checking…' : target ? 'Review changes' : `Review ${noun}`} <Key>Ctrl A</Key></button>
        <button type="button" onClick={back}>Back <Key>Esc</Key></button>
        <span className="aside">Nothing is saved until you approve it.</span>
      </div>
    </form>
  );
}

function Review({ draft: d, flow, offline, visible, edit, next }: {
  draft: DraftView<VoucherMessage>; flow: ReturnType<typeof useFlow>; offline: boolean; visible: boolean; edit: (field: string | null) => void; next: Props['next'];
}) {
  const m = d.message;
  const kind = kindOf(m.base)!;
  const account = m.items[0]?.account;
  const lines = [...m.lines, ...(account ? [{ ledger: account, paise: m.items.reduce((s, i) => s + i.paise, 0) }] : [])];
  const ordered = first(lines, (l) => l.paise < 0); // debits first
  const pair = m.base === 'Contra' && m.lines.length === 2;
  const fact = (label: string, value: ReactNode) => value && <p><span>{label}</span>{value}</p>;
  return (
    <Approval draft={d} name={m.typeName} tone="Plain" flow={flow} offline={offline} visible={visible} edit={edit} next={next}
      facts={<>
        <div>
          <p><span>Date</span><b>{showDate(m.date)}</b></p>
          {fact('Due on', m.dueDate && showDate(m.dueDate))}
          {fact(m.dueDate ? 'Order number' : 'Note number', m.tracking)}
          {fact('Reference', !m.dueDate && m.reference)}
          {fact(m.bill?.type === 'Agst Ref' ? 'Against bill' : 'Opens bill', m.bill?.name)}
          {fact('Narration', m.narration)}
        </div>
        <div className="wide">
          {m.items.length > 0 && (
            <table className="lines" aria-label="Goods">
              <thead><tr><th>Goods</th><th className="num">Quantity</th><th className="num">Rate</th><th className="num">Value</th></tr></thead>
              <tbody>{m.items.map((i, n) => (
                <tr key={n}><td>{i.item}<small>{kind.form === 'stock' && (i.paise < 0 ? 'In, ' : 'Out, ')}{i.godown}</small></td>
                  <td className="num">{i.quantity} {i.unit}</td><td className="num">{money(i.rate)}</td><td className="num">{money(i.paise)}</td></tr>
              ))}</tbody>
            </table>
          )}
          {ordered.length > 0 && (
            <table className="lines" aria-label="Effect on the books">
              <thead><tr><th>Ledger</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
              <tbody>{ordered.map((l) => <tr key={l.ledger}><td>{l.ledger}</td><td className="num">{l.paise < 0 && money(l.paise)}</td><td className="num">{l.paise > 0 && money(l.paise)}</td></tr>)}</tbody>
            </table>
          )}
          <p className="books"><span>In the books of</span> {d.company}</p>
        </div>
      </>}>
      <div className="sum"><b>{figure(m.paise)}</b></div>
      <p className="spoken">{inWords(m.paise)}</p>
      {kind.form === 'invoice' && <div className="sides"><p><span>{kind.party}</span><b>{m.party}</b></p></div>}
      {pair && (
        <div className="sides">
          <p><span>From</span><b>{m.lines.find((l) => l.paise > 0)!.ledger}</b></p>
          <p><span>Into</span><b>{m.lines.find((l) => l.paise < 0)!.ledger}</b></p>
        </div>
      )}
    </Approval>
  );
}
