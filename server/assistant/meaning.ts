// Ledgers by meaning (docs/RECONCILE_PLAN.md, Part B): when no ledger or item is called what the person wrote ("tea and snacks"), the
// closest by meaning is offered ("Staff Welfare"), never as the person's own words. Each company's ledgers and stock items are embedded on
// this server (embed.ts): their names, other names and group, and the narrations typed in Tally on vouchers in the last 12 months (numbers
// taken out, bank and cash vouchers left out). A narration goes only to the voucher's expense and income ledgers (REVENUE), the ones it
// describes: never to the party, payable, loan or tax on the other side. Given to both sides, "Dr Staff Welfare, Cr Expenses Payable: Tea
// and biscuits for staff" made "tea and snacks" score Staff Welfare and Expenses Payable exactly the same, so nothing was ever picked
// (measured with bge-m3 on 15 Dec 2026: on demo books shaped like real ones, 2 or 3 of 13 phrases right before, 12 of 13 after).
// Nothing here is sent to the AI the person chose, and only vectors are stored. Off unless the server names an embedding model
// (TALLY_CRAFT_MEANING_MODEL) and Ollama, and sqlite-vec loads. Without it, matching by text works as before.
import { createHash } from 'node:crypto';
import type { Closeness, MeaningRow } from '../knowledge/db.ts';
import type { Ledger, Voucher } from '../tally/client.ts';
import type { Embedder } from './embed.ts';

/** Offered only at this closeness or more (1 is the same meaning), and picked only with this lead over the next. Set from what
 *  tools/measure-meaning.ts found with bge-m3 (15 Dec 2026): the best balance, 19 right and 1 wrong of the phrases, against 5 by text alone. */
export const FLOOR = 0.6;
export const LEAD = 0.05;
/** At most this many narrations for each ledger, the latest first. */
export const PER_LEDGER = 20;
/** Made again after this long even when no ledger changed, for new stock items. */
const STALE_MS = 7 * 864e5;
/**
 * Made again when vouchers were posted or altered (Tally's voucher counter moved), but at most once in this long. Each build reads the
 * last 12 months' vouchers and embeds every text again, one request at a time through the local Ollama (inTurn): a company of 40 ledgers
 * and 35 texts took 7 seconds on one thread. So a busy company costs at most one such build every few minutes.
 */
export const VOUCHERS_GAP_MS = 5 * 60_000;
/**
 * Tally's own expense and income groups (Ledger.builtIn: the reserved group a ledger is under, through any groups made under it). Only
 * these ledgers get narrations: a narration says what was bought or sold, which is what the expense or income ledger is.
 */
export const REVENUE = new Set(['Sales Accounts', 'Purchase Accounts', 'Direct Expenses', 'Indirect Expenses', 'Direct Incomes', 'Indirect Incomes']);
const MAX_NAMES = 30;

export type Item = { guid: string; name: string; names: string[]; under: string };
export type Source = { ledgers: Ledger[]; items: Item[]; vouchers: Voucher[] };
export type Text = Omit<MeaningRow, 'v'> & { text: string };
/** A person's vectors (`Knowledge.as`). */
export type Store = {
  meaningSet(companyGuid: string, model: string): { stamp: string; built: number } | null;
  putMeaning(companyGuid: string, model: string, stamp: string, rows: MeaningRow[]): void;
  closest(companyGuid: string, model: string, v: Float32Array): Closeness[];
};

/** A narration without numbers or symbols, or '' when too little is left to mean anything. */
export function plain(narration: string): string {
  const s = narration.normalize('NFC').replace(/[\p{N}]+/gu, ' ').replace(/[^\p{L}\p{M}\s&'-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return (s.match(/\p{L}/gu)?.length ?? 0) >= 3 ? s.slice(0, 200) : '';
}

/**
 * What is embedded for a company: one text for each ledger's and item's names, and for each expense or income ledger the narrations of
 * its vouchers (parties, payables, loans, taxes and other balance sheet ledgers get only their names).
 */
export function textsOf(src: Source): Text[] {
  const out: Text[] = [];
  const usable = src.ledgers.filter((l) => l.group !== 'Primary');
  for (const l of usable) out.push({ ref: l.guid, kind: 'ledger', source: 'name', text: [...new Set([l.name, ...l.names])].join(', ') + ` (${l.group})` });
  for (const i of src.items) out.push({ ref: i.guid, kind: 'item', source: 'name', text: [...new Set([i.name, ...i.names])].join(', ') + (i.under ? ` (${i.under})` : '') });
  const byName = new Map(usable.map((l) => [l.name, l]));
  const said = new Map<string, Set<string>>();
  for (const v of src.vouchers) { // newest first, as the client gives them
    if (v.cancelled || v.optional) continue;
    const text = plain(v.narration);
    if (!text) continue;
    const named = [...new Set([v.party, ...(v.lines ?? []).map((x) => x.ledger)])].map((n) => byName.get(n)).filter((l): l is Ledger => !!l);
    if (named.some((l) => l.kind !== 'other')) continue; // bank and cash vouchers say little about the other ledger
    for (const l of named) {
      if (l.dutyHead || !REVENUE.has(l.builtIn)) continue;
      const mine = said.get(l.guid) ?? new Set<string>();
      if (mine.size < PER_LEDGER) mine.add(text);
      said.set(l.guid, mine);
    }
  }
  for (const [ref, texts] of said) for (const text of texts) out.push({ ref, kind: 'ledger', source: 'narration', text });
  return out;
}

/** What a bank line is looked up by: its payee words when the app found some, else its narration without numbers. Stays on the server. */
export const queryOf = (key: string, narration: string) => key.trim() || plain(narration);

/** Changes whenever a ledger is added, removed, renamed or altered. The stored stamp adds the voucher counter after a "|" (refresh). */
export function stampOf(ledgers: Ledger[]): string {
  return createHash('sha256').update(ledgers.map((l) => `${l.guid}:${l.alterId}`).sort().join('|')).digest('hex').slice(0, 32);
}

/**
 * What a receipt's or payment's narration is looked up by when nobody was named as paid ("Paid 500 for petrol": party empty, narration
 * "petrol"): its words without numbers, as narrations are embedded (plain), so "petrol 500" and "petrol" read alike. '' when too long or
 * too little is left. drafts.ts asks for the same text.
 */
export function narrationQuery(narration: unknown): string {
  const q = typeof narration === 'string' ? plain(narration) : '';
  return q.length <= 80 ? q : '';
}

/**
 * The ledger and item names the AI read from the person's words, to look up by meaning; and for a receipt or payment with no party at
 * all, its narration (narrationQuery), so what it was for can suggest the ledger. Only names and those words, embedded on this server.
 */
export function namesIn(answer: unknown): string[] {
  const out = new Set<string>();
  const walk = (x: unknown, depth: number) => {
    if (depth > 4 || out.size >= MAX_NAMES || !x || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x)) {
      if (typeof v === 'string' && /^(party|account|ledger|item)$/.test(k) && v.trim() && v.length <= 80) out.add(v.replace(/\s+/g, ' ').trim());
      else if (typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(answer, 0);
  const tasks = (answer as { tasks?: unknown })?.tasks;
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (out.size >= MAX_NAMES) break;
    const party = typeof t?.party === 'string' ? t.party.trim() : '';
    const q = (t?.kind === 'receipt' || t?.kind === 'payment') && !party ? narrationQuery(t.narration) : '';
    if (q) out.add(q);
  }
  return [...out].slice(0, MAX_NAMES);
}

/** For one name: the record to fill in, or the closest few to choose from, among `from`. Null when nothing is close enough. */
export function meantOf<T extends { guid: string; name: string }>(scores: Closeness[] | undefined, from: T[], floor = FLOOR, least = LEAD): { pick: T | null; choices: T[] } | null {
  if (!scores?.length) return null;
  const by = new Map(from.map((x) => [x.guid, x]));
  const ranked = scores.filter((s) => by.has(s.ref)).sort((a, b) => b.score - a.score);
  if (!ranked.length || ranked[0].score < floor) return null;
  const lead = ranked[0].score - (ranked[1]?.score ?? 0);
  return { pick: lead >= least ? by.get(ranked[0].ref)! : null, choices: ranked.filter((s) => s.score >= floor).slice(0, 3).map((s) => by.get(s.ref)!) };
}

export class Meaning {
  #embedder: Embedder;
  #now: () => number;
  #building = new Map<string, Promise<void>>();

  constructor(embedder: Embedder, o: { now?: () => number } = {}) {
    this.#embedder = embedder;
    this.#now = o.now ?? Date.now;
  }
  get model() { return this.#embedder.model; }

  /** Whether this person's vectors for the company are being made. */
  building(who: string, companyGuid: string) { return this.#building.has(`${who}|${companyGuid}`); }

  /**
   * Makes the vectors again, in the background: when a ledger changed, when vouchers were posted or altered (`vouchers`, Tally's voucher
   * counter, AltVchId: 0 when Tally gives none, R26) but no sooner than VOUCHERS_GAP_MS after the last build, or when they are a week old.
   * Never throws: `problem` hears why it failed.
   */
  refresh(who: string, store: Store, companyGuid: string, ledgers: Ledger[], load: () => Promise<Omit<Source, 'ledgers'>>, problem: (e: Error) => void = () => {}, vouchers = 0): Promise<void> {
    const key = `${who}|${companyGuid}`;
    const running = this.#building.get(key);
    if (running) return running;
    const stamp = `${stampOf(ledgers)}|${vouchers}`;
    const now = store.meaningSet(companyGuid, this.model);
    if (now) {
      const age = this.#now() - now.built;
      const [ledgersThen, vouchersThen] = now.stamp.split('|');
      const fresh = ledgersThen === stampOf(ledgers) && age < STALE_MS && (vouchersThen === String(vouchers) || age < VOUCHERS_GAP_MS);
      if (fresh) return Promise.resolve();
    }
    const work = (async () => {
      const texts = textsOf({ ledgers, ...await load() });
      const vectors = texts.length ? await this.#embedder.embed(texts.map((t) => t.text)) : [];
      store.putMeaning(companyGuid, this.model, stamp, texts.map((t, i) => ({ ref: t.ref, kind: t.kind, source: t.source, v: vectors[i] })));
    })().catch((e) => problem(e as Error)).finally(() => this.#building.delete(key));
    this.#building.set(key, work);
    return work;
  }

  /** How close each ledger and item is to each name. Empty when the company has no vectors yet. Throws when the model cannot answer. */
  async closest(store: Store, companyGuid: string, names: string[]): Promise<Map<string, Closeness[]>> {
    const out = new Map<string, Closeness[]>();
    if (!names.length || !store.meaningSet(companyGuid, this.model)) return out;
    const vectors = await this.#embedder.embed(names);
    names.forEach((n, i) => out.set(n, store.closest(companyGuid, this.model, vectors[i])));
    return out;
  }
}
