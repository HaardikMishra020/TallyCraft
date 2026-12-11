import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.ts';
import { loadConfig, secretsFrom } from './config.ts';

const root = path.resolve(import.meta.dirname, '..');
// Optional config.json: other ports, or server mode (see server/config.ts).
// A setting or password problem is shown as one plain line, not a stack trace.
process.on('uncaughtException', (e) => { console.error(e.message); process.exit(1); });
const config = loadConfig(root, { tallyPort: 9000, appPort: 4820 });
const webDir = path.join(root, 'web', 'dist');
if (!fs.existsSync(path.join(webDir, 'index.html'))) {
  console.error('Build the interface first: npm run build');
  process.exit(1);
}
const app = createApp(config, {
  webDir, logFile: path.join(config.dataDir!, 'approvals.jsonl'), settingsFile: path.join(config.dataDir!, 'settings.json'),
  keyDir: config.dataDir!, secrets: secretsFrom(),
});
const port = await app.listen();
if (app.setupCode) console.log(`First-time setup: open the site and enter this code to choose the password: ${app.setupCode}`);
console.log(config.mode === 'server' ? `Tally Craft is running for https://${config.publicHost} (port ${port}, sign-in on)` : `Tally Craft is running at http://localhost:${port}`);
