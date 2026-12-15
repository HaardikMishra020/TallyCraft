// The local model: an open model run by Ollama on this same server (README, "The local model"). Nothing leaves the server.
// Checked against Ollama 0.40.22's /api/chat and /api/tags. Uses Node's own fetch: no new dependency.
// It shares a small server with other people's work, so it is kept gentle: one answer at a time for the whole site, one thread,
// the model unloaded after each answer, and nothing sent while the server is busy. Speed does not matter here.
import fs from 'node:fs';
import os from 'node:os';
import { AiProblem, explain, note, SCHEMA, SYSTEM, unfinished, type Job, type Reader } from './reader.ts';

const NAME = 'The local model';
/** Prompt and answer must fit in this. */
const CONTEXT = 4096;
/** The most an answer may be: with the longest prompt (the "Write" one, about 1,300 tokens) it still fits in CONTEXT. */
const MOST = 1536;

export type LocalState = 'ready' | 'downloading' | 'offline';
export type Quiet = {
  /** The 1-minute load average of the whole machine. */
  load(): number;
  /** Bytes of memory free for use, or null when it cannot be read (not Linux). */
  free(): number | null;
  sleep(ms: number): Promise<void>;
  now(): number;
};
export type LocalOptions = {
  /** Only a loopback address: see `localAddress`. */
  base: string; model: string;
  quiet?: Partial<Quiet>;
  /** Default 10 minutes. */
  timeoutMs?: number;
  /** Wait while the machine is busier than this. Defaults: load 1.5, 4 GB free, look again every 30 s, give up after 20 minutes. */
  busyLoad?: number; leastFree?: number; lookEveryMs?: number; giveUpMs?: number;
};

/** The address from the server setting, or null when the local model is off. Anything but this machine is refused at start-up. */
export function localAddress(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('Settings: TALLY_CRAFT_OLLAMA_URL must be an address such as http://127.0.0.1:11434'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('Settings: TALLY_CRAFT_OLLAMA_URL must be on this machine, such as http://127.0.0.1:11434 (127.0.0.1, localhost or [::1])');
  }
  return url.origin;
}

/** MemAvailable from /proc/meminfo. In a container it shows the whole server, which is what is wanted: other people's work counts. */
function memAvailable(): number | null {
  try {
    const kb = /^MemAvailable:\s+(\d+)\s*kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1];
    return kb ? Number(kb) * 1024 : null;
  } catch { return null; }
}

// One request at a time for the whole site, whoever asks: every person's request joins this one line, embeddings (embed.ts) included.
let line: Promise<unknown> = Promise.resolve();
export function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = line.then(work, work);
  line = mine.catch(() => undefined);
  return mine;
}

export function ollama(o: LocalOptions): Reader & { state(): Promise<LocalState> } {
  const quiet: Quiet = {
    load: () => os.loadavg()[0], free: memAvailable, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: Date.now, ...o.quiet,
  };
  const busyLoad = o.busyLoad ?? 1.5, leastFree = o.leastFree ?? 4 * 1024 ** 3, every = o.lookEveryMs ?? 30_000, giveUp = o.giveUpMs ?? 20 * 60_000;
  const timeoutMs = o.timeoutMs ?? 10 * 60_000;
  const tagged = (name: unknown) => name === o.model || name === `${o.model}:latest`;

  async function waitForQuiet() {
    const until = quiet.now() + giveUp;
    for (;;) {
      const free = quiet.free();
      if (quiet.load() <= busyLoad && (free === null || free >= leastFree)) return;
      if (quiet.now() + every > until) throw new AiProblem('The server is busy. Try again later.');
      await quiet.sleep(every);
    }
  }

  async function state(): Promise<LocalState> {
    let r: Response;
    try { r = await fetch(`${o.base}/api/tags`, { signal: AbortSignal.timeout(10_000) }); } catch { return 'offline'; }
    if (!r.ok) return 'offline';
    const body: any = await r.json().catch(() => null);
    if (!Array.isArray(body?.models)) return 'offline';
    return body.models.some((m: any) => tagged(m?.name) || tagged(m?.model)) ? 'ready' : 'downloading';
  }

  const reader: Reader & { state(): Promise<LocalState> } = {
    batch: 5,
    state,
    async check() {
      const s = await state();
      if (s === 'offline') throw offline();
      if (s === 'downloading') throw downloading();
    },
    async read(_key, words, today) {
      return reader.ask('', { name: 'tasks', system: SYSTEM, schema: SCHEMA, content: note(words, today), maxTokens: 4096 });
    },
    ask(_key, job: Job) {
      return inTurn(async () => {
        await waitForQuiet();
        const request = {
          model: o.model, stream: false, format: job.schema, keep_alive: 0,
          messages: [{ role: 'system', content: job.system }, { role: 'user', content: job.content }],
          options: { temperature: 0, num_thread: 1, num_ctx: CONTEXT, num_predict: Math.min(job.maxTokens, MOST) },
        };
        let r: Response;
        try {
          r = await fetch(`${o.base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(timeoutMs) });
        } catch (e) {
          throw (e as Error)?.name === 'TimeoutError' ? explain(NAME, 'timeout') : offline();
        }
        if (r.status === 404) throw downloading(); // Ollama's answer when the model is not downloaded
        if (!r.ok) throw explain(NAME, r.status >= 500 ? 500 : 400);
        let body: any;
        try { body = await r.json(); } catch (e) { throw (e as Error)?.name === 'TimeoutError' ? explain(NAME, 'timeout') : explain(NAME, 'unreadable'); }
        if (body?.done_reason !== 'stop') throw unfinished();
        if (typeof body?.message?.content !== 'string') throw explain(NAME, 'unreadable');
        try { return JSON.parse(body.message.content); } catch { throw explain(NAME, 'unreadable'); }
      });
    },
  };
  return reader;
}

const offline = () => new AiProblem('The local model is not answering on this server. Try again later, or choose another AI in Settings.');
const downloading = () => new AiProblem('The local model is still being downloaded. Try again in a few minutes.');
