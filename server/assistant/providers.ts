// The AI providers a user can bring a key for. The app uses only the one chosen in Settings, and never switches by itself.
import { claude } from './claude.ts';
import { groq } from './groq.ts';
import type { Reader } from './reader.ts';

export type ProviderId = 'claude' | 'groq';
export const PROVIDERS: Record<ProviderId, { name: string; about: string; keyPage: string; reader: Reader }> = {
  claude: { name: 'Claude', about: 'Claude Opus 5.5, from Anthropic', keyPage: 'platform.claude.com/keys/api-keys', reader: claude },
  groq: { name: 'Groq', about: 'GPT-OSS 120B, run by Groq', keyPage: 'console.groq.com/keys', reader: groq },
};
export const isProvider = (x: unknown): x is ProviderId => typeof x === 'string' && Object.hasOwn(PROVIDERS, x);

/** Keeps a key from being sent to another provider by mistake. */
export function keyProblem(id: ProviderId, key: string): string {
  const owner = key.startsWith('sk-ant-') ? 'claude' : key.startsWith('gsk_') ? 'groq' : null;
  if (owner && owner !== id) return `This is a ${PROVIDERS[owner].name} key. Choose ${PROVIDERS[owner].name} first, then paste it.`;
  if (!/^[\w-]{20,300}$/.test(key) || (id === 'claude' && !owner)) return `This does not look like a ${PROVIDERS[id].name} API key. Copy it again from ${PROVIDERS[id].keyPage}.`;
  return '';
}
