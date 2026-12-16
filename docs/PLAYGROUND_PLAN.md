# Plan: the Playground (workflow builder and visualizer)

Agreed with the user on 16 Dec 2026. A separate module, off unless switched on, where the app's LangGraph workflows can be seen, built
from nodes on a canvas (as in n8n), run and compared with the built-in ones. A proof of concept for how such a builder would be made and
used: it never changes Tally.

## Decisions (the user's answers)

| Question | Decision |
|---|---|
| Scope | Show the built-in flows (reconciliation, and each item's graph by category) and build new workflows. |
| Libraries | React Flow (`@xyflow/react`, MIT) draws the canvas; `@dagrejs/dagre` (MIT) lays graphs out; LangGraph runs them. No n8n, Flowise or Langflow: separate apps with their own servers, and none runs the app's own steps. |
| Nodes | The app's own steps only: read the statement and Tally, exact match, who it is with, each category with its strategies, arbitrate, branch, next round, the checker, human review, Ask the AI, end. No HTTP or code nodes. |
| Tally | Read and suggest only. There is no node that writes, and a test proves a run sends nothing to Tally. |
| Show or hide | A server setting, `TALLY_CRAFT_PLAYGROUND=1`, switches the module on (off by default). On a site with accounts the owner chooses "only me" or "everyone". Off: no menu item, and its routes answer as if they did not exist. |
| Storage | Workflows as JSON in `data/tally-craft.db`, per person (a new migration), with export and import as a `.json` file. Run results stay in memory only. |
| Real use | A sandbox: the real Reconcile keeps its fixed order in code (CLAUDE.md). The saved format is versioned so it could be used for real later. |
| Run data | The same as Reconcile: a bank ledger of an open company and an uploaded statement; Tally is only read. |
| AI | One "Ask the AI" node: today's reconcile agent, unchanged (same tools, masking, checks and notice), only when the person runs it. |
| Run view | Live on the canvas (each node lights up, counts on the edges, click a node for its items and an item for "How it decided"), a results table, and a comparison with what the built-in Reconcile suggests for the same statement. |

## Built from what exists

- The built-in flows are drawn from LangGraph's own `getGraph()` on the compiled graphs (`server/playground/graphs.ts`), never redrawn by
  hand, so the picture cannot drift from the code. A node that runs another graph (an item's graph, a category's chain of strategies) opens it.
- Each node of the builder wraps the code the real features run (`server/reconcile/`), so a workflow made of the built-in steps in the
  built-in order gives exactly what Reconcile gives: the same oracle idea as `test/categories.test.ts`.
- Live progress comes from LangGraph's `stream()` events.

## Phases

| Phase | Delivers | Proven by |
|---|---|---|
| 1 | The switch and the owner's choice, the menu item, and the built-in flows drawn read-only | Each drawing matches `getGraph()`; off means no menu item and no routes |
| 2 | Node registry, the saved JSON format, the compiler (JSON to `StateGraph`), a run with a results table | The built-in template gives exactly Reconcile's results; no writes to Tally |
| 3 | The editor: palette, connecting, a settings panel per node, checks before a run, save, load, export, import | Browser checks in the practice app; bad workflows refused with a reason |
| 4 | The live run view and the comparison with the built-in Reconcile | A changed workflow shows the expected differences |
| 5 | The "Ask the AI" node | The agent's privacy tests, run through the node |

Phases 3 and 4 can be built side by side once phase 2 has fixed the saved format.

## Watch

- React Flow and dagre add about 150 KB to the web app, loaded only when the Playground is opened (a separate chunk).
- An item's graph runs inside the reconciliation's "settle each item" step: drawn as a graph of its own that the step opens, rather than
  nested on one canvas.
- Workflows are per person, not per company: no node setting names a company; the company is chosen when a workflow runs.

## As built (phase 1, 16 Dec 2026)

- **Switch:** `TALLY_CRAFT_PLAYGROUND=1` (`playgroundOn` in `server/playground/routes.ts`; `Options.playground` for tests and the practice app).
  Off: `status.playground` is null, there is no menu item, and `/api/playground/*` answers 404 like a route that does not exist. On the laptop it
  shows for its one person. On a site, only the owner until they choose "Everyone on this site" on the page; kept in `data/playground.json`
  (a file, not a migration: one setting for the site, nothing per person yet). Only the owner may change it.
- **Graphs:** `server/playground/graphs.ts` takes every node and edge from `getGraph()` of the compiled graphs: `shape()` on the reconcile graph,
  `flowShape()`, `partyShape()` and `chainShape(key)` from the categories. It only adds words (a label and a sentence per node, from each
  strategy's new `about` and each category's strategies) and which node opens which graph. A node without words is an error, so a new node in
  the code cannot be drawn without saying what it does. Tested: each drawing has exactly LangGraph's nodes and edges (`test/playground.test.ts`).
- **Page:** `web/src/Playground.tsx`, its own chunk (React Flow and dagre, about 300 KB, 103 KB gzipped: more than the 150 KB guessed) loaded
  only when the page is opened. dagre lays out top to bottom; an edge that closes a loop (arbitrate sending the next two categories out) is drawn
  but left out of the layout, and a row of categories is kept in their order of precedence. Click a step for what it does; double-click, or
  "Open its graph", for a step that runs a graph of its own; the path at the top goes back up.
- **Found while building:** React Flow 13 reads a bare number as pixels for the fit's padding, and picks its colours with CSS `light-dark()`,
  so the canvas is pinned to light (the app has no dark theme); the app's own button styles had to be undone for its zoom buttons.

## As built (phase 2, 16 Dec 2026)

- **What a workflow decides:** how each line or entry left after the exact matches is settled. The run's own steps stay fixed and the same as
  Reconcile's: load (`loadStatement`, taken out of `reconcile/routes.ts`), the exact matches (`exactStep`, taken out of `graph.ts`), each item
  through the workflow, then the checker on everything (`check`). So every suggestion of a workflow passes the same checker as Reconcile's.
- **Nodes** (`server/playground/workflow.ts`): Start, Who it is with (the party chain), Category (one of the seven, with the strategies to try,
  always in the category's own order), Branch (on line or entry, or on money in or out) and End. Exits: a category leaves by "found" (which must
  lead to an End) or "found nothing"; a branch by its two answers; the rest by "next". Not built, from the first plan: an Arbitrate node and a
  "next round" node. The built-in flow tries categories one at a time in order of precedence, which `test/playground-run.test.ts` shows gives
  the same results, so a chain is enough.
- **Saved format:** `{ version: 1, nodes: [{ id, type, category?, strategies?, on?, x?, y? }], edges: [{ from, port, to }] }`. `validate()`
  checks it before it is saved or run and answers in sentences: at most 60 nodes and 200 edges, known types, categories and strategies, one Start,
  an End, every exit connected once, nothing back to Start, no loops, every node reachable. Unknown fields are dropped. A workflow that does
  not pass is not saved (the first plan allowed saving a broken one; the editor in phase 3 may need a draft kept in the browser instead).
- **Compiler:** `compile()` makes a LangGraph `StateGraph` with one node per workflow node (`n_<id>`) and conditional edges on the exit taken.
  A category of the wrong kind for the item passes it on without a step in "How it decided"; one that cannot apply says so ("Ruled out").
- **Run** (`server/playground/run.ts`, `POST /api/playground/run`): one at a time on the server, reads Tally only, records no reconciliation and
  keeps nothing. Each item comes back with the nodes it went through (`path`). The narrations stay in the browser, which shows them in the table.
- **Stored:** a new migration adds `playground_workflows` (person, name, the JSON, times); at most 50 a person; only the person who saved one can
  open, change or delete it, and removing a person removes theirs.
- **Page:** "The built-in workflows" (phase 1) and "Your workflows": the built-in Reconcile as a template, the person's own, save a copy, export
  and import as JSON, delete, and "Run on a statement", which reuses the Reconcile page's choice of bank, file and columns
  (`BankImport` with `run`) and then shows the results table with "How it decided" and the path for each item.
- **Proof:** the template against the built-in `settle` on 150 generated cases of every category and strategy (`PLAYGROUND_ALL=1` for 450),
  a whole run against Reconcile's checker, and through the routes against `reconcile/start` on the same statement with no Tally writes.

## As built (phase 3, 16 Dec 2026)

- **Editor** (`web/src/PlaygroundEditor.tsx`): "Edit" on a saved workflow, "Edit a copy" on the built-in one, "Copy", "New workflow" (Start to
  End) and "Import a workflow…" all open it. The bar above the canvas adds the app's own steps (Who it is with, a category, Branch, End); with a
  step chosen, the new one goes after it: on its free exit, or in between it and what came next, with the steps below moved down to make room.
  A new category's "found" goes to an End at once, and so does its "found nothing" when nothing came after, so most additions pass the checks
  straight away.
- **Connecting:** each exit is its own handle along a step's bottom, labelled. Drag from one onto any part of another step (the whole step takes
  the drop while a connection is dragged, not only React Flow's small handle); drag a connection's end to move it. One connection per exit:
  a new one replaces the old. Nothing may lead to Start or to the step itself.
- **Settings panel:** for a step, its category and strategies (always tried in the category's own order), what a branch looks at, and where
  each exit leads, as dropdowns, so everything the mouse does can be done with the keyboard; for a connection, where it leads and removing it.
  Delete removes the chosen step or connection (never Start). Undo and redo (Ctrl+Z, Ctrl+Y) cover every change, positions included; "Tidy up"
  lays the steps out again.
- **Checks:** the server's `validate`, a moment after each change (`POST playground/check`, which saves nothing). The problems are listed above
  the canvas; a click on one chooses the step it names, and those steps are outlined in red. Save and "Run on a statement" stay off until it
  passes. A run from the editor runs the workflow as it is, saved or not; "Back to the editor" returns to it unchanged.
- **Unsaved changes** are kept only in the browser tab (`sessionStorage`), never on the server: a saved workflow's by its number, a new one's by
  what it started from, so opening another never replaces them. They come back when it is opened again ("Your unsaved changes from before were
  brought back."), and go on saving or "Discard changes".
- **Import** opens the file in the editor unsaved, with only a workflow's own fields kept, so what is wrong with it is shown there and fixed
  before it can be saved. Export is unchanged.
- **Shared with the server:** `server/playground/shape.ts` holds the kinds of node, their exits and the exits' words, with no LangGraph, so the
  editor uses the same ones (`web/src/workflowEdit.ts`, the editor's changes without React, tested in `test/playground-edit.test.ts` against
  `validate`). The checks now name exits in words ("found nothing", "an entry in Tally") and branches as the canvas does ("Line or entry?").
- **Found while building:** React Flow 13 passes node changes as a `NodeChangeset` (`applyTo`), not the array its own docs still show.

## As built (phase 4, 16 Dec 2026)

- **The run, followed live:** the page sends a watch token with `POST playground/run`, as Reconcile's live steps do, and asks
  `GET playground/progress?watch=` every half second. The answer is counts only (`Progress` in `server/playground/run.ts`): the phase, the
  items matched exactly, how many the workflow and the built-in have settled, and how many items went through each step and along each
  connection. It is in memory, for the latest run of that person only, and holds nothing about what the items are.
- **The comparison:** after the workflow, the same loaded work is settled again by the built-in Reconcile itself (`runBuiltIn`: the exact
  matches, `categories/flow.ts` `settle`, the checker), and `compare` marks each item whose outcome, category or suggestion differs, with what
  the built-in made of it (`builtIn`: its outcome, category, suggestion, reason and the category of its own that found it). Nothing more is kept
  than in phase 2: no run, no trail, no steps, no narrations in the reply.
- **On the page** (`web/src/PlaygroundRun.tsx`): the workflow on the canvas fills in with a count on each step and each connection while it
  runs, beside two progress bars (the workflow, then the built-in). Then the side says how many items differ, with All and Differ to filter;
  a click on a step or a connection shows only the items that went that way, and a click on an item's path lights it on the canvas and dims
  the rest. The table has the workflow's answer beside the built-in's ("Same", or what differs and what the built-in suggests).
- **Proven by** `test/playground-run.test.ts` (on 20 generated cases the template differs nowhere, and without "Settles bills" exactly the items
  the built-in found with it differ) and `test/playground.test.ts` (through the routes, the saved "no bills" workflow differs on the one line
  that pays two bills, and the progress answers for the latest run only, with counts that match the items' paths).
- **Found while building:** an item's category is not the workflow category that found it: a payment not in Tally can be found by "Settles
  bills" (it then suggests a new payment against the bill), so the comparison keeps the finding category too, and the tests use it.

## As built (phase 5, 16 Dec 2026)

- **The "Ask the AI" node** (`ai` in `server/playground/shape.ts`) is the reconciliation agent itself (`server/reconcile/agent.ts`): the same
  question (the line's date, amount and narration with long numbers hidden), the same read-only tools, limits and checks, and `itemFrom` for
  its answer, which is always low confidence. Exits as a category's: "found" (must lead to an End) and "found nothing". One per workflow, so a
  line is never sent twice in a run. An entry in Tally passes straight to "found nothing" and is never sent.
- **Only when the person agrees, for that run:** a workflow with the node does not start until the page has said what would be sent, in the
  words of Reconcile's own Ask the AI, and the person chose "Run and ask <provider>" or "Run without asking the AI". The run request then
  carries `ask: true` and the provider; the server asks only with the provider the person chose and its key, and only one that uses tools
  (Claude or Groq). Without it the node passes every line on through "found nothing", saying so.
- **Limits:** at most 20 lines a run (`MAX_ITEMS`); a provider's limit or failure stops the asking for the rest of the run, never retried, and
  the reply says why. The live progress counts the lines asked.
- **Nothing kept:** unlike Reconcile, not even the agent's steps are recorded (a Playground run keeps nothing). The reply holds the app's own
  words for each answer, never what the AI typed or searched for, and no narrations.
- **Proven by** `test/playground-ai.test.ts`: the agent's privacy tests through a run (nothing sent without agreeing; refused without a key,
  with a provider that cannot use tools, or with another than the one chosen; only the lines that reach the node, each with long numbers
  hidden and no other line; never an entry, an exact match or a line settled before it; nothing the AI typed or searched for, and no narration,
  in the reply, the progress or any file the app wrote; nothing in Tally; at most 20 lines; a failure stops the asking without a retry), and
  `test/playground-edit.test.ts` (the editor puts it in like a category, and only once).

## The redesign (16 Dec 2026): laid out as Excalidraw is

The first version was hard to take in: a small canvas, many buttons beside it, and a "fit" button that looked like full screen. The user's
answers: the canvas fills the page area beside the app's menu with a real full-screen button; Excalidraw's layout in the app's own look (not
hand-drawn); pick a tool and click to place; a gallery of cards first; a run's results in a drawer over the canvas; the statement asked for in a
small dialog; built-in graphs on the same canvas, read-only. No minimap, right-click menu or snapping. Nothing is drawn by hand: React Flow's
own `Panel`, `Background` (dots), `screenToFlowPosition`, zoom and fit; the browser's Fullscreen API and `<dialog>`; `react-resizable-panels`
for the drawer and `lucide-react` for the icons.

- **Gallery** (`web/src/PlaygroundGallery.tsx`): "Your workflows" (New, Import…, then each saved one with a small drawing, "Unsaved changes in
  this tab" when there are, and a ⋯ menu: Open, Make a copy, Export, Delete with a confirm), then "Built in": the built-in Reconcile (read-only,
  can be run and copied) and the reconciliation, item and party graphs. The owner's "Who sees the Playground" sits above.
- **Canvas page** (`web/src/PlaygroundStudio.tsx`): as tall as the window below where it starts (`main` loses its width limit there), ⛶ for the
  browser's full screen, or the canvas covering the window where the browser refuses it or does not answer within half a second; Esc leaves.
  One bar across the top that wraps: ← back, the name (typed in place) and Saved / Not saved; the tools (Select, Who it is with, Category with
  its list, Branch, Ask the AI (off once there is one), End; keys 1 to 6); the checks ("Passes the checks" or "⚠ N to fix", with the list,
  each naming the step it is about), Save (Ctrl+S), ▶ Run, ⋯ (Export, Make a copy, Discard changes) and ⛶. On a narrow canvas the tools take
  a row of their own and the checks show only their mark. Left: the chosen step's or connection's settings, only while one is chosen. Bottom
  left: zoom − % + and fit, then undo, redo and tidy up. Bottom right: how to build it. Notes come and go at the bottom.
- **Placing:** a tool, then a click on the empty canvas puts the step centred there (Enter: in the middle), and the tool goes back to Select.
  A category's or Ask the AI's own exits go to the End at once; what leads to it is dragged by the person. The canvas no longer refits itself
  after each change; it opens fitted, at most 100%.
- **Built in:** the template opens read-only on the same page ("Make a copy to change", ▶ Run); a LangGraph graph opens in
  `web/src/PlaygroundDiagram.tsx` with where it sits at the top and what a step does in a card (double-click opens a step's own graph).
- **Run:** ▶ Run opens a dialog with the bank ledger and statement (the Reconcile reader); for a workflow with "Ask the AI", what would be
  sent is said there and the person chooses. The page then splits: the canvas with live counts above (a click on a step or connection shows its
  items, an item's path lights up), the results below in a drawer that is dragged to resize or folded with its button; "Another statement" and
  "Back to editing" in its header. Editing is off during a run.
- Tested: `test/playground-edit.test.ts` (placing a step at a point); the rest by hand in the practice app at the browser pane's size.
