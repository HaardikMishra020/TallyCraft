// Tally Craft Connector: runs on the computer where Tally is, and lets the site on the server reach it (docs/CONNECTOR_PLAN.md).
// It only ever connects out, to the site. Each request is checked against the catalogue, taken, sent to Tally once, and answered.
import { fromRelay } from '../server/tally/catalog.ts';
import { CATALOG_VERSION } from '../server/tally/relay.ts';
import { NoReply, NotSent, Transport } from '../server/tally/transport.ts';

export type ConnectorOptions = {
  site: string; code: string; tallyPort: number; tallyTimeoutMs?: number;
  /** Lines for the person running it. Never holds request contents. */
  say?: (line: string) => void;
};

export class StopConnector extends Error {}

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
    let pause = 1000;
    let wasDown = false;
    while (this.#running) {
      let r: Response;
      try {
        r = await this.#call('GET', '/connector/next');
        if (wasDown) { this.#say('Connected to the site again.'); wasDown = false; }
        pause = 1000;
      } catch (e) {
        if (e instanceof StopConnector) { this.#running = false; throw e; }
        if (!this.#running) break;
        if (!wasDown) { this.#say('Cannot reach the site. Trying again...'); wasDown = true; }
        await new Promise((res) => setTimeout(res, pause));
        pause = Math.min(pause * 2, 30_000);
        continue;
      }
      if (r.status !== 200) { await r.body?.cancel(); if (r.status !== 204) await new Promise((res) => setTimeout(res, 2000)); continue; }
      const job = await r.json().catch(() => null) as { id?: unknown } | null;
      if (!job || typeof job.id !== 'string' || this.#taken.has(job.id)) continue;
      await this.#serve(job.id, job).catch(() => { /* the site counts it as not answered */ });
    }
  }

  async #serve(id: string, job: unknown) {
    const request = fromRelay(job);
    const taken = await this.#call('POST', `/connector/taken/${id}`);
    await taken.body?.cancel();
    if (taken.status !== 200) return; // the site gave up on it: do not send
    this.#taken.add(id);
    if (this.#taken.size > 1000) this.#taken.delete(this.#taken.values().next().value!);
    let answer: Record<string, unknown>;
    if (!request) {
      this.#say('Refused a request that the app cannot have built. Nothing was sent to Tally.');
      answer = { notSent: 'The connector refused this request, because the app cannot have built it. Nothing was sent to Tally.' };
    } else {
      try { answer = { reply: await this.#tally.send(request) }; } catch (e) {
        answer = e instanceof NotSent ? { notSent: e.message } : e instanceof NoReply ? { noReply: e.message } : { noReply: 'The connector hit a problem while sending to Tally.' };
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
    await fetch(this.#o.site + '/connector/bye', { method: 'POST', headers: this.#headers(), signal: AbortSignal.timeout(2000) }).then((r) => r.body?.cancel(), () => {});
  }
}
