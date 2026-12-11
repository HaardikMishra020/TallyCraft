import { useState, type FormEvent } from 'react';
import { useKeys } from './keys.tsx';
import { api, signOut, type AiSetup, type Edition } from './api.ts';

const EDITIONS: [Edition, string, string][] = [
  ['education', 'Education mode', 'Entries can be dated the 1st, 2nd or 31st only.'],
  ['full', 'Full version', 'Entries can be dated any day. Choose this only if your Tally is licensed.'],
];

export function Settings({ edition, assistant, disabled, onSaved }: { edition: Edition; assistant: AiSetup; disabled: boolean; onSaved: () => Promise<void> }) {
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
    {assistant.keysOnServer && (
      <section className="settings">
        <h2>Signed in</h2>
        <p>This app is on a server, so it asks for a password. Signing out here does not sign out other devices; restarting the app does.</p>
        <div className="row"><button type="button" onClick={() => void signOut()}>Sign out</button></div>
      </section>
    )}
  </>);
}

function Ai({ ai, disabled, onSaved }: { ai: AiSetup; disabled: boolean; onSaved: () => Promise<void> }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosen = ai.providers.find((p) => p.id === ai.provider);
  async function send(path: string, body: unknown) {
    setBusy(true); setError('');
    try { await api(path, body); setKey(''); await onSaved(); } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="settings" onSubmit={(e: FormEvent) => { e.preventDefault(); if (chosen) void send('assistant/key', { provider: chosen.id, key }); }}>
      <h2 id="ai">AI assistant</h2>
      <p>Use your own key from one of these providers. When you press Prepare, the words you typed and today’s date go to the one you choose. Your ledgers, bills and balances do not.</p>
      <div className="choices" role="radiogroup" aria-labelledby="ai">
        {ai.providers.map((p) => (
          <label key={p.id} className="choice">
            <input type="radio" name="provider" checked={p.id === ai.provider} disabled={disabled || busy} onChange={() => void send('settings', { provider: p.id })} />
            <span>{p.name}<small>{p.about}{p.saved && '. Key saved'}</small></span>
          </label>
        ))}
      </div>
      {chosen && ai.keysOnServer && (
        <p className="hint">{chosen.saved ? `Your ${chosen.name} key is set on the server.` : `No ${chosen.name} key is set yet.`} On the server it is set there, never
          through this page: the hidden setting <code>TALLY_CRAFT_{chosen.id.toUpperCase()}_KEY</code>, or the file <code>data/server-key-{chosen.id}</code> readable only by the app.</p>
      )}
      {chosen?.saved && !ai.keysOnServer && (
        <div className="row"><span>Your {chosen.name} key is saved.</span>
          <button type="button" disabled={disabled || busy} onClick={() => void send('assistant/key', { provider: chosen.id, key: null })}>Remove key</button></div>
      )}
      {chosen && !chosen.saved && !ai.keysOnServer && (
        <div className="field">
          <label htmlFor="ai-key">{chosen.name} API key</label>
          <div className="inline">
            <input id="ai-key" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} aria-describedby="ai-key-hint" />
            <button className="primary" disabled={disabled || busy || !key.trim()}>{busy ? 'Checking…' : 'Save key'}</button>
          </div>
          <p className="hint" id="ai-key-hint">Create one at <a href={`https://${chosen.keyPage}`} target="_blank" rel="noreferrer">{chosen.keyPage}</a>. Its use counts on your {chosen.name} account. Windows encrypts the key on this computer.</p>
        </div>
      )}
      {error && <p className="alert bad" role="alert">{error}</p>}
    </form>
  );
}
