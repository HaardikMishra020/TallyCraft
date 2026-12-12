// Statement layouts: recognising a heading row, which bank a file is from, remembering a layout once a file reads cleanly, and the AI
// proposing columns from the headings alone. The sample statements are made up (tools/bank-samples.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.ts';
import type { Reader } from '../server/assistant/reader.ts';
import { rowsOf } from '../server/bank/file.ts';
import { BUILT_IN, checkColumns, detectBank, enough, findLayout, fingerprintOf, type Layout } from '../server/bank/layouts.ts';
import { findHeader, guessColumns, NO_COLUMNS } from '../server/bank/lines.ts';
import { Knowledge } from '../server/knowledge/db.ts';
import { FakeTally } from './fake-tally.ts';

const sample = (name: string) => rowsOf(new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, 'bank-samples', name))));

test('a heading row is known by its words, whatever the spacing and punctuation', () => {
  assert.equal(fingerprintOf(['Date', ' Narration ', 'Chq./Ref.No.', 'Closing Balance', '', '']), 'date|narration|chq ref no|closing balance');
  assert.equal(fingerprintOf(['Date', '', '']), '', 'too few headings to be a layout');
  for (const [file, bank] of [['hdfc.xls', 'HDFC'], ['sbi.xls', 'SBI'], ['icici.xlsx', 'ICICI'], ['axis.csv', 'AXIS'], ['kotak.csv', 'KOTAK']]) {
    const rows = sample(file);
    const found = findLayout(rows, BUILT_IN);
    assert.equal(found?.layout.bank, bank, file);
    assert.equal(found?.at, findHeader(rows), file);
    assert.deepEqual(found?.layout.columns, guessColumns(rows[found!.at]), file);
  }
  assert.equal(findLayout(sample('generic.csv'), BUILT_IN), null);
  const mine: Layout = { ...BUILT_IN[0], source: 'person', times: 3, columns: { ...BUILT_IN[0].columns, reference: -1 } };
  assert.equal(findLayout(sample('hdfc.xls'), [mine, ...BUILT_IN])?.layout, mine, 'the person\'s own layout comes first');
});

test('the bank is the layout\'s, else the one named at the top of the file, else the one in the ledger name', () => {
  const hdfc = sample('hdfc.xls');
  assert.deepEqual(detectBank(hdfc.slice(0, 5), 'City Bank', null), { code: 'HDFC', why: 'title' });
  assert.deepEqual(detectBank(sample('sbi.xls').slice(0, 3), 'City Bank', BUILT_IN[1]), { code: 'SBI', why: 'layout' }, 'no bank named in its title rows');
  assert.deepEqual(detectBank([['Account No 1234'], ['IFSC: KKBK0000958']], '', null), { code: 'KOTAK', why: 'title' });
  assert.deepEqual(detectBank([], 'HDFC Current A/c', null), { code: 'HDFC', why: 'ledger' });
  assert.deepEqual(detectBank([['STATE BANK OF INDIA']], '', null), { code: 'SBI', why: 'title' }, 'not Bank of India');
  assert.equal(detectBank([['HDFC BANK'], ['ICICI BANK']], 'City Bank', null), null, 'two banks named: not sure');
  const mine: Layout = { ...BUILT_IN[0], bank: 'AXIS', source: 'person', times: 2 };
  assert.deepEqual(detectBank(hdfc.slice(0, 5), '', mine, true), { code: 'AXIS', why: 'layout' }, 'what the person chose wins');
  assert.deepEqual(detectBank(hdfc.slice(0, 5), '', mine), { code: 'HDFC', why: 'title' }, 'a layout the app comes with does not');
});

test('proposed columns are kept only if they are columns of the heading row, each used once', () => {
  assert.deepEqual(checkColumns({ date: 0, narration: 0, withdrawal: 9, deposit: 2.5, amount: '3', balance: 4 }, 6), { ...NO_COLUMNS, date: 0, balance: 4 });
  assert.equal(enough({ ...NO_COLUMNS, date: 0, narration: 1, amount: 2 }), true);
  assert.equal(enough({ ...NO_COLUMNS, date: 0, narration: 1, withdrawal: 2 }), false);
});

let dir: string, tally: FakeTally, app: ReturnType<typeof createApp>, base: string, asked: string[], answer: unknown;
const G = 'aaaaaaaa-0000-0000-0000-000000000001', BANK = `${G}-2`;
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-layouts-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '');
  asked = [];
  const reader = { check: async () => {}, read: async () => ({ tasks: [] }), ask: async (_k: string, j: { content: string }) => { asked.push(j.content); return answer; } } as unknown as Reader;
  tally = new FakeTally();
  app = createApp({ tallyPort: await tally.start(), appPort: 0 }, {
    webDir: dir, logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, tallyTimeoutMs: 250, readers: { claude: reader, groq: reader },
  });
  base = `http://127.0.0.1:${await app.listen()}`;
  await call('settings', { edition: 'full' });
});
afterEach(() => { app.close(); tally.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
async function call(url: string, body?: unknown) {
  const r = await fetch(`${base}/api/${url}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': app.token }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { code: r.status, body: await r.json() as any };
}
const HEAD = ['Txn Dt', 'Remarks', 'Money Out', 'Money In', 'Running Bal'];
const ROWS = [['01/12/2026', 'NEFT CR-SHARMA TRADERS', '', '100.00', '1100.00'], ['02/12/2026', 'ATM WDL', '50.00', '', '1050.00']];
const COLS = { ...NO_COLUMNS, date: 0, narration: 1, withdrawal: 2, deposit: 3, balance: 4 };
const read = (over: object = {}) => call('bank/read', { companyGuid: G, bankGuid: BANK, rows: ROWS, columns: COLS, first: 2, header: HEAD, bank: 'YES', ...over });

test('a layout is remembered once a statement reads cleanly with it, and only then', async () => {
  assert.deepEqual((await call('bank/layouts')).body.mine, []);
  assert.equal((await call('bank/layouts')).body.builtIn.length, 5);
  await read({ rows: [ROWS[0], ['02/12/2026', 'ATM WDL', '50.00', '', '999.00']] });
  assert.deepEqual((await call('bank/layouts')).body.mine, [], 'the balance did not add up: maybe the columns are wrong');
  await read({ rows: [['31/13/2026', 'X', '1.00', '', '1099.00']] });
  assert.deepEqual((await call('bank/layouts')).body.mine, [], 'a row could not be read');

  await read({ proposedBy: 'ai' });
  await read({ header: undefined }); // the same file read again after posting
  let mine = (await call('bank/layouts')).body.mine;
  assert.deepEqual(mine.map((l: Layout) => [l.fingerprint, l.bank, l.source, l.times, l.columns]), [['txn dt|remarks|money out|money in|running bal', 'YES', 'ai', 1, COLS]]);
  await read({ bank: 'NOT A BANK', columns: { ...COLS, reference: 9 } });
  mine = (await call('bank/layouts')).body.mine;
  assert.deepEqual([mine[0].bank, mine[0].source, mine[0].times, mine[0].columns.reference], ['', 'ai', 2, -1], 'an unknown bank and a column outside the headings are not kept');

  assert.deepEqual((await call('bank/layouts', { fingerprint: mine[0].fingerprint, delete: true })).body.mine, []);
  const k = new Knowledge(path.join(dir, 'tally-craft.db'));
  assert.deepEqual(k.layouts(), []);
  const other = k.addUser('second');
  k.useLayout({ fingerprint: 'a|b|c', bank: '', columns: COLS, source: 'person' }, other);
  assert.equal(k.layouts().length, 0, 'each person has their own layouts');
  k.close();
});

test('the AI is sent only the heading row, and its columns are checked', async () => {
  const ask = () => call('bank/columns', { provider: 'groq', header: HEAD });
  assert.match((await ask()).body.error, /Choose an AI provider/);
  await call('settings', { provider: 'groq' });
  await call('assistant/key', { provider: 'groq', key: 'gsk_' + 'k'.repeat(40) });
  answer = { date: 0, narration: 1, reference: null, withdrawal: 2, deposit: 3, amount: 2, drcr: null, balance: 7 };
  assert.deepEqual((await ask()).body, { ...NO_COLUMNS, date: 0, narration: 1, withdrawal: 2, deposit: 3 }, 'amount reuses a column and balance is outside the headings');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /0\. Txn Dt\n1\. Remarks/);
  assert.doesNotMatch(asked[0], /SHARMA|1100/, 'no rows of the statement');
  assert.match((await call('bank/columns', { provider: 'groq', header: 'Date' })).body.error, /heading row/);
});
