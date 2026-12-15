import Anthropic from '@anthropic-ai/sdk';
import { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { AiProblem, explain, note, SCHEMA, SYSTEM, unfinished, type AgentJob, type Job, type Reader } from './reader.ts';

const MODEL = 'claude-opus-5-5';

// A fixed address: without it, a setting on this computer could send the key and the words elsewhere.
const connect = (apiKey: string) => new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com', timeout: 45_000, maxRetries: 1, logLevel: 'off' });

export const claude: Reader = {
  model: 'Claude Opus 5.5',
  /**
   * Tool use as in the Claude API docs (manual loop): tools with strict schemas, `tool_choice` left as auto, since forcing a call is refused
   * on this model. The app says in the prompt to finish with the answer tool, and asks again if a turn ends without a call.
   */
  agent(key, job: AgentJob) {
    const client = connect(key);
    const tools: Anthropic.Tool[] = job.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema as Anthropic.Tool.InputSchema, strict: true }));
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: job.content }];
    return {
      async send(next) {
        if (next?.results?.length || next?.text) {
          messages.push({ role: 'user', content: [
            ...(next.results ?? []).map((r): Anthropic.ToolResultBlockParam => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })),
            ...(next.text ? [{ type: 'text' as const, text: next.text }] : []),
          ] });
        }
        let r: Anthropic.Message;
        try {
          r = await client.messages.create({ model: MODEL, max_tokens: job.maxTokens, system: job.system, tools, messages, output_config: { effort: 'low' } });
        } catch (e) { throw problem(e); }
        if (r.stop_reason === 'refusal') throw new AiProblem('Claude declined to look at this item.');
        if (r.stop_reason === 'max_tokens') throw unfinished();
        messages.push({ role: 'assistant', content: r.content });
        return {
          usage: r.usage ? { input: Number(r.usage.input_tokens) || 0, output: Number(r.usage.output_tokens) || 0 } : undefined,
          calls: r.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input })),
        };
      },
    };
  },
  async check(key) {
    try { await connect(key).models.retrieve(MODEL); } catch (e) { throw problem(e); }
  },
  async read(key, words, today) {
    return claude.ask(key, { name: 'tasks', system: SYSTEM, schema: SCHEMA, content: note(words, today), maxTokens: 16_000 });
  },
  async ask(key, job: Job) {
    let r;
    try {
      r = await connect(key).beta.messages.parse({
        model: MODEL, max_tokens: job.maxTokens, system: job.system,
        output_config: { effort: 'low', format: betaJSONSchemaOutputFormat(job.schema as any) },
        // If a safety filter stops a request by mistake, the API may answer with another Claude model.
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        messages: [{ role: 'user', content: job.content }],
      });
    } catch (e) { throw problem(e); }
    if (r.stop_reason === 'refusal') throw new AiProblem('Claude declined to read this. Use the receipt or payment form instead.');
    if (r.stop_reason !== 'end_turn' || !r.parsed_output) throw unfinished();
    return r.parsed_output;
  },
};

function problem(e: unknown) {
  if (e instanceof Anthropic.APIConnectionTimeoutError) return explain('Claude', 'timeout');
  if (e instanceof Anthropic.APIConnectionError) return explain('Claude', 'offline');
  if (e instanceof Anthropic.BadRequestError && /credit balance/i.test(e.message)) return explain('Claude', 402);
  if (e instanceof Anthropic.APIError && e.status) return explain('Claude', e.status, Number(e.headers?.get('retry-after')) || 0);
  return explain('Claude', 'unreadable');
}
