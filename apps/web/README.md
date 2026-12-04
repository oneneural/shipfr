# @shipfr/web

The ShipFR web app: every registered project in a sidebar, each project's issues grouped by the project's workflow states in order, with blocked badges and criteria progress, filtered by state, blocked, label, priority, type, assignee and milestone (`F`) and sorted by the manual order, priority, created, updated, title or ID, the view kept in the URL ([filtering and sorting](docs/structure.md#filtering-and-sorting)), its Backlog (the workflow's backlog states, in order) and Blocked (every blocked issue by status, with why, the next action and who takes it) as views of their own with their counts ([the views](docs/structure.md#the-backlog-and-blocked-views)), an opened issue as a full page (its body rendered as Markdown, safely, with issue IDs (dotted ones too) linked with their live status and record IDs (`decision-42`, `doc-1`) linked to their documents, GitHub's callouts, collapsible sections, copyable code and heading anchors, with its acceptance criteria and Definition of Done in place and every task-list box ticking, as in Linear, its block, what it waits on and blocks, who has claimed it and its linked docs; or in a pane beside the list, as the Display menu chooses ([the setting](docs/structure.md#the-pane-and-the-switch))), its sub-issues, parent and milestone (ADR 0017), each project's milestones with their progress and issues by state, its overview (where it lives, in the home or its own folder, and its bound repositories, ADR 0016), each project's docs (its decisions grouped with their status, the mounted files as a tree, a document rendered safely with highlighted code and the same extras, its frontmatter and the issues that link to it), search across issues and documents (`/`), a status bar that says whether the browser's edits saved, which conflicts wait, whether the page is connected, the index's state and which agents hold claims in the project, with Reset claims… to end them all after a confirmation naming how many and whose ([the status bar](docs/structure.md#the-status-bar)), a notice on a project paused because its registered checkout switched branch, with the command to resume ([a paused project](docs/structure.md#a-paused-project)), and the first-run screen when there are none, all updated live from the local service. Issues are created from the list (`C`) and their title, status, priority, assignee and labels edit in place, each write under the revision the page read, with only the workflow's moves offered and a conflict shown rather than a change overwritten ([ADR 0020](../../docs/adr/0020-browser-writes.md), [the write path](docs/structure.md#writes)). Issues are put in order by dragging them within their state's group or with ⌥ ↑ ↓, the same move as `shipfr issue rank` ([ADR 0018](../../docs/adr/0018-manual-order.md), [putting issues in order](docs/structure.md#putting-issues-in-order)). The issues also show as a board, a column per workflow state (List or Board, remembered): a card dragged to another column, or moved with ⌥ ← →, changes its status where the workflow allows, and one dragged within its column is put in order ([the board](docs/structure.md#the-board)). The service serves it and `shipfr open` opens it, signed in ([ADR 0007](../../docs/adr/0007-the-web-app-packaging-and-sign-in.md)). It follows the [design guide](../../docs/design/README.md) and wireframes 01, 02, 03, 04 (docs, the sidebar's Search and the status bar) and 08 (in the workspace's `docs/design/wireframes/`).

Private: it is never published on its own. `vite build` writes the app into `apps/shipfr/web/`, which the `shipfr` package ships and the service serves from beside its code.

## Run it

```bash
pnpm install && pnpm build && pnpm build:web
node apps/shipfr/dist/bin.js open          # starts the service and opens the app, signed in
```

While you work on it, rebuild on every change and reload the page; the service reads the files on each request:

```bash
pnpm --filter @shipfr/web exec vite build --watch
```

A service restart signs the browser out: run `shipfr open` again. Use a temporary `HOME` and `SHIPFR_HOME` to try it with throwaway projects.

## Test

`pnpm exec vitest run --project web` from the repo root covers the pure parts (`src/state.ts`, `src/issues.ts`, `src/edits.ts`, `src/criteria.ts`, `src/checklist.ts`, `src/issue-view.ts`, `src/search.ts`, `src/docs.ts`, `src/milestones.ts`, `src/issue-refs.ts`, `src/theme.ts` and the first-paint script `public/theme.js`) and the Markdown rendering's safety, highlighting and extras (`src/components/markdown.tsx`, `src/components/markdown-extras.ts`, `src/components/highlight.ts`). `pnpm typecheck` checks the app with its own `tsconfig.json`.

The browser tests are `apps/shipfr/test/web-*.test.ts` (the issue list with the pane, the full issue page, the theme and scrolling, a claim's owner shown live, a software-preset project's states, filter, blocks and criteria, filtering and sorting with reordering off under a sort (`web-filter-sort`), the Backlog and Blocked views with their counts, filters on top and live changes (`web-views`), ticking checklist boxes, creating and editing issues with a refused move and conflicts (`web-edits`), search with its keys and the index's state, and docs: the tree and its keys, a document and its links, a hostile document and paths outside a mount; `web-doc-live` follows a document's file on disk; `web-move`: where projects live, bindings, sub-issues, milestones, decisions and record IDs; `web-milestone-live` follows a milestone's file on disk): playwright-core drives the installed Google Chrome against the built binary and this app's build, so run `pnpm build && pnpm build:web` first (`pnpm check` does). Without Chrome they are skipped with the reason, except in CI, where they fail; `SHIPFR_TEST_CHROME` names another Chrome. Screens are also checked by hand, with screenshots in both themes, in each UI task.

## Owns, and never

- **Owns:** screens, routes, the query cache, live updates from the event stream, the design tokens (`src/styles.css`) and the shadcn components (`src/components/ui/`).
- **Never:** imports core, the store, the service or `node:*`; sees the service token; talks to the service other than through `@shipfr/client`.

How it is built: [docs/structure.md](docs/structure.md). How issue bodies and documents are rendered: [docs/markdown.md](docs/markdown.md).
