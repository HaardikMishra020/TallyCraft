import fs from 'node:fs';
import path from 'node:path';
import { createApp, type Config } from './app.ts';

const root = path.resolve(import.meta.dirname, '..');
const configFile = path.join(root, 'config.json');
if (!fs.existsSync(configFile)) {
  console.error('Copy config.example.json to config.json first. The README explains what goes in it.');
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Config;
const webDir = path.join(root, 'web', 'dist');
if (!fs.existsSync(path.join(webDir, 'index.html'))) {
  console.error('Build the interface first: npm run build');
  process.exit(1);
}
const port = await createApp(config, {
  webDir, logFile: path.join(root, 'data', 'approvals.jsonl'), settingsFile: path.join(root, 'data', 'settings.json'),
  keyDir: path.join(root, 'data'),
}).listen();
console.log(`Tally Web is running at http://localhost:${port}`);
