// A Playground run (docs/PLAYGROUND_PLAN.md, phase 4): the workflow on the canvas fills in live with how many items go through each step
// (PlaygroundStudio.tsx), and the drawer under it shows each line and entry with what the workflow suggests beside what the built-in Reconcile
// does, the differences first to hand.
// The page follows the run as Reconcile's live steps do: a watch token sent with the run, and a small request every half second for the
// counts (GET playground/progress). Nothing is kept: the narrations stay in the browser, the results in this page.
// A workflow with "Ask the AI" (phase 5) does not start until the person has read what would be sent and chosen, in the Run dialog.
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BuiltIn, Difference, Progress, RunItem } from '../../server/playground/run.ts';
import { api, money, showDate, usable, type AiSetup, type Ledger, type OpenCompany } from './api.ts';
import type { StatementForRun } from './BankImport.tsx';
import type { Opened, Sel } from './PlaygroundEditor.tsx';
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

/** What a run is given: the statement read in the Run dialog, and whether the person agreed to ask the AI for it. */
export type RunStart = { s: StatementForRun; ask: boolean };
export type RunState = { result: RunResult | null; progress: Progress | null; error: string; provider: AiSetup['providers'][number] | null };

/** Runs the workflow on the statement, following it live; started again only for another statement, workflow or choice about the AI. */
export function useRun(start: RunStart, company: OpenCompany, opened: Opened, ai: AiSetup): RunState {
  const provider = ai.providers.find((p) => p.id === ai.provider && usable(p)) ?? null;
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<Progress | null>(null);
  // The dialog hands over a new object on every render: the run starts once for each statement and workflow, not on every render.
  const latest = useRef({ start, opened, provider });
  latest.current = { start, opened, provider };
  const { s, ask } = start;
  const stamp = `${company.guid}|${s.bank.guid}|${s.statement.first}|${s.statement.rows.length}|${opened.id ?? JSON.stringify(opened.workflow)}|${ask}`;
  useEffect(() => {
    let live = true, done = false;
    setResult(null); setError(''); setProgress(null);
    const { start: now, opened: o, provider: chosen } = latest.current;
    const watch = newWatch();
    const which = o.id != null ? { id: o.id } : { workflow: o.workflow };
    const follow = async () => {
      while (live && !done) {
        await new Promise((ok) => setTimeout(ok, 500));
        try { const r = await api<{ progress: Progress | null }>(`playground/progress?watch=${watch}`); if (live && !done && r.progress) setProgress(r.progress); } catch { /* the next one tries again */ }
      }
    };
    void follow();
    const asking = now.ask && chosen ? { ask: true, provider: chosen.id } : {};
    api<RunResult>('playground/run', { companyGuid: company.guid, bankGuid: now.s.bank.guid, ...now.s.statement, ...which, watch, ...asking })
      .then((r) => { done = true; if (live) setResult(r); }, (e) => { done = true; if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [stamp, company.guid]);
  return { result, progress, error, provider };
}

/** The canvas's counts for a run: from the results once they are in, from the live progress before. */
export const runCounts = (r: RunState) => (r.result ? countsOf(r.result.items) : r.progress ? { nodes: r.progress.nodes, edges: r.progress.edges } : { nodes: {}, edges: {} });
/** What a click on the canvas shows in the results: the items through a step or along a connection; all of them on the empty canvas. */
export function showFor(sel: Sel, w: Opened['workflow']): Show {
  if (!sel) return { kind: 'all' };
  if ('node' in sel) return { kind: 'node', id: sel.node };
  const e = w.edges.find((x) => x.from === sel.edge.from && x.port === sel.edge.port);
  return e ? { kind: 'edge', from: e.from, to: e.to } : { kind: 'all' };
}
export type { Show };

/**
 * The results drawer under the canvas: how far the run has got, then the comparison with the built-in Reconcile and each line and entry.
 * What is shown follows the canvas: a step or connection clicked there, or All and Differ here; an item's path lights up on the canvas.
 */
export function RunDrawer({ start, run, opened, palette, ledgers, show, onShow, picked, onPick, onAgain, onClose, fold }: {
  start: RunStart; run: RunState; opened: Opened; palette: Palette; ledgers: Ledger[];
  show: Show; onShow: (s: Show) => void; picked: string | null; onPick: (id: string | null) => void; onAgain: () => void; onClose: () => void;
  /** The drawer's fold button, when it can be folded away: whether it is folded, and how to fold or unfold it. */
  fold?: { folded: boolean; toggle: () => void };
}) {
  const { s, ask } = start;
  const { result, progress: p, error, provider } = run;
  const hasAi = opened.workflow.nodes.some((n) => n.type === 'ai');
  const narration = useMemo(() => new Map(s.lines.map((l) => [l.row, l.narration])), [s.lines]);
  const nodeLabel = useMemo(() => new Map(opened.workflow.nodes.map((n) => [n.id, labelOf(n, palette)])), [opened, palette]);
  const of = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);
  const head = (
    <div className="pg-drawer-head">
      <b>{error ? 'The run stopped' : !result ? (p ? PHASES[p.phase] : 'Starting…') : (() => { const d = result.items.filter((it) => it.differs?.length).length; return d ? `${d} of ${result.items.length} differ from the built-in Reconcile` : 'The same as the built-in Reconcile for every item'; })()}</b>
      <span className="pg-drawer-gap" />
      {fold && <button className="pg-icon" onClick={fold.toggle} aria-expanded={!fold.folded} title={fold.folded ? 'Show the results' : 'Fold the results away'}
        aria-label={fold.folded ? 'Show the results' : 'Fold the results away'}>{fold.folded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button>}
      <button onClick={onAgain}>Another statement</button>
      <button onClick={onClose}>Back to editing</button>
    </div>
  );
  if (error) return <div className="pg-drawer">{head}<p className="alert bad" role="alert">{error}</p></div>;
  if (!result) {
    return (
      <div className="pg-drawer" aria-live="polite">
        {head}
        {p && p.phase !== 'reading' ? (
          <div className="pg-meters">
            <label className="pg-meter">Your workflow: {p.done} of {p.total}<progress max={p.total || 1} value={p.done}>{of(p.done, p.total)}%</progress></label>
            <label className="pg-meter">The built-in Reconcile: {p.builtInDone} of {p.total}<progress max={p.total || 1} value={p.builtInDone}>{of(p.builtInDone, p.total)}%</progress></label>
            {ask && <p className="pg-meter">Lines asked of {provider?.name ?? 'the AI'}: {p.asked}{p.aiStopped && <small> · stopped: {p.aiStopped}</small>}</p>}
            <p className="hint">{p.exact} matched exactly first, as Reconcile does; the rest go through the workflow one by one. The numbers on the steps count them.{ask && ' Each line asked of the AI can take up to a minute.'}</p>
          </div>
        ) : <p className="empty" role="status">Reading the statement and Tally…</p>}
      </div>
    );
  }

  const differing = result.items.filter((it) => it.differs?.length);
  const entryName = (guid: string) => { const e = result.entries[guid]; return e ? `${e.type} ${e.number}` : 'an entry'; };
  const ledgerName = (guid: string) => ledgers.find((l) => l.guid === guid)?.name ?? 'a ledger';
  const shown = result.items.filter((it) => show.kind === 'all' ? true : show.kind === 'differ' ? !!it.differs?.length
    : show.kind === 'node' ? it.path.includes(show.id) : it.path.some((id, i) => i > 0 && it.path[i - 1] === show.from && id === show.to))
    .sort((a, b) => (a.row ?? 1e9) - (b.row ?? 1e9) || (result.entries[a.guid!]?.date ?? '').localeCompare(result.entries[b.guid!]?.date ?? ''));
  return (
    <div className="pg-drawer pg-results">
      {head}
      <div className="pg-drawer-bar">
        <div className="segments" role="group" aria-label="Show">
          <button aria-pressed={show.kind === 'all'} onClick={() => onShow({ kind: 'all' })}>All <small>{result.items.length}</small></button>
          <button aria-pressed={show.kind === 'differ'} disabled={!differing.length} onClick={() => onShow({ kind: 'differ' })}>Differ <small>{differing.length}</small></button>
        </div>
        {(show.kind === 'node' || show.kind === 'edge') && (
          <span className="hint">The {shown.length} {shown.length === 1 ? 'item' : 'items'} that went {show.kind === 'node' ? `through “${nodeLabel.get(show.id)}”` : `from “${nodeLabel.get(show.from)}” to “${nodeLabel.get(show.to)}”`}.
            {' '}<button className="link" onClick={() => onShow({ kind: 'all' })}>Show all</button></span>
        )}
        <span className="pg-drawer-gap" />
        {(['matched', 'suggested', 'unsure', 'tally'] as const).map((g) => <span key={g} className="pill">{GROUPS[g]}: {result.items.filter((it) => it.group === g).length}</span>)}
        <span className="hint">{showDate(result.period.from)} to {showDate(result.period.to)} · {(result.ms / 1000).toFixed(1)} s</span>
      </div>
      {hasAi && <p className="hint">{result.ai
        ? <>Asked {result.ai.model} about {result.ai.asked} {result.ai.asked === 1 ? 'line' : 'lines'}: what it suggested passed the app's check and is low confidence, for you to decide. Nothing it said was kept.{result.ai.stopped && <> It stopped being asked: {result.ai.stopped}</>}</>
        : 'The AI was not asked: lines reaching “Ask the AI” went on through “found nothing”.'}</p>}
      <p className="hint">What “{opened.name}” would suggest, beside the built-in Reconcile. Click a step or a connection on the canvas to see the items that went that way, and an item's path to light it up. Nothing was posted or kept.</p>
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
                      ? <button className="link" aria-pressed={picked === it.id} onClick={() => onPick(picked === it.id ? null : it.id)}
                        title="Light up its path on the canvas">{it.path.map((id) => nodeLabel.get(id) ?? id).join(' → ')}</button>
                      : <small>Exact match</small>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** What "Ask the AI" would send, said before anything is sent, as Reconcile's own Ask the AI says it (Reconcile.tsx AskBox). */
export function AskFirst({ provider, lines, choose, back }: { provider: { name: string; agent?: boolean } | null; lines: number; choose: (ask: boolean) => void; back: () => void }) {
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
