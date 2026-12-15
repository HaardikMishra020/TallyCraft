// The audit trail of reconciliation runs (recon_trail in knowledge/db.ts), worked out in plain functions: what is new to add, which saved
// choices may be put back when the same file is chosen again, how often the person kept what the app called likely, and a run's summary.
// The trail is only added to; everything here reads it as it stands.
import type { NewTrail, Trail, TrailDecision } from '../knowledge/db.ts';
import type { Applied, Decided, Item, Proposal } from './graph.ts';

/** What the person decides on the review screen. The other words in the trail are suggestions and what Tally confirmed. */
const CHOICES = new Set<TrailDecision>(['accepted', 'changed', 'rejected', 'pending']);
const isChoice = (t: Trail) => CHOICES.has(t.decision) && t.category !== '';
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What to add to a run's trail: a suggestion only when it differs from the last one recorded for that item, a choice only when it differs
 * from the last choice (or follows a new suggestion), and every outcome. Saving twice, or reviewing after a save, repeats nothing.
 */
export function trailFor(existing: Trail[], s: { items: Item[]; decisions: Decided[]; results: Applied[] }): NewTrail[] {
  const suggested = new Map<string, Trail>(), chose = new Map<string, Trail>();
  for (const t of existing) {
    if (t.decision === 'suggested') { suggested.set(t.item, t); chose.delete(t.item); } else if (isChoice(t)) chose.set(t.item, t);
  }
  const out: NewTrail[] = [];
  const fresh = new Set<string>();
  for (const it of s.items) {
    const last = suggested.get(it.id);
    if (last && same(last.proposal, it.proposal) && last.confidence === (it.confidence ?? '') && last.method === it.method) continue;
    out.push({ item: it.id, category: it.category, method: it.method, confidence: it.confidence ?? '', proposal: it.proposal, evidence: it.evidence, decision: 'suggested' });
    fresh.add(it.id);
  }
  const was = new Map(s.items.map((it) => [it.id, it]));
  for (const c of s.decisions) {
    const before = was.get(c.id);
    if (!before) continue;
    const decision: TrailDecision = c.choice === 'reject' ? 'rejected' : c.choice === 'leave' ? 'pending' : same(c.proposal, before.proposal) ? 'accepted' : 'changed';
    const last = chose.get(c.id);
    if (!fresh.has(c.id) && last && last.decision === decision && same(last.proposal, c.proposal)) continue;
    out.push({ item: c.id, category: before.category, proposal: c.proposal, decision });
  }
  for (const r of s.results) out.push({ item: r.id, category: '', decision: r.outcome, detail: r.detail.slice(0, 300) });
  return out;
}

/** A choice the review screen can show as already made. */
export type Saved = { choice: Decided['choice']; proposal: Proposal | null; at: number };

/**
 * The person's last choice on each item, put back only where it still fits what the app finds now: never on an item whose work was
 * carried out (posted, or matched and its Bank Date set), and a proposal only if it is one the app offers now, or a new voucher the
 * person picked a ledger for on a line still not in Tally. Everything put back is checked again before it reaches Tally.
 */
export function savedChoices(trail: Trail[], items: Item[], ledgerExists: (guid: string) => boolean): Map<string, Saved> {
  const last = new Map<string, Trail>(), choice = new Map<string, Trail>();
  for (const t of trail) {
    if (t.decision === 'suggested') continue;
    last.set(t.item, t);
    if (isChoice(t)) choice.set(t.item, t);
  }
  const out = new Map<string, Saved>();
  for (const it of items) {
    const c = choice.get(it.id), l = last.get(it.id);
    if (!c || (l && (l.decision === 'posted' || l.decision === 'cleared'))) continue;
    if (c.decision === 'rejected') { out.set(it.id, { choice: 'reject', proposal: null, at: c.at }); continue; }
    if (c.decision === 'pending') { out.set(it.id, { choice: 'leave', proposal: null, at: c.at }); continue; }
    const p = c.proposal as Proposal | null;
    if (!p) continue;
    const offered = [it.proposal, ...it.alternatives.map((a) => a.proposal)].some((x) => same(x, p));
    const picked = p.action === 'post' && it.group !== 'matched' && it.row != null && ledgerExists(p.counterGuid);
    if (offered || picked) out.set(it.id, { choice: 'accept', proposal: p, at: c.at });
  }
  return out;
}

/** How often the person kept a suggestion the app called likely, by how it was found. Exact matches are left out: they have their own group. */
export type Kept = Map<string, { high: number; kept: number }>;
export function recordOf(trails: Trail[][]): Kept {
  const out: Kept = new Map();
  const count = (s: Trail, d: Trail | null) => {
    if (s.confidence !== 'high' || s.method === 'exact' || !d || d.decision === 'pending') return;
    const r = out.get(s.method ?? '') ?? { high: 0, kept: 0 };
    r.high++;
    if (d.decision === 'accepted') r.kept++;
    out.set(s.method ?? '', r);
  };
  for (const trail of trails) {
    const open = new Map<string, { s: Trail; d: Trail | null }>();
    for (const t of trail) {
      if (t.decision === 'suggested') { const o = open.get(t.item); if (o) count(o.s, o.d); open.set(t.item, { s: t, d: null }); } else if (isChoice(t)) { const o = open.get(t.item); if (o) o.d = t; }
    }
    for (const o of open.values()) count(o.s, o.d);
  }
  return out;
}
/** Below this share kept, out of at least this many, "likely" is not earned and the checker says "check" instead, as trustOf does for learning. */
export const KEEP = 0.95, ENOUGH = 20;
export const lowered = (r: Kept) => new Map([...r].filter(([, x]) => x.high >= ENOUGH && x.kept / x.high < KEEP));

/** A run at a glance: the last word on each item. */
export function summaryOf(trail: Trail[]) {
  const last = new Map<string, TrailDecision>(), choice = new Map<string, TrailDecision>();
  for (const t of trail) {
    if (t.decision === 'suggested') { if (!last.has(t.item)) last.set(t.item, t.decision); continue; }
    last.set(t.item, t.decision);
    if (isChoice(t)) choice.set(t.item, t.decision);
  }
  const n = (m: Map<string, TrailDecision>, d: TrailDecision) => [...m.values()].filter((x) => x === d).length;
  return {
    items: last.size, undecided: [...last.keys()].filter((k) => !choice.has(k)).length,
    accepted: n(choice, 'accepted'), changed: n(choice, 'changed'), rejected: n(choice, 'rejected'), pending: n(choice, 'pending'),
    posted: n(last, 'posted'), cleared: n(last, 'cleared'), failed: n(last, 'failed'),
  };
}
