// Technical test for the TallyPrime HTTP API. Needs Node 20+, no packages.
// Run without arguments for help.
import http from 'node:http';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';

const HELP = `Tally API technical test

  node tally-test.mjs companies
      List the companies loaded in Tally.

  node tally-test.mjs read --company "Name"
      Read-only checks. Saves no company data.

  node tally-test.mjs write --company "Name" --this-is-a-sample-company
      Creates, edits and deletes its own test records. Never use real books.
      Voucher numbers used by the test may leave gaps.

  node tally-test.mjs cleanup --company "Name" --run B3B563 --this-is-a-sample-company
      Remove what an interrupted write test left behind. --run is the code
      after "ZZ API TEST" in the record names.

Options: --port 9000   --date YYYYMMDD (voucher date, default 1st of this month)
         --timeout 60 (seconds per request)
         --leave-exception (write: also send an unbalanced voucher. It stays in
           Tally's Import Exceptions and locks two test ledgers until removed there)`;

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    company: { type: 'string' }, port: { type: 'string', default: '9000' },
    date: { type: 'string' }, run: { type: 'string' }, timeout: { type: 'string', default: '60' },
    'leave-exception': { type: 'boolean', default: false },
    'this-is-a-sample-company': { type: 'boolean', default: false },
  },
});
const mode = positionals[0];

// ---------- transport: one request at a time, never retried ----------

class OutcomeUnknown extends Error {}
const exchanges = []; // write requests and replies only (our own test data)

function send(headers, body, seconds = Number(opt.timeout)) {
  const data = Buffer.from(JSON.stringify(body));
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: Number(opt.port), method: 'POST', agent: false,
      headers: { 'content-type': 'application/json', version: '1', ...headers, 'content-length': data.length },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '');
        let json = null;
        try { json = JSON.parse(text); } catch { /* reported by the caller */ }
        resolve({ json, text, bytes: text.length, ms: Math.round(performance.now() - started) });
      });
    });
    req.setTimeout(seconds * 1000, () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(data);
  });
}

const statics = (format, company, extra = {}) => [
  { name: format, value: 'jsonex' },
  ...(company ? [{ name: 'svCurrentCompany', value: company }] : []),
  ...Object.entries(extra).map(([name, value]) => ({ name, value })),
];

// Tally returns a field either as plain text or as {type, value}.
const val = (x) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
const num = (x) => Number(String(val(x) ?? '').replace(/[^\d.-]/g, '')) || 0;

async function collection(company, type, fetch, { filter, period, seconds } = {}) {
  const id = 'ApiTest' + type.replace(/\W/g, '');
  const definitions = [{
    metadata: { name: id, type: 'Collection' },
    attributes: [{ Type: type }, { Fetch: fetch }, ...(filter ? [{ Filters: id + 'Filter' }] : [])],
  }];
  if (filter) {
    definitions.push({
      metadata: { name: id + 'Filter', type: 'System', sys_type: 'Formulae', ismodify: true }, value: filter,
    });
  }
  const r = await send({ tallyrequest: 'export', type: 'collection', id }, {
    static_variables: statics('svExportFormat', company, period), tdlmessage: [{ definitions }],
  }, seconds);
  const rows = r.json?.data?.collection;
  if (String(r.json?.status) !== '1' || !Array.isArray(rows)) {
    throw new Error(`Tally could not list ${type}: ${r.text.slice(0, 200)}`);
  }
  return { ...r, rows: rows.filter((x) => x?.metadata?.type) };
}

async function companies(seconds) {
  const { rows } = await collection(null, 'Company', 'Name,GUID,BooksFrom,AltMstID,AltVchID', { seconds });
  return rows.map((c) => ({
    name: val(c.name) ?? c.metadata.name, guid: val(c.guid), booksFrom: val(c.booksfrom),
    masters: num(c.altmstid), vouchers: num(c.altvchid),
  }));
}

// ---------- results ----------

const results = [];
function record(name, outcome, detail = '') {
  results.push({ name, outcome, detail });
  console.log(`${outcome.padEnd(7)} ${name}${detail ? ' - ' + detail : ''}`);
}
class Stop extends Error {} // unsafe to continue

async function check(name, fn) {
  if (stopping) throw new Stop('stopped by the user');
  try {
    const r = await fn();
    record(name, r?.outcome ?? 'PASS', r?.detail ?? (typeof r === 'string' ? r : ''));
    return r?.outcome !== 'FAIL';
  } catch (e) {
    if (e instanceof Stop) throw e;
    record(name, e instanceof OutcomeUnknown ? 'UNKNOWN' : 'FAIL', e.message);
    return false;
  }
}
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const info = (detail) => ({ outcome: 'INFO', detail });

let stopping = false;
process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log('\nStopping after this request, then cleaning up. Press Ctrl+C again to quit without cleaning up.');
});

// ---------- read-only checks ----------

async function readTests(company) {
  const name = company.name;

  await check('JSON requests work', async () => {
    const r = await collection(name, 'Ledger', 'Name');
    return `${r.rows.length} ledgers in ${r.ms} ms`;
  });

  await check('Unknown company name is rejected', async () => {
    const r = await send({ tallyrequest: 'export', type: 'collection', id: 'Ledger' },
      { static_variables: statics('svExportFormat', 'No Such Company ' + randomBytes(4).toString('hex')) });
    const rows = r.json?.data?.collection;
    if (String(r.json?.status) !== '1') return 'Tally returned a failure status';
    return info(`Not rejected: status is success with ${rows?.length ?? 0} rows. The app must check the company itself`);
  });

  await check('Filter by alteration ID', async () => {
    const all = await collection(name, 'Ledger', 'Name,AlterID');
    const ids = all.rows.map((x) => num(x.alterid)).sort((a, b) => a - b);
    assert(ids.length > 1, 'needs at least two ledgers');
    const cut = ids[Math.floor(ids.length / 2) - 1];
    const some = await collection(name, 'Ledger', 'Name,AlterID', { filter: `$AlterID > ${cut}` });
    const expected = ids.filter((i) => i > cut).length;
    assert(some.rows.length === expected, `expected ${expected}, got ${some.rows.length}`);
    return `returned ${expected} of ${ids.length} ledgers`;
  });

  await check('Company change counters', async () => {
    const t = performance.now();
    const c = (await companies()).find((x) => x.guid === company.guid);
    assert(c && c.masters > 0, 'no counters returned');
    return `read in ${Math.round(performance.now() - t)} ms`;
  });

  await check('Vouchers include the IDs needed for editing', async () => {
    const r = await collection(name, 'Voucher', 'Date,GUID,AlterID,VoucherNumber');
    if (!r.rows.length) return { outcome: 'SKIP', detail: 'no vouchers in the current period' };
    const bad = r.rows.filter((v) => !val(v.guid) || !v.metadata.remoteid || !v.metadata.vchkey).length;
    assert(!bad, `${bad} of ${r.rows.length} vouchers lack an ID`);
    return `${r.rows.length} vouchers in ${r.ms} ms`;
  });

  for (const id of ['Trial Balance', 'Balance Sheet', 'Profit and Loss', 'Stock Summary', 'Day Book',
    'Sales Register', 'Bills Receivable', 'Bills Payable']) {
    await check(`Report: ${id}`, async () => {
      const r = await send({ tallyrequest: 'export', type: 'data', id },
        { static_variables: statics('svExportFormat', name) });
      assert(r.json, 'reply is not JSON: ' + r.text.slice(0, 120));
      assert(String(r.json.status) === '1', 'failure status');
      const body = r.json.data ?? r.json.tallymessage;
      const empty = !body || (typeof body === 'object' && Object.keys(body).length === 0);
      return empty ? info(`accepted but empty, ${r.ms} ms`) : `${r.bytes} bytes in ${r.ms} ms`;
    });
  }

  await check('Five reads at the same time', async () => {
    const one = await collection(name, 'Ledger', 'Name');
    const t = performance.now();
    const many = await Promise.all(Array.from({ length: 5 }, () => collection(name, 'Ledger', 'Name')));
    assert(many.every((m) => m.rows.length === one.rows.length), 'replies differ from a single read');
    return `one took ${one.ms} ms, five together ${Math.round(performance.now() - t)} ms`;
  });
}

// ---------- write checks ----------

async function writeTests(company, others, cleanupRun) {
  const co = company.name;
  const run = cleanupRun ?? randomBytes(3).toString('hex').toUpperCase();
  const tag = `ZZ API TEST ${run}`;
  const now = new Date();
  const firstOfMonth = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}01`;
  const date = opt.date ?? (firstOfMonth < company.booksFrom ? company.booksFrom : firstOfMonth);
  const period = { svFromDate: date, svToDate: date };
  const L = {
    party: `${tag} Party`, supplier: `${tag} Supplier`, bank: `${tag} Bank`, cash: `${tag} Cash`,
    sales: `${tag} Sales`, purchase: `${tag} Purchase`, expense: `${tag} Expense`,
    billParty: `${tag} Bill Party`, cgst: `${tag} CGST`, sgst: `${tag} SGST`, igst: `${tag} IGST`,
    homeParty: `${tag} Home Party`, awayParty: `${tag} Away Party`,
  };
  // Letters only and a short, different formal name: Tally rejected or froze on other forms.
  const unit = 'z' + run.toLowerCase().replace(/\d/g, (d) => 'ghijklmnop'.charAt(Number(d)));
  const item = `${tag} Item`;
  const gstItem = `${tag} GST Item`;
  const ours = new Set(); // GUIDs of vouchers this run created
  console.log(`\nTest records start with "${tag}". Voucher date ${date}.\n`);

  // Stops everything if the target is gone or a write reached another company.
  async function guard() {
    const nowLoaded = await companies(10).catch((e) => {
      throw new Stop(`Tally stopped replying (${e.message}). Look for an error box on its screen`);
    });
    const target = nowLoaded.filter((c) => c.name === co);
    if (target.length !== 1 || target[0].guid !== company.guid) throw new Stop(`"${co}" is no longer loaded`);
    for (const o of others) {
      const c = nowLoaded.find((x) => x.guid === o.guid);
      if (c && (c.masters !== o.masters || c.vouchers !== o.vouchers)) {
        throw new Stop(`"${o.name}" changed during the test. Either someone is working in it, or a write went to the wrong company. Check it in Tally`);
      }
    }
  }

  function findAll(node, key, out = []) {
    if (Array.isArray(node)) node.forEach((n) => findAll(n, key, out));
    else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (k.toLowerCase() === key) out.push(v); else findAll(v, key, out);
      }
    }
    return out;
  }

  async function post(id, message) {
    await guard();
    const body = {
      static_variables: statics(id === 'Vouchers' ? 'svVchImportFormat' : 'svMstImportFormat', co),
      tallymessage: [message],
    };
    const entry = { id, request: body };
    exchanges.push(entry);
    let r;
    try {
      r = await send({ tallyrequest: 'import', type: 'data', id }, body);
    } catch (e) {
      entry.error = e.message;
      await guard(); // stops the run if Tally is frozen
      throw new OutcomeUnknown(`no reply (${e.message}). Not retried`);
    }
    entry.reply = r.json ?? r.text;
    await guard();
    const count = (k) => findAll(r.json, k).reduce((s, v) => s + num(v), 0);
    const reply = {
      created: count('created'), altered: count('altered'), deleted: count('deleted'),
      errors: count('errors'), exceptions: count('exceptions'),
      message: findAll(r.json, 'lineerror').flat().map(val).join('; '),
    };
    reply.text = `created ${reply.created}, altered ${reply.altered}, deleted ${reply.deleted}, errors ${reply.errors}, exceptions ${reply.exceptions}`
      + (reply.message ? `: ${reply.message}` : '');
    return reply;
  }

  const master = (type, action, name, fields = {}) =>
    post('All Masters', { metadata: { type, action, name }, ...fields });

  const changed = `$AlterID > ${company.vouchers}`;
  const ledgerOf = async (name) => (await collection(co, 'Ledger', 'Name,Parent,Email,LedgerMobile,AlterID',
    { filter: `$AlterID > ${company.masters}` })).rows.find((x) => x.metadata.name === name);

  // Only vouchers touched since the run began are ever read.
  async function vouchers() {
    const { rows } = await collection(co, 'Voucher',
      'Date,VoucherTypeName,VoucherNumber,GUID,AlterID,Narration,AllLedgerEntries.*,LedgerEntries.*,AllInventoryEntries.*',
      { filter: changed, period });
    return rows.map((v) => {
      const lines = new Set();
      const walk = (n) => {
        if (Array.isArray(n)) return n.forEach(walk);
        if (!n || typeof n !== 'object') return;
        const who = val(n.ledgername) ?? val(n.stockitemname);
        if (typeof who === 'string') lines.add(`${who}|${num(n.amount).toFixed(2)}|${String(val(n.billedqty) ?? '').trim()}`);
        Object.values(n).forEach(walk);
      };
      walk(v);
      return {
        guid: val(v.guid), remoteid: v.metadata.remoteid, vchkey: v.metadata.vchkey, vchtype: v.metadata.vchtype,
        objview: v.metadata.objview, narration: val(v.narration) ?? '', date: val(v.date),
        number: val(v.vouchernumber), lines: [...lines].sort(), raw: v,
      };
    }).filter((v) => ours.has(v.guid) || v.narration.startsWith(tag) || v.lines.some((l) => l.startsWith(tag)));
  }
  // The registration's name can be blank or out of date, so read its latest state field.
  const homeState = async () => {
    const { rows } = await collection(co, 'TaxUnit', '*');
    const reg = rows.find((x) => x.metadata.taxtype === 'GST');
    const states = [reg?.gstregistrationdetails ?? []].flat().map((d) => val(d.state)).filter(Boolean);
    return states.at(-1) ?? '';
  };
  const byNarration = async (n) => (await vouchers()).filter((v) => v.narration === n);

  const ref = (v, action) => ({
    metadata: { type: 'Voucher', vchtype: v.vchtype, remoteid: v.remoteid, vchkey: v.vchkey, action, objview: v.objview },
    guid: v.guid,
  });
  const line = (ledgername, amount, party = false) => ({
    ledgername, isdeemedpositive: amount < 0, ispartyledger: party, amount: amount.toFixed(2), // debit is negative
  });
  function simple(type, narration, debit, credit, amount = 100) {
    return {
      metadata: { type: 'Voucher', vchtype: type, action: 'Create', objview: 'Accounting Voucher View' },
      date, vouchertypename: type, narration, partyledgername: credit, persistedview: 'Accounting Voucher View',
      allledgerentries: [line(debit, -amount), line(credit, amount)],
    };
  }
  function invoice(type, narration, party, account) {
    const s = type === 'Sales' ? 1 : -1;
    const qty = ` 2 ${unit}`;
    const amount = (s * 100).toFixed(2);
    return {
      metadata: { type: 'Voucher', vchtype: type, action: 'Create', objview: 'Invoice Voucher View' },
      date, vouchertypename: type, narration, partyname: party, partyledgername: party, isinvoice: true,
      persistedview: 'Invoice Voucher View',
      allinventoryentries: [{
        stockitemname: item, isdeemedpositive: s < 0, rate: `50.00/${unit}`, amount, actualqty: qty, billedqty: qty,
        batchallocations: [{ godownname: 'Main Location', batchname: 'Primary Batch', amount, actualqty: qty, billedqty: qty }],
        accountingallocations: [{ ledgername: account, isdeemedpositive: s < 0, ispartyledger: false, amount }],
      }],
      ledgerentries: [line(party, -s * 100, true)],
    };
  }

  async function createOne(message) {
    const r = await post('Vouchers', message);
    const found = await byNarration(message.narration);
    found.forEach((v) => ours.add(v.guid));
    assert(found.length === 1, `expected 1 voucher, found ${found.length} (${r.text})`);
    return { voucher: found[0], reply: r };
  }

  if (!cleanupRun) try {
    // Masters
    await check('Create ledgers', async () => {
      const parents = {
        party: 'Sundry Debtors', supplier: 'Sundry Creditors', bank: 'Bank Accounts', cash: 'Cash-in-Hand',
        sales: 'Sales Accounts', purchase: 'Purchase Accounts', expense: 'Indirect Expenses',
      };
      for (const [k, parent] of Object.entries(parents)) {
        const r = await master('Ledger', 'Create', L[k],
          { name: L[k], parent, ...(k === 'party' ? { email: 'before@example.com', ledgermobile: '9000000000' } : {}) });
        const got = await ledgerOf(L[k]);
        assert(got && val(got.parent) === parent, `${k} ledger not found under ${parent} (${r.text})`);
      }
      return '7 created and read back';
    });
    await check('Edit a ledger: fields left out are kept', async () => {
      const r = await master('Ledger', 'Alter', L.party, { email: 'after@example.com' });
      const got = await ledgerOf(L.party);
      assert(val(got?.email) === 'after@example.com', `email was not changed (${r.text})`);
      assert(val(got.parent) === 'Sundry Debtors' && val(got.ledgermobile) === '9000000000', 'a field we left out was changed');
      return r.text;
    });
    const stock = await check('Create a unit and stock item', async () => {
      const u = await master('Unit', 'Create', unit, { name: unit, originalname: `${unit}s`, issimpleunit: true });
      const i = await master('Stock Item', 'Create', item, { name: item, parent: '\u0004 Primary', 'base units': unit });
      const got = (await collection(co, 'StockItem', 'Name,BaseUnits', { filter: `$AlterID > ${company.masters}` }))
        .rows.find((x) => x.metadata.name === item);
      assert(got && val(got.baseunits) === unit, `not read back (${u.text}; ${i.text})`);
    });

    // Vouchers: create, edit, delete
    const samples = {
      Receipt: (n) => simple('Receipt', n, L.bank, L.party),
      Payment: (n) => simple('Payment', n, L.supplier, L.bank),
      Sales: (n) => invoice('Sales', n, L.party, L.sales),
      Purchase: (n) => invoice('Purchase', n, L.supplier, L.purchase),
      Journal: (n) => simple('Journal', n, L.expense, L.supplier),
      Contra: (n) => simple('Contra', n, L.cash, L.bank),
    };
    for (const [type, make] of Object.entries(samples)) {
      if (['Sales', 'Purchase'].includes(type) && !stock) {
        record(`${type} voucher`, 'SKIP', 'stock item was not created');
        continue;
      }
      let v;
      const ok = await check(`${type}: create`, async () => {
        const c = await createOne(make(`${tag} ${type}`));
        v = c.voucher;
        const sent = JSON.stringify(make(''));
        assert(v.date === date, `date became ${v.date}`);
        const wrong = v.lines.filter((l) => Math.abs(Number(l.split('|')[1])) !== 100 || !sent.includes(l.split('|')[0]));
        assert(v.lines.length >= 2 && !wrong.length, `lines differ from what was sent: ${v.lines.join(' / ')}`);
        return c.reply.text;
      });
      if (!ok) continue;
      await check(`${type}: edit narration only, lines are kept`, async () => {
        const n = `${tag} ${type} edited`;
        const r = await post('Vouchers', { ...ref(v, 'Alter'), date, vouchertypename: type, narration: n });
        const all = await vouchers();
        const copies = all.filter((x) => x.narration === n);
        copies.forEach((x) => ours.add(x.guid));
        assert(copies.length === 1, `edit not applied (${r.text}). Check Tally's "overwrite voucher when same GUID exists" import setting`);
        assert(copies[0].guid === v.guid && !all.some((x) => x.narration === `${tag} ${type}`), 'edit made a second voucher');
        assert(copies[0].lines.join() === v.lines.join(), `LINES CHANGED from ${v.lines.join(' / ')} to ${copies[0].lines.join(' / ') || 'none'}`);
        v = copies[0];
        return r.text;
      });
      const gone = await check(`${type}: delete`, async () => {
        const r = await post('Vouchers', ref(v, 'Delete'));
        assert(!(await vouchers()).some((x) => x.guid === v.guid), `still there (${r.text})`);
        return r.text;
      });
      if (type === 'Receipt' && gone) {
        await check('Edit a voucher that was already deleted', async () => {
          const n = `${tag} ghost`;
          const r = await post('Vouchers', { ...ref(v, 'Alter'), ...simple('Receipt', n, L.bank, L.party), metadata: ref(v, 'Alter').metadata });
          const found = await byNarration(n);
          found.forEach((x) => ours.add(x.guid));
          return info(found.length ? `Tally brought it back as a voucher (${r.text})` : `refused (${r.text})`);
        });
      }
    }

    // Bank details and bill settlement
    const has = (v, key, want) => findAll(v.raw, key).map((x) => String(val(x)).trim()).includes(want);
    await check('Payment by NEFT keeps its bank details', async () => {
      const ref1 = `N${run}`;
      const m = simple('Payment', `${tag} neft`, L.supplier, L.bank);
      m.allledgerentries[1].bankallocations = [{
        date, instrumentdate: date, transactiontype: 'Inter Bank Transfer', transfermode: 'NEFT',
        paymentfavouring: L.supplier, bankpartyname: L.supplier, instrumentnumber: ref1, paymentmode: 'Transacted', amount: '100.00',
      }];
      const c = await createOne(m);
      assert(has(c.voucher, 'instrumentnumber', ref1), `reference number not read back (${c.reply.text})`);
      assert(has(c.voucher, 'transfermode', 'NEFT'), 'transfer mode not read back');
      const n = `${tag} neft edited`;
      await post('Vouchers', { ...ref(c.voucher, 'Alter'), date, vouchertypename: 'Payment', narration: n });
      const after = (await byNarration(n)).find((v) => v.guid === c.voucher.guid);
      assert(after && has(after, 'instrumentnumber', ref1) && has(after, 'transfermode', 'NEFT'), 'BANK DETAILS LOST after editing the narration');
      return 'also kept after an edit';
    });
    const bill = `BILL${run}`;
    const billed = await check('Invoice opens a bill', async () => {
      await master('Ledger', 'Create', L.billParty, { name: L.billParty, parent: 'Sundry Debtors', isbillwiseon: true });
      const m = simple('Journal', `${tag} bill`, L.billParty, L.sales);
      m.allledgerentries[0].billallocations = [{ name: bill, billtype: 'New Ref', amount: '-100.00' }];
      const c = await createOne(m);
      assert(has(c.voucher, 'billtype', 'New Ref') && findAll(c.voucher.raw, 'billallocations').length, `bill not read back (${c.reply.text})`);
      return c.reply.text;
    });
    // Amount still due on a bill, or null when it is not listed. Debit is negative.
    const billDue = async () => {
      const r = await send({ tallyrequest: 'export', type: 'data', id: 'Bills Receivable' },
      { static_variables: statics('svExportFormat', co, { svFromDate: company.booksFrom, svToDate: date }) });
      const row = [r.json?.data?.billbody?.billdetail ?? []].flat().find((b) => val(b.billfixed?.billref) === bill);
      return row ? num([row.billcl].flat()[0]) : null;
    };
    if (billed) {
      await check('Open bill appears in Bills Receivable', async () => {
        const due = await billDue();
        assert(due === -100, `expected -100 due, got ${due}`);
      });
      await check('Receipt settles part of the bill', async () => {
        const m = simple('Receipt', `${tag} settle`, L.bank, L.billParty, 60);
        m.allledgerentries[1].billallocations = [{ name: bill, billtype: 'Agst Ref', amount: '60.00' }];
        const c = await createOne(m);
        assert(has(c.voucher, 'billtype', 'Agst Ref'), `settlement not read back (${c.reply.text})`);
        const due = await billDue();
        assert(due === -40, `expected -40 due, got ${due}`);
        return '100.00 billed, 60.00 received, 40.00 due';
      });
    }

    // GST. Uses consumer parties, so no GSTIN is needed.
    const home = await homeState();
    if (!home || !stock) record('GST vouchers', 'SKIP', home ? 'stock item was not created' : 'the company GST registration has no state');
    else {
      const away = home === 'Karnataka' ? 'Maharashtra' : 'Karnataka';
      const from = company.booksFrom;
      const rates = [['CGST', ' 2.50'], ['SGST/UTGST', ' 2.50'], ['IGST', ' 5']].map(([gstratedutyhead, gstrate]) => (
        { gstratedutyhead, gstratevaluationtype: 'Based on Value', gstrate }));
      const ready = await check('Create GST ledgers, parties and a 5% item', async () => {
        for (const [k, head] of [['cgst', 'CGST'], ['sgst', 'SGST/UTGST'], ['igst', 'IGST']]) {
          await master('Ledger', 'Create', L[k], { name: L[k], parent: 'Duties & Taxes', taxtype: 'GST', gstdutyhead: head });
        }
        for (const [k, state] of [['homeParty', home], ['awayParty', away]]) {
          await master('Ledger', 'Create', L[k], {
            name: L[k], parent: 'Sundry Debtors',
            ledmailingdetails: [{ applicablefrom: from, mailingname: L[k], state, country: 'India' }],
            ledgstregdetails: [{ applicablefrom: from, gstregistrationtype: 'Unregistered/Consumer', placeofsupply: state }],
          });
        }
        const r = await master('Stock Item', 'Create', gstItem, {
          name: gstItem, parent: '\u0004 Primary', 'base units': unit, gstapplicable: '\u0004 Applicable', gsttypeofsupply: 'Goods',
          gstdetails: [{
            applicablefrom: from, taxability: 'Taxable', srcofgstdetails: 'Specify Details Here',
            statewisedetails: [{ statename: '\u0004 Any', ratedetails: rates }],
          }],
        });
        const items = (await collection(co, 'StockItem', 'Name,GSTDetails.*', { filter: `$AlterID > ${company.masters}` })).rows;
        const saved = items.find((x) => x.metadata.name === gstItem);
        assert(saved, `item not read back (${r.text})`);
        exchanges.push({ id: 'GST item read back', reply: saved });
        const stored = findAll(saved, 'ratedetails').flat().map((x) => `${val(x.gstratedutyhead)} ${num(x.gstrate)}`);
        for (const want of ['CGST 2.5', 'SGST/UTGST 2.5', 'IGST 5']) assert(stored.includes(want), `rate ${want} was not stored (found ${stored.join(', ') || 'none'})`);
        const { rows } = await collection(co, 'Ledger', 'Name,LedMailingDetails.*,LedGSTRegDetails.*', { filter: `$AlterID > ${company.masters}` });
        for (const [k, state] of [['homeParty', home], ['awayParty', away]]) {
          const led = rows.find((x) => x.metadata.name === L[k]);
          exchanges.push({ id: `${k} read back`, reply: led });
          assert(findAll(led, 'state').map(val).includes(state), `state ${state} was not stored on ${L[k]}`);
        }
        for (const k of ['cgst', 'sgst', 'igst', 'homeParty', 'awayParty']) assert(await ledgerOf(L[k]), `${L[k]} not read back`);
        return 'rates and states stored';
      });
      const gst = (type, narration, partyKey, taxes) => {
        const party = L[partyKey];
        const state = partyKey === 'homeParty' ? home : away;
        const s = type === 'Sales' ? 1 : -1;
        const total = 100 + taxes.reduce((t, [, a]) => t + a, 0);
        const m = invoice(type, narration, party, type === 'Sales' ? L.sales : L.purchase);
        Object.assign(m, {
          gstregistrationtype: 'Unregistered/Consumer', statename: state, countryofresidence: 'India',
          placeofsupply: type === 'Sales' ? state : home, cmpgststate: home,
        });
        Object.assign(m.allinventoryentries[0], {
          stockitemname: gstItem, gstovrdntaxability: 'Taxable', gstsourcetype: 'Stock Item', gstitemsource: gstItem,
          gstovrdntypeofsupply: 'Goods', gstrateinferapplicability: 'As per Masters/Company', ratedetails: rates,
        });
        m.ledgerentries = [line(party, -s * total, true), ...taxes.map(([k, a]) => line(L[k], s * a))];
        return m;
      };
      const amounts = (v) => Object.fromEntries(v.lines.map((l) => [l.split('|')[0], Math.abs(Number(l.split('|')[1]))]));
      const matches = (v, partyKey, taxes) => {
        const a = amounts(v);
        const total = 100 + taxes.reduce((t, [, x]) => t + x, 0);
        return a[L[partyKey]] === total && taxes.every(([k, x]) => a[L[k]] === x);
      };
      if (ready) {
        for (const [label, type, party, taxes] of [
          ['GST sale in the same state', 'Sales', 'homeParty', [['cgst', 2.5], ['sgst', 2.5]]],
          ['GST sale to another state', 'Sales', 'awayParty', [['igst', 5]]],
          ['GST purchase in the same state', 'Purchase', 'homeParty', [['cgst', 2.5], ['sgst', 2.5]]],
        ]) {
          await check(`${label}: create, edit, delete`, async () => {
            const c = await createOne(gst(type, `${tag} ${label}`, party, taxes));
            assert(matches(c.voucher, party, taxes), `lines differ: ${c.voucher.lines.join(' / ')}`);
            const n = `${tag} ${label} edited`;
            await post('Vouchers', { ...ref(c.voucher, 'Alter'), date, vouchertypename: type, narration: n });
            const after = (await byNarration(n)).find((v) => v.guid === c.voucher.guid);
            assert(after && matches(after, party, taxes), 'TAX LINES CHANGED after editing the narration');
            await post('Vouchers', ref(after, 'Delete'));
            assert(!(await vouchers()).some((v) => v.guid === after.guid), 'still there after delete');
            return 'total 105.00';
          });
        }
        await check('GST sale sent without tax lines', async () => {
          const c = await createOne(gst('Sales', `${tag} no tax`, 'homeParty', []));
          const added = c.voucher.lines.some((l) => l.startsWith(L.cgst) || l.startsWith(L.sgst));
          return info(added ? 'Tally added the tax itself' : 'saved without tax, so the app must calculate it');
        });
        await check('GST sale with the wrong tax amount', async () => {
          const m = gst('Sales', `${tag} wrong tax`, 'homeParty', [['cgst', 9], ['sgst', 9]]);
          const r = await post('Vouchers', m);
          const found = await byNarration(m.narration);
          found.forEach((v) => ours.add(v.guid));
          if (!found.length) return info(`not saved (${r.text})`);
          return info(amounts(found[0])[L.cgst] === 9 ? 'saved as sent, so Tally does not check it' : `saved with other amounts: ${found[0].lines.join(' / ')}`);
        });
      }
    }

    // Errors and duplicates
    // Tally saves this one under Import Exceptions, where the API cannot remove it.
    if (!opt['leave-exception']) record('Unbalanced voucher', 'SKIP', 'needs --leave-exception');
    else await check('Unbalanced voucher stays out of the books', async () => {
      const m = simple('Journal', `${tag} unbalanced`, L.expense, L.supplier);
      m.allledgerentries[1].amount = '90.00';
      const r = await post('Vouchers', m);
      assert(!(await byNarration(m.narration)).length, `ACCEPTED an unbalanced voucher (${r.text})`);
      return r.text;
    });
    await check('Sending the same new voucher twice', async () => {
      const m = simple('Journal', `${tag} twice`, L.expense, L.supplier);
      await post('Vouchers', m);
      const r = await post('Vouchers', m);
      const n = (await byNarration(m.narration)).length;
      return info(n > 1 ? `made ${n} vouchers, so retries are unsafe (${r.text})` : `${n} voucher (${r.text})`);
    });
    await check('Our own ID prevents a duplicate', async () => {
      const id = `apitest-${run}-${randomBytes(8).toString('hex')}`;
      const m = simple('Journal', `${tag} own id`, L.expense, L.supplier);
      m.metadata.remoteid = id;
      const a = await post('Vouchers', m);
      const b = await post('Vouchers', m);
      const found = await byNarration(m.narration);
      const kept = found.some((v) => v.remoteid === id);
      const detail = `${found.length} voucher(s) after two sends, our ID ${kept ? 'kept' : 'not kept'} (${a.text}; ${b.text})`;
      return found.length === 1 ? detail : info(detail);
    });
    await check('Deleting a ledger in use is refused', async () => {
      const used = (await vouchers()).some((v) => v.lines.some((l) => l.startsWith(L.expense)));
      if (!used) return { outcome: 'SKIP', detail: 'no voucher uses the test ledger' };
      const r = await master('Ledger', 'Delete', L.expense);
      assert(await ledgerOf(L.expense), `Tally DELETED a ledger that was in use (${r.text})`);
      return r.text;
    });
  } catch (e) {
    record('Test run stopped', 'FAIL', e.message);
    if (e instanceof Stop && !stopping) {
      record('Cleanup', 'SKIP', `not attempted for safety. Look for "${tag}" in Tally`);
      return;
    }
  }

  // Cleanup: deletes only records carrying this run's tag, then proves they are gone.
  stopping = false;
  try {
    for (const v of await vouchers()) await post('Vouchers', ref(v, 'Delete')).catch((e) => { if (e instanceof Stop) throw e; });
    for (const [type, names] of [['Ledger', Object.values(L)], ['Stock Item', [item, gstItem]], ['Unit', [unit]]]) {
      const present = new Set((await collection(co, type.replace(' ', ''), 'Name',
        { filter: `$AlterID > ${company.masters}` })).rows.map((x) => x.metadata.name));
      for (const n of names.filter((x) => present.has(x))) {
        await master(type, 'Delete', n).catch((e) => { if (e instanceof Stop) throw e; });
      }
    }
    const left = [];
    for (const v of await vouchers()) left.push(`${v.vchtype} ${v.number}`);
    for (const type of ['Ledger', 'StockItem', 'Unit']) {
      const { rows } = await collection(co, type, 'Name', { filter: `$AlterID > ${company.masters}` });
      left.push(...rows.map((x) => x.metadata.name).filter((n) => n.startsWith(tag) || n === unit));
    }
    if (left.length) record('Cleanup', 'FAIL', `remove by hand in Tally: ${left.join(', ')}`);
    else record('Cleanup', 'PASS', 'no test records left');
  } catch (e) {
    record('Cleanup', 'FAIL', `${e.message}. Look for "${tag}" in Tally`);
  }
}

// ---------- report ----------

function report(company) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  fs.mkdirSync('results', { recursive: true });
  const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  const base = `results/${stamp}-${mode}`;
  fs.writeFileSync(`${base}.md`, [
    `# Tally API test: ${mode}`, '', `Company: ${company.name}`, '', '| Result | Check | Detail |', '| --- | --- | --- |',
    ...results.map((r) => `| ${r.outcome} | ${cell(r.name)} | ${cell(r.detail)} |`), '',
    'INFO marks behaviour the app must allow for. It is neither a pass nor a fail.', '',
  ].join('\n'));
  if (exchanges.length) fs.writeFileSync(`${base}-requests.json`, JSON.stringify(exchanges, null, 2));
  const n = (o) => results.filter((r) => r.outcome === o).length;
  console.log(`\n${n('PASS')} passed, ${n('FAIL')} failed, ${n('UNKNOWN')} unknown, ${n('INFO')} info, ${n('SKIP')} skipped. Report: ${base}.md`);
  process.exitCode = n('FAIL') + n('UNKNOWN') ? 1 : 0;
}

function quit(message) { console.error(message); process.exit(2); }

if (!['companies', 'read', 'write', 'cleanup'].includes(mode)) quit(HELP);
if (mode === 'cleanup' && !/^[0-9A-F]{6}$/.test(opt.run ?? '')) quit('cleanup needs --run with the 6-character code');
if (opt.date && !/^\d{8}$/.test(opt.date)) quit('--date must be YYYYMMDD');
const loaded = await companies().catch((e) =>
  quit(`Cannot read from Tally on port ${opt.port}: ${e.message || e.code}\nOpen TallyPrime, load a company and enable its HTTP server.`));

if (mode === 'companies') {
  loaded.forEach((c) => console.log(`${c.name}   GUID ${c.guid}`));
} else {
  const match = loaded.filter((c) => c.name === opt.company);
  if (match.length !== 1) {
    quit(`Give one loaded company with --company, spelled exactly:\n${loaded.map((c) => '  ' + c.name).join('\n')}`);
  }
  if (mode !== 'read') {
    if (!opt['this-is-a-sample-company']) quit(`"${mode}" changes "${opt.company}". Add --this-is-a-sample-company only if it holds no real books.`);
    const others = loaded.filter((c) => c !== match[0]);
    // Cleanup has no starting point to compare with, so it looks at all records and picks by tag.
    if (mode === 'cleanup') await writeTests({ ...match[0], masters: 0, vouchers: 0 }, others, opt.run);
    else await writeTests(match[0], others);
  } else {
    await readTests(match[0]).catch((e) => record('Test run stopped', 'FAIL', e.message));
  }
  report(match[0]);
}
