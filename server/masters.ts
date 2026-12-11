// What makes a new ledger or group, or a change to a ledger, safe to send.
import { clean, hasControl, parseAmount, str, type Issue } from './entries.ts';
import type { DutyHead, MasterMessage } from './tally/catalog.ts';
import type { Group, Ledger } from './tally/client.ts';

export type MasterType = 'Ledger' | 'Group';
export type MasterInput = {
  type: MasterType; companyGuid: string; name: string; groupGuid: string;
  billWise: boolean; opening: string; openingSide: 'Dr' | 'Cr'; dutyHead: DutyHead | '';
};
/** Groups whose balance is normally a credit. */
export const OWED = ['Sundry Creditors', 'Capital Account', 'Reserves & Surplus', 'Current Liabilities', 'Duties & Taxes', 'Provisions', 'Loans (Liability)', 'Secured Loans', 'Unsecured Loans', 'Bank OD A/c'];
export const DUTY_HEADS: DutyHead[] = ['CGST', 'SGST/UTGST', 'IGST'];

/** Tally treats "A.B. Traders", "AB Traders" and "ab-traders" as one name, and would change the old record (R17). */
export const nameKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');

/** Customers and suppliers, whose balances Tally normally keeps bill by bill. */
export const isPartyGroup = (g: Group | undefined) => g?.builtIn === 'Sundry Debtors' || g?.builtIn === 'Sundry Creditors';

export function readMaster(x: any): MasterInput {
  if (x?.type !== 'Ledger' && x?.type !== 'Group') throw new SyntaxError('unknown record type');
  return {
    type: x.type, companyGuid: str(x.companyGuid), name: clean(x.name), groupGuid: str(x.groupGuid),
    billWise: x.billWise === true, opening: str(x.opening).trim(), openingSide: x.openingSide === 'Cr' ? 'Cr' : 'Dr',
    dutyHead: DUTY_HEADS.includes(x.dutyHead) ? x.dutyHead : '',
  };
}

/** A saved ledger in the shape that is approved. Null when its opening balance cannot be read. */
export const messageOf = (l: Ledger): MasterMessage | null => (l.opening === null ? null
  : { type: 'Ledger', name: l.name, group: l.group, billWise: l.billWise, opening: l.opening, dutyHead: l.dutyHead || null });

/** `self` is the ledger being changed, if any. */
export function checkMaster(input: MasterInput, f: { groups: Group[]; ledgers: Ledger[] }, self: Ledger | null = null): { message: MasterMessage | null; issues: Issue[] } {
  const issues: Issue[] = [];
  const error = (field: string, message: string) => { issues.push({ field, level: 'error', message }); };
  const ledger = input.type === 'Ledger';
  const key = nameKey(input.name);

  if (!key) error('name', 'Enter a name.');
  else if (input.name.length > 90 || hasControl(input.name)) error('name', 'Keep the name under 90 plain characters.');
  else {
    const taken = (all: { name: string; names: string[] }[]) => all.find((x) => x !== self && x.names.some((n) => nameKey(n) === key));
    const same = taken(ledger ? f.ledgers : f.groups);
    if (self && self.name !== input.name && self.names.slice(1).some((n) => nameKey(n) === key)) error('name', `${input.name} is already another name of this ledger.`);
    const other = taken(ledger ? f.groups : f.ledgers);
    if (same) {
      error('name', `${same.name} already exists.${same.name === input.name ? '' : ' Tally ignores spaces, capitals and punctuation in names, so this counts as the same one.'}`);
    } else if (other) issues.push({ field: 'name', level: 'warning', message: `There is also a ${ledger ? 'group' : 'ledger'} called ${other.name}.` });
  }

  const group = f.groups.find((g) => g.guid && g.guid === input.groupGuid);
  if (!group) error('group', ledger ? 'Choose the group this ledger belongs to.' : 'Choose the group this one goes under.');

  let opening = 0;
  if (ledger && input.opening && !/^0*(\.0*)?$/.test(input.opening)) {
    const p = parseAmount(input.opening);
    if (p === null) error('opening', 'Enter an amount with at most two decimals, or leave this empty.');
    else if (group?.revenue) error('opening', 'Income and expense ledgers start at zero.');
    else if (group?.builtIn === 'Stock-in-Hand') error('opening', 'Enter opening stock in Tally.');
    else opening = input.openingSide === 'Dr' ? -p : p;
  }
  if (ledger && input.dutyHead && group && group.builtIn !== 'Duties & Taxes') error('dutyHead', 'Only a ledger under Duties & Taxes can be a GST ledger.');

  if (self?.openingBills && opening !== self.opening) error('opening', 'This opening balance is split into bills. Change it in Tally.');
  if (self && group && group.name !== self.group) issues.push({ field: 'group', level: 'warning', message: `Everything ever entered in ${self.name} moves with it, in reports of past periods too.` });
  if (self?.billWise && !input.billWise) issues.push({ field: 'billWise', level: 'warning', message: 'Its open bills will no longer be listed or matched.' });
  // A GST type this app does not offer, such as Cess, stays as it is.
  const kept = self && group?.builtIn === 'Duties & Taxes' && self.dutyHead && !DUTY_HEADS.includes(self.dutyHead as DutyHead) ? self.dutyHead : '';

  if (issues.some((i) => i.level === 'error')) return { message: null, issues };
  return { issues, message: { type: input.type, name: input.name, group: group!.name, billWise: ledger && input.billWise, opening, dutyHead: (ledger && (input.dutyHead || kept)) || null } };
}

/** The saved record, compared with what was approved (R13). Null when there is none. A changed ledger is found by its GUID, as its name may be what changed. */
export function masterDifferences(m: MasterMessage, f: { groups: Group[]; ledgers: Ledger[] }, guid = ''): { guid: string; differences: string[] } | null {
  const key = nameKey(m.name);
  const out: string[] = [];
  const same = (what: string, want: string, got: string) => { if (want !== got) out.push(`${what}: approved ${want || 'blank'}, Tally has ${got || 'blank'}`); };
  const found = (m.type === 'Ledger' ? f.ledgers : f.groups).find((x) => (guid ? x.guid === guid : nameKey(x.name) === key));
  if (!found) return null;
  same('Name', m.name, found.name);
  if (m.type === 'Group') same('Under', m.group, (found as Group).parent);
  else {
    const l = found as Ledger;
    const amount = (p: number | null) => (p === null ? 'something unreadable' : `${(Math.abs(p) / 100).toFixed(2)}${p ? (p < 0 ? ' Dr' : ' Cr') : ''}`);
    same('Group', m.group, l.group);
    same('Bill by bill', m.billWise ? 'yes' : 'no', l.billWise ? 'yes' : 'no');
    same('Opening balance', amount(m.opening), amount(l.opening));
    same('GST type', m.dutyHead ?? '', l.dutyHead);
  }
  return { guid: found.guid, differences: out };
}
