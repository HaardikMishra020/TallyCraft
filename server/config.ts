// Reads config.json. Without one, the app runs as before: on this computer only, with no sign-in.
import fs from 'node:fs';
import path from 'node:path';

export type Config = {
  tallyPort: number; appPort: number;
  /** "server": reachable through publicHost, behind a sign-in, with AI keys in files on the server. */
  mode?: 'local' | 'server';
  /** The site's address without https://, e.g. tally-craft.example.com. Required in server mode. */
  publicHost?: string;
  /** Where to listen. Keep 127.0.0.1 when a proxy on the same machine serves the site. */
  listenHost?: string;
};

export function loadConfig(root: string, defaults: Pick<Config, 'tallyPort' | 'appPort'>): Config {
  const file = path.join(root, 'config.json');
  const config: Config = { ...defaults, ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}) };
  if (config.mode === 'server' && !/^[a-z0-9.-]+(:\d+)?$/i.test(config.publicHost ?? '')) {
    throw new Error('config.json: server mode needs "publicHost", the site address without https://');
  }
  return config;
}
