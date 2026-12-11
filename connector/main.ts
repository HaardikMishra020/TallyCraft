// Tally Craft Connector, for the computer where Tally runs.
//   npm run connector -- pair       once: the site's address and the pairing code from the site's Settings (typed here, not shown)
//   npm run connector               keeps the site connected to Tally on this computer; stop it with Ctrl+C
//   npm run connector -- --pretend  the same, with a pretend Tally instead of the real one, to try the site safely
import fs from 'node:fs';
import path from 'node:path';
import { Connector, StopConnector } from './connector.ts';

const file = path.resolve(import.meta.dirname, '..', 'data', 'connector.json');
type Saved = { site: string; code: string; tallyPort?: number };

function ask(question: string, hidden = false) {
  return new Promise<string>((resolve) => {
    const input = process.stdin;
    process.stdout.write(question);
    if (hidden && input.isTTY) input.setRawMode(true);
    input.resume();
    let typed = '';
    const onData = (b: Buffer) => {
      for (const ch of b.toString('utf8')) {
        if (ch === '\r' || ch === '\n') { input.off('data', onData); if (input.isTTY) input.setRawMode(false); input.pause(); process.stdout.write('\n'); return resolve(typed.trim()); }
        if (ch === '\u0003') process.exit(1);
        if (ch === '\u007f' || ch === '\b') { if (typed && !hidden) process.stdout.write('\b \b'); typed = typed.slice(0, -1); }
        else { typed += ch; if (!hidden || !input.isTTY) process.stdout.write(hidden ? '' : ch); }
      }
    };
    input.on('data', onData);
  });
}

const say = (line: string) => console.log(`${new Date().toLocaleTimeString('en-IN')}  ${line}`);

if (process.argv.includes('pair')) {
  let site = await ask('Site address (for example https://tally-craft.example.com): ');
  if (!/^https?:\/\//.test(site)) site = `https://${site}`;
  if (!site.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(site)) { console.error('Use the https:// address.'); process.exit(1); }
  const code = await ask('Pairing code from the site\'s Settings (not shown as you type): ', true);
  try {
    await new Connector({ site, code, tallyPort: 9000 }).hello();
  } catch (e) {
    console.error(e instanceof StopConnector ? e.message : `Could not reach ${site}. Check the address and your internet.`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ site: site.replace(/\/+$/, ''), code } satisfies Saved, null, 2), { mode: 0o600 });
  console.log('Paired. Now start it with: npm run connector');
  process.exit(0);
}

let saved: Saved;
try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { console.error('Not paired yet. Run: npm run connector -- pair'); process.exit(1); }

let tallyPort = saved.tallyPort ?? 9000;
if (process.argv.includes('--pretend')) {
  const { FakeTally } = await import('../test/fake-tally.ts');
  tallyPort = await new FakeTally().start();
  say('Using a pretend Tally. Nothing reaches your real books.');
}
const connector = new Connector({ site: saved.site, code: saved.code, tallyPort, say });
process.on('SIGINT', () => { void connector.stop().finally(() => { say('Stopped.'); process.exit(0); }); });
say(`Connecting ${saved.site} to Tally on this computer (port ${tallyPort}). Keep this window open; Ctrl+C stops it.`);
try {
  await connector.hello().then(() => say('Connected.'), (e) => { if (e instanceof StopConnector) throw e; });
  await connector.run(); // keeps trying by itself while the internet or the site is away
} catch (e) {
  console.error(e instanceof StopConnector ? e.message : (e as Error).message);
  process.exit(1);
}
