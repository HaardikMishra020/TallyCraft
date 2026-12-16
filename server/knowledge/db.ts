// The app's one database file: what the bank import learned from the person's own decisions, and their rules. Tally holds the books.
// It never holds statements, full narrations, balances, references, account numbers or keys. Decisions are only ever added; an undo
// is a new decision. Knowledge is worked out from them when needed (learn.ts), so nothing derived is stored, except the vectors for finding
// ledgers by meaning (meaning_sets, meaning_vectors), which are numbers made from Tally's own names and narrations, never the text.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getLoadablePath } from 'sqlite-vec';
import type { Layout, LayoutSource } from '../bank/layouts.ts';
import type { Columns } from '../bank/lines.ts';
import type { BankType, Rule } from '../bank/suggest.ts';
import type { Decision, Source } from './learn.ts';

/** Each step runs once, in order, and is never changed after release: add a new one instead. */
const MIGRATIONS = [
  `create table meta (name text primary key, value text not null);
   create table users (id integer primary key, name text not null unique, created integer not null);
   create table books (
     id integer primary key, user_id integer not null references users(id), company_guid text not null, company_name text not null default '',
     unique (user_id, company_guid));
   create table decisions (
     id integer primary key, book_id integer not null references books(id), at integer not null,
     source text not null check (source in ('posted', 'history', 'undo')),
     draft_id text unique, undoes integer references decisions(id),
     bank_guid text not null, key text not null, direction text not null check (direction in ('in', 'out')),
     type text not null check (type in ('Receipt', 'Payment', 'Contra')), ledger_guid text not null, ledger_name text not null,
     suggested_guid text not null default '', suggested_how text not null default '',
     paise integer not null check (paise > 0), day integer not null check (day between 1 and 31));
   create index decisions_by_key on decisions (book_id, key);
   create table rules (
     book_id integer not null references books(id), contains text not null, ledger_guid text not null, ledger_name text not null,
     created integer not null, primary key (book_id, contains));`,
  // The entry's own date, so that a past voucher read from Tally is not learned again on top of the line that posted it; and whether the
  // app was sure enough to tick the line, so that it can count how often its sure lines were changed.
  `alter table decisions add column entry_date text not null default '';
   alter table decisions add column sure_enough integer not null default 0;`,
  // Statement layouts each person confirmed by reading a file cleanly with them: the heading row's fingerprint and the columns.
  // They belong to the person, not a company: a bank's download looks the same in every company.
  `create table layouts (
     id integer primary key, user_id integer not null references users(id), fingerprint text not null, bank text not null default '',
     columns text not null, source text not null check (source in ('person', 'ai', 'built-in')),
     times integer not null default 0, first_used integer not null, last_used integer not null,
     unique (user_id, fingerprint));`,
  // Accounts on the server. The owner (user 1) keeps the password in the sign-in file, so `npm run set-password` can always reset it;
  // everyone else's scrypt hash is here. An invite is kept as the hash of its code, and works once.
  `alter table users add column password text not null default '';
   alter table users add column last_seen integer not null default 0;
   create table invites (
     id integer primary key, code_hash text not null unique, made integer not null, expires integer not null,
     used_by integer references users(id) on delete set null);`,
  // Knowledge shared once 3 people agree is worked out from everyone's own (shared.ts), so nothing shared is stored, and it holds no names.
  // A decision now says what kind of ledger it went to; the owner can take a shared layout or payee out of use.
  `alter table decisions add column kind text not null default '';
   create table shared_removed (
     id integer primary key, what text not null check (what in ('layout', 'payee')), key text not null, removed integer not null,
     unique (what, key));`,
  // Bank reconciliation (server/reconcile/): a run is one statement file of one bank ledger, known by the fingerprint of its rows, never the
  // rows themselves. The audit trail is only added to: each suggestion, its evidence from Tally's own books, and what the person decided.
  `create table recon_runs (
     id integer primary key, book_id integer not null references books(id), bank_guid text not null, fingerprint text not null,
     period_from text not null, period_to text not null, started integer not null, closed integer,
     unique (book_id, bank_guid, fingerprint));
   create table recon_trail (
     id integer primary key, run_id integer not null references recon_runs(id), at integer not null,
     item text not null, category text not null, method text not null default '', confidence text not null default '',
     proposal text not null default '', evidence text not null default '',
     decision text not null check (decision in ('suggested', 'accepted', 'changed', 'rejected', 'posted', 'failed', 'cleared', 'pending', 'closed')),
     detail text not null default '');
   create index recon_trail_by_run on recon_trail (run_id, item);`,
  // Ledgers by meaning (server/assistant/meaning.ts): one set of vectors per person, company and embedding model, made from Tally's own names
  // and narrations. Only the vectors and the GUID of the ledger or item each belongs to are kept, never the text. `stamp` tells when the
  // ledgers changed. Plain tables, so the file opens without the sqlite-vec extension; it is only needed to compare.
  `create table meaning_sets (
     id integer primary key, book_id integer not null references books(id), model text not null, stamp text not null, built integer not null,
     unique (book_id, model));
   create table meaning_vectors (
     set_id integer not null references meaning_sets(id) on delete cascade, ref text not null,
     kind text not null check (kind in ('ledger', 'item')), source text not null check (source in ('name', 'narration')), v blob not null);
   create index meaning_vectors_by_set on meaning_vectors (set_id);`,
  // What happened while reconciling, step by step (reconcile/steps.ts): the workflow's steps and each turn of the AI agent, with how long each
  // took and the tokens the provider counted. The app's own words only: never what the AI typed, the words it searched for, or a narration.
  `create table recon_steps (
     id integer primary key, run_id integer not null references recon_runs(id), at integer not null,
     kind text not null check (kind in ('workflow', 'ai')), row integer, step text not null, tool text not null, provider text not null,
     model text not null, count integer, ms integer not null, tokens_in integer, tokens_out integer, outcome text not null);
   create index recon_steps_by_run on recon_steps (run_id, id);`,
  // The Playground's workflows (server/playground/): each person's own, as the JSON of workflow.ts, checked before it is saved. How a workflow
  // settles an item, never a statement, a company or anything read from Tally: runs are not kept.
  `create table playground_workflows (
     id integer primary key, user_id integer not null references users(id), name text not null, body text not null,
     created integer not null, updated integer not null);
   create index playground_workflows_by_user on playground_workflows (user_id, updated);`,
];

/** One person's knowledge (`Knowledge.as`). */
export type Mine = ReturnType<Knowledge['as']>;
export type Person = { id: number; name: string; created: number; lastSeen: number };
export type Invite = { id: number; made: number; expires: number };
/** A Playground workflow as listed (server/playground/routes.ts). */
export type SavedWorkflow = { id: number; name: string; created: number; updated: number };

/** The one person of the laptop version, and of the server until it has accounts. */
export const OWNER = 1;
export type NewDecision = Omit<Decision, 'id' | 'at' | 'undoes'> & { draftId: string; bankGuid: string; at?: number };
/** A step as kept: `at` is when it happened (reconcile/steps.ts). */
export type SavedStep = StepRecord & { id: number; at: number };
type StepRecord = import('../reconcile/steps.ts').Step;
type Step = StepRecord & { at?: number };
const stepOf = (r: any): SavedStep => ({
  id: Number(r.id), at: Number(r.at), kind: r.kind, row: r.row == null ? null : Number(r.row), step: r.step, tool: r.tool, provider: r.provider, model: r.model,
  count: r.count == null ? null : Number(r.count), ms: Number(r.ms), tokensIn: r.tokens_in == null ? null : Number(r.tokens_in), tokensOut: r.tokens_out == null ? null : Number(r.tokens_out), outcome: r.outcome,
});
export type ReconRun = { id: number; bankGuid: string; fingerprint: string; periodFrom: string; periodTo: string; started: number; closed: number | null };
export type TrailDecision = 'suggested' | 'accepted' | 'changed' | 'rejected' | 'posted' | 'failed' | 'cleared' | 'pending' | 'closed';
/** One step of the audit trail. `item` is "row:N" for a statement line or "tally:GUID" for an entry in Tally. Evidence holds Tally's own data only. */
export type NewTrail = { item: string; category: string; method?: string; confidence?: string; proposal?: unknown; evidence?: string; decision: TrailDecision; detail?: string };
export type Trail = Omit<NewTrail, 'proposal'> & { id: number; at: number; proposal: unknown };
export type MeaningRow = { ref: string; kind: 'ledger' | 'item'; source: 'name' | 'narration'; v: Float32Array };
/** How close each ledger or item is: 1 - the smallest cosine distance of any of its vectors. */
export type Closeness = { ref: string; kind: 'ledger' | 'item'; score: number };
const DAY = 864e5;

export class Knowledge {
  #db: DatabaseSync;
  #file: string;
  #now: () => number;
  #keep: number;
  /** Whether sqlite-vec loaded, so that vectors can be compared. Without it, finding by meaning is off. */
  readonly vectors: boolean;

  constructor(file: string, o: { now?: () => number; keepBackups?: number; rulesFile?: string } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.#file = file;
    this.#now = o.now ?? Date.now;
    this.#keep = o.keepBackups ?? 3;
    this.#db = new DatabaseSync(file, { enableForeignKeyConstraints: true, allowExtension: true });
    this.vectors = false;
    try {
      // sqlite-vec, from its npm package's own build for this platform; loading anything else is refused from here on.
      try { this.#db.loadExtension(getLoadablePath()); this.vectors = true; } catch { /* another platform: finding by meaning stays off */ }
      this.#db.enableLoadExtension(false);
      this.#db.exec('pragma journal_mode = wal; pragma busy_timeout = 3000;');
      this.#migrate();
      if (o.rulesFile) this.#importRules(o.rulesFile);
    } catch (e) { this.#db.close(); throw e; } // a file left open cannot be replaced or deleted on Windows
  }

  #migrate() {
    const at = Number((this.#db.prepare('pragma user_version').get() as { user_version: number }).user_version);
    if (at > MIGRATIONS.length) throw new Error(`${this.#file} was made by a newer version of Tally Craft. Update the app.`);
    for (let i = at; i < MIGRATIONS.length; i++) {
      this.#tx(() => {
        this.#db.exec(MIGRATIONS[i]);
        if (i === 0) this.#db.prepare('insert into users (id, name, created) values (?, ?, ?)').run(OWNER, 'owner', this.#now());
        this.#db.exec(`pragma user_version = ${i + 1}`);
      });
    }
  }

  #tx<T>(f: () => T): T {
    this.#db.exec('begin immediate');
    try { const r = f(); this.#db.exec('commit'); return r; } catch (e) { this.#db.exec('rollback'); throw e; }
  }

  #meta(name: string) { return (this.#db.prepare('select value from meta where name = ?').get(name) as { value: string } | undefined)?.value; }
  #setMeta(name: string, value: string) { this.#db.prepare('insert into meta (name, value) values (?, ?) on conflict (name) do update set value = excluded.value').run(name, value); }

  /** The rules once kept in data/bank-rules.json are moved in on first start. The file is left as it was. */
  #importRules(file: string) {
    if (this.#meta('rules-imported') || !fs.existsSync(file)) return;
    let all: Record<string, Rule[]> = {};
    try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }
    this.#tx(() => {
      for (const [guid, rules] of Object.entries(all)) {
        if (!Array.isArray(rules)) continue;
        for (const r of rules) if (typeof r?.contains === 'string' && typeof r.ledgerGuid === 'string') this.#putRule(guid, r);
      }
      this.#setMeta('rules-imported', String(this.#now()));
    });
  }

  /** A person with their own knowledge. Until the server has accounts, only the owner exists. */
  addUser(name: string): number {
    return Number(this.#db.prepare('insert into users (name, created) values (?, ?)').run(name, this.#now()).lastInsertRowid);
  }

  /** The person + Tally company that knowledge belongs to. */
  book(companyGuid: string, companyName = '', user = OWNER): number {
    this.#db.prepare('insert into books (user_id, company_guid, company_name) values (?, ?, ?) on conflict (user_id, company_guid) do nothing').run(user, companyGuid, companyName);
    if (companyName) this.#db.prepare('update books set company_name = ? where user_id = ? and company_guid = ?').run(companyName, user, companyGuid);
    return Number((this.#db.prepare('select id from books where user_id = ? and company_guid = ?').get(user, companyGuid) as { id: number }).id);
  }

  rules(companyGuid: string, user = OWNER): Rule[] {
    return this.#db.prepare(`select r.contains, r.ledger_guid as ledgerGuid, r.ledger_name as ledgerName from rules r join books b on b.id = r.book_id
      where b.user_id = ? and b.company_guid = ? order by r.contains`).all(user, companyGuid) as Rule[];
  }
  #putRule(companyGuid: string, r: Rule, user = OWNER) {
    this.#db.prepare(`insert into rules (book_id, contains, ledger_guid, ledger_name, created) values (?, ?, ?, ?, ?)
      on conflict (book_id, contains) do update set ledger_guid = excluded.ledger_guid, ledger_name = excluded.ledger_name`)
      .run(this.book(companyGuid, '', user), r.contains, r.ledgerGuid, r.ledgerName, this.#now());
  }
  saveRule(companyGuid: string, r: Rule, user = OWNER) { this.#putRule(companyGuid, r, user); }
  deleteRule(companyGuid: string, contains: string, user = OWNER) {
    this.#db.prepare('delete from rules where book_id = ? and contains = ?').run(this.book(companyGuid, '', user), contains);
  }

  /** Adds decisions. A posted line is learned once: the same draft again is ignored. Returns how many were added. */
  record(companyGuid: string, list: NewDecision[], user = OWNER): number {
    const add = this.#db.prepare(`insert into decisions (book_id, at, source, draft_id, bank_guid, key, direction, type, ledger_guid, ledger_name,
      suggested_guid, suggested_how, paise, day, entry_date, sure_enough, kind) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (draft_id) do nothing`);
    return this.#tx(() => {
      const book = this.book(companyGuid, '', user);
      let n = 0;
      for (const d of list) {
        n += Number(add.run(book, d.at ?? this.#now(), d.source, d.draftId || null, d.bankGuid, d.key, d.direction, d.type, d.ledgerGuid, d.ledgerName,
          d.suggestedGuid, d.suggestedHow, d.paise, d.day, d.entryDate, d.sureEnough ? 1 : 0, d.kind ?? '').changes);
      }
      return n;
    });
  }

  decisions(companyGuid: string, user = OWNER): Decision[] {
    return this.#decisionRows('where b.user_id = ? and b.company_guid = ?', user, companyGuid).map(({ book: _b, user: _u, company: _c, ...d }) => d);
  }
  #decisionRows(where: string, ...args: (string | number)[]) {
    const rows = this.#db.prepare(`select d.id, d.at, d.source, d.undoes, d.key, d.direction, d.type, d.ledger_guid as ledgerGuid, d.ledger_name as ledgerName,
      d.suggested_guid as suggestedGuid, d.suggested_how as suggestedHow, d.paise, d.day, d.entry_date as entryDate, d.sure_enough as sureEnough, d.kind,
      b.id as book, b.user_id as user, b.company_guid as company
      from decisions d join books b on b.id = d.book_id ${where} order by d.id`).all(...args) as any[];
    return rows.map((r) => ({
      ...r, id: Number(r.id), at: Number(r.at), undoes: r.undoes == null ? null : Number(r.undoes), source: r.source as Source, type: r.type as BankType,
      paise: Number(r.paise), day: Number(r.day), sureEnough: !!r.sureEnough, book: Number(r.book), user: Number(r.user), company: String(r.company),
    })) as (Decision & { book: number; user: number; company: string })[];
  }

  /** Everyone's decisions that say a kind, by person and company, for working out shared payees. Only shared.ts reads these. */
  everyonesKinds() {
    const books = new Map<number, { user: number; company: string; decisions: Decision[] }>();
    // Undo rows say no kind, so they are read too: an undone decision must not count.
    for (const { book, user, company, ...d } of this.#decisionRows("where d.kind <> '' or d.source = 'undo'")) {
      let b = books.get(book);
      if (!b) books.set(book, b = { user, company, decisions: [] });
      b.decisions.push(d);
    }
    return [...books.values()];
  }
  /** Everyone's layouts, for working out shared ones. */
  everyonesLayouts(): { user: number; fingerprint: string; bank: string; columns: string }[] {
    return (this.#db.prepare('select user_id as user, fingerprint, bank, columns from layouts').all() as any[]).map((r) => ({ ...r, user: Number(r.user) }));
  }
  sharedRemoved(): { what: 'layout' | 'payee'; key: string; removed: number }[] {
    return (this.#db.prepare('select what, key, removed from shared_removed order by removed desc').all() as any[]).map((r) => ({ ...r, removed: Number(r.removed) }));
  }
  /** The owner takes a shared layout or payee out of use, or puts it back. People's own knowledge is not touched. */
  removeShared(what: 'layout' | 'payee', key: string) {
    this.#db.prepare('insert into shared_removed (what, key, removed) values (?, ?, ?) on conflict (what, key) do nothing').run(what, key, this.#now());
  }
  restoreShared(what: 'layout' | 'payee', key: string) { this.#db.prepare('delete from shared_removed where what = ? and key = ?').run(what, key); }

  /** Cancels decisions of this person and company by adding an undo for each. An undo can itself be undone. Returns how many were added. */
  undo(companyGuid: string, ids: number[], user = OWNER): number {
    const add = this.#db.prepare(`insert into decisions (book_id, at, source, undoes, bank_guid, key, direction, type, ledger_guid, ledger_name, paise, day, entry_date)
      select book_id, ?, 'undo', id, bank_guid, key, direction, type, ledger_guid, ledger_name, paise, day, entry_date from decisions where id = ? and book_id = ?`);
    return this.#tx(() => {
      const book = this.book(companyGuid, '', user);
      return ids.reduce((n, id) => n + Number(add.run(this.#now(), id, book).changes), 0);
    });
  }

  /** The run of one statement file of a bank ledger: found again by the fingerprint of its rows, else started. */
  reconRun(companyGuid: string, bankGuid: string, fingerprint: string, period: { from: string; to: string }, user = OWNER): ReconRun {
    const book = this.book(companyGuid, '', user);
    this.#db.prepare(`insert into recon_runs (book_id, bank_guid, fingerprint, period_from, period_to, started) values (?, ?, ?, ?, ?, ?)
      on conflict (book_id, bank_guid, fingerprint) do nothing`).run(book, bankGuid, fingerprint, period.from, period.to, this.#now());
    return this.#runRow('where r.book_id = ? and r.bank_guid = ? and r.fingerprint = ?', book, bankGuid, fingerprint)[0];
  }
  /** Runs of a bank ledger, latest first: to carry what was pending into the next month. */
  reconRuns(companyGuid: string, bankGuid: string, user = OWNER): ReconRun[] {
    return this.#runRow('where r.book_id = ? and r.bank_guid = ? order by r.period_to desc, r.id desc', this.book(companyGuid, '', user), bankGuid);
  }
  #runRow(where: string, ...args: (string | number)[]): ReconRun[] {
    return (this.#db.prepare(`select r.id, r.bank_guid as bankGuid, r.fingerprint, r.period_from as periodFrom, r.period_to as periodTo, r.started, r.closed
      from recon_runs r ${where}`).all(...args) as any[]).map((r) => ({ ...r, id: Number(r.id), started: Number(r.started), closed: r.closed == null ? null : Number(r.closed) }));
  }
  /** Adds to a run's audit trail, only if the run is the person's own. */
  reconTrail(runId: number, entries: NewTrail[], user = OWNER): number {
    if (!this.#ownRun(runId, user)) return 0;
    const add = this.#db.prepare(`insert into recon_trail (run_id, at, item, category, method, confidence, proposal, evidence, decision, detail) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    return this.#tx(() => entries.reduce((n, e) => n + Number(add.run(runId, this.#now(), e.item, e.category, e.method ?? '', e.confidence ?? '',
      e.proposal ? JSON.stringify(e.proposal) : '', e.evidence ?? '', e.decision, e.detail ?? '').changes), 0));
  }
  reconTrailOf(runId: number, user = OWNER): Trail[] {
    if (!this.#ownRun(runId, user)) return [];
    return (this.#db.prepare(`select id, at, item, category, method, confidence, proposal, evidence, decision, detail from recon_trail where run_id = ? order by id`).all(runId) as any[])
      .map((t) => ({ ...t, id: Number(t.id), at: Number(t.at), proposal: t.proposal ? JSON.parse(t.proposal) : null }));
  }
  /** Adds what happened while reconciling to a run's record, only if the run is the person's own. */
  reconSteps(runId: number, steps: Step[], user = OWNER): number {
    if (!steps.length || !this.#ownRun(runId, user)) return 0;
    const add = this.#db.prepare(`insert into recon_steps (run_id, at, kind, row, step, tool, provider, model, count, ms, tokens_in, tokens_out, outcome)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    return this.#tx(() => steps.reduce((n, s) => n + Number(add.run(runId, s.at ?? this.#now(), s.kind, s.row, s.step.slice(0, 60), s.tool.slice(0, 40), s.provider.slice(0, 20),
      s.model.slice(0, 80), s.count, Math.max(0, Math.round(s.ms)), s.tokensIn, s.tokensOut, s.outcome.slice(0, 300)).changes), 0));
  }
  reconStepsOf(runId: number, user = OWNER): SavedStep[] {
    if (!this.#ownRun(runId, user)) return [];
    return (this.#db.prepare(`select id, at, kind, row, step, tool, provider, model, count, ms, tokens_in, tokens_out, outcome from recon_steps where run_id = ? order by id`).all(runId) as any[])
      .map(stepOf);
  }
  /** The AI's latest steps in a company, across every run of every bank ledger, newest first: the AI activity list. */
  aiSteps(companyGuid: string, limit: number, user = OWNER): (SavedStep & { runId: number; bankGuid: string; periodFrom: string; periodTo: string })[] {
    return (this.#db.prepare(`select s.id, s.at, s.kind, s.row, s.step, s.tool, s.provider, s.model, s.count, s.ms, s.tokens_in, s.tokens_out, s.outcome,
        r.id run_id, r.bank_guid, r.period_from, r.period_to
      from recon_steps s join recon_runs r on r.id = s.run_id join books b on b.id = r.book_id
      where b.user_id = ? and b.company_guid = ? and s.kind = 'ai' order by s.id desc limit ?`).all(user, companyGuid, limit) as any[])
      .map((r) => ({ ...stepOf(r), runId: Number(r.run_id), bankGuid: r.bank_guid, periodFrom: r.period_from, periodTo: r.period_to }));
  }
  reconClose(runId: number, user = OWNER) {
    if (this.#ownRun(runId, user)) this.#db.prepare('update recon_runs set closed = ? where id = ? and closed is null').run(this.#now(), runId);
  }
  #ownRun(runId: number, user: number) {
    return !!this.#db.prepare('select 1 from recon_runs r join books b on b.id = r.book_id where r.id = ? and b.user_id = ?').get(runId, user);
  }

  /** The person's saved workflows, last changed first, without their bodies. */
  workflows(user = OWNER): SavedWorkflow[] {
    return (this.#db.prepare('select id, name, created, updated from playground_workflows where user_id = ? order by updated desc, id desc').all(user) as any[])
      .map((r) => ({ id: Number(r.id), name: r.name, created: Number(r.created), updated: Number(r.updated) }));
  }
  /** One of the person's workflows with its JSON, or null when it is not theirs. */
  workflow(id: number, user = OWNER): (SavedWorkflow & { body: string }) | null {
    const r = this.#db.prepare('select id, name, body, created, updated from playground_workflows where id = ? and user_id = ?').get(id, user) as any;
    return r ? { id: Number(r.id), name: r.name, body: r.body, created: Number(r.created), updated: Number(r.updated) } : null;
  }
  /** Saves a new workflow (id null) or changes one of the person's own. Returns its id, or null when that id is not theirs. */
  saveWorkflow(id: number | null, name: string, body: string, user = OWNER): number | null {
    if (id == null) return Number(this.#db.prepare('insert into playground_workflows (user_id, name, body, created, updated) values (?, ?, ?, ?, ?)').run(user, name, body, this.#now(), this.#now()).lastInsertRowid);
    const changed = this.#db.prepare('update playground_workflows set name = ?, body = ?, updated = ? where id = ? and user_id = ?').run(name, body, this.#now(), id, user).changes;
    return changed ? id : null;
  }
  deleteWorkflow(id: number, user = OWNER) { this.#db.prepare('delete from playground_workflows where id = ? and user_id = ?').run(id, user); }

  /** A view of the knowledge of one person: what the bank import gets, so it cannot read or change anyone else's. */
  as(user: number) {
    return {
      book: (companyGuid: string, companyName = '') => this.book(companyGuid, companyName, user),
      rules: (companyGuid: string) => this.rules(companyGuid, user),
      saveRule: (companyGuid: string, r: Rule) => this.saveRule(companyGuid, r, user),
      deleteRule: (companyGuid: string, contains: string) => this.deleteRule(companyGuid, contains, user),
      record: (companyGuid: string, list: NewDecision[]) => this.record(companyGuid, list, user),
      decisions: (companyGuid: string) => this.decisions(companyGuid, user),
      undo: (companyGuid: string, ids: number[]) => this.undo(companyGuid, ids, user),
      layouts: () => this.layouts(user),
      useLayout: (l: Pick<Layout, 'fingerprint' | 'bank' | 'columns' | 'source'>) => this.useLayout(l, user),
      deleteLayout: (fingerprint: string) => this.deleteLayout(fingerprint, user),
      backupIfDue: () => this.backupIfDue(),
      reconRun: (companyGuid: string, bankGuid: string, fingerprint: string, period: { from: string; to: string }) => this.reconRun(companyGuid, bankGuid, fingerprint, period, user),
      reconRuns: (companyGuid: string, bankGuid: string) => this.reconRuns(companyGuid, bankGuid, user),
      reconTrail: (runId: number, entries: NewTrail[]) => this.reconTrail(runId, entries, user),
      reconTrailOf: (runId: number) => this.reconTrailOf(runId, user),
      reconClose: (runId: number) => this.reconClose(runId, user),
      reconSteps: (runId: number, steps: Step[]) => this.reconSteps(runId, steps, user),
      reconStepsOf: (runId: number) => this.reconStepsOf(runId, user),
      aiSteps: (companyGuid: string, limit: number) => this.aiSteps(companyGuid, limit, user),
      meaningSet: (companyGuid: string, model: string) => this.meaningSet(companyGuid, model, user),
      putMeaning: (companyGuid: string, model: string, stamp: string, rows: MeaningRow[]) => this.putMeaning(companyGuid, model, stamp, rows, user),
      closest: (companyGuid: string, model: string, v: Float32Array) => this.closest(companyGuid, model, v, user),
      workflows: () => this.workflows(user),
      workflow: (id: number) => this.workflow(id, user),
      saveWorkflow: (id: number | null, name: string, body: string) => this.saveWorkflow(id, name, body, user),
      deleteWorkflow: (id: number) => this.deleteWorkflow(id, user),
    };
  }

  /** The stamp and time of the person's vectors for this company and model, or null when none were made. */
  meaningSet(companyGuid: string, model: string, user = OWNER): { stamp: string; built: number } | null {
    const r = this.#db.prepare('select s.stamp, s.built from meaning_sets s join books b on b.id = s.book_id where b.user_id = ? and b.company_guid = ? and s.model = ?')
      .get(user, companyGuid, model) as { stamp: string; built: number } | undefined;
    return r ? { stamp: r.stamp, built: Number(r.built) } : null;
  }
  /** Replaces the person's vectors for this company and model, all at once. */
  putMeaning(companyGuid: string, model: string, stamp: string, rows: MeaningRow[], user = OWNER) {
    const book = this.book(companyGuid, '', user);
    this.#tx(() => {
      this.#db.prepare('delete from meaning_sets where book_id = ? and model = ?').run(book, model);
      const set = Number(this.#db.prepare('insert into meaning_sets (book_id, model, stamp, built) values (?, ?, ?, ?)').run(book, model, stamp, this.#now()).lastInsertRowid);
      const add = this.#db.prepare('insert into meaning_vectors (set_id, ref, kind, source, v) values (?, ?, ?, ?, ?)');
      for (const r of rows) add.run(set, r.ref, r.kind, r.source, new Uint8Array(r.v.buffer, r.v.byteOffset, r.v.byteLength));
    });
  }
  /** Every ledger and item of the person's set, closest to `v` first. Empty without sqlite-vec or vectors. */
  closest(companyGuid: string, model: string, v: Float32Array, user = OWNER): Closeness[] {
    if (!this.vectors) return [];
    const rows = this.#db.prepare(`select m.ref, m.kind, min(vec_distance_cosine(m.v, ?)) as d from meaning_vectors m
      join meaning_sets s on s.id = m.set_id join books b on b.id = s.book_id
      where b.user_id = ? and b.company_guid = ? and s.model = ? and length(m.v) = ? group by m.ref, m.kind order by d limit 500`)
      .all(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), user, companyGuid, model, v.byteLength) as { ref: string; kind: 'ledger' | 'item'; d: number }[];
    return rows.map((r) => ({ ref: r.ref, kind: r.kind, score: 1 - Number(r.d) }));
  }

  people(): Person[] {
    return (this.#db.prepare('select id, name, created, last_seen as lastSeen from users order by id').all() as any[])
      .map((r) => ({ id: Number(r.id), name: String(r.name), created: Number(r.created), lastSeen: Number(r.lastSeen) }));
  }
  /** A person by sign-in name, with their password hash. */
  personNamed(name: string): (Person & { password: string }) | null {
    const r = this.#db.prepare('select id, name, created, last_seen as lastSeen, password from users where name = ?').get(name) as any;
    return r ? { id: Number(r.id), name: r.name, created: Number(r.created), lastSeen: Number(r.lastSeen), password: r.password } : null;
  }
  setPassword(user: number, hash: string) { this.#db.prepare('update users set password = ? where id = ?').run(hash, user); }
  seen(user: number) { this.#db.prepare('update users set last_seen = ? where id = ?').run(this.#now(), user); }
  /** Takes the invite and adds the person in one step, so an invite makes one account only. Null if the invite is not valid any more. */
  join(codeHash: string, name: string, hash: string): number | null {
    return this.#tx(() => {
      const invite = this.#db.prepare('select id from invites where code_hash = ? and used_by is null and expires > ?').get(codeHash, this.#now()) as { id: number } | undefined;
      if (!invite) return null;
      const id = Number(this.#db.prepare('insert into users (name, created, password) values (?, ?, ?)').run(name, this.#now(), hash).lastInsertRowid);
      this.#db.prepare('update invites set used_by = ? where id = ?').run(id, invite.id);
      return id;
    });
  }
  inviteValid(codeHash: string) { return !!this.#db.prepare('select 1 from invites where code_hash = ? and used_by is null and expires > ?').get(codeHash, this.#now()); }
  addInvite(codeHash: string, days: number) {
    this.#db.prepare('insert into invites (code_hash, made, expires) values (?, ?, ?)').run(codeHash, this.#now(), this.#now() + days * DAY);
  }
  invites(): Invite[] {
    return (this.#db.prepare('select id, made, expires from invites where used_by is null and expires > ? order by id').all(this.#now()) as any[])
      .map((r) => ({ id: Number(r.id), made: Number(r.made), expires: Number(r.expires) }));
  }
  cancelInvite(id: number) { this.#db.prepare('delete from invites where id = ? and used_by is null').run(id); }
  /** Deletes a person and everything they taught the app. Never the owner. */
  removePerson(user: number) {
    if (user === OWNER) throw new Error('The owner cannot be removed.');
    this.#tx(() => {
      const books = 'select id from books where user_id = ?';
      this.#db.prepare(`delete from decisions where book_id in (${books})`).run(user);
      this.#db.prepare(`delete from recon_trail where run_id in (select id from recon_runs where book_id in (${books}))`).run(user);
      this.#db.prepare(`delete from recon_steps where run_id in (select id from recon_runs where book_id in (${books}))`).run(user);
      this.#db.prepare(`delete from recon_runs where book_id in (${books})`).run(user);
      this.#db.prepare(`delete from rules where book_id in (${books})`).run(user);
      this.#db.prepare(`delete from meaning_sets where book_id in (${books})`).run(user);
      this.#db.prepare('delete from books where user_id = ?').run(user);
      this.#db.prepare('delete from layouts where user_id = ?').run(user);
      this.#db.prepare('delete from playground_workflows where user_id = ?').run(user);
      this.#db.prepare('update invites set used_by = null, expires = 0 where used_by = ?').run(user);
      this.#db.prepare('delete from users where id = ?').run(user);
    });
  }

  /** The person's layouts, most used first. */
  layouts(user = OWNER): Layout[] {
    const rows = this.#db.prepare(`select fingerprint, bank, columns, source, times, last_used as lastUsed from layouts where user_id = ? order by times desc, last_used desc`).all(user) as any[];
    return rows.map((r) => ({ fingerprint: r.fingerprint, bank: r.bank, columns: JSON.parse(r.columns) as Columns, source: r.source as LayoutSource, times: Number(r.times), lastUsed: Number(r.lastUsed) }));
  }
  /** Counts one more statement read cleanly with this layout. The first save decides its source; later ones may change the bank and columns. */
  useLayout(l: Pick<Layout, 'fingerprint' | 'bank' | 'columns' | 'source'>, user = OWNER) {
    const now = this.#now();
    this.#db.prepare(`insert into layouts (user_id, fingerprint, bank, columns, source, times, first_used, last_used) values (?, ?, ?, ?, ?, 1, ?, ?)
      on conflict (user_id, fingerprint) do update set bank = excluded.bank, columns = excluded.columns, times = times + 1, last_used = excluded.last_used`)
      .run(user, l.fingerprint, l.bank, JSON.stringify(l.columns), l.source, now, now);
  }
  deleteLayout(fingerprint: string, user = OWNER) { this.#db.prepare('delete from layouts where user_id = ? and fingerprint = ?').run(user, fingerprint); }

  /** A copy of the whole file once a day, in backups/ next to it, keeping the latest few. */
  backupIfDue() {
    const last = Number(this.#meta('last-backup') ?? 0);
    const now = this.#now();
    if (now - last < DAY) return null;
    const dir = path.join(path.dirname(this.#file), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const name = `${path.basename(this.#file, '.db')}-${new Date(now).toISOString().slice(0, 16).replace(/[-:T]/g, '')}.db`;
    const to = path.join(dir, name);
    if (!fs.existsSync(to)) this.#db.exec(`vacuum into '${to.replaceAll("'", "''")}'`);
    this.#setMeta('last-backup', String(now));
    const mine = fs.readdirSync(dir).filter((f) => f.startsWith(`${path.basename(this.#file, '.db')}-`) && f.endsWith('.db')).sort();
    for (const old of mine.slice(0, Math.max(0, mine.length - this.#keep))) fs.rmSync(path.join(dir, old), { force: true });
    return to;
  }

  close() { if (this.#db.isOpen) this.#db.close(); }
}
