import { useEffect, useRef, useState } from 'react';
import type { Opened, Removal, RemovalMessage, Target } from '../../server/changes.ts';
import { Approval, useFlow } from './Approval.tsx';
import { api, figure, money, showDate, type DraftView, type Edition, type Ledger, type OpenCompany, type Setup, type Voucher as Saved } from './api.ts';
import { Entry } from './Entry.tsx';
import { Key, useKeys } from './keys.tsx';
import { Master } from './Master.tsx';
import { Rosette } from './Rosette.tsx';
import { Voucher } from './Voucher.tsx';
import { blank, blankMaster, blankVoucher, plainAmount, sameForm, today, type ChangeWork, type MasterForm } from './work.ts';

/** What `voucher?id=` answers: the voucher as it is now, and the form it opens in. */
type OpenedVoucher = { voucher: Saved; target: Target; problem: string; opened: Opened | null; copy: Opened | null };

export const ledgerForm = (l: Ledger, setup: Setup): MasterForm => ({
  name: l.name, groupGuid: setup.groups.find((g) => g.name === l.group)?.guid ?? '', billWise: l.billWise, opening: plainAmount(Math.abs(l.opening ?? 0)),
  openingSide: (l.opening ?? 0) > 0 ? 'Cr' : 'Dr', dutyHead: l.dutyHead as MasterForm['dutyHead'],
});

/** One saved voucher beside a list, with everything that can be done to it. The keys are Tally's own. */
export function VoucherDetail({ voucher: v, company, offline, close, start }: {
  voucher: Saved; company: OpenCompany; offline: boolean; close: () => void; start: (c: ChangeWork) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const shown = useRef('');
  shown.current = v.guid;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { setProblem(''); }, [v.guid, v.alterId]);
  useEffect(() => { panel.current?.scrollIntoView({ block: 'nearest' }); }, [v.guid]); // on narrow screens it opens above the list
  const subject = `${v.type} ${v.number}`.trim();
  async function open(copy: boolean) {
    if (busy || offline) return;
    setBusy(true); setProblem('');
    try {
      const r = await api<OpenedVoucher>(`companies/${company.guid}/voucher?id=${v.masterId}`);
      if (shown.current !== v.guid) return;
      const o = copy ? r.copy : r.opened;
      if (!o) { setProblem(`${copy ? 'This cannot be duplicated here.' : 'This cannot be edited here.'} ${r.problem}`); return; }
      const about = { subject, target: copy ? null : r.target, from: location.hash.slice(1), draft: null };
      start(o.type === 'Voucher' ? { ...about, type: o.type, typeName: o.message.typeName, form: o.form } : { ...about, type: o.type, form: o.form });
    } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
  }
  const remove = (type: Removal) => { if (!offline) start({ type, subject, target: { guid: v.guid, masterId: v.masterId, alterId: v.alterId }, from: location.hash.slice(1), draft: null }); };
  const can = company.writable;
  useKeys({ 'Alt+2': can && !v.cancelled && (() => void open(true)), 'Alt+X': can && !v.cancelled && (() => remove('Cancel')), 'Alt+D': can && (() => remove('Delete')) });
  return (
    <aside ref={panel} className={`note detail ${v.type}`} aria-label="Voucher details">
      <div className="row"><h2>{subject}</h2><button onClick={close}>Close <Key>Esc</Key></button></div>
      {v.total !== null && !!v.lines?.length && <p className="total">{figure(v.total)}</p>}
      <p>{showDate(v.date)}{v.party && `, ${v.party}`}</p>
      {v.cancelled ? <p>This voucher is cancelled. Its number stays, and it has no amounts.</p> : v.lines?.length === 0 ? <p>This voucher only moves goods. Edit it to see them.</p> : v.lines ? (
        <table className="lines">
          <thead><tr><th>Ledger</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
          <tbody>{v.lines.map((l, i) => (
            <tr key={i}>
              <td>{l.ledger}
                {l.bills.map((b, j) => <small key={j}>{b.name}, {money(b.paise)}</small>)}
                {l.bank.filter((b) => b.reference).map((b, j) => <small key={j}>{b.mode} {b.reference}</small>)}
              </td>
              <td className="num">{l.paise < 0 && money(l.paise)}</td><td className="num">{l.paise > 0 && money(l.paise)}</td>
            </tr>
          ))}</tbody>
        </table>
      ) : <p>The amounts in this voucher could not be read. Open it in Tally.</p>}
      {v.narration && <p>{v.narration}</p>}
      {problem && <p className="alert bad" role="alert">{problem}</p>}
      {can && (
        <div className="doings">
          {!v.cancelled && <button className="primary" data-edit disabled={offline} aria-disabled={busy} onClick={() => void open(false)}>{busy ? 'Opening…' : 'Edit'} <Key>Enter</Key></button>}
          {!v.cancelled && <button disabled={offline} onClick={() => void open(true)}>Duplicate <Key>Alt 2</Key></button>}
          {!v.cancelled && <button disabled={offline} onClick={() => remove('Cancel')}>Cancel voucher <Key>Alt X</Key></button>}
          <button disabled={offline} onClick={() => remove('Delete')}>Delete <Key>Alt D</Key></button>
        </div>
      )}
    </aside>
  );
}

/** The screen for one record being changed, copied or removed. It uses the same forms and the same approval as a new one. */
export function Change({ work: c, set, company, edition, offline, visible, ledgers, ledgerError, setup, onPosted, leave }: {
  work: ChangeWork; set: (f: (x: ChangeWork) => ChangeWork) => void; company: OpenCompany; edition: Edition; offline: boolean; visible: boolean;
  ledgers: Ledger[] | null; ledgerError: string; setup: Setup; onPosted: () => void; leave: () => void;
}) {
  const next = { label: 'Done', go: leave };
  const heading = c.target ? `Edit ${c.subject}` : `Copy of ${c.subject}`;
  const put = (change: object) => set((x) => ({ ...x, ...change }) as ChangeWork);
  const common = { company, offline, visible, onPosted, back: leave, next, target: c.target, heading,
    setDraft: (draft: DraftView<any> | null) => put({ draft }),
    checked: (draft: DraftView<any>, sent: unknown) => set((x) => (x.draft || !('form' in x) || !sameForm<unknown>(x.form, sent) ? x : { ...x, draft }) as ChangeWork) };
  // Opened from a notice about an unfinished change, so there is no form to go back to. The blanks below are never shown: the draft covers them.
  if ('form' in c && !c.form && !c.draft) return <div className="empty"><h2>{c.subject} was not changed</h2><p>Open it again from the list to start over.</p><p><a href={`#${c.from}`}>Back to the list</a></p></div>;
  if (!('form' in c)) return <Remove type={c.type} subject={c.subject} draft={c.draft} {...common} />;
  if (c.type === 'Ledger') {
    return <Master {...common} type="Ledger" groups={setup.groups} form={c.form ?? blankMaster} draft={c.draft} setForm={(f) => set((x) => (x.type === 'Ledger' ? { ...x, form: f(x.form!) } : x))} />;
  }
  if (c.type === 'Voucher') {
    const type = setup.types.find((t) => t.name === c.typeName);
    if (!type || !ledgers) return <p className="empty" role="status">{ledgerError || (type ? 'Loading from Tally…' : 'This voucher type is no longer in Tally.')}</p>;
    return <Voucher {...common} type={type} edition={edition} ledgers={ledgers} setup={setup} form={c.form ?? blankVoucher(type.base, today())} draft={c.draft} setForm={(f) => set((x) => (x.type === 'Voucher' ? { ...x, form: f(x.form!) } : x))} />;
  }
  return <Entry {...common} type={c.type} edition={edition} ledgers={ledgers} ledgerError={ledgerError} form={c.form ?? blank(edition)} draft={c.draft}
    setForm={(f) => set((x) => (x.type === 'Receipt' || x.type === 'Payment' ? { ...x, form: { ...x.form!, ...f } } : x))} />;
}

/** Cancelling and deleting have nothing to fill in, so they go straight to the approval. */
function Remove({ type, subject, target, company, offline, visible, draft, setDraft, onPosted, next }: {
  type: Removal; subject: string; target: Target | null; company: OpenCompany; offline: boolean; visible: boolean;
  draft: DraftView<RemovalMessage> | null; setDraft: (d: DraftView<RemovalMessage> | null) => void; onPosted: () => void; next: { label: string; go: () => void };
}) {
  const flow = useFlow({ draft, setDraft, noun: 'voucher', onPosted, finish: next.go });
  const asked = useRef(false);
  async function ask() {
    asked.current = true;
    const r = await flow.prepare({ type, target, companyGuid: company.guid }, () => true);
    if (r && r !== 'changed' && r.draft) setDraft(r.draft);
  }
  useEffect(() => { if (!draft && !asked.current && !offline) void ask(); });
  useKeys({ Escape: next.go, 'Ctrl+Q': next.go }, visible && !draft);
  if (!draft) {
    return (
      <div className="note wait Plain"><Rosette />
        <h2>{type} {subject}</h2>
        {flow.error ? <p className="alert bad" role="alert">{flow.error}</p> : <p role="status">Reading it from Tally…</p>}
        <div className="actions"><button onClick={next.go}>Back <Key>Esc</Key></button></div>
      </div>
    );
  }
  const m = draft.message;
  return (
    <Approval draft={draft} name={m.typeName} tone="Plain" flow={flow} offline={offline} visible={visible} edit={next.go} next={next}
      facts={<>
        <div><p><span>Date</span><b>{showDate(m.date)}</b></p>{m.narration && <p><span>Narration</span>{m.narration}</p>}</div>
        <div className="wide">
          {m.items.length > 0 && <p><span>Goods</span>{m.items.map((i, n) => <span className="line" key={n}>{i}</span>)}</p>}
          {m.lines.length > 0 && (
            <table className="lines" aria-label="What is in it">
              <thead><tr><th>Ledger</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
              <tbody>{m.lines.map((l, i) => <tr key={i}><td>{l.ledger}</td><td className="num">{l.paise < 0 && money(l.paise)}</td><td className="num">{l.paise > 0 && money(l.paise)}</td></tr>)}</tbody>
            </table>
          )}
          <p className="books"><span>In the books of</span> {draft.company}</p>
        </div>
      </>}>
      {m.paise > 0 && <div className="sum"><b>{figure(m.paise)}</b></div>}
      <p className="spoken">{draft.state !== 'review' ? m.party : type === 'Cancel' ? 'The number stays in Tally, but everything in it is emptied. This cannot be undone.' : 'It is removed from Tally completely. This cannot be undone.'}</p>
    </Approval>
  );
}
