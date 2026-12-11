// Bundles the connector's core (connector.ts, the catalogue check, the Tally sender) and the window's main process into dist/.
// Nothing else from the project goes in. The catalogue stamp is written in, so the site can tell whether this app is up to date.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url);
const stamp = createHash('sha256').update(fs.readFileSync(new URL('server/tally/catalog.ts', root))).digest('hex').slice(0, 16);
fs.rmSync(new URL('dist', import.meta.url), { recursive: true, force: true });
await build({
  entryPoints: [fileURLToPath(new URL('src/main.ts', import.meta.url))],
  outfile: fileURLToPath(new URL('dist/main.mjs', import.meta.url)),
  bundle: true, platform: 'node', format: 'esm', target: 'node22',
  external: ['electron'],
  define: { TC_CATALOG_VERSION: JSON.stringify(stamp) },
  legalComments: 'none',
});
fs.copyFileSync(new URL('src/preload.cjs', import.meta.url), new URL('dist/preload.cjs', import.meta.url));
fs.copyFileSync(new URL('node_modules/@fontsource-variable/anek-latin/files/anek-latin-latin-wght-normal.woff2', root), new URL('ui/anek-latin.woff2', import.meta.url));
console.log(`Built. Catalogue stamp ${stamp}.`);
