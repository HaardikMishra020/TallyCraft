// The bank statement import's part of the web service. It only reads Tally and suggests: each line the person approves is posted by the
// browser through /api/entries, like a typed entry. The statement is held in memory for one request and never written anywhere.
import fs from 'node:fs';
import path from 'node:path';
import type { Reader } from '../assistant/reader.ts';
import type { Edition } from '../entries.ts';
import { localToday, Refused } from '../posting.ts';
import type { TallyClient } from '../tally/client.ts';
import { job, MAX_ASK, placeAnswer } from './ask.ts';
import { readLines, type Columns } from './lines.ts';
import { NEAR_DAYS, ruleText, suggest, type Rule } from './suggest.ts';

type Deps = {
  client: TallyClient; edition: () => Edition; rulesFile: string;
  /** The chosen AI provider and its key, or a refusal. */
  ai: (provider: unknown) => Promise<{ reader: Reader; key: string }>;
};

const shift = (date: string, days: number) => {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6) + days));
  return d.toISOString().slice(0, 10).replaceAll('-', '');
};

export function bankRoutes(d: Deps) {
  const allRules = (): Record<string, Rule[]> => {
    try { return JSON.parse(fs.readFileSync(d.rulesFile, 'utf8')); } catch { return {}; }
  };
  const rulesOf = (guid: string) => (Object.hasOwn(allRules(), guid) ? allRules()[guid] : []);

  async function bankLedger(companyGuid: string, bankGuid: unknown) {
    const ledgers = await d.client.ledgers(companyGuid);
    const bank = ledgers.find((l) => l.guid === bankGuid && l.kind === 'bank');
    if (!bank) throw new Refused('Choose the bank ledger this statement belongs to.');
    return { ledgers, bank };
  }

  async function read(body: any) {
    const guid = String(body?.companyGuid ?? '');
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
    const { ledgers, bank } = await bankLedger(guid, body?.bankGuid);
    const company = await d.client.company(guid);
    const setup = await d.client.setup(guid);
    const read = readLines(rows, columns, first);
    if (!read.lines.length) return { ...read, lines: [], contraGuid: null };
    const today = localToday();
    const from = shift(read.lines[0].date, -NEAR_DAYS), to = shift(read.lines[read.lines.length - 1].date, NEAR_DAYS);
    // Tally is asked for at most a year at a time, as elsewhere in the app.
    if ((Date.parse(`${to.slice(0, 4)}-${to.slice(4, 6)}-${to.slice(6)}`) - Date.parse(`${from.slice(0, 4)}-${from.slice(4, 6)}-${from.slice(6)}`)) / 864e5 > 372) {
      throw new Refused('This statement covers more than a year. Import one year at a time.');
    }
    const vouchers = await d.client.vouchers(guid, from < company.booksFrom ? company.booksFrom : from, to > today ? today : to);
    const lines = suggest(read.lines, { company, ledgers, bank, edition: d.edition(), today, rules: rulesOf(guid), vouchers });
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
    const raw = await reader.ask(key, job(narrations));
    return placeAnswer(raw, narrations, lines.map((l: any) => l.direction), ledgers, bank.guid);
  }

  async function saveRule(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const contains = ruleText(String(body?.contains ?? ''));
    const all = allRules();
    let mine = (Object.hasOwn(all, guid) ? all[guid] : []).filter((r) => r.contains !== contains);
    if (body?.ledgerGuid !== null) {
      if (contains.length < 3 || contains.length > 60) throw new Refused('A rule needs 3 to 60 letters from the narration.');
      const ledger = (await d.client.ledgers(guid)).find((l) => l.guid === body?.ledgerGuid);
      if (!ledger) throw new Refused('Choose a ledger for this rule.');
      mine = [...mine, { contains, ledgerGuid: ledger.guid, ledgerName: ledger.name }];
      if (mine.length > 500) throw new Refused('A company can have at most 500 rules. Delete some first.');
    }
    fs.mkdirSync(path.dirname(d.rulesFile), { recursive: true });
    fs.writeFileSync(d.rulesFile, JSON.stringify({ ...all, [guid]: mine }, null, 2));
    return mine;
  }

  return async (method: string, what: string | undefined, url: URL, body: any): Promise<unknown> => {
    if (method === 'GET' && what === 'rules') return rulesOf(url.searchParams.get('company') ?? '');
    if (method === 'POST' && what === 'read') return read(body);
    if (method === 'POST' && what === 'ask') return ask(body);
    if (method === 'POST' && what === 'rules') return saveRule(body);
    return undefined;
  };
}

