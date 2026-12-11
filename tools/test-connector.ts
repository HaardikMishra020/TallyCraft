// Runs every test again with Tally reached through the connector, as on the server: npm run test:connector
import { spawnSync } from 'node:child_process';
const r = spawnSync(process.execPath, ['--test', 'test/*.test.ts'], { stdio: 'inherit', env: { ...process.env, TALLY_CRAFT_VIA_CONNECTOR: '1' } });
process.exit(r.status ?? 1);
