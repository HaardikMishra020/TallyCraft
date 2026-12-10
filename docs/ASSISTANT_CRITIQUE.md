# Assistant page: design critique

Written before the redesign of 10 December 2026, so file names and many findings are out of date. Check each one in the app before acting on it.

10 December 2026, Impeccable 4.13.7. Score 25/40 (Acceptable). Reviewed on a fake Tally with a stand-in AI.

P1 = causes real confusion, fix before relying on it. P2 = annoying, has a workaround. P3 = polish.

## Scores

| Heuristic | Score (of 4) | Holding it back |
|---|---|---|
| Visibility of status | 2 | F1, F9, F12 |
| Match with the real world | 3 | F4, F11 |
| Control and freedom | 2 | F5, F6 |
| Consistency | 3 | F7, F8, F9 |
| Error prevention | 2 | F1, F2, F3 |
| Recognition over recall | 2 | F3, F10 |
| Flexibility and efficiency | 2 | F13, F14, F19 |
| Clean, minimal design | 3 | F15, F16 |
| Error recovery | 3 | F13, F20 |
| Help | 3 | F4, F18 |

## Findings

| ID | P | Where | What is wrong | Fix |
|---|---|---|---|---|
| F1 | P1 | Assistant.tsx `stateOf`, Entry.tsx `clear` | "Ready to check" can be false. Any edit clears "Needs you", even an invalid or emptied value, and a failed review does not change the status. | Work the status out from current values and issues. |
| F2 | P1 | Entry.tsx `review`, `Review` | A bill the user named but that could not be matched is not mentioned at approval. The form hint also calls it "Optional". | Warn at review that the named bill is not matched. Drop "Optional" in that case. |
| F3 | P1 | Entry.tsx `Review` | The approval step shows guessed and stated values alike. The party appears only in the debit/credit table. | Show party and account by the amount, mark guessed values with the reason, show the user's sentence. |
| F4 | P1 | drafts.ts (date) | With no date given, Education mode fills in the latest allowed day (2 Dec on 10 Dec) and says only "You gave no date". A refused "today" offers no alternative. | Say why that day was chosen. Offer "Use 2 Dec" for a refused date. |
| F5 | P1 | main.tsx `cards` | Reloading the page loses every card and edit without warning. Switching company does too (from the code). | Keep unfinished work for the browser session; confirm before switching company. |
| F6 | P2 | Assistant.tsx, Remove | Remove is instant, has no undo and loses keyboard focus. | "Removed. Undo", then move to the next card. |
| F7 | P2 | Assistant.tsx, Remove | A posted entry also offers "Remove", which reads as deleting the voucher. It only hides the row. | Call it "Hide" on posted rows. |
| F8 | P2 | `stateOf`, styles.css | Green means both "unchecked" and "posted"; moving on to review turns it amber. On the open row the green pill and row are the same colour (#e2f0eb). | Keep green for Posted. Give the open row another background. |
| F9 | P2 | Entry.tsx "Done", Assistant.tsx `done` | "Done" hides what comes next, and after the last card the area goes blank. | "Next: Payment to Verma"; finish with a short summary. |
| F10 | P2 | Assistant.tsx list | Rows show the raw sentence, not the ledger and amount understood. | "Receipt · Sharma Traders · ₹45,000.00", sentence below. |
| F11 | P2 | Entry.tsx amounts | Amount boxes show 45000.00 without commas. | Indian digit grouping when not being edited. |
| F12 | P2 | Assistant.tsx `busy` | The only sign of work is "Reading…" on a faded button. Nothing is announced, and there is no Cancel. | Placeholder row, announced status, Cancel. |
| F13 | P2 | Entry.tsx `review` | When review finds problems, focus is lost and nothing is announced. | Focus the first problem and say how many there are. |
| F14 | P2 | Assistant.tsx, LedgerPicker.tsx | Focus is also lost on arrival, after an AI error and after picking a suggested ledger. | Focus the request box, or the next field that needs input. |
| F15 | P2 | Assistant.tsx, styles.css | "Approve and post" is cut off at 1440x900 and below the screen at 1024x768. | Shrink the request box once cards exist; keep the buttons in view. |
| F16 | P2 | Mark.tsx | A complete card has 6 labels, 5 of them reassurance, so the one guess barely stands out. | Label only guesses and gaps. |
| F17 | P2 | LedgerPicker.tsx | Suggested ledgers vanish after one click, and show no group or balance. | Keep them visible with the chosen one selected; add the group. |
| F18 | P3 | Assistant.tsx | An unsupported task is a dead end that looks like unfinished work. | Reason in the row, neutral colour. |
| F19 | P3 | main.tsx `KEYS` | No shortcut for the Assistant. | Add one. |
| F20 | P3 | Assistant.tsx `error` | Old errors stay while a new request is typed. | Clear on edit. |
| F21 | P3 | Assistant.tsx hint | "Only what you type here goes to Groq" leaves out today's date, which is also sent. | Mention the date. |
| F22 | P3 | styles.css | Fields jump about 35px when a two-line note clears. | Reserve the space. |
| F23 | P3 | styles.css | Task rows are cramped at phone width. | Status and Remove on a second line. |
| F24 | P3 | Entry.tsx, LedgerPicker.tsx labels | No space between label and mark, so the label text is "DateSuggested". | Add a space. |
| F25 | P3 | styles.css `--edge` | Light-mode box borders are 2.998:1 on white; the guideline is 3:1. | Darken slightly. |
| F26 | P3 | styles.css `.tasks li.open` | The open row is barely tinted (1.17:1), and that is the only visual sign of which card is open. | Add a clearer marker. |
| F27 | P3 | Assistant.tsx hint | At phone width, one word wraps onto its own line. The scanner's only finding. | Put the button on its own row. |

## Not checked

Refused, unconfirmed and mismatched postings, Tally offline, no key, view-only companies, more than 10 tasks, real AI answers and delays, a real screen reader, 200% zoom.
