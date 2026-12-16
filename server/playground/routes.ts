// The Playground's web routes (docs/PLAYGROUND_PLAN.md). Off unless the server sets TALLY_CRAFT_PLAYGROUND=1; on a site with accounts the
// owner chooses whether only they see it, or everyone. When a person may not see it, app.ts answers as if these routes did not exist.
import fs from 'node:fs';
import { Refused } from '../posting.ts';
import type { Mine } from '../knowledge/db.ts';
import { CATEGORIES } from '../reconcile/categories/index.ts';
import { loadStatement, shownOf, type Deps } from '../reconcile/routes.ts';
import { builtInGraphs } from './graphs.ts';
import { learned } from '../knowledge/learn.ts';
import { watchOk } from '../reconcile/steps.ts';
import { compare, newProgress, runBuiltIn, runWorkflow, type AgentSetup, type Progress, type RunItem } from './run.ts';
import { compile, NODE_TYPES, template, validate } from './workflow.ts';

export type ShownTo = 'owner' | 'everyone';

/** The owner's choice of who sees the Playground, kept in the data folder beside the database. "owner" until they choose. */
export class PlaygroundAccess {
  #file: string;
  constructor(file: string) { this.#file = file; }
  get shownTo(): ShownTo {
    try { return JSON.parse(fs.readFileSync(this.#file, 'utf8'))?.shownTo === 'everyone' ? 'everyone' : 'owner'; } catch { return 'owner'; }
  }
  set shownTo(to: ShownTo) { fs.writeFileSync(this.#file, JSON.stringify({ shownTo: to }, null, 2)); }
}

/** Whether the module is switched on for this server. */
export const playgroundOn = (env: NodeJS.ProcessEnv) => env.TALLY_CRAFT_PLAYGROUND === '1';

/** At most this many saved workflows per person. */
export const MAX_WORKFLOWS = 50;
const nameOf = (x: unknown) => {
  const name = typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > 80) throw new Refused('Give the workflow a name of up to 80 characters.');
  return name;
};
/** What a workflow may use, for the page: each kind of node, and each category with its strategies. */
const palette = () => ({
  nodeTypes: NODE_TYPES,
  categories: CATEGORIES.map((c) => ({ key: c.key, label: c.label, on: c.on, strategies: c.strategies.map((s) => ({ key: s.key, label: s.label, about: s.about })) })),
});

/**
 * For one person who may see it (app.ts makes one per desk). `owner`: may choose who sees it (on a site with accounts; on the laptop there is no
 * one else). Workflows are the person's own (knowledge `as(user)`). A run reads Tally exactly as Reconcile does and keeps nothing.
 */
export function playgroundRoutes(o: { access: PlaygroundAccess; owner: boolean; accounts: boolean; knowledge: Mine; reconcile: Deps }) {
  /** One run at a time for each person: a run settles every line of a statement, twice (the workflow, then the built-in to compare). */
  let running = false;
  /** How far the latest run has got, for the page that started it (by its watch token). Counts only, in memory. */
  let progress: { watch: string; p: Progress } | null = null;

  function saved(id: unknown) {
    const w = Number.isInteger(Number(id)) ? o.knowledge.workflow(Number(id)) : null;
    if (!w) throw new Refused('This workflow was not found. It may have been deleted.');
    const { workflow, problems } = validate(JSON.parse(w.body));
    return { id: w.id, name: w.name, updated: w.updated, workflow, problems };
  }

  function save(body: any) {
    const name = nameOf(body?.name);
    const { workflow, problems } = validate(body?.workflow);
    if (!workflow) throw new Refused(`This workflow cannot be saved yet: ${problems.slice(0, 5).join(' ')}`);
    const id = body?.id == null ? null : Number(body.id);
    if (id == null && o.knowledge.workflows().length >= MAX_WORKFLOWS) throw new Refused(`You have ${MAX_WORKFLOWS} workflows saved. Delete one first.`);
    const done = o.knowledge.saveWorkflow(id != null && Number.isInteger(id) ? id : null, name, JSON.stringify(workflow));
    if (done == null) throw new Refused('This workflow was not found. It may have been deleted.');
    return { id: done, workflows: o.knowledge.workflows() };
  }

  async function run(body: any) {
    const { workflow, problems } = body?.id != null ? saved(body.id) : validate(body?.workflow);
    if (!workflow) throw new Refused(`This workflow cannot run yet: ${problems.slice(0, 5).join(' ')}`);
    if (running) throw new Refused('A workflow is already running. Wait for it to finish.');
    // "Ask the AI" asks only when the person agreed for this run (`ask: true`, after the page said what is sent), with the provider they chose.
    // Without it the node passes every line on, so the rest of the workflow can be tried without the AI.
    let agent: AgentSetup | null = null;
    if (body?.ask === true && workflow.nodes.some((n) => n.type === 'ai')) {
      const { reader, key, id, name } = await o.reconcile.ai(body?.provider);
      if (!reader.agent) throw new Refused(`The AI agent works with Claude or Groq, which can use tools. ${name} cannot yet: choose Claude or Groq in Settings, or run without asking the AI.`);
      const chat = reader.agent;
      agent = { chat: (job) => chat(key, job), provider: id, model: reader.model ?? name, learned: learned(o.reconcile.knowledge.decisions(String(body?.companyGuid ?? '')), Date.now()) };
    }
    running = true;
    const p = newProgress();
    if (watchOk(body?.watch)) progress = { watch: body.watch, p };
    try {
      const t = Date.now();
      // The same work as Reconcile's, without recording anything: no run, no trail, no steps.
      const { loaded, book, carried, period } = await loadStatement(o.reconcile, body, { add: () => {} });
      const mine = await runWorkflow(loaded, compile(workflow), p, agent);
      // The built-in Reconcile on the same work, to say what the workflow changes. The phase 2 tests show the template changes nothing.
      const items = shownOf(compare(mine, await runBuiltIn(loaded, p)), book, carried, period.from) as RunItem[];
      p.phase = 'done';
      return {
        period, ms: Date.now() - t, items, ai: agent ? { model: agent.model, asked: p.asked, stopped: p.aiStopped } : null,
        entries: Object.fromEntries(book.map((b) => [b.guid, { type: b.type, number: b.number, date: b.date, paise: b.paise, direction: b.direction, others: b.others }])),
        lines: loaded.lines.map((l) => ({ row: l.row, date: l.date, paise: l.paise, direction: l.direction })),
      };
    } catch (e) { p.phase = 'failed'; throw e; } finally { running = false; }
  }

  return async (method: string, b: string | undefined, url: URL, body: any): Promise<unknown> => {
    if (method === 'GET' && b === 'graphs') return { graphs: builtInGraphs() };
    if (method === 'GET' && b === 'workflows') return { workflows: o.knowledge.workflows(), template: template(), ...palette() };
    if (method === 'GET' && b === 'workflow') return saved(url.searchParams.get('id'));
    if (method === 'POST' && b === 'save') return save(body);
    if (method === 'POST' && b === 'delete') { o.knowledge.deleteWorkflow(Number(body?.id)); return { workflows: o.knowledge.workflows() }; }
    if (method === 'POST' && b === 'check') return { problems: validate(body?.workflow).problems };
    if (method === 'POST' && b === 'run') return run(body);
    if (method === 'GET' && b === 'progress') {
      const watch = url.searchParams.get('watch');
      return { progress: watchOk(watch) && progress?.watch === watch ? progress.p : null };
    }
    if (method === 'POST' && b === 'shown-to') {
      if (!o.accounts || !o.owner) throw new Refused('Only the owner of this site chooses who sees the Playground.');
      if (body?.shownTo !== 'owner' && body?.shownTo !== 'everyone') throw new Refused('Choose who sees the Playground.');
      o.access.shownTo = body.shownTo;
      return { shownTo: o.access.shownTo };
    }
    return undefined;
  };
}
