// The local model (server/assistant/ollama.ts), against a pretend Ollama: what is sent, one at a time, waiting for a quiet server,
// the plain messages, no key, and bank narrations a few at a time. No real model runs here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { draftTasks, type Books } from '../server/assistant/drafts.ts';
import { localAddress, ollama, type Quiet } from '../server/assistant/ollama.ts';
import { isProvider, providersFrom } from '../server/assistant/providers.ts';
import { SCHEMA, SYSTEM, type Job, type Reader } from '../server/assistant/reader.ts';
import type { Ledger } from '../server/tally/client.ts';
import { chatAnswer, FakeOllama } from './fake-ollama.ts';
import { FakeTally } from './fake-tally.ts';

const G = 'aaaaaaaa-0000-0000-0000-000000000001';
const QUIET: Partial<Quiet> = { load: () => 0, free: () => 8 * 1024 ** 3 };
const JOB: Job = { name: 'test', system: 'Answer.', schema: { type: 'object' }, content: 'hello', maxTokens: 8192 };
let ai: FakeOllama, base: string;
beforeEach(async () => { ai = new FakeOllama(); base = await ai.start(); });
afterEach(() => ai.stop());

test('the request: the model and address from the settings, the schema as format, one thread, unloaded after, the answer capped', async () => {
  const local = ollama({ base, model: 'qwen2.5:3b', quiet: QUIET });
  ai.answer = () => chatAnswer({ tasks: [] });
  assert.deepEqual(await local.read('', 'Paid Sharma 500 cash', '2026-12-10'), { tasks: [] });
  const [r] = ai.chats;
  assert.equal(r.model, 'qwen2.5:3b');
  assert.equal(r.stream, false);
  assert.equal(r.keep_alive, 0);
  assert.deepEqual(r.format, JSON.parse(JSON.stringify(SCHEMA)));
  assert.deepEqual(r.options, { temperature: 0, num_thread: 1, num_ctx: 4096, num_predict: 1536 });
  assert.deepEqual(r.messages.map((m: any) => m.role), ['system', 'user']);
  assert.equal(r.messages[0].content, SYSTEM);
  assert.match(r.messages[1].content, /Today is Thursday, 2026-12-10\.\n\n<note>\nPaid Sharma 500 cash\n<\/note>/);
  await local.ask('', { ...JOB, maxTokens: 512 });
  assert.equal(ai.chats[1].options.num_predict, 512, 'a smaller limit is kept');
  assert.deepEqual(ai.chats[1].format, { type: 'object' });
});

test('one request at a time for the whole site: a second person waits for the first', async () => {
  const local = ollama({ base, model: 'qwen2.5:3b', quiet: QUIET });
  ai.delayMs = 120;
  let n = 0;
  ai.answer = () => chatAnswer({ n: ++n });
  const order: number[] = [];
  const [a, b] = await Promise.all([local.ask('', JOB).then((x: any) => { order.push(x.n); return x; }), local.ask('', JOB).then((x: any) => { order.push(x.n); return x; })]);
  assert.deepEqual([a, b], [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(order, [1, 2]);
  assert.equal(ai.mostAtOnce, 1);
  // Two readers made separately (such as after a settings change) still share the one line.
  const other = ollama({ base, model: 'qwen2.5:3b', quiet: QUIET });
  ai.mostAtOnce = 0;
  await Promise.all([local.ask('', JOB), other.ask('', JOB), local.ask('', JOB)]);
  assert.equal(ai.mostAtOnce, 1);
  // A failure does not stop the line.
  ai.answer = () => chatAnswer('not json');
  const failed = local.ask('', JOB);
  ai.delayMs = 0;
  const after = local.ask('', JOB);
  await assert.rejects(failed);
  await assert.rejects(after);
  ai.answer = () => chatAnswer({ ok: true });
  assert.deepEqual(await local.ask('', JOB), { ok: true });
});

/** A pretend clock: sleeping moves it on. */
function clock(load: () => number, free: () => number | null) {
  let now = 0;
  const slept: number[] = [];
  return { slept, quiet: { load, free, now: () => now, sleep: async (ms: number) => { slept.push(ms); now += ms; } } satisfies Quiet };
}

test('nothing is sent while the server is busy, looking again every 30 seconds, giving up after 20 minutes', async () => {
  const loads = [3, 2, 0.4];
  const busy = clock(() => loads.shift() ?? 0, () => 8 * 1024 ** 3);
  ai.answer = () => chatAnswer({ ok: 1 });
  assert.deepEqual(await ollama({ base, model: 'qwen2.5:3b', quiet: busy.quiet }).ask('', JOB), { ok: 1 });
  assert.deepEqual(busy.slept, [30_000, 30_000]);

  const frees = [2 * 1024 ** 3, 3.9 * 1024 ** 3, 4 * 1024 ** 3];
  const short = clock(() => 0.2, () => frees.shift() ?? 0);
  await ollama({ base, model: 'qwen2.5:3b', quiet: short.quiet }).ask('', JOB);
  assert.deepEqual(short.slept, [30_000, 30_000], 'under 4 GB free counts as busy');
  assert.equal(ai.chats.length, 2);

  const never = clock(() => 5, () => 8 * 1024 ** 3);
  await assert.rejects(ollama({ base, model: 'qwen2.5:3b', quiet: never.quiet }).ask('', JOB), /The server is busy\. Try again later\./);
  assert.equal(never.slept.length, 40, '20 minutes of looking every 30 seconds');
  assert.equal(ai.chats.length, 2, 'nothing was sent');

  const unknown = clock(() => 0, () => null); // memory cannot be read off Linux: only the load counts
  await ollama({ base, model: 'qwen2.5:3b', quiet: unknown.quiet }).ask('', JOB);
  assert.deepEqual(unknown.slept, []);
});

test('failures become plain messages, never what the model said', async () => {
  const local = ollama({ base, model: 'qwen2.5:3b', quiet: QUIET, timeoutMs: 60 });
  ai.delayMs = 300;
  await assert.rejects(local.ask('', JOB), /The local model took too long\. Try again\./);
  ai.delayMs = 0;
  ai.answer = () => chatAnswer('{"tasks": [', 'length');
  await assert.rejects(local.ask('', JOB), /did not finish its answer/);
  ai.answer = () => chatAnswer('Sure! Here is the JSON you asked for.');
  await assert.rejects(local.ask('', JOB), /The answer from The local model could not be read/);
  ai.answer = () => ({ status: 500, body: { error: 'llama runner process has terminated: secret prompt text' } });
  await assert.rejects(local.ask('', JOB), (e: Error) => /has a problem/.test(e.message) && !e.message.includes('secret'));
  ai.answer = () => ({ body: 'not json at all' });
  await assert.rejects(local.ask('', JOB), /could not be read/);

  ai.models = [];
  await assert.rejects(local.ask('', JOB), /still being downloaded\. Try again in a few minutes/);
  await assert.rejects(local.check(''), /still being downloaded/);
  assert.equal(await local.state(), 'downloading');
  ai.models = ['qwen2.5:3b'];
  await local.check('');
  assert.equal(await local.state(), 'ready');

  ai.stop();
  await assert.rejects(local.ask('', JOB), /The local model is not answering on this server/);
  await assert.rejects(local.check(''), /not answering/);
  assert.equal(await local.state(), 'offline');
});

test('the address must be this machine, given only by the server setting; without it the provider is not offered', () => {
  for (const ok of ['http://127.0.0.1:11434', 'http://localhost:11434/', 'http://[::1]:11434']) assert.ok(localAddress(ok), ok);
  for (const no of ['http://10.0.0.5:11434', 'http://ollama.example.com', 'https://127.0.0.1:11434', 'http://127.0.0.1.example.com:11434', 'http://user:pw@127.0.0.1:11434',
    'http://127.0.0.1:11434/api', 'file:///etc/passwd', 'not an address']) {
    assert.throws(() => localAddress(no), /TALLY_CRAFT_OLLAMA_URL/, no);
    assert.throws(() => providersFrom({ TALLY_CRAFT_OLLAMA_URL: no }), /TALLY_CRAFT_OLLAMA_URL/, no);
  }
  assert.equal(localAddress(''), null);
  assert.deepEqual(Object.keys(providersFrom({})), ['claude', 'groq']);
  assert.equal(isProvider('local'), false, 'this test runs without the setting');
  const on = providersFrom({ TALLY_CRAFT_OLLAMA_URL: 'http://127.0.0.1:11434' });
  assert.deepEqual(Object.keys(on), ['claude', 'groq', 'local']);
  assert.equal(on.local!.needsKey, false);
  assert.equal(on.local!.reader.batch, 5);
  assert.match(on.local!.about, /nothing leaves the server/);
});

// Through the running app, with the pretend Tally.
let tally: FakeTally, app: ReturnType<typeof createApp>, site: string, dir: string;
async function startApp(readers: Partial<Record<'local', Reader>> = {}, model?: string) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-local-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  tally = new FakeTally();
  const providers = providersFrom({ TALLY_CRAFT_OLLAMA_URL: base, ...(model ? { TALLY_CRAFT_OLLAMA_MODEL: model } : {}) }, { quiet: QUIET });
  app = createApp({ tallyPort: await tally.start(), appPort: 0 }, {
    webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, providers, readers,
  });
  site = `http://127.0.0.1:${await app.listen()}`;
}
afterEach(() => { if (app) { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); app = undefined as any; } });
async function call(url: string, body?: unknown) {
  const r = await fetch(`${site}/api/${url}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}

test('no key: Prepare and Ask work with none saved, a key for it is refused, and Settings can see whether it is ready', async () => {
  await startApp({}, 'qwen2.5:3b-custom');
  ai.models = ['qwen2.5:3b-custom'];
  const status = (await call('status')).body;
  const local = status.assistant.providers.find((p: any) => p.id === 'local');
  assert.deepEqual([local.name, local.needsKey, local.saved, local.keyPage], ['Local model', false, false, '']);
  assert.equal(status.assistant.providers.find((p: any) => p.id === 'groq').needsKey, true);

  assert.match((await call('assistant', { companyGuid: G, words: 'Paid 500', provider: 'local' })).body.error, /Choose an AI provider/);
  await call('settings', { provider: 'local' });
  const words = 'Paid 500 to Walk-in in cash';
  ai.answer = () => chatAnswer({ tasks: [{ kind: 'payment', quote: words, party: 'Walk-in', partyLatin: null, account: null, accountLatin: null, mode: 'cash',
    amount: '500', amountQuote: '500', date: null, dateQuote: null, reference: null, bills: [], narration: null }] });
  const r = await call('assistant', { companyGuid: G, words, provider: 'local' });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.tasks[0].type, 'Payment');
  assert.equal(ai.chats.length, 1);
  assert.equal(ai.chats[0].model, 'qwen2.5:3b-custom');
  const sent = JSON.stringify(ai.chats[0]);
  assert.match(sent, /Walk-in/);
  assert.doesNotMatch(sent, /City Bank|Sharma Traders|Sample Co|-500\.00/, 'nothing from Tally');

  ai.answer = () => chatAnswer({ lines: [{ n: 1, kind: 'party', name: 'SHARMA TRADERS' }] });
  const ask = await call('bank/ask', { companyGuid: G, bankGuid: `${G}-2`, provider: 'local', lines: [{ narration: 'UPI-SHARMA TRADERS-PAYMENT', direction: 'in' }] });
  assert.equal(ask.code, 200, JSON.stringify(ask.body));
  assert.deepEqual(ask.body.map((a: any) => [a.type, a.counterGuid]), [['Receipt', `${G}-3`]]);
  assert.equal(ai.chats[1].options.num_predict, 512, 'a group of narrations gets 512 tokens');

  const key = await call('assistant/key', { provider: 'local', key: 'gsk_' + 'k'.repeat(40) });
  assert.equal(key.code, 409);
  assert.match(key.body.error, /The local model needs no key/);
  assert.equal(fs.readdirSync(dir).some((f) => /key-local/.test(f)), false, 'no key file for it');
  assert.deepEqual((await call('assistant/state/local')).body, { state: 'ready' });
  ai.models = [];
  assert.deepEqual((await call('assistant/state/local')).body, { state: 'downloading' });
});

test('bank narrations go to the local model 5 at a time, each answer back on its own line; a failed group leaves only its lines', async () => {
  const jobs: Job[] = [];
  let fail = -1;
  const reader: Reader = {
    batch: 5, check: async () => {}, read: async () => ({ tasks: [] }),
    ask: async (_key, job) => {
      jobs.push(job);
      if (jobs.length - 1 === fail) throw new Error('no answer');
      const numbered = [...job.content.matchAll(/^(\d+)\. .*?(LINE\d+)/gm)];
      return { lines: [...numbered.map((m) => ({ n: Number(m[1]), kind: 'expense', name: m[2] })), { n: 99, kind: 'expense', name: 'MADE UP' }] };
    },
  };
  await startApp({ local: reader });
  await call('settings', { provider: 'local' });
  const lines = Array.from({ length: 12 }, (_, i) => ({ narration: `UPI-LINE${i + 1}-PAYMENT`, direction: 'out' }));
  const all = await call('bank/ask', { companyGuid: G, bankGuid: `${G}-2`, provider: 'local', lines });
  assert.equal(all.code, 200, JSON.stringify(all.body));
  assert.deepEqual(jobs.map((j) => [...j.content.matchAll(/^\d+\./gm)].length), [5, 5, 2]);
  assert.deepEqual(jobs.map((j) => j.maxTokens), [512, 512, 512]);
  assert.ok(jobs.every((j) => /^1\. UPI-LINE/m.test(j.content)), 'each group is numbered from 1');
  all.body.forEach((a: any, i: number) => assert.match(a.note, new RegExp(`"LINE${i + 1}"`), `line ${i + 1}`));

  jobs.length = 0; fail = 1;
  const some = await call('bank/ask', { companyGuid: G, bankGuid: `${G}-2`, provider: 'local', lines });
  assert.equal(some.code, 200);
  assert.deepEqual(some.body.map((a: any) => /could not tell/.test(a.note)), [false, false, false, false, false, true, true, true, true, true, false, false]);
  assert.match(some.body[10].note, /"LINE11"/);

  jobs.length = 0; fail = -2;
  reader.ask = async () => { throw new Error('The local model is not answering on this server.'); };
  const none = await call('bank/ask', { companyGuid: G, bankGuid: `${G}-2`, provider: 'local', lines: lines.slice(0, 3) });
  assert.notEqual(none.code, 200, 'every group failed: the person is told');
});

test('a date the note never gave, such as "today" from the local model, is still not used', async () => {
  const led = (name: string, kind: Ledger['kind'] = 'other'): Ledger => ({ guid: `g-${name}`, name, group: 'Group', billWise: false, balance: 0, kind, builtIn: '', names: [name], opening: 0, dutyHead: '', alterId: 1, openingBills: false });
  const books: Books = {
    edition: 'full', today: '20261210', ledgers: [led('Cash', 'cash'), led('Sharma Traders')],
    openBills: async () => [], setup: async () => { throw new Error('not read'); }, inventory: async () => { throw new Error('not read'); }, vouchers: async () => { throw new Error('not read'); },
  };
  const answer = { tasks: [{ kind: 'payment', quote: 'Sharma ji ko 5000 cash diye', party: 'Sharma', partyLatin: null, account: null, accountLatin: null, mode: 'cash',
    amount: '5000', amountQuote: '5000', date: '2026-12-01', dateQuote: 'today', reference: null, bills: [], narration: null }] };
  const [t] = await draftTasks(answer, 'Sharma ji ko 5000 cash diye', books) as any[];
  assert.equal(t.type, 'Payment');
  assert.equal(t.values.date, '20261210', 'the made-up date is dropped: today is only suggested, for the person to check');
  assert.equal(t.notes.date?.from, 'suggested');
});
