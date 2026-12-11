import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeKey, readKey, siteOk } from '../connector/pairing-key.ts';
import { describe } from '../connector/connector.ts';
import * as catalog from '../server/tally/catalog.ts';

const code = 'tcc_' + 'A'.repeat(43);

test('a pairing key carries the site and the code, and nothing else is accepted', () => {
  const key = makeKey('https://tally-craft.example.test/', code);
  assert.deepEqual(readKey(key), { site: 'https://tally-craft.example.test', code });
  assert.deepEqual(readKey(`  ${key.slice(0, 20)}\n${key.slice(20)} `), { site: 'https://tally-craft.example.test', code }, 'spaces and line breaks from copying are ignored');
  for (const bad of ['', code, key.slice(0, -3), 'TCK2-' + key.slice(5), makeKey('https://a.test', 'tcc_short'), makeKey('https://a.test|x', code),
    makeKey('http://tally-craft.example.test', code), makeKey('https://a.test/path', code), makeKey('ftp://a.test', code), makeKey('https://user@a.test', code)]) {
    assert.equal(readKey(bad), null, bad);
  }
});

test('plain http is only for this same computer', () => {
  assert.ok(siteOk('http://localhost:4820') && siteOk('http://127.0.0.1:4832') && siteOk('https://x.example.test'));
  assert.ok(!siteOk('http://192.168.1.5:4820') && !siteOk('http://example.test'));
});

test('the window learns only the kind of each request, never its contents', () => {
  assert.equal(describe(catalog.ledgers('ZZ Co')), 'Read ledger list');
  assert.equal(describe(catalog.voucherTypes('ZZ Co')), 'Read voucher type list');
  assert.equal(describe(catalog.vouchersBetween('ZZ Co', '20261201', '20261231')), 'Read voucher list');
  const write = { kind: 'write', headers: { tallyrequest: 'import' }, body: JSON.stringify({ tallymessage: [{ metadata: { type: 'Voucher', action: 'Create' }, PARTYLEDGERNAME: 'Secret Party', AMOUNT: '99' }] }) };
  assert.equal(describe(write), 'Create Voucher');
});

test('Check Tally says how many companies are open on a port, or that nothing answered there', async () => {
  const { checkTally } = await import('../connector/connector.ts');
  const { FakeTally } = await import('./fake-tally.ts');
  const tally = new FakeTally();
  const port = await tally.start();
  try {
    assert.deepEqual(await checkTally(port), { companies: 1 });
    assert.equal(tally.writes.length, 0, 'it only reads the company list');
    tally.stop();
    const r = await checkTally(port);
    assert.ok('problem' in r && r.problem.length > 0);
  } finally { tally.stop(); }
});
