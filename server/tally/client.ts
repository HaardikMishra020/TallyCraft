// Turns Tally's replies into plain records, always for a confirmed company (R3, R9, R12).
import * as catalog from './catalog.ts';
import { BadReply, int, list, paise, rows, text, val } from './reply.ts';
import type { TallyLink } from './transport.ts';

export type Company = { guid: string; name: string; booksFrom: string; masters: number; vouchers: number; gst: boolean };
export type Ledger = {
  guid: string; name: string; group: string; billWise: boolean;
  /** Debit is negative. Null when Tally's value could not be read, for example in another currency. */
  balance: number | null;
  kind: 'cash' | 'bank' | 'other';
  /** Tally's own group this belongs to, whatever it was renamed to. */
  builtIn: string;
  /** Every name Tally knows it by. */
  names: string[];
  opening: number | null; dutyHead: string;
  /** Grows with every change, so it tells whether the record is still the one that was shown. */
  alterId: number;
  /** The opening balance is split into bills, which only Tally can show. */
  openingBills: boolean;
};
export type Group = { guid: string; name: string; parent: string; builtIn: string; revenue: boolean; names: string[] };
/** `base` is the type of Tally's own that it follows. */
export type VoucherType = { guid: string; name: string; base: string; own: boolean; active: boolean; numbering: string; optional: boolean };
export type StockItem = { guid: string; name: string; unit: string; decimals: number; /** Why it cannot be used here. */ problem: string };
export type Setup = { types: VoucherType[]; groups: Group[]; items: StockItem[]; godowns: { guid: string; name: string }[] };
export type VoucherLine = {
  ledger: string; paise: number;
  bills: { name: string; type: string; paise: number }[];
  /** `kind` is Tally's transaction type ("Others", "Cheque", "Inter Bank Transfer"…); `bankDate` is the Bank Date it was reconciled on, or blank (R31). */
  bank: { mode: string; reference: string; kind: string; bankDate: string }[];
};
export type VoucherItem = { item: string; quantity: string; rate: string; paise: number; godown: string; tracking: string; due: string; account: string };
export type Voucher = {
  guid: string; masterId: number; alterId: number; type: string; number: string; date: string;
  party: string; narration: string; lines: VoucherLine[] | null; total: number | null; reference: string;
  /** Read only when checking what was just sent, or opening one voucher. */
  items: VoucherItem[] | null;
  cancelled: boolean; optional: boolean; postDated: boolean;
  /** What Tally needs to find it again for a change. */
  ref: catalog.VoucherRef;
  /** Details this app cannot show. Changing the voucher here would lose them (R21). */
  extras: string[];
};
export type Bill = { name: string; party: string; due: number };

/** One line of a report. Debit is negative, as in Tally. `open` says what the line leads to, if anything. */
export type ReportLine = { name: string; paise: number; lines: ReportLine[]; open: { group: string } | { ledger: string } | { report: 'profit' } | null };
/** A line of a stock report. Value is negative, like any debit. Quantity is blank when the line mixes units. */
export type StockLine = { name: string; quantity: string; rate: string; paise: number; open: { stockGroup: string } | { stockCategory: string } | null };
/** An inventory master. `under` is blank for Tally's Primary. */
export type StockMaster = { guid: string; name: string; names: string[]; under: string };
export type Unit = { guid: string; name: string; names: string[]; formalName: string; simple: boolean; decimals: number };
export type InventoryItem = StockMaster & {
  category: string; unit: string; batches: boolean;
  /** Quantities as Tally writes them, such as "12.500 kg". Values are negative, like any debit. Null when unreadable. */
  opening: { quantity: string; paise: number | null }; closing: { quantity: string; paise: number | null };
};
export type Inventory = { groups: StockMaster[]; categories: StockMaster[]; godowns: StockMaster[]; units: Unit[]; items: InventoryItem[] };
export type Report =
  | { kind: 'balance'; liabilities: ReportLine[]; assets: ReportLine[] }
  | { kind: 'profit'; lines: ReportLine[]; profit: number }
  | { kind: 'balances'; lines: ReportLine[] }
  | { kind: 'stock'; lines: StockLine[] }
  | { kind: 'ratios'; figures: { name: string; value: string }[]; ratios: { name: string; value: string }[] };
export type ReportAsk = { name: catalog.ReportName; from: string; to: string; group: string | null };

export class CompanyUnavailable extends Error {}

const orNull = <T>(f: () => T): T | null => {
  try { return f(); } catch (e) { if (e instanceof BadReply) return null; throw e; }
};

export class TallyClient {
  #t: TallyLink;
  #cache = new Map<string, { counters: string; value: Promise<any> }>();

  constructor(transport: TallyLink) { this.#t = transport; }

  get state() { return this.#t.state; }
  send(r: catalog.TallyRequest) { return this.#t.send(r); }

  async companies(): Promise<Company[]> {
    return rows(await this.#t.send(catalog.companies())).map((c) => ({
      guid: text(c.guid), name: text(c.name) || text(c.metadata.name), booksFrom: text(c.booksfrom),
      masters: int(c.altmstid), vouchers: c.altvchid === undefined ? 0 : int(c.altvchid) /* R26 */, gst: val(c.isgston) === true,
    }));
  }

  /** Requests address a company by name, so the name must lead to exactly the company we mean. */
  async company(guid: string): Promise<Company> {
    const all = await this.companies();
    const found = all.find((c) => c.guid === guid);
    if (!guid || !found) throw new CompanyUnavailable('This company is not open in Tally. Load it in Tally and try again.');
    if (all.filter((c) => c.name.toLowerCase() === found.name.toLowerCase()).length > 1) {
      throw new CompanyUnavailable(`Two companies named "${found.name}" are open in Tally. Close one of them first.`);
    }
    return found;
  }

  // Kept in memory only while Tally's own change counters stay the same.
  /** Drops everything kept for a company, so the next read comes straight from Tally. For the Refresh button. */
  forget(guid: string) {
    for (const id of [...this.#cache.keys()]) if (id.startsWith(`${guid}|`)) this.#cache.delete(id);
  }

  async #cached<T>(c: Company, key: string, load: () => Promise<T>, counters = `${c.masters}|${c.vouchers}`): Promise<T> {
    const id = `${c.guid}|${key}`;
    const hit = this.#cache.get(id);
    if (hit?.counters === counters) return hit.value;
    const value = load();
    this.#cache.set(id, { counters, value });
    if (this.#cache.size > 40) this.#cache.delete(this.#cache.keys().next().value!);
    value.catch(() => { if (this.#cache.get(id)?.value === value) this.#cache.delete(id); });
    return value;
  }

  async groups(guid: string): Promise<Group[]> {
    const c = await this.company(guid);
    return this.#cached(c, 'groups', async () => {
      const all = rows(await this.#t.send(catalog.groups(c.name)));
      // Every company has built-in groups, so an empty list means the company was not found.
      if (!all.length) throw new CompanyUnavailable('Tally returned no groups for this company. Check that it is still open.');
      const byName = new Map(all.map((g) => [text(g.metadata.name), { parent: text(g.parent), reserved: text(g.metadata.reservedname) }]));
      const builtIn = (group: string) => {
        const seen = new Set<string>();
        for (let g = group; byName.has(g) && !seen.has(g); g = byName.get(g)!.parent) {
          seen.add(g);
          if (byName.get(g)!.reserved) return byName.get(g)!.reserved;
        }
        return '';
      };
      return all.map((g): Group => ({
        guid: text(g.guid), name: text(g.metadata.name), parent: text(g.parent), builtIn: builtIn(text(g.metadata.name)), revenue: val(g.isrevenue) === true, names: names(g),
      })).sort((a, b) => a.name.localeCompare(b.name));
    }, String(c.masters));
  }

  async ledgers(guid: string): Promise<Ledger[]> {
    const groups = new Map((await this.groups(guid)).map((g) => [g.name, g.builtIn]));
    const c = await this.company(guid);
    return this.#cached(c, 'ledgers', async () => {
      const led = rows(await this.#t.send(catalog.ledgers(c.name)));
      if (!led.length) throw new CompanyUnavailable('Tally returned no ledgers for this company. Check that it is still open.');
      return led.map((l): Ledger => {
        const builtIn = groups.get(text(l.parent)) ?? '';
        return {
          guid: text(l.guid), name: text(l.metadata.name), group: text(l.parent), billWise: val(l.isbillwiseon) === true, balance: orNull(() => paise(l.closingbalance)),
          kind: builtIn === 'Cash-in-Hand' ? 'cash' : builtIn === 'Bank Accounts' || builtIn === 'Bank OD A/c' ? 'bank' : 'other', builtIn, names: names(l),
          opening: orNull(() => paise(l.openingbalance)), dutyHead: text(l.gstdutyhead),
          alterId: int(l.alterid), openingBills: list(l.billallocations).some((b) => text(b?.name)),
        };
      }).sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  /** What new vouchers and ledgers can be made from. */
  async setup(guid: string): Promise<Setup> {
    const groups = await this.groups(guid);
    const c = await this.company(guid);
    return this.#cached(c, 'setup', async () => {
      const read = async (r: catalog.TallyRequest) => rows(await this.#t.send(r));
      const types = await read(catalog.voucherTypes(c.name));
      if (!types.length) throw new CompanyUnavailable('Tally returned no voucher types for this company. Check that it is still open.');
      const items = await read(catalog.stockItems(c.name));
      const units = new Map((items.length ? await read(catalog.units(c.name)) : []).map((u) => [text(u.metadata.name), u]));
      const byName = new Map(types.map((t) => [text(t.metadata.name), t]));
      const base = (t: any) => {
        const seen = new Set<any>();
        for (let x = t; x && !seen.has(x); x = byName.get(text(x.parent))) { seen.add(x); if (text(x.metadata.reservedname)) return text(x.metadata.reservedname); }
        return '';
      };
      return {
        groups,
        types: types.map((t) => ({
          guid: text(t.guid), name: text(t.metadata.name), base: base(t), own: !text(t.metadata.reservedname), active: val(t.isactive) === true,
          numbering: text(t.numberingmethod), optional: val(t.isoptional) === true,
        })).sort((a, b) => a.name.localeCompare(b.name)),
        items: items.map((i) => {
          const u = units.get(text(i.baseunits));
          const problem = !u ? 'It has no unit.' : val(u.issimpleunit) !== true ? 'Its unit is made of two units.' : val(i.isbatchwiseon) === true ? 'It is kept in batches.' : '';
          return { guid: text(i.guid), name: text(i.metadata.name), unit: text(i.baseunits), decimals: u ? int(u.decimalplaces) : 0, problem };
        }).sort((a, b) => a.name.localeCompare(b.name)),
        godowns: items.length ? (await read(catalog.godowns(c.name))).map((g) => ({ guid: text(g.guid), name: text(g.metadata.name) })) : [],
      };
    }, String(c.masters));
  }

  async vouchers(guid: string, from: string, to: string): Promise<Voucher[]> {
    const c = await this.company(guid);
    const [first, last] = [safeDay(from, false), safeDay(to, true)];
    const all: Voucher[] = await this.#cached(c, `vouchers|${first}|${last}`, async () => {
      const found = rows(await this.#t.send(catalog.vouchersBetween(c.name, first, last))).map(toVoucher);
      if (found.some((v) => v.date < first || v.date > last)) throw new BadReply('Tally returned vouchers outside the dates asked for');
      return found.sort((a, b) => b.date.localeCompare(a.date) || b.masterId - a.masterId);
    });
    return all.filter((v) => v.date >= from && v.date <= to);
  }

  /** One voucher as it is now, or null when it is gone. Never cached. */
  async voucher(guid: string, masterId: number): Promise<Voucher | null> {
    const c = await this.company(guid);
    const found = rows(await this.#t.send(catalog.voucherById(c.name, masterId))).map(toVoucher);
    if (found.some((v) => v.masterId !== masterId || !v.guid.startsWith(c.guid))) throw new BadReply('Tally returned another voucher than the one asked for');
    return found[0] ?? null;
  }

  /** Never cached: used to find out what a write really did. */
  async changedSince(c: Company, alterId: number): Promise<Voucher[]> {
    return rows(await this.#t.send(catalog.vouchersChangedSince(c.name, alterId))).map(toVoucher);
  }

  /** Every inventory master, read whole. Units, groups and the rest are few, so one read each is enough. */
  async inventory(guid: string): Promise<Inventory> {
    const c = await this.company(guid);
    return this.#cached(c, 'inventory', async () => {
      const read = async (r: catalog.TallyRequest) => rows(await this.#t.send(r));
      const [groups, categories, godowns, units, items] = await Promise.all([
        read(catalog.stockGroups(c.name)), read(catalog.stockCategories(c.name)), read(catalog.godowns(c.name)), read(catalog.units(c.name)), read(catalog.stockItems(c.name))]);
      const under = (x: any) => { const p = text(x); return p === 'Primary' || p === 'Not Applicable' ? '' : p; };
      const master = (x: any): StockMaster => ({ guid: text(x.guid), name: text(x.metadata.name), names: names(x), under: under(x.parent) });
      const byName = <T extends { name: string }>(a: T[]) => a.sort((x, y) => x.name.localeCompare(y.name));
      return {
        groups: byName(groups.map(master)), categories: byName(categories.map(master)), godowns: byName(godowns.map(master)),
        units: byName(units.map((u): Unit => ({ guid: text(u.guid), name: text(u.metadata.name), names: [text(u.metadata.name)], formalName: text(u.originalname),
          simple: val(u.issimpleunit) === true, decimals: orNull(() => int(u.decimalplaces)) ?? 0 }))),
        items: byName(items.map((i): InventoryItem => ({
          ...master(i), category: under(i.category), unit: text(i.baseunits), batches: val(i.isbatchwiseon) === true,
          opening: { quantity: text(i.openingbalance), paise: orNull(() => paise(i.openingvalue)) },
          closing: { quantity: text(i.closingbalance), paise: orNull(() => paise(i.closingvalue)) },
        }))),
      };
    }, String(c.masters) + '|' + c.vouchers);
  }

  /**
   * Bills an entry on this date may settle. Tally shows what was due on that date, so a bill paid later still looks open.
   * The amount is therefore never more than what is due today (R16). `except` is a voucher being changed: it must not count against itself.
   */
  /** One of Tally's own reports. The caller must have checked that a group exists (R27). */
  async report(guid: string, ask: ReportAsk): Promise<Report> {
    const c = await this.company(guid);
    if (catalog.isStockReport(ask.name)) return this.#stockReport(c, ask);
    const [groups, ledgers] = await Promise.all([this.groups(guid), this.ledgers(guid)]);
    if (ask.group !== null && !groups.some((g) => g.name === ask.group)) throw new CompanyUnavailable(`There is no group called ${ask.group} in this company.`);
    return this.#cached(c, `report|${ask.name}|${ask.group}|${ask.from}|${ask.to}`, async () => {
      const r = await this.#t.send(catalog.report(c.name, ask.name, ask.from, ask.to, ask.group));
      if (text(r?.status) !== '1') throw new BadReply(`Tally did not send the ${ask.name}: ${list(r?.error_list).map(text).join(' ') || 'no reason given'}`);
      const groupNames = new Set(groups.map((g) => g.name));
      const ledgerGuid = new Map(ledgers.map((l) => [l.name, l.guid]));
      return readReport(ask.name, r.data ?? {}, (name) => (groupNames.has(name) ? { group: name } : ledgerGuid.has(name) ? { ledger: ledgerGuid.get(name)! } : null));
    });
  }

  /** Stock reports. An unknown stock group or category gives an empty report, so it is checked first (R28). */
  async #stockReport(c: Company, ask: ReportAsk): Promise<Report> {
    const inv = await this.inventory(c.guid);
    const groups = new Set(inv.groups.map((g) => g.name));
    const categories = new Set(inv.categories.map((g) => g.name));
    if (ask.group !== null && !(ask.name === 'Stock Group Summary' ? groups : categories).has(ask.group)) {
      throw new CompanyUnavailable(`There is no stock ${ask.name === 'Stock Group Summary' ? 'group' : 'category'} called ${ask.group} in this company.`);
    }
    return this.#cached(c, `report|${ask.name}|${ask.group}|${ask.from}|${ask.to}`, async () => {
      const r = await this.#t.send(catalog.report(c.name, ask.name, ask.from, ask.to, ask.group));
      if (text(r?.status) !== '1') throw new BadReply(`Tally did not send the ${ask.name}: ${list(r?.error_list).map(text).join(' ') || 'no reason given'}`);
      return { kind: 'stock', lines: list(r.data?.dspaccbody?.dspaccline).map((x): StockLine => {
        const name = text(x?.dspaccname?.dspdispname);
        const s = list(x?.dspstkinfo)[0]?.dspstkcl ?? {};
        const open = ask.name === 'Godown Summary' ? null : groups.has(name) ? { stockGroup: name } : categories.has(name) ? { stockCategory: name } : null;
        return { name, quantity: text(s.dspclqty), rate: text(s.dspclrate), paise: paise(s.dspclamta ?? ''), open };
      }) };
    });
  }

  async openBills(guid: string, type: catalog.EntryType, date: string, today: string, except: Voucher | null = null): Promise<Bill[]> {
    const then = await this.#billsWithout(guid, type, date, except);
    if (date >= today) return then;
    const now = new Map((await this.#billsWithout(guid, type, today, except)).map((b) => [`${b.party}\n${b.name}`, b.due]));
    return then.map((b) => ({ ...b, due: Math.min(b.due, now.get(`${b.party}\n${b.name}`) ?? 0) })).filter((b) => b.due > 0);
  }

  async #billsWithout(guid: string, type: catalog.EntryType, to: string, except: Voucher | null): Promise<Bill[]> {
    const own = (except && !except.cancelled && except.date <= to ? except.lines ?? [] : []).flatMap((l) => l.bills.map((b) => ({ ...b, party: l.ledger })));
    const bills = await this.#billsAt(guid, type, to);
    if (!own.length) return bills;
    const other = await this.#billsAt(guid, type === 'Receipt' ? 'Payment' : 'Receipt', to);
    const key = (b: { party: string; name: string }) => `${b.party}\n${b.name}`;
    const due = new Map([...bills.map((b) => [key(b), b] as const), ...other.map((b) => [key(b), { ...b, due: -b.due }] as const)]);
    for (const b of own) due.set(key(b), { name: b.name, party: b.party, due: (due.get(key(b))?.due ?? 0) + catalog.partySign(type) * b.paise });
    return [...due.values()].filter((b) => b.due > 0);
  }

  async #billsAt(guid: string, type: catalog.EntryType, to: string): Promise<Bill[]> {
    const c = await this.company(guid);
    return this.#cached(c, `bills|${type}|${to}`, async () => {
      const r = await this.#t.send(catalog.openBills(c.name, type, c.booksFrom, to));
      if (text(r?.status) !== '1') throw new BadReply('Tally could not list the open bills');
      return list(r.data?.billbody?.billdetail).map((b) => ({
        name: text(b.billfixed?.billref), party: text(b.billfixed?.billparty), due: -catalog.partySign(type) * paise(b.billcl),
      })).filter((b) => b.name && b.due > 0);
    });
  }

  /** Whether Tally's log shows it refused the date of an entry sent since this time. It logs such a date as blank (R10). */
  /**
   * What Tally wrote to its Event Log since a moment, oldest first (R29). The log holds every company's imports since Tally started, without
   * a company name, to the second. Writes go one at a time, so lines from that second on belong to the last write, unless someone imported in Tally meanwhile.
   */
  async logSince(c: Company, sentAt: number, today: string): Promise<string[]> {
    const r = await this.#t.send(catalog.eventLog(c.name, today));
    const since = Math.floor(sentAt / 1000) * 1000;
    return list(r?.data?.eventloginfo?.eventlogdetails?.eventlogdetails)
      .filter((e) => logTime(text(e?.eventdatetime)) >= since)
      .sort((a, b) => (Number(text(a?.eventslno)) || 0) - (Number(text(b?.eventslno)) || 0))
      .map((e) => text(e.eventmessage)).filter(Boolean);
  }
}

/** A voucher refused for its date: Tally logs it with a blank date (R10). */
export const dateRefusedIn = (lines: string[], type: string) =>
  lines.some((m) => m.startsWith('Error Importing: Voucher')) && lines.includes('Date:') && lines.includes(`Voucher Type: ${type}`);

/**
 * Tally's log, as a person can read it. A refusal comes as "Line 0: Cannot be deleted!", which is Tally's reason.
 * An exception only names what it could not import, and a blank field shows as "Date:" (R29).
 */
export function tallyWords(lines: string[]): string[] {
  return [...new Set(lines.map((m) => m.replace(/^Error Importing:\s*Voucher\b.*$/, 'Could not import the voucher') // the name after it is not the voucher's
    .replace(/^Line\s+\d+:\s*/, '').replace(/^Error Importing:\s*/, 'Could not import ').replace(/^(\w[\w ]*):$/, '$1: blank')))].slice(0, 8);
}


/**
 * Education mode reads any day but the 1st, 2nd and 31st as blank, even in a filter, and then returns nothing or everything (R24).
 * So a list is asked for from the 1st of a month, or up to the 1st of the next, and cut to size here.
 */
function safeDay(day: string, up: boolean) {
  if (['01', '02', '31'].includes(day.slice(6))) return day;
  const month = Number(day.slice(0, 4)) * 12 + Number(day.slice(4, 6)) - 1 + (up ? 1 : 0);
  return `${Math.floor(month / 12)}${String((month % 12) + 1).padStart(2, '0')}01`;
}

/** Tally's log time, such as "10-Dec-26 5:42:16 PM", on this computer's clock. */
function logTime(s: string) {
  const m = /^(\d{1,2})-([A-Z][a-z]{2})-(\d{2}) (\d{1,2}):(\d{2}):(\d{2}) (AM|PM)$/.exec(s);
  if (!m) return NaN;
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[2]);
  return month < 0 ? NaN : new Date(2000 + Number(m[3]), month, Number(m[1]), (Number(m[4]) % 12) + (m[7] === 'PM' ? 12 : 0), Number(m[5]), Number(m[6])).getTime();
}

/** A record's name and its aliases. */
const names = (x: any): string[] => [...new Set([text(x.metadata.name), ...list(x.languagename).flatMap((l) => list(l?.name)).filter((n) => typeof n === 'string').map(text)])];

const OURS = ['oldauditentryids', 'ratedetails', 'billallocations', 'bankallocations', 'batchallocations', 'accountingallocations',
  'inventoryallocations']; // the goods once more, under the ledger they are booked to
const NAMES: Record<string, string> = { categoryallocations: 'cost centres', costcentreallocations: 'cost centres', basicuserdescription: 'extra descriptions' };
/** Whether anything was filled in, however deep. */
const filled = (x: any): boolean => (Array.isArray(x) ? x.some(filled)
  : x && typeof x === 'object' ? Object.entries(x).some(([k, v]) => k !== 'metadata' && k !== 'type' && filled(v))
    : typeof x === 'string' && !/^(0(\.0+)?|Not Applicable|)$/.test(text(x)));

/** Lines are replaced as a whole when a voucher is changed, so anything on them that this app does not know would be lost. */
function extrasOf(v: any): string[] {
  const out = new Set<string>();
  const look = (x: any) => {
    if (!x || typeof x !== 'object') return;
    for (const [k, value] of Object.entries<any>(x)) {
      if (value && typeof value === 'object' && !('value' in value) && !OURS.includes(k) && k !== 'metadata' && filled(value)) out.add(NAMES[k] ?? 'details this app does not know');
    }
    if (list(x.ratedetails).some((r) => filled(r?.gstrate) || filled(r?.gstrateperunit))) out.add('GST rates');
    if (filled(x.discount)) out.add('a discount');
    if (list(x.billallocations).some((b) => filled(b?.billcreditperiod))) out.add('credit periods');
    list(x.accountingallocations).forEach(look);
  };
  [...list(v.allledgerentries), ...list(v.allinventoryentries)].forEach(look);
  if (list(v.allinventoryentries).some((i) => list(i?.batchallocations).filter((b) => text(b?.godownname)).length > 1)) out.add('goods split over several places');
  const batches = list(v.allinventoryentries).flatMap((i) => list(i?.batchallocations)).filter((b) => text(b?.godownname));
  if (batches.some((b) => !['Primary Batch', ''].includes(text(b.batchname)))) out.add('batches');
  if (batches.some((b) => filled(b.orderno) && filled(b.trackingnumber))) out.add('links to an order and a note');
  if (list(v.allinventoryentries).some((i) => list(i?.accountingallocations).filter((b) => text(b?.ledgername)).length > 1)) out.add('goods split over several ledgers');
  if (list(v.allinventoryentries).some((i) => text(i?.stockitemname) && text(i.actualqty) !== text(i.billedqty))) out.add('different actual and billed quantities');
  return [...out];
}

/** Each report has its own layout. A zero amount comes as an empty object or not at all (R27). */
function readReport(name: catalog.ReportName, d: any, open: (name: string) => ReportLine['open']): Report {
  const line = (name: string, amount: unknown, lines: ReportLine[] = []): ReportLine => {
    const n = name.replace(/\s*:$/, '');
    return { name: n, paise: paise(amount ?? ''), lines, open: open(n) };
  };
  const nameOf = (x: any) => text(x?.dspaccname?.dspdispname ?? x?.dspdispname);
  if (name === 'Balance Sheet') {
    // The profit line is the result of the profit and loss account, so it leads there rather than to its ledger.
    const side = (s: any) => list(s?.bsdetail).map((x) => line(nameOf(x.bsname), list(x.bsamt)[0]?.bsmainamt))
      .map((l) => (l.name === 'Profit & Loss A/c' ? { ...l, open: { report: 'profit' as const } } : l));
    return { kind: 'balance', liabilities: side(d.bsbody?.bsinfo?.bssources), assets: side(d.bsbody?.bsinfo?.bsapp) };
  }
  if (name === 'Profit and Loss') {
    const amountOf = (x: any) => { const a = list(x?.plamt)[0]; return a?.bsmainamt ?? a?.plsubamt; };
    // Lines under a line, such as purchases under the cost of sales, sit in objects of their own.
    const below = (x: any): ReportLine[] => Object.entries(x ?? {}).filter(([k, v]) => k !== 'dspaccname' && k !== 'plamt' && v && typeof v === 'object')
      .flatMap(([, v]: [string, any]) => (v.dspaccname ? [line(nameOf(v), amountOf(v), below(v))] : below(v)));
    const lines = Object.values(d.plbody ?? {}).flatMap((s: any) => list(s?.pldetail).map((x) => line(nameOf(x), amountOf(x), below(x))));
    return { kind: 'profit', lines, profit: lines.reduce((t, l) => t + l.paise, 0) };
  }
  if (name === 'Ratio Analysis') {
    const pairs = (s: any) => list(s?.ratiodetail).map((x) => ({ name: text(x.rationame), value: text(list(x.ratiovalue)[0]) }));
    return { kind: 'ratios', figures: pairs(d.ratiobody?.ratioinfo?.ratiovertgroups), ratios: pairs(d.ratiobody?.ratioinfo?.ratiovertratios) };
  }
  return { kind: 'balances', lines: list(d.dspaccbody?.dspaccline).map((x) => {
    const info = list(x.dspaccinfo)[0];
    return { ...line(nameOf(x), ''), paise: paise(info?.dspcldramt?.dspcldramta ?? '') + paise(info?.dspclcramt?.dspclcramta ?? '') };
  }) };
}

/** "2-Dec-26" as Tally writes it, or 20261202. Blank when it is neither. */
function dayOf(s: string) {
  if (/^\d{8}$/.test(s)) return s;
  const m = /^(\d{1,2})-([A-Z][a-z]{2})-(\d{2}|\d{4})$/.exec(s);
  const month = m ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[2]) + 1 : 0;
  return m && month ? `${m[3].padStart(4, '20')}${String(month).padStart(2, '0')}${m[1].padStart(2, '0')}` : '';
}

function toVoucher(v: any): Voucher {
  const lines = orNull(() => list(v.allledgerentries).filter((l) => text(l?.ledgername)).map((l): VoucherLine => ({
    ledger: text(l.ledgername), paise: paise(l.amount),
    bills: list(l.billallocations).filter((b) => text(b?.name)).map((b) => ({ name: text(b.name), type: text(b.billtype), paise: paise(b.amount) })),
    bank: list(l.bankallocations).filter((b) => text(b?.amount) || text(b?.bankersdate)).map((b) => ({ mode: text(b.transfermode), reference: text(b.instrumentnumber), kind: text(b.transactiontype), bankDate: dayOf(text(b.bankersdate)) })),
  })));
  return {
    guid: text(v.guid), masterId: int(v.masterid), alterId: int(v.alterid), type: text(v.metadata.vchtype),
    number: text(v.vouchernumber), date: text(v.date), party: text(v.partyledgername), narration: text(v.narration),
    lines, total: lines && lines.reduce((s, l) => s + Math.max(0, -l.paise), 0), reference: text(v.reference),
    items: orNull(() => list(v.allinventoryentries).filter((i) => text(i?.stockitemname)).map((i): VoucherItem => {
      const batch = list(i.batchallocations)[0];
      const link = [text(batch?.orderno), text(batch?.trackingnumber)].find((x) => x && x !== 'Not Applicable') ?? '';
      return { item: text(i.stockitemname), quantity: text(i.actualqty), rate: text(i.rate), paise: paise(i.amount), godown: text(batch?.godownname), tracking: link,
        due: dayOf(text(batch?.orderduedate)), account: text(list(i.accountingallocations)[0]?.ledgername) };
    })),
    cancelled: val(v.iscancelled) === true, optional: val(v.isoptional) === true, postDated: val(v.ispostdated) === true,
    ref: { guid: text(v.guid), remoteId: text(v.metadata.remoteid), key: text(v.metadata.vchkey), view: text(v.metadata.objview), type: text(v.metadata.vchtype) },
    extras: extrasOf(v),
  };
}
