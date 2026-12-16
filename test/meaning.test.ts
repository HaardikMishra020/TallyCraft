// Ledgers by meaning (server/assistant/meaning.ts): what is embedded, where the vectors are kept, when a ledger is offered, and how the
// Write page uses it. A pretend embedder stands in for the model: each word belongs to one meaning, so "tea" and "chai" are close.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { placeAnswer } from '../server/bank/ask.ts';
import { guessColumns } from '../server/bank/lines.ts';
import { jobFor, runTool } from '../server/reconcile/agent.ts';
import { settle } from '../server/reconcile/categories/flow.ts';
import { draftTasks, type Books } from '../server/assistant/drafts.ts';
import { BATCH, embedderFrom, EmbedProblem, ollamaEmbedder, type Embedder } from '../server/assistant/embed.ts';
import { FLOOR, Meaning, meantOf, namesIn, PER_LEDGER, plain, stampOf, textsOf, VOUCHERS_GAP_MS, type Source } from '../server/assistant/meaning.ts';
import { ollama } from '../server/assistant/ollama.ts';
import type { Reader } from '../server/assistant/reader.ts';
import { Knowledge } from '../server/knowledge/db.ts';
import type { Ledger, Voucher } from '../server/tally/client.ts';
import { chatAnswer, FakeOllama } from './fake-ollama.ts';
import { FakeTally } from './fake-tally.ts';

const MEANINGS: string[][] = [
  ['tea', 'snacks', 'chai', 'nashta', 'biscuits', 'welfare', 'lunch'],
  ['internet', 'broadband', 'wifi', 'fibre'],
  ['petrol', 'diesel', 'van', 'vehicle'],
  ['rent', 'kiraya'],
  ['interest'],
];
/** A vector with one place for each meaning, and a little of everything so that no vector is all zeros. */
export function vectorOf(text: string): number[] {
  const v = [0.2, ...MEANINGS.map(() => 0)];
  for (const w of text.toLowerCase().split(/[^\p{L}]+/u)) MEANINGS.forEach((m, i) => { if (m.includes(w)) v[i + 1] += 1; });
  return v;
}
const pretend = (log: string[][] = []): Embedder => ({ model: 'pretend-embed', embed: async (texts) => { log.push(texts); return texts.map((t) => Float32Array.from(vectorOf(t))); } });

const led = (name: string, group: string, kind: Ledger['kind'] = 'other', over: Partial<Ledger> = {}): Ledger =>
  ({ guid: `g-${name}`, name, group, billWise: false, balance: 0, kind, builtIn: group, names: [name], opening: 0, dutyHead: '', alterId: 3, openingBills: false, ...over });
const LEDGERS = [led('Cash', 'Cash-in-Hand', 'cash'), led('HDFC Bank', 'Bank Accounts', 'bank'), led('Staff Welfare', 'Indirect Expenses'), led('Broadband Charges', 'Indirect Expenses'),
  led('Vehicle Running Expenses', 'Indirect Expenses'), led('Office Rent', 'Indirect Expenses'), led('Sharma Traders', 'Sundry Debtors'), led('Sales', 'Sales Accounts'),
  led('CGST', 'Duties & Taxes', 'other', { dutyHead: 'CGST' }), led('Profit & Loss A/c', 'Primary')];
const voucher = (n: number, party: string, narration: string, lines: string[] = [], over: Partial<Voucher> = {}): Voucher => ({
  guid: `v-${n}`, masterId: n, alterId: n, type: 'Journal', number: String(n), date: '20261201', party, narration, total: 100,
  lines: lines.map((ledger) => ({ ledger, paise: 100, bills: [], bank: [] })), reference: '', items: null, cancelled: false, optional: false, postDated: false, ref: {} as any, extras: [] as any, ...over,
});

test('what is embedded: names, other names and group; narrations without numbers, only for expense and income ledgers, never from bank or cash vouchers', () => {
  assert.equal(plain('Tea for staff 12/11/2026 inv #4471'), 'Tea for staff inv');
  assert.equal(plain('NEFT 0098 12'), 'NEFT');
  assert.equal(plain('12 34'), '');
  const src: Source = {
    ledgers: [...LEDGERS.slice(0, 2), led('Staff Welfare', 'Indirect Expenses', 'other', { names: ['Staff Welfare', 'Staff Food'] }), ...LEDGERS.slice(3)],
    items: [{ guid: 'i-1', name: 'Blue Shirt', names: ['Blue Shirt'], under: 'Readymade' }],
    vouchers: [
      voucher(1, 'Staff Welfare', 'Tea and biscuits 4 Dec', ['Staff Welfare', 'Sharma Traders']),
      voucher(2, 'Staff Welfare', 'Tea and biscuits 11 Dec', ['Staff Welfare']), // the same once numbers are out
      voucher(3, 'Broadband Charges', 'Airtel bill 9876543210', ['Broadband Charges', 'HDFC Bank']), // a bank voucher
      voucher(4, 'Office Rent', 'Rent for December', ['Office Rent', 'CGST']),
      voucher(5, 'Office Rent', 'Cancelled one', ['Office Rent'], { cancelled: true }),
      ...Array.from({ length: PER_LEDGER + 5 }, (_, i) => voucher(10 + i, 'Vehicle Running Expenses', `Fuel trip ${'abcdefghijklmnopqrstuvwxyz'[i]}`, ['Vehicle Running Expenses'])),
    ],
  };
  const texts = textsOf(src);
  const of = (ref: string, source: string) => texts.filter((t) => t.ref === ref && t.source === source).map((t) => t.text);
  assert.deepEqual(of('g-Staff Welfare', 'name'), ['Staff Welfare, Staff Food (Indirect Expenses)']);
  assert.deepEqual(of('g-Staff Welfare', 'narration'), ['Tea and biscuits Dec']);
  assert.deepEqual(of('g-Sharma Traders', 'narration'), [], 'the party on the other side: only its name');
  assert.deepEqual(of('g-Broadband Charges', 'narration'), [], 'a bank voucher says nothing about the expense');
  assert.deepEqual(of('g-Office Rent', 'narration'), ['Rent for December']);
  assert.deepEqual(of('g-CGST', 'narration'), [], 'not for a tax ledger');
  assert.equal(of('g-Vehicle Running Expenses', 'narration').length, PER_LEDGER);
  assert.deepEqual(of('i-1', 'name'), ['Blue Shirt (Readymade)']);
  assert.ok(!texts.some((t) => t.ref === 'g-Profit & Loss A/c'));
  assert.ok(!texts.some((t) => /\d/.test(t.text)), 'no numbers at all');
  assert.notEqual(stampOf(LEDGERS), stampOf(LEDGERS.map((l, i) => (i === 3 ? { ...l, alterId: 4 } : l))), 'a changed ledger changes the stamp');
  assert.equal(stampOf(LEDGERS), stampOf([...LEDGERS].reverse()));
});

// Real vouchers always have two sides: "Dr Staff Welfare, Cr Expenses Payable". The narration is about the expense, not the payable.
const PAYABLE = led('Expenses Payable', 'Current Liabilities');
const TWO_SIDED = [voucher(1, 'Staff Welfare', 'Tea and biscuits for staff', ['Staff Welfare', 'Expenses Payable']),
  voucher(2, 'Broadband Charges', 'Airtel fibre bill', ['Broadband Charges', 'Expenses Payable']),
  voucher(3, 'Sales', 'Goods sold at the counter', ['Sales', 'Sharma Traders'])];

test('a narration on "Dr Staff Welfare, Cr Expenses Payable" is embedded for Staff Welfare only; income ledgers get theirs too', () => {
  const texts = textsOf({ ledgers: [...LEDGERS, PAYABLE], items: [], vouchers: TWO_SIDED });
  const said = (ref: string) => texts.filter((t) => t.ref === ref && t.source === 'narration').map((t) => t.text);
  assert.deepEqual(said('g-Staff Welfare'), ['Tea and biscuits for staff']);
  assert.deepEqual(said('g-Broadband Charges'), ['Airtel fibre bill']);
  assert.deepEqual(said('g-Sales'), ['Goods sold at the counter'], 'Sales Accounts is an income group');
  assert.deepEqual(said('g-Expenses Payable'), [], 'the payable gets only its name');
  assert.deepEqual(said('g-Sharma Traders'), []);
  const nested = led('Canteen', 'Staff Costs', 'other', { builtIn: 'Indirect Expenses' });
  assert.deepEqual(textsOf({ ledgers: [nested, PAYABLE], items: [], vouchers: [voucher(4, 'Canteen', 'Tea for staff', ['Canteen', 'Expenses Payable'])] })
    .filter((t) => t.source === 'narration').map((t) => t.ref), ['g-Canteen'], 'a group made under Indirect Expenses counts');
});

test('"tea and snacks" picks Staff Welfare, with no tie with the payable on the other side of its vouchers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-meaning-'));
  const k = new Knowledge(path.join(dir, 'tally-craft.db'));
  const m = new Meaning(pretend());
  const ledgers = [...LEDGERS, PAYABLE];
  await m.refresh('1', k, 'c1', ledgers, async () => ({ items: [], vouchers: TWO_SIDED }));
  const scores = (await m.closest(k, 'c1', ['tea and snacks'])).get('tea and snacks')!;
  const of = (name: string) => scores.find((s) => s.ref === `g-${name}`)?.score ?? 0;
  assert.ok(of('Staff Welfare') - of('Expenses Payable') > 0.5, `Staff Welfare ${of('Staff Welfare')}, Expenses Payable ${of('Expenses Payable')}`);
  assert.equal(meantOf(scores, ledgers.filter((l) => l.kind === 'other'))?.pick?.name, 'Staff Welfare');
  k.close();
});

test('a ledger is picked only when close enough and clearly ahead; otherwise the closest few are offered, or nothing', () => {
  const from = [{ guid: 'a', name: 'A' }, { guid: 'b', name: 'B' }, { guid: 'c', name: 'C' }];
  const s = (...x: [string, number][]) => x.map(([ref, score]) => ({ ref, kind: 'ledger' as const, score }));
  assert.deepEqual(meantOf(s(['a', 0.9], ['b', 0.5]), from), { pick: from[0], choices: [from[0]] });
  assert.deepEqual(meantOf(s(['a', 0.9], ['b', 0.88], ['c', 0.7]), from), { pick: null, choices: from }, 'too close to call');
  assert.equal(meantOf(s(['a', FLOOR - 0.01]), from), null, 'not close enough');
  assert.deepEqual(meantOf(s(['x', 0.99], ['b', 0.8]), from), { pick: from[1], choices: [from[1]] }, 'only among the records the field can take');
  assert.equal(meantOf(undefined, from), null);
  assert.deepEqual(namesIn({ tasks: [{ party: ' tea  and snacks ', account: null, lines: [{ ledger: 'wifi' }], items: [{ item: 'Blue Shirt' }], narration: 'not a name' }] }), ['tea and snacks', 'wifi', 'Blue Shirt']);
});

test('the vectors: kept per person and company as numbers only, compared with sqlite-vec, and removed with the person', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-meaning-'));
  const file = path.join(dir, 'tally-craft.db');
  const k = new Knowledge(file);
  assert.equal(k.vectors, true, 'sqlite-vec loads on this platform');
  const v = (t: string) => Float32Array.from(vectorOf(t));
  k.putMeaning('c1', 'm', 's1', [
    { ref: 'g-Staff Welfare', kind: 'ledger', source: 'name', v: v('Staff Welfare') },
    { ref: 'g-Staff Welfare', kind: 'ledger', source: 'narration', v: v('tea and biscuits') },
    { ref: 'g-Broadband Charges', kind: 'ledger', source: 'name', v: v('Broadband Charges') },
  ]);
  const near = k.closest('c1', 'm', v('chai nashta'));
  assert.deepEqual(near.map((n) => n.ref), ['g-Staff Welfare', 'g-Broadband Charges'], 'one score for each ledger, the closest of its vectors');
  assert.ok(near[0].score > 0.9 && near[1].score < 0.2);
  assert.deepEqual(k.meaningSet('c1', 'm')?.stamp, 's1');
  assert.equal(k.meaningSet('c1', 'other-model'), null);
  const two = k.addUser('two');
  assert.deepEqual(k.as(two).closest('c1', 'm', v('tea')), [], 'another person has none of it');
  k.as(two).putMeaning('c1', 'm', 's9', [{ ref: 'g-X', kind: 'ledger', source: 'name', v: v('tea') }]);
  k.putMeaning('c1', 'm', 's2', [{ ref: 'g-Office Rent', kind: 'ledger', source: 'name', v: v('rent') }]);
  assert.deepEqual(k.closest('c1', 'm', v('tea')).map((n) => n.ref), ['g-Office Rent'], 'replaced as a whole');
  assert.deepEqual(k.closest('c1', 'm', Float32Array.from([1, 2])), [], 'a vector of another size is not compared');
  k.removePerson(two);
  k.close();
  const raw = new DatabaseSync(file);
  assert.equal((raw.prepare('select count(*) as n from meaning_sets').get() as { n: number }).n, 1);
  const kept = raw.prepare('select ref, kind, source, typeof(v) as t from meaning_vectors').all();
  assert.deepEqual(kept.map((r: any) => [r.ref, r.kind, r.source, r.t]), [['g-Office Rent', 'ledger', 'name', 'blob']]);
  raw.close();
});

test('made again only when the ledgers changed or a week passed, one build at a time; nothing is embedded for a company without vectors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-meaning-'));
  let now = 1_000_000;
  const k = new Knowledge(path.join(dir, 'tally-craft.db'), { now: () => now });
  const log: string[][] = [];
  const m = new Meaning(pretend(log), { now: () => now });
  let loads = 0;
  const load = async () => { loads++; return { items: [], vouchers: [voucher(1, 'Staff Welfare', 'tea for staff', ['Staff Welfare'])] }; };
  assert.deepEqual(await m.closest(k, 'c1', ['tea']), new Map(), 'no vectors yet: nothing is sent to the model');
  assert.equal(log.length, 0);
  const first = m.refresh('1', k, 'c1', LEDGERS, load);
  assert.equal(m.refresh('1', k, 'c1', LEDGERS, load), first, 'the same build');
  assert.equal(m.building('1', 'c1'), true);
  await first;
  assert.equal(m.building('1', 'c1'), false);
  await m.refresh('1', k, 'c1', LEDGERS, load);
  assert.equal(loads, 1, 'nothing changed');
  await m.refresh('1', k, 'c1', LEDGERS.map((l) => (l.name === 'Office Rent' ? { ...l, alterId: 9 } : l)), load);
  assert.equal(loads, 2, 'a ledger changed');
  now += 8 * 864e5;
  await m.refresh('1', k, 'c1', LEDGERS.map((l) => (l.name === 'Office Rent' ? { ...l, alterId: 9 } : l)), load);
  assert.equal(loads, 3, 'a week later');
  const found = await m.closest(k, 'c1', ['chai nashta', 'wifi']);
  assert.equal(found.get('chai nashta')?.[0].ref, 'g-Staff Welfare');
  assert.equal(found.get('wifi')?.[0].ref, 'g-Broadband Charges');
  // Vouchers posted: made again once the voucher counter moved, but no sooner than a few minutes after the last build.
  const changed = LEDGERS.map((l) => (l.name === 'Office Rent' ? { ...l, alterId: 9 } : l));
  await m.refresh('1', k, 'c1', changed, load, undefined, 5);
  assert.equal(loads, 3, 'the counter moved, but the last build is too recent');
  now += VOUCHERS_GAP_MS;
  await m.refresh('1', k, 'c1', changed, load, undefined, 5);
  assert.equal(loads, 4, 'the counter moved, and a few minutes passed');
  now += VOUCHERS_GAP_MS;
  await m.refresh('1', k, 'c1', changed, load, undefined, 5);
  assert.equal(loads, 4, 'no new vouchers: nothing to do');
  const problems: string[] = [];
  const broken = new Meaning({ model: 'pretend-embed', embed: async () => { throw new EmbedProblem('not answering'); } });
  await broken.refresh('1', k, 'c2', LEDGERS, load, (e) => problems.push(e.message));
  assert.deepEqual(problems, ['not answering'], 'a failed build is reported, never thrown');
  k.close();
});

test('the embedder: the local Ollama only, in parts, one request at a time with the local model, and a wrong answer refused', async () => {
  assert.equal(embedderFrom({}), null, 'off unless the server names a model');
  assert.throws(() => embedderFrom({ TALLY_CRAFT_MEANING_MODEL: 'bge-m3' }), /needs TALLY_CRAFT_OLLAMA_URL/);
  assert.throws(() => embedderFrom({ TALLY_CRAFT_MEANING_MODEL: 'bge-m3', TALLY_CRAFT_OLLAMA_URL: 'http://10.0.0.5:11434' }), /must be on this machine/);
  assert.throws(() => embedderFrom({ TALLY_CRAFT_MEANING_MODEL: 'bge m3; rm', TALLY_CRAFT_OLLAMA_URL: 'http://127.0.0.1:11434' }), /must be an Ollama model name/);
  assert.equal(embedderFrom({ TALLY_CRAFT_MEANING_MODEL: 'bge-m3', TALLY_CRAFT_OLLAMA_URL: 'http://127.0.0.1:11434' })?.model, 'bge-m3');

  const ai = new FakeOllama();
  ai.models = ['qwen2.5:3b', 'bge-m3'];
  ai.vector = vectorOf;
  ai.delayMs = 30;
  const base = await ai.start();
  try {
    const e = ollamaEmbedder({ base, model: 'bge-m3' });
    const texts = Array.from({ length: BATCH + 3 }, (_, i) => `tea ${'x'.repeat(i)}`);
    const local = ollama({ base, model: 'qwen2.5:3b', quiet: { load: () => 0, free: () => null } });
    ai.answer = () => chatAnswer({ tasks: [] });
    const [vectors] = await Promise.all([e.embed(texts), local.read('', 'hello', '2026-12-15')]);
    assert.equal(vectors.length, texts.length);
    assert.deepEqual([...vectors[0]], [...Float32Array.from(vectorOf(texts[0]))]);
    assert.deepEqual(ai.embeds.map((r) => r.input.length), [BATCH, 3]);
    assert.equal(ai.mostAtOnce, 1, 'never at the same time as the local model, or as each other');
    assert.deepEqual([ai.embeds[0].keep_alive, ai.embeds[0].truncate, ai.embeds[0].options], ['1m', true, { num_thread: 1 }]);
    assert.ok(ai.embeds.flatMap((r) => r.input).every((t: string) => t.length <= 300));
    await assert.rejects(ollamaEmbedder({ base, model: 'nomic-embed-text' }).embed(['tea']), /not downloaded/);
    ai.vector = () => [1, Number.NaN];
    await assert.rejects(e.embed(['tea']), /could not be read/);
    ai.vector = (t) => (t === 'b' ? [1] : [1, 2]);
    await assert.rejects(e.embed(['a', 'b']), /could not be read/, 'vectors of different sizes');
  } finally { ai.stop(); }
  await assert.rejects(ollamaEmbedder({ base: 'http://127.0.0.1:9', model: 'bge-m3' }).embed(['tea']), /not answering/);
});

const books = (meant?: Books['meant'], ledgers = LEDGERS): Books => ({
  edition: 'full', today: '20261210', ledgers, openBills: async () => [], meant,
  setup: async () => ({ types: [{ guid: 't-s', name: 'Sales', base: 'Sales', own: false, active: true, numbering: 'Automatic', optional: false }], groups: [], items: [], godowns: [] }),
  inventory: async () => { throw new Error('not read'); }, vouchers: async () => { throw new Error('not read'); },
});
const payment = (party: string) => ({ tasks: [{ kind: 'payment', quote: '', party, partyLatin: null, account: null, accountLatin: null, mode: 'cash', amount: '500', amountQuote: '500',
  date: null, dateQuote: null, reference: null, bills: [], narration: null }] });
/** Scores as the app works them out, from the pretend vectors. */
async function scored(names: string[], ledgers = LEDGERS) {
  const k = new Knowledge(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tally-meaning-')), 'tally-craft.db'));
  const m = new Meaning(pretend());
  await m.refresh('1', k, 'c1', ledgers, async () => ({ items: [], vouchers: [] }));
  const map = await m.closest(k, 'c1', names);
  k.close();
  return (name: string) => map.get(name);
}

test('on the Write page: the closest ledger by meaning is filled in only as a suggestion, and only when no ledger is called that', async () => {
  const meant = await scored(['tea and snacks', 'Sharma', 'something else']);
  const [p] = await draftTasks(payment('tea and snacks'), 'Paid 500 cash for tea and snacks', books(meant)) as any[];
  assert.equal(p.values.partyGuid, 'g-Staff Welfare');
  assert.deepEqual(p.notes.party, { from: 'suggested', text: 'No ledger is called “tea and snacks”. Closest by meaning: Staff Welfare. Check it.' });
  const [byName] = await draftTasks(payment('Sharma'), 'Paid 500 cash to Sharma', books(meant)) as any[];
  assert.deepEqual([byName.values.partyGuid, byName.notes.party?.from], ['g-Sharma Traders', 'words'], 'a name still wins by text');
  const [none] = await draftTasks(payment('something else'), 'Paid 500 cash for something else', books(meant)) as any[];
  assert.deepEqual([none.values.partyGuid, none.notes.party?.from], ['', 'missing'], 'nothing close: empty, as before');
  const [off] = await draftTasks(payment('tea and snacks'), 'Paid 500 cash for tea and snacks', books()) as any[];
  assert.deepEqual([off.values.partyGuid, off.notes.party?.text], ['', 'No ledger fits “tea and snacks”. Choose one, or create it in Tally first.'], 'off: as before');

  const sale = { tasks: [{ kind: 'voucher', quote: '', voucherType: 'sales', party: 'Sharma', account: 'wifi', amount: '900', amountQuote: '900', items: [], lines: [], bills: [], date: null, dateQuote: null, narration: null }] };
  const [s] = await draftTasks(sale, 'Sold 900 to Sharma for wifi', books(await scored(['Sharma', 'wifi']))) as any[];
  assert.equal(s.values.lines[0].ledgerGuid, 'g-Broadband Charges');
  assert.deepEqual(s.notes.find((n: any) => n.label === 'Ledger'), { label: 'Ledger', from: 'suggested', text: 'No ledger is called “wifi”. Closest by meaning: Broadband Charges. Check it.' });
});

// "Paid 500 for petrol": the AI reads "petrol" as what it was for, not who was paid. The narration is then looked up by meaning.
const forWhat = (kind: 'payment' | 'receipt', party: string | null, narration: string | null, amount = '500') => ({ tasks: [{ kind, quote: '', party, partyLatin: null,
  account: null, accountLatin: null, mode: 'cash', amount, amountQuote: amount, date: null, dateQuote: null, reference: null, bills: [], narration }] });

test('what is looked up: a receipt\'s or payment\'s narration only when no party was given, without its numbers', () => {
  assert.deepEqual(namesIn(forWhat('payment', null, 'petrol 500')), ['petrol']);
  assert.deepEqual(namesIn(forWhat('receipt', '  ', 'bank interest')), ['bank interest'], 'blank is no party');
  assert.deepEqual(namesIn(forWhat('payment', 'Sharma', 'petrol')), ['Sharma'], 'a party was named: only the name');
  assert.deepEqual(namesIn({ tasks: [{ kind: 'voucher', voucherType: 'journal', party: null, narration: 'petrol' }, { kind: 'stockItem', name: 'Shirt', narration: 'petrol' }] }), [],
    'not for journals or other kinds');
  assert.deepEqual(namesIn(forWhat('payment', null, `petrol ${'and more '.repeat(12)}`)), [], 'too long for a name');
});

test('on the Write page: nobody named as paid, so what it was for suggests the ledger by meaning, never by text and never as the person\'s words', async () => {
  const meant = await scored(['petrol', 'petrol and wifi', 'gold coin', 'Gupta']);
  const [p] = await draftTasks(forWhat('payment', null, 'petrol'), 'Paid 500 cash for petrol', books(meant)) as any[];
  assert.equal(p.values.partyGuid, 'g-Vehicle Running Expenses');
  assert.deepEqual(p.notes.party, { from: 'suggested', text: 'You did not say who was paid. Closest by meaning to “petrol”: Vehicle Running Expenses. Check it.' });
  assert.equal(p.values.narration, 'petrol', 'the narration keeps the words');

  const [two] = await draftTasks(forWhat('payment', null, 'petrol and wifi'), 'Paid 500 cash for petrol and wifi', books(meant)) as any[];
  assert.equal(two.values.partyGuid, '');
  assert.equal(two.notes.party.from, 'missing');
  assert.match(two.notes.party.text, /^You did not say who was paid\. Closest by meaning to “petrol and wifi”: .+\. Choose one\.$/);
  assert.deepEqual(two.notes.party.choices.map((c: any) => c.name).sort(), ['Broadband Charges', 'Vehicle Running Expenses']);

  // Nothing at FLOOR or above (the pretend vectors cannot say "unrelated", so the scores are given as a real model would).
  const far = (name: string) => (name === 'gold coin' ? LEDGERS.map((l) => ({ ref: l.guid, kind: 'ledger' as const, score: FLOOR - 0.1 })) : meant(name));
  const [gold] = await draftTasks(forWhat('payment', null, 'gold coin'), 'Bought a gold coin for 500 cash', books(far)) as any[];
  assert.deepEqual([gold.values.partyGuid, gold.notes.party], ['', { from: 'missing', text: 'You did not say who or what was paid.' }], 'nothing close: as before');

  const [named] = await draftTasks(forWhat('payment', 'Gupta', 'petrol'), 'Paid 500 cash to Gupta for petrol', books(meant)) as any[];
  assert.equal(named.values.partyGuid, '', 'a name given: the narration is no second try');
  assert.match(named.notes.party.text, /^No ledger is called “Gupta”/);
  assert.ok(!/petrol|Vehicle/.test(named.notes.party.text), named.notes.party.text);

  const [unclear] = await draftTasks(forWhat('payment', 'Mehta', 'petrol'), 'Paid 500 cash for petrol', books(meant)) as any[];
  assert.deepEqual([unclear.values.partyGuid, unclear.notes.party.text], ['', 'The name was not clear. Choose one.'], 'a name the person never wrote: as before');
  assert.equal(unclear.values.accountGuid, 'g-Cash', 'the cash side as before, never from the narration');

  const [off] = await draftTasks(forWhat('payment', null, 'petrol'), 'Paid 500 cash for petrol', books()) as any[];
  assert.deepEqual([off.values.partyGuid, off.notes.party], ['', { from: 'missing', text: 'You did not say who or what was paid.' }], 'meaning off: as before');

  // Text matching is never tried on a narration: "Rent for October" must not fill a ledger that merely shares a word.
  const october = [...LEDGERS, led('October Sales', 'Sales Accounts')];
  const [rent] = await draftTasks(forWhat('payment', null, 'October'), 'Paid 500 cash for October', books(undefined, october)) as any[];
  assert.equal(rent.values.partyGuid, '');
});

test('a receipt with nobody named: "Received 1,873 bank interest" suggests Interest Received, and the note says who paid', async () => {
  const ledgers = [...LEDGERS, led('Interest Received', 'Indirect Incomes')];
  const meant = await scored(['bank interest'], ledgers);
  const [r] = await draftTasks(forWhat('receipt', null, 'bank interest', '1,873'), 'Received 1,873 cash bank interest', books(meant, ledgers)) as any[];
  assert.equal(r.values.partyGuid, 'g-Interest Received');
  assert.deepEqual(r.notes.party, { from: 'suggested', text: 'You did not say who paid. Closest by meaning to “bank interest”: Interest Received. Check it.' });
});

test('through the web service: the vectors are made in the background from Tally, used on the next request, and the AI never sees a ledger', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-meaning-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  const tally = new FakeTally();
  const G = 'aaaaaaaa-0000-0000-0000-000000000001';
  tally.co.ledgers.push({ metadata: { type: 'Ledger', name: 'Staff Welfare', reservedname: '' }, guid: { type: 'String', value: `${G}-40` }, parent: { type: 'String', value: 'Indirect Expenses' },
    isbillwiseon: { type: 'Logical', value: false }, alterid: { type: 'Number', value: ' 40' }, closingbalance: { type: 'Amount', value: '' } });
  const sent: unknown[][] = [];
  const read = async (...args: unknown[]) => { sent.push(args); return payment('tea and snacks'); };
  const embedded: string[][] = [];
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir,
    tallyTimeoutMs: 250, readers: { claude: { check: async () => {}, read, ask: async () => ({}) } as unknown as Reader }, embedder: pretend(embedded) });
  const url = `http://127.0.0.1:${await app.listen()}`;
  const call = async (u: string, body?: unknown) => {
    const r = await fetch(`${url}/api/${u}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any };
  };
  try {
    await call('settings', { edition: 'full', provider: 'claude' });
    await call('assistant/key', { provider: 'claude', key: 'sk-ant-' + 'k'.repeat(40) });
    const ask = () => call('assistant', { companyGuid: G, words: 'Paid 500 cash for tea and snacks', provider: 'claude' });
    const first = await ask();
    assert.equal(first.code, 200, JSON.stringify(first.body));
    assert.equal(first.body.tasks[0].values.partyGuid, '', 'the first time there are no vectors yet');
    for (let i = 0; i < 50 && !embedded.length; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 50));
    const second = await ask();
    assert.equal(second.body.tasks[0].values.partyGuid, `${G}-40`);
    assert.match(second.body.tasks[0].notes.party.text, /Closest by meaning: Staff Welfare\. Check it\./);
    assert.ok(embedded[0].some((t) => t.startsWith('Staff Welfare')), 'the ledger names were embedded on the server');
    assert.deepEqual(embedded.at(-1), ['tea and snacks'], 'then only the name the AI read');
    assert.ok(sent.every((args) => !JSON.stringify(args).includes('Staff Welfare')), 'nothing about the ledgers went to the AI');
    assert.equal(tally.writes.length, 0);
  } finally { await app.close(); tally.stop(); }
});

// Phase 5: the same, for bank lines. Looked up on this server only, never more than low, so never ticked.
const bankLine = (row: number, narration: string, direction: 'in' | 'out' = 'out') => ({ row, date: '20261202', narration, reference: '', paise: 45000, direction, balance: null });

test('the bank import\'s Ask: a name the AI read that no ledger is called is looked up by meaning, only as a suggestion', () => {
  const raw = { lines: [{ n: 1, kind: 'expense', name: 'CHAI POINT' }, { n: 2, kind: 'expense', name: 'MYSTERY' }] };
  const narrations = ['UPI/CHAI POINT/OK', 'UPI/MYSTERY/OK'];
  const scores = new Map([['CHAI POINT', [{ ref: 'g-Staff Welfare', kind: 'ledger' as const, score: 0.9 }, { ref: 'g-Office Rent', kind: 'ledger' as const, score: 0.3 }]],
    ['MYSTERY', [{ ref: 'g-Staff Welfare', kind: 'ledger' as const, score: 0.7 }, { ref: 'g-Office Rent', kind: 'ledger' as const, score: 0.69 }]]]);
  const [a, b] = placeAnswer(raw, narrations, ['out', 'out'], LEDGERS, 'g-HDFC Bank', (n) => scores.get(n));
  assert.deepEqual(a, { type: 'Payment', counterGuid: 'g-Staff Welfare', note: 'The AI read this as expense "CHAI POINT". Closest by meaning: Staff Welfare. Check it.' });
  assert.deepEqual(b, { type: 'Payment', counterGuid: '', note: 'The AI read this as expense "MYSTERY". Close by meaning: Staff Welfare or Office Rent. Choose one.' });
  const [off] = placeAnswer(raw, narrations, ['out', 'out'], LEDGERS, 'g-HDFC Bank');
  assert.equal(off.counterGuid, '', 'off: as before');
});

test('reconciling: a line nothing placed gets the closest ledger by meaning, low and checked, or a few to choose from; the agent may ask for them', async () => {
  const near = [{ ref: 'g-Staff Welfare', kind: 'ledger' as const, score: 0.92 }, { ref: 'g-Office Rent', kind: 'ledger' as const, score: 0.2 }];
  const close = [{ ref: 'g-Staff Welfare', kind: 'ledger' as const, score: 0.7 }, { ref: 'g-Broadband Charges', kind: 'ledger' as const, score: 0.69 }];
  const lines = [bankLine(2, 'UPI/CHAI POINT'), bankLine(3, 'UPI/SOMETHING'), bankLine(4, 'UPI/NOTHING')];
  const suggested = lines.map((l) => ({ ...l, type: 'Payment', counterGuid: '', how: 'none', note: '', state: 'needs', duplicate: null, ruleWords: '', key: '', sure: null, tick: false }));
  const work = { lines, ledgers: LEDGERS, bank: LEDGERS[1], book: [], suggested, receivable: [], payable: [], periodTo: '20261231', meant: new Map([[2, near], [3, close]]),
    tieRows: new Map(), leftLines: lines, leftBook: [], matchedBook: [] } as any;
  const resolveLine = async (row: number) => (await settle({ kind: 'line', row, line: lines.find((l) => l.row === row)!, party: null }, work)).item;
  const one = await resolveLine(2);
  assert.deepEqual([one.group, one.category, one.confidence, one.method, one.proposal], ['suggested', 'unrecorded', 'low', 'meaning', { action: 'post', type: 'Payment', counterGuid: 'g-Staff Welfare', bills: [] }]);
  assert.equal(one.reason, 'Not in Tally. Closest by meaning to what the narration says: Staff Welfare. Check it.');
  assert.equal(one.evidence, 'Staff Welfare (meaning)', 'no narration in the trail');
  const few = await resolveLine(3);
  assert.deepEqual([few.group, few.proposal, few.alternatives.map((a: any) => a.proposal.counterGuid)], ['unsure', null, ['g-Staff Welfare', 'g-Broadband Charges']]);
  assert.equal((await resolveLine(4)).method, '', 'nothing close: as before');

  // The agent's tool: offered only when there is something to show, ledgers only, worked out before asking.
  assert.ok(!jobFor(lines[0]).tools.some((t) => t.name === 'ledgers_by_meaning'));
  assert.ok(jobFor(lines[0], true).tools.some((t) => t.name === 'ledgers_by_meaning'));
  const ctx = { line: lines[0], loaded: work, learned: new Map(), claimed: new Set<string>() };
  assert.deepEqual(JSON.parse(runTool(ctx, { id: '1', name: 'ledgers_by_meaning', input: {} })), { ledgers: [{ name: 'Staff Welfare', kind: 'ledger', closeness: 0.92 }] });
  assert.deepEqual(JSON.parse(runTool({ ...ctx, line: lines[2] }, { id: '1', name: 'ledgers_by_meaning', input: {} })), { error: 'No such tool.' });
});

test('through the web service: reconciling and the bank import\'s Ask use the vectors once made, and send nothing new to the AI', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-meaning-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  const tally = new FakeTally();
  const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`;
  tally.co.ledgers.push({ metadata: { type: 'Ledger', name: 'Staff Welfare', reservedname: '' }, guid: { type: 'String', value: `${G}-40` }, parent: { type: 'String', value: 'Indirect Expenses' },
    isbillwiseon: { type: 'Logical', value: false }, alterid: { type: 'Number', value: ' 40' }, closingbalance: { type: 'Amount', value: '' } });
  // A second expense ledger, so that "the only expense ledger" does not decide it before meaning does.
  tally.co.ledgers.push({ metadata: { type: 'Ledger', name: 'Office Rent', reservedname: '' }, guid: { type: 'String', value: `${G}-41` }, parent: { type: 'String', value: 'Indirect Expenses' },
    isbillwiseon: { type: 'Logical', value: false }, alterid: { type: 'Number', value: ' 41' }, closingbalance: { type: 'Amount', value: '' } });
  const sent: unknown[] = [];
  const ask = async (_key: string, job: any) => { sent.push(job); return { lines: [{ n: 1, kind: 'expense', name: 'TEA STALL' }] }; };
  const embedded: string[][] = [];
  const app = createApp({ tallyPort: await tally.start(), appPort: 0 }, { webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir,
    tallyTimeoutMs: 250, readers: { claude: { check: async () => {}, read: async () => ({ tasks: [] }), ask } as unknown as Reader }, embedder: pretend(embedded) });
  const url = `http://127.0.0.1:${await app.listen()}`;
  const call = async (u: string, body?: unknown) => {
    const r = await fetch(`${url}/api/${u}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { code: r.status, body: await r.json() as any };
  };
  try {
    await call('settings', { edition: 'full', provider: 'claude' });
    await call('assistant/key', { provider: 'claude', key: 'sk-ant-' + 'k'.repeat(40) });
    const rows = [['02/12/2026', 'UPI/412345678901/CHAI POINT/XYZZY', '450.00', '', '99550.00']];
    const start = (n: number) => call('reconcile/start', { companyGuid: G, bankGuid: BANK, rows, columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 + n });
    const first = await start(0);
    assert.equal(first.code, 200, JSON.stringify(first.body));
    assert.equal(first.body.items[0].group, 'unsure', 'no vectors yet');
    // Wait for the ledgers' vectors, not just any embedding: the line itself is looked up first, before the vectors are made.
    for (let i = 0; i < 150 && !embedded.some((texts) => texts.some((t) => t.startsWith('Staff Welfare'))); i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 50));
    const again = await call('reconcile/start', { companyGuid: G, bankGuid: BANK, rows: [['02/12/2026', 'UPI/412345678901/CHAI POINT/XYZZY', '450.00', '', '99550.00'], ['02/12/2026', 'X', '1.00', '', '99549.00']], columns: guessColumns(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']), first: 2 });
    const it = again.body.items.find((x: any) => x.row === 2);
    assert.deepEqual([it.group, it.confidence, it.method, it.proposal?.counterGuid], ['suggested', 'low', 'meaning', `${G}-40`]);
    assert.ok(embedded.some((texts) => texts.some((t) => /CHAI POINT/i.test(t))), 'the line was looked up on this server');

    const asked = await call('bank/ask', { companyGuid: G, bankGuid: BANK, provider: 'claude', lines: [{ narration: 'UPI/TEA STALL/123456789', direction: 'out' }] });
    assert.equal(asked.code, 200, JSON.stringify(asked.body));
    assert.deepEqual([asked.body[0].counterGuid, asked.body[0].note], [`${G}-40`, 'The AI read this as expense "TEA STALL". Closest by meaning: Staff Welfare. Check it.']);
    assert.ok(!JSON.stringify(sent).includes('Staff Welfare'), 'no ledger went to the AI');
    assert.equal(tally.writes.length, 0);
  } finally { await app.close(); tally.stop(); }
});
