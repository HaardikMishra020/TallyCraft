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
