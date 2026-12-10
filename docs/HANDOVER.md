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
- No database. Only an approval log, settings and the encrypted key are kept
- Internal use on one computer. Cloud AI now, perhaps local AI later
- Users bring their own AI key. The AI gets only the typed words and today's date
- Only companies in `config.json` can be written to. Test only on a sample company
- What was learned about Tally is the basis of the app, so a past mistake is never repeated
- The rupee-note design: lavender for money in, blue for money out, white for the rest

## How it fits together

```
Browser (web/src, React)
   |  /api, with a token made at each start
server/app.ts          addresses, settings, security checks
   |-- server/assistant/   words -> draft form. Cannot post
   |-- server/posting.ts   check, preview, approve, send once, read back
   |       uses entries.ts, vouchers.ts, masters.ts, changes.ts
   |-- server/statement.ts  adds up a ledger's vouchers
   |
server/tally/client.ts     replies -> plain records
server/tally/catalog.ts    the only place that builds requests
server/tally/transport.ts  one request at a time, stops when Tally freezes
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
| Companies | `web/src/Companies.tsx` |
| Pages, menu and keys | `web/src/main.tsx`, `web/src/keys.tsx` |
| Unfinished work kept in the tab | `web/src/work.ts` |
| An AI provider | Write a `Reader`, then list it in `server/assistant/providers.ts` |

Amounts are whole paise everywhere. As in Tally, a debit is negative and a credit is positive. Dates are `YYYYMMDD`.

Node runs the server's TypeScript directly, so there is no server build. Restart `npm start` after a server change, and run `npm run build` after a web change.

## Testing

- `npm test` has 114 tests on `test/fake-tally.ts`, which copies what the real Tally did, failures included. Tests named R1, R2 and so on hold the matching rule.
- `npm run practice` is for screens. It can lose replies, freeze or add a company on demand; see the top of `tools/practice.ts`.
- `tools/tally-test.mjs` tries requests on the real Tally. Use `write` only on a sample company.
- The screens have no automated tests. Open them by hand after a change, on a wide screen and at phone width.

**Tried on the real Tally:** creating, editing and deleting every type offered; cancelling a receipt; editing a ledger; statements compared with Tally's balances.

**Not tried on the real Tally:** editing a ledger with opening bills; picking up a company that is opened or created while the app runs; a licensed
Tally (only Education mode was used); books with thousands of vouchers; vouchers with cost centres, batches or other currencies.

## Easy mistakes

- **A request Tally does not know can freeze it for everyone.** Never guess. A list of ledgers with a period did the same.
- **"Success" from Tally does not mean saved.** Judge by the counts, then read the record back.
- **Creating a ledger that exists overwrites it.** The name check must stay.
- **An edit replaces all lines.** Anything the form cannot show would be lost, so such vouchers are refused. Do not loosen this.
- **Education mode reads most dates as blank**, even in filters.
- **The tab keeps drafts across updates.** After adding a field to `DraftView`, give it a default in `whole()` in `web/src/work.ts`. Forgetting this once left a page blank.

## What is left

**Waiting for the owner's decision:** an "Allow entries" switch on the Companies screen, instead of editing `config.json`. It was offered, not agreed.

**Next, in the suggested order.** Anything that saves to Tally has to be tried on a sample company first.

1. Money owed: bills receivable and payable, with what is overdue
2. Smarter voucher forms: list only suitable parties in sales and purchases, use the voucher number as the bill reference, warn when stock would go below zero
3. A fuller ledger form: address, state, GSTIN, PAN, bank details, and a warning when opening balances do not match
4. Stock items, units and godowns. Read R15 first: a unit froze Tally
5. Reports: dashboard, Balance Sheet, Profit & Loss, Trial Balance, cash and bank book, stock summary
6. Later: optional and post-dated vouchers, dispatch details, e-Way Bill, bank reconciliation, print and export

**Not possible, as far as Tally's documents show:** opening or creating a company from the app (R25).

**Not started on purpose:** automatic GST. Tally saves tax exactly as sent, even when wrong (R14), so the rules must be agreed and tested first.

### Left in the sample company by testing

Vastrado still holds ledgers `ZZ V Cust`, `ZZ V Purch`, `ZZ V Sales`, `ZZ V Supp`, `ZZ API TEST 06F33A Expense` and `ZZ API TEST 06F33A Supplier`, group `ZZ V Grp`,
stock item `ZZ V Item2` and unit `zvc`. Some are held by failed test imports. In Tally, press Alt+O, open Exceptions and clear those first. Then they can be deleted.
