import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderId } from '../../server/assistant/providers.ts';
import type { Edition } from '../../server/entries.ts';
import type { LogEntry } from '../../server/log.ts';
import type { DraftView as ServerDraft, Message } from '../../server/posting.ts';
import { STOCK_TYPES, type EntryMessage, type MasterMessage, type StockMessage } from '../../server/tally/catalog.ts';
import type { Company } from '../../server/tally/client.ts';

export type { Statement } from '../../server/statement.ts';
export type { Field, Note, Task } from '../../server/assistant/drafts.ts';
export type { LogEntry } from '../../server/log.ts';
export type { Edition, Issue } from '../../server/entries.ts';
export type { Message } from '../../server/posting.ts';
export type { EntryType, MasterMessage, StockMessage, StockType, VoucherMessage } from '../../server/tally/catalog.ts';
export type { Bill, Group, Inventory, InventoryItem, Ledger, Report, ReportLine, Setup, StockLine, StockMaster, Unit, Voucher, VoucherType } from '../../server/tally/client.ts';
/** `lost`: the service no longer knows it, so only the user can say whether it was saved. */
export type DraftView<M extends Message = Message> = ServerDraft<M> & { lost?: boolean };
/** A type's name inside a sentence: "this contra", but "this sales voucher". */
export const nounOf = (name: string) => `${name.toLowerCase()}${/^(sales|purchase)$/i.test(name) ? ' voucher' : ''}`;
export const isMaster = (m: Message): m is MasterMessage => m.type === 'Ledger' || m.type === 'Group';
export const isStock = (m: Message): m is StockMessage => (STOCK_TYPES as readonly string[]).includes(m.type);
export type EntryDraft = DraftView<EntryMessage>;
export type OpenCompany = Company;
export type AiSetup = { provider: ProviderId | null; keysOnServer?: boolean; providers: { id: ProviderId; name: string; about: string; keyPage: string; /** false for the local model, which runs on the server. */ needsKey: boolean; saved: boolean; /** It can use tools, so reconciling may offer its AI agent. */ agent?: boolean; /** Server mode: the key in use comes from this server setting. */ fromSetting?: string }[] };
export type Status = {
  tally: 'ready' | 'blocked' | 'closed' | 'offline' | 'error' | 'app'; problem: string; edition: Edition; assistant: AiSetup;
  /** Server mode: the connector on the user's computer. */
  connector?: { paired: boolean; online: boolean } | null;
  /** Server mode: who is signed in. */
  account?: { name: string; owner: boolean } | null;
  /** The Playground, when this person may see it (server/playground/routes.ts). shownTo: the owner's choice, on a site with accounts. */
  playground?: { shownTo: 'owner' | 'everyone' | null; canChange: boolean } | null;
  companies: OpenCompany[]; unconfirmed: DraftView[]; unresolved: LogEntry[];
};

const token = document.querySelector<HTMLMetaElement>('meta[name=app-token]')!.content;

/** Server mode only. */
export async function signOut() {
  await fetch('/auth/sign-out', { method: 'POST', headers: { 'x-app-token': token } }).catch(() => {});
  location.reload();
}

/** A provider that can be used now: its key is saved, or it needs none (the local model). */
export const usable = (p: AiSetup['providers'][number]) => p.saved || !p.needsKey;

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers: { 'x-app-token': token },
      body: body === undefined ? undefined : JSON.stringify(body), signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error('The Tally Craft service is not running on this computer.');
  }
  const data = await r.json();
  if (r.status === 401 && data.signIn) { location.reload(); throw new Error(data.error); } // server mode: the sign-in page
  if (!r.ok) throw Object.assign(new Error(data.error), { reply: data as Record<string, unknown> });
  return data;
}

export function useStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const refresh = useCallback(async () => {
    try { setStatus(await api<Status>('status')); } catch (e) {
      setStatus((s) => ({
        edition: s?.edition ?? 'education', assistant: s?.assistant ?? { provider: null, providers: [] }, unresolved: s?.unresolved ?? [], unconfirmed: s?.unconfirmed ?? [],
        companies: [], tally: 'app', problem: (e as Error).message,
      }));
    }
  }, []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let run = 0;
    const tick = async (n: number) => {
      await refresh();
      if (n === run) timer = setTimeout(tick, document.hidden ? 20_000 : 3000, n);
    };
    const wake = () => { if (!document.hidden) { clearTimeout(timer); void tick(++run); } };
    void tick(++run);
    document.addEventListener('visibilitychange', wake);
    return () => { run = -1; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, [refresh]);
  return { status, refresh };
}

/** Loads again whenever `version` changes, and keeps trying after an error. Only for reading. Old data for the same path stays visible meanwhile. */
export function useData<T>(path: string | null, version: string) {
  const [state, set] = useState<{ path: string | null; data: T | null; error: string; at: Date | null }>({ path: null, data: null, error: '', at: null });
  const latest = useRef(0);
  const [attempt, setAttempt] = useState(0);
  /** Counts presses of Refresh. Each one asks the service to read again from Tally instead of from memory. */
  const [fresh, setFresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);
  useEffect(() => {
    const n = ++latest.current;
    if (!path) return;
    const again = fresh > asked.current;
    asked.current = fresh;
    if (again) setBusy(true);
    api<T>(again ? `${path}${path.includes('?') ? '&' : '?'}fresh=1` : path).then(
      (data) => { if (n === latest.current) set({ path, data, error: '', at: new Date() }); },
      (e) => { if (n === latest.current) set((s) => ({ path, data: s.path === path ? s.data : null, error: e.message, at: s.path === path ? s.at : null })); },
    ).finally(() => { if (n === latest.current) setBusy(false); });
  }, [path, version, attempt, fresh]);
  useEffect(() => {
    if (!state.error) return;
    const t = setTimeout(() => setAttempt((n) => n + 1), 4000);
    return () => clearTimeout(t);
  }, [state]);
  const current = state.path === path;
  const refresh = useCallback(() => setFresh((n) => n + 1), []);
  return { data: current ? state.data : null, error: current ? state.error : '', at: current ? state.at : null, refresh, busy };
}

const digits = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = (p: number) => `₹${digits.format(Math.abs(p) / 100)}`;
/** For large type: no “.00” on a whole amount. */
export const figure = (p: number) => money(p).replace(/\.00$/, '');
/** Tally stores debits as negative. */
export const balance = (p: number | null) => (p === null ? 'Not readable' : p === 0 ? '₹0.00' : `${money(p)} ${p < 0 ? 'Dr' : 'Cr'}`);
export const showDate = (d: string) => new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T00:00:00`)
  .toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
export const toInput = (d: string) => (d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : '');
export const fromInput = (s: string) => s.replaceAll('-', '');
export const inputDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const toPaise = (s: string) => {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s.trim().replace(/,/g, ''));
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : 0;
};
