// The Playground's canvas pieces (docs/PLAYGROUND_PLAN.md, phase 3 and the redesign): a workflow drawn by React Flow, each step with a handle
// for each exit to drag a connection from, the zoom bar, and the settings panel that does everything the mouse can (choose, connect, remove)
// for those using a keyboard. The page around them is PlaygroundStudio.tsx. Unsaved changes are kept in this browser tab (sessionStorage),
// never on the server, until they are saved or discarded.
import dagre from '@dagrejs/dagre';
import {
  Background, BackgroundVariant, Handle, MarkerType, NodeChangeset, Panel, Position, ReactFlow, ReactFlowProvider, useConnection, useReactFlow, useViewport,
  type Connection, type Edge, type Node, type NodeProps,
} from '@xyflow/react';
import { Minus, Plus, Scan } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { portsOf, type NodeType, type Workflow, type WorkflowNode } from '../../server/playground/shape.ts';
import {
  BRANCH_WORDS, connect, disconnect, labelOf, moveTo, placed, PORT_WORDS, setBranch, setCategory, setStrategies, type At, type Palette,
} from './workflowEdit.ts';

export type Sel = { node: string } | { edge: { from: string; port: string } } | null;
export type Opened = { id: number | null; name: string; workflow: Workflow };

const SIZE = { small: { width: 110, height: 40 }, step: { width: 220, height: 78 } };
export const sizeOf = (t: NodeType) => (t === 'start' || t === 'end' ? SIZE.small : SIZE.step);
export const FIT = { padding: 40, maxZoom: 1 };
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

/** The zoom, as Excalidraw shows it: out, the percentage (back to 100%), in, and "Fit to screen", each saying what it does. Inside a canvas. */
export function ZoomBar({ children }: { children?: ReactNode }) {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return (
    <Panel position="bottom-left" className="pg-float pg-zoom" aria-label="Zoom">
      <button className="pg-icon" onClick={() => void flow.zoomOut({ duration: 150 })} title="Zoom out" aria-label="Zoom out"><Minus size={16} /></button>
      <button className="pg-zoom-at" onClick={() => void flow.zoomTo(1, { duration: 150 })} title="Back to 100%">{Math.round(zoom * 100)}%</button>
      <button className="pg-icon" onClick={() => void flow.zoomIn({ duration: 150 })} title="Zoom in" aria-label="Zoom in"><Plus size={16} /></button>
      <button className="pg-icon" onClick={() => void flow.fitView({ ...FIT, duration: 200 })} title="Fit the whole workflow on the screen" aria-label="Fit to screen"><Scan size={16} /></button>
      {children}
    </Panel>
  );
}

type CanvasProps = {
  w: Workflow; palette: Palette; label: string; selected: Sel; onSelect: (s: Sel) => void; marked?: Set<string>;
  /** A run's counts: how many items went through each step (by id) and along each connection (`from>to`). */
  counts?: { nodes: Record<string, number>; edges: Record<string, number> };
  /** One item's path: its steps lit, the rest dimmed. */
  lit?: string[];
  edit?: { onMove: (at: Record<string, At>) => void; onConnect: (from: string, port: string, to: string) => void; onRemove: (s: Sel) => void };
  /** A tool is chosen (PlaygroundStudio.tsx): a click on the empty canvas, or Enter, places a step there instead of choosing nothing. */
  placing?: { onPlace: (at: At) => void };
  /** What floats over the canvas: React Flow `Panel`s. */
  children?: ReactNode;
};

/** A workflow on the canvas: read-only, or with the editor's changes passed up. React Flow draws it and does the dragging, connecting and zooming. */
export function WorkflowCanvas(props: CanvasProps) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}

function Canvas({ w, palette, label, selected, onSelect, marked, edit, counts, lit, placing, children }: CanvasProps) {
  const flow = useReactFlow();
  const box = useRef<HTMLDivElement>(null);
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
  /** Where a click on the screen is on the canvas: React Flow works it out from the zoom and the panning. */
  const placeAt = (x: number, y: number) => placing?.onPlace(flow.screenToFlowPosition({ x, y }));
  // With a tool chosen, Enter puts the step in the middle of what is on the screen: placing without a mouse. Wherever the focus is, as the
  // tool's number key works anywhere, but not while typing or on a button (where Enter presses it).
  const middle = useRef(() => {});
  middle.current = () => { const r = box.current!.getBoundingClientRect(); placeAt(r.left + r.width / 2, r.top + r.height / 2); };
  const isPlacing = !!placing;
  useEffect(() => {
    if (!isPlacing) return;
    const on = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Enter' || (e.target as HTMLElement | null)?.closest?.('input, select, textarea, button, a, summary, dialog')) return;
      e.preventDefault(); middle.current();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [isPlacing]);

  return (
    <div ref={box} className={`pg-canvas${edit ? ' editing' : ''}${placing ? ' placing' : ''}`} aria-label={label}
      onKeyDown={(e: KeyboardEvent) => {
        if ((e.target as HTMLElement).closest('input, select, textarea')) return;
        if (edit && (e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); edit.onRemove(selected); }
      }}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={TYPES} onNodesChange={onNodesChange} fitView fitViewOptions={FIT} minZoom={0.2} maxZoom={2}
        nodesDraggable={!!edit} nodesConnectable={!!edit} edgesReconnectable={!!edit} zoomOnDoubleClick={false} deleteKeyCode={null} elementsSelectable
        onNodeClick={(_, n) => onSelect({ node: n.id })} onEdgeClick={(_, e) => onSelect({ edge: { from: e.source, port: e.sourceHandle ?? 'next' } })}
        onPaneClick={(e) => (placing ? placeAt(e.clientX, e.clientY) : onSelect(null))} isValidConnection={valid}
        onNodeDragStop={edit ? (_e, _n, moved) => edit.onMove(Object.fromEntries(moved.map((m) => [m.id, m.position]))) : undefined}
        onConnect={edit ? (c) => { if (c.source && c.target) edit.onConnect(c.source, c.sourceHandle ?? 'next', c.target); } : undefined}
        onReconnect={edit ? (old, c) => { if (c.target) edit.onConnect(old.source, old.sourceHandle ?? 'next', c.target); } : undefined}
        proOptions={{ hideAttribution: false }}>
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} />
        {children}
      </ReactFlow>
    </div>
  );
}

/**
 * Where a workflow's unsaved changes are kept in this tab: a saved one by its number; a new one by what it started from (a blank, a copy, a file),
 * so that opening another new one never replaces them.
 */
export function draftKey(o: Opened): string {
  if (o.id != null) return `pg-draft:${o.id}`;
  let h = 5381;
  for (const ch of JSON.stringify([o.name, o.workflow])) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `pg-draft:new:${h.toString(36)}`;
}
export type Draft = { name: string; workflow: Workflow };
export function readDraft(key: string): Draft | null {
  try { const d = JSON.parse(sessionStorage.getItem(key) ?? 'null'); return d?.workflow?.nodes ? d : null; } catch { return null; }
}
export const draftOf = (o: Opened): Draft | null => readDraft(draftKey(o));
export const keepDraft = (key: string, d: Draft | null) => {
  try { if (d) sessionStorage.setItem(key, JSON.stringify(d)); else sessionStorage.removeItem(key); } catch { /* kept in memory only */ }
};

export function NodeSettings({ node, w, palette, nameOf, targets, onChange, onRemove, onDone }: {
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
