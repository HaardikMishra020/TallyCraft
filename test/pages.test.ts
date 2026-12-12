// The page buttons under long lists (web/src/Pages.tsx): the first, the last, and the pages around the current one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageList } from '../web/src/pageList.ts';

test('page buttons show the first, the last and the pages near the current one, with gaps between', () => {
  assert.deepEqual(pageList(1, 1), [1]);
  assert.deepEqual(pageList(1, 3), [1, 2, 3]);
  assert.deepEqual(pageList(1, 12), [1, 2, 3, 4, null, 12]);
  assert.deepEqual(pageList(6, 12), [1, null, 5, 6, 7, null, 12]);
  assert.deepEqual(pageList(12, 12), [1, null, 9, 10, 11, 12]);
  assert.deepEqual(pageList(4, 7), [1, 2, 3, 4, 5, 6, 7]);
});
