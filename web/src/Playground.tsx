// The Playground (docs/PLAYGROUND_PLAN.md): the app's LangGraph workflows on a canvas. Phase 1 draws the built-in ones, read-only, exactly
// as LangGraph describes them (server/playground/graphs.ts). React Flow draws, dagre lays out; both load only when this page is opened.
import dagre from '@dagrejs/dagre';
import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useMemo, useState } from 'react';
import type { Diagram, DiagramNode } from '../../server/playground/graphs.ts';
import { api, useData } from './api.ts';
import { Workflows, type RunSetup } from './PlaygroundWorkflows.tsx';

const SIZE = { small: { width: 96, height: 36 }, step: { width: 210, height: 66 } };
const KIND: Record<DiagramNode['kind'], string> = { start: '', end: '', step: 'Step', pause: 'Pauses for you', category: 'Category', strategy: 'Strategy' };

type Data = { node: DiagramNode; selected: boolean };

/** One node: its name, what kind it is, and whether it opens a graph of its own. The handles only anchor the edges. */
function Step({ data }: NodeProps<Node<Data>>) {
  const { node } = data;
  const small = node.kind === 'start' || node.kind === 'end';
  return (
    <div className={`pg-node ${node.kind}${data.selected ? ' on' : ''}`}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <b>{node.label}</b>
      {!small && <small>{KIND[node.kind]}{node.opens && <span className="opens"> · opens its graph</span>}</small>}
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
}
const TYPES = { step: Step };
/** React Flow 13 reads a bare number as pixels. One object, so the fit is not asked for again on each render. */
const FIT = { padding: 24 };

/**
 * The edges that go forward, for laying out only: an edge back to a node nearer the start (arbitrate sending the next two categories out,
 * in an item's graph) is drawn but left out of the layout, so the graph reads top to bottom in the order it runs.
 */
function forward(d: Diagram): Diagram['edges'] {
  const depth = new Map<string, number>([['__start__', 0]]);
  for (let queue = ['__start__']; queue.length;) {
    const at = queue.shift()!;
    for (const e of d.edges) if (e.from === at && !depth.has(e.to)) { depth.set(e.to, depth.get(at)! + 1); queue.push(e.to); }
  }
  /** Whether `to` can be reached from `from`: an edge back to a node nearer the start is a loop only if that node leads on to where it came from. */
  const reaches = (from: string, to: string) => {
    const seen = new Set([from]);
    for (const stack = [from]; stack.length;) {
      const at = stack.pop()!;
      if (at === to) return true;
      for (const e of d.edges) if (e.from === at && !seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
    }
    return false;
  };
  return d.edges.filter((e) => !((depth.get(e.to) ?? Infinity) < (depth.get(e.from) ?? 0) && reaches(e.to, e.from)));
}

/** Positions from dagre, top to bottom. React Flow places a node by its top-left corner, dagre by its centre. */
export function laidOut(d: Diagram, selected: string | null): { nodes: Node<Data>[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: 36, ranksep: 64, marginx: 16, marginy: 16 });
  g.setDefaultEdgeLabel(() => ({}));
  const sizeOf = (n: DiagramNode) => (n.kind === 'start' || n.kind === 'end' ? SIZE.small : SIZE.step);
  for (const n of d.nodes) g.setNode(n.id, { ...sizeOf(n) }); // a copy each: dagre writes the position into it
  for (const e of forward(d)) g.setEdge(e.from, e.to);
  dagre.layout(g);
  // dagre orders a row to cross the fewest edges, not by meaning. A row of categories (which all share the same edges) is put back in their
  // order of precedence, left to right: the order the graph lists them in.
  const rows = new Map<number, DiagramNode[]>();
  for (const n of d.nodes) { const y = g.node(n.id).y; rows.set(y, [...(rows.get(y) ?? []), n]); }
  for (const row of rows.values()) {
    if (row.length < 2 || !row.every((n) => n.kind === 'category')) continue;
    const xs = row.map((n) => g.node(n.id).x).sort((a, b) => a - b);
    row.forEach((n, i) => { g.node(n.id).x = xs[i]; });
  }
  const nodes = d.nodes.map((n): Node<Data> => {
    const at = g.node(n.id), size = sizeOf(n);
    return { id: n.id, type: 'step', position: { x: at.x - size.width / 2, y: at.y - size.height / 2 }, data: { node: n, selected: n.id === selected }, ...size, connectable: false };
  });
  const edges = d.edges.map((e, i): Edge => ({
    id: `${e.from}>${e.to}#${i}`, source: e.from, target: e.to, label: e.label, className: e.conditional ? 'pg-edge maybe' : 'pg-edge',
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 }, labelBgPadding: [6, 3], labelBgBorderRadius: 4,
  }));
  return { nodes, edges };
}

/** A graph on the canvas, read-only: click a node to choose it, double-click to open the graph it runs, if any. */
export function Canvas({ diagram, selected, onSelect, onOpen, label }: {
  diagram: Diagram; selected: string | null; onSelect: (id: string | null) => void; onOpen?: (id: string) => void; label: string;
}) {
  const drawn = useMemo(() => laidOut(diagram, selected), [diagram, selected]);
  return (
    <div className="pg-canvas" aria-label={label}>
      <ReactFlow key={diagram.id} nodes={drawn.nodes} edges={drawn.edges} nodeTypes={TYPES} fitView fitViewOptions={FIT} minZoom={0.3} maxZoom={1.6}
        nodesDraggable={false} nodesConnectable={false} zoomOnDoubleClick={false} elementsSelectable proOptions={{ hideAttribution: false }}
        onNodeClick={(_, n) => onSelect(n.id)} onNodeDoubleClick={(_, n) => onOpen?.(n.id)} onPaneClick={() => onSelect(null)}>
        <Background gap={20} size={1} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}

type Tab = 'built-in' | 'yours';

export function Playground({ shownTo, canChange, onChanged, run }: {
  shownTo: 'owner' | 'everyone' | null; canChange: boolean; onChanged: () => void;
  /** What a workflow runs on: the open company and its ledgers. Null when no company is open. */
  run: RunSetup | null;
}) {
  const [tab, setTab] = useState<Tab>('built-in');
  const [saving, setSaving] = useState('');
  const choose = async (to: 'owner' | 'everyone') => {
    setSaving('');
    try { await api('playground/shown-to', { shownTo: to }); onChanged(); } catch (e) { setSaving((e as Error).message); }
  };
  return (
    <div className="playground">
      <div className="pg-head">
        <div className="segments" role="group" aria-label="Show">
          <button aria-pressed={tab === 'built-in'} onClick={() => setTab('built-in')}>The built-in workflows</button>
          <button aria-pressed={tab === 'yours'} onClick={() => setTab('yours')}>Your workflows</button>
        </div>
        {canChange && shownTo && (
          <label className="pg-who">Who sees the Playground
            <select value={shownTo} onChange={(e) => void choose(e.target.value as 'owner' | 'everyone')}>
              <option value="owner">Only me</option><option value="everyone">Everyone on this site</option>
            </select>
            {saving && <span className="bad" role="alert">{saving}</span>}
          </label>
        )}
      </div>
      {tab === 'built-in' ? <BuiltIn /> : <Workflows run={run} />}
    </div>
  );
}

/** The app's own workflows, exactly as LangGraph describes them (server/playground/graphs.ts). */
function BuiltIn() {
  const { data, error } = useData<{ graphs: Diagram[] }>('playground/graphs', '');
  const [at, setAt] = useState('reconcile');
  const [selected, setSelected] = useState<string | null>(null);
  const byId = useMemo(() => new Map((data?.graphs ?? []).map((g) => [g.id, g])), [data]);
  const diagram = byId.get(at) ?? null;
  const node = diagram?.nodes.find((n) => n.id === selected) ?? null;

  /** The graphs this one sits in, outermost first, for the path at the top. */
  const path: Diagram[] = [];
  for (let d = diagram; d; d = d.parent ? byId.get(d.parent.diagram) ?? null : null) path.unshift(d);
  const go = (id: string, select: string | null = null) => { setAt(id); setSelected(select); };

  if (error) return <p className="alert bad" role="alert">{error}</p>;
  if (!data || !diagram) return <p className="empty" role="status">Loading the workflows…</p>;
  return (
    <>
      <p className="hint">The app's workflows, drawn from the LangGraph graphs it runs. Reconcile always runs these, in this order.</p>
      <div className="pg-path" role="navigation" aria-label="Where this graph sits">
        <ol>
          {path.map((d, i) => (
            <li key={d.id}>{i === path.length - 1 ? <span aria-current="page">{d.title}</span>
              : <button className="link" onClick={() => go(d.id, path[i + 1]?.parent?.node ?? null)}>{d.title}</button>}</li>
          ))}
        </ol>
      </div>
      <div className="pg-body">
        <Canvas diagram={diagram} selected={selected} onSelect={setSelected} label={`Graph: ${diagram.title}`}
          onOpen={(id) => { const o = diagram.nodes.find((x) => x.id === id)?.opens; if (o) go(o); }} />
        <aside className="pg-side">
          {node ? (
            <>
              <p className="pg-kind">{KIND[node.kind] || (node.kind === 'start' ? 'Start' : 'End')}</p>
              <h2>{node.label}</h2>
              <p>{node.about}</p>
              {node.opens && <button className="primary" onClick={() => go(node.opens!)}>Open its graph</button>}
              <p><button className="link" onClick={() => setSelected(null)}>All steps of this graph</button></p>
            </>
          ) : (
            <>
              <h2>{diagram.title}</h2>
              <p>{diagram.about}</p>
              <h3>Steps</h3>
              <ul className="pg-steps">
                {diagram.nodes.filter((n) => n.kind !== 'start' && n.kind !== 'end').map((n) => (
                  <li key={n.id}><button className="link" onClick={() => setSelected(n.id)}>{n.label}</button>{n.opens && <small> · opens its graph</small>}</li>
                ))}
              </ul>
              <p className="hint">Click a step for what it does. A step that opens its own graph opens on a double-click. Dashed arrows are taken only in some cases.</p>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
