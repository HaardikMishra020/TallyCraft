// A stamp of the catalogue, so the site and the connector can tell they agree on what may be sent to Tally.
// The desktop connector has no catalog.ts file to read: its build writes the stamp in (connector-app/build.mjs).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

declare const TC_CATALOG_VERSION: string | undefined;

export const CATALOG_VERSION: string = typeof TC_CATALOG_VERSION === 'string' ? TC_CATALOG_VERSION
  : catalogStamp(fs.readFileSync(path.join(import.meta.dirname, 'catalog.ts')));

export function catalogStamp(source: Buffer | string) {
  return createHash('sha256').update(source).digest('hex').slice(0, 16);
}
