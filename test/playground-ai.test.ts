// The Playground's "Ask the AI" node (docs/PLAYGROUND_PLAN.md, phase 5): the reconciliation agent's privacy rules (test/agent.test.ts), run
// through a workflow. The AI is asked only when the person agreed for that run, only with a provider that uses tools and its key, only about
// the statement lines that reach the node, each with long numbers hidden; never about an entry in Tally or a line settled before it. What it
// says is checked by the app and low confidence; nothing it typed or searched for is kept or returned; at most 20 lines a run; a provider's
// failure stops the asking without a retry. Nothing reaches Tally and no reconciliation is recorded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { AiProblem, type AgentChat, type AgentJob, type Reader } from '../server/assistant/reader.ts';
import { guessColumns } from '../server/bank/lines.ts';
import { MAX_ITEMS } from '../server/reconcile/agent.ts';
import { template, validate, type Workflow } from '../server/playground/workflow.ts';
import { FakeTally } from './fake-tally.ts';

/** The built-in template with "Ask the AI" after its last category: only what nothing else settled reaches it. */
function withAi(): Workflow {
  const t = template();
  return {
    ...t,
    nodes: [...t.nodes, { id: 'ai', type: 'ai' }],
    edges: [...t.edges.map((e) => (e.from === 'pending' && e.port === 'nothing' ? { ...e, to: 'ai' } : e)), { from: 'ai', port: 'found', to: 'end' }, { from: 'ai', port: 'nothing', to: 'end' }],
  };
}

test('a workflow asks the AI in one place only, and its answer may only lead to an End', () => {
  const w = withAi();
  assert.deepEqual(validate(w).problems, []);
  const two = { ...w, nodes: [...w.nodes, { id: 'ai-2', type: 'ai' }], edges: [...w.edges.map((e) => (e.from === 'ai' && e.port === 'nothing' ? { ...e, to: 'ai-2' } : e)), { from: 'ai-2', port: 'found', to: 'end' }, { from: 'ai-2', port: 'nothing', to: 'end' }] };
  assert.match(validate(two).problems.join(' '), /ask the AI in one place only/);
  const onward = { ...w, edges: w.edges.map((e) => (e.from === 'ai' && e.port === 'found' ? { ...e, to: 'tie' } : e)) };
  assert.match(validate(onward).problems.join(' '), /"ai" \(Ask the AI\): "found" must lead to an End/);
});

test('Ask the AI through a Playground run: only when agreed, only the lines that reach it, checked, low confidence, and nothing kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-playground-ai-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  const sent: AgentJob[] = [];
  let failAfter = Infinity;
  const base = { check: async () => {}, read: async () => ({ tasks: [] }), ask: async () => ({}) };
  // The AI searches for words of its own, then answers with a ledger and words of its own: none of them may be kept or shown.
  const groq = { ...base, model: 'Pretend Model', agent: (_k: string, job: AgentJob): AgentChat => {
    sent.push(job);
    let turn = 0;
    return { async send() {
      if (sent.length > failAfter) throw new AiProblem('Groq says too many requests.');
      turn++;
      if (turn === 1) return { calls: [{ id: 'a', name: 'find_ledgers', input: { words: 'ZEBRAWORDS' } }] };
      return { calls: [{ id: 'b', name: 'answer', input: { action: 'new_voucher', ledger: 'Walk-in', bills: [], entry: null, options: [], why: 'QUAGGATEXT' } }] };
    } };
  } } as unknown as Reader;
  const tally = new FakeTally();
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, playground: true, readers: { claude: base as unknown as Reader, groq } });
  const url = `http://127.0.0.1:${await app.listen()}`;
  const call = async (u: string, body?: unknown) => {
    const r = await fetch(`${url}/api/${u}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any, text: '' };
  };
  const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`, WALKIN = `${G}-4`;
  try {
    await call('settings', { edition: 'full' });
    tally.bill('INV-141', 'Sharma Traders', '12000.00', '20261101');
    tally.bill('INV-142', 'Sharma Traders', '11600.00', '20261102');
    tally.save(tally.co, { date: '20261201', vouchertypename: 'Receipt', narration: 'Receipt', allledgerentries: [{ ledgername: 'City Bank', amount: '-5000.00' }, { ledgername: 'Sharma Traders', amount: '5000.00' }] });
    tally.save(tally.co, { date: '20261209', vouchertypename: 'Payment', narration: 'Payment', allledgerentries: [{ ledgername: 'City Bank', amount: '777.00' }, { ledgername: 'Walk-in', amount: '-777.00' }] });
    const rows = [
      ['01/12/2026', 'NEFT CR-HDFC0001-SHARMA TRADERS-OUR CO-UTR1', '', '5000.00', '105000.00'], // exact match: never sent
      ['02/12/2026', 'UPI/412345678901/MR OKAPI SHOP/XYZZY', '450.00', '', '104550.00'], // nothing settles it: reaches the AI
      ['05/12/2026', 'NEFT CR-HDFC0001-SHARMA TRADERS-OUR CO-UTR2', '', '23600.00', '128150.00'], // settles both bills: never sent
      ['06/12/2026', 'SMS ALERT CHG 998877665544', '11.80', '', '128138.20'], // nor this one
    ];
    const statement = { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 };
    const workflow = withAi();

    // Not agreed: the AI is not asked, and the lines go on through "found nothing", left for the person.
    const plain = await call('playground/run', { ...statement, workflow, provider: 'groq' });
    assert.equal(plain.code, 200, JSON.stringify(plain.body));
    assert.equal(sent.length, 0, 'nothing sent without agreeing for this run');
    assert.equal(plain.body.ai, null);
    const row4 = plain.body.items.find((it: any) => it.id === 'row:3');
    assert.deepEqual([row4.group, row4.path.at(-2)], ['unsure', 'ai']);
    assert.ok(row4.found.trail.some((s: any) => /Not asked: the run was started without asking the AI/.test(s.text)));

    // Agreed, but no key yet; then a provider that cannot use tools: refused before anything is read or sent.
    assert.match((await call('playground/run', { ...statement, workflow, ask: true, provider: 'groq' })).body.error, /Choose an AI provider/);
    await call('settings', { provider: 'claude' });
    await call('assistant/key', { provider: 'claude', key: 'sk-ant-' + 'k'.repeat(40) });
    assert.match((await call('playground/run', { ...statement, workflow, ask: true, provider: 'claude' })).body.error, /works with Claude or Groq, which can use tools/);
    await call('settings', { provider: 'groq' });
    await call('assistant/key', { provider: 'groq', key: 'gsk_' + 'k'.repeat(40) });
    assert.match((await call('playground/run', { ...statement, workflow, ask: true, provider: 'claude' })).body.error, /provider was changed/, 'only the provider the person chose');
    assert.equal(sent.length, 0);

    // Agreed, with Groq: only the two lines nothing else settled, each with long numbers hidden and no other line in it.
    const r = await fetch(`${url}/api/playground/run`, { method: 'POST', headers: { 'x-app-token': app.token }, body: JSON.stringify({ ...statement, workflow, ask: true, provider: 'groq', watch: 'watch-ai-run-1' }) });
    const text = await r.text();
    assert.equal(r.status, 200, text);
    const asked = JSON.parse(text);
    assert.equal(sent.length, 2, 'only the lines that reached "Ask the AI"');
    const [okapi, sms] = sent.map((j) => j.content);
    assert.match(okapi, /OKAPI SHOP/);
    assert.match(sms, /SMS ALERT/);
    for (const c of [okapi, sms]) {
      assert.ok(!/412345678901|998877665544/.test(c), 'long numbers hidden');
      assert.ok(!/SHARMA|UTR/.test(c), 'no other line, and nothing settled before it');
    }
    assert.ok(!sent.some((j) => j.content.includes('777')), 'an entry in Tally is never sent');
    assert.deepEqual(asked.ai, { model: 'Pretend Model', asked: 2, stopped: '' });
    const it = asked.items.find((x: any) => x.id === 'row:3');
    assert.deepEqual([it.group, it.confidence, it.method, it.proposal], ['suggested', 'low', 'agent:groq', { action: 'post', type: 'Payment', counterGuid: WALKIN, bills: [] }]);
    assert.match(it.reason, /^Suggested by Pretend Model, checked by the app/);
    assert.deepEqual(it.path.slice(-2), ['ai', 'end']);
    assert.ok(it.differs.length, 'the built-in Reconcile does not ask the AI, so the item differs from it');
    assert.equal(asked.items.find((x: any) => x.id === 'row:4').category, 'lump', 'settled by bills before the AI, as before');

    // Nothing the AI typed or searched for, and no narration, in the reply, the progress, the log or the database; nothing in Tally.
    const progress = JSON.stringify((await call('playground/progress?watch=watch-ai-run-1')).body.progress);
    assert.equal(JSON.parse(progress).asked, 2);
    // Every file the app wrote (its log, settings, keys, database), as bytes.
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
    assert.ok(files.length > 2);
    const kept = [text, progress, ...files.map((f) => fs.readFileSync(path.join(f.parentPath, f.name)).toString('latin1'))];
    for (const k of kept) for (const word of ['ZEBRAWORDS', 'QUAGGATEXT', 'OKAPI', 'XYZZY']) assert.ok(!k.includes(word), `${word} is not kept or returned`);
    assert.deepEqual((await call(`reconcile/runs?company=${G}&bank=${BANK}`)).body.runs, [], 'no reconciliation recorded');
    assert.equal(tally.writes.length, 0, 'nothing reaches Tally');

    // At most 20 lines a run; a provider's failure stops the asking for the rest of the run, without trying again.
    let balance = 100000;
    const many = Array.from({ length: MAX_ITEMS + 3 }, (_, i) => { balance -= 300 + i; return [`${String(3 + Math.floor(i / 2)).padStart(2, '0')}/12/2026`, `UPI/MR OKAPI SHOP ${i}`, `${300 + i}.00`, '', `${balance}.00`]; });
    sent.length = 0;
    const lots = await call('playground/run', { ...statement, rows: many, workflow, ask: true, provider: 'groq' });
    assert.equal(lots.code, 200, JSON.stringify(lots.body));
    assert.equal(sent.length, MAX_ITEMS);
    assert.equal(lots.body.items.filter((x: any) => x.found?.trail.some((s: any) => /at most 20 lines are asked in one run/.test(s.text))).length, 3);
    sent.length = 0;
    failAfter = 2;
    const failing = await call('playground/run', { ...statement, rows: many, workflow, ask: true, provider: 'groq' });
    assert.equal(failing.code, 200, JSON.stringify(failing.body));
    assert.equal(sent.length, 3, 'two answered, the third failed, none after it, and nothing asked twice');
    assert.equal(failing.body.ai.stopped, 'Groq says too many requests.');
    assert.equal(failing.body.items.filter((x: any) => x.method === 'agent:groq').length, 2);
  } finally { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
