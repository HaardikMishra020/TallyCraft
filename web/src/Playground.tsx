// The Playground (docs/PLAYGROUND_PLAN.md): the app's LangGraph workflows and each person's own, on a canvas. It opens on a gallery of
// cards (PlaygroundGallery.tsx); a card opens on the full canvas: a workflow of one's own or the built-in Reconcile (PlaygroundStudio.tsx), or
// one of the app's graphs as LangGraph describes them (PlaygroundDiagram.tsx). React Flow draws, dagre lays out; all of it loads only here.
import '@xyflow/react/dist/style.css';
import { useState } from 'react';
import type { Diagram } from '../../server/playground/graphs.ts';
import type { Workflow } from '../../server/playground/shape.ts';
import { api, useData } from './api.ts';
import { DiagramStudio } from './PlaygroundDiagram.tsx';
import type { Opened } from './PlaygroundEditor.tsx';
import { Gallery, type Listed } from './PlaygroundGallery.tsx';
import { Studio, type RunSetup } from './PlaygroundStudio.tsx';
import type { Palette } from './workflowEdit.ts';

type Open = { kind: 'workflow'; key: number; start: Opened; readOnly: boolean } | { kind: 'diagram'; id: string } | null;

export function Playground({ shownTo, canChange, onChanged, run }: {
  shownTo: 'owner' | 'everyone' | null; canChange: boolean; onChanged: () => void;
  /** What a workflow runs on: the open company and its ledgers. Null when no company is open. */
  run: RunSetup | null;
}) {
  const [version, setVersion] = useState(0);
  const { data, error } = useData<{ workflows: Listed[]; template: Workflow } & Palette>('playground/workflows', String(version));
  const graphs = useData<{ graphs: Diagram[] }>('playground/graphs', '');
  const [open, setOpen] = useState<Open>(null);
  const [saving, setSaving] = useState('');
  const choose = async (to: 'owner' | 'everyone') => {
    setSaving('');
    try { await api('playground/shown-to', { shownTo: to }); onChanged(); } catch (e) { setSaving((e as Error).message); }
  };
  const openWorkflow = (start: Opened, how: { readOnly?: boolean } = {}) => setOpen({ kind: 'workflow', key: Date.now(), start, readOnly: !!how.readOnly });

  if (error || graphs.error) return <p className="alert bad" role="alert">{error || graphs.error}</p>;
  if (!data || !graphs.data) return <p className="empty" role="status">Loading the Playground…</p>;
  if (open?.kind === 'workflow') {
    return <Studio key={open.key} start={open.start} readOnly={open.readOnly} palette={data} run={run} onBack={() => setOpen(null)}
      onSaved={() => setVersion((v) => v + 1)} onCopy={(o) => openWorkflow(o)} />;
  }
  if (open?.kind === 'diagram') return <DiagramStudio graphs={graphs.data.graphs} start={open.id} onBack={() => setOpen(null)} />;
  return (
    <div className="playground">
      {canChange && shownTo && (
        <div className="pg-head">
          <label className="pg-who">Who sees the Playground
            <select value={shownTo} onChange={(e) => void choose(e.target.value as 'owner' | 'everyone')}>
              <option value="owner">Only me</option><option value="everyone">Everyone on this site</option>
            </select>
            {saving && <span className="bad" role="alert">{saving}</span>}
          </label>
        </div>
      )}
      <Gallery data={data} graphs={graphs.data.graphs} onOpen={openWorkflow} onOpenDiagram={(id) => setOpen({ kind: 'diagram', id })} onChanged={() => setVersion((v) => v + 1)} />
    </div>
  );
}
