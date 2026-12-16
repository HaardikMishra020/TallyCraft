// What happens while reconciling, step by step (server/reconcile/steps.ts): followed live while the app works, and read back for a run, for the
// AI activity list and for the auditor's files. The words the AI searched for are shown only live, and never kept.
import { useEffect, useRef, useState } from 'react';
import type { Step } from '../../server/reconcile/steps.ts';
import { api, showDate, type OpenCompany } from './api.ts';

const PROVIDER: Record<string, string> = { claude: 'Claude', groq: 'Groq', ollama: 'Local model' };
const providerOf = (p: string) => PROVIDER[p] ?? p;

export type StepView = Step & { at: number; n?: number; id?: number; words?: string };

const time = (at: number) => new Date(at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const took = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
const tokens = (s: Step) => (s.tokensIn == null && s.tokensOut == null ? '' : `${s.tokensIn ?? 0} in, ${s.tokensOut ?? 0} out`);
/** The step in plain words, with its tool. */
export const whatOf = (s: Step) => (s.step === 'Tool' ? `Tool: ${s.tool}` : s.step);
/** A tool's input as words: its values, not its JSON. */
const plainWords = (w: string) => {
  try {
    const x = JSON.parse(w);
    const parts = x && typeof x === 'object' ? Object.values(x).flat().filter((v) => v !== null && v !== '').map(String) : [String(x)];
    return parts.length ? parts.map((p) => `“${p}”`).join(', ') : 'nothing';
  } catch { return w; }
};
export const newWatch = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, '');

/**
 * Follows a request to the server as it runs: the request carries a watch token, and the steps it records are read every second until it
 * ends. Works behind any proxy, since nothing is held open.
 */
export function useWatch() {
  const [steps, setSteps] = useState<StepView[]>([]);
  const [running, setRunning] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  async function follow<T>(send: (watch: string) => Promise<T>, fresh = false): Promise<T> {
    const watch = newWatch();
    let seen = 0, done = false;
    if (fresh) setSteps([]);
    setRunning(true);
    const read = async () => {
      try {
        const r = await api<{ steps: StepView[] }>(`reconcile/live?watch=${watch}&since=${seen}`);
        if (r.steps.length && alive.current) { seen = r.steps.at(-1)!.n!; setSteps((all) => [...all, ...r.steps]); }
      } catch { /* the next read tries again; the request itself says if something went wrong */ }
    };
    const loop = (async () => { while (!done) { await new Promise((ok) => setTimeout(ok, 1000)); if (!done) await read(); } })();
    try { return await send(watch); } finally { done = true; await loop; await read(); if (alive.current) setRunning(false); }
  }
  return { steps, running, follow, clear: () => setSteps([]) };
}

/** The steps as a table; `words` (live only) under the result. */
export function StepList({ steps, live = false, lines = true }: { steps: StepView[]; live?: boolean; lines?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (live && box.current) box.current.scrollTop = box.current.scrollHeight; }, [steps.length, live]);
  return (
    <div className="sheet"><div className="scroll step-log" ref={box}><table>
      <thead><tr><th>Time</th>{lines && <th>Line</th>}<th>Step</th><th>Result</th><th className="num">Took</th><th className="num">Tokens</th></tr></thead>
      <tbody>{steps.map((s, i) => (
        <tr key={s.id ?? s.n ?? i} className={s.kind === 'ai' ? 'ai' : ''}>
          <td className="nowrap">{time(s.at)}</td>
          {lines && <td className="nowrap">{s.row != null ? `Row ${s.row}` : ''}</td>}
          <td>{whatOf(s)}{s.kind === 'ai' && s.step === 'Asked' && <small>{providerOf(s.provider)}, {s.model}</small>}</td>
          <td>{s.outcome}{s.words && <small title="Shown here only, while it runs: never kept">Asked with {plainWords(s.words)}</small>}</td>
          <td className="num nowrap">{s.ms ? took(s.ms) : ''}</td>
          <td className="num nowrap">{tokens(s)}</td>
        </tr>))}</tbody>
    </table></div></div>
  );
}

/** The steps as rows of the auditor's files. */
export function stepRows(steps: StepView[]): (string | number | null)[][] {
  return [
    ['What happened, step by step (the AI\'s own words and the words it searched for are not kept)'],
    ['When', 'Statement row', 'Kind', 'Step', 'Provider', 'Model', 'Result', 'Count', 'Took (ms)', 'Tokens in', 'Tokens out'],
    ...steps.map((s) => [new Date(s.at).toLocaleString('en-IN'), s.row, s.kind === 'ai' ? 'AI' : 'Workflow', whatOf(s), s.provider ? providerOf(s.provider) : '', s.model, s.outcome, s.count, s.ms, s.tokensIn, s.tokensOut]),
  ];
}

type AiStep = StepView & { runId: number; bankGuid: string; periodFrom: string; periodTo: string };

/** The AI's latest steps in this company, across every reconciliation: for the Activity page. */
export function AiActivity({ company, bankName }: { company: OpenCompany; bankName: (guid: string) => string }) {
  const [steps, setSteps] = useState<AiStep[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    api<{ steps: AiStep[] }>(`reconcile/ai-log?company=${encodeURIComponent(company.guid)}`).then((r) => { if (on) setSteps(r.steps); }, (e) => { if (on) setError((e as Error).message); });
    return () => { on = false; };
  }, [company.guid]);
  const asked = steps?.filter((s) => s.step === 'Asked').length ?? 0;
  const used = (steps ?? []).reduce((t, s) => ({ in: t.in + (s.tokensIn ?? 0), out: t.out + (s.tokensOut ?? 0) }), { in: 0, out: 0 });
  return (
    <section aria-labelledby="ai-activity">
      <h2 id="ai-activity">AI activity</h2>
      <p className="hint">Every step the AI agent took when you pressed Ask the AI while reconciling in {company.name}: when, which tool it used, what the app
        found for it, how long it took and the tokens your provider counted. What the AI typed and the words it searched for are not kept.</p>
      {error && <p className="alert warn">{error}</p>}
      {steps && !steps.length && <p className="empty">The AI has not been asked about anything in {company.name} yet.</p>}
      {steps && steps.length > 0 && <>
        <p>{asked} line{asked === 1 ? '' : 's'} asked about in the latest {steps.length} steps · {used.in.toLocaleString('en-IN')} tokens in, {used.out.toLocaleString('en-IN')} out</p>
        <div className="sheet"><div className="scroll step-log"><table>
          <thead><tr><th>Time</th><th>Reconciliation</th><th>Line</th><th>Step</th><th>Result</th><th className="num">Took</th><th className="num">Tokens</th></tr></thead>
          <tbody>{steps.map((s) => (
            <tr key={s.id}>
              <td className="nowrap">{new Date(s.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</td>
              <td>{bankName(s.bankGuid)}<small>{showDate(s.periodFrom)} to {showDate(s.periodTo)}</small></td>
              <td className="nowrap">{s.row != null ? `Row ${s.row}` : ''}</td>
              <td>{whatOf(s)}{s.step === 'Asked' && <small>{providerOf(s.provider)}, {s.model}</small>}</td>
              <td>{s.outcome}</td>
              <td className="num nowrap">{s.ms ? took(s.ms) : ''}</td>
              <td className="num nowrap">{tokens(s)}</td>
            </tr>))}</tbody>
        </table></div></div>
      </>}
    </section>
  );
}
