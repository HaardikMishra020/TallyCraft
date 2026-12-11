// Sets the sign-in password for server mode. Run it on the server itself: npm run set-password
// The password is typed here, never in a chat or on the command line, and only its scrypt hash is saved.
import path from 'node:path';
import { hashPassword, MIN_PASSWORD, savePassword } from '../server/signin.ts';

const file = path.resolve(import.meta.dirname, '..', 'data', 'sign-in');

function ask(question: string) {
  return new Promise<string>((resolve) => {
    const input = process.stdin;
    process.stdout.write(question);
    if (input.isTTY) input.setRawMode(true);
    input.resume();
    let typed = '';
    const onData = (b: Buffer) => {
      for (const ch of b.toString('utf8')) {
        if (ch === '\r' || ch === '\n') { input.off('data', onData); if (input.isTTY) input.setRawMode(false); input.pause(); process.stdout.write('\n'); return resolve(typed); }
        if (ch === '\u0003') process.exit(1);
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1); else typed += ch;
      }
    };
    input.on('data', onData);
  });
}

const first = await ask(`New password (at least ${MIN_PASSWORD} characters): `);
if (first.length < MIN_PASSWORD) { console.error(`Too short. Use at least ${MIN_PASSWORD} characters.`); process.exit(1); }
if (await ask('Type it again: ') !== first) { console.error('The two did not match. Nothing was changed.'); process.exit(1); }
savePassword(file, await hashPassword(first));
console.log(`Saved. Restart the app to use it. (${file})`);
