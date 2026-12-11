// Tally Craft Connector: runs on the computer where Tally is, and lets the site on the server reach it (docs/CONNECTOR_PLAN.md).
// It only ever connects out, to the site. Each request is checked against the catalogue, taken, sent to Tally once, and answered.
import { fromRelay } from '../server/tally/catalog.ts';
import { CATALOG_VERSION } from '../server/tally/version.ts';
import { TallyClient } from '../server/tally/client.ts';
import { NoReply, NotSent, Transport } from '../server/tally/transport.ts';

export type ConnectorOptions = {
  site: string; code: string; tallyPort: number; tallyTimeoutMs?: number;
  /** Lines for the person running it. Never holds request contents. */
  say?: (line: string) => void;
  /** For a window: how the link stands, and each request by kind only (never names or amounts). */
  onState?: (state: LinkState, detail?: string) => void;
  onActivity?: (a: Activity) => void;
};

export type LinkState = 'connecting' | 'connected' | 'unreachable' | 'refused' | 'stopped';
export type Activity = { at: number; what: string; result: 'ok' | 'refused' | 'not sent' | 'no reply' };

/** "Read vouchers", "Create Voucher", "Alter Ledger": what kind of request this is, without its contents. */
export function describe(raw: unknown) {
  const h = (raw as any)?.headers ?? {};
  if (h.tallyrequest === 'import') {
    try { const m = JSON.parse((raw as any).body).tallymessage[0].metadata; return `${m.action} ${m.type}`; } catch { return 'A write'; }
  }
  const id = String(h.id ?? '');
  const type = /^TallyWeb(\w+)$/.exec(id)?.[1];
  if (type) return `Read ${type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()} list`;
  return id ? `Read ${id}` : 'A request';
}

export class StopConnector extends Error {}

/** How many companies Tally has open, or why it did not answer. Only the company list is asked for: a read the site makes every few seconds anyway. */
export async function checkTally(t: Transport | number): Promise<{ companies: number } | { problem: string }> {
  const transport = typeof t === 'number' ? new Transport(t, 8000) : t;
  try { return { companies: (await new TallyClient(transport).companies()).length }; } catch (e) { return { problem: (e as Error).message }; }
}

export class Connector {
  #o: ConnectorOptions;
  #tally: Transport;
  #running = false;
  #abort = new AbortController();
  #taken = new Set<string>(); // never send one request twice, even if it is offered again
  #say: (line: string) => void;

  constructor(o: ConnectorOptions) {
    this.#o = { ...o, site: o.site.replace(/\/+$/, '') };
    this.#tally = new Transport(o.tallyPort, o.tallyTimeoutMs);
    this.#say = o.say ?? (() => {});
  }

  #state(s: LinkState, detail?: string) { this.#o.onState?.(s, detail); }
  /** Asks Tally for its open companies, in the same one-at-a-time queue as the site's requests. For checking the port. */
  checkTally() { return checkTally(this.#tally); }
  /** Whether Tally answered the last request; 'unknown' until one was sent. */
  get tallyState() { return this.#tally.state; }

  #headers(extra: Record<string, string> = {}) {
    return { authorization: `Bearer ${this.#o.code}`, 'x-catalog': CATALOG_VERSION, 'x-tally-state': this.#tally.state, ...extra };
  }

  async #call(method: string, path: string, body?: unknown) {
    const r = await fetch(this.#o.site + path, {
      method, signal: this.#abort.signal,
      headers: this.#headers(body === undefined ? {} : { 'content-type': 'application/json' }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (r.status === 401 || r.status === 409) throw new StopConnector(((await r.json().catch(() => ({}))) as any).error ?? `The site refused the connector (${r.status}).`);
    return r;
  }

  /** Checks the address and the pairing code. */
  async hello() {
    const r = await this.#call('POST', '/connector/hello');
    if (!r.ok) throw new Error(`The site answered ${r.status}. Check the address.`);
  }

  /** Runs until stop(). Rejects only for a problem that waiting will not fix (wrong pairing, other version). */
  async run() {
    this.#running = true;
    let pause = 500; // 0 once connected
    let wasDown = false;
    this.#state('connecting');
    while (this.#running) {
      let r: Response;
      try {
        if (pause !== 0) { // not connected yet: say so as soon as the site answers, not after a long wait
          await this.hello();
          if (wasDown) { this.#say('Connected to the site again.'); wasDown = false; }
          this.#state('connected');
          pause = 0;
        }
        r = await this.#call('GET', '/connector/next');
      } catch (e) {
        if (e instanceof StopConnector) { this.#running = false; this.#state('refused', e.message); throw e; }
        if (!this.#running) break;
        if (!wasDown) { this.#say('Cannot reach the site. Trying again...'); wasDown = true; }
        pause = Math.min(Math.max(pause * 2, 1000), 30_000);
        this.#state('unreachable', `Trying again in ${Math.round(pause / 1000)} s`);
        await new Promise((res) => setTimeout(res, pause));
        continue;
      }
      if (r.status !== 200) { await r.body?.cancel(); if (r.status !== 204) await new Promise((res) => setTimeout(res, 2000)); continue; }
      const job = await r.json().catch(() => null) as { id?: unknown } | null;
      if (!job || typeof job.id !== 'string' || this.#taken.has(job.id)) continue;
      await this.#serve(job.id, job).catch(() => { /* the site counts it as not answered */ });
    }
    this.#state('stopped');
  }

  async #serve(id: string, job: unknown) {
    const request = fromRelay(job);
    const taken = await this.#call('POST', `/connector/taken/${id}`);
    await taken.body?.cancel();
    if (taken.status !== 200) return; // the site gave up on it: do not send
    this.#taken.add(id);
    if (this.#taken.size > 1000) this.#taken.delete(this.#taken.values().next().value!);
    let answer: Record<string, unknown>;
    const what = describe(job);
    const done = (result: Activity['result']) => this.#o.onActivity?.({ at: Date.now(), what, result });
    if (!request) {
      done('refused');
      this.#say('Refused a request that the app cannot have built. Nothing was sent to Tally.');
      answer = { notSent: 'The connector refused this request, because the app cannot have built it. Nothing was sent to Tally.' };
    } else {
      try { answer = { reply: await this.#tally.send(request) }; done('ok'); } catch (e) {
        answer = e instanceof NotSent ? { notSent: e.message } : e instanceof NoReply ? { noReply: e.message } : { noReply: 'The connector hit a problem while sending to Tally.' };
        done(e instanceof NotSent ? 'not sent' : 'no reply');
      }
    }
    // Only the answer is tried again, never the request to Tally.
    for (let i = 0; i < 4; i++) {
      try { const r = await this.#call('POST', `/connector/reply/${id}`, answer); await r.body?.cancel(); return; } catch (e) {
        if (e instanceof StopConnector || !this.#running) return;
        await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
      }
    }
  }

  /** Tells the site it is going, so the site shows "offline" at once. A connector that is killed shows as offline within 10 seconds. */
  async stop() {
    if (!this.#running) return;
    this.#running = false;
    this.#abort.abort();
    this.#state('stopped');
    await fetch(this.#o.site + '/connector/bye', { method: 'POST', headers: this.#headers(), signal: AbortSignal.timeout(2000) }).then((r) => r.body?.cancel(), () => {});
  }
}
