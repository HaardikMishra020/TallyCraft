# Plan: a bank import that learns as it is used

Status, 12 Dec 2026: all 5 phases done (`server/knowledge/`, `server/bank/layouts.ts`, `server/signin.ts`, `web/src/Knowledge.tsx`, `test/knowledge.test.ts`,
`test/layouts.test.ts`, `test/accounts.test.ts`, `test/shared.test.ts`), tried on the pretend Tally. Not yet tried on the real Tally, a real bank's file or
the live site. Shared narration patterns were left out (see "Built in phase 5").
Builds on the bank import (`docs/BANK_IMPORT_PLAN.md`).

Built in phase 1, and where it differs from the design below:
- `data/tally-craft.db` with `users`, `books`, `decisions`, `rules` and `meta`. The schema version is SQLite's `user_version`; a newer file is refused.
- After posting, the page reports which drafts were which lines (`POST /api/bank/learn`). The server learns only from drafts in the state
  `posted`, takes the type, ledger, amount and date from the draft, and checks the narration matches. A draft is learned once.
- Matches are not stored: `learn.ts` works them out from the decisions on every read, so there is no rebuild command and nothing can drift.
- Each newer decision for the same words also makes older ones count 0.85 times as much, so a change of mind wins in a few choices.
  With that, the most a match can reach is about 0.88, so the levels are: **suggested** from 0.6 with a lead of 0.15 over the next ledger,
  **ticked** from 0.7 with the same ledger chosen the last 3 times. Any correction breaks the run, so the line is not ticked again until 3 more.
- Guesses from names and keywords are no longer ticked; a button ticks them all after reading. Rules and sure learned lines come ticked.
- After posting, the page reads the statement again, so the other lines use what was just learned at once.
- Rules moved from `data/bank-rules.json` into the database on first start (the file is left as it was).

Built in phase 2:
- **Head start** (`POST /api/bank/history`, a button on Bank import while nothing is learned, and on the Knowledge page): the bank ledger's
  receipts, payments and contras of the last year with exactly one other ledger. Each counts half, fades from its own date, and is learned once
  (`draft_id` = `tally:<voucher guid>`). An entry that was posted from a statement and learned then is not counted again (migration 2 added `entry_date`).
- **Only one ledger ever chosen** for some words is always suggested (never ticked), however weak, with "Your past entry in Tally used this…"
  when it came from Tally. "Asks you" is kept for words where different ledgers were chosen.
- **Level 3** (`trustOf` in `learn.ts`): of the latest 20 posted lines the app was sure of (by rule or by learning, ticked or not; migration 2
  added `sure_enough`), more than 1 in 10 changed (from at least 5) stops ticking for that kind, with the reason on each line. All 20 kept
  lets learned lines tick after 2 choices in a row. Name and keyword guesses never tick, as before.
- **Amount and day** (`fit`): an amount within 10% of the usual one (+0.05), on the usual day of the month (+0.03), or under a third or over
  three times the usual (−0.1). They only move how sure it is; a run of the same choice is still needed to tick. The reason shows on the line.
- **What it learned** page: head start, how each way of suggesting fared, the payees it knows with how sure and what happens next time,
  rules, recent learning with Undo and Restore, Forget for one payee, and Start fresh (with a confirmation). Forgetting is only undo decisions,
  so everything can be put back. Pinning and switching off a match are done with a rule or Forget.

Built in phase 3:
- **Layouts** (`server/bank/layouts.ts`, migration 3 adds `layouts`): the heading row's words, in order, are the fingerprint. A layout is saved
  for the person (not per company) only when a statement read with it had no unreadable rows and its balance added up, so a wrong mapping is
  not kept. Each clean read counts once; a second read of the same file after posting does not.
- **Starting layouts** for the five sample banks (HDFC, SBI, ICICI, Axis, Kotak) live in code, not the database. A file matching one says
  "This looks like a … download"; once it reads cleanly it becomes the person's, marked as started from the app's.
- **Which bank:** the person's own layout's bank, else one bank named in the rows above the headings (by name or IFSC code), else the bank in the
  Tally ledger's name. Shown with where it came from, and the person can change it; the choice is kept with the layout. Twenty Indian banks are known.
- **The AI proposing columns** (`POST /api/bank/columns`, a button for a layout the app does not know): only the heading row is sent. Its answer is
  kept only for columns of that heading, each used once, and the person checks the columns against the rows before reading.
- A file with the person's own layout skips the column step ("Change the columns" opens it). Columns are no longer kept in the browser.
- What it learned lists the layouts with their columns and how many statements read cleanly, with Delete.
- Not done: date order and sign style per layout (the reader still works them out from the rows), and sharing layouts (done in phase 5).

## Goal

Every line a person confirms teaches the app something, so the next statement needs less of their time. Three kinds of knowledge grow:

| Kind | Example | Belongs to |
| --- | --- | --- |
| **Your matches** | "SHARMA TRADERS", money in → Receipt from Sharma Traders. Rent of about ₹25,000 near the 1st each month → Office Rent | One person in one Tally company |
| **Bank layouts** | HDFC's `.xls`: heading on row 21, dd/mm/yy dates, separate withdrawal and deposit columns, summary at the bottom | Everyone (shared) |
| **Narration patterns and merchants** | In HDFC's "NEFT CR-…" the payee is the third part. "AMAZON PAY" and "SWIGGY" are usually expenses | Everyone (shared, no names of whose books) |

The rule that never changes: the app only suggests. Lines it is sure about come ticked, and the person still checks and approves.
Nothing reaches Tally without that approval, and nothing learned can post by itself.

## Decided with Haardik, 12 Dec 2026

1. **Storage:** one SQLite file, using `node:sqlite`, which is built into Node 26 (checked: SQLite 3.54.1; the Docker image is `node:26-slim`).
   This ends the "no database" rule for learned knowledge and accounts only. Tally still holds the books.
2. **Whose knowledge:** a real account for each person. Matches belong to the pair **person + Tally company**, since one person may keep
   books for several companies where the same narration means different things.
3. **Shared:** bank layouts, narration patterns and common merchants.
4. **Sure lines:** come ticked. The person approves the batch.
5. **What teaches it:** a line posted to Tally, and a suggestion the person corrected. A line left unticked teaches nothing.
6. **Head start:** before the first import, it learns from the bank ledger's past receipts, payments and contras in Tally (reading only).
7. **Seeing it:** a Knowledge page lists what was learned, how sure it is and why, and lets the person change, delete or undo it.
8. **AI:** still asked only on request for lines nothing else could place. It may also propose the columns of a bank layout seen for the
   first time, from the heading row alone.
9. **Amounts and timing:** used only to raise or lower how sure a match is. No warnings about unusual amounts.
10. **What is kept:** the learned words (the payee part of a narration), the decision, the amount and the day. Never whole statements,
    full narrations, balances, references or account numbers.
11. **Which bank:** detected from the file and shown. The person can correct it, and the correction teaches the layout.
12. **Where:** the laptop version and the server version each have their own file. Nothing is copied between them.

## How it learns: the loop

```
  statement ──► read with the bank's layout ──► suggest each line ──► person checks, corrects, approves ──► posted
       ▲                (layout knowledge)        (match knowledge)                 │
       │                                                                            ▼
       └───────── knowledge is worked out again ◄──────── decision log (only ever added to)
```

1. **Decisions are the source of truth.** Each posted or corrected line adds one row to a decision log. Nothing is ever changed in it;
   an undo is a new row that cancels an older one.
2. **Knowledge is derived.** Matches, layouts and patterns are counts worked out from the log. They can be rebuilt from it at any time,
   which also makes every number on the Knowledge page explainable ("confirmed 7 times, corrected once, last on 3 Nov").
3. **Knowledge feeds the next suggestion,** whose outcome is the next decision.

### Why it is recursive

The same loop runs at three levels, each feeding the one below:

- **Level 1, lines:** decisions → matches → suggestions → decisions.
- **Level 2, structure:** each confirmed match also shows which part of the narration held the payee. That teaches the bank's narration
  pattern, which picks better payee words next time, which makes better matches. Confirmed column mappings teach the bank's layout the same way.
- **Level 3, the app judging itself:** for each way of suggesting (your rule, a learned match, a name match, a keyword, a shared merchant, the AI),
  the app counts how often its ticked lines were then corrected, separately for each person and company. A way that keeps being corrected
  must be surer before it ticks again; one that is always right ticks a little sooner. So the app learns how far to trust its own knowledge.

## Confidence

Each match keeps a weighted count of confirmations and corrections. Old decisions fade: a decision's weight halves every 180 days.

```
sure = (confirmed + 1) / (confirmed + corrected + 2)
```

- A new match starts at one half, and one correction weighs as much as one confirmation.
- **Ticked:** sure ≥ 0.7, the same ledger chosen the last 3 times, and (from phase 2) the way it was found has a low correction rate (level 3).
- **Suggested, not ticked:** sure ≥ 0.6.
- **Needs you:** anything less, or two matches that come close.
- **Amount and day** (decision 9): an amount within 10% of the usual one, or on the usual day of the month, adds a little; a very different amount takes a little away.
  Never enough on their own to tick a line.
- **Shared knowledge never ticks a line.** A merchant learned from others can only suggest; your own decisions are needed to tick.
- **Corrections hit at once:** the corrected match drops below the tick level until it is confirmed again.
- Duplicate checks, the balance check and Education-mode dates still block a line whatever the knowledge says.

### Order of suggestions

1. Your saved rules (today's `data/bank-rules.json`, moved into the database as pinned matches)
2. Your learned matches, then the head start from Tally's past vouchers (which count half)
3. Name matching and keywords, as today
4. Shared merchants (suggest only)
5. The AI, on request

## Bank layouts

- **Fingerprint:** the heading row's cleaned-up words, in order, make the layout's fingerprint. The same bank can have several layouts.
- **Detecting the bank:** from the fingerprint, the title rows (a bank's name, an IFSC prefix such as `HDFC0`) and the narration style. The page
  shows "HDFC Bank, layout seen 14 times" and lets the person change it.
- **Unknown layout:** guessed locally as today. If the guess is unsure and the person asks, the AI gets **only the heading row** and proposes which
  column is which. The person confirms the columns before anything is read.
- A confirmed layout is used straight away by that person. It becomes shared once **3 different people** have confirmed the same mapping,
  so one person cannot teach everyone a wrong layout.
- Built-in layouts for the six sample banks are loaded at the start, marked as built in.

## Narration patterns and merchants

- **Patterns:** for each bank and channel (NEFT, UPI, IMPS, POS, ACH, cheque), the app records which part of the narration held the words that
  matched the confirmed ledger. The pattern with the most confirmations picks the payee words next time; today's `ruleWordsOf` is the fallback.
- **Merchants:** a payee word becomes a shared merchant only when **at least 3 people in different companies** posted it to the same kind of
  ledger (expense, income, bank charges, and so on). Names that appear in many unrelated companies are businesses like Amazon, not anyone's
  private customer. Only the words and the kind are shared, never whose books, amounts or ledger names.
  A shared merchant suggests a ledger of that kind in your own company; you confirm it.
- Contributors are counted with a salted hash, so the shared tables never hold who taught them.
- The owner can remove a shared layout, pattern or merchant.

Built in phase 5 (`server/knowledge/shared.ts`, migration 5), and where it differs:
- **Nothing shared is stored.** Shared layouts and payees are worked out on each read from everyone's own layouts and decisions, so there are no
  shared or contributor tables and no salted hashes: nothing shared can name anyone, and removing a person takes their part with them
  (the plan said shared facts would stay). Migration 5 adds only the kind of ledger to each decision and the owner's removals (`shared_removed`).
- **The kind of ledger** comes from Tally's own group (Sundry Creditors → party, Indirect Expenses → expense, Duties & Taxes → tax...), with the
  ledger's name telling bank charges, salary and interest apart. Decisions learned before phase 5 have no kind and are not shared.
- **A layout** is shared once 3 people read a statement cleanly with the same headings and the same columns; the bank is the one most of them chose.
  Bank import offers it after the person's own and before the built-in ones ("3 people on this site read statements with these headings…"). Once a
  statement reads cleanly with it, it is that person's own.
- **Payee words** are shared once 3 people, in 3 companies, posted them to the same kind of ledger, and at least 3 in 4 of the people who used those
  words agree. They are used only on lines nothing else placed (rules, own learning, names, bank words, cash and transfers), placed on a ledger of
  that kind as an AI answer is (only when one ledger clearly fits), marked "Shared: check" and never ticked.
- **Who sees it:** everyone gets shared suggestions on their imports; only the owner sees the full list (What it learned → Shared on this site),
  with Remove and Put back. Removing stops it being suggested to anyone and leaves people's own knowledge alone.
- **Not built: narration patterns.** `ruleWordsOf` already picks the payee part of NEFT, UPI and IMPS narrations, and with no real statements
  there is nothing to show where it goes wrong. Worth building when real files show it picking the wrong part.
- On the laptop there is one person, so nothing is shared.

## The database

One file: `data/tally-craft.db` on the laptop, `/data/tally-craft.db` on the server. WAL mode, one writer (the app).

| Table | Holds | Scope |
| --- | --- | --- |
| `users` | name, sign-in name, password hash | server; the laptop has one built-in user |
| `books` | a person + a Tally company (GUID and name) | private |
| `decisions` | book, when, how (posted, corrected, history, undo), bank, channel, payee words, money in or out, voucher type, ledger GUID and name, amount, day of month, what was suggested and how | private, only added to |
| (matches) | not a table: worked out from decisions when needed (`learn.ts`). Pinned or switched-off matches from the Knowledge page will be decisions too | private |
| `method_stats` | per book and way of suggesting: ticked and later corrected, ticked and confirmed | private (level 3) |
| `banks` | code, name, detection hints | shared |
| `layouts` | fingerprint, bank, column mapping by heading, date order, sign style, confirmations, contributors, built in / AI / people | shared once 3 people confirm; private before |
| `patterns` | bank, channel, which part holds the payee, confirmations, contributors | shared |
| `merchants` | payee words, kind, counts by kind, contributors | shared |
| `contributors` | salted hash of a user, the shared fact | shared, no names |
| `meta` | schema version | |

- Statements, full narrations, balances, references, account numbers and AI keys are never stored in it. AI keys stay in files, one folder per person.
- A small `server/knowledge/db.ts` opens the file, runs numbered migrations, and holds the prepared statements. No ORM.
- **Backups:** the server writes a copy each night with `VACUUM INTO` to `data/backups/`, keeping 14 days. The laptop keeps the last 3 copies.
- **Nothing derived is stored,** so there is nothing to rebuild: knowledge is worked out from `decisions` on every read.
- The decision log is written only after Tally confirms a post (for posted lines), or when the person corrects a line and then approves the batch.
  A line corrected but never approved teaches nothing, so idle clicking does not train it.

## Accounts (server mode)

Built in phase 4 (`server/signin.ts`, `server/app.ts`, migration 4), and where it differs:
- **The connector did not change.** It already sends its pairing code with every request; the site finds whose pairing it is
  (`Relay.owns`). No new connector build, and `npm run test:connector` passes as before.
- **A desk per person** in `server/app.ts`: their own connector link (so their own Tally), drafts, approval log, settings, AI key and the
  bank import's knowledge (`Knowledge.as(user)`). The owner (user 1) keeps the files used before accounts, so an existing site carries on;
  everyone else's are in `data/people/<id>/`. Server settings for keys (`TALLY_CRAFT_GROQ_KEY`) apply to the owner only.
- **The owner signs in as "owner"** with the existing password, still kept in `data/sign-in`, so `npm run set-password` on the server can always reset it.
  Other people's password hashes are in the database.
- **Invites:** Settings → People → Invite someone gives a link that works once, for 7 days; only its hash is kept. The person chooses a sign-in name
  (small letters, digits, `.`, `-`, `_`) and a password. Pending invites can be cancelled.
- **Removing** someone (type their name to confirm) signs them out everywhere, refuses their connector, deletes `data/people/<id>/` and
  everything the bank import learned for them. Nothing of anyone else's is touched.
- **Wrong passwords:** 8 for one name in 15 minutes holds that name; 40 in all holds everyone (behind a proxy everyone has one address).
  A wrong name and a wrong password get the same answer.
- Not done: changing a sign-in name, the owner handing over ownership, and showing people's activity to the owner (deliberately not).

The design before phase 4:

- People get accounts from the owner (invite link). There is no open sign-up.
- Each person has their own password, sessions, settings, AI key and **their own connector pairing**, so each reaches their own Tally.
- The laptop version keeps working without accounts: it has one built-in person.
- The owner can see accounts and remove them. Removing a person deletes their private knowledge; what they helped share stays, without their name.

## The Knowledge page

- **Matches:** per company, each payee → ledger, type, how sure, counts, usual amount, last used. Change the ledger, pin it (a rule), switch it off,
  or delete it. Each change is a decision, so it can be undone.
- **Recent learning:** the last decisions, each with **Undo**.
- **Layouts:** banks and layouts this person used, with their mappings, and whether they are shared.
- **How it is doing:** per import, how many lines came ticked, how many of those were corrected, and how many needed the person. This is how
  "it gets better as it is used" is checked, rather than claimed.
- **Start fresh:** delete all knowledge for one company (with confirmation).

## Phases

Each phase ends with tests, the practice app and the samples, then the real Tally on ZZ test companies only.

1. **(Done.) Database and the learning core, on the laptop.** `node:sqlite`, migrations, backups. Decisions from posted and corrected lines, matches,
   confidence, ticking. Rules move from `bank-rules.json` into the database. The `CLAUDE.md` rule about databases is changed to say exactly what may be stored.
2. **Knowledge page and the head start** from Tally's past vouchers. Level 3: correction rates per way of suggesting, and amount and day. (Done.)
3. **Bank layouts:** fingerprints, bank detection, the AI proposing columns from the heading row, layouts remembered in the database instead of the browser. (Done.)
4. **Accounts on the server:** invites, per-person sign-in, settings, AI key and connector pairing; knowledge per person + company. (Done, without a connector change.)
   The connector and relay change, so `npm run test:connector` and a new connector build are needed.
5. **Shared knowledge:** promotion of layouts, patterns and merchants after 3 people, owner removal, salted contributor counts.

## Tests

- A run of made-up imports where the same person corrects lines: after the first import a corrected line is suggested correctly, after three it is
  ticked, after one more correction it is no longer ticked.
- Decay: a match confirmed long ago is no longer sure enough to tick.
- Level 3: a way of suggesting that keeps being corrected stops ticking.
- Two companies of one person, and two people, never see each other's matches.
- A layout or merchant confirmed by 2 people stays private; by 3 people in different companies it is shared, and the shared tables hold no user names.
- The decision log holds no full narration, balance, reference or long number.
- Rebuilding from the log gives the same matches.
- Nothing is learned from a line that failed to post, or from a correction that was never approved.
- A ticked line still goes through prepare and approval, and Education-mode dates and duplicates still block.
- Migrations run on an empty file and on one from the previous version.

## Risks

- **A wrong match learned early** gets ticked often. Protected by: 3 confirmations to tick, corrections hitting at once, level 3, and the Knowledge page.
- **Someone teaching shared knowledge on purpose:** 3 different people needed, shared knowledge never ticks, the owner can remove it.
- **Private names leaking into shared tables:** only words seen in 3 unrelated companies, never amounts or ledgers, and tests that check it.
- **A lost or broken database:** nightly copies, and Tally still has the books; only the learning is lost.
- **Accounts are a large change** to sign-in and the connector. They are kept to phase 4 so the learning can be built and checked on the laptop first.

## Still open (defaults used until decided)

- How many people must confirm before something is shared: 3.
- How fast old decisions fade: half weight after 180 days.
- Who may create accounts: only the owner, by invite.
- Whether a person can see the shared knowledge others built: only the parts used on their own imports.
