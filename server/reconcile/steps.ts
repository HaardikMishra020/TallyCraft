// What happens while reconciling, step by step, with the time each took: the fixed workflow (graph.ts) and every turn of the AI agent
// (agent.ts). Shown live on the reconcile screen while it runs, and kept for the audit with the run (`recon_steps` in knowledge/db.ts).
//
// What is kept is the app's own record: the step, the tool's name, how many results it returned, how long it took, the tokens the provider
// counted, and the app's own words on the outcome. Never what the AI typed, the words it searched for, or a narration: `words` is shown
// live only, held in this server's memory for a few minutes, and never written anywhere.

export type StepKind = 'workflow' | 'ai';
export type Step = {
  kind: StepKind;
  /** The statement row the AI was asked about; null for the workflow. */
  row: number | null;
  /** What happened, in the app's words: "Read Tally's entries", "Thinking", "Tool", "Answered", "Limit", "Stopped", "Checked". */
  step: string;
  tool: string; provider: string; model: string;
  /** How many: entries read, items, a tool's results. Null when nothing was counted. */
  count: number | null;
  ms: number;
  tokensIn: number | null; tokensOut: number | null;
  /** The app's own words, never the AI's. */
  outcome: string;
};
export type LiveStep = Step & { n: number; at: number; words?: string };

const KEEP_MS = 30 * 60_000, MAX_STEPS = 1000, MAX_WATCHES = 20;
/** A browser's watch token: random, from the browser, so it can follow a request before the run's number is known. */
export const watchOk = (w: unknown): w is string => typeof w === 'string' && /^[\w-]{8,64}$/.test(w);

/** One person's live steps (one per desk), by watch token. In memory only. */
export class Live {
  #watches = new Map<string, { steps: LiveStep[]; at: number }>();
  #now: () => number;
  constructor(now = Date.now) { this.#now = now; }
  add(watch: string, s: Step & { words?: string }) {
    const now = this.#now();
    for (const [k, w] of this.#watches) if (now - w.at > KEEP_MS) this.#watches.delete(k);
    let w = this.#watches.get(watch);
    if (!w) {
      if (this.#watches.size >= MAX_WATCHES) this.#watches.delete(this.#watches.keys().next().value!);
      w = { steps: [], at: now };
      this.#watches.set(watch, w);
    }
    w.at = now;
    if (w.steps.length < MAX_STEPS) w.steps.push({ ...s, n: w.steps.length + 1, at: now });
  }
  since(watch: string, n: number): LiveStep[] {
    return (this.#watches.get(watch)?.steps ?? []).filter((s) => s.n > n);
  }
}

/**
 * Collects the steps of one request: each goes live at once (when the browser sent a watch token) and is kept to be saved with the run.
 * `words` goes live only.
 */
export function recorder(live: Live, watch: string | null) {
  const kept: (Step & { at: number })[] = [];
  const base = { row: null, tool: '', provider: '', model: '', count: null, ms: 0, tokensIn: null, tokensOut: null, outcome: '' };
  return {
    kept,
    add(s: Partial<Step> & { kind: StepKind; step: string; words?: string }) {
      const { words, ...rest } = s;
      const step: Step = { ...base, ...rest, outcome: (rest.outcome ?? '').slice(0, 300) };
      kept.push({ ...step, at: Date.now() });
      if (watch) live.add(watch, { ...step, ...(words ? { words: words.slice(0, 200) } : {}) });
    },
    /** Times `f` and records it as one workflow step; `what` says what came of it. */
    async time<T>(step: string, f: () => T | Promise<T>, what: (x: T) => { count?: number | null; outcome?: string } = () => ({})): Promise<T> {
      const t = Date.now();
      const x = await f();
      this.add({ kind: 'workflow', step, ms: Date.now() - t, ...what(x) });
      return x;
    },
  };
}
export type Recorder = ReturnType<typeof recorder>;

/** How many results a tool's answer holds: the length of its first list, or none. */
export function countOf(content: string): number | null {
  try {
    const x = JSON.parse(content);
    if (Array.isArray(x)) return x.length;
    const list = x && typeof x === 'object' ? Object.values(x).find(Array.isArray) : undefined;
    return list ? (list as unknown[]).length : null;
  } catch { return null; }
}
