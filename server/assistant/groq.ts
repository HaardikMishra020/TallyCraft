// Checked against console.groq.com/docs on 10 December 2026.
import Groq from 'groq-sdk';
import { explain, note, SCHEMA, SYSTEM, unfinished, type AgentJob, type Job, type Reader } from './reader.ts';

/** One of the few Groq models that can be held to an exact answer format. */
const MODEL = 'openai/gpt-oss-120b';

// A fixed address, for the same reason as in claude.ts. No retries here: after a limit, the wait can be a minute, so the user is told instead.
// Only reconciling's "Ask the AI" waits out a short limit Groq named (MAX_WAIT in reconcile/routes.ts), in the page, with a countdown and Stop.
const connect = (apiKey: string) => new Groq({ apiKey, baseURL: 'https://api.groq.com', timeout: 45_000, maxRetries: 0, logLevel: 'off' });

export const groq: Reader = {
  model: 'GPT-OSS 120B on Groq',
  /**
   * Tool use as in console.groq.com/docs/tool-use (checked 15 December 2026): function tools, `tool_choice` auto. The docs do not say that
   * this model keeps to strict tool schemas or takes parallel calls, so neither is asked for: every input is checked by the app.
   */
  agent(key, job: AgentJob) {
    const client = connect(key);
    const tools = job.tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.schema as Record<string, unknown> } }));
    const messages: Groq.Chat.ChatCompletionMessageParam[] = [{ role: 'system', content: job.system }, { role: 'user', content: job.content }];
    return {
      async send(next) {
        for (const r of next?.results ?? []) messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
        if (next?.text) messages.push({ role: 'user', content: next.text });
        let r;
        try {
          r = await client.chat.completions.create({
            model: MODEL, reasoning_effort: 'low', include_reasoning: false, temperature: 0, max_completion_tokens: job.maxTokens, tools, tool_choice: 'auto', messages,
          });
        } catch (e) { throw problem(e); }
        const choice = r.choices?.[0];
        if (!choice?.message || choice.finish_reason === 'length') throw unfinished();
        const calls = choice.message.tool_calls ?? [];
        messages.push({ role: 'assistant', content: choice.message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
        const used = r.usage ? { input: Number(r.usage.prompt_tokens) || 0, output: Number(r.usage.completion_tokens) || 0 } : undefined;
        return {
          usage: used,
          calls: calls.map((c) => {
            let input: unknown;
            try { input = JSON.parse(c.function.arguments || '{}'); } catch { input = undefined; }
            return { id: c.id, name: c.function.name, input };
          }),
        };
      },
    };
  },
  async check(key) {
    let models;
    try { models = (await connect(key).models.list()).data; } catch (e) { throw problem(e); }
    if (!Array.isArray(models)) throw explain('Groq', 'unreadable');
    if (!models.some((m) => m.id === MODEL)) throw explain('Groq', 404);
  },
  async read(key, words, today) {
    // 4,096 tokens: enough for ten tasks, and leaves room under a limit of 8,000 tokens a minute
    return groq.ask(key, { name: 'tasks', system: SYSTEM, schema: SCHEMA, content: note(words, today), maxTokens: 4096 });
  },
  async ask(key, job: Job) {
    let r;
    try {
      r = await connect(key).chat.completions.create({
        model: MODEL, reasoning_effort: 'low', include_reasoning: false, temperature: 0, max_completion_tokens: job.maxTokens,
        response_format: { type: 'json_schema', json_schema: { name: job.name, strict: true, schema: job.schema as Record<string, unknown> } },
        messages: [{ role: 'system', content: job.system }, { role: 'user', content: job.content }],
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
