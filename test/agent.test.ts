// The reconciliation agent (server/reconcile/agent.ts), with a pretend AI that follows a script: what it may see, how its answer is
// checked, and its limits. Then "Ask the AI" through the web service on the pretend Tally.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { explain, type AgentCall, type AgentChat, type AgentJob, type Reader } from '../server/assistant/reader.ts';
import { guessColumns, type Line } from '../server/bank/lines.ts';
import type { Item, Loaded } from '../server/reconcile/graph.ts';
import { askAgent, itemFrom, jobFor, MAX_CALLS, runTool, type Context } from '../server/reconcile/agent.ts';
import type { Book } from '../server/reconcile/match.ts';
import type { Ledger } from '../server/tally/client.ts';
import { FakeTally } from './fake-tally.ts';

const ledger = (guid: string, name: string, over: Partial<Ledger> = {}) => ({ guid, name, group: 'Sundry Debtors', billWise: false, balance: 0, kind: 'other', builtIn: '', names: [name], opening: null, dutyHead: '', alterId: 1, openingBills: false, ...over }) as Ledger;
const LEDGERS = [ledger('bank', 'City Bank', { kind: 'bank', group: 'Bank Accounts' }), ledger('cash', 'Cash', { kind: 'cash', group: 'Cash-in-Hand' }),
  ledger('sharma', 'Sharma Traders', { billWise: true }), ledger('rent', 'Office Rent', { group: 'Indirect Expenses' })];
const entry = (guid: string, date: string, rupees: number): Book => ({ guid, masterId: 1, type: 'Receipt', number: '7', date, paise: rupees * 100, direction: 'in', others: ['Sharma Traders'], narration: '', numbers: [], bankDate: '' });
const line: Line = { row: 4, date: '20261205', narration: 'NEFT CR-HDFC0001234567-SHARMA TRADERS-XYZZY', reference: '', paise: 2360000, direction: 'in', balance: null };
const loaded = { lines: [line], ledgers: LEDGERS, bank: LEDGERS[0], suggested: [], periodTo: '20261231', payable: [],
  book: [entry('e-near', '20261203', 23500), entry('e-far', '20261101', 23600)],
  receivable: [{ name: 'INV-141', party: 'Sharma Traders', due: 1200000 }, { name: 'INV-142', party: 'Sharma Traders', due: 1160000 }, { name: 'INV-150', party: 'Sharma Traders', due: 5000000 }] } as Loaded;
const ctx = (over: Partial<Context> = {}): Context => ({ line, loaded, learned: new Map(), claimed: new Set(), ...over });
const unsure: Item = { id: 'row:4', row: 4, guid: null, group: 'unsure', category: 'unknown', proposal: null, confidence: null, method: '', reason: '', evidence: '', alternatives: [] };

/** A pretend AI: each turn returns the next calls of the script, and everything it was sent is kept. */
function scripted(turns: Omit<AgentCall, 'id'>[][]) {
  const sent: unknown[] = [];
  let n = 0;
  const chat: AgentChat = { async send(next) { sent.push(next); const calls = turns[Math.min(n, turns.length - 1)] ?? []; n++; return { calls: calls.map((c, i) => ({ id: `c${n}-${i}`, ...c })) }; } };
  return { chat, sent, turns: () => n };
}
const answer = (input: object) => ({ name: 'answer', input: { action: 'not_sure', ledger: null, bills: [], entry: null, options: [], ...input } });

test('the agent is sent the line with long numbers hidden, and nothing else until it asks', () => {
  const job: AgentJob = jobFor(line);
  assert.match(job.content, /05-12-2026, money into the bank, ₹23600\.00/);
  assert.ok(job.content.includes('NEFT CR-HDFC#-SHARMA TRADERS-XYZZY'), job.content);
  assert.ok(!job.content.includes('1234567'), 'no long numbers');
  assert.deepEqual(job.tools.map((t) => t.name), ['find_ledgers', 'past_choices', 'open_bills', 'bill_combinations', 'entries_near', 'answer']);
  for (const t of job.tools) assert.equal((t.schema as any).additionalProperties, false, `${t.name}: strict schemas need it`);
});

test('the tools read only what the run holds, check their input, and do the arithmetic', () => {
  const run = (name: string, input: unknown) => JSON.parse(runTool(ctx(), { id: 'x', name, input }));
  assert.deepEqual(run('find_ledgers', { words: 'SHARMA TRADERS' }).ledgers, [{ name: 'Sharma Traders', kind: 'party with bills' }]);
  assert.match(run('find_ledgers', undefined).error, /Give the words/);
  assert.match(run('open_bills', { ledger: 'Sharma Pvt' }).error, /No ledger of that name/);
  assert.deepEqual(run('bill_combinations', { ledger: 'sharma traders' }).add_up[0].bills, [{ bill: 'INV-141', amount: '12000.00' }, { bill: 'INV-142', amount: '11600.00' }]);
  assert.deepEqual(run('entries_near', {}).entries.map((e: any) => [e.id, e.amount]), [['E1', '23500.00']], 'within 5% and 10 days only');
  assert.deepEqual(JSON.parse(runTool(ctx({ claimed: new Set(['e-near']) }), { id: 'x', name: 'entries_near', input: {} })).entries, [], 'not one another line already points at');
  const learned = new Map([['in|sharma traders', [{ ledgerGuid: 'sharma', ledgerName: 'Sharma Traders', type: 'Receipt', times: 4, tally: 0, sure: 1 } as any]], ['out|sharma traders', [{ ledgerGuid: 'rent', ledgerName: 'Office Rent', times: 9 } as any]]]);
  assert.deepEqual(JSON.parse(runTool(ctx({ learned }), { id: 'x', name: 'past_choices', input: { words: 'sharma' } })).choices, [{ payee_words: 'sharma traders', ledger: 'Sharma Traders', times: 4 }], 'this direction only');
  assert.match(run('delete_voucher', {}).error, /No such tool/);
});

test('a lump sum: the AI names the bills, the app works out the amounts and says why from what it checked', async () => {
  const ai = scripted([[{ name: 'find_ledgers', input: { words: 'SHARMA' } }], [{ name: 'bill_combinations', input: { ledger: 'Sharma Traders' } }], [answer({ action: 'new_voucher', ledger: 'Sharma Traders', bills: ['INV-142', 'INV-141'] })]]);
  const r = await askAgent(ai.chat, ctx());
  const it = itemFrom(unsure, ctx(), r, 'groq', 'GPT-OSS 120B on Groq');
  assert.deepEqual([it.group, it.category, it.confidence, it.method], ['suggested', 'lump', 'low', 'agent:groq']);
  assert.deepEqual(it.proposal, { action: 'post', type: 'Receipt', counterGuid: 'sharma', bills: [{ name: 'INV-141', paise: 1200000 }, { name: 'INV-142', paise: 1160000 }] });
  assert.equal(it.reason, 'Suggested by GPT-OSS 120B on Groq, checked by the app: Sharma Traders: bills INV-141 + INV-142 are open and come to the amount.');
  assert.match(it.evidence, /looked at find_ledgers, bill_combinations/);
  assert.ok(!JSON.stringify(it).includes('XYZZY') && !JSON.stringify(it).includes('SHARMA'), 'nothing the AI typed or the narration said is kept');
  assert.deepEqual((ai.sent[1] as any).results.length, 1, 'the tool result went back');
});

test('what the AI makes up is not kept: a ledger not in the company, an entry it was not shown, bills that do not add up', async () => {
  const one = async (a: object) => itemFrom(unsure, ctx(), await askAgent(scripted([[answer(a)]]).chat, ctx()), 'claude', 'Claude Opus 5.5');
  let it = await one({ action: 'new_voucher', ledger: 'Sharma Pvt Ltd' });
  assert.deepEqual([it.group, it.proposal], ['unsure', null]);
  assert.match(it.reason, /a ledger that is not in the company/);
  it = await one({ action: 'same_as_entry', entry: 'E9' });
  assert.match(it.reason, /an entry it was not shown/);
  it = await one({ action: 'same_as_entry', entry: 'E1' });
  assert.deepEqual(it.proposal, { action: 'clear', guid: 'e-near' });
  it = await one({ action: 'new_voucher', ledger: 'Sharma Traders', bills: ['INV-150', 'INV-141'] });
  assert.deepEqual((it.proposal as any).bills, [], 'on account');
  assert.match(it.reason, /do not come to this amount, so on account/);
  it = await one({ action: 'new_voucher', ledger: 'Sharma Traders', bills: ['INV-150'] });
  assert.deepEqual([it.category, (it.proposal as any).bills], ['part', [{ name: 'INV-150', paise: 2360000 }]], 'part of one bigger bill: the amount is the line\'s');
  it = await one({ action: 'new_voucher', ledger: 'Office Rent', bills: ['INV-141'] });
  assert.match(it.reason, /not every bill it named is open/);
  it = await one({ action: 'not_sure', options: ['Office Rent', 'Nobody', 'Cash'] });
  assert.deepEqual([it.group, it.alternatives.map((a: any) => [a.proposal.type, a.proposal.counterGuid])], ['unsure', [['Receipt', 'rent'], ['Contra', 'cash']]], 'only ledgers in the company');
});

test('the agent\'s limits: asked once to answer, at most six tools, sixty seconds', async () => {
  let ai = scripted([[], []]);
  let r = await askAgent(ai.chat, ctx());
  assert.deepEqual([r.answer, r.stop, ai.turns()], [null, 'it gave no answer', 2]);
  assert.match((ai.sent[1] as any).text, /Call the answer tool now/);

  ai = scripted([[{ name: 'find_ledgers', input: { words: 'a' } }]]);
  r = await askAgent(ai.chat, ctx());
  assert.equal(r.answer, null);
  assert.equal(r.used.length, MAX_CALLS, 'tools after the sixth are not run');
  assert.match(JSON.stringify(ai.sent.at(-1)), /No more tools: call answer now/);

  let clock = 0;
  ai = scripted([[{ name: 'entries_near', input: {} }], [answer({ action: 'same_as_entry', entry: 'E1' })]]);
  const slow: AgentChat = { send: async (n) => { clock += 61_000; return ai.chat.send(n); } };
  r = await askAgent(slow, ctx(), () => clock);
  assert.deepEqual([r.answer, r.stop], [null, 'it took too long']);
});

test('Ask the AI through the web service: only the lines asked about, only with a provider that uses tools, recorded and reviewed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-agent-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  const sent: AgentJob[] = [];
  const base = { check: async () => {}, read: async () => ({ tasks: [] }), ask: async () => ({}) };
  const withAgent = { ...base, model: 'Pretend Model', agent: (_k: string, job: AgentJob) => { sent.push(job); return scripted([[{ name: 'find_ledgers', input: { words: 'walk' } }], [answer({ action: 'new_voucher', ledger: 'Walk-in' })]]).chat; } } as unknown as Reader;
  const tally = new FakeTally();
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, readers: { claude: base as unknown as Reader, groq: withAgent } });
  const url = `http://127.0.0.1:${await app.listen()}`;
  const call = async (u: string, body?: unknown) => {
    const r = await fetch(`${url}/api/${u}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any };
  };
  const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`, WALKIN = `${G}-4`;
  try {
    await call('settings', { edition: 'full' });
    const rows = [['02/12/2026', 'UPI/412345678901/MR WALK SHOP/XYZZY', '450.00', '', '99550.00'], ['02/12/2026', 'SMS ALERT CHG', '11.80', '', '99538.20']];
    const body = { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 };
    const r = await call('reconcile/start', body);
    assert.equal(r.code, 200, JSON.stringify(r.body));
    const ids = { companyGuid: G, bankGuid: BANK, runId: r.body.runId };
    assert.deepEqual(r.body.items.map((it: any) => it.group), ['unsure', 'unsure']);

    assert.match((await call('reconcile/ask', { ...ids, provider: 'groq', ids: ['row:2'] })).body.error, /Choose an AI provider/, 'no key yet');
    await call('settings', { provider: 'claude' });
    await call('assistant/key', { provider: 'claude', key: 'sk-ant-' + 'k'.repeat(40) });
    assert.match((await call('reconcile/ask', { ...ids, provider: 'claude', ids: ['row:2'] })).body.error, /works with Claude or Groq, which can use tools/, 'a provider without tools is not used');
    await call('settings', { provider: 'groq' });
    await call('assistant/key', { provider: 'groq', key: 'gsk_' + 'k'.repeat(40) });
    assert.match((await call('reconcile/ask', { ...ids, provider: 'claude', ids: ['row:2'] })).body.error, /provider was changed/);

    const a = await call('reconcile/ask', { ...ids, provider: 'groq', ids: ['row:2', 'row:99'] });
    assert.equal(a.code, 200, JSON.stringify(a.body));
    assert.equal(sent.length, 1, 'only the line asked about');
    assert.ok(!sent[0].content.includes('412345678901') && !sent[0].content.includes('SMS ALERT'), 'long numbers hidden, other lines not sent');
    const [it] = a.body.items;
    assert.deepEqual([it.id, it.group, it.confidence, it.method, it.proposal], ['row:2', 'suggested', 'low', 'agent:groq', { action: 'post', type: 'Payment', counterGuid: WALKIN, bills: [] }]);
    assert.equal(tally.writes.length, 0, 'asking changes nothing in Tally');

    const trail = (await call(`reconcile/trail?run=${r.body.runId}&company=${G}&bank=${BANK}`)).body.trail;
    const agentStep = trail.find((t: any) => t.method === 'agent:groq');
    assert.match(agentStep.evidence, /^Pretend Model; looked at find_ledgers: Walk-in is a ledger in the company/);
    assert.ok(!JSON.stringify(trail).includes('XYZZY') && !JSON.stringify(trail).includes('walk'), 'nothing from the narration or the AI\'s words is kept');

    // The review is recorded against what the agent suggested.
    assert.equal((await call('reconcile/review', { ...ids, decisions: [{ id: 'row:2', choice: 'accept', proposal: it.proposal }] })).code, 200);
    const after = (await call(`reconcile/trail?run=${r.body.runId}&company=${G}&bank=${BANK}`)).body.trail.filter((t: any) => t.item === 'row:2').map((t: any) => t.decision);
    assert.deepEqual(after, ['suggested', 'suggested', 'accepted']);
    assert.match((await call('reconcile/ask', { ...ids, provider: 'groq', ids: ['row:3'] })).body.error, /no longer open/, 'not after the review');
  } finally { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a provider\'s short limit part-way: what was answered is kept, the wait is passed on, and asking about the rest goes on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-agent-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  let calls = 0, wait = 6;
  const base = { check: async () => {}, read: async () => ({ tasks: [] }), ask: async () => ({}) };
  // The second line hits Groq's limit once, as its free plan does after a few lines a minute.
  const limited = { ...base, model: 'Pretend Model', agent: () => {
    calls++;
    if (calls === 2) return { send: async () => { throw explain('Groq', 429, wait); } };
    return scripted([[answer({ action: 'new_voucher', ledger: 'Walk-in' })]]).chat;
  } } as unknown as Reader;
  const tally = new FakeTally();
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, readers: { claude: base as unknown as Reader, groq: limited } });
  const url = `http://127.0.0.1:${await app.listen()}`;
  const call = async (u: string, body?: unknown) => {
    const r = await fetch(`${url}/api/${u}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any };
  };
  const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`;
  try {
    await call('settings', { edition: 'full', provider: 'groq' });
    await call('assistant/key', { provider: 'groq', key: 'gsk_' + 'k'.repeat(40) });
    const rows = [['02/12/2026', 'UPI/MR WALK SHOP/A', '450.00', '', '99550.00'], ['02/12/2026', 'UPI/MR WALK SHOP/B', '460.00', '', '99090.00'], ['02/12/2026', 'UPI/MR WALK SHOP/C', '470.00', '', '98620.00']];
    const r = await call('reconcile/start', { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 });
    const ids = { companyGuid: G, bankGuid: BANK, runId: r.body.runId };
    const all = ['row:2', 'row:3', 'row:4'];

    const first = (await call('reconcile/ask', { ...ids, provider: 'groq', ids: all })).body;
    assert.deepEqual([first.items.map((it: any) => it.id), first.wait, first.asked], [['row:2'], 6, 3]);
    assert.match(first.problem, /reached its limit\. Try again in 6 seconds\. The first was answered\./);
    // The page waits, then asks about the ones not answered: this time all go through.
    const rest = (await call('reconcile/ask', { ...ids, provider: 'groq', ids: all.filter((id) => id !== 'row:2') })).body;
    assert.deepEqual([rest.items.map((it: any) => it.id), rest.wait, rest.problem], [['row:3', 'row:4'], 0, '']);

    // A long wait is not waited out by the page: it is only said.
    calls = 1; wait = 300;
    const r2 = await call('reconcile/start', { companyGuid: G, bankGuid: BANK, rows: [rows[0]], columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 });
    const long = (await call('reconcile/ask', { companyGuid: G, bankGuid: BANK, runId: r2.body.runId, provider: 'groq', ids: ['row:2'] })).body;
    assert.deepEqual([long.items.length, long.wait], [0, 0]);
    assert.match(long.problem, /Try again in about 5 minutes/);
    assert.equal(tally.writes.length, 0);
  } finally { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('every step is followed live and kept with the run: times, tools, counts and tokens, but never what the AI typed or searched for', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-agent-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  const base = { check: async () => {}, read: async () => ({ tasks: [] }), ask: async () => ({}) };
  // The AI searches for words of its own, then answers with a ledger and words of its own: none of them may be kept.
  const groq = { ...base, model: 'Pretend Model', agent: () => {
    let turn = 0;
    return { async send() {
      turn++;
      const usage = { input: 500 * turn, output: 30 };
      if (turn === 1) return { usage, calls: [{ id: 'a', name: 'find_ledgers', input: { words: 'ZEBRAWORDS' } }] };
      return { usage, calls: [{ id: 'b', name: 'answer', input: { action: 'new_voucher', ledger: 'Walk-in', bills: [], entry: null, options: [], why: 'QUAGGATEXT' } }] };
    } } as AgentChat;
  } } as unknown as Reader;
  const tally = new FakeTally();
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, readers: { claude: base as unknown as Reader, groq } });
  const url = `http://127.0.0.1:${await app.listen()}`;
  const call = async (u: string, body?: unknown) => {
    const r = await fetch(`${url}/api/${u}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any };
  };
  const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`;
  try {
    await call('settings', { edition: 'full', provider: 'groq' });
    await call('assistant/key', { provider: 'groq', key: 'gsk_' + 'k'.repeat(40) });
    const rows = [['02/12/2026', 'UPI/MR OKAPI SHOP/A', '450.00', '', '99550.00']];
    const r = await call('reconcile/start', { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2, watch: 'watch-start-1' });
    const ids = { companyGuid: G, bankGuid: BANK, runId: r.body.runId };

    // Live: the workflow's fixed steps in order, each timed.
    const started = (await call('reconcile/live?watch=watch-start-1&since=0')).body.steps;
    assert.deepEqual(started.map((s: any) => s.step), ['Read Tally', 'Placed lines', 'Read open bills', 'Exact matches', 'Worked out the rest', 'Checked every suggestion', 'Nothing found', 'Waiting for your review']);
    assert.ok(started.every((s: any) => s.kind === 'workflow' && s.ms >= 0 && s.n > 0));
    assert.deepEqual((await call(`reconcile/live?watch=watch-start-1&since=${started.at(-1).n}`)).body.steps, [], 'only what is new since the last read');
    assert.deepEqual((await call('reconcile/live?watch=someone-elses&since=0')).body.steps, [], 'another watch sees nothing of this one');
    assert.match((await call('reconcile/live?watch=a&since=0')).body.error, /Nothing to follow/, 'a watch token must look like one');

    await call('reconcile/ask', { ...ids, provider: 'groq', ids: ['row:2'], watch: 'watch-ask-1' });
    const asked = (await call('reconcile/live?watch=watch-ask-1&since=0')).body.steps;
    assert.deepEqual(asked.map((s: any) => s.tool ? `${s.step}:${s.tool}` : s.step), ['Asked', 'Thinking', 'Tool:find_ledgers', 'Thinking', 'Done']);
    assert.ok(asked.every((s: any) => s.kind === 'ai' && s.row === 2 && s.provider === 'groq' && s.model === 'Pretend Model'));
    assert.deepEqual([asked[1].tokensIn, asked[1].tokensOut, asked[3].tokensIn], [500, 30, 1000]);
    assert.equal(asked[2].count, 0);
    assert.match(asked[2].words, /ZEBRAWORDS/, 'the screen may show what it searched for while it runs');

    // Kept: the same steps, without the words, in the run and in the company's AI activity.
    const kept = (await call(`reconcile/steps?company=${G}&bank=${BANK}&run=${ids.runId}`)).body.steps;
    assert.equal(kept.length, started.length + asked.length);
    assert.deepEqual(kept.filter((s: any) => s.kind === 'ai').map((s: any) => s.tokensIn), [null, 500, null, 1000, null]);
    const all = JSON.stringify(kept) + JSON.stringify((await call(`reconcile/ai-log?company=${G}`)).body);
    for (const never of ['ZEBRAWORDS', 'QUAGGATEXT', 'OKAPI', 'words']) assert.ok(!all.includes(never), `${never} is not kept`);
    assert.equal((await call(`reconcile/ai-log?company=${G}`)).body.steps.length, asked.length);
    assert.deepEqual((await call(`reconcile/ai-log?company=${G}-other`)).body.steps, [], 'another company has none');
    assert.equal(tally.writes.length, 0);
  } finally { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
