// Tally's own reports, read for any period (R27). Groups open into their parts, ledgers into their statement, as in Tally.
import { useRef, useState, type ReactNode } from 'react';
import { fromInput, money, showDate, useData, type Group, type OpenCompany, type Report, type ReportLine, type StockLine } from './api.ts';
import { Key, useKeys } from './keys.tsx';
import { moveRows, Period, periods, ReadAt } from './Lists.tsx';
import { usePages } from './Pages.tsx';

type Kind = 'balance' | 'profit' | 'trial' | 'ratios' | 'cash' | 'receivables' | 'payables' | 'stock' | 'categories' | 'godowns';
export const REPORTS: Record<Kind, { title: string; about: string }> = {
  balance: { title: 'Balance Sheet', about: 'What the business owns and owes on the last day of the period' },
  profit: { title: 'Profit & Loss', about: 'Income and expenses over the period, and the profit or loss' },
  trial: { title: 'Trial Balance', about: 'The balance of every main group, debit beside credit' },
  ratios: { title: 'Ratio Analysis', about: 'Working capital, profit margins and turnover, as Tally works them out' },
  cash: { title: 'Cash and bank', about: 'What is in hand and in each bank account' },
  receivables: { title: 'Receivables', about: 'What each customer owes you' },
  payables: { title: 'Payables', about: 'What you owe each supplier' },
  stock: { title: 'Stock Summary', about: 'Closing stock by stock group, with quantity, rate and value' },
  categories: { title: 'Stock by category', about: 'Closing stock sorted by category' },
  godowns: { title: 'Stock by godown', about: 'What is held in each place' },
};
export const isReport = (k: string): k is Kind => Object.hasOwn(REPORTS, k);
/** "report/balance", or "report/group/<name>" for one group, "report/stock-group/<name>" and "report/stock-category/<name>" for stock. */
const PREFIXES = ['group/', 'stock-group/', 'stock-category/'] as const;
const prefixOf = (r: string) => PREFIXES.find((p) => r.startsWith(p)) ?? null;
const groupIn = (r: string) => { try { return decodeURIComponent(r.slice(prefixOf(r)?.length ?? 0)); } catch { return ''; } };
export const reportTitle = (r: string) => (prefixOf(r) ? groupIn(r) : isReport(r) ? REPORTS[r].title : 'Report');

/** The period is shared by every report and kept for this browser tab. */
function usePeriod(): [string, string, (from: string, to: string) => void] {
  const [p, setP] = useState<[string, string]>(() => {
    try { const [a, b] = JSON.parse(sessionStorage.getItem('tally-web-period') ?? ''); if (a && b) return [a, b]; } catch { /* first time */ }
    const [, a, b] = periods()[2];
    return [a, b];
  });
  return [p[0], p[1], (a, b) => { setP([a, b]); sessionStorage.setItem('tally-web-period', JSON.stringify([a, b])); }];
}

/** The highest group that follows one of Tally's own, even when it was renamed. */
const topOf = (groups: Group[], builtIn: string) => groups.filter((g) => g.builtIn === builtIn && groups.find((p) => p.name === g.parent)?.builtIn !== builtIn).map((g) => g.name);

export function ReportList() {
  const row = (href: string, title: string, about: string) => <li key={href}><a href={`#${href}`}><b>{title}</b><span>{about}</span></a></li>;
  const kinds = (ks: Kind[]) => ks.map((k) => row(`report/${k}`, REPORTS[k].title, REPORTS[k].about));
  return (
    <div className="types reports">
      <section aria-labelledby="reports-main">
        <h2 id="reports-main">Statements</h2>
        <ul>{kinds(['balance', 'profit', 'trial', 'ratios'])}</ul>
      </section>
      <section aria-labelledby="reports-books">
        <h2 id="reports-books">Books and balances</h2>
        <ul>{kinds(['cash', 'receivables', 'payables'])}{row('vouchers', 'Day Book', 'Every voucher in a period')}{row('ledgers', 'Ledger statements', 'Open any ledger to see its vouchers and balance')}</ul>
      </section>
      <section aria-labelledby="reports-stock">
        <h2 id="reports-stock">Inventory</h2>
        <ul>{kinds(['stock', 'categories', 'godowns'])}{row('inventory', 'Stock items', 'Every item with its group, category, unit and stock')}</ul>
      </section>
    </div>
  );
}

export function ReportPage({ company, report, groups, offline }: { company: OpenCompany; report: string; groups: Group[] | null; offline: boolean }) {
  const [from, to, setPeriod] = usePeriod();
  const start = useRef<HTMLInputElement>(null);
  const prefix = prefixOf(report);
  const group = prefix ? groupIn(report) : '';
  const kind = isReport(report) ? report : null;
  const back = () => { if (group && history.length > 1) history.back(); else location.hash = 'reports'; };
  useKeys({ F2: () => start.current?.focus(), Escape: back });
  const period = from && to ? `from=${fromInput(from)}&to=${fromInput(to)}` : '';
  const ask = (q: string) => `companies/${company.guid}/report?${q}&${period}`;
  const version = `${company.masters}|${company.vouchers}`;
  const sides = kind === 'cash' ? ['Cash-in-Hand', 'Bank Accounts'] : kind === 'receivables' ? ['Sundry Debtors'] : kind === 'payables' ? ['Sundry Creditors'] : [];
  const parts = groups ? sides.flatMap((b) => topOf(groups, b)) : [];
  return (
    <>
      <div className="account">
        <div><h1>{reportTitle(report)}</h1><p>{kind === 'balance' ? `As on ${to ? showDate(fromInput(to)) : '…'}` : from && to ? `${showDate(fromInput(from))} to ${showDate(fromInput(to))}` : 'Choose a period'}</p></div>
        <div className="tools"><button onClick={back}>{group ? 'Back' : 'All reports'} <Key>Esc</Key></button></div>
      </div>
      <div className="tools"><Period from={from} to={to} start={start} set={setPeriod} /></div>
      {!period ? null
        : kind === 'balance' ? <Load url={ask('name=balance')} version={version} offline={offline}>{(r) => r.kind === 'balance' && <BalanceSheet r={r} />}</Load>
          : kind === 'profit' ? <Load url={ask('name=profit')} version={version} offline={offline}>{(r) => r.kind === 'profit' && <ProfitLoss r={r} />}</Load>
            : kind === 'trial' ? <Load url={ask('name=trial')} version={version} offline={offline}>{(r) => r.kind === 'balances' && <Balances lines={r.lines} />}</Load>
              : kind === 'ratios' ? <Load url={ask('name=ratios')} version={version} offline={offline}>{(r) => r.kind === 'ratios' && <Ratios r={r} />}</Load>
                : kind === 'stock' || kind === 'categories' || kind === 'godowns' ? <Load url={ask(`name=${kind}`)} version={version} offline={offline}>{(r) => r.kind === 'stock' && <StockTable lines={r.lines} place={kind === 'godowns'} />}</Load>
                : prefix === 'stock-group/' || prefix === 'stock-category/' ? <Load url={ask(`name=${prefix === 'stock-group/' ? 'stock-group' : 'categories'}&group=${encodeURIComponent(group)}`)} version={version} offline={offline}>{(r) => r.kind === 'stock' && <StockTable lines={r.lines} place={false} />}</Load>
                : group ? <Load url={ask(`name=group&group=${encodeURIComponent(group)}`)} version={version} offline={offline}>{(r) => r.kind === 'balances' && <Balances lines={r.lines} />}</Load>
                  : !groups ? <p className="empty" role="status">Loading from Tally…</p>
                    : parts.map((g) => (
                      <section key={g} className="part" aria-label={g}>
                        <h2><a href={`#report/group/${encodeURIComponent(g)}`}>{g}</a></h2>
                        <Load url={ask(`name=${kind === 'cash' ? 'group' : 'outstanding'}&group=${encodeURIComponent(g)}`)} version={version} offline={offline}>{(r) => r.kind === 'balances' && <Balances lines={r.lines} />}</Load>
                      </section>
                    ))}
    </>
  );
}

function Load({ url, version, offline, children }: { url: string; version: string; offline: boolean; children: (r: Report) => ReactNode }) {
  const { data, error, at, refresh, busy } = useData<Report>(url, version);
  return (
    <>
      {error && !offline && <p className="alert bad" role="alert">{error}</p>}
      {!data && !error && <p className="empty" role="status">Loading from Tally…</p>}
      {data && children(data)}
      {data && <p className="foot"><span>Worked out by Tally</span><ReadAt at={at} busy={busy} refresh={refresh} /></p>}
    </>
  );
}

/** Where a line leads: a group opens into its parts, a ledger into its statement. */
function Name({ line }: { line: ReportLine }) {
  const o = line.open;
  const href = !o ? '' : 'group' in o ? `#report/group/${encodeURIComponent(o.group)}` : 'ledger' in o ? `#statement/${o.ledger}` : '#report/profit';
  return href ? <a className="link" href={href}>{line.name}</a> : <>{line.name}</>;
}
const nothing = (cols: number) => <tr><td colSpan={cols} className="none">Nothing in this period</td></tr>;
const sum = (lines: ReportLine[]) => lines.reduce((t, l) => t + l.paise, 0);

function Balances({ lines }: { lines: ReportLine[] }) {
  const dr = lines.reduce((t, l) => t + Math.max(0, -l.paise), 0), cr = lines.reduce((t, l) => t + Math.max(0, l.paise), 0);
  const pages = usePages(lines, { what: 'lines' });
  return (
    <div className="sheet" onKeyDown={moveRows}>
      <div className="scroll" ref={pages.box}><table>
        <thead><tr><th>Particulars</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
        <tbody>
          {lines.length ? pages.shown.map((l) => <tr key={l.name}><td><Name line={l} /></td><td className="num dr">{l.paise < 0 && money(l.paise)}</td><td className="num cr">{l.paise > 0 && money(l.paise)}</td></tr>) : nothing(3)}
        </tbody>
        {lines.length > 1 && <tfoot><tr className="sumline"><td>Total</td><td className="num dr">{money(dr)}</td><td className="num cr">{money(cr)}</td></tr></tfoot>}
      </table></div>
      {pages.pager}
    </div>
  );
}

function BalanceSheet({ r }: { r: Extract<Report, { kind: 'balance' }> }) {
  // Liabilities are credits and assets debits, so each side is shown the right way up. A loss shows as a minus on the liabilities side.
  const side = (title: string, lines: ReportLine[], sign: 1 | -1) => (
    <div className="sheet" onKeyDown={moveRows}>
      <table>
        <thead><tr><th>{title}</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {lines.some((l) => l.paise) ? lines.filter((l) => l.paise).map((l) => <tr key={l.name}><td><Name line={l} /></td><td className="num">{l.paise * sign < 0 && '− '}{money(l.paise)}</td></tr>) : nothing(2)}
          <tr className="sumline"><td>Total</td><td className="num">{sum(lines) * sign < 0 && '− '}{money(sum(lines))}</td></tr>
        </tbody>
      </table>
    </div>
  );
  const gap = sum(r.liabilities) + sum(r.assets);
  return (
    <>
      {gap !== 0 && <p className="alert warn">The two sides differ by {money(gap)}. In Tally this usually means opening balances that do not match.</p>}
      <div className="report-sides">{side('Liabilities', r.liabilities, 1)}{side('Assets', r.assets, -1)}</div>
    </>
  );
}

function ProfitLoss({ r }: { r: Extract<Report, { kind: 'profit' }> }) {
  const row = (l: ReportLine, depth: number): ReactNode[] => [
    <tr key={`${depth}${l.name}`} className={depth ? 'sub' : ''}><td><Name line={l} /></td><td className="num dr">{l.paise < 0 && money(l.paise)}</td><td className="num cr">{l.paise > 0 && money(l.paise)}</td></tr>,
    ...l.lines.filter((x) => x.paise).flatMap((x) => row(x, depth + 1)),
  ];
  const shown = r.lines.filter((l) => l.paise);
  return (
    <>
      {shown.length > 0 && <p className={`result ${r.profit < 0 ? 'loss' : ''}`}><span>{r.profit < 0 ? 'Net loss' : 'Net profit'}</span><b>{money(r.profit)}</b></p>}
      <div className="sheet" onKeyDown={moveRows}>
        <table>
          <thead><tr><th>Particulars</th><th className="num">Expenses</th><th className="num">Income</th></tr></thead>
          <tbody>
            {shown.length ? shown.flatMap((l) => row(l, 0)) : nothing(3)}
            {shown.length > 0 && <tr className="sumline"><td>{r.profit < 0 ? 'Net loss' : 'Net profit'}</td><td className="num dr">{r.profit > 0 && money(r.profit)}</td><td className="num cr">{r.profit < 0 && money(r.profit)}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Closing stock as Tally works it out. A group of items in different units has no total quantity. */
function StockTable({ lines, place }: { lines: StockLine[]; place: boolean }) {
  const href = (l: StockLine) => (!l.open ? '' : 'stockGroup' in l.open ? `#report/stock-group/${encodeURIComponent(l.open.stockGroup)}` : `#report/stock-category/${encodeURIComponent(l.open.stockCategory)}`);
  const total = lines.reduce((t, l) => t + l.paise, 0);
  const pages = usePages(lines, { what: 'lines' });
  return (
    <div className="sheet" onKeyDown={moveRows}>
      <div className="scroll" ref={pages.box}><table>
        <thead><tr><th>{place ? 'Godown' : 'Particulars'}</th><th className="num">Quantity</th><th className="num">Rate</th><th className="num">Value</th></tr></thead>
        <tbody>
          {lines.length ? pages.shown.map((l) => (
            <tr key={l.name}><td>{href(l) ? <a className="link" href={href(l)}>{l.name}</a> : l.name}</td><td className="num">{l.quantity}</td><td className="num">{l.rate && l.quantity ? `₹${l.rate}` : ''}</td><td className="num">{l.paise ? money(l.paise) : ''}</td></tr>
          )) : <tr><td colSpan={4} className="none">No stock in this period</td></tr>}
        </tbody>
        {lines.length > 1 && <tfoot><tr className="sumline"><td>Total</td><td /><td /><td className="num">{money(total)}</td></tr></tfoot>}
      </table></div>
      {pages.pager}
    </div>
  );
}

function Ratios({ r }: { r: Extract<Report, { kind: 'ratios' }> }) {
  const table = (title: string, rows: { name: string; value: string }[]) => (
    <div className="sheet">
      <table>
        <thead><tr><th>{title}</th><th className="num">Value</th></tr></thead>
        <tbody>{rows.map((x, i) => <tr key={i} className={x.name.startsWith('(') ? 'sub' : ''}><td>{x.name}</td><td className="num">{x.value || '—'}</td></tr>)}</tbody>
      </table>
    </div>
  );
  return <div className="report-sides">{table('Principal groups', r.figures)}{table('Principal ratios', r.ratios)}</div>;
}
