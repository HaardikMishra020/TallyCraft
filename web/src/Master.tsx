import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Issue } from '../../server/entries.ts';
import { DUTY_HEADS, isPartyGroup, type MasterInput, type MasterType } from '../../server/masters.ts';
import type { Target } from '../../server/changes.ts';
import { Amount } from './Amount.tsx';
import { Approval, useFlow } from './Approval.tsx';
import { balance, type DraftView, type Group, type MasterMessage, type OpenCompany } from './api.ts';
import { Key, useKeys } from './keys.tsx';
import { Picker } from './Picker.tsx';
import { Rosette } from './Rosette.tsx';
import { sameForm, type MasterForm } from './work.ts';

/** Everyday words for Tally's own groups. */
const COMMON: [label: string, builtIn: string][] = [
  ['Customer', 'Sundry Debtors'], ['Supplier', 'Sundry Creditors'], ['Bank account', 'Bank Accounts'], ['Expense', 'Indirect Expenses'], ['Sales', 'Sales Accounts'],
  ['Purchases', 'Purchase Accounts'], ['Other income', 'Indirect Incomes'], ['Tax', 'Duties & Taxes'], ['Capital', 'Capital Account'], ['Loan taken', 'Loans (Liability)'],
  ['Equipment', 'Fixed Assets'],
];

/** Groups whose balance is normally a credit. */
const OWED = ['Sundry Creditors', 'Capital Account', 'Reserves & Surplus', 'Current Liabilities', 'Duties & Taxes', 'Provisions', 'Loans (Liability)', 'Secured Loans', 'Unsecured Loans', 'Bank OD A/c'];

/** Where a group sits, from the nearest one up. */
export const pathOf = (g: Group, groups: Group[]) => {
  const out: string[] = [];
  for (let x = groups.find((y) => y.name === g.parent); x && out.length < 20; x = groups.find((y) => y.name === x!.parent)) out.push(x.name);
  return out.length ? `Under ${out.join(', ')}` : 'Main group';
};

type Props = {
  /** Set when a saved record is changed or copied. */
  target?: Target | null; heading?: string;
  type: MasterType; company: OpenCompany; offline: boolean; visible: boolean; groups: Group[];
  form: MasterForm; setForm: (f: (x: MasterForm) => MasterForm) => void;
  draft: DraftView<MasterMessage> | null; setDraft: (d: DraftView<MasterMessage> | null) => void;
  checked: (d: DraftView<MasterMessage>, sent: MasterForm) => void; onPosted: () => void; back: () => void; next: { label: string; go: () => void };
};

export function Master({ type, company, offline, visible, groups, form, setForm, draft, setDraft, checked, onPosted, back, next, target = null, heading }: Props) {
  const id = useId();
  const noun = type.toLowerCase();
  const ledger = type === 'Ledger';
  const [issues, setIssues] = useState<Issue[]>([]);
  const flow = useFlow({ draft, setDraft, noun, onPosted, finish: next.go });
  const { busy, error, setError } = flow;
  const el = useRef<HTMLFormElement>(null);
  const editing = visible && !draft;
  useEffect(() => {
    if (editing && !el.current?.contains(document.activeElement)) el.current?.querySelector<HTMLElement>(form.name && !target ? '[data-field=group] input' : 'input')?.focus();
  }, [editing]);
  const toFix = useRef(false);
  useEffect(() => { if (toFix.current) { toFix.current = false; el.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus(); } }, [issues]);

  const issue = (f: string) => issues.filter((i) => i.field === f && i.level === 'error').map((i) => i.message).join(' ');
  const set = (change: Partial<MasterForm>, ...fields: string[]) => { setForm((x) => ({ ...x, ...change })); setIssues((x) => x.filter((i) => !fields.includes(i.field))); };
  const group = groups.find((g) => g.guid === form.groupGuid);
  const canOpen = ledger && !!group && !group.revenue && group.builtIn !== 'Stock-in-Hand';
  const choose = (groupGuid: string) => {
    const g = groups.find((x) => x.guid === groupGuid);
    set({ groupGuid, billWise: isPartyGroup(g), dutyHead: '', openingSide: OWED.includes(g?.builtIn ?? '') ? 'Cr' : 'Dr' }, 'group', 'opening', 'dutyHead');
  };
  const common = COMMON.flatMap(([label, builtIn]) => {
    const g = groups.find((x) => x.builtIn === builtIn && !groups.some((y) => y.name === x.parent && y.builtIn === builtIn));
    return g ? [{ label, guid: g.guid }] : [];
  });

  const newest = useRef(form);
  newest.current = form;
  async function check() {
    if (busy || offline) return;
    const sent = form;
    const r = await flow.prepare({ ...form, opening: canOpen ? form.opening : '', type, target, companyGuid: company.guid }, () => sameForm(newest.current, sent));
    if (!r || r === 'changed') return;
    toFix.current = !r.draft;
    setIssues(r.issues);
    if (r.draft) checked(r.draft, sent);
  }
  useKeys({ 'Ctrl+A': () => void check(), Escape: back, 'Ctrl+Q': back }, editing);

  if (draft) {
    const m = draft.message;
    return (
      <Approval draft={draft} name={type} tone="Plain" flow={flow} offline={offline} visible={visible} edit={() => { setError(''); setDraft(null); }} next={next}
        facts={<>
          {ledger ? <p><span>Opening balance</span><b>{m.opening ? balance(m.opening) : 'None'}</b></p> : <p><span>Can hold</span>Ledgers and other groups</p>}
          <div>
            {ledger && <p><span>Balance kept bill by bill</span>{m.billWise ? 'Yes' : 'No'}</p>}
            {m.dutyHead && <p><span>GST type</span>{m.dutyHead}</p>}
          </div>
          <p><span>In the books of</span>{draft.company}</p>
        </>}>
        <div className="sum name"><b>{m.name}</b></div>
        <div className="sides"><p><span>{ledger ? 'In the group' : 'Under'}</span><b>{m.group}</b></p></div>
      </Approval>
    );
  }

  const onEnter = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement) || e.nativeEvent.isComposing || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const boxes = [...el.current!.querySelectorAll('input')];
    const following = boxes[boxes.indexOf(e.target) + 1];
    if (following) { following.focus(); following.select(); } else void check();
  };
  return (
    <form className="voucher" ref={el} noValidate onSubmit={(e) => { e.preventDefault(); void check(); }} onKeyDown={onEnter} aria-label={`${type} form`}>
      <div className="note Plain">
        <Rosette />
        <h2>{heading ?? `New ${noun}`}</h2>
        <div className="field title" data-field="name">
          <label htmlFor={`${id}-name`}>Name</label>
          <input id={`${id}-name`} autoComplete="off" maxLength={120} value={form.name} aria-invalid={!!issue('name')} aria-describedby={`${id}-name-hint`} onChange={(e) => set({ name: e.target.value }, 'name')} />
          <p id={`${id}-name-hint`} className={issue('name') ? 'hint bad' : 'hint'}>{issue('name')}</p>
        </div>
        <div className="title">
          {ledger && (
            <div className="chips" role="group" aria-label="What it is for">
              {common.map((c) => <button type="button" key={c.label} aria-pressed={form.groupGuid === c.guid} onClick={() => choose(c.guid)}>{c.label}</button>)}
            </div>
          )}
          <Picker field="group" label={ledger ? 'Group' : 'Under which group'} what="group" creates={ledger ? 'Group' : undefined} value={form.groupGuid} onChange={choose} error={issue('group')}
            options={groups.map((g) => ({ guid: g.guid, name: g.name, detail: pathOf(g, groups) }))}
            hint={group ? pathOf(group, groups) : ledger ? 'Choose what it is for, or search all groups. The group decides where it appears in your reports.' : ''} />
        </div>
      </div>
      {ledger && group && (
        <div className="below">
          <div className="stack">
            {canOpen ? (
              <div className="field" data-field="opening">
                <label htmlFor={`${id}-opening`}>Opening balance <i>optional</i></label>
                <div className="inline">
                  <Amount id={`${id}-opening`} value={form.opening} invalid={!!issue('opening')} describedBy={`${id}-opening-hint`} onChange={(opening) => set({ opening }, 'opening')} />
                  <div className="segments" role="group" aria-label="Side of the opening balance">
                    {(['Dr', 'Cr'] as const).map((s) => <button type="button" key={s} aria-pressed={form.openingSide === s} onClick={() => set({ openingSide: s }, 'opening')}>{s === 'Dr' ? 'Debit' : 'Credit'}</button>)}
                  </div>
                </div>
                <p id={`${id}-opening-hint`} className={issue('opening') ? 'hint bad' : 'hint'}>
                  {issue('opening') || (isPartyGroup(group) ? 'Debit: they owe you. Credit: you owe them.' : 'What it held on the day your books began.')}</p>
              </div>
            ) : <p className="hint">{group.revenue ? 'Income and expense ledgers start at zero.' : 'Enter opening stock in Tally.'}</p>}
          </div>
          <div className="stack">
            {isPartyGroup(group) && (
              <label className="choice"><input type="checkbox" checked={form.billWise} onChange={(e) => set({ billWise: e.target.checked })} />
                <span>Keep its balance bill by bill<small>Receipts and payments can then be matched to each bill.</small></span></label>
            )}
            {group.builtIn === 'Duties & Taxes' && (
              <div className="field" data-field="dutyHead">
                <label htmlFor={`${id}-duty`}>GST type</label>
                <select id={`${id}-duty`} value={form.dutyHead} onChange={(e) => set({ dutyHead: e.target.value as MasterInput['dutyHead'] }, 'dutyHead')}>
                  <option value="">Not a GST ledger</option>{DUTY_HEADS.map((h) => <option key={h}>{h}</option>)}
                </select>
                <p className="hint bad">{issue('dutyHead')}</p>
              </div>
            )}
          </div>
        </div>
      )}
      {error && <p className="alert bad" role="alert">{error}</p>}
      <div className="actions">
        <button className="primary" aria-disabled={busy || offline}>{busy ? 'Checking…' : target ? 'Review changes' : `Review ${noun}`} <Key>Ctrl A</Key></button>
        <button type="button" onClick={back}>Back <Key>Esc</Key></button>
        <span className="aside">Nothing is saved until you approve it.</span>
      </div>
    </form>
  );
}
