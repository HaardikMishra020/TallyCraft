// Bank statement import: the file is read here in the browser, the app suggests a voucher for each line, the person checks them all,
// and each approved line is posted through the same prepare and approve steps as a typed entry, one at a time. Lines Tally confirmed are
// then reported to the server, which learns from them; lines the app is sure of come ticked next time.
import { tooBroad } from '../../server/bank/payee.ts';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Answer } from '../../server/bank/ask.ts';
import { bankName, detectBank, enough, findLayout, fingerprintOf, type Layout } from '../../server/bank/layouts.ts';
import { COLUMN_NAMES, findHeader, findPeriod, guessColumns, NO_COLUMNS, type Columns, type Read } from '../../server/bank/lines.ts';
import { entryBody, ruleText, type BankType, type Rule, type Suggested } from '../../server/bank/suggest.ts';
import { api, money, showDate, usable, type AiSetup, type DraftView, type Issue, type Ledger, type OpenCompany } from './api.ts';
import { isLocked } from '../../server/bank/locked.ts';
import { usePages } from './Pages.tsx';
import { SlowWait } from './Slow.tsx';

/** "a, b and c". */
const listed = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
import { LedgerPicker } from './Picker.tsx';
import { Reconcile, ReconcileHistory } from './Reconcile.tsx';

type Result = Omit<Read, 'lines'> & { lines: Suggested[]; contraGuid: string | null };
type Done = 'checking' | 'posting' | 'posted' | 'failed';
/** A line as the person has it now. */
type Row = Suggested & {
  pick: boolean; done: Done | null; message: string; draft: DraftView | null; issues: Issue[]; changed: boolean;
  /** What the app suggested first, so that a correction can be learned. */
  first: { guid: string; how: string; sureEnough: boolean };
};
const rowOf = (l: Suggested): Row => ({ ...l, pick: l.tick && l.state === 'ready', done: null, message: '', draft: null, issues: [], changed: false,
  first: { guid: l.counterGuid, how: l.how, sureEnough: l.sureEnough } });
type Report = { draftId: string; narration: string; suggestedGuid: string; how: string; sureEnough: boolean };
type Filter = 'all' | 'ready' | 'needs' | 'entered' | 'date' | 'done';
const FILTERS: [Filter, string][] = [['all', 'All'], ['ready', 'Ready'], ['needs', 'Needs you'], ['entered', 'Already in Tally'], ['date', 'Date not allowed'], ['done', 'Posted or failed']];

const remembered = (key: string) => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };
const keep = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private window */ } };

/** What the Playground is given once a statement reads cleanly: to run a workflow of its own on, read-only (Playground.tsx). */
export type StatementForRun = { bank: Ledger; statement: { rows: string[][]; columns: Columns; first: number }; lines: Read['lines']; placeOf: (row: number) => string; back: () => void };

/**
 * The Bank import page, or with `reconcile` the Reconcile page: the same choice of bank ledger, file, password and columns, then straight to
 * reconciling with Tally instead of the lines to post. With `run` as well (the Playground), what `run` shows instead of reconciling.
 */
export function BankImport({ company, ledgers, offline, ai, visible, onPosted, reconcile = false, run }: {
  company: OpenCompany; ledgers: Ledger[] | null; offline: boolean; ai: AiSetup; visible: boolean; onPosted: () => void; reconcile?: boolean;
  run?: (s: StatementForRun) => ReactNode;
}) {
  /** The pages stay in the page at once, so the Reconcile page's and the Playground's ids differ. */
  const idp = run ? 'pg-' : reconcile ? 'recon-' : '';
  const banks = (ledgers ?? []).filter((l) => l.kind === 'bank');
  const [bankGuid, setBankGuid] = useState<string>(() => remembered(`bank-ledger:${company.guid}`) ?? '');
  const bank = banks.find((l) => l.guid === bankGuid);
  const [file, setFile] = useState<{ name: string; rows: string[][]; header: number; places: string[] | null } | null>(null);
  /** Where a row is: "Row 44", or in a PDF "Page 2, line 14". */
  const placeOf = (row: number) => file?.places?.[row - 1] ?? `Row ${row}`;
  const [columns, setColumns] = useState<Columns>(NO_COLUMNS);
  const [result, setResult] = useState<Result | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  /** Reconciling this statement with Tally instead of entering its lines (Reconcile.tsx). */
  const [reconciling, setReconciling] = useState(false);
  const [busy, setBusy] = useState('');
  /** The local model is being asked: it can take minutes. */
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<Row[] | null>(null);
  const [rules, setRules] = useState<Rule[]>([]);
  /** A rule being written for a line; `warn` when it would also catch lines set to other ledgers, and whether it may be saved anyway. */
  const [ruleFor, setRuleFor] = useState<{ row: number; contains: string; warn?: string; anyway?: boolean } | null>(null);
  const [aiNote, setAiNote] = useState('');
  const [learnNote, setLearnNote] = useState('');
  /** What happened to the last statement, once it was put away. */
  const [doneNote, setDoneNote] = useState('');
  /** Layouts the person confirmed, then the ones the app starts with; and the banks it knows. */
  const [layouts, setLayouts] = useState<{ mine: Layout[]; shared: (Layout & { people: number })[]; builtIn: Layout[]; banks: { code: string; name: string }[] }>({ mine: [], shared: [], builtIn: [], banks: [] });
  const loadLayouts = () => api<typeof layouts>('bank/layouts').then(setLayouts, () => {});
  useEffect(() => { void loadLayouts(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** The layout this file's heading row matched, if any. */
  const [known, setKnown] = useState<(Layout & { people?: number }) | null>(null);
  const [bankPick, setBankPick] = useState<string | null>(null);
  const [proposedBy, setProposedBy] = useState<'ai' | null>(null);
  const [showColumns, setShowColumns] = useState(true);
  const [columnsNote, setColumnsNote] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  /**
   * A file locked with a password, waiting for it. The file and the password stay in this page's memory only: never sent, never put in the
   * tab's saved work, and forgotten once the file opens, on Cancel, on choosing another file, and on leaving the page.
   */
  const [locked, setLocked] = useState<{ name: string; bytes: Uint8Array; wrong: boolean } | null>(null);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const passwordBox = useRef<HTMLInputElement>(null);
  const forgetLocked = () => { setLocked(null); setPassword(''); setShowPassword(false); };
  useEffect(() => { if (!visible) forgetLocked(); }, [visible]);
  useEffect(() => { if (locked && !busy) passwordBox.current?.focus(); }, [locked, busy]); // after "Opening…", when the box can be typed in again

  useEffect(() => { if (bankGuid) keep(`bank-ledger:${company.guid}`, bankGuid); }, [bankGuid, company.guid]);
  useEffect(() => { api<Rule[]>(`bank/rules?company=${encodeURIComponent(company.guid)}`).then(setRules, () => {}); }, [company.guid]);
  /** Whether anything was learned in this company yet, to offer the head start from Tally's past vouchers. */
  const [learnedSome, setLearnedSome] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ counts: { posted: number; history: number } }>(`bank/knowledge?company=${encodeURIComponent(company.guid)}`)
      .then((k) => setLearnedSome(k.counts.posted + k.counts.history > 0), () => {});
  }, [company.guid]);
  async function headStart() {
    if (!bank) return;
    setBusy(`Learning from the last year of ${bank.name} in Tally…`); setError('');
    try {
      const r = await api<{ vouchers: number; learned: number }>('bank/history', { companyGuid: company.guid, bankGuid: bank.guid });
      setLearnedSome(true);
      setLearnNote(r.learned ? `Learned from ${r.learned} of ${r.vouchers} past entries of ${bank.name}. See What it learned.` : `No past entries of ${bank.name} had words to learn from.`);
      if (result && file) { const fresh = await readAgain(); setResult(fresh); setRows((all) => all.map((x) => { const n = fresh.lines.find((l) => l.row === x.row); return x.done || x.changed || !n ? x : rowOf(n); })); }
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); setAsking(false); }
  }

  async function choose(f: File) {
    forgetLocked();
    await open(f.name, new Uint8Array(await f.arrayBuffer()));
  }
  /** Reads a chosen file; a locked one waits for its password, which is used for this one try and then forgotten. */
  async function open(name: string, bytes: Uint8Array, pw?: string) {
    setError(''); setResult(null); setRows([]); setFile(null); setDoneNote('');
    setBusy(pw ? 'Opening the file…' : 'Reading the file…');
    try {
      const { statementRows } = await import('../../server/bank/file.ts'); // the file readers load only when needed
      let read;
      try { read = await statementRows(bytes, pw); } catch (e) {
        if (!isLocked(e)) throw e;
        setLocked({ name, bytes, wrong: e.wrong }); setPassword('');
        return;
      }
      forgetLocked();
      const { rows: all, places } = read;
      const f = { name };
      // A heading row the person confirmed before (or one the app starts with) gives the columns; otherwise they are guessed.
      const match = findLayout(all, [...layouts.mine, ...layouts.shared, ...layouts.builtIn]);
      const header = match?.at ?? findHeader(all);
      const at = header >= 0 ? header : 0;
      setFile({ name: f.name, rows: all, header: at, places });
      setKnown(match?.layout ?? null); setBankPick(null); setProposedBy(null); setColumnsNote('');
      setColumns(match?.layout.columns ?? guessColumns(all[at] ?? []));
      setShowColumns(!match || !layouts.mine.includes(match.layout));
      if (header < 0) setError('The column headings were not found. Choose the heading row and the columns below.');
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); setAsking(false); }
  }

  /** The statement's lines as the server reads them, for the bank import and for reconciling. */
  const statement = () => ({
    rows: file!.rows.slice(file!.header + 1), columns, first: file!.header + 2, places: file!.places?.slice(file!.header + 1) ?? null,
    // Only the period the title rows give, never the rows themselves: they hold the account's details.
    period: findPeriod(file!.rows.slice(0, file!.header)),
  });
  /** With the heading, a clean read confirms the layout; reading the same file again later sends none. */
  const readAgain = (confirm = false) => api<Result>('bank/read', {
    companyGuid: company.guid, bankGuid, ...statement(),
    ...(confirm ? { header: file!.rows[file!.header] ?? [], bank: bankCode, proposedBy } : {}),
  });
  async function readStatement() {
    if (!file || !bank) return;
    setError(''); setLearnNote(''); setBusy('Reading the lines and checking Tally…');
    try {
      const r = await readAgain(true);
      void loadLayouts();
      setResult(r);
      setRows(r.lines.map(rowOf));
      // On the Reconcile page a statement that reads cleanly goes straight to reconciling; one that does not stays here with its problems.
      setFilter('all'); setReconciling(reconcile && !!r.lines.length && !r.problems.length && r.balance?.brokenAt == null);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); setAsking(false); }
  }

  const set = (row: number, f: (r: Row) => Row) => setRows((all) => all.map((r) => (r.row === row ? f(r) : r)));
  const choice = (r: Row, counterGuid: string, type = r.type): Row => {
    const fine = !!counterGuid && r.state !== 'date';
    const state = r.state === 'entered' || r.state === 'date' ? r.state : fine ? 'ready' : 'needs';
    return { ...r, type, counterGuid, state, changed: true, pick: r.state === 'entered' ? r.pick : fine, how: 'none', issues: [], message: '', note: state === 'entered' || state === 'date' ? r.note : '' };
  };
  const counterOptions = (r: Row) => (ledgers ?? []).filter((l) => l.group !== 'Primary' && (r.type === 'Contra' ? l.kind !== 'other' && l.guid !== bankGuid : l.kind === 'other'));

  const shown = rows.filter((r) => filter === 'all' || (filter === 'done' ? !!r.done && r.done !== 'checking' : !r.done && r.state === filter));
  const pages = usePages(shown, { reset: `${file?.name}|${result ? result.lines.length : 0}|${filter}`, what: 'statement lines' });
  const count = (f: Filter) => rows.filter((r) => (f === 'all' ? true : f === 'done' ? !!r.done && r.done !== 'checking' : !r.done && r.state === f)).length;
  const picked = rows.filter((r) => r.pick && !r.done && r.state !== 'date' && r.counterGuid);
  const unclear = rows.filter((r) => !r.done && r.state === 'needs' && !r.counterGuid);
  /** Suggested from names or keywords, not yet ticked: the person may tick them all at once after reading them. */
  const untickedReady = rows.filter((r) => !r.done && !r.pick && r.state === 'ready' && r.counterGuid && r.how !== 'ai' && r.how !== 'shared');
  const blocked = result && (result.problems.length > 0 || result.balance?.brokenAt != null);
  const provider = ai.providers.find((p) => p.id === ai.provider && usable(p));
  const working = !!busy || rows.some((r) => r.done === 'checking' || r.done === 'posting');

  // Leaving the page after posting from a statement puts it away, so the page is ready for the next file on return. A statement with lines
  // still ticked, or nothing posted yet, is being worked on and stays.
  useEffect(() => {
    if (visible || !file || !result || working || picked.length || !rows.some((r) => r.done === 'posted')) return;
    const posted = rows.filter((r) => r.done === 'posted').length;
    const left = rows.filter((r) => !r.done && r.state !== 'entered' && r.state !== 'date').length + rows.filter((r) => r.done === 'failed').length;
    setDoneNote(`Done with ${file.name}: ${posted} line${posted === 1 ? '' : 's'} posted.${left ? ` ${left} ${left === 1 ? 'was' : 'were'} not posted: choose the file again to finish ${left === 1 ? 'it' : 'them'}. The posted lines will show as already in Tally.` : ''} Choose the next statement when ready.`);
    setFile(null); setResult(null); setRows([]); setKnown(null); setFilter('all'); setConfirm(null); setRuleFor(null); setReconciling(false);
    setError(''); setAiNote(''); setLearnNote('');
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  async function askAi() {
    if (!bank || !provider) return;
    const ask = unclear.slice(0, 100);
    setBusy(`Asking ${provider.name} about ${ask.length} narration${ask.length === 1 ? '' : 's'}…`); setAsking(!provider.needsKey); setError(''); setAiNote('');
    try {
      const answers = await api<Answer[]>('bank/ask', { companyGuid: company.guid, bankGuid: bank.guid, provider: provider.id, lines: ask.map((r) => ({ narration: r.narration, direction: r.direction })) });
      const placed = answers.filter((a) => a?.counterGuid).length;
      setRows((all) => all.map((r) => {
        const i = ask.findIndex((x) => x.row === r.row);
        const a = answers[i];
        if (i < 0 || !a) return r;
        const next = a.counterGuid ? choice(r, a.counterGuid, a.type ?? r.type) : { ...r, type: a.type ?? r.type };
        return { ...next, how: 'ai', note: a.note, changed: false, pick: false }; // ticked only by the person, after checking
      }));
      setAiNote(`${provider.name} suggested a ledger for ${placed} of ${ask.length}. They are marked “AI: check” and not ticked: check each one, then tick it.`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); setAsking(false); }
  }

  function unlock() {
    if (!locked || !password) return;
    const pw = password;
    setPassword(''); // not kept in the box while it is tried, nor after
    void open(locked.name, locked.bytes, pw);
  }

  async function saveRule(sure = false) {
    if (!ruleFor) return;
    const r = rows.find((x) => x.row === ruleFor.row);
    if (!r?.counterGuid) return;
    setError('');
    const words = ruleText(ruleFor.contains);
    if (tooBroad(words)) {
      setRuleFor({ ...ruleFor, anyway: false, warn: `"${words}" alone would catch every business with ${words.includes(' ') ? 'these words' : 'that word'} in its name. Add the name, such as "${r.ruleWords && !tooBroad(r.ruleWords) ? r.ruleWords : `ACME ${words}`}".` });
      return;
    }
    // Lines of this statement set to another ledger that the rule would catch too.
    const others = [...new Set(rows.filter((x) => x.row !== r.row && x.counterGuid && x.counterGuid !== r.counterGuid && ` ${ruleText(x.narration)} `.includes(` ${words} `))
      .map((x) => (ledgers ?? []).find((l) => l.guid === x.counterGuid)?.name ?? ''))].filter(Boolean);
    if (!sure && others.length) {
      setRuleFor({ ...ruleFor, anyway: true, warn: `"${words}" is also in lines of this statement set to ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}. Add more of the name, or save it anyway.` });
      return;
    }
    try {
      const saved = await api<Rule[]>('bank/rules', { companyGuid: company.guid, contains: ruleFor.contains, ledgerGuid: r.counterGuid, sure });
      setRules(saved);
      const rule = saved.find((x) => x.ledgerGuid === r.counterGuid && ruleText(ruleFor.contains) === x.contains);
      // The other lines it fits, that nobody has chosen yet, take it now.
      if (rule) setRows((all) => all.map((x) => (!x.done && !x.counterGuid && ` ${ruleText(x.narration)} `.includes(` ${rule.contains} `)
        ? { ...choice(x, rule.ledgerGuid, r.type), how: 'rule', note: `Your rule: "${rule.contains}".`, changed: false } : x)));
      setRuleFor(null);
    } catch (e) {
      // Shown by the rule, where the words can be changed: too broad, or also in past lines that went elsewhere (that one may be saved anyway).
      setRuleFor({ ...ruleFor, warn: (e as Error).message, anyway: (e as { reply?: { wide?: boolean } }).reply?.wide === true });
    }
  }
  async function deleteRule(contains: string) {
    try { setRules(await api<Rule[]>('bank/rules', { companyGuid: company.guid, contains, ledgerGuid: null })); } catch (e) { setError((e as Error).message); }
  }

  const bodyOf = (r: Row) => entryBody(r, { companyGuid: company.guid, bankGuid, contraGuid: result?.contraGuid ?? '' });

  /** Every chosen line is checked first. Nothing is posted until all of them pass and the person approves the batch. */
  async function check() {
    const batch = picked.slice(0, 100);
    if (!batch.length) return;
    if (batch.some((r) => r.type === 'Contra') && !result?.contraGuid) { setError('This company has no contra voucher type that can be used here.'); return; }
    setError('');
    const ready: Row[] = [];
    let failed = 0;
    for (const r of batch) {
      set(r.row, (x) => ({ ...x, done: 'checking' }));
      try {
        const { issues, draft } = await api<{ issues: Issue[]; draft: DraftView | null }>('entries/prepare', bodyOf(r));
        const errors = issues.filter((i) => i.level === 'error');
        if (!draft || errors.length) { failed++; set(r.row, (x) => ({ ...x, done: null, issues, message: errors.map((i) => i.message).join(' ') || 'This line could not be checked.' })); }
        else { ready.push({ ...r, draft, issues }); set(r.row, (x) => ({ ...x, done: null, draft, issues, message: '' })); }
      } catch (e) { failed++; set(r.row, (x) => ({ ...x, done: null, message: (e as Error).message })); }
    }
    if (failed) { setError(`${failed} of ${batch.length} lines have a problem, shown on each line. Fix them or untick them, then try again. Nothing was posted.`); return; }
    setConfirm(ready);
  }

  async function post(batch: Row[]) {
    setConfirm(null); setLearnNote('');
    let posted = 0;
    const done: Report[] = [];
    for (const r of batch) {
      set(r.row, (x) => ({ ...x, done: 'posting' }));
      let d: DraftView;
      try { d = await api<DraftView>(`entries/${r.draft!.id}/approve`, { fingerprint: r.draft!.fingerprint }); } catch (e) {
        set(r.row, (x) => ({ ...x, done: 'failed', message: `${(e as Error).message} Nothing more was posted.` }));
        break;
      }
      if (d.state === 'posted') { posted++; done.push({ draftId: d.id, narration: r.narration, suggestedGuid: r.first.guid, how: r.first.how, sureEnough: r.first.sureEnough }); set(r.row, (x) => ({ ...x, done: 'posted', pick: false, draft: d, message: `Saved in Tally${d.voucher?.number ? ` as no. ${d.voucher.number}` : ''}.` })); continue; }
      // Anything else stops the batch: a refusal, a different result, or no answer (then it is checked on the Activity page, never resent).
      set(r.row, (x) => ({ ...x, done: 'failed', draft: d, message: `${d.note || 'Tally did not confirm this line.'} The lines after it were not posted.` }));
      break;
    }
    setError(posted === batch.length ? '' : `${posted} of ${batch.length} lines were posted. The rest were not sent.`);
    onPosted();
    if (done.length) await learnFrom(done);
  }

  /** Tells the server which posted drafts were which lines, then reads the statement again so the other lines use what was learned. */
  async function learnFrom(done: Report[]) {
    try {
      const { learned } = await api<{ learned: number }>('bank/learn', { companyGuid: company.guid, bankGuid, lines: done });
      if (learned) setLearnedSome(true);
      const fresh = await readAgain();
      const better = fresh.lines.filter((n) => n.how === 'learned' && n.counterGuid && n.state === 'ready').length;
      setRows((all) => all.map((x) => {
        const n = fresh.lines.find((l) => l.row === x.row);
        if (x.done || x.changed || !n) return x;
        const next = rowOf(n);
        return x.pick && n.counterGuid === x.counterGuid && n.state === 'ready' ? { ...next, pick: true } : next;
      }));
      setLearnNote(`Learned from ${learned} posted line${learned === 1 ? '' : 's'}.${better ? ` ${better} line${better === 1 ? '' : 's'} not yet posted now use${better === 1 ? 's' : ''} what you chose before.` : ''}`);
    } catch (e) {
      setLearnNote(`The lines are saved in Tally, but the app could not learn from them: ${(e as Error).message}`);
    }
  }

  /** The heading row is one of the person's own layouts: it read cleanly before. */
  const own = !!known && layouts.mine.some((l) => l.fingerprint === known.fingerprint);
  const detected = file ? detectBank(file.rows.slice(0, file.header), bank?.name ?? '', known, own) : null;
  const bankCode = bankPick ?? detected?.code ?? '';
  const pickRow = (h: number) => {
    const row = file!.rows[h] ?? [];
    const k = [...layouts.mine, ...layouts.shared, ...layouts.builtIn].find((l) => l.fingerprint && l.fingerprint === fingerprintOf(row)) ?? null;
    setFile({ ...file!, header: h }); setKnown(k); setProposedBy(null); setColumnsNote('');
    setColumns(k?.columns ?? guessColumns(row));
  };
  async function askColumns() {
    if (!provider || !file) return;
    setBusy(`Asking ${provider.name} which column is which…`); setAsking(!provider.needsKey); setError(''); setColumnsNote('');
    try {
      const c = await api<Columns>('bank/columns', { provider: provider.id, header: file.rows[file.header] ?? [] });
      setColumns(c); setProposedBy('ai'); setShowColumns(true);
      setColumnsNote(`${provider.name} proposed these from the headings alone.${enough(c) ? '' : ' It could not tell some of them: choose those yourself.'} Check each column against the rows below, then read the statement.`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); setAsking(false); }
  }

  const totals = (list: Row[]) => list.reduce((t, r) => (r.direction === 'in' ? { ...t, in: t.in + r.paise } : { ...t, out: t.out + r.paise }), { in: 0, out: 0 });
  const header = file?.rows[file.header] ?? [];
  const preview = useMemo(() => file?.rows.slice(file.header + 1, file.header + 6) ?? [], [file]);

  return (
    <div className="bank">
      {run
        ? <p className="lede">Choose the bank ledger and a statement to run the workflow on. Tally is only read, and nothing is kept: no reconciliation is recorded.</p>
        : reconcile
        ? <p className="lede">Choose the bank ledger and the statement downloaded from your bank as Excel, CSV or PDF. The app matches it with what is in Tally, shows what is missing on either side and why, and you decide each one. Nothing changes in Tally until you approve it.</p>
        : <p className="lede">Bring in a statement downloaded from your bank as Excel, CSV or PDF. Each line becomes a suggested receipt, payment or contra. Nothing reaches Tally until you approve it.</p>}
      <div className="tools">
        <div className="field"><label htmlFor={`${idp}bank-ledger`}>Bank ledger in {company.name}</label>
          <select id={`${idp}bank-ledger`} value={bankGuid} onChange={(e) => { setBankGuid(e.target.value); setResult(null); setRows([]); }} disabled={working}>
            <option value="">Choose…</option>{banks.map((l) => <option key={l.guid} value={l.guid}>{l.name}</option>)}
          </select></div>
        <div className="field"><label htmlFor={`${idp}bank-file`}>Statement file</label>
          <input id={`${idp}bank-file`} ref={picker} type="file" accept=".xls,.xlsx,.csv,.txt,.pdf" disabled={working} onChange={(e) => { const f = e.target.files?.[0]; if (f) void choose(f); e.target.value = ''; }} /></div>
      </div>
      {ledgers && !banks.length && <p className="alert warn">This company has no ledger under Bank Accounts. Make one first.</p>}
      {!reconcile && learnedSome === false && bank && (
        <p className="alert plain"><span>Nothing learned in {company.name} yet. The app can first learn from the last year of {bank.name} entries in Tally, reading only.</span>
          <button disabled={working || offline} onClick={() => void headStart()}>Learn from past entries</button></p>
      )}
      {!result && learnNote && <p className="alert plain" role="status">{learnNote}</p>}
      {!result && bank && !run && <ReconcileHistory company={company} bank={bank} />}
      {!file && doneNote && <p className="alert good" role="status">{doneNote}</p>}
      {busy && <p className="alert plain" role="status">{busy}</p>}
      {busy && asking && <SlowWait />}
      {error && <p className="alert bad" role="alert">{error}</p>}

      {locked && !file && (
        <form className="columns-step locked-step" onSubmit={(e) => { e.preventDefault(); unlock(); }} aria-labelledby={`${idp}locked-title`}>
          <h2 id={`${idp}locked-title`}>{locked.name} is protected by a password</h2>
          <p>Banks often send statements this way. Type the file&rsquo;s password to open it here, then carry on as usual.</p>
          <div className="field">
            <label htmlFor={`${idp}bank-file-password`}>Password of the file</label>
            <div className="inline">
              <input id={`${idp}bank-file-password`} ref={passwordBox} type={showPassword ? 'text' : 'password'} autoComplete="off" spellCheck={false} autoCapitalize="off"
                value={password} onChange={(e) => setPassword(e.target.value)} disabled={working} aria-invalid={locked.wrong} aria-describedby={`${idp}bank-file-password-hint`} />
              <button type="button" onClick={() => setShowPassword(!showPassword)} aria-pressed={showPassword} disabled={working}>{showPassword ? 'Hide' : 'Show'}</button>
              <button className="primary" disabled={!password || working}>Open</button>
              <button type="button" onClick={() => { forgetLocked(); setError(''); }} disabled={working}>Cancel</button>
            </div>
            <p className="hint" id={`${idp}bank-file-password-hint`}>The password is used only in this browser to open the file. It is not sent to the server or saved.
              It is usually given in the email the statement came with, often made of part of the account holder&rsquo;s name and date of birth.</p>
          </div>
          {locked.wrong && <p className="alert bad" role="alert">That password did not open the file. Check it, including capital letters, and try again.</p>}
        </form>
      )}

      {file && !result && (
        <section className="columns-step">
          <h2>Columns in {file.name}</h2>
          {own
            ? <p>Your layout{known.bank ? ` for ${bankName(known.bank)}` : ''}, read cleanly {known.times === 1 ? 'once' : `${known.times} times`} before. The columns are as you had them.</p>
            : known?.people ? <p>{known.people} people on this site read statements with these headings{known.bank ? ` from ${bankName(known.bank)}` : ''}, with the columns below. Check them against the rows: once a statement reads cleanly, the layout is yours.</p>
            : known ? <p>This looks like a {bankName(known.bank)} download. Check which column holds what: once a statement reads cleanly, the layout is yours and remembered.</p>
            : <p>A layout the app has not seen. Check which column holds what: once a statement reads cleanly, the layout is remembered for next time.</p>}
          <div className="tools">
            <div className="field"><label htmlFor={`${idp}bank-bank`}>Bank</label>
              <select id={`${idp}bank-bank`} value={bankCode} onChange={(e) => setBankPick(e.target.value)}>
                <option value="">Not known</option>{layouts.banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
              </select>
              <small className="hint">{bankPick !== null ? 'Chosen by you.' : detected?.why === 'layout' ? 'From the layout.' : detected?.why === 'title' ? 'Named at the top of the file.' : detected?.why === 'ledger' ? `From the ledger name ${bank?.name}.` : 'Choose it, so the layout is kept with its bank.'}</small></div>
            {!showColumns && <button onClick={() => setShowColumns(true)}>Change the columns</button>}
            {showColumns && !known && (
              <button disabled={!provider || working || offline} onClick={() => void askColumns()} title={provider ? '' : 'Choose an AI provider and save its key in Settings first.'}>Ask {provider?.name ?? 'the AI'} which column is which</button>
            )}
          </div>
          {showColumns && !known && <p className="hint">Only the heading row is sent to the AI, never the statement's lines.</p>}
          {columnsNote && <p className="alert plain" role="status">{columnsNote}</p>}
          {showColumns && <><div className="field"><label htmlFor={`${idp}bank-header`}>Heading row</label>
            <select id={`${idp}bank-header`} value={file.header} onChange={(e) => pickRow(Number(e.target.value))}>
              {file.rows.slice(0, 60).map((r, i) => <option key={i} value={i}>{placeOf(i + 1)}: {r.filter(Boolean).join(' · ').slice(0, 80) || '(empty)'}</option>)}
            </select></div>
          <div className="columns">
            {(Object.keys(COLUMN_NAMES) as (keyof Columns)[]).map((k) => (
              <div className="field" key={k}><label htmlFor={`col-${k}`}>{COLUMN_NAMES[k]}</label>
                <select id={`col-${k}`} value={columns[k]} onChange={(e) => setColumns({ ...columns, [k]: Number(e.target.value) })}>
                  <option value={-1}>None</option>{header.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                </select></div>
            ))}
          </div></>}
          <div className="sheet"><table>
            <thead><tr>{header.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
            <tbody>{preview.map((r, i) => <tr key={i}>{header.map((_, j) => <td key={j}>{r[j]}</td>)}</tr>)}</tbody>
          </table></div>
          <div className="row"><span>{bank ? `Into ${bank.name}` : 'Choose the bank ledger above.'}</span>
            <button className="primary" disabled={!bank || working || offline || !enough(columns)} onClick={() => void readStatement()}>Read the statement</button></div>
        </section>
      )}

      {result && (
        <>
          <div className="summary">
            <p><b>{result.lines.length}</b> lines from {file?.name}{result.lines.length > 0 && <> · {showDate(result.lines[0].date)} to {showDate(result.lines[result.lines.length - 1].date)}</>}
              {result.reversed && ' · newest first in the file, shown oldest first'}</p>
            {result.balance && (result.balance.brokenAt === null
              ? <p className="pill good">Balance checked: {money(result.balance.opening)} to {money(result.balance.closing)}</p>
              : <p className="pill bad">The balance does not add up: {placeOf(result.balance.brokenAt)}</p>)}
            {result.summary && <p className="pill good">Matches the statement's own summary: {listed(result.summary)}</p>}
            <button onClick={() => { setResult(null); setRows([]); setReconciling(false); }} disabled={working || reconciling}>Change the columns</button>
            {!reconciling && bank && <button className={reconcile ? 'primary' : ''} disabled={working || offline || !!blocked || !result.lines.length} onClick={() => setReconciling(true)}
              title={blocked ? 'The statement must read cleanly first.' : run ? 'Run the workflow on this statement, reading Tally only.' : 'Match the statement with what is in Tally, and see what is missing on either side.'}>{run ? 'Run the workflow' : 'Reconcile with Tally'}</button>}
          </div>
          {result.skipped > 0 && (
            <details className="left-out">
              <summary>{result.skipped} {result.skipped === 1 ? 'row was' : 'rows were'} left out as not transactions. See which</summary>
              <div className="scroll"><ul>{(result.leftOut ?? []).map((l) => <li key={l.row}><b>{placeOf(l.row)}</b> <span>{l.why}</span><q>{l.text}</q></li>)}</ul></div>
              {result.skipped > (result.leftOut ?? []).length && <p>And {result.skipped - result.leftOut.length} more.</p>}
            </details>
          )}
          {result.problems.length > 0 && <ul className="alert bad" role="alert">{result.problems.slice(0, 10).map((p) => <li key={p}>{p}</li>)}{result.problems.length > 10 && <li>And {result.problems.length - 10} more.</li>}<li>Nothing can be approved until the file reads cleanly: check the columns, or download the statement again.</li></ul>}
          {result.balance?.brokenAt != null && <p className="alert bad">A line may be missing or misread near {placeOf(result.balance.brokenAt).replace(/^[RP]/, (x) => x.toLowerCase())}: the balance there does not follow from the line before. Check the file. Nothing can be approved until it adds up.</p>}

          {reconciling && bank && run?.({ bank, statement: statement(), lines: result.lines, placeOf, back: () => { setReconciling(false); setResult(null); setRows([]); setFile(null); } })}
          {reconciling && bank && !run && <Reconcile company={company} ledgers={ledgers ?? []} bank={bank} statement={statement()} lines={result.lines} contraGuid={result.contraGuid}
            placeOf={placeOf} offline={offline} onPosted={onPosted} ai={provider ? { id: provider.id, name: provider.name, agent: !!provider.agent } : null}
            backLabel={reconcile ? 'Choose another statement' : undefined} back={reconcile ? () => { setReconciling(false); setResult(null); setRows([]); setFile(null); } : () => { setReconciling(false); void readAgain().then((fresh) => { setResult(fresh); setRows((all) => all.map((x) => { const n = fresh.lines.find((l) => l.row === x.row); return x.done || x.changed || !n ? x : rowOf(n); })); }, () => {}); }} />}
          {!reconciling && !reconcile && <>
          <div className="tools">
            <div className="segments" role="group" aria-label="Show">
              {FILTERS.map(([f, name]) => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{name} <small>{count(f)}</small></button>)}
            </div>
            {untickedReady.length > 0 && !blocked && (
              <button disabled={working} onClick={() => setRows((all) => all.map((r) => (untickedReady.includes(r) ? { ...r, pick: true } : r)))}>
                Tick the {untickedReady.length} suggested line{untickedReady.length === 1 ? '' : 's'}
              </button>
            )}
            {unclear.length > 0 && (
              <button disabled={!provider || working || offline} onClick={() => void askAi()} title={provider ? '' : 'Choose an AI provider and save its key in Settings first.'}>
                Ask {provider?.name ?? 'the AI'} about {Math.min(unclear.length, 100)} unclear line{unclear.length === 1 ? '' : 's'}
              </button>
            )}
          </div>
          {unclear.length > 0 && <p className="hint">The AI is sent only the narrations of the lines that need you, with long numbers hidden. No amounts, dates, balances or ledger names. It only suggests; you choose.</p>}
          {aiNote && <p className="alert plain">{aiNote}</p>}
          {learnNote && <p className="alert plain" role="status">{learnNote}</p>}

          <div className="sheet lines">
            <div className="scroll" ref={pages.box}><table>
              <thead><tr><th><span className="sr">Approve</span></th><th>Date</th><th>Narration</th><th className="num">In</th><th className="num">Out</th><th>Voucher</th><th>Other side</th><th>State</th></tr></thead>
              <tbody>
                {pages.shown.map((r) => {
                  const lock = !!r.done || working;
                  return (
                    <tr key={r.row} className={r.done === 'posted' ? 'posted' : r.message ? 'problem' : ''}>
                      <td><input type="checkbox" aria-label={`Approve ${placeOf(r.row)}`} checked={r.pick && r.done !== 'posted'} disabled={lock || r.state === 'date' || !r.counterGuid || !!blocked}
                        onChange={(e) => set(r.row, (x) => ({ ...x, pick: e.target.checked }))} /></td>
                      <td className="nowrap">{showDate(r.date)}<small>{placeOf(r.row)}</small></td>
                      <td className="narration">{r.narration}{r.reference && !r.narration.includes(r.reference) && <small>Ref {r.reference}</small>}</td>
                      <td className="num">{r.direction === 'in' ? money(r.paise) : ''}</td>
                      <td className="num">{r.direction === 'out' ? money(r.paise) : ''}</td>
                      <td>
                        <select aria-label={`Voucher type, ${placeOf(r.row)}`} value={r.type} disabled={lock} onChange={(e) => set(r.row, (x) => choice(x, '', e.target.value as BankType))}>
                          {r.direction === 'in' ? <option>Receipt</option> : <option>Payment</option>}<option>Contra</option>
                        </select>
                      </td>
                      <td className="counter">
                        {lock ? <span>{(ledgers ?? []).find((l) => l.guid === r.counterGuid)?.name ?? ''}</span>
                          : <LedgerPicker field={`bank-${r.row}`} label={`Other side, ${placeOf(r.row)}`} inRow ledgers={counterOptions(r)} value={r.counterGuid}
                              onChange={(g) => { set(r.row, (x) => choice(x, g)); setRuleFor(null); }} />}
                        {r.changed && r.counterGuid && !r.done && (ruleFor?.row === r.row
                          ? <span className="rule"><label htmlFor={`rule-${r.row}`}>For every narration containing</label><input id={`rule-${r.row}`} value={ruleFor.contains} onChange={(e) => setRuleFor({ row: r.row, contains: e.target.value })}
                                aria-invalid={!!ruleFor.warn} aria-describedby={ruleFor.warn ? `rule-warn-${r.row}` : undefined} />
                              {ruleFor.warn && <span className="rule-warn" id={`rule-warn-${r.row}`} role="alert">{ruleFor.warn}</span>}
                              <button onClick={() => void saveRule(!!ruleFor.anyway)} disabled={ruleFor.contains.trim().length < 3 || (!!ruleFor.warn && !ruleFor.anyway)}>{ruleFor.anyway ? 'Save anyway' : 'Save rule'}</button><button className="quiet" onClick={() => setRuleFor(null)}>Cancel</button></span>
                          : <button className="link" onClick={() => setRuleFor({ row: r.row, contains: r.ruleWords })}>Always use for this narration…</button>)}
                      </td>
                      <td className="state">
                        {r.done === 'posted' ? <span className="pill good">Posted</span> : r.done === 'failed' ? <span className="pill bad">Not posted</span>
                          : r.done ? <span className="pill">{r.done === 'checking' ? 'Checking…' : 'Posting…'}</span>
                          : r.state === 'entered' ? <span className="pill warn">Already in Tally</span> : r.state === 'date' ? <span className="pill bad">Date not allowed</span>
                          : r.counterGuid ? <span className={r.how === 'ai' || r.how === 'shared' ? 'pill warn' : r.changed || r.tick ? 'pill good' : 'pill'} title={r.sure != null && r.how === 'learned' ? `${Math.round(r.sure * 100)}% sure` : undefined}>
                              {r.changed ? 'Chosen' : r.how === 'ai' ? 'AI: check' : r.how === 'shared' ? 'Shared: check' : r.how === 'rule' ? 'Rule' : r.how === 'learned' ? (r.tick ? 'Sure' : 'Learned: check') : 'Suggested'}</span>
                          : <span className="pill warn">Needs you</span>}
                        <small className={r.message ? 'bad' : ''}>{r.message || r.issues.filter((i) => i.level === 'warning').map((i) => i.message).join(' ') || r.note}</small>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
            {!shown.length && <p className="empty">No lines here.</p>}
            {pages.pager}
          </div>

          <div className="approve row">
            <span>{picked.length ? <>{picked.length} line{picked.length === 1 ? '' : 's'} ticked: in {money(totals(picked).in)}, out {money(totals(picked).out)}{picked.length > 100 && '. The first 100 go now.'}</> : 'Tick the lines to post.'}</span>
            <button className="primary" disabled={!picked.length || working || offline || !!blocked} onClick={() => void check()}>Check and approve {Math.min(picked.length, 100) || ''}</button>
          </div>

          {rules.length > 0 && (
            <details className="rules"><summary>Your rules for {company.name} ({rules.length})</summary>
              <ul>{rules.map((r) => <li key={r.contains}><span>Narration contains <b>{r.contains}</b> → {r.ledgerName}{tooBroad(r.contains) && <> <span className="pill bad" title="Words like these are in many businesses' names, so the rule is not used. Delete it, and make one with the name.">Too broad: not used</span></>}</span><button className="quiet" onClick={() => void deleteRule(r.contains)}>Delete</button></li>)}</ul>
            </details>
          )}
          </>}
        </>
      )}

      {confirm && <Confirm rows={confirm} company={company.name} bank={bank?.name ?? ''} totals={totals(confirm)} ledgers={ledgers ?? []} placeOf={placeOf} close={() => setConfirm(null)} approve={() => void post(confirm)} />}
    </div>
  );
}

function Confirm({ rows, company, bank, totals, ledgers, placeOf, close, approve }: {
  rows: Row[]; company: string; bank: string; totals: { in: number; out: number }; ledgers: Ledger[]; placeOf: (row: number) => string; close: () => void; approve: () => void;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!el.current!.open) el.current!.showModal(); }, []);
  const warnings = rows.flatMap((r) => r.issues.filter((i) => i.level === 'warning').map((i) => `${placeOf(r.row)}: ${i.message}`));
  const entered = rows.filter((r) => r.state === 'entered').length;
  const by = (t: BankType) => rows.filter((r) => r.type === t).length;
  return (
    <dialog ref={el} aria-label="Approve these lines" onClose={close}>
      <h2>Post {rows.length} line{rows.length === 1 ? '' : 's'} to Tally?</h2>
      <dl className="facts">
        <div><dt>Company</dt><dd>{company}</dd></div>
        <div><dt>Bank ledger</dt><dd>{bank}</dd></div>
        <div><dt>Vouchers</dt><dd>{[['Receipt', by('Receipt')], ['Payment', by('Payment')], ['Contra', by('Contra')]].filter(([, n]) => n).map(([t, n]) => `${n} ${t}${n === 1 ? '' : 's'}`).join(', ')}</dd></div>
        <div><dt>Money in</dt><dd className="num">{money(totals.in)}</dd></div>
        <div><dt>Money out</dt><dd className="num">{money(totals.out)}</dd></div>
      </dl>
      <div className="sheet"><table>
        <thead><tr><th>Date</th><th>Voucher</th><th>Other side</th><th className="num">Amount</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.row}><td className="nowrap">{showDate(r.date)}</td><td>{r.type}</td><td>{ledgers.find((l) => l.guid === r.counterGuid)?.name}</td><td className="num">{money(r.paise)}</td></tr>)}</tbody>
      </table></div>
      {entered > 0 && <p className="alert warn">{entered} of these looked already entered in Tally. Approve only if they really are new.</p>}
      {warnings.length > 0 && <ul className="alert warn">{warnings.slice(0, 8).map((w) => <li key={w}>{w}</li>)}{warnings.length > 8 && <li>And {warnings.length - 8} more.</li>}</ul>}
      <p>They are sent one at a time. If Tally refuses one or does not answer, the rest are not sent.</p>
      <div className="row"><button onClick={() => el.current!.close()}>Back</button><button className="primary" autoFocus onClick={approve}>Approve and post {rows.length}</button></div>
    </dialog>
  );
}
