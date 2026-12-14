// The AI is replaced by canned answers here, mostly wrong ones. Whatever it says, only the user's own words may fill the form.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { amountsIn, draftTasks, matchBills, matchLedgers, wrote, type Books, type Task } from '../server/assistant/drafts.ts';
import type { EntryType } from '../server/tally/catalog.ts';
import { KeyStore } from '../server/assistant/key.ts';
import { PROVIDERS, type ProviderId } from '../server/assistant/providers.ts';
import { AiProblem, type Reader } from '../server/assistant/reader.ts';
import { localToday } from '../server/posting.ts';
import type { Ledger } from '../server/tally/client.ts';
import { FakeTally } from './fake-tally.ts';

const led = (name: string, kind: Ledger['kind'] = 'other', billWise = false): Ledger => ({ guid: `g-${name}`, name, group: 'Group', billWise, balance: 0, kind, builtIn: '', names: [name], opening: 0, dutyHead: '', alterId: 1, openingBills: false });
const LEDGERS = [led('Cash', 'cash'), led('Kotak Bank', 'bank'), led('HDFC Bank', 'bank'), led('Sharma Traders', 'other', true), led('Verma & Sons Pvt Ltd'),
  led('Gupta Steel'), led('Gupta Textiles'), led('Office Rent'), { ...led('Profit & Loss A/c'), group: 'Primary' }];
const books = (over: Partial<Books> = {}): Books => ({
  edition: 'full', today: '20261210', ledgers: LEDGERS,
  openBills: async () => [{ name: 'INV/26-27/0117', party: 'Sharma Traders', due: 500000 }, { name: 'S-9', party: 'Sharma Traders', due: 100000 }, { name: '117', party: 'Verma & Sons Pvt Ltd', due: 5 }],
  setup: async () => { throw new Error('not read'); }, inventory: async () => { throw new Error('not read'); }, vouchers: async () => { throw new Error('not read'); }, ...over,
});
type EntryTask = Extract<Task, { type: EntryType }>;
const said = (over = {}) => ({
  kind: 'payment', quote: '', party: null, partyLatin: null, account: null, accountLatin: null, mode: 'unsaid', amount: null, amountQuote: null,
  date: null, dateQuote: null, reference: null, bills: [], narration: null, ...over,
});
async function draft(words: string, over: object, b = books()) {
  const [t] = await draftTasks({ tasks: [said(over)] }, words, b);
  assert.ok(t.type === 'Receipt' || t.type === 'Payment');
  return t as EntryTask;
}

test('a clear sentence fills the whole form', async () => {
  const t = await draft('Paid Sharma 5,000 by NEFT from Kotak, ref N123, for bill 117 on 1 Dec', {
    party: 'Sharma', account: 'Kotak', mode: 'neft', amount: '5000', amountQuote: '5,000', reference: 'N123', bills: ['117'], date: '2026-12-01', dateQuote: '1 Dec',
  });
  assert.deepEqual(t.values, {
    date: '20261201', partyGuid: 'g-Sharma Traders', accountGuid: 'g-Kotak Bank', amount: '5000.00', narration: '', neftReference: 'N123',
    bills: [{ name: 'INV/26-27/0117', type: 'Agst Ref', amount: '5000.00' }],
  });
  assert.equal(t.notes.bills!.from, 'suggested');
  assert.deepEqual(t.remarks, []);
});

test('values the user never wrote are dropped', async () => {
  const t = await draft('paid Sharma', {
    party: 'Verma', account: 'Kotak', amount: '9000', amountQuote: '9000', reference: 'N1', mode: 'neft', bills: ['S-9'], date: '2026-01-01', dateQuote: 'January', narration: 'Advance', quote: 'paid Verma 9000',
  });
  assert.deepEqual(t.values, { date: '20261210', partyGuid: '', accountGuid: '', amount: '', narration: '', neftReference: '', bills: [] });
  assert.equal(t.quote, '');
  for (const f of ['party', 'account', 'amount'] as const) assert.equal(t.notes[f]!.from, 'missing');
});

test('a wrong amount for the right words is dropped', async () => {
  for (const [words, amountQuote, amount] of [['paid Sharma 5 lakh', '5 lakh', '50000'], ['paid Sharma 5 lakh', '5', '5'], ['paid Sharma 5,000', '5,000', '500'], ['paid Sharma $500', '500', '500'], ['paid Sharma 200 and 300', '200 and 300', '500']]) {
    assert.equal((await draft(words, { amount, amountQuote })).values.amount, '', `${words} as ${amount}`);
  }
});

test('a bill or reference number is not taken as the amount', async () => {
  assert.equal((await draft('paid Sharma for bill 117', { bills: ['117'], amount: '117', amountQuote: '117' })).values.amount, '');
  assert.equal((await draft('paid Sharma 117 for bill 117', { bills: ['117'], amount: '117', amountQuote: '117' })).values.amount, '117.00');
});

test('an amount in words is only a suggestion', async () => {
  const t = await draft('Sharma ko paanch hazaar diya', { amount: '5000', amountQuote: 'paanch hazaar' });
  assert.equal(t.values.amount, '5000.00');
  assert.equal(t.notes.amount!.from, 'suggested');
});

test('Indian amounts are read without the AI', () => {
  const is = (s: string, ...rupees: number[]) => assert.deepEqual(amountsIn(s), rupees.map((r) => Math.round(r * 100)), s);
  is('5,000', 5000); is('Rs.5000/-', 5000); is('₹ 1,50,000.50', 150000.5); is('50k', 50000); is('12.5K', 12500); is('1.5 lakh', 150000); is('2 cr', 2e7);
  is('1 lakh 50 thousand', 150000); is('5 hazaar 200', 5000, 5200); is('1 lakh 2 Dec', 100000, 100002); is('५०००', 5000); is('5 हज़ार', 5000); is('5 हज़ार', 5000);
  is('INV-117'); is('117A'); is('5/12/2026'); is('#117'); is('18%'); is('$500'); is('500 USD');
});

test('whole words only count as written', () => {
  assert.ok(wrote('Paid  SHARMA traders.', 'sharma Traders'));
  assert.ok(wrote('Sharmaji ko diya', 'Sharma'));
  assert.ok(!wrote('Paid Sharmila', 'Sharm'));
  assert.ok(!wrote('paid 5000', '500'));
  assert.ok(!wrote('paid', ''));
});

test('similar ledgers are left for the user to choose', async () => {
  const t = await draft('paid Gupta 500', { party: 'Gupta', amount: '500', amountQuote: '500' });
  assert.equal(t.values.partyGuid, '');
  assert.deepEqual(t.notes.party!.choices!.map((c) => c.name), ['Gupta Steel', 'Gupta Textiles']);
  // Even a full name, when a longer one also fits.
  assert.equal(matchLedgers('Sharma', [led('Sharma'), led('Sharma Traders')]).found.length, 2);
});

test('ledger names match loosely, but then need a check', () => {
  const find = (s: string) => { const r = matchLedgers(s, LEDGERS); return [r.found.map((l) => l.name).join(), r.sure]; };
  assert.deepEqual(find('verma and sons'), ['Verma & Sons Pvt Ltd', true]);
  assert.deepEqual(find('Sharmma'), ['Sharma Traders', false]);
  assert.deepEqual(find('vrema'), ['Verma & Sons Pvt Ltd', false]);
  assert.deepEqual(find('sharm'), ['Sharma Traders', false]);
  assert.deepEqual(find('Mehta'), ['', false]);
  assert.deepEqual(find('...'), ['', false]);
});

test('a name in Hindi script is matched by its spelling, as a suggestion', async () => {
  const t = await draft('शर्मा को 5000 दिए', { party: 'शर्मा', partyLatin: 'Sharma', amount: '5000', amountQuote: '5000' });
  assert.equal(t.values.partyGuid, 'g-Sharma Traders');
  assert.equal(t.notes.party!.from, 'suggested');
});

test('cash or bank is filled in only when there is one', async () => {
  assert.equal((await draft('paid 500 cash', { mode: 'cash' })).values.accountGuid, 'g-Cash');
  const bank = await draft('paid 500 by NEFT', { mode: 'neft' });
  assert.equal(bank.values.accountGuid, '');
  assert.equal(bank.notes.account!.choices!.length, 2);
  // A bank that was named but not found is not replaced by another.
  const one = books({ ledgers: LEDGERS.filter((l) => l.name !== 'HDFC Bank') });
  assert.equal((await draft('paid 500 by NEFT from HDFC', { mode: 'neft', account: 'HDFC' }, one)).values.accountGuid, '');
});

test('a party cannot be a bank, cash or built-in ledger', async () => {
  for (const name of ['Kotak', 'Cash', 'Profit & Loss']) assert.equal((await draft(`paid ${name} 5`, { party: name })).values.partyGuid, '');
});

test('only NEFT references are recorded', async () => {
  const t = await draft('paid by cheque 4455', { mode: 'other', reference: '4455' });
  assert.equal(t.values.neftReference, '');
  assert.match(t.remarks[0], /4455/);
});

test('bills are taken from this party only, up to what is due', async () => {
  const pay = (words: string, bills: string[], amount: string) => draft(words, { party: 'Sharma', bills, amount, amountQuote: amount });
  const two = await pay('Sharma 5500 bills 117, S-9', ['117', 'S-9'], '5500');
  assert.deepEqual(two.values.bills.map((b) => [b.name, b.amount]), [['INV/26-27/0117', '5000.00'], ['S-9', '500.00']]);
  const over = await pay('Sharma 9000 bill S-9', ['S-9'], '9000');
  assert.equal(over.values.bills[0].amount, '1000.00');
  assert.match(over.notes.bills!.text, /more than/);
  assert.match((await pay('Sharma 50 bill 999', ['999'], '50')).notes.bills!.text, /not an open bill/);
  assert.equal(matchBills('7', [{ name: 'INV/117', party: '', due: 1 }]).length, 0);
});

test('dates follow the Tally version', async () => {
  const edu = books({ edition: 'education' });
  assert.equal((await draft('paid', {}, edu)).values.date, '20261202');
  const today = await draft('paid today', { date: '2026-12-10', dateQuote: 'today' }, edu);
  assert.equal(today.notes.date!.from, 'missing');
  assert.equal((await draft('paid today', { date: '2026-02-30', dateQuote: 'today' })).values.date, '20261210');
});

test('other work and unclear direction are declined', async () => {
  for (const kind of ['other', 'unclear', 'delete everything', undefined]) {
    const [t] = await draftTasks({ tasks: [said({ kind })] }, 'bill them 20 coffee', books());
    assert.equal(t.type, null);
  }
});

test('nonsense answers do no harm', async () => {
  for (const a of [null, 'ok', {}, { tasks: 'x' }]) assert.deepEqual(await draftTasks(a, 'x', books()), []);
  const odd = await draftTasks({ tasks: [null, 5, { kind: 'receipt', party: { a: 1 }, bills: [null, {}, 'x'.repeat(9999)], amount: 5 }] }, 'x', books());
  assert.equal(odd.length, 3);
  assert.equal((await draftTasks({ tasks: Array(50).fill(said()) }, 'x', books())).length, 10);
});

// The rest goes through the running service.
const G = 'aaaaaaaa-0000-0000-0000-000000000001';
const KEY = `sk-ant-${'t'.repeat(40)}`;
const GROQ = `gsk_${'t'.repeat(40)}`;
let tally: FakeTally, app: ReturnType<typeof createApp>, base: string, dir: string, seen: string[][], answer: () => unknown;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-web-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  seen = [];
  answer = () => ({ tasks: [] });
  const reader = (id: ProviderId): Reader => ({
    check: async (key) => { if (key.includes('bad')) throw new AiProblem('The AI service did not accept the key.'); },
    read: async (...a) => { seen.push([id, ...a]); return answer(); },
    ask: async (key, job) => { seen.push([id, key, job.content]); return answer(); },
  });
  tally = new FakeTally();
  app = createApp({ tallyPort: await tally.start(), appPort: 0 }, {
    webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, readers: { claude: reader('claude'), groq: reader('groq') },
  });
  base = `http://127.0.0.1:${await app.listen()}`;
});
afterEach(() => { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
async function post(url: string, body: unknown) {
  const r = await fetch(`${base}/api/${url}`, { method: 'POST', headers: { 'x-app-token': app.token }, body: JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}

const status = async () => (await fetch(`${base}/api/status`, { headers: { 'x-app-token': app.token } })).text();
async function use(provider: ProviderId, key: string) {
  await post('settings', { provider });
  return post('assistant/key', { provider, key });
}
const ask = (words: string, provider: ProviderId = 'claude', companyGuid = G) => post('assistant', { companyGuid, words, provider });

test('the AI gets the words and the date, nothing from Tally, and writes nothing', async () => {
  await use('claude', KEY);
  const words = 'Received 500 from Walk-in in cash';
  answer = () => ({ tasks: [said({ kind: 'receipt', quote: words, party: 'Walk-in', amount: '500', amountQuote: '500', mode: 'cash' })] });
  const r = await ask(words);
  const d = localToday();
  assert.deepEqual(seen, [['claude', KEY, words, `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`]]);
  assert.equal(tally.writes.length, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'log.jsonl')) || !fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').includes('Walk-in'));
  // What it filled in goes through the same check and approval as a form filled in by hand.
  const p = await post('entries/prepare', { type: r.body.tasks[0].type, companyGuid: G, ...r.body.tasks[0].values });
  assert.equal(p.body.draft.state, 'review');
  assert.equal(tally.writes.length, 0);
  assert.equal((await post(`entries/${p.body.draft.id}/approve`, { fingerprint: p.body.draft.fingerprint })).body.state, 'posted');
  assert.equal(tally.writes.length, 1);
});

test('nothing goes to the AI without a key, for a company that is not open, or when Tally is not replying', async () => {
  assert.equal((await ask('x')).code, 409);
  await use('claude', KEY);
  assert.equal((await ask('x', 'claude', 'bbbbbbbb-0000-0000-0000-000000000002')).code, 409);
  assert.equal((await ask(' ')).code, 409);
  assert.equal((await ask('x'.repeat(2001))).code, 409);
  tally.frozen = true;
  assert.equal((await ask('x')).code, 503);
  assert.deepEqual(seen, []);
});

test('an AI failure is explained and leaves the rest working', async () => {
  await use('claude', KEY);
  answer = () => { throw new AiProblem('The AI service took too long. Try again.'); };
  const r = await ask('x');
  assert.deepEqual([r.code, r.body.error], [502, 'The AI service took too long. Try again.']);
  answer = () => 'not tasks';
  assert.equal((await ask('x')).code, 409);
});

test('each key is checked, encrypted, never sent back, and can be removed', async () => {
  for (const [id, key] of [['claude', KEY], ['groq', GROQ]] as const) {
    const file = path.join(dir, `ai-key-${id}`);
    assert.equal((await use(id, 'hello')).code, 409);
    assert.equal((await use(id, key.replace('tttt', '-bad'))).code, 502);
    assert.ok(!fs.existsSync(file));
    assert.equal((await use(id, key)).code, 200);
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes(key) && !Buffer.from(raw, 'base64').includes(key));
    assert.equal(await new KeyStore(file).get(), key); // as after a restart
  }
  assert.ok(!/ttttt/.test(await status()));
  await post('assistant/key', { provider: 'claude', key: null });
  assert.deepEqual(JSON.parse(await status()).assistant.providers.map((p: any) => [p.id, p.saved]), [['claude', false], ['groq', true]]);
});

test('a key is never sent to another provider', async () => {
  assert.match((await use('groq', KEY)).body.error, /Claude key/);
  assert.match((await use('claude', GROQ)).body.error, /Groq key/);
  assert.equal((await post('assistant/key', { provider: 'constructor', key: GROQ })).code, 409);
});

test('only the chosen provider is used, with its own key', async () => {
  await post('assistant/key', { provider: 'groq', key: GROQ });
  assert.equal((await ask('x', 'groq')).code, 409); // a saved key alone is not a choice
  await use('claude', KEY);
  await post('settings', { provider: 'groq' });
  await ask('hello', 'groq');
  assert.deepEqual(seen.map((a) => a.slice(0, 3)), [['groq', GROQ, 'hello']]);
  assert.match((await ask('hello', 'claude')).body.error, /provider was changed/); // a page opened before the change
  await post('assistant/key', { provider: 'groq', key: null });
  assert.equal((await ask('hello', 'groq')).code, 409); // no quiet switch to Claude
  assert.equal(seen.length, 1);
});

test('the provider and the Tally version are saved without disturbing each other', async () => {
  await post('settings', { edition: 'full' });
  await post('settings', { provider: 'groq' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), { edition: 'full', provider: 'groq' });
  await post('settings', { edition: 'education' });
  assert.equal(JSON.parse(await status()).assistant.provider, 'groq');
  assert.equal((await post('settings', { provider: 'other' })).code, 409);
});

/** Runs a real connector, with the internet replaced by one canned reply. */
async function online<T>(reply: () => Response, job: () => Promise<T>) {
  const real = globalThis.fetch;
  const sent: { url: string; headers: Headers; body: any }[] = [];
  globalThis.fetch = (async (url: any, o: any) => { sent.push({ url: String(url), headers: new Headers(o.headers), body: o.body && JSON.parse(o.body) }); return reply(); }) as typeof fetch;
  try { return { result: await job().catch((e) => e), sent }; } finally { globalThis.fetch = real; }
}
const json = (body: unknown, code = 200, headers = {}) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json', ...headers } });
const groqSays = (content: unknown, finish_reason = 'stop') => () => json({ choices: [{ finish_reason, message: { role: 'assistant', content } }] });
const readGroq = () => PROVIDERS.groq!.reader.read(GROQ, 'Paid Sharma 500', '2026-12-10');

test('Groq is asked for an exact format, at its own address only', async () => {
  process.env.GROQ_BASE_URL = 'https://example.test';
  try {
    const { result, sent } = await online(groqSays('{"tasks":[]}'), readGroq);
    assert.deepEqual(result, { tasks: [] });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(sent[0].headers.get('authorization'), `Bearer ${GROQ}`);
    assert.equal(sent[0].body.response_format.json_schema.strict, true);
    assert.match(sent[0].body.messages[1].content, /Thursday, 2026-12-10[^]*Paid Sharma 500/);
    const check = await online(() => json({ data: [{ id: 'openai/gpt-oss-120b' }] }), () => PROVIDERS.groq!.reader.check(GROQ));
    assert.equal(check.result, undefined);
    assert.deepEqual(check.sent.map((s) => s.url), ['https://api.groq.com/openai/v1/models']);
    assert.match((await online(() => json({ data: [{ id: 'other' }] }), () => PROVIDERS.groq!.reader.check(GROQ))).result.message, /not allowed/);
  } finally { delete process.env.GROQ_BASE_URL; }
});

test('Groq failures are explained once, without repeating what was sent', async () => {
  const fail = (code: number, headers = {}) => () => json({ error: { message: 'Paid Sharma 500', type: 'x' } }, code, headers);
  for (const [reply, message] of [
    [fail(401), /did not accept the key/], [fail(403), /not allowed/], [fail(404), /not allowed/], [fail(413), /too long/], [fail(400), /could not accept/],
    [fail(429, { 'retry-after': '7' }), /in 7 seconds/], [fail(429, { 'retry-after': '600' }), /10 minutes/], [fail(429), /Wait a minute/],
    [fail(498), /has a problem/], [fail(503), /has a problem/], [() => { throw new TypeError('offline'); }, /could not be reached/],
    [groqSays('{"tasks":[', 'length'), /did not finish/], [groqSays(null), /did not finish/], [groqSays('sorry'), /could not be read/], [() => json({}), /did not finish/],
  ] as [() => Response, RegExp][]) {
    const { result, sent } = await online(reply, readGroq);
    assert.ok(result instanceof AiProblem, String(message));
    assert.match(result.message, message);
    assert.doesNotMatch(result.message, /Sharma/);
    assert.equal(sent.length, 1);
  }
});
