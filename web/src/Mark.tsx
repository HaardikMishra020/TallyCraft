import type { Note } from './api.ts';

/** Only doubts are marked. A value taken from the user's own words needs no label. */
export const Mark = ({ note }: { note?: Note }) =>
  (note && note.from !== 'words' ? <> <em className={`mark ${note.from}`}>{note.from === 'missing' ? 'Needs you' : 'Guessed'}</em></> : null);
