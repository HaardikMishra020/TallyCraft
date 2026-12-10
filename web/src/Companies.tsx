import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { showDate, type OpenCompany } from './api.ts';
import { useKeys } from './keys.tsx';

/**
 * The companies open in Tally. Tally has no request to open or create one, so those two happen in Tally itself,
 * and this page notices the new company and moves to it.
 */
export function Companies({ companies, ready, guid, choose, arrived, back }: {
  companies: OpenCompany[]; ready: boolean; guid: string; choose: (guid: string) => void; arrived: (guid: string) => void; back: () => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const known = useRef<string[] | null>(null);
  const [fresh, setFresh] = useState('');
  useEffect(() => {
    if (!ready) return;
    const added = known.current && companies.find((c) => !known.current!.includes(c.guid));
    known.current = companies.map((c) => c.guid); // one that is closed and opened again counts as new
    if (added) { setFresh(added.guid); arrived(added.guid); }
  }, [companies, ready]);
  const any = companies.length > 0;
  useEffect(() => { (list.current?.querySelector<HTMLElement>('[aria-current]') ?? list.current?.querySelector('button'))?.focus(); }, [any, fresh]);
  const move = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...list.current!.querySelectorAll('button')];
    const to = all[all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (to) { e.preventDefault(); to.focus(); }
  };
  useKeys({ Escape: back });
  const opened = companies.find((c) => c.guid === fresh);
  return (
    <>
      <div role="status">{opened && <p className="alert good"><span>{opened.name} is now open, and you are working in it.{!opened.writable && ' It is view only here.'}</span><button onClick={() => choose(opened.guid)}>Continue</button></p>}</div>
      <div className="types companies">
        <section aria-labelledby="companies-open">
          <h2 id="companies-open">Open in Tally</h2>
          {any ? (
            <ul ref={list} onKeyDown={move}>{companies.map((c) => (
              <li key={c.guid}><button aria-current={c.guid === guid || undefined} onClick={() => choose(c.guid)}>
                <b>{c.name}</b><span>Books from {showDate(c.booksFrom)}</span>
                <span className="marks">{!c.writable && <i className="pill">View only</i>}{c.guid === guid && <i className="pill now">In use</i>}</span>
              </button></li>
            ))}</ul>
          ) : <p className="none">{ready ? 'No company is open in Tally.' : 'Waiting for Tally.'}</p>}
          {companies.some((c) => !c.writable) && <p className="hint">View only: you can read everything, but entries can only be made in companies listed in config.json.</p>}
        </section>
        <div>
          <section aria-labelledby="companies-other">
            <h2 id="companies-other">Open another company</h2>
            <ol><li>Go to Tally and press <b>Alt K</b></li><li>Choose <b>Select</b>, then the company</li></ol>
          </section>
          <section aria-labelledby="companies-new">
            <h2 id="companies-new">Create a company</h2>
            <ol><li>Go to Tally and press <b>Alt K</b></li><li>Choose <b>Create</b>, and fill in the name, state and dates</li><li>Press <b>Ctrl A</b> in Tally to save it</li></ol>
          </section>
          <p className="hint">Tally lets other apps work only with companies that are already open, so these two are done in Tally. Keep this page open: it moves to the new company by itself.</p>
        </div>
      </div>
    </>
  );
}
