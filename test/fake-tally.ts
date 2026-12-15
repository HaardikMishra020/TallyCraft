// Behaves like the real TallyPrime did in our tests, including the parts that surprised us.
// If the real one does something else, change this file first. Rule numbers refer to docs/TALLY_RULES.md.
import fs from 'node:fs';
import http from 'node:http';

type Saved = { master: number; alter: number; guid: string; remote: string; number: string; body: any; type: string; cancelled?: boolean };
export type FakeCompany = { name: string; guid: string; masters: number; vouchers: number; saved: Saved[]; exceptions: any[]; ledgers: any[]; groups: any[]; types: any[]; items: any[]; units: any[]; godowns: any[]; stockGroups: any[]; categories: any[]; gst: boolean };

const typed = (type: string, value: unknown) => ({ type, value });
const KNOWN = ['Company', 'Group', 'Ledger', 'Voucher', 'StockItem', 'Unit', 'TaxUnit', 'VoucherType', 'Godown', 'StockGroup', 'StockCategory'];
const STOCK = ['Unit', 'StockGroup', 'StockCategory', 'Godown', 'StockItem'];
/** R17: spaces, capitals and punctuation do not make a different name. */
const sameName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const named = (type: string, name: string, reservedname = '', aliases: string[] = []) =>
  ({ metadata: { type, name, reservedname }, languagename: [{ name: [{ metadata: true, type: 'String' }, name, ...aliases] }] });

/** Replies of the real Tally for a small test company: capital 5,00,000, a sale of 1,20,000, a purchase of 70,000, rent of 25,000 (R27). */
const SAVED_REPORTS: Record<string, unknown> = JSON.parse(fs.readFileSync(new URL('./fixtures/reports.json', import.meta.url), 'utf8'));
const REPORT_REPLIES = new Set(['Balance Sheet', 'Profit and Loss', 'Trial Balance', 'Ratio Analysis', 'Group Summary', 'Group Outstandings',
  'Stock Summary', 'Godown Summary', 'Stock Group Summary', 'Stock Category Summary']);
/** The real Tally's inventory in a test company, read with the app's own requests (R28): two units, a stock group renamed by a near-duplicate, a category,
 * a second godown, and two items with opening stock. One holds 2 pieces where 1.5 was sent (R18). */
const SAVED_STOCK: Record<string, any> = JSON.parse(fs.readFileSync(new URL('./fixtures/stock.json', import.meta.url), 'utf8'));
const GROUP_VARIABLES = ['GroupName', 'StockGroupName', 'StockCategoryName'];

export class FakeTally {
  companies: FakeCompany[] = [];
  /** True while an error box is open: nothing gets a reply. */
  frozen = false;
  /** What goes wrong with the next write. */
  fault: '' | 'lose reply after saving' | 'lose reply before saving' | 'save differently' | 'odd counts' | 'exception' | 'cannot be deleted' = '';
  /** Someone else's work, done in Tally just before the next write is saved. */
  meanwhile: (() => void) | null = null;
  /** Education mode accepts only the 1st, 2nd and 31st. */
  licensed = false;
  events: { eventslno?: number; eventname: string; eventtype: string; eventmessage: string; eventdatetime: string }[] = [];
  posts: { headers: http.IncomingHttpHeaders; body: any }[] = [];
  reportsAsked: { id: string; variables: Record<string, string> }[] = [];
  active = 0;
  mostAtOnce = 0;
  #next = 100;
  #server = http.createServer((q, s) => this.#handle(q, s));

  constructor() { this.add('Sample Co', 'aaaaaaaa-0000-0000-0000-000000000001'); }

  add(name: string, guid: string) {
    const led = (n: number, ledger: string, parent: string, billWise = false, balance: unknown = '') =>
      ({ metadata: { type: 'Ledger', name: ledger, reservedname: '' }, guid: typed('String', `${guid}-${n}`), parent: typed('String', parent),
        isbillwiseon: typed('Logical', billWise), alterid: typed('Number', ` ${n}`), closingbalance: typed('Amount', balance) });
    const group = (n: number, g: string, parent: string, reserved = g, isrevenue = false) =>
      ({ ...named('Group', g, reserved), guid: typed('String', `${guid}-g${n}`), parent: typed('String', parent), isrevenue: typed('Logical', isrevenue) });
    const vtype = (n: number, t: string, isactive = true, parent = t) => ({ ...named('Voucher Type', t, parent === t ? t : ''), guid: typed('String', `${guid}-t${n}`),
      parent: typed('String', parent), isactive: typed('Logical', isactive), numberingmethod: typed('String', 'Default'), isoptional: typed('Logical', false) });
    const c: FakeCompany = { name, guid, masters: 50, vouchers: 10, saved: [], exceptions: [], gst: false,
      groups: [
        group(1, 'Cash-in-Hand', 'Current Assets'), group(2, 'Current Assets', '\u0004 Primary'), group(3, 'Banks Renamed', 'Current Assets', 'Bank Accounts'),
        group(4, 'Our Banks', 'Banks Renamed', ''), group(5, 'Sundry Debtors', 'Current Assets'), group(6, 'Sundry Creditors', 'Current Liabilities'),
        group(7, 'Current Liabilities', '\u0004 Primary'), group(8, 'Sales Accounts', '\u0004 Primary', 'Sales Accounts', true), group(9, 'Duties & Taxes', 'Current Liabilities'),
        group(10, 'Indirect Expenses', '\u0004 Primary', 'Indirect Expenses', true), group(11, 'Capital Account', '\u0004 Primary')],
      types: [...['Contra', 'Credit Note', 'Debit Note', 'Journal', 'Payment', 'Physical Stock', 'Purchase', 'Receipt', 'Sales', 'Stock Journal'].map((t, i) => vtype(i, t)),
        ...['Delivery Note', 'Memorandum', 'Payroll', 'Receipt Note', 'Rejections In', 'Sales Order'].map((t, i) => vtype(20 + i, t, false)), vtype(40, 'Cash Sale', true, 'Sales')],
      items: [], units: [], stockGroups: [], categories: [], godowns: [{ ...named('Godown', 'Main Location'), guid: typed('String', `${guid}-w1`), parent: typed('String', '\u0004 Primary') }],
      ledgers: [
      led(1, 'Cash', 'Cash-in-Hand', false, '-500.00'), led(2, 'City Bank', 'Our Banks'), led(3, 'Sharma Traders', 'Sundry Debtors', true, '-100.00'),
      led(4, 'Walk-in', 'Sundry Debtors'), led(5, 'Profit & Loss A/c', '\u0004 Primary'), led(6, 'Overseas', 'Sundry Debtors', false, '$ 5.00 @ 80'),
    ] };
    this.companies.push(c);
    return c;
  }

  get co() { return this.companies[0]; }
  get writes() { return this.posts.filter((p) => p.headers.tallyrequest === 'import'); }

  /** A unit and a stock item counted in it. */
  stock(item = 'Cotton', unit = 'kg', decimals = 2, c = this.co) {
    const n = ++this.#next;
    c.units.push({ ...named('Unit', unit), name: typed('String', unit), guid: typed('String', `${c.guid}-${n}u`), issimpleunit: typed('Logical', true), decimalplaces: typed('Number', ` ${decimals}`) });
    c.items.push({ ...named('Stock Item', item), guid: typed('String', `${c.guid}-${n}`), parent: typed('String', '\u0004 Primary'), baseunits: typed('String', unit), isbatchwiseon: typed('Logical', false) });
    c.masters++;
    return `${c.guid}-${n}`;
  }

  /** The inventory saved from the real Tally, with its stock reports. */
  inventory(c = this.co) {
    c.stockGroups = structuredClone(SAVED_STOCK.StockGroup); c.categories = structuredClone(SAVED_STOCK.StockCategory);
    c.godowns = structuredClone(SAVED_STOCK.Godown); c.units = structuredClone(SAVED_STOCK.Unit); c.items = structuredClone(SAVED_STOCK.StockItem);
    c.masters++;
  }

  save(c: FakeCompany, body: any, type = body.vouchertypename, remote = '') {
    const master = ++this.#next;
    const v = { master, alter: ++c.vouchers, guid: `${c.guid}-${master}`, remote, number: String(c.saved.length + 1), body, type };
    c.saved.push(v);
    return v;
  }

  /** A positive amount is owed to us, a negative one is owed by us. */
  bill(name: string, party: string, amount: string, date = '20260401') {
    const neg = (a: string) => (a.startsWith('-') ? a.slice(1) : `-${a}`);
    this.save(this.co, { date, vouchertypename: 'Journal', narration: '', allledgerentries: [
      { ledgername: party, amount: neg(amount), billallocations: [{ name, billtype: 'New Ref', amount: neg(amount) }] },
      { ledgername: 'Sales', amount }] });
  }

  /** R29: one log for every company, newest first, to the second, without a company name. */
  log(messages: string[], eventname = 'Sync', at = new Date()) {
    const [, mon, d, y] = at.toDateString().split(' ');
    const eventdatetime = `${Number(d)}-${mon}-${y.slice(2)} ${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, '0')}:${String(at.getSeconds()).padStart(2, '0')} ${at.getHours() < 12 ? 'AM' : 'PM'}`;
    for (const eventmessage of messages) this.events.unshift({ eventslno: this.events.length + 1, eventname, eventtype: 'Error', eventmessage, eventdatetime });
  }

  /** The real log shows a refused date as blank (R10). The name after "Voucher -" is not the voucher's. */
  logDateRefusal(type: string, at = new Date()) { this.log(['Error Importing: Voucher - zbgahnd', 'Date:', `Voucher Type: ${type}`], 'Sync', at); }

  port = 0;
  start = () => new Promise<number>((r) => this.#server.listen(0, '127.0.0.1', () => r(this.port = (this.#server.address() as any).port)));
  stop() { this.#server.closeAllConnections(); this.#server.close(); }

  #handle(q: http.IncomingMessage, s: http.ServerResponse) {
    const chunks: Buffer[] = [];
    q.on('data', (c) => chunks.push(c));
    q.on('end', () => {
      if (q.method === 'GET') { if (!this.frozen) s.end('<RESPONSE>TallyPrime Server is Running</RESPONSE>'); return; }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      this.posts.push({ headers: q.headers, body });
      this.mostAtOnce = Math.max(this.mostAtOnce, ++this.active);
      s.on('close', () => { this.active--; });
      if (this.frozen) return;
      const out = q.headers.tallyrequest === 'import' ? this.#import(body) : this.#export(q.headers, body);
      if (out) setTimeout(() => s.end(JSON.stringify(out)), 2);
    });
  }

  #company(body: any) {
    const name = body.static_variables.find((v: any) => v.name === 'svCurrentCompany')?.value;
    return this.companies.find((c) => c.name === name);
  }

  #export(h: http.IncomingHttpHeaders, body: any) {
    const ok = (collection: any[]) => ({ status: '1', data: { metadata: {}, collection } });
    const c = this.#company(body);
    if (h.type === 'data') {
      if (h.id === 'Event Log') return { status: '1', data: { eventloginfo: { eventlogdetails: { eventlogdetails: this.events } } } };
      const id = String(h.id);
      if (REPORT_REPLIES.has(id)) { // R27: replies saved from the real Tally. An unknown group gives an empty report, not an error
        this.reportsAsked.push({ id, variables: Object.fromEntries(body.static_variables.map((v: any) => [v.name, v.value])) });
        const group = body.static_variables.find((v: any) => GROUP_VARIABLES.includes(v.name))?.value;
        if (id.startsWith('Stock') || id === 'Godown Summary') return { status: '1', data: SAVED_STOCK[`${id}|${group ?? ''}`] ?? {} };
        return { status: '1', data: SAVED_REPORTS[group ? `${id}|${group}` : id] ?? {} };
      }
      if (h.id !== 'Bills Receivable' && h.id !== 'Bills Payable') return { status: '0', error_list: [`Could not find Report '${h.id}'!`] };
      const due = new Map<string, number>();
      const to = body.static_variables.find((v: any) => v.name === 'svToDate').value; // R16: later payments are not counted
      for (const v of (c?.saved ?? []).filter((x) => x.body.date <= to)) for (const l of v.body.allledgerentries) for (const b of l.billallocations ?? []) {
        due.set(`${b.name}|${l.ledgername}`, (due.get(`${b.name}|${l.ledgername}`) ?? 0) + Number(b.amount));
      }
      const detail = [...due].filter(([, a]) => (h.id === 'Bills Receivable' ? a < 0 : a > 0)).map(([k, a]) => ({ billfixed: { billref: k.split('|')[0], billparty: k.split('|')[1] }, billcl: [a] })); // R11
      return { status: '1', data: detail.length ? { billbody: { billdetail: detail } } : {} };
    }
    const [def, filterDef] = body.tdlmessage[0].definitions;
    const type = def.attributes[0].Type;
    if (!KNOWN.includes(type)) { this.frozen = true; return null; } // R1
    if (type === 'Company') {
      return ok(this.companies.map((x) => ({ metadata: { type, name: x.name }, name: typed('String', x.name), guid: typed('String', x.guid),
        booksfrom: typed('Date', '20260401'), isgston: typed('Logical', x.gst), altmstid: typed('Number', ` ${x.masters}`), ...(x.vouchers ? { altvchid: typed('Number', ` ${x.vouchers}`) } : {}) }))); // R26: left out until the first voucher
    }
    if (!c) return ok([]); // R3: no error
    const masters = { Group: c.groups, Ledger: c.ledgers, VoucherType: c.types, StockItem: c.items, Unit: c.units, Godown: c.godowns, StockGroup: c.stockGroups, StockCategory: c.categories }[type as string];
    if (masters) return ok(masters);
    // R9: svFromDate and svToDate are ignored. Only the filter counts.
    const f: string = filterDef?.value ?? '';
    const since = /^\$AlterID > (\d+)$/.exec(f);
    const id = /^\$MasterID = (\d+)$/.exec(f);
    const dates = [...f.matchAll(/"(\d\d)-(\d\d)-(\d{4})"/g)].map((m) => (this.licensed || ['01', '02', '31'].includes(m[1]) ? m[3] + m[2] + m[1] : '')); // R24: any other day is blank
    return ok(c.saved.filter((v) => (!id || v.master === Number(id[1])) && (since ? v.alter > Number(since[1]) : true) && (dates.length ? v.body.date >= dates[0] && v.body.date <= dates[1] : true))
      .map((v) => ({
        metadata: { type: 'Voucher', remoteid: v.guid, vchkey: `k${v.master}-${v.body.date}`, vchtype: v.type, objview: v.body.persistedview ?? 'Accounting Voucher View' }, // R7: our own ID is not returned
        date: typed('Date', v.body.date), guid: v.guid, narration: typed('String', v.body.narration), vouchernumber: v.number,
        partyledgername: v.body.partyledgername, masterid: typed('Number', ` ${v.master}`), alterid: typed('Number', ` ${v.alter}`),
        allledgerentries: v.body.allledgerentries, reference: v.body.reference ?? '', allinventoryentries: v.body.allinventoryentries,
        iscancelled: typed('Logical', !!v.cancelled), isoptional: typed('Logical', !!v.body.isoptional), ispostdated: typed('Logical', !!v.body.ispostdated),
      })));
  }

  #import(body: any) {
    const fault = this.fault;
    this.fault = '';
    if (fault === 'lose reply before saving') return null;
    this.meanwhile?.();
    this.meanwhile = null;
    const r = { created: 0, altered: 0, deleted: 0, lastvchid: 0, lastmid: 0, combined: 0, ignored: 0, errors: 0, cancelled: 0, exceptions: 0 };
    const done = { status: '1', data: { import_result: r } }; // R4: success whatever happened
    const c = this.#company(body);
    const { metadata, ...m } = body.tallymessage[0];
    if (metadata.type === 'Ledger' || metadata.type === 'Group') return this.#master(c, metadata, m, r, fault) ? done : null;
    if (STOCK.includes(metadata.type)) return this.#stock(c, metadata, m, r, fault) ? done : null;
    // R30: a change finds a voucher by the ID it was made with. One made in Tally has its GUID as that ID; one made by import keeps ours, which is never shown.
    const target = metadata.action === 'Create' ? undefined : c?.saved.find((v) => v.guid === m.guid && (v.remote || v.guid) === metadata.remoteid);
    if (metadata.action === 'Cancel' || metadata.action === 'Delete') return this.#remove(c, metadata.action, target, r, fault) ? done : null;
    const badDay = !this.licensed && ![1, 2, 31].includes(Number(m.date?.slice(6)));
    if (target && badDay) m.date = target.body.date; // R21: the rest is saved, with the old date
    // An invoice comes back with its parts merged into one list of ledgers, and a stock journal with both sides in one list of items.
    if (m.inventoryentriesin || m.inventoryentriesout) m.allinventoryentries = [...m.inventoryentriesin ?? [], ...m.inventoryentriesout ?? []];
    const accounts = (m.allinventoryentries ?? []).flatMap(({ accountingallocations = [], ...goods }: any) => accountingallocations.map((x: any) => ({ ...x, inventoryallocations: [goods] })));
    if (m.ledgerentries || accounts.length) m.allledgerentries = [m.ledgerentries[0], ...accounts, ...m.ledgerentries.slice(1)];
    m.allledgerentries ??= [];
    // R31: a Bank Date on a day Education mode refuses is dropped without a word, and the details are replaced as a whole, so the voucher is no longer reconciled.
    m.allledgerentries = m.allledgerentries.map((l: any) => (!l.bankallocations ? l : { ...l, bankallocations: l.bankallocations.map(({ bankersdate, ...b }: any) => ({
      transactiontype: 'Others', date: m.date, ...b, // details sent without a type are saved as "Others", dated as the voucher
      ...(bankersdate && (this.licensed || [1, 2, 31].includes(Number(bankersdate.slice(6)))) ? { bankersdate } : {}),
    })) }));
    for (const i of m.allinventoryentries ?? []) for (const x of [i, ...i.batchallocations ?? []]) { // R18: rounded without a word
      const [, q, unit] = /^\s*([\d.]+) (.*)$/.exec(x.actualqty)!;
      const d = Number(c?.units.find((u) => u.metadata.name === unit)?.decimalplaces.value ?? 0);
      x.actualqty = x.billedqty = ` ${Number(q).toFixed(d)} ${unit}`;
    }
    const unknown = c && (m.allledgerentries.some((l: any) => !c.ledgers.some((k) => k.metadata.name === l.ledgername))
      || (m.allinventoryentries ?? []).some((i: any) => !c.items.some((k) => k.metadata.name === i.stockitemname)) || m.vouchertypename === 'Physical Stock');
    const total = m.allledgerentries?.reduce((s: number, l: any) => s + Math.round(Number(l.amount) * 100), 0);
    const day = Number(m.date?.slice(6));
    const orders = (m.allinventoryentries ?? []).flatMap((i: any) => i.batchallocations ?? []).filter((b: any) => b.orderno);
    const badOrder = orders.some((b: any) => b.orderno !== m.reference || (!this.licensed && ![1, 2, 31].includes(Number(b.orderduedate.split('-')[0])))); // R19
    const badDate = !this.licensed && ![1, 2, 31].includes(day);
    if (c && target && total !== 0) { r.errors = 1; return done; }
    if (!c || total !== 0 || unknown || badOrder || badDate || fault === 'exception') { // R5, R10
      if (badDate) this.logDateRefusal(m.vouchertypename);
      else if (c) this.log(['Error Importing: Voucher - zpc', `Date: ${Number(m.date.slice(6))}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m.date.slice(4, 6)) - 1]}-${m.date.slice(2, 4)}`, `Voucher Type: ${m.vouchertypename}`]); // R29: any other exception names its date
      c?.exceptions.push(m);
      r.exceptions = 1;
      return done;
    }
    if (fault === 'save differently') m.narration = 'changed by Tally';
    delete m.guid;
    if (target) {
      // The lines are replaced as a whole. Anything else that was left out is kept.
      const { allledgerentries, allinventoryentries, ...kept } = target.body;
      Object.assign(target, { body: { ...kept, ...m }, alter: ++c.vouchers, cancelled: false });
      r.altered = 1; r.lastvchid = target.master;
      return this.#answer(done, fault);
    }
    const twin = metadata.remoteid && c.saved.find((v) => v.remote === metadata.remoteid); // R6, and R8: a deleted one is made again
    if (twin) { Object.assign(twin, { body: m, alter: ++c.vouchers }); r.altered = 1; r.lastvchid = twin.master; }
    else { r.lastvchid = this.save(c, m, metadata.vchtype, metadata.remoteid).master; r.created = 1; }
    return this.#answer(done, fault);
  }

  #answer(done: any, fault: string) {
    if (fault === 'lose reply after saving') return null;
    return fault === 'odd counts' ? { status: '1', data: { import_result: {} } } : done;
  }

  /** R22: a cancelled voucher keeps its number and date but has no lines. One that is already gone is an error. */
  #remove(c: FakeCompany | undefined, action: string, v: Saved | undefined, r: any, fault: string) {
    if (!c || !v || fault === 'exception' || fault === 'cannot be deleted') { r.errors = 1; if (fault === 'cannot be deleted') this.log(['Line     0: Cannot be deleted!'], 'Import'); return true; } // R29: a refusal gives its reason
    c.vouchers++;
    if (action === 'Delete') { c.saved.splice(c.saved.indexOf(v), 1); r.deleted = 1; } else {
      Object.assign(v, { alter: c.vouchers, cancelled: true, body: { date: v.body.date, narration: v.body.narration, partyledgername: '', allledgerentries: [], allinventoryentries: [] } });
      r.altered = 1;
    }
    return fault !== 'lose reply after saving';
  }

  /** R17: "create" changes a record that has the same name. A missing group becomes an exception, and another record's alias an error. */
  #master(c: FakeCompany | undefined, metadata: any, m: any, r: any, fault: string) {
    const all = metadata.type === 'Group' ? c?.groups : c?.ledgers;
    const self = metadata.action === 'Alter' ? all?.find((x) => x.metadata.name === metadata.name) : undefined;
    if (c && all && self) { // R21: fields left out are kept, and a taken name or a missing group is an error
      const name = m.name ?? metadata.name;
      if ((m.parent && !c.groups.some((g) => g.metadata.name === m.parent)) || all.some((x) => x !== self && sameName(x.metadata.name) === sameName(name))) { r.errors = 1; return true; }
      if (fault === 'save differently') m.parent = 'Current Assets';
      const aliases = (self.languagename?.[0].name ?? []).slice(2);
      for (const v of c.saved) for (const l of v.body.allledgerentries) if (l.ledgername === self.metadata.name) l.ledgername = name;
      Object.assign(self, named('Ledger', name, '', aliases), Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'name').map(([k, v]) => [k, typed(k === 'isbillwiseon' ? 'Logical' : 'String', v)])),
        { alterid: typed('Number', ` ${++c.masters}`) });
      r.altered = 1;
      return fault !== 'lose reply after saving';
    }
    m.name ??= metadata.name;
    if (!c || !all || !c.groups.some((g) => g.metadata.name === m.parent) || fault === 'exception') { c?.exceptions.push(m); r.exceptions = 1; this.log([`Error Importing: ${metadata.type} - Name: ${m.name}`]); return true; } // R29: no reason, only the name
    const key = sameName(m.name);
    const old = all.find((x) => sameName(x.metadata.name) === key);
    if (!old && all.some((x) => (x.languagename?.[0].name ?? []).some((n: any) => typeof n === 'string' && sameName(n) === key))) { r.errors = 1; return true; }
    const type = { isbillwiseon: 'Logical' } as Record<string, string>;
    const given = Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'name').map(([k, v]) => [k, typed(type[k] ?? 'String', v)]));
    if (fault === 'save differently') given.parent = typed('String', 'Current Assets');
    if (old) { Object.assign(old, given, { alterid: typed('Number', ` ${c.masters + 1}`) }); r.altered = 1; } else {
      all.push({ ...named(metadata.type, m.name), guid: typed('String', `${c.guid}-${++this.#next}`), alterid: typed('Number', ` ${c.masters + 1}`),
        ...(metadata.type === 'Ledger' ? { isbillwiseon: typed('Logical', false), closingbalance: typed('Amount', m.openingbalance ?? ''), openingbalance: typed('Amount', '0.00'), taxtype: typed('String', 'Others'), gstdutyhead: typed('String', '') } : { isrevenue: typed('Logical', false) }), ...given });
      r.created = 1;
    }
    c.masters++;
    return fault !== 'lose reply after saving';
  }

  /** R28: like ledgers, a near-duplicate name changes the old record, and a missing group or unit becomes an exception. Quantities are rounded to the unit (R18). */
  #stock(c: FakeCompany | undefined, metadata: any, m: any, r: any, fault: string) {
    const t = metadata.type as string;
    const label = { Unit: 'Unit', StockGroup: 'Stock Group', StockCategory: 'Stock Category', Godown: 'Godown', StockItem: 'Stock Item' }[t]!;
    const all = c && ({ Unit: c.units, StockGroup: c.stockGroups, StockCategory: c.categories, Godown: c.godowns, StockItem: c.items } as Record<string, any[]>)[t];
    const parents = c && (t === 'StockCategory' ? c.categories : t === 'Godown' ? c.godowns : c.stockGroups);
    const primary = (p: string) => !p || p === '\u0004 Primary';
    const missing = !c || !all || metadata.action !== 'Create' || fault === 'exception'
      || (t !== 'Unit' && !primary(m.parent) && !parents!.some((g) => g.metadata.name === m.parent))
      || (t === 'StockItem' && (!c.units.some((u) => u.metadata.name === m.baseunits) || (m.category && !c.categories.some((g) => g.metadata.name === m.category))));
    if (missing) { c?.exceptions.push(m); r.exceptions = 1; this.log([`Error Importing: ${label} - Name: ${m.name}`]); return true; }
    const unit = c.units.find((u) => u.metadata.name === m.baseunits);
    const round = (q: string) => { const [n, u] = q.trim().split(' '); return ` ${Number(n).toFixed(Number(unit?.decimalplaces.value ?? 0))} ${u}`; }; // ' 12.500 kg', ' 2 pcs'
    const record: any = { ...named(label, m.name), guid: typed('String', `${c.guid}-${++this.#next}`), alterid: typed('Number', ` ${c.masters + 1}`) };
    if (t === 'Unit') Object.assign(record, { name: typed('String', m.name), originalname: typed('String', m.originalname), issimpleunit: typed('Logical', m.issimpleunit), decimalplaces: typed('Number', ` ${m.decimalplaces}`) });
    else record.parent = typed('String', primary(m.parent) ? '\u0004 Primary' : m.parent);
    if (t === 'StockItem') {
      const q = m.openingbalance ? round(m.openingbalance) : '';
      Object.assign(record, { category: typed('String', m.category ?? '\u0004 Not Applicable'), baseunits: typed('String', m.baseunits), isbatchwiseon: typed('Logical', false),
        openingbalance: typed('Quantity', q), closingbalance: typed('Quantity', q), openingvalue: typed('Amount', m.openingvalue ?? '0.00'), closingvalue: typed('Amount', m.openingvalue ?? '') });
    }
    if (fault === 'save differently' && t !== 'Unit') record.parent = typed('String', '\u0004 Primary');
    const old = all.find((x) => sameName(x.metadata.name) === sameName(m.name));
    if (old) { const { metadata: _, languagename: __, guid: ___, ...rest } = record; Object.assign(old, rest); r.altered = 1; } else { all.push(record); r.created = 1; }
    c.masters++;
    return fault !== 'lose reply after saving';
  }
}
