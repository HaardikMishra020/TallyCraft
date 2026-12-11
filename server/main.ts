import fs from 'node:fs';
import path from 'node:path';
import { createApp, type Config } from './app.ts';

const root = path.resolve(import.meta.dirname, '..');
// Optional: only needed when Tally or this app use other ports.
const configFile = path.join(root, 'config.json');
const config: Config = { tallyPort: 9000, appPort: 4820, ...(fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {}) };
const webDir = path.join(root, 'web', 'dist');
if (!fs.existsSync(path.join(webDir, 'index.html'))) {
  console.error('Build the interface first: npm run build');
  process.exit(1);
}
const port = await createApp(config, {
  webDir, logFile: path.join(root, 'data', 'approvals.jsonl'), settingsFile: path.join(root, 'data', 'settings.json'),
  keyDir: path.join(root, 'data'),
}).listen();
console.log(`Tally Craft is running at http://localhost:${port}`);
