import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Change as Changed } from '../../server/changes.ts';
import { STOCK_NOUN } from '../../server/stock.ts';
import { api, isMaster, isStock, money, nounOf, type DraftView, type Issue, type Message } from './api.ts';
import { Key, useKeys } from './keys.tsx';
import { Rosette } from './Rosette.tsx';

const ended = (d: DraftView) => ['posted', 'mismatch', 'refused', 'exception'].includes(d.state);
/** Someone is in the middle of writing the next request, so nothing may take the cursor away. */
export const writing = () => document.activeElement instanceof HTMLTextAreaElement && !!document.activeElement.value && !!document.activeElement.offsetParent;

/** A draft in a few words, for a notice. */
export function describe({ message: m, action, subject }: DraftView) {
  if (action !== 'create') return `${action === 'edit' ? 'The change to' : action === 'cancel' ? 'Cancelling' : 'Deleting'} ${subject}`;
  if (isMaster(m)) return `The new ${m.type.toLowerCase()} ${m.name}`;
  if (isStock(m)) return `The new ${STOCK_NOUN[m.type]} ${m.name}`;
  if (m.type === 'Voucher') return `A ${nounOf(m.typeName)} of ${money(m.paise)}${m.party ? ` with ${m.party}` : ''}`;
  return `A ${m.type.toLowerCase()} of ${money(m.paise)} ${m.type === 'Payment' ? 'to' : 'from'} ${m.party}`;
}

/** Everything that happens to a draft between the form and the books. The same for every kind of record. */
export function useFlow<M extends Message>({ draft, setDraft, noun, onPosted, finish }: {
  draft: DraftView<M> | null; setDraft: (d: DraftView<M> | null) => void; noun: string; onPosted: () => void; finish: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  /** Checks a form with Tally. Sends nothing to be saved. Null when it failed, or the form was changed meanwhile. */
  async function prepare(body: unknown, unchanged: () => boolean) {
    setBusy(true); setError('');
    try {
      const r = await api<{ issues: Issue[]; draft: DraftView<M> | null }>('entries/prepare', body);
      if (unchanged()) return r;
      setError('You changed this while it was being checked. Review it again.');
      return 'changed';
    } catch (e) { setError((e as Error).message); return null; } finally { setBusy(false); }
  }

  /** Asks the service where a draft really stands. */
  async function catchUp(d: DraftView<M>) {
    const now = await api<{ draft: DraftView<M> | null }>(`entries/${d.id}`).catch(() => null);
    if (!now) setDraft(d);
    else if (now.draft) { setDraft(now.draft); if (now.draft.state !== d.state) onPosted(); }
    else if (d.state === 'review') setDraft(null); // never approved, so it only needs checking again
    else setDraft({ ...d, state: 'unknown', canResend: false, lost: true, note: `The app was restarted before this ${noun} was confirmed. Look in Tally: it may already be ${d.action === 'create' ? 'there' : 'done'}.` });
  }

  async function act(what: 'approve' | 'check' | 'resend') {
    if (busy || !draft) return;
    setBusy(true); setError('');
    if (what !== 'check') setDraft({ ...draft, state: 'posting' });
    try {
      const d = await api<DraftView<M>>(`entries/${draft.id}/${what}`, { fingerprint: draft.fingerprint });
      setDraft(d);
      if (d.state !== 'review') onPosted();
    } catch (e) {
      setError((e as Error).message);
      // It may have reached Tally before the connection broke, so it never goes back to looking unsent by itself.
      await catchUp({ ...draft, state: what === 'check' ? draft.state : 'posting' });
    } finally { setBusy(false); }
  }
  // Work kept across a reload may be out of date: the service knows where it really stands.
  useEffect(() => {
    if (draft && !ended(draft) && !draft.lost) void catchUp(draft);
  }, []);
  // After a reload in the middle of posting, wait for the outcome.
  useEffect(() => {
    if (draft?.state !== 'posting' || busy) return;
    const t = setInterval(() => void catchUp(draft), 1500);
    return () => clearInterval(t);
  }, [draft?.id, draft?.state, busy]);

  async function settle() {
    if (!draft) return;
    try { await api(`entries/${draft.id}/settle`, {}); onPosted(); finish(); } catch (e) { setError((e as Error).message); }
  }
  return { busy, error, setError, prepare, act, settle };
}

function titleOf(d: DraftView, name: string) {
  const noun = nounOf(name);
  const s = d.subject;
  if (d.action === 'edit') {
    return { review: `Check the changes to ${s}`, posting: `Changing ${s}…`, posted: `${s} changed`, refused: 'Tally refused this change', exception: 'Not changed', unknown: 'This change is not confirmed', mismatch: 'Changed, but not as approved' }[d.state];
  }
  if (d.action !== 'create') {
    const [verb, doing, done] = d.action === 'cancel' ? ['Cancel', 'Cancelling', 'cancelled'] : ['Delete', 'Deleting', 'deleted'];
    return { review: `${verb} ${s}?`, posting: `${doing} ${s}…`, posted: `${s} ${done}`, refused: `Tally did not ${verb.toLowerCase()} this`, exception: `Not ${done}`, unknown: `${doing} ${s} is not confirmed`, mismatch: `${s} is still in Tally` }[d.state];
  }
  if (d.state === 'exception' && d.dateRefused) return d.dateRefused === 'yes' ? 'Date refused' : 'Date probably refused';
  const made = isMaster(d.message) || isStock(d.message);
  return {
    review: `Check this ${noun}`, posting: `${made ? 'Creating' : 'Posting'} this ${noun}…`, posted: made ? `${name} created` : `${name} ${d.voucher?.number ?? ''} posted`,
    refused: `Tally refused this ${noun}`, exception: made ? 'Not added to Tally' : 'Not in the books', unknown: `This ${noun} is not confirmed`, mismatch: 'Saved, but not as approved',
  }[d.state];
}

export function Changes({ changes, reviewing }: { changes: Changed[]; reviewing: boolean }) {
  const rows = (c: Changed, s: string) => (c.what === 'Lines' || c.what === 'Goods' ? s.split('; ') : [s]).map((x, i) => <span className="line" key={i}>{x}</span>);
  return (
    <div className="sheet changes">
      <table>
        <thead><tr><th>{reviewing ? 'What changes' : 'Change'}</th><th>{reviewing ? 'Now in Tally' : 'Before'}</th><th>{reviewing ? 'After you approve' : 'As approved'}</th></tr></thead>
        <tbody>{changes.map((c) => <tr key={c.what}><td>{c.what}</td><td>{rows(c, c.from)}</td><td>{rows(c, c.to)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

/** The last look before anything reaches Tally, and then what came of it. */
export function Approval({ draft: d, name, tone, flow, offline, visible, edit, next, skip, remove, notices, facts, children }: {
  draft: DraftView; name: string; tone: string; flow: { busy: boolean; error: string; act: (what: 'approve' | 'check' | 'resend') => void; settle: () => void };
  offline: boolean; visible: boolean; edit: (field: string | null) => void; next: { label: string; go: () => void };
  skip?: (() => void) | null; remove?: () => void; notices?: ReactNode; facts: ReactNode; children: ReactNode;
}) {
  const { busy, error } = flow;
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(0);
  useEffect(() => { if (visible) { if (!writing()) heading.current?.focus(); shown.current = performance.now(); } }, [visible, d.id, d.state, d.fingerprint]);
  const made = isMaster(d.message) || isStock(d.message);
  const reviewing = d.state === 'review';
  const saved = d.state === 'posted' || d.state === 'mismatch';
  const failed = d.state === 'refused' || d.state === 'exception';
  const mood = d.state === 'posted' ? 'good' : reviewing || d.state === 'unknown' ? 'warn' : 'bad';
  const title = titleOf(d, name);
  const removing = d.action === 'cancel' || d.action === 'delete'; // nothing to fill in, so nothing to go back to but the list
  const approve = { create: `Approve and ${made ? 'create' : 'post'}`, edit: 'Approve and change', cancel: 'Cancel this voucher', delete: 'Delete this voucher' }[d.action];
  const doing = { create: made ? 'Creating…' : 'Posting…', edit: 'Changing…', cancel: 'Cancelling…', delete: 'Deleting…' }[d.action];
  // A second press or click meant for the screen before must not approve an entry nobody has looked at.
  const unhurried = (f: () => void) => () => { if (performance.now() - shown.current > 700) f(); };
  useKeys({
    'Ctrl+A': reviewing && !busy && !offline ? unhurried(() => flow.act('approve')) : saved ? unhurried(next.go) : null,
    F2: !made && !removing && reviewing && !busy ? () => edit('date') : null,
    Escape: (reviewing || failed) && !busy ? () => edit(null) : saved ? next.go : null,
    'Alt+D': reviewing && !busy && remove,
  }, visible);

  return (
    <section className="voucher review" aria-label={title}>
      <p className="sr" role="status">{title}</p>
      <div className={`note ${tone} ${d.state}`}>
        <Rosette seal={d.state !== 'posted' ? undefined : removing ? 'Done' : made || d.action === 'edit' ? 'Saved' : 'Posted'} />
        <h2 ref={heading} tabIndex={-1}>{title}</h2>
        {children}
      </div>
      {d.note && <p className={`alert ${mood}`} role="status">{d.note}</p>}
      {notices}
      {reviewing && d.warnings.map((x) => <p className="alert warn" key={x}>{x}</p>)}
      {d.differences.length > 0 && <ul className="alert bad">{d.differences.map((x) => <li key={x}>{x}</li>)}</ul>}
      {failed && d.tallySays?.length > 0 && (
        <div className="said" role="note">
          <p>Tally’s own words, from its Event Log</p>
          <ul>{d.tallySays.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      {d.changes.length > 0 && <Changes changes={d.changes} reviewing={d.state === 'review'} />}
      <div className="below facts">{facts}</div>
      {error && <p className="alert bad" role="alert">{error}</p>}
      <div className="actions">
        {reviewing && <>
          <button className="primary" disabled={busy || offline} onClick={unhurried(() => flow.act('approve'))}>{approve} <Key>Ctrl A</Key></button>
          <button disabled={busy} onClick={() => edit(null)}>{removing ? 'Keep it' : 'Edit'} <Key>Esc</Key></button>
          {!made && !removing && <button disabled={busy} onClick={() => edit('date')}>Change date <Key>F2</Key></button>}
          {skip && <button disabled={busy} onClick={skip}>Skip for now <Key>PgDn</Key></button>}
          {remove && <button className="quiet" disabled={busy} onClick={remove}>Remove <Key>Alt D</Key></button>}
        </>}
        {d.state === 'posting' && <button className="primary" disabled>{doing}</button>}
        {d.lost && d.action !== 'create' && <button className="primary" onClick={next.go}>I have checked in Tally</button>}
        {d.lost && d.action === 'create' && <>
          <button className="primary" onClick={remove ?? next.go}>It is in Tally</button>
          <button onClick={() => edit(null)}>It is not there, edit it</button>
        </>}
        {d.state === 'unknown' && !d.lost && <>
          <button className="primary" disabled={busy} onClick={() => flow.act('check')}>{busy ? 'Looking…' : d.action === 'create' ? 'Look for it in Tally' : 'Look in Tally'}</button>
          {d.missing && <button disabled={busy} onClick={flow.settle}>I have checked in Tally</button>}
          {d.canResend && <button disabled={busy || offline} onClick={unhurried(() => flow.act('resend'))}>Send again</button>}
        </>}
        {saved && <button className="primary" onClick={unhurried(next.go)}>{next.label} <Key>Ctrl A</Key></button>}
        {failed && <button className="primary" onClick={() => edit(null)}>{removing ? 'Back' : 'Back to the form'} <Key>Esc</Key></button>}
        {d.dateRefused && <a className="button" href="#settings">Open Settings <Key>F12</Key></a>}
      </div>
    </section>
  );
}
