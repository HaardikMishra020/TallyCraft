# Plan: bank reconciliation (LangGraph) and ledgers by meaning (vector search)

Status: **Part A phases 1, 2 and 3 built on the pretend Tally; Part B built for the Write page (phase 4), reconciling and the bank import (phase 5), off until measured on the server.** The three Tally checks are done (R31): the Bank Date is read, and set on receipts and
payments. The agent (phase 3) is tested with a pretend AI only, not yet with a real Claude or Groq key. Not yet: Bank Dates on contras and other
types, learning from what reconciling posted, a whole month on the real Tally, the measurement of Part B with a
real model.
See "As built" at the end for where it differs from this plan.

Plan: Two parts that share one rule: **code does the exact work, AI only proposes, the person approves every write.**

- **Part A, Reconcile the month:** a LangGraph workflow that reconciles a bank ledger in Tally against the bank's statement for one month.
  A fixed pipeline does the exact work; per-item agents with read-only tools investigate only what is left; a checker verifies every suggestion.
- **Part B, Ledgers by meaning:** embeddings of each company's ledgers and items, so "tea and snacks" finds *Staff Welfare*.
  Used by the Write page first, then by Part A and the bank import's Ask.

Why these and not others (from the research, December 2026):
- LangGraph earns its place where a workflow pauses for a person, branches per item, must resume days later, and needs a history of its steps.
  Reconciliation has all four. The Write page and the bank import as they are do not, so they stay as they are.
- A vector search earns its place only where words differ in **meaning**. Bank narrations differ in **spelling** ("SHARMA TRA", "BAJAJFIN"),
  which text matching handles better, locally and explainably. So reconciliation matches narrations by text; the vector search is used where
  people's words meet ledger names ("internet bill" → *Broadband Charges*), which text cannot do.

---

## Part A: Reconcile the month

### What the accountant gets

One run per bank ledger per month. The person chooses the statement (any file the bank import reads, locked PDFs included). The app shows:

| Group | Meaning | What the person can do |
|---|---|---|
| Matched | In both, exactly | Confirm all at once: the app sets each voucher's Bank Date in Tally |
| Suggested | A likely match, a lump sum split across bills, a likely typo or duplicate, a draft for an unrecorded line | Accept, pick an alternative, edit, or reject, one click each |
| Not sure | Options listed, no guess | Choose, or leave for later |
| In Tally only | Not on this statement: cheques not yet cleared | Leave pending: carried to next month |

Each suggestion shows the proposed action, a confidence level (high / medium / low), a one-line reason built from facts, and alternatives
when there is more than one fit. At the end, the BRS proof: Tally's bank balance, adjusted for the pending items, equals the statement's
closing balance. If not, the difference and the lines that cause it.

### The graph

```
FIXED   load ─► exact match ─► sort leftovers ─┐
                                               ▼
PER ITEM (fan-out, in parallel)   ① resolvers (code) ──solved──┐
                                       │ not solved            │
                                       ▼                       │
                                  ② agent (read-only tools,    │
                                     only if the person asked) │
                                       │                       │
                                       ▼                       ▼
                                  ③ checker (code): verifies, sets confidence
                                               │
FIXED   review (interrupt) ─► apply approved, one at a time ─► learn ─► close (BRS proof, carry forward)
```

**Fixed nodes** (every run, always in this order, no AI):
1. `load`: statement rows from the browser (as `/api/bank/read` takes them now), the bank ledger's vouchers for the month with their Bank Date,
   open bills (`openBills` in `catalog.ts`), last month's pending items.
2. `exactMatch`: amount and direction equal, date within `NEAR_DAYS`, and cheque or reference number equal when both have one.
   One statement line to one voucher; a voucher is used once. Ties go to "Not sure", never picked.
3. `sort`: each leftover goes to one category (below).

**Categories and their resolvers** (node ①, code only):

| Category | Resolver |
|---|---|
| Vague narration | Payee words (`keyOf`, after the fix below) against the person's past decisions and rules, then party ledger names by text (`inNarration`, `matchNames`) |
| Lump sum | Combinations of the party's open bills that add up to the amount to the paisa, also after a TDS cut of 1, 2 or 10 per cent and small round-offs. Bounded search (bills of that party only, at most 12 bills, at most 4 in a combination). Several fits are all listed. |
| Part-payment | Amount below one bill: that bill, oldest first unless the party's learned habit says otherwise |
| Typo or transposition | Book and bank amounts differ by a multiple of 9 with two digits swapped, or by one digit; same party and near date |
| Duplicate in the books | Same party, amount and near date twice in Tally, one of them on no statement line |
| Unrecorded | Bank charges, interest, EMIs (same amount near the same day each month, learned), direct receipts: a draft receipt, payment or contra as the bank import makes now |
| Cheque across month-end | A Tally voucher with a cheque number not on this statement: pending. Next month's run tries it first. |

**Agent** (node ②): only for items the resolvers could not settle, and only after the person presses
"Ask the AI about these N items" (see Privacy). One run per item, with the tools of its category, all read-only:

| Tool | Returns |
|---|---|
| `pastDecisions(words)` | Ledgers the person chose for similar payee words, with counts |
| `partiesLike(text)` | Party ledgers whose name fits the text |
| `openBillsOf(party)` | Open bills of one party: number, date, amount |
| `billCombinations(amount, party)` | The lump-sum resolver, as a tool |
| `vouchersNear(amount, date)` | Tally vouchers within ±5% and ±10 days |
| `ledgersByMeaning(text)` | Part B: ledgers whose meaning fits (for unrecorded lines) |

Limits: at most 6 tool calls and 60 seconds per item. It returns one proposal and its alternatives, or "Not sure" with options.
Tools do all arithmetic; the agent only chooses between their results. It cannot post, change or approve anything.

**Checker** (node ③, code): every proposal, from a resolver or the agent, must pass before it is shown:
the ledger and bills exist in this company; the bills are open; the amounts add up to the paisa; the date is in the period; a voucher is
not used twice. A proposal that fails is dropped (the item goes to "Not sure"). The checker sets the confidence:
- **high**: exact or learned match whose record is good (`trustOf`), and only one fit;
- **medium**: text or meaning match, or more than one fit (alternatives shown);
- **low**: from the agent alone.

The reason line is built from the evidence the checker verified, never from the AI's words:
"Same as bill #142 less 2% TDS · payee words match 4 past receipts to Sharma Traders".

**Review** is a LangGraph `interrupt`. The run waits there, for days if needed.

**Apply**: only what the person approved, through what exists: new vouchers through `/api/entries` (`posting.ts`), corrections through
`changes.ts` with a `target`, and setting a Bank Date through a new catalogue request (see Tally checks). One at a time, stopping at the
first that is not confirmed by reading it back. No automatic retries.

**Learn**: what Tally confirmed, as `/api/bank/learn` does now, plus the allocation habit of a party (oldest first, TDS taken, how many bills
at a time) as decisions in `server/knowledge/`.

**Close**: the BRS proof; items left open and pending cheques are carried into next month's run.

### Where the code goes

- `server/reconcile/graph.ts`: the LangGraph graph (`@langchain/langgraph`, the JavaScript version: no Python).
- `server/reconcile/match.ts`, `resolve/*.ts`: exact match and the resolvers, plain functions, tested without LangGraph.
- `server/reconcile/tools.ts`: the agent's tools, thin wrappers over the resolvers and the Tally reads.
- `server/reconcile/checker.ts`, `audit.ts`, `routes.ts` (`/api/reconcile/*`).
- `server/reconcile/saver.ts`: our own LangGraph checkpointer on `node:sqlite` (see Saved state). The published SQLite checkpointer uses
  `better-sqlite3`, a second SQLite and a native build; ours also controls exactly what is saved.
- The agent calls the AI only through `server/assistant/` (the rule stays: only the connectors call an AI). `Reader` gains a tool-use turn,
  written for each provider from its current docs. The local Qwen 2.5 3B is too small to be a reliable agent: offer the agent only with
  Claude or Groq, and say so in Settings.
- `web/src/Reconcile.tsx`: a new page, next to Bank import.

Everything is per person (`makeDesk` in `app.ts`). The connector and `connector-app/` change only for the new Tally request.

### Saved state, without keeping the statement

Resuming across days needs saved state, and the rule says the statement stays in memory only. So a run saves:
- the file's fingerprint (SHA-256 of its bytes) and the period;
- per statement line: its row number and what was decided;
- per Tally voucher: its GUID and what was decided;
- the suggestions and decisions (Audit trail).

Never narrations, amounts, balances or account numbers of the statement. To resume, the person chooses the same file again
(and types its password again if locked); the app checks the fingerprint and puts the saved decisions back on the rows.
Pending items carried to next month are Tally vouchers, saved by GUID only.

### Audit trail

Added, never changed, like the knowledge decisions. One record per suggestion: run, statement row or voucher GUID, category, method
(rule, learned, text, meaning, bill combination, agent with provider and model), the evidence, the confidence, and then the decision:
accepted, changed to what, rejected, by whom, when, and what Tally confirmed. Exported per run as a file for the auditor.
The evidence holds Tally's own data (party, bill numbers, amounts from the books). That is new data in the database: **needs the user's agreement.**

### Privacy

- Exact matching, resolvers, the checker and Part B run on the server with no AI.
- The agent sends what its tools return (party names, bill numbers and amounts, the masked narration) to the chosen provider. Today the AI
  may see ledgers and bills only when the person asks. So the agent runs only on "Ask the AI about these N items", and that button says
  what is sent. CLAUDE.md gets this as a new agreed exception, as it has for the bank import's Ask.

### Tally checks first (TALLY_RULES, "Adding a new Tally request"): done 15 Dec 2026, see R31

On a test company only, on the 1st, 2nd or 31st (Education mode):
1. Reading the Bank Date of the bank ledger's vouchers: which field holds it and whether `vouchersBetween` can return it.
2. Setting the Bank Date of a saved voucher: that it changes nothing else (lines, bills, narration), reads back, and how Tally's own BRS shows it.
3. Open bills of one party for a lump sum: whether `openBills` is enough, or a party filter is needed. Companies without bill-wise tracking:
   lump sums then fall back to "on account".
Each new request goes into `catalog.ts` and `fromRelay`, then `npm run test:connector`, and a new connector app build.

### Before Part A: fix the payee words (1, 2 and 4 done)

`ruleWordsOf` in `server/bank/suggest.ts` took the first piece of 5 letters or more between separators, so `UPI/ACME/TRADERS/4839…`
gave "TRADERS" and a decision for *ACME TRADERS* was learned against every "… TRADERS". Part A depends on these words, so first:
1. Done: neighbouring plain-word pieces are joined across `/` and `-` ("ACME" + "TRADERS"), never across a number or onto a bank's code;
2. Done: never a key or rule of business words alone (`server/bank/payee.ts`); ones learned or saved before are not used;
3. Left for Part A's text matching: weigh rare words above common ones, from the person's own history (the bank import matches payee
   words exactly today, so there is nothing to weigh yet);
4. Done: before a rule is saved, the lines it would also catch that went to other ledgers are shown, and it is saved only on "Save anyway".

---

## Part B: Ledgers by meaning

### The gap

The AI sees only the person's words, never the ledgers. It returns "tea and snacks"; the app then finds a ledger by text (`matchNames` in
`server/assistant/drafts.ts`: same word, word start, one letter off). *Staff Welfare* shares no word with it, so the field stays empty.
Meaning is what is missing, and the ledgers must not go to the AI.

### The design

- **What is embedded, per company:** each ledger's and stock item's name, aliases and group, and the narrations typed in Tally on vouchers to it in the
  last 12 months (numbers removed, bank vouchers left out, at most 20 per ledger). "Tea for staff" under *Staff Welfare* then makes the match strong.
- **Who embeds:** a small embedding model through the local Ollama (`server/assistant/embed.ts`, same rules as `ollama.ts`: address from
  the server setting only, this machine only, one at a time). Ledger names and narrations never leave the server.
  Claude has no embedding API; Groq's is not confirmed; neither is used here. Without Ollama, Part B is off and text matching works as now.
- **Where it is kept:** `sqlite-vec` in the existing `data/tally-craft.db`, a new step in `MIGRATIONS`, per person and company. Rebuilt when
  the ledgers change (`AlterID`).
- **How it is used:** after text matching finds nothing, the AI's or person's words are embedded and the closest ledgers taken. Shown only
  as "Closest by meaning: Staff Welfare. Check it." (never as the person's own words), only above a similarity floor and with a clear lead
  over the second; otherwise "Choose: Staff Welfare, Office Expenses". Never ticks a bank line.
- **Users, in order:** the Write page (receipts, payments and every form in `forms.ts`), then Part A's unrecorded items (`ledgersByMeaning`),
  then the bank import's Ask (the AI says "food delivery", the app finds the ledger).

### Measured before it ships

A list of phrases with the expected ledger in the test companies (made-up, in `test/`): "internet bill" → *Broadband Charges*,
"diesel for the van" → *Vehicle Running Expenses*, "CA fees" → *Professional Charges*, and Hindi and Hinglish forms ("chai nashta").
Count how often the field is filled correctly, and how often wrongly, with text only and with meaning. Ship only if it fills clearly more
fields and fills almost none wrongly. The model is chosen by the same test (it must handle Hindi words).

---

## Phases

| Phase | What | Needs |
|---|---|---|
| 0 | Payee words fix; the three Tally checks | Test company |
| 1 | Part A without AI: fixed nodes, resolvers, checker, review, apply, BRS proof | Phase 0 |
| 2 | Saved state, resume by fingerprint, carry forward, audit trail and export | Agreement on saved state and audit data |
| 3 | The agent for leftover items, behind "Ask the AI" | Agreement on what it may see; `Reader` tool use |
| 4 | Part B on the Write page, after the measurement | Ollama on the server |
| 5 | Part B in Part A and the bank import's Ask | Phases 3, 4 |

Phase 1 alone should save most of the time: lump sums, typos, duplicates, recurring items and pending cheques are all code.

## How we know it works

- **Replay test** before each phase ships: made-up months with the answers hidden; the right answer first, or in the top 3, per category.
- **In use**, per person, from the audit trail: share of high-confidence suggestions accepted unchanged (target 95% or more; below that,
  they drop to medium, as `trustOf` does now); time per unmatched item; items left unresolved; corrections made later to approved items.

## Decisions needed from the user

1. Saved state as described (fingerprint, row numbers, voucher GUIDs, decisions; no statement data). **Agreed.**
2. The audit trail keeping Tally's data (parties, bill numbers, amounts) per suggestion. **Agreed.**
3. The agent's exception: what it sends, only on "Ask the AI". **Agreed 15 Dec 2026, as planned; Claude and Groq only.**
4. New dependencies: `@langchain/langgraph` (with `@langchain/core`) **agreed and added**; `sqlite-vec` (a native SQLite extension, built per platform) **agreed 15 Dec 2026 and added**.

## To verify while building

- `node:sqlite` loading an extension (`allowExtension`, `loadExtension`) on Node 26, in the Docker image and on Windows.
- `@langchain/langgraph` current API for `interrupt`, `Send` (fan-out) and a custom checkpointer.
- Each provider's tool-use API (Claude, Groq) from its current docs; Ollama's embedding endpoint and a small multilingual model.

## As built (Part A, phase 1)

- `server/reconcile/match.ts`: exact matching (a shared number within 10 days, else amount and direction within 3 days, unique both ways; one on the
  very same day wins; same-day twins pair in order), typing slips, duplicates, pending, lump sums against open bills (up to 4 of the first 12, exact,
  less TDS of 1, 2 or 10% to within ₹1, or up to ₹1 short), part payments, and `brsOf`, the reconciliation statement. Plain functions, no LangGraph.
- `server/reconcile/graph.ts`: the LangGraph graph. `exact` → one `resolve` branch per item left (`Send`) → `check` → `review` (`interrupt`) →
  `close` (`interrupt`, with what was posted). The checker drops any proposal the books do not bear out (a ledger not in the company, a bill not
  open or with less due, bills over the amount, an entry not in Tally, two lines clearing one entry), and an entry a line already points at is not
  shown again as missing from the statement.
- **Saved state differs from the plan:** no custom checkpointer. The graph's state lives in memory (`MemorySaver`) and holds the statement only
  while the run is open; the database keeps `recon_runs` (the fingerprint, which is a SHA-256 of the rows sent to the server, since the file's bytes
  never leave the browser, and the period) and `recon_trail` (each suggestion with its evidence, each decision, each outcome; only added to).
  Resuming = choosing the same file again: the fixed steps run again on it, which give the same items, and the last decision on each is shown.
  Entries left pending in a closed run of the same bank ledger are looked for in the next statement (by GUID).
- `server/reconcile/routes.ts`: `/api/reconcile/start`, `review`, `close`, `trail`. Reads Tally only; per person, like the bank import.
- **The page differs from the plan:** at first not a page of its own but "Reconcile with Tally" on the Bank import page, once a statement reads cleanly, so the
  file, its password and its columns are handled once (`web/src/Reconcile.tsx`). Now also **Reconcile** in the sidebar: the same component as the
  Bank import page with `reconcile` set (`BankImport.tsx`), so the same ledger, file, password and column steps, then straight to reconciling. Groups: Suggested, Not sure, In Tally not on the statement, Matched
  (accepted unless unticked). New vouchers are posted from there through `/api/entries` (prepare, approval naming the company, one at a time, stop at
  the first not confirmed). Corrections and deletions were at first listed for the person to do in Tally; now they are applied too (see "As built
  (corrections and deletions)"). The statement's proof is shown as decisions change.
- Tested in `test/reconcile.test.ts` (match functions, the statement, and a whole month through the web service on the pretend Tally).
- **Tally checks (R31):** the Bank Date is `bankersdate` on the bank line's details, already in the voucher reads, so no new read was needed. Setting it is a
  change of the voucher (the whole voucher, R21), so it rides on the existing change path: `EntryMessage.bankDate`, written by `writeEntry`, checked in
  `entries.ts`, carried by `openVoucher` so later changes keep it, compared on read-back. Reconcile sets it on accepted matches that lack it, in the same
  approval as the new vouchers; a voucher the change form cannot open (contras, cheques, other types) is listed to set in Tally. Open bills needed no
  new request: one Bills Receivable or Payable read gives every party's bills with what is due on the date. Since `catalog.ts` changed, the desktop
  connector needs a new build (its catalogue stamp).

## As built (Part A, phase 2)

- **Saving part-way:** "Save and finish later" sends the choices made so far to `/api/reconcile/save`, which adds them to the trail without moving
  the graph on; nothing goes to Tally. Leaving with "Back to the lines" saves too. Choosing the same file again puts back each saved choice that still
  fits (`savedChoices` in `server/reconcile/trail.ts`): a rejection or "leave for later" always, a proposal only if the app offers it now or it is a
  new voucher on a line still not in Tally with a ledger that still exists, and never on an item whose last word is posted or matched, so a line can
  not be posted twice. Everything put back goes through prepare and approval again.
- **The trail adds only what is new** (`trailFor`): a suggestion that differs from the last one for that item, a choice that differs from the last
  choice or follows a new suggestion, and every outcome. Saving twice, or reviewing after a save, repeats nothing.
- **Earlier runs:** `/api/reconcile/runs` lists a bank ledger's runs, newest first, each with the last word on its items. The Bank import page shows
  them under the bank ledger, before a file is chosen, each with its audit trail as a spreadsheet. `/api/reconcile/trail` names the Tally entries and
  ledgers it points at as Tally has them now (or says it could not read Tally); statement lines appear by row number only, since the statement is not kept.
- **The auditor's file:** "Download for the auditor" on the done screen writes the statement, the reconciliation figures (as reviewed, before anything
  was sent), each item's suggestion, reason, decision and what Tally confirmed. It is made in the browser from the file there; the server never gets it.
  Cells that a spreadsheet would run as a formula are written as text.
- **Confidence from the person's record** (`recordOf`, `lowered`): for each way of finding, how often a suggestion called likely was accepted as it was
  in closed runs (exact matches and items left for later do not count). At 20 or more and under 95% kept, the checker calls such suggestions "Check"
  and says why. The Bank import page shows the overall share.
- Not done from the plan: our own checkpointer (the graph's memory is still `MemorySaver`; resuming works from the saved trail instead, see phase 1).

## As built (Part A, phase 3: the agent)

- **When:** only for statement lines left "Not sure", only when the person presses "Ask <provider> about these N lines" (at most 20 a press), with the
  provider and key chosen in Settings. The box says what is sent before anything is. Only Claude and Groq are offered: a `Reader` has `agent` only
  if it uses tools reliably; with the local model the page says to choose one of them.
- **What is sent** (agreed): the line's date, direction and amount, its narration with long numbers hidden (`masked`, at most 300 characters), and what
  the tools return when the AI asks. Nothing else: no other lines, no balances, no bank ledger name.
- **Tools** (`server/reconcile/agent.ts`, all read-only over what the run already loaded, never Tally): `find_ledgers`, `past_choices`, `open_bills`,
  `bill_combinations` (all arithmetic, as the lump-sum resolver), `entries_near` (within 5% and 10 days, not claimed by another line, by id), and
  `answer`. `ledgers_by_meaning` waits for Part B.
- **The loop** is its own small LangGraph graph (`think` ⇄ `tools`), the order fixed in code: at most 6 tool calls, 60 seconds, and one reminder to
  answer if a turn ends without a call. It ends with the `answer` tool: forcing a tool call is refused on Claude Opus 5.5, so the prompt asks for it.
  Claude's tools are strict; Groq's docs do not promise strict tools or parallel calls for GPT-OSS 120B, so neither is asked for, and every input is
  checked by the app anyway (`runTool`).
- **Its answer is not trusted** (`proposalOf`): a ledger must be one of the company's by exact name, an entry one `entries_near` showed, bills open for
  that party; their amounts come from `bill_combinations` or part of one bill, never from the AI; bills that do not add up become on account. Then the
  same checker as every proposal (`check` in graph.ts). Confidence is always low ("Unsure" on the page), nothing is ticked, and the reason shown is
  built from what the app checked ("Suggested by Claude Opus 5.5, checked by the app: …").
- **Audit trail:** the app's own verdict on the line first, then the agent's suggestion with method `agent:<provider>`, and as evidence the model, the
  tool names it used and the checked facts. Nothing the AI typed is kept: its tool inputs could hold narration words.
- **The run** keeps waiting for the review; the asked items replace the old ones in the graph's state (`amend`), so the review is recorded against them.
  A provider's limit or failure stops the rest of the press; what was answered is kept.
- **Connectors:** `claude.ts` follows the Claude API docs' manual loop (`messages.create` with tools, `stop_reason` checked); `groq.ts` follows
  console.groq.com/docs/tool-use (checked 15 Dec 2026). Tested with a scripted pretend AI (`test/agent.test.ts`) and in the practice app's pretend AI;
  **not yet run against the real Claude or Groq.**

## As built (Part B on the Write page, phase 4)

- **Off until measured.** On only when the server sets `TALLY_CRAFT_MEANING_MODEL` (and the local Ollama runs it: in the container, with
  `TALLY_CRAFT_LOCAL_AI=1`, which also downloads it) and sqlite-vec loads. Agreed 15 Dec 2026: built against a pretend Ollama, then measured on the
  server with `npm run measure-meaning <model>` before it is switched on for people. `bge-m3` (1.2 GB) is the first to measure: of the models in
  Ollama's library, it is the one whose page claims more than 100 languages; none of their pages lists Hindi, so the measurement decides.
- **What is embedded** (`textsOf` in `server/assistant/meaning.ts`): one text per ledger (its names and group) and stock item (names and stock group),
  and per expense or income ledger up to 20 distinct narrations of the last 12 months with numbers and symbols taken out; cancelled and optional
  vouchers, vouchers with a bank or cash ledger, and tax ledgers are left out, and the party or payable on the other side gets none. Embedded in parts of 16 on the server (`embed.ts`, Ollama's `/api/embed`), in the same one-at-a-time
  line as the local model's answers.
- **Where it is kept:** two plain tables in `data/tally-craft.db` (`meaning_sets`, `meaning_vectors`, migration 7): per person, company and model,
  the vectors as blobs with the GUID they belong to, never the text. sqlite-vec is loaded from its npm package's build for the platform and only its
  `vec_distance_cosine` is used, so the file opens, is copied each day and is read without it. A `vec0` virtual table was not used: a file holding one
  needs the extension to be backed up or opened, and a company has at most a few thousand rows to compare.
- **When it is made again:** in the background on a Write request, when the ledgers' GUIDs and AlterIDs changed, when vouchers were posted (at
  most every 5 minutes, see "measured with bge-m3" below), or the vectors are a week old; one
  build at a time per person and company; a failure is logged and text matching goes on. The first request in a company has no vectors yet.
- **How it is used:** after the AI answers, the ledger and item names it read are embedded (one request); a field is filled by meaning only when no
  record is called that (`matchNames` found nothing), the closest record the field can take is at least `FLOOR` close, and `LEAD` ahead of the next:
  "No ledger is called “tea and snacks”. Closest by meaning: Staff Welfare. Check it." Otherwise up to three are offered to choose from, or the
  field stays empty as before. `FLOOR` 0.6 and `LEAD` 0.05 were then confirmed by the measurement with bge-m3 (below).
- **What it was for, when nobody was named** (added 16 Dec 2026, from the meaning demo): "Paid 500 for petrol" comes back with no party and
  the narration "petrol", a fair reading of the prompt. For a receipt or payment whose party the AI left empty, the narration (numbers out,
  at most 80 characters: `narrationQuery`) is looked up too, and the closest ledger is filled in only as a suggestion: "You did not say who
  was paid. Closest by meaning to “petrol”: Vehicle Running Expenses. Check it." (bge-m3 on the demo company: 0.67, next 0.46). Several close:
  a choice; none: the old note. By meaning only, never text matching ("Rent for October" must not fill "October Sales"); never when the AI
  gave a party, never for the cash or bank side, journals or other voucher types; with meaning off, exactly as before.
- **The measurement** (`tools/measure-meaning.ts`, phrases in `test/meaning-phrases.ts`): 23 phrases with a ledger, English, Hinglish and Devanagari,
  and 5 with none, on a made-up company. It counts right, wrong and empty by text alone and with meaning for a range of floors and leads, prints the
  three closest for each phrase, and passes only with at least 5 more right than text alone and at most 1 wrong. Nothing is kept.
- **Not yet:** a page showing that vectors are being made, and phase 5 (reconciling's `ledgers_by_meaning` tool,
  the bank import's Ask).

## As built (Part B: measured with bge-m3, and two fixes, 15 Dec 2026)

- **Measured:** `tools/measure-meaning.ts` with bge-m3 passed, 19 right and 1 wrong with `FLOOR` 0.60 and `LEAD` 0.05, against 5 right by text
  alone. Those stay: they were the best balance. But on demo books shaped like real ones (16 ledgers of an ordinary company, narrations on
  Journal vouchers: Dr the expense, Cr "Expenses Payable"), only 2 or 3 of 13 phrases typed on Write came out right.
- **Why, and fix 1:** `textsOf` gave each narration to every ledger on the voucher but cash and bank, so the payable got "Tea and biscuits for
  staff" too, and "tea and snacks" scored Staff Welfare and Expenses Payable exactly the same (0.74): never picked, only "choose one". In real
  books most expense narrations are on vouchers against a supplier or a payable. Now a narration goes only to the voucher's ledgers under Tally's
  own expense and income groups (Sales Accounts, Purchase Accounts, Direct and Indirect Expenses, Direct and Indirect Incomes, and groups made under
  them: `Ledger.builtIn`, `REVENUE`). Parties, payables, loans, taxes and other balance sheet ledgers get only their names. On the same demo
  data: 12 of 13 right (16 of 17 with two more phrases), and the ones that should stay empty or ask ("gold coin", "income tax", "phone bill") did.
- **Fix 1b, the measurement:** its made-up vouchers had one line each, so it could not see this. Each now has a second line against "Expenses
  Payable" (Current Liabilities, added to `test/meaning-phrases.ts`), and `test/meaning.test.ts` checks the narration goes to Staff Welfare
  only and that "tea and snacks" does not tie with the payable (these fail on the old `textsOf`).
- **Fix 2, new vouchers:** the vectors were made again only when a ledger changed or after a week, so a narration just posted ("Zoom
  subscription for the team") was not used. The stored stamp now holds Tally's voucher counter too (`Company.vouchers`, AltVchId, 0 when
  missing, R26): when it moved, they are made again, at most once every `VOUCHERS_GAP_MS` (5 minutes), still one request at a time
  (`inTurn`). A build reads the last 12 months' vouchers and embeds every text: 40 ledgers and 35 texts took 7 seconds on one thread.

## As built (Part B in reconciling and the bank import, phase 5)

Off with phase 4's switch: nothing here runs unless `TALLY_CRAFT_MEANING_MODEL` is set and the measurement passed.
- **Reconciling** (`resolveLine` in `server/reconcile/graph.ts`): a line that the person's rules, past choices, names and keywords did not place is
  looked up by its payee words, or its narration without numbers when there are none (`queryOf`). The text is embedded by the local model when the
  run starts, kept only in the run's memory (`Loaded.meant`, scores by row), never written or sent to an AI. A clear lead gives a new receipt or
  payment to that ledger, method `meaning`, **always low confidence** ("Unsure", not ticked; open bills are still looked at as for any ledger);
  close ones become choices ("Close by meaning: …"). The evidence names only the ledger.
- **The agent** gets `ledgers_by_meaning` only for a line that has scores. It takes no input: it shows the ledgers the app looked up for that line,
  with how close each is, so the AI cannot choose what is looked up. This replaces the planned `ledgersByMeaning(text)`.
- **The bank import's Ask** (`placeKind` in `server/bank/ask.ts`): when no ledger fits the name the AI read (by name, in the narration, by its kind),
  the name is looked up by meaning: "The AI read this as expense "TEA STALL". Closest by meaning: Staff Welfare. Check it." Never ticked.
  "The only ledger of that kind" still comes first.
- **The practice app** has a pretend embedder (`tools/practice.ts`), so "kiraya" is suggested as Office Rent on the second reconcile of a file.

## As built (corrections and deletions)

- An accepted typing slip ("Correct Payment 11 to the bank's amount") and an accepted duplicate ("Delete Payment 13: entered twice") are now sent from
  the reconcile screen, in the same list and approval as new vouchers and Bank Dates (`web/src/Reconcile.tsx`). No new server code or catalogue request:
  each is the existing change or delete of a saved voucher (`changes.ts`, `posting.ts`), for the exact version read when Finish is pressed (its
  `target`), so it is refused if the voucher moved since, then approved and read back.
- A correction opens the voucher as the Change page does and changes only the amount, with the Bank Date the bank shows. Only receipts and payments of
  the simple kind the Change page opens, and not ones that settle bills (the bills would no longer add up): those say "Correct it in Tally" and why.
- A deletion is a `Delete` of that voucher; the approval warns that it cannot be brought back from here. Tally's own warning for a settled bill
  (R22) shows as with any delete.
- The trail records a corrected line as cleared and a deleted entry as posted, so neither comes back as a choice on the same file.
- Tested in `test/reconcile.test.ts` (both through the web service on the pretend Tally, read back) and tried in the practice app. Not yet tried on
  the real Tally.

## As built (Ask the AI after a provider's limit)

- Groq's free plan allows only a few lines a minute, so a run of 20 used to stop at the first limit. Now, when the provider names a wait of up to a
  minute (`MAX_WAIT` in `routes.ts`, from its `retry-after`), the reply carries it and the page counts it down, then asks about the lines not yet
  answered, until all are answered, two rounds in a row answer nothing, or the person presses "Stop asking". A longer wait is only said. Asking is
  a read: nothing in Tally is touched, and the rule against retrying writes is unchanged. Tested in `test/agent.test.ts`, tried in the practice app.


## As built (seeing each step, and the AI log)

- While reconciling, "What is happening" on the screen lists each step as it happens, with its time and how long it took: reading Tally, placing
  lines, reading open bills, looking up by meaning, then each node of the LangGraph workflow (exact matches, the rest, the checker, waiting for
  review; `graph.start` streams its updates to time them). For "Ask the AI", each line shows: asked, each turn of the AI (what it asked for, the
  tokens the provider counted), each tool with how many things it found, and the outcome after the app's check, or the limit it hit.
- How: the page sends a watch token with the request and reads `reconcile/live` every second until it ends (`server/reconcile/steps.ts`, kept in
  memory per desk for 30 minutes). Nothing is held open, so it works behind the site's proxy. The words the AI searched for are shown there only.
- Kept for audit: each step goes into `recon_steps` (migration 8) with the run: time, row, kind, step, tool, provider, model, count, ms, tokens and
  the app's own outcome. Never what the AI typed, the words it searched for or a narration. It is shown under each earlier run ("Steps"), as
  "AI activity" on the Activity page (the latest 300 AI steps in the company), and added to both auditor's files. Tested in `test/agent.test.ts`
  and the database test, tried in the practice app.

## As built (the graph by category)

- Each item left after the exact matches (a statement line, or an entry in Tally the statement does not show) is settled by its own LangGraph
  graph, `server/reconcile/categories/flow.ts`, one per item through `Send` from `graph.ts`:
  `party` (lines only) → `categorize` → the two most likely categories side by side → `arbitrate` → found: end; neither found: the next two
  (a loop back); none left: the party step's reason ("Tally will not take this date", "Close by meaning: …", nobody found).
- The categories, in their fixed order of precedence (`categories/index.ts`), each a chain of strategies built by `chain()` in `kit.ts` (one
  node per strategy, a conditional edge after each that stops at the first that finds something):

  | Category | Strategies, in order |
  |---|---|
  | Equal fits (`tie.ts`) | Several entries fit equally (the person chooses) |
  | Typing slip (`typo.ts`) | Two digits swapped → One digit different |
  | Settles bills (`bills.ts`) | Bills add up exactly → after TDS → after a round-off |
  | Part payment (`part.ts`) | Part of one open bill |
  | Not in Tally (`unrecorded.ts`) | On account to the party |
  | Entered twice (`duplicate.ts`, Tally side) | Same date → Dates close |
  | Not cleared yet (`pending.ts`, Tally side) | A cheque the bank has not cleared → Near the end of the month → Not on this statement: check it |
  | Who it is with (`party.ts`, before the categories) | What the bank import found → Closest by meaning |

- `categorize` keeps only the categories whose quick test (`possible`) says they could apply; ranking is the order of precedence, so the
  answer is the same as trying them one by one, and the same as the code before the split: `test/categories.test.ts` compares every item
  with the old code (`test/legacy/resolve.ts`, kept word for word) over 450 generated months (about 4,300 items), and was checked to fail
  when a strategy's wording or the order of precedence is changed. A change to a strategy must keep it passing, or change the oracle on purpose.
- Every item carries `found` (category, strategy, what was tried, rounds, time): shown under the reason ("Found by: Settles bills → Bills add
  up after TDS"), in the auditor's file, and as one live step per category ("Settles bills: 3 found: …", "Tried again", "Nothing found").
  It is not kept in the trail. The AI agent's answer drops it (`itemFrom`), and the agent still runs only when the person presses "Ask the AI".
- "How it decided" (closed until opened, under each item): the steps the item's graph took, in order. Why the exact match did not pair
  it, who it is with (each party strategy, found or why not), the categories that could apply and why the others were ruled out, every
  strategy run with what it found or why not (a strategy returns a sentence instead of an answer), which category was chosen and why, and
  the checker's word. `Found.trail` in `kit.ts`; test/categories-trail.test.ts. It names amounts, bills and parties, so it lives only in the
  run's memory and on screen: never in the database, the steps log or the auditor's file. A proposal the checker leaves out keeps its trail
  (`leftOut`) but no longer shows "Found by" or counts in the category steps.
- Cost: a couple of milliseconds per item for its graph. Measured with the pretend data: 1,200 items in about 3 s, 2,400 in about 7 s. The
  graph before this change took 26 s for 2,400, because every `Send` carried the whole run's work and LangGraph kept a copy per item; the
  branches now carry only a key to it (`works` in `graph.ts`). Items take turns (`inTurn`) with a pause between each, so a long statement
  never holds the server: another request waits at most about 0.15 s.
