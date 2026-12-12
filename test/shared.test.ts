// Knowledge shared on a site once 3 people agree: payee words with the kind of ledger, and statement layouts. Worked out from each
// person's own knowledge, so nothing shared is stored; the owner can take any of it out of use.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Connector } from '../connector/connector.ts';
import { readKey } from '../connector/pairing-key.ts';
import { createApp } from '../server/app.ts';
import { NO_COLUMNS } from '../server/bank/lines.ts';
import { Knowledge, type NewDecision } from '../server/knowledge/db.ts';
import type { Decision } from '../server/knowledge/learn.ts';
import { kindOf, payeeKey, sharedLayouts, sharedPayees } from '../server/knowledge/shared.ts';
import { hashPassword, savePassword } from '../server/signin.ts';
import { FakeTally } from './fake-tally.ts';

let id = 0;
const made = (over: Partial<Decision>): Decision => ({
  id: ++id, at: 0, source: 'posted', undoes: null, key: 'SWIGGY', direction: 'out', type: 'Payment', ledgerGuid: 'g', ledgerName: 'Food',
  suggestedGuid: '', suggestedHow: '', paise: 50000, day: 1, entryDate: '20261201', sureEnough: false, kind: 'expense', ...over,
});
const book = (user: number, company: string, ...decisions: Decision[]) => ({ user, company, decisions });

test('the kind of a ledger comes from Tally\'s own group, and its name for bank charges, salary and interest', () => {
  assert.equal(kindOf({ builtIn: 'Indirect Expenses', name: 'Food & Travel' }), 'expense');
  assert.equal(kindOf({ builtIn: 'Indirect Expenses', name: 'Bank Charges' }), 'bank-charges');
  assert.equal(kindOf({ builtIn: 'Direct Expenses', name: 'Salary & Wages' }), 'salary');
  assert.equal(kindOf({ builtIn: 'Indirect Incomes', name: 'Interest Received' }), 'interest');
  assert.equal(kindOf({ builtIn: 'Sundry Creditors', name: 'Swiggy' }), 'party');
  assert.equal(kindOf({ builtIn: 'Cash-in-Hand', name: 'Petty Cash' }), 'cash');
  assert.equal(kindOf({ builtIn: 'Capital Account', name: 'Partner A' }), '', 'not shared');
});

test('payee words are shared once 3 people in 3 companies chose the same kind, and 3 in 4 of those who used them agree', () => {
  const three = [book(1, 'c1', made({})), book(2, 'c2', made({})), book(3, 'c3', made({}))];
  assert.deepEqual(sharedPayees(three), [{ key: 'SWIGGY', direction: 'out', kind: 'expense', people: 3, companies: 3 }]);
  assert.deepEqual(sharedPayees(three.slice(0, 2)), [], 'two people are not enough');
  assert.deepEqual(sharedPayees([book(1, 'c1', made({})), book(2, 'c1', made({})), book(3, 'c2', made({}))]), [], 'nor two companies');
  assert.deepEqual(sharedPayees([...three, book(4, 'c4', made({ kind: 'party' }))]).map((p) => p.people), [3], '3 of 4 agree');
  assert.deepEqual(sharedPayees([...three, book(4, 'c4', made({ kind: 'party' })), book(5, 'c5', made({ kind: 'party' }))]), [], '3 of 5 is not enough');
  assert.deepEqual(sharedPayees([...three.slice(0, 2), book(3, 'c3', made({ direction: 'in', type: 'Receipt' }))]), [], 'money in and out are apart');
  const undone = made({});
  assert.deepEqual(sharedPayees([...three.slice(0, 2), book(3, 'c3', undone, made({ source: 'undo', undoes: undone.id, kind: '' }))]), [], 'an undone decision does not count');
  assert.deepEqual(sharedPayees([...three.slice(0, 2), book(3, 'c3', made({ kind: '' }))]), [], 'a decision from before kinds were kept does not count');
  assert.deepEqual(sharedPayees(three, new Set([payeeKey({ key: 'SWIGGY', direction: 'out', kind: 'expense' })])), [], 'removed by the owner');
  assert.equal(sharedPayees([book(1, 'c1', made({ source: 'history' })), book(2, 'c2', made({ source: 'history' })), book(3, 'c3', made({}))]).length, 1, 'past entries read from Tally count');
});

test('a layout is shared once 3 people read statements cleanly with the same headings and columns', () => {
  const cols = JSON.stringify({ ...NO_COLUMNS, date: 0, narration: 1, amount: 2 });
  const row = (user: number, bank = 'HDFC', columns = cols) => ({ user, fingerprint: 'a|b|c', bank, columns });
  assert.deepEqual(sharedLayouts([row(1), row(2)]), []);
  const [l] = sharedLayouts([row(1), row(2, 'SBI'), row(3)]);
  assert.deepEqual([l.fingerprint, l.bank, l.people, l.columns.amount], ['a|b|c', 'HDFC', 3, 2], 'the bank most of them chose');
  assert.deepEqual(sharedLayouts([row(1), row(2), row(3, 'HDFC', JSON.stringify({ ...NO_COLUMNS, date: 0, narration: 2, amount: 1 }))]), [], 'other columns are another layout');
});

const HOST = 'tally-craft.example.test';
const PW = 'correct horse battery';
let dir: string, tally: FakeTally, app: ReturnType<typeof createApp>, port: number;
const connectors: Connector[] = [];
const G = 'aaaaaaaa-0000-0000-0000-000000000001';
const HEAD = ['Txn Dt', 'Remarks', 'Money Out', 'Money In', 'Running Bal'];
const COLS = { ...NO_COLUMNS, date: 0, narration: 1, withdrawal: 2, deposit: 3, balance: 4 };

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-shared-'));
  fs.mkdirSync(path.join(dir, 'web'));
  fs.writeFileSync(path.join(dir, 'web', 'index.html'), '<meta name="app-token" content="%APP_TOKEN%">');
  savePassword(path.join(dir, 'sign-in'), await hashPassword(PW));
  // Three other people taught the app in their own companies before.
  const k = new Knowledge(path.join(dir, 'tally-craft.db'));
  const d = (key: string, kind: string, draftId: string): NewDecision => ({ source: 'posted', draftId, bankGuid: 'b', key, direction: 'out', type: 'Payment', ledgerGuid: 'x',
    ledgerName: 'Theirs', suggestedGuid: '', suggestedHow: '', paise: 1000, day: 1, entryDate: '20261201', sureEnough: false, kind });
  for (const n of [1, 2, 3]) {
    const user = k.addUser(`person${n}`);
    k.record(`their-company-${n}`, [d('SWIGGY ORDER', 'expense', `s${n}`), d('COIN DEPOT', 'cash', `c${n}`)], user);
    k.useLayout({ fingerprint: 'txn dt|remarks|money out|money in|running bal', bank: 'YES', columns: COLS, source: 'person' }, user);
  }
  k.close();
  tally = new FakeTally();
  app = createApp({ tallyPort: await tally.start(), appPort: 0, mode: 'server', publicHost: HOST }, {
    webDir: path.join(dir, 'web'), logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, signInFile: path.join(dir, 'sign-in'), tallyTimeoutMs: 250,
  });
  port = await app.listen();
});
afterEach(async () => {
  for (const c of connectors.splice(0)) await c.stop();
  app.close(); tally.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});
function call(method: string, url: string, o: { headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ code: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { host: HOST, ...o.headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ code: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}
async function owner() {
  const r = await call('POST', '/auth/sign-in', { headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `https://${HOST}` }, body: new URLSearchParams({ name: 'owner', password: PW }).toString() });
  const cookie = String(r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  const token = /content="([0-9a-f]{64})"/.exec((await call('GET', '/', { headers: { cookie } })).body)?.[1] ?? '';
  const api = async (method: string, url: string, body?: unknown) => {
    const x = await call(method, `/api/${url}`, { headers: { cookie, 'x-app-token': token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: x.code, body: JSON.parse(x.body) };
  };
  const { key } = (await api('POST', 'connector/pair', {})).body;
  const c = new Connector({ site: `http://127.0.0.1:${port}`, code: readKey(key)!.code, tallyPort: tally.port, tallyTimeoutMs: 250 });
  connectors.push(c);
  void c.run().catch(() => {});
  for (let i = 0; i < 300 && !(await api('GET', 'status')).body.connector?.online; i++) await new Promise((r) => setTimeout(r, 10));
  return api;
}
const statement = (api: Awaited<ReturnType<typeof owner>>) => api('POST', 'bank/read', {
  companyGuid: G, bankGuid: `${G}-2`, first: 2, columns: COLS,
  rows: [['01/12/2026', 'UPI-SWIGGY ORDER-swiggy@icici-ICIC0000001', '450.00', '', '9550.00'], ['01/12/2026', 'COIN DEPOT 21', '1000.00', '', '8550.00']],
});

test('in a company where nothing else placed a line, shared payee words suggest the kind, never ticked; the owner can remove them', async () => {
  const api = await owner();
  const shared = (await api('GET', 'bank/shared')).body;
  assert.deepEqual(shared.payees.map((p: any) => [p.key, p.kind, p.people, p.companies]), [['COIN DEPOT', 'cash', 3, 3], ['SWIGGY ORDER', 'expense', 3, 3]]);
  assert.equal(shared.owner, true);
  assert.ok(!JSON.stringify(shared).includes('Theirs') && !JSON.stringify(shared).includes('person1') && !JSON.stringify(shared).includes('their-company'),
    'no ledger names, people or companies');

  let lines = (await statement(api)).body.lines;
  assert.deepEqual(lines.map((l: any) => [l.how, l.type, l.tick, l.sure]), [['shared', 'Payment', false, null], ['shared', 'Contra', false, null]]);
  assert.match(lines[0].note, /^3 people on this site posted "SWIGGY ORDER" to an expense\. No ledger fits/);
  assert.equal(lines[1].counterGuid, `${G}-1`, 'placed on the one cash ledger here');

  const removed = (await api('POST', 'bank/shared-remove', { what: 'payee', key: shared.payees[1].id })).body;
  assert.deepEqual(removed.payees.map((p: any) => p.key), ['COIN DEPOT']);
  assert.equal(removed.removed.length, 1);
  lines = (await statement(api)).body.lines;
  assert.deepEqual(lines.map((l: any) => l.how), ['none', 'shared']);
  assert.deepEqual((await api('POST', 'bank/shared-restore', { what: 'payee', key: shared.payees[1].id })).body.payees.length, 2);
  assert.equal((await api('POST', 'bank/shared-remove', { what: 'nothing', key: 'x' })).code, 409);
});

test('a shared layout is offered for a file with its headings; once read cleanly it becomes the person\'s own', async () => {
  const api = await owner();
  let layouts = (await api('GET', 'bank/layouts')).body;
  assert.deepEqual([layouts.mine.length, layouts.shared.length, layouts.shared[0].bank, layouts.shared[0].people], [0, 1, 'YES', 3]);
  await api('POST', 'bank/read', { companyGuid: G, bankGuid: `${G}-2`, first: 2, columns: COLS, header: HEAD, bank: 'YES', rows: [['01/12/2026', 'X Y Z', '1.00', '', '9.00']] });
  layouts = (await api('GET', 'bank/layouts')).body;
  assert.deepEqual([layouts.mine.length, layouts.mine[0].source, layouts.shared.length], [1, 'person', 0], 'not offered twice');
  assert.equal((await api('GET', 'bank/shared')).body.layouts[0].people, 4, 'and it now counts 4 people');
  const id = (await api('GET', 'bank/shared')).body.layouts[0].id;
  assert.deepEqual((await api('POST', 'bank/shared-remove', { what: 'layout', key: id })).body.layouts, []);
  assert.equal((await api('GET', 'bank/layouts')).body.mine.length, 1, 'the owner\'s own layout is kept');
});

test('someone invited sees shared knowledge only on their own imports, and cannot change it', async () => {
  const api = await owner();
  const { link } = (await api('POST', 'people/invite', {})).body;
  const code = new URL(link).searchParams.get('code')!;
  const form = { 'content-type': 'application/x-www-form-urlencoded', origin: `https://${HOST}` };
  const joined = await call('POST', '/auth/join', { headers: form, body: new URLSearchParams({ code, name: 'asha', password: 'asha practice pw 1', again: 'asha practice pw 1' }).toString() });
  const cookie = String(joined.headers['set-cookie']?.[0] ?? '').split(';')[0];
  const token = /content="([0-9a-f]{64})"/.exec((await call('GET', '/', { headers: { cookie } })).body)?.[1] ?? '';
  const asha = async (method: string, url: string, body?: unknown) => {
    const x = await call(method, `/api/${url}`, { headers: { cookie, 'x-app-token': token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: x.code, body: JSON.parse(x.body) };
  };
  assert.deepEqual((await asha('GET', 'bank/shared')).body, { payees: [], layouts: [], owner: false, removed: [] });
  assert.equal((await asha('GET', 'bank/layouts')).body.shared.length, 1, 'a shared layout is still offered for her files');
  assert.equal((await asha('POST', 'bank/shared-remove', { what: 'payee', key: 'SWIGGY ORDER|out|expense' })).code, 409);
});

test('on the laptop nothing is shared, and nobody can change what is shared', async () => {
  app.close();
  app = createApp({ tallyPort: tally.port, appPort: 0 }, { webDir: path.join(dir, 'web'), logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir });
  port = await app.listen();
  const page = await call('GET', '/', { headers: { host: `127.0.0.1:${port}` } });
  const token = /content="([0-9a-f]{64})"/.exec(page.body)![1];
  const local = async (method: string, url: string, body?: unknown) => {
    const x = await call(method, `/api/${url}`, { headers: { host: `127.0.0.1:${port}`, 'x-app-token': token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: x.code, body: JSON.parse(x.body) };
  };
  assert.deepEqual((await local('GET', 'bank/shared')).body, { payees: [], layouts: [], owner: false, removed: [] });
  assert.equal((await local('POST', 'bank/shared-remove', { what: 'payee', key: 'SWIGGY ORDER|out|expense' })).code, 409);
});
