// Keeps the AI key on disk, encrypted by Windows so that only this Windows user can read it. It never goes to the browser or a log.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SHELL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const script = (what: 'Protect' | 'Unprotect') => `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; `
  + `$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); `
  + `[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${what}($b,$null,'CurrentUser')))`;

/** The value goes in through stdin, because other programs can see a command line. */
const windows = (what: 'Protect' | 'Unprotect', base64: string) => new Promise<string>((resolve, reject) => {
  const p = execFile(SHELL, ['-NoProfile', '-NonInteractive', '-Command', script(what)], { timeout: 20_000, windowsHide: true },
    (e, out) => (e || !out ? reject(new Error('Windows could not protect the AI key')) : resolve(out)));
  p.stdin!.on('error', () => {});
  p.stdin!.end(base64);
});

export class KeyStore {
  #file: string;
  #key: string | null = null;
  constructor(file: string) { this.#file = file; }

  get saved() { return fs.existsSync(this.#file); }

  async get(): Promise<string | null> {
    if (!this.saved) return null;
    this.#key ??= Buffer.from(await windows('Unprotect', fs.readFileSync(this.#file, 'utf8')), 'base64').toString('utf8');
    return this.#key;
  }
  async set(key: string) {
    const sealed = await windows('Protect', Buffer.from(key, 'utf8').toString('base64'));
    fs.mkdirSync(path.dirname(this.#file), { recursive: true });
    fs.writeFileSync(this.#file, sealed);
    this.#key = key;
  }
  clear() {
    this.#key = null;
    fs.rmSync(this.#file, { force: true });
  }
}

/**
 * Server mode: the key is a plain file on the server, readable only by the app's user. It is saved from Settings (over HTTPS, after
 * signing in), or comes from a hidden setting. Windows encryption is not available there.
 */
export class ServerKeyFile {
  #file: string;
  #given: string | undefined;
  /** The name of the server setting `given` came from, for messages. */
  readonly setting: string;
  /** `given` comes from a hidden container setting, used while no key is saved. */
  constructor(file: string, given?: string, setting = 'the server settings') { this.#file = file; this.#given = given || undefined; this.setting = setting; }

  get saved() { return !!this.#given || fs.existsSync(this.#file); }
  /** The key in use comes from the server's settings, not from the page: it can be replaced here, but not removed. */
  get fromSetting() { return !!this.#given && !fs.existsSync(this.#file); }
  get file() { return this.#file; }

  async get(): Promise<string | null> {
    if (!fs.existsSync(this.#file)) return this.#given ?? null;
    if (process.platform !== 'win32' && (fs.statSync(this.#file).mode & 0o077)) {
      throw new KeyFileOpen(`Other users on the server can read ${this.#file}. Run: chmod 600 ${this.#file}`);
    }
    return fs.readFileSync(this.#file, 'utf8').trim() || null;
  }
  /** The saved one wins over a hidden setting. */
  async set(key: string): Promise<void> {
    fs.mkdirSync(path.dirname(this.#file), { recursive: true });
    fs.writeFileSync(this.#file, key, { mode: 0o600 });
    fs.chmodSync(this.#file, 0o600);
  }
  clear() {
    if (this.fromSetting) throw new KeyFileOpen(`This key is set in the server's settings (${this.setting}), so it cannot be removed here. Save a new key here to replace it, or remove that setting on the server.`);
    fs.rmSync(this.#file, { force: true });
  }
}
export class KeyFileOpen extends Error {}
