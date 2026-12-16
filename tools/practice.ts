// The app on a pretend Tally with a stand-in AI, for working on screens and trying failures. Nothing here reaches the real Tally.
// npm run practice, then open http://localhost:4824
// Make something go wrong: http://localhost:4825/?fault=lose reply after saving   (see `fault` in test/fake-tally.ts; empty clears it)
//                          http://localhost:4825/?frozen=1   http://localhost:4825/?add=New Company Name
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.ts';
import { loadConfig, secretsFrom } from '../server/config.ts';
import { AiProblem } from '../server/assistant/reader.ts';
import { FakeTally } from '../test/fake-tally.ts';

const webDir = path.resolve(import.meta.dirname, '../web/dist');
if (!fs.existsSync(path.join(webDir, 'index.html'))) { console.error('Build the interface first: npm run build'); process.exit(1); }
const keep = fs.mkdtempSync(path.join(os.tmpdir(), 'tally-web-practice-'));
const tally = new FakeTally();
const tallyPort = await tally.start();
const co = tally.co;
const typed = (type: string, value: unknown) => ({ type, value });

const ledgers: [string, string, boolean][] = [['Sharma Steel', 'Sundry Creditors', true], ['Verma & Sons', 'Sundry Creditors', true], ['Office Rent', 'Indirect Expenses', false],
  ['Sales', 'Sales Accounts', false], ['CGST 9%', 'Duties & Taxes', false], ['Discount Allowed', 'Indirect Expenses', false],
  // For trying the bank import with test/bank-samples/ (node tools/bank-samples.ts)
  ['Bank Charges', 'Indirect Expenses', false], ['Electricity Expenses', 'Indirect Expenses', false], ['Salary', 'Indirect Expenses', false], ['Input IGST', 'Duties & Taxes', false],
  ['Gupta Electronics', 'Sundry Debtors', false], ['HDFC Current A/c', 'Our Banks', false], ['Interest Received', 'Indirect Incomes', false]];
co.groups.push({ metadata: { type: 'Group', name: 'Indirect Incomes', reservedname: 'Indirect Incomes' }, languagename: [{ name: [{ metadata: true, type: 'String' }, 'Indirect Incomes'] }], guid: typed('String', `${co.guid}-g40`), parent: typed('String', '\u0004 Primary'), isrevenue: typed('Logical', true) });
ledgers.forEach(([name, parent, billWise], i) => co.ledgers.push({
  metadata: { type: 'Ledger', name, reservedname: '' }, guid: typed('String', `${co.guid}-${20 + i}`), parent: typed('String', parent),
  isbillwiseon: typed('Logical', billWise), alterid: typed('Number', ` ${20 + i}`), closingbalance: typed('Amount', ''),
}));
co.gst = true;
tally.stock('Cotton Fabric', 'mtr', 2);
tally.stock('Shirt Box', 'nos', 0);
tally.bill('INV-101', 'Sharma Traders', '45000.00');
tally.bill('INV-117', 'Sharma Traders', '125000.50');
tally.bill('VS/117', 'Verma & Sons', '-12500.00');
const line = (ledgername: string, amount: string, more = {}) => ({ ledgername, amount, ...more });
const voucher = (date: string, vouchertypename: string, narration: string, ...lines: ReturnType<typeof line>[]) =>
  tally.save(co, { date, vouchertypename, narration, partyledgername: lines[0].ledgername, allledgerentries: lines });
voucher('20260601', 'Receipt', 'Counter sale', line('Walk-in', '18500.00'), line('City Bank', '-18500.00', { bankallocations: [{ transfermode: 'NEFT', instrumentnumber: 'N5512', amount: '-18500.00' }] }));
voucher('20260701', 'Payment', 'July rent', line('Office Rent', '-25000.00'), line('City Bank', '25000.00'));
voucher('20260801', 'Contra', 'Cash withdrawn', line('Cash', '-5000.00'), line('City Bank', '5000.00'));
voucher('20261201', 'Receipt', 'Part of INV-101', line('Sharma Traders', '20000.00', { billallocations: [{ name: 'INV-101', billtype: 'Agst Ref', amount: '20000.00' }] }), line('City Bank', '-20000.00'));
voucher('20261201', 'Journal', 'Cannot be edited here: it has cost centres', line('Office Rent', '-300.00', { categoryallocations: [{ category: 'Primary', amount: '300' }] }), line('Verma & Sons', '300.00'));
tally.add('Second Co', 'bbbbbbbb-0000-0000-0000-000000000002');

/** Knows only a few names: try the two sentences printed below, or start with "fail". */
const blank = { kind: 'payment' as const, quote: '', party: null, partyLatin: null, account: null, accountLatin: null, mode: 'unsaid' as const, amount: null, amountQuote: null, date: null, dateQuote: null, reference: null, bills: [], narration: null };
const reader = {
  check: async () => {},
  read: async (_key: string, words: string) => {
    if (/^fail/i.test(words)) throw new AiProblem('Your AI account has reached its limit. Try again in 20 seconds.');
    const tasks = [];
    if (/Sharma Traders/.test(words)) tasks.push({ ...blank, kind: 'receipt' as const, quote: words, party: 'Sharma Traders', account: 'City Bank', mode: 'neft' as const, amount: '45000', amountQuote: '45,000', bills: ['INV-101'] });
    if (/Verma/.test(words)) tasks.push({ ...blank, quote: words, party: 'Verma', mode: 'neft' as const, amount: '12500', amountQuote: '12.5k', bills: ['117'] });
    return { tasks };
  },
  // Pretends to read bank narrations: knows a few words, and says "unknown" for the rest.
  ask: async (_key: string, job: { content: string }) => ({
    lines: [...job.content.matchAll(/^(\d+)\. (.*)$/gm)].map(([, n, text]) => {
      const known = /(ELECTRICITY|RENT|SALARY|SHARMA TRADERS|VERMA)/i.exec(text);
      return { n: Number(n), kind: known ? (/SHARMA|VERMA/i.test(known[1]) ? 'party' : known[1].toUpperCase() === 'SALARY' ? 'salary' : 'expense') : 'unknown', name: known?.[1] ?? null };
    }),
  }),
  // Pretends to be the reconciliation agent: looks the narration's words up with find_ledgers, then answers from what that returned.
  model: 'Pretend AI',
  agent: (_key: string, job: { content: string }) => {
    let turn = 0;
    const narration = /<narration>\n([^]*?)\n<\/narration>/.exec(job.content)?.[1] ?? '';
    return {
      async send(next?: { results?: { id: string; content: string }[] }) {
        turn++;
        // Pretend token counts, so the AI log shows its column as with a real provider.
        const usage = { input: Math.round(job.content.length / 4) + 600 * turn, output: 40 };
        if (turn === 1) return { usage, calls: [{ id: 't1', name: 'find_ledgers', input: { words: narration.replace(/[#/-]/g, ' ') } }] };
        const found: { name: string }[] = JSON.parse(next?.results?.[0]?.content ?? '{}').ledgers ?? [];
        const input = found.length === 1 ? { action: 'new_voucher', ledger: found[0].name, bills: [], entry: null, options: [] }
          : { action: 'not_sure', ledger: null, bills: [], entry: null, options: found.slice(0, 3).map((l) => l.name) };
        return { usage, calls: [{ id: 't2', name: 'answer', input }] };
      },
    };
  },
};
// A config.json can put the practice app in server mode too (phase 2 of docs/CONNECTOR_PLAN.md). Tally is always the pretend one.
const root = path.resolve(import.meta.dirname, '..');
process.on('uncaughtException', (e) => { console.error(e.message); process.exit(1); });
const config = { ...loadConfig(root, { tallyPort, appPort: 4824 }), tallyPort, tally: 'direct' as const };
// A pretend embedding model for finding ledgers by meaning: each word below belongs to one meaning, so "kiraya" is close to Office Rent
// and "bijli" to Electricity Expenses. The real one runs in the server's Ollama (assistant/embed.ts).
const MEANINGS = [['rent', 'kiraya', 'lease'], ['electricity', 'bijli', 'power', 'bescom'], ['salary', 'tankhwah', 'wages', 'payroll'], ['bank', 'charges', 'sms', 'fee']];
const embedder = {
  model: 'pretend-embed',
  // A text with none of these words gets a place of its own (by a hash of its words), so that unrelated texts are not close to each other.
  embed: async (texts: string[]) => texts.map((t) => {
    const v = new Array(MEANINGS.length + 64).fill(0);
    const ws = t.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    for (const w of ws) MEANINGS.forEach((m, i) => { if (m.includes(w)) v[i] += 1; });
    v[MEANINGS.length + [...ws.join(' ')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 64, 7)] += 0.2;
    return Float32Array.from(v);
  }),
};

const practice = createApp(config, {
  webDir, signInFile: path.join(config.dataDir!, 'sign-in'), secrets: secretsFrom(), logFile: path.join(keep, 'approvals.jsonl'), settingsFile: path.join(keep, 'settings.json'), keyDir: keep, tallyTimeoutMs: 1500, readers: { claude: reader, groq: reader }, embedder,
  playground: true, // the practice app shows every screen, the Playground's included
});
const appPort = await practice.listen();
if (practice.setupCode) console.log(`First-time setup: open the site and enter this code to choose the password: ${practice.setupCode}`);

http.createServer((req, res) => {
  const q = new URL(req.url ?? '/', 'http://localhost').searchParams;
  if (q.has('fault')) tally.fault = q.get('fault') as typeof tally.fault;
  if (q.has('frozen')) tally.frozen = q.get('frozen') === '1';
  if (q.get('add')) tally.add(q.get('add')!, randomUUID());
  res.end(JSON.stringify({ fault: tally.fault, frozen: tally.frozen }));
}).listen(4825, '127.0.0.1'); // faults stay reachable only from inside the machine or container
console.log(`Practice app: http://localhost:${appPort} (pretend Tally, nothing is real)
To try the AI box, paste any 20 letters as a Groq key in Settings, then write:
  Got 45,000 from Sharma Traders by NEFT in City Bank for INV-101
  Paid Verma 12.5k by NEFT for bill 117`);
