import { useEffect, useRef } from 'react';

/** The same keys as in TallyPrime (help.tallysolutions.com/keyboard-shortcuts-tally-prime). Everything here also has a button. */
export const KEY_LIST: [string, string][] = [
  ['F4', 'New contra'], ['F5', 'New payment'], ['F6', 'New receipt'], ['F7', 'New journal'], ['F8', 'New sale'], ['F9', 'New purchase'],
  ['Alt F5', 'New debit note'], ['Alt F6', 'New credit note'], ['Alt F7', 'New stock journal'], ['Alt F8', 'New delivery note, if switched on in Tally'], ['Alt F9', 'New receipt note, if switched on'],
  ['Ctrl F5', 'New rejections out, if switched on'], ['Ctrl F6', 'New rejections in, if switched on'], ['Ctrl F8', 'New sales order, if switched on'], ['Ctrl F9', 'New purchase order, if switched on'],
  ['F10', 'All voucher types'], ['Alt C', 'New ledger, also from inside a ledger field'],
  ['F2', 'Change the date, or the period in a list'], ['F3', 'Switch, open or create a company'],
  ['Enter', 'Next field, or open the selected row'], ['Ctrl A', 'Accept: review the form, then approve it'], ['Esc', 'Go back'],
  ['Enter Enter', 'Edit the selected voucher'], ['Alt 2', 'Duplicate a voucher'], ['Alt X', 'Cancel a voucher'], ['Ctrl Enter', 'Edit the ledger on screen'],
  ['PgDn', 'Next prepared entry'], ['PgUp', 'Previous prepared entry'], ['Alt D', 'Delete a voucher, or remove a prepared entry'],
  ['Ctrl F', 'Filter a list'], ['↑ ↓', 'Move through a list'], ['Alt G', 'Go to any page or company'], ['F12', 'Settings'], ['F1', 'This list'],
];

export const Key = ({ children }: { children: string }) => <kbd aria-hidden="true">{children}</kbd>;

const combo = (e: KeyboardEvent) => `${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.key.length === 1 ? e.key.toUpperCase() : e.key}`;

/** Runs while `on`. A held-down key counts once, so it can never accept two screens in a row. */
export function useKeys(keys: Record<string, (() => void) | false | null | undefined>, on = true) {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (!on) return;
    const press = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey) return;
      const k = combo(e);
      const run = latest.current[k];
      if (!run) return;
      const box = e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && e.target.type === 'search') ? e.target : null;
      if (k === 'Ctrl+A' && box?.value) return; // selecting what was typed there, not accepting the entry below it
      const covered = !!document.querySelector('dialog[open]');
      if (covered && k === 'Escape') return; // the browser closes the dialog itself
      e.preventDefault();
      if (!e.repeat && !covered) run();
    };
    addEventListener('keydown', press);
    return () => removeEventListener('keydown', press);
  }, [on]);
}
