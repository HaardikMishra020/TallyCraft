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

export class SignIn {
  #hash: Buffer; #salt: Buffer;
  #sessions = new Map<string, number>();
  #failures: number[] = [];
  #now: () => number;

  /**
   * The hash comes from a hidden setting (TALLY_CRAFT_PASSWORD_HASH) or else the file. Throws when neither holds one,
   * so the app does not start unprotected.
   */
  constructor(file: string, now = Date.now, given?: string) {
    let text = given ?? '';
    if (!given) try { text = fs.readFileSync(file, 'utf8').trim(); } catch { /* reported below */ }
    const [kind, salt, hash] = text.split(':');
    if (kind !== 'scrypt' || !/^[0-9a-f]{32}$/.test(salt ?? '') || !/^[0-9a-f]{64}$/.test(hash ?? '')) {
      throw new Error(given ? 'TALLY_CRAFT_PASSWORD_HASH is not a hash from npm run set-password -- --print'
        : `No sign-in password is set. Run: npm run set-password   (it writes ${file}), or set TALLY_CRAFT_PASSWORD_HASH`);
    }
    this.#salt = Buffer.from(salt, 'hex');
    this.#hash = Buffer.from(hash, 'hex');
    this.#now = now;
  }

  /** After repeated wrong passwords, everyone waits. There is one user, and behind a proxy every visitor has the same address. */
  get lockedFor() {
    const since = this.#now() - LOCK_MS;
    this.#failures = this.#failures.filter((t) => t > since);
    return this.#failures.length >= LOCK_AFTER ? Math.ceil((this.#failures[0] + LOCK_MS - this.#now()) / 60_000) : 0;
  }

  /** A new session ID, or null for a wrong password. */
  async attempt(password: string): Promise<string | null> {
    if (this.lockedFor) return null;
    const ok = timingSafeEqual(await scrypt(password.slice(0, 1000), this.#salt, 32), this.#hash);
    if (!ok) { this.#failures.push(this.#now()); return null; }
    const id = randomBytes(32).toString('hex');
    this.#sessions.set(id, this.#now() + SESSION_MS);
    return id;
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

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A plain page with no script, so it works before anything else is allowed to load. */
export function signInPage(problem = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · Tally Craft</title><meta name="robots" content="noindex"><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f1fa;color:#2a1433;font:16px/1.5 system-ui,sans-serif}
main{width:min(22rem,calc(100vw - 2rem));background:#fff;border:1px solid #e3dcef;border-radius:14px;padding:1.75rem}
h1{margin:0 0 .25rem;font-size:1.5rem;color:#5c1a5e}p{margin:0 0 1.25rem;color:#5d4a66}
label{display:block;font-weight:600;margin-bottom:.35rem}input{box-sizing:border-box;width:100%;font:inherit;padding:.65rem .75rem;border:1px solid #b9a8c6;border-radius:8px}
input:focus{outline:3px solid #c99bd0;outline-offset:1px}button{margin-top:1rem;width:100%;font:inherit;font-weight:700;padding:.7rem;border:0;border-radius:8px;background:#5c1a5e;color:#fff;cursor:pointer}
.bad{margin:1rem 0 0;padding:.6rem .75rem;border-radius:8px;background:#fdecec;color:#8a1c1c}
</style></head><body><main><h1>Tally Craft</h1><p>Sign in to reach your Tally.</p>
<form method="post" action="/auth/sign-in"><label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button>Sign in</button></form>${problem ? `<p class="bad" role="alert">${esc(problem)}</p>` : ''}</main></body></html>`;
}
