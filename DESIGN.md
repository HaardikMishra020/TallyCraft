---
name: Tally Craft
description: Every voucher is a rupee note, with the amount too big to misread
colors:
  plum: "#5b1450"
  magenta: "#9c2370"
  page: "#f5f3fb"
  card: "#ffffff"
  ink: "#2b1030"
  soft-ink: "#67506c"
  line: "#d8cfe6"
  field-edge: "#8f7c98"
  receipt-note: "#e3def5"
  payment-note: "#d3e6f0"
  payment-ink: "#1a587a"
  payment-figure: "#123f59"
  guess: "#b06a00"
  good: "#0c6046"
  bad: "#a3221b"
  warn: "#754600"
  magenta-deep: "#7f185a"
  payment-deep: "#134a68"
  selected-row: "#f8e6f1"
  count: "#f6cfe8"
  text-selection: "#e6b9d8"
  rail-edge: "#b98bb0"
typography:
  figure: { fontFamily: "Anek Latin Variable", fontSize: "92px", fontWeight: 650, lineHeight: 1, letterSpacing: "-0.025em" }
  question: { fontFamily: "Anek Latin Variable", fontSize: "44px", fontWeight: 700, lineHeight: 1.1 }
  page-title: { fontFamily: "Anek Latin Variable", fontSize: "29px", fontWeight: 700, lineHeight: 1.2 }
  body: { fontFamily: "Anek Latin Variable, Anek Devanagari Variable", fontSize: "17px", fontWeight: 450, lineHeight: 1.4 }
  key: { fontFamily: "Anek Latin Variable", fontSize: "14px", fontWeight: 550 }
rounded: { tag: "6px", control: "9px", sheet: "12px", note: "16px" }
components:
  button-primary: { backgroundColor: "{colors.magenta}", textColor: "{colors.card}", rounded: "{rounded.control}", height: "54px" }
  button-prepare: { backgroundColor: "{colors.plum}", textColor: "{colors.card}", rounded: "{rounded.control}", height: "48px" }
  note-receipt: { backgroundColor: "{colors.receipt-note}", rounded: "{rounded.note}" }
  note-payment: { backgroundColor: "{colors.payment-note}", rounded: "{rounded.note}" }
---

## Overview
Used in short visits through the day, by people who know Tally and people who do not. The amount is the biggest thing on the
screen and is also written in words, because a wrong zero is the costliest mistake. Light theme only.

## Colors
- Lavender means money in, blue means money out. Never use either for anything else on a voucher or in a list of them.
- Magenta is for the one main action. Plum is the frame and Prepare.
- Green only means saved in Tally and checked. Amber means look at this. Red means it failed.

## Typography
One family, Anek, in Latin and Devanagari, served by the app itself. All digits of an amount are the same size. Amounts use
Indian grouping, and figures in columns are tabular.

## Layout
Plum rail on the left, 232px. A voucher keeps one order while it is filled in, checked and posted: note, facts, actions. The actions stay in
view at the bottom, except when checking on a narrow screen, where they follow the facts.

## Elevation & Depth
Flat. Only things that float (dropdown lists, dialogs) have a shadow.

## Components
- **Plain note**: every voucher other than a receipt or payment, and every ledger and group, uses white paper with a line border. Lavender and blue
  stay reserved for money in and money out.
- **Changes**: an edit shows a table of what changes, now in Tally and after approval. Cancel and delete show the voucher and say they cannot be undone.
- **Statement**: a table on wide screens. On a phone each voucher is two lines, so the balance is never off screen.
- **Entry rows**: side, ledger, amount, Remove. The total above them is worked out, never typed.
- **Menu** (wide screens): the company first, with its line to Tally under the name; then one **New** button whose panel opens beside the menu
  (each voucher type with its Tally key, then Ledger and Group, then All types); then two groups of pages apart by space alone, daily work
  (Write, Vouchers, Bank import with What it learned under it) and the books (Ledgers, Inventory, Reports); Activity, Settings, Go to and Keys
  at the foot. It fits a 768px-high screen without scrolling. A new page joins a group or the foot, never a new section with a label.
- **Long lists** (`web/src/Pages.tsx`): anything that grows with time shows a page of rows (50, or 25 and 10 on What it learned) in a box
  that scrolls under its own headings, with page buttons below that appear only past one page. A report's total stays in view at the
  bottom of the box. Never let a list grow the page without end, and never page a balance sheet or profit and loss.
- **Small screens** (900px and below): one slim bar with Menu, the company (or the problem with Tally) and New. Every other link is in the menu, never in the bar.
- **Rosette**: the fine line pattern on a note. It stays clear of text. When a voucher is posted it becomes the seal, the one authored
  animation in the app.
- **Guess**: a value the user did not give has a dashed amber outline and its reason beside it, until it is changed or approved.
- **Key label**: every button with a Tally key shows it. Use the key TallyPrime uses, listed in `web/src/keys.tsx`.

## Do's and Don'ts
- Do give every key a visible button, and every problem a next step.
- Do show one entry at a time for approval.
- Don't let a key or click meant for the previous screen approve the next one (`unhurried` in `Approval.tsx`).
- Don't show a possibly posted entry as unsent.
- Don't add labels above headings, coloured side stripes, gradients or emoji icons.
