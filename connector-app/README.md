# Tally Craft Connector (desktop app)

A small Windows app for the computer where Tally runs. It lets the Tally Craft site on a server reach Tally here
(`docs/CONNECTOR_PLAN.md`). It holds only the connector's core from this project: `connector/connector.ts`, the catalogue
check (`fromRelay` in `server/tally/catalog.ts`) and the Tally sender (`server/tally/transport.ts`). No screens, posting or AI.

## Using it

1. On the site: **Settings → Your computer → Pair a computer**, then **Copy**.
2. In the app: **Paste pairing key**, then **Pair**.
3. Leave it running. Closing the window keeps it in the tray, next to the clock; **Quit** there takes the site offline.
   Tick **Start with Windows** so it is always there.

The window shows whether the site is reachable, whether Tally answers, and the last requests by kind only (never names or amounts).
If the site refuses it (paired again on the site, or the app is out of date), it says so and stops.

- **Tally port**: 9000 unless changed; it must match the port in Tally. **Check Tally** asks Tally for its open companies
  (the same read the site makes every few seconds) and says whether anything answered.
- **How to set up Tally for this** opens a short guide: in TallyPrime, Exchange (Alt+Z) → Data Synchronisation, set
  "TallyPrime acts as" to Both or Server, "Enable ODBC" to Yes and the port, then restart Tally. Some releases name the menu differently;
  the guide lists those.
- **Site → Edit** changes the site's address, for when the site moves. The new address must know this computer's pairing.
  For a different site, pair with a key from that site instead.

The pairing key is stored encrypted with your Windows login (Electron `safeStorage`) in `%APPDATA%\Tally Craft Connector\connector.json`; the port is in `settings.json` next to it.

## Building

```
cd connector-app
npm install
node node_modules/electron/install.js   # only if npm skipped Electron's download
npm start                               # run it from source
npm run dist                            # installer in release/
```

Options for trying it: `--tally-port=N` points it at another port, such as a pretend Tally.

- The build writes the catalogue stamp into the app. After any change to `server/tally/catalog.ts`, build and hand out a new
  version: the site refuses an app with an old stamp.
- The installer is not code-signed, so Windows shows "Windows protected your PC" once: **More info → Run anyway**.
- NSIS fails on paths over 260 characters. If the project sits in a deep folder, build from a short drive: `subst T: <project folder>`.
- It never updates itself: a server that could push a new connector could undo the request check.
