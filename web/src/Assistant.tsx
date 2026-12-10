import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, figure, money, showDate, toPaise, useData, type AiSetup, type DraftView, type Edition, type Field, type Ledger, type OpenCompany, type Task, type Voucher } from './api.ts';
import { Entry, WORDS } from './Entry.tsx';
import { Key, useKeys } from './keys.tsx';
import { Rosette } from './Rosette.tsx';
import { finished, gaps, sameForm, toCard, today, type Card, type Work } from './work.ts';

type Props = {
  company: OpenCompany; edition: Edition; offline: boolean; ai: AiSetup; visible: boolean;
  ledgers: Ledger[] | null; ledgerError: string; work: Work; update: (f: (w: Work) => Work) => void; onPosted: () => void;
};

const EXAMPLES = ['Received 5,000 from Sharma in cash', 'Paid 12.5k to Verma by NEFT for bill 117', 'Rent ke liye 8 hazaar cash diya'];
const TOO_MANY = 'Only the first 10 tasks were prepared. Delete those from your text, then send the rest.';
const STATES: Record<DraftView['state'], [tone: string, label: string]> = {
  review: ['ready', 'Ready to approve'], posting: ['ready', 'Posting…'], posted: ['good', 'Posted'], refused: ['bad', 'Refused'],
  exception: ['bad', 'Not in the books'], unknown: ['bad', 'Not confirmed'], mismatch: ['bad', 'Saved differently'],
};

export function Assistant({ company, edition, offline, ai, visible, ledgers, ledgerError, work, update, onPosted }: Props) {
  const { words, cards, declined } = work;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [removed, setRemoved] = useState<{ card: Card; at: number } | null>(null);
  const stop = useRef<AbortController | null>(null);
  const ask = useRef<HTMLTextAreaElement>(null);
  const provider = ai.providers.find((p) => p.id === ai.provider && p.saved);

  const set = (change: Partial<Work>) => update((w) => ({ ...w, ...change }));
  const change = (key: string, f: (c: Card) => Card) => update((w) => ({ ...w, cards: w.cards.map((c) => (c.key === key ? f(c) : c)) }));
  const at = cards.findIndex((c) => c.key === work.open);
  const card = cards[at];
  const waiting = cards.filter((c) => !finished(c));
  const posted = cards.filter((c) => c.draft?.state === 'posted');

  const partyOf = (c: Card) => c.draft?.message.party ?? ledgers?.find((l) => l.guid === c.form.partyGuid)?.name;
  const paiseOf = (c: Card) => c.draft?.message.paise ?? toPaise(c.form.amount);
  const describe = (c: Card) => {
    const [party, paise] = [partyOf(c), paiseOf(c)];
    return `${c.type}${party ? ` ${c.type === 'Receipt' ? 'from' : 'to'} ${party}` : ''}${paise ? `${party ? ',' : ' of'} ${figure(paise)}` : ''}`;
  };
  const stateOf = (c: Card): [tone: string, label: string] => {
    if (c.draft) return STATES[c.draft.state];
    const n = gaps(c.form, edition, c.notes).length;
    return n ? ['warn', `Needs ${n} detail${n > 1 ? 's' : ''}`] : ['ready', 'Ready to check'];
  };
  /** The next entry that still needs the user, going round to the start. */
  const after = (key: string) => {
    const i = cards.findIndex((c) => c.key === key);
    return [...cards.slice(i + 1), ...cards.slice(0, i)].find((c) => !finished(c));
  };
  const go = (key: string | null) => { setRemoved(null); set({ open: key }); };

  // Nothing else on the page wants the keyboard, so typing can start at once.
  const idle = visible && !card && !busy && !!provider && company.writable;
  useEffect(() => { if (idle) ask.current?.focus(); }, [idle]);
  useEffect(() => {
    if (!removed) return;
    const t = setTimeout(() => setRemoved(null), 12_000);
    return () => clearTimeout(t);
  }, [removed]);

  useEffect(() => () => stop.current?.abort(), []); // a change of company cancels it and keeps the words
  const partly = useRef(''); // words of which only the first tasks were prepared

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (busy || offline) return;
    if (!words.trim()) { ask.current?.focus(); return; }
    if (words === partly.current) { setError(TOO_MANY); return; }
    const control = new AbortController();
    stop.current = control;
    setBusy(true); setError(''); setSaid('Reading your words'); setRemoved(null);
    try {
      const r = await api<{ tasks: Task[]; more: boolean }>('assistant', { companyGuid: company.guid, words, provider: provider?.id }, control.signal);
      const added = r.tasks.flatMap((t) => (t.type ? [toCard(t)] : []));
      const no = r.tasks.flatMap((t) => (t.type ? [] : [{ key: crypto.randomUUID(), quote: t.quote, reason: t.reason }]));
      const unclear = added.filter((c) => gaps(c.form, edition, c.notes).length).length;
      update((w) => ({ ...w, words: r.more || w.words !== words ? w.words : '', cards: [...w.cards, ...added], declined: [...w.declined, ...no], open: added[0]?.key ?? w.open }));
      setSaid(`${added.length} ${added.length === 1 ? 'entry' : 'entries'} prepared.${unclear ? ` ${unclear} need details.` : ''}${no.length ? ` ${no.length} not prepared.` : ''}`);
      if (r.more) { partly.current = words; setError(TOO_MANY); }
    } catch (x) {
      setSaid('');
      if (!control.signal.aborted) setError((x as Error).message);
      setTimeout(() => ask.current?.focus());
    } finally { setBusy(false); }
  }

  const remove = (c: Card) => {
    const next = after(c.key);
    update((w) => ({ ...w, cards: w.cards.filter((x) => x.key !== c.key), open: w.open === c.key ? next?.key ?? null : w.open }));
    setRemoved({ card: c, at: cards.indexOf(c) });
  };
  const restore = () => {
    if (!removed) return;
    update((w) => ({ ...w, cards: w.cards.toSpliced(removed.at, 0, removed.card), open: removed.card.key }));
    setRemoved(null);
  };

  const [before, beyond] = [cards[at - 1], card && after(card.key)];
  useKeys({ PageUp: card && before && (() => go(before.key)), PageDown: card && beyond && (() => go(beyond.key)) }, visible && !busy);

  if (!company.writable) return <div className="empty"><h2>{company.name} is view only</h2><p>This app can only post to companies listed in config.json.</p></div>;

  const roomy = !cards.length && !busy;
  return (
    <div className="write">
      {!provider ? (
        <section className="note Receipt setup">
          <Rosette />
          <h2>Add your AI key to start writing entries</h2>
          <p>Write what was received or paid in your own words, and the entry is filled in for you to check. You can also make any voucher yourself from the list on the left.</p>
          <div><a className="button primary" href="#settings">Open Settings <Key>F12</Key></a></div>
        </section>
      ) : (
        <form className={roomy ? 'ask note Receipt roomy' : 'ask'} onSubmit={send}>
          {roomy && <Rosette />}
          <label htmlFor="ask" className={roomy ? '' : 'sr'}>What was received or paid?</label>
          <div className="box">
            <textarea id="ask" ref={ask} rows={roomy ? 3 : 1} maxLength={2000} value={words} readOnly={busy} aria-describedby="ask-hint"
              placeholder={roomy ? 'One or several, in English or Hindi' : 'What else was received or paid?'}
              onChange={(e) => { set({ words: e.target.value }); setError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
            {busy ? <button type="button" onClick={() => stop.current?.abort()}>Cancel</button>
              : <button className="deep" disabled={offline}>Prepare <Key>Enter</Key></button>}
          </div>
          {roomy && !words && <div className="chips" role="group" aria-label="Examples">{EXAMPLES.map((x) => <button type="button" key={x} onClick={() => { set({ words: x }); ask.current?.focus(); }}>{x}</button>)}</div>}
          <p className={roomy ? 'hint' : 'sr'} id="ask-hint">Only your words and today’s date go to {provider.name}, not your ledgers, bills or balances.</p>
        </form>
      )}
      <p className="sr" role="status">{said}</p>
      {error && <p className="alert bad" role="alert">{error}</p>}
      {busy && <div className="note wait Receipt"><Rosette /><p>Reading your words…</p></div>}
      {removed && <p className="alert plain" role="status"><span>Removed: {describe(removed.card)}.</span> <button onClick={restore}>Undo</button></p>}
      {!busy && !card && declined.map((d) => (
        <p className="alert plain" key={d.key}><span><b>Not prepared{d.quote && <>: “{d.quote}”</>}</b> {d.reason}</span>
          <button onClick={() => update((w) => ({ ...w, declined: w.declined.filter((x) => x.key !== d.key) }))}>Dismiss</button></p>
      ))}

      {!busy && card && <>
        {(cards.length > 1 || declined.length > 0) && (
          <div className="steps">
            <b>{at + 1} of {cards.length}</b>
            <span>{beyond ? `Next: ${describe(beyond)}` : 'This is the last one'}</span>
            <span className="end">{posted.length ? `${posted.length} posted` : 'Nothing is posted yet'}</span>
            {declined.length > 0 && <button onClick={() => go(null)}>{declined.length} not prepared</button>}
            {before && <button onClick={() => go(before.key)}>Previous <Key>PgUp</Key></button>}
            <button onClick={() => go(null)}>See all</button>
          </div>
        )}
        <Entry key={card.key} type={card.type} company={company} edition={edition} offline={offline} visible={visible} ledgers={ledgers} ledgerError={ledgerError}
          form={card.form} setForm={(f) => change(card.key, (c) => ({ ...c, form: { ...c.form, ...f } }))}
          draft={card.draft} setDraft={(draft) => change(card.key, (c) => ({ ...c, draft }))} checked={(draft, sent) => change(card.key, (c) => (c.draft || !sameForm(c.form, sent) ? c : { ...c, draft }))} onPosted={onPosted} back={() => go(null)}
          next={beyond ? { label: `Next: ${WORDS[beyond.type].noun}${partyOf(beyond) ? ` ${beyond.type === 'Receipt' ? 'from' : 'to'} ${partyOf(beyond)}` : ''}`, go: () => go(beyond.key) } : { label: 'Finish', go: () => go(null) }}
          task={{
            quote: card.quote, notes: card.notes, remarks: card.remarks, auto: card.auto, stopAuto: () => change(card.key, (c) => ({ ...c, auto: false })),
            settle: (field: Field) => change(card.key, (c) => {
              const { [field]: note, ...notes } = c.notes;
              if (!note) return c;
              return { ...c, notes: note.choices ? { ...notes, [field]: { from: 'words', text: '', choices: note.choices } } : notes };
            }),
            skip: beyond ? () => go(beyond.key) : null, remove: () => remove(card),
          }} />
      </>}

      {!busy && !card && cards.length > 0 && (
        <section className="queue" aria-labelledby="queue">
          <div className="row">
            <h2 id="queue">{waiting.length ? `${waiting.length} waiting for you` : 'All done'}{posted.length > 0 && `, ${posted.length} posted`}</h2>
            {cards.length > waiting.length && <button onClick={() => set({ cards: waiting })}>Clear finished</button>}
            {waiting.length > 0 && <button className="primary" onClick={() => go(waiting[0].key)}>Continue</button>}
          </div>
          <ul>{cards.map((c) => {
            const [tone, label] = stateOf(c);
            return (
              <li key={c.key}>
                <button className="open-row" onClick={() => go(c.key)}>
                  <span className={`tag ${c.type}`}>{c.type}</span>
                  <span className="who"><b>{partyOf(c) ?? 'Party not chosen'}</b>{c.quote && <small>“{c.quote}”</small>}</span>
                  <b className="num">{paiseOf(c) ? money(paiseOf(c)) : 'No amount'}</b>
                </button>
                <span className={`pill ${tone}`}>{label}{c.draft?.state === 'posted' && c.draft.voucher?.number && ` as ${c.draft.voucher.number}`}</span>
                {!finished(c) && c.draft?.state !== 'unknown' && c.draft?.state !== 'posting' ? <button className="quiet" aria-label={`Remove ${describe(c)}`} onClick={() => remove(c)}>Remove</button> : <span />}
              </li>
            );
          })}</ul>
        </section>
      )}
      {roomy && <Latest company={company} />}
    </div>
  );
}

/** A quick look at what is already in the books. */
function Latest({ company }: { company: OpenCompany }) {
  const year = Number(today().slice(0, 4)) - (today().slice(4) < '0401' ? 1 : 0);
  const { data } = useData<Voucher[]>(`companies/${company.guid}/vouchers?from=${year}0401&to=${year + 1}0331`, `${company.masters}|${company.vouchers}`);
  if (!data?.length) return null;
  return (
    <section className="latest" aria-labelledby="latest">
      <div className="row"><h2 id="latest">Latest in Tally</h2><a href="#vouchers">All vouchers</a></div>
      <table><tbody>{data.slice(0, 4).map((v) => (
        <tr key={v.guid}><td className="nowrap">{showDate(v.date)}</td><td><span className={`tag ${v.type}`}>{v.type}</span></td><td>{v.party || v.lines?.[0]?.ledger}</td><td className="num">{v.total === null ? 'Not readable' : money(v.total)}</td></tr>
      ))}</tbody></table>
    </section>
  );
}
