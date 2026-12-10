# Tally rules

What TallyPrime actually did when we tested it on 10 December 2026, and how this app makes sure
we never rely on the wrong assumption again. Each rule names the code that enforces it.
Tests carry the rule number in their name, so `npm test` shows which rules hold.

| # | We assumed | What Tally does | Rule | Enforced in |
| --- | --- | --- | --- | --- |
| R1 | A bad request returns an error | An unknown record type opens an error box and Tally stops replying to everyone | Only requests built by the catalogue can be sent. Nobody, including AI, can send their own | `catalog.ts`, `transport.ts` |
| R2 | A slow reply means try again | When Tally is frozen, more requests only pile up | After a timeout, send nothing until Tally answers a simple check. Tell the user to look at Tally's screen | `transport.ts` |
| R3 | A wrong company name is rejected | It returns success with an empty list | Confirm the company by its GUID before every read and write | `client.ts` |
| R4 | Success status means it worked | Status is success even when the entry failed | Judge by the created, altered, error and exception counts. A missing count means "unknown", never "fine" | `reply.ts` |
| R5 | A refused entry is gone | It counts as an "exception" and appears to stay in Import Exceptions, locking its ledgers | Check everything before sending. Never resend an exception | `entries.ts`, `vouchers.ts`, `masters.ts`, `posting.ts` |
| R6 | Resending is harmless | The same new voucher sent twice makes two vouchers | Never retry a write automatically. Every new voucher carries its own ID, which is kept for any resend | `posting.ts` |
| R7 | We can look a voucher up by our own ID | Tally uses our ID to prevent duplicates but does not return it | Find the saved voucher by the ID in Tally's reply, or by what changed since just before sending | `posting.ts` |
| R8 | Editing a deleted voucher fails | Tally creates it again | Re-read the record just before any change, and refuse if it is gone or its AlterID moved. The same holds for ledgers: altering one that is not there creates it | `posting.ts` |
| R9 | The period setting limits a voucher list | Tally ignores it and returns every date | Put the dates in the filter, and check the dates that come back | `catalog.ts`, `client.ts` |
| R10 | Any date is accepted | Education mode accepts only the 1st, 2nd and 31st (all tried; the 10th was refused). The reply does not say why, but the Event Log then shows the voucher with a blank "Date:" | The version chosen in Settings decides which dates are allowed, starting with Education mode. After a refusal, read the Event Log and tell the user to check their Tally version. Without that proof, only call the date likely | `entries.ts`, `posting.ts`, `client.ts` |
| R11 | Numbers always look like "40.00" | The same amount may be text, a number, a list or `{type, value}` | Read values through one parser. Text that is not a number is an error, never zero | `reply.ts` |
| R12 | Names describe the record | The GST registration kept a blank name after its state was set | Read the actual field. Match ledgers and companies by GUID, and groups by reserved name | `client.ts` |
| R13 | It exists, so it was saved correctly | Our first GST check passed without looking at the tax rate | Read every entry back and compare every value that was approved | `posting.ts` |
| R14 | Tally calculates GST | Tax is saved exactly as sent, even if missing or wrong | The app never works out or fills in GST. A person types each tax line, and a company with GST is warned on every sale, purchase and note. No automatic GST until our own rules are agreed and tested | `vouchers.ts` |
| R15 | Any unit name is fine | The same symbol and full name froze Tally; a long name with spaces became an exception | No unit creation until it has its own checks. Make units and stock items in Tally. The catalogue has neither | `catalog.ts` |
| R16 | A bill's due amount is what is still owed | Tally reports what was due on the date asked for, so a bill paid later still looks open | A back-dated entry can settle no more than is due both on its date and today | `client.ts` |
| R17 | Creating a ledger that exists is refused | Tally changes the old ledger instead, and moves it to the new group. It ignores spaces, capitals and punctuation, so "ZZ-V-Frei.ght" overwrote "ZZ V Freight". Groups do the same. Only another ledger's alias is refused, and a missing group becomes an exception | Compare names by their letters and digits only, with aliases, just before sending. If Tally still reports a change, never call it posted | `masters.ts`, `posting.ts` |
| R18 | A quantity is stored as sent | 1.5 of a unit without decimals became 2, with the amount unchanged and no error | Allow only as many decimals as the unit has, and compare quantities when reading back | `vouchers.ts` |
| R19 | An order is like an invoice | It becomes an exception unless its reference equals its order number, and Education mode limits the due date as well | Send the order number as the reference, and check the due date | `vouchers.ts` |
| R20 | A type that is switched off is refused | Tally saves it anyway, out of the user's sight | Offer only the types that are active in the company | `vouchers.ts` |
| R21 | An edit either happens or is refused | With a date Education mode refuses, Tally reports `altered 1`, saves the rest and keeps the old date. Lines, bills and bank details are replaced as a whole, but header fields left out are kept. A bill stays on the date its voucher first had, whatever `billdate` is sent | Read every edit back, date included. Send blanks for emptied fields. Refuse to edit a voucher holding details the form cannot show. Refuse to move the date of a voucher that opens a bill | `posting.ts`, `changes.ts`, `client.ts` |
| R22 | Cancelling or deleting can be undone, and protects settled bills | Cancel reports `altered 1` and empties the voucher for good, keeping number, date and narration. Delete reports `deleted 1`. Deleting a settled invoice is allowed, and silently turns "Agst Ref" in its receipt into "New Ref" | Say that it cannot be undone, warn when a bill is settled, and read back | `posting.ts` |
| R23 | A period may be sent with a list of ledgers | **Tally hung** at full CPU for minutes and had to be restarted (OpeningBalance and ClosingBalance with svFromDate and svToDate) | Never send a period with ledgers. Statements are added up from the vouchers, and compared with the balance Tally gives | `statement.ts` |
| R24 | Education mode limits only the dates of entries | A filter with any day but the 1st, 2nd or 31st reads it as blank. A list ending on the 11th came back empty, with no error | Ask from the 1st of a month to an allowed day, and cut the list to size here | `client.ts` |
| R25 | Any company can be opened or created from outside | Not tried. Tally's documents say a company must already be open, and list no request to open or create one (the only action is Sync) | Never guess one: see R1. The app guides the user through Tally and notices the company when it opens | `Companies.tsx` |

## What each voucher type was found to do

Tried on Vastrado on 10 December 2026, read back and compared value by value.

| Type | Result |
| --- | --- |
| Receipt, Payment, Contra, Journal, Memorandum | Saved as sent |
| Sales, Purchase, Credit Note, Debit Note | Saved as sent, with and without stock items |
| Sales Order, Purchase Order | Saved when R19 is followed. Purchase orders were tried only with the due date on the order date |
| Delivery Note, Receipt Note, Stock Journal | Saved as sent |
| Rejections In, Rejections Out | Goods are saved. Ledger lines are silently dropped, so none are sent |
| A company's own type | Follows the type it is based on |
| Reversing Journal | Saved, but its "applicable up to" date was not tried, so it is not offered |
| Physical Stock | Became an exception twice. Not offered |
| Payroll, Attendance, Job Work, Material In and Out | Not tried: they need features this company does not use |

Not tried: cost centres, batches, items with two units, other currencies, and GST details such as place of supply on these vouchers.

Every type in the table that is offered was also edited, read back and deleted in real Tally on 11 December 2026. Ledgers were renamed and
given a new opening balance. Not tried: ledgers with opening bills, groups, and vouchers entered by hand in Tally with many details.

## Adding a new Tally request

1. Try it in `tools/tally-test.mjs` on a sample company, using one of Tally's official samples as the starting point.
2. Check the stored values, not only that the record exists.
3. Try the failure cases, and see what is left behind.
4. Teach `test/fake-tally.ts` what Tally really did, including the failures.
5. Add it to `catalog.ts`, with a test. If something surprised us, add a rule here.
