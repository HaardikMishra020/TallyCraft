import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import * as catalog from '../server/tally/catalog.ts';
import { TallyClient } from '../server/tally/client.ts';
import { int, paise, writeVerdict } from '../server/tally/reply.ts';
import { NoReply, NotSent, Transport } from '../server/tally/transport.ts';
import { FakeTally } from './fake-tally.ts';

let tally: FakeTally, tallyPort: number, app: ReturnType<typeof createApp>, base: string, dir: string;
const G = 'aaaaaaaa-0000-0000-0000-000000000001';
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002';

async function startApp() {
  app = createApp({ tallyPort, appPort: 0 },
    { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250 });
  base = `http://127.0.0.1:${await app.listen()}`;
}
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-web-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<meta content="%APP_TOKEN%">');
  tally = new FakeTally();
  tallyPort = await tally.start();
  await startApp();
});
afterEach(() => { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

async function call(method: string, url: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}
const receipt = (over = {}) => ({
  type: 'Receipt', companyGuid: G, date: '20260501', partyGuid: `${G}-4`, accountGuid: `${G}-1`, amount: '1,500.50', narration: 'Test', neftReference: '', bills: [], ...over,
});
async function prepare(over = {}) {
  const r = await call('POST', '/api/entries/prepare', receipt(over));
  assert.equal(r.code, 200, JSON.stringify(r.body));
  return r.body;
}
const approve = async (d: any) => (await call('POST', `/api/entries/${d.id}/approve`, { fingerprint: d.fingerprint })).body;
const events = () => fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).event);

test('R1 only catalogue requests can be sent', async () => {
  const copy = { ...catalog.companies() };
  await assert.rejects(new Transport(tallyPort).send(copy), /not in the Tally catalogue/);
  assert.equal(tally.posts.length, 0);
});

test('R1 the API offers no way to pass a request through', async () => {
  for (const url of ['/api/tally', '/api/entries/send', '/api/companies/x/GSTRegistration']) {
    assert.notEqual((await call('POST', url, { type: 'GSTRegistration' })).code, 200);
  }
  assert.equal(tally.posts.length, 0);
});

test('R2 nothing is sent to a frozen Tally until it answers again', async () => {
  const t = new Transport(tallyPort, 150);
  tally.frozen = true;
  await assert.rejects(t.send(catalog.companies()), NoReply);
  assert.equal(t.state, 'blocked');
  const sent = tally.posts.length;
  await assert.rejects(t.send(catalog.companies()), NotSent);
  assert.equal(tally.posts.length, sent);
  tally.frozen = false;
  await t.send(catalog.companies());
  assert.equal(t.state, 'ready');
});

test('R2 requests go to Tally one at a time', async () => {
  const c = new TallyClient(new Transport(tallyPort));
  await Promise.all([c.companies(), c.ledgers(G), c.vouchers(G, '20260401', '20260430'), c.companies()]);
  assert.equal(tally.mostAtOnce, 1);
});

test('R3 a company that is not open is an error, not an empty list', async () => {
  assert.equal((await call('GET', `/api/companies/${OTHER}/ledgers`)).code, 409);
});

test('R3 two open companies with the same name are refused', async () => {
  tally.add('SAMPLE CO', OTHER);
  const r = await call('GET', `/api/companies/${G}/ledgers`);
  assert.equal(r.code, 409);
  assert.match(r.body.error, /Two companies/);
});

test('R26 a new company with no vouchers yet does not break the company list', async () => {
  tally.add('Brand New Co', OTHER);
  tally.companies.at(-1)!.vouchers = 0;
  const r = await call('GET', `/api/companies/${G}/ledgers`);
  assert.equal(r.code, 200);
});

test('R4 a success status with no created count is not a success', () => {
  const zero = { created: 0, altered: 0, deleted: 0, combined: 0, ignored: 0, cancelled: 0, errors: 0, exceptions: 0, lastvchid: 0 };
  const v = (o: object) => writeVerdict({ status: '1', data: { import_result: { ...zero, ...o } } }).kind;
  assert.equal(v({ created: 1, lastvchid: 7 }), 'created');
  assert.equal(v({ altered: 1, lastvchid: 7 }), 'updated');
  assert.equal(v({ errors: 1 }), 'refused');
  assert.equal(v({ exceptions: 1 }), 'exception');
  assert.equal(v({}), 'unclear');
  assert.equal(v({ created: 1 }), 'unclear');
  assert.equal(v({ created: 1, exceptions: 1, lastvchid: 7 }), 'unclear');
  assert.equal(writeVerdict({ status: '1', data: {} }).kind, 'unclear');
});

test('R5 invalid receipts never reach Tally', async () => {
  tally.bill('B1', 'Sharma Traders', '100.00');
  const sharma = { partyGuid: `${G}-3`, amount: '60' };
  const bad: [string, object][] = [
    ['amount', { amount: '0' }], ['amount', { amount: '-5' }], ['amount', { amount: '1.234' }], ['amount', { amount: '1e5' }], ['amount', { amount: '' }],
    ['date', { date: '20260231' }], ['date', { date: '20260301' }], ['date', { date: '20990101' }],
    ['party', { partyGuid: 'nope' }], ['party', { partyGuid: `${G}-1` }], ['party', { partyGuid: `${G}-5` }], ['account', { accountGuid: `${G}-4` }],
    ['neftReference', { neftReference: 'N1' }], ['narration', { narration: 'a\u0004b' }],
    ['bills', { bills: [{ name: 'B1', type: 'Agst Ref', amount: '60' }], amount: '60' }],
    ['bills', { ...sharma, bills: [{ name: 'B1', type: 'Agst Ref', amount: '50' }] }],
    ['bills', { ...sharma, bills: [{ name: 'NOPE', type: 'Agst Ref', amount: '60' }] }],
    ['bills', { ...sharma, amount: '150', bills: [{ name: 'B1', type: 'Agst Ref', amount: '150' }] }],
    ['bills', { ...sharma, bills: [{ name: 'B1', type: 'New Ref', amount: '60' }] }],
  ];
  for (const [field, over] of bad) {
    const r = await prepare(over);
    assert.equal(r.draft, null, JSON.stringify(over));
    assert.ok(r.issues.some((i: any) => i.field === field && i.level === 'error'), `${field}: ${JSON.stringify(r.issues)}`);
  }
  assert.equal(tally.writes.length, 0);
  assert.equal(tally.co.exceptions.length, 0);
});

test('R5 an exception is reported as a failure and cannot be sent again', async () => {
  await call('POST', '/api/settings', { edition: 'full' }); // so a bad date gets through to Tally
  const d = (await prepare({ date: '20260510' })).draft;
  const r = await approve(d);
  assert.equal(r.state, 'exception');
  assert.match(r.note, /Alt\+O/);
  assert.equal(r.canResend, false);
  await approve(d);
  await call('POST', `/api/entries/${d.id}/resend`, { fingerprint: d.fingerprint });
  assert.equal(tally.writes.length, 1);
});

test('R6 approving twice, even at the same moment, posts once', async () => {
  const { draft } = await prepare();
  await Promise.all([approve(draft), approve(draft), approve(draft)]);
  await approve(draft);
  assert.equal(tally.co.saved.length, 1);
  assert.equal(tally.writes.length, 1);
});

test('R6 a lost reply is never retried, and the saved receipt is found', async () => {
  const { draft } = await prepare();
  tally.fault = 'lose reply after saving';
  const r = await approve(draft);
  assert.equal(r.state, 'unknown');
  assert.equal(r.canResend, false);
  assert.equal(tally.writes.length, 1);
  const c = (await call('POST', `/api/entries/${draft.id}/check`, {})).body;
  assert.equal(c.state, 'posted');
  assert.equal(tally.co.saved.length, 1);
});

test('R6 resending needs a search first and reuses the same ID', async () => {
  const { draft } = await prepare();
  tally.fault = 'lose reply before saving';
  assert.equal((await approve(draft)).state, 'unknown');
  const resend = () => call('POST', `/api/entries/${draft.id}/resend`, { fingerprint: draft.fingerprint });
  assert.equal((await resend()).code, 409);
  assert.equal((await call('POST', `/api/entries/${draft.id}/check`, {})).body.canResend, true);
  assert.equal((await resend()).body.state, 'posted');
  const ids = tally.writes.map((w) => w.body.tallymessage[0].metadata.remoteid);
  assert.equal(ids.length, 2);
  assert.ok(ids[0]);
  assert.equal(ids[0], ids[1]);
  assert.equal(tally.co.saved.length, 1);
});

test('R6 a receipt with an unknown result is still offered after the page is reloaded', async () => {
  const { draft } = await prepare();
  tally.fault = 'lose reply after saving';
  await approve(draft);
  const s = (await call('GET', '/api/status')).body;
  assert.deepEqual(s.unconfirmed.map((d: any) => d.id), [draft.id]);
  await call('POST', `/api/entries/${draft.id}/check`, {});
  assert.deepEqual((await call('GET', '/api/status')).body.unconfirmed, []);
});

test('R6 an approval with no known result survives a restart', async () => {
  const { draft } = await prepare();
  tally.fault = 'lose reply after saving';
  await approve(draft);
  app.close();
  await startApp();
  const { unresolved } = (await call('GET', '/api/status')).body;
  assert.equal(unresolved.length, 1);
  await call('POST', '/api/activity/checked', { recordId: unresolved[0].recordId });
  assert.equal((await call('GET', '/api/status')).body.unresolved.length, 0);
});

test('R7 the saved voucher is found even when someone else is working in Tally', async () => {
  const { draft } = await prepare();
  tally.meanwhile = () => { tally.save(tally.co, { date: '20260501', vouchertypename: 'Payment', narration: 'x', allledgerentries: [] }); };
  const r = await approve(draft);
  assert.equal(r.state, 'posted');
  assert.equal(r.voucher.number, '2');
});

test('R14 R15 the catalogue holds only what was tried', () => {
  assert.deepEqual(Object.keys(catalog).sort(), ['BASES', 'REPORTS', 'STOCK_TYPES', 'changeLedger', 'companies', 'createMaster', 'createStock', 'eventLog', 'fromRelay', 'godowns', 'groups', 'isFromCatalog',
    'isStockReport', 'ledgers', 'openBills', 'partySign', 'removeVoucher', 'report', 'rupees', 'stockCategories', 'stockGroups', 'stockItems', 'units', 'voucherById', 'voucherTypes',
    'vouchersBetween', 'vouchersChangedSince', 'writeEntry', 'writeVoucher']);
  const m = { type: 'Payment', date: '20260501', party: 'P', account: 'A', paise: 1, narration: '', neftReference: null, bills: [] } as const;
  const sent = JSON.parse(catalog.writeEntry('C', { ...m, bills: [] }, { remoteId: 'id' }).body).tallymessage[0];
  assert.equal(sent.metadata.action, 'Create');
  assert.equal(sent.vouchertypename, 'Payment');
  assert.throws(() => catalog.writeEntry('C', { ...m, bills: [] }, { remoteId: '' }), /own ID/);
  assert.throws(() => catalog.writeEntry('C', { ...m, type: 'Sales' as any, bills: [] }, { remoteId: 'id' }), /only receipts and payments/);
});

test('a payment debits the party and credits cash or bank', async () => {
  const { draft } = await prepare({ type: 'Payment', accountGuid: `${G}-2`, neftReference: 'N9', amount: '10' });
  assert.equal((await approve(draft)).state, 'posted');
  const [party, bank] = tally.co.saved[0].body.allledgerentries;
  assert.deepEqual([party.ledgername, party.amount, party.isdeemedpositive], ['Walk-in', '-10.00', true]);
  assert.deepEqual([bank.ledgername, bank.amount, bank.isdeemedpositive, bank.bankallocations[0].amount], ['City Bank', '10.00', false, '10.00']);
});

test('a payment settles only bills we owe, and a receipt only bills owed to us', async () => {
  tally.bill('OWED-TO-US', 'Sharma Traders', '100.00');
  tally.bill('WE-OWE', 'Sharma Traders', '-100.00');
  const pay = (type: string, name: string, kind = 'Agst Ref') =>
    prepare({ type, partyGuid: `${G}-3`, amount: '60', bills: [{ name, type: kind, amount: '60' }] });
  assert.equal((await pay('Payment', 'OWED-TO-US')).draft, null);
  assert.equal((await pay('Receipt', 'WE-OWE')).draft, null);
  assert.equal((await pay('Receipt', 'WE-OWE', 'New Ref')).draft, null); // the reference is taken on the other side
  assert.equal((await approve((await pay('Payment', 'WE-OWE')).draft)).state, 'posted');
  const left = (await call('GET', `/api/companies/${G}/bills?type=Payment&date=20260501`)).body;
  assert.deepEqual(left, [{ name: 'WE-OWE', party: 'Sharma Traders', due: 4000 }]);
});

test('R16 a back-dated entry cannot settle what was already paid later', async () => {
  for (const [type, bill, amount] of [['Receipt', 'S1', '100.00'], ['Payment', 'P1', '-100.00']]) {
    tally.bill(bill, 'Sharma Traders', amount);
    const pay = (date: string, sum: string) =>
      prepare({ type, date, partyGuid: `${G}-3`, amount: sum, bills: [{ name: bill, type: 'Agst Ref', amount: sum }] });
    assert.equal((await approve((await pay('20260602', '60')).draft)).state, 'posted');
    assert.equal((await pay('20260501', '41')).draft, null);
    assert.ok((await pay('20260501', '40')).draft);
  }
});

test('R9 a voucher list holds only the dates asked for', async () => {
  for (const date of ['20260401', '20260501', '20260601']) tally.save(tally.co, { date, vouchertypename: 'Receipt', narration: '', allledgerentries: [] });
  const r = await call('GET', `/api/companies/${G}/vouchers?from=20260501&to=20260531`);
  assert.deepEqual(r.body.map((v: any) => v.date), ['20260501']);
});

test('R10 Education mode allows the 1st, 2nd and 31st only', async () => {
  for (const type of ['Receipt', 'Payment']) {
    for (const date of ['20260501', '20260502', '20260531']) assert.ok((await prepare({ type, date })).draft, date);
    for (const date of ['20260503', '20260510', '20260530']) {
      const r = await prepare({ type, date });
      assert.equal(r.draft, null, date);
      assert.match(r.issues[0].message, /Education mode/);
    }
    assert.match((await prepare({ type, date: '20260631' })).issues[0].message, /valid date/); // June has no 31st
  }
});

test('R10 the version setting decides the dates, is remembered, and starts as Education mode', async () => {
  assert.equal((await call('GET', '/api/status')).body.edition, 'education');
  assert.equal((await call('POST', '/api/settings', { edition: 'other' })).code, 409);
  await call('POST', '/api/settings', { edition: 'full' });
  tally.licensed = true;
  app.close();
  await startApp();
  assert.equal((await call('GET', '/api/status')).body.edition, 'full');
  const { draft } = await prepare({ date: '20260510' });
  assert.equal((await approve(draft)).state, 'posted');
});

test('R10 switching to Education mode stops an entry already under review', async () => {
  await call('POST', '/api/settings', { edition: 'full' });
  const { draft } = await prepare({ date: '20260510' });
  await call('POST', '/api/settings', { edition: 'education' });
  assert.match((await approve(draft)).error, /Education mode/);
  assert.equal(tally.writes.length, 0);
});

test('R10 a refused date is named, with advice to check the Tally version', async () => {
  await call('POST', '/api/settings', { edition: 'full' });
  for (const type of ['Receipt', 'Payment']) {
    const r = await approve((await prepare({ type, date: '20260510' })).draft);
    assert.equal(r.state, 'exception');
    assert.equal(r.dateRefused, 'yes');
    assert.match(r.note, /refused the date.*full version or in Education mode/);
  }
});

test('R10 without proof in the log, a refused date is only called likely', async () => {
  await call('POST', '/api/settings', { edition: 'full' });
  tally.logDateRefusal = () => {};
  const r = await approve((await prepare({ date: '20260510' })).draft);
  assert.equal(r.dateRefused, 'likely');
  assert.match(r.note, /most likely because of the date/);
});

test('R10 other refusals, and old lines in the log, are not blamed on the date', async () => {
  tally.logDateRefusal('Receipt', new Date(Date.now() - 60_000));
  const { draft } = await prepare();
  tally.fault = 'exception';
  const r = await approve(draft);
  assert.equal(r.state, 'exception');
  assert.equal(r.dateRefused, null);
  assert.doesNotMatch(r.note, /date/);
});

test('R11 amounts are read in every form Tally uses, and never guessed', () => {
  for (const x of ['-40.00', -40, [-40], { type: 'Amount', value: ' -40.00' }, '-40']) assert.equal(paise(x), -4000);
  assert.equal(paise('1,23,456.7'), 12345670);
  assert.equal(paise(''), 0);
  assert.equal(paise('0.07'), 7);
  for (const x of ['$ 5.00 @ 80', 'abc', '1.2.3', '4.567']) assert.throws(() => paise(x));
  assert.equal(int({ value: ' 214' }), 214);
  assert.throws(() => int(''));
});

test('R11 a balance that cannot be read is shown as unknown, not zero', async () => {
  const l = (await call('GET', `/api/companies/${G}/ledgers`)).body;
  assert.equal(l.find((x: any) => x.name === 'Overseas').balance, null);
  assert.equal(l.find((x: any) => x.name === 'Cash').balance, -50000);
});

test('R12 bank ledgers are recognised even when their group was renamed', async () => {
  const l = (await call('GET', `/api/companies/${G}/ledgers`)).body;
  assert.equal(l.find((x: any) => x.name === 'City Bank').kind, 'bank');
});

test('R13 a receipt that Tally stored differently is not called posted', async () => {
  const { draft } = await prepare();
  tally.fault = 'save differently';
  const r = await approve(draft);
  assert.equal(r.state, 'mismatch');
  assert.match(r.differences[0], /Narration/);
});

test('R13 bank details and bills are sent, stored and compared', async () => {
  tally.bill('B1', 'Sharma Traders', '100.00');
  const { draft } = await prepare({ partyGuid: `${G}-3`, accountGuid: `${G}-2`, amount: '75', neftReference: 'N123',
    bills: [{ name: 'B1', type: 'Agst Ref', amount: '60' }, { name: 'ADV1', type: 'New Ref', amount: '15' }] });
  assert.equal((await approve(draft)).state, 'posted');
  const bills = (await call('GET', `/api/companies/${G}/bills?type=Receipt&date=20260501`)).body;
  assert.deepEqual(bills.find((b: any) => b.name === 'B1'), { name: 'B1', party: 'Sharma Traders', due: 4000 });
});

test('unclear counts lead to a search, not a guess', async () => {
  const { draft } = await prepare();
  tally.fault = 'odd counts';
  assert.equal((await approve(draft)).state, 'posted');
});

test('approval covers one exact version', async () => {
  const { draft } = await prepare();
  assert.equal((await approve({ ...draft, fingerprint: 'other' })).state, 'review');
  assert.equal(tally.writes.length, 0);
  tally.co.ledgers[3].metadata.name = 'Renamed';
  tally.co.masters++;
  const again = await approve(draft);
  assert.equal(again.state, 'review');
  assert.equal(again.message.party, 'Renamed');
  assert.equal(tally.writes.length, 0);
  assert.equal((await approve(again)).state, 'posted');
});

test('a duplicate that appears after review stops the approval', async () => {
  const a = (await prepare()).draft;
  const b = (await prepare()).draft;
  assert.equal((await approve(a)).state, 'posted');
  const r = await approve(b);
  assert.equal(r.state, 'review');
  assert.match(r.warnings[0], /duplicate/);
  assert.equal(tally.writes.length, 1);
});

test('any open company can be written to, and only a company that is open', async () => {
  assert.equal((await call('POST', '/api/entries/prepare', receipt({ companyGuid: OTHER }))).code, 409);
  tally.add('Second Books', OTHER);
  const r = await call('POST', '/api/entries/prepare', receipt({ companyGuid: OTHER, partyGuid: `${OTHER}-4`, accountGuid: `${OTHER}-1` }));
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.draft.company, 'Second Books');
});

test('nothing is posted when the approval cannot be logged', async () => {
  const { draft } = await prepare();
  fs.mkdirSync(path.join(dir, 'log.jsonl'));
  assert.match((await approve(draft)).error, /nothing was sent/);
  assert.equal(tally.writes.length, 0);
});

test('the log records approvals without copying the books', async () => {
  await approve((await prepare()).draft);
  assert.deepEqual(events(), ['approved', 'posted']);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8'), /Walk-in|1500|Test/);
});

test('a closed Tally leaves the receipt ready to approve later', async () => {
  const { draft } = await prepare();
  tally.stop();
  const r = await call('POST', `/api/entries/${draft.id}/approve`, { fingerprint: draft.fingerprint });
  assert.equal(r.code, 503);
  assert.match(r.body.error, /not running/);
});

test('other websites and other hosts cannot use the service', async () => {
  assert.equal((await fetch(`${base}/api/status`)).status, 401);
  assert.equal((await fetch(`${base}/api/status`, { headers: { 'x-app-token': 'x'.repeat(64) } })).status, 401);
  const code = await new Promise((resolve) => {
    http.get(base, { headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); });
  });
  assert.equal(code, 403);
});

test('a reloaded page can ask where an entry stands, and asking never sends it', async () => {
  const { draft } = await prepare();
  const where = async (id: string) => (await call('GET', `/api/entries/${id}`)).body.draft;
  const sent = tally.posts.length;
  assert.equal((await where(draft.id)).state, 'review');
  assert.equal(tally.posts.length, sent);
  const posting = approve(draft);
  while ((await where(draft.id)).state === 'review') await new Promise((r) => setTimeout(r, 1));
  await posting;
  assert.equal((await where(draft.id)).state, 'posted');
  app.close();
  await startApp();
  assert.equal(await where(draft.id), null, 'a restarted service says so instead of guessing');
});

test('an entry deleted in Tally before it could be read back can be settled, and only then', async () => {
  const { draft } = await prepare();
  const settle = () => call('POST', `/api/entries/${draft.id}/settle`, {});
  assert.equal((await settle()).code, 409, 'not before it was approved');
  tally.co.saved.push = () => 0; // Tally reports it as saved, then it is gone
  assert.equal((await approve(draft)).state, 'unknown');
  const c = (await call('POST', `/api/entries/${draft.id}/check`, {})).body;
  assert.deepEqual([c.state, c.missing, c.canResend], ['unknown', true, false]);
  const sent = tally.writes.length;
  assert.equal((await settle()).code, 200);
  assert.equal(tally.writes.length, sent);
  const s = (await call('GET', '/api/status')).body;
  assert.deepEqual([s.unconfirmed, s.unresolved], [[], []]);
  assert.equal(events().at(-1), 'checked by user');
});

test('R29 a refused date shows Tally\'s own log lines, read only after the send', async () => {
  await call('POST', '/api/settings', { edition: 'full' });
  const r = await approve((await prepare({ date: '20260510' })).draft);
  assert.deepEqual(r.tallySays, ['Could not import the voucher', 'Date: blank', 'Voucher Type: Receipt']);
});

test('R29 an exception for another reason shows what Tally logged, and old lines are left out', async () => {
  tally.log(['Line     0: Something from a minute ago'], 'Import', new Date(Date.now() - 60_000));
  const { draft } = await prepare();
  tally.fault = 'exception';
  const r = await approve(draft);
  assert.deepEqual(r.tallySays, ['Could not import the voucher', 'Date: 1-May-26', 'Voucher Type: Receipt']);
});

test('R29 a posted entry does not read the log, and an empty log changes nothing', async () => {
  const before = tally.posts.filter((p) => p.headers.id === 'Event Log').length;
  const r = await approve((await prepare()).draft);
  assert.equal(r.state, 'posted');
  assert.deepEqual(r.tallySays, []);
  assert.equal(tally.posts.filter((p) => p.headers.id === 'Event Log').length, before);
  tally.log = () => {}; // Tally wrote nothing
  const { draft } = await prepare({ amount: '7' });
  tally.fault = 'exception';
  const e = await approve(draft);
  assert.equal(e.state, 'exception');
  assert.deepEqual(e.tallySays, []);
});
