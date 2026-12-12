// Inventory: the five masters Tally keeps for stock (R28), a form for each, and a list of what is there.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Issue } from '../../server/entries.ts';
import { quantityOf, STOCK_NOUN, type StockInput } from '../../server/stock.ts';
import { Approval, useFlow } from './Approval.tsx';
import { money, useData, type DraftView, type Inventory as Stock, type OpenCompany, type StockMaster, type StockMessage, type StockType } from './api.ts';
import { Key, useKeys } from './keys.tsx';
import { count, matches, moveRows, ReadAt } from './Lists.tsx';
import { usePages } from './Pages.tsx';
import { Picker } from './Picker.tsx';
import { Rosette } from './Rosette.tsx';

/** The page of each form. */
export const STOCK_PAGES: Record<string, StockType> = { item: 'StockItem', unit: 'Unit', 'stock-group': 'StockGroup', category: 'StockCategory', godown: 'Godown' };
export const stockPage = (t: StockType) => Object.keys(STOCK_PAGES).find((k) => STOCK_PAGES[k] === t)!;
export const stockTitle = (t: StockType) => { const n = STOCK_NOUN[t]; return n[0].toUpperCase() + n.slice(1); };

export type Form = Omit<StockInput, 'type' | 'companyGuid'>;
export const BLANK: Form = { name: '', underGuid: '', formalName: '', decimals: '0', categoryGuid: '', unitGuid: '', godownGuid: '', quantity: '', rate: '' };
export type Slot = { form: Form; draft: DraftView<StockMessage> | null };
const storeKey = (guid: string, t: StockType) => `tally-web-stock-${guid}-${t}`;
/** Puts a draft where its form will find it, for a notice that opens it. */
export const keepStockDraft = (guid: string, d: DraftView<StockMessage>) => {
  try { sessionStorage.setItem(storeKey(guid, d.message.type), JSON.stringify({ form: BLANK, draft: d })); } catch { /* shown once only */ }
};

/** Unfinished work survives a reload, as with every other form. */
function useSlot(guid: string, t: StockType): [Slot, (f: (s: Slot) => Slot) => void] {
  const [slot, setSlot] = useState<Slot>(() => {
    try { const s = JSON.parse(sessionStorage.getItem(storeKey(guid, t)) ?? ''); if (s?.form) return { form: { ...BLANK, ...s.form }, draft: s.draft ?? null }; } catch { /* first time */ }
    return { form: BLANK, draft: null };
  });
  useEffect(() => { try { sessionStorage.setItem(storeKey(guid, t), JSON.stringify(slot)); } catch { /* kept in memory only */ } }, [slot]);
  return [slot, setSlot];
}

const ABOUT: Record<StockType, string> = {
  StockItem: 'Something you buy, make or sell, counted in one unit.',
  Unit: 'How an item is counted, such as kg or pcs. Only simple units can be made here.',
  StockGroup: 'Groups items for the Stock Summary, such as Fabrics or Finished Goods.',
  StockCategory: 'A second way to sort items, across groups, such as by brand or size.',
  Godown: 'A place where stock is kept, such as a shop, a warehouse or a branch.',
};

/** Where a group, category or godown sits, from the nearest one up. */
const pathOf = (x: StockMaster, all: StockMaster[]) => {
  const out: string[] = [];
  for (let p = all.find((y) => y.name === x.under); p && out.length < 20; p = all.find((y) => y.name === p!.under)) out.push(p.name);
  return out.length ? `Under ${out.join(', ')}` : 'Main level';
};

export function StockForm({ type, company, offline, visible, onPosted, back }: { type: StockType; company: OpenCompany; offline: boolean; visible: boolean; onPosted: () => void; back: () => void }) {
  const [slot, setSlot] = useSlot(company.guid, type);
  const fresh = () => setSlot((s) => ({ draft: null, form: { ...BLANK, unitGuid: s.form.unitGuid, underGuid: s.form.underGuid, godownGuid: s.form.godownGuid } }));
  return <StockFields type={type} company={company} offline={offline} visible={visible} onPosted={onPosted} back={back} slot={slot} setSlot={setSlot}
    next={{ label: `New ${STOCK_NOUN[type]}`, go: fresh }} />;
}

/** The form itself, for a page of its own or for a task on the Write page. `next` also runs after a posting. */
export function StockFields({ type, company, offline, visible, onPosted, back, slot, setSlot, next }: {
  type: StockType; company: OpenCompany; offline: boolean; visible: boolean; onPosted: () => void; back: () => void;
  slot: Slot; setSlot: (f: (s: Slot) => Slot) => void; next: { label: string; go: () => void };
}) {
  const id = useId();
  const noun = STOCK_NOUN[type];
  const { form, draft } = slot;
  const setDraft = (d: DraftView<StockMessage> | null) => setSlot((s) => ({ ...s, draft: d }));
  const { data: inv, error: invError } = useData<Stock>(`companies/${company.guid}/inventory`, `${company.masters}|${company.vouchers}`);
  const [issues, setIssues] = useState<Issue[]>([]);
  const flow = useFlow({ draft, setDraft, noun, onPosted, finish: next.go });
  const { busy, error, setError } = flow;
  const el = useRef<HTMLFormElement>(null);
  const editing = visible && !draft;
  useEffect(() => { if (editing && !el.current?.contains(document.activeElement)) el.current?.querySelector<HTMLElement>('input')?.focus(); }, [editing]);
  const toFix = useRef(false);
  useEffect(() => { if (toFix.current) { toFix.current = false; el.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus(); } }, [issues]);
  const issue = (f: string) => issues.filter((i) => i.field === f && i.level === 'error').map((i) => i.message).join(' ');
  const set = (change: Partial<Form>, ...fields: string[]) => { setSlot((s) => ({ ...s, form: { ...s.form, ...change } })); setIssues((x) => x.filter((i) => !fields.includes(i.field))); };
  const newest = useRef(form);
  newest.current = form;

  async function check() {
    if (busy || offline) return;
    const sent = form;
    const r = await flow.prepare({ ...form, type, companyGuid: company.guid }, () => JSON.stringify(newest.current) === JSON.stringify(sent));
    if (!r || r === 'changed') return;
    toFix.current = !r.draft;
    setIssues(r.issues);
    if (r.draft) setSlot((s) => (JSON.stringify(s.form) === JSON.stringify(sent) ? { ...s, draft: r.draft } : s));
  }
  useKeys({ 'Ctrl+A': () => void check(), Escape: back, 'Ctrl+Q': back }, editing);

  if (draft) {
    const m = draft.message;
    const o = m.opening;
    return (
      <Approval draft={draft} name={stockTitle(type)} tone="Plain" flow={flow} offline={offline} visible={visible} edit={() => { setError(''); setDraft(null); }}
        next={next}
        facts={<>
          {type === 'StockItem' ? <p><span>Opening stock</span><b>{o ? `${o.quantity} ${m.unit} at ${money(o.rate)} = ${money(o.paise)}` : 'None'}</b></p>
            : type === 'Unit' ? <p><span>Decimal places</span><b>{m.decimals || 'None, whole numbers only'}</b></p> : <p><span>Can hold</span>{type === 'Godown' ? 'Stock, and other godowns' : 'Items, and others like it'}</p>}
          <div>
            {o && <p><span>Kept in</span>{o.godown}</p>}
            {type === 'StockItem' && <p><span>Category</span>{m.category || 'None'}</p>}
          </div>
          <p><span>In the books of</span>{draft.company}</p>
        </>}>
        <div className="sum name"><b>{m.name}</b></div>
        <div className="sides">
          {type === 'Unit' ? <p><span>Full name</span><b>{m.formalName}</b></p> : <p><span>Under</span><b>{m.under || 'Primary'}</b></p>}
          {type === 'StockItem' && <p><span>Counted in</span><b>{m.unit}</b></p>}
        </div>
      </Approval>
    );
  }

  const onEnter = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement) || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.target.getAttribute('role') === 'combobox') return;
    e.preventDefault();
    const boxes = [...el.current!.querySelectorAll('input')];
    const following = boxes[boxes.indexOf(e.target) + 1];
    if (following) { following.focus(); following.select(); } else void check();
  };
  const unders = !inv ? [] : type === 'StockCategory' ? inv.categories : type === 'Godown' ? inv.godowns : inv.groups;
  const underWord = type === 'StockCategory' ? 'category' : type === 'Godown' ? 'godown' : 'stock group';
  const options = (all: StockMaster[]) => all.map((x) => ({ guid: x.guid, name: x.name, detail: pathOf(x, all) }));
  const unit = inv?.units.find((u) => u.guid === form.unitGuid);
  const q = unit && form.quantity ? quantityOf(form.quantity.replace(/,/g, ''), unit.decimals) : null;
  const rate = Number(form.rate.replace(/,/g, ''));
  const value = q && rate > 0 ? Math.round(q * rate * 100) : 0;
  const field = (name: keyof Form, label: string, hint: string, extra: Partial<React.InputHTMLAttributes<HTMLInputElement>> = {}) => (
    <div className="field" data-field={name}>
      <label htmlFor={`${id}-${name}`}>{label}</label>
      <input id={`${id}-${name}`} autoComplete="off" value={form[name]} aria-invalid={!!issue(name)} aria-describedby={`${id}-${name}-hint`}
        onChange={(e) => set({ [name]: e.target.value }, name)} {...extra} />
      <p id={`${id}-${name}-hint`} className={issue(name) ? 'hint bad' : 'hint'}>{issue(name) || hint}</p>
    </div>
  );
  return (
    <form className="voucher" ref={el} noValidate onSubmit={(e) => { e.preventDefault(); void check(); }} onKeyDown={onEnter} aria-label={`${stockTitle(type)} form`}>
      <div className="note Plain">
        <Rosette />
        <h2>New {noun}</h2>
        <p className="hint">{ABOUT[type]}</p>
        <div className="field title" data-field="name">
          <label htmlFor={`${id}-name`}>{type === 'Unit' ? 'Symbol' : 'Name'}</label>
          <input id={`${id}-name`} autoComplete="off" maxLength={type === 'Unit' ? 8 : 120} value={form.name} aria-invalid={!!issue('name')} aria-describedby={`${id}-name-hint`} onChange={(e) => set({ name: e.target.value }, 'name')} />
          <p id={`${id}-name-hint`} className={issue('name') ? 'hint bad' : 'hint'}>{issue('name') || (type === 'Unit' ? 'Short, with no spaces, such as kg, pcs or mtr.' : '')}</p>
        </div>
        {!inv ? <p className="hint" role="status">{invError || 'Loading from Tally…'}</p> : type === 'Unit' ? (
          <div className="title">{field('formalName', 'Full name', 'Such as Kilograms or Pieces. It must differ from the symbol.', { maxLength: 40 })}</div>
        ) : (
          <div className="title">
            <Picker field="under" label={type === 'StockItem' ? 'Stock group' : `Under which ${underWord}`} what={underWord} value={form.underGuid} onChange={(g) => set({ underGuid: g }, 'under')} error={issue('under')}
              options={[{ guid: '', name: 'Primary', detail: 'The main level' }, ...options(unders)]}
              hint={form.underGuid ? pathOf(unders.find((x) => x.guid === form.underGuid) ?? { guid: '', name: '', names: [], under: '' }, unders) : 'Leave as Primary for the main level.'} />
          </div>
        )}
      </div>
      {inv && type === 'Unit' && (
        <div className="below"><div className="stack">
          <div className="field" data-field="decimals">
            <span className="label" id={`${id}-dec`}>Decimal places</span>
            <div className="segments" role="group" aria-labelledby={`${id}-dec`}>
              {['0', '1', '2', '3', '4'].map((d) => <button type="button" key={d} aria-pressed={form.decimals === d} onClick={() => set({ decimals: d }, 'decimals')}>{d}</button>)}
            </div>
            <p className={issue('decimals') ? 'hint bad' : 'hint'}>{issue('decimals') || (form.decimals === '0' ? 'Whole numbers only, as for pieces.' : `Up to ${form.decimals} after the point, as for ${form.decimals === '3' ? 'kilograms' : 'metres'}.`)}</p>
          </div>
        </div></div>
      )}
      {inv && type === 'StockItem' && (
        <div className="below">
          <div className="stack">
            <Picker field="unit" label="Counted in" what="unit" value={form.unitGuid} onChange={(g) => set({ unitGuid: g }, 'unit', 'quantity')} error={issue('unit')}
              options={inv.units.filter((u) => u.simple).map((u) => ({ guid: u.guid, name: u.name, detail: `${u.formalName}, ${u.decimals ? `${u.decimals} decimals` : 'whole numbers'}` }))}
              hint={inv.units.length ? '' : 'There are no units yet. Make one first.'} />
            {!inv.units.length && <p><a className="button" href="#unit">New unit</a></p>}
            <Picker field="category" label="Category (optional)" what="category" value={form.categoryGuid} onChange={(g) => set({ categoryGuid: g }, 'category')} error={issue('category')}
              options={[{ guid: '', name: 'None', detail: '' }, ...options(inv.categories)]} />
          </div>
          <div className="stack">
            <fieldset className="opening">
              <legend>Opening stock <i>optional</i></legend>
              <Picker field="godown" label="Kept in" what="godown" value={form.godownGuid} onChange={(g) => set({ godownGuid: g }, 'godown')} error={issue('godown')} options={options(inv.godowns)} />
              <div className="inline">
                {field('quantity', `Quantity${unit ? ` in ${unit.name}` : ''}`, unit ? (unit.decimals ? `Up to ${unit.decimals} decimals.` : 'Whole numbers only.') : '', { inputMode: 'decimal' })}
                {field('rate', `Rate per ${unit?.name ?? 'unit'}`, value ? `Value ${money(value)}` : '', { inputMode: 'decimal' })}
              </div>
            </fieldset>
          </div>
        </div>
      )}
      {error && <p className="alert bad" role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" aria-disabled={busy || offline || !inv}>{busy ? 'Checking…' : `Review ${noun}`} <Key>Ctrl A</Key></button>
        <button type="button" onClick={back}>Back <Key>Esc</Key></button>
        <span className="aside">Nothing is saved until you approve it.</span>
      </div>
    </form>
  );
}

type View = 'items' | 'groups' | 'categories' | 'units' | 'godowns';
const VIEWS: [View, string][] = [['items', 'Items'], ['groups', 'Stock groups'], ['categories', 'Categories'], ['units', 'Units'], ['godowns', 'Godowns']];
const NEW: Record<View, StockType> = { items: 'StockItem', groups: 'StockGroup', categories: 'StockCategory', units: 'Unit', godowns: 'Godown' };

/** Every inventory master in the company, with each item's stock as Tally holds it now. */
export function Inventory({ company, offline }: { company: OpenCompany; offline: boolean }) {
  const [view, setView] = useState<View>(() => (sessionStorage.getItem('tally-web-inventory-view') as View) || 'items');
  useEffect(() => { sessionStorage.setItem('tally-web-inventory-view', view); }, [view]);
  const [query, setQuery] = useState('');
  const { data, error, at, refresh, busy } = useData<Stock>(`companies/${company.guid}/inventory`, `${company.masters}|${company.vouchers}`);
  const search = useRef<HTMLInputElement>(null);
  useKeys({ 'Ctrl+F': () => search.current?.focus(), Escape: () => { if (query) setQuery(''); } });
  const items = (data?.items ?? []).filter((i) => matches(query, i.name, i.under, i.category));
  const masters = (all: StockMaster[]) => all.filter((x) => matches(query, x.name, x.under));
  const inGroup = (name: string, key: 'under' | 'category') => data?.items.filter((i) => i[key] === name).length || '';
  const empty = (what: string, n: number) => data && !n && <p className="empty">{query ? `No ${what} matches your filter.` : `There are no ${what}s yet.`}</p>;
  const reset = `${company.guid}|${view}|${query}`;
  const pages = {
    groups: usePages(masters(data?.groups ?? []), { reset, what: 'stock groups' }),
    categories: usePages(masters(data?.categories ?? []), { reset, what: 'categories' }),
    godowns: usePages(masters(data?.godowns ?? []), { reset, what: 'godowns' }),
  };
  const plain = (view: 'groups' | 'categories' | 'godowns', what: string, key: 'under' | 'category' | null) => {
    const { shown, box, pager } = pages[view];
    const all = masters(data?.[view] ?? []);
    return (
      <>
        <div className="scroll" ref={box}><table>
          <thead><tr><th>{what[0].toUpperCase() + what.slice(1)}</th><th>Under</th>{key && <th className="num">Items in it</th>}</tr></thead>
          <tbody>{shown.map((x) => <tr key={x.guid}><td><b>{x.name}</b></td><td>{x.under || 'Primary'}</td>{key && <td className="num">{inGroup(x.name, key)}</td>}</tr>)}</tbody>
        </table></div>
        {empty(what, all.length)}{pager}
        {data && <p className="foot"><span>{count(all.length, what)}</span><ReadAt at={at} busy={busy} refresh={refresh} /></p>}
      </>
    );
  };
  const units = (data?.units ?? []).filter((u) => matches(query, u.name, u.formalName));
  const itemPages = usePages(items, { reset, what: 'items' });
  const unitPages = usePages(units, { reset, what: 'units' });
  const stock = (s: { quantity: string; paise: number | null }) => (s.paise === null ? 'Not readable' : s.quantity || s.paise ? `${s.quantity}` : '');
  return (
    <>
      <div className="tools">
        <div className="segments views" role="group" aria-label="Show">
          {VIEWS.map(([v, label]) => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{label}</button>)}
        </div>
        <div className="find"><input ref={search} type="search" aria-label="Filter" placeholder="Filter by name" value={query} onChange={(e) => setQuery(e.target.value)} /><Key>Ctrl F</Key></div>
        <a className="button" href={`#${stockPage(NEW[view])}`}>New {STOCK_NOUN[NEW[view]]}</a>
      </div>
      {error && !offline && <p className="alert bad" role="alert">{error}</p>}
      {!data && !error && <p className="empty" role="status">Loading from Tally…</p>}
      {data && (
        <div className="sheet" onKeyDown={moveRows}>
          {view === 'items' ? (
            <>
              <div className="scroll" ref={itemPages.box}><table>
                <thead><tr><th>Item</th><th>Stock group</th><th>Category</th><th className="num">In stock</th><th className="num">Value</th></tr></thead>
                <tbody>{itemPages.shown.map((i) => (
                  <tr key={i.guid}><td><b>{i.name}</b>{i.batches && <small> Kept in batches</small>}</td><td>{i.under || 'Primary'}</td><td>{i.category}</td>
                    <td className="num">{stock(i.closing) || <span className="soft">None</span>}</td><td className="num">{i.closing.paise ? money(i.closing.paise) : ''}</td></tr>
                ))}</tbody>
              </table></div>
              {empty('item', items.length)}{itemPages.pager}
              <p className="foot"><span>{count(items.length, 'item')}{items.length > 0 && `, worth ${money(items.reduce((t, i) => t + (i.closing.paise ?? 0), 0))}`}</span><ReadAt at={at} busy={busy} refresh={refresh} /></p>
            </>
          ) : view === 'units' ? (
            <>
              <div className="scroll" ref={unitPages.box}><table>
                <thead><tr><th>Symbol</th><th>Full name</th><th className="num">Decimals</th><th className="num">Items in it</th></tr></thead>
                <tbody>{unitPages.shown.map((u) => <tr key={u.guid}><td><b>{u.name}</b>{!u.simple && <small> Made of two units</small>}</td><td>{u.formalName}</td><td className="num">{u.decimals}</td><td className="num">{data.items.filter((i) => i.unit === u.name).length || ''}</td></tr>)}</tbody>
              </table></div>
              {empty('unit', units.length)}{unitPages.pager}
              <p className="foot"><span>{count(units.length, 'unit')}</span><ReadAt at={at} busy={busy} refresh={refresh} /></p>
            </>
          ) : view === 'groups' ? plain('groups', 'stock group', 'under') : view === 'categories' ? plain('categories', 'category', 'category') : plain('godowns', 'godown', null)}
        </div>
      )}
      <p className="hint">Stock by group, category and godown, worked out by Tally, is in <a href="#reports">Reports</a>.</p>
    </>
  );
}
