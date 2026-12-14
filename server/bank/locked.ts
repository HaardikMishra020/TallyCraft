// A statement file locked with a password. The password is typed in the browser and used only there to open the file:
// it is never sent to the server or the AI, never kept in the tab's saved work, never logged, and never put in a message.
// Kept apart from pdf-read.ts and file.ts so the page can recognise it without loading pdf.js or the spreadsheet reader.

export class FileLocked extends Error {
  /** true when a password was given and did not open the file. */
  readonly wrong: boolean;
  constructor(wrong: boolean) {
    super(wrong ? 'That password did not open the file. Check it and try again.' : 'This file is protected by a password.');
    this.name = 'FileLocked';
    this.wrong = wrong;
  }
}

/** Also across bundles: the page checks the name, not the class, as a lazily loaded module may bring its own copy. */
export const isLocked = (e: unknown): e is FileLocked => (e as Error | null)?.name === 'FileLocked';
