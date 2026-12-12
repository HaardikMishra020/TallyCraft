# Plan: Tally Craft on the dev server, with a connector on the laptop

Status, 11 Dec 2026: phases 1 to 3 done. Phase 1: `server/config.ts`, `server/signin.ts`, `ServerKeyFile`, `test/server.test.ts`. Phase 2: live on the dev
server with the practice app. Phase 3: `server/tally/relay.ts`, `connector/`, `fromRelay` in `catalog.ts`, `test/connector.test.ts`, `npm run test:connector`.
Since 12 Dec 2026 the site has accounts (`docs/LEARNING_PLAN.md`, phase 4): each person pairs their own connector, and the site tells whose it is by
its pairing code, so the connector itself did not change.
Changed from the plan: the password and AI key are set on the site (first-time setup code from the log, then Settings), not in files by hand;
the connector says goodbye on Ctrl+C so the site shows "offline" at once, and a killed one shows within 10 seconds. Since then: the site's Settings gives one pairing key holding the site's address and the code (`connector/pairing-key.ts`), used by
`npm run connector -- pair` and by the desktop app `connector-app/` (Electron: tray icon, status, start with Windows, the Tally port with
Check Tally, a guide for Tally's Data Synchronisation setup, editing the site address). The app bundles only the connector core and stamps
the catalogue version in at build time (`server/tally/version.ts`). `npm run connector` stays as the terminal version for development.
Phases 4 and 5 not started.

## Goal

Tally Craft runs at `tally-craft.haardik.vitragsearch.online` (an experiment on the dev server) and works on the real Tally on Haardik's laptop,
from the laptop or the phone. Tally stays private: nothing on the laptop is opened to the internet.

```
Browser (laptop / phone) ──HTTPS──► Tally Craft on the dev server
                                          ▲
                                          │  HTTPS, opened by the laptop (long poll)
                                          │
                     Tally Craft Connector on the laptop ──HTTP──► Tally, localhost:9000
```

## Ground rules (unchanged from CLAUDE.md, and some new ones)

- Still no database. The server keeps only the approval log and settings, as today. (Later: the bank import's `tally-craft.db`, see `LEARNING_PLAN.md`.)
- Every write is still: check, preview, approve, send once, read back. Never resent, never queued for later.
- The site works only while the laptop, Tally and the connector are all running. Otherwise it says so and approval is blocked.
- The connector passes on only requests that `server/tally/catalog.ts` can build. A hacked server still cannot send Tally anything else.
- The connector never sends one request twice, even after a reconnect.
- Secrets (sign-in password, pairing secret, AI key) are set by Haardik on the machine itself, never pasted into a chat.

## Where it fits in today's code

Every Tally request already goes through one class, `Transport` in `server/tally/transport.ts`. It sends one request at a time,
never retries, and handles a frozen or closed Tally (R1, R2, R6). `createApp` builds it in `server/app.ts:35`. So:

- **The connector runs today's `Transport`, unchanged, on the laptop**, next to Tally. The frozen-Tally handling stays where Tally is.
- **The server gets a `RelayTransport`** with the same `send()` and `state`, which hands requests to the connector instead of Tally.
- Nothing above the transport changes: `TallyClient`, `posting.ts`, the catalogue, the screens.

## The connection (long poll, no new dependency)

The connector keeps asking the server for work. Plain HTTPS works through any Wi-Fi, proxy or hotspot, and needs no WebSocket library.

| Step | Request | Meaning |
| --- | --- | --- |
| 1 | `GET /connector/next` (held open up to 25 s) | "Anything for me?" Returns one request `{ id, kind, headers, body }`, or nothing. |
| 2 | `POST /connector/taken/:id` | "Got it, sending it to Tally now." |
| 3 | `POST /connector/reply/:id` | Tally's reply, or `{ notSent }` / `{ noReply }` with the connector's own message. |

Every call carries the pairing secret and the build version. A connector from another build is refused, so the two halves always agree on the catalogue.

How a failure maps to today's errors, which the app already explains properly:

| What happened | Error on the server | What the user sees |
| --- | --- | --- |
| No connector online, or step 2 never came (5 s) | `NotSent` | "Your computer is offline" – nothing went out, safe to try again |
| Step 2 came, step 3 never came (Tally timeout + 10 s) | `NoReply` | The existing "not confirmed, check in Tally" path (R6). A write is never resent |
| The connector reports Tally closed or frozen | `NotSent` / `NoReply`, as now | Today's messages |

The connector remembers the IDs it has taken, so a repeated `next` after a dropped connection cannot make it send the same request twice.

## How the connector checks a request

A copy of `catalog.ts` cannot simply be trusted, because the request arrives from the server as JSON, not as an object `catalog.ts` made.
So the connector checks:

1. `tallyrequest`, `type` and `id` are in a fixed list taken from `catalog.ts`: the collection names, the reports, `Vouchers`, `All Masters`, `Event Log`.
2. A collection export carries exactly the definition `catalog.ts` makes for that name, and nothing else.
3. An import carries only `tallymessage` of the record types the app writes (vouchers, ledgers, groups, inventory masters).

Anything else is refused and logged on the laptop. New tests make sure every request `catalog.ts` can build passes, so the list cannot go stale unnoticed.

## Server mode

A `config.json` on the server switches it on:

```json
{ "mode": "server", "appPort": 4820, "publicHost": "tally-craft.haardik.vitragsearch.online" }
```

| Today (laptop) | Server mode |
| --- | --- |
| Accepts only `localhost` / `127.0.0.1` (`app.ts:244`) | Also accepts `publicHost` |
| No sign-in; the page token is the only check | Sign-in with one password, set on the server as a hash. Cookie: HttpOnly, Secure, SameSite=Strict. The page token stays too |
| Groq / Claude key stored with Windows (`server/assistant/key.ts`) | Key read from a file on the server that only the app's user can read, which Haardik makes himself. Settings shows "set on the server" |
| `Transport` to `localhost:9000` | `RelayTransport` to the connector |
| — | Header shows "Your computer: online / offline"; approve buttons are disabled while offline |

Laptop mode (`npm start`) keeps working exactly as today.

## The approval log matters (R30)

Editing, cancelling or deleting a voucher this app made needs the ID from `data/approvals.jsonl` (R30). Before the server is used on real books:

- Copy the laptop's `data/approvals.jsonl` to the server once.
- Afterwards use **either** the server **or** the laptop app for real work, not both. Two logs drift apart, and an edit made from the one
  that lacks the ID makes a second voucher (the app reports it, but it still has to be cleaned up in Tally).

## Build order

### Phase 1 – Server mode, on the laptop (this session)

1. `config.json` `mode`, `publicHost`; host check; sign-in page and cookie; key from a server file.
2. Tests: wrong host refused; every API call refused without sign-in; sign-in rate-limited; key read from file; laptop mode unchanged.
3. `npm run check`, `npm test`, commit. Push to a `dev-server` branch on GitHub, only after Haardik says so.

### Phase 2 – Practice version live (a dev-server session)

In a new session on the dev server (folder `jewel-crm-haardik`, mode Auto):

The dev server runs each experiment as a container built from `experiments/APP/` (`sudo site deploy APP`), keeps only `/data`, and takes
secrets as hidden settings (`sudo site env APP KEY`). The repo's `Dockerfile` fits that: Node 26, server mode, `0.0.0.0:4820`, data in `/data`,
and settings and secrets from `TALLY_CRAFT_*` environment variables, so no `config.json` is needed. The password is given as its hash
(`npm run set-password -- --print` on the laptop) in `TALLY_CRAFT_PASSWORD_HASH`. Checked with Docker on the laptop on 11 Dec 2026.

Then Haardik gives the password hash as a hidden setting himself and opens the site on laptop and phone. This proves the deploy, sign-in and AI box
with the pretend Tally before any real books are involved.

### Phase 3 – Relay and connector (this session)

1. `server/tally/relay.ts`: `RelayTransport` and the three `/connector/*` routes.
2. `connector/main.ts`: pairing, the long poll, the request check, today's `Transport`, its own small log. `npm run connector` starts it;
   a short guide shows how to start it with Windows.
3. Tests, all on `test/fake-tally.ts`:
   - The whole existing suite again with fake Tally behind the connector (same 156 tests, through the relay).
   - The connector stops before taking a request → `NotSent`, nothing reached Tally.
   - It stops after taking a write → `NoReply`, the write reached Tally once, never twice after reconnecting.
   - A request not from the catalogue, a wrong pairing secret, an old build: refused.
   - Offline: approval blocked, the header says so.
4. Commit and push; the dev-server session pulls and restarts.

### Phase 4 – Real Tally, test companies only

1. Haardik installs the connector, sets the pairing secret on both sides, copies the approval log.
2. On ZZ API Test Co and ZZ API Test Co 2, from the phone: open lists and a report, create a receipt, edit it, delete it, create a stock item.
3. Unplug the Wi-Fi in the middle of a save once, and check the "not confirmed" message and Tally.
4. Only then use it on other companies.

### Phase 5 – Docs

`HANDOVER.md` (structure, both modes, what was tested), `TALLY_RULES.md` (anything new from real use), README (installing the connector),
CLAUDE.md (the connector's rules above).

## Not in this plan

- Queuing approved entries until the laptop comes back. Could come later, with every entry checked again just before it goes out.
- Several users or several laptops.
- Exposing Tally's port in any way (tunnels, port forwarding).

## Still to find out (from the dev-server session)

- Node version on the server, and how experiments are kept running and given their address.
- Whether HTTPS ends at a proxy in front of the app (needed for the Secure cookie and the host check).
- Where on the server the app's `data/` folder and key file should live so a redeploy keeps them.
