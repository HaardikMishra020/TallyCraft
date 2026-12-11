// One request at a time, no retries, and silence while Tally is frozen (R1, R2, R6).
import http from 'node:http';
import { isFromCatalog, type TallyRequest } from './catalog.ts';

/** 'offline' only in server mode: the user's computer, where Tally is, is not connected (relay.ts). */
export type TallyState = 'ready' | 'blocked' | 'closed' | 'offline';
/** The way to Tally: straight to it on this computer (Transport), or through the connector (Relay). */
export type TallyLink = { readonly state: TallyState; send(request: TallyRequest): Promise<any> };

/** Nothing was sent. Safe to try again later. */
export class NotSent extends Error {}
/** The request went out and no usable reply came back. For a write, it may or may not have been saved. */
export class NoReply extends Error {}

const MESSAGES = {
  blocked: 'Tally has stopped replying. Look at Tally\'s screen and close any open message box.',
  closed: 'Tally is not running, or its HTTP server is turned off.',
};

export class Transport {
  state: TallyState = 'ready';
  #port: number;
  #timeout: number;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(port: number, timeoutMs = 20_000) {
    this.#port = port;
    this.#timeout = timeoutMs;
  }

  send(request: TallyRequest): Promise<any> {
    if (!isFromCatalog(request)) return Promise.reject(new TypeError('This request is not in the Tally catalogue'));
    return this.#queue(() => this.#send(request));
  }

  #queue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(job);
    this.#tail = run.catch(() => {});
    return run;
  }

  async #send(request: TallyRequest) {
    // After trouble, only this harmless check is sent until Tally answers it.
    if (this.state !== 'ready' && !(await this.#alive())) throw new NotSent(MESSAGES[this.state as 'blocked' | 'closed']);
    let body: string;
    try {
      body = await this.#http('POST', request.headers, request.body, this.#timeout);
    } catch (e) {
      this.#note(e);
      if (this.state === 'closed') throw new NotSent(MESSAGES.closed);
      throw new NoReply(MESSAGES.blocked);
    }
    try {
      return JSON.parse(body.replace(/^﻿/, ''));
    } catch {
      throw new NoReply('Tally sent a reply the app could not read.');
    }
  }

  async #alive() {
    try {
      await this.#http('GET', {}, '', Math.min(3000, this.#timeout));
      this.state = 'ready';
      return true;
    } catch (e) {
      this.#note(e);
      return false;
    }
  }

  // Only a refused connection proves that nothing reached Tally.
  #note(e: unknown) {
    const err = e as { code?: string; errors?: { code?: string }[] };
    this.state = err.code === 'ECONNREFUSED' ? 'closed' : 'blocked';
  }

  #http(method: string, headers: Record<string, string>, body: string, timeout: number): Promise<string> {
    const data = Buffer.from(body, 'utf8');
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: this.#port, method, agent: false,
        headers: method === 'POST' ? { 'content-type': 'application/json', ...headers, 'content-length': data.length } : {},
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', reject);
        res.on('close', () => { if (!res.complete) reject(new Error('reply was cut short')); });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      const timer = setTimeout(() => req.destroy(new Error('timed out')), timeout);
      req.on('close', () => clearTimeout(timer));
      req.on('error', reject);
      req.end(data);
    });
  }
}
