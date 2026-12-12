// Sign-in for server mode, where the app is reachable from the internet. Each person has an account: the owner's password is a scrypt
// hash in a file made on the site's first start or by `npm run set-password` on the server, so it can always be reset there; the others
// join by an invite from the owner, and their hashes are in the database. Sessions live in memory only: a restart signs everyone out.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { OWNER, type Knowledge } from './knowledge/db.ts';

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const MIN_PASSWORD = 12;
const COOKIE = 'tc_session';
const SESSION_MS = 7 * 864e5;
const LOCK_AFTER = 8, LOCK_MS = 15 * 60_000;
/** Behind a proxy every visitor has the same address, so besides each name there is a limit for all wrong passwords together. */
const LOCK_ALL_AFTER = 40;
export const INVITE_DAYS = 7;
const NAME = /^[a-z0-9][a-z0-9._-]{2,31}$/;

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
const matches = async (password: string, stored: { salt: Buffer; hash: Buffer } | null) =>
  !!stored && timingSafeEqual(await scrypt(password.slice(0, 1000), stored.salt, 32), stored.hash);
const inviteHash = (code: string) => createHash('sha256').update(code).digest('hex');
/** Sign-in names are kept in small letters, so "Asha" and "asha" are one person. */
export const nameOf = (typed: string) => typed.trim().toLowerCase();

export class SignIn {
  #stored: { salt: Buffer; hash: Buffer } | null;
  #file: string;
  #people: Knowledge;
  #sessions = new Map<string, { user: number; until: number }>();
  #failures: { name: string; at: number }[] = [];
  #now: () => number;
  /** Only while the owner has no password: shown in the app's log, used once to choose it on the site. */
  readonly setupCode: string | null;

  /**
   * The owner's password set on the site (the file) wins over a hidden setting (TALLY_CRAFT_PASSWORD_HASH). With neither, the app starts in
   * first-time setup: nothing but the setup page works until the code from the log and a new password are given.
   */
  constructor(file: string, people: Knowledge, now = Date.now, given?: string) {
    this.#file = file;
    this.#people = people;
    this.#now = now;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* not set on the site */ }
    if (text && !parse(text)) throw new Error(`${file} is not a password hash. Delete it to choose a new password.`);
    if (!text && given && !parse(given)) throw new Error('TALLY_CRAFT_PASSWORD_HASH is not a hash from npm run set-password -- --print');
    this.#stored = parse(text) ?? (given ? parse(given) : null);
    this.setupCode = this.#stored ? null : randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, '7').match(/.{4}/g)!.join('-');
  }

  get needsSetup() { return !this.#stored; }
  get ownerName() { return this.#people.people().find((p) => p.id === OWNER)!.name; }

  #start(user: number) {
    const id = randomBytes(32).toString('hex');
    this.#sessions.set(id, { user, until: this.#now() + SESSION_MS });
    this.#people.seen(user);
    return id;
  }

  async #save(user: number, password: string) {
    const hash = await hashPassword(password);
    if (user === OWNER) { savePassword(this.#file, hash); this.#stored = parse(hash); } else this.#people.setPassword(user, hash);
    for (const [id, s] of this.#sessions) if (s.user === user) this.#sessions.delete(id); // their other devices sign in again
  }

  /** First-time setup of the owner. A session ID, or the reason it was refused. */
  async setUp(code: string, password: string, again: string): Promise<{ session: string } | { problem: string }> {
    if (!this.setupCode || !this.needsSetup) return { problem: 'A password is already set. Sign in instead.' };
    if (this.lockedFor('')) return { problem: `Too many wrong codes. Try again in ${this.lockedFor('')} minutes.` };
    const typed = Buffer.from(code.trim().toUpperCase().padEnd(this.setupCode.length).slice(0, this.setupCode.length));
    if (!timingSafeEqual(typed, Buffer.from(this.setupCode))) { this.#failed(''); return { problem: 'That setup code is not right. It is in the app\'s log.' }; }
    const wrong = passwordProblem(password, again);
    if (wrong) return { problem: wrong };
    await this.#save(OWNER, password);
    return { session: this.#start(OWNER) };
  }

  async #passwordOk(user: number, password: string) {
    if (user === OWNER) return matches(password, this.#stored);
    return matches(password, parse(this.#people.personNamed(this.nameFor(user))?.password ?? ''));
  }
  nameFor(user: number) { return this.#people.people().find((p) => p.id === user)?.name ?? ''; }

  /** From Settings, while signed in. Signs out the person's other devices. */
  async change(user: number, current: string, next: string, again: string): Promise<{ session: string } | { problem: string }> {
    const name = this.nameFor(user);
    if (this.lockedFor(name)) return { problem: `Too many wrong passwords. Try again in ${this.lockedFor(name)} minutes.` };
    if (!(await this.#passwordOk(user, current))) { this.#failed(name); return { problem: 'Your current password is not right.' }; }
    const wrong = passwordProblem(next, again);
    if (wrong) return { problem: wrong };
    await this.#save(user, next);
    return { session: this.#start(user) };
  }

  #failed(name: string) { this.#failures.push({ name, at: this.#now() }); }
  /** Minutes to wait after repeated wrong passwords for this name, or for everyone after very many. */
  lockedFor(name: string) {
    const since = this.#now() - LOCK_MS;
    this.#failures = this.#failures.filter((f) => f.at > since);
    const mine = this.#failures.filter((f) => f.name === name);
    const first = mine.length >= LOCK_AFTER ? mine[0].at : this.#failures.length >= LOCK_ALL_AFTER ? this.#failures[0].at : 0;
    return first ? Math.ceil((first + LOCK_MS - this.#now()) / 60_000) : 0;
  }

  /** A new session ID, or null for a wrong name or password (the same answer, so names cannot be found out). */
  async attempt(typedName: string, password: string): Promise<string | null> {
    const name = nameOf(typedName);
    if (this.lockedFor(name) || this.needsSetup) return null;
    const person = this.#people.personNamed(name);
    const ok = person?.id === OWNER ? await matches(password, this.#stored) : await matches(password, parse(person?.password ?? '') ?? parse(DUMMY));
    if (!person || !ok) { this.#failed(name); return null; }
    return this.#start(person.id);
  }

  /** A link the owner gives to one person. Works once, for INVITE_DAYS days. Only its hash is kept. */
  invite() {
    const code = `tci_${randomBytes(24).toString('base64url')}`;
    this.#people.addInvite(inviteHash(code), INVITE_DAYS);
    return code;
  }
  inviteValid(code: string) { return /^tci_[\w-]{32}$/.test(code) && this.#people.inviteValid(inviteHash(code)); }

  /** The invited person chooses a sign-in name and password. */
  async join(code: string, typedName: string, password: string, again: string): Promise<{ session: string } | { problem: string }> {
    if (this.lockedFor('')) return { problem: `Too many tries. Try again in ${this.lockedFor('')} minutes.` };
    if (!this.inviteValid(code)) { this.#failed(''); return { problem: 'This invite has been used, cancelled or has run out. Ask for a new one.' }; }
    const name = nameOf(typedName);
    if (!NAME.test(name)) return { problem: 'Use 3 to 32 small letters, digits, dots, dashes or underscores for your sign-in name, starting with a letter or digit.' };
    if (this.#people.personNamed(name)) return { problem: 'That sign-in name is taken. Choose another.' };
    const wrong = passwordProblem(password, again);
    if (wrong) return { problem: wrong };
    const id = this.#people.join(inviteHash(code), name, await hashPassword(password));
    if (id === null) return { problem: 'This invite has been used, cancelled or has run out. Ask for a new one.' };
    return { session: this.#start(id) };
  }

  /** Signs the person out everywhere. The caller deletes their files; the database forgets them. */
  remove(user: number) {
    this.#people.removePerson(user);
    for (const [id, s] of this.#sessions) if (s.user === user) this.#sessions.delete(id);
  }

  /** Who this browser is signed in as, or null. */
  userOf(cookieHeader: string | undefined): number | null {
    const id = sessionOf(cookieHeader);
    const s = id ? this.#sessions.get(id) : undefined;
    if (!id || !s) return null;
    if (s.until < this.#now()) { this.#sessions.delete(id); return null; }
    return s.user;
  }

  signOut(cookieHeader: string | undefined) {
    const id = sessionOf(cookieHeader);
    if (id) this.#sessions.delete(id);
  }

  cookie(id: string) { return `${COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`; }
  static cleared = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

/** Checked against when a name is not known, so a wrong name takes as long as a wrong password. */
const DUMMY = `scrypt:${'0'.repeat(32)}:${'0'.repeat(64)}`;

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
<form method="post" action="/auth/sign-in"><label for="name">Sign-in name</label>
<input id="name" name="name" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus>
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<button>Sign in</button></form>`, problem);
}

export function setupPage(problem = '') {
  return shell('Set up', `<p>Choose the owner's password for this site. You sign in as <b>owner</b>. The setup code is in the app's log; it works once.</p>
<form method="post" action="/auth/setup"><label for="code">Setup code</label>
<input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" required autofocus>
<label for="password">New password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>
<small>At least ${MIN_PASSWORD} characters. Use it nowhere else.</small>
<label for="again">The same again</label><input id="again" name="again" type="password" autocomplete="new-password" required>
<button>Set password and sign in</button></form>`, problem);
}

/** The page an invite link opens. The code travels in the form, not the address, once the page is shown. */
export function joinPage(code: string, problem = '', valid = true) {
  if (!valid) return shell('Invite', '<p>This invite has been used, cancelled or has run out. Ask the person who sent it for a new one.</p>', problem);
  return shell('Join', `<p>You were invited to use Tally Craft. Choose how you will sign in. Each person reaches their own Tally, through the connector on their computer.</p>
<form method="post" action="/auth/join"><input type="hidden" name="code" value="${esc(code)}">
<label for="name">Sign-in name</label><input id="name" name="name" autocomplete="username" autocapitalize="none" spellcheck="false" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{2,31}" required autofocus>
<small>3 to 32 letters, digits, dots, dashes or underscores.</small>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" required>
<small>At least ${MIN_PASSWORD} characters. Use it nowhere else.</small>
<label for="again">The same again</label><input id="again" name="again" type="password" autocomplete="new-password" required>
<button>Join and sign in</button></form>`, problem);
}
