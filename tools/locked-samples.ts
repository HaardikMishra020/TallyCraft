// The locked statement PDFs that tools/bank-samples.ts writes, and their made-up passwords (test/pdf-password.test.ts reads this too).
import type { Lock } from './pdf-lock.ts';

/** The locked samples: AES-256 (current PDF software), RC4 128-bit (older, still common), and an owner password only (opens without asking). */
export const LOCKED: [name: string, from: string, lock: Lock][] = [
  ['hdfc-locked.pdf', 'hdfc.pdf', { scheme: 'aes-256', user: 'demo1234', owner: 'demo-owner-hdfc', seed: 'hdfc-locked' }],
  ['sbi-locked.pdf', 'sbi.pdf', { scheme: 'rc4-128', user: 'DEMO0111', owner: 'demo-owner-sbi', seed: 'sbi-locked' }],
  ['kotak-owner-only.pdf', 'kotak.pdf', { scheme: 'aes-256', user: '', owner: 'demo-owner-kotak', seed: 'kotak-owner-only' }],
];
