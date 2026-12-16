// The Playground's workflows (server/playground/workflow.ts, run.ts): the built-in template must settle every item exactly as the built-in
// Reconcile does (categories/flow.ts, itself checked against the old code by test/categories.test.ts), on the same generated cases; a saved
// workflow is checked before it runs; and a workflow of one's own changes only what it says.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, exactStep, subjectsOf, type Item } from '../server/reconcile/graph.ts';
import { settle } from '../server/reconcile/categories/flow.ts';
import { CATEGORIES } from '../server/reconcile/categories/index.ts';
import { compare, newProgress, runBuiltIn, runWorkflow } from '../server/playground/run.ts';
import { compile, template, validate, VERSION, type Workflow } from '../server/playground/workflow.ts';
import { makeCase } from './reconcile-cases.ts';

const one = process.env.CATEGORIES_SEED;
// 150 of the oracle's 450 cases (all of them with PLAYGROUND_ALL=1): enough to reach every category and strategy, which the first test asserts.
const SEEDS = one ? [Number(one)] : Array.from({ length: process.env.PLAYGROUND_ALL ? 450 : 150 }, (_, i) => 1000 + i);
/** What is shown for an item, without how it was found (the trail's words differ: one category at a time instead of two). */
const shown = (it: Item) => { const { found: _f, path: _p, ...rest } = it as Item & { path?: string[] }; return rest; };

test('the built-in template settles every item exactly as the built-in Reconcile, found by the same category and strategy', async () => {
  const flow = compile(validate(template()).workflow!);
  const wrong: string[] = [];
  const reached = new Set<string>();
  let compared = 0;
  for (const seed of SEEDS) {
    const { work } = exactStep(makeCase(seed).loaded);
    for (const subject of subjectsOf(work)) {
      compared++;
      const [mine, theirs] = [await flow.settle(subject, work), await settle(subject, work)];
      const a = { ...shown(mine.item), category: mine.found.category, strategy: mine.found.strategy };
      const b = { ...shown(theirs.item), category: theirs.found.category, strategy: theirs.found.strategy };
      reached.add(`${b.category}: ${b.strategy}`);
      try { assert.deepEqual(a, b); } catch { wrong.push(`seed ${seed}, ${theirs.item.id}\n  built-in: ${JSON.stringify(b)}\n  template: ${JSON.stringify(a)}`); }
    }
  }
  assert.ok(compared > 1000, `only ${compared} items compared`);
  if (!one) {
    const every = ['none: ', ...CATEGORIES.flatMap((c) => c.strategies.map((x) => `${c.key}: ${x.label}`))];
    assert.deepEqual(every.filter((x) => !reached.has(x)), [], 'every category and strategy found something in the cases compared');
  }
  assert.equal(wrong.length, 0, `${wrong.length} of ${compared} items differ. The first:\n${wrong.slice(0, 3).join('\n')}`);
});

test('a whole run with the template, through the checker, shows what the built-in shows', async () => {
  const flow = compile(template());
  for (const seed of SEEDS.slice(0, 30)) {
    const { loaded } = makeCase(seed);
    const { matched, work } = exactStep(loaded);
    const theirs: Item[] = [];
    for (const subject of subjectsOf(work)) { const r = await settle(subject, work); theirs.push({ ...r.item, found: r.found }); }
    const expected = check([...matched, ...theirs], loaded).map(shown);
    const got = await runWorkflow(loaded, flow);
    assert.deepEqual(got.map(shown), expected, `seed ${seed}`);
    for (const it of got.filter((x) => x.category !== 'exact')) assert.equal(it.path[0], 'start', 'each item says the nodes it went through');
  }
});

test('phase 4: compared with the built-in Reconcile, the template differs nowhere, and a workflow without a category differs only where it would act', async () => {
  const flow = compile(template());
  const noBills = compile(validate({ ...template(), nodes: template().nodes.filter((n) => n.id !== 'bills'),
    edges: template().edges.filter((e) => e.from !== 'bills').map((e) => (e.to === 'bills' ? { ...e, to: 'part' } : e)) }).workflow!);
  let items = 0, differ = 0;
  for (const seed of SEEDS.slice(0, 20)) {
    const { loaded } = makeCase(seed);
    const p = newProgress();
    const builtIn = await runBuiltIn(loaded, p);
    const same = compare(await runWorkflow(loaded, flow, p), builtIn);
    assert.deepEqual(same.filter((it) => it.differs!.length).map((it) => it.id), [], `seed ${seed}: the template is the built-in`);
    assert.equal(p.builtInDone, p.total);
    assert.equal(p.nodes.start, p.total, 'every item the workflow settles is counted at Start');
    items += same.length;
    // Without "Settles bills", every item the built-in settled with it differs; nothing it settled another way does.
    for (const it of compare(await runWorkflow(loaded, noBills), builtIn)) {
      if (it.builtIn?.found?.category === 'bills') { differ++; assert.ok(it.differs!.length, `seed ${seed} ${it.id}`); }
      else assert.deepEqual(it.differs, [], `seed ${seed} ${it.id}: ${it.builtIn?.found?.label}`);
    }
  }
  assert.ok(items > 100 && differ > 3, `${items} items compared, ${differ} settled by bills`);
});

test('the template is a valid workflow, and LangGraph compiles it with one node per step', () => {
  const t = template();
  assert.deepEqual(validate(t), { workflow: t, problems: [] });
  const shape = compile(t).graph();
  assert.deepEqual(Object.keys(shape.nodes).sort(), ['__end__', '__start__', ...t.nodes.map((n) => `n_${n.id}`)].sort());
  assert.ok(shape.edges.some((e) => e.source === 'n_tie' && e.target === 'n_end' && e.conditional));
  assert.ok(shape.edges.some((e) => e.source === 'n_end' && e.target === '__end__'));
});

const base = (): Workflow => template();
const problemsOf = (w: unknown) => validate(w).problems;
test('a workflow is checked before it is saved or run, and each problem is said in a sentence', () => {
  assert.match(problemsOf(null)[0], /not a workflow/);
  assert.match(problemsOf({ ...base(), version: 2 })[0], /version 2; this app reads version 1/);
  const w = base();
  assert.match(problemsOf({ ...w, nodes: [...w.nodes, { id: 'Bad Name', type: 'end' }] })[0], /not allowed/);
  assert.match(problemsOf({ ...w, nodes: [...w.nodes, { id: 'end', type: 'end' }] })[0], /Two nodes are called "end"/);
  assert.match(problemsOf({ ...w, nodes: [...w.nodes, { id: 'x', type: 'post' }] })[0], /unknown kind/, 'no node that writes, or any other');
  assert.match(problemsOf({ ...w, nodes: w.nodes.map((n) => (n.id === 'bills' ? { ...n, strategies: ['nope'] } : n)) }).join(' '), /no strategy called "nope".*no strategy chosen/);
  assert.match(problemsOf({ ...w, nodes: w.nodes.map((n) => (n.id === 'bills' ? { ...n, category: 'guess' } : n)) })[0], /names no category/);
  assert.match(problemsOf({ ...w, edges: w.edges.filter((e) => !(e.from === 'bills' && e.port === 'nothing')) })[0], /"bills" \(Settles bills\) has nothing connected to "found nothing"/);
  assert.match(problemsOf({ ...w, edges: [...w.edges, { from: 'bills', port: 'nothing', to: 'end' }] })[0], /two connections from "found nothing"/);
  assert.match(problemsOf({ ...w, edges: w.edges.map((e) => (e.from === 'bills' && e.port === 'found' ? { ...e, to: 'part' } : e)) })[0], /"found" must lead to an End/);
  assert.match(problemsOf({ ...w, edges: w.edges.map((e) => (e.from === 'part' && e.port === 'nothing' ? { ...e, to: 'tie' } : e)) })[0], /round in a circle/);
  assert.match(problemsOf({ ...w, edges: [...w.edges, { from: 'end', port: 'next', to: 'party' }] })[0], /has no exit "next"/);
  assert.match(problemsOf({ ...w, edges: w.edges.map((e) => (e.to === 'party' ? { ...e, to: 'party' } : e)).concat([{ from: 'party', port: 'next', to: 'start' }]) })[0], /two connections|back to Start/);
  const orphan = { ...w, nodes: [...w.nodes, { id: 'extra', type: 'category', category: 'pending', strategies: ['cheque'] }], edges: [...w.edges, { from: 'extra', port: 'found', to: 'end' }, { from: 'extra', port: 'nothing', to: 'end' }] };
  assert.match(problemsOf(orphan)[0], /Nothing leads to "extra"/);
  assert.match(problemsOf({ version: VERSION, nodes: [{ id: 'end', type: 'end' }], edges: [] })[0], /needs a Start/);
  // Unknown fields are dropped, and the strategies are kept in the category's own order.
  const tidy = validate({ ...w, secret: 'x', nodes: w.nodes.map((n) => (n.id === 'bills' ? { ...n, strategies: ['roundoff', 'exact'], note: 'x' } : n)) }).workflow!;
  assert.ok(!('secret' in tidy));
  assert.deepEqual(tidy.nodes.find((n) => n.id === 'bills'), { id: 'bills', type: 'category', category: 'bills', strategies: ['exact', 'roundoff'] });
});

test('a workflow of one\'s own changes only what it says: no "Who it is with", or only lines coming in tried for bills', async () => {
  // Without "Who it is with", no line has a party: bills and payments on account cannot be found; nothing else changes for entries.
  const noParty: Workflow = { version: VERSION, nodes: base().nodes.filter((n) => n.id !== 'party'), edges: base().edges.filter((e) => e.from !== 'party').map((e) => (e.to === 'party' ? { ...e, to: 'tie' } : e)) };
  const branchy: Workflow = {
    version: VERSION,
    nodes: [{ id: 'start', type: 'start' }, { id: 'party', type: 'party' }, { id: 'which', type: 'branch', on: 'direction' },
      { id: 'bills', type: 'category', category: 'bills', strategies: ['exact'] }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', port: 'next', to: 'party' }, { from: 'party', port: 'next', to: 'which' }, { from: 'which', port: 'in', to: 'bills' },
      { from: 'which', port: 'out', to: 'end' }, { from: 'bills', port: 'found', to: 'end' }, { from: 'bills', port: 'nothing', to: 'end' }],
  };
  const [a, b] = [compile(validate(noParty).workflow!), compile(validate(branchy).workflow!)];
  let billsIn = 0;
  for (const seed of SEEDS.slice(0, 40)) {
    const { work } = exactStep(makeCase(seed).loaded);
    for (const subject of subjectsOf(work)) {
      const theirs = await settle(subject, work);
      const x = await a.settle(subject, work);
      assert.ok(!x.path.includes('party'));
      if (subject.kind === 'entry') assert.deepEqual(shown(x.item), shown(theirs.item), 'an entry never needed a party');
      else assert.ok(!['bills', 'part', 'unrecorded'].includes(x.found.category), 'no party, so no bills and no payment on account');
      const y = await b.settle(subject, work);
      if (y.found.category === 'bills') {
        billsIn++;
        assert.equal(subject.kind === 'line' && subject.line.direction, 'in');
        assert.equal(y.found.strategy, CATEGORIES.find((c) => c.key === 'bills')!.strategies[0].label);
        assert.deepEqual(y.path, ['start', 'party', 'which', 'bills', 'end']);
      }
      if (subject.kind === 'line' && subject.line.direction === 'out') assert.deepEqual(y.path, ['start', 'party', 'which', 'end']);
    }
  }
  assert.ok(billsIn > 0, 'some lines coming in were settled by bills');
});
