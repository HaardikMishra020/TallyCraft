// The Playground's canvas page (docs/PLAYGROUND_PLAN.md, the redesign): one workflow on a canvas as tall as the window, laid out as
// Excalidraw is, everything else floating over it (React Flow's `Panel`). Top left: back, the name and whether it is saved, then the settings
// of what is chosen. Top centre: the tools; pick one (or press its number) and click on the canvas to place that step. Top right: the checks,
// Save, Run and full screen. Bottom left: zoom, undo, redo, tidy up. A run opens a dialog for the statement, then shows its results in a
// drawer under the canvas that can be resized or folded away (react-resizable-panels). React Flow does the drawing, dragging, connecting and
// zooming; the browser does full screen. The server checks the workflow as it changes, and only one that passes can be saved or run.
import { Panel } from '@xyflow/react';
import {
  ArrowLeft, CircleCheck, CircleQuestionMark, CircleStop, Copy, Download, Ellipsis, Layers, LayoutGrid, Maximize2, Minimize2, MousePointer2, Play, Redo2,
  Sparkles, Split, TriangleExclamationPoint, Undo2, UserSearch, X, type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Group, Panel as Pane, Separator, usePanelRef } from 'react-resizable-panels';
import type { BranchOn, NodeType, Workflow } from '../../server/playground/shape.ts';
import { api, usable, type AiSetup, type Ledger, type OpenCompany } from './api.ts';
import { BankImport, type StatementForRun } from './BankImport.tsx';
import {
  aboutOf, draftKey, keepDraft, NodeSettings, readDraft, sizeOf, withLayout, WorkflowCanvas, ZoomBar, type Draft, type Opened, type Sel,
} from './PlaygroundEditor.tsx';
import { AskFirst, RunDrawer, runCounts, showFor, useRun, type RunStart, type Show } from './PlaygroundRun.tsx';
import { addNode, connect, disconnect, labelOf, moveTo, namedIn, PORT_WORDS, removeNodes, unplaced, type At, type Palette } from './workflowEdit.ts';

export type RunSetup = { company: OpenCompany; ledgers: Ledger[] | null; offline: boolean; ai: AiSetup };

/**
 * The canvas page's frame: as tall as the window below where it starts (so the canvas fills the page area beside the app's menu), and the
 * browser's own full screen for the whole window, left with Esc or the same button. Where the browser refuses full screen (some embedded
 * browsers do), the canvas covers the window instead, left the same way.
 */
export function useStudioFrame() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(620);
  const [native, setNative] = useState(false);
  const [cover, setCover] = useState(false);
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
    const fit = () => { const el = ref.current; if (el) setHeight(Math.max(460, window.innerHeight - el.getBoundingClientRect().top - window.scrollY - 18)); };
    const onFull = () => setNative(!!ref.current && document.fullscreenElement === ref.current);
    fit();
    window.addEventListener('resize', fit);
    document.addEventListener('fullscreenchange', onFull);
    return () => { window.removeEventListener('resize', fit); document.removeEventListener('fullscreenchange', onFull); if (document.fullscreenElement === ref.current) void document.exitFullscreen(); };
  }, []);
  useEffect(() => {
    if (!cover) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setCover(false); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [cover]);
  const full = native || cover;
  const toggle = () => {
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    if (cover) { setCover(false); return; }
    const el = ref.current;
    if (!el?.requestFullscreen) { setCover(true); return; }
    el.requestFullscreen().catch(() => setCover(true));
    // Some embedded browsers neither grant nor refuse it: cover the window if nothing has happened in a moment.
    setTimeout(() => { if (!document.fullscreenElement) setCover(true); }, 500);
  };
  const style: CSSProperties | undefined = full ? undefined : { height };
  return { ref, style, full, cover, toggle };
}
export function FullButton({ frame }: { frame: ReturnType<typeof useStudioFrame> }) {
  return (
    <button className="pg-icon" onClick={frame.toggle} title={frame.full ? 'Leave full screen (Esc)' : 'Full screen'} aria-label={frame.full ? 'Leave full screen' : 'Full screen'}>
      {frame.full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
    </button>
  );
}

/** What a tool places. Category asks which one first. */
type Tool = { type: Exclude<NodeType, 'start'>; category?: Palette['categories'][number]; on?: BranchOn };
const TOOLS: { key: string; type: Exclude<NodeType, 'start'> | null; icon: LucideIcon }[] = [
  { key: '1', type: null, icon: MousePointer2 }, { key: '2', type: 'party', icon: UserSearch }, { key: '3', type: 'category', icon: Layers },
  { key: '4', type: 'branch', icon: Split }, { key: '5', type: 'ai', icon: Sparkles }, { key: '6', type: 'end', icon: CircleStop },
];
const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input, select, textarea, [contenteditable]');

export function Studio({ start, readOnly = false, palette, run, onBack, onSaved, onCopy }: {
  /** What it opens: a saved workflow, or a new one (id null) from a copy, a file or a blank. */
  start: Opened;
  /** The built-in template: drawn and run, never changed; "Make a copy to change" opens a copy. */
  readOnly?: boolean;
  palette: Palette; run: RunSetup | null;
  onBack: () => void; onSaved: (id: number) => void; onCopy: (o: Opened) => void;
}) {
  const frame = useStudioFrame();
  const [id, setId] = useState(start.id);
  const [base, setBase] = useState<Draft>(() => ({ name: start.name, workflow: withLayout(start.workflow) }));
  const [key, setKey] = useState(() => draftKey(start));
  const kept = useMemo(() => (readOnly ? null : readDraft(draftKey(start))), [start, readOnly]);
  const [name, setName] = useState(kept?.name ?? base.name);
  const [w, setW] = useState<Workflow>(() => (kept ? withLayout(kept.workflow) : base.workflow));
  const [past, setPast] = useState<Workflow[]>([]);
  const [future, setFuture] = useState<Workflow[]>([]);
  const [selected, setSelected] = useState<Sel>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(kept ? { text: 'Your unsaved changes from before were brought back.' } : null);
  const [busy, setBusy] = useState(false);
  const [tool, setTool] = useState<Tool | null>(null);
  const [open, setOpen] = useState<'' | 'categories' | 'checks' | 'menu' | 'help'>('');
  const [discarding, setDiscarding] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [running, setRunning] = useState<(RunStart & { opened: Opened }) | null>(null);

  const dirty = !readOnly && (name.trim() !== base.name || JSON.stringify(w) !== JSON.stringify(base.workflow));
  useEffect(() => { if (!readOnly) keepDraft(key, dirty ? { name, workflow: w } : null); }, [key, dirty, name, w, readOnly]);
  useEffect(() => { if (!toast || toast.bad) return; const t = setTimeout(() => setToast(null), 5000); return () => clearTimeout(t); }, [toast]);

  // The server's checks, a moment after each change: the same ones a save and a run go through.
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api<{ problems: string[] }>('playground/check', { workflow: w }).then((r) => live && setProblems(r.problems), (e) => live && setProblems([(e as Error).message]));
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [w]);
  const marked = useMemo(() => new Set((problems ?? []).flatMap((p) => namedIn(p, w))), [problems, w]);
  const ready = problems !== null && problems.length === 0;

  /** Every change goes through here, so each one can be undone. */
  const commit = (next: Workflow) => {
    if (next === w || readOnly) return;
    setPast((p) => [...p.slice(-99), w]); setFuture([]); setW(next); setToast(null);
  };
  const undo = () => { if (!past.length) return; setFuture((f) => [w, ...f]); setW(past[past.length - 1]); setPast((p) => p.slice(0, -1)); };
  const redo = () => { if (!future.length) return; setPast((p) => [...p, w]); setW(future[0]); setFuture((f) => f.slice(1)); };

  const node = selected && 'node' in selected ? w.nodes.find((n) => n.id === selected.node) ?? null : null;
  const edge = selected && 'edge' in selected ? w.edges.find((e) => e.from === selected.edge.from && e.port === selected.edge.port) ?? null : null;
  const nameOf = (nid: string) => { const n = w.nodes.find((x) => x.id === nid); return n ? labelOf(n, palette) : nid; };
  /** Targets an exit may lead to: any node but Start and itself, named so two of a kind can be told apart. */
  const targets = (from: string) => w.nodes.filter((n) => n.type !== 'start' && n.id !== from)
    .map((n) => ({ id: n.id, text: w.nodes.filter((m) => labelOf(m, palette) === labelOf(n, palette)).length > 1 ? `${labelOf(n, palette)} (${n.id})` : labelOf(n, palette) }));
  const hasAi = w.nodes.some((n) => n.type === 'ai');

  /** The chosen tool's step, centred where the canvas was clicked; then back to choosing, as Excalidraw does. */
  function place(at: At) {
    if (!tool) return;
    const s = sizeOf(tool.type);
    const r = addNode(w, tool.type, { x: at.x - s.width / 2, y: at.y - s.height / 2 }, { category: tool.category, on: tool.on });
    commit(r.w); setSelected({ node: r.id }); setTool(null);
  }
  function pick(type: Exclude<NodeType, 'start'> | null) {
    setOpen(''); setSelected(null);
    if (type === 'category') { setTool(null); setOpen('categories'); return; }
    if (type === 'ai' && hasAi) { setToast({ text: 'A workflow asks the AI in one place only.' }); return; }
    setTool(type ? { type, on: type === 'branch' ? 'kind' : undefined } : null);
  }
  function remove(s: Sel) {
    if (!s || readOnly) return;
    if ('node' in s) commit(removeNodes(w, [s.node])); else commit(disconnect(w, s.edge.from, s.edge.port));
    setSelected(null);
  }

  async function save() {
    if (readOnly || busy || !ready || !name.trim() || (!dirty && id != null)) return;
    setBusy(true); setToast(null);
    try {
      const r = await api<{ id: number }>('playground/save', { id, name: name.trim(), workflow: w });
      keepDraft(key, null);
      setKey(draftKey({ id: r.id, name: '', workflow: w })); setId(r.id); setBase({ name: name.trim(), workflow: w }); setName(name.trim());
      setToast({ text: `Saved as “${name.trim()}”.` });
      onSaved(r.id);
    } catch (e) { setToast({ text: (e as Error).message, bad: true }); } finally { setBusy(false); }
  }
  const discard = () => { keepDraft(key, null); setW(base.workflow); setName(base.name); setPast([]); setFuture([]); setSelected(null); setDiscarding(false); setOpen(''); setToast({ text: 'Changes discarded.' }); };
  /** The workflow as a file, made in the browser: its name and its JSON, nothing else. */
  function exportIt() {
    const o = { name: name.trim() || 'workflow', ...w };
    const blob = new Blob([JSON.stringify(o, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${o.name.replace(/[^\w -]+/g, '').trim() || 'workflow'}.workflow.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setOpen('');
  }
  const canRun = !!run && !run.offline && ready;
  const startRun = () => { if (canRun) { setOpen(''); setTool(null); setDialog(true); } };

  // Keys, as in Excalidraw: 1 to 6 for the tools, Esc to let go, Delete, Ctrl+Z / Ctrl+Y, Ctrl+S to save. Not while typing or in the Run dialog.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    if (dialog || typing(e.target)) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === 's') { e.preventDefault(); void save(); }
      else if (running || readOnly) return;
      else if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
      return;
    }
    if (e.key === 'Escape') { if (tool || open) { setTool(null); setOpen(''); } else setSelected(null); return; }
    if (running || readOnly || e.altKey) return;
    const t = TOOLS.find((x) => x.key === e.key);
    if (t) { e.preventDefault(); pick(t.type); }
  };
  useEffect(() => { const on = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on); }, []);

  const title = (
    <div className="pg-float pg-title">
      <button className="pg-icon" onClick={onBack} title="Back to the workflows" aria-label="Back to the workflows"><ArrowLeft size={18} /></button>
      {readOnly
        ? <h2 className="pg-name">{name}</h2>
        : <input className="pg-name" aria-label="Name of this workflow" value={name} maxLength={80} placeholder="Name this workflow" onChange={(e) => setName(e.target.value)} />}
      {readOnly ? <span className="pg-tag">Built in · read only</span> : dirty || id == null ? <span className="pg-tag warn" title="Your changes stay in this tab until you save or discard them.">Not saved</span> : <span className="pg-tag">Saved</span>}
    </div>
  );

  /** The settings of what is chosen, floating under the title. Nothing chosen, nothing shown, as in Excalidraw. */
  const card = running ? null : node ? (
    <div className="pg-float pg-card">
      <button className="pg-icon pg-card-x" onClick={() => setSelected(null)} title="Close" aria-label="Close these settings"><X size={16} /></button>
      {readOnly ? (
        <>
          <p className="pg-kind">{palette.nodeTypes[node.type].label}</p>
          <h2>{labelOf(node, palette)}</h2>
          <p>{aboutOf(node, palette)}</p>
        </>
      ) : <NodeSettings key={node.id} node={node} w={w} palette={palette} nameOf={nameOf} targets={targets(node.id)}
        onChange={commit} onRemove={() => remove({ node: node.id })} onDone={() => setSelected(null)} />}
    </div>
  ) : edge && !readOnly ? (
    <div className="pg-float pg-card">
      <button className="pg-icon pg-card-x" onClick={() => setSelected(null)} title="Close" aria-label="Close these settings"><X size={16} /></button>
      <p className="pg-kind">Connection</p>
      <h2>{nameOf(edge.from)} → {nameOf(edge.to)}</h2>
      <p>{edge.port === 'next' ? 'Every item goes on this way.' : `When it is “${PORT_WORDS[edge.port]}”.`}</p>
      <div className="field"><label htmlFor="pg-edge-to">Leads to</label>
        <select id="pg-edge-to" value={edge.to} onChange={(e) => commit(connect(w, edge.from, edge.port, e.target.value))}>
          {targets(edge.from).map((t) => <option key={t.id} value={t.id}>{t.text}</option>)}
        </select></div>
      <p><button className="danger" onClick={() => remove({ edge: { from: edge.from, port: edge.port } })}>Remove this connection</button></p>
    </div>
  ) : null;

  const tools = readOnly || running ? null : (
    <div className="pg-tools-wrap">
      <div className="pg-float pg-tools" role="toolbar" aria-label="Tools">
        {TOOLS.map((t) => {
          const label = t.type ? palette.nodeTypes[t.type].label : 'Select';
          const on = t.type ? (tool?.type === t.type || (t.type === 'category' && open === 'categories')) : !tool && open !== 'categories';
          const off = t.type === 'ai' && hasAi;
          return (
            <button key={t.key} className="pg-tool" aria-pressed={on} disabled={off} onClick={() => pick(t.type)}
              title={off ? 'A workflow asks the AI in one place only.' : `${label} (${t.key})`} aria-label={`${label}, key ${t.key}`}>
              <t.icon size={18} /><span className="pg-key" aria-hidden>{t.key}</span>
            </button>
          );
        })}
      </div>
      {open === 'categories' && (
        <div className="pg-float pg-menu-list" role="menu" aria-label="Which category">
          {palette.categories.map((c) => (
            <button key={c.key} role="menuitem" onClick={() => { setOpen(''); setTool({ type: 'category', category: c }); }}>
              <b>{c.label}</b><small>{c.on === 'line' ? 'For a statement line' : 'For an entry in Tally'}</small>
            </button>
          ))}
        </div>
      )}
      {tool && <p className="pg-float pg-hint" role="status">Click on the canvas to place “{tool.category?.label ?? palette.nodeTypes[tool.type].label}”, or press Enter for the middle. Esc to cancel.</p>}
    </div>
  );

  const actions = (
    <div className="pg-float pg-bar-float pg-actions">
      {!readOnly && !running && (
        <div className="pg-pop">
          <button className={`pg-checks-badge ${problems === null ? '' : ready ? 'good' : 'bad'}`} title={ready ? 'Passes the checks' : 'What the checks found'} aria-expanded={open === 'checks'} onClick={() => setOpen(open === 'checks' ? '' : 'checks')}>
            {problems === null ? 'Checking…' : ready ? <><CircleCheck size={16} /><span className="pg-wide"> Passes the checks</span></> : <><TriangleExclamationPoint size={16} /> {problems.length}<span className="pg-wide"> to fix</span></>}
          </button>
          {open === 'checks' && (
            <div className="pg-float pg-popover" role="status">
              {ready ? <p>It passes every check: it can be saved and run.</p> : problems === null ? <p>Checking…</p> : (
                <>
                  <b>{problems.length === 1 ? 'One thing' : `${problems.length} things`} to fix before it can be saved or run:</b>
                  <ul>{problems.slice(0, 8).map((p) => {
                    const named = namedIn(p, w);
                    return <li key={p}>{named.length ? <button className="link" onClick={() => { setSelected({ node: named[0] }); setOpen(''); }}>{p}</button> : p}</li>;
                  })}{problems.length > 8 && <li>And {problems.length - 8} more.</li>}</ul>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {readOnly
        ? <button onClick={() => onCopy({ id: null, name: `My ${name.replace(/^The /, '')}`.slice(0, 80), workflow: w })}><Copy size={16} /> Make a copy to change</button>
        : !running && <button className="primary" disabled={busy || !ready || !name.trim() || (!dirty && id != null)} onClick={() => void save()}
          title={!ready ? 'Fix what the checks found first.' : !name.trim() ? 'Name it first.' : 'Save (Ctrl+S)'}>{id == null ? 'Save' : 'Save changes'}</button>}
      {!running && <button disabled={!canRun} onClick={startRun}
        title={!run || run.offline ? 'Open a company in Tally first.' : !ready ? 'Fix what the checks found first.' : 'Run it on a statement as it is now, saved or not. Tally is only read.'}><Play size={16} /> Run</button>}
      {!readOnly && !running && (
        <div className="pg-pop">
          <button className="pg-icon" aria-expanded={open === 'menu'} onClick={() => { setOpen(open === 'menu' ? '' : 'menu'); setDiscarding(false); }} title="More" aria-label="More"><Ellipsis size={18} /></button>
          {open === 'menu' && (
            <div className="pg-float pg-popover pg-menu-list" role="menu">
              <button role="menuitem" onClick={exportIt}><Download size={16} /> Export as a file</button>
              <button role="menuitem" onClick={() => { setOpen(''); onCopy({ id: null, name: `Copy of ${name.trim() || 'a workflow'}`.slice(0, 80), workflow: w }); }}><Copy size={16} /> Make a copy</button>
              {dirty && (discarding
                ? <span className="pg-confirm">Undo every change since the last save? <button className="danger" onClick={discard}>Discard</button> <button onClick={() => setDiscarding(false)}>Keep</button></span>
                : <button role="menuitem" onClick={() => setDiscarding(true)}>Discard changes…</button>)}
            </div>
          )}
        </div>
      )}
      <FullButton frame={frame} />
    </div>
  );

  const help = open === 'help' && (
    <Panel position="bottom-right" className="pg-float pg-card pg-help-card">
      <button className="pg-icon pg-card-x" onClick={() => setOpen('')} title="Close" aria-label="Close the help"><X size={16} /></button>
      <h2>How to build it</h2>
      <ul className="pg-help">
        <li>Pick a step from the tools at the top, or press its number (1 to 6), then click on the canvas to place it. Enter places it in the middle.</li>
        <li>Drag from a step's exit (the dots along its bottom) to another step to connect them. Drag a connection's end to move it.</li>
        <li>Click a step or a connection to change it in the panel on the left, or to remove it (Delete). Everything there works with the keyboard too.</li>
        <li>Each exit leads to one step. A category that finds an answer must end there; nothing may go round in a circle.</li>
        <li>Ctrl+Z undoes, Ctrl+Y redoes, Ctrl+S saves, Esc lets go. Unsaved changes stay in this tab until you save or discard them.</li>
      </ul>
    </Panel>
  );

  const canvas = (c: { counts?: ReturnType<typeof runCounts>; lit?: string[]; selected: Sel; onSelect: (s: Sel) => void }) => (
    <WorkflowCanvas w={w} palette={palette} label={`${running ? 'Run of' : readOnly ? 'Workflow:' : 'Editing'} ${name || 'a new workflow'}`}
      selected={c.selected} onSelect={c.onSelect} marked={running ? undefined : marked} counts={c.counts} lit={c.lit}
      edit={readOnly || running ? undefined : { onMove: (at) => commit(moveTo(w, at)), onConnect: (f, p, t) => commit(connect(w, f, p, t)), onRemove: remove }}
      placing={tool && !running ? { onPlace: place } : undefined}>
      {/* One bar across the top that wraps: the name, the tools, the actions; on a narrow canvas the tools take a row of their own. */}
      <Panel position="top-left" className="pg-top">
        <div className="pg-top-row">{title}{tools}{actions}</div>
        {card}
      </Panel>
      <ZoomBar>
        {!readOnly && !running && (
          <>
            <span className="pg-zoom-gap" />
            <button className="pg-icon" onClick={undo} disabled={!past.length} title="Undo (Ctrl+Z)" aria-label="Undo"><Undo2 size={16} /></button>
            <button className="pg-icon" onClick={redo} disabled={!future.length} title="Redo (Ctrl+Y)" aria-label="Redo"><Redo2 size={16} /></button>
            <button className="pg-icon" onClick={() => commit(withLayout(unplaced(w)))} title="Tidy up: lay the steps out again, top to bottom" aria-label="Tidy up"><LayoutGrid size={16} /></button>
          </>
        )}
      </ZoomBar>
      {!running && (
        <Panel position="bottom-right" className="pg-float pg-bar-float pg-help-btn">
          <button className="pg-icon" aria-expanded={open === 'help'} onClick={() => setOpen(open === 'help' ? '' : 'help')} title="How to build it" aria-label="How to build it"><CircleQuestionMark size={18} /></button>
        </Panel>
      )}
      {help}
      {toast && <Panel position="bottom-center" className={`pg-float pg-toast${toast.bad ? ' bad' : ''}`} role={toast.bad ? 'alert' : 'status'}>
        {toast.text}<button className="pg-icon" onClick={() => setToast(null)} aria-label="Close"><X size={14} /></button></Panel>}
    </WorkflowCanvas>
  );

  return (
    <div ref={frame.ref} className={`pg-studio${frame.full ? ' full' : ''}${frame.cover ? ' cover' : ''}`} style={frame.style} aria-label={`Workflow ${name || 'a new workflow'}`}>
      {running && run
        ? <RunLayout key={`${running.s.statement.first}|${running.s.bank.guid}|${running.ask}`} start={running} setup={run} palette={palette} canvas={canvas}
          onAgain={() => setDialog(true)} onClose={() => setRunning(null)} />
        : canvas({ selected, onSelect: (s) => { setSelected(s); setOpen(''); } })}
      {dialog && run && <RunDialog setup={run} hasAi={hasAi} onClose={() => setDialog(false)}
        onStart={(s) => { setDialog(false); setSelected(null); setRunning({ ...s, opened: { id: dirty ? null : id, name: name.trim() || 'This workflow', workflow: w } }); }} />}
    </div>
  );
}

/** A run: the canvas with the live counts above, the results drawer below; a click on a step shows the items that went through it. */
function RunLayout({ start, setup, palette, canvas, onAgain, onClose }: {
  start: RunStart & { opened: Opened }; setup: RunSetup; palette: Palette;
  canvas: (c: { counts?: ReturnType<typeof runCounts>; lit?: string[]; selected: Sel; onSelect: (s: Sel) => void }) => ReactNode;
  onAgain: () => void; onClose: () => void;
}) {
  const run = useRun(start, setup.company, start.opened, setup.ai);
  const [show, setShow] = useState<Show>({ kind: 'all' });
  const [picked, setPicked] = useState<string | null>(null);
  const [sel, setSel] = useState<Sel>(null);
  const counts = useMemo(() => runCounts(run), [run.result, run.progress]); // the counts change only with these
  const lit = run.result?.items.find((it) => it.id === picked)?.path;
  const drawer = usePanelRef();
  const [folded, setFolded] = useState(false);
  return (
    <Group orientation="vertical" className="pg-split">
      <Pane id="pg-run-canvas" minSize="20">
        {canvas({ counts, lit, selected: sel, onSelect: (x) => { setSel(x); setPicked(null); setShow(showFor(x, start.opened.workflow)); } })}
      </Pane>
      <Separator className="pg-sep" aria-label="Drag to resize the results" />
      <Pane id="pg-run-results" panelRef={drawer} defaultSize="42" minSize="12" collapsible collapsedSize={50}
        onResize={() => setFolded(!!drawer.current?.isCollapsed())}>
        <RunDrawer start={start} run={run} opened={start.opened} palette={palette} ledgers={setup.ledgers ?? []}
          show={show} onShow={(x) => { setShow(x); setSel(null); }} picked={picked} onPick={setPicked} onAgain={onAgain} onClose={onClose}
          fold={{ folded, toggle: () => (drawer.current?.isCollapsed() ? drawer.current.expand() : drawer.current?.collapse()) }} />
      </Pane>
    </Group>
  );
}

/** ▶ Run: the bank ledger and statement, read as Reconcile reads them (BankImport), then, if the workflow asks the AI, what would be sent. */
function RunDialog({ setup, hasAi, onStart, onClose }: { setup: RunSetup; hasAi: boolean; onStart: (s: RunStart) => void; onClose: () => void }) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!el.current!.open) el.current!.showModal(); }, []);
  const provider = setup.ai.providers.find((p) => p.id === setup.ai.provider && usable(p)) ?? null;
  return (
    <dialog ref={el} className="pg-run-dialog" aria-label="Run on a statement" onClose={onClose}>
      <div className="pg-dialog-head">
        <h2>Run on a statement</h2>
        <button className="pg-icon" onClick={() => el.current!.close()} aria-label="Close"><X size={18} /></button>
      </div>
      <BankImport key={setup.company.guid} reconcile company={setup.company} ledgers={setup.ledgers} offline={setup.offline} ai={setup.ai} visible onPosted={() => {}}
        run={(s) => <Chosen s={s} hasAi={hasAi} provider={provider} onStart={onStart} />} />
    </dialog>
  );
}
function Chosen({ s, hasAi, provider, onStart }: { s: StatementForRun; hasAi: boolean; provider: { name: string; agent?: boolean } | null; onStart: (s: RunStart) => void }) {
  const started = useRef(false);
  useEffect(() => { if (!hasAi && !started.current) { started.current = true; onStart({ s, ask: false }); } });
  if (!hasAi) return <p className="empty" role="status">Starting the run…</p>;
  return <AskFirst provider={provider} lines={s.lines.length} choose={(ask) => onStart({ s, ask })} back={s.back} />;
}
