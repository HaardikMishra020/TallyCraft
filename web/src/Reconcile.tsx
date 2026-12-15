// Bank reconciliation, on a statement the Bank import page has read: the server matches it against Tally's entries of the bank ledger
// (server/reconcile/) and says what it thinks of every line and entry left over, with its reasons. The person decides each one. Only new
// vouchers are posted from here, through the same prepare and approve steps as any entry, one at a time. Nothing else changes in Tally.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Suggested } from '../../server/bank/suggest.ts';
import { entryBody } from '../../server/bank/suggest.ts';
import type { Decided, Item, Proposal } from '../../server/reconcile/graph.ts';
import { brsOf } from '../../server/reconcile/match.ts';
import { api, money, showDate, type DraftView, type Issue, type Ledger, type OpenCompany } from './api.ts';
import { LedgerPicker } from './Picker.tsx';

type Entry = { type: string; number: string; date: string; paise: number; direction: 'in' | 'out'; others: string[]; narration: string; masterId: number; bankDate: string };
type Before = { decision: string; proposal: unknown } | null;
type Started = {
  runId: number; closed: number | null; period: { from: string; to: string }; carried: string[];
  items: (Item & { before: Before })[]; entries: Record<string, Entry>;
  balances: { tallyClosing: number | null; bank: number | null }; lines: { row: number; paise: number; direction: 'in' | 'out' }[];
};
/** What the person has chosen for an item; none yet when absent. */
type Choice = { choice: Decided['choice']; proposal: Proposal | null };
/** A new voucher for a line, or the Bank Date set on the entry a line matched (a change of that one field). */
type Posting = { id: string; row: number; kind: 'post' | 'bankDate'; text: string; body: object | null; draft: DraftView | null; issues: Issue[]; state: 'checking' | 'ready' | 'posting' | 'posted' | 'failed' | 'problem'; message: string };

const GROUPS: [Item['group'], string, string][] = [
  ['suggested', 'Suggested', 'The app found what each of these is likely to be, and why. Accept, choose another, or leave it.'],
  ['unsure', 'Not sure', 'Nothing clear enough to suggest. Choose one of the options, or leave it for later.'],
  ['tally', 'In Tally, not on the statement', 'Entries of the period the bank has not shown yet.'],
  ['matched', 'Matched', 'The same amount, with the same number or date, on both sides, and only one fit each way.'],
];
const CONFIDENCE = { high: 'Likely', medium: 'Check', low: 'Unsure' } as const;
/** What the audit trail's last word on an item means, for "Last time". */
const LAST: Record<string, string> = { accepted: 'you accepted the suggestion', changed: 'you chose another', rejected: 'you said the suggestion was wrong', posted: 'posted to Tally', failed: 'not posted', cleared: 'matched', pending: 'left for later', closed: 'closed' };

export function Reconcile({ company, ledgers, bank, statement, lines, contraGuid, placeOf, offline, onPosted, back }: {
  company: OpenCompany; ledgers: Ledger[]; bank: Ledger; statement: object; lines: Suggested[]; contraGuid: string | null;
  placeOf: (row: number) => string; offline: boolean; onPosted: () => void; back: () => void;
}) {
  const [data, setData] = useState<Started | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState('Matching the statement with Tally…');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'review' | 'posting' | 'done'>('review');
  const [postings, setPostings] = useState<Posting[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [summary, setSummary] = useState<string[]>([]);
  const ids = { companyGuid: company.guid, bankGuid: bank.guid };

  async function start() {
    setBusy('Matching the statement with Tally…'); setError(''); setPhase('review'); setPostings([]); setSummary([]);
    try {
      const d = await api<Started>('reconcile/start', { ...statement, ...ids });
      setData(d);
      // Exact matches start accepted: the person can untick any of them.
      setChoices(Object.fromEntries(d.items.filter((it) => it.group === 'matched').map((it) => [it.id, { choice: 'accept', proposal: it.proposal }])));
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  useEffect(() => { void start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const lineOf = (row: number | null) => lines.find((l) => l.row === row);
  const ledgerName = (guid: string) => ledgers.find((l) => l.guid === guid)?.name ?? 'a ledger not in the company';
  const entryName = (guid: string) => { const e = data?.entries[guid]; return e ? `${e.type} ${e.number || '(no number)'} of ${showDate(e.date)}` : 'an entry'; };
  const describe = (p: Proposal): string => {
    if (p.action === 'clear') return `Same as ${entryName(p.guid)}`;
    if (p.action === 'post') return `New ${p.type.toLowerCase()}: ${ledgerName(p.counterGuid)}${p.bills.length ? `, against ${p.bills.map((b) => `${b.name} ${money(b.paise)}`).join(' and ')}` : p.type === 'Contra' ? '' : ', on account'}`;
    if (p.action === 'correct') return `Correct ${entryName(p.guid)} to ${money(p.paise)}`;
    if (p.action === 'remove') return `Delete ${entryName(p.guid)}: entered twice`;
    return 'Leave it: not yet in the bank';
  };
  const choose = (id: string, c: Choice | null) => setChoices((all) => { const { [id]: _, ...rest } = all; return c ? { ...rest, [id]: c } : rest; });

  // The statement as it stands with what is accepted so far.
  const brs = useMemo(() => {
    if (!data || data.balances.tallyClosing == null) return null;
    const cleared = data.items.flatMap((it) => { const c = choices[it.id]; return c?.choice === 'accept' && c.proposal?.action === 'clear' && it.row != null ? [{ row: it.row, guid: c.proposal.guid }] : []; });
    return brsOf({ lines: data.lines, entries: Object.entries(data.entries).map(([guid, e]) => ({ guid, ...e })), cleared, period: data.period, carried: data.carried, tallyClosing: data.balances.tallyClosing, bankClosing: data.balances.bank });
  }, [data, choices]);

  const accepted = (data?.items ?? []).filter((it) => choices[it.id]?.choice === 'accept' && choices[it.id].proposal);
  const toPost = accepted.filter((it) => choices[it.id].proposal!.action === 'post');
  /** Matched entries whose Bank Date in Tally is not yet the day the bank shows. */
  const toDate = accepted.filter((it) => { const p = choices[it.id].proposal!; return p.action === 'clear' && it.row != null && data!.entries[p.guid]?.bankDate !== lineOf(it.row)?.date; });
  const undecided = (data?.items ?? []).filter((it) => !choices[it.id] && it.group !== 'matched').length;

  /** The review is sent, then each new voucher is checked; nothing is posted until all pass and the person approves them. */
  async function finish() {
    if (!data) return;
    setError(''); setBusy('Saving your review…');
    const decisions: Decided[] = data.items.map((it) => ({ id: it.id, choice: choices[it.id]?.choice ?? 'leave', proposal: choices[it.id]?.choice === 'accept' ? choices[it.id].proposal : null }));
    try { await api('reconcile/review', { ...ids, runId: data.runId, decisions }); } catch (e) { setError((e as Error).message); setBusy(''); return; }
    setPhase('posting');
    const list: Posting[] = [...toPost.map((it): Posting => {
      const p = choices[it.id].proposal as Extract<Proposal, { action: 'post' }>;
      const base = entryBody({ ...lineOf(it.row)!, type: p.type, counterGuid: p.counterGuid }, { companyGuid: company.guid, bankGuid: bank.guid, contraGuid: contraGuid ?? '' });
      const body = p.type === 'Contra' ? base : { ...base, bills: p.bills.map((b) => ({ name: b.name, type: 'Agst Ref', amount: (b.paise / 100).toFixed(2) })) };
      return { id: it.id, row: it.row!, kind: 'post', text: describe(p), body, draft: null, issues: [], state: 'checking', message: '' };
    }), ...toDate.map((it): Posting => {
      const guid = (choices[it.id].proposal as Extract<Proposal, { action: 'clear' }>).guid;
      return { id: it.id, row: it.row!, kind: 'bankDate', text: `Bank Date ${showDate(lineOf(it.row)!.date)} on ${entryName(guid)}`, body: null, draft: null, issues: [], state: 'checking', message: '' };
    })];
    setPostings(list);
    if (!list.length) { setBusy(''); await close([]); return; }
    if (list.some((x) => (x.body as { type: string } | null)?.type === 'Voucher') && !contraGuid) { setError('This company has no contra voucher type that can be used here.'); setBusy(''); return; }
    setBusy('Checking the new vouchers and bank dates…');
    const checked: Posting[] = [];
    for (const x of list) {
      try {
        if (x.kind === 'bankDate') {
          // Opened as the Change page opens it, and changed in that one field: the rest is sent as Tally has it (R21).
          const e = data.entries[(choices[x.id].proposal as Extract<Proposal, { action: 'clear' }>).guid];
          const o = await api<{ target: object; problem: string; opened: { type: string; form: object } | null }>(`companies/${company.guid}/voucher?id=${e.masterId}`);
          if (!o.opened || (o.opened.type !== 'Receipt' && o.opened.type !== 'Payment')) {
            checked.push({ ...x, state: 'problem', message: `Set it in Tally: ${o.problem || 'the app sets bank dates only on receipts and payments so far.'}` });
            continue;
          }
          x.body = { ...o.opened.form, type: o.opened.type, companyGuid: company.guid, target: o.target, bankDate: lineOf(x.row)!.date };
        }
        const { issues, draft } = await api<{ issues: Issue[]; draft: DraftView | null }>('entries/prepare', x.body);
        const errors = issues.filter((i) => i.level === 'error');
        checked.push(!draft || errors.length ? { ...x, issues, state: 'problem', message: errors.map((i) => i.message).join(' ') || 'This could not be checked.' } : { ...x, issues, draft, state: 'ready' });
      } catch (e) { checked.push({ ...x, state: 'problem', message: (e as Error).message }); }
    }
    setPostings(checked); setBusy('');
    if (checked.some((x) => x.state === 'problem')) { setError('Some have a problem, shown below. Nothing was sent to Tally. Send the others, or finish without them.'); return; }
    setConfirm(true);
  }

  async function post() {
    setConfirm(false); setError('');
    const list = postings.filter((x) => x.state === 'ready');
    const done = [...postings];
    const at = (id: string, x: Partial<Posting>) => { const i = done.findIndex((p) => p.id === id); done[i] = { ...done[i], ...x }; setPostings([...done]); };
    for (const x of list) {
      at(x.id, { state: 'posting' });
      let d: DraftView;
      try { d = await api<DraftView>(`entries/${x.draft!.id}/approve`, { fingerprint: x.draft!.fingerprint }); } catch (e) { at(x.id, { state: 'failed', message: `${(e as Error).message} Nothing more was posted.` }); break; }
      if (d.state === 'posted') { at(x.id, { state: 'posted', draft: d, message: `Saved in Tally${d.voucher?.number ? ` as no. ${d.voucher.number}` : ''}.` }); continue; }
      at(x.id, { state: 'failed', draft: d, message: `${d.note || 'Tally did not confirm this.'} The ones after it were not sent.` });
      break;
    }
    onPosted();
    await close(done);
  }

  /** Ends the run with what happened, for the audit trail; and says what is left for the person to do in Tally. */
  async function close(done: Posting[]) {
    if (!data) return;
    setBusy('Closing the reconciliation…');
    const dated = new Map(done.filter((x) => x.kind === 'bankDate').map((x) => [x.id, x]));
    const results = [
      ...done.filter((x) => x.kind === 'post' && (x.state === 'posted' || x.state === 'failed')).map((x) => ({ id: x.id, outcome: x.state, detail: x.message })),
      ...accepted.filter((it) => choices[it.id].proposal!.action === 'clear').map((it) => {
        const x = dated.get(it.id);
        return { id: it.id, outcome: x?.state === 'failed' ? 'failed' : 'cleared', detail: !x ? '' : x.state === 'posted' ? 'Bank Date set in Tally' : x.message };
      }),
      ...accepted.filter((it) => choices[it.id].proposal!.action === 'pending').map((it) => ({ id: it.id, outcome: 'pending', detail: '' })),
    ];
    try { await api('reconcile/close', { ...ids, runId: data.runId, results }); } catch (e) { setError((e as Error).message); }
    const posted = done.filter((x) => x.kind === 'post' && x.state === 'posted').length;
    const notPosted = done.filter((x) => x.kind === 'post' && x.state !== 'posted').length;
    const datesSet = done.filter((x) => x.kind === 'bankDate' && x.state === 'posted').length;
    const datesLeft = done.filter((x) => x.kind === 'bankDate' && x.state !== 'posted').length;
    const todo = accepted.filter((it) => ['correct', 'remove'].includes(choices[it.id].proposal!.action)).map((it) => describe(choices[it.id].proposal!));
    const cleared = results.filter((r) => r.outcome === 'cleared').length;
    setSummary([
      `${cleared} line${cleared === 1 ? '' : 's'} matched with Tally${posted ? `, ${posted} new voucher${posted === 1 ? '' : 's'} posted` : ''}.`,
      ...(notPosted ? [`${notPosted} new voucher${notPosted === 1 ? ' was' : 's were'} not posted: choose the statement again to finish.`] : []),
      ...(datesSet ? [`Bank Date set in Tally on ${datesSet} entr${datesSet === 1 ? 'y' : 'ies'}.`] : []),
      ...(datesLeft ? [`${datesLeft} Bank Date${datesLeft === 1 ? ' was' : 's were'} not set: see why above, or set ${datesLeft === 1 ? 'it' : 'them'} in Tally.`] : []),
      ...todo.map((t) => `To do in Tally (the app does not change these yet): ${t}.`),
    ]);
    setPhase('done'); setBusy('');
  }

  const groupItems = (g: Item['group']) => (data?.items ?? []).filter((it) => it.group === g);
  const amountOf = (it: Item) => {
    const l = lineOf(it.row);
    if (l) return <span className="num">{l.direction === 'in' ? 'In ' : 'Out '}{money(l.paise)}</span>;
    const e = it.guid ? data?.entries[it.guid] : null;
    return e ? <span className="num">{e.direction === 'in' ? 'In ' : 'Out '}{money(e.paise)}</span> : null;
  };

  return (
    <section className="reconcile" aria-labelledby="reconcile-title">
      <div className="summary">
        <h2 id="reconcile-title">Reconcile {bank.name}{data && <> · {showDate(data.period.from)} to {showDate(data.period.to)}</>}</h2>
        <button onClick={back} disabled={!!busy || phase === 'posting'}>Back to the lines</button>
      </div>
      {busy && <p className="alert plain" role="status">{busy}</p>}
      {error && <p className="alert bad" role="alert">{error}</p>}
      {data?.closed && phase === 'review' && <p className="alert plain">You reconciled this statement before. What you decided then is shown by each item. You can review it again.</p>}
      {data && data.carried.length > 0 && <p className="hint">{data.carried.length} entr{data.carried.length === 1 ? 'y' : 'ies'} left pending last time {data.carried.length === 1 ? 'was' : 'were'} looked for again.</p>}

      {brs && (
        <dl className="facts brs" aria-label="Bank reconciliation statement">
          <div><dt>Balance in Tally on {showDate(data!.period.to)}</dt><dd className="num">{money(brs.tally)}{brs.tally < 0 && ' overdrawn'}</dd></div>
          <div><dt>Less: in Tally, not yet in the bank</dt><dd className="num">in {money(brs.pendingIn)} · out {money(brs.pendingOut)}</dd></div>
          <div><dt>Add: in the bank, not yet in Tally</dt><dd className="num">in {money(brs.unpostedIn)} · out {money(brs.unpostedOut)}</dd></div>
          <div><dt>So the bank should show</dt><dd className="num">{money(brs.expected)}</dd></div>
          <div><dt>The statement shows</dt><dd className="num">{brs.bank == null ? 'No balance column' : money(brs.bank)}</dd></div>
          <div><dt>Difference</dt><dd>{brs.difference == null ? '—' : brs.difference === 0 ? <span className="pill good">None: it agrees</span> : <span className="pill bad">{money(brs.difference)} unexplained</span>}</dd></div>
        </dl>
      )}
      {data && data.balances.tallyClosing == null && <p className="alert warn">Tally&rsquo;s balance of {bank.name} could not be read, so the statement cannot be proved here.</p>}

      {data && phase === 'review' && GROUPS.map(([g, title, about]) => {
        const items = groupItems(g);
        if (!items.length) return null;
        const body = (
          <ul className="recon-items">
            {items.map((it) => <ItemRow key={it.id} it={it} choice={choices[it.id] ?? null} set={(c) => choose(it.id, c)} line={lineOf(it.row)} entry={it.guid ? data.entries[it.guid] : undefined}
              placeOf={placeOf} amount={amountOf(it)} describe={describe} ledgers={ledgers} bank={bank} />)}
          </ul>
        );
        return g === 'matched'
          ? <details key={g} className="recon-group"><summary><h3>{title} <small>{items.length}</small></h3><span className="hint">{about} All are accepted: open to check or untick any.</span></summary>{body}</details>
          : <div key={g} className="recon-group"><h3>{title} <small>{items.length}</small></h3><p className="hint">{about}</p>{body}</div>;
      })}

      {data && phase === 'review' && (
        <div className="approve row">
          <span>{accepted.length} accepted{toPost.length ? `, of which ${toPost.length} new voucher${toPost.length === 1 ? '' : 's'} to post` : ''}.{undecided ? ` ${undecided} left for later.` : ''}</span>
          <button className="primary" disabled={!!busy || offline} onClick={() => void finish()}>{toPost.length + toDate.length ? `Finish and check ${[toPost.length && `${toPost.length} new voucher${toPost.length === 1 ? '' : 's'}`, toDate.length && `${toDate.length} bank date${toDate.length === 1 ? '' : 's'}`].filter(Boolean).join(' and ')}` : 'Finish'}</button>
        </div>
      )}

      {phase === 'posting' && postings.length > 0 && (
        <div className="sheet"><table>
          <thead><tr><th>Line</th><th>In Tally</th><th className="num">Amount</th><th>State</th></tr></thead>
          <tbody>{postings.map((x) => { const l = lineOf(x.row)!; return (
            <tr key={x.id} className={x.state === 'problem' || x.state === 'failed' ? 'problem' : x.state === 'posted' ? 'posted' : ''}>
              <td className="nowrap">{showDate(l.date)}<small>{placeOf(x.row)}</small></td><td>{x.text}</td><td className="num">{money(l.paise)}</td>
              <td className="state"><span className={x.state === 'posted' ? 'pill good' : x.state === 'ready' ? 'pill' : x.state === 'problem' || x.state === 'failed' ? 'pill bad' : 'pill'}>
                {{ checking: 'Checking…', ready: 'Checked', posting: 'Sending…', posted: x.kind === 'post' ? 'Posted' : 'Set', failed: 'Not done', problem: 'Problem' }[x.state]}</span><small>{x.message}</small></td>
            </tr>); })}</tbody>
        </table></div>
      )}
      {phase === 'posting' && !busy && postings.some((x) => x.state === 'problem') && (
        <div className="row">
          {postings.some((x) => x.state === 'ready') && <button className="primary" onClick={() => setConfirm(true)}>Send the {postings.filter((x) => x.state === 'ready').length} that passed</button>}
          <button onClick={() => void close(postings)}>Finish without sending</button>
        </div>
      )}

      {phase === 'done' && (
        <div className="alert good" role="status"><ul>{summary.map((s) => <li key={s}>{s}</li>)}</ul>
          <button onClick={() => void start()}>Reconcile again</button></div>
      )}

      {confirm && <Approve company={company.name} bank={bank.name} rows={postings.filter((x) => x.state === 'ready').map((x) => ({ x, line: lineOf(x.row)!, text: x.text }))}
        close={() => setConfirm(false)} approve={() => void post()} />}
    </section>
  );
}

function ItemRow({ it, choice, set, line, entry, placeOf, amount, describe, ledgers, bank }: {
  it: Item & { before: Before }; choice: Choice | null; set: (c: Choice | null) => void; line?: Suggested; entry?: Entry; placeOf: (row: number) => string;
  amount: React.ReactNode; describe: (p: Proposal) => string; ledgers: Ledger[]; bank: Ledger;
}) {
  const options = [...(it.proposal ? [{ proposal: it.proposal, reason: '' }] : []), ...it.alternatives];
  const picked = choice?.choice === 'accept' ? choice.proposal : null;
  const same = (a: Proposal | null, b: Proposal | null) => JSON.stringify(a) === JSON.stringify(b);
  // A line with nothing to offer: the person chooses the other side, as on the lines.
  const own = line && !options.some((o) => o.proposal.action === 'post') && it.group !== 'matched';
  const type = line?.direction === 'in' ? 'Receipt' : 'Payment';
  const counter = ledgers.filter((l) => l.group !== 'Primary' && l.kind === 'other');
  return (
    <li className={`recon-item ${choice?.choice ?? 'open'}`}>
      <div className="what">
        <span className="nowrap">{line ? <>{showDate(line.date)} <small>{placeOf(line.row)}</small></> : entry ? <>{showDate(entry.date)} <small>{entry.type} {entry.number}</small></> : null}</span>
        <span className="narration">{line ? line.narration : entry ? `${entry.others.join(', ')}${entry.narration ? ` · ${entry.narration}` : ''}` : ''}</span>
        {amount}
      </div>
      <p className="recon-why">{it.confidence && <span className={it.confidence === 'high' ? 'pill good' : it.confidence === 'medium' ? 'pill' : 'pill warn'} title="How sure the app is, from the evidence">{CONFIDENCE[it.confidence]}</span>} {it.reason}</p>
      {it.before && <p className="hint">Last time: {LAST[it.before.decision] ?? it.before.decision}.</p>}
      <div className="choices" role="radiogroup" aria-label={`What this is, ${line ? placeOf(line.row) : entry?.number ?? ''}`}>
        {options.map((o, i) => (
          <label key={i}><input type="radio" name={`c-${it.id}`} checked={same(picked, o.proposal)} onChange={() => set({ choice: 'accept', proposal: o.proposal })} />
            <span>{describe(o.proposal)}{o.reason && <small> · {o.reason}</small>}</span></label>
        ))}
        {own && (
          <span className="own"><span>New {type.toLowerCase()}:</span>
            <LedgerPicker field={`recon-${it.id}`} label={`Other side, ${placeOf(line.row)}`} inRow ledgers={counter} value={picked?.action === 'post' ? picked.counterGuid : ''}
              onChange={(g) => set(g ? { choice: 'accept', proposal: { action: 'post', type, counterGuid: g, bills: [] } } : null)} /></span>
        )}
        {it.group !== 'matched' && <label><input type="radio" name={`c-${it.id}`} checked={!choice || choice.choice === 'leave'} onChange={() => set({ choice: 'leave', proposal: null })} /><span>Leave for later</span></label>}
        {it.proposal && it.group !== 'matched' && <label><input type="radio" name={`c-${it.id}`} checked={choice?.choice === 'reject'} onChange={() => set({ choice: 'reject', proposal: null })} /><span>None of these: the suggestion is wrong</span></label>}
        {it.group === 'matched' && <label><input type="checkbox" checked={choice?.choice === 'accept'} onChange={(e) => set(e.target.checked ? { choice: 'accept', proposal: it.proposal } : { choice: 'reject', proposal: null })} /><span>Same payment in {bank.name}</span></label>}
      </div>
    </li>
  );
}

function Approve({ company, bank, rows, close, approve }: {
  company: string; bank: string; rows: { x: Posting; line: Suggested; text: string }[]; close: () => void; approve: () => void;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!el.current!.open) el.current!.showModal(); }, []);
  const warnings = rows.flatMap((r) => r.x.issues.filter((i) => i.level === 'warning').map((i) => i.message));
  return (
    <dialog ref={el} aria-label="Approve these vouchers" onClose={close}>
      <h2>{(() => { const n = rows.filter((r) => r.x.kind === 'post').length, d = rows.length - n; return `${[n && `Post ${n} voucher${n === 1 ? '' : 's'}`, d && `${n ? 'set' : 'Set'} ${d} bank date${d === 1 ? '' : 's'}`].filter(Boolean).join(' and ')} in Tally?`; })()}</h2>
      <dl className="facts"><div><dt>Company</dt><dd>{company}</dd></div><div><dt>Bank ledger</dt><dd>{bank}</dd></div></dl>
      <div className="sheet"><table>
        <thead><tr><th>Date</th><th>Voucher</th><th className="num">Amount</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.x.id}><td className="nowrap">{showDate(r.line.date)}</td><td>{r.text}</td><td className="num">{money(r.line.paise)}</td></tr>)}</tbody>
      </table></div>
      {warnings.length > 0 && <ul className="alert warn">{warnings.slice(0, 8).map((w) => <li key={w}>{w}</li>)}</ul>}
      {rows.some((r) => r.x.kind === 'bankDate') && <p className="hint">A bank date is a change of that voucher in Tally: it is sent with everything else in it as Tally has it now, and read back.</p>}
      <p>They are sent one at a time. If Tally refuses one or does not answer, the rest are not sent.</p>
      <div className="row"><button onClick={() => el.current!.close()}>Back</button><button className="primary" autoFocus onClick={approve}>Approve and send {rows.length}</button></div>
    </dialog>
  );
}
