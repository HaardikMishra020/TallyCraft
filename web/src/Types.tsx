import { useRef, type KeyboardEvent } from 'react';
import { typeProblem } from '../../server/vouchers.ts';
import type { Setup, VoucherType } from './api.ts';
import { Key, useKeys } from './keys.tsx';

/** The keys TallyPrime uses, by Tally's own name for the type. */
export const TYPE_KEYS: Record<string, string> = { Contra: 'F4', Payment: 'F5', Receipt: 'F6', Journal: 'F7', Sales: 'F8', Purchase: 'F9',
  'Credit Note': 'Alt F6', 'Debit Note': 'Alt F5', 'Stock Journal': 'Alt F7', 'Delivery Note': 'Alt F8', 'Receipt Note': 'Alt F9',
  'Sales Order': 'Ctrl F8', 'Purchase Order': 'Ctrl F9', 'Rejections In': 'Ctrl F6', 'Rejections Out': 'Ctrl F5',
};
const USE: Record<string, string> = {
  Contra: 'Move money between cash and bank', Payment: 'Money paid out', Receipt: 'Money received', Journal: 'Adjust ledgers without cash or bank', Sales: 'Sell goods or services',
  Purchase: 'Buy goods or services', 'Credit Note': 'A customer returns goods or gets a reduction', 'Debit Note': 'You return goods to a supplier, or get a reduction',
  'Stock Journal': 'Use up, make or move goods', 'Sales Order': 'A customer’s order', 'Purchase Order': 'Your order to a supplier', 'Delivery Note': 'Goods sent before the invoice',
  'Receipt Note': 'Goods received before the invoice', 'Rejections In': 'Goods a customer sent back', 'Rejections Out': 'Goods you sent back', Memorandum: 'Note something without changing the accounts',
};
const ORDER = Object.keys(USE);

export const pageOf = (t: VoucherType) => (!t.own && t.base === 'Receipt' ? 'receipt' : !t.own && t.base === 'Payment' ? 'payment' : `voucher/${encodeURIComponent(t.name)}`);

/** Everything that can be made, and why the rest cannot. */
export function Types({ setup, back }: { setup: Setup; back: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  const rank = (t: VoucherType) => ORDER.indexOf(t.base) * 2 + Number(t.own);
  const ready = setup.types.filter((t) => !typeProblem(t)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const not = setup.types.filter(typeProblem);
  const reasons = [...new Set(not.map(typeProblem))].map((why) => ({ why, names: not.filter((t) => typeProblem(t) === why).map((t) => t.name) }))
    .sort((a, b) => b.names.length - a.names.length);
  const move = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const all = [...list.current!.querySelectorAll<HTMLElement>('a')];
    const to = all[all.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (to) { e.preventDefault(); to.focus(); }
  };
  useKeys({ Escape: back });
  const row = (name: string, use: string, href: string, key?: string) => (
    <li key={href}><a href={`#${href}`}><b>{name}</b><span>{use}</span>{key && <Key>{key}</Key>}</a></li>
  );
  return (
    <div className="types" ref={list} onKeyDown={move}>
      <section aria-labelledby="types-vouchers">
        <h2 id="types-vouchers">Vouchers</h2>
        <ul>{ready.map((t) => row(t.name, t.own ? `Your own type, based on ${t.base}` : USE[t.base], pageOf(t), t.own ? undefined : TYPE_KEYS[t.base]))}</ul>
      </section>
      <div>
        <section aria-labelledby="types-masters">
          <h2 id="types-masters">Ledgers and groups</h2>
          <ul>{row('Ledger', 'A customer, supplier, bank, expense or other account', 'ledger', 'Alt C')}{row('Group', 'A heading that ledgers are sorted under', 'group')}</ul>
        </section>
        {reasons.length > 0 && (
          <section aria-labelledby="types-not">
            <h2 id="types-not">Not available here</h2>
            <dl>{reasons.map((r) => <div key={r.why}><dt>{r.names.join(', ')}</dt><dd>{r.why}</dd></div>)}</dl>
          </section>
        )}
      </div>
    </div>
  );
}
