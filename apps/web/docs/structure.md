# How the web app is built

## Stack

Vite (Rolldown) with the React plugin, React 19, TanStack Router (routes in code, no generator) and TanStack Query, react-markdown with remark-gfm, Tailwind CSS 4 configured in CSS (`@theme`), shadcn/ui components on Base UI primitives, `tw-animate-css`, Lucide icons, and Inter and Geist Mono self-hosted from `@fontsource-variable` (Latin and Latin Extended only). Versions are in `package.json`; every package that reaches the build has its license checked by the pack ([ADR 0007](../../../docs/adr/0007-the-web-app-packaging-and-sign-in.md)).

## Files

| File | Holds |
| --- | --- |
| `index.html` | The page: the favicons and the root element |
| `src/main.tsx` | The providers: Base UI's CSP mode (no inline styles), the query client, tooltips and the router |
| `src/router.tsx` | The routes: the shell, `/` (the first project, or the first-run screen), `/projects/$ref` (a key in any case, or a UID: its issues) and `/projects/$ref/issues/$issue` (the same, with that issue open); unknown paths go to `/` |
| `src/api.ts` | The one `@shipfr/client` client (`address: ""`, the page's own origin, no token) and the queries: `["projects"]`, `["project", uid, "issues"]` and `["project", uid, "issue", ref]` |
| `src/live.ts` | Follows the event stream: what each event makes stale is `invalidationsFor` (`src/issues.ts`); it says when the connection drops, stops or is refused |
| `src/issues.ts` | Pure helpers for the issue list: groups and their order, issue refs in URLs, relative times, the selection's moves, what an event makes stale, the detail panel's width |
| `src/lib/hooks.ts` | `useNow` (a clock for relative times), `useDelayed` (skeletons only after 150 ms), `useWidth` |
| `src/state.ts` | Pure helpers: errors as values, signed out or unreachable, project names, references and labels |
| `src/styles.css` | The design tokens for both themes, from the [design guide](../../../docs/design/README.md) |
| `src/fonts.css` | The font faces |
| `src/components/` | The sidebar (projects, the `⌘⇧P` switcher, the current project's Issues), the view header, the status bar, the brand, copyable commands, the issue list, status and priority icons, problems, Markdown |
| `src/components/ui/` | shadcn components (Button, Kbd, Menu, Tooltip) |
| `src/screens/` | A project's issues with the detail panel, the first-run screen and the signed-out page |
| `vite.config.ts` | Builds into `apps/shipfr/web/`, assets never inlined (the CSP allows only files from the service), and writes `.vite/bundled.json` for the pack's license check |

## Signed in, signed out

The app never sees the token. `shipfr open` signs the browser in with a one-time link; the browser then holds an HttpOnly session cookie that the client's same-origin requests carry. A request refused for want of a session (`service.refused` with `details.reason: "token"`), or an event stream that ends refused, shows the signed-out page with `shipfr open` to copy. A stream that ends because the service stopped shows "ShipFR stopped"; one that finds nothing listening shows the service as not running.

## A project's issues

- **Groups** in workflow order (To Do, In Progress, Review, Done), then "No status" for files whose status can't be read; empty groups are hidden. Rows inside are in the CLI's order. Invalid and read-only files are shown with their label, never hidden.
- **Columns:** status (with the blocked badge), ID, title, priority, labels (two, then `+n`; hidden when the list is under 600 px), assignee, updated. "Updated" is `updated_at`: when the file last changed on this machine.
- **The open issue** is in the URL: the readable ID, else the UID, else `file:<name>` for a file with neither (shown from the list's row, since `showIssue` can't address it). It opens beside the list, showing the row's values until its full read arrives. Two columns (body, properties) when the panel is at least 520 px wide, otherwise the properties first.
- **Width:** the panel opens at 44 % of the main view, and its edge can be dragged or moved with ← and → (16 px a press); the list keeps at least 480 px and the panel at least 360 px. A dragged width is kept in `localStorage` (`shipfr.detail-width`). When the main view is under 840 px, the panel is a sheet over the list. This answers wireframe 01's open question.
- **Keys:** ↑ ↓ (or J K), Home and End move the selection and focus; Enter opens the selected issue; Esc closes it and puts focus back on its row. With the issue open, moving the selection opens the next one in its place (replacing the history entry). No key acts while typing, in a menu or in a dialog. Rows are links, so a click, a middle-click or "open in a new tab" work too.

## Live

The status bar shows the connection: Live, Reconnecting (the stream dropped and the client is opening it again with its last cursor) or stopped. Queries never refetch on a timer or on focus; the event stream is what makes the app current. A change to an issue refetches its project's list and any of its issues that are open; a project change also refetches the project list; `resync` refetches everything. A row that changes updates in place without motion; a new one fades in. An open issue that was deleted, or renamed to another ID, says so.

## Themes, motion and size

The theme follows the system (`prefers-color-scheme`). `prefers-reduced-motion` shortens every animation and leaves only colour and opacity transitions. Below 768 px the sidebar becomes an icon rail with the mark only.
