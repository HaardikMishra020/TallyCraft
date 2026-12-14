# Plan: importing bank statements

Status, 12 Dec 2026: phase 1 done on the pretend Tally (page **Bank import**, `server/bank/`, `web/src/BankImport.tsx`, `test/bank.test.ts`).
Not yet tried on the real Tally or with a real bank's file. Phases 2 and 3 not started.
The import that learns as it is used is planned in `docs/LEARNING_PLAN.md`.

Decided with Haardik on 12 Dec 2026:
- Many banks, starting with the most common download: Excel (`.xls`, `.xlsx`) and CSV. Made-up samples of six layouts are in `test/bank-samples/`
  (`node tools/bank-samples.ts` writes them): HDFC-style `.xls`, SBI-style text saved as `.xls`, ICICI-style `.xlsx` with Excel dates, Axis-style CSV,
  Kotak-style CSV (newest first, one amount with Dr/Cr) and a plain signed-amount CSV.
- The first version is tried with 50 to 100 lines. The samples have 79. One approval posts at most 100 lines.
- GST on bank charges: a statement line is never split, since splitting means guessing the rate. A line naming IGST, CGST or SGST goes to an input
  ledger of that tax under Duties & Taxes if there is one, with a note that it is input tax only if the bank's GST invoice shows the company's GSTIN.
  Otherwise, and for a line that says only "GST", it goes to Bank Charges. Banks usually show the charge and its GST as two lines, so each lands right.
- The AI may help with lines the app could not place, only when the person presses the button. It is sent only those narrations, with long numbers hidden.
  Its answer is a suggestion: the name it gives must be in the narration, the ledger is matched here, and the line is left unticked for the person.
- One owner uses it for now.

Changed from the plan below: the column layout is remembered in the browser (not in `data/`); rules are in `data/tally-craft.db` (moved there from `data/bank-rules.json` by the learning work); files with
a password are not opened (the person saves a copy without it); SheetJS 0.20.3 is kept in `vendor/` so a build does not depend on its website.

## Goal

A person picks a bank statement file (Excel or CSV first, PDF later). Tally Craft turns each line into a suggested voucher in the books:
a Receipt, Payment or Contra against the chosen bank ledger, with a suggested counter ledger. The person checks every line in one grid,
fixes what is wrong, and approves. Each approved line is posted through the same steps as a typed entry. Lines already in Tally are found
and left alone, so nothing is entered twice.

Not in this plan: reconciling existing vouchers (setting their bank date), scanned PDFs, other currencies.

## How statements and Tally fit together

Each bank account is a ledger under **Bank Accounts**. Every statement line is money in or out of that ledger, so it becomes a voucher with
the bank on one side and a counter ledger on the other.

| Statement line | Voucher | Counter ledger |
| --- | --- | --- |
| Money in from a customer (NEFT, UPI, IMPS, cheque) | Receipt | The customer (Sundry Debtors), against their bill if known |
| Money out to a supplier | Payment | The supplier (Sundry Creditors) |
| Salary, rent, electricity and other costs | Payment | An expense ledger |
| Bank charges, GST on charges | Payment | Bank Charges (Indirect Expenses) |
| Interest received | Receipt | Interest Received (Indirect Income) |
| Cash withdrawn or deposited, transfer between own accounts | Contra | Cash, or the other bank ledger |
| Loan EMI, TDS, tax paid | Payment | The loan, or a Duties & Taxes ledger |

The hard part is the counter ledger: a statement says "UPI/SHARMA TRADERS/okaxis/…", and someone has to decide it means "Sharma Traders".
The second risk is double entry: many lines are already in Tally, entered from invoices or by hand. A good import finds those first.

## Ground rules

- Every line is only a suggestion until a person approves it. Nothing is posted without approval, as with the AI today.
- Each approved line goes through `server/posting.ts` like a typed entry: check, preview, approve, send once, read back, logged.
  Never retried, never queued. A batch posts one line at a time and stops at the first failure.
- No database. The statement file is read in memory and never written to disk. Only matching rules and bank column layouts are kept,
  as small files in `data/`.
- The AI is not used by default. Statement narrations hold names and amounts, and the project rule is that the AI sees only what the user
  types. Suggestions come from local matching. Sending narrations to the AI would need a clear choice by the user for that import.
- Only voucher types already offered and tried (Receipt, Payment, Contra) are used. No new kind of Tally request in phases 1 and 2.
- Education mode accepts only the 1st, 2nd and 31st. Lines on other dates are shown but cannot be approved, with the reason.
  The date is never changed to make a line fit.

## The flow

```
File (Excel / CSV)          read in the browser; the file is never uploaded as a file
   │
   ▼
Columns                     which column is the date, narration, reference, withdrawal, deposit, balance
   │                        remembered per bank layout, so the second import of the same bank needs no mapping
   ▼
Lines                       dates and amounts made uniform; header and footer rows dropped;
   │                        running balance checked against the opening and closing balance
   ▼
Bank ledger and company     the person picks which bank ledger in which company this statement belongs to
   │
   ▼
Suggestions                 per line: Receipt / Payment / Contra, counter ledger, narration, reference
   │                        and "already in Tally" for lines that match an existing voucher
   ▼
Review grid                 the person fixes, skips or approves lines
   │
   ▼
Post                        one line at a time through posting.ts; each read back; results shown per line
```

## Phase 1: Excel and CSV import with review

1. **Reading the file**, in the browser.
   - CSV: an own small reader (quotes, commas inside quotes, UTF-8 and the Windows encoding banks often use).
   - Excel: needs a library. Many Indian banks still export the old `.xls` format, so it must read `.xls` and `.xlsx`.
     Pick one after checking it is maintained and has no open security issues (SheetJS from its own site reads both; the old `xlsx`
     package on npm is outdated and should not be used).
   - Password-protected files: the person types the password in the browser. It is never sent or stored.
2. **Column mapping.** Show the first rows and ask which column is which. Handle both layouts:
   separate Withdrawal and Deposit columns, or one Amount column with Dr/Cr or a sign.
   Save the mapping as a "bank layout" in `data/bank-layouts.json`, recognised next time by its header row.
3. **Making lines uniform** (`server/bank/lines.ts`).
   - Dates in the forms banks use: 05/12/2026, 05-12-26, 05-Dec-2026, 2026-12-05. Ambiguous ones are flagged, not guessed.
   - Amounts with Indian grouping, commas, "Cr"/"Dr" suffixes, into paise.
   - Drop rows that are not transactions: titles, address blocks, "Opening balance", totals, page footers.
   - If the statement has a balance column, check that each line's balance follows from the one before. If not, stop and show where.
4. **Choosing the bank ledger and company.** List only ledgers under Bank Accounts. Remember the choice per bank layout.
5. **Suggesting each line** (`server/bank/suggest.ts`), in this order, stopping at the first that applies:
   1. A saved rule for this company: "narration contains X → ledger Y, type Z".
   2. A transfer: narration names cash (ATM, CASH WDL, SELF, CASH DEP) or another of the company's bank ledgers → Contra.
   3. A party name taken from the narration's usual shapes (UPI/NAME/…, NEFT-…-NAME, IMPS/…/NAME, BY TRANSFER-NAME) and matched against
      the company's ledgers, the same way `server/assistant/drafts.ts` matches names today.
   4. Bank charges and interest by keyword, if the company has such ledgers.
   5. Otherwise: type from the direction (money in = Receipt, money out = Payment), ledger left empty, marked "needs you".
   - The reference (UTR, cheque number) goes into the NEFT reference where the form allows it. The narration is the statement's narration,
     shortened if Tally's limit needs it.
   - Bills: a party line can be set against an open bill in the grid, using today's bill list. Not suggested automatically in phase 1.
6. **Finding lines already in Tally.** Read the bank ledger's vouchers for the statement's period (`vouchersBetween`) and match on
   amount and direction, a date within 3 days, and the reference or cheque number when present. Matches are marked "already in Tally",
   with the voucher shown, and are not approved unless the person overrides it for that line.
7. **Review grid** (a new page, `web/src/BankImport.tsx`).
   - One row per line: date, narration, amount in or out, suggested type and ledger, state.
   - States: ready, needs you, already in Tally, date not allowed, skipped, posted, failed.
   - Filters by state, totals in and out, and the balance check result.
   - Ledger picker as in the forms, including creating a ledger. A changed ledger offers "always use this for narrations containing …".
8. **Posting.** "Approve selected" shows one summary (company, bank ledger, number of lines, totals in and out) and then posts the lines
   one by one through `posting.ts`, each read back. It stops at the first refusal or unknown result, and shows exactly which lines were
   posted. Each line is in the approval log like any other entry. An unknown result is handled as today: check, never resend.
9. **Rules** (`data/bank-rules.json`, per company GUID): saved only when the person asks. Listed, edited and deleted in Settings.

Done when a statement of each layout we have samples for imports cleanly on the pretend Tally. That means: balance checked, suggestions
made, duplicates found, lines posted and read back, rules reused on a second import. Then a short statement goes into a ZZ test company on
the real Tally, on dates Education mode allows.

## Phase 2: PDF statements

- Text PDFs only, read in the browser. Rebuild the table from text positions, then reuse the phase 1 column mapping and checks.
- Scanned PDFs (pictures of pages) need OCR. Not planned.
- Many bank PDFs are password-protected (often a date of birth or customer ID). Done for PDFs: the page asks for the password and opens the file in the browser
  (`server/bank/locked.ts`, `pdf-read.ts`). Locked Excel files are next (.xlsx); old .xls and locked ZIPs only if real files need them.
- Done for text PDFs (12 Dec 2026): `server/bank/pdf-read.ts` and `server/bank/pdf.ts`; see the handover.
- The balance check matters more here: a misread row shows up as a balance that does not follow.

## Phase 3: bank reconciliation (optional)

Mark existing vouchers as cleared by setting their bank date from the statement. This is a new kind of Tally request (changing a voucher's
bank details), so it follows "Adding a new Tally request" in `docs/TALLY_RULES.md` first: tried on a sample company, read back, failures
noted, taught to the pretend Tally.

## Tests

- Statement files made up for the tests, one per bank layout: never real statements in the repository.
- Readers: dates, amounts, Dr/Cr, header and footer rows, balance check, broken files.
- Suggestions: rules, transfers, party names in each narration shape, nothing guessed when unsure.
- Duplicates: same amount and nearby date, reference match, two equal amounts on one day.
- Posting: a batch on the pretend Tally that stops at a refusal and at an unknown result, never resends, logs each line.
- Education mode: lines on other dates are blocked.

## Open questions (answered above, 12 Dec 2026)

1. Which banks? Sample statements (real ones stay on the laptop; only their column headers are needed) decide the first layouts.
2. Excel or CSV first, and how soon is PDF needed?
3. Usual size of a statement: tens of lines or thousands? This decides whether posting one by one is fast enough.
4. Should bank charges with GST be split into charge and GST lines, or kept as one Payment?
5. May the AI ever help with unclear narrations, if the user agrees per import? Default in this plan: no.
6. Who uses it: only the owner, or several people? See the multi-user note: today the site has one owner and one connector.
