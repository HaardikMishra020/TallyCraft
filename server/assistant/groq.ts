// Checked against console.groq.com/docs on 10 December 2026.
import Groq from 'groq-sdk';
import { explain, note, SCHEMA, SYSTEM, unfinished, type Reader } from './reader.ts';

/** One of the few Groq models that can be held to an exact answer format. */
const MODEL = 'openai/gpt-oss-120b';

// A fixed address, for the same reason as in claude.ts. No retries: after a limit, the wait can be a minute, so the user is told instead.
const connect = (apiKey: string) => new Groq({ apiKey, baseURL: 'https://api.groq.com', timeout: 45_000, maxRetries: 0, logLevel: 'off' });

export const groq: Reader = {
  async check(key) {
    let models;
    try { models = (await connect(key).models.list()).data; } catch (e) { throw problem(e); }
    if (!Array.isArray(models)) throw explain('Groq', 'unreadable');
    if (!models.some((m) => m.id === MODEL)) throw explain('Groq', 404);
  },
  async read(key, words, today) {
    let r;
    try {
      r = await connect(key).chat.completions.create({
        model: MODEL, reasoning_effort: 'low', include_reasoning: false, temperature: 0,
        max_completion_tokens: 4096, // enough for ten tasks, and leaves room under a limit of 8,000 tokens a minute
        response_format: { type: 'json_schema', json_schema: { name: 'tasks', strict: true, schema: SCHEMA } },
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: note(words, today) }],
      });
    } catch (e) { throw problem(e); }
    const choice = r.choices?.[0];
    if (choice?.finish_reason !== 'stop' || !choice.message?.content) throw unfinished();
    try { return JSON.parse(choice.message.content); } catch { throw explain('Groq', 'unreadable'); }
  },
};

function problem(e: unknown) {
  if (e instanceof Groq.APIConnectionTimeoutError) return explain('Groq', 'timeout');
  if (e instanceof Groq.APIConnectionError) return explain('Groq', 'offline');
  if (e instanceof Groq.APIError && e.status) return explain('Groq', e.status, Number(e.headers?.get('retry-after')) || 0);
  return explain('Groq', 'unreadable');
}
