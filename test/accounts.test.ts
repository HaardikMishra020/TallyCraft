// Accounts on the server: the owner invites people, each signs in with their own name and password, pairs their own computer and so
// reaches their own Tally, with their own settings, AI key and learned knowledge. The owner can remove a person, and all of theirs goes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Connector } from '../connector/connector.ts';
import { readKey } from '../connector/pairing-key.ts';
import { createApp } from '../server/app.ts';
import type { Reader } from '../server/assistant/reader.ts';
import { NO_COLUMNS } from '../server/bank/lines.ts';
import { Knowledge } from '../server/knowledge/db.ts';
import { hashPassword, savePassword } from '../server/signin.ts';
import { CATALOG_VERSION } from '../server/tally/version.ts';
import { FakeTally } from './fake-tally.ts';

const HOST = 'tally-craft.example.test';
const OWNER_PW = 'correct horse battery', ASHA_PW = 'asha has a long one';
let dir: string, mine: FakeTally, hers: FakeTally, app: ReturnType<typeof createApp>, port: number, clock: number;
const connectors: Connector[] = [];

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-accounts-'));
  fs.mkdirSync(path.join(dir, 'web'));
  fs.writeFileSync(path.join(dir, 'web', 'index.html'), '<meta name="app-token" content="%APP_TOKEN%">');
  savePassword(path.join(dir, 'sign-in'), await hashPassword(OWNER_PW));
  mine = new FakeTally();
  hers = new FakeTally();
  hers.companies = [];
  hers.add('Asha Books', 'bbbbbbbb-0000-0000-0000-000000000001');
  clock = Date.now();
  const check = { check: async () => {} } as unknown as Reader;
  app = createApp({ tallyPort: await mine.start(), appPort: 0, mode: 'server', publicHost: HOST }, {
    webDir: path.join(dir, 'web'), logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir,
    signInFile: path.join(dir, 'sign-in'), tallyTimeoutMs: 250, now: () => clock, readers: { claude: check, groq: check },
  });
  await hers.start();
  port = await app.listen();
});
afterEach(async () => {
  for (const c of connectors.splice(0)) await c.stop();
  app.close(); mine.stop(); hers.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

type Reply = { code: number; headers: http.IncomingHttpHeaders; body: string };
function call(method: string, url: string, o: { headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Reply>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { host: HOST, ...o.headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ code: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}
const form = (url: string, fields: Record<string, string>) => call('POST', url, {
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `https://${HOST}` }, body: new URLSearchParams(fields).toString(),
});
const cookieOf = (r: Reply) => String(r.headers['set-cookie']?.[0] ?? '').split(';')[0];
type Session = { cookie: string; token: string };
async function session(cookie: string): Promise<Session> {
  const page = await call('GET', '/', { headers: { cookie } });
  return { cookie, token: /content="([0-9a-f]{64})"/.exec(page.body)?.[1] ?? '' };
}
const signIn = async (name: string, password: string) => {
  const r = await form('/auth/sign-in', { name, password });
  return r.code === 303 ? session(cookieOf(r)) : null;
};
const api = async (s: Session, method: string, url: string, body?: unknown) => {
  const r = await call(method, `/api/${url}`, { headers: { cookie: s.cookie, 'x-app-token': s.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.code, body: r.body ? JSON.parse(r.body) : null };
};
const fresh = () => { clock += 2500; }; // past the status cache
async function invite(owner: Session) {
  const r = await api(owner, 'POST', 'people/invite', {});
  assert.equal(r.code, 200);
  const url = new URL(r.body.link);
  assert.equal(url.host, HOST);
  return url.searchParams.get('code')!;
}
async function join(owner: Session, name = 'Asha') {
  const code = await invite(owner);
  const r = await form('/auth/join', { code, name, password: ASHA_PW, again: ASHA_PW });
  assert.equal(r.code, 303, r.body);
  return session(cookieOf(r));
}
async function connect(s: Session, tally: FakeTally) {
  const { key } = (await api(s, 'POST', 'connector/pair', {})).body;
  const c = new Connector({ site: `http://127.0.0.1:${port}`, code: readKey(key)!.code, tallyPort: tally.port, tallyTimeoutMs: 250 });
  connectors.push(c);
  void c.run().catch(() => {});
  for (let i = 0; i < 300; i++) { fresh(); if ((await api(s, 'GET', 'status')).body.connector.online) return c; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail('the connector did not come online');
}

test('the owner invites someone: the link works once, for 7 days, and the person chooses their sign-in name', async () => {
  const owner = (await signIn('owner', OWNER_PW))!;
  assert.ok(owner, 'the owner signs in as "owner" with the password from before accounts');
  const code = await invite(owner);
  assert.equal((await call('GET', `/auth/join?code=${code}`)).code, 200);
  assert.equal((await call('GET', '/auth/join?code=tci_' + 'x'.repeat(32))).code, 410);
  const tryJoin = (fields: Record<string, string>) => form('/auth/join', { code, password: ASHA_PW, again: ASHA_PW, ...fields });
  assert.match((await tryJoin({ name: 'a' })).body, /3 to 32 small letters/);
  assert.match((await tryJoin({ name: 'Owner' })).body, /taken/);
  assert.match((await tryJoin({ name: 'asha', password: 'short', again: 'short' })).body, /at least 12/);
  const joined = await tryJoin({ name: ' Asha ' });
  assert.equal(joined.code, 303);
  assert.match(String(joined.headers['set-cookie']), /HttpOnly; Secure; SameSite=Strict/);
  assert.match((await tryJoin({ name: 'someone' })).body, /used, cancelled or has run out/, 'once only');
  assert.equal((await call('GET', `/auth/join?code=${code}`)).code, 410);

  const asha = (await signIn('ASHA', ASHA_PW))!;
  assert.ok(asha, 'names are kept in small letters');
  assert.equal(await signIn('asha', OWNER_PW), null);
  assert.deepEqual((await api(asha, 'GET', 'status')).body.account, { name: 'asha', owner: false });
  assert.equal((await api(asha, 'GET', 'people')).code, 404, 'only the owner sees people');
  assert.equal((await api(asha, 'POST', 'people/invite', {})).code, 404, 'and only the owner invites');

  const late = await invite(owner);
  const cancelled = await invite(owner);
  let people = (await api(owner, 'GET', 'people')).body;
  assert.deepEqual(people.people.map((p: any) => [p.name, p.owner]), [['owner', true], ['asha', false]]);
  assert.equal(people.invites.length, 2);
  people = (await api(owner, 'POST', 'people/cancel', { id: people.invites[1].id })).body;
  assert.equal(people.invites.length, 1);
  assert.match((await form('/auth/join', { code: cancelled, name: 'ravi', password: ASHA_PW, again: ASHA_PW })).body, /used, cancelled/);
  clock += 7 * 864e5 + 1000;
  assert.match((await form('/auth/join', { code: late, name: 'ravi', password: ASHA_PW, again: ASHA_PW })).body, /run out/);
  const db = fs.readFileSync(path.join(dir, 'tally-craft.db')).toString('latin1');
  assert.ok(!db.includes(late) && !db.includes(ASHA_PW), 'only hashes are kept');
});

test('each person reaches their own Tally through their own connector, with their own settings, key and log', async () => {
  const owner = (await signIn('owner', OWNER_PW))!;
  const asha = await join(owner);
  await connect(owner, mine);
  fresh();
  assert.equal((await api(asha, 'GET', 'status')).body.connector.paired, false, 'pairing the owner\'s computer does not pair hers');
  await connect(asha, hers);
  fresh();
  assert.deepEqual((await api(owner, 'GET', 'status')).body.companies.map((c: any) => c.name), ['Sample Co']);
  assert.deepEqual((await api(asha, 'GET', 'status')).body.companies.map((c: any) => c.name), ['Asha Books']);

  await api(asha, 'POST', 'settings', { edition: 'full', provider: 'groq' });
  await api(asha, 'POST', 'assistant/key', { provider: 'groq', key: 'gsk_' + 'a'.repeat(40) });
  fresh();
  const o = (await api(owner, 'GET', 'status')).body, a = (await api(asha, 'GET', 'status')).body;
  assert.deepEqual([o.edition, o.assistant.provider, o.assistant.providers.find((p: any) => p.id === 'groq').saved], ['education', null, false]);
  assert.deepEqual([a.edition, a.assistant.provider, a.assistant.providers.find((p: any) => p.id === 'groq').saved], ['full', 'groq', true]);
  const herDir = path.join(dir, 'people', '2');
  assert.deepEqual(fs.readdirSync(herDir).sort(), ['connector-pairing', 'server-key-groq', 'settings.json']);
  assert.ok(!fs.existsSync(path.join(dir, 'server-key-groq')), 'the owner\'s key file is not touched');

  const entry = { companyGuid: 'bbbbbbbb-0000-0000-0000-000000000001', type: 'Receipt', date: '20260501', partyGuid: 'bbbbbbbb-0000-0000-0000-000000000001-4',
    accountGuid: 'bbbbbbbb-0000-0000-0000-000000000001-1', amount: '100', narration: 'n', neftReference: '', bills: [] };
  const { draft } = (await api(asha, 'POST', 'entries/prepare', entry)).body;
  const approved = (await api(asha, 'POST', `entries/${draft.id}/approve`, { fingerprint: draft.fingerprint })).body;
  assert.equal(approved.state, 'posted', JSON.stringify(approved));
  assert.equal(hers.co.saved.length, 1);
  assert.equal(mine.co.saved.length, 0);
  assert.equal((await api(owner, 'GET', `entries/${draft.id}`)).body.draft, null, 'drafts are each person\'s own');
  assert.equal((await api(asha, 'GET', 'activity')).body.length > 0, true);
  assert.deepEqual((await api(owner, 'GET', 'activity')).body, []);

  const wrong = await call('GET', '/connector/next', { headers: { authorization: `Bearer tcc_${'z'.repeat(43)}`, 'x-catalog': CATALOG_VERSION } });
  assert.equal(wrong.code, 401, 'a code nobody paired is refused');
});

test('what the bank import learns is each person\'s own; removing a person deletes all of theirs, and nothing of anyone else\'s', async () => {
  const owner = (await signIn('owner', OWNER_PW))!;
  const asha = await join(owner);
  const herConnector = await connect(asha, hers);
  const read = await api(asha, 'POST', 'bank/read', {
    companyGuid: 'bbbbbbbb-0000-0000-0000-000000000001', bankGuid: 'bbbbbbbb-0000-0000-0000-000000000001-2', first: 2,
    rows: [['01/12/2026', 'NEFT CR-SHARMA TRADERS', '', '100.00', '1100.00']], columns: { ...NO_COLUMNS, date: 0, narration: 1, withdrawal: 2, deposit: 3, balance: 4 },
    header: ['Txn Dt', 'Remarks', 'Money Out', 'Money In', 'Running Bal'],
  });
  assert.equal(read.code, 200, JSON.stringify(read.body));
  await api(asha, 'POST', 'bank/rules', { companyGuid: 'bbbbbbbb-0000-0000-0000-000000000001', contains: 'SHARMA', ledgerGuid: 'bbbbbbbb-0000-0000-0000-000000000001-3' });
  assert.equal((await api(asha, 'GET', 'bank/layouts')).body.mine.length, 1);
  assert.equal((await api(owner, 'GET', 'bank/layouts')).body.mine.length, 0);
  assert.deepEqual((await api(owner, 'GET', 'bank/rules?company=bbbbbbbb-0000-0000-0000-000000000001')).body, []);
  await connect(owner, mine);
  await api(owner, 'POST', 'bank/rules', { companyGuid: 'aaaaaaaa-0000-0000-0000-000000000001', contains: 'RENT', ledgerGuid: 'aaaaaaaa-0000-0000-0000-000000000001-1' });

  assert.equal((await api(owner, 'POST', 'people/remove', { id: 1, name: 'owner' })).code, 409);
  assert.match((await api(owner, 'POST', 'people/remove', { id: 2, name: 'ash' })).body.error, /Type their sign-in name/);
  const after = await api(owner, 'POST', 'people/remove', { id: 2, name: 'asha' });
  assert.deepEqual(after.body.people.map((p: any) => p.name), ['owner']);
  assert.equal((await api(asha, 'GET', 'status')).code, 401, 'signed out everywhere');
  assert.equal(await signIn('asha', ASHA_PW), null);
  assert.ok(!fs.existsSync(path.join(dir, 'people', '2')), 'her key, pairing and settings are gone');
  await assert.rejects(herConnector.run(), /not paired/, 'her connector is refused');
  assert.equal((await api(owner, 'POST', 'people/remove', { id: 2, name: 'asha' })).code, 409);

  app.close();
  const k = new Knowledge(path.join(dir, 'tally-craft.db'));
  assert.deepEqual(k.people().map((p) => p.name), ['owner']);
  assert.deepEqual([k.layouts(2), k.rules('bbbbbbbb-0000-0000-0000-000000000001', 2)], [[], []]);
  assert.deepEqual(k.rules('aaaaaaaa-0000-0000-0000-000000000001').map((r) => r.contains), ['RENT'], 'the owner\'s are kept');
  k.close();
  app = createApp({ tallyPort: mine.port, appPort: 0, mode: 'server', publicHost: HOST }, {
    webDir: path.join(dir, 'web'), logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, signInFile: path.join(dir, 'sign-in'),
  }); // so afterEach has an app to close
});

test('a person changing their password signs out their other devices only; the owner\'s stays in the sign-in file', async () => {
  const owner = (await signIn('owner', OWNER_PW))!;
  const asha = await join(owner);
  const phone = (await signIn('asha', ASHA_PW))!;
  const r = await call('POST', '/api/password', { headers: { cookie: asha.cookie, 'x-app-token': asha.token }, body: JSON.stringify({ current: ASHA_PW, password: 'a brand new password', again: 'a brand new password' }) });
  assert.equal(r.code, 200);
  assert.equal((await api(phone, 'GET', 'status')).code, 401);
  assert.equal((await api(owner, 'GET', 'status')).code, 200, 'the owner stays signed in');
  assert.ok(await signIn('asha', 'a brand new password'));
  assert.equal(await signIn('asha', ASHA_PW), null);
  assert.ok(await signIn('owner', OWNER_PW), 'the owner\'s password is unchanged');
});
