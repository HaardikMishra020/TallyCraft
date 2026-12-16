// The Playground's web routes (docs/PLAYGROUND_PLAN.md). Off unless the server sets TALLY_CRAFT_PLAYGROUND=1; on a site with accounts the
// owner chooses whether only they see it, or everyone. When a person may not see it, app.ts answers as if these routes did not exist.
import fs from 'node:fs';
import { Refused } from '../posting.ts';
import { builtInGraphs } from './graphs.ts';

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

/** For one person who may see it. `owner`: may choose who sees it (on a site with accounts; on the laptop there is no one else). */
export function playgroundRoutes(o: { access: PlaygroundAccess; owner: boolean; accounts: boolean }) {
  return (method: string, b: string | undefined, body: any): unknown => {
    if (method === 'GET' && b === 'graphs') return { graphs: builtInGraphs() };
    if (method === 'POST' && b === 'shown-to') {
      if (!o.accounts || !o.owner) throw new Refused('Only the owner of this site chooses who sees the Playground.');
      if (body?.shownTo !== 'owner' && body?.shownTo !== 'everyone') throw new Refused('Choose who sees the Playground.');
      o.access.shownTo = body.shownTo;
      return { shownTo: o.access.shownTo };
    }
    return undefined;
  };
}
