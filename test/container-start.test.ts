// tools/container-start.sh, run with a pretend `ollama` and `node` first on the PATH and a temporary data folder. No real model runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

const SCRIPT = path.resolve(import.meta.dirname, '../tools/container-start.sh');
let dir: string, bin: string, data: string;
/** A path as the script sees it: on Windows, Git's sh writes C:\\x as /c/x. On the server it is unchanged. */
const posix = (p: string) => (path.sep === '\\' ? p.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`).replace(/\\/g, '/') : p);

// `serve` prints two lines and what it was given; `list` shows the model once "downloaded"; `pull` fails when told to.
const OLLAMA = `#!/bin/sh
case "$1" in
  serve) echo "listening on $OLLAMA_HOST debug=\${OLLAMA_DEBUG-unset} models=$OLLAMA_MODELS"; echo "second line" ;;
  list) [ -f "$FAKE/not-answering" ] && exit 1; echo "NAME ID SIZE MODIFIED"; for f in "$FAKE"/has-*; do [ -f "$f" ] && echo "$(cat "$f") 357c53fb659c 1.9 GB now"; done; exit 0 ;;
  pull)
    if [ -f "$FAKE/pull-fails" ]; then printf 'pulling manifest \\r\\033[Kpulling 5ee4f07cdb9b 12%%\\r\\033[K\\nError: pull model manifest: connection refused\\n'; exit 3; fi
    printf 'pulling manifest\\rpulling 5ee4f07cdb9b 100%%\\nsuccess\\n'; printf %s "$2" >"$FAKE/has-$(printf %s "$2" | tr ':/' '__')"; exit 0 ;;
esac
`;
const NODE = '#!/bin/sh\necho "app started: $*"\n';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-start-'));
  bin = path.join(dir, 'bin'); data = path.join(dir, 'data');
  fs.mkdirSync(bin); fs.mkdirSync(data);
  fs.writeFileSync(path.join(bin, 'ollama'), OLLAMA, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'node'), NODE, { mode: 0o755 });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Runs the script until it and everything it started in the background have finished. */
function start(env: Record<string, string>): Promise<{ code: number | null; lines: string[] }> {
  const base: Record<string, string> = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE: posix(dir), TALLY_CRAFT_DATA: posix(data) };
  for (const k of ['SYSTEMROOT', 'TEMP', 'TMP', 'HOME']) if (process.env[k]) base[k] = process.env[k]!;
  return new Promise((resolve, reject) => {
    const p = spawn('sh', [SCRIPT], { env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (c) => (out += c)); p.stderr.on('data', (c) => (out += c));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, lines: out.split('\n').map((l) => l.trimEnd()).filter(Boolean) }));
  });
}
const mine = (lines: string[]) => lines.filter((l) => l.startsWith('local model: '));
const models = () => path.join(data, 'ollama');
function downloaded() {
  fs.mkdirSync(path.join(models(), 'blobs'), { recursive: true });
  fs.writeFileSync(path.join(models(), 'blobs', 'sha256-model'), 'x'.repeat(4096));
}

test('with neither setting the only line is "off", and the app starts', async () => {
  const r = await start({});
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['local model: off', 'app started: server/main.ts']);
});

test('REMOVE=1 deletes only the models folder, says so, and the app still starts', async () => {
  downloaded();
  fs.writeFileSync(path.join(data, 'tally-craft.db'), 'keep me');
  fs.mkdirSync(path.join(data, 'people', '2'), { recursive: true });
  fs.writeFileSync(path.join(data, 'people', '2', 'settings.json'), '{}');
  const r = await start({ TALLY_CRAFT_LOCAL_AI_REMOVE: '1' });
  assert.equal(fs.existsSync(models()), false);
  const [removed, off] = mine(r.lines);
  assert.match(removed, /^local model: removed .*ollama \(\S+\)$/);
  assert.equal(off, 'local model: off');
  assert.ok(r.lines.includes('app started: server/main.ts'));
  assert.equal(fs.readFileSync(path.join(data, 'tally-craft.db'), 'utf8'), 'keep me', 'other files are never touched');
  assert.ok(fs.existsSync(path.join(data, 'people', '2', 'settings.json')));

  const again = await start({ TALLY_CRAFT_LOCAL_AI_REMOVE: '1' });
  assert.deepEqual(mine(again.lines), ['local model: nothing to remove', 'local model: off']);
  const slash = await start({ TALLY_CRAFT_LOCAL_AI_REMOVE: '1', TALLY_CRAFT_DATA: `${posix(data)}///` });
  assert.deepEqual(mine(slash.lines), ['local model: nothing to remove', 'local model: off'], 'trailing slashes are the same folder');
});

test('REMOVE=1 with LOCAL_AI=1 deletes nothing and says why', async () => {
  downloaded();
  fs.writeFileSync(path.join(dir, 'has-qwen2.5_3b'), 'qwen2.5:3b');
  const r = await start({ TALLY_CRAFT_LOCAL_AI_REMOVE: '1', TALLY_CRAFT_LOCAL_AI: '1' });
  assert.ok(fs.existsSync(path.join(models(), 'blobs', 'sha256-model')));
  assert.equal(mine(r.lines)[0], 'local model: not removed, because TALLY_CRAFT_LOCAL_AI=1 is also set');
  assert.ok(r.lines.includes('app started: server/main.ts'));
});

test('REMOVE=1 refuses a data folder that is /, relative, missing, or not plain, and a models "folder" that is a file', async () => {
  downloaded();
  const cases: [string, RegExp][] = [
    ['/', /data folder is \//], ['//', /data folder is \//], ['data', /not an absolute path/], ['./data', /not an absolute path/],
    [posix(path.join(dir, 'missing')), /does not exist/], [`${posix(data)}/../data`, /has \. or \.\. in it/], [`${posix(data)}/.`, /has \. or \.\. in it/],
  ];
  for (const [folder, why] of cases) {
    const r = await start({ TALLY_CRAFT_LOCAL_AI_REMOVE: '1', TALLY_CRAFT_DATA: folder });
    assert.match(mine(r.lines)[0], new RegExp(`^local model: not removed, because .*${why.source}`), folder);
    assert.ok(r.lines.includes('app started: server/main.ts'), folder);
    assert.ok(fs.existsSync(path.join(models(), 'blobs', 'sha256-model')), `nothing deleted for ${folder}`);
  }
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-start-file-'));
  try {
    fs.writeFileSync(path.join(other, 'ollama'), 'a file, not a folder');
    const r = await start({ TALLY_CRAFT_LOCAL_AI_REMOVE: '1', TALLY_CRAFT_DATA: posix(other) });
    assert.match(mine(r.lines)[0], /not removed, because .*ollama is not a folder/);
    assert.equal(fs.readFileSync(path.join(other, 'ollama'), 'utf8'), 'a file, not a folder');
  } finally { fs.rmSync(other, { recursive: true, force: true }); }
});

test('LOCAL_AI=1: Ollama\'s lines marked "[ollama] ", the state lines in order, no debug output, the models in the data folder', async () => {
  const r = await start({ TALLY_CRAFT_LOCAL_AI: '1', OLLAMA_DEBUG: '1' });
  assert.ok(r.lines.includes('app started: server/main.ts'));
  const ollama = r.lines.filter((l) => l.startsWith('[ollama] '));
  assert.equal(ollama.length, 2);
  assert.equal(ollama[0], `[ollama] listening on 127.0.0.1:11434 debug=unset models=${posix(data)}/ollama`);
  assert.deepEqual(mine(r.lines), ['local model: starting Ollama', 'local model: Ollama answering after 0 s', 'local model: downloading qwen2.5:3b',
    'local model: downloaded qwen2.5:3b', 'local model: ready (qwen2.5:3b)']);
  assert.ok(!r.lines.some((l) => /pulling|success|%/.test(l)), 'no progress bars in the log');
  assert.ok(fs.existsSync(models()), 'the models folder is made in the data folder');

  const again = await start({ TALLY_CRAFT_LOCAL_AI: '1', TALLY_CRAFT_OLLAMA_MODEL: 'qwen2.5:3b' });
  assert.deepEqual(mine(again.lines), ['local model: starting Ollama', 'local model: Ollama answering after 0 s', 'local model: already downloaded qwen2.5:3b', 'local model: ready (qwen2.5:3b)']);
});

test('with TALLY_CRAFT_MEANING_MODEL the embedding model is downloaded after the other; without the local model it is dropped', async () => {
  const r = await start({ TALLY_CRAFT_LOCAL_AI: '1', TALLY_CRAFT_MEANING_MODEL: 'bge-m3' });
  assert.deepEqual(mine(r.lines), ['local model: starting Ollama', 'local model: Ollama answering after 0 s', 'local model: downloading qwen2.5:3b',
    'local model: downloaded qwen2.5:3b', 'local model: downloading bge-m3', 'local model: downloaded bge-m3', 'local model: ready (qwen2.5:3b, bge-m3)']);
  const again = await start({ TALLY_CRAFT_LOCAL_AI: '1', TALLY_CRAFT_MEANING_MODEL: 'bge-m3' });
  assert.deepEqual(mine(again.lines).slice(2), ['local model: already downloaded qwen2.5:3b', 'local model: already downloaded bge-m3', 'local model: ready (qwen2.5:3b, bge-m3)']);
  fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\necho "app started: $* meaning=${TALLY_CRAFT_MEANING_MODEL-unset}"\n', { mode: 0o755 });
  const off = await start({ TALLY_CRAFT_MEANING_MODEL: 'bge-m3' });
  assert.deepEqual(off.lines, ['local model: TALLY_CRAFT_MEANING_MODEL needs TALLY_CRAFT_LOCAL_AI=1, so finding ledgers by meaning stays off', 'local model: off', 'app started: server/main.ts meaning=unset']);
});

test('a failing download says so with the end of its output, and the app still starts', async () => {
  fs.writeFileSync(path.join(dir, 'pull-fails'), '');
  const r = await start({ TALLY_CRAFT_LOCAL_AI: '1' });
  assert.ok(r.lines.includes('app started: server/main.ts'));
  const states = mine(r.lines);
  assert.deepEqual(states.slice(0, 3), ['local model: starting Ollama', 'local model: Ollama answering after 0 s', 'local model: downloading qwen2.5:3b']);
  assert.match(states[3], /^local model: download failed \(exit 3\): .*Error: pull model manifest: connection refused$/);
  assert.doesNotMatch(states[3], /\x1b/, 'no terminal codes');
  assert.equal(states.length, 4, 'not "ready"');
});

test('the image the app runs in has the system certificate list, which Ollama needs to download the model', () => {
  const file = fs.readFileSync(path.resolve(import.meta.dirname, '../Dockerfile'), 'utf8');
  const stages = file.split(/^FROM /m);
  const final = stages.at(-1)!;
  assert.match(final, /^node:26-slim/, 'the last stage is the one that runs');
  assert.match(final, /^COPY --from=ollama \/etc\/ssl\/certs\/ca-certificates\.crt \/etc\/ssl\/certs\/ca-certificates\.crt$/m);
  const build = stages.find((s) => /^\S+ AS ollama$/m.test(s.split('\n')[0]))!;
  assert.match(build, /apt-get install[^\n]*\bca-certificates\b/, 'the build stage installs the list it copies');
});
