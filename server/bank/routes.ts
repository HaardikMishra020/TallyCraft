// The bank statement import's part of the web service. It only reads Tally and suggests: each line the person approves is posted by the
// browser through /api/entries, like a typed entry. The statement is held in memory for one request and never written anywhere.
// After posting, the browser reports which drafts were bank lines; only drafts Tally confirmed are learned from (knowledge/).
import { tooBroad } from './payee.ts';
import type { Reader } from '../assistant/reader.ts';
import type { Edition } from '../entries.ts';
import type { Closeness, Mine, NewDecision } from '../knowledge/db.ts';
import { effective, learned, trustOf } from '../knowledge/learn.ts';
import { kindOf, layoutKey, payeeKey, type SharedLayout, type SharedPayee } from '../knowledge/shared.ts';
import { localToday, Refused, type DraftView } from '../posting.ts';
import type { Ledger, TallyClient } from '../tally/client.ts';
import { columnsJob, job, MAX_ASK, placeAnswer } from './ask.ts';
import { BANKS, BUILT_IN, checkColumns, fingerprintOf, type LayoutSource } from './layouts.ts';
import { readLines, type Columns } from './lines.ts';
import { keyOf, NEAR_DAYS, ruleText, suggest, type BankType } from './suggest.ts';

type Deps = {
  client: TallyClient; edition: () => Edition; knowledge: Mine;
  /** A draft from the approval steps, to check that a line really was posted before learning from it. */
  draft: (id: string) => DraftView | null;
  /** The chosen AI provider and its key, or a refusal. */
  ai: (provider: unknown) => Promise<{ reader: Reader; key: string }>;
  /** Knowledge shared by everyone on the site (knowledge/shared.ts), and the owner's say over it. Empty on the laptop. */
  shared: () => { payees: SharedPayee[]; layouts: SharedLayout[] };
  sharing: { owner: boolean; removed: () => { what: 'layout' | 'payee'; key: string; removed: number }[]; remove: (what: 'layout' | 'payee', key: string) => void; restore: (what: 'layout' | 'payee', key: string) => void };
  /** Finding ledgers by meaning (assistant/meaning.ts): makes the vectors again when needed, and scores texts. Null when it is off. */
  refreshMeaning?: (companyGuid: string, ledgers: Ledger[]) => void;
  meantFor?: (companyGuid: string, texts: string[]) => Promise<Map<string, Closeness[]> | null>;
};

const shift = (date: string, days: number) => {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6) + days));
  return d.toISOString().slice(0, 10).replaceAll('-', '');
};

/** A statement sent from the browser: its rows and columns, checked, and read into lines. Kept in memory only. */
export function statementOf(body: any) {
  const rows = body?.rows;
  if (!Array.isArray(rows) || rows.length > 20_000 || !rows.every((r: unknown) => Array.isArray(r) && r.length <= 60 && r.every((c) => typeof c === 'string' && c.length <= 1000))) {
    throw new Refused('The statement could not be read. Choose the file again.');
  }
  const columns = {} as Columns;
  for (const k of ['date', 'narration', 'reference', 'withdrawal', 'deposit', 'amount', 'drcr', 'balance'] as const) {
    const v = body?.columns?.[k];
    columns[k] = Number.isInteger(v) && v >= -1 && v < 60 ? v : -1;
  }
  const first = Number.isInteger(body?.first) && body.first > 0 ? body.first : 1;
  const p = body?.period;
  const period = p && /^\d{8}$/.test(String(p.from)) && /^\d{8}$/.test(String(p.to)) && p.from <= p.to ? { from: String(p.from), to: String(p.to) } : null;
  const places = Array.isArray(body?.places) && body.places.length === rows.length && body.places.every((x: unknown) => typeof x === 'string' && x.length <= 40) ? body.places as string[] : null;
  return { rows: rows as string[][], columns, read: readLines(rows, columns, first, period, places) };
}

export function bankRoutes(d: Deps) {
  async function bankLedger(companyGuid: string, bankGuid: unknown) {
    const ledgers = await d.client.ledgers(companyGuid);
    const bank = ledgers.find((l) => l.guid === bankGuid && l.kind === 'bank');
    if (!bank) throw new Refused('Choose the bank ledger this statement belongs to.');
    return { ledgers, bank };
  }

  async function read(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const { columns, read } = statementOf(body);
    const { ledgers, bank } = await bankLedger(guid, body?.bankGuid);
    const company = await d.client.company(guid);
    const setup = await d.client.setup(guid);
    // A statement that read cleanly confirms its layout: the person's own from then on. A second read of the same file sends no heading.
    const header = Array.isArray(body?.header) && body.header.length <= 60 && body.header.every((h: unknown) => typeof h === 'string' && h.length <= 200) ? body.header as string[] : null;
    const fingerprint = header ? fingerprintOf(header) : '';
    if (fingerprint && read.lines.length && !read.problems.length && read.balance?.brokenAt == null) {
      const known = d.knowledge.layouts().find((l) => l.fingerprint === fingerprint) ?? BUILT_IN.find((l) => l.fingerprint === fingerprint); // a shared one becomes 'person'
      const source: LayoutSource = known?.source ?? (body?.proposedBy === 'ai' ? 'ai' : 'person');
      d.knowledge.useLayout({ fingerprint, bank: BANKS.some((b) => b.code === body?.bank) ? body.bank : '', columns: checkColumns(columns, header!.length), source });
    }
    if (!read.lines.length) return { ...read, lines: [], contraGuid: null };
    const today = localToday();
    const from = shift(read.lines[0].date, -NEAR_DAYS), to = shift(read.lines[read.lines.length - 1].date, NEAR_DAYS);
    // Tally is asked for at most a year at a time, as elsewhere in the app.
    if ((Date.parse(`${to.slice(0, 4)}-${to.slice(4, 6)}-${to.slice(6)}`) - Date.parse(`${from.slice(0, 4)}-${from.slice(4, 6)}-${from.slice(6)}`)) / 864e5 > 372) {
      throw new Refused('This statement covers more than a year. Import one year at a time.');
    }
    const vouchers = await d.client.vouchers(guid, from < company.booksFrom ? company.booksFrom : from, to > today ? today : to);
    d.knowledge.book(guid, company.name);
    const decisions = d.knowledge.decisions(guid);
    const shared = new Map(d.shared().payees.map((p) => [`${p.direction}|${p.key}`, p]));
    const lines = suggest(read.lines, { company, ledgers, bank, edition: d.edition(), today, rules: d.knowledge.rules(guid), vouchers, learned: learned(decisions, Date.now()), trust: trustOf(decisions), shared });
    const contra = setup.types.find((t) => t.base === 'Contra' && t.name === 'Contra' && t.active && t.numbering !== 'Manual')
      ?? setup.types.find((t) => t.base === 'Contra' && t.active && t.numbering !== 'Manual');
    return { ...read, lines, contraGuid: contra?.guid ?? null };
  }

  async function ask(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const lines = body?.lines;
    if (!Array.isArray(lines) || !lines.length || lines.length > MAX_ASK
      || !lines.every((l: any) => typeof l?.narration === 'string' && l.narration.length <= 1000 && (l?.direction === 'in' || l?.direction === 'out'))) {
      throw new Refused(`Ask about 1 to ${MAX_ASK} lines at a time.`);
    }
    const { ledgers, bank } = await bankLedger(guid, body?.bankGuid); // first, so nothing is sent to the AI when Tally cannot be read
    const { reader, key } = await d.ai(body?.provider);
    const narrations = lines.map((l: any) => String(l.narration));
    d.refreshMeaning?.(guid, ledgers);
    const raw = await askInGroups(reader, key, narrations);
    // The names the AI read are looked up by meaning on this server when no ledger is called that: "food delivery" finds Staff Welfare.
    const names = (Array.isArray((raw as any)?.lines) ? (raw as any).lines : []).flatMap((x: any) => (typeof x?.name === 'string' && x.name.trim() ? [x.name.trim()] : []));
    const meant = await d.meantFor?.(guid, names);
    return placeAnswer(raw, narrations, lines.map((l: any) => l.direction), ledgers, bank.guid, meant ? (n) => meant.get(n) : undefined);
  }

  /**
   * All narrations in one question, or for a model with a small context (`reader.batch`), a few at a time, each group numbered from 1
   * and its answers moved back to their place. A group that fails leaves only its own lines for the person; if every group fails, the
   * person is told why.
   */
  async function askInGroups(reader: Reader, key: string, narrations: string[]): Promise<{ lines: unknown[] }> {
    const size = reader.batch;
    if (!size) return reader.ask(key, job(narrations)) as Promise<{ lines: unknown[] }>;
    const lines: unknown[] = [];
    let failed: unknown = null, answered = 0;
    for (let from = 0; from < narrations.length; from += size) {
      try {
        const raw: any = await reader.ask(key, { ...job(narrations.slice(from, from + size)), maxTokens: 512 });
        for (const x of Array.isArray(raw?.lines) ? raw.lines : []) if (Number.isInteger(x?.n) && x.n >= 1 && x.n <= size) lines.push({ ...x, n: x.n + from });
        answered++;
      } catch (e) { failed ??= e; }
    }
    if (!answered) throw failed;
    return { lines };
  }

  async function saveRule(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const contains = ruleText(String(body?.contains ?? ''));
    if (body?.ledgerGuid === null) { d.knowledge.deleteRule(guid, contains); return d.knowledge.rules(guid); }
    if (contains.length < 3 || contains.length > 60) throw new Refused('A rule needs 3 to 60 letters from the narration.');
    if (tooBroad(contains)) throw new Refused(`"${contains}" alone would catch every business with ${contains.includes(' ') ? 'these words' : 'that word'} in its name, such as Sharma Traders and Verma Traders. Add the name, such as "ACME ${contains}".`);
    const ledger = (await d.client.ledgers(guid)).find((l) => l.guid === body?.ledgerGuid);
    if (!ledger) throw new Refused('Choose a ledger for this rule.');
    // Lines learned before whose payee words hold these words but went to another ledger: the rule would send those here too.
    if (body?.sure !== true) {
      const others = [...new Set(effective(d.knowledge.decisions(guid)).kept
        .filter((x) => x.ledgerGuid !== ledger.guid && ` ${x.key} `.includes(` ${contains} `)).map((x) => x.ledgerName))];
      if (others.length) {
        const named = others.length > 3 ? `${others.slice(0, 3).join(', ')} and ${others.length - 3} more` : others.join(others.length === 2 ? ' and ' : ', ');
        throw new Refused(`"${contains}" is also in past lines that went to ${named}. The rule would send those to ${ledger.name} too. Add more of the name, or save it anyway.`, { wide: true });
      }
    }
    const mine = d.knowledge.rules(guid);
    if (mine.length >= 500 && !mine.some((r) => r.contains === contains)) throw new Refused('A company can have at most 500 rules. Delete some first.');
    d.knowledge.saveRule(guid, { contains, ledgerGuid: ledger.guid, ledgerName: ledger.name });
    return d.knowledge.rules(guid);
  }

  /**
   * Learns from lines that were posted. What was posted is taken from the draft Tally confirmed, not from the browser: the browser only
   * says which draft was which statement line, and what the app had suggested for it. A draft is learned once.
   */
  async function learn(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const lines = body?.lines;
    if (!Array.isArray(lines) || !lines.length || lines.length > 100) throw new Refused('Nothing to learn from.');
    const { ledgers, bank } = await bankLedger(guid, body?.bankGuid);
    const list: NewDecision[] = [];
    for (const l of lines) {
      const narration = typeof l?.narration === 'string' ? l.narration.slice(0, 1000) : '';
      const draft = typeof l?.draftId === 'string' ? d.draft(l.draftId) : null;
      const key = keyOf(narration);
      if (!draft || !key || draft.state !== 'posted' || draft.action !== 'create' || draft.companyGuid !== guid) continue;
      const m = draft.message as any;
      if (typeof m.narration !== 'string' || !m.narration.startsWith(narration.slice(0, 500))) continue;
      let counter = '', type: BankType, direction: 'in' | 'out', paise: number;
      if ((m.type === 'Receipt' || m.type === 'Payment') && m.account === bank.name) {
        counter = m.party; type = m.type; direction = m.type === 'Receipt' ? 'in' : 'out'; paise = m.paise;
      } else if (m.type === 'Voucher' && m.base === 'Contra' && m.lines?.length === 2) {
        const mine = m.lines.find((x: any) => x.ledger === bank.name), other = m.lines.find((x: any) => x.ledger !== bank.name);
        if (!mine || !other) continue;
        counter = other.ledger; type = 'Contra'; direction = mine.paise < 0 ? 'in' : 'out'; paise = Math.abs(mine.paise);
      } else continue;
      const ledger = ledgers.find((x) => x.name === counter);
      if (!ledger || !(paise > 0)) continue;
      const suggestedGuid = typeof l?.suggestedGuid === 'string' && ledgers.some((x) => x.guid === l.suggestedGuid) ? l.suggestedGuid : '';
      list.push({
        source: 'posted', draftId: draft.id, bankGuid: bank.guid, key, direction, type, ledgerGuid: ledger.guid, ledgerName: ledger.name,
        suggestedGuid, suggestedHow: suggestedGuid && typeof l?.how === 'string' ? l.how.slice(0, 20) : '', paise, day: Number(m.date.slice(6)),
        entryDate: m.date, sureEnough: !!suggestedGuid && l?.sureEnough === true, kind: kindOf(ledger),
      });
    }
    const added = list.length ? d.knowledge.record(guid, list) : 0;
    d.knowledge.backupIfDue();
    return { learned: added };
  }

  /**
   * A head start: learns from the receipts, payments and contras of this bank ledger in the last year, reading Tally only. Each counts half
   * as much as a line posted here, fades with its own date, and is learned once. A voucher posted from the import is not learned again.
   */
  async function history(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const { ledgers, bank } = await bankLedger(guid, body?.bankGuid);
    const company = await d.client.company(guid);
    const base = new Map((await d.client.setup(guid)).types.map((t) => [t.name, t.base]));
    const to = localToday();
    const yearAgo = shift(to, -365);
    const vouchers = await d.client.vouchers(guid, yearAgo < company.booksFrom ? company.booksFrom : yearAgo, to);
    d.knowledge.book(guid, company.name);
    const posted = new Set(effective(d.knowledge.decisions(guid)).kept.filter((x) => x.source === 'posted').map((x) => `${x.entryDate}|${x.paise}|${x.ledgerGuid}|${x.key}`));
    const list: NewDecision[] = [];
    let mine = 0, noWords = 0, before = 0;
    for (const v of vouchers) {
      const kind = base.get(v.type);
      if (v.cancelled || v.optional || !v.lines || (kind !== 'Receipt' && kind !== 'Payment' && kind !== 'Contra')) continue;
      const at = v.lines.filter((l) => l.ledger === bank.name);
      const others = [...new Set(v.lines.filter((l) => l.ledger !== bank.name).map((l) => l.ledger))];
      if (at.length !== 1 || others.length !== 1) continue; // only plain two-sided entries teach one ledger
      const ledger = ledgers.find((l) => l.name === others[0]);
      if (!ledger || ledger.group === 'Primary') continue;
      mine++;
      const key = keyOf(v.narration);
      if (!key) { noWords++; continue; }
      const direction = at[0].paise < 0 ? 'in' : 'out';
      const paise = Math.abs(at[0].paise);
      if (!(paise > 0)) continue;
      if (posted.has(`${v.date}|${paise}|${ledger.guid}|${key}`)) { before++; continue; } // posted from a statement, and learned then
      list.push({
        source: 'history', draftId: `tally:${v.guid}`, bankGuid: bank.guid, key, direction, type: ledger.kind === 'other' ? (direction === 'in' ? 'Receipt' : 'Payment') : 'Contra',
        ledgerGuid: ledger.guid, ledgerName: ledger.name, suggestedGuid: '', suggestedHow: '', paise, day: Number(v.date.slice(6)), entryDate: v.date,
        sureEnough: false, at: Date.UTC(+v.date.slice(0, 4), +v.date.slice(4, 6) - 1, +v.date.slice(6)), kind: kindOf(ledger),
      });
    }
    const added = list.length ? d.knowledge.record(guid, list) : 0;
    return { vouchers: mine, learned: added, noWords, already: before + list.length - added };
  }

  /** The AI's proposal of which column is which, from the heading row alone. The person checks it before anything is read. */
  async function columns(body: any) {
    const header = body?.header;
    if (!Array.isArray(header) || header.length < 2 || header.length > 60 || !header.every((h: unknown) => typeof h === 'string' && h.length <= 200)) {
      throw new Refused('Choose the heading row first.');
    }
    const { reader, key } = await d.ai(body?.provider);
    const raw = await reader.ask(key, columnsJob(header)) as Record<string, unknown>;
    return checkColumns(raw ?? {}, header.length);
  }

  /**
   * What everyone on the site shares, for the owner to look after, with the keys it is removed by. No names, amounts or ledgers: there are none.
   * Anyone else sees shared knowledge only where it is used on their own imports, as agreed in the plan.
   */
  function sharedView() {
    if (!d.sharing.owner) return { payees: [], layouts: [], owner: false, removed: [] };
    const { payees, layouts } = d.shared();
    return {
      payees: payees.map((p) => ({ ...p, id: payeeKey(p) })), layouts: layouts.map((l) => ({ ...l, id: layoutKey(l) })),
      owner: d.sharing.owner, removed: d.sharing.owner ? d.sharing.removed() : [],
    };
  }

  /** Everything learned for this company, for the Knowledge page. Reads no Tally. */
  function knowledge(guid: string) {
    const all = d.knowledge.decisions(guid);
    const { kept, undone } = effective(all);
    const matches = [...learned(all, Date.now())].map(([k, candidates]) => ({ key: k.slice(k.indexOf('|') + 1), direction: k.slice(0, k.indexOf('|')), candidates }))
      .sort((a, b) => Math.max(...b.candidates.map((c) => c.last)) - Math.max(...a.candidates.map((c) => c.last)));
    const posted = kept.filter((x) => x.source === 'posted');
    const ways = [...new Set(posted.map((x) => x.suggestedHow || 'none'))].map((how) => {
      const of = posted.filter((x) => (x.suggestedHow || 'none') === how);
      return { how, lines: of.length, kept: of.filter((x) => x.suggestedGuid === x.ledgerGuid).length, sure: of.filter((x) => x.sureEnough).length,
        sureChanged: of.filter((x) => x.sureEnough && x.suggestedGuid !== x.ledgerGuid).length };
    });
    const byId = new Map(all.map((x) => [x.id, x]));
    // An undo of an undo puts a decision back: shown as "Restored". A decision kept but left out of the payees it knows says why, so the two
    // lists never disagree silently: no payee words, or business words alone learned before those were left out ("TRADERS").
    const notUsed = (x: (typeof all)[number]) => x.source === 'undo' || undone.has(x.id) ? '' : !x.key ? 'no words' : tooBroad(x.key) ? 'too broad' : '';
    const recent = all.slice(-1000).reverse().map((x) => ({ ...x, undone: undone.has(x.id), restores: x.source === 'undo' && byId.get(x.undoes!)?.source === 'undo', notUsed: notUsed(x) }));
    const broad = kept.filter((x) => x.key && tooBroad(x.key)).length;
    return { matches, recent, broad, ways, trust: trustOf(all), counts: { posted: posted.length, history: kept.filter((x) => x.source === 'history').length }, rules: d.knowledge.rules(guid) };
  }

  /** Forgets one payee's words (or, with no words, everything for the company) by undoing its decisions, which can be undone again. */
  function forget(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const key = typeof body?.key === 'string' ? body.key : null;
    if (key === null && body?.everything !== true) throw new Refused('Say what to forget.');
    const ids = effective(d.knowledge.decisions(guid)).kept.filter((x) => key === null || (x.key === key && x.direction === body?.direction)).map((x) => x.id);
    return { forgotten: d.knowledge.undo(guid, ids) };
  }

  return async (method: string, what: string | undefined, url: URL, body: any): Promise<unknown> => {
    if (method === 'GET' && what === 'rules') return d.knowledge.rules(url.searchParams.get('company') ?? '');
    if (method === 'POST' && what === 'read') return read(body);
    if (method === 'POST' && what === 'ask') return ask(body);
    if (method === 'POST' && what === 'rules') return saveRule(body);
    if (method === 'POST' && what === 'learn') return learn(body);
    if (method === 'POST' && what === 'history') return history(body);
    if (method === 'GET' && what === 'knowledge') return knowledge(url.searchParams.get('company') ?? '');
    if (method === 'POST' && what === 'forget') return forget(body);
    if (method === 'GET' && what === 'layouts') {
      const mine = d.knowledge.layouts();
      const shared = d.shared().layouts.filter((s) => !mine.some((m) => m.fingerprint === s.fingerprint));
      return { mine, shared, builtIn: BUILT_IN, banks: BANKS.map((b) => ({ code: b.code, name: b.name })) };
    }
    if (method === 'GET' && what === 'shared') return sharedView();
    if (method === 'POST' && (what === 'shared-remove' || what === 'shared-restore')) {
      if (!d.sharing.owner) throw new Refused('Only the owner of this site can change what is shared.');
      if ((body?.what !== 'layout' && body?.what !== 'payee') || typeof body?.key !== 'string' || !body.key || body.key.length > 3000) throw new Refused('Choose what to remove.');
      (what === 'shared-remove' ? d.sharing.remove : d.sharing.restore)(body.what, body.key);
      return sharedView();
    }
    if (method === 'POST' && what === 'layouts') {
      if (typeof body?.fingerprint !== 'string' || body?.delete !== true) throw new Refused('Choose a layout to delete.');
      d.knowledge.deleteLayout(body.fingerprint);
      return { mine: d.knowledge.layouts() };
    }
    if (method === 'POST' && what === 'columns') return columns(body);
    if (method === 'POST' && what === 'undo') {
      const guid = String(body?.companyGuid ?? '');
      const all = d.knowledge.decisions(guid);
      const { kept, undone } = effective(all);
      // A decision that still counts, or an undo that still counts (undoing that restores what it cancelled).
      const id = body?.id;
      if (!kept.some((x) => x.id === id) && !all.some((x) => x.id === id && x.source === 'undo' && !undone.has(x.id))) throw new Refused('That was already undone. Reload the page.');
      return { undone: d.knowledge.undo(guid, [id]) };
    }
    return undefined;
  };
}

