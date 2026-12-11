// Tally Craft Connector, the desktop app: a small window and a tray icon around the same connector as `npm run connector`.
// It pairs with a pasted key, keeps the site connected to Tally on this computer, and shows how that stands.
// The pairing code is stored encrypted with this Windows login (safeStorage). Nothing about entries is kept or shown.
import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, Notification, safeStorage, shell, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Activity, checkTally, Connector, type LinkState, StopConnector } from '../../connector/connector.ts';
import { readKey, siteOk } from '../../connector/pairing-key.ts';
import { CATALOG_VERSION } from '../../server/tally/version.ts';

type Saved = { site: string; code: string /* encrypted, base64 */; tallyPort: number };
type View = {
  paired: boolean; site: string; state: LinkState | 'off'; detail: string; tally: 'unknown' | 'answering' | 'not answering';
  activity: (Activity & { times: number })[]; startWithWindows: boolean; version: string; stamp: string; tallyPort: number;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const file = () => path.join(app.getPath('userData'), 'connector.json');
const prefsFile = () => path.join(app.getPath('userData'), 'settings.json'); // the Tally port, kept even when not paired
const portArg = Number(process.argv.find((a) => a.startsWith('--tally-port='))?.split('=')[1]) || 0; // for trying it with a pretend Tally

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let connector: Connector | null = null;
let quitting = false;
let toldAboutTray = false;
const view: View = {
  paired: false, site: '', state: 'off', detail: '', tally: 'unknown', activity: [], startWithWindows: false,
  version: app.getVersion(), stamp: CATALOG_VERSION, tallyPort: 9000,
};

function readPort(): number | null {
  try { const p = (JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) as { tallyPort?: unknown }).tallyPort; return portOk(p) ? p : null; } catch { return null; }
}
function savePort(port: number) {
  fs.mkdirSync(path.dirname(prefsFile()), { recursive: true });
  fs.writeFileSync(prefsFile(), JSON.stringify({ tallyPort: port }, null, 2));
}
const portOk = (p: unknown): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1 && p <= 65535;

/** "tally-craft.example.com" or "https://…/" → "https://tally-craft.example.com", or null when it is not a usable site address. */
function normalSite(input: string) {
  let s = input.trim().replace(/\/+$/, '');
  if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
  try { s = new URL(s).origin; } catch { return null; }
  return siteOk(s) ? s : null;
}

async function load(): Promise<(Saved & { codePlain: string }) | null> {
  try {
    const s = JSON.parse(fs.readFileSync(file(), 'utf8')) as Saved;
    const d = await safeStorage.decryptStringAsync(Buffer.from(s.code, 'base64'));
    if (d.shouldReEncrypt) await save(s.site, d.result, s.tallyPort); // Windows moved to a newer key
    return { ...s, codePlain: d.result };
  } catch { return null; }
}

async function save(site: string, code: string, tallyPort: number) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Windows could not protect the pairing key on this computer, so it was not saved.');
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const s: Saved = { site, code: (await safeStorage.encryptStringAsync(code)).toString('base64'), tallyPort };
  fs.writeFileSync(file(), JSON.stringify(s, null, 2), { mode: 0o600 });
}

function push() {
  win?.webContents.send('view', view);
  const tip: Record<View['state'], string> = {
    off: 'Not paired', connecting: 'Connecting…', connected: 'Connected', unreachable: 'Cannot reach the site', refused: 'Needs attention', stopped: 'Stopped',
  };
  tray?.setToolTip(`Tally Craft Connector: ${tip[view.state]}`);
  tray?.setImage(icon(view.state === 'connected' ? (view.tally === 'not answering' ? 'warn' : 'good') : view.state === 'off' || view.state === 'stopped' ? 'idle' : view.state === 'connecting' ? 'idle' : 'bad'));
}

function icon(kind: 'good' | 'warn' | 'bad' | 'idle') {
  return nativeImage.createFromPath(path.join(here, '..', 'assets', `tray-${kind}.png`));
}

function start(site: string, code: string, tallyPort: number) {
  connector = new Connector({
    site, code, tallyPort,
    onState: (state, detail) => {
      const was = view.state;
      view.state = state; view.detail = detail ?? '';
      push();
      if (state === 'refused' && Notification.isSupported()) new Notification({ title: 'Tally Craft Connector stopped', body: view.detail }).show();
      if (was === 'connected' && state === 'unreachable' && Notification.isSupported() && !win?.isVisible()) {
        new Notification({ title: 'Tally Craft Connector', body: 'Lost the connection to the site. Trying again by itself.' }).show();
      }
    },
    onActivity: (a) => {
      // The site checks the company list every few seconds: the same request again only updates the line above.
      const last = view.activity[0];
      if (last && last.what === a.what && last.result === a.result) { last.at = a.at; last.times++; }
      else view.activity = [{ ...a, times: 1 }, ...view.activity].slice(0, 12);
      view.tally = a.result === 'ok' || a.result === 'refused' ? (a.result === 'ok' ? 'answering' : view.tally) : 'not answering';
      push();
    },
  });
  view.paired = true; view.site = site; view.tallyPort = tallyPort; view.state = 'connecting'; view.detail = '';
  push();
  connector.run().catch(() => { /* shown through onState('refused') */ });
}

async function stop() {
  const c = connector;
  connector = null;
  await c?.stop();
}

function createWindow(show: boolean) {
  win = new BrowserWindow({
    width: 500, height: 780, minWidth: 420, minHeight: 560, show, title: 'Tally Craft Connector', backgroundColor: '#f5f3fb',
    icon: path.join(here, '..', 'assets', 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  // The window shows only this app's own page; links open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win?.hide();
    if (!toldAboutTray && view.paired && Notification.isSupported()) {
      toldAboutTray = true;
      new Notification({ title: 'Still running', body: 'Tally Craft Connector keeps working in the background. Find it next to the clock.' }).show();
    }
  });
  void win.loadFile(path.join(here, '..', 'ui', 'index.html'));
  win.webContents.on('did-finish-load', push);
  if (!app.isPackaged) win.webContents.on('console-message', (e) => console.log('[window]', e.message));
}

function showWindow() {
  if (!win) createWindow(true);
  win!.show(); win!.focus();
}

async function quit() {
  quitting = true;
  await stop();
  app.quit();
}

if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', showWindow);
app.on('window-all-closed', () => { /* keeps running in the tray */ });
app.on('before-quit', () => { quitting = true; });

void app.whenReady().then(async () => {
  app.setAppUserModelId('online.vitragsearch.tallycraft.connector');
  view.startWithWindows = app.getLoginItemSettings().openAtLogin;
  tray = new Tray(icon('idle'));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Tally Craft Connector', click: showWindow },
    { type: 'separator' },
    { label: 'Quit (the site goes offline)', click: () => void quit() },
  ]));
  tray.on('click', showWindow);

  const saved = await load();
  view.tallyPort = portArg || readPort() || saved?.tallyPort || 9000;
  createWindow(!(saved && process.argv.includes('--hidden')));
  if (saved) start(saved.site, saved.codePlain, view.tallyPort);
  push();

  ipcMain.handle('view', () => view);
  // Only a pairing key is passed back from the clipboard, never anything else that happens to be there.
  ipcMain.handle('paste', async () => { const t = String(await clipboard.readText() ?? '').trim(); return /^TCK1-[\w-]+$/.test(t) ? t : ''; });

  ipcMain.handle('pair', async (_e, key: unknown) => {
    const parsed = typeof key === 'string' ? readKey(key) : null;
    if (!parsed) return { error: 'That is not a whole pairing key. Copy it again from the site’s Settings, under Your computer.' };
    const tallyPort = view.tallyPort;
    const trial = new Connector({ site: parsed.site, code: parsed.code, tallyPort });
    try { await trial.hello(); } catch (e) {
      const message = (e as Error).message;
      return { error: e instanceof StopConnector ? message : `Could not reach ${new URL(parsed.site).host}. Check your internet, then try again.` };
    }
    try { await save(parsed.site, parsed.code, tallyPort); } catch (e) { return { error: (e as Error).message }; }
    await stop();
    view.activity = []; view.tally = 'unknown';
    start(parsed.site, parsed.code, tallyPort);
    return { ok: true };
  });

  ipcMain.handle('unpair', async () => {
    await stop();
    fs.rmSync(file(), { force: true });
    Object.assign(view, { paired: false, site: '', state: 'off', detail: '', activity: [], tally: 'unknown' });
    push();
    return { ok: true };
  });

  ipcMain.handle('reconnect', async () => {
    const s = await load();
    if (!s) return { ok: false };
    await stop();
    start(s.site, s.codePlain, view.tallyPort);
    return { ok: true };
  });

  ipcMain.handle('set-port', async (_e, port: unknown) => {
    if (!portOk(port)) return { error: 'Enter a port number from 1 to 65535. Tally uses 9000 unless it was changed.' };
    savePort(port);
    view.tallyPort = port; view.tally = 'unknown';
    const s = await load();
    if (s) { await stop(); start(s.site, s.codePlain, port); } else push();
    return { ok: true };
  });

  ipcMain.handle('set-site', async (_e, input: unknown) => {
    const site = typeof input === 'string' ? normalSite(input) : null;
    if (!site) return { error: 'Enter the site’s address, like https://tally-craft.example.com. It must use https.' };
    const s = await load();
    if (!s) return { error: 'Pair first.' };
    if (site === s.site) return { ok: true };
    // The pairing code belongs to the site that made it, so a new address must answer to the same code before it is kept.
    try { await new Connector({ site, code: s.codePlain, tallyPort: view.tallyPort }).hello(); } catch (e) {
      return { error: e instanceof StopConnector ? `${new URL(site).host} does not know this computer’s pairing. If it is a different site, pair with a key from its Settings.` : `Could not reach ${new URL(site).host}. Check the address and your internet.` };
    }
    await save(site, s.codePlain, view.tallyPort);
    await stop();
    start(site, s.codePlain, view.tallyPort);
    return { ok: true };
  });

  ipcMain.handle('check-tally', async () => {
    const r = await (connector ? connector.checkTally() : checkTally(view.tallyPort));
    if ('companies' in r) view.tally = 'answering';
    else view.tally = 'not answering';
    push();
    return r;
  });

  ipcMain.handle('start-with-windows', (_e, on: unknown) => {
    app.setLoginItemSettings({ openAtLogin: on === true, args: ['--hidden'] });
    view.startWithWindows = app.getLoginItemSettings().openAtLogin;
    push();
    return view.startWithWindows;
  });

  ipcMain.handle('open-site', () => { if (view.site.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1)/.test(view.site)) void shell.openExternal(view.site); });
});
