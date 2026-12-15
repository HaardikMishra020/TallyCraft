// The complete list of requests this app can send to Tally (R1).
// Every one was tried on a real TallyPrime first. See docs/TALLY_RULES.md before adding any.
// Inventory masters are created only in the shapes tried in R28: simple units, never compound ones (R15). Nothing works out GST (R14).
// Changing or deleting always names one record that was read just before (R8).

export type TallyRequest = Readonly<{ kind: 'read' | 'write'; headers: Record<string, string>; body: string }>;

const issued = new WeakSet<object>();
export const isFromCatalog = (r: object) => issued.has(r);

function issue(kind: 'read' | 'write', headers: Record<string, string>, body: unknown): TallyRequest {
  const r = Object.freeze({ kind, headers: Object.freeze({ version: '1', ...headers }), body: JSON.stringify(body) });
  issued.add(r);
  return r;
}

const variables = (format: string, company: string | null, more: Record<string, string> = {}) =>
  Object.entries({ [format]: 'jsonex', ...(company === null ? {} : { svCurrentCompany: company }), ...more })
    .map(([name, value]) => ({ name, value }));

type RecordType = 'Company' | 'Group' | 'Ledger' | 'Voucher' | 'VoucherType' | 'StockItem' | 'Unit' | 'Godown' | 'StockGroup' | 'StockCategory';

// Filters are built only from whole numbers and checked dates. User text never goes into one.
function collection(type: RecordType, company: string | null, fetch: string, filter?: string) {
  const id = `TallyWeb${type}`;
  const definitions: unknown[] = [{
    metadata: { name: id, type: 'Collection' },
    attributes: [{ Type: type }, { Fetch: fetch }, ...(filter ? [{ Filters: `${id}Filter` }] : [])],
  }];
  if (filter) {
    definitions.push({ metadata: { name: `${id}Filter`, type: 'System', sys_type: 'Formulae', ismodify: true }, value: filter });
  }
  return issue('read', { tallyrequest: 'export', type: 'collection', id },
    { static_variables: variables('svExportFormat', company), tdlmessage: [{ definitions }] });
}

function formulaDate(date: string) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(date);
  if (!m) throw new TypeError('date must be YYYYMMDD');
  return `($$Date:"${m[3]}-${m[2]}-${m[1]}")`;
}

const VOUCHER_FIELDS = 'Date,VoucherNumber,GUID,MasterID,AlterID,Narration,PartyLedgerName,IsCancelled,IsOptional,IsPostDated,AllLedgerEntries.*';
/** Item lines are long, so they are read only to check a voucher that was just sent, or to open one. */
const ITEM_FIELDS = ',Reference,AllInventoryEntries.*';

export const companies = () => collection('Company', null, 'Name,GUID,BooksFrom,AltMstID,AltVchID,IsGSTOn');
export const groups = (company: string) => collection('Group', company, 'Name,GUID,Parent,IsRevenue');
export const ledgers = (company: string) =>
  collection('Ledger', company, 'Name,GUID,Parent,IsBillWiseOn,ClosingBalance,OpeningBalance,TaxType,GSTDutyHead,AlterID,BillAllocations.*');
export const voucherTypes = (company: string) => collection('VoucherType', company, 'Name,GUID,Parent,IsActive,NumberingMethod,IsOptional');
export const stockItems = (company: string) =>
  collection('StockItem', company, 'Name,GUID,Parent,Category,BaseUnits,IsBatchWiseOn,OpeningBalance,OpeningValue,ClosingBalance,ClosingValue,AlterID');
export const units = (company: string) => collection('Unit', company, 'Name,GUID,OriginalName,IsSimpleUnit,DecimalPlaces');
export const stockGroups = (company: string) => collection('StockGroup', company, 'Name,GUID,Parent');
export const stockCategories = (company: string) => collection('StockCategory', company, 'Name,GUID,Parent');
export const godowns = (company: string) => collection('Godown', company, 'Name,GUID,Parent');

/** Dates go in the filter because Tally ignores the period setting for voucher lists (R9). */
export const vouchersBetween = (company: string, from: string, to: string) =>
  collection('Voucher', company, VOUCHER_FIELDS, `$Date >= ${formulaDate(from)} AND $Date <= ${formulaDate(to)}`);

export function vouchersChangedSince(company: string, alterId: number) {
  if (!Number.isSafeInteger(alterId) || alterId < 0) throw new TypeError('alterId must be a whole number');
  return collection('Voucher', company, VOUCHER_FIELDS + ITEM_FIELDS, `$AlterID > ${alterId}`);
}

/** One voucher with everything in it. */
export function voucherById(company: string, masterId: number) {
  if (!Number.isSafeInteger(masterId) || masterId <= 0) throw new TypeError('masterId must be a whole number');
  return collection('Voucher', company, VOUCHER_FIELDS + ITEM_FIELDS, `$MasterID = ${masterId}`);
}

/** Receipts settle bills owed to us, payments settle bills we owe. Unlike voucher lists, this report does follow the period. */
export const openBills = (company: string, type: EntryType, from: string, to: string) => {
  formulaDate(from); formulaDate(to);
  return issue('read', { tallyrequest: 'export', type: 'data', id: type === 'Receipt' ? 'Bills Receivable' : 'Bills Payable' },
    { static_variables: variables('svExportFormat', company, { svFromDate: from, svToDate: to }) });
};

/** Tally's own reports, worked out by Tally (R27). Unlike voucher lists, they follow any period, also in Education mode. */
export const REPORTS = ['Balance Sheet', 'Profit and Loss', 'Trial Balance', 'Ratio Analysis', 'Group Summary', 'Group Outstandings',
  'Stock Summary', 'Godown Summary', 'Stock Group Summary', 'Stock Category Summary'] as const;
export type ReportName = typeof REPORTS[number];
/** The variable that names the group a report is about. Stock Category Summary lists every category when it is left out (R28). */
const GROUP_VARIABLE: Partial<Record<ReportName, { name: string; needed: boolean }>> = {
  'Group Summary': { name: 'GroupName', needed: true }, 'Group Outstandings': { name: 'GroupName', needed: true },
  'Stock Group Summary': { name: 'StockGroupName', needed: true }, 'Stock Category Summary': { name: 'StockCategoryName', needed: false },
};
export const isStockReport = (name: ReportName) => name.startsWith('Stock') || name === 'Godown Summary';
/** A group report needs the exact name of a group just read from Tally: Tally answers an unknown one with an empty report, not an error (R27, R28). */
export const report = (company: string, name: ReportName, from: string, to: string, group: string | null = null) => {
  if (!REPORTS.includes(name)) throw new TypeError('not a report this app reads');
  const v = GROUP_VARIABLE[name];
  if (group ? !v : v?.needed) throw new TypeError('only group reports take a group');
  formulaDate(from); formulaDate(to);
  return issue('read', { tallyrequest: 'export', type: 'data', id: name },
    { static_variables: variables('svExportFormat', company, { svFromDate: from, svToDate: to, ...(group && v ? { [v.name]: group } : {}) }) });
};

/** One day of Tally's own log, the only place that shows why an entry was refused. */
export const eventLog = (company: string, day: string) => {
  formulaDate(day);
  return issue('read', { tallyrequest: 'export', type: 'data', id: 'Event Log' },
    { static_variables: variables('svExportFormat', company, { svFromDate: day, svToDate: day }) });
};

export type EntryType = 'Receipt' | 'Payment';
export type EntryMessage = {
  type: EntryType; date: string; party: string; account: string; paise: number; narration: string;
  neftReference: string | null;
  bills: { name: string; type: 'Agst Ref' | 'New Ref'; paise: number }[];
  /** The Bank Date the bank line was reconciled on (R31), kept through a change. Absent or null: none. */
  bankDate?: string | null;
};

export const rupees = (p: number) =>
  `${p < 0 ? '-' : ''}${Math.floor(Math.abs(p) / 100)}.${String(Math.abs(p) % 100).padStart(2, '0')}`;

/** Tally's sign of the party line. Debit is negative: a receipt credits the party, a payment debits it. */
export const partySign = (type: EntryType) => (type === 'Receipt' ? 1 : -1);

/** The voucher to change, as Tally identified it when it was last read. */
export type VoucherRef = { guid: string; remoteId: string; key: string; view: string; type: string };
/** A new voucher has our own ID. A change names the voucher it replaces: its lines are replaced, anything else left out is kept. */
export type Into = { remoteId: string } | VoucherRef;

function into(to: Into, typeName: string, view: string) {
  if (!('guid' in to)) {
    if (!to.remoteId) throw new TypeError('a new voucher needs its own ID');
    return { metadata: { type: 'Voucher', vchtype: typeName, action: 'Create', objview: view, remoteid: to.remoteId } };
  }
  if (to.type !== typeName) throw new TypeError('a change cannot give a voucher another type');
  return change(to, 'Alter', view);
}

function change(r: VoucherRef, action: 'Alter' | 'Cancel' | 'Delete', view = r.view) {
  if (!r.guid || !r.remoteId || !r.key) throw new TypeError('a change needs the voucher it is for');
  return { metadata: { type: 'Voucher', vchtype: r.type, remoteid: r.remoteId, vchkey: r.key, action, objview: view }, guid: r.guid };
}

/** Cancelling keeps the number and empties the voucher. Deleting removes it. Neither can be undone (R22). */
export const removeVoucher = (company: string, action: 'Cancel' | 'Delete', r: VoucherRef) =>
  issue('write', { tallyrequest: 'import', type: 'data', id: 'Vouchers' }, { static_variables: variables('svVchImportFormat', company), tallymessage: [change(r, action)] });

/** Both lines come from one amount, so the voucher always balances. */
export function writeEntry(company: string, r: EntryMessage, to: Into) {
  if (r.type !== 'Receipt' && r.type !== 'Payment') throw new TypeError('only receipts and payments can be written');
  const sign = partySign(r.type);
  const line = (ledgername: string, p: number, ispartyledger: boolean) =>
    ({ ledgername, isdeemedpositive: p < 0, ispartyledger, amount: rupees(p) });
  return issue('write', { tallyrequest: 'import', type: 'data', id: 'Vouchers' }, {
    static_variables: variables('svVchImportFormat', company),
    tallymessage: [{
      ...into(to, r.type, 'Accounting Voucher View'),
      date: r.date, vouchertypename: r.type, narration: r.narration,
      partyledgername: r.party, persistedview: 'Accounting Voucher View',
      allledgerentries: [
        {
          ...line(r.party, sign * r.paise, true),
          ...(r.bills.length ? { billallocations: r.bills.map((b) => ({ name: b.name, billtype: b.type, amount: rupees(sign * b.paise) })) } : {}),
        },
        {
          ...line(r.account, -sign * r.paise, false),
          // Bank details are replaced as a whole (R21). A Bank Date alone makes details of the type "Others" (R31).
          ...(r.neftReference || r.bankDate ? {
            bankallocations: [{
              ...(r.neftReference ? {
                date: r.date, instrumentdate: r.date, transactiontype: 'Inter Bank Transfer', transfermode: 'NEFT',
                paymentfavouring: r.party, bankpartyname: r.party, instrumentnumber: r.neftReference, paymentmode: 'Transacted',
              } : {}),
              amount: rupees(-sign * r.paise),
              ...(r.bankDate ? { bankersdate: r.bankDate } : {}),
            }],
          } : {}),
        },
      ],
    }],
  });
}

/** Tally's own voucher types that were tried and read back correctly. A company's own types are based on one of these. */
export const BASES = ['Contra', 'Payment', 'Receipt', 'Journal', 'Memorandum', 'Sales', 'Purchase', 'Credit Note', 'Debit Note', 'Sales Order', 'Purchase Order',
  'Delivery Note', 'Receipt Note', 'Rejections In', 'Rejections Out', 'Stock Journal'] as const;
export type Base = typeof BASES[number];
export type ItemLine = {
  item: string; unit: string; quantity: string; rate: number; paise: number;
  godown: string; account: string | null;
};
/** Amounts carry Tally's sign: debit, and goods coming in, are negative. */
export type VoucherMessage = {
  type: 'Voucher'; base: Base; typeName: string; date: string; narration: string; party: string | null; reference: string;
  /** Links an order or a delivery to its invoice. */
  tracking: string; dueDate: string;
  paise: number; lines: { ledger: string; paise: number }[]; items: ItemLine[];
  bill: { name: string; type: 'Agst Ref' | 'New Ref' } | null;
};

const tallyDate = (d: string) => `${Number(d.slice(6))}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(4, 6)) - 1]}-${d.slice(2, 4)}`;

export function writeVoucher(company: string, v: VoucherMessage, to: Into) {
  const changing = 'guid' in to; // a value left out would be kept, so an empty one has to be sent
  if (!BASES.includes(v.base)) throw new TypeError('this voucher type was never tried');
  const stockOnly = v.base === 'Stock Journal';
  const unposted = v.base === 'Rejections In' || v.base === 'Rejections Out'; // Tally drops their ledger lines
  if (!stockOnly && !unposted && (v.lines.length + v.items.length < 2 || v.lines.reduce((s, l) => s + l.paise, 0) + v.items.reduce((s, i) => s + i.paise, 0) !== 0)) {
    throw new TypeError('the voucher does not balance');
  }
  const view = stockOnly ? 'Consumption Voucher View' : v.items.length ? 'Invoice Voucher View' : 'Accounting Voucher View';
  const ledgers = v.lines.map((l, i) => {
    const party = i === 0 && l.ledger === v.party;
    return {
      ledgername: l.ledger, isdeemedpositive: l.paise < 0, ispartyledger: party, amount: rupees(l.paise),
      ...(party && v.bill ? { billallocations: [{ name: v.bill.name, billtype: v.bill.type, amount: rupees(l.paise) }] } : {}),
    };
  });
  const order = v.base === 'Sales Order' || v.base === 'Purchase Order';
  const item = (i: ItemLine) => {
    const what = { amount: rupees(i.paise), actualqty: ` ${i.quantity} ${i.unit}`, billedqty: ` ${i.quantity} ${i.unit}` };
    return {
      stockitemname: i.item, isdeemedpositive: i.paise < 0, rate: `${rupees(i.rate)}/${i.unit}`, ...what,
      batchallocations: [{
        godownname: i.godown, batchname: 'Primary Batch', ...what,
        ...(v.tracking ? order ? { orderno: v.tracking, orderduedate: tallyDate(v.dueDate) } : { trackingnumber: v.tracking } : {}),
      }],
      ...(i.account ? { accountingallocations: [{ ledgername: i.account, isdeemedpositive: i.paise < 0, ispartyledger: false, amount: rupees(i.paise) }] } : {}),
    };
  };
  return issue('write', { tallyrequest: 'import', type: 'data', id: 'Vouchers' }, {
    static_variables: variables('svVchImportFormat', company),
    tallymessage: [{
      ...into(to, v.typeName, view),
      date: v.date, vouchertypename: v.typeName, narration: v.narration, persistedview: view,
      ...(stockOnly ? {} : { partyledgername: v.party ?? v.lines[0].ledger }), ...(v.party ? { partyname: v.party } : {}),
      ...(v.reference || changing ? { reference: v.reference } : {}),
      ...(stockOnly ? { inventoryentriesin: v.items.filter((i) => i.paise < 0).map(item), inventoryentriesout: v.items.filter((i) => i.paise > 0).map(item) }
        : v.items.length ? { isinvoice: true, allinventoryentries: v.items.map(item), ...(unposted ? {} : { ledgerentries: ledgers }) }
          : { ...(changing ? { isinvoice: false } : {}), allledgerentries: ledgers }),
    }],
  });
}

export type DutyHead = 'CGST' | 'SGST/UTGST' | 'IGST';
export type MasterMessage = {
  type: 'Ledger' | 'Group'; name: string; group: string; billWise: boolean;
  /** Debit is negative. */
  opening: number; dutyHead: string | null;
};

/** Tally changes an existing record of the same name instead of refusing (R17), so `masters.ts` must have checked the name. */
export function createMaster(company: string, m: MasterMessage) {
  if (m.type !== 'Ledger' && m.type !== 'Group') throw new TypeError('only ledgers and groups can be created');
  if (!m.name || !m.group) throw new TypeError('a name and a group are needed');
  return issue('write', { tallyrequest: 'import', type: 'data', id: 'All Masters' }, {
    static_variables: variables('svMstImportFormat', company),
    tallymessage: [{
      metadata: { type: m.type, action: 'Create', name: m.name }, name: m.name, parent: m.group,
      ...(m.type === 'Ledger' ? {
        isbillwiseon: m.billWise, ...(m.opening ? { openingbalance: rupees(m.opening) } : {}), ...(m.dutyHead ? { taxtype: 'GST', gstdutyhead: m.dutyHead } : {}),
      } : {}),
    }],
  });
}

/** Only what changed is sent, so everything else about the ledger is kept. An unknown name would be created, so `masters.ts` must have just read it (R21). */
export function changeLedger(company: string, was: MasterMessage, m: MasterMessage) {
  if (was.type !== 'Ledger' || m.type !== 'Ledger' || !was.name || !m.name || !m.group) throw new TypeError('only a ledger can be changed');
  return issue('write', { tallyrequest: 'import', type: 'data', id: 'All Masters' }, {
    static_variables: variables('svMstImportFormat', company),
    tallymessage: [{
      metadata: { type: 'Ledger', action: 'Alter', name: was.name },
      ...(m.name !== was.name ? { name: m.name } : {}), ...(m.group !== was.group ? { parent: m.group } : {}),
      ...(m.billWise !== was.billWise ? { isbillwiseon: m.billWise } : {}), ...(m.opening !== was.opening ? { openingbalance: rupees(m.opening) } : {}),
      ...(m.dutyHead !== was.dutyHead ? { taxtype: m.dutyHead ? 'GST' : 'Others', gstdutyhead: m.dutyHead ?? '' } : {}),
    }],
  });
}

export const STOCK_TYPES = ['Unit', 'StockGroup', 'StockCategory', 'Godown', 'StockItem'] as const;
export type StockType = typeof STOCK_TYPES[number];
/** One of the inventory masters tried in R28. `under` is blank for Tally's Primary. */
export type StockMessage = {
  type: StockType; name: string; under: string;
  /** A unit's full name and its decimals. */
  formalName: string; decimals: number;
  /** A stock item's category (blank for none) and unit. */
  category: string; unit: string;
  /** Stock the item held when the books began, in one godown. `paise` is its value, sent as a debit. */
  opening: { godown: string; quantity: string; rate: number; paise: number } | null;
};

/** Creates one inventory master. Tally changes a record with the same name instead of refusing (R17, R28), so `stock.ts` must have checked the name. */
export function createStock(company: string, m: StockMessage) {
  if (!STOCK_TYPES.includes(m.type) || !m.name) throw new TypeError('not an inventory master this app makes');
  const primary = (s: string) => s || '\u0004 Primary';
  let fields: Record<string, unknown>;
  if (m.type === 'Unit') {
    if (!m.formalName || !Number.isInteger(m.decimals) || m.decimals < 0 || m.decimals > 4) throw new TypeError('a unit needs a full name and 0 to 4 decimals');
    fields = { originalname: m.formalName, issimpleunit: true, decimalplaces: m.decimals }; // R15: never a compound unit
  } else if (m.type === 'StockItem') {
    if (!m.unit) throw new TypeError('a stock item needs a unit');
    const o = m.opening;
    if (o && (!o.godown || !/^\d+(\.\d+)?$/.test(o.quantity) || o.rate <= 0 || o.paise <= 0)) throw new TypeError('opening stock needs a godown, a quantity, a rate and a value');
    const stock = o && { openingbalance: `${o.quantity} ${m.unit}`, openingrate: `${rupees(o.rate)}/${m.unit}`, openingvalue: rupees(-o.paise) };
    fields = { parent: primary(m.under), ...(m.category ? { category: m.category } : {}), baseunits: m.unit,
      ...(stock ? { ...stock, batchallocations: [{ godownname: o!.godown, batchname: 'Primary Batch', ...stock }] } : {}) };
  } else fields = { parent: primary(m.under) };
  return issue('write', { tallyrequest: 'import', type: 'data', id: 'All Masters' }, {
    static_variables: variables('svMstImportFormat', company),
    tallymessage: [{ metadata: { type: m.type, action: 'Create', name: m.name }, name: m.name, ...fields }],
  });
}

/**
 * The laptop connector receives requests from the server as plain JSON. This accepts one only if this catalogue could have built it,
 * so a server that was taken over still cannot send Tally anything else (docs/CONNECTOR_PLAN.md).
 * Reads must be exactly what a function above makes. Writes carry the user's entries, so their outline is checked instead: the import,
 * the variables, one record of a type the app writes, and nothing beside it.
 */
export function fromRelay(raw: unknown): TallyRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const { kind, headers, body } = raw as Record<string, unknown>;
  if (typeof body !== 'string' || !headers || typeof headers !== 'object') return null;
  const h = headers as Record<string, unknown>;
  if (Object.keys(h).sort().join() !== 'id,tallyrequest,type,version' || h.version !== '1' || typeof h.id !== 'string') return null;
  let b: any;
  try { b = JSON.parse(body); } catch { return null; }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const vars = Array.isArray(b.static_variables) ? b.static_variables as { name: unknown; value: unknown }[] : [];
  const v = (name: string) => { const x = vars.find((y) => y?.name === name)?.value; return typeof x === 'string' ? x : null; };
  const company = v('svCurrentCompany');
  const same = (r: TallyRequest) => (r.kind === kind && r.body === body && JSON.stringify(r.headers) === JSON.stringify(headers) ? r : null);
  const attempt = (make: () => TallyRequest) => { try { return same(make()); } catch { return null; } };

  if (h.tallyrequest === 'export' && h.type === 'collection') {
    const type = /^TallyWeb(\w+)$/.exec(h.id)?.[1];
    if (type === 'Company') return attempt(companies);
    const plain: Record<string, (c: string) => TallyRequest> = { Group: groups, Ledger: ledgers, VoucherType: voucherTypes, StockItem: stockItems, Unit: units,
      StockGroup: stockGroups, StockCategory: stockCategories, Godown: godowns };
    if (company === null || !type) return null;
    if (plain[type]) return attempt(() => plain[type](company));
    if (type !== 'Voucher') return null;
    const filter = (b.tdlmessage?.[0]?.definitions?.[1]?.value ?? '') as string;
    const day = (d: string, m: string, y: string) => `${y}${m}${d}`;
    let m = /^\$Date >= \(\$\$Date:"(\d{2})-(\d{2})-(\d{4})"\) AND \$Date <= \(\$\$Date:"(\d{2})-(\d{2})-(\d{4})"\)$/.exec(filter);
    if (m) return attempt(() => vouchersBetween(company, day(m![1], m![2], m![3]), day(m![4], m![5], m![6])));
    if ((m = /^\$AlterID > (\d+)$/.exec(filter))) return attempt(() => vouchersChangedSince(company, Number(m![1])));
    if ((m = /^\$MasterID = (\d+)$/.exec(filter))) return attempt(() => voucherById(company, Number(m![1])));
    return null;
  }
  if (h.tallyrequest === 'export' && h.type === 'data' && company !== null) {
    const from = v('svFromDate') ?? '', to = v('svToDate') ?? '';
    if (h.id === 'Bills Receivable' || h.id === 'Bills Payable') return attempt(() => openBills(company, h.id === 'Bills Receivable' ? 'Receipt' : 'Payment', from, to));
    if (h.id === 'Event Log') return attempt(() => eventLog(company, from));
    if ((REPORTS as readonly string[]).includes(h.id)) {
      const name = h.id as ReportName;
      return attempt(() => report(company, name, from, to, (GROUP_VARIABLE[name] && v(GROUP_VARIABLE[name]!.name)) || null));
    }
    return null;
  }
  if (h.tallyrequest === 'import' && h.type === 'data' && kind === 'write' && company !== null) {
    const shapes: Record<string, { format: string; types: Record<string, string[]> }> = {
      Vouchers: { format: 'svVchImportFormat', types: { Voucher: ['Create', 'Alter', 'Cancel', 'Delete'] } },
      'All Masters': { format: 'svMstImportFormat', types: { Ledger: ['Create', 'Alter'], Group: ['Create'], ...Object.fromEntries(STOCK_TYPES.map((t) => [t, ['Create']])) } },
    };
    const shape = shapes[h.id];
    if (!shape || Object.keys(b).sort().join() !== 'static_variables,tallymessage') return null;
    if (JSON.stringify(b.static_variables) !== JSON.stringify(variables(shape.format, company))) return null;
    const msg = b.tallymessage;
    if (!Array.isArray(msg) || msg.length !== 1 || !msg[0] || typeof msg[0] !== 'object') return null;
    const meta = msg[0].metadata;
    if (!meta || !shape.types[meta.type]?.includes(meta.action)) return null;
    return issue('write', { tallyrequest: 'import', type: 'data', id: h.id }, b);
  }
  return null;
}
