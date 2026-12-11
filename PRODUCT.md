# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

A mix: the owner, an accountant who knows Tally well, and office staff who may be new to it. Internal use on one Windows
computer. They open the app for quick visits during the day to enter or check something, then leave.

## Product Purpose

A clean, good-looking way to work with the company's books in TallyPrime. Someone writes what was received or paid in plain
English or Hindi, the app prepares the entry, a person checks it, and only then does it go into Tally. Success: an entry is made
correctly in under a minute, and nobody wonders whether it was saved.

## Positioning

It shows which values came from your words, which it guessed and which it left for you, and posts nothing without your approval.
After posting it reads the entry back from Tally and compares it with what you approved.

## Operating Context

Runs beside TallyPrime 7.0 or later on the same computer, often in Education mode (entries dated the 1st, 2nd or 31st only).
Tally's keyboard habits are second nature to some users and unknown to others.

## Capabilities and Constraints

- Opens on the AI request box. Vouchers, ledgers, activity and settings are elsewhere in the app.
- Prepared entries are checked one at a time: approve one and the next opens.
- Keyboard shortcuts match Tally's own. Everything a key does also has a clear, visible button, because that is where Tally falls short.
- Can create every voucher type that Tally was seen to save correctly (table in `docs/TALLY_RULES.md`) and that is switched on in the company,
  plus ledgers and groups. Not payroll, attendance, job work, material, physical stock or reversing journals. The AI can fill in any of these forms, and find a saved voucher or ledger to change, cancel or delete.
- Saved vouchers can be edited, duplicated, cancelled and deleted, and ledgers edited, each with its own approval. Groups cannot be edited.
- F3 switches between the companies open in Tally. Opening or creating one is done in Tally, with steps shown here, and the app then moves to it.
- A ledger opens as a statement: opening balance, its vouchers, running and closing balance.
- GST is not worked out. Users add each tax ledger and amount themselves. Stock items, units, stock groups, categories and godowns can be created here, but not changed or deleted. Compound units and batches are made in Tally.
- AI work is a suggestion, never final. A person approves every entry.
- The AI sees only the typed words and today's date. Users bring their own Claude or Groq key. AI may run locally in future.
- No database. Tally holds the books; the app keeps an approval log file.
- Any company open in Tally can be read and posted to. The approval screen names the company.
- Use Tally's terms: voucher, ledger, receipt, payment, narration, bill, debit, credit.

## Brand Commitments

- Name: Tally Craft (internal). No logo. Do not copy Tally Solutions' branding.
- Quality bar named by the user: payment apps such as CRED, PhonePe and Google Pay. Big amounts, confidence, a satisfying finish.
- The user rejected the first design as plain and generic, with a layout that felt wrong and important things hard to see.
- The failure they named for the redesign: "Still looks ordinary".

## Evidence on Hand

Real data comes live from Tally. `docs/ASSISTANT_CRITIQUE.md` lists known problems. There are no testimonials, customers or usage
figures; do not invent any.

## Product Principles

1. The amount, the party and the next action are always the easiest things to see.
2. Certain and guessed never look the same, least of all at approval.
3. A key for the expert, a button for everyone.
4. Finish clearly: say what was posted, and what is left.
5. Never claim something is saved until Tally has confirmed it.

## Accessibility & Inclusion

No standard was set by the user. Keep the current level: WCAG AA text contrast, full keyboard use, visible focus, announced results.
