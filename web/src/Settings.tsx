import { useState, type FormEvent } from 'react';
import { useKeys } from './keys.tsx';
import { api, signOut, type AiSetup, type Edition } from './api.ts';

const EDITIONS: [Edition, string, string][] = [
  ['education', 'Education mode', 'Entries can be dated the 1st, 2nd or 31st only.'],
  ['full', 'Full version', 'Entries can be dated any day. Choose this only if your Tally is licensed.'],
];

type Link = { paired: boolean; online: boolean } | null;

export function Settings({ edition, assistant, connector, disabled, onSaved }: { edition: Edition; assistant: AiSetup; connector: Link; disabled: boolean; onSaved: () => Promise<void> }) {
  const [busy, setBusy] = useState<Edition | null>(null);
  useKeys({ Escape: () => { location.hash = 'write'; } });
  const [error, setError] = useState('');
  async function choose(e: Edition) {
    setBusy(e); setError('');
    try { await api('settings', { edition: e }); await onSaved(); } catch (x) { setError((x as Error).message); } finally { setBusy(null); }
  }
  return (<>
    <section className="settings" role="radiogroup" aria-labelledby="edition">
      <h2 id="edition">Your Tally version</h2>
      {EDITIONS.map(([value, name, about]) => (
        <label key={value} className="choice">
          <input type="radio" name="edition" checked={(busy ?? edition) === value} disabled={disabled || !!busy} onChange={() => void choose(value)} />
          <span>{name}<small>{about}</small></span>
        </label>
      ))}
      <p className="hint">This must match Tally itself. Changing it here does not change your Tally licence.</p>
      {error && <p className="alert bad" role="alert">{error}</p>}
    </section>
    <Ai ai={assistant} disabled={disabled} onSaved={onSaved} />
    {connector && <Computer link={connector} disabled={disabled} onSaved={onSaved} />}
    {assistant.keysOnServer && <Password />}
    {assistant.keysOnServer && (
      <section className="settings">
        <h2>Signed in</h2>
        <p>This app is on a server, so it asks for a password. Signing out here does not sign out other devices; changing the password or restarting the app does.</p>
        <div className="row"><button type="button" onClick={() => void signOut()}>Sign out</button></div>
      </section>
    )}
  </>);
}

function Ai({ ai, disabled, onSaved }: { ai: AiSetup; disabled: boolean; onSaved: () => Promise<void> }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [replacing, setReplacing] = useState(false);
  const chosen = ai.providers.find((p) => p.id === ai.provider);
  async function send(path: string, body: unknown) {
    setBusy(true); setError('');
    try { await api(path, body); setKey(''); setReplacing(false); await onSaved(); } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="settings" onSubmit={(e: FormEvent) => { e.preventDefault(); if (chosen) void send('assistant/key', { provider: chosen.id, key }); }}>
      <h2 id="ai">AI assistant</h2>
      <p>Use your own key from one of these providers. When you press Prepare, the words you typed and today’s date go to the one you choose. Your ledgers, bills and balances do not.</p>
      <div className="choices" role="radiogroup" aria-labelledby="ai">
        {ai.providers.map((p) => (
          <label key={p.id} className="choice">
            <input type="radio" name="provider" checked={p.id === ai.provider} disabled={disabled || busy} onChange={() => { setReplacing(false); void send('settings', { provider: p.id }); }} />
            <span>{p.name}<small>{p.about}{p.saved && '. Key saved'}</small></span>
          </label>
        ))}
      </div>
      {chosen?.saved && !replacing && (<>
        <div className="row"><span>Your {chosen.name} key is saved.</span>
          <button type="button" disabled={disabled || busy} onClick={() => { setError(''); setReplacing(true); }}>Replace key</button>
          {!chosen.fromSetting && <button type="button" disabled={disabled || busy} onClick={() => void send('assistant/key', { provider: chosen.id, key: null })}>Remove key</button>}
        </div>
        {chosen.fromSetting && <p className="hint">This key is set in the server&rsquo;s settings (<code>{chosen.fromSetting}</code>). A key saved here replaces it.
          To remove it completely, remove that setting on the server.</p>}
      </>)}
      {chosen && (!chosen.saved || replacing) && (
        <div className="field">
          <label htmlFor="ai-key">{replacing ? `New ${chosen.name} API key` : `${chosen.name} API key`}</label>
          <div className="inline">
            <input id="ai-key" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} aria-describedby="ai-key-hint" autoFocus={replacing} />
            <button className="primary" disabled={disabled || busy || !key.trim()}>{busy ? 'Checking…' : replacing ? 'Save new key' : 'Save key'}</button>
            {replacing && <button type="button" disabled={busy} onClick={() => { setReplacing(false); setKey(''); setError(''); }}>Cancel</button>}
          </div>
          <p className="hint" id="ai-key-hint">Create one at <a href={`https://${chosen.keyPage}`} target="_blank" rel="noreferrer">{chosen.keyPage}</a>. Its use counts on your {chosen.name} account. {ai.keysOnServer ? 'It is kept on the server, readable only by this app.' : 'Windows encrypts the key on this computer.'}</p>
        </div>
      )}
      {error && <p className="alert bad" role="alert">{error}</p>}
    </form>
  );
}

/** Server mode: the computer where Tally runs connects through Tally Craft Connector. */
function Computer({ link, disabled, onSaved }: { link: NonNullable<Link>; disabled: boolean; onSaved: () => Promise<void> }) {
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function pair() {
    if (link.paired && !confirm('Pair again? The computer that is paired now stops working until it is paired with the new code.')) return;
    setBusy(true); setError('');
    try { setCode((await api<{ key: string }>('connector/pair', {})).key); setCopied(false); await onSaved(); } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  }
  return (
    <section className="settings">
      <h2>Your computer</h2>
      <p>Tally runs on your computer. This site reaches it through Tally Craft Connector, which runs there and connects out to this site. Nothing on your computer is opened to the internet.</p>
      <p className={link.online ? 'alert good' : 'alert warn'} role="status">
        {link.online ? 'Your computer is connected.' : link.paired ? 'Your computer is not connected. Open Tally there, and start Tally Craft Connector.' : 'No computer is paired yet.'}
      </p>
      {code ? (
        <div className="field">
          <label htmlFor="pair-code">Pairing key. It is shown only now.</label>
          <div className="row">
            <input id="pair-code" readOnly value={code} onFocus={(e) => e.target.select()} spellCheck={false} />
            <button type="button" onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true), () => {})}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <p className="hint">Open Tally Craft Connector on your computer, press <b>Paste pairing key</b>, then <b>Pair</b>. Paste it only there, never in a chat.
            It holds this site&rsquo;s address, so there is nothing else to type. (From the project folder instead: <code>npm run connector -- pair</code>.)</p>
        </div>
      ) : (
        <div className="row"><button type="button" disabled={disabled || busy} onClick={() => void pair()}>{link.paired ? 'Pair again' : 'Pair a computer'}</button></div>
      )}
      {error && <p className="alert bad" role="alert">{error}</p>}
    </section>
  );
}

function Password() {
  const [form, setForm] = useState({ current: '', password: '', again: '' });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ good: boolean; text: string } | null>(null);
  const field = (k: keyof typeof form, label: string, auto: string) => (
    <div className="field">
      <label htmlFor={`pw-${k}`}>{label}</label>
      <input id={`pw-${k}`} type="password" autoComplete={auto} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
    </div>
  );
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setNote(null);
    try {
      await api('password', form);
      setForm({ current: '', password: '', again: '' });
      setNote({ good: true, text: 'Password changed. Other devices have to sign in again.' });
    } catch (x) { setNote({ good: false, text: (x as Error).message }); } finally { setBusy(false); }
  }
  return (
    <form className="settings" onSubmit={save}>
      <h2>Password</h2>
      {field('current', 'Current password', 'current-password')}
      {field('password', 'New password, at least 12 characters', 'new-password')}
      {field('again', 'The same again', 'new-password')}
      <div className="row"><button className="primary" disabled={busy || !form.current || !form.password}>{busy ? 'Changing…' : 'Change password'}</button></div>
      {note && <p className={note.good ? 'alert good' : 'alert bad'} role={note.good ? 'status' : 'alert'}>{note.text}</p>}
    </form>
  );
}
