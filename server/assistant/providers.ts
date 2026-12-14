// The AI providers a user can choose. The app uses only the one chosen in Settings, and never switches by itself.
// Claude and Groq need the user's own key. The local model (ollama.ts) needs none: it runs on this server, and is offered only
// when the server setting TALLY_CRAFT_OLLAMA_URL names it, so a computer without it looks as before.
import { claude } from './claude.ts';
import { groq } from './groq.ts';
import { localAddress, ollama, type LocalOptions, type LocalState } from './ollama.ts';
import type { Reader } from './reader.ts';

export type ProviderId = 'claude' | 'groq' | 'local';
export type Provider = {
  name: string; about: string; reader: Reader;
  /** Where the key is made. Only for a provider that needs one. */
  keyPage: string; needsKey: boolean;
  /** A provider without a key says whether it can answer instead ("Ready", "Downloading the model…"). */
  state?: () => Promise<LocalState>;
};
export type Providers = Partial<Record<ProviderId, Provider>>;

/** `testing` is for tests: a pretend quiet server, shorter waits. */
export function providersFrom(env: NodeJS.ProcessEnv, testing: Partial<LocalOptions> = {}): Providers {
  const list: Providers = {
    claude: { name: 'Claude', about: 'Claude Opus 5.5, from Anthropic', keyPage: 'platform.claude.com/keys/api-keys', needsKey: true, reader: claude },
    groq: { name: 'Groq', about: 'GPT-OSS 120B, run by Groq', keyPage: 'console.groq.com/keys', needsKey: true, reader: groq },
  };
  const base = localAddress(env.TALLY_CRAFT_OLLAMA_URL); // a wrong address stops the app at start-up
  if (base) {
    const local = ollama({ ...testing, base, model: env.TALLY_CRAFT_OLLAMA_MODEL?.trim() || 'qwen2.5:3b' });
    list.local = { name: 'Local model', about: 'Qwen 2.5 3B, run on this server. Slow (about 2 minutes an answer); nothing leaves the server', keyPage: '', needsKey: false, reader: local, state: local.state };
  }
  return list;
}

export const PROVIDERS = providersFrom(process.env);
export const isProviderIn = (list: Providers, x: unknown): x is ProviderId => typeof x === 'string' && Object.hasOwn(list, x);
export const isProvider = (x: unknown): x is ProviderId => isProviderIn(PROVIDERS, x);

/** Keeps a key from being sent to another provider by mistake. */
export function keyProblem(id: ProviderId, key: string, list: Providers = PROVIDERS): string {
  const p = list[id];
  if (!p) return 'Choose an AI provider.';
  if (!p.needsKey) return `The ${p.name.toLowerCase()} needs no key.`;
  const owner = key.startsWith('sk-ant-') ? 'claude' : key.startsWith('gsk_') ? 'groq' : null;
  if (owner && owner !== id) return `This is a ${list[owner]?.name ?? owner} key. Choose ${list[owner]?.name ?? owner} first, then paste it.`;
  if (!/^[\w-]{20,300}$/.test(key) || (id === 'claude' && !owner)) return `This does not look like a ${p.name} API key. Copy it again from ${p.keyPage}.`;
  return '';
}
