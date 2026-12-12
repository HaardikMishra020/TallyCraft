# Trying the bank import and what it learned, by hand

Five workflows for trying the bank import, its reading of statement files, and the knowledge it builds. Each says what to do and what you
should see. If something differs, note the workflow and step number, what you saw, and a screenshot if you can (blur any real amounts).

**Before you start**
- Use only the test companies: **ZZ API Test Co** and **ZZ API Test Co 2**. Tally is in Education mode, so only lines dated the
  **1st, 2nd or 31st** can be posted. Lines on other days show "Date not allowed"; that is expected.
- Workflows 1 to 4 can be done on the laptop app (`npm run build`, then `npm start`) or on the live site. Workflow 5 needs the live site.
- The statement files are all made up:
  - `test/bank-samples/` has a statement in the layouts of HDFC, SBI, ICICI, Axis and Kotak, plus `generic.csv`.
    (If the folder is empty, run `npm run bank-samples`.)
  - `docs/manual-test-files/` has small files made for these workflows. `learn-1.csv` to `learn-5.csv` each hold a coffee shop
    payment ("BLUE CUP CAFE") and a customer receipt ("ORANGE TREE SUPPLIES") on an allowed date, with different amounts.
- In ZZ API Test Co, have these ledgers (make them in Tally or with **New → Ledger** in the app if missing):
  - a bank ledger under **Bank Accounts**, for example "Test Bank"
  - **Staff Welfare** under Indirect Expenses
  - **Office Expenses** under Indirect Expenses
  - **Orange Tree Supplies** under Sundry Debtors
- Workflow 4 uses the AI: save your Groq key in Settings first.

---

## Workflow 1: Reading statement files

What it checks: bank detection, built-in layouts, column choosing, the balance check, and remembered layouts. Nothing is posted.

1. Open **ZZ API Test Co**, go to **Bank import**, choose **Test Bank** as the bank ledger.
2. Choose `test/bank-samples/hdfc.xls` as the statement file.
   - Expect: a **Columns in hdfc.xls** box saying it looks like a **HDFC Bank** download, with Bank set to HDFC Bank, the heading row picked
     (it is far down the file, not row 1), and every column already filled in.
3. Press **Read the statement**.
   - Expect: a summary with the number of lines and the dates, and a green **Balance checked** pill.
   - Lines dated the 1st, 2nd or 31st have a ledger suggestion or "Needs you". The rest say **Date not allowed**.
   - "ATM WDL" is a **Contra** with cash, "SMS CHARGES" and "CHQ BOOK ISSUE CHARGES" suggest a bank charges ledger if you have one,
     and "SHARMA TRADERS" or other names match a ledger of that name if you have one.
4. Press **Change the columns**, then choose `hdfc.xls` again.
   - Expect: the columns step is skipped this time and the lines appear straight away. It read cleanly once, so the layout is now yours.
5. Go to **What it learned**.
   - Expect: **Statement layouts (1)** shows HDFC Bank with its columns (Date, Narration, Withdrawal and so on). Press **Delete**, go back
     to Bank import and choose `hdfc.xls` again: the columns step shows again, filled in from the built-in HDFC layout.
6. Choose `test/bank-samples/kotak.csv`.
   - Expect: Kotak detected. After reading, the summary says **newest first in the file, shown oldest first**, and the table is in date order.
7. Choose `test/bank-samples/generic.csv`.
   - Expect: no bank detected ("Not known"). The columns are guessed from the headings; check that Date, Narration, Amount and Balance are right.
     You can set Bank to any bank yourself. **Read the statement** stays greyed out until a date, a narration and an amount column are chosen.
8. Choose `docs/manual-test-files/broken-balance.csv` (one balance in it is wrong on purpose).
   - Expect: a red **The balance does not add up at row 3** message, and no line can be ticked. Nothing about this layout is remembered.

## Workflow 2: Posting, and the app learning from it

What it checks: lines are learned only after Tally confirms them, and after 3 identical choices the app ticks the line itself.

1. In ZZ API Test Co, Bank import, Test Bank, choose `docs/manual-test-files/learn-1.csv`.
   - Expect: the columns step (Date, Description as Narration, Amount, Balance). Check them and press **Read the statement**.
2. Look at the two lines.
   - Expect: **ORANGE TREE SUPPLIES** is a **Receipt** with Orange Tree Supplies already chosen (pill **Suggested**, from its name), not ticked.
   - **BLUE CUP CAFE** is a **Payment** with **Needs you**.
3. For BLUE CUP CAFE choose **Staff Welfare** as the other side. Tick both lines, press **Check and approve 2**, then
   **Approve and post 2**.
   - Expect: both post (state **Posted**), and a note says "Learned from 2 posted lines." Check in Tally: a payment of ₹450 and a receipt of ₹12,000 on 31 Oct.
4. Choose `learn-2.csv`.
   - Expect: the columns step is skipped (the layout is yours now). BLUE CUP CAFE comes with Staff Welfare chosen and the pill
     **Learned: check**, not ticked. Hovering the pill shows about 67% sure. Tick both, post them.
5. Choose `learn-3.csv`.
   - Expect: still **Learned: check** and not ticked (it needs the same ledger 3 times in a row). Tick both and post.
6. Choose `learn-4.csv`.
   - Expect: BLUE CUP CAFE and ORANGE TREE SUPPLIES both come **ticked**, with the pill **Sure**. Don't post yet: keep this file for workflow 3.
7. Go to **What it learned**.
   - Expect: **Payees it knows** lists BLUE CUP CAFE (Money out) → Staff Welfare and ORANGE TREE SUPPLIES (Money in) → Orange Tree Supplies,
     with how sure it is, the usual amount, and the last date. **Recent learning** lists 6 posted decisions.
   - In ZZ API Test Co 2, What it learned shows nothing from this: knowledge is kept per company.

## Workflow 3: Correcting, forgetting, undoing and rules

What it checks: the person stays in control of everything learned.

1. On **What it learned**, press **Forget** next to BLUE CUP CAFE.
   - Expect: "Forgot "BLUE CUP CAFE" (3 decisions). Undo it in Recent learning below." The payee disappears from the list.
2. On Bank import, choose `learn-4.csv` again.
   - Expect: BLUE CUP CAFE is back to **Needs you**.
3. On What it learned, under **Recent learning**, the three BLUE CUP CAFE rows now say **Forgotten**. Press **Restore** on each.
   Read `learn-4.csv` again.
   - Expect: BLUE CUP CAFE is **Sure** and ticked again.
4. On What it learned, press **Make it a rule** next to BLUE CUP CAFE.
   - Expect: it appears under **Your rules**. Reading `learn-4.csv` again shows the pill **Rule**, ticked.
   - Delete the rule (in Your rules, or under "Your rules for ZZ API Test Co" on Bank import). Reading again shows **Sure** again.
5. Now correct the app: read `learn-4.csv`, change BLUE CUP CAFE's other side to **Office Expenses** (pill **Chosen**), tick both and post.
6. Read `learn-5.csv`.
   - Expect: BLUE CUP CAFE is **not ticked**. A correction breaks the run, so it stays unticked until the same ledger is chosen 3 times again.
   - On What it learned, **How it is doing** shows that you changed 1 of the lines it was sure of, and the payee's "Next time" reflects
     the change. Don't post `learn-5.csv` yet: workflow 4 uses it.

## Workflow 4: The head start from Tally and asking the AI

What it checks: learning from past vouchers (reading only), and the AI suggesting without ticking.

1. Open **ZZ API Test Co 2**. Make sure it has a bank ledger with a few receipts or payments in the last year whose narrations
   name someone (post a few from the app on allowed dates if not).
2. Go to **Bank import**, choose that bank ledger.
   - Expect: a note "Nothing learned in ZZ API Test Co 2 yet" with **Learn from past entries**. Press it.
   - Expect: "Learned from M of N past entries of …. See What it learned." Nothing in Tally changes.
3. Press it again (from **What it learned → Head start from Tally**).
   - Expect: "Read N entries of …. Learned from 0. N were learned before." Nothing is learned twice. Entries with no name-like words are counted separately.
4. On What it learned, **Recent learning** shows these as **Read from Tally** (past entries count half as much as posted lines).
5. Back in **ZZ API Test Co**, Bank import, read `learn-5.csv`.
   - Expect: **QWIKPAY** says **Needs you**, and a button **Ask Groq about 1 unclear line** appears, with a note on what is sent
     (only the narration, long numbers hidden).
6. Press it.
   - Expect: a note "Groq suggested a ledger for 1 of 1…" or "could not tell". If it suggested one, the pill is **AI: check** and the line is
     **not ticked**. Choose a ledger yourself, or leave it. Post or leave the file as you like.
7. On What it learned, try **Start fresh**: press **Forget everything learned…**, then **Forget everything**.
   - Expect: everything learned for ZZ API Test Co is forgotten; rules are kept; each line can be restored from Recent learning.
     (Do this last, or skip it if you want to keep what was learned.)

## Workflow 5: People on the live site, and shared knowledge

What it checks: each person's own Tally, knowledge and layouts, and layouts shared once 3 people agree. Needs the live site.
Each person uses their own browser window (a private window works). The connector app holds one pairing at a time, so pair it for each person
in turn, and pair it back to the owner at the end.

1. Sign in as **owner**. Go to **Settings → People**, press **Invite someone**, press **Copy**.
   - Expect: a link that works once, for 7 days. It appears under pending invites with **Cancel it**.
2. Open the link in a private window. Choose the sign-in name **tester1** and a test password.
   - Expect: you are signed in as tester1. Settings shows "Signed in as tester1" and no People section.
3. As tester1, **Settings → Your computer → Pair a computer**, and paste the key into the connector app.
   - Expect: tester1 reaches Tally. **What it learned** for ZZ API Test Co is empty: the owner's learning is not shared with tester1.
4. As tester1, Bank import in ZZ API Test Co, choose `learn-1.csv`.
   - Expect: the columns step again (the owner's layout is the owner's). Check the columns and press **Read the statement**.
     Both lines say **Already in Tally**, since the owner posted them: that is right, don't post. The layout is now tester1's anyway,
     because the file read cleanly.
5. Repeat steps 1 to 4 with **tester2**.
   - Expect: after tester2 reads `learn-1.csv` cleanly, three people (owner, tester1, tester2) have read it with the same columns.
6. Invite **tester3**, sign in, pair, and choose `learn-1.csv`.
   - Expect: the columns step shows "**3 people on this site read statements with these headings**…, with the columns below", already filled in.
7. Pair the connector back to the owner, sign in as **owner**, go to **What it learned**.
   - Expect: **Shared on this site** lists the layout with the number of people, and no names. Press **Remove**: it moves to "Removed by you",
     and tester3 no longer sees it offered. **Put back** restores it.
   - As tester1, **What it learned** shows no Shared section: only the owner sees the list.
8. Shared payees (optional, needs 3 companies): BLUE CUP CAFE becomes shared when 3 people each post it to an expense ledger, each in a
   different company. With only two test companies this cannot be reached; a third test company is needed. When it is: a person with no
   learning of their own sees BLUE CUP CAFE with the note "3 people on this site posted …" and the pill **Shared: check**, never ticked.
9. Clean up: as owner, **Settings → People → Remove** each tester (type their name to confirm).
   - Expect: they are signed out and their knowledge and layouts are deleted. The shared layout drops below 3 people and disappears from
     Shared on this site.
