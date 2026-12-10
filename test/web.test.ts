import assert from 'node:assert/strict';
import { test } from 'node:test';
import { grouped, inWords } from '../web/src/words.ts';

(globalThis as any).document = { querySelector: () => ({ content: '' }) };
const { blank, blankVoucher, gaps, plainAmount, today } = await import('../web/src/work.ts');
const { nounOf } = await import('../web/src/api.ts');

test('amounts are read out in lakh and crore', () => {
  const said: [number, string][] = [
    [100, 'One rupee only'], [50, 'Fifty paise only'], [1250000, 'Twelve thousand five hundred rupees only'], [4500000, 'Forty-five thousand rupees only'],
    [15000050, 'One lakh fifty thousand rupees and fifty paise only'], [1000000000, 'One crore rupees only'], [10100, 'One hundred one rupees only'],
    [123456789000, 'One hundred twenty-three crore forty-five lakh sixty-seven thousand eight hundred ninety rupees only'],
  ];
  for (const [paise, words] of said) assert.equal(inWords(paise), words);
  for (const none of [0, -100, NaN, 1.5]) assert.equal(inWords(none), '');
});

test('typed amounts get Indian commas, and anything else is left as typed', () => {
  for (const [typed, shown] of [['150000.50', '1,50,000.50'], ['999', '999'], ['1000', '1,000'], ['1,2,3,4', '1,234'], ['12345678', '1,23,45,678'], ['12k', '12k'], ['', ''], ['5.123', '5.123']]) assert.equal(grouped(typed), shown);
});

test('what an entry still needs is judged by its values, not by old notes', () => {
  const full = { ...blank('education'), partyGuid: 'p', accountGuid: 'a', amount: '500' };
  assert.deepEqual(gaps(blank('full'), 'full'), ['amount', 'party', 'account']);
  assert.deepEqual(gaps(full, 'education', { amount: { from: 'missing', text: '' }, party: { from: 'missing', text: '' } }), []);
  assert.deepEqual(gaps({ ...full, date: '20260415' }, 'education'), ['date']);
  assert.deepEqual(gaps({ ...full, date: '20260415' }, 'full'), []);
  assert.deepEqual(gaps({ ...full, date: String(Number(today()) + 10000) }, 'full'), ['date']);
  assert.deepEqual(gaps(full, 'education', { bills: { from: 'missing', text: '', said: ['117'] } }), ['bills'], 'a bill the user named is not forgotten');
});

test('each voucher type starts with the rows it needs', () => {
  const rows = (base: string) => { const f = blankVoucher(base, '20261202'); return [f.lines.map((l) => l.side).join(), f.items.map((i) => i.side).join()]; };
  assert.deepEqual(rows('Contra'), ['Cr,Dr', '']); // from, then into
  assert.deepEqual(rows('Journal'), ['Dr,Cr', '']);
  assert.deepEqual(rows('Sales'), ['Cr', '']);
  assert.deepEqual(rows('Sales Order'), ['', 'in']);
  assert.deepEqual(rows('Stock Journal'), ['', 'out,in']);
});

test('a suggested amount is exact, and nothing is suggested for zero', () => {
  assert.equal(plainAmount(1250050), '12500.50');
  assert.equal(plainAmount(0), '');
});

test('type names read naturally inside a sentence', () => {
  assert.equal(nounOf('Sales'), 'sales voucher');
  assert.equal(nounOf('Credit Note'), 'credit note');
});
