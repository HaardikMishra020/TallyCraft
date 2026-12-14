// Statement PDFs locked with a password, as banks email them: made-up samples locked by tools/pdf-lock.ts (tools/bank-samples.ts).
// The password opens the file in the browser and goes nowhere else; here, that nothing it says holds the password.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { FileLocked, isLocked } from '../server/bank/locked.ts';
import { rowsFromPages } from '../server/bank/pdf.ts';
import { readPdf } from '../server/bank/pdf-read.ts';
import { LOCKED } from '../tools/locked-samples.ts';

const bytes = (name: string) => new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, 'bank-samples', name)));

test('each locked sample asks for its password, says when it is wrong, and opens with it to the same text as the plain one', async () => {
  for (const [name, from, lock] of LOCKED.filter(([, , l]) => l.user)) {
    const file = bytes(name);
    const asked = await readPdf(pdfjs, file).then(() => null, (e) => e);
    assert.ok(isLocked(asked), `${name}: asked for a password`);
    assert.equal(asked.wrong, false);
    assert.equal(asked.message, 'This file is protected by a password.');

    const otherCase = lock.user === lock.user.toLowerCase() ? lock.user.toUpperCase() : lock.user.toLowerCase(); // capitals count
    for (const wrong of ['wrong-one', otherCase, `${lock.user} `]) {
      const no = await readPdf(pdfjs, file, wrong).then(() => null, (e) => e);
      assert.ok(isLocked(no) && no.wrong, `${name}: "${wrong}" is wrong`);
      assert.ok(!no.message.includes(wrong.trim()) && !no.message.includes(lock.user), 'the message never repeats a password');
    }
    // The same bytes again after the wrong tries: pdf.js empties what it is given, so each try must get its own copy.
    const opened = await readPdf(pdfjs, file, lock.user);
    assert.deepEqual(opened, await readPdf(pdfjs, bytes(from)), `${name} reads as ${from}`);
    assert.deepEqual(rowsFromPages(opened), rowsFromPages(await readPdf(pdfjs, bytes(from))));
    assert.deepEqual(await readPdf(pdfjs, file, lock.owner), opened, `${name}: the owner password opens it too`);
  }
});

test('a PDF with only an owner password (it limits printing or copying) opens without asking', async () => {
  const [[name, from]] = LOCKED.filter(([, , l]) => !l.user);
  assert.deepEqual(await readPdf(pdfjs, bytes(name)), await readPdf(pdfjs, bytes(from)));
});

test('both kinds of lock banks use are covered, and the samples are locked for real', () => {
  assert.deepEqual(new Set(LOCKED.map(([, , l]) => l.scheme)), new Set(['aes-256', 'rc4-128']));
  for (const [name] of LOCKED) {
    const text = Buffer.from(bytes(name)).toString('latin1');
    assert.match(text, /\/Encrypt \d+ 0 R/, `${name} has a lock`);
    assert.doesNotMatch(text, /FlateDecode[\s\S]*TALLY CRAFT DEMO/, 'no readable statement text');
  }
});

test('the locked error is recognised by name, as the page loads the reader separately', () => {
  const e = new FileLocked(true);
  assert.equal(e.name, 'FileLocked');
  assert.ok(isLocked(e) && isLocked(Object.assign(new Error('x'), { name: 'FileLocked' })));
  assert.equal(isLocked(new Error('This file could not be read.')), false);
  assert.equal(isLocked(null), false);
});
