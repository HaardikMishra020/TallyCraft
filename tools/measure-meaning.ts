// Measures finding ledgers by meaning with a real embedding model, before it is switched on (docs/RECONCILE_PLAN.md, "Measured before it ships").
// Run where the Ollama with the model is, such as in the container:  node tools/measure-meaning.ts bge-m3
// It uses only the made-up company and phrases in test/meaning-phrases.ts, and the Ollama at TALLY_CRAFT_OLLAMA_URL (default this machine).
// For each phrase it counts whether the field is filled with the right ledger, a wrong one, or left empty: by text alone (as now), and with
// meaning for a range of FLOOR and LEAD values. It passes when, with the values in meaning.ts, meaning fills clearly more fields right
// (at least 5 more of the phrases than text alone) and at most 1 wrongly. Nothing is kept: the vectors go in a temporary file.
// Each made-up voucher has two sides (Dr the expense, Cr Expenses Payable), as real ones do: with one side only, it once missed that a
// narration given to both made every expense tie with the payable.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { matchLedgers } from '../server/assistant/drafts.ts';
import { embedderFrom } from '../server/assistant/embed.ts';
import { FLOOR, LEAD, Meaning, meantOf } from '../server/assistant/meaning.ts';
import { Knowledge } from '../server/knowledge/db.ts';
import type { Ledger, Voucher } from '../server/tally/client.ts';
import { LEDGERS, OTHER_SIDE, PHRASES } from '../test/meaning-phrases.ts';

const model = process.argv[2] ?? process.env.TALLY_CRAFT_MEANING_MODEL;
if (!model) { console.error('Name the embedding model: node tools/measure-meaning.ts bge-m3'); process.exit(2); }
const embedder = embedderFrom({ TALLY_CRAFT_MEANING_MODEL: model, TALLY_CRAFT_OLLAMA_URL: process.env.TALLY_CRAFT_OLLAMA_URL || 'http://127.0.0.1:11434' })!;

const ledgers: Ledger[] = LEDGERS.map((l, i) => ({ guid: `m-${i}`, name: l.name, group: l.group, billWise: false, balance: 0, kind: 'other', builtIn: l.group, names: [l.name], opening: 0, dutyHead: '', alterId: 1, openingBills: false }));
const vouchers: Voucher[] = LEDGERS.flatMap((l, i) => (l.narrations ?? []).map((narration, j): Voucher => ({
  guid: `v-${i}-${j}`, masterId: i * 100 + j, alterId: 1, type: 'Journal', number: '1', date: '20261201', party: l.name, narration, total: 100,
  // Two sides, as every real voucher has: a narration must not make the payable look like the expense (meaning.ts, textsOf).
  lines: [{ ledger: l.name, paise: -100, bills: [], bank: [] }, { ledger: OTHER_SIDE, paise: 100, bills: [], bank: [] }], reference: '', items: null, cancelled: false, optional: false, postDated: false, ref: {} as any, extras: [] as any,
})));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-measure-'));
const knowledge = new Knowledge(path.join(dir, 'measure.db'));
try {
  if (!knowledge.vectors) throw new Error('sqlite-vec did not load on this machine');
  const meaning = new Meaning(embedder);
  const started = Date.now();
  let problem: Error | null = null;
  await meaning.refresh('measure', knowledge, 'co', ledgers, async () => ({ items: [], vouchers }), (e) => (problem = e));
  if (problem) throw problem;
  console.log(`${model}: ${ledgers.length} ledgers and ${vouchers.length} narrations embedded in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  const scores = await meaning.closest(knowledge, 'co', PHRASES.map((p) => p.words));

  const byText = (words: string) => { const { found } = matchLedgers(words, ledgers); return found.length === 1 ? found[0].name : null; };
  const count = (fill: (words: string) => string | null) => {
    const c = { right: 0, wrong: 0, empty: 0 };
    for (const p of PHRASES) { const got = fill(p.words); if (got === null) { if (p.expect === null) c.right++; else c.empty++; } else if (got === p.expect) c.right++; else c.wrong++; }
    return c;
  };
  const withMeaning = (floor: number, lead: number) => (words: string) => byText(words) ?? meantOf(scores.get(words), ledgers, floor, lead)?.pick?.name ?? null;
  const text = count(byText);
  console.log(`\nRight means the right ledger, or empty when none fits (${PHRASES.filter((p) => !p.expect).length} of ${PHRASES.length} have none).`);
  console.log(`Text only:                     right ${text.right}, wrong ${text.wrong}, empty ${text.empty}`);
  for (const floor of [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75]) {
    for (const lead of [0.02, 0.05, 0.1]) {
      const c = count(withMeaning(floor, lead));
      console.log(`With meaning, floor ${floor.toFixed(2)} lead ${lead.toFixed(2)}: right ${c.right}, wrong ${c.wrong}, empty ${c.empty}${floor === FLOOR && lead === LEAD ? '   <- the values in meaning.ts' : ''}`);
    }
  }
  console.log('\nEach phrase, with the values in meaning.ts (the three closest and how close):');
  for (const p of PHRASES) {
    const top = (scores.get(p.words) ?? []).slice(0, 3).map((s) => `${ledgers.find((l) => l.guid === s.ref)?.name} ${s.score.toFixed(2)}`).join(', ');
    const got = withMeaning(FLOOR, LEAD)(p.words);
    const mark = got === p.expect ? 'ok   ' : got === null ? 'empty' : 'WRONG';
    console.log(`  ${mark} "${p.words}" -> ${got ?? '-'} (expected ${p.expect ?? 'none'}); closest: ${top}`);
  }
  const now = count(withMeaning(FLOOR, LEAD));
  const pass = now.right >= text.right + 5 && now.wrong <= 1;
  console.log(`\n${pass ? 'PASS' : 'FAIL'}: with meaning ${now.right} right and ${now.wrong} wrong, against ${text.right} right by text alone. It passes with at least ${text.right + 5} right and at most 1 wrong.`);
  process.exitCode = pass ? 0 : 1;
} catch (e) {
  console.error(`Not measured: ${(e as Error).message}`);
  process.exitCode = 2;
} finally {
  knowledge.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
