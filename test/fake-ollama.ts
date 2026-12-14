// A pretend Ollama for test/local-ai.test.ts: the two calls the app makes (/api/tags and /api/chat), what was sent, and how many at once.
import http from 'node:http';

export class FakeOllama {
  /** Every /api/chat request body, parsed. */
  chats: any[] = [];
  /** Downloaded models, as /api/tags lists them. */
  models = ['qwen2.5:3b'];
  /** What /api/chat answers: a status and body, after `delayMs`. */
  answer: (request: any) => { status?: number; body: unknown } = () => ({ body: { done_reason: 'stop', message: { role: 'assistant', content: '{"tasks":[]}' } } });
  delayMs = 0;
  atOnce = 0;
  mostAtOnce = 0;
  #server = http.createServer((q, s) => {
    let raw = '';
    q.on('data', (c) => (raw += c));
    q.on('end', async () => {
      if (q.method === 'GET' && q.url === '/api/tags') return send(s, 200, { models: this.models.map((name) => ({ name, model: name })) });
      if (q.method !== 'POST' || q.url !== '/api/chat') return send(s, 404, { error: 'not found' });
      const request = JSON.parse(raw);
      this.chats.push(request);
      this.mostAtOnce = Math.max(this.mostAtOnce, ++this.atOnce);
      await new Promise((r) => setTimeout(r, this.delayMs));
      this.atOnce--;
      if (!this.models.includes(request.model)) return send(s, 404, { error: `model "${request.model}" not found, try pulling it first` });
      const a = this.answer(request);
      send(s, a.status ?? 200, a.body);
    });
  });

  async start(): Promise<string> {
    await new Promise<void>((r) => this.#server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.#server.address() as { port: number }).port}`;
  }
  stop() { this.#server.closeAllConnections(); this.#server.close(); }
}

function send(s: http.ServerResponse, status: number, body: unknown) {
  if (s.destroyed) return;
  s.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body));
}

export const chatAnswer = (content: unknown, done_reason = 'stop') => ({ body: { done_reason, message: { role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) } } });
