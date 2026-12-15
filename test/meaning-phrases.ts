// Made-up ledgers and the words people write for them, to measure finding ledgers by meaning (tools/measure-meaning.ts) and to test it.
// `expect` is the ledger that should be filled in; null means none fits, and the field should stay empty.

/**
 * A made-up company: ledger name, group (Tally's own), and narrations typed on its vouchers. Each voucher has two sides, as in real books:
 * Dr the ledger with the narration, Cr OTHER_SIDE (tools/measure-meaning.ts), so a narration given to both sides shows up as a tie.
 */
export const LEDGERS: { name: string; group: string; narrations?: string[] }[] = [
  { name: 'Staff Welfare', group: 'Indirect Expenses', narrations: ['Tea and biscuits for staff', 'Diwali sweets for staff', 'Lunch for team'] },
  { name: 'Broadband Charges', group: 'Indirect Expenses', narrations: ['Airtel fibre bill', 'Wifi recharge for office'] },
  { name: 'Vehicle Running Expenses', group: 'Indirect Expenses', narrations: ['Petrol for Activa', 'Van service and oil change'] },
  { name: 'Professional Charges', group: 'Indirect Expenses', narrations: ['Audit fee', 'Legal opinion on lease'] },
  { name: 'Office Rent', group: 'Indirect Expenses', narrations: ['Rent for the shop'] },
  { name: 'Electricity Charges', group: 'Indirect Expenses', narrations: ['BESCOM bill', 'Light bill for godown'] },
  { name: 'Printing & Stationery', group: 'Indirect Expenses', narrations: ['A4 paper and pens', 'Visiting cards'] },
  { name: 'Travelling Expenses', group: 'Indirect Expenses', narrations: ['Train tickets to Pune', 'Ola to client office'] },
  { name: 'Repairs & Maintenance', group: 'Indirect Expenses', narrations: ['AC repair', 'Plumber for washroom'] },
  { name: 'Telephone Expenses', group: 'Indirect Expenses', narrations: ['Jio postpaid bill'] },
  { name: 'Bank Charges', group: 'Indirect Expenses' },
  { name: 'Salary', group: 'Indirect Expenses' },
  { name: 'Sales', group: 'Sales Accounts' },
  { name: 'Purchase', group: 'Purchase Accounts' },
  { name: 'Sharma Traders', group: 'Sundry Debtors' },
  { name: 'Verma & Sons', group: 'Sundry Creditors' },
  { name: 'Expenses Payable', group: 'Current Liabilities' },
];
/** The other side of every made-up voucher. */
export const OTHER_SIDE = 'Expenses Payable';

export const PHRASES: { words: string; expect: string | null }[] = [
  { words: 'tea and snacks', expect: 'Staff Welfare' },
  { words: 'chai nashta', expect: 'Staff Welfare' },
  { words: 'चाय नाश्ता', expect: 'Staff Welfare' },
  { words: 'office party', expect: 'Staff Welfare' },
  { words: 'internet bill', expect: 'Broadband Charges' },
  { words: 'wifi', expect: 'Broadband Charges' },
  { words: 'diesel for the van', expect: 'Vehicle Running Expenses' },
  { words: 'petrol', expect: 'Vehicle Running Expenses' },
  { words: 'gaadi ka petrol', expect: 'Vehicle Running Expenses' },
  { words: 'CA fees', expect: 'Professional Charges' },
  { words: 'lawyer', expect: 'Professional Charges' },
  { words: 'वकील की फीस', expect: 'Professional Charges' },
  { words: 'shop rent', expect: 'Office Rent' },
  { words: 'kiraya', expect: 'Office Rent' },
  { words: 'light bill', expect: 'Electricity Charges' },
  { words: 'bijli ka bill', expect: 'Electricity Charges' },
  { words: 'paper and pens', expect: 'Printing & Stationery' },
  { words: 'taxi', expect: 'Travelling Expenses' },
  { words: 'flight to Delhi', expect: 'Travelling Expenses' },
  { words: 'fixing the AC', expect: 'Repairs & Maintenance' },
  { words: 'mobile recharge', expect: 'Telephone Expenses' },
  { words: 'staff pay', expect: 'Salary' },
  { words: 'tankhwah', expect: 'Salary' },
  // Shaped like a narration, as Write looks one up when nobody was named as paid ("Paid 500 for petrol"; drafts.ts).
  { words: 'train tickets', expect: 'Travelling Expenses' },
  { words: 'phone bill', expect: 'Telephone Expenses' }, // close to Broadband and Electricity too: a choice (counted empty) is fine, a wrong pick is not
  // Nothing in the company fits these: the field must stay empty.
  { words: 'donation to temple', expect: null },
  { words: 'income tax', expect: null },
  { words: 'loan from Ramesh', expect: null },
  { words: 'GST payable', expect: null },
  { words: 'insurance premium', expect: null },
  { words: 'gold coin', expect: null },
];
