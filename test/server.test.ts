// Server mode: the public address, the sign-in, and AI keys kept in files on the server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { ServerKeyFile } from '../server/assistant/key.ts';
import type { Reader } from '../server/assistant/reader.ts';
import { loadConfig, secretsFrom } from '../server/config.ts';
import { hashPassword, savePassword } from '../server/signin.ts';
import { FakeTally } from './fake-tally.ts';

const HOST = 'tally-craft.example.test';
const PASSWORD = 'correct horse battery';
let tally: FakeTally, dir: string, port: number, app: ReturnType<typeof createApp> | null, clock: number;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-web-'));
  fs.mkdirSync(path.join(dir, 'web'));
  fs.writeFileSync(path.join(dir, 'web', 'index.html'), '<meta name="app-token" content="%APP_TOKEN%">');
  tally = new FakeTally();
  clock = Date.now();
  app = null;
});
afterEach(() => { app?.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const keyCheckOnly = { check: async () => {} } as unknown as Reader;

async function start(mode: 'local' | 'server', password = true, secrets?: ReturnType<typeof secretsFrom>) {
  if (password) savePassword(path.join(dir, 'sign-in'), await hashPassword(PASSWORD));
  app = createApp({ tallyPort: await tally.start(), appPort: 0, mode, publicHost: HOST }, {
    webDir: path.join(dir, 'web'), logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir,
    signInFile: path.join(dir, 'sign-in'), tallyTimeoutMs: 250, now: () => clock, secrets,
    readers: { claude: keyCheckOnly, groq: keyCheckOnly }, // no AI provider is called in these tests
  });
  port = await app.listen();
}

type Reply = { code: number; headers: http.IncomingHttpHeaders; body: string };
function call(method: string, url: string, o: { host?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Reply>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { host: o.host ?? HOST, ...o.headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ code: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}
const signIn = (password: string, headers: Record<string, string> = {}, name = 'owner') => call('POST', '/auth/sign-in', {
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `https://${HOST}`, ...headers }, body: new URLSearchParams({ name, password }).toString(),
});
const cookieOf = (r: Reply) => String(r.headers['set-cookie']?.[0] ?? '').split(';')[0];
const tokenOf = (r: Reply) => /content="([0-9a-f]{64})"/.exec(r.body)?.[1] ?? '';
async function signedIn() {
  const cookie = cookieOf(await signIn(PASSWORD));
  const page = await call('GET', '/', { headers: { cookie } });
  return { cookie, token: tokenOf(page) };
}

test('without config the app is as before: no sign-in, and only its own address', async () => {
  await start('local', false);
  const page = await call('GET', '/', { host: `127.0.0.1:${port}` });
  const token = tokenOf(page);
  assert.ok(token);
  assert.equal((await call('GET', '/api/settings', { host: `127.0.0.1:${port}`, headers: { 'x-app-token': token } })).code !== 401, true);
  assert.equal((await call('GET', '/', { host: HOST })).code, 403);
  assert.equal((await call('POST', '/auth/sign-in', { host: `127.0.0.1:${port}` })).code, 405, 'there is no sign-in to use');
});

test('settings are checked when the app starts', async () => {
  assert.throws(() => loadConfig(writeConfig({ mode: 'server' }), { tallyPort: 9000, appPort: 4820 }), /publicHost/);
  assert.equal(loadConfig(writeConfig({ mode: 'server', publicHost: HOST }), { tallyPort: 9000, appPort: 4820 }).publicHost, HOST);
});

test('without a password the app starts in first-time setup: only the setup page works, once, with the code from the log', async () => {
  await start('server', false);
  const code = app!.setupCode!;
  assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const page = await call('GET', '/');
  assert.match(page.body, /Choose the owner's password for this site/);
  assert.equal((await call('GET', '/api/status')).code, 401);
  assert.equal((await signIn('anything at all here')).code, 409);
  const setUp = (form: Record<string, string>, headers: Record<string, string> = {}) => call('POST', '/auth/setup', {
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `https://${HOST}`, ...headers }, body: new URLSearchParams(form).toString(),
  });
  assert.equal((await setUp({ code, password: PASSWORD, again: PASSWORD }, { origin: 'https://evil.example' })).code, 403);
  const wrong = await setUp({ code: 'AAAA-BBBB-CCCC', password: PASSWORD, again: PASSWORD });
  assert.deepEqual([wrong.code, /setup code is not right/.test(wrong.body)], [400, true]);
  assert.match((await setUp({ code, password: 'short', again: 'short' })).body, /at least 12/);
  assert.match((await setUp({ code, password: PASSWORD, again: PASSWORD + 'x' })).body, /not the same/);
  const done = await setUp({ code: code.toLowerCase(), password: PASSWORD, again: PASSWORD });
  assert.equal(done.code, 303);
  assert.match(String(done.headers['set-cookie']), /HttpOnly; Secure; SameSite=Strict/);
  assert.match(fs.readFileSync(path.join(dir, 'sign-in'), 'utf8'), /^scrypt:/);
  assert.equal((await setUp({ code, password: 'another password 1', again: 'another password 1' })).code, 409, 'the code works once');
  assert.equal((await signIn(PASSWORD)).code, 303);
});

test('the password can be changed in Settings; other devices are signed out, and it wins over the hidden setting', async () => {
  await start('server', false, { passwordHash: await hashPassword(PASSWORD), keys: {} });
  const phone = await signedIn();
  const laptop = await signedIn();
  const change = (s: typeof phone, body: object) => call('POST', '/api/password', { headers: { cookie: s.cookie, 'x-app-token': s.token }, body: JSON.stringify(body) });
  const bad = await change(laptop, { current: 'not it at all', password: 'a new password 22', again: 'a new password 22' });
  assert.deepEqual([bad.code, JSON.parse(bad.body).error], [409, 'Your current password is not right.']);
  const ok = await change(laptop, { current: PASSWORD, password: 'a new password 22', again: 'a new password 22' });
  assert.equal(ok.code, 200);
  const cookie = cookieOf(ok);
  assert.equal((await call('GET', '/api/settings', { headers: { cookie, 'x-app-token': laptop.token } })).code !== 401, true, 'this device stays in');
  assert.equal((await call('GET', '/api/settings', { headers: { cookie: phone.cookie, 'x-app-token': phone.token } })).code, 401, 'the phone has to sign in again');
  assert.equal((await signIn(PASSWORD)).code, 401);
  assert.equal((await signIn('a new password 22')).code, 303);
});

function writeConfig(c: object) {
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(c));
  return dir;
}

test('before signing in, only the sign-in page is shown, and it holds no page token', async () => {
  await start('server');
  const page = await call('GET', '/');
  assert.equal(page.code, 200);
  assert.match(page.body, /Sign in to reach your Tally/);
  assert.equal(tokenOf(page), '');
  assert.match(String(page.headers['content-security-policy']), /form-action 'self'/);
  assert.equal((await call('GET', '/assets/app.js')).body.includes('Sign in'), true, 'files are not served either');
  const api = await call('GET', '/api/status');
  assert.deepEqual([api.code, JSON.parse(api.body).signIn], [401, true]);
  assert.equal((await call('GET', '/', { host: 'other.example' })).code, 403);
});

test('the right password gives a strict, secure session cookie; the app then works as before', async () => {
  await start('server');
  const wrong = await signIn('not the password');
  assert.deepEqual([wrong.code, wrong.headers['set-cookie']], [401, undefined]);
  assert.match(wrong.body, /not right/);
  const right = await signIn(PASSWORD);
  assert.equal(right.code, 303);
  assert.equal(right.headers.location, '/');
  assert.match(String(right.headers['set-cookie']), /HttpOnly; Secure; SameSite=Strict/);
  const { cookie, token } = await signedIn();
  assert.ok(token);
  const status = await call('GET', '/api/status', { headers: { cookie, 'x-app-token': token } });
  assert.equal(status.code, 200, status.body);
  assert.equal(JSON.parse(status.body).assistant.keysOnServer, true);
  assert.equal((await call('GET', '/api/status', { headers: { cookie } })).code, 401, 'the page token is still needed');
  assert.equal((await call('GET', '/api/status', { headers: { cookie: 'tc_session=' + 'a'.repeat(64), 'x-app-token': token } })).code, 401, 'a made-up session is refused');
});

test('a sign-in form posted from another site is refused', async () => {
  await start('server');
  const tries: Record<string, string>[] = [{ origin: 'https://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }];
  for (const headers of tries) {
    const r = await signIn(PASSWORD, headers);
    assert.deepEqual([r.code, r.headers['set-cookie']], [403, undefined], JSON.stringify(headers));
  }
  assert.equal((await signIn(PASSWORD, { 'sec-fetch-site': 'same-origin' })).code, 303);
});

test('after 8 wrong passwords for a name it waits 15 minutes, even with the right one; after 40 in all, everyone waits', async () => {
  await start('server');
  for (let i = 0; i < 8; i++) await signIn(`wrong ${i}`);
  const locked = await signIn(PASSWORD);
  assert.deepEqual([locked.code, locked.headers['set-cookie']], [429, undefined]);
  assert.match(locked.body, /Try again in 15 minutes/);
  assert.equal((await signIn(PASSWORD, {}, 'OWNER ')).code, 429, 'names are matched in small letters, without spaces');
  assert.equal((await signIn('anything', {}, 'someone')).code, 401, 'another name is not held up');
  clock += 15 * 60_000 + 1000;
  assert.equal((await signIn(PASSWORD)).code, 303);
  for (let i = 0; i < 40; i++) await signIn(`wrong ${i}`, {}, `name${i}`);
  assert.equal((await signIn(PASSWORD)).code, 429);
});

test('a session ends after 7 days, or on signing out', async () => {
  await start('server');
  const a = await signedIn();
  const ok = (s: typeof a) => call('GET', '/api/settings', { headers: { cookie: s.cookie, 'x-app-token': s.token } }).then((r) => r.code !== 401);
  assert.equal(await ok(a), true);
  const out = await call('POST', '/auth/sign-out', { headers: { cookie: a.cookie, 'x-app-token': a.token } });
  assert.match(String(out.headers['set-cookie']), /Max-Age=0/);
  assert.equal(await ok(a), false);
  const b = await signedIn();
  clock += 7 * 864e5 + 1000;
  assert.equal(await ok(b), false);
});

test('on the server the AI key is saved from Settings into a file only the app can read', async () => {
  await start('server');
  const { cookie, token } = await signedIn();
  const file = new ServerKeyFile(path.join(dir, 'server-key-groq'), 'gsk_from_hidden_setting');
  assert.equal(await file.get(), 'gsk_from_hidden_setting', 'the hidden setting is used while none is saved');
  await file.set('gsk_saved');
  assert.equal(await file.get(), 'gsk_saved');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file.file).mode & 0o777, 0o600);
    fs.chmodSync(file.file, 0o644);
    await assert.rejects(file.get(), /chmod 600/);
  }
  file.clear();
  assert.equal(await file.get(), 'gsk_from_hidden_setting');
  assert.throws(() => file.clear(), /server's settings \(the server settings\), so it cannot be removed here/);
  const removed = await call('POST', '/api/assistant/key', { headers: { cookie, 'x-app-token': token }, body: JSON.stringify({ provider: 'groq', key: null }) });
  assert.equal(removed.code, 200, removed.body);
});

test('a key from the server settings can be replaced in Settings, but not removed there', async () => {
  await start('server', true, { passwordHash: undefined, keys: { groq: 'gsk_placeholder_from_the_server' } });
  const { cookie, token } = await signedIn();
  const headers = { cookie, 'x-app-token': token };
  const groq = async () => JSON.parse((await call('GET', '/api/status', { headers })).body).assistant.providers.find((p: any) => p.id === 'groq');
  assert.deepEqual([(await groq()).saved, (await groq()).fromSetting], [true, 'TALLY_CRAFT_GROQ_KEY']);
  const remove = () => call('POST', '/api/assistant/key', { headers, body: JSON.stringify({ provider: 'groq', key: null }) });
  const refused = await remove();
  assert.equal(refused.code, 409);
  assert.match(JSON.parse(refused.body).error, /TALLY_CRAFT_GROQ_KEY.*Save a new key here to replace it/);
  const saved = await call('POST', '/api/assistant/key', { headers, body: JSON.stringify({ provider: 'groq', key: 'gsk_' + 'n'.repeat(40) }) });
  assert.equal(saved.code, 200, saved.body);
  assert.deepEqual([(await groq()).saved, (await groq()).fromSetting], [true, undefined], 'the key saved here is the one in use');
  assert.equal(await new ServerKeyFile(path.join(dir, 'server-key-groq'), 'gsk_placeholder_from_the_server').get(), 'gsk_' + 'n'.repeat(40));
  assert.equal((await remove()).code, 200, 'the key saved here can be removed');
  assert.equal((await groq()).fromSetting, 'TALLY_CRAFT_GROQ_KEY', 'then the server setting is used again');
});

test('in a container, settings and secrets come from environment variables', async () => {
  const env = {
    TALLY_CRAFT_MODE: 'server', TALLY_CRAFT_PUBLIC_HOST: HOST, TALLY_CRAFT_LISTEN_HOST: '0.0.0.0', TALLY_CRAFT_PORT: '4820', TALLY_CRAFT_DATA: '/data',
    TALLY_CRAFT_PASSWORD_HASH: await hashPassword(PASSWORD), TALLY_CRAFT_GROQ_KEY: ' gsk_from_env ',
  };
  const config = loadConfig(dir, { tallyPort: 9000, appPort: 4824 }, env);
  assert.deepEqual([config.mode, config.publicHost, config.listenHost, config.appPort, config.dataDir], ['server', HOST, '0.0.0.0', 4820, path.resolve('/data')]);
  assert.equal(loadConfig(dir, { tallyPort: 9000, appPort: 4820 }, {}).dataDir, path.join(dir, 'data'), 'the data folder by default');
  assert.throws(() => loadConfig(dir, { tallyPort: 9000, appPort: 4820 }, { TALLY_CRAFT_MODE: 'cloud' }), /local" or "server/);
  const secrets = secretsFrom(env);
  assert.equal(secrets.keys.groq, 'gsk_from_env');
  await start('server', false, secrets); // no sign-in file: the hidden setting is enough
  assert.equal(fs.existsSync(path.join(dir, 'sign-in')), false);
  const { cookie, token } = await signedIn();
  const status = await call('GET', '/api/status', { headers: { cookie, 'x-app-token': token } });
  assert.equal(JSON.parse(status.body).assistant.providers.find((p: any) => p.id === 'groq').saved, true);
  assert.equal(await new ServerKeyFile(path.join(dir, 'server-key-groq'), secrets.keys.groq).get(), 'gsk_from_env');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /key|sign-in/.test(f)), [], 'no secret was written to disk');
});

test('a broken password hash in the hidden setting stops the app from starting', async () => {
  await assert.rejects(start('server', false, { passwordHash: 'not-a-hash', keys: {} }), /TALLY_CRAFT_PASSWORD_HASH/);
});
