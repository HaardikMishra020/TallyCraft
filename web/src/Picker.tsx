import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import type { MasterType } from '../../server/masters.ts';
import { balance, type Ledger, type Note } from './api.ts';
import { Key } from './keys.tsx';
import { Mark } from './Mark.tsx';

export type Option = { guid: string; name: string; detail: string; aside?: string };
/** Lets any field open the form for a missing ledger or group, and take the new one when it is done. */
export const Create = createContext<{
  start: (type: MasterType, name: string, field: string) => void; made: { type: MasterType; name: string; field: string } | null; taken: () => void;
}>({ start: () => {}, made: null, taken: () => {} });

type Props = {
  field: string; label: string; options: Option[]; value: string; onChange: (guid: string) => void; error?: string; note?: Note; hint?: string;
  /** In a row of several: the label is only read out, and the space below appears only for a problem. */
  inRow?: boolean;
  /** The problem shown here is about another box in the row. */
  elsewhere?: boolean;
  /** What can be created from here when it is missing. */
  creates?: MasterType; what?: string;
};

export function Picker({ field, label, options, value, onChange, error, note, hint, inRow, elsewhere, creates, what = 'ledger' }: Props) {
  const id = useId();
  const create = useContext(Create);
  const chosen = options.find((l) => l.guid === value);
  const [query, setQuery] = useState<string | null>(null); // null while closed
  const [active, setActive] = useState(0);
  const box = useRef<HTMLInputElement>(null);
  const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  // Names with a word that starts like the typed text come first, since Enter takes the first one.
  const starts = (l: Option) => words.every((w) => ` ${l.name.toLowerCase()}`.includes(` ${w}`));
  const found = options.filter((l) => words.every((w) => l.name.toLowerCase().includes(w)));
  const matches = (words.length ? [...found.filter(starts), ...found.filter((l) => !starts(l))] : found).slice(0, 50);
  const current = () => Math.max(0, options.slice(0, 50).findIndex((l) => l.guid === value));
  const open = query !== null;
  const show = () => { if (!open) { setQuery(''); setActive(current()); } };
  const pick = (l: Option | undefined) => { if (l) { onChange(l.guid); setQuery(null); } };
  const make = () => { if (creates) create.start(creates, query?.trim() ?? '', field); };

  // The one just created for this field.
  const fresh = creates && create.made?.type === creates && create.made.field === field ? options.find((o) => o.name === create.made!.name)?.guid : undefined;
  useEffect(() => {
    if (!fresh || !box.current?.offsetParent) return;
    onChange(fresh);
    create.taken();
    box.current.focus();
  }, [fresh]);

  return (
    <div className="field" data-field={field}>
      <label htmlFor={id} className={inRow ? 'sr' : ''}>{label}<Mark note={note} /></label>
      <div className="picker">
        <input
          id={id} ref={box} role="combobox" aria-autocomplete="list" autoComplete="off" placeholder={chosen?.name ?? 'Type to search'}
          aria-expanded={open} aria-controls={`${id}-list`} aria-invalid={!!error && !elsewhere} aria-describedby={`${id}-hint`}
          aria-activedescendant={open && matches[active] ? `${id}-${active}` : undefined}
          value={query ?? chosen?.name ?? ''}
          onChange={(e) => { setQuery(e.target.value); setActive(e.target.value.trim() ? 0 : current()); }}
          onClick={show} onFocus={(e) => e.target.select()} onBlur={() => {
            if (!document.hasFocus()) return; // only another window
            if (query?.trim() && value) onChange(''); // typed but not chosen: never fall back to the old one unnoticed
            setQuery(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (!open) show(); else setActive((a) => Math.max(0, Math.min(matches.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))));
            } else if (e.key === 'Enter' && open) {
              e.preventDefault();
              if (matches[active]) pick(matches[active]); else e.stopPropagation(); // nothing fits yet: stay here
            }
            else if (e.altKey && e.key.toLowerCase() === 'c' && creates) { e.preventDefault(); make(); }
            else if (e.ctrlKey && e.key.toLowerCase() === 'a' && query?.trim()) { e.preventDefault(); e.currentTarget.select(); } // choose first, then accept
            else if (e.key === 'Tab' && query) pick(matches[active]);
            else if (e.key === 'Escape' && open) { e.preventDefault(); setQuery(null); }
          }}
        />
        {open && (
          <div className="drop" ref={(el) => { el?.scrollIntoView({ block: 'nearest' }); }}>
            <ul id={`${id}-list`} role="listbox" aria-label={label}>
              {matches.map((l, i) => (
                <li key={l.guid} id={`${id}-${i}`} role="option" aria-selected={i === active} className={i === active ? 'active' : ''}
                  ref={i === active ? (el) => { el?.scrollIntoView({ block: 'nearest' }); } : undefined}
                  onMouseDown={(e) => { e.preventDefault(); pick(l); }}>
                  <span>{l.name}<small>{l.detail}</small></span>{l.aside && <span className="num">{l.aside}</span>}
                </li>
              ))}
              {!matches.length && <li className="none">No {what} matches</li>}
            </ul>
            {creates && <button type="button" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); make(); }}><span>New {creates.toLowerCase()}{query?.trim() && ` “${query.trim()}”`}</span> <Key>Alt C</Key></button>}
          </div>
        )}
      </div>
      {note?.choices && (
        <div className="chips">{note.choices.map((c) => {
          const l = options.find((x) => x.guid === c.guid);
          return <button type="button" key={c.guid} aria-pressed={c.guid === value} onClick={() => onChange(c.guid)}>{c.name}{l && <small>{l.detail}</small>}</button>;
        })}</div>
      )}
      <p id={`${id}-hint`} className={error ? 'hint bad' : inRow ? 'hint slim' : 'hint'}>{error || [note?.text, hint].filter(Boolean).join('. ').replace('..', '.')}</p>
    </div>
  );
}

export function LedgerPicker({ ledgers, ...rest }: Omit<Props, 'options' | 'creates' | 'hint'> & { ledgers: Ledger[] }) {
  const l = ledgers.find((x) => x.guid === rest.value);
  return <Picker {...rest} creates="Ledger" options={ledgers.map((x) => ({ guid: x.guid, name: x.name, detail: x.group, aside: balance(x.balance) }))}
    hint={l && !rest.inRow ? `${l.group}, balance ${balance(l.balance)}` : ''} />;
}
