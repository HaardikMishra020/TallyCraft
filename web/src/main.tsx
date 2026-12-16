import { BankImport } from './BankImport.tsx';
import { AiActivity } from './Steps.tsx';
import { Knowledge } from './Knowledge.tsx';
import { lazy, StrictMode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anek-latin/wght.css';
import '@fontsource-variable/anek-devanagari/wght.css';
import type { MasterType } from '../../server/masters.ts';
import { latestAllowed } from '../../server/entries.ts';
import { typeProblem } from '../../server/vouchers.ts';
import { api, isMaster, isStock, nounOf, toPaise, useData, useStatus, type DraftView, type EntryDraft, type EntryType, type Ledger, type OpenCompany, type Setup } from './api.ts';
import { describe } from './Approval.tsx';
import { Assistant } from './Assistant.tsx';
import { Broken } from './Broken.tsx';
import { Change, ledgerForm } from './Change.tsx';
import { Companies } from './Companies.tsx';
import { GoTo, Keys, type Place } from './Dialogs.tsx';
import { Entry, WORDS } from './Entry.tsx';
import { Key, useKeys } from './keys.tsx';
import { Activity, Ledgers, Statement, Vouchers } from './Lists.tsx';
import { Master } from './Master.tsx';
import { Create } from './Picker.tsx';
import { REPORTS, ReportList, ReportPage, reportTitle } from './Reports.tsx';
import { Rosette } from './Rosette.tsx';
import { Settings } from './Settings.tsx';
import { Inventory, keepStockDraft, STOCK_PAGES, stockPage, StockForm, stockTitle } from './Stock.tsx';
import { pageOf, TYPE_KEYS, Types } from './Types.tsx';
import { Voucher } from './Voucher.tsx';
import { blank, blankMaster, blankVoucher, cardDraft, finished, sameForm, today, useWork, type ChangeWork, type Form, type MasterSlot, type VoucherSlot, type Work } from './work.ts';
import './styles.css';

/** Loaded only when opened, with React Flow and dagre: most people never see it. */
const Playground = lazy(() => import('./Playground.tsx').then((m) => ({ default: m.Playground })));

const PAGES = {
  write: 'Write', vouchers: 'Vouchers', bank: 'Bank import', knowledge: 'What it learned', reconcile: 'Reconcile', ledgers: 'Ledgers', inventory: 'Inventory', reports: 'Reports', activity: 'Activity', settings: 'Settings', playground: 'Playground', receipt: 'Receipt', payment: 'Payment', types: 'All types', ledger: 'Ledger', group: 'Group', change: 'Change', companies: 'Companies',
  item: 'Stock item', unit: 'Unit', 'stock-group': 'Stock group', category: 'Stock category', godown: 'Godown',
} as const;
type Named = keyof typeof PAGES;
/** "voucher/" is followed by the name of a voucher type. */
type Page = Named | `voucher/${string}` | `statement/${string}` | `report/${string}`;
const MENU: Named[] = ['write', 'vouchers', 'bank', 'knowledge', 'reconcile', 'ledgers', 'inventory', 'reports', 'activity', 'settings'];
/** The menu: daily work, then the books, then the rest at the foot. "What it learned" sits under Bank import; Reconcile, its own page, after it. */
const DAILY: Named[] = ['write', 'vouchers', 'bank', 'knowledge', 'reconcile'];
const BOOKS: Named[] = ['ledgers', 'inventory', 'reports'];
const NEW: Page[] = ['voucher/Contra', 'payment', 'receipt', 'voucher/Journal', 'voucher/Sales', 'voucher/Purchase', 'ledger', 'types'];
const KEYS: Partial<Record<Page, string>> = { ...Object.fromEntries(Object.entries(TYPE_KEYS).map(([t, k]) => [`voucher/${t}`, k])), payment: 'F5', receipt: 'F6', types: 'F10', ledger: 'Alt C', settings: 'F12' }; // the same keys as in Tally
const FORMS: Partial<Record<Page, EntryType>> = { receipt: 'Receipt', payment: 'Payment' };
const MASTERS: Partial<Record<Page, MasterType>> = { ledger: 'Ledger', group: 'Group' };
const typeIn = (p: Page) => (p.startsWith('voucher/') ? p.slice(8) : '');
const ledgerIn = (p: Page) => (p.startsWith('statement/') ? p.slice(10) : '');
const reportIn = (p: Page) => (p.startsWith('report/') ? p.slice(7) : '');
const titleOf = (p: Page) => typeIn(p) || (reportIn(p) ? reportTitle(reportIn(p)) : PAGES[p as Named]);
const STATUS = { ready: 'Connected to Tally', blocked: 'Tally is not replying', closed: 'Tally is closed', offline: 'Your computer is offline', error: 'Problem with Tally', app: 'Service stopped' };
const hashPage = (): Page => {
  const h = location.hash.slice(1);
  try { if (h.startsWith('voucher/')) return `voucher/${decodeURIComponent(h.slice(8))}`; } catch { /* not one of ours */ }
  if (h.startsWith('statement/') || h.startsWith('report/')) return h as Page;
  return Object.hasOwn(PAGES, h) ? h as Named : 'write';
};
const hrefOf = (p: Page) => (typeIn(p) ? `voucher/${encodeURIComponent(typeIn(p))}` : p);
const open = (page: Page) => { location.hash = hrefOf(page); };

function App() {
  const { status, refresh } = useStatus();
  const { work, update } = useWork();
  const [page, setPage] = useState(hashPage);
  const [guid, setGuid] = useState(() => sessionStorage.getItem('tally-web-company') ?? '');
  const [last, setLast] = useState<OpenCompany[]>([]);
  const [dialog, setDialog] = useState<'goto' | 'keys' | null>(null);
  /** A field that asked for a new ledger or group, where to return, and the name once it is made. */
  const [menu, setMenu] = useState(false); // only on small screens
  const menuButton = useRef<HTMLButtonElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const newPanel = useRef<HTMLDivElement>(null);
  const [newAt, setNewAt] = useState({ top: 0, left: 0 });
  const [asked, setAsked] = useState<{ type: MasterType; field: string; page: Page; guid: string; name: string }[]>([]);
  const [before, setBefore] = useState<Page>('write'); // the page to return to after choosing a company

  useEffect(() => {
    const onHash = () => { setPage(hashPage()); setMenu(false); scrollTo(0, 0); };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  // A statement or a change belongs to one company, so the list it came from is shown instead.
  useEffect(() => { if (page !== 'companies') setBefore(ledgerIn(page) ? 'ledgers' : reportIn(page) ? 'reports' : page === 'change' ? 'vouchers' : STOCK_PAGES[page] ? 'inventory' : page); }, [page]);
  // Going somewhere else by hand ends the errand.
  useEffect(() => { setAsked((a) => a.filter((x) => (x.name ? x.page === page : !!MASTERS[page]))); }, [page]);
  // While Tally is not replying, keep showing what was last read. Stay on the first company even if others open later.
  useEffect(() => {
    if (status?.tally !== 'ready') return;
    setLast(status.companies);
    setGuid((g) => g || status.companies[0]?.guid || '');
  }, [status]);
  useEffect(() => { sessionStorage.setItem('tally-web-company', guid); }, [guid]);

  const ready = status?.tally === 'ready';
  const companies = ready ? status.companies : last;
  const company = companies.find((c) => c.guid === guid);
  const { data: ledgers, error: ledgerError } = useData<Ledger[]>(company ? `companies/${company.guid}/ledgers` : null, `${company?.masters}|${company?.vouchers}`);

  const { data: setup, error: setupError } = useData<Setup>(company ? `companies/${company.guid}/setup` : null, `${company?.masters}`);

  const startMaster = (t: MasterType, name: string, field: string) => {
    update(guid, (w) => (w.masters[t].draft && w.masters[t].draft.state !== 'posted' && w.masters[t].draft.state !== 'review' ? w // one that is not settled yet stays in view
      : { ...w, masters: { ...w.masters, [t]: { draft: null, form: { ...blankMaster, name } } } }));
    setAsked((a) => [...a.filter((x) => !x.name && x.type !== t), { type: t, field, page, guid, name: '' }]);
    open(t === 'Ledger' ? 'ledger' : 'group');
  };
  const made = asked.find((x) => x.name && x.page === page && x.guid === guid) ?? null;
  const create = useMemo(() => ({ start: startMaster, made, taken: () => setAsked((a) => a.filter((x) => !x.name)) }), [made, page, guid]);
  useKeys({
    F1: () => setDialog('keys'), F3: () => open('companies'), F12: () => open('settings'), 'Alt+G': () => setDialog('goto'),
    // Only types in use, so that Ctrl+F5 still reloads the page for everyone else.
    ...Object.fromEntries((setup?.types ?? []).filter((t) => !t.own && TYPE_KEYS[t.base] && !typeProblem(t)).map((t) => [TYPE_KEYS[t.base].replace(' ', '+'), () => { location.hash = pageOf(t); }])),
    ...Object.fromEntries(NEW.map((p) => [KEYS[p]!.replace(' ', '+'), () => open(p)])),
  });

  if (!status) return <p className="empty" role="status">Connecting to Tally…</p>;
  const mine = work(guid);
  const waiting = mine.cards.filter((c) => !finished(c)).length;
  const type = FORMS[page];
  const master = MASTERS[page];
  const vtype = typeIn(page) ? setup?.types.find((t) => t.name === typeIn(page)) ?? setup?.types.find((t) => !t.own && t.base === typeIn(page)) : undefined;
  const closed = vtype && typeProblem(vtype);
  const firstDay = latestAllowed(status.edition, today());
  const showDraft = (d: DraftView) => {
    // It may belong to another company than the one on screen.
    setGuid(d.companyGuid);
    const m = d.message;
    const card = work(d.companyGuid).cards.find((c) => cardDraft(c)?.id === d.id);
    if (card) { update(d.companyGuid, (w) => ({ ...w, open: card.key })); open('write'); return; }
    if (d.action !== 'create') {
      const about = { subject: d.subject, target: null, from: isMaster(m) ? 'ledgers' : 'vouchers', draft: d, ...(d.action === 'edit' ? { form: null } : {}) }; // a removal has no form
      update(d.companyGuid, (w) => (w.change?.draft?.id === d.id ? w : { ...w, change: { ...about, type: m.type, ...(m.type === 'Voucher' ? { typeName: m.typeName } : {}) } as ChangeWork }));
      open('change');
      return;
    }
    if (isStock(m)) { keepStockDraft(d.companyGuid, { ...d, message: m }); open(stockPage(m.type) as Page); return; }
    if (isMaster(m)) { ofMaster(m.type, (x) => ({ ...x, draft: { ...d, message: m } }), d.companyGuid); open(m.type === 'Ledger' ? 'ledger' : 'group'); return; }
    if (m.type === 'Voucher') { ofVoucher(m.typeName, (x) => ({ ...x, draft: { ...d, message: m } }), d.companyGuid); open(`voucher/${m.typeName}`); return; }
    if (!('account' in m)) return;
    manual(m.type, (x) => ({ ...x, draft: { ...d, message: m } }), d.companyGuid);
    open(m.type === 'Receipt' ? 'receipt' : 'payment');
  };
  const emptySlot = { form: null, draft: null };
  const ofVoucher = (t: string, f: (x: VoucherSlot) => VoucherSlot, g = guid) => update(g, (w) => ({ ...w, vouchers: { ...w.vouchers, [t]: f(w.vouchers[t] ?? emptySlot) } }));
  const ofMaster = (t: MasterType, f: (x: MasterSlot) => MasterSlot, g = guid) => update(g, (w) => ({ ...w, masters: { ...w.masters, [t]: f(w.masters[t]) } }));
  const slot = vtype && (mine.vouchers[vtype.name] ?? emptySlot);
  const asker = master && asked.findLast((x) => x.type === master && !x.name && x.guid === guid);
  const leaveMaster = () => { if (asker) { setAsked((a) => a.filter((x) => x !== asker)); open(asker.page); } else open('ledgers'); };
  const manual = (t: EntryType, f: (x: Work['forms'][EntryType]) => Work['forms'][EntryType], g = guid) => update(g, (w) => ({ ...w, forms: { ...w.forms, [t]: f(w.forms[t]) } }));
  // A form typed since then is not the one that was posted, so it is kept.
  const isFrom = (f: Form, d: EntryDraft) => toPaise(f.amount) === d.message.paise && ledgers?.find((l) => l.guid === f.partyGuid)?.name === d.message.party;
  const startChange = (change: ChangeWork) => { update(guid, (w) => ({ ...w, change })); open('change'); };
  const leaveChange = () => { location.hash = mine.change?.from ?? 'vouchers'; update(guid, (w) => ({ ...w, change: null })); };
  const shownDraft = page === 'change' ? mine.change?.draft?.id : page === 'write' ? (() => { const c = mine.cards.find((x) => x.key === mine.open); return c && cardDraft(c)?.id; })() : type ? mine.forms[type].draft?.id : master ? mine.masters[master].draft?.id : slot?.draft?.id;
  const places: Place[] = [
    ...(setup?.types ?? []).filter((t) => !typeProblem(t)).map((t) => ({ name: `New ${nounOf(t.name)}`, kind: 'Voucher', key: t.own ? undefined : TYPE_KEYS[t.base], go: () => { location.hash = pageOf(t); } })),
    { name: 'New ledger', kind: 'Ledgers', key: 'Alt C', go: () => open('ledger') }, { name: 'New group', kind: 'Ledgers', go: () => open('group') },
    ...Object.entries(STOCK_PAGES).map(([p, t]) => ({ name: `New ${stockTitle(t).toLowerCase()}`, kind: 'Inventory', go: () => open(p as Page) })),
    { name: 'All voucher types', kind: 'Page', key: 'F10', go: () => open('types') },
    ...Object.entries(REPORTS).map(([k, r]) => ({ name: r.title, kind: 'Report', go: () => open(`report/${k}`) })),
    { name: 'Switch, open or create a company', kind: 'Company', key: 'F3', go: () => open('companies') },
    ...MENU.map((p) => ({ name: PAGES[p], kind: 'Page', key: KEYS[p], go: () => open(p) })),
    ...companies.map((c) => ({ name: c.name, kind: 'Company', go: () => setGuid(c.guid) })),
  ];
  const link = (p: Page, className?: string) => (
    <a key={p} className={className} href={`#${hrefOf(p)}`} onClick={() => { setMenu(false); newPanel.current?.hidePopover(); }} aria-current={page === p || (p === 'ledgers' && ledgerIn(page)) || (p === 'reports' && reportIn(page)) || (p === 'inventory' && !!STOCK_PAGES[page]) || (page === 'change' && mine.change && p === (mine.change.from === 'vouchers' ? 'vouchers' : 'ledgers')) ? 'page' : undefined}>{titleOf(p)}
      {p === 'write' && waiting > 0 && <span className="count" aria-label={`${waiting} waiting`}>{waiting}</span>}{KEYS[p] && <Key>{KEYS[p]}</Key>}</a>
  );

  return (
    <Create value={create}><div className="shell">
      <nav aria-label="Main" onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}
        onKeyDown={(e) => { if (menu && e.key === 'Escape') { e.preventDefault(); setMenu(false); menuButton.current?.focus(); } }}>
        <div className="bar">
          <button ref={menuButton} aria-expanded={menu} aria-controls="menu" onClick={() => setMenu(!menu)}>
            <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d={menu ? 'M4 4l12 12M16 4L4 16' : 'M2 5h16M2 10h16M2 15h16'} /></svg>
            Menu{waiting > 0 && <span className="count" aria-label={`${waiting} waiting`}>{waiting}</span>}
          </button>
          <span className={ready ? '' : 'bad'}>{ready ? company?.name ?? 'Tally Craft' : STATUS[status.tally]}</span>
          <a href="#types" onClick={() => setMenu(false)} aria-current={page === 'types' ? 'page' : undefined}>New</a>
        </div>
        {menu && <div className="scrim" onClick={() => setMenu(false)} />}
        <div id="menu" className={menu ? 'menu open' : 'menu'}>
        <strong>Tally Craft</strong>
        <a className="company" href="#companies" onClick={() => setMenu(false)} aria-current={page === 'companies' ? 'page' : undefined}>
          <b>{company?.name ?? 'Choose a company'}</b><Key>F3</Key>
          <span className={ready ? 'state' : 'state bad'} role="status">{STATUS[status.tally]}</span>
        </a>
        {/* Everything that can be made, in a panel beside the menu, so the menu stays short. Each keeps its Tally key. */}
        <button ref={newButton} className="make" popoverTarget="new-panel" aria-current={NEW.includes(page) || page === 'group' || !!STOCK_PAGES[page] ? 'page' : undefined}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>New
          <svg className="chev" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M8 5l5 5-5 5" /></svg>
        </button>
        <div ref={newPanel} id="new-panel" className="new-panel" popover="auto" aria-label="New" style={newAt}
          onBeforeToggle={(e) => {
            if (e.newState !== 'open' || !newButton.current) return;
            const r = newButton.current.getBoundingClientRect();
            const edge = newButton.current.closest('nav')?.getBoundingClientRect().right ?? r.right;
            setNewAt({ top: Math.max(8, Math.min(r.top, innerHeight - 420)), left: edge + 10 });
          }}>
          {NEW.slice(0, 6).map((p) => link(p))}
          <hr />{link('ledger')}{link('group')}
          <hr />{link('types')}
        </div>
        <div className="group">{DAILY.map((p) => link(p, p === 'knowledge' ? 'sub' : undefined))}</div>
        <div className="group">{BOOKS.map((p) => link(p))}</div>
        <div className="foot-nav">
          {status.playground && link('playground')}{link('activity')}{link('settings')}
          <div className="pair"><button onClick={() => setDialog('goto')}>Go to <Key>Alt G</Key></button><button onClick={() => setDialog('keys')}>Keys <Key>F1</Key></button></div>
          {/* Who is signed in, on the site only (the laptop app has no accounts). Settings holds Sign out. */}
          {status.account && (
            <a className="who" href="#settings" onClick={() => setMenu(false)} title="Your account, and Sign out, are in Settings">
              <span className="initial" aria-hidden="true">{[...status.account.name.trim()][0]?.toUpperCase() ?? '?'}</span>
              <span><span className="sr">Signed in as </span><b>{status.account.name}</b><small>{status.account.owner ? 'Owner of this site' : 'Signed in'}</small></span>
            </a>
          )}
        </div>
        </div>
      </nav>
      <main>
        {!ledgerIn(page) && !reportIn(page) && <h1 className={page === 'write' || page === 'change' || type || master || vtype || STOCK_PAGES[page] ? 'sr' : ''}>{page === 'change' ? mine.change?.subject ?? 'Change' : type || master || vtype ? `New ${nounOf(titleOf(page))}` : page === 'types' ? 'What do you want to make?' : titleOf(page)}</h1>}
        {!ready && !company && page !== 'activity' && page !== 'settings' && page !== 'companies' && page !== 'playground' ? (
          <section className="note Receipt setup" role="alert">
            <Rosette />
            <h2>{status.tally === 'closed' ? 'Open Tally to start' : STATUS[status.tally]}</h2>
            <p>{status.problem} This page updates by itself.</p>
          </section>
        ) : !ready && <p className="alert bad" role="alert">{status.problem}{company && ' What you see below may be out of date, and posting is paused.'}</p>}
        {status.unconfirmed.filter((d) => d.id !== shownDraft).map((d) => (
          <p className="alert warn" key={d.id}>
            <span>{describe(d)} is not confirmed. {d.action === 'create' ? 'Settle it before entering it again.' : 'Open it and look in Tally.'}</span>
            <button onClick={() => showDraft(d)}>Open</button>
          </p>
        ))}
        {status.unresolved.map((e) => (
          <p className="alert warn" key={e.recordId}>
            <span>{e.action.startsWith('create ') ? `A ${e.action.slice(7)} approved on ${new Date(e.time).toLocaleString('en-IN')} was never confirmed. Check in Tally whether it was saved before entering it again.`
              : `“${e.action[0].toUpperCase()}${e.action.slice(1)}”, approved on ${new Date(e.time).toLocaleString('en-IN')}, was never confirmed. Check in Tally whether it was done.`}</span>
            <button onClick={() => void api('activity/checked', { recordId: e.recordId }).then(refresh, refresh)}>I have checked</button>
          </p>
        ))}

        {page === 'activity' && <Activity version={`${company?.vouchers}|${mine.change?.draft?.state}|${mine.cards.map((c) => cardDraft(c)?.state)}|${[...Object.values(mine.forms), ...Object.values(mine.vouchers), ...Object.values(mine.masters)].map((x) => x.draft?.state)}`} companies={companies} />}
        {page === 'activity' && company && <AiActivity company={company} bankName={(g) => ledgers?.find((l) => l.guid === g)?.name ?? 'A bank ledger no longer in the company'} />}
        {page === 'settings' && <Settings edition={status.edition} assistant={status.assistant} connector={status.connector ?? null} account={status.account ?? null} disabled={status.tally === 'app'} onSaved={refresh} />}
        {page === 'playground' && (status.playground
          ? <Suspense fallback={<p className="empty" role="status">Loading the Playground…</p>}><Playground shownTo={status.playground.shownTo} canChange={status.playground.canChange} onChanged={refresh}
            run={company ? { company, ledgers, offline: !ready, ai: status.assistant } : null} /></Suspense>
          : <div className="empty"><h2>The Playground is not switched on</h2><p>It is shown only where the server sets it up, and the owner chooses who sees it.</p></div>)}
        {page === 'companies' && <Companies companies={companies} ready={ready} guid={guid} arrived={setGuid} choose={(g) => { setGuid(g); open(before); }} back={() => open(before)} />}
        {page !== 'activity' && page !== 'settings' && page !== 'companies' && page !== 'playground' && !company && ready && (
          <div className="empty">
            <h2>{guid ? 'That company was closed in Tally' : 'No company is open in Tally'}</h2>
            <p><a className="button" href="#companies">Choose, open or create a company <Key>F3</Key></a></p>
          </div>
        )}
        {page === 'vouchers' && company && <Vouchers key={company.guid} company={company} offline={!ready} start={startChange} />}
        {company && ledgerIn(page) && <Statement key={company.guid + page} company={company} offline={!ready} guid={ledgerIn(page)} start={startChange}
          edit={setup ? (l) => startChange({ type: 'Ledger', subject: l.name, target: { guid: l.guid, masterId: 0, alterId: l.alterId }, from: page, form: ledgerForm(l, setup), draft: null }) : null} />}
        {company && page === 'change' && (!mine.change ? <div className="empty"><h2>Nothing is being changed</h2><p>Open a voucher or a ledger, and choose Edit.</p></div>
          : !setup ? <p className="empty" role="status">{setupError || 'Loading from Tally…'}</p>
            : <Change key={`${company.guid}${mine.change.type}${mine.change.subject}`} work={mine.change} set={(f) => update(company.guid, (w) => (w.change ? { ...w, change: f(w.change) } : w))} company={company} edition={status.edition}
              offline={!ready} visible={!dialog} ledgers={ledgers} ledgerError={ledgerError} setup={setup} onPosted={refresh} leave={leaveChange} />)}
        {page === 'reports' && company && <ReportList />}
        {company && reportIn(page) && <ReportPage key={company.guid + page} company={company} report={reportIn(page)} groups={setup?.groups ?? null} offline={!ready} />}
        {page === 'inventory' && company && <Inventory key={company.guid} company={company} offline={!ready} />}
        {company && STOCK_PAGES[page] && <StockForm key={company.guid + page} type={STOCK_PAGES[page]} company={company} offline={!ready} visible={!dialog} onPosted={refresh} back={() => open('inventory')} />}
        {page === 'ledgers' && company && <Ledgers key={company.guid} company={company} offline={!ready} groups={setup?.groups ?? null} />}
        {page === 'knowledge' && company && <Knowledge key={company.guid} company={company} ledgers={ledgers} offline={!ready} visible />}
        {company && (
          <div hidden={page !== 'bank'}>
            <BankImport key={company.guid} company={company} ledgers={ledgers} offline={!ready} ai={status.assistant} visible={page === 'bank'} onPosted={refresh} />
          </div>
        )}
        {company && (
          <div hidden={page !== 'reconcile'}>
            <BankImport key={company.guid} reconcile company={company} ledgers={ledgers} offline={!ready} ai={status.assistant} visible={page === 'reconcile'} onPosted={refresh} />
          </div>
        )}
        {company && (
          <div hidden={page !== 'write'}>
            <Assistant key={company.guid} company={company} edition={status.edition} offline={!ready} ai={status.assistant} visible={page === 'write' && !dialog}
              ledgers={ledgers} ledgerError={ledgerError} setup={setup} setupError={setupError} work={mine} update={(f) => update(company.guid, f)} onPosted={refresh} />
          </div>
        )}
        {company && (page === 'types' || master || typeIn(page)) && (!setup || (typeIn(page) && !closed && !ledgers)
          ? <p className="empty" role="status">{setupError || ledgerError || 'Loading from Tally…'}</p>
          : page === 'types' ? <Types setup={setup} back={() => open('write')} />
              : typeIn(page) && (!vtype || closed) && !slot?.draft
                ? <div className="empty"><h2>{vtype ? `${vtype.name} cannot be made here` : `There is no voucher type called ${typeIn(page)}`}</h2><p>{closed}</p><p><a href="#types">See all types</a></p></div> : null)}
        {company && setup && master && (
          <Master key={company.guid + master} type={master} company={company} offline={!ready} visible={!dialog} groups={setup.groups}
            form={mine.masters[master].form ?? blankMaster} setForm={(f) => ofMaster(master, (x) => ({ ...x, form: f(x.form ?? blankMaster) }))}
            draft={mine.masters[master].draft} setDraft={(draft) => ofMaster(master, (x) => ({ ...x, draft }))}
            checked={(draft, sent) => ofMaster(master, (x) => (x.draft || !x.form || !sameForm(x.form, sent) ? x : { ...x, draft }))} onPosted={refresh} back={leaveMaster}
            next={asker ? {
              label: `Back to ${nounOf(titleOf(asker.page))}`, go: () => {
                const d = mine.masters[master].draft;
                setAsked((a) => a.flatMap((x) => (x !== asker ? [x] : d?.state === 'posted' ? [{ ...x, name: d.message.name }] : [])));
                ofMaster(master, () => emptySlot);
                open(asker.page);
              },
            } : { label: `New ${master.toLowerCase()}`, go: () => ofMaster(master, () => emptySlot) }} />
        )}
        {company && setup && ledgers && vtype && slot && (!closed || slot.draft) && (
          <Voucher key={company.guid + vtype.guid} type={vtype} company={company} edition={status.edition} offline={!ready} visible={!dialog} ledgers={ledgers} setup={setup}
            form={slot.form ?? blankVoucher(vtype.base, firstDay)} setForm={(f) => ofVoucher(vtype.name, (x) => ({ ...x, form: f(x.form ?? blankVoucher(vtype.base, firstDay)) }))}
            draft={slot.draft} setDraft={(draft) => ofVoucher(vtype.name, (x) => ({ ...x, draft }))}
            checked={(draft, sent) => ofVoucher(vtype.name, (x) => (x.draft || !x.form || !sameForm(x.form, sent) ? x : { ...x, draft }))} onPosted={refresh} back={() => open('write')}
            next={{ label: `New ${nounOf(vtype.name)}`, go: () => ofVoucher(vtype.name, (x) => ({ draft: null, form: blankVoucher(vtype.base, x.form?.date ?? firstDay) })) }} />
        )}
        {company && type && (
          <Entry key={company.guid + type} type={type} company={company} edition={status.edition} offline={!ready} visible={!dialog} ledgers={ledgers} ledgerError={ledgerError}
            form={mine.forms[type].form ?? blank(status.edition)} setForm={(f) => manual(type, (x) => ({ ...x, form: { ...(x.form ?? blank(status.edition)), ...f } }))}
            draft={mine.forms[type].draft} setDraft={(draft) => manual(type, (x) => ({ ...x, draft }))}
            checked={(draft, sent) => manual(type, (x) => (x.draft || !x.form || !sameForm(x.form, sent) ? x : { ...x, draft }))} onPosted={refresh} back={() => open('write')}
            next={{ label: `New ${WORDS[type].noun}`, go: () => manual(type, ({ form: f, draft: d }) => ({ draft: null, form: f && d && !isFrom(f, d) ? f : f && { ...blank(status.edition), date: f.date, accountGuid: f.accountGuid } })) }} />
        )}
      </main>
      {dialog === 'goto' && <GoTo places={places} close={() => setDialog(null)} />}
      {dialog === 'keys' && <Keys close={() => setDialog(null)} />}
    </div></Create>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Broken><App /></Broken></StrictMode>);
