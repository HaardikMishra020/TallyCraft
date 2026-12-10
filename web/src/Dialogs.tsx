import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Key, KEY_LIST } from './keys.tsx';

function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!el.current!.open) el.current!.showModal(); el.current!.querySelector('input')?.focus(); }, []);
  return (
    <dialog ref={el} aria-label={title} onClose={close} onClick={(e) => { if (e.target === el.current) el.current.close(); }}>
      <div className="row"><h2>{title}</h2><button onClick={() => el.current!.close()}>Close <Key>Esc</Key></button></div>
      {children}
    </dialog>
  );
}

export const Keys = ({ close }: { close: () => void }) => (
  <Dialog title="Keys" close={close}>
    <p>The same keys as in Tally. Everything here also has a button.</p>
    <dl className="keys">{KEY_LIST.map(([k, what]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{what}</dd></div>)}</dl>
  </Dialog>
);

export type Place = { name: string; kind: string; key?: string; go: () => void };

/** Tally's Go To: type a few letters, press Enter. */
export function GoTo({ places, close }: { places: Place[]; close: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const found = places.filter((p) => query.toLowerCase().split(/\s+/).every((w) => `${p.name} ${p.kind}`.toLowerCase().includes(w)));
  const pick = (p: Place | undefined) => { if (p) { close(); p.go(); } };
  return (
    <Dialog title="Go to" close={close}>
      <input role="combobox" aria-label="Page or company" aria-autocomplete="list" aria-expanded aria-controls="goto" aria-activedescendant={found[active] ? `goto-${active}` : undefined}
        autoComplete="off" placeholder="Type a page or company" value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, Math.min(found.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1)))); }
          if (e.key === 'Enter') { e.preventDefault(); pick(found[active]); }
        }} />
      <ul id="goto" role="listbox" aria-label="Places">
        {found.map((p, i) => (
          <li key={p.kind + p.name} id={`goto-${i}`} role="option" aria-selected={i === active} className={i === active ? 'active' : ''} onMouseMove={() => setActive(i)} onClick={() => pick(p)}>
            <span>{p.name} <small>{p.kind}</small></span>{p.key && <Key>{p.key}</Key>}
          </li>
        ))}
        {!found.length && <li className="none">Nothing matches</li>}
      </ul>
    </Dialog>
  );
}
