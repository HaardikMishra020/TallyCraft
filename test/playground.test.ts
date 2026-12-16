// The Playground, phase 1 (docs/PLAYGROUND_PLAN.md): the built-in workflows drawn exactly as LangGraph describes them, and who sees the
// module: nobody unless the server switches it on, then the owner, and everyone only once the owner says so.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { guessColumns } from '../server/bank/lines.ts';
import { builtInGraphs, type Diagram } from '../server/playground/graphs.ts';
import { playgroundOn } from '../server/playground/routes.ts';
import { CATEGORIES } from '../server/reconcile/categories/index.ts';
import { chainShape, flowShape } from '../server/reconcile/categories/flow.ts';
import type { Shape } from '../server/reconcile/categories/kit.ts';
import { partyShape } from '../server/reconcile/categories/party.ts';
import { reconcileGraph } from '../server/reconcile/graph.ts';
import { hashPassword, savePassword } from '../server/signin.ts';
import { FakeTally } from './fake-tally.ts';

const edgesOf = (x: { edges: { from?: string; source?: string; to?: string; target?: string; conditional?: boolean }[] }) =>
  x.edges.map((e) => `${e.from ?? e.source}${e.conditional ? '~>' : '>'}${e.to ?? e.target}`).sort();

test('each built-in graph is drawn with exactly the nodes and edges LangGraph lists for it, and every node has words', () => {
  const graphs = builtInGraphs();
  const by = new Map(graphs.map((g) => [g.id, g]));
  const same = (d: Diagram | undefined, shape: Shape) => {
    assert.ok(d);
    assert.deepEqual(d.nodes.map((n) => n.id).sort(), Object.keys(shape.nodes).sort(), d.id);
    assert.deepEqual(edgesOf(d), edgesOf(shape), d.id);
    for (const n of d.nodes) assert.ok(n.label && n.about.length > 10, `${d.id}: ${n.id} has a label and a sentence`);
  };
  same(by.get('reconcile'), reconcileGraph(() => {}).shape());
  same(by.get('item'), flowShape());
  same(by.get('party'), partyShape());
  for (const c of CATEGORIES) same(by.get(`category:${c.key}`), chainShape(c.key));
  assert.equal(graphs.length, 3 + CATEGORIES.length);

  // What opens what: "Settle each item" opens an item's graph, which opens the party chain and each category's chain; each points back.
  for (const d of graphs) {
    for (const n of d.nodes.filter((x) => x.opens)) assert.deepEqual(by.get(n.opens!)?.parent, { diagram: d.id, node: n.id }, `${d.id} ${n.id}`);
    if (d.parent) assert.equal(by.get(d.parent.diagram)?.nodes.find((n) => n.id === d.parent!.node)?.opens, d.id);
  }
  assert.equal(by.get('reconcile')!.nodes.find((n) => n.id === 'resolve')!.opens, 'item');
  assert.deepEqual(by.get('reconcile')!.nodes.filter((n) => n.kind === 'pause').map((n) => n.id), ['review', 'close'], 'the two pauses for the person');
  assert.equal(by.get('category:bills')!.edges.find((e) => e.from === 'exact' && e.to === 'tds')?.label, 'found nothing');
});

test('the switch is TALLY_CRAFT_PLAYGROUND=1, and nothing else', () => {
  assert.equal(playgroundOn({ TALLY_CRAFT_PLAYGROUND: '1' }), true);
  for (const v of [undefined, '', '0', 'true', 'yes']) assert.equal(playgroundOn({ TALLY_CRAFT_PLAYGROUND: v }), false);
});

// Through the web service.
const HOST = 'tally-craft.example.test';
const OWNER_PW = 'correct horse battery', ASHA_PW = 'asha has a long one';
let stop: (() => void) | null = null;
afterEach(() => { stop?.(); stop = null; });

async function start(o: { server: boolean; playground?: boolean }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-playground-'));
  fs.mkdirSync(path.join(dir, 'web'));
  fs.writeFileSync(path.join(dir, 'web', 'index.html'), '<meta name="app-token" content="%APP_TOKEN%">');
  if (o.server) savePassword(path.join(dir, 'sign-in'), await hashPassword(OWNER_PW));
  const tally = new FakeTally();
  const app = createApp({ tallyPort: await tally.start(), appPort: 0, ...(o.server ? { mode: 'server' as const, publicHost: HOST } : {}) }, {
    webDir: path.join(dir, 'web'), logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, signInFile: path.join(dir, 'sign-in'),
    tallyTimeoutMs: 250, ...(o.playground === undefined ? {} : { playground: o.playground }),
  });
  const port = await app.listen();
  stop = () => { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  const call = (method: string, url: string, h: { headers?: Record<string, string>; body?: string } = {}) => new Promise<{ code: number; headers: http.IncomingHttpHeaders; body: string }>((ok, fail) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { host: o.server ? HOST : `127.0.0.1:${port}`, ...h.headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => ok({ code: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', fail);
    req.end(h.body);
  });
  const form = (url: string, fields: Record<string, string>) => call('POST', url, { headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `https://${HOST}` }, body: new URLSearchParams(fields).toString() });
  const as = async (cookie = '') => {
    const token = /content="([0-9a-f]{64})"/.exec((await call('GET', '/', { headers: cookie ? { cookie } : {} })).body)?.[1] ?? '';
    return async (method: string, url: string, body?: unknown) => {
      const r = await call(method, `/api/${url}`, { headers: { 'x-app-token': token, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { code: r.code, body: r.body ? JSON.parse(r.body) : null };
    };
  };
  const cookieOf = (r: { headers: http.IncomingHttpHeaders }) => String(r.headers['set-cookie']?.[0] ?? '').split(';')[0];
  return { as, form, cookieOf };
}

test('off unless the server switches it on: no status, and its routes do not exist', async () => {
  const { as } = await start({ server: false });
  const api = await as();
  assert.equal((await api('GET', 'status')).body.playground, null);
  assert.equal((await api('GET', 'playground/graphs')).code, 404);
  assert.equal((await api('POST', 'playground/shown-to', { shownTo: 'everyone' })).code, 404);
});

test('on the laptop, switched on: shown to its one person, with nobody to choose for', async () => {
  const { as } = await start({ server: false, playground: true });
  const api = await as();
  assert.deepEqual((await api('GET', 'status')).body.playground, { shownTo: null, canChange: false });
  const graphs = (await api('GET', 'playground/graphs')).body.graphs;
  assert.deepEqual(graphs.map((g: Diagram) => g.id).slice(0, 3), ['reconcile', 'item', 'party']);
  assert.equal((await api('POST', 'playground/shown-to', { shownTo: 'everyone' })).code, 409, 'no accounts: nothing to choose');
});

test('on a site: the owner sees it first, chooses who else does, and only the owner can choose', async () => {
  const { as, form, cookieOf } = await start({ server: true, playground: true });
  const owner = await as(cookieOf(await form('/auth/sign-in', { name: 'owner', password: OWNER_PW })));
  const link = new URL((await owner('POST', 'people/invite', {})).body.link);
  const asha = await as(cookieOf(await form('/auth/join', { code: link.searchParams.get('code')!, name: 'Asha', password: ASHA_PW, again: ASHA_PW })));

  assert.deepEqual((await owner('GET', 'status')).body.playground, { shownTo: 'owner', canChange: true });
  assert.equal((await asha('GET', 'playground/graphs')).code, 404, 'only the owner, until the owner chooses');
  assert.equal((await owner('POST', 'playground/shown-to', { shownTo: 'all' })).code, 409);
  assert.deepEqual((await owner('POST', 'playground/shown-to', { shownTo: 'everyone' })).body, { shownTo: 'everyone' });

  assert.deepEqual((await asha('GET', 'status')).body.playground, { shownTo: 'everyone', canChange: false });
  assert.equal((await asha('GET', 'playground/graphs')).code, 200);
  assert.equal((await asha('POST', 'playground/shown-to', { shownTo: 'owner' })).code, 409, 'not hers to choose');
  assert.equal((await owner('POST', 'playground/shown-to', { shownTo: 'owner' })).code, 200);
  assert.equal((await asha('GET', 'playground/graphs')).code, 404, 'taken back');
});

// Phase 2: workflows of one's own, saved per person, and run on a statement exactly as Reconcile reads it, keeping nothing.
test('a run of the built-in template gives what Reconcile gives for the same statement, writes nothing to Tally and records no reconciliation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-playground-run-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  const tally = new FakeTally();
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, playground: true });
  const base = `http://127.0.0.1:${await app.listen()}`;
  const call = async (url: string, body?: unknown) => {
    const r = await fetch(`${base}/api/${url}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any };
  };
  const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`;
  try {
    await call('settings', { edition: 'full' });
    const entry = (date: string, type: 'Receipt' | 'Payment', party: string, rupees: string) => tally.save(tally.co, { date, vouchertypename: type, narration: `${type} ${party}`, allledgerentries: [
      { ledgername: 'City Bank', amount: type === 'Receipt' ? `-${rupees}` : rupees }, { ledgername: party, amount: type === 'Receipt' ? rupees : `-${rupees}` }] });
    tally.bill('INV-141', 'Sharma Traders', '12000.00', '20261101');
    tally.bill('INV-142', 'Sharma Traders', '11600.00', '20261102');
    entry('20261201', 'Receipt', 'Sharma Traders', '5000.00');
    entry('20261202', 'Payment', 'Walk-in', '1200.00');
    entry('20261203', 'Payment', 'Walk-in', '1200.00');
    entry('20261207', 'Payment', 'Walk-in', '5340.00');
    entry('20261206', 'Payment', 'Walk-in', '900.00');
    const rows = [
      ['01/12/2026', 'NEFT CR-HDFC0001-SHARMA TRADERS-OUR CO-UTR1', '', '5000.00', '105000.00'],
      ['02/12/2026', 'UPI/412345678901/WALK IN', '1200.00', '', '103800.00'],
      ['05/12/2026', 'NEFT CR-HDFC0001-SHARMA TRADERS-OUR CO-UTR2', '', '23600.00', '127400.00'],
      ['06/12/2026', 'SMS ALERT CHG', '11.80', '', '127388.20'],
      ['07/12/2026', 'UPI/412345678902/WALK IN', '5430.00', '', '121958.20'],
    ];
    const statement = { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 };

    const list = (await call('playground/workflows')).body;
    assert.deepEqual(list.workflows, []);
    assert.equal(list.categories.length, 7);
    const mine = await call('playground/run', { ...statement, workflow: list.template, watch: 'watch-template-1' });
    assert.equal(mine.code, 200, JSON.stringify(mine.body));
    assert.deepEqual((await call(`reconcile/runs?company=${G}&bank=${BANK}`)).body.runs, [], 'the run recorded no reconciliation');
    assert.equal(tally.writes.length, 0);

    const theirs = await call('reconcile/start', statement);
    const plain = (items: any[]) => items.map(({ found: _f, path: _p, before: _b, saved: _s, builtIn: _i, differs: _d, ...it }: any) => it).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(plain(mine.body.items), plain(theirs.body.items), 'the same items as Reconcile');
    assert.deepEqual(mine.body.items.filter((it: any) => it.differs.length), [], 'and its own comparison says so');
    assert.deepEqual(Object.keys(mine.body.entries).sort(), Object.keys(theirs.body.entries).sort());
    const lump = mine.body.items.find((it: any) => it.id === 'row:4');
    assert.deepEqual([lump.category, lump.found.label, lump.path], ['lump', 'Settles bills', ['start', 'party', 'tie', 'typo', 'bills', 'end']]);
    assert.ok(!JSON.stringify(mine.body).includes('NEFT CR'), 'the narrations stay in the browser');

    // Without the bills category, the lump sum is left on account instead.
    const t = list.template;
    const noBills = { ...t, nodes: t.nodes.filter((n: any) => n.id !== 'bills'), edges: t.edges.filter((e: any) => e.from !== 'bills').map((e: any) => (e.to === 'bills' ? { ...e, to: 'part' } : e)) };
    const saved = await call('playground/save', { name: '  Without bills ', workflow: noBills });
    assert.equal(saved.code, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.workflows.map((w: any) => w.name), ['Without bills']);
    const again = await call('playground/run', { ...statement, id: saved.body.id, watch: 'watch-no-bills-1' });
    const changed = again.body.items.find((it: any) => it.id === 'row:4');
    assert.notEqual(changed.category, 'lump');
    assert.ok(!changed.path.includes('bills'));
    // Phase 4: the comparison names exactly that line, with what the built-in Reconcile made of it; every other item is the same.
    assert.deepEqual(again.body.items.filter((it: any) => it.differs.length).map((it: any) => it.id), ['row:4']);
    assert.deepEqual(changed.differs.sort(), ['category', 'suggestion']);
    assert.deepEqual([changed.builtIn.category, changed.builtIn.found.label], ['lump', 'Settles bills']);
    assert.equal(changed.builtIn.proposal.bills.length, 2, 'the built-in settles both bills');
    // And the page could follow it: the counts of the finished run, by step and by connection, as the items' paths say.
    const followed = (await call('playground/progress?watch=watch-no-bills-1')).body.progress;
    assert.equal(followed.phase, 'done');
    assert.equal(followed.done, followed.total);
    assert.equal(followed.builtInDone, followed.total);
    // The live counts are of every item worked on; the results leave out entries in Tally from before the period, as Reconcile does (shownOf).
    const through = again.body.items.filter((it: any) => it.path.includes('part')).length;
    assert.ok(followed.nodes.part >= through && followed.nodes.start >= again.body.items.filter((it: any) => it.path.length).length);
    assert.equal(followed.nodes.start, followed.total, 'every item the workflow settles starts at Start');
    assert.ok(followed.edges['typo>part'] >= 1, 'the connection put in place of the bills');
    assert.equal((await call('playground/progress?watch=watch-template-1')).body.progress, null, 'only the latest run is followed');
    assert.equal((await call('playground/progress?watch=x')).body.progress, null);
    assert.equal(tally.writes.length, 0);
  } finally { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('workflows are checked before they are saved, kept per person, and only the person who saved one can open, change or delete it', async () => {
  const { as, form, cookieOf } = await start({ server: true, playground: true });
  const owner = await as(cookieOf(await form('/auth/sign-in', { name: 'owner', password: OWNER_PW })));
  await owner('POST', 'playground/shown-to', { shownTo: 'everyone' });
  const link = new URL((await owner('POST', 'people/invite', {})).body.link);
  const asha = await as(cookieOf(await form('/auth/join', { code: link.searchParams.get('code')!, name: 'Asha', password: ASHA_PW, again: ASHA_PW })));

  const { template } = (await owner('GET', 'playground/workflows')).body;
  const broken = { ...template, edges: template.edges.slice(1) };
  assert.deepEqual((await owner('POST', 'playground/check', { workflow: broken })).body.problems.length > 0, true);
  const refused = await owner('POST', 'playground/save', { name: 'Broken', workflow: broken });
  assert.equal(refused.code, 409);
  assert.match(refused.body.error, /cannot be saved yet: "start" \(Start\) has nothing connected to "next"/);
  assert.equal((await owner('POST', 'playground/save', { name: '', workflow: template })).code, 409);

  const id = (await owner('POST', 'playground/save', { name: 'Mine', workflow: template })).body.id;
  assert.deepEqual((await owner('GET', `playground/workflow?id=${id}`)).body.workflow, template);
  assert.deepEqual((await asha('GET', 'playground/workflows')).body.workflows, [], 'not hers');
  assert.equal((await asha('GET', `playground/workflow?id=${id}`)).code, 409);
  assert.equal((await asha('POST', 'playground/save', { id, name: 'Taken', workflow: template })).code, 409, 'she cannot change it');
  await asha('POST', 'playground/delete', { id });
  assert.equal((await owner('GET', 'playground/workflows')).body.workflows.length, 1, 'nor delete it');
  assert.equal((await owner('POST', 'playground/save', { id, name: 'Renamed', workflow: template })).body.workflows[0].name, 'Renamed');
  assert.deepEqual((await owner('POST', 'playground/delete', { id })).body.workflows, []);
});
