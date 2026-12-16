# Handover

For whoever continues this project, person or AI. State on 11 December 2026.

## Read in this order

1. [README](../README.md): what it is and how to run it
2. This file: how it is built, what is unfinished, what to do next
3. [TALLY_RULES.md](TALLY_RULES.md): what Tally really does. **Required before touching any Tally request**
4. [CLAUDE.md](../CLAUDE.md): the rules for changing code. They apply to people too
5. [PRODUCT.md](../PRODUCT.md) and [DESIGN.md](../DESIGN.md): who it is for, and how it looks

[ASSISTANT_CRITIQUE.md](ASSISTANT_CRITIQUE.md) is a design review from before the redesign. Keep it as history.

## Decisions that are settled

The owner made these. Ask before changing one.

- AI suggests, a person approves, and only then is anything sent to Tally
- One database only, for what the bank import learns (`data/tally-craft.db`, agreed 12 Dec 2026). Otherwise an approval log, settings and the encrypted key
- Internal use on one computer. Cloud AI now, perhaps local AI later
- Users bring their own AI key. The AI gets only the typed words and today's date
- Every open company can be read and posted to; switching is in the app (F3). Test only in companies the owner says are for testing (on 11 Dec 2026, all of them were)
- What was learned about Tally is the basis of the app, so a past mistake is never repeated
- The rupee-note design: lavender for money in, blue for money out, white for the rest

## How it fits together

```
Browser (web/src, React)
   |  /api, with a token made at each start
server/app.ts          addresses, settings, security checks
   |-- server/signin.ts    server mode only: accounts, invites, sessions, the sign-in pages (server/config.ts reads the mode)
   |-- server/assistant/   words -> filled-in forms (drafts.ts: receipts, payments; forms.ts: the rest). Cannot post
   |-- server/posting.ts   check, preview, approve, send once, read back
   |       uses entries.ts, vouchers.ts, masters.ts, changes.ts
   |-- server/statement.ts  adds up a ledger's vouchers
   |
server/tally/client.ts     replies -> plain records
server/tally/catalog.ts    the only place that builds requests
server/tally/transport.ts  one request at a time, stops when Tally freezes
server/tally/relay.ts      server mode: the same, through the connector on the user's computer (connector/)
connector-app/             the connector as a Windows tray app (Electron); bundles only connector/ and the catalogue check
   |  JSON over HTTP, port 9000
TallyPrime
```

### One entry, from start to finish

1. A form sends its input to `entries/prepare`. The server checks it against fresh facts from Tally and returns either problems or a draft with a fingerprint.
2. The person approves. The browser sends back the fingerprint, so what is sent is exactly what was shown.
3. The approval is logged first. If it cannot be logged, nothing is sent.
4. It is sent once. The server reads the counts in the reply, finds the record and compares every value.
5. It ends as `posted`, `mismatch`, `refused`, `exception` or `unknown`. An `unknown` one is never sent again by itself: the person looks first.

A change to a saved record takes the same path with a `target` (GUID, master ID and alter ID). It is refused if the record changed since it was opened.

### Where things are

| To change | Look in |
| --- | --- |
| A voucher type's form and limits | `KINDS` in `server/vouchers.ts`, `web/src/Voucher.tsx` |
| Receipts and payments | `server/entries.ts`, `web/src/Entry.tsx` |
| Ledgers and groups | `server/masters.ts`, `web/src/Master.tsx` |
| Edit, duplicate, cancel, delete | `server/changes.ts`, `web/src/Change.tsx` |
| The approval screen | `web/src/Approval.tsx` |
| Lists and statements | `web/src/Lists.tsx`, `server/statement.ts` |
| Inventory | `web/src/Stock.tsx`, `server/stock.ts`, `createStock` and `inventory()` |
| Reports | `web/src/Reports.tsx`, `report()` in `server/tally/client.ts`, `report` in `catalog.ts` |
| Bank statement import | `server/bank/` (reading, suggestions, AI, routes), `web/src/BankImport.tsx`, `docs/BANK_IMPORT_PLAN.md` |
| Bank reconciliation | `server/reconcile/` (`match.ts` the matching, `graph.ts` the LangGraph workflow and checker, `trail.ts` the audit trail, `categories/` each item's own graph by category and strategy, `agent.ts` the AI agent, `steps.ts` each step followed live and kept for audit, `routes.ts`), `web/src/Reconcile.tsx` (on the Bank import page), `docs/RECONCILE_PLAN.md` |
| The Playground (off unless switched on) | `server/playground/` (`graphs.ts` the built-in workflows from LangGraph's `getGraph()`, `workflow.ts` a person's workflow: its nodes, checks and compiler to a `StateGraph`, `run.ts` a read-only run on a statement, its live counts and the comparison with the built-in Reconcile, `routes.ts` the switch, who sees it, saving and running), `web/src/Playground.tsx` (the gallery `PlaygroundGallery.tsx`, then the full canvas page `PlaygroundStudio.tsx` for a workflow or `PlaygroundDiagram.tsx` for a built-in graph; the canvas and step settings `PlaygroundEditor.tsx` with `workflowEdit.ts`; a run's results drawer `PlaygroundRun.tsx`; React Flow, dagre, react-resizable-panels and lucide-react icons, loaded only when opened), `server/playground/shape.ts` what both sides share, `docs/PLAYGROUND_PLAN.md` |
| What the bank import learns | `server/knowledge/db.ts` (the SQLite file, migrations, backups), `learn.ts` (how sure, the app's own record, amount and day), `web/src/Knowledge.tsx` (the What it learned page), `server/bank/layouts.ts` (statement layouts and which bank), `docs/LEARNING_PLAN.md` |
| Companies | `web/src/Companies.tsx` |
| Pages, menu and keys | `web/src/main.tsx`, `web/src/keys.tsx` |
| Unfinished work kept in the tab | `web/src/work.ts` |
| An AI provider | Write a `Reader`, then list it in `server/assistant/providers.ts` (`needsKey: false` for one with no key, `batch` for a small context) |
| The local model | `server/assistant/ollama.ts` (one at a time, waits for a quiet server), `embed.ts` and `meaning.ts` (ledgers by meaning, `tools/measure-meaning.ts`), `tools/container-start.sh` (start-up, its log lines, `TALLY_CRAFT_LOCAL_AI_REMOVE`; tested by `test/container-start.test.ts` with a pretend `ollama` and `node`), the Ollama stage of the `Dockerfile`, `test/local-ai.test.ts` with `test/fake-ollama.ts` |
| What the AI is asked, and how its answer fills a form | `SCHEMA` and `SYSTEM` in `server/assistant/reader.ts`, `server/assistant/forms.ts`, `web/src/Tasks.tsx` |

Amounts are whole paise everywhere. As in Tally, a debit is negative and a credit is positive. Dates are `YYYYMMDD`.

Node runs the server's TypeScript directly, so there is no server build. Restart `npm start` after a server change, and run `npm run build` after a web change.

## Testing

- `npm test` has 369 tests on `test/fake-tally.ts`, which copies what the real Tally did, failures included. Tests named R1, R2 and so on hold the matching rule.
- `npm run practice` is for screens. It can lose replies, freeze or add a company on demand; see the top of `tools/practice.ts`.
- `tools/tally-test.mjs` tries requests on the real Tally. Use `write` only on a sample company.
- `npm run test:connector` runs them all again with Tally behind the connector. The desktop app's window (`connector-app/`) has no automated tests: open it by hand after a change.
- The screens have no automated tests. Open them by hand after a change, on a wide screen and at phone width.

**Tried on the real Tally:** creating, editing and deleting every type offered; cancelling a receipt; editing a ledger; statements compared with Tally's balances.
From the Write page with Groq (11 Dec 2026): a stock item, a contra, editing that contra and deleting it, including the app's own ID for an app-made voucher (R30).

**Not tried on the real Tally:** editing a ledger with opening bills; picking up a company that is opened or created while the app runs; a licensed
Tally (only Education mode was used); books with thousands of vouchers; vouchers with cost centres, batches or other currencies.

## Easy mistakes

- **A request Tally does not know can freeze it for everyone.** Never guess. A list of ledgers with a period did the same.
- **"Success" from Tally does not mean saved.** Judge by the counts, then read the record back.
- **Creating a ledger that exists overwrites it.** The name check must stay.
- **An edit replaces all lines.** Anything the form cannot show would be lost, so such vouchers are refused. Do not loosen this.
- **Education mode reads most dates as blank**, even in filters.
- **A voucher this app made is found by Tally only by the app's own ID**, which Tally never reports (R30). The approval log keeps it. Do not delete `data/approvals.jsonl`.
- **The local model is slow and shares the server.** Keep it one at a time, one thread, `keep_alive: 0` and behind the quiet-server wait. Its address comes only from the server setting, on this machine; never from the browser or Settings. Never set `OLLAMA_DEBUG`: it could put what people type in the log. The start script deletes only `<data folder>/ollama`, after its checks: keep them.
- **AI answers vary.** Groq once left out the old amount of an edit and once copied the amount into the voucher number. `forms.ts` handles both; try new wording with real answers, not only canned ones.
- **The tab keeps drafts across updates.** After adding a field to `DraftView`, give it a default in `whole()` in `web/src/work.ts`. Forgetting this once left a page blank.

## What is left

**In progress:** the server version with a connector on the laptop, `docs/CONNECTOR_PLAN.md`. Phases 1 to 3 are done: server mode with sign-in
and first-time setup, the practice version live on the dev server, and the relay (`server/tally/relay.ts`) with the connector (`connector/`).
`npm run test:connector` runs every test with Tally behind the connector. Next: phase 4, the real Tally through the connector, test companies only.

**Bank import, phase 1 done** on the pretend Tally: Excel and CSV statements become reviewed Receipts, Payments and Contras (`docs/BANK_IMPORT_PLAN.md`).
Not yet tried: the real Tally (test companies only, on the 1st, 2nd or 31st in Education mode), a real bank's file, and statements of thousands of lines. Next: bank reconciliation.

**Bank import, PDF statements (text PDFs) done** on made-up PDFs in three layouts (`test/bank-samples/*.pdf`): pdf.js gives the placed text in the browser
(`server/bank/pdf-read.ts`, legacy build, loaded only when a PDF is chosen), `server/bank/pdf.ts` rebuilds the table (lines, two-line headings, columns from
the heading, wrapped narrations, pages), then `lines.ts` reads it as for a spreadsheet, with every check. Rows are named "Page 2, line 14".
A PDF locked with a password asks for it on the page (`FileLocked` in `server/bank/locked.ts`); pdf.js opens it in the browser with it, and a PDF with only an
owner password opens without asking. The password is never sent, saved or kept after the file opens. Locked samples (AES-256, RC4 128-bit, owner
password only) are made by `tools/pdf-lock.ts`, their made-up passwords in `tools/locked-samples.ts`. Scanned PDFs are refused with a plain message. Not yet tried on a real bank's PDF. `pdf.ts` copies `SUMMARY_TITLE` and
`HEADING_WORDS` from `lines.ts`: change both together. The app's file server must send `.mjs` as JavaScript, or the pdf.js worker will not start.

**Learning bank import, all 5 phases done** (`docs/LEARNING_PLAN.md`): posted lines are learned per company, sure lines come ticked, a head
start reads Tally's past year, the app holds back ticking when its sure lines keep being changed, and What it learned shows and undoes it all. A line in Recent learning that is not among the payees it knows says why (a business word alone
learned before those were left out, such as "TRADERS"; or no payee words), and the count of those is shown above the payees.
Statement layouts are remembered per person once a file reads cleanly, the bank is detected from the file, and the AI can propose columns from the
headings alone. Phase 4: accounts on the server; the owner invites people, and each has their own connector, Tally, settings, key and knowledge.
Phase 5: layouts and payee words 3 people agree on are suggested to everyone on the site (never ticked); the owner sees and can remove them.
Not yet tried on the real Tally, a real bank's file or the live site. Shared narration patterns were left out until real files show the need.
Payee words (`ruleWordsOf`) keep a name whole when the bank splits it (`UPI/ACME/TRADERS/…`); business words alone ("TRADERS", `server/bank/payee.ts`)
are never learned from or made a rule, and ones from before are not used (marked "Too broad: not used" in the rule lists). A rule that would also catch
lines that went to other ledgers is shown with them first, and saved only on "Save anyway". Changing how payee words are picked starts new keys
for names banks split: what was learned for those under the old words is not found again and is learned anew.

**Bank reconciliation, phases 1 to 3 built on the pretend Tally** (`docs/RECONCILE_PLAN.md`, "As built"): the Reconcile page in the sidebar (the Bank import page's own
ledger, file and column steps, then straight to reconciling; also "Reconcile with Tally" on the Bank import page) matches a statement with the bank ledger's entries, suggests what each leftover is (unrecorded, a lump sum against open bills, a part payment,
a typing slip, a duplicate, pending) with its reason, and shows the reconciliation statement. Plain code, no AI. The graph is LangGraph (`@langchain/langgraph`);
decisions and the audit trail are in the database by row number and GUID, never the statement. Phase 2: choices can be saved part-way and come back
when the same file is chosen again (`server/reconcile/trail.ts`, never on a line already posted); earlier runs are listed under the bank ledger with
their audit trail as a spreadsheet; the done screen downloads the whole reconciliation for the auditor, made in the browser; and a way of finding the
person kept less than 95% of 20 or more times is called "Check", not "Likely". Phase 3: "Ask the AI" sends unsure lines, one at a time, to an agent
(`server/reconcile/agent.ts`, Claude or Groq only) with read-only tools over what the run holds; its answer is mapped and checked by the app and shown
as "Unsure". Tested only with a pretend AI so far: the first run with a real Claude or Groq key should be watched. Not yet: corrections and deletions done by the app, learning from
what it posted, and a whole month on the real Tally.

**Ledgers by meaning (Part B, phase 4), built and off until measured:** on the Write page, when no ledger or item is called what the person wrote,
the closest by meaning is filled in as a suggestion (`server/assistant/meaning.ts`, `embed.ts`; vectors in `meaning_vectors`, compared with sqlite-vec).
Embedded by the local Ollama only, with `TALLY_CRAFT_MEANING_MODEL`. Tested with a pretend embedder and a pretend Ollama (`test/meaning.test.ts`).
Before switching it on for people: run `npm run measure-meaning bge-m3` in the container with the model downloaded, and set `FLOOR` and `LEAD` in
meaning.ts from what it shows. sqlite-vec's Linux build has not yet been loaded in the image. Phase 5 uses the same for reconciling (a line nothing
placed is suggested by meaning, always "Unsure"), the agent's `ledgers_by_meaning` tool, and the bank import's Ask; the practice app has a pretend embedder.
On Write, a receipt or payment with no party named ("Paid 500 for petrol") is looked up by its narration, by meaning only, and always as a
suggestion to check (`fromNarration` in `drafts.ts`, `narrationQuery` in `meaning.ts`).
The Bank Date was tried on the real Tally (R31): matched entries get it as a change of a receipt or payment, approved and read back; others are
left to set in Tally. Entries reconciled in Tally before a statement are left out of it. Accepted typing slips and duplicates are corrected or
deleted from the reconcile screen through the existing change and delete steps (receipts and payments without bills only), not yet tried on the real Tally.

**Playground (phases 1 to 5, all built), built, off unless the server sets `TALLY_CRAFT_PLAYGROUND=1`:** the built-in workflows drawn read-only on a canvas,
exactly as LangGraph describes the compiled graphs (reconciliation, each item's graph, the party chain and each category's chain of strategies).
Each person can build workflows of their own on the canvas for settling the items left after the exact matches (checked as they change,
unsaved changes kept in the tab), save, export and import them, and run one on a statement: read-only, nothing kept, and the built-in
template gives exactly Reconcile's results. The run is followed live on the canvas (counts on each step and connection) and each item is
compared with what the built-in Reconcile does, the differences marked and filterable. A workflow may have one "Ask the AI" step: the
reconciliation agent itself, asked only after the person agrees for that run, at most 20 lines, keeping nothing.
The page is laid out as Excalidraw is: a gallery of cards first, then one canvas as tall as the window with full screen (or, where the
browser refuses that, covering the window), everything else floating over it: pick a tool (keys 1 to 6) and click to place a step, the
chosen step's settings on the left, zoom, undo and tidy at the bottom; ▶ Run asks for the statement in a dialog and shows the results in a
drawer under the canvas that can be resized or folded. Built-in graphs open read-only on the same canvas. Not yet looked at on a phone.
On a site with accounts only the owner sees it until they choose "Everyone on this site"; the choice is in `data/playground.json`. The plan and what was built are in `docs/PLAYGROUND_PLAN.md`. The practice app has it switched on.

**Local model (Ollama, Qwen 2.5 3B), code done, not yet run with a real Ollama:** `server/assistant/ollama.ts`, tested on a pretend Ollama
(`test/local-ai.test.ts`). Off unless `TALLY_CRAFT_LOCAL_AI=1` (README, "The local model"); `TALLY_CRAFT_LOCAL_AI_REMOVE=1` deletes the downloaded model, and Ollama's lines are in the app's log. Not yet tried: building the image (the Ollama
download and its checksum), a real answer through the app, and the Hindi miss measured on the server ("Sharma ji ko 5000 cash diye" came back as an edit).

**Possible next:** creating a company from the app. The request works but Tally then waits for Ctrl+A on its own screen (R25).

**Then, in the suggested order.** Anything that saves to Tally has to be tried on a sample company first.

1. Money owed, bill by bill, with what is overdue (`Ledger Outstandings` works, see R27; today Receivables and Payables show one total per party)
2. Smarter voucher forms: list only suitable parties in sales and purchases, use the voucher number as the bill reference, warn when stock would go below zero
3. A fuller ledger form: address, state, GSTIN, PAN, bank details, and a warning when opening balances do not match
4. Change and delete inventory masters, compound units, and an item page with its stock movements (R28 lists what was not tried)
5. More reports: a dashboard, and Funds Flow once there are entries to check it against (R27 lists the names Tally answers to)
6. Later: optional and post-dated vouchers, dispatch details, e-Way Bill, bank reconciliation, print and export

**Not possible, as far as Tally's documents show:** opening or creating a company from the app (R25).

**Not started on purpose:** automatic GST. Tally saves tax exactly as sent, even when wrong (R14), so the rules must be agreed and tested first.

### Left in the sample company by testing

Vastrado still holds ledgers `ZZ V Cust`, `ZZ V Purch`, `ZZ V Sales`, `ZZ V Supp`, `ZZ API TEST 06F33A Expense` and `ZZ API TEST 06F33A Supplier`, group `ZZ V Grp`,
stock item `ZZ V Item2` and unit `zvc`. ZZ API Test Co holds two ₹1 receipts from ZZ App Test Customer into ZZ Test Bank, narration `ZZ BANK DATE TEST` (nos. 8 and 9 of 1 Dec 2026), from the Bank Date checks (R31); delete them in Tally when no longer wanted. Both ZZ test companies also hold exceptions left by refusal tests (R29): in Tally press Alt+O, open Exceptions and remove them. ZZ API Test Co 2 holds test inventory: units `zpc`, `zkg`, `zmt`, group `ZZ Stock Grp`, category `ZZ Cat`, godown `ZZ Godown` and items `ZZ Item B`, `ZZ Item C`, `ZZ Cloth Roll`. Some are held by failed test imports. In Tally, press Alt+O, open Exceptions and clear those first. Then they can be deleted.
