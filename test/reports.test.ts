// Tally's own reports, read through the app (R27). The pretend Tally answers with replies saved from the real one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import * as catalog from '../server/tally/catalog.ts';
import { FakeTally } from './fake-tally.ts';

let tally: FakeTally, app: ReturnType<typeof createApp>, base: string, dir: string;
const G = 'aaaaaaaa-0000-0000-0000-000000000001';
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-web-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<meta content="%APP_TOKEN%">');
  tally = new FakeTally();
  app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250 });
  base = `http://127.0.0.1:${await app.listen()}`;
});
afterEach(() => { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
const get = async (q: string) => {
  const r = await fetch(`${base}/api/companies/${G}/report?from=20260401&to=20270331&${q}`, { headers: { 'x-app-token': app.token } });
  return { code: r.status, body: await r.json() as any };
};
const flat = (lines: any[]): [string, number][] => lines.map((l) => [l.name, l.paise]);

test('R27 the balance sheet comes from Tally, both sides, in paise', async () => {
  const { code, body } = await get('name=balance');
  assert.equal(code, 200);
  assert.deepEqual(flat(body.liabilities), [['Capital Account', 50000000], ['Loans (Liability)', 0], ['Current Liabilities', 7000000], ['Profit & Loss A/c', 2500000]]);
  assert.deepEqual(flat(body.assets), [['Current Assets', -59500000]]);
  assert.deepEqual(body.liabilities[0].open, { group: 'Capital Account' });
  assert.deepEqual(body.liabilities[3].open, { report: 'profit' }, 'the profit line leads to the profit and loss account');
  assert.deepEqual(tally.reportsAsked.at(-1), { id: 'Balance Sheet', variables: { svExportFormat: 'jsonex', svCurrentCompany: 'Sample Co', svFromDate: '20260401', svToDate: '20270331' } });
});

test('R27 profit and loss adds up to the profit, with purchases under the cost of sales', async () => {
  const { body } = await get('name=profit');
  assert.deepEqual(flat(body.lines), [['Sales Accounts', 12000000], ['Cost of Sales', -7000000], ['Indirect Expenses', -2500000]]);
  assert.deepEqual(flat(body.lines[1].lines), [['Purchase Accounts', -7000000]]);
  assert.equal(body.profit, 2500000);
});

test('R27 the trial balance and a group summary give one signed balance per line', async () => {
  const trial = (await get('name=trial')).body;
  assert.equal(trial.lines.reduce((t: number, l: any) => t + l.paise, 0), 0, 'debits and credits agree');
  const group = (await get('name=group&group=Current%20Assets')).body;
  assert.deepEqual(flat(group.lines), [['Sundry Debtors', -7000000], ['Cash-in-Hand', -1000000], ['Bank Accounts', -51500000]]);
  assert.deepEqual(group.lines[1].open, { group: 'Cash-in-Hand' });
  assert.equal(tally.reportsAsked.at(-1)!.variables.GroupName, 'Current Assets');
});

test('R27 ratios keep Tally\'s own wording', async () => {
  const { body } = await get('name=ratios');
  assert.deepEqual(body.ratios[0], { name: 'Current Ratio', value: '8.50 : 1' });
  assert.ok(body.figures.some((f: any) => f.name === 'Nett Profit' && f.value === '25,000.00 Cr'));
});

test('R27 a group that is not in the company is refused before Tally is asked, because Tally would answer with an empty report', async () => {
  const r = await get('name=group&group=No%20Such%20Group');
  assert.equal(r.code, 409);
  assert.match(r.body.error, /no group called No Such Group/);
  assert.equal(tally.reportsAsked.length, 0);
  assert.equal((await get('name=group')).code, 409);
  assert.equal((await get('name=nonsense')).code, 409);
  const late = await fetch(`${base}/api/companies/${G}/report?name=balance&from=20270331&to=20260401`, { headers: { 'x-app-token': app.token } });
  assert.equal(late.status, 409);
});

test('R27 only known reports can be asked for, and only group reports take a group', () => {
  assert.throws(() => catalog.report('Sample Co', 'Funds Flow' as any, '20260401', '20270331'));
  assert.throws(() => catalog.report('Sample Co', 'Balance Sheet', '20260401', '20270331', 'Current Assets'));
  assert.throws(() => catalog.report('Sample Co', 'Group Summary', '20260401', '20270331'));
});

test('Refresh reads again from Tally, while ordinary reads come from memory until Tally reports a change', async () => {
  await get('name=trial');
  await get('name=trial');
  assert.equal(tally.reportsAsked.length, 1, 'the second read is kept from the first');
  assert.equal((await get('name=trial&fresh=1')).code, 200);
  assert.equal(tally.reportsAsked.length, 2, 'Refresh asks Tally again');
  const before = tally.posts.length;
  await fetch(`${base}/api/companies/${G}/ledgers?fresh=1`, { headers: { 'x-app-token': app.token } });
  assert.ok(tally.posts.length > before, 'ledgers are read again too');
});
