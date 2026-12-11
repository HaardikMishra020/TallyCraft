// Reads config.json, then TALLY_CRAFT_* environment variables (for containers, where config.json is not kept).
// With neither, the app runs as before: on this computer only, with no sign-in.
import fs from 'node:fs';
import path from 'node:path';
import type { ProviderId } from './assistant/providers.ts';

export type Config = {
  tallyPort: number; appPort: number;
  /** "server": reachable through publicHost, behind a sign-in, with AI keys kept on the server. */
  mode?: 'local' | 'server';
  /** The site's address without https://, e.g. tally-craft.example.com. Required in server mode. */
  publicHost?: string;
  /** Where to listen. Keep 127.0.0.1 when a proxy on the same machine serves the site; 0.0.0.0 in a container. */
  listenHost?: string;
  /** How Tally is reached: on this computer, or through the connector on the user's computer. Default: the connector in server mode. */
  tally?: 'direct' | 'connector';
  /** Approval log, settings, keys and the sign-in file. Default: the project's data folder. */
  dataDir?: string;
};

/** Secrets given to a container as hidden settings. Never written to disk by the app. */
export type Secrets = { passwordHash?: string; keys: Partial<Record<ProviderId, string>> };

const ENV: [keyof Config, string][] = [['mode', 'TALLY_CRAFT_MODE'], ['publicHost', 'TALLY_CRAFT_PUBLIC_HOST'], ['listenHost', 'TALLY_CRAFT_LISTEN_HOST'], ['dataDir', 'TALLY_CRAFT_DATA'], ['appPort', 'TALLY_CRAFT_PORT']];

export function loadConfig(root: string, defaults: Pick<Config, 'tallyPort' | 'appPort'>, env: NodeJS.ProcessEnv = process.env): Config {
  const file = path.join(root, 'config.json');
  const config: Config = { ...defaults, ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}) };
  for (const [key, name] of ENV) if (env[name]) Object.assign(config, { [key]: key === 'appPort' ? Number(env[name]) : env[name] });
  if (config.mode !== undefined && config.mode !== 'local' && config.mode !== 'server') throw new Error('Settings: mode must be "local" or "server"');
  if (config.mode === 'server' && !/^[a-z0-9.-]+(:\d+)?$/i.test(config.publicHost ?? '')) {
    throw new Error('Settings: server mode needs publicHost (TALLY_CRAFT_PUBLIC_HOST), the site address without https://');
  }
  if (!Number.isInteger(config.appPort) || config.appPort < 0 || config.appPort > 65535) throw new Error('Settings: appPort must be a port number');
  config.dataDir = path.resolve(root, config.dataDir ?? 'data');
  return config;
}

export function secretsFrom(env: NodeJS.ProcessEnv = process.env): Secrets {
  const keys: Secrets['keys'] = {};
  if (env.TALLY_CRAFT_GROQ_KEY) keys.groq = env.TALLY_CRAFT_GROQ_KEY.trim();
  if (env.TALLY_CRAFT_CLAUDE_KEY) keys.claude = env.TALLY_CRAFT_CLAUDE_KEY.trim();
  return { passwordHash: env.TALLY_CRAFT_PASSWORD_HASH?.trim() || undefined, keys };
}
