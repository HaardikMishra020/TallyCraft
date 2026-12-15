// Embeddings for finding ledgers by meaning (meaning.ts), made by a small model in the local Ollama: the texts never leave the server.
// Same rules as ollama.ts: the address only from the server setting, this machine only, and one request at a time for the whole site
// (the same line as the local model's answers). Checked against Ollama's docs for POST /api/embed (docs/api.md, 15 Dec 2026):
// `input` a string or a list, the answer `embeddings`, one list of numbers per input. The docs do not say the vectors are normalised,
// so nothing here relies on it (cosine distance). Uses Node's own fetch.
import { inTurn, localAddress } from './ollama.ts';

export type Embedder = { model: string; embed(texts: string[]): Promise<Float32Array[]> };
export class EmbedProblem extends Error {}

/** At most this many texts in one request, so that a long build lets other requests in between. */
export const BATCH = 16;
/** Each text is cut to this many characters: names and narrations are short. */
const LONGEST = 300;

export function ollamaEmbedder(o: { base: string; model: string; timeoutMs?: number }): Embedder {
  const timeoutMs = o.timeoutMs ?? 2 * 60_000;
  return {
    model: o.model,
    async embed(texts) {
      const out: Float32Array[] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const part = texts.slice(i, i + BATCH).map((t) => t.slice(0, LONGEST));
        out.push(...await inTurn(() => once(o.base, o.model, part, timeoutMs)));
      }
      return out;
    },
  };
}

async function once(base: string, model: string, input: string[], timeoutMs: number): Promise<Float32Array[]> {
  let r: Response;
  try {
    // Kept loaded for a minute only, so that a build does not load it again for every part, and the memory is given back soon after.
    r = await fetch(`${base}/api/embed`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ model, input, truncate: true, keep_alive: '1m', options: { num_thread: 1 } }),
    });
  } catch (e) {
    throw new EmbedProblem((e as Error)?.name === 'TimeoutError' ? 'The embedding model took too long.' : 'The embedding model is not answering on this server.');
  }
  if (r.status === 404) throw new EmbedProblem(`The embedding model ${model} is not downloaded on this server.`);
  if (!r.ok) throw new EmbedProblem(`The embedding model answered with an error (${r.status}).`);
  const body: any = await r.json().catch(() => null);
  const list = body?.embeddings;
  if (!Array.isArray(list) || list.length !== input.length) throw new EmbedProblem('The embedding model gave an answer that could not be read.');
  const dims = Array.isArray(list[0]) ? list[0].length : 0;
  if (!dims) throw new EmbedProblem('The embedding model gave an answer that could not be read.');
  return list.map((v: unknown) => {
    if (!Array.isArray(v) || v.length !== dims || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new EmbedProblem('The embedding model gave an answer that could not be read.');
    return Float32Array.from(v);
  });
}

/** From the server settings: TALLY_CRAFT_MEANING_MODEL names the embedding model, run by the Ollama at TALLY_CRAFT_OLLAMA_URL. Null when off. */
export function embedderFrom(env: NodeJS.ProcessEnv): Embedder | null {
  const model = env.TALLY_CRAFT_MEANING_MODEL?.trim();
  const base = localAddress(env.TALLY_CRAFT_OLLAMA_URL);
  if (!model) return null;
  if (!base) throw new Error('Settings: TALLY_CRAFT_MEANING_MODEL needs TALLY_CRAFT_OLLAMA_URL, the Ollama on this machine that runs it');
  if (!/^[\w.:/-]{1,100}$/.test(model)) throw new Error('Settings: TALLY_CRAFT_MEANING_MODEL must be an Ollama model name, such as bge-m3');
  return ollamaEmbedder({ base, model });
}
