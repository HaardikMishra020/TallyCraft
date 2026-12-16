// The Playground's editor (docs/PLAYGROUND_PLAN.md, phase 3): a person's workflow on a canvas they can change. Steps come from the palette
// (the app's own steps only), each exit is a handle to drag a connection from, and the settings panel does everything the mouse can (choose,
// connect, remove) for those using a keyboard. The server checks the workflow as it changes, and only one that passes can be saved or run.
// Unsaved changes are kept in this browser tab (sessionStorage), never on the server, until they are saved or discarded.
import dagre from '@dagrejs/dagre';
import {
  Background, Controls, Handle, MarkerType, NodeChangeset, Position, ReactFlow, useConnection, useReactFlow,
  type Connection, type Edge, type Node, type NodeProps,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { portsOf, type BranchOn, type NodeType, type Workflow, type WorkflowNode } from '../../server/playground/shape.ts';
import { api } from './api.ts';
import {
  addNode, BRANCH_WORDS, connect, disconnect, labelOf, moveTo, namedIn, placed, PORT_WORDS, removeNodes, setBranch, setCategory, setStrategies,
  unplaced, type At, type Palette,
} from './workflowEdit.ts';

export type Sel = { node: string } | { edge: { from: string; port: string } } | null;
export type Opened = { id: number | null; name: string; workflow: Workflow };

const SIZE = { small: { width: 110, height: 40 }, step: { width: 220, height: 78 } };
const sizeOf = (t: NodeType) => (t === 'start' || t === 'end' ? SIZE.small : SIZE.step);
const FIT = { padding: 24 };
const KIND: Record<NodeType, string> = { start: '', end: '', party: 'Step', category: 'Category', branch: 'Branch', ai: 'AI agent' };

/** Positions for the nodes that have none, laid out top to bottom in the order the item goes through them. */
export function layoutOf(w: Workflow): Record<string, At> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: 40, ranksep: 60, marginx: 16, marginy: 16 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of w.nodes) g.setNode(n.id, { ...sizeOf(n.type) });
  for (const e of w.edges) g.setEdge(e.from, e.to);
  dagre.layout(g);
  return Object.fromEntries(w.nodes.map((n) => { const at = g.node(n.id), s = sizeOf(n.type); return [n.id, { x: at.x - s.width / 2, y: at.y - s.height / 2 }]; }));
}
/** The workflow with every node placed: where it was put, or where the layout puts it. */
export const withLayout = (w: Workflow): Workflow => (placed(w) ? w : moveTo(w, Object.fromEntries(Object.entries(layoutOf(w)).filter(([id]) => {
  const n = w.nodes.find((x) => x.id === id)!;
  return !(Number.isFinite(n.x) && Number.isFinite(n.y));
}))));

/** What a node does, in a sentence or two, for the settings panel and the read-only view. */
export function aboutOf(n: WorkflowNode, p: Palette): string {
  const c = n.type === 'category' ? p.categories.find((x) => x.key === n.category) : null;
  if (!c) return p.nodeTypes[n.type]?.about ?? '';
  const tried = c.strategies.filter((s) => n.strategies?.includes(s.key)).map((s) => s.label);
  return `${c.on === 'line' ? 'For a statement line' : 'For an entry in Tally the statement does not show'}. Tries, in order: ${tried.join(', ') || 'nothing chosen yet'}.`;
}

type Data = { node: WorkflowNode; label: string; kind: string; ports: string[]; on: boolean; bad: boolean; edit: boolean; count?: number; lit?: boolean; dim?: boolean };

/** One step: its name, its kind, and a handle for each exit with the exit's words above it. */
function Step({ data }: NodeProps<Node<Data>>) {
  const { node, ports } = data;
  const small = node.type === 'start' || node.type === 'end';
  // While a connection is dragged, the whole step takes it: React Flow alone takes it only when dropped right on the small handle at the top.
  const dragging = useConnection((c) => c.inProgress && c.fromNode.id !== node.id);
  return (
    <div className={`pg-node ${node.type === 'category' ? 'category' : node.type === 'ai' ? 'step ai' : small ? node.type : 'step'}${data.edit ? ' edit' : ''}${data.on ? ' on' : ''}${data.bad ? ' bad' : ''}${data.lit ? ' lit' : ''}${data.dim ? ' dim' : ''}`}>
      {node.type !== 'start' && <Handle type="target" position={Position.Top} isConnectable={data.edit} className={data.edit && dragging ? 'pg-drop' : undefined} />}
      <b>{data.label}</b>
      {data.count != null && <span className="pg-count" aria-label={`${data.count} ${data.count === 1 ? 'item' : 'items'}`}>{data.count}</span>}
      {!small && <small>{data.kind}</small>}
      {ports.length > 1 && <span className="pg-ports" aria-hidden>{ports.map((p) => <span key={p}>{PORT_WORDS[p]}</span>)}</span>}
      {ports.map((p, i) => (
        <Handle key={p} id={p} type="source" position={Position.Bottom} isConnectable={data.edit} style={{ left: `${((i + 1) / (ports.length + 1)) * 100}%` }}
          title={data.edit ? `Drag from here to connect "${PORT_WORDS[p]}"` : undefined} />
      ))}
    </div>
  );
}
const TYPES = { step: Step };

/** Fits the view again when a step is added or removed, so a new one is never off the canvas. Not on the first drawing: `fitView` does that. */
function FitOnChange({ count }: { count: number }) {
  const flow = useReactFlow();
  const first = useRef(count);
  useEffect(() => {
    if (count === first.current) return;
    first.current = -1;
    const t = setTimeout(() => void flow.fitView({ ...FIT, duration: 200 }), 50);
    return () => clearTimeout(t);
  }, [count, flow]);
  return null;
}

/** A workflow on the canvas: read-only, or with the editor's changes passed up. */
export function WorkflowCanvas({ w, palette, label, selected, onSelect, marked, edit, counts, lit }: {
  w: Workflow; palette: Palette; label: string; selected: Sel; onSelect: (s: Sel) => void; marked?: Set<string>;
  /** A run's counts: how many items went through each step (by id) and along each connection (`from>to`). */
  counts?: { nodes: Record<string, number>; edges: Record<string, number> };
  /** One item's path: its steps lit, the rest dimmed. */
  lit?: string[];
  edit?: { onMove: (at: Record<string, At>) => void; onConnect: (from: string, port: string, to: string) => void; onRemove: (s: Sel) => void };
}) {
  const shown = useMemo(() => withLayout(w), [w]);
  const build = useCallback((): Node<Data>[] => shown.nodes.map((n) => ({
    id: n.id, type: 'step', position: { x: n.x!, y: n.y! }, ...sizeOf(n.type), deletable: false, selectable: true, draggable: !!edit,
    data: {
      node: n, label: labelOf(n, palette), kind: KIND[n.type], ports: portsOf(n), edit: !!edit,
      on: !!selected && 'node' in selected && selected.node === n.id, bad: !!marked?.has(n.id),
      count: counts ? counts.nodes[n.id] ?? 0 : undefined, lit: !!lit?.includes(n.id), dim: !!lit && !lit.includes(n.id),
    },
  })), [shown, palette, selected, marked, edit, counts, lit]);
  const [nodes, setNodes] = useState<Node<Data>[]>(build);
  useEffect(() => setNodes(build()), [build]);
  // Only moves are taken from React Flow: choosing and removing are the editor's own, so they go through undo like every other change.
  const onNodesChange = useCallback((c: NodeChangeset<Node<Data>>) => {
    const kept = new NodeChangeset<Node<Data>>(c.toArray().filter((x) => x.type === 'position' || x.type === 'dimensions'));
    setNodes((ns) => kept.applyTo(ns));
  }, []);
  const edges = useMemo(() => shown.edges.map((e): Edge => {
    const on = !!selected && 'edge' in selected && selected.edge.from === e.from && selected.edge.port === e.port;
    // Exits of one step that lead to the same place share one label, on the first of them, instead of labels drawn over each other.
    const same = shown.edges.filter((x) => x.from === e.from && x.to === e.to);
    const words = same[0] !== e || e.port === 'next' ? '' : same.map((x) => PORT_WORDS[x.port]).join(' or ');
    const n = counts && same[0] === e ? counts.edges[`${e.from}>${e.to}`] ?? 0 : null;
    const label = [words, n != null ? String(n) : ''].filter(Boolean).join(' · ') || undefined;
    const litEdge = !!lit && lit.some((id, i) => i > 0 && lit[i - 1] === e.from && id === e.to);
    return {
      id: `${e.from}:${e.port}`, source: e.from, sourceHandle: e.port, target: e.to, label,
      className: `pg-edge${e.port === 'next' ? '' : ' maybe'}${on ? ' on' : ''}${litEdge ? ' lit' : lit ? ' dim' : ''}${n === 0 ? ' unused' : ''}`, selected: on, reconnectable: edit ? 'target' : false,
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 }, labelBgPadding: [6, 3], labelBgBorderRadius: 4,
    };
  }), [shown, selected, edit, counts, lit]);
  const valid = useCallback((c: Connection | Edge) => !!c.target && c.source !== c.target && shown.nodes.find((n) => n.id === c.target)?.type !== 'start', [shown]);

  return (
    <div className={`pg-canvas${edit ? ' editing' : ''}`} aria-label={label}
      onKeyDown={edit ? (e: KeyboardEvent) => {
        if ((e.key === 'Delete' || e.key === 'Backspace') && !(e.target as HTMLElement).closest('input, select, textarea') && selected) { e.preventDefault(); edit.onRemove(selected); }
      } : undefined}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={TYPES} onNodesChange={onNodesChange} fitView fitViewOptions={FIT} minZoom={0.3} maxZoom={1.6}
        nodesDraggable={!!edit} nodesConnectable={!!edit} edgesReconnectable={!!edit} zoomOnDoubleClick={false} deleteKeyCode={null} elementsSelectable
        onNodeClick={(_, n) => onSelect({ node: n.id })} onEdgeClick={(_, e) => onSelect({ edge: { from: e.source, port: e.sourceHandle ?? 'next' } })}
        onPaneClick={() => onSelect(null)} isValidConnection={valid}
        onNodeDragStop={edit ? (_e, _n, moved) => edit.onMove(Object.fromEntries(moved.map((m) => [m.id, m.position]))) : undefined}
        onConnect={edit ? (c) => { if (c.source && c.target) edit.onConnect(c.source, c.sourceHandle ?? 'next', c.target); } : undefined}
        onReconnect={edit ? (old, c) => { if (c.target) edit.onConnect(old.source, old.sourceHandle ?? 'next', c.target); } : undefined}
        proOptions={{ hideAttribution: false }}>
        <Background gap={20} size={1} />
        <Controls showInteractive={false} />
        {edit && <FitOnChange count={w.nodes.length} />}
      </ReactFlow>
    </div>
  );
}

/**
 * Where a workflow's unsaved changes are kept in this tab: a saved one by its number; a new one by what it started from (a blank, a copy, a file),
 * so that opening another new one never replaces them.
 */
function draftKey(o: Opened): string {
  if (o.id != null) return `pg-draft:${o.id}`;
  let h = 5381;
  for (const ch of JSON.stringify([o.name, o.workflow])) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `pg-draft:new:${h.toString(36)}`;
}
type Draft = { name: string; workflow: Workflow };
function readDraft(key: string): Draft | null {
  try { const d = JSON.parse(sessionStorage.getItem(key) ?? 'null'); return d?.workflow?.nodes ? d : null; } catch { return null; }
}
export const draftOf = (o: Opened): Draft | null => readDraft(draftKey(o));
const keepDraft = (key: string, d: Draft | null) => {
  try { if (d) sessionStorage.setItem(key, JSON.stringify(d)); else sessionStorage.removeItem(key); } catch { /* kept in memory only */ }
};

export function Editor({ start, palette, canRun, onSaved, onClose, onRun }: {
  /** What the editor opens: a saved workflow, or a new one (id null) from the template, a copy or a blank. */
  start: Opened; palette: Palette; canRun: boolean;
  onSaved: (id: number) => void; onClose: () => void; onRun: (o: Opened) => void;
}) {
  const [id, setId] = useState(start.id);
  const [base, setBase] = useState<Draft>(() => ({ name: start.name, workflow: withLayout(start.workflow) }));
  const [key, setKey] = useState(() => draftKey(start));
  const kept = useMemo(() => readDraft(draftKey(start)), [start]);
  const [name, setName] = useState(kept?.name ?? base.name);
  const [w, setW] = useState<Workflow>(() => (kept ? withLayout(kept.workflow) : base.workflow));
  const [past, setPast] = useState<Workflow[]>([]);
  const [future, setFuture] = useState<Workflow[]>([]);
  const [selected, setSelected] = useState<Sel>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [note, setNote] = useState(kept ? 'Your unsaved changes from before were brought back.' : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  const dirty = name.trim() !== base.name || JSON.stringify(w) !== JSON.stringify(base.workflow);
  useEffect(() => keepDraft(key, dirty ? { name, workflow: w } : null), [key, dirty, name, w]);

  // The server's checks, a moment after each change: the same ones a save and a run go through.
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api<{ problems: string[] }>('playground/check', { workflow: w }).then((r) => live && setProblems(r.problems), (e) => live && setProblems([(e as Error).message]));
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [w]);
  const marked = useMemo(() => new Set((problems ?? []).flatMap((p) => namedIn(p, w))), [problems, w]);

  /** Every change goes through here, so each one can be undone. */
  const commit = (next: Workflow) => {
    if (next === w) return;
    setPast((p) => [...p.slice(-99), w]); setFuture([]); setW(next); setNote(''); setError('');
  };
  const undo = () => { if (!past.length) return; setFuture((f) => [w, ...f]); setW(past[past.length - 1]); setPast((p) => p.slice(0, -1)); };
  const redo = () => { if (!future.length) return; setPast((p) => [...p, w]); setW(future[0]); setFuture((f) => f.slice(1)); };

  const node = selected && 'node' in selected ? w.nodes.find((n) => n.id === selected.node) ?? null : null;
  const edge = selected && 'edge' in selected ? w.edges.find((e) => e.from === selected.edge.from && e.port === selected.edge.port) ?? null : null;
  const nameOf = (nid: string) => { const n = w.nodes.find((x) => x.id === nid); return n ? labelOf(n, palette) : nid; };
  /** Targets an exit may lead to: any node but Start and itself, named so two of a kind can be told apart. */
  const targets = (from: string) => w.nodes.filter((n) => n.type !== 'start' && n.id !== from)
    .map((n) => ({ id: n.id, text: w.nodes.filter((m) => labelOf(m, palette) === labelOf(n, palette)).length > 1 ? `${labelOf(n, palette)} (${n.id})` : labelOf(n, palette) }));

  /** A new step: under the chosen one (connected from its free exit, or put in between), or else at the bottom. */
  function add(type: Exclude<NodeType, 'start'>, o: { category?: Palette['categories'][number]; on?: BranchOn } = {}) {
    const after = node && node.type !== 'end' ? node : null;
    const lowest = Math.max(...w.nodes.map((n) => n.y ?? 0));
    let at: At = after ? { x: (after.x ?? 0) + (sizeOf(after.type).width - sizeOf(type).width) / 2, y: (after.y ?? 0) + sizeOf(after.type).height + 50 } : { x: w.nodes[0]?.x ?? 0, y: lowest + 120 };
    // Everything below the chosen step moves down a row to make room, so the new one is not drawn on top of another.
    const below = after ? w.nodes.filter((n) => (n.y ?? 0) > (after.y ?? 0) + 30) : [];
    const push = below.length ? Math.max(0, at.y + sizeOf(type).height + 50 - Math.min(...below.map((n) => n.y ?? 0))) : 0;
    const room = push ? moveTo(w, Object.fromEntries(below.map((n) => [n.id, { x: n.x ?? 0, y: (n.y ?? 0) + push }]))) : w;
    while (room.nodes.some((n) => Math.abs((n.x ?? 0) - at.x) < 200 && Math.abs((n.y ?? 0) - at.y) < 70)) at = { x: at.x + 250, y: at.y };
    const r = addNode(room, type, at, { ...o, after: after?.id });
    commit(r.w); setSelected({ node: r.id });
  }
  function remove(s: Sel) {
    if (!s) return;
    if ('node' in s) { commit(removeNodes(w, [s.node])); setSelected(null); }
    else { commit(disconnect(w, s.edge.from, s.edge.port)); setSelected(null); }
  }
  const tidy = () => { commit(withLayout(unplaced(w))); };

  async function save() {
    setBusy(true); setError(''); setNote('');
    try {
      const r = await api<{ id: number }>('playground/save', { id, name: name.trim(), workflow: w });
      keepDraft(key, null);
      setKey(draftKey({ id: r.id, name: '', workflow: w })); setId(r.id); setBase({ name: name.trim(), workflow: w }); setName(name.trim());
      setNote(`Saved as “${name.trim()}”.`);
      onSaved(r.id);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const discard = () => { keepDraft(key, null); setW(base.workflow); setName(base.name); setPast([]); setFuture([]); setSelected(null); setDiscarding(false); setNote('Changes discarded.'); };

  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea') || !(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  };

  const ready = problems !== null && problems.length === 0;
  return (
    <section className="pg-editor" aria-label={`Editing ${name || 'a new workflow'}`} onKeyDown={onKey}>
      <div className="pg-bar">
        <div className="field"><label htmlFor="pg-name">Name</label>
          <input id="pg-name" value={name} maxLength={80} placeholder="Name this workflow" onChange={(e) => setName(e.target.value)} /></div>
        <button className="primary" disabled={busy || !ready || !name.trim() || (!dirty && id != null)} onClick={() => void save()}
          title={!ready ? 'Fix what the checks found first.' : !name.trim() ? 'Name it first.' : undefined}>{id == null ? 'Save' : 'Save changes'}</button>
        <button disabled={!ready || !canRun} onClick={() => onRun({ id: dirty ? null : id, name: name.trim() || 'This workflow', workflow: w })}
          title={!canRun ? 'Open a company in Tally first.' : !ready ? 'Fix what the checks found first.' : 'Run it as it is now, saved or not.'}>Run on a statement</button>
        {dirty && (discarding
          ? <span className="pg-confirm">Undo every change since the last save? <button className="danger" onClick={discard}>Discard changes</button> <button onClick={() => setDiscarding(false)}>Keep them</button></span>
          : <button onClick={() => setDiscarding(true)}>Discard changes</button>)}
        <button onClick={onClose} title={dirty ? 'Your changes stay in this tab until you save or discard them.' : undefined}>Close the editor</button>
      </div>
      <div className="pg-bar pg-palette" role="toolbar" aria-label="Add a step">
        <span className="pg-bar-label">Add{node && node.type !== 'end' ? ` after “${labelOf(node, palette)}”` : ''}:</span>
        <button onClick={() => add('party')}>{palette.nodeTypes.party.label}</button>
        <label className="sr" htmlFor="pg-add-category">Add a category</label>
        <select id="pg-add-category" value="" onChange={(e) => { const c = palette.categories.find((x) => x.key === e.target.value); if (c) add('category', { category: c }); }}>
          <option value="">Category…</option>
          {palette.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
        <button onClick={() => add('branch', { on: 'kind' })}>Branch</button>
        <button onClick={() => add('ai')} disabled={w.nodes.some((n) => n.type === 'ai')} title={w.nodes.some((n) => n.type === 'ai') ? 'A workflow asks the AI in one place only.' : undefined}>{palette.nodeTypes.ai.label}</button>
        <button onClick={() => add('end')}>End</button>
        <span className="pg-bar-gap" />
        <button onClick={undo} disabled={!past.length} title="Ctrl+Z">Undo</button>
        <button onClick={redo} disabled={!future.length} title="Ctrl+Y">Redo</button>
        <button onClick={tidy} title="Lay the steps out again, top to bottom.">Tidy up</button>
      </div>
      {error && <p className="alert bad" role="alert">{error}</p>}
      {note && <p className="alert good" role="status">{note}</p>}
      <div className={`pg-checks ${problems === null ? '' : ready ? 'good' : 'bad'}`} role="status" aria-live="polite">
        {problems === null ? 'Checking…' : ready ? 'Passes every check: it can be saved and run.' : (
          <>
            <b>{problems.length === 1 ? 'One thing' : `${problems.length} things`} to fix before it can be saved or run:</b>
            <ul>{problems.slice(0, 8).map((p) => {
              const named = namedIn(p, w);
              return <li key={p}>{named.length ? <button className="link" onClick={() => setSelected({ node: named[0] })}>{p}</button> : p}</li>;
            })}{problems.length > 8 && <li>And {problems.length - 8} more.</li>}</ul>
          </>
        )}
      </div>
      <div className="pg-body">
        <WorkflowCanvas w={w} palette={palette} label={`Editing: ${name || 'a new workflow'}`} selected={selected} onSelect={setSelected} marked={marked}
          edit={{ onMove: (at) => commit(moveTo(w, at)), onConnect: (f, p, t) => commit(connect(w, f, p, t)), onRemove: remove }} />
        <aside className="pg-side">
          {node ? (
            <NodeSettings key={node.id} node={node} w={w} palette={palette} nameOf={nameOf} targets={targets(node.id)}
              onChange={commit} onRemove={() => remove({ node: node.id })} onDone={() => setSelected(null)} />
          ) : edge ? (
            <>
              <p className="pg-kind">Connection</p>
              <h2>{nameOf(edge.from)} → {nameOf(edge.to)}</h2>
              <p>{edge.port === 'next' ? 'Every item goes on this way.' : `When it is “${PORT_WORDS[edge.port]}”.`}</p>
              <div className="field"><label htmlFor="pg-edge-to">Leads to</label>
                <select id="pg-edge-to" value={edge.to} onChange={(e) => commit(connect(w, edge.from, edge.port, e.target.value))}>
                  {targets(edge.from).map((t) => <option key={t.id} value={t.id}>{t.text}</option>)}
                </select></div>
              <p><button className="danger" onClick={() => remove({ edge: { from: edge.from, port: edge.port } })}>Remove this connection</button></p>
              <p><button className="link" onClick={() => setSelected(null)}>Done</button></p>
            </>
          ) : (
            <>
              <h2>How to build it</h2>
              <ul className="pg-help">
                <li>Add steps from the bar above. With a step chosen, a new one is added after it and connected.</li>
                <li>Drag from a step's exit (the dots along its bottom) to another step to connect them. Drag a connection's end to move it.</li>
                <li>Click a step or a connection to change it here, or to remove it (Delete). Everything here works with the keyboard too.</li>
                <li>Each exit leads to one step. A category that finds an answer must end there; nothing may go round in a circle.</li>
                <li>Ctrl+Z undoes, Ctrl+Y redoes. Your changes stay in this tab until you save or discard them.</li>
              </ul>
            </>
          )}
        </aside>
      </div>
    </section>
  );
}

function NodeSettings({ node, w, palette, nameOf, targets, onChange, onRemove, onDone }: {
  node: WorkflowNode; w: Workflow; palette: Palette; nameOf: (id: string) => string; targets: { id: string; text: string }[];
  onChange: (w: Workflow) => void; onRemove: () => void; onDone: () => void;
}) {
  const c = node.type === 'category' ? palette.categories.find((x) => x.key === node.category) : null;
  return (
    <>
      <p className="pg-kind">{palette.nodeTypes[node.type].label}</p>
      <h2>{labelOf(node, palette)}</h2>
      <p>{aboutOf(node, palette)}</p>
      {c && (
        <>
          <div className="field"><label htmlFor="pg-node-category">Category</label>
            <select id="pg-node-category" value={c.key} onChange={(e) => { const x = palette.categories.find((y) => y.key === e.target.value); if (x) onChange(setCategory(w, node.id, x)); }}>
              {palette.categories.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </select></div>
          <fieldset className="pg-strategies">
            <legend>Strategies to try, most certain first</legend>
            {c.strategies.map((s) => (
              <label key={s.key}>
                <input type="checkbox" checked={!!node.strategies?.includes(s.key)}
                  onChange={(e) => onChange(setStrategies(w, node.id, c, e.target.checked ? [...(node.strategies ?? []), s.key] : (node.strategies ?? []).filter((k) => k !== s.key)))} />
                <span><b>{s.label}</b><small>{s.about}</small></span>
              </label>
            ))}
          </fieldset>
        </>
      )}
      {node.type === 'branch' && (
        <fieldset className="pg-strategies">
          <legend>Looks at</legend>
          {(['kind', 'direction'] as const).map((on) => (
            <label key={on}><input type="radio" name={`pg-on-${node.id}`} checked={node.on === on} onChange={() => onChange(setBranch(w, node.id, on))} /><span>{BRANCH_WORDS[on]}</span></label>
          ))}
        </fieldset>
      )}
      {portsOf(node).length > 0 && <h3>Where it leads</h3>}
      {portsOf(node).map((p) => {
        const to = w.edges.find((e) => e.from === node.id && e.port === p)?.to ?? '';
        return (
          <div className="field" key={p}><label htmlFor={`pg-exit-${p}`}>{p === 'next' ? 'Next' : `When ${PORT_WORDS[p]}`}</label>
            <select id={`pg-exit-${p}`} value={to} onChange={(e) => onChange(e.target.value ? connect(w, node.id, p, e.target.value) : disconnect(w, node.id, p))}>
              <option value="">Not connected</option>
              {targets.map((t) => <option key={t.id} value={t.id}>{t.text}</option>)}
            </select></div>
        );
      })}
      {w.edges.some((e) => e.to === node.id) && <p className="hint">Comes from: {[...new Set(w.edges.filter((e) => e.to === node.id).map((e) => nameOf(e.from)))].join(', ')}.</p>}
      <p className="hint">Called “{node.id}” in the checks.</p>
      {node.type !== 'start' && <p><button className="danger" onClick={onRemove}>Remove this step</button></p>}
      <p><button className="link" onClick={onDone}>Done</button></p>
    </>
  );
}
