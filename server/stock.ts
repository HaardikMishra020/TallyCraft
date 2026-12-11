// What makes a new inventory master safe to send (R15, R17, R18, R28).
import { clean, hasControl, parseAmount, str, type Issue } from './entries.ts';
import { nameKey } from './masters.ts';
import { STOCK_TYPES, type StockMessage, type StockType } from './tally/catalog.ts';
import type { Inventory, StockMaster } from './tally/client.ts';

export type StockInput = {
  type: StockType; companyGuid: string; name: string;
  /** The group, category or godown it goes under. Blank for Tally's Primary. */
  underGuid: string;
  formalName: string; decimals: string;
  categoryGuid: string; unitGuid: string;
  /** Opening stock of an item, in one godown. All blank for none. */
  godownGuid: string; quantity: string; rate: string;
};

export const STOCK_NOUN: Record<StockType, string> = { Unit: 'unit', StockGroup: 'stock group', StockCategory: 'stock category', Godown: 'godown', StockItem: 'stock item' };
export const isStockType = (t: unknown): t is StockType => STOCK_TYPES.includes(t as StockType);

export function readStock(x: any): StockInput {
  if (!isStockType(x?.type)) throw new SyntaxError('unknown record type');
  return {
    type: x.type, companyGuid: str(x.companyGuid), name: clean(x.name), underGuid: str(x.underGuid),
    formalName: clean(x.formalName), decimals: str(x.decimals).trim(), categoryGuid: str(x.categoryGuid), unitGuid: str(x.unitGuid),
    godownGuid: str(x.godownGuid), quantity: str(x.quantity).trim().replace(/,/g, ''), rate: str(x.rate).trim(),
  };
}

/** The list a new record must not clash with, and the lists it is placed under. */
const listOf = (f: Inventory, t: StockType): { name: string; names: string[] }[] =>
  ({ Unit: f.units, StockGroup: f.groups, StockCategory: f.categories, Godown: f.godowns, StockItem: f.items })[t];
const underOf = (f: Inventory, t: StockType): StockMaster[] =>
  t === 'StockCategory' ? f.categories : t === 'Godown' ? f.godowns : t === 'Unit' ? [] : f.groups;

/** Whole units and up to `decimals` places. Null when it is not such a number (R18: Tally would round it without a word). */
export function quantityOf(s: string, decimals: number): number | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m || (m[2] ?? '').replace(/0+$/, '').length > decimals) return null;
  return Number(s);
}

export function checkStock(input: StockInput, f: Inventory): { message: StockMessage | null; issues: Issue[] } {
  const issues: Issue[] = [];
  const error = (field: string, message: string) => { issues.push({ field, level: 'error', message }); };
  const t = input.type;
  const key = nameKey(input.name);
  const noun = STOCK_NOUN[t];

  if (!key) error('name', t === 'Unit' ? 'Enter a symbol, such as kg or pcs.' : 'Enter a name.');
  else if (t === 'Unit' && !/^[\p{L}\p{N}.]{1,8}$/u.test(input.name)) error('name', 'Use up to 8 letters or digits, with no spaces, such as kg or pcs.'); // R15
  else if (input.name.length > 90 || hasControl(input.name)) error('name', 'Keep the name under 90 plain characters.');
  else {
    const same = listOf(f, t).find((x) => x.names.some((n) => nameKey(n) === key));
    if (same) error('name', `${same.name} already exists.${same.name === input.name ? '' : ' Tally ignores spaces, capitals and punctuation in names, so this counts as the same one.'}`);
  }

  let under = '';
  if (t !== 'Unit' && input.underGuid) {
    const u = underOf(f, t).find((x) => x.guid === input.underGuid);
    if (!u) error('under', `That ${t === 'Godown' ? 'godown' : t === 'StockCategory' ? 'category' : 'stock group'} is no longer in Tally. Choose again.`);
    else under = u.name;
  }

  let decimals = 0;
  let formalName = '';
  if (t === 'Unit') {
    formalName = input.formalName;
    if (!nameKey(formalName)) error('formalName', 'Enter the full name, such as Kilograms.');
    else if (formalName.length > 40 || hasControl(formalName)) error('formalName', 'Keep the full name under 40 plain characters.');
    else if (nameKey(formalName) === key) error('formalName', 'The full name must differ from the symbol.'); // R15: the same symbol and full name froze Tally
    if (!/^[0-4]$/.test(input.decimals)) error('decimals', 'Choose 0 to 4 decimal places.');
    else decimals = Number(input.decimals);
  }

  let category = '';
  let unit = '';
  let opening: StockMessage['opening'] = null;
  if (t === 'StockItem') {
    if (input.categoryGuid) {
      const c = f.categories.find((x) => x.guid === input.categoryGuid);
      if (!c) error('category', 'That category is no longer in Tally. Choose again.');
      else category = c.name;
    }
    const u = f.units.find((x) => x.guid === input.unitGuid);
    if (!u) error('unit', 'Choose the unit it is counted in.');
    else if (!u.simple) error('unit', 'This unit is made of two units. This app makes items only in simple units.');
    else unit = u.name;
    const filled = input.quantity || input.rate;
    if (filled) {
      const godown = f.godowns.find((x) => x.guid === input.godownGuid);
      if (!godown) error('godown', 'Choose where the opening stock is kept.');
      const q = u ? quantityOf(input.quantity, u.decimals) : null;
      if (u && (q === null || q <= 0)) error('quantity', u.decimals ? `Enter a quantity with at most ${u.decimals} decimal${u.decimals === 1 ? '' : 's'}.` : `${u.name} has no decimals. Enter a whole number.`);
      const rate = parseAmount(input.rate);
      if (rate === null || rate <= 0) error('rate', 'Enter the rate per unit, with at most two decimals.');
      if (godown && q && rate) {
        const value = Math.round(q * rate);
        if (value <= 0) error('rate', 'The opening value comes to zero.');
        else opening = { godown: godown.name, quantity: input.quantity.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''), rate, paise: value };
      }
    }
  }

  if (issues.some((i) => i.level === 'error')) return { message: null, issues };
  if (t === 'StockItem' && !f.units.length) issues.push({ field: 'unit', level: 'warning', message: 'Make a unit first.' });
  return { issues, message: { type: t, name: input.name, under, formalName, decimals, category, unit, opening } };
}

/** The saved record, compared with what was approved (R13). Null when there is none. */
export function stockDifferences(m: StockMessage, f: Inventory): { guid: string; differences: string[] } | null {
  const key = nameKey(m.name);
  const found = listOf(f, m.type).find((x) => nameKey(x.name) === key) as any;
  if (!found) return null;
  const out: string[] = [];
  const same = (what: string, want: string, got: string) => { if (want !== got) out.push(`${what}: approved ${want || 'blank'}, Tally has ${got || 'blank'}`); };
  same('Name', m.name, found.name);
  if (m.type === 'Unit') {
    same('Full name', m.formalName, found.formalName);
    same('Decimal places', String(m.decimals), String(found.decimals));
  } else same('Under', m.under || 'Primary', found.under || 'Primary');
  if (m.type === 'StockItem') {
    same('Category', m.category, found.category);
    same('Unit', m.unit, found.unit);
    const qty = (s: string) => { const n = /^\s*([\d.]+)/.exec(s); return n ? String(Number(n[1])) : ''; };
    same('Opening quantity', m.opening ? String(Number(m.opening.quantity)) : '', qty(found.opening.quantity));
    const value = found.opening.paise;
    same('Opening value', m.opening ? (m.opening.paise / 100).toFixed(2) : '0.00', value === null ? 'something unreadable' : (Math.abs(value) / 100).toFixed(2));
  }
  return { guid: found.guid, differences: out };
}
