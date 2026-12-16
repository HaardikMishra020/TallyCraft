// The bank import learning from the person's own decisions: how sure it gets, how corrections and time pull it back, the database file,
// and learning only from lines Tally confirmed. Narrations here are made up.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { guessColumns, type Line } from '../server/bank/lines.ts';
import { entryBody, keyOf, suggest, type Facts } from '../server/bank/suggest.ts';
import { Knowledge, type NewDecision } from '../server/knowledge/db.ts';
import { effective, fit, learned, learnedKey, trustOf, type Decision } from '../server/knowledge/learn.ts';
import type { Ledger } from '../server/tally/client.ts';
import { FakeTally } from './fake-tally.ts';

const DAY = 864e5, NOW = Date.UTC(2026, 11, 12);
let n = 0;
const dec = (ledger: string, over: Partial<Decision> = {}): Decision => ({
  id: ++n, at: NOW - (100 - n) * 60_000, source: 'posted', undoes: null, key: 'PETROL PUMP', direction: 'out', type: 'Payment',
  ledgerGuid: `g-${ledger}`, ledgerName: ledger, suggestedGuid: '', suggestedHow: '', paise: 150000, day: 5, entryDate: '20261205', sureEnough: false, ...over,
});
const top = (list: Decision[], now = NOW) => learned(list, now).get(learnedKey('out', 'PETROL PUMP')) ?? [];

test('one choice is suggested, three in a row are sure, and a correction takes that away at once', () => {
  const first = [dec('Vehicle')];
  assert.equal(top(first)[0].sure.toFixed(2), '0.67');
  const three = [...first, dec('Vehicle', { suggestedGuid: 'g-Vehicle' }), dec('Vehicle', { suggestedGuid: 'g-Vehicle' })];
  assert.deepEqual([top(three)[0].streak, top(three)[0].sure >= 0.7], [3, true]);
  const two = three.slice(0, 2);
  assert.equal(top(two)[0].streak, 2, 'two choices are not enough');
  const corrected = [...three, dec('Fuel', { suggestedGuid: 'g-Vehicle' })];
  const [a, b] = top(corrected);
  assert.equal(a.ledgerName, 'Vehicle');
  assert.equal(a.streak, 0);
  assert.ok(a.sure < 0.6 && b.sure < 0.6, `neither is sure after a change of mind: ${a.sure} ${b.sure}`);
  let back = corrected;
  for (let i = 0; i < 5; i++) back = [...back, dec('Fuel', { suggestedGuid: 'g-Fuel' })];
  assert.deepEqual([top(back)[0].ledgerName, top(back)[0].streak >= 3, top(back)[0].sure >= 0.7], ['Fuel', true, true], 'a change of mind wins after a few choices');
});

test('payee words of business words alone, learned before they were left out, do not count', () => {
  const list = [dec('Staff Welfare', { key: 'TRADERS' }), dec('Fuel')];
  const all = learned(list, NOW);
  assert.equal(all.has(learnedKey('out', 'TRADERS')), false);
  assert.equal(top(list)[0].ledgerName, 'Fuel');
  assert.equal(keyOf('UPI/ACME/TRADERS/483920112345'), 'ACME TRADERS');
});

test('old decisions fade, decisions read from history count half, and an undo removes one', () => {
  const old = [dec('Vehicle', { at: NOW - 400 * DAY }), dec('Vehicle', { at: NOW - 399 * DAY }), dec('Vehicle', { at: NOW - 398 * DAY })];
  assert.ok(top(old)[0].sure < 0.7 && top(old, NOW - 397 * DAY)[0].sure >= 0.7);
  const history = [dec('Vehicle', { source: 'history' }), dec('Vehicle', { source: 'history' }), dec('Vehicle', { source: 'history' })];
  assert.ok(top(history)[0].sure < top(history.map((d) => ({ ...d, source: 'posted' as const })))[0].sure);
  const one = dec('Fuel');
  assert.equal(top([dec('Vehicle'), one, dec('Vehicle', { source: 'undo', undoes: one.id })]).length, 1);
  assert.equal(learned([dec('Vehicle', { direction: 'in' })], NOW).get(learnedKey('out', 'PETROL PUMP')), undefined, 'money in and out are learned apart');
});

test('an undo can be undone, and forgetting is only more undos', () => {
  const a = dec('Vehicle'), u = dec('Vehicle', { source: 'undo', undoes: a.id }), uu = dec('Vehicle', { source: 'undo', undoes: u.id });
  assert.deepEqual(effective([a, u]).kept, []);
  assert.deepEqual(effective([a, u, uu]).kept.map((d) => d.id), [a.id], 'undoing the undo restores it');
});

test('the amount and day only nudge how sure it is', () => {
  const m = top([dec('Rent', { paise: 2500000, day: 1 }), dec('Rent', { paise: 2500000, day: 1 }), dec('Rent', { paise: 2600000, day: 2 })])[0];
  assert.deepEqual(fit(m, 2550000, 1), { delta: 0.08, why: 'The amount is about the usual ₹25,000.00. It is on the usual day of the month.' });
  assert.equal(fit(m, 100000, 15).delta, -0.1);
  assert.match(fit(m, 100000, 15).why, /far from the usual/);
  assert.equal(fit(top([dec('Rent')])[0], 100, 1).delta, 0, 'one past amount says nothing');
});

test('the app counts how often its sure lines were changed, and holds back or loosens ticking', () => {
  const sure = (ledger: string, suggested: string, how = 'learned') => dec(ledger, { sureEnough: true, suggestedGuid: `g-${suggested}`, suggestedHow: how });
  assert.deepEqual(trustOf([sure('A', 'A'), sure('A', 'A'), sure('A', 'A'), sure('A', 'A')]).learned, { checked: 4, changed: 0, level: 'normal' });
  const poor = trustOf([sure('A', 'A'), sure('A', 'A'), sure('A', 'A'), sure('A', 'A'), sure('B', 'A')]);
  assert.deepEqual(poor.learned, { checked: 5, changed: 1, level: 'poor' }, '1 in 5 changed');
  assert.equal(poor.rule.level, 'normal', 'kept apart for rules');
  assert.equal(trustOf(Array.from({ length: 20 }, () => sure('A', 'A'))).learned.level, 'good');
  const notSure = trustOf([...Array.from({ length: 4 }, () => sure('A', 'A')), dec('B', { suggestedGuid: 'g-A', suggestedHow: 'learned' })]);
  assert.equal(notSure.learned.checked, 4, 'a line the app was not sure of does not count');
});

const led = (name: string, kind: Ledger['kind'] = 'other'): Ledger =>
  ({ guid: `g-${name}`, name, group: 'Group', billWise: false, balance: 0, kind, builtIn: '', names: [name], opening: 0, dutyHead: '', alterId: 1, openingBills: false });
const LEDGERS = [led('Cash', 'cash'), led('City Bank', 'bank'), led('Vehicle'), led('Fuel'), led('Petrol Pump Co')];
const facts = (decisions: Decision[]): Facts => ({
  company: { guid: 'c', name: 'Co', booksFrom: '20260401', masters: 1, vouchers: 1, gst: false }, ledgers: LEDGERS, bank: LEDGERS[1],
  edition: 'full', today: '20261212', rules: [], vouchers: [], learned: learned(decisions, Date.now()),
});
const line = (narration: string): Line => ({ row: 2, date: '20261201', narration, reference: '', paise: 150000, direction: 'out', balance: null });
const now = (ledger: string, over: Partial<Decision> = {}) => dec(ledger, { at: Date.now() - (100 - n) * 1000, ...over });

test('what the person chose comes before names and keywords, and ticks only when sure', () => {
  const pos = 'POS 512345XXXXXX4421 PETROL PUMP 1234';
  assert.equal(keyOf(pos), 'PETROL PUMP');
  const [guess] = suggest([line(pos)], facts([]));
  assert.deepEqual([guess.counterGuid, guess.how, guess.tick, guess.sure], ['g-Petrol Pump Co', 'name', false, null], 'a name match is a suggestion, never ticked');
  const [once] = suggest([line(pos)], facts([now('Vehicle')]));
  assert.deepEqual([once.counterGuid, once.how, once.tick, once.state], ['g-Vehicle', 'learned', false, 'ready']);
  assert.match(once.note, /You chose this for "PETROL PUMP" once/);
  const [sure] = suggest([line(pos)], facts([now('Vehicle'), now('Vehicle'), now('Vehicle')]));
  assert.deepEqual([sure.counterGuid, sure.tick], ['g-Vehicle', true]);
  assert.match(sure.note, /3 times in a row/);
  const [torn] = suggest([line(pos)], facts([now('Vehicle'), now('Fuel', { suggestedGuid: 'g-Vehicle' })]));
  assert.deepEqual([torn.counterGuid, torn.state], ['', 'needs']);
  assert.match(torn.note, /You chose different ledgers for "PETROL PUMP" before: /);
  const past = suggest([line(pos)], facts([now('Vehicle', { source: 'history', at: Date.now() - 200 * DAY })]))[0];
  assert.deepEqual([past.counterGuid, past.tick], ['g-Vehicle', false], 'one past entry, however old, is still a suggestion when it is the only ledger');
  assert.match(past.note, /Your past entry in Tally used this for "PETROL PUMP"/);
  const three = [now('Vehicle'), now('Vehicle'), now('Vehicle')];
  const held = suggest([line(pos)], { ...facts(three), trust: { learned: { checked: 6, changed: 2, level: 'poor' }, rule: { checked: 0, changed: 0, level: 'normal' } } })[0];
  assert.deepEqual([held.counterGuid, held.sureEnough, held.tick], ['g-Vehicle', true, false]);
  assert.match(held.note, /Not ticked: you changed 2 of the last 6/);
  const good = { learned: { checked: 20, changed: 0, level: 'good' as const }, rule: { checked: 0, changed: 0, level: 'normal' as const } };
  assert.equal(suggest([line(pos)], { ...facts([now('Vehicle'), now('Vehicle')]), trust: good })[0].tick, true, 'twice in a row is enough when it is always right');
  assert.equal(suggest([line(pos)], facts([now('Vehicle'), now('Vehicle')]))[0].tick, false);
  const gone = { ...facts([now('Old Ledger'), now('Old Ledger'), now('Old Ledger')]) };
  assert.equal(suggest([line(pos)], gone)[0].how, 'name', 'a ledger no longer in Tally is not suggested');
  const [cash] = suggest([line('UPI-PETROL PUMP-x@ybl')], facts([now('Cash', { type: 'Contra' })]));
  assert.equal(cash.type, 'Contra');
});

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-knowledge-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const decision = (draftId: string, over: Partial<NewDecision> = {}): NewDecision => ({
  source: 'posted', draftId, bankGuid: 'b', key: 'PETROL PUMP', direction: 'out', type: 'Payment', ledgerGuid: 'g-Vehicle', ledgerName: 'Vehicle',
  suggestedGuid: '', suggestedHow: '', paise: 150000, day: 1, entryDate: '20261201', sureEnough: false, ...over,
});

test('the database file: made once, kept per person and company, and never holding narrations or balances', () => {
  const file = path.join(dir, 'tally-craft.db');
  fs.writeFileSync(path.join(dir, 'bank-rules.json'), JSON.stringify({ c1: [{ contains: 'AMAZON PAY', ledgerGuid: 'g-1', ledgerName: 'Office' }] }));
  let k = new Knowledge(file, { rulesFile: path.join(dir, 'bank-rules.json') });
  assert.deepEqual(k.rules('c1').map((r) => r.contains), ['AMAZON PAY'], 'old rules are moved in');
  k.deleteRule('c1', 'AMAZON PAY');
  assert.equal(k.record('c1', [decision('d1'), decision('d1'), decision('d2')]), 2, 'a draft is learned once');
  assert.equal(k.record('c2', [decision('d3', { ledgerName: 'Fuel', ledgerGuid: 'g-Fuel' })]), 1);
  const other = k.addUser('second');
  assert.equal(k.record('c1', [decision('d4')], other), 1, 'another person');
  k.close();

  k = new Knowledge(file, { rulesFile: path.join(dir, 'bank-rules.json') });
  assert.deepEqual(k.rules('c1'), [], 'the rules file is read only the first time');
  assert.deepEqual(k.decisions('c1').map((d) => d.ledgerName), ['Vehicle', 'Vehicle']);
  assert.deepEqual(k.decisions('c2').map((d) => d.ledgerName), ['Fuel'], 'each company has its own');
  assert.equal(k.decisions('c1', other).length, 1, 'each person has their own');
  k.close();

  const raw = new DatabaseSync(file);
  const columns = (raw.prepare('pragma table_info(decisions)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(columns, ['id', 'book_id', 'at', 'source', 'draft_id', 'undoes', 'bank_guid', 'key', 'direction', 'type', 'ledger_guid', 'ledger_name',
    'suggested_guid', 'suggested_how', 'paise', 'day', 'entry_date', 'sure_enough', 'kind'], 'payee words only: no narration, reference, balance or account number');
  const layoutColumns = (raw.prepare('pragma table_info(layouts)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(layoutColumns, ['id', 'user_id', 'fingerprint', 'bank', 'columns', 'source', 'times', 'first_used', 'last_used'], 'headings only: no rows of a statement');
  // A file from phase 1 (schema 1) gains the new columns and the layouts table when opened, keeping what it held.
  const runColumns = (raw.prepare('pragma table_info(recon_runs)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(runColumns, ['id', 'book_id', 'bank_guid', 'fingerprint', 'period_from', 'period_to', 'started', 'closed'], 'a reconciliation keeps the fingerprint of the rows, never the rows');
  const trailColumns = (raw.prepare('pragma table_info(recon_trail)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(trailColumns, ['id', 'run_id', 'at', 'item', 'category', 'method', 'confidence', 'proposal', 'evidence', 'decision', 'detail']);
  const stepColumns = (raw.prepare('pragma table_info(recon_steps)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(stepColumns, ['id', 'run_id', 'at', 'kind', 'row', 'step', 'tool', 'provider', 'model', 'count', 'ms', 'tokens_in', 'tokens_out', 'outcome'],
    'the AI log keeps steps, tools, counts, times and tokens: no column for what the AI typed or a narration');
  const setColumns = (raw.prepare('pragma table_info(meaning_sets)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(setColumns, ['id', 'book_id', 'model', 'stamp', 'built']);
  const vectorColumns = (raw.prepare('pragma table_info(meaning_vectors)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(vectorColumns, ['set_id', 'ref', 'kind', 'source', 'v'], 'vectors and GUIDs only: never the names or narrations they were made from');
  const workflowColumns = (raw.prepare('pragma table_info(playground_workflows)').all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(workflowColumns, ['id', 'user_id', 'name', 'body', 'created', 'updated'], 'a workflow, by person: no company, statement or run');
  raw.exec('drop table playground_workflows; drop table recon_steps; drop table meaning_vectors; drop table meaning_sets; drop table recon_trail; drop table recon_runs; drop table shared_removed; alter table decisions drop column kind; drop table invites; alter table users drop column last_seen; alter table users drop column password; drop table layouts; alter table decisions drop column sure_enough; alter table decisions drop column entry_date; pragma user_version = 1');
  raw.close();
  k = new Knowledge(file);
  assert.deepEqual(k.decisions('c1').map((d) => [d.ledgerName, d.entryDate, d.sureEnough]), [['Vehicle', '', false], ['Vehicle', '', false]]);
  assert.deepEqual(k.layouts(), []);
  k.close();
  const again = new DatabaseSync(file);
  again.exec('pragma user_version = 99');
  again.close();
  assert.throws(() => new Knowledge(file), /newer version of Tally Craft/);
});

test('a copy of the file is made once a day, keeping the latest few', () => {
  let t = NOW;
  const k = new Knowledge(path.join(dir, 'tally-craft.db'), { now: () => t, keepBackups: 2 });
  k.record('c', [decision('d1')]);
  for (let i = 0; i < 4; i++) { assert.ok(k.backupIfDue()); assert.equal(k.backupIfDue(), null); t += DAY; }
  const copies = fs.readdirSync(path.join(dir, 'backups')).sort();
  assert.equal(copies.length, 2);
  const copy = new Knowledge(path.join(dir, 'backups', copies[1]));
  assert.equal(copy.decisions('c').length, 1, 'a copy opens as it is');
  copy.close(); k.close();
});

// Through the web service, on the pretend Tally.
let tally: FakeTally, app: ReturnType<typeof createApp>, base: string;
const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`, CASH = `${G}-1`, SHARMA = `${G}-3`, WALKIN = `${G}-4`;
async function start() {
  tally = new FakeTally();
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250 });
  base = `http://127.0.0.1:${await app.listen()}`;
  await call('settings', { edition: 'full' });
}
const stop = () => { app.close(); tally.stop(); };
async function call(url: string, body?: unknown) {
  const r = await fetch(`${base}/api/${url}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}
const HEAD = ['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance'];
const ROWS = [['01/12/2026', 'POS 5123XXXX4421 PETROL PUMP 77', '1500.00', '', '98500.00'], ['02/12/2026', 'POS 5123XXXX4421 PETROL PUMP 78', '1200.00', '', '97300.00']];
const read = async () => (await call('bank/read', { companyGuid: G, bankGuid: BANK, rows: ROWS, columns: guessColumns(HEAD), first: 2 })).body;
async function postLine(l: any, counterGuid: string, type = l.type) {
  const p = await call('entries/prepare', entryBody({ ...l, counterGuid, type }, { companyGuid: G, bankGuid: BANK, contraGuid: `${G}-v0` }));
  const done = await call(`entries/${p.body.draft.id}/approve`, { fingerprint: p.body.draft.fingerprint });
  assert.equal(done.body.state, 'posted', JSON.stringify(done.body));
  return done.body.id as string;
}

test('a posted line is learned and used for the next line at once; nothing is learned from what Tally did not confirm', async () => {
  await start();
  try {
    const first = await read();
    assert.deepEqual(first.lines.map((l: any) => [l.counterGuid, l.state, l.tick]), [['', 'needs', false], ['', 'needs', false]]);
    const id = await postLine(first.lines[0], WALKIN);
    const learn = (lines: object[]) => call('bank/learn', { companyGuid: G, bankGuid: BANK, lines });
    const mine = { draftId: id, narration: first.lines[0].narration, suggestedGuid: '', how: 'none' };
    assert.equal((await learn([{ ...mine, narration: 'POS SOMETHING ELSE' }])).body.learned, 0, 'the narration must be the one posted');
    assert.equal((await call('bank/learn', { companyGuid: `${G.slice(0, -1)}2`, bankGuid: BANK, lines: [mine] })).body.learned, undefined, 'another company');
    assert.equal((await learn([{ ...mine, draftId: 'not-a-draft' }])).body.learned, 0);
    const p = await call('entries/prepare', entryBody({ ...first.lines[1], counterGuid: WALKIN }, { companyGuid: G, bankGuid: BANK, contraGuid: '' }));
    assert.equal((await learn([{ ...mine, draftId: p.body.draft.id, narration: first.lines[1].narration }])).body.learned, 0, 'checked but not posted');
    assert.equal((await learn([mine])).body.learned, 1);
    assert.equal((await learn([mine])).body.learned, 0, 'learned once');

    const next = await read();
    assert.deepEqual(next.lines.map((l: any) => [l.state, l.counterGuid, l.how, l.tick]), [['entered', WALKIN, 'learned', false], ['ready', WALKIN, 'learned', false]]);

    // A correction: the app suggested Walk-in, the person posted it to Sharma Traders.
    const id2 = await postLine(next.lines[1], SHARMA);
    assert.equal((await learn([{ draftId: id2, narration: next.lines[1].narration, suggestedGuid: WALKIN, how: 'learned' }])).body.learned, 1);
    const k = new Knowledge(path.join(dir, 'tally-craft.db'));
    assert.deepEqual(k.decisions(G).map((d) => [d.key, d.ledgerName, d.suggestedGuid, d.paise, d.day]), [['PETROL PUMP', 'Walk-in', '', 150000, 1], ['PETROL PUMP', 'Sharma Traders', WALKIN, 120000, 2]]);
    k.close();
    const after = await read();
    assert.deepEqual([after.lines[1].state, after.lines[1].counterGuid], ['entered', ''], 'after a change of mind it asks again');
    assert.ok(fs.readdirSync(path.join(dir, 'backups')).length >= 1);
  } finally { stop(); }
});

test('words that would catch other ledgers\' lines: a rule of business words alone is refused, a wider one is warned of first', async () => {
  // What was learned before the payee words were fixed: "TRADERS" for a line of ACME TRADERS.
  const k = new Knowledge(path.join(dir, 'tally-craft.db'));
  k.record(G, [decision('d1', { key: 'SHARMA TRADERS', direction: 'in', type: 'Receipt', ledgerGuid: SHARMA, ledgerName: 'Sharma Traders' }),
    decision('d2', { key: 'TRADERS', ledgerGuid: WALKIN, ledgerName: 'Walk-in' })]);
  k.close();
  await start();
  try {
    const rule = (contains: string, ledgerGuid: string, sure?: boolean) => call('bank/rules', { companyGuid: G, contains, ledgerGuid, sure });
    const broad = await rule('traders', WALKIN);
    assert.equal(broad.code, 409);
    assert.match(broad.body.error, /"TRADERS" alone would catch every business .* Add the name, such as "ACME TRADERS"/);
    assert.equal(broad.body.wide, undefined, 'never saved, not even anyway');
    assert.equal((await rule('TRADERS', WALKIN, true)).code, 409);

    const wide = await rule('SHARMA', WALKIN);
    assert.equal(wide.code, 409);
    assert.equal(wide.body.wide, true);
    assert.match(wide.body.error, /"SHARMA" is also in past lines that went to Sharma Traders\. The rule would send those to Walk-in too\./);
    assert.deepEqual((await call(`bank/rules?company=${G}`)).body, [], 'not saved until the person says so');
    assert.equal((await rule('SHARMA', WALKIN, true)).code, 200, 'saved anyway');
    assert.equal((await rule('SHARMA TRADERS', SHARMA)).code, 200, 'the same ledger: no warning');

    const view = (await call(`bank/knowledge?company=${G}`)).body;
    assert.deepEqual(view.matches.map((m: any) => m.key), ['SHARMA TRADERS'], '"TRADERS" learned before no longer counts');
  } finally { stop(); }
});

test('a cash line posted as a contra is learned as one', async () => {
  await start();
  try {
    const rows = [['01/12/2026', 'ATM WDL-SBI ATM MG ROAD-4421', '5000.00', '', '95000.00']];
    const r = (await call('bank/read', { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(HEAD), first: 2 })).body;
    const contra = (await call('bank/read', { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(HEAD), first: 2 })).body.contraGuid;
    const p = await call('entries/prepare', entryBody({ ...r.lines[0], counterGuid: CASH, type: 'Contra' }, { companyGuid: G, bankGuid: BANK, contraGuid: contra }));
    const done = await call(`entries/${p.body.draft.id}/approve`, { fingerprint: p.body.draft.fingerprint });
    assert.equal(done.body.state, 'posted');
    assert.equal((await call('bank/learn', { companyGuid: G, bankGuid: BANK, lines: [{ draftId: done.body.id, narration: r.lines[0].narration, suggestedGuid: CASH, how: 'transfer' }] })).body.learned, 1);
    const k = new Knowledge(path.join(dir, 'tally-craft.db'));
    assert.deepEqual(k.decisions(G).map((d) => [d.type, d.direction, d.ledgerName, d.paise]), [['Contra', 'out', 'Cash', 500000]]);
    k.close();
  } finally { stop(); }
});

async function receipt(narration: string, rupees: string, date = '20261201') {
  const p = await call('entries/prepare', { type: 'Receipt', companyGuid: G, date, partyGuid: SHARMA, accountGuid: BANK, amount: rupees, narration, neftReference: '', bills: [] });
  const done = await call(`entries/${p.body.draft.id}/approve`, { fingerprint: p.body.draft.fingerprint });
  assert.equal(done.body.state, 'posted', JSON.stringify(done.body));
}

test('a head start from past vouchers in Tally, learned once, and seen, forgotten and undone on the Knowledge page', async () => {
  await start();
  try {
    await receipt('NEFT CR-KKBK0000958-SHARMA TRADERS-INV 1', '100.00', '20261101');
    await receipt('NEFT CR-KKBK0000958-SHARMA TRADERS-INV 2', '200.00', '20261102');
    await receipt('', '300.00', '20261102');
    // A line posted from a statement, then learned: reading Tally afterwards must not count it twice.
    const r = (await call('bank/read', { companyGuid: G, bankGuid: BANK, rows: [ROWS[0]], columns: guessColumns(HEAD), first: 2 })).body;
    const id = await postLine(r.lines[0], WALKIN);
    assert.equal((await call('bank/learn', { companyGuid: G, bankGuid: BANK, lines: [{ draftId: id, narration: r.lines[0].narration, suggestedGuid: '', how: 'none', sureEnough: false }] })).body.learned, 1);

    const first = (await call('bank/history', { companyGuid: G, bankGuid: BANK })).body;
    assert.deepEqual(first, { vouchers: 4, learned: 2, noWords: 1, already: 1 }, 'two Sharma receipts; the empty narration and the posted line are not learned');
    assert.deepEqual((await call('bank/history', { companyGuid: G, bankGuid: BANK })).body, { vouchers: 4, learned: 0, noWords: 1, already: 3 }, 'learned once');

    let k = (await call(`bank/knowledge?company=${G}`)).body;
    assert.deepEqual(k.counts, { posted: 1, history: 2 });
    assert.deepEqual(k.matches.map((m: any) => [m.key, m.direction, m.candidates[0].ledgerName, m.candidates[0].times]).sort(), [['PETROL PUMP', 'out', 'Walk-in', 1], ['SHARMA TRADERS', 'in', 'Sharma Traders', 2]]);
    assert.deepEqual(k.ways, [{ how: 'none', lines: 1, kept: 0, sure: 0, sureChanged: 0 }]);
    const next = await call('bank/read', { companyGuid: G, bankGuid: BANK, rows: [['02/12/2026', 'NEFT CR-ICIC0000456-SHARMA TRADERS-INV 9', '', '50.00', '1050.00']], columns: guessColumns(HEAD), first: 2 });
    assert.deepEqual([next.body.lines[0].how, next.body.lines[0].counterGuid, next.body.lines[0].tick], ['learned', SHARMA, false], 'history counts half: suggested, not ticked');

    assert.equal((await call('bank/forget', { companyGuid: G })).code !== 200, true, 'forgetting everything must be asked for');
    assert.equal((await call('bank/forget', { companyGuid: G, key: 'SHARMA TRADERS', direction: 'in' })).body.forgotten, 2);
    k = (await call(`bank/knowledge?company=${G}`)).body;
    assert.deepEqual(k.matches.map((m: any) => m.key), ['PETROL PUMP']);
    const undo = k.recent.find((d: any) => d.source === 'undo');
    assert.equal((await call('bank/undo', { companyGuid: G, id: undo.id })).body.undone, 1, 'restore one');
    assert.equal((await call('bank/undo', { companyGuid: G, id: undo.id })).code !== 200, true, 'not twice');
    k = (await call(`bank/knowledge?company=${G}`)).body;
    assert.equal(k.matches.find((m: any) => m.key === 'SHARMA TRADERS').candidates[0].times, 1);
    assert.equal((await call('bank/forget', { companyGuid: G, everything: true })).body.forgotten, 2);
    assert.deepEqual((await call(`bank/knowledge?company=${G}`)).body.counts, { posted: 0, history: 0 });
  } finally { stop(); }
});

test('every line in Recent learning is among the payees it knows, or says why not: an old "TRADERS" learned before business words alone were left out', async () => {
  await start();
  try {
    // As the earlier version learned UPI/ACME/TRADERS/…: under "TRADERS" alone.
    const old = new Knowledge(path.join(dir, 'tally-craft.db'));
    old.record(G, [{ source: 'posted', key: 'TRADERS', direction: 'out', type: 'Payment', ledgerGuid: WALKIN, ledgerName: 'Walk-in', suggestedGuid: '', suggestedHow: 'none',
      paise: 50000, day: 1, kind: '', entryDate: '20261101', sureEnough: false, draftId: 'old-1', bankGuid: BANK } as any]);
    old.close();
    // Now the same payee posted again: learned under its whole name.
    const r = (await call('bank/read', { companyGuid: G, bankGuid: BANK, rows: [['01/12/2026', 'UPI/ACME/TRADERS/483912345678/PAY', '700.00', '', '99300.00']], columns: guessColumns(HEAD), first: 2 })).body;
    const id = await postLine(r.lines[0], WALKIN);
    assert.equal((await call('bank/learn', { companyGuid: G, bankGuid: BANK, lines: [{ draftId: id, narration: r.lines[0].narration, suggestedGuid: '', how: 'none', sureEnough: false }] })).body.learned, 1);

    const k = (await call(`bank/knowledge?company=${G}`)).body;
    assert.deepEqual(k.matches.map((m: any) => [m.key, m.direction]), [['ACME TRADERS', 'out']]);
    assert.deepEqual(k.recent.map((d: any) => [d.key, d.notUsed]), [['ACME TRADERS', ''], ['TRADERS', 'too broad']]);
    assert.equal(k.broad, 1);
    const known = new Set(k.matches.map((m: any) => `${m.direction}|${m.key}`));
    for (const d of k.recent) if (d.source !== 'undo' && !d.undone) assert.ok(known.has(`${d.direction}|${d.key}`) || d.notUsed, `${d.key} is in Recent learning but missing from the payees, with no reason`);
  } finally { stop(); }
});
