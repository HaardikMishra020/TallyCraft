// What the bank import has learned in one company: from lines the person posted, and from Tally's past vouchers if they asked.
// Everything here can be explained and undone. It changes only suggestions: nothing on this page reaches Tally.
import { tooBroad } from '../../server/bank/payee.ts';
import { useEffect, useRef, useState } from 'react';
import { usePages } from './Pages.tsx';
import { bankName, type Layout } from '../../server/bank/layouts.ts';
import { COLUMN_NAMES, type Columns } from '../../server/bank/lines.ts';
import type { Rule } from '../../server/bank/suggest.ts';
import { clear, LEARN, type Decision, type Match, type Trust } from '../../server/knowledge/learn.ts';
import { api, money, showDate, type Ledger, type OpenCompany } from './api.ts';

type Learned = {
  matches: { key: string; direction: 'in' | 'out'; candidates: Match[] }[];
  recent: (Decision & { undone: boolean; restores: boolean; notUsed: '' | 'no words' | 'too broad' })[];
  /** Decisions kept under business words alone ("TRADERS"), learned before those were left out: not used, so not among the payees. */
  broad: number;
  ways: { how: string; lines: number; kept: number; sure: number; sureChanged: number }[];
  trust: Trust; counts: { posted: number; history: number }; rules: Rule[];
};
const WAYS: Record<string, string> = {
  rule: 'Your rules', learned: 'What you chose before', name: 'Names in the narration', keyword: 'Bank words (charges, interest, GST)',
  transfer: 'Cash and transfers', shared: 'Shared on this site', ai: 'The AI', none: 'Nothing suggested',
};
const day = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

/** What the import will do with these words next time, by the same levels it uses. */
function stateOf(c: Match[], trust: Trust) {
  const [top] = c;
  if (!clear(c)) return { label: 'Asks you', cls: 'pill warn' };
  const need = trust.learned.level === 'good' ? LEARN.streak - 1 : LEARN.streak;
  if (top.sure >= LEARN.tick && top.streak >= need) return trust.learned.level === 'poor' ? { label: 'Sure, not ticked', cls: 'pill' } : { label: 'Ticked', cls: 'pill good' };
  return { label: 'Suggested', cls: 'pill' };
}

type Shared = {
  payees: { id: string; key: string; direction: 'in' | 'out'; kind: string; people: number; companies: number }[];
  layouts: (Layout & { id: string; people: number })[];
  owner: boolean; removed: { what: 'layout' | 'payee'; key: string; removed: number }[];
};
const KINDS: Record<string, string> = {
  party: 'A customer or supplier', expense: 'An expense', income: 'An income', cash: 'Cash', 'own-account': 'Another bank account of theirs',
  'bank-charges': 'Bank charges', tax: 'Tax', interest: 'Interest', salary: 'Salary', loan: 'A loan',
};

export function Knowledge({ company, ledgers, offline, visible }: { company: OpenCompany; ledgers: Ledger[] | null; offline: boolean; visible: boolean }) {
  const [data, setData] = useState<Learned | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [find, setFind] = useState('');
  const [fresh, setFresh] = useState(false);
  const banks = (ledgers ?? []).filter((l) => l.kind === 'bank');
  const [bankGuid, setBankGuid] = useState(() => { try { return JSON.parse(localStorage.getItem(`bank-ledger:${company.guid}`) ?? '""'); } catch { return ''; } });
  const nameOf = (g: string) => (ledgers ?? []).find((l) => l.guid === g)?.name ?? '';

  const [layouts, setLayouts] = useState<Layout[]>([]);
  const [shared, setShared] = useState<Shared | null>(null);
  const load = () => Promise.all([
    api<Shared>('bank/shared').then(setShared, () => {}),
    api<Learned>(`bank/knowledge?company=${encodeURIComponent(company.guid)}`).then((d) => { setData(d); setError(''); }, (e) => setError((e as Error).message)),
    api<{ mine: Layout[] }>('bank/layouts').then((l) => setLayouts(l.mine), () => {}),
  ]);
  const deleteLayout = (l: Layout) => act('Deleting the layout…', async () => {
    await api('bank/layouts', { fingerprint: l.fingerprint, delete: true });
    return `Deleted the layout${l.bank ? ` for ${bankName(l.bank)}` : ''}. The next statement like it is guessed again.`;
  });
  const changeShared = (step: 'remove' | 'restore', what: 'layout' | 'payee', key: string, label: string) => act(step === 'remove' ? 'Removing…' : 'Putting it back…', async () => {
    await api(`bank/shared-${step}`, { what, key });
    return step === 'remove' ? `${label} is no longer suggested to anyone. Each person's own knowledge is not touched.` : `${label} is shared again.`;
  });
  useEffect(() => { if (visible) void load(); }, [visible, company.guid]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(what: string, f: () => Promise<string>) {
    setBusy(what); setError(''); setNote('');
    try { setNote(await f()); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  const headStart = () => act('Reading the last year of vouchers in Tally…', async () => {
    const r = await api<{ vouchers: number; learned: number; noWords: number; already: number }>('bank/history', { companyGuid: company.guid, bankGuid });
    if (!r.vouchers) return `No receipts, payments or contras of ${nameOf(bankGuid)} with one other ledger were found in the last year.`;
    return `Read ${r.vouchers} entries of ${nameOf(bankGuid)}. Learned from ${r.learned}.${r.already ? ` ${r.already} were learned before.` : ''}${r.noWords ? ` ${r.noWords} had no name-like words in their narration, so nothing could be learned from them.` : ''}`;
  });
  const forget = (key: string, direction: string) => act('Forgetting…', async () => {
    const r = await api<{ forgotten: number }>('bank/forget', { companyGuid: company.guid, key, direction });
    return `Forgot "${key}" (${r.forgotten} decision${r.forgotten === 1 ? '' : 's'}). Undo it in Recent learning below.`;
  });
  /** A rule that would also catch past lines that went elsewhere waits here to be saved anyway. */
  const [wide, setWide] = useState<{ key: string; ledgerGuid: string; text: string } | null>(null);
  const always = (key: string, ledgerGuid: string, sure = false) => act('Saving the rule…', async () => {
    setWide(null);
    try { await api<Rule[]>('bank/rules', { companyGuid: company.guid, contains: key, ledgerGuid, sure }); } catch (e) {
      if ((e as { reply?: { wide?: boolean } }).reply?.wide !== true) throw e;
      setWide({ key, ledgerGuid, text: (e as Error).message });
      return '';
    }
    return `Saved: every narration containing "${key}" goes to ${nameOf(ledgerGuid)}.`;
  });
  const undo = (d: Decision & { undone: boolean; restores: boolean }) => act('Undoing…', async () => {
    await api('bank/undo', { companyGuid: company.guid, id: d.id });
    return d.source === 'undo' && !d.restores ? `Restored "${d.key}" → ${d.ledgerName}.` : `Undone: "${d.key}" → ${d.ledgerName} no longer counts.`;
  });
  const deleteRule = (contains: string) => act('Deleting the rule…', async () => {
    await api<Rule[]>('bank/rules', { companyGuid: company.guid, contains, ledgerGuid: null });
    return `Deleted the rule for "${contains}".`;
  });
  const startFresh = () => act('Forgetting everything…', async () => {
    setFresh(false);
    const r = await api<{ forgotten: number }>('bank/forget', { companyGuid: company.guid, everything: true });
    return `Forgot ${r.forgotten} decision${r.forgotten === 1 ? '' : 's'} for ${company.name}. Your rules were kept.`;
  });

  const shown = (data?.matches ?? []).filter((m) => !find || m.key.includes(find.toUpperCase()) || m.candidates.some((c) => c.ledgerName.toUpperCase().includes(find.toUpperCase())));
  const payees = usePages(shown, { size: 25, reset: `${company.guid}|${find}`, what: 'payees' });
  const ruleList = usePages(data?.rules ?? [], { size: 25, reset: company.guid, what: 'rules' });
  const layoutList = usePages(layouts, { size: 10, what: 'layouts' });
  const sharedPayees = usePages(shared?.payees ?? [], { size: 25, what: 'shared payees' });
  const sharedLayouts = usePages(shared?.layouts ?? [], { size: 10, what: 'shared layouts' });
  const recent = usePages(data?.recent ?? [], { size: 25, reset: company.guid, what: 'recent learning' });
  const poor = data && (['learned', 'rule'] as const).filter((w) => data.trust[w].level === 'poor');
  const empty = data && !data.counts.posted && !data.counts.history && !data.rules.length && !layouts.length && !shared?.payees.length && !shared?.layouts.length && !shared?.removed.length;

  return (
    <div className="knowledge">
      <p className="lede">What the bank import has learned in {company.name} from lines you posted. It only changes suggestions: you still check and approve every line, and anything here can be undone.</p>
      {busy && <p className="alert plain" role="status">{busy}</p>}
      {error && <p className="alert bad" role="alert">{error}</p>}
      {wide && (
        <div className="alert warn" role="alert"><span>{wide.text}</span>
          <span className="inline"><button onClick={() => void always(wide.key, wide.ledgerGuid, true)} disabled={!!busy}>Save anyway</button><button className="quiet" onClick={() => setWide(null)}>Cancel</button></span></div>
      )}
      {note && <p className="alert good" role="status">{note}</p>}

      <section>
        <h2>Head start from Tally</h2>
        <p>Learn from the receipts, payments and contras of a bank ledger in the last year. Tally is only read. These count half as much as lines you post here, and older ones count less.</p>
        <div className="tools">
          <div className="field"><label htmlFor="learn-bank">Bank ledger</label>
            <select id="learn-bank" value={bankGuid} onChange={(e) => setBankGuid(e.target.value)}>
              <option value="">Choose…</option>{banks.map((l) => <option key={l.guid} value={l.guid}>{l.name}</option>)}
            </select></div>
          <button className="primary" disabled={!bankGuid || !!busy || offline} onClick={() => void headStart()}>Learn from the last year</button>
        </div>
      </section>

      {empty && <p className="empty">Nothing learned yet. Post lines from Bank import, or use the head start above.</p>}

      {data && !empty && (
        <>
          <section>
            <h2>How it is doing</h2>
            <p className="hint">{data.counts.posted} line{data.counts.posted === 1 ? '' : 's'} posted from statements, {data.counts.history} past entr{data.counts.history === 1 ? 'y' : 'ies'} read from Tally.</p>
            {poor && poor.length > 0 && poor.map((w) => <p key={w} className="alert warn">{w === 'learned' ? 'Lines learned from your choices' : 'Lines chosen by your rules'} are not ticked for now: you changed {data.trust[w].changed} of the last {data.trust[w].checked} the app was sure of. They are still suggested. Ticking comes back as you keep its suggestions.</p>)}
            {data.trust.learned.level === 'good' && <p className="alert good">You kept the last {data.trust.learned.checked} lines the app was sure of, so lines you chose twice in a row now come ticked.</p>}
            {data.ways.length > 0 && (
              <div className="sheet"><table>
                <thead><tr><th>Suggested by</th><th className="num">Lines posted</th><th className="num">Kept as suggested</th><th className="num">Sure</th><th className="num">Sure, then changed</th></tr></thead>
                <tbody>{data.ways.sort((a, b) => b.lines - a.lines).map((w) => (
                  <tr key={w.how}><td>{WAYS[w.how] ?? w.how}</td><td className="num">{w.lines}</td>
                    <td className="num">{w.how === 'none' ? '' : `${w.kept} (${Math.round((w.kept / w.lines) * 100)}%)`}</td>
                    <td className="num">{w.sure || ''}</td><td className="num">{w.sure ? w.sureChanged : ''}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </section>

          <section>
            <div className="row"><h2>Payees it knows ({data.matches.length})</h2>
              <input type="search" aria-label="Find a payee or ledger" placeholder="Find a payee or ledger" value={find} onChange={(e) => setFind(e.target.value)} /></div>
            {data.broad > 0 && <p className="alert plain">{data.broad} learned line{data.broad === 1 ? '' : 's'} {data.broad === 1 ? 'is' : 'are'} not here: {data.broad === 1 ? 'it was' : 'they were'} learned
              under a business word alone, such as TRADERS, before the app stopped doing that, so {data.broad === 1 ? 'it is' : 'they are'} not used. {data.broad === 1 ? 'It is' : 'They are'} marked in Recent
              learning below. Post the next line for that payee and it is learned under its full name, such as ACME TRADERS.</p>}
            <div className="sheet"><div className="scroll" ref={payees.box}><table>
              <thead><tr><th>Words in the narration</th><th>Ledger</th><th>Next time</th><th className="num">Usual amount</th><th>Last</th><th><span className="sr">Actions</span></th></tr></thead>
              <tbody>{payees.shown.map((m) => {
                const [top, ...rest] = m.candidates;
                const s = stateOf(m.candidates, data.trust);
                return (
                  <tr key={`${m.direction}|${m.key}`}>
                    <td className="payee"><b>{m.key}</b><small>{m.direction === 'in' ? 'Money in' : 'Money out'}</small></td>
                    <td className="ledger">{top.ledgerName}<small>{top.times === 1 ? 'Chosen once' : `Chosen ${top.times} times`}{top.tally ? (top.tally === top.times ? ', in Tally before' : ` (${top.tally} in Tally before)`) : ''}{top.streak > 1 ? `, the last ${top.streak} in a row` : ''}</small>
                      {rest.length > 0 && <small>Also: {rest.map((r) => `${r.ledgerName} (${r.times})`).join(', ')}</small>}</td>
                    <td><span className={s.cls}>{s.label}</span><small>{Math.round(top.sure * 100)}% sure</small></td>
                    <td className="num">{top.amounts.length ? money(median(top.amounts)) : ''}</td>
                    <td className="nowrap">{day(top.last)}</td>
                    <td className="actions"><div>
                      {!data.rules.some((r) => r.contains === m.key) && <button className="link" disabled={!!busy || offline} title={`Every narration containing "${m.key}" goes to ${top.ledgerName}, ticked`} onClick={() => void always(m.key, top.ledgerGuid)}>Make it a rule</button>}
                      <button className="link" disabled={!!busy} onClick={() => void forget(m.key, m.direction)}>Forget</button>
                    </div></td>
                  </tr>
                );
              })}</tbody>
            </table></div>{!shown.length && <p className="empty">No payees here.</p>}{payees.pager}</div>
          </section>

          {data.rules.length > 0 && (
            <section className="rules">
              <h2>Your rules ({data.rules.length})</h2>
              <div className="sheet"><div className="scroll" ref={ruleList.box}><ul>{ruleList.shown.map((r) => <li key={r.contains}><span>Narration contains <b>{r.contains}</b> → {r.ledgerName}{tooBroad(r.contains) && <> <span className="pill bad" title="Words like these are in many businesses' names, so the rule is not used. Delete it, and make one with the name.">Too broad: not used</span></>}</span><button className="quiet" disabled={!!busy} onClick={() => void deleteRule(r.contains)}>Delete</button></li>)}</ul></div>{ruleList.pager}</div>
            </section>
          )}

          {layouts.length > 0 && (
            <section>
              <h2>Statement layouts ({layouts.length})</h2>
              <p className="hint">Kept for you in every company: a bank's download looks the same everywhere. Only the column headings are kept, never a statement.</p>
              <div className="sheet"><div className="scroll" ref={layoutList.box}><table>
                <thead><tr><th>Bank</th><th>Columns</th><th className="num">Statements read</th><th>Last</th><th><span className="sr">Delete</span></th></tr></thead>
                <tbody>{layoutList.shown.map((l) => {
                  const heads = l.fingerprint.split('|');
                  return (
                    <tr key={l.fingerprint}>
                      <td className="payee">{bankName(l.bank) || 'Not known'}<small>{l.source === 'ai' ? 'Columns proposed by the AI, checked by you' : l.source === 'built-in' ? 'Started from a layout the app knows' : 'Columns set by you'}</small></td>
                      <td className="layout"><dl>{(Object.keys(COLUMN_NAMES) as (keyof Columns)[]).filter((k) => l.columns[k] >= 0).map((k) => (
                        <div key={k}><dt>{COLUMN_NAMES[k].replace(/ \(.*\)$/, '')}</dt><dd>{heads[l.columns[k]] || `column ${l.columns[k] + 1}`}</dd></div>))}</dl></td>
                      <td className="num">{l.times}</td>
                      <td className="nowrap">{day(l.lastUsed)}</td>
                      <td><button className="quiet" disabled={!!busy} onClick={() => void deleteLayout(l)}>Delete</button></td>
                    </tr>
                  );
                })}</tbody>
              </table></div>{layoutList.pager}</div>
            </section>
          )}

          {shared && (shared.payees.length > 0 || shared.layouts.length > 0 || shared.removed.length > 0) && (
            <section>
              <h2>Shared on this site</h2>
              <p className="hint">What at least 3 people agree on, worked out from everyone&rsquo;s own choices. It holds no names, amounts or ledgers: only payee words and
                the kind of ledger, or a statement&rsquo;s headings and columns. A shared payee is suggested only when nothing of someone&rsquo;s own placed a line, and
                never ticked. Only you see this list, as the owner; others see shared knowledge only where it is used on their own imports. Remove stops it being suggested to anyone.</p>
              {shared.payees.length > 0 && <div className="sheet"><div className="scroll" ref={sharedPayees.box}><table>
                <thead><tr><th>Payee words</th><th>Kind of ledger</th><th className="num">People</th>{shared.owner && <th><span className="sr">Remove</span></th>}</tr></thead>
                <tbody>{sharedPayees.shown.map((p) => (
                  <tr key={p.id}><td className="payee"><b>{p.key}</b><small>{p.direction === 'in' ? 'Money in' : 'Money out'}</small></td>
                    <td>{KINDS[p.kind] ?? p.kind}</td><td className="num">{p.people}<small>in {p.companies} companies</small></td>
                    {shared.owner && <td><button className="quiet" disabled={!!busy} onClick={() => void changeShared('remove', 'payee', p.id, `"${p.key}"`)}>Remove</button></td>}</tr>
                ))}</tbody>
              </table></div>{sharedPayees.pager}</div>}
              {shared.layouts.length > 0 && <div className="sheet"><div className="scroll" ref={sharedLayouts.box}><table>
                <thead><tr><th>Statement layout</th><th>Columns</th><th className="num">People</th>{shared.owner && <th><span className="sr">Remove</span></th>}</tr></thead>
                <tbody>{sharedLayouts.shown.map((l) => {
                  const heads = l.fingerprint.split('|');
                  return (
                    <tr key={l.id}><td className="payee">{bankName(l.bank) || 'Bank not known'}</td>
                      <td className="layout"><dl>{(Object.keys(COLUMN_NAMES) as (keyof Columns)[]).filter((k) => l.columns[k] >= 0).map((k) => (
                        <div key={k}><dt>{COLUMN_NAMES[k].replace(/ \(.*\)$/, '')}</dt><dd>{heads[l.columns[k]] || `column ${l.columns[k] + 1}`}</dd></div>))}</dl></td>
                      <td className="num">{l.people}</td>
                      {shared.owner && <td><button className="quiet" disabled={!!busy} onClick={() => void changeShared('remove', 'layout', l.id, `The ${bankName(l.bank) || 'shared'} layout`)}>Remove</button></td>}</tr>
                  );
                })}</tbody>
              </table></div>{sharedLayouts.pager}</div>}
              {shared.owner && shared.removed.length > 0 && (
                <p className="hint">Removed by you: {shared.removed.map((r, i) => (
                  <span key={r.what + r.key}>{i > 0 && ' · '}{r.what === 'payee' ? `"${r.key.split('|')[0]}"` : `a layout (${r.key.split('\n')[0].split('|').slice(0, 3).join(', ')}…)`}{' '}
                    <button className="link" disabled={!!busy} onClick={() => void changeShared('restore', r.what, r.key, r.what === 'payee' ? `"${r.key.split('|')[0]}"` : 'The layout')}>Put back</button></span>
                ))}</p>
              )}
            </section>
          )}

          <section>
            <h2>Recent learning</h2>
            {!data.recent.length ? <p className="hint">Nothing learned in {company.name} yet: post statement lines, or learn from past entries above.</p> : <div className="sheet"><div className="scroll" ref={recent.box}><table>
              <thead><tr><th>When</th><th>From</th><th>Words</th><th>Ledger</th><th className="num">Amount</th><th><span className="sr">Undo</span></th></tr></thead>
              <tbody>{recent.shown.map((d) => (
                <tr key={d.id} className={d.undone ? 'undone' : ''}>
                  <td className="nowrap">{day(d.at)}{d.entryDate && d.source === 'posted' && <small>Entry of {showDate(d.entryDate)}</small>}</td>
                  <td>{d.source === 'posted' ? 'Posted here' : d.source === 'history' ? 'Read from Tally' : d.restores ? 'Restored' : 'Forgotten'}
                    {d.source === 'posted' && d.suggestedGuid && d.suggestedGuid !== d.ledgerGuid && <small>Changed from {nameOf(d.suggestedGuid) || 'the suggestion'}</small>}</td>
                  <td>{d.key} <small>{d.direction === 'in' ? 'Money in' : 'Money out'}</small>
                    {d.notUsed === 'too broad' && <span className="pill bad" title="Learned under a business word alone, before the app stopped doing that. Words like these are in many businesses' names, so it is not used, and not among the payees it knows.">Too broad: not used</span>}
                    {d.notUsed === 'no words' && <span className="pill" title="The narration had no payee words, so there was nothing to learn from.">No payee words: not learned</span>}</td>
                  <td>{d.ledgerName}</td>
                  <td className="num">{money(d.paise)}</td>
                  <td>{d.undone ? <span className="pill">Undone</span>
                    : <button className="quiet" disabled={!!busy} onClick={() => void undo(d)}>{d.source === 'undo' && !d.restores ? 'Restore' : 'Undo'}</button>}</td>
                </tr>
              ))}</tbody>
            </table></div>{recent.pager}</div>}
          </section>

          <section>
            <h2>Start fresh</h2>
            <p>Forget everything learned for {company.name}. Your rules are kept, and Tally is not touched. It can be undone line by line in Recent learning.</p>
            <div><button className="danger" disabled={!!busy || !(data.counts.posted + data.counts.history)} onClick={() => setFresh(true)}>Forget everything learned…</button></div>
          </section>
        </>
      )}
      {fresh && data && <ConfirmFresh company={company.name} count={data.counts.posted + data.counts.history} close={() => setFresh(false)} yes={() => void startFresh()} />}
    </div>
  );
}

function ConfirmFresh({ company, count, close, yes }: { company: string; count: number; close: () => void; yes: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!el.current!.open) el.current!.showModal(); }, []);
  return (
    <dialog ref={el} aria-label="Forget everything learned" onClose={close}>
      <h2>Forget everything learned for {company}?</h2>
      <p>{count} decision{count === 1 ? '' : 's'} will stop counting. The next statement starts with no learned suggestions. Your rules are kept.</p>
      <div className="row"><button onClick={() => el.current!.close()}>Back</button><button className="danger" autoFocus onClick={yes}>Forget everything</button></div>
    </dialog>
  );
}
