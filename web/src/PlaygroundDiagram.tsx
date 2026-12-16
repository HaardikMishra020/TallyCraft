// The app's own LangGraph workflows, drawn read-only (docs/PLAYGROUND_PLAN.md, phase 1), exactly as LangGraph describes them
// (server/playground/graphs.ts), on the same full canvas as a person's own workflows (PlaygroundStudio.tsx). React Flow draws, dagre lays out.
import dagre from '@dagrejs/dagre';
import { Background, BackgroundVariant, Handle, MarkerType, Panel, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import { ArrowLeft, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { Diagram, DiagramNode } from '../../server/playground/graphs.ts';
import { FIT, ZoomBar } from './PlaygroundEditor.tsx';
import { FullButton, useStudioFrame } from './PlaygroundStudio.tsx';

const SIZE = { small: { width: 96, height: 36 }, step: { width: 210, height: 66 } };
export const DIAGRAM_KIND: Record<DiagramNode['kind'], string> = { start: '', end: '', step: 'Step', pause: 'Pauses for you', category: 'Category', strategy: 'Strategy' };

type Data = { node: DiagramNode; selected: boolean };

/** One node: its name, what kind it is, and whether it opens a graph of its own. The handles only anchor the edges. */
function Step({ data }: NodeProps<Node<Data>>) {
  const { node } = data;
  const small = node.kind === 'start' || node.kind === 'end';
  return (
    <div className={`pg-node ${node.kind}${data.selected ? ' on' : ''}`}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <b>{node.label}</b>
      {!small && <small>{DIAGRAM_KIND[node.kind]}{node.opens && <span className="opens"> · opens its graph</span>}</small>}
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
}
const TYPES = { step: Step };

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
export function DiagramCanvas({ diagram, selected, onSelect, onOpen, label, children }: {
  diagram: Diagram; selected: string | null; onSelect: (id: string | null) => void; onOpen?: (id: string) => void; label: string; children?: ReactNode;
}) {
  const drawn = useMemo(() => laidOut(diagram, selected), [diagram, selected]);
  return (
    <div className="pg-canvas" aria-label={label}>
      <ReactFlow key={diagram.id} nodes={drawn.nodes} edges={drawn.edges} nodeTypes={TYPES} fitView fitViewOptions={FIT} minZoom={0.2} maxZoom={2}
        nodesDraggable={false} nodesConnectable={false} zoomOnDoubleClick={false} elementsSelectable proOptions={{ hideAttribution: false }}
        onNodeClick={(_, n) => onSelect(n.id)} onNodeDoubleClick={(_, n) => onOpen?.(n.id)} onPaneClick={() => onSelect(null)}>
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} />
        {children}
      </ReactFlow>
    </div>
  );
}

/** A built-in graph on the full canvas: where it sits among the others at the top, what a node does beside it, double-click to go in. */
export function DiagramStudio({ graphs, start, onBack }: { graphs: Diagram[]; start: string; onBack: () => void }) {
  const frame = useStudioFrame();
  const [at, setAt] = useState(start);
  const [selected, setSelected] = useState<string | null>(null);
  const [card, setCard] = useState(true);
  const byId = useMemo(() => new Map(graphs.map((g) => [g.id, g])), [graphs]);
  const diagram = byId.get(at) ?? graphs[0];
  const node = diagram.nodes.find((n) => n.id === selected) ?? null;
  /** The graphs this one sits in, outermost first, for the path at the top. */
  const path: Diagram[] = [];
  for (let d: Diagram | null = diagram; d; d = d.parent ? byId.get(d.parent.diagram) ?? null : null) path.unshift(d);
  const go = (id: string, select: string | null = null) => { setAt(id); setSelected(select); setCard(true); };
  const choose = (id: string | null) => { setSelected(id); if (id) setCard(true); };

  return (
    <div ref={frame.ref} className={`pg-studio${frame.full ? ' full' : ''}${frame.cover ? ' cover' : ''}`} style={frame.style}>
      <DiagramCanvas diagram={diagram} selected={selected} onSelect={choose} label={`Graph: ${diagram.title}`}
        onOpen={(id) => { const o = diagram.nodes.find((x) => x.id === id)?.opens; if (o) go(o); }}>
        <Panel position="top-left" className="pg-top">
          <div className="pg-top-row">
          <div className="pg-float pg-title">
            <button className="pg-icon" onClick={onBack} title="Back to the workflows" aria-label="Back to the workflows"><ArrowLeft size={18} /></button>
            <div className="pg-path" role="navigation" aria-label="Where this graph sits">
              <ol>
                {path.map((d, i) => (
                  <li key={d.id}>{i === path.length - 1 ? <span aria-current="page">{d.title}</span>
                    : <button className="link" onClick={() => go(d.id, path[i + 1]?.parent?.node ?? null)}>{d.title}</button>}</li>
                ))}
              </ol>
            </div>
            <span className="pg-tag">Built in · read only</span>
          </div>
          <div className="pg-float pg-bar-float pg-actions"><FullButton frame={frame} /></div>
          </div>
          {card && (
            <div className="pg-float pg-card" aria-live="polite">
              <button className="pg-icon pg-card-x" onClick={() => setCard(false)} title="Hide" aria-label="Hide this panel"><X size={16} /></button>
              {node ? (
                <>
                  <p className="pg-kind">{DIAGRAM_KIND[node.kind] || (node.kind === 'start' ? 'Start' : 'End')}</p>
                  <h2>{node.label}</h2>
                  <p>{node.about}</p>
                  {node.opens && <button className="primary" onClick={() => go(node.opens!)}>Open its graph</button>}
                </>
              ) : (
                <>
                  <h2>{diagram.title}</h2>
                  <p>{diagram.about}</p>
                  <ul className="pg-steps">
                    {diagram.nodes.filter((n) => n.kind !== 'start' && n.kind !== 'end').map((n) => (
                      <li key={n.id}><button className="link" onClick={() => choose(n.id)}>{n.label}</button>{n.opens && <small> · opens its graph</small>}</li>
                    ))}
                  </ul>
                  <p className="hint">Click a step for what it does; double-click one that opens its own graph. Dashed arrows are taken only in some cases.</p>
                </>
              )}
            </div>
          )}
        </Panel>
        <ZoomBar />
      </DiagramCanvas>
    </div>
  );
}
