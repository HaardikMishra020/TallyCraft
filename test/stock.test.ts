// Inventory masters and stock reports (R15, R17, R18, R28). The pretend Tally starts from replies saved from the real one.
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-craft-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<meta content="%APP_TOKEN%">');
  tally = new FakeTally();
  tally.inventory();
  app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250 });
  base = `http://127.0.0.1:${await app.listen()}`;
});
afterEach(() => { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

async function call(method: string, url: string, body?: unknown) {
  const r = await fetch(base + url, { method, headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}
const inventory = async () => (await call('GET', `/api/companies/${G}/inventory`)).body;
const blank = { name: '', underGuid: '', formalName: '', decimals: '', categoryGuid: '', unitGuid: '', godownGuid: '', quantity: '', rate: '' };
const prepare = async (over: Record<string, string>) => (await call('POST', '/api/entries/prepare', { companyGuid: G, ...blank, ...over })).body;
const approve = async (d: any) => (await call('POST', `/api/entries/${d.id}/approve`, { fingerprint: d.fingerprint })).body;
const errors = (r: any) => Object.fromEntries(r.issues.filter((i: any) => i.level === 'error').map((i: any) => [i.field, i.message]));

test('R28 the inventory is read whole: groups, categories, godowns, units and items with their stock', async () => {
  const inv = await inventory();
  assert.deepEqual(inv.groups.map((g: any) => [g.name, g.under]), [['zz stock-grp', '']]);
  assert.deepEqual(inv.categories.map((g: any) => g.name), ['ZZ Cat']);
  assert.deepEqual(inv.godowns.map((g: any) => g.name), ['Main Location', 'ZZ Godown']);
  assert.deepEqual(inv.units.map((u: any) => [u.name, u.formalName, u.decimals, u.simple]), [['zkg', 'ZZ kilograms', 3, true], ['zpc', 'ZZ pieces', 0, true]]);
  const b = inv.items.find((i: any) => i.name === 'ZZ Item B');
  assert.deepEqual([b.under, b.category, b.unit, b.closing], ['zz stock-grp', 'ZZ Cat', 'zkg', { quantity: '12.500 zkg', paise: -100000 }]);
  assert.equal(inv.items.find((i: any) => i.name === 'ZZ Item C').category, '', 'Not Applicable means none');
});

test('R28 a stock item with opening stock in a godown is sent as tried, and read back', async () => {
  const inv = await inventory();
  const unit = inv.units.find((u: any) => u.name === 'zkg');
  const r = await prepare({ type: 'StockItem', name: 'Cotton Yarn', underGuid: inv.groups[0].guid, categoryGuid: inv.categories[0].guid, unitGuid: unit.guid,
    godownGuid: inv.godowns[1].guid, quantity: '2.5', rate: '80' });
  assert.ok(r.draft, JSON.stringify(r.issues));
  assert.deepEqual(r.draft.message.opening, { godown: 'ZZ Godown', quantity: '2.5', rate: 8000, paise: 20000 });
  const done = await approve(r.draft);
  assert.equal(done.state, 'posted', done.note);
  const sent = tally.writes.at(-1)!.body.tallymessage[0];
  assert.deepEqual([sent.parent, sent.category, sent.baseunits, sent.openingbalance, sent.openingrate, sent.openingvalue], ['zz stock-grp', 'ZZ Cat', 'zkg', '2.5 zkg', '80.00/zkg', '-200.00']);
  assert.deepEqual(sent.batchallocations, [{ godownname: 'ZZ Godown', batchname: 'Primary Batch', openingbalance: '2.5 zkg', openingrate: '80.00/zkg', openingvalue: '-200.00' }]);
  assert.ok((await inventory()).items.some((i: any) => i.name === 'Cotton Yarn'));
});

test('R17 R28 a near-duplicate name is refused before anything is sent, for every inventory master', async () => {
  const before = tally.writes.length;
  assert.match(errors(await prepare({ type: 'StockItem', name: 'zz-item.b', unitGuid: (await inventory()).units[0].guid })).name, /ZZ Item B already exists/);
  assert.match(errors(await prepare({ type: 'StockGroup', name: 'ZZ Stock Grp' })).name, /already exists/, 'the name it had before a rename still counts');
  assert.match(errors(await prepare({ type: 'Godown', name: 'main  location' })).name, /Main Location already exists/);
  assert.match(errors(await prepare({ type: 'StockCategory', name: 'ZZ-Cat' })).name, /already exists/);
  assert.match(errors(await prepare({ type: 'Unit', name: 'ZPC', formalName: 'Pieces', decimals: '0' })).name, /already exists/);
  assert.equal(tally.writes.length, before);
});

test('R15 a unit has a short symbol and a different full name, and is always simple', async () => {
  assert.match(errors(await prepare({ type: 'Unit', name: 'kilo grams', formalName: 'Kilograms', decimals: '3' })).name, /no spaces/);
  assert.match(errors(await prepare({ type: 'Unit', name: 'box', formalName: 'BOX', decimals: '0' })).formalName, /must differ/);
  assert.match(errors(await prepare({ type: 'Unit', name: 'box', formalName: 'Boxes', decimals: '7' })).decimals, /0 to 4/);
  const r = await prepare({ type: 'Unit', name: 'box', formalName: 'Boxes', decimals: '0' });
  assert.equal((await approve(r.draft)).state, 'posted');
  const sent = tally.writes.at(-1)!.body.tallymessage[0];
  assert.deepEqual([sent.name, sent.originalname, sent.issimpleunit, sent.decimalplaces], ['box', 'Boxes', true, 0]);
});

test('R18 opening stock may have only as many decimals as its unit', async () => {
  const inv = await inventory();
  const pieces = inv.units.find((u: any) => u.name === 'zpc');
  const e = errors(await prepare({ type: 'StockItem', name: 'Buttons', unitGuid: pieces.guid, godownGuid: inv.godowns[0].guid, quantity: '1.5', rate: '10' }));
  assert.match(e.quantity, /whole number/);
  assert.match(errors(await prepare({ type: 'StockItem', name: 'Buttons', unitGuid: pieces.guid, quantity: '3', rate: '10' })).godown, /where the opening stock is kept/);
  assert.match(errors(await prepare({ type: 'StockItem', name: 'Buttons' })).unit, /unit/);
});

test('R28 groups, categories and godowns go under Primary or under one that exists', async () => {
  const inv = await inventory();
  for (const [type, under] of [['StockGroup', ''], ['StockCategory', inv.categories[0].guid], ['Godown', inv.godowns[1].guid]]) {
    const r = await prepare({ type, name: `New ${type}`, underGuid: under });
    assert.equal((await approve(r.draft)).state, 'posted', type);
  }
  assert.equal(tally.writes[0].body.tallymessage[0].parent, '\u0004 Primary');
  assert.equal(tally.writes[1].body.tallymessage[0].parent, 'ZZ Cat');
  assert.match(errors(await prepare({ type: 'Godown', name: 'Far', underGuid: 'gone' })).under, /no longer in Tally/);
});

test('R13 an inventory master saved differently is reported, not called posted', async () => {
  const r = await prepare({ type: 'StockGroup', name: 'Fabrics', underGuid: (await inventory()).groups[0].guid });
  tally.fault = 'save differently';
  const done = await approve(r.draft);
  assert.equal(done.state, 'mismatch');
  assert.deepEqual(done.differences, ['Under: approved zz stock-grp, Tally has Primary']);
});

test('R28 stock reports come from Tally, and a stock group must exist before it is asked for', async () => {
  const get = async (q: string) => call('GET', `/api/companies/${G}/report?from=20260401&to=20270331&${q}`);
  const top = (await get('name=stock')).body;
  assert.deepEqual(top.lines.map((l: any) => [l.name, l.quantity, l.paise, l.open]), [['zz stock-grp', '', -101500, { stockGroup: 'zz stock-grp' }]], 'a group that mixes units has no quantity');
  const group = (await get('name=stock-group&group=zz%20stock-grp')).body;
  assert.deepEqual(group.lines.map((l: any) => [l.name, l.quantity, l.rate, l.paise]), [['ZZ Item B', '12.500 zkg', '80.00', -100000], ['ZZ Item C', '2 zpc', '7.50', -1500]]);
  const cats = (await get('name=categories')).body;
  assert.deepEqual(cats.lines.map((l: any) => [l.name, l.open]), [['ZZ Cat', { stockCategory: 'ZZ Cat' }], ['ZZ Item C', null]]);
  assert.deepEqual((await get('name=godowns')).body.lines.map((l: any) => [l.name, l.open]), [['Main Location', null], ['ZZ Godown', null]]);
  const asked = tally.reportsAsked.length;
  assert.equal((await get('name=stock-group&group=Nothing')).code, 409);
  assert.equal((await get('name=stock-group')).code, 409);
  assert.equal(tally.reportsAsked.length, asked, 'Tally was not asked about a group that does not exist');
  assert.deepEqual(tally.reportsAsked.find((x) => x.id === 'Stock Group Summary')?.variables.StockGroupName, 'zz stock-grp');
});

test('the catalogue never makes a compound unit, and only stock group reports take a stock group', () => {
  const unit = JSON.parse(catalog.createStock('C', { type: 'Unit', name: 'box', under: '', formalName: 'Boxes', decimals: 0, category: '', unit: '', opening: null }).body).tallymessage[0];
  assert.equal(unit.issimpleunit, true);
  assert.throws(() => catalog.createStock('C', { type: 'Unit', name: 'box', under: '', formalName: '', decimals: 0, category: '', unit: '', opening: null }), /full name/);
  assert.throws(() => catalog.createStock('C', { type: 'StockItem', name: 'x', under: '', formalName: '', decimals: 0, category: '', unit: '', opening: null }), /unit/);
  assert.throws(() => catalog.report('C', 'Stock Group Summary', '20260401', '20260430'), /group/);
  assert.throws(() => catalog.report('C', 'Godown Summary', '20260401', '20260430', 'X'), /group/);
  assert.ok(catalog.report('C', 'Stock Category Summary', '20260401', '20260430'));
});

test('R29 an inventory master Tally kept as an exception shows the name Tally logged', async () => {
  const r = await prepare({ type: 'StockGroup', name: 'Fabrics' });
  tally.fault = 'exception';
  const done = await approve(r.draft);
  assert.equal(done.state, 'exception');
  assert.deepEqual(done.tallySays, ['Could not import Stock Group - Name: Fabrics']);
});
