// The reconciliation graph by category (server/reconcile/categories/) against the settling it replaced (test/legacy/resolve.ts): for the same
// work, every item must come out the same, field for field, alternatives in order. The inputs are made up by a seeded generator, so a failure
// names its seed and can be run again on its own: CATEGORIES_SEED=1234 node --test test/categories.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Line } from '../server/bank/lines.ts';
import type { How, Suggested } from '../server/bank/suggest.ts';
import type { Item, Loaded } from '../server/reconcile/graph.ts';
import { exactMatch, type Book } from '../server/reconcile/match.ts';
import type { Subject, Work } from '../server/reconcile/categories/kit.ts';
import type { Ledger } from '../server/tally/client.ts';
import { resolveEntry, resolveLine } from './legacy/resolve.ts';
import { HOWS, ledger, makeCase } from './reconcile-cases.ts';

/** The work as graph.ts's 'exact' node builds it. */
function workOf(loaded: Loaded): Work {
  const x = exactMatch(loaded.lines, loaded.book);
  const matchedBook = loaded.book.filter((b) => x.matched.some((m) => m.guid === b.guid));
  return { ...loaded, tieRows: new Map(x.ties.map((t) => [t.row, t.guids])), leftLines: x.lines, leftBook: x.book, matchedBook };
}
/** The items graph.ts's 'resolve' node settles, as it builds their subjects, with what the old code made of each. */
function itemsOf(w: Work): { subject: Subject; legacy: Item }[] {
  return [
    ...w.leftLines.map((l) => ({ subject: { kind: 'line', row: l.row, line: l, party: null } as Subject, legacy: resolveLine(l.row, w) })),
    ...w.leftBook.filter((b) => b.date <= w.periodTo).map((b) => ({ subject: { kind: 'entry', guid: b.guid, entry: b } as Subject, legacy: resolveEntry(b.guid, w) })),
  ];
}

const one = process.env.CATEGORIES_SEED;
const SEEDS = one ? [Number(one)] : Array.from({ length: 450 }, (_, i) => 1000 + i);

// ---------------------------------------------------------------------------------------------------------------------------------------
// The generator itself: deterministic, and it reaches every branch of the old code.

test('the generator is deterministic, and the old code gives the same items twice for the same work', () => {
  for (const seed of SEEDS.slice(0, 60)) {
    const a = makeCase(seed), b = makeCase(seed);
    assert.deepEqual(a.loaded, b.loaded, `seed ${seed}: two cases from one seed differ`);
    const wa = workOf(a.loaded), wb = workOf(structuredClone(b.loaded));
    assert.deepEqual(itemsOf(wa).map((x) => x.legacy), itemsOf(wb).map((x) => x.legacy), `seed ${seed}: the old code is not repeatable`);
  }
});

test('the generated cases reach every branch of the old code, and each line or entry comes out as the generator meant', () => {
  if (one) return;
  const counts = new Map<string, number>();
  const add = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
  let items = 0;
  for (const seed of SEEDS) {
    const c = makeCase(seed);
    const w = workOf(c.loaded);
    for (const { legacy: it } of itemsOf(w)) {
      items++;
      add(`category:${it.category}`);
      add(`method:${it.method}`);
      if (it.method.endsWith('+bills')) add('method:<how>+bills');
      if (it.category === 'unknown' && it.method === 'meaning') add('meaning choices');
      if (it.category === 'unknown' && it.method !== 'meaning') add(`unknown:${it.evidence === 'nothing found' ? 'nothing found' : 'from note'}`);
      if (it.category === 'date') add(`date:${it.reason === 'Tally will not take this date.' ? 'no note' : 'note'}`);
      if (it.confidence) add(`confidence:${it.confidence}`);
      if (it.proposal?.action === 'post') add(`type:${it.proposal.type}`);
      for (const k of ['less 1%', 'less 2%', 'less 10%', 'round-off', 'exactly', 'other way', 'two digits swapped', 'one digit different', 'A cheque', 'Near the end', 'Check it.', 'dates close', 'and date as', 'Part of bill'])
        if (it.reason.includes(k) || it.evidence.includes(k)) add(`says:${k}`);
      if (it.category === 'part' && it.alternatives.length > 1) add('part:several bills');
      if (it.category === 'tie' && it.alternatives.length > 2) add('tie:three');
      // What the generator meant, against what came out.
      const tag = c.tags.get(it.id);
      const fits: Record<string, (x: Item) => boolean> = {
        tie: (x) => x.category === 'tie', typo: (x) => x.category === 'typo', typo2: (x) => x.category !== 'typo', date: (x) => x.category === 'date',
        unknown: (x) => x.category === 'unknown' && x.method !== 'meaning', 'meaning:choices': (x) => x.category === 'unknown' && x.method === 'meaning',
        'meaning:pick': (x) => x.method === 'meaning' && x.category === 'unrecorded', unrecorded: (x) => x.category === 'unrecorded' && !x.method.endsWith('+bills'),
        'unrecorded?': (x) => ['unrecorded', 'lump', 'part'].includes(x.category), /* billed for another line */ 'bills:unrecorded': (x) => x.category === 'unrecorded' && x.method.endsWith('+bills'),
        'bills:lump': (x) => x.category === 'lump', part: (x) => x.category === 'part', duplicate: (x) => x.category === 'duplicate',
        pending: (x) => x.category === 'pending', 'pending:likely': (x) => x.category === 'pending' && x.confidence === 'high', 'pending:check': (x) => x.category === 'pending' && x.confidence === 'low',
      };
      if (tag === 'typo2') add('typo:two slips fit');
      if (tag && tag !== 'exact' && tag !== 'other' && tag !== 'plain') {
        assert.ok(fits[tag], `seed ${seed}: no check for the tag ${tag}`);
        assert.ok(fits[tag](it), `seed ${seed}, ${it.id}: meant as ${tag}, the old code made it ${JSON.stringify(it)}`);
      }
    }
    // Every line meant to match exactly did.
    for (const l of w.leftLines) assert.notEqual(c.tags.get(`row:${l.row}`), 'exact', `seed ${seed}: row ${l.row} was meant to match exactly`);
  }
  const need = ['category:tie', 'category:typo', 'category:date', 'category:unknown', 'meaning choices', 'category:unrecorded', 'category:lump', 'category:part',
    'category:duplicate', 'category:pending', 'method:meaning', 'method:meaning+bills', 'method:<how>+bills', 'method:typo', 'method:exact', 'method:duplicate', 'method:pending',
    ...HOWS.filter((h) => h !== 'none').map((h) => `method:${h}`),
    // suggest() gives 'transfer' only for a cash or bank ledger (a contra), never with bills.
    ...HOWS.filter((h) => h !== 'none' && h !== 'transfer').map((h) => `method:${h}+bills`),
    'unknown:nothing found', 'unknown:from note', 'date:no note', 'date:note', 'confidence:high', 'confidence:medium', 'confidence:low',
    'type:Receipt', 'type:Payment', 'type:Contra', 'says:less 1%', 'says:less 2%', 'says:less 10%', 'says:round-off', 'says:exactly', 'says:other way',
    'says:two digits swapped', 'says:one digit different', 'says:A cheque', 'says:Near the end', 'says:Check it.', 'says:dates close', 'says:and date as',
    'says:Part of bill', 'part:several bills', 'tie:three', 'typo:two slips fit'];
  const short = need.filter((k) => (counts.get(k) ?? 0) < 3);
  const table = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(', ');
  assert.deepEqual(short, [], `branches hit fewer than 3 times in ${SEEDS.length} cases (${items} items): ${table}`);
  console.log(`# ${SEEDS.length} cases, ${items} items: ${table}`);
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// The equivalence: the graph by category against the old code, item for item.

const strip = (it: Item): Item => { const { found: _found, ...rest } = it; return rest; };

test('the graph by category settles every item exactly as the old code did', async () => {
  const { settle } = await import('../server/reconcile/categories/flow.ts');
  const wrong: string[] = [];
  let compared = 0;
  const t = Date.now();
  for (const seed of SEEDS) {
    const w = workOf(makeCase(seed).loaded);
    for (const { subject, legacy } of itemsOf(w)) {
      compared++;
      const id = legacy.id;
      let got: Item | string;
      try { got = strip((await settle(subject, w)).item); }
      catch (e) { got = `threw: ${(e as Error).stack ?? e}`; }
      try { assert.deepEqual(got, legacy); }
      catch {
        wrong.push(`seed ${seed}, ${id} (CATEGORIES_SEED=${seed} to run it alone)\n  old: ${JSON.stringify(legacy)}\n  new: ${typeof got === 'string' ? got : JSON.stringify(got)}`);
      }
    }
  }
  const byCategory = new Map<string, number>();
  for (const x of wrong) { const c = /"category":"(\w+)"/.exec(x)?.[1] ?? '?'; byCategory.set(c, (byCategory.get(c) ?? 0) + 1); }
  assert.equal(wrong.length, 0, `${wrong.length} of ${compared} items differ (${Date.now() - t} ms; by the old category: ${[...byCategory].map(([k, v]) => `${k} ${v}`).join(', ')}). The first:\n${wrong.slice(0, 3).join('\n')}`);
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// The flow itself, on hand-made items.

const L = {
  bank: ledger('L-bank', 'City Bank', { kind: 'bank', group: 'Bank Accounts' }),
  cash: ledger('L-cash', 'Cash', { kind: 'cash', group: 'Cash-in-Hand' }),
  sharma: ledger('L-sharma', 'Sharma Traders', { billWise: true }),
  rent: ledger('L-rent', 'Office Rent', { group: 'Indirect Expenses' }),
  welfare: ledger('L-welfare', 'Staff Welfare', { group: 'Indirect Expenses' }),
};
const hand = (over: Partial<Loaded>): Loaded => ({ lines: [], ledgers: Object.values(L), bank: L.bank, book: [], suggested: [], receivable: [], payable: [], periodTo: '20261231', ...over });
const handLine = (row: number, date: string, paise: number, direction: 'in' | 'out' = 'in'): Line => ({ row, date, narration: 'NEFT CR/SHARMA TRADERS', reference: '', paise, direction, balance: null });
const handEntry = (guid: string, date: string, paise: number, direction: 'in' | 'out' = 'in'): Book =>
  ({ guid, masterId: 1, type: direction === 'in' ? 'Receipt' : 'Payment', number: guid, date, paise, direction, others: ['Sharma Traders'], narration: '', numbers: [], bankDate: '' });
const said = (l: Line, counter: Ledger | null, how: How = 'name', type: Suggested['type'] = 'Receipt'): Suggested =>
  ({ ...l, type, counterGuid: counter?.guid ?? '', how, note: '', state: counter ? 'ready' : 'needs', duplicate: null, ruleWords: '', key: '', sure: null, tick: false, sureEnough: false });
async function settleRow(loaded: Loaded, row: number) {
  const { settle } = await import('../server/reconcile/categories/flow.ts');
  const w = workOf(loaded);
  const l = w.leftLines.find((x) => x.row === row)!;
  assert.ok(l, `row ${row} should be left after the exact matches`);
  const r = await settle({ kind: 'line', row, line: l, party: null }, w);
  assert.deepEqual(strip(r.item), resolveLine(row, w), 'the same item as the old code');
  return r;
}

test('flow: when neither category of the first round finds anything, the next two are tried', async () => {
  // Two entries are each a typing slip of the line, so the typing-slip category could apply but picks neither; Sharma Traders' one open bill is
  // larger than the line, so no bills settle it exactly. Round 1 (typing slip, bills) finds nothing; round 2 finds part of the bill.
  const l = handLine(2, '20261210', 123400);
  const r = await settleRow(hand({
    lines: [l], book: [handEntry('a', '20261209', 124300), handEntry('b', '20261212', 123500)],
    suggested: [said(l, L.sharma)], receivable: [{ name: 'INV/1', party: 'Sharma Traders', due: 500000 }],
  }), 2);
  assert.equal(r.found.category, 'part');
  assert.equal(r.found.rounds, 2);
});

test('flow: when both categories of a round find something, the earlier in precedence wins', async () => {
  // Two entries of the same amount within 3 days (a tie) and one a digit off (a typing slip): both find something; the tie comes first.
  const l = handLine(2, '20261210', 250000);
  const r = await settleRow(hand({
    lines: [l], book: [handEntry('t1', '20261208', 250000), handEntry('t2', '20261212', 250000), handEntry('s', '20261211', 250900)],
    suggested: [said(l, L.sharma)],
  }), 2);
  assert.equal(r.found.category, 'tie');
  assert.equal(r.found.rounds, 1);
  assert.ok(r.found.tried.some((t) => t.startsWith('Typing slip')), `the typing slip ran beside the tie: ${JSON.stringify(r.found.tried)}`);
});

test('flow: when nothing is found, what the party step said is shown', async () => {
  // Tally will not take the date.
  const a = handLine(2, '20261210', 99900);
  const r1 = await settleRow(hand({ lines: [a], suggested: [{ ...said(a, null), state: 'date', note: 'Before the books begin.' }] }), 2);
  assert.equal(r1.found.category, 'none');
  assert.equal(r1.item.category, 'date');
  // Nobody found, but two ledgers close by meaning to choose from.
  const b = handLine(3, '20261211', 45600, 'out');
  const r2 = await settleRow(hand({ lines: [b], suggested: [said(b, null, 'none', 'Payment')],
    meant: new Map([[3, [{ ref: 'L-welfare', kind: 'ledger', score: 0.8 }, { ref: 'L-rent', kind: 'ledger', score: 0.78 }]]]) }), 3);
  assert.equal(r2.found.category, 'none');
  assert.equal(r2.item.method, 'meaning');
  assert.equal(r2.item.alternatives.length, 2);
  // Nobody found at all.
  const c = handLine(4, '20261212', 77700, 'out');
  const r3 = await settleRow(hand({ lines: [c], suggested: [said(c, null, 'none', 'Payment')] }), 4);
  assert.equal(r3.found.category, 'none');
  assert.equal(r3.item.evidence, 'nothing found');
});
