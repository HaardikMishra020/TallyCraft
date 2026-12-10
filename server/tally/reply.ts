// The only place Tally's replies are interpreted (R4, R11).

export class BadReply extends Error {}

type Json = any;

/** Tally returns a field as a plain value or as {type, value}. */
export function val(x: Json): Json {
  return x !== null && typeof x === 'object' && 'value' in x ? x.value : x;
}

/** Text of a field. Tally marks built-in names with a leading control character. */
export function text(x: Json): string {
  const v = val(x);
  return v === undefined || v === null ? '' : String(v).replace(/^\u0004\s*/, '').trim();
}

/** A whole number, such as an ID or a count. Never guesses. */
export function int(x: Json): number {
  const s = text(x);
  if (!/^-?\d+$/.test(s)) throw new BadReply(`Tally sent "${s}" where a whole number was expected`);
  return Number(s);
}

/** An amount in paise. Blank is zero, anything unreadable is an error. Debit is negative, as in Tally. */
export function paise(x: Json): number {
  const s = text(Array.isArray(x) ? x[0] : x).replace(/,/g, '');
  if (s === '') return 0;
  const m = /^(-?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(s);
  if (!m) throw new BadReply(`Tally sent "${s}" where an amount was expected`);
  const value = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  return m[1] && value ? -value : value;
}

export function list(x: Json): Json[] {
  return x === undefined || x === null ? [] : Array.isArray(x) ? x : [x];
}

export function rows(reply: Json): Json[] {
  if (text(reply?.status) !== '1' || !Array.isArray(reply?.data?.collection)) {
    throw new BadReply(list(reply?.error_list).join('; ') || 'Tally sent a reply the app does not recognise');
  }
  return reply.data.collection.filter((r: Json) => r?.metadata?.type);
}

export type WriteVerdict =
  | { kind: 'created' | 'updated'; masterId: number }
  | { kind: 'refused' }
  | { kind: 'exception' }
  | { kind: 'unclear'; why: string };

/** What creating one ledger or group, or changing any one record, did. After a create, "altered" means a record of that name was already there (R17). */
export function masterVerdict(reply: Json): 'created' | 'altered' | 'deleted' | 'refused' | 'exception' | 'unclear' {
  const r = reply?.data?.import_result;
  let c: Record<string, number>;
  try {
    c = Object.fromEntries(['created', 'altered', 'deleted', 'ignored', 'combined', 'cancelled', 'errors', 'exceptions'].map((k) => [k, int(r?.[k])]));
  } catch { return 'unclear'; }
  const total = Object.values(c).reduce((s, n) => s + n, 0);
  if (total === 1) {
    if (c.created) return 'created';
    if (c.altered || c.combined || c.cancelled) return 'altered';
    if (c.deleted) return 'deleted';
    if (c.exceptions) return 'exception';
    if (c.errors || c.ignored) return 'refused';
  }
  return 'unclear';
}

/** What one single-voucher write did. The overall status is ignored on purpose: it says success for failures too. */
export function writeVerdict(reply: Json): WriteVerdict {
  const r = reply?.data?.import_result;
  let c: Record<string, number>;
  try {
    c = Object.fromEntries(['created', 'altered', 'deleted', 'ignored', 'combined', 'cancelled', 'errors', 'exceptions', 'lastvchid']
      .map((k) => [k, int(r?.[k])]));
  } catch {
    return { kind: 'unclear', why: 'Tally did not report what it did' };
  }
  const changed = c.created + c.altered + c.deleted + c.combined + c.cancelled;
  if (changed === 0 && c.exceptions > 0) return { kind: 'exception' };
  if (changed === 0 && (c.errors > 0 || c.ignored > 0)) return { kind: 'refused' };
  if (changed === 1 && c.errors + c.exceptions + c.ignored === 0 && c.lastvchid > 0) {
    if (c.created === 1) return { kind: 'created', masterId: c.lastvchid };
    if (c.altered === 1) return { kind: 'updated', masterId: c.lastvchid };
  }
  return { kind: 'unclear', why: 'Tally reported an unexpected mix of results' };
}
