// Sign-in for server mode, where the app is reachable from the internet. One password, kept as a scrypt hash in a file made by
// `npm run set-password` on the server itself. Sessions live in memory only: a restart signs everyone out, and nothing is stored.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const MIN_PASSWORD = 12;
const COOKIE = 'tc_session';
const SESSION_MS = 7 * 864e5;
const LOCK_AFTER = 8, LOCK_MS = 15 * 60_000;

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString('hex')}:${(await scrypt(password, salt, 32)).toString('hex')}`;
}

export function savePassword(file: string, hash: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, hash + '\n', { mode: 0o600 });
}

const parse = (text: string) => {
  const [kind, salt, hash] = text.trim().split(':');
  return kind === 'scrypt' && /^[0-9a-f]{32}$/.test(salt ?? '') && /^[0-9a-f]{64}$/.test(hash ?? '') ? { salt: Buffer.from(salt, 'hex'), hash: Buffer.from(hash, 'hex') } : null;
};

export class SignIn {
  #stored: { salt: Buffer; hash: Buffer } | null;
  #file: string;
  #sessions = new Map<string, number>();
  #failures: number[] = [];
  #now: () => number;
  /** Only while no password is set: shown in the app's log, used once to choose the password on the site. */
  readonly setupCode: string | null;

  /**
   * The password set on the site (the file) wins over a hidden setting (TALLY_CRAFT_PASSWORD_HASH). With neither, the app starts in
   * first-time setup: nothing but the setup page works until the code from the log and a new password are given.
   */
  constructor(file: string, now = Date.now, given?: string) {
    this.#file = file;
    this.#now = now;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* not set on the site */ }
    if (text && !parse(text)) throw new Error(`${file} is not a password hash. Delete it to choose a new password.`);
    if (!text && given && !parse(given)) throw new Error('TALLY_CRAFT_PASSWORD_HASH is not a hash from npm run set-password -- --print');
    this.#stored = parse(text) ?? (given ? parse(given) : null);
    this.setupCode = this.#stored ? null : randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, '7').match(/.{4}/g)!.join('-');
  }

  get needsSetup() { return !this.#stored; }

  async #matches(password: string) {
    if (!this.#stored) return false;
    return timingSafeEqual(await scrypt(password.slice(0, 1000), this.#stored.salt, 32), this.#stored.hash);
  }

  #start() {
    const id = randomBytes(32).toString('hex');
    this.#sessions.set(id, this.#now() + SESSION_MS);
    return id;
  }

  async #save(password: string) {
    const hash = await hashPassword(password);
    savePassword(this.#file, hash);
    this.#stored = parse(hash);
    this.#sessions.clear(); // every other device has to sign in again
  }

  /** First-time setup. A session ID, or the reason it was refused. */
  async setUp(code: string, password: string, again: string): Promise<{ session: string } | { problem: string }> {
    if (!this.setupCode || !this.needsSetup) return { problem: 'A password is already set. Sign in instead.' };
    if (this.lockedFor) return { problem: `Too many wrong codes. Try again in ${this.lockedFor} minutes.` };
    const typed = Buffer.from(code.trim().toUpperCase().padEnd(this.setupCode.length).slice(0, this.setupCode.length));
    if (!timingSafeEqual(typed, Buffer.from(this.setupCode))) { this.#failures.push(this.#now()); return { problem: 'That setup code is not right. It is in the app\'s log.' }; }
    const wrong = passwordProblem(password, again);
    if (wrong) return { problem: wrong };
    await this.#save(password);
    return { session: this.#start() };
  }

  /** From Settings, while signed in. Signs out every other device. */
  async change(current: string, next: string, again: string): Promise<{ session: string } | { problem: string }> {
    if (this.lockedFor) return { problem: `Too many wrong passwords. Try again in ${this.lockedFor} minutes.` };
    if (!(await this.#matches(current))) { this.#failures.push(this.#now()); return { problem: 'Your current password is not right.' }; }
    const wrong = passwordProblem(next, again);
    if (wrong) return { problem: wrong };
    await this.#save(next);
    return { session: this.#start() };
  }

  /** After repeated wrong passwords, everyone waits. There is one user, and behind a proxy every visitor has the same address. */
  get lockedFor() {
    const since = this.#now() - LOCK_MS;
    this.#failures = this.#failures.filter((t) => t > since);
    return this.#failures.length >= LOCK_AFTER ? Math.ceil((this.#failures[0] + LOCK_MS - this.#now()) / 60_000) : 0;
  }

  /** A new session ID, or null for a wrong password. */
  async attempt(password: string): Promise<string | null> {
    if (this.lockedFor || this.needsSetup) return null;
    if (!(await this.#matches(password))) { this.#failures.push(this.#now()); return null; }
    return this.#start();
  }

  signedIn(cookieHeader: string | undefined) {
    const id = sessionOf(cookieHeader);
    const until = id ? this.#sessions.get(id) : undefined;
    if (!id || !until) return false;
    if (until < this.#now()) { this.#sessions.delete(id); return false; }
    return true;
  }

  signOut(cookieHeader: string | undefined) {
    const id = sessionOf(cookieHeader);
    if (id) this.#sessions.delete(id);
  }

  cookie(id: string) { return `${COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`; }
  static cleared = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

function sessionOf(header: string | undefined) {
  for (const part of (header ?? '').split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === COOKIE && /^[0-9a-f]{64}$/.test(v ?? '')) return v;
  }
  return null;
}

export function passwordProblem(password: string, again: string) {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password !== again) return 'The two passwords are not the same.';
  return '';
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f1fa;color:#2a1433;font:16px/1.5 system-ui,sans-serif}
main{width:min(22rem,calc(100vw - 2rem));background:#fff;border:1px solid #e3dcef;border-radius:14px;padding:1.75rem}
h1{margin:0 0 .25rem;font-size:1.5rem;color:#5c1a5e}p{margin:0 0 1.25rem;color:#5d4a66}
label{display:block;font-weight:600;margin:.9rem 0 .35rem}label:first-of-type{margin-top:0}
input{box-sizing:border-box;width:100%;font:inherit;padding:.65rem .75rem;border:1px solid #b9a8c6;border-radius:8px}
input:focus{outline:3px solid #c99bd0;outline-offset:1px}button{margin-top:1.25rem;width:100%;font:inherit;font-weight:700;padding:.7rem;border:0;border-radius:8px;background:#5c1a5e;color:#fff;cursor:pointer}
.bad{margin:1rem 0 0;padding:.6rem .75rem;border-radius:8px;background:#fdecec;color:#8a1c1c}small{display:block;color:#5d4a66;margin-top:.3rem}`;

const shell = (title: string, inner: string, problem: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · Tally Craft</title><meta name="robots" content="noindex">
<style>${STYLE}</style></head><body><main><h1>Tally Craft</h1>${inner}${problem ? `<p class="bad" role="alert">${esc(problem)}</p>` : ''}</main></body></html>`;

/** Plain pages with no script, so they work before anything else is allowed to load. */
export function signInPage(problem = '') {
  return shell('Sign in', `<p>Sign in to reach your Tally.</p>
<form method="post" action="/auth/sign-in"><label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button>Sign in</button></form>`, problem);
}

export function setupPage(problem = '') {
  return shell('Set up', `<p>Choose the password for this site. The setup code is in the app's log; it works once.</p>
<form method="post" action="/auth/setup"><label for="code">Setup code</label>
<input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" required autofocus>
<label for="password">New password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>
<small>At least ${MIN_PASSWORD} characters. Use it nowhere else.</small>
<label for="again">The same again</label><input id="again" name="again" type="password" autocomplete="new-password" required>
<button>Set password and sign in</button></form>`, problem);
}
