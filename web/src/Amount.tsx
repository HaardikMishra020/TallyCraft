import { useLayoutEffect, useRef } from 'react';
import { grouped } from './words.ts';

/** Adds Indian commas while it is being typed, and keeps the cursor beside the same digit. */
export function Amount({ id, label, value, onChange, invalid, describedBy, placeholder = '0' }: {
  id?: string; label?: string; value: string; onChange: (v: string) => void; invalid?: boolean; describedBy?: string; placeholder?: string;
}) {
  const box = useRef<HTMLInputElement>(null);
  const after = useRef<number | null>(null); // characters to the right of the cursor, not counting commas
  const shown = grouped(value);
  useLayoutEffect(() => {
    if (after.current === null) return;
    let at = shown.length;
    for (let left = after.current; left > 0 && at > 0; at--) if (shown[at - 1] !== ',') left--;
    after.current = null;
    box.current!.setSelectionRange(at, at);
  });
  return (
    <input id={id} ref={box} aria-label={label} className="num" inputMode="decimal" autoComplete="off" placeholder={placeholder} value={shown} aria-invalid={invalid} aria-describedby={describedBy}
      onChange={(e) => {
        after.current = e.target.value.slice(e.target.selectionStart ?? e.target.value.length).replace(/,/g, '').length;
        onChange(e.target.value.replace(/,/g, ''));
      }} />
  );
}
