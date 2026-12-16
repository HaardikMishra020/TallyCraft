// The Playground's own workflows (docs/PLAYGROUND_PLAN.md, phases 2 and 3): the built-in template and the person's saved ones, drawn on a
// canvas, changed in the editor (PlaygroundEditor.tsx), exported and imported as JSON, and run on a statement exactly as Reconcile reads it.
// A run reads Tally only and keeps nothing.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { RunItem } from '../../server/playground/run.ts';
import type { Workflow } from '../../server/playground/shape.ts';
import { api, money, showDate, useData, type AiSetup, type Ledger, type OpenCompany } from './api.ts';
import { BankImport, type StatementForRun } from './BankImport.tsx';
import { aboutOf, draftOf, Editor, WorkflowCanvas, type Opened, type Sel } from './PlaygroundEditor.tsx';
import { describeProposal, HowItDecided } from './Reconcile.tsx';
import { blank, labelOf, type Palette } from './workflowEdit.ts';

export type RunSetup = { company: OpenCompany; ledgers: Ledger[] | null; offline: boolean; ai: AiSetup };
type Listed = { id: number; name: string; created: number; updated: number };
type RunResult = {
  period: { from: string; to: string }; ms: number; items: RunItem[];
  entries: Record<string, { type: string; number: string; date: string; paise: number; direction: 'in' | 'out'; others: string[] }>;
  lines: { row: number; date: string; paise: number; direction: 'in' | 'out' }[];
};

const TEMPLATE = 'The built-in Reconcile';
const GROUPS: Record<RunItem['group'], string> = { matched: 'Matched', suggested: 'Suggested', unsure: 'Unsure', tally: 'In Tally only' };

export function Workflows({ run }: { run: RunSetup | null }) {
  const [version, setVersion] = useState(0);
  const { data, error } = useData<{ workflows: Listed[]; template: Workflow } & Palette>('playground/workflows', String(version));
  const [chosen, setChosen] = useState<number | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [selected, setSelected] = useState<Sel>(null);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const [deleting, setDeleting] = useState(false);
  /** The workflow being run: the one shown, or the editor's as it is now. */
  const [running, setRunning] = useState<Opened | null>(null);
  /** What the editor opened, with a key so that opening it again starts afresh; it stays open (and hidden) while its workflow runs. */
  const [editing, setEditing] = useState<{ key: number; start: Opened; blank?: boolean } | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  // The chosen workflow: the template from the list, or a saved one from the server.
  useEffect(() => {
    setSelected(null); setDeleting(false); setProblem('');
    if (!data) return;
    if (chosen == null) { setOpened({ id: null, name: TEMPLATE, workflow: data.template }); return; }
    let live = true;
    api<{ id: number; name: string; workflow: Workflow | null; problems: string[] }>(`playground/workflow?id=${chosen}`).then((w) => {
      if (!live) return;
      if (!w.workflow) { setOpened(null); setProblem(`This workflow no longer passes the checks: ${w.problems.join(' ')}`); return; }
      setOpened({ id: w.id, name: w.name, workflow: w.workflow });
    }, (e) => live && setProblem((e as Error).message));
    return () => { live = false; };
  }, [chosen, data]);

  const node = selected && 'node' in selected && opened ? opened.workflow.nodes.find((n) => n.id === selected.node) ?? null : null;
  const edit = (start: Opened, isBlank = false) => { setNote(''); setProblem(''); setRunning(null); setEditing({ key: Date.now(), start, blank: isBlank }); };
  const choose = (id: number | null) => { setEditing(null); setRunning(null); setNote(''); setChosen(id); };

  async function remove(id: number) {
    setProblem(''); setNote('');
    try { await api('playground/delete', { id }); setVersion((v) => v + 1); setChosen(null); setNote('Deleted.'); } catch (e) { setProblem((e as Error).message); }
  }
  /** The workflow as a file, made in the browser: its name and its JSON, nothing else. */
  function exportIt(o: Opened) {
    const blob = new Blob([JSON.stringify({ name: o.name, ...o.workflow }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${o.name.replace(/[^\w -]+/g, '').trim() || 'workflow'}.workflow.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  /** An imported file opens in the editor, unsaved: what the checks find is shown there, and it is saved only when it passes. */
  async function importIt(f: File) {
    setProblem(''); setNote('');
    if (f.size > 100_000) { setProblem('This file is too large for a workflow.'); return; }
    let raw: any;
    try { raw = JSON.parse(await f.text()); } catch { setProblem('This file is not a workflow: it is not JSON.'); return; }
    if (raw?.version !== 1 || !Array.isArray(raw?.nodes) || !Array.isArray(raw?.edges) || raw.nodes.length > 60 || raw.edges.length > 200) {
      const { problems } = await api<{ problems: string[] }>('playground/check', { workflow: raw });
      setProblem(`This file cannot be opened as a workflow: ${problems.slice(0, 3).join(' ')}`); return;
    }
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : f.name.replace(/\.workflow\.json$|\.json$/i, '').slice(0, 80);
    // Only the fields a workflow has; the editor and the checks see nothing else from the file.
    const pick = (n: any) => Object.fromEntries(['id', 'type', 'category', 'strategies', 'on', 'x', 'y'].filter((k) => n?.[k] !== undefined).map((k) => [k, n[k]]));
    edit({ id: null, name: name || 'Imported workflow', workflow: { version: 1, nodes: raw.nodes.map(pick), edges: raw.edges.map((e: any) => ({ from: String(e?.from ?? ''), port: String(e?.port ?? ''), to: String(e?.to ?? '') })) } as Workflow });
  }

  if (error) return <p className="alert bad" role="alert">{error}</p>;
  if (!data) return <p className="empty" role="status">Loading your workflows…</p>;
  const unsaved = (id: number | null) => !!draftOf(id == null ? { id, name: '', workflow: blank() } : { id, name: '', workflow: data.template });
  return (
    <div className="pg-yours">
      <p className="hint">Workflows of your own decide how each line or entry left after the exact matches is settled: which categories are tried, with which strategies, in what order. Run one on a statement to see what it would suggest. Tally is only read, and nothing is kept.</p>
      <div className="pg-list" role="group" aria-label="Workflows">
        <button aria-pressed={!editing && chosen == null} onClick={() => choose(null)}>{TEMPLATE}<small>Built in, read only</small></button>
        {data.workflows.map((w) => (
          <button key={w.id} aria-pressed={!editing && chosen === w.id} onClick={() => choose(w.id)}>{w.name}
            <small>{unsaved(w.id) ? 'Unsaved changes' : `Saved ${new Date(w.updated).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`}</small></button>
        ))}
        <button aria-pressed={!!editing?.blank} onClick={() => edit({ id: null, name: '', workflow: blank() }, true)}>New workflow<small>{unsaved(null) ? 'Unsaved' : 'Start to End'}</small></button>
        <button onClick={() => picker.current?.click()}>Import a workflow…<small>A .json file</small></button>
        <input ref={picker} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importIt(f); e.target.value = ''; }} />
      </div>
      {problem && <p className="alert bad" role="alert">{problem}</p>}
      {note && <p className="alert good" role="status">{note}</p>}
      {editing && (
        <div hidden={!!running}>
          <Editor key={editing.key} start={editing.start} palette={data} canRun={!!run && !run.offline}
            onSaved={(id) => { setVersion((v) => v + 1); setChosen(id); }} onClose={() => setEditing(null)} onRun={(o) => setRunning(o)} />
        </div>
      )}
      {!editing && opened && !running && (
        <>
          <div className="pg-actions">
            <button className="primary" disabled={!run || run.offline} title={run ? undefined : 'Open a company in Tally first.'} onClick={() => setRunning(opened)}>Run on a statement</button>
            {opened.id != null
              ? <button onClick={() => edit(opened)}>{unsaved(opened.id) ? 'Edit (unsaved changes)' : 'Edit'}</button>
              : <button onClick={() => edit({ id: null, name: `My ${TEMPLATE.replace(/^The /, '')}`, workflow: opened.workflow })}>Edit a copy</button>}
            {opened.id != null && <button onClick={() => edit({ id: null, name: `Copy of ${opened.name}`.slice(0, 80), workflow: opened.workflow })}>Copy</button>}
            <button onClick={() => exportIt(opened)}>Export</button>
            {opened.id != null && (deleting
              ? <span className="pg-confirm">Delete “{opened.name}”? <button className="danger" onClick={() => void remove(opened.id!)}>Delete</button> <button onClick={() => setDeleting(false)}>Keep it</button></span>
              : <button onClick={() => setDeleting(true)}>Delete</button>)}
          </div>
          <div className="pg-body">
            <WorkflowCanvas key={`${opened.id}:${opened.name}`} w={opened.workflow} palette={data} label={`Workflow: ${opened.name}`} selected={selected} onSelect={setSelected} />
            <aside className="pg-side">
              {node ? (
                <>
                  <p className="pg-kind">{data.nodeTypes[node.type].label}</p>
                  <h2>{labelOf(node, data)}</h2>
                  <p>{aboutOf(node, data)}</p>
                  <p><button className="link" onClick={() => setSelected(null)}>All steps of this workflow</button></p>
                </>
              ) : (
                <>
                  <h2>{opened.name}</h2>
                  <p>{opened.id == null ? 'Every category in its order of precedence, with all its strategies: what Reconcile suggests. Edit a copy to make it your own.' : 'One of your workflows. Edit it to change its steps.'}</p>
                  <h3>Steps</h3>
                  <ul className="pg-steps">
                    {opened.workflow.nodes.filter((n) => n.type !== 'start' && n.type !== 'end').map((n) => <li key={n.id}><button className="link" onClick={() => setSelected({ node: n.id })}>{labelOf(n, data)}</button></li>)}
                  </ul>
                </>
              )}
            </aside>
          </div>
        </>
      )}
      {running && run && (
        <section className="pg-run" aria-label={`Run ${running.name}`}>
          <p className="row"><b>Running “{running.name}”</b> <button onClick={() => setRunning(null)}>{editing ? 'Back to the editor' : 'Back to the workflow'}</button></p>
          <BankImport key={run.company.guid} reconcile company={run.company} ledgers={run.ledgers} offline={run.offline} ai={run.ai} visible onPosted={() => {}}
            run={(s) => <Results key={s.statement.first + s.bank.guid} s={s} company={run.company} ledgers={run.ledgers ?? []} opened={running} palette={data} />} />
        </section>
      )}
    </div>
  );
}

/** One run's results: each line and entry, what the workflow suggests for it, and the nodes it went through. */
function Results({ s, company, ledgers, opened, palette }: { s: StatementForRun; company: OpenCompany; ledgers: Ledger[]; opened: Opened; palette: Palette }) {
  const [result, setResult] = useState<RunResult | null>(null);
  const [error, setError] = useState('');
  // The chooser hands over a new object on every render: the run starts once for each statement and workflow, not on every render.
  const latest = useRef({ s, opened });
  latest.current = { s, opened };
  const stamp = `${company.guid}|${s.bank.guid}|${s.statement.first}|${s.statement.rows.length}|${opened.id ?? 'template'}`;
  useEffect(() => {
    let live = true;
    const { s: now, opened: o } = latest.current;
    const which = o.id != null ? { id: o.id } : { workflow: o.workflow };
    api<RunResult>('playground/run', { companyGuid: company.guid, bankGuid: now.bank.guid, ...now.statement, ...which })
      .then((r) => live && setResult(r), (e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [stamp, company.guid]);

  const narration = useMemo(() => new Map(s.lines.map((l) => [l.row, l.narration])), [s.lines]);
  const nodeLabel = useMemo(() => new Map(opened.workflow.nodes.map((n) => [n.id, labelOf(n, palette)])), [opened, palette]);
  if (error) return <div className="alert bad" role="alert"><p>{error}</p><button onClick={s.back}>Choose another statement</button></div>;
  if (!result) return <p className="empty" role="status">Running “{opened.name}” on {s.lines.length} lines…</p>;

  const entryName = (guid: string) => { const e = result.entries[guid]; return e ? `${e.type} ${e.number}` : 'an entry'; };
  const ledgerName = (guid: string) => ledgers.find((l) => l.guid === guid)?.name ?? 'a ledger';
  const count = (g: RunItem['group']) => result.items.filter((it) => it.group === g).length;
  const sorted = [...result.items].sort((a, b) => (a.row ?? 1e9) - (b.row ?? 1e9) || (result.entries[a.guid!]?.date ?? '').localeCompare(result.entries[b.guid!]?.date ?? ''));
  return (
    <div className="pg-results">
      <div className="summary">
        <p><b>{result.items.length}</b> items · {showDate(result.period.from)} to {showDate(result.period.to)} · {(result.ms / 1000).toFixed(1)} s</p>
        {(['matched', 'suggested', 'unsure', 'tally'] as const).map((g) => <p key={g} className="pill">{GROUPS[g]}: {count(g)}</p>)}
        <button onClick={s.back}>Choose another statement</button>
      </div>
      <p className="hint">What “{opened.name}” would suggest. Nothing was posted or kept; to act on a statement, use Reconcile.</p>
      <div className="scroll">
        <table>
          <thead><tr><th>Line or entry</th><th>Date</th><th className="num">Amount</th><th>Outcome</th><th>Suggestion</th><th>Through</th></tr></thead>
          <tbody>
            {sorted.map((it) => {
              const line = it.row != null ? result.lines.find((l) => l.row === it.row) : null;
              const entry = it.guid && it.row == null ? result.entries[it.guid] : null;
              const amount = line ?? entry;
              return (
                <tr key={it.id}>
                  <td>{line ? <><b>{s.placeOf(line.row)}</b><br /><small>{narration.get(line.row)}</small></> : <><b>{entryName(it.guid!)}</b><br /><small>{entry?.others.join(', ')}</small></>}</td>
                  <td>{amount ? showDate(amount.date) : ''}</td>
                  <td className="num">{amount ? `${amount.direction === 'in' ? '+' : '−'}${money(amount.paise)}` : ''}</td>
                  <td><b>{GROUPS[it.group]}</b>{it.found && it.found.category !== 'none' && <><br /><small>{it.found.label}{it.found.strategy ? ` · ${it.found.strategy}` : ''}</small></>}</td>
                  <td>{it.proposal && <b>{describeProposal(it.proposal, entryName, ledgerName)}</b>}{it.proposal && <br />}<small>{it.reason}</small>{it.found && <HowItDecided trail={it.found.trail} />}</td>
                  <td><small>{it.path.length ? it.path.map((p) => nodeLabel.get(p) ?? p).join(' → ') : 'Exact match'}</small></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
