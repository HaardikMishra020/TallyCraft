// The Playground's first page (docs/PLAYGROUND_PLAN.md, the redesign): every workflow as a card with a small drawing of it. Built in: the
// built-in Reconcile as a workflow (read only, can be run and copied) and the app's own graphs as LangGraph describes them. Yours: each saved
// workflow, with Open, Copy, Export and Delete in its ⋯ menu; a new one; an imported file. Opening a card goes to the full canvas.
import { Download, Ellipsis, FilePlus2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Diagram } from '../../server/playground/graphs.ts';
import type { Workflow } from '../../server/playground/shape.ts';
import { api, useData } from './api.ts';
import { DiagramCanvas } from './PlaygroundDiagram.tsx';
import { draftOf, WorkflowCanvas, type Opened } from './PlaygroundEditor.tsx';
import { blank, type Palette } from './workflowEdit.ts';

export type Listed = { id: number; name: string; created: number; updated: number };
export const TEMPLATE = 'The built-in Reconcile';
/** The built-in graphs given a card of their own; the others open from them. */
const SHOWN = ['reconcile', 'item', 'party'];

/** A drawing on a card: the canvas itself, too small to use, so it takes no clicks (the card does). */
function WorkflowThumb({ w, palette }: { w: Workflow; palette: Palette }) {
  return <div className="pg-thumb" aria-hidden><WorkflowCanvas w={w} palette={palette} label="" selected={null} onSelect={() => {}} /></div>;
}

export function Gallery({ data, graphs, onOpen, onOpenDiagram, onChanged }: {
  data: { workflows: Listed[]; template: Workflow } & Palette; graphs: Diagram[];
  onOpen: (o: Opened, how?: { readOnly?: boolean }) => void; onOpenDiagram: (id: string) => void; onChanged: () => void;
}) {
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const unsaved = (id: number | null) => !!draftOf(id == null ? { id, name: '', workflow: blank() } : { id, name: '', workflow: data.template });

  async function openSaved(id: number) {
    setProblem('');
    try {
      const w = await api<{ id: number; name: string; workflow: Workflow | null; problems: string[] }>(`playground/workflow?id=${id}`);
      if (!w.workflow) { setProblem(`“${w.name}” no longer passes the checks: ${w.problems.join(' ')}`); return; }
      onOpen({ id: w.id, name: w.name, workflow: w.workflow });
    } catch (e) { setProblem((e as Error).message); }
  }
  async function copy(id: number, name: string) {
    const w = await api<{ workflow: Workflow | null }>(`playground/workflow?id=${id}`);
    if (w.workflow) onOpen({ id: null, name: `Copy of ${name}`.slice(0, 80), workflow: w.workflow });
  }
  async function exportIt(id: number, name: string) {
    const w = await api<{ workflow: Workflow | null }>(`playground/workflow?id=${id}`);
    if (!w.workflow) return;
    const blob = new Blob([JSON.stringify({ name, ...w.workflow }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[^\w -]+/g, '').trim() || 'workflow'}.workflow.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function remove(id: number, name: string) {
    setProblem(''); setNote('');
    try { await api('playground/delete', { id }); setNote(`Deleted “${name}”.`); onChanged(); } catch (e) { setProblem((e as Error).message); }
  }
  /** An imported file opens on the canvas, unsaved: what the checks find is shown there, and it is saved only when it passes. */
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
    // Only the fields a workflow has; the canvas and the checks see nothing else from the file.
    const pick = (n: any) => Object.fromEntries(['id', 'type', 'category', 'strategies', 'on', 'x', 'y'].filter((k) => n?.[k] !== undefined).map((k) => [k, n[k]]));
    onOpen({ id: null, name: name || 'Imported workflow', workflow: { version: 1, nodes: raw.nodes.map(pick), edges: raw.edges.map((e: any) => ({ from: String(e?.from ?? ''), port: String(e?.port ?? ''), to: String(e?.to ?? '') })) } as Workflow });
  }

  const byId = new Map(graphs.map((g) => [g.id, g]));
  return (
    <div className="pg-gallery">
      {problem && <p className="alert bad" role="alert">{problem}</p>}
      {note && <p className="alert good" role="status">{note}</p>}
      <section aria-labelledby="pg-yours">
        <h2 id="pg-yours">Your workflows</h2>
        <p className="hint">Each decides how a line or entry left after the exact matches is settled: which categories are tried, with which strategies, in what order. Run one on a statement to compare it with the built-in Reconcile. Tally is only read, and nothing is kept.</p>
        <div className="pg-cards">
          <button className="pg-card-new" onClick={() => onOpen({ id: null, name: '', workflow: blank() })}>
            <FilePlus2 size={28} /><b>New workflow</b><small>{unsaved(null) ? 'Unsaved changes in this tab' : 'Start to End, then add steps'}</small>
          </button>
          <button className="pg-card-new" onClick={() => picker.current?.click()}>
            <Upload size={28} /><b>Import…</b><small>A .workflow.json file</small>
          </button>
          <input ref={picker} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importIt(f); e.target.value = ''; }} />
          {data.workflows.map((w) => <SavedCard key={w.id} w={w} palette={data} unsaved={unsaved(w.id)} open={() => void openSaved(w.id)}
            copy={() => void copy(w.id, w.name)} exportIt={() => void exportIt(w.id, w.name)} remove={() => void remove(w.id, w.name)} />)}
        </div>
      </section>
      <section aria-labelledby="pg-built">
        <h2 id="pg-built">Built in</h2>
        <p className="hint">What the app runs, read only. Copy the built-in Reconcile to make a workflow of your own from it.</p>
        <div className="pg-cards">
          <div className="pg-card">
            <button className="pg-card-open" onClick={() => onOpen({ id: null, name: TEMPLATE, workflow: data.template }, { readOnly: true })}>
              <WorkflowThumb w={data.template} palette={data} />
              <b>{TEMPLATE}</b><small>Every category in its order of precedence: what Reconcile suggests. Can be run and copied.</small>
            </button>
          </div>
          {SHOWN.map((id) => byId.get(id)).filter((d): d is Diagram => !!d).map((d) => (
            <div className="pg-card" key={d.id}>
              <button className="pg-card-open" onClick={() => onOpenDiagram(d.id)}>
                <div className="pg-thumb" aria-hidden><DiagramCanvas diagram={d} selected={null} onSelect={() => {}} label="" /></div>
                <b>{d.title}</b><small>How the app runs it, as LangGraph draws it.</small>
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function SavedCard({ w, palette, unsaved, open, copy, exportIt, remove }: {
  w: Listed; palette: Palette; unsaved: boolean; open: () => void; copy: () => void; exportIt: () => void; remove: () => void;
}) {
  const { data } = useData<{ workflow: Workflow | null }>(`playground/workflow?id=${w.id}`, String(w.updated));
  const [deleting, setDeleting] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const close = () => { if (menu.current) menu.current.open = false; };
  return (
    <div className="pg-card">
      <button className="pg-card-open" onClick={open}>
        {data?.workflow ? <WorkflowThumb w={data.workflow} palette={palette} /> : <div className="pg-thumb" aria-hidden />}
        <b>{w.name}</b>
        <small>{unsaved ? 'Unsaved changes in this tab' : `Saved ${new Date(w.updated).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`}</small>
      </button>
      <details className="pg-card-menu" ref={menu} onToggle={() => setDeleting(false)}>
        <summary className="pg-icon" title="More" aria-label={`More for ${w.name}`}><Ellipsis size={18} /></summary>
        <div className="pg-float pg-menu-list" role="menu">
          <button role="menuitem" onClick={() => { close(); open(); }}>Open</button>
          <button role="menuitem" onClick={() => { close(); copy(); }}>Make a copy</button>
          <button role="menuitem" onClick={() => { close(); exportIt(); }}><Download size={16} /> Export as a file</button>
          {deleting
            ? <span className="pg-confirm">Delete “{w.name}”? <button className="danger" onClick={() => { close(); remove(); }}>Delete</button> <button onClick={() => setDeleting(false)}>Keep</button></span>
            : <button role="menuitem" className="danger-text" onClick={() => setDeleting(true)}>Delete…</button>}
        </div>
      </details>
    </div>
  );
}
