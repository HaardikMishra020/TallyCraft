// Approvals and their results, one JSON line each. Holds no names of parties, amounts or narrations.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type LogEvent = 'approved' | 'posted' | 'refused' | 'exception' | 'unknown' | 'mismatch' | 'not sent' | 'checked by user';
export type LogEntry = {
  time: string; user: string; company: string; action: string; recordId: string; event: LogEvent; voucher?: string;
};

export class ApprovalLog {
  #file: string;
  constructor(file: string) {
    this.#file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }

  /** Throws if the line cannot be saved, so nothing is posted without a record of it. */
  add(e: Omit<LogEntry, 'time' | 'user'>) {
    const entry: LogEntry = { time: new Date().toISOString(), user: os.userInfo().username, ...e };
    const fd = fs.openSync(this.#file, 'a');
    try { fs.writeSync(fd, JSON.stringify(entry) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }

  entries(): LogEntry[] {
    if (!fs.existsSync(this.#file)) return [];
    return fs.readFileSync(this.#file, 'utf8').split('\n').flatMap((l) => {
      try { return l ? [JSON.parse(l) as LogEntry] : []; } catch { return []; }
    });
  }

  /** Approved, but never confirmed either way. */
  unresolved(): LogEntry[] {
    const last = new Map(this.entries().map((e) => [e.recordId, e]));
    return [...last.values()].filter((e) => e.event === 'approved' || e.event === 'unknown');
  }
}
