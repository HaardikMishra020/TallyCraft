// The Playground editor's changes to a workflow (web/src/workflowEdit.ts, phase 3), checked against the server's own checks: what the editor
// builds is what `validate` accepts, and each change leaves the old workflow as it was, for undo.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATEGORIES } from '../server/reconcile/categories/index.ts';
import { compile, NODE_TYPES, template, validate, type Workflow } from '../server/playground/workflow.ts';
import {
  addNode, blank, connect, disconnect, freeExit, labelOf, moveTo, namedIn, placed, removeNodes, setBranch, setCategory, setStrategies, uniqueId,
  unplaced, type Palette,
} from '../web/src/workflowEdit.ts';

const palette: Palette = {
  nodeTypes: NODE_TYPES,
  categories: CATEGORIES.map((c) => ({ key: c.key, label: c.label, on: c.on, strategies: c.strategies.map((s) => ({ key: s.key, label: s.label, about: s.about })) })),
};
const cat = (key: string) => palette.categories.find((c) => c.key === key)!;
const at = { x: 0, y: 0 };
const problems = (w: Workflow) => validate(w).problems;
const frozen = (w: Workflow) => JSON.stringify(w);

test('a workflow built step by step in the editor passes the checks after each step, and no change alters the one before it', () => {
  let w = blank();
  assert.deepEqual(problems(w), [], 'Start to End is a workflow');

  // Start has no free exit: "Who it is with" goes in between Start and End.
  const before = frozen(w);
  let r = addNode(w, 'party', at, { after: 'start' });
  assert.equal(frozen(w), before, 'the old workflow is left as it was');
  w = r.w;
  assert.deepEqual(w.edges, [{ from: 'start', port: 'next', to: 'party' }, { from: 'party', port: 'next', to: 'end' }]);
  assert.deepEqual(problems(w), []);

  // A category after it goes in between too: "found nothing" on to End as before, and "found" to an End at once.
  r = addNode(w, 'category', at, { after: 'party', category: cat('bills') });
  w = r.w;
  assert.equal(r.id, 'bills');
  assert.deepEqual(w.nodes.find((n) => n.id === 'bills')!.strategies, cat('bills').strategies.map((s) => s.key), 'all its strategies to start with');
  assert.deepEqual(problems(w), []);

  // The same category again is told apart by its name; after "bills" it takes the place of its "found nothing".
  r = addNode(w, 'category', at, { after: 'bills', category: cat('unrecorded') });
  w = r.w;
  assert.deepEqual(w.edges.filter((e) => e.from === 'bills' || e.from === r.id).map((e) => `${e.from}.${e.port}>${e.to}`).sort(),
    ['bills.found>end', 'bills.nothing>unrecorded', 'unrecorded.found>end', 'unrecorded.nothing>end']);
  assert.equal(uniqueId(w, 'bills'), 'bills-2');
  assert.deepEqual(problems(w), []);

  // A branch leaves one exit for the person to choose: the checks say so, in words.
  r = addNode(w, 'branch', at, { after: 'party' });
  w = r.w;
  assert.equal(freeExit(w, 'branch'), 'entry');
  assert.deepEqual(problems(w), ['"branch" (Line or entry?) has nothing connected to "an entry in Tally".']);
  w = connect(w, 'branch', 'entry', 'unrecorded');
  assert.deepEqual(problems(w), []);

  // After that branch's free exit, a category at the end of the chain: both its exits go to the End.
  const chain = addNode(addNode(blank(), 'branch', at, { after: 'start' }).w, 'category', at, { after: 'branch', category: cat('pending') });
  assert.deepEqual(chain.w.edges.filter((e) => e.from === 'pending').map((e) => `${e.port}>${e.to}`).sort(), ['found>end', 'nothing>end']);
  assert.deepEqual(problems(chain.w), []);

  // What it settles, compiled and run on nothing, is still a graph LangGraph accepts.
  assert.ok(compile(validate(w).workflow!).graph().nodes);
});

test('connections: one per exit, never to Start or to itself, and none left from a step that is gone', () => {
  let w = template();
  assert.equal(connect(w, 'tie', 'nothing', 'start'), w, 'nothing leads back to Start');
  assert.equal(connect(w, 'tie', 'nothing', 'tie'), w, 'nor to itself');
  assert.equal(connect(w, 'tie', 'line', 'end'), w, 'a category has no exit "line"');
  w = connect(w, 'tie', 'nothing', 'bills');
  assert.deepEqual(w.edges.filter((e) => e.from === 'tie').map((e) => `${e.port}>${e.to}`).sort(), ['found>end', 'nothing>bills'], 'replaced, not added');
  assert.match(problems(w).join(' '), /Nothing leads to "typo" \(Typing slip\)/);

  assert.equal(removeNodes(w, ['start']), w, 'Start stays');
  const gone = removeNodes(template(), ['typo']);
  assert.ok(!gone.edges.some((e) => e.from === 'typo' || e.to === 'typo'));
  assert.deepEqual(problems(gone), ['"tie" (Equal fits) has nothing connected to "found nothing".']);
  assert.deepEqual(disconnect(template(), 'tie', 'found').edges.filter((e) => e.from === 'tie').map((e) => e.port), ['nothing']);
});

test('a step\'s settings: strategies in the category\'s own order, a new category with all of its, a branch\'s exits with what it looks at', () => {
  let w = template();
  const bills = cat('bills');
  const [first, second] = bills.strategies.map((s) => s.key);
  w = setStrategies(w, 'bills', bills, [second, first]);
  assert.deepEqual(w.nodes.find((n) => n.id === 'bills')!.strategies, [first, second].filter(Boolean));
  w = setStrategies(w, 'bills', bills, []);
  assert.deepEqual(problems(w), ['"bills" (Settles bills) has no strategy chosen.']);
  w = setCategory(w, 'bills', cat('part'));
  assert.deepEqual(w.nodes.find((n) => n.id === 'bills')!.strategies, cat('part').strategies.map((s) => s.key));
  assert.equal(labelOf(w.nodes.find((n) => n.id === 'bills')!, palette), 'Part payment');

  let b = addNode(blank(), 'branch', at, { after: 'start' }).w;
  b = connect(b, 'branch', 'entry', 'end');
  assert.deepEqual(problems(b), []);
  b = setBranch(b, 'branch', 'direction');
  assert.deepEqual(b.edges.filter((e) => e.from === 'branch'), [], 'the old exits go with what it looked at');
  assert.equal(labelOf(b.nodes.find((n) => n.id === 'branch')!, palette), 'Money in or out?');
  assert.deepEqual(problems(b), ['"branch" (Money in or out?) has nothing connected to "money in".', '"branch" (Money in or out?) has nothing connected to "money out".']);
});

test('where steps are put is kept, rounded, through the checks; and a problem names the steps to show', () => {
  const w = moveTo(template(), { start: { x: 10.4, y: 20.6 } });
  assert.ok(!placed(w));
  const all = moveTo(w, Object.fromEntries(w.nodes.map((n, i) => [n.id, { x: i * 100.2, y: i * 50.7 }])));
  assert.ok(placed(all));
  const kept = validate(all).workflow!;
  assert.deepEqual(kept.nodes.find((n) => n.id === 'party'), { id: 'party', type: 'party', x: 100, y: 51 });
  assert.ok(!placed(unplaced(all)));
  assert.deepEqual(namedIn('"typo" (Typing slip) has nothing connected to "found nothing".', all), ['typo']);
  assert.deepEqual(namedIn('The connections go round in a circle through "tie" (Equal fits).', all), ['tie']);
  assert.deepEqual(namedIn('A workflow needs an End.', all), []);
});

test('phase 5: "Ask the AI" goes in like a category, its answer straight to an End, and in one place only', () => {
  const t = template();
  // Put in after the last category: what nothing settled goes to it, and on to the End as before when it finds nothing.
  const { w, id } = addNode(t, 'ai', at, { after: 'pending' });
  assert.equal(id, 'ai');
  assert.equal(labelOf(w.nodes.find((n) => n.id === id)!, palette), 'Ask the AI');
  assert.deepEqual(w.edges.filter((e) => e.from === 'ai' || e.to === 'ai').map((e) => `${e.from}.${e.port}>${e.to}`).sort(), ['ai.found>end', 'ai.nothing>end', 'pending.nothing>ai']);
  assert.deepEqual(problems(w), []);
  assert.ok(compile(validate(w).workflow!).graph().nodes.n_ai);
  // A second one is refused by the checks (the editor's button is off too).
  assert.match(problems(addNode(w, 'ai', at, { after: 'party' }).w).join(' '), /ask the AI in one place only/);
});

test('the redesign: a step placed with a tool lands where it was clicked, nothing leads to it, and it is joined by dragging an exit', () => {
  const before = blank();
  const kept = frozen(before);
  // The canvas centres the step on the click: what reaches addNode is its top-left corner.
  const { w, id } = addNode(before, 'category', { x: 310.4, y: -42.6 }, { category: cat('bills') });
  assert.equal(frozen(before), kept);
  const n = w.nodes.find((x) => x.id === id)!;
  assert.deepEqual([n.x, n.y], [310, -43]);
  assert.deepEqual(n.strategies, cat('bills').strategies.map((s) => s.key));
  // Its own exits go to the End at once (an answer may only end there); nothing leads to it yet.
  assert.deepEqual(w.edges.filter((e) => e.from === id).map((e) => [e.port, e.to]).sort(), [['found', 'end'], ['nothing', 'end']]);
  assert.ok(!w.edges.some((e) => e.to === id));
  // Left alone it is a problem the checks name, so the canvas can mark it.
  assert.ok(problems(w).some((p) => namedIn(p, w).includes(id)));
  // Joined by dragging Start's exit to it.
  assert.deepEqual(problems(connect(w, 'start', 'next', id)), []);
  // A branch placed the same way looks at the kind of item by default.
  assert.equal(addNode(w, 'branch', at).w.nodes.at(-1)!.on, 'kind');
});
