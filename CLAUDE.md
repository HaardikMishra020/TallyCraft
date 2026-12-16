# Tally Craft

Web interface for TallyPrime. Tally holds the books. The app's only database, `data/tally-craft.db` (SQLite, `server/knowledge/`),
holds what the bank import learned, its rules, reconciliation runs, the vectors for finding ledgers by meaning, each person's Playground workflows, and on a server the accounts
(names, password hashes, invite hashes), nothing else.

Read `docs/TALLY_RULES.md` before touching anything that reaches Tally. It records assumptions that
turned out wrong, some of which froze Tally.

`docs/HANDOVER.md` has the structure, what is untested and what comes next. Keep it up to date when that changes.

- Only `server/tally/catalog.ts` may build Tally requests. Never guess a record type, field or filter:
  follow "Adding a new Tally request" in the rules first.
- All writes go through `server/posting.ts`: check, preview, approve, send once, read back.
- `server/vouchers.ts` lists what each voucher type may contain (`KINDS`), `server/masters.ts` checks ledgers and groups, and `server/stock.ts` checks inventory masters. Offer a new type only
  after it was saved and read back correctly in real Tally. A create request with an existing name silently changes that record, so never skip the name check.
- A change to a saved record goes through the same steps with a `target` (`server/changes.ts`). It is refused if the record moved since it was opened,
  or holds details the form cannot show. Never loosen that: Tally replaces lines as a whole, so anything not sent is lost.
- Never send a period with a ledger list: it hangs Tally (R23). Statements come from `server/statement.ts`.
- AI features may only fill in a form that the app already has (a voucher, a ledger or group, an inventory master, or the change, cancel or delete
  of a saved voucher or ledger). The person then checks it through the same `prepare` and approval. AI never approves, and never builds requests.
- The AI sees only the user's typed words and today's date. Do not send it ledgers, bills or balances without asking the user. The other things it
  may see, agreed with the user, only when the person presses Ask (`server/bank/ask.ts`): bank narrations the app could not place, with long numbers
  hidden, and a statement's heading row. And, agreed for reconciliation, only when the person presses "Ask the AI" for unsure lines
  (`server/reconcile/agent.ts`): each line's date, amount and narration with long numbers hidden, and what its read-only tools return (ledger
  names, open bills with amounts, nearby Tally entries, past choices for similar payee words). The button says this before anything is sent.
  The agent is offered only with Claude or Groq (a `Reader` with `agent`), may name only what a tool showed it, its answer is mapped and checked
  by the app (amounts are never the AI's), its confidence is always low, and nothing it typed is kept. The Playground's "Ask the AI" step (`server/playground/run.ts`) is this same agent, asked only after the page has said
  the same and the person chose to ask for that run; it keeps not even the steps. Each step it and the workflow take in Reconcile is
  kept in `recon_steps` (`server/reconcile/steps.ts`): times, tools, counts, tokens and the app's own outcome only. The words it searched for may
  be shown live on the screen, never kept.
- Never trust an AI answer. `server/assistant/drafts.ts` (receipts and payments) and `forms.ts` (everything else) keep a value only if the user
  wrote it, and match ledgers, items, groups, bills and saved vouchers locally. When unsure, leave the field empty and say why. Only the connectors in
  `server/assistant/` (`claude.ts`, `groq.ts`, `ollama.ts`) call an AI. The local one (`ollama.ts`) keeps everything on the server: its address comes
  only from the server setting `TALLY_CRAFT_OLLAMA_URL` and must be this machine. It takes one request at a time for the whole site and waits for a quiet server.
- Finding ledgers by meaning (`server/assistant/meaning.ts`, `embed.ts`) embeds Tally's ledger and item names and narrations with the embedding model
  in that same local Ollama (`TALLY_CRAFT_MEANING_MODEL`), never with Claude or Groq: they never leave the server, and only the vectors are stored
  (`meaning_vectors`, with GUIDs, no text). It is used only when no ledger is called what the person wrote, fills a field only as a suggestion
  ("Closest by meaning: … Check it.") above `FLOOR` and clearly ahead (`LEAD`), and is off unless the model is set, Ollama answers and sqlite-vec
  loads. Change `FLOOR` or `LEAD` only from what `npm run measure-meaning` shows with the real model. Reconciling and the bank import's Ask use it
  too: a bank line's payee words or narration (numbers out) are embedded by that same local model to look it up, never stored or sent to an AI,
  and a ledger found that way is always low confidence, so never ticked. The agent's `ledgers_by_meaning` tool only shows what the app looked up.
- Users bring their own AI key (the local model needs none). Use only the provider they chose, with its own key, at a fixed address. Never switch to another by itself.
  To add one, write a `Reader` and list it in `providers.ts`. Check the provider's current docs first.
- Bank import (`server/bank/`) only reads Tally and suggests. Each line the person approves goes through `/api/entries` like a typed entry, one at a time,
  stopping at the first that is not confirmed. Never post a line the person did not tick, never split a line into a guessed tax, and keep the statement in memory only.
  A statement file's password (`server/bank/locked.ts`) is used only in the browser to open the file: never send it, save it, log it, put it in a message
  or in the tab's saved work, and forget it once the file opens.
  Statements in tests are made up (`tools/bank-samples.ts`): never commit a real one.
- The bank import learns only from lines Tally confirmed: `/api/bank/learn` takes what was posted from the draft, never from the browser.
  The database keeps payee words, the chosen ledger, amount and day, and statement column headings;
  never statements, full narrations, references, balances, account
  numbers or keys. Decisions are only added (an undo is a new one), and knowledge is worked out from them (`learn.ts`). A schema change is a new
  step at the end of `MIGRATIONS` in `server/knowledge/db.ts`; never edit a released one. Only the person's own decisions or rules may tick a line,
  and only while their record of being kept is good (`trustOf`). The head start from past vouchers only reads Tally.
  Payee words of business words alone (`tooBroad` in `server/bank/payee.ts`) are never learned from, shared or made a rule.
  Shared knowledge (`server/knowledge/shared.ts`) is worked out from everyone's own on each read, never stored, and never ticks a line: it may hold
  only payee words with a kind of ledger, and statement headings with columns, never names, ledgers, amounts or companies.
- Bank reconciliation (`server/reconcile/`) only reads Tally and suggests; its order of steps is fixed in `graph.ts` and, for each item left after the
  exact matches, in `categories/flow.ts` (categories in a fixed order of precedence, each a chain of strategies), never chosen by an AI, and every
  proposal passes the checker before it is shown. A change to a strategy must keep `test/categories.test.ts` (the old code as oracle) passing, or
  change the oracle on purpose with the user's agreement. New vouchers go through `/api/entries` like the bank import's; Bank Dates, corrections of a typing
  slip and deletions of an entry made twice are the existing change or delete of that voucher, with its `target`, in the same approval. Its database tables keep the rows'
  fingerprint, row numbers, Tally GUIDs, decisions and Tally's own data as evidence (amounts only as they are, or would be, in Tally): never the
  statement's narrations, references, balances or account numbers. Saved choices come back only where they still fit (`trail.ts`), never on an item
  already posted or matched. The auditor's file with the statement in it is made in the browser, never on the server.
- Never add automatic retries to a write.
- Every open company can be posted to. The approval screen must always name the company. When testing on the real Tally, use only companies the user says are for testing.
- The browser tab keeps drafts across updates. A field added to `DraftView` needs a default in `whole()` in `web/src/work.ts`.
- If Tally behaves differently from `test/fake-tally.ts`, fix the fake first, then the code.
- On a server each person has their own desk in `server/app.ts` (connector, drafts, log, settings, key, knowledge). Never let one person's request reach
  another's: anything per person goes in `makeDesk`, and the owner alone manages people.
- Server mode reaches Tally only through the connector (`server/tally/relay.ts`, `connector/`). The connector accepts only what `fromRelay` in
  `catalog.ts` recognises, and never sends one request twice. A new request in the catalogue must pass `fromRelay` too: run `npm run test:connector`.
  The desktop connector (`connector-app/`) bundles only `connector/` and the catalogue check, never the rest of the app. A catalogue change
  needs a new build of it, since the site refuses an app with an older catalogue stamp.

Run `npm run check` and `npm test` after changes. `npm run build` then `npm start` runs the app. `npm run practice` runs it on a pretend Tally: use that for screens.
