# Tally Web

A clean web interface for TallyPrime, for use on the computer where Tally runs. Write what was received or paid in plain English or
Hindi, or fill in a form. The app prepares the entry, you check and approve it, and only then does it go into Tally. It then reads the
entry back and compares it with what you approved.

There is no database. Tally holds the books.

## What it does

- **Vouchers:** create, edit, duplicate, cancel and delete. Receipt, payment, contra, journal, sales, purchase, credit and debit notes,
  orders, delivery and receipt notes, rejections, stock journal and memorandum, if they are switched on in Tally.
- **Ledgers and groups:** create both, edit ledgers, and open any ledger as a statement with a running balance.
- **AI box:** turns a sentence into receipt and payment drafts. It can never approve or post. You bring your own Claude or Groq key.
- **Tally's own keys:** F4 to F9, Ctrl A, Alt C, F2, F3 and more. Press F1 in the app for the list. Every key also has a button.

It does not work out GST, create stock items, or open and create companies. [PRODUCT.md](PRODUCT.md) has the full list of limits.

## What you need

- Windows (the AI key is encrypted by Windows, for your Windows user only)
- TallyPrime 7.0 or later, with a company open
- Node.js 26 or later (the version it was built and tested with)

In Tally, open Exchange, then Data Synchronization. Set "TallyPrime act as" to Server or Both, and the port to 9000
([Tally's guide](https://help.tallysolutions.com/pre-requisites-for-integrations/)).

## Set up

Run these in the project folder, one at a time.

```powershell
npm ci
```

```powershell
Copy-Item config.example.json config.json
```

```powershell
npm run build
```

```powershell
npm start
```

Then open http://localhost:4820. In Settings, choose your Tally version and, if you want the AI box, add a key.

### Allow entries in a company

Every company is view only until it is listed in `config.json`. To get its name and GUID, open it in Tally and run:

```powershell
node tools/tally-test.mjs companies
```

Add it to `config.json` and start the app again. Try a sample company first.

```json
{
  "tallyPort": 9000,
  "appPort": 4820,
  "writableCompanies": [{ "name": "My Sample Company", "guid": "the-guid-shown-above" }]
}
```

## What stays on your computer

`config.json` and the `data` folder are not in git, so back them up yourself.

| File | Holds |
| --- | --- |
| `data/approvals.jsonl` | Who approved what and when, and the result. No parties, amounts or narrations |
| `data/settings.json` | Tally version and AI provider |
| `data/ai-key-…` | Your AI key, encrypted. It does not work for another Windows user or computer |

The app answers only on this computer. The AI provider receives only the words you type and today's date, never ledgers, bills or balances.

## If something goes wrong

| You see | Do this |
| --- | --- |
| Tally is closed | Open Tally and a company. Check the port in Tally and in `config.json` |
| Tally is not replying | Look at Tally's screen and close any message box. The app continues by itself |
| An entry is not confirmed | Open it from the notice and look in Tally. Do not enter it again before that |
| The date was refused | Check the Tally version in Settings. Education mode takes only the 1st, 2nd and 31st |
| A voucher cannot be edited here | It has details this app would lose, such as cost centres. Change it in Tally |
| This page could not be shown | Reload. If it comes back, choose "Clear unfinished entries" |

## For developers

| Command | Does |
| --- | --- |
| `npm run check` | Checks the types |
| `npm test` | Runs the tests on a pretend Tally. The real one is not touched |
| `npm run build` | Builds the interface. Needed after any change in `web` |
| `npm run practice` | Runs the app on a pretend Tally with sample data, at http://localhost:4824 |

Start with [docs/HANDOVER.md](docs/HANDOVER.md). Before changing anything that talks to Tally, read
[docs/TALLY_RULES.md](docs/TALLY_RULES.md): wrong requests have frozen Tally.
