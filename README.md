# Tally Craft

A clean web interface for TallyPrime, for use on the computer where Tally runs. Write what was received or paid in plain English or
Hindi, or fill in a form. The app prepares the entry, you check and approve it, and only then does it go into Tally. It then reads the
entry back and compares it with what you approved.

Tally holds the books. The one database file keeps only what the bank import learned from your own choices.

## What it does

- **Vouchers:** create, edit, duplicate, cancel and delete. Receipt, payment, contra, journal, sales, purchase, credit and debit notes,
  orders, delivery and receipt notes, rejections, stock journal and memorandum, if they are switched on in Tally.
- **Ledgers and groups:** create both, edit ledgers, and open any ledger as a statement with a running balance.
- **Inventory:** create stock items (with opening stock in a godown), units, stock groups, categories and godowns, and see every item with its stock.
- **Reports:** Balance Sheet, Profit & Loss, Trial Balance, Ratio Analysis, cash and bank, receivables, payables, and stock by group, category and godown, for any period.
  The figures are Tally's own. Click a group to open its parts, and a ledger to open its statement.
- **Bank import:** read a statement downloaded from the bank as Excel, CSV or a text PDF. A PDF locked with a password asks for it, and is opened
  in the browser: the password is not sent anywhere or saved. Each line becomes a suggested receipt, payment or contra with its ledger,
  lines already in Tally are found, and the balance is checked. You tick and approve; each line is then posted and read back like a typed entry.
  It learns from what you post: after the same choice three times in a row, such lines come ticked. A correction makes it ask again.
  It can start from your past year of entries in Tally, and **What it learned** shows everything it knows, with Undo.
  It recognises the bank from the file and remembers each bank's columns once a statement reads cleanly. For a new layout the AI can propose
  the columns from the headings alone.
- **Reconcile:** its own page in the sidebar. Choose the bank ledger and the statement, and the app matches it with Tally's entries: what is matched,
  what is likely missing on either side and why (a lump sum against bills, a typing slip, an entry made twice, pending), and the reconciliation
  statement. You decide each one; new vouchers, Bank Dates, corrections and deletions are approved and read back like any entry. Choices can be
  saved part-way, earlier runs are listed with their audit trail, and a file for the auditor is made in the browser.
- **AI box:** turns sentences into filled-in forms for anything the app can do: vouchers of every type offered, ledgers and groups, inventory masters, and edits, cancels or deletes of saved vouchers and ledgers. It shows what it understood and what is missing. It can never approve or post. You bring your own Claude or Groq key.
- **Tally's own keys:** F4 to F9, Ctrl A, Alt C, F2, F3 and more. Press F1 in the app for the list. Every key also has a button.

It does not work out GST, make compound units (such as a box of 12), change or delete inventory masters, or open and create companies. [PRODUCT.md](PRODUCT.md) has the full list of limits.

## What you need

- Windows (the AI key is encrypted by Windows, for your Windows user only)
- TallyPrime 7.0 or later, with a company open
- Node.js 26 or later (the version it was built and tested with)

In Tally, open Exchange, then Data Synchronization. Set "TallyPrime act as" to Server or Both, and the port to 9000
([Tally's guide](https://help.tallysolutions.com/pre-requisites-for-integrations/)).

## Set up

Run these in the project folder, one at a time.

```powershell
npm ci
```

```powershell
npm run build
```

```powershell
npm start
```

Then open http://localhost:4820. In Settings, choose your Tally version and, if you want the AI box, add a key.

### Companies

Every company open in Tally can be read and posted to. Press F3 to switch. The approval screen always says which company an entry goes to.

If Tally or the app use other ports, copy `config.example.json` to `config.json` and change them there.

### On a server (experimental)

Server mode puts the app at a public address behind a sign-in. Tally stays on your computer: **Tally Craft Connector** runs there,
connects out to the site, and passes the site's requests to Tally. Nothing on your computer is opened to the internet. See `docs/CONNECTOR_PLAN.md`.

On the server, in a container (the `Dockerfile` here, Node 26):

1. Settings are environment variables. The Dockerfile sets server mode, port 4820, `0.0.0.0` and `/data` for the data folder.
   Give `TALLY_CRAFT_PUBLIC_HOST` (the address without `https://`) when deploying. Serve it over HTTPS only.
2. Password: on the first start the app's log shows a one-time setup code. Open the site, enter the code and choose the owner's password there.
   (Or give a hash from `npm run set-password -- --print` as the hidden setting `TALLY_CRAFT_PASSWORD_HASH`.) The owner signs in as **owner**.
   Change it later in Settings; `npm run set-password` on the server resets it.
3. Other people: in Settings → **People**, press **Invite someone** and send the link to that one person. It works once, for 7 days. They choose
   their own sign-in name and password, pair their own computer, and so reach their own Tally, with their own AI key, settings and learned
   knowledge. The owner can remove them, which deletes all of theirs. Statement layouts and payee words that 3 people agree on are suggested
   to everyone (never ticked); the owner sees them in What it learned → Shared on this site and can remove any.
4. AI key: each person saves their own in Settings, as on the laptop. It is kept in `/data`, readable only by the app. A key given as the server setting
   `TALLY_CRAFT_GROQ_KEY` or `TALLY_CRAFT_CLAUDE_KEY` is used for the owner until one is saved in Settings (**Replace key**); only the server can remove that setting.
5. The local model (optional, off unless asked for): give the container `TALLY_CRAFT_LOCAL_AI=1`. It then also runs
   [Ollama](https://ollama.com) with **Qwen 2.5 3B**, an open model, on the same server, and Settings offers **Local model** beside Claude and Groq.
   It needs no key, and the typed words and bank narrations stay on the server. Details below.

#### The local model

- **Turning it on:** `TALLY_CRAFT_LOCAL_AI=1` on the container. The start script (`tools/container-start.sh`) starts Ollama in the background at the
  lowest priority, listening on `127.0.0.1` inside the container only, and downloads the model (about 2 GB) into `/data/ollama` the first time.
  The app starts at once and never waits for it: until the download ends, Settings says "Downloading the model…". `TALLY_CRAFT_OLLAMA_MODEL`
  picks another model (default `qwen2.5:3b`). Outside a container, set `TALLY_CRAFT_OLLAMA_URL` to an Ollama on the same machine
  (only `127.0.0.1`, `localhost` or `[::1]`; any other address stops the app at start-up). Without either setting it is not offered at all.
- **In the app's log:** each step at start-up is a line starting `local model: ` (`off`, `starting Ollama`, `Ollama answering after 3 s`,
  `downloading qwen2.5:3b`, `downloaded …` or `download failed (exit …): …`, `ready (qwen2.5:3b)`), and Ollama's own lines start `[ollama] `.
  Download progress is left out. Ollama's debug output stays off even if `OLLAMA_DEBUG` is set, so what people type never reaches the log.
- **Turning it off and freeing the disk:** the model stays in the data folder, which nobody can reach from outside. To delete it:
  1. remove `TALLY_CRAFT_LOCAL_AI`, and set `TALLY_CRAFT_LOCAL_AI_REMOVE=1`;
  2. redeploy: the log says `local model: removed /data/ollama (1.9G)`, or `nothing to remove`;
  3. remove `TALLY_CRAFT_LOCAL_AI_REMOVE` again.
  Only the `ollama` folder inside the data folder is ever deleted, and nothing while `TALLY_CRAFT_LOCAL_AI=1` is also set. The app starts as usual either way.
- **What it costs the server:** it is made to stay out of other people's way, not to be fast. One answer at a time for the whole site, on one CPU
  thread, and only while the server is quiet (1-minute load under 1.5 and at least 4 GB of memory free; otherwise it waits, and gives up after
  20 minutes). While answering it uses about 2.4 GB of memory and one CPU; the model is unloaded after each answer, so between answers it uses almost none.
  The image grows by about 80 MB (only Ollama's CPU parts are kept), and `/data` by the model's 2 GB.
- **The Playground (off by default):** `TALLY_CRAFT_PLAYGROUND=1` adds a Playground page that draws the app's workflows (reconciling, and how
  each line is settled) as graphs, and lets each person build workflows of their own on a full-window canvas (pick a step from the toolbar, click to place it, drag to connect) and run them on a statement to see, live, what they would suggest and where that differs from the built-in Reconcile. A workflow may ask the reconciliation agent too, only when you agree before the run.
  Only the owner sees it at first and can open it to everyone in it. It only reads; nothing on it reaches Tally, and a run keeps nothing.
- **Finding ledgers by meaning (off until measured):** `TALLY_CRAFT_MEANING_MODEL=bge-m3` with `TALLY_CRAFT_LOCAL_AI=1` also downloads that embedding
  model (about 1.2 GB) after the other, and Write then offers "Closest by meaning: Staff Welfare" when no ledger is called what you wrote. The ledger
  names and narrations are embedded on the server only; the database keeps the numbers, not the words. A narration counts only for the expense or
  income ledger on its voucher, never for the party or payable on the other side. The vectors are made again when a ledger changes, when vouchers
  were posted (at most every 5 minutes; a company of 40 ledgers takes about 7 seconds), and weekly. Before turning it on for people, run
  `npm run measure-meaning bge-m3` in the container: it prints how often it fills the right ledger and the wrong one, and PASS or FAIL.
  Measured 15 Dec 2026: PASS, 19 right and 1 wrong against 5 by text alone; on demo books shaped like real ones, 12 of 13 phrases right.
- **How slow:** measured on a small shared server, a sentence in Write took about 2 minutes, and asking the column names of a statement about
  30 seconds. Bank narrations go 5 at a time. An answer is stopped after 10 minutes. The page shows how long it has been and stays usable.
- **How good:** a small model is wrong more often than Claude or Groq. As with them, its answer only fills in a form that you check, and
  values you did not write are dropped.

On your computer, Tally must answer on its port (9000 unless changed): in TallyPrime, **Exchange (Alt+Z) → Data Synchronisation**,
set "TallyPrime acts as" to Both or Server, "Enable ODBC" to Yes and the port, then restart Tally. Then run a connector, in one of two ways.
Both pair with the same one-paste key: in the site's Settings, under **Your computer**, press **Pair a computer**, then **Copy**.
It is shown once; never paste it in a chat. The site shows "Your computer is offline" whenever no connector runs.

**Desktop app** (for everyday use): install **Tally Craft Connector** from `connector-app/` (its README says how to build the installer).
Press **Paste pairing key**, then **Pair**. It runs in the tray and can start with Windows. Its window has the Tally port with
**Check Tally**, a pop-up guide for the Tally setup above, the site address (Edit, if the site moves), and the recent requests by kind only.

**From this project folder** (for development, needs Node): `npm run connector -- pair` (paste the key), then `npm run connector`
and keep the terminal open. `npm run connector -- --pretend` uses a pretend Tally, to try the site safely.

Run only one of them at a time.

Use either the site or the app on this computer for real work, not both: each keeps its own approval log, which editing vouchers needs (R30).
Restarting the app signs everyone out. After 8 wrong passwords for a name in 15 minutes, that name waits 15 minutes (after 40 in all, everyone does).

## What stays on your computer

The `data` folder is not in git, so back them up yourself.

| File | Holds |
| --- | --- |
| `data/approvals.jsonl` | Who approved what and when, and the result. No parties, amounts or narrations |
| `data/settings.json` | Tally version and AI provider |
| `data/tally-craft.db` | What the bank import learned from lines you posted (payee words, the ledger, amount and day), your rules, the column headings of statement layouts, reconciliations (by row number and GUID), and, if finding ledgers by meaning is on, vectors made from your ledgers' names and narrations (numbers only). No statements or full narrations. A copy is made in `data/backups/` once a day, keeping 3 (14 on the server) |
| `data/ai-key-…` | Your AI key, encrypted. It does not work for another Windows user or computer |
| `data/connector.json` | Only with `npm run connector`: the site's address and the pairing code. Pair again from the site's Settings if it is lost. The desktop app keeps its own, encrypted, in `%APPDATA%\Tally Craft Connector` |

The app answers only on this computer. The AI provider receives only the words you type and today's date, never ledgers, bills or balances.

## If something goes wrong

| You see | Do this |
| --- | --- |
| Tally is closed | Open Tally and a company. Check that Tally's port is 9000, or set it in `config.json` |
| Tally is not replying | Look at Tally's screen and close any message box. The app continues by itself |
| An entry is not confirmed | Open it from the notice and look in Tally. Do not enter it again before that |
| The date was refused | Check the Tally version in Settings. Education mode takes only the 1st, 2nd and 31st |
| A voucher cannot be edited here | It has details this app would lose, such as cost centres. Change it in Tally |
| This page could not be shown | Reload. If it comes back, choose "Clear unfinished entries" |

## For developers

| Command | Does |
| --- | --- |
| `npm run check` | Checks the types |
| `npm test` | Runs the tests on a pretend Tally. The real one is not touched |
| `npm run build` | Builds the interface. Needed after any change in `web` |
| `npm run practice` | Runs the app on a pretend Tally with sample data, at http://localhost:4824 |

Start with [docs/HANDOVER.md](docs/HANDOVER.md). Before changing anything that talks to Tally, read
[docs/TALLY_RULES.md](docs/TALLY_RULES.md): wrong requests have frozen Tally.
