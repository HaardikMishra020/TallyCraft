// The web service. By default reachable only from this computer, and only by pages it served itself.
// In server mode (config.json) it is also reachable through one public address, behind a sign-in. Each person signed in there has a desk of
// their own: their connector (so their own Tally), drafts, approval log, settings, AI key and what the bank import learned. On the laptop there is one.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { draftTasks, MAX_TASKS } from './assistant/drafts.ts';
import { embedderFrom, type Embedder } from './assistant/embed.ts';
import { Meaning, namesIn } from './assistant/meaning.ts';
import { KeyFileOpen, KeyStore, ServerKeyFile } from './assistant/key.ts';
import type { Config, Secrets } from './config.ts';
import { INVITE_DAYS, joinPage, nameOf, SignIn, setupPage, signInPage } from './signin.ts';
import { isProviderIn, keyProblem, PROVIDERS, type ProviderId, type Providers } from './assistant/providers.ts';
import { AiProblem, type Reader } from './assistant/reader.ts';
import { copyOf, openVoucher, targetOf } from './changes.ts';
import { ApprovalLog } from './log.ts';
import { statementOf } from './statement.ts';
import { isDate, latestAllowed, type Edition } from './entries.ts';
import { localToday, Posting, Refused, type Settings } from './posting.ts';
import { CompanyUnavailable, TallyClient, type Company, type Ledger } from './tally/client.ts';
import { BadReply } from './tally/reply.ts';
import { makeKey } from '../connector/pairing-key.ts';
import { Relay } from './tally/relay.ts';
import { NoReply, NotSent, Transport } from './tally/transport.ts';
import type { ReportName } from './tally/catalog.ts';
import { bankRoutes } from './bank/routes.ts';
import { reconcileRoutes, type Deps as ReconcileDeps } from './reconcile/routes.ts';
import { PlaygroundAccess, playgroundOn, playgroundRoutes } from './playground/routes.ts';
import { Knowledge, OWNER, type Closeness } from './knowledge/db.ts';
import { sharedLayouts, sharedPayees } from './knowledge/shared.ts';

/** The reports the interface can ask for, by the short names in its addresses. */
const REPORT_NAMES: Record<string, ReportName> = Object.assign(Object.create(null), {
  balance: 'Balance Sheet', profit: 'Profit and Loss', trial: 'Trial Balance', ratios: 'Ratio Analysis', group: 'Group Summary', outstanding: 'Group Outstandings',
  stock: 'Stock Summary', godowns: 'Godown Summary', 'stock-group': 'Stock Group Summary', categories: 'Stock Category Summary',
});

export type { Config };
type Options = {
  webDir: string; logFile: string; settingsFile: string; keyDir: string; tallyTimeoutMs?: number; readers?: Partial<Record<ProviderId, Reader>>;
  /** The AI providers offered. Default: from the server settings (providers.ts). */
  providers?: Providers;
  /** Server mode only: the password hash made by `npm run set-password`. */
  signInFile?: string; now?: () => number;
  /** Server mode only: the password hash and AI keys from hidden settings. */
  secrets?: Secrets;
  /** Finding ledgers by meaning. Default: from the server settings (embed.ts); null turns it off. */
  embedder?: Embedder | null;
  /** The Playground (docs/PLAYGROUND_PLAN.md). Default: from the server setting TALLY_CRAFT_PLAYGROUND. */
  playground?: boolean;
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

export function createApp(config: Config, o: Options) {
  const token = randomBytes(32).toString('hex');
  const onServer = config.mode === 'server';
  const relayed = (config.tally ?? (config.mode === 'server' ? 'connector' : 'direct')) === 'connector' || process.env.TALLY_CRAFT_VIA_CONNECTOR === '1';
  const list = o.providers ?? PROVIDERS;
  const ids = Object.keys(list) as ProviderId[];
  const isProvider = (x: unknown): x is ProviderId => isProviderIn(list, x);
  const reader = (id: ProviderId) => o.readers?.[id] ?? list[id]!.reader;
  /** The local model needs no key: it runs on this server. */
  const needsKey = (id: ProviderId) => list[id]!.needsKey;
  const dataDir = path.dirname(o.settingsFile);
  const knowledge = new Knowledge(path.join(dataDir, 'tally-craft.db'), { now: o.now, keepBackups: onServer ? 14 : 3, rulesFile: path.join(dataDir, 'bank-rules.json') });
  knowledge.backupIfDue();
  const embedder = o.embedder === undefined ? embedderFrom(process.env) : o.embedder;
  /** Off without an embedding model, or where sqlite-vec cannot load. */
  const meaning = embedder && knowledge.vectors ? new Meaning(embedder, { now: o.now }) : null;
  let signIn: SignIn | null = null;
  try { if (onServer) signIn = new SignIn(o.signInFile ?? path.join(o.keyDir, 'sign-in'), knowledge, o.now, o.secrets?.passwordHash); }
  catch (e) { knowledge.close(); throw e; } // a broken password hash stops the app, and the database file is let go

  /** The Playground: on for this server, and then for the owner alone or for everyone, as the owner chose. On the laptop, for its one person. */
  const playground = (o.playground ?? playgroundOn(process.env)) ? new PlaygroundAccess(path.join(dataDir, 'playground.json')) : null;
  const playgroundFor = (user: number) => !!playground && (!signIn || user === OWNER || playground.shownTo === 'everyone');

  /** Knowledge shared by everyone, worked out from each person's own. Only on a server: on the laptop there is one person. */
  const shared = () => {
    if (!signIn) return { payees: [], layouts: [] };
    const removed = knowledge.sharedRemoved();
    const out = (what: string) => new Set(removed.filter((r) => r.what === what).map((r) => r.key));
    return { payees: sharedPayees(knowledge.everyonesKinds(), out('payee')), layouts: sharedLayouts(knowledge.everyonesLayouts(), out('layout')) };
  };

  /** Where a person's files are. The owner keeps the places used before accounts, so an existing site carries on as it was. */
  const placeOf = (user: number) => {
    if (user === OWNER) return { logFile: o.logFile, settingsFile: o.settingsFile, keyDir: o.keyDir, secretKeys: o.secrets?.keys ?? {} };
    const dir = path.join(dataDir, 'people', String(user));
    return { logFile: path.join(dir, 'log.jsonl'), settingsFile: path.join(dir, 'settings.json'), keyDir: dir, secretKeys: {} as Secrets['keys'] };
  };
  const desks = new Map<number, Desk>();
  const deskFor = (user: number) => { let d = desks.get(user); if (!d) desks.set(user, d = makeDesk(user)); return d; };
  type Desk = ReturnType<typeof makeDesk>;

  function makeDesk(user: number) {
  const place = placeOf(user);
  const relay = relayed ? new Relay(path.join(place.keyDir, 'connector-pairing'), o.tallyTimeoutMs, o.now) : null;
  const client = new TallyClient(relay ?? new Transport(config.tallyPort, o.tallyTimeoutMs));
  const log = new ApprovalLog(place.logFile);
  const saved = readSettings(place.settingsFile, isProvider);
  const settings: Settings = { edition: saved.edition };
  let provider = saved.provider;
  const saveSettings = (edition: Edition, chosen: ProviderId | null) => {
    fs.mkdirSync(path.dirname(place.settingsFile), { recursive: true });
    fs.writeFileSync(place.settingsFile, JSON.stringify({ edition, provider: chosen }, null, 2));
    settings.edition = edition;
    provider = chosen;
    status = null;
  };
  const posting = new Posting(client, log, settings);

  const keys = Object.fromEntries(ids.filter(needsKey).map((id) => [id, onServer ? new ServerKeyFile(path.join(place.keyDir, `server-key-${id}`), place.secretKeys[id], `TALLY_CRAFT_${id.toUpperCase()}_KEY`) : new KeyStore(path.join(place.keyDir, `ai-key-${id}`))])) as Partial<Record<ProviderId, KeyStore | ServerKeyFile>>;
  const assistant = () => ({ provider, keysOnServer: onServer, providers: ids.map((id) => {
    const k = keys[id];
    return { id, name: list[id]!.name, about: list[id]!.about, keyPage: list[id]!.keyPage, needsKey: needsKey(id), saved: k?.saved ?? false, agent: !!reader(id).agent,
      ...(k instanceof ServerKeyFile && k.fromSetting ? { fromSetting: k.setting } : {}) };
  }) });
  /** The chosen provider's key, '' for one that needs none. Refused when it needs one that is not saved. */
  const keyFor = async (chosen: ProviderId | null) => {
    const key = chosen ? (needsKey(chosen) ? await keys[chosen]?.get() : '') : null;
    if (!chosen || key === null || key === undefined || (needsKey(chosen) && !key)) throw new Refused('Choose an AI provider and add your key in Settings first.');
    return key;
  };
  /** Makes the company's vectors again in the background when its ledgers or vouchers changed, or they are old (meaning.ts, refresh). */
  const refreshMeaning = (guid: string, ledgers: Ledger[]) => {
    if (!meaning) return;
    const today = localToday();
    const problem = (e: Error) => console.error('Ledgers by meaning, not made:', e.message);
    void client.company(guid).then((c) => meaning.refresh(String(user), knowledge.as(user), guid, ledgers, async () => ({
      items: (await client.inventory(guid)).items.map((i) => ({ guid: i.guid, name: i.name, names: i.names, under: i.under })),
      vouchers: await client.vouchers(guid, `${Number(today.slice(0, 4)) - 1}${today.slice(4, 6)}01`, today),
    }), problem, c.vouchers)).catch(problem);
  };
  /** How close each ledger and item is to each text, with the vectors there are; null when off or the model cannot answer. Text matching still works then. */
  const meantFor = async (guid: string, texts: string[]): Promise<Map<string, Closeness[]> | null> => {
    if (!meaning || !texts.length) return null;
    try { return await meaning.closest(knowledge.as(user), guid, [...new Set(texts)].slice(0, 100)); }
    catch (e) { console.error('Ledgers by meaning, not used:', (e as Error).message); return null; }
  };

  /** Fills in forms from the user's words. It cannot prepare, approve or post anything. */
  async function assist(body: any) {
    const guid = String(body?.companyGuid ?? '');
    const words = typeof body?.words === 'string' ? body.words.trim() : '';
    if (!words) throw new Refused('Write what to make or change.');
    if (words.length > 2000) throw new Refused('Keep the request under 2,000 characters.');
    const ledgers = await client.ledgers(guid); // first, so nothing is sent to the AI when Tally cannot be read
    const chosen = provider;
    const key = await keyFor(chosen);
    if (body?.provider !== chosen) throw new Refused('The AI provider was changed. Check the new one, then try again.');
    const today = localToday();
    refreshMeaning(guid, ledgers);
    const answer = await reader(chosen!).read(key, words, iso(today));
    const meant = await meantFor(guid, namesIn(answer));
    const tasks = await draftTasks(answer, words, {
      edition: settings.edition, today, ledgers, openBills: (type, date) => client.openBills(guid, type, date, today),
      setup: () => client.setup(guid), inventory: () => client.inventory(guid), vouchers: (from, to) => client.vouchers(guid, from, to),
      meant: meant ? (name) => meant!.get(name) : undefined,
    });
    if (!tasks.length) throw new Refused('Nothing to make or change was found in this. Try "Received 5,000 from Sharma in cash" or "Make a stock item Blue Shirt in pcs".');
    return { tasks, more: ((answer as any).tasks.length as number) > MAX_TASKS };
  }

  const whole = (s: string | null) => {
    if (!/^[1-9]\d{0,9}$/.test(s ?? '')) throw new Refused('Choose a voucher.');
    return Number(s);
  };
  /** One voucher, and the form it opens in to be changed or copied. */
  async function openOne(guid: string, id: number) {
    const voucher = await client.voucher(guid, id);
    if (!voucher) throw new Refused('This voucher is no longer in Tally.');
    const { opened, problem } = openVoucher(voucher, { ledgers: await client.ledgers(guid), setup: await client.setup(guid) });
    return { voucher, target: targetOf(voucher), problem, opened, copy: opened && copyOf(opened, latestAllowed(settings.edition, localToday())) };
  }

  async function statement(guid: string, ledgerGuid: string, from: string, to: string) {
    if (from > to) throw new Refused('The period must end after it starts.');
    const company = await client.company(guid);
    const ledger = (await client.ledgers(guid)).find((l) => l.guid === ledgerGuid);
    if (!ledger) throw new Refused('This ledger is no longer in Tally.');
    if (ledger.group === 'Primary') throw new Refused('Tally works this balance out by itself. Open it in Tally.');
    const setup = await client.setup(guid);
    const today = localToday();
    const vouchers = await client.vouchers(guid, company.booksFrom, to > today ? to : today);
    const s = statementOf({ company, ledger, revenue: setup.groups.some((g) => g.name === ledger.group && g.revenue), setup, vouchers, from: from < company.booksFrom ? company.booksFrom : from, to, today });
    if (!s) throw new Refused('Some amounts could not be read, for example in another currency. Open this ledger in Tally.');
    return s;
  }

  // Several open tabs share one check of Tally.
  let status: { at: number; value: Promise<unknown> } | null = null;
  const readStatus = async () => {
    let companies: Company[] = [];
    let problem = '';
    try { companies = await client.companies(); } catch (e) { problem = (e as Error).message; }
    return {
      tally: problem ? (client.state === 'ready' ? 'error' : client.state) : 'ready', problem, edition: settings.edition, assistant: assistant(),
      connector: relay ? { paired: relay.paired, online: relay.online } : null,
      account: signIn ? { name: signIn.nameFor(user), owner: user === OWNER } : null,
      playground: playgroundFor(user) ? { shownTo: signIn ? playground!.shownTo : null, canChange: !!signIn && user === OWNER } : null,
      companies,
      unconfirmed: posting.unconfirmed(),
      unresolved: log.unresolved().filter((e) => !posting.has(e.recordId)),
    };
  };

  async function entries(b: string, c: string | undefined, body: any): Promise<unknown> {
    if (b === 'prepare') return posting.prepare(body);
    if (c === 'approve') return posting.approve(b, String(body?.fingerprint));
    if (c === 'check') return posting.check(b);
    if (c === 'resend') return posting.resend(b, String(body?.fingerprint));
    if (c === 'settle') { posting.settle(b); return {}; }
    return undefined;
  }

  const bank = bankRoutes({
    client, edition: () => settings.edition, knowledge: knowledge.as(user), draft: (id) => posting.get(id), shared, refreshMeaning, meantFor,
    sharing: { owner: !!signIn && user === OWNER, removed: () => knowledge.sharedRemoved(), remove: (w, k) => knowledge.removeShared(w, k), restore: (w, k) => knowledge.restoreShared(w, k) },
    ai: async (chosen) => {
      const key = await keyFor(provider);
      if (chosen !== provider) throw new Refused('The AI provider was changed. Check the new one, then try again.');
      return { reader: reader(provider!), key };
    },
  });

  const reconcileDeps: ReconcileDeps = {
    client, edition: () => settings.edition, knowledge: knowledge.as(user), shared, refreshMeaning, meantFor,
    ai: async (chosen) => {
      const key = await keyFor(provider);
      if (chosen !== provider) throw new Refused('The AI provider was changed. Check the new one, then try again.');
      return { reader: reader(provider!), key, id: provider!, name: list[provider!]!.name };
    },
  };
  const reconcile = reconcileRoutes(reconcileDeps);
  /** The Playground's routes for this person, when they may see it; its workflows run on the same reading of Tally as Reconcile. */
  const playgroundApi = playground ? playgroundRoutes({ access: playground, owner: user === OWNER, accounts: !!signIn, knowledge: knowledge.as(user), reconcile: reconcileDeps }) : null;

  async function api(method: string, url: URL, body: any, host = ''): Promise<unknown> {
    const [, , a, b, c] = url.pathname.split('/');
    if (a === 'bank') return bank(method, b, url, body);
    if (a === 'reconcile') return reconcile(method, b, url, body);
    // Not there at all for someone who may not see it.
    if (a === 'playground') {
      if (!playgroundFor(user)) return undefined;
      const out = await playgroundApi!(method, b, url, body);
      if (method === 'POST' && b === 'shown-to') status = null;
      return out;
    }
    const day = (k: string) => {
      const v = url.searchParams.get(k) ?? '';
      if (!isDate(v)) throw new Refused('Choose a valid date.');
      return v;
    };
    if (method === 'GET') {
      if (a === 'companies' && b && url.searchParams.get('fresh') === '1') client.forget(b); // Refresh: read again from Tally, not from memory
      if (a === 'status') {
        if (!status || Date.now() - status.at > 2000) status = { at: Date.now(), value: readStatus() };
        return status.value;
      }
      // Whether a provider without a key can answer now: for Settings. Only a look at what is downloaded; nothing is asked of the model.
      if (a === 'assistant' && b === 'state' && isProvider(c) && list[c]!.state) return { state: await list[c]!.state!() };
      if (a === 'entries' && b && !c) return { draft: posting.get(b) };
      if (a === 'activity') return log.entries().slice(-2000).reverse();
      if (a === 'companies' && c === 'ledgers') return client.ledgers(b);
      if (a === 'companies' && c === 'setup') return client.setup(b);
      if (a === 'companies' && c === 'inventory') return client.inventory(b);
      if (a === 'companies' && c === 'bills') {
        const except = url.searchParams.get('except'); // a voucher being changed does not count against itself
        return client.openBills(b, url.searchParams.get('type') === 'Payment' ? 'Payment' : 'Receipt', day('date'), localToday(), except ? await client.voucher(b, whole(except)) : null);
      }
      if (a === 'companies' && c === 'voucher') return openOne(b, whole(url.searchParams.get('id')));
      if (a === 'companies' && c === 'statement') return statement(b, url.searchParams.get('ledger') ?? '', day('from'), day('to'));
      if (a === 'companies' && c === 'report') {
        const name = REPORT_NAMES[url.searchParams.get('name') ?? ''];
        if (!name) throw new Refused('Choose a report.');
        const [from, to] = [day('from'), day('to')];
        if (from > to) throw new Refused('The period ends before it starts.');
        const needed = name === 'Group Summary' || name === 'Group Outstandings' || name === 'Stock Group Summary';
        const group = url.searchParams.get('group') ?? '';
        if (needed && !group) throw new Refused('Choose a group.');
        return client.report(b, { name, from, to, group: needed || (name === 'Stock Category Summary' && group) ? group : null });
      }
      if (a === 'companies' && c === 'vouchers') {
        const [from, to] = [day('from'), day('to')];
        const days = (Date.parse(iso(to)) - Date.parse(iso(from))) / 864e5;
        if (days < 0 || days > 366) throw new Refused('Choose a period of up to one year.');
        return client.vouchers(b, from, to);
      }
    }
    if (method === 'POST' && a === 'entries') {
      try { return await entries(b, c, body); } finally { status = null; }
    }
    if (method === 'POST' && a === 'assistant' && !b) return assist(body);
    if (method === 'POST' && a === 'assistant' && b === 'key') {
      if (!isProvider(body?.provider)) throw new Refused('Choose an AI provider.');
      const id: ProviderId = body.provider;
      const store = keys[id];
      if (!store) throw new Refused(keyProblem(id, '', list));
      if (body.key === null) store.clear();
      else {
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        const wrong = keyProblem(id, key, list);
        if (wrong) throw new Refused(wrong);
        await reader(id).check(key);
        await store.set(key);
      }
      status = null;
      return assistant();
    }
    if (method === 'POST' && a === 'connector' && b === 'pair' && relay) {
      status = null;
      const code = relay.pair();
      return { code, key: makeKey(onServer ? `https://${config.publicHost}` : `http://${host}`, code) };
    }
    if (method === 'POST' && a === 'password' && signIn) {
      const done = await signIn.change(user, String(body?.current ?? ''), String(body?.password ?? ''), String(body?.again ?? ''));
      if ('problem' in done) throw new Refused(done.problem);
      return { cookie: done.session };
    }
    if (method === 'POST' && a === 'settings') {
      const { edition = settings.edition, provider: chosen = provider } = body ?? {};
      if (edition !== 'education' && edition !== 'full') throw new Refused('Choose Education mode or Full version.');
      if (chosen !== null && !isProvider(chosen)) throw new Refused('Choose an AI provider.');
      saveSettings(edition, chosen);
      return { edition, provider };
    }
    if (method === 'POST' && a === 'activity' && b === 'checked') {
      const e = log.unresolved().find((x) => x.recordId === body?.recordId && !posting.has(x.recordId));
      if (!e) throw new Refused('This entry is already resolved.');
      log.add({ company: e.company, action: e.action, recordId: e.recordId, event: 'checked by user' });
      status = null;
      return {};
    }
    return undefined;
  }

  return { relay, api };
  }

  /** The owner's page of people: who has an account, and invites not yet used. */
  const people = () => ({
    people: knowledge.people().map((p) => ({ id: p.id, name: p.name, created: p.created, lastSeen: p.lastSeen, owner: p.id === OWNER })),
    invites: knowledge.invites(), inviteDays: INVITE_DAYS,
  });
  function accounts(user: number, method: string, b: string | undefined, body: any): unknown {
    if (!signIn || user !== OWNER) return undefined;
    if (method === 'GET' && !b) return people();
    if (method === 'POST' && b === 'invite') return { link: `https://${config.publicHost}/auth/join?code=${signIn.invite()}`, ...people() };
    if (method === 'POST' && b === 'cancel') { knowledge.cancelInvite(Number(body?.id)); return people(); }
    if (method === 'POST' && b === 'remove') {
      const id = Number(body?.id);
      if (id === OWNER) throw new Refused('The owner cannot be removed.');
      if (!knowledge.people().some((p) => p.id === id)) throw new Refused('This person was already removed. Reload the page.');
      if (body?.name !== signIn.nameFor(id)) throw new Refused('Type their sign-in name to remove them.');
      signIn.remove(id);
      desks.get(id)?.relay?.close();
      desks.delete(id);
      fs.rmSync(placeOf(id).keyDir, { recursive: true, force: true }); // their key, pairing, settings and log
      return people();
    }
    return undefined;
  }

  /** On a site with several people, the connector's pairing code says whose Tally it is. */
  const deskOfConnector = (authorization: string | undefined) =>
    (signIn ? knowledge.people().map((p) => deskFor(p.id)) : [deskFor(OWNER)]).find((d) => d.relay?.owns(authorization)) ?? deskFor(OWNER);

  const hosts = new Set<string>();
  // An answer from the local model can take up to 10 minutes (assistant/ollama.ts). Node's requestTimeout and headersTimeout only cover
  // receiving the request, and there is no socket time limit, so a slow answer is never cut here. AI calls never go through the relay.
  const server = http.createServer(async (req, res) => {
    const reply = (code: number, body: string | Buffer, type = 'application/json') => {
      res.writeHead(code, {
        'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      });
      res.end(body);
    };
    const fail = (code: number, message: string) => reply(code, JSON.stringify({ error: message }));
    try {
      if (!hosts.has(req.headers.host ?? '')) return fail(403, 'Open this app from its own address.');
      const url = new URL(req.url ?? '/', 'http://localhost');
      // The connector has no sign-in cookie: it proves itself with its pairing code.
      if (relayed && url.pathname.startsWith('/connector/')) {
        const { relay } = deskOfConnector(req.headers.authorization);
        if (relay && await relay.handle(req, res, url.pathname, (n) => readText(req, n))) return;
      }
      if (signIn) {
        const page = (code: number, problem = '', headers: Record<string, string> = {}, html = signIn.needsSetup ? setupPage : signInPage) => {
          res.writeHead(code, {
            // same-origin, not no-referrer: with no-referrer the browser sends "Origin: null" with the form, and the check below refuses it.
            'content-type': TYPES['.html'], 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', ...headers,
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
          });
          res.end(html(problem));
        };
        // A form posted from another site is refused; SameSite cookies and the page token cover everything else.
        const foreign = () => {
          const origin = req.headers.origin;
          const site = req.headers['sec-fetch-site'];
          return (site && site !== 'same-origin') || (origin && origin !== `https://${config.publicHost}` && !hosts.has(origin.replace(/^https?:\/\//, '')));
        };
        if (url.pathname === '/auth/setup' && req.method === 'POST') {
          if (foreign()) return fail(403, 'Open this app from its own address.');
          const form = new URLSearchParams(await readText(req, 4_000));
          const done = await signIn.setUp(form.get('code') ?? '', form.get('password') ?? '', form.get('again') ?? '');
          if ('problem' in done) return page(signIn.needsSetup ? 400 : 409, done.problem);
          res.writeHead(303, { location: '/', 'set-cookie': signIn.cookie(done.session), 'cache-control': 'no-store' });
          return res.end();
        }
        if (url.pathname === '/auth/sign-in' && req.method === 'POST') {
          if (foreign()) return fail(403, 'Open this app from its own address.');
          if (signIn.needsSetup) return page(409, 'Choose a password first.');
          const form = new URLSearchParams(await readText(req, 4_000));
          const name = nameOf(form.get('name') ?? '');
          const wait = signIn.lockedFor(name);
          if (wait) return page(429, `Too many wrong passwords. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`);
          const session = await signIn.attempt(name, form.get('password') ?? '');
          if (!session) return page(401, signIn.lockedFor(name) ? 'Too many wrong passwords. Try again in 15 minutes.' : 'That sign-in name or password is not right.');
          res.writeHead(303, { location: '/', 'set-cookie': signIn.cookie(session), 'cache-control': 'no-store' });
          return res.end();
        }
        // An invite link. The page is shown to anyone with the link; the account is made only with a valid code, once.
        if (url.pathname === '/auth/join' && req.method === 'GET') {
          const code = url.searchParams.get('code') ?? '';
          return page(signIn.inviteValid(code) ? 200 : 410, '', {}, () => joinPage(code, '', signIn.inviteValid(code)));
        }
        if (url.pathname === '/auth/join' && req.method === 'POST') {
          if (foreign()) return fail(403, 'Open this app from its own address.');
          const form = new URLSearchParams(await readText(req, 4_000));
          const code = form.get('code') ?? '';
          const done = await signIn.join(code, form.get('name') ?? '', form.get('password') ?? '', form.get('again') ?? '');
          if ('problem' in done) return page(400, done.problem, {}, (p) => joinPage(code, p, signIn.inviteValid(code)));
          res.writeHead(303, { location: '/', 'set-cookie': signIn.cookie(done.session), 'cache-control': 'no-store' });
          return res.end();
        }
        if (url.pathname === '/auth/sign-out' && req.method === 'POST') {
          if (req.headers['x-app-token'] !== token) return fail(401, 'Reload this page.');
          signIn.signOut(req.headers.cookie);
          res.writeHead(200, { 'set-cookie': SignIn.cleared, 'content-type': 'application/json', 'cache-control': 'no-store' });
          return res.end('{}');
        }
        if (signIn.userOf(req.headers.cookie) === null) {
          if (url.pathname.startsWith('/api/')) return reply(401, JSON.stringify({ error: 'Sign in again.', signIn: true }));
          return req.method === 'GET' ? page(200) : fail(405, 'Not allowed');
        }
      }
      if (url.pathname.startsWith('/api/')) {
        const sent = Buffer.from(String(req.headers['x-app-token'] ?? ''));
        if (sent.length !== token.length || !timingSafeEqual(sent, Buffer.from(token))) return fail(401, 'The app was restarted. Reload this page.');
        const user = signIn?.userOf(req.headers.cookie) ?? OWNER;
        const body = req.method === 'POST' ? await readJson(req, url.pathname === '/api/bank/read' || url.pathname === '/api/playground/run' ? 3_000_000 : 200_000) : null;
        const [, , a, b] = url.pathname.split('/');
        const result = a === 'people' ? accounts(user, req.method ?? '', b, body) : await deskFor(user).api(req.method ?? '', url, body, req.headers.host ?? '');
        if (signIn && result && typeof result === 'object' && 'cookie' in result) { // a new password: this device stays signed in
          res.setHeader('set-cookie', signIn.cookie(String(result.cookie)));
          return reply(200, '{}');
        }
        return result === undefined ? fail(404, 'Not found') : reply(200, JSON.stringify(result));
      }
      if (req.method !== 'GET') return fail(405, 'Not allowed');
      const root = path.resolve(o.webDir);
      let file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) file = path.join(root, 'index.html');
      const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
      if (file.endsWith('index.html')) return reply(200, fs.readFileSync(file, 'utf8').replace('%APP_TOKEN%', token), type);
      return reply(200, fs.readFileSync(file), type);
    } catch (e) {
      const m = (e as Error).message;
      if (e instanceof Refused && e.reply) return reply(409, JSON.stringify({ ...e.reply, error: m }));
      if (e instanceof Refused || e instanceof CompanyUnavailable || e instanceof KeyFileOpen) return fail(409, m);
      if (e instanceof AiProblem) return fail(502, m);
      if (e instanceof NotSent || e instanceof NoReply) return fail(503, m);
      if (e instanceof BadReply) return fail(502, `${m}.`);
      if (e instanceof SyntaxError || e instanceof URIError) return fail(400, 'The request could not be read.');
      console.error((e as Error).stack); // no request contents
      return fail(500, 'Something went wrong in the app.');
    }
  });

  // `npm run test:connector` runs every test with Tally behind a connector in this same process.
  let testConnector: { stop(): void } | null = null;
  return {
    token,
    /** Only while no password is set (server mode): print it to the log, for the first-time setup page. */
    setupCode: signIn?.setupCode ?? null,
    listen: () => new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.appPort, config.listenHost ?? '127.0.0.1', async () => {
        const { port } = server.address() as { port: number };
        hosts.add(`localhost:${port}`).add(`127.0.0.1:${port}`);
        if (onServer) hosts.add(config.publicHost!);
        const relay = deskFor(OWNER).relay;
        if (relay && process.env.TALLY_CRAFT_VIA_CONNECTOR === '1') {
          const { Connector } = await import('../connector/connector.ts');
          const c = new Connector({ site: `http://127.0.0.1:${port}`, code: relay.pair(), tallyPort: config.tallyPort, tallyTimeoutMs: o.tallyTimeoutMs });
          void c.run().catch((e) => console.error('test connector stopped:', e.message));
          testConnector = c;
          while (!relay.online) await new Promise((r) => setTimeout(r, 5));
        }
        resolve(port);
      });
    }),
    close: () => { void testConnector?.stop(); for (const d of desks.values()) d.relay?.close(); server.closeAllConnections(); server.close(); knowledge.close(); },
  };
}

/** Anything but a clear "full" means Education mode, which is the safer of the two. No provider is used until one is chosen. */
function readSettings(file: string, isProvider: (x: unknown) => x is ProviderId): { edition: Edition; provider: ProviderId | null } {
  let x: any;
  try { x = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not saved yet */ }
  return { edition: x?.edition === 'full' ? 'full' : 'education', provider: isProvider(x?.provider) ? x.provider : null };
}

const iso = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;

async function readText(req: http.IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Refused('The request is too large.');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req: http.IncomingMessage, limit = 200_000) {
  return JSON.parse((await readText(req, limit)) || '{}');
}
