// A Playground run on the page (docs/PLAYGROUND_PLAN.md, phase 4): the workflow on the canvas filling in live with how many items go through
// each step, then each line and entry with what the workflow suggests beside what the built-in Reconcile does, the differences first to hand.
// The page follows the run as Reconcile's live steps do: a watch token sent with the run, and a small request every half second for the
// counts (GET playground/progress). Nothing is kept: the narrations stay in the browser, the results in this page.
// A workflow with "Ask the AI" (phase 5) does not start until the person has read what would be sent and chosen to ask or not.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BuiltIn, Difference, Progress, RunItem } from '../../server/playground/run.ts';
import { api, money, showDate, usable, type AiSetup, type Ledger, type OpenCompany } from './api.ts';
import type { StatementForRun } from './BankImport.tsx';
import { WorkflowCanvas, type Opened, type Sel } from './PlaygroundEditor.tsx';
import { describeProposal, HowItDecided } from './Reconcile.tsx';
import { newWatch } from './Steps.tsx';
import { labelOf, type Palette } from './workflowEdit.ts';

type RunResult = {
  period: { from: string; to: string }; ms: number; items: RunItem[];
  entries: Record<string, { type: string; number: string; date: string; paise: number; direction: 'in' | 'out'; others: string[] }>;
  lines: { row: number; date: string; paise: number; direction: 'in' | 'out' }[];
  /** When the AI was asked: its model, how many lines, and why it stopped being asked, if it did. */
  ai: { model: string; asked: number; stopped: string } | null;
};
type Show = { kind: 'all' } | { kind: 'differ' } | { kind: 'node'; id: string } | { kind: 'edge'; from: string; to: string };

const GROUPS: Record<RunItem['group'], string> = { matched: 'Matched', suggested: 'Suggested', unsure: 'Unsure', tally: 'In Tally only' };
const DIFFERENCES: Record<Difference, string> = { outcome: 'outcome', category: 'category', suggestion: 'suggestion' };
const PHASES: Record<Progress['phase'], string> = {
  reading: 'Reading the statement and Tally…', workflow: 'Through your workflow', 'built-in': 'The built-in Reconcile, to compare', done: 'Done', failed: 'Stopped',
};

/** How many items went through each step and along each connection, from the results (the same counts the run reported as it went). */
function countsOf(items: RunItem[]) {
  const nodes: Record<string, number> = {}, edges: Record<string, number> = {};
  for (const it of items) it.path.forEach((id, i) => {
    nodes[id] = (nodes[id] ?? 0) + 1;
    if (i) edges[`${it.path[i - 1]}>${id}`] = (edges[`${it.path[i - 1]}>${id}`] ?? 0) + 1;
  });
  return { nodes, edges };
}

export function Results({ s, company, ledgers, opened, palette, ai }: { s: StatementForRun; company: OpenCompany; ledgers: Ledger[]; opened: Opened; palette: Palette; ai: AiSetup }) {
  const hasAi = opened.workflow.nodes.some((n) => n.type === 'ai');
  const provider = ai.providers.find((p) => p.id === ai.provider && usable(p)) ?? null;
  // With "Ask the AI": null until the person chooses; otherwise the run starts at once, without the AI.
  const [ask, setAsk] = useState<boolean | null>(hasAi ? null : false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [show, setShow] = useState<Show>({ kind: 'all' });
  const [picked, setPicked] = useState<string | null>(null);
  const [selected, setSelected] = useState<Sel>(null);
  // The chooser hands over a new object on every render: the run starts once for each statement and workflow, not on every render.
  const latest = useRef({ s, opened });
  latest.current = { s, opened };
  const stamp = `${company.guid}|${s.bank.guid}|${s.statement.first}|${s.statement.rows.length}|${opened.id ?? JSON.stringify(opened.workflow)}|${ask}`;
  useEffect(() => {
    if (ask === null) return;
    let live = true, done = false;
    const { s: now, opened: o } = latest.current;
    const watch = newWatch();
    const which = o.id != null ? { id: o.id } : { workflow: o.workflow };
    const follow = async () => {
      while (live && !done) {
        await new Promise((ok) => setTimeout(ok, 500));
        try { const r = await api<{ progress: Progress | null }>(`playground/progress?watch=${watch}`); if (live && !done && r.progress) setProgress(r.progress); } catch { /* the next one tries again */ }
      }
    };
    void follow();
    const asking = ask && provider ? { ask: true, provider: provider.id } : {};
    api<RunResult>('playground/run', { companyGuid: company.guid, bankGuid: now.bank.guid, ...now.statement, ...which, watch, ...asking })
      .then((r) => { done = true; if (live) setResult(r); }, (e) => { done = true; if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [stamp, company.guid]);

  const narration = useMemo(() => new Map(s.lines.map((l) => [l.row, l.narration])), [s.lines]);
  const nodeLabel = useMemo(() => new Map(opened.workflow.nodes.map((n) => [n.id, labelOf(n, palette)])), [opened, palette]);
  const counts = useMemo(() => (result ? countsOf(result.items) : progress ? { nodes: progress.nodes, edges: progress.edges } : { nodes: {}, edges: {} }), [result, progress]);
  const pickedPath = result?.items.find((it) => it.id === picked)?.path;

  if (error) return <div className="alert bad" role="alert"><p>{error}</p><button onClick={s.back}>Choose another statement</button></div>;
  if (ask === null) return <AskFirst provider={provider} lines={s.lines.length} choose={setAsk} back={s.back} />;

  const differing = result?.items.filter((it) => it.differs?.length) ?? [];
  const entryName = (guid: string) => { const e = result?.entries[guid]; return e ? `${e.type} ${e.number}` : 'an entry'; };
  const ledgerName = (guid: string) => ledgers.find((l) => l.guid === guid)?.name ?? 'a ledger';
  const shown = (result?.items ?? []).filter((it) => show.kind === 'all' ? true : show.kind === 'differ' ? !!it.differs?.length
    : show.kind === 'node' ? it.path.includes(show.id) : it.path.some((id, i) => i > 0 && it.path[i - 1] === show.from && id === show.to))
    .sort((a, b) => (a.row ?? 1e9) - (b.row ?? 1e9) || (result!.entries[a.guid!]?.date ?? '').localeCompare(result!.entries[b.guid!]?.date ?? ''));
  /** A click on a step or a connection shows the items that went that way; on the empty canvas, all of them again. */
  const choose = (sel: Sel) => {
    setSelected(sel); setPicked(null);
    if (!sel) setShow({ kind: 'all' });
    else if ('node' in sel) setShow({ kind: 'node', id: sel.node });
    else { const e = opened.workflow.edges.find((x) => x.from === sel.edge.from && x.port === sel.edge.port); if (e) setShow({ kind: 'edge', from: e.from, to: e.to }); }
  };
  const p = progress;
  const of = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);

  return (
    <div className="pg-results">
      <div className="pg-body">
        <WorkflowCanvas w={opened.workflow} palette={palette} label={`Run of ${opened.name}`} selected={selected} onSelect={choose} counts={counts} lit={pickedPath} />
        <aside className="pg-side" aria-live="polite">
          {!result ? (
            <>
              <p className="pg-kind">Running</p>
              <h2>{p ? PHASES[p.phase] : 'Starting…'}</h2>
              {p && p.phase !== 'reading' && (
                <>
                  <label className="pg-meter">Your workflow: {p.done} of {p.total}<progress max={p.total || 1} value={p.done}>{of(p.done, p.total)}%</progress></label>
                  <label className="pg-meter">The built-in Reconcile: {p.builtInDone} of {p.total}<progress max={p.total || 1} value={p.builtInDone}>{of(p.builtInDone, p.total)}%</progress></label>
                  {ask && <p className="pg-meter">Lines asked of {provider?.name ?? 'the AI'}: {p.asked}{p.aiStopped && <small> · stopped: {p.aiStopped}</small>}</p>}
                  <p className="hint">{p.exact} matched exactly first, as Reconcile does; the rest go through the workflow one by one. The numbers on the steps count them.{ask && ' Each line asked of the AI can take up to a minute.'}</p>
                </>
              )}
            </>
          ) : (
            <>
              <p className="pg-kind">Compared with the built-in Reconcile</p>
              <h2>{differing.length ? `${differing.length} of ${result.items.length} differ` : 'The same for every item'}</h2>
              <p>{differing.length
                ? `For these, “${opened.name}” gives a different ${[...new Set(differing.flatMap((it) => it.differs!))].map((d) => DIFFERENCES[d]).join(', ')} from the built-in Reconcile.`
                : `“${opened.name}” suggests exactly what the built-in Reconcile does for this statement.`}</p>
              {hasAi && <p className="hint">{result.ai
                ? <>Asked {result.ai.model} about {result.ai.asked} {result.ai.asked === 1 ? 'line' : 'lines'}: what it suggested passed the app's check and is low confidence, for you to decide. Nothing it said was kept.{result.ai.stopped && <> It stopped being asked: {result.ai.stopped}</>}</>
                : 'The AI was not asked: lines reaching “Ask the AI” went on through “found nothing”.'}</p>}
              <div className="segments" role="group" aria-label="Show">
                <button aria-pressed={show.kind === 'all'} onClick={() => choose(null)}>All <small>{result.items.length}</small></button>
                <button aria-pressed={show.kind === 'differ'} disabled={!differing.length} onClick={() => { setSelected(null); setShow({ kind: 'differ' }); }}>Differ <small>{differing.length}</small></button>
              </div>
              {(show.kind === 'node' || show.kind === 'edge') && (
                <p className="hint">Showing the {shown.length} {shown.length === 1 ? 'item' : 'items'} that went {show.kind === 'node' ? `through “${nodeLabel.get(show.id)}”` : `from “${nodeLabel.get(show.from)}” to “${nodeLabel.get(show.to)}”`}.
                  {' '}<button className="link" onClick={() => choose(null)}>Show all</button></p>
              )}
              <p className="hint">Click a step or a connection to see the items that went that way, and an item's path to light it up. {(result.ms / 1000).toFixed(1)} s.</p>
            </>
          )}
        </aside>
      </div>
      {result && (
        <>
          <div className="summary">
            <p><b>{result.items.length}</b> items · {showDate(result.period.from)} to {showDate(result.period.to)}</p>
            {(['matched', 'suggested', 'unsure', 'tally'] as const).map((g) => <p key={g} className="pill">{GROUPS[g]}: {result.items.filter((it) => it.group === g).length}</p>)}
            <button onClick={s.back}>Choose another statement</button>
          </div>
          <p className="hint">What “{opened.name}” would suggest, beside the built-in Reconcile. Nothing was posted or kept; to act on a statement, use Reconcile.</p>
          <div className="scroll">
            <table>
              <thead><tr><th>Line or entry</th><th>Date</th><th className="num">Amount</th><th>This workflow</th><th>Built-in Reconcile</th><th>Through</th></tr></thead>
              <tbody>
                {shown.map((it) => {
                  const line = it.row != null ? result.lines.find((l) => l.row === it.row) : null;
                  const entry = it.guid && it.row == null ? result.entries[it.guid] : null;
                  const amount = line ?? entry;
                  return (
                    <tr key={it.id} className={`${it.differs?.length ? 'differs' : ''}${picked === it.id ? ' picked' : ''}`}>
                      <td>{line ? <><b>{s.placeOf(line.row)}</b><br /><small>{narration.get(line.row)}</small></> : <><b>{entryName(it.guid!)}</b><br /><small>{entry?.others.join(', ')}</small></>}</td>
                      <td>{amount ? showDate(amount.date) : ''}</td>
                      <td className="num">{amount ? `${amount.direction === 'in' ? '+' : '−'}${money(amount.paise)}` : ''}</td>
                      <td>
                        <b>{GROUPS[it.group]}</b>{it.found && it.found.category !== 'none' && <small> · {it.found.label}{it.found.strategy ? ` · ${it.found.strategy}` : ''}</small>}
                        {it.proposal && <><br /><span>{describeProposal(it.proposal, entryName, ledgerName)}</span></>}
                        <br /><small>{it.reason}</small>
                        {it.found && <HowItDecided trail={it.found.trail} />}
                      </td>
                      <td>{it.differs?.length ? <TheirView b={it.builtIn ?? null} differs={it.differs} entryName={entryName} ledgerName={ledgerName} /> : <span className="pg-same">Same</span>}</td>
                      <td>
                        {it.path.length
                          ? <button className="link" aria-pressed={picked === it.id} onClick={() => setPicked(picked === it.id ? null : it.id)}
                            title="Light up its path on the canvas">{it.path.map((id) => nodeLabel.get(id) ?? id).join(' → ')}</button>
                          : <small>Exact match</small>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

/** What "Ask the AI" would send, said before anything is sent, as Reconcile's own Ask the AI says it (Reconcile.tsx AskBox). */
function AskFirst({ provider, lines, choose, back }: { provider: { name: string; agent?: boolean } | null; lines: number; choose: (ask: boolean) => void; back: () => void }) {
  const can = !!provider?.agent;
  return (
    <div className="alert plain pg-ask">
      <h2>This workflow asks the AI</h2>
      {can
        ? <p>{provider!.name} can look into each statement line that reaches “Ask the AI”, one at a time, at most 20 of the {lines} lines. For each line it is sent the date, the amount
          and the narration with long numbers hidden; and, when it asks, what the app finds in your books: ledger names, open bills with their amounts, entries in Tally near
          that amount and date, and the ledgers you chose before for similar payee words. The app checks every suggestion, and you decide. Nothing it says is kept, and
          nothing is changed in Tally.</p>
        : <p>{provider ? `The AI agent works with Claude or Groq, which can use tools. ${provider.name} cannot yet: choose one of them in Settings to ask it.` : 'An AI can be asked once you choose Claude or Groq and add your key in Settings.'}
          {' '}You can still run the workflow without it: lines reaching “Ask the AI” go on through “found nothing”.</p>}
      <p className="row">
        {can && <button className="primary" onClick={() => choose(true)}>Run and ask {provider!.name}</button>}
        <button onClick={() => choose(false)}>Run without asking the AI</button>
        <button onClick={back}>Choose another statement</button>
      </p>
    </div>
  );
}

function TheirView({ b, differs, entryName, ledgerName }: { b: BuiltIn | null; differs: Difference[]; entryName: (g: string) => string; ledgerName: (g: string) => string }) {
  if (!b) return <span className="pg-diff">Not an item there</span>;
  return (
    <div className="pg-theirs">
      <span className="pg-diff">Differs: {differs.map((d) => DIFFERENCES[d]).join(', ')}</span>
      <b>{GROUPS[b.group]}</b>{b.found && <small> · {b.found.label}{b.found.strategy ? ` · ${b.found.strategy}` : ''}</small>}
      {b.proposal && <><br /><span>{describeProposal(b.proposal, entryName, ledgerName)}</span></>}
      <br /><small>{b.reason}</small>
    </div>
  );
}
