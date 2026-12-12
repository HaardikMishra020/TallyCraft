import { useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { balance, fromInput, inputDate, money, showDate, useData, type Group, type Ledger, type LogEntry, type OpenCompany, type Statement as Account, type Voucher } from './api.ts';
import { VoucherDetail } from './Change.tsx';
import { Key, useKeys } from './keys.tsx';
import { usePages } from './Pages.tsx';
import type { ChangeWork } from './work.ts';

const readAt = (d: Date | null) => (d ? `Read from Tally at ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : '');
/** When the figures were read, and a button to read them again from Tally now. */
export const ReadAt = ({ at, busy, refresh }: { at: Date | null; busy: boolean; refresh: () => void }) => (
  <span className="read"><span role="status">{busy ? 'Reading from Tally…' : readAt(at)}</span><button disabled={busy} onClick={refresh}>Refresh</button></span>
);
export const matches = (q: string, ...fields: string[]) => q.toLowerCase().split(/\s+/).every((w) => fields.some((f) => f.toLowerCase().includes(w)));
export const count = (n: number, what: string) => `${n.toLocaleString('en-IN')} ${what}${n === 1 ? '' : 's'}`;

/** Up and down move between rows, as in a Tally report. */
export const moveRows = (e: KeyboardEvent<HTMLElement>) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('tbody button')];
  const to = rows[rows.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)];
  if (to) { e.preventDefault(); to.focus(); }
};
/** Enter opens a voucher beside the list, and Enter again edits it. */
const enterAgain = (chosen: boolean) => (e: KeyboardEvent) => {
  if (e.key !== 'Enter' || !chosen || e.repeat) return;
  const edit = document.querySelector<HTMLButtonElement>('[data-edit]');
  if (edit) { e.preventDefault(); edit.click(); }
};
const leave = () => { location.hash = 'write'; };

export function periods(): [string, string, string][] {
  const t = new Date();
  const month = (n: number): [string, string] =>
    [inputDate(new Date(t.getFullYear(), t.getMonth() + n, 1)), inputDate(new Date(t.getFullYear(), t.getMonth() + n + 1, 0))];
  const year = t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1;
  return [['This month', ...month(0)], ['Last month', ...month(-1)], ['This year', `${year}-04-01`, `${year + 1}-03-31`]];
}

export function Period({ from, to, set, start }: { from: string; to: string; set: (from: string, to: string) => void; start: RefObject<HTMLInputElement | null> }) {
  return (
    <>
      <div className="segments" role="group" aria-label="Period">
        {periods().map(([name, a, b]) => <button key={name} aria-pressed={a === from && b === to} onClick={() => set(a, b)}>{name}</button>)}
      </div>
      <div className="span"><label htmlFor="from">Period <Key>F2</Key></label>
        <input id="from" ref={start} type="date" aria-label="Period from" value={from} onChange={(e) => set(e.target.value, to)} /> to
        <input type="date" aria-label="Period to" value={to} onChange={(e) => set(from, e.target.value)} /></div>
    </>
  );
}

export function Vouchers({ company, offline, start: startChange }: { company: OpenCompany; offline: boolean; start: (c: ChangeWork) => void }) {
  const choices = periods();
  const [from, setFrom] = useState(choices[2][1]);
  const [to, setTo] = useState(choices[2][2]);
  const [query, setQuery] = useState('');
  const [type, setType] = useState('');
  const [chosen, setChosen] = useState('');
  const { data, error, at, refresh, busy } = useData<Voucher[]>(
    from && to ? `companies/${company.guid}/vouchers?from=${fromInput(from)}&to=${fromInput(to)}` : null, `${company.masters}|${company.vouchers}`);
  const types = [...new Set([...(data ?? []).map((v) => v.type), ...(type ? [type] : [])])].sort();
  const shown = (data ?? []).filter((v) => (!type || v.type === type) && matches(query, v.party, v.number, v.narration, v.type));
  const open = shown.find((v) => v.guid === chosen);
  const pages = usePages(shown, { reset: `${company.guid}|${from}|${to}|${type}|${query}`, what: 'vouchers' });
  const start = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = () => { list.current?.querySelector<HTMLElement>('tr.chosen button')?.focus(); setChosen(''); };
  useKeys({ F2: () => start.current?.focus(), 'Ctrl+F': () => search.current?.focus(), Escape: open ? close : leave });
  return (
    <>
      <div className="tools">
        <Period from={from} to={to} start={start} set={(a, b) => { setFrom(a); setTo(b); }} />
        <select aria-label="Voucher type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>{types.map((t) => <option key={t}>{t}</option>)}
        </select>
        <div className="find"><input ref={search} type="search" aria-label="Filter vouchers" placeholder="Filter by party, number or narration" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); list.current?.querySelector<HTMLElement>('tbody button')?.focus(); } }} /><Key>Ctrl F</Key></div>
      </div>
      {error && !offline && <p className="alert bad" role="alert">{error}</p>}
      <div className={open ? 'split' : ''}>
        <div className="sheet" ref={list} onKeyDown={moveRows}>
          <div className="scroll" ref={pages.box}><table>
            <thead><tr><th>Date</th><th>Type</th><th>No.</th><th>Party</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {pages.shown.map((v) => (
                <tr key={v.guid} className={v.guid === chosen ? 'pick chosen' : 'pick'} onClick={() => setChosen(v.guid === chosen ? '' : v.guid)}>
                  <td className="nowrap">{showDate(v.date)}</td><td><span className={`tag ${v.type}`}>{v.type}</span></td><td>{v.number}</td>
                  <td><button className="link" aria-expanded={v.guid === chosen} onKeyDown={enterAgain(v.guid === chosen)}>{v.party || v.lines?.[0]?.ledger || 'View'}</button></td>
                  <td className="num">{v.cancelled ? 'Cancelled' : v.total === null ? 'Not readable' : v.lines?.length ? money(v.total) : 'Goods only'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {!data && !error && <p className="empty">Loading vouchers from Tally…</p>}
          {data && !shown.length && <p className="empty">{data.length ? 'No voucher matches your filter.' : 'No vouchers in this period.'}</p>}
          {pages.pager}
          {data && <p className="foot"><span>{count(shown.length, 'voucher')}</span><ReadAt at={at} busy={busy} refresh={refresh} /></p>}
        </div>
        {open && <VoucherDetail voucher={open} company={company} offline={offline} close={close} start={startChange} />}
      </div>
    </>
  );
}

/** Groups in the order of the tree, each with its depth. */
export function tree(groups: Group[]): { group: Group; depth: number }[] {
  const names = new Set(groups.map((g) => g.name));
  const below = (parent: string | null, depth: number): { group: Group; depth: number }[] => (depth > 20 ? [] : groups
    .filter((g) => (parent === null ? !names.has(g.parent) : g.parent === parent)).flatMap((group) => [{ group, depth }, ...below(group.name, depth + 1)]));
  return below(null, 0);
}

/** One ledger's account: what it held, every voucher that touched it, and what it holds after each. */
export function Statement({ company, offline, guid, start: startChange, edit }: {
  company: OpenCompany; offline: boolean; guid: string; start: (c: ChangeWork) => void; edit: ((l: Ledger) => void) | null;
}) {
  const [[from, to], setPeriod] = useState<[string, string]>(() => { const [, a, b] = periods()[2]; return [a, b]; });
  const [chosen, setChosen] = useState('');
  const start = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { data: s, error, at, refresh, busy } = useData<Account>(from && to ? `companies/${company.guid}/statement?ledger=${encodeURIComponent(guid)}&from=${fromInput(from)}&to=${fromInput(to)}` : null, `${company.masters}|${company.vouchers}`);
  const open = s?.rows.find((r) => r.voucher.guid === chosen)?.voucher;
  const close = () => { list.current?.querySelector<HTMLElement>('tr.chosen button')?.focus(); setChosen(''); };
  const change = s && edit && !offline ? () => edit(s.ledger) : null;
  useKeys({ F2: () => start.current?.focus(), Escape: open ? close : () => { location.hash = 'ledgers'; }, 'Ctrl+Enter': change });
  const pages = usePages(s?.rows ?? [], { reset: `${guid}|${from}|${to}`, what: 'vouchers' });
  return (
    <>
      <div className="account">
        <div><h1>{s?.ledger.name ?? 'Ledger'}</h1>{s && <p>{s.ledger.group}</p>}</div>
        <div className="tools">
          {edit && <button disabled={!change} onClick={() => change?.()}>Edit ledger <Key>Ctrl Enter</Key></button>}
          <a className="button" href="#ledgers">All ledgers <Key>Esc</Key></a>
        </div>
        {s && <p className="now"><span>Balance on {showDate(s.to)}</span><b>{balance(s.closing)}</b></p>}
      </div>
      <div className="tools">
        <Period from={from} to={to} start={start} set={(a, b) => setPeriod([a, b])} />
      </div>
      {error && !offline && <p className="alert bad" role="alert">{error}</p>}
      {s?.agrees === false && <p className="alert warn">The vouchers read here do not add up to the {balance(s.ledger.balance)} that Tally shows for this ledger. Compare it in Tally before you rely on it.</p>}
      <div className={open ? 'split' : ''}>
        <div className="sheet statement" ref={list} onKeyDown={moveRows}>
          <div className="scroll" ref={pages.box}><table>
            <thead><tr><th>Date</th><th>Particulars</th>{!open && <><th>Type</th><th>No.</th></>}<th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
            {s && <tbody>
              {pages.first && <tr className="sumline"><td className="nowrap">{showDate(s.from)}</td><td className="what" colSpan={open ? 3 : 5}>Opening balance{s.since && s.since < s.from && `, counted from ${showDate(s.since)}`}</td><td className="num left">{balance(s.opening)}</td></tr>}
              {pages.shown.map(({ voucher: v, ...r }) => (
                <tr key={v.guid} className={v.guid === chosen ? 'pick chosen' : 'pick'} onClick={() => setChosen(v.guid === chosen ? '' : v.guid)}>
                  <td className="nowrap">{showDate(v.date)}</td><td className="what"><button className="link" aria-expanded={v.guid === chosen} onKeyDown={enterAgain(v.guid === chosen)}>{r.other}</button></td>
                  {!open && <><td className="kind"><span className={`tag ${v.type}`}>{v.type}</span></td><td className="kind">{v.number}</td></>}
                  <td className="num dr">{r.debit > 0 && money(r.debit)}</td><td className="num cr">{r.credit > 0 && money(r.credit)}</td><td className="num left">{balance(r.balance)}</td>
                </tr>
              ))}
              {pages.last && <tr className="sumline"><td className="nowrap">{showDate(s.to)}</td><td className="what" colSpan={open ? 1 : 3}>Total and closing balance</td><td className="num dr">{money(s.debit)}</td><td className="num cr">{money(s.credit)}</td><td className="num left">{balance(s.closing)}</td></tr>}
            </tbody>}
          </table></div>
          {!s && !error && <p className="empty">Loading this ledger from Tally…</p>}
          {pages.pager}
          {s && <p className="foot"><span>{s.rows.length ? `${s.rows.length} voucher${s.rows.length === 1 ? '' : 's'}` : 'No vouchers in this period'}</span><ReadAt at={at} busy={busy} refresh={refresh} /></p>}
        </div>
        {open && <VoucherDetail voucher={open} company={company} offline={offline} close={close} start={startChange} />}
      </div>
    </>
  );
}

export function Ledgers({ company, offline, groups }: { company: OpenCompany; offline: boolean; groups: Group[] | null }) {
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'ledgers' | 'groups'>('ledgers');
  const { data, error, at, refresh, busy } = useData<Ledger[]>(`companies/${company.guid}/ledgers`, `${company.masters}|${company.vouchers}`);
  const shown = (data ?? []).filter((l) => matches(query, l.name, l.group));
  const rows = tree(groups ?? []).filter((x) => matches(query, x.group.name));
  const ledgerPages = usePages(shown, { reset: `${company.guid}|${query}`, what: 'ledgers' });
  const groupPages = usePages(rows, { reset: `${company.guid}|${query}`, what: 'groups' });
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useKeys({ 'Ctrl+F': () => search.current?.focus(), Escape: leave });
  return (
    <>
      <div className="tools">
        <div className="segments" role="group" aria-label="Show">
          <button aria-pressed={view === 'ledgers'} onClick={() => setView('ledgers')}>Ledgers</button><button aria-pressed={view === 'groups'} onClick={() => setView('groups')}>Groups</button>
        </div>
        <div className="find"><input ref={search} type="search" aria-label={`Filter ${view}`} placeholder={view === 'ledgers' ? 'Filter by name or group' : 'Filter by name'} value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); list.current?.querySelector<HTMLElement>('tbody button')?.focus(); } }} /><Key>Ctrl F</Key></div>
        <a className="button" href="#ledger">New ledger <Key>Alt C</Key></a><a className="button" href="#group">New group</a>
      </div>
      {error && !offline && <p className="alert bad" role="alert">{error}</p>}
      {view === 'groups' && (
        <div className="sheet">
          <div className="scroll" ref={groupPages.box}><table>
            <thead><tr><th>Group</th><th>Under</th><th className="num">Ledgers in it</th></tr></thead>
            <tbody>{groupPages.shown.map(({ group: g, depth }) => (
              <tr key={g.guid}><td style={{ paddingLeft: 16 + (query ? 0 : depth * 26) }}>{depth ? g.name : <b>{g.name}</b>}</td><td>{g.parent === 'Primary' ? '' : g.parent}</td><td className="num">{data?.filter((l) => l.group === g.name).length || ''}</td></tr>
            ))}</tbody>
          </table></div>
          {!groups && <p className="empty">Loading groups from Tally…</p>}
          {groups && !rows.length && <p className="empty">No group matches your filter.</p>}
          {groupPages.pager}
          {groups && <p className="foot"><span>{count(rows.length, 'group')}</span></p>}
        </div>
      )}
      <div className="sheet" hidden={view !== 'ledgers'} ref={list} onKeyDown={moveRows}>
        <div className="scroll" ref={ledgerPages.box}><table>
          <thead><tr><th>Ledger</th><th>Group</th><th className="num">Balance</th></tr></thead>
          <tbody>{ledgerPages.shown.map((l) => l.group === 'Primary' ? <tr key={l.guid}><td><b>{l.name}</b></td><td>{l.group}</td><td className="num">{balance(l.balance)}</td></tr>
            : <tr key={l.guid} className="pick" onClick={() => { location.hash = `statement/${l.guid}`; }}><td><button className="link"><b>{l.name}</b></button></td><td>{l.group}</td><td className="num">{balance(l.balance)}</td></tr>)}</tbody>
        </table></div>
        {!data && !error && <p className="empty">Loading ledgers from Tally…</p>}
        {data && !shown.length && <p className="empty">No ledger matches your filter.</p>}
        {ledgerPages.pager}
        {data && <p className="foot"><span>{count(shown.length, 'ledger')}</span><ReadAt at={at} busy={busy} refresh={refresh} /></p>}
      </div>
    </>
  );
}

const RESULTS: Record<LogEntry['event'], string> = {
  approved: 'Approved', posted: 'Posted and checked', refused: 'Refused by Tally', exception: 'Kept by Tally as an exception',
  unknown: 'Not confirmed', mismatch: 'Saved with different details', 'not sent': 'Not sent', 'checked by user': 'Checked in Tally by user',
};

const TONES: Partial<Record<LogEntry['event'], string>> = { posted: 'good', refused: 'bad', exception: 'bad', unknown: 'bad', mismatch: 'bad' };

export function Activity({ version, companies }: { version: string; companies: OpenCompany[] }) {
  const { data, error } = useData<LogEntry[]>('activity', version);
  const pages = usePages(data ?? [], { what: 'approvals' });
  useKeys({ Escape: leave });
  return (
    <>
      {error && <p className="alert bad" role="alert">{error}</p>}
      <div className="sheet">
        <div className="scroll" ref={pages.box}><table>
          <thead><tr><th>Time</th><th>User</th><th>Company</th><th>Action</th><th>Result</th></tr></thead>
          <tbody>{pages.shown.map((e, i) => (
            <tr key={i}>
              <td className="nowrap">{new Date(e.time).toLocaleString('en-IN')}</td><td>{e.user}</td>
              <td>{companies.find((c) => c.guid === e.company)?.name ?? 'Company not open'}</td>
              <td>{e.action[0].toUpperCase() + e.action.slice(1)}</td><td><span className={`pill ${TONES[e.event] ?? 'plain'}`}>{RESULTS[e.event]}</span></td>
            </tr>
          ))}</tbody>
        </table></div>
        {data && !data.length && <p className="empty">Approvals and their results will appear here.</p>}
        {pages.pager}
      </div>
    </>
  );
}
