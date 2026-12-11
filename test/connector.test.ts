// The connector on the user's computer and the relay on the server (docs/CONNECTOR_PLAN.md).
// `npm run test:connector` also runs every other test through them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Connector, StopConnector } from '../connector/connector.ts';
import { readKey } from '../connector/pairing-key.ts';
import { createApp } from '../server/app.ts';
import * as catalog from '../server/tally/catalog.ts';
import { CATALOG_VERSION } from '../server/tally/relay.ts';
import { Transport } from '../server/tally/transport.ts';
import { FakeTally } from './fake-tally.ts';

delete process.env.TALLY_CRAFT_VIA_CONNECTOR; // these tests run their own connectors

const G = 'aaaaaaaa-0000-0000-0000-000000000001';
const CASH = `${G}-1`, WALKIN = `${G}-4`;
let tally: FakeTally, app: ReturnType<typeof createApp>, base: string, dir: string, connectors: Connector[];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-web-'));
  tally = new FakeTally();
  connectors = [];
  app = createApp({ tallyPort: await tally.start(), appPort: 0, tally: 'connector' },
    { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250 });
  base = `http://127.0.0.1:${await app.listen()}`;
});
afterEach(async () => { for (const c of connectors) await c.stop(); app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

async function call(method: string, url: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}
const pair = async () => {
  const { code, key } = (await call('POST', '/api/connector/pair')).body;
  assert.deepEqual(readKey(key), { site: base, code }, 'the pairing key carries this site and the same code');
  return code as string;
};
const status = async () => { await new Promise((r) => setTimeout(r, 2100)); return (await call('GET', '/api/status')).body; }; // past the status cache
const receipt = { type: 'Receipt', date: '20260501', partyGuid: WALKIN, accountGuid: CASH, amount: '100', narration: 'n', neftReference: '', bills: [] };
async function prepared() {
  const r = await call('POST', '/api/entries/prepare', { companyGuid: G, ...receipt });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  return r.body.draft;
}
const act = async (d: any, what = 'approve') => (await call('POST', `/api/entries/${d.id}/${what}`, { fingerprint: d.fingerprint })).body;
function connect(code: string) {
  const c = new Connector({ site: base, code, tallyPort: tally.port, tallyTimeoutMs: 250 });
  connectors.push(c);
  return c;
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
const headersFor = (code: string) => ({ authorization: `Bearer ${code}`, 'x-catalog': CATALOG_VERSION, 'x-tally-state': 'ready' });

test('every request the catalogue builds passes the connector check unchanged, and comes out as a catalogue request', () => {
  const ref = { guid: 'g', remoteId: 'tallyweb-1', key: 'k', view: 'Accounting Voucher View', type: 'Receipt' };
  const entry = { type: 'Receipt' as const, date: '20260501', party: 'P', account: 'Cash', paise: 100, narration: 'n', neftReference: null, bills: [] };
  const all = [catalog.companies(), catalog.groups('C'), catalog.ledgers('C'), catalog.voucherTypes('C'), catalog.stockItems('C'), catalog.units('C'), catalog.stockGroups('C'),
    catalog.stockCategories('C'), catalog.godowns('C'), catalog.vouchersBetween('C', '20260401', '20270331'), catalog.vouchersChangedSince('C', 5), catalog.voucherById('C', 7),
    catalog.openBills('C', 'Payment', '20260401', '20261211'), catalog.report('C', 'Balance Sheet', '20260401', '20270331'),
    catalog.report('C', 'Group Summary', '20260401', '20270331', 'Sundry Debtors'), catalog.report('C', 'Stock Category Summary', '20260401', '20270331'), catalog.eventLog('C', '20261211'),
    catalog.writeEntry('C', entry, { remoteId: 'tallyweb-1' }), catalog.removeVoucher('C', 'Delete', ref), catalog.removeVoucher('C', 'Cancel', ref)];
  for (const r of all) {
    const back = catalog.fromRelay(JSON.parse(JSON.stringify(r)));
    assert.ok(back, r.headers.id);
    assert.deepEqual([back.kind, back.headers, back.body], [r.kind, r.headers, r.body]);
    assert.ok(catalog.isFromCatalog(back));
  }
});

test('the connector refuses anything the catalogue could not have built', () => {
  const copy = (r: catalog.TallyRequest, change: (b: any, h: any) => void, kind = r.kind) => {
    const b = JSON.parse(r.body); const h = { ...r.headers };
    change(b, h);
    return { kind, headers: h, body: JSON.stringify(b) };
  };
  const entry = catalog.writeEntry('C', { type: 'Receipt', date: '20260501', party: 'P', account: 'Cash', paise: 100, narration: 'n', neftReference: null, bills: [] }, { remoteId: 'tallyweb-1' });
  const bad = [
    copy(catalog.ledgers('C'), (b) => { b.tdlmessage[0].definitions[0].attributes[1].Fetch = 'Name,Password'; }),
    copy(catalog.ledgers('C'), (b) => { b.tdlmessage[0].definitions.push({ metadata: { name: 'X', type: 'Function' } }); }),
    copy(catalog.vouchersBetween('C', '20260401', '20270331'), (b) => { b.tdlmessage[0].definitions[1].value += ' OR $$SysName:Yes'; }),
    copy(catalog.report('C', 'Balance Sheet', '20260401', '20270331'), (_b, h) => { h.id = 'Day Book'; }),
    copy(catalog.report('C', 'Balance Sheet', '20260401', '20270331'), (b) => { b.static_variables.push({ name: 'svExportFormat', value: 'xml' }); }),
    copy(entry, (b) => { b.tdlmessage = [{ definitions: [] }]; }),
    copy(entry, (b) => { b.tallymessage[0].metadata.type = 'Company'; }),
    copy(entry, (b) => { b.tallymessage.push(b.tallymessage[0]); }),
    copy(entry, (b) => { b.static_variables.push({ name: 'svCurrentCompany', value: 'Other' }); }),
    copy(entry, () => {}, 'read'),
    copy(catalog.createMaster('C', { type: 'Ledger', name: 'L', group: 'Sundry Debtors' } as any), (b) => { b.tallymessage[0].metadata.action = 'Delete'; }),
    copy(entry, (_b, h) => { h.extra = '1'; }),
    { kind: 'read', headers: catalog.companies().headers, body: 'not json' },
    null, 'text', { kind: 'read' },
  ];
  for (const [i, r] of bad.entries()) assert.equal(catalog.fromRelay(r), null, `case ${i}`);
});

test('without the connector the site says the computer is offline, and nothing can be posted', async () => {
  const s = (await call('GET', '/api/status')).body;
  assert.equal(s.tally, 'offline');
  assert.match(s.problem, /start Tally Craft Connector/);
  assert.deepEqual(s.connector, { paired: false, online: false });
  const r = await call('POST', '/api/entries/prepare', { companyGuid: G, ...receipt });
  assert.equal(r.code, 503);
  assert.equal(tally.posts.length, 0);
});

test('with the connector running, the app reads and posts through it as if Tally were here', async () => {
  const c = connect(await pair());
  await c.hello();
  void c.run();
  await until(() => true);
  const s = await status();
  assert.deepEqual([s.tally, s.connector], ['ready', { paired: true, online: true }]);
  const d = await act(await prepared());
  assert.equal(d.state, 'posted', d.note);
  assert.equal(tally.co.saved.length, 1);
  assert.equal(tally.writes.length, 1);
  await c.stop(); // Ctrl+C in the connector's window
  const after = await status();
  assert.deepEqual([after.tally, after.connector.online], ['offline', false]);
});

test('a wrong pairing code or another version is refused; pairing again stops the old code', async () => {
  const old = await pair();
  await assert.rejects(connect('tcc_' + 'x'.repeat(43)).run(), (e: Error) => e instanceof StopConnector && /not paired/.test(e.message));
  const fresh = await pair();
  await assert.rejects(connect(old).hello(), /not paired/);
  await connect(fresh).hello();
  const r = await fetch(`${base}/connector/next`, { headers: { ...headersFor(fresh), 'x-catalog': 'older' } });
  assert.deepEqual([r.status, ((await r.json()) as any).error], [409, 'The connector and the site are different versions. Update the connector (git pull), then start it again.']);
});

test('a request the computer never takes is reported as not sent, and nothing reaches Tally', async () => {
  const code = await pair();
  const job = fetch(`${base}/connector/next`, { headers: headersFor(code) }).then((r) => r.json()); // online, then silent
  await until(() => true);
  const started = Date.now();
  const r = await call('GET', `/api/companies/${G}/ledgers`);
  assert.equal(r.code, 503);
  assert.match(r.body.error, /did not pick up the request, so nothing was sent/);
  assert.ok(Date.now() - started >= 4900);
  assert.ok((await job).id, 'the request was offered');
  assert.equal(tally.posts.length, 0);
});

test('if the computer drops off after Tally saved an entry, it is "not confirmed", never sent again, and checking settles it', async () => {
  const code = await pair();
  // A connector that sends the entry to Tally, then disappears before answering.
  let dead = false;
  const halfway = (async () => {
    const t = new Transport(tally.port, 250);
    while (!dead) {
      const r = await fetch(`${base}/connector/next`, { headers: headersFor(code) });
      if (r.status !== 200) continue;
      const job = await r.json() as any;
      const request = catalog.fromRelay(job)!;
      await (await fetch(`${base}/connector/taken/${job.id}`, { method: 'POST', headers: headersFor(code) })).body?.cancel();
      const reply = await t.send(request);
      if (request.kind === 'write') { dead = true; return; }
      await (await fetch(`${base}/connector/reply/${job.id}`, { method: 'POST', headers: headersFor(code), body: JSON.stringify({ reply }) })).body?.cancel();
    }
  })();
  const draft = await prepared();
  const d = await act(draft);
  await halfway;
  assert.equal(d.state, 'unknown', d.note);
  assert.equal(tally.writes.length, 1);
  void connect(code).run();
  const checked = await act(draft, 'check');
  assert.equal(checked.state, 'posted', checked.note);
  assert.equal(tally.writes.length, 1, 'checking reads; it does not send the entry again');
  assert.equal(tally.co.saved.length, 1);
});

test('the connector sends a request offered twice only once, and answers a refused one without touching Tally', async () => {
  const good = catalog.companies();
  const offers = [
    { id: 'a', kind: 'write', headers: { version: '1', tallyrequest: 'import', type: 'data', id: 'Vouchers' }, body: JSON.stringify({ tdlmessage: [] }) },
    { id: 'b', kind: good.kind, headers: good.headers, body: good.body },
    { id: 'b', kind: good.kind, headers: good.headers, body: good.body },
  ];
  const taken: string[] = [], replies: Record<string, any> = {};
  const site = http.createServer(async (req, res) => {
    const [, , step, id] = req.url!.split('/');
    let text = '';
    for await (const c of req) text += c;
    if (step === 'next') { const o = offers.shift(); res.writeHead(o ? 200 : 204); return res.end(o ? JSON.stringify(o) : ''); }
    if (step === 'hello') { res.writeHead(200); return res.end('{}'); }
    if (step === 'taken') { taken.push(id); res.writeHead(200); return res.end('{}'); }
    if (step === 'reply') { replies[id] = JSON.parse(text); res.writeHead(200); return res.end('{}'); }
    res.writeHead(404); res.end('{}');
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
  const c = new Connector({ site: `http://127.0.0.1:${(site.address() as any).port}`, code: 'tcc_' + 'y'.repeat(43), tallyPort: tally.port, tallyTimeoutMs: 250 });
  connectors.push(c);
  void c.run();
  await until(() => offers.length === 0 && Object.keys(replies).length === 2);
  c.stop();
  site.closeAllConnections(); site.close();
  assert.deepEqual(taken, ['a', 'b']);
  assert.match(replies.a.notSent, /refused this request/);
  assert.ok(Array.isArray(replies.b.reply.data.collection));
  assert.equal(tally.posts.length, 1, 'only the good request reached Tally');
});
