// Server mode: Tally is reached through the connector on the user's computer (docs/CONNECTOR_PLAN.md).
// The connector keeps asking for work. Each request is handed over, marked as taken, then answered. One request at a time, never resent.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { isFromCatalog, type TallyRequest } from './catalog.ts';
import { NoReply, NotSent, type TallyState } from './transport.ts';

import { CATALOG_VERSION } from './version.ts';
/** Both halves must have the same catalogue, or the connector would refuse what the server builds. */
export { CATALOG_VERSION };

const WAIT_MS = 25_000; // how long a poll is held open
const ONLINE_MS = 10_000; // a connector asks again at once after each answer, so a longer silence means it is gone
const TAKE_MS = 5_000; // a request not taken by then was never sent
const OFFLINE = 'Open Tally on your computer, and start Tally Craft Connector there (npm run connector).';
const hash = (code: string) => createHash('sha256').update(code).digest();

type Job = { id: string; request: TallyRequest; taken: boolean; settle: (e: Error | null, reply?: unknown) => void; afterTaken: () => void };

export class Relay {
  #file: string;
  #pairing: Buffer | null = null;
  #reported: TallyState = 'ready';
  #lastSeen = 0;
  #parked: { res: http.ServerResponse; timer: NodeJS.Timeout } | null = null;
  #job: Job | null = null;
  #tail: Promise<unknown> = Promise.resolve();
  #replyMs: number;
  #now: () => number;

  constructor(pairingFile: string, tallyTimeoutMs = 20_000, now = Date.now) {
    this.#file = pairingFile;
    this.#replyMs = tallyTimeoutMs * 1.5 + 3_000;
    this.#now = now;
    try { const t = fs.readFileSync(pairingFile, 'utf8').trim(); if (/^[0-9a-f]{64}$/.test(t)) this.#pairing = Buffer.from(t, 'hex'); } catch { /* not paired yet */ }
  }

  get paired() { return !!this.#pairing; }
  /** Whether a connector request carries this pairing's code: on a site with several people, which person's Tally it is. */
  owns(authorization: string | undefined) {
    const code = /^Bearer (tcc_[\w-]{43})$/.exec(String(authorization ?? ''))?.[1];
    return !!this.#pairing && !!code && timingSafeEqual(hash(code), this.#pairing);
  }
  /** The person was removed: let go of a waiting connector, and refuse it from now on. */
  close() {
    this.#pairing = null;
    this.#lastSeen = 0;
    if (this.#parked) { clearTimeout(this.#parked.timer); send(this.#parked.res, 204); this.#parked = null; }
    this.#job?.settle(new NotSent('This account was removed.'));
  }
  get online() { return !!this.#parked || this.#now() - this.#lastSeen < ONLINE_MS; }
  get state(): TallyState { return this.online ? this.#reported : 'offline'; }

  /** A new pairing code, shown once. The one before stops working. */
  pair() {
    const code = `tcc_${randomBytes(32).toString('base64url')}`;
    fs.mkdirSync(path.dirname(this.#file), { recursive: true });
    fs.writeFileSync(this.#file, hash(code).toString('hex'), { mode: 0o600 });
    this.#pairing = hash(code);
    return code;
  }

  send(request: TallyRequest): Promise<any> {
    if (!isFromCatalog(request)) return Promise.reject(new TypeError('This request is not in the Tally catalogue'));
    const run = this.#tail.then(() => this.#send(request));
    this.#tail = run.catch(() => {});
    return run;
  }

  #send(request: TallyRequest) {
    if (!this.online) return Promise.reject(new NotSent(OFFLINE));
    return new Promise<unknown>((resolve, reject) => {
      let timer: NodeJS.Timeout;
      const job: Job = {
        id: randomUUID(), request, taken: false,
        settle: (e, reply) => { clearTimeout(timer); if (this.#job === job) this.#job = null; if (e) reject(e); else resolve(reply); },
        afterTaken: () => {
          clearTimeout(timer);
          timer = setTimeout(() => job.settle(new NoReply('Your computer stopped answering after it took the request. It may or may not have reached Tally.')), this.#replyMs);
        },
      };
      this.#job = job;
      timer = setTimeout(() => job.settle(new NotSent('Your computer did not pick up the request, so nothing was sent to Tally. Check that Tally Craft Connector is running.')), TAKE_MS);
      if (this.#parked) this.#hand(job);
    });
  }

  #hand(job: Job) {
    const parked = this.#parked!;
    this.#parked = null;
    clearTimeout(parked.timer);
    send(parked.res, 200, { id: job.id, kind: job.request.kind, headers: job.request.headers, body: job.request.body });
  }

  /** The connector's three addresses. Returns false for any other address. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, readText: (limit: number) => Promise<string>) {
    const [, root, step, id] = pathname.split('/');
    if (root !== 'connector') return false;
    const code = /^Bearer (tcc_[\w-]{43})$/.exec(String(req.headers.authorization ?? ''))?.[1];
    if (!this.#pairing || !code || !timingSafeEqual(hash(code), this.#pairing)) return send(res, 401, { error: 'This computer is not paired. Pair it again from Settings.' }), true;
    if (req.headers['x-catalog'] !== CATALOG_VERSION) return send(res, 409, { error: 'The connector and the site are different versions. Update the connector (git pull), then start it again.' }), true;
    this.#lastSeen = this.#now();
    const reported = req.headers['x-tally-state'];
    if (reported === 'ready' || reported === 'blocked' || reported === 'closed') this.#reported = reported;

    if (req.method === 'POST' && step === 'hello') return send(res, 200, {}), true;
    if (req.method === 'POST' && step === 'bye') { this.#lastSeen = 0; if (this.#parked) { clearTimeout(this.#parked.timer); send(this.#parked.res, 204); this.#parked = null; } return send(res, 200, {}), true; }
    if (req.method === 'GET' && step === 'next') {
      const job = this.#job;
      if (job && !job.taken) return send(res, 200, { id: job.id, kind: job.request.kind, headers: job.request.headers, body: job.request.body }), true;
      if (this.#parked) { clearTimeout(this.#parked.timer); send(this.#parked.res, 204); } // only one connector is listened to
      const parked = { res, timer: setTimeout(() => { if (this.#parked === parked) this.#parked = null; this.#lastSeen = this.#now(); send(res, 204); }, WAIT_MS) };
      this.#parked = parked;
      // A waiting connection that breaks means the connector stopped or lost the internet: offline at once, not after a delay.
      res.on('close', () => { if (this.#parked === parked && !res.writableEnded) { clearTimeout(parked.timer); this.#parked = null; this.#lastSeen = 0; } });
      return true;
    }
    if (req.method === 'POST' && step === 'taken') {
      const job = this.#job;
      if (!job || job.id !== id || job.taken) return send(res, 410, { error: 'Not wanted any more. Do not send it.' }), true;
      job.taken = true;
      job.afterTaken();
      return send(res, 200, { go: true }), true;
    }
    if (req.method === 'POST' && step === 'reply') {
      let r: any;
      try { r = JSON.parse(await readText(60_000_000)); } catch { return send(res, 400, { error: 'unreadable' }), true; }
      const job = this.#job;
      send(res, 200, {});
      if (!job || job.id !== id || !job.taken) return true; // too late: the request was already reported as not answered
      if (typeof r?.notSent === 'string') job.settle(new NotSent(r.notSent));
      else if (typeof r?.noReply === 'string') job.settle(new NoReply(r.noReply));
      else job.settle(null, r?.reply);
      return true;
    }
    return send(res, 404, { error: 'Not found' }), true;
  }
}

function send(res: http.ServerResponse, code: number, body?: unknown) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}
