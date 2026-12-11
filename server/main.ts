import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';

const root = path.resolve(import.meta.dirname, '..');
// Optional config.json: other ports, or server mode (see server/config.ts).
const config = loadConfig(root, { tallyPort: 9000, appPort: 4820 });
const webDir = path.join(root, 'web', 'dist');
if (!fs.existsSync(path.join(webDir, 'index.html'))) {
  console.error('Build the interface first: npm run build');
  process.exit(1);
}
const port = await createApp(config, {
  webDir, logFile: path.join(root, 'data', 'approvals.jsonl'), settingsFile: path.join(root, 'data', 'settings.json'),
  keyDir: path.join(root, 'data'),
}).listen();
console.log(config.mode === 'server' ? `Tally Craft is running for https://${config.publicHost} (port ${port}, sign-in on)` : `Tally Craft is running at http://localhost:${port}`);
