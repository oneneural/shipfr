# How the web app is built

## Stack

Vite (Rolldown) with the React plugin, React 19, TanStack Router (routes in code, no generator) and TanStack Query, react-markdown with remark-gfm, lowlight with a pinned set of highlight.js grammars for fenced code, Tailwind CSS 4 configured in CSS (`@theme`), shadcn/ui components on Base UI primitives, `tw-animate-css`, Lucide icons, and Inter and Geist Mono self-hosted from `@fontsource-variable` (Latin and Latin Extended only). Versions are in `package.json`; every package that reaches the build has its license checked by the pack ([ADR 0007](../../../docs/adr/0007-the-web-app-packaging-and-sign-in.md)).

## Files

| File | Holds |
| --- | --- |
| `index.html` | The page: the favicons, `/theme.js` and the root element |
| `public/theme.js` | Applies the chosen theme before the first paint (see Themes); copied beside `index.html` as it is |
| `src/main.tsx` | The providers: Base UI's CSP mode (no inline styles), the query client, tooltips and the router |
| `src/router.tsx` | The routes: the shell, `/` (the first project, or the first-run screen), `/search?q=&project=` (the search view), `/projects/$ref` (a key in any case, or a UID: its issues), `/projects/$ref/issues/$issue` (the same, with that issue open), `/projects/$ref/docs` (its docs) and `/projects/$ref/docs/<stored path>` (a document, a splat with each segment URL-encoded); unknown paths go to `/`. Search values in URLs are plain text, never JSON (`plainSearch`) |
| `src/api.ts` | The one `@shipfr/client` client (`address: ""`, the page's own origin, no token) and the queries: `["projects"]`, `["project", uid, "issues"]`, `["project", uid, "issue", ref]`, `["project", uid, "docs"]` (its mounts and documents), `["project", uid, "doc", path]` (one document and its linked issues), `["search", uid or "all", query]` and `["index"]` (the index's state) |
| `src/live.ts` | Follows the event stream: what each event makes stale is `invalidationsFor` (`src/issues.ts`); it says when the connection drops, stops or is refused |
| `src/issues.ts` | Pure helpers for the issue list: groups and their order, issue refs in URLs, relative times, the selection's moves, what an event makes stale, the detail panel's width |
| `src/docs.ts` | Pure helpers for docs: a document's URL, the mounted-files tree, where a relative link in a document leads, frontmatter as properties, the document a project's docs open on |
| `src/search.ts` | Pure helpers for search: the URL's values, the result groups, where a hit opens, a snippet's marked words, the index's label in the status bar |
| `src/issue-view.ts` | The switch: whether an opened issue shows as a full page or in the pane, from its cookie; whether the list opened the page (for Esc); and whether a navigation stays between a project's list and its issues (the router's scroll restoration skips those) |
| `src/theme.ts` | The theme choice: read from and kept in its cookie, applied at once, System following the OS |
| `src/lib/cookies.ts` | Reading and writing the page's preference cookies (see Themes for why not `localStorage`) |
| `src/lib/hooks.ts` | `useNow` (a clock for relative times), `useDelayed` (skeletons only after 150 ms), `useWidth` |
| `src/state.ts` | Pure helpers: errors as values, signed out or unreachable, project names, references and labels |
| `src/styles.css` | The design tokens for both themes (light on `:root`, dark on `:root.dark`), the overscroll rule, from the [design guide](../../../docs/design/README.md) |
| `src/fonts.css` | The font faces |
| `src/components/` | The sidebar (Search and its `/` key, projects, the `⌘⇧P` switcher, the current project's Issues and Docs with the G chords, the theme menu at its foot), the view header, the status bar, the brand, copyable commands, the issue list, status and priority icons, problems, Markdown and the code highlighter (`highlight.ts`) |
| `src/components/ui/` | shadcn components (Button, Kbd, Menu with radio items, Tooltip) |
| `src/screens/` | Search (`search.tsx`), a project's docs (`project-docs.tsx`), a project's issues, an issue as a full page (`issue-page.tsx`) or in the pane (`issue-detail.tsx`, which also holds the parts both share), the first-run screen and the signed-out page |
| `vite.config.ts` | Builds into `apps/shipfr/web/`, assets never inlined (the CSP allows only files from the service), and writes `.vite/bundled.json` for the pack's license check |

## Signed in, signed out

The app never sees the token. `shipfr open` signs the browser in with a one-time link; the browser then holds an HttpOnly session cookie that the client's same-origin requests carry. A request refused for want of a session (`service.refused` with `details.reason: "token"`), or an event stream that ends refused, shows the signed-out page with `shipfr open` to copy. A stream that ends because the service stopped shows "ShipFR stopped"; one that finds nothing listening shows the service as not running.

## A project's issues

- **Groups** in workflow order: the simple preset's states (To Do, In Progress, Review, Done, Canceled), then the software preset's others, then any other status by slug in the order met (the project's own workflow labels come with SHIP-271.7), then "No status" for files whose status can't be read; empty groups are hidden. Rows inside are in the CLI's order. Invalid and read-only files are shown with their label, never hidden.
- **Columns:** status (with the blocked badge), ID, title, priority, labels (two, then `+n`; hidden when the list is under 600 px), assignee, updated. "Updated" is `updated_at`: when the file last changed on this machine.
- **The open issue** is in the URL: the readable ID, else the UID, else `file:<name>` for a file with neither (shown from the list's row, since `showIssue` can't address it). It shows the row's values until its full read arrives. It opens as a full page (below) unless the switch says pane.
- **Keys on the list:** ↑ ↓ (or J K), Home and End move the selection and focus; Enter opens the selected issue. No key acts while typing, in a menu or in a dialog. Rows are links, so a click, a middle-click or "open in a new tab" work too.

### The full page

Wireframe 03 as far as M1 goes (no activity, evidence, milestone, branch or Commands yet), drawn over the project's list (`src/screens/issue-page.tsx`):

- **Top bar:** the breadcrumb (project / Issues / the ID; the first two link to the list) and "Back to issues" with its `Esc` chip.
- **Body column:** the ID, the title, then the problems and the body as Markdown, at most 760 px wide. **Properties rail** beside it, 280 px. A blocked issue (SHIP-83, ADR 0012) shows `Blocked` (its type, or "Type unspecified", in red, and the note under it), `Next action` and `Next by`; nothing about blocks while it isn't blocked. Its `Claimed by` property (SHIP-12.5) shows who holds a live claim and until when; it goes when the claim is released or revoked, when the project's claims are reset (SHIP-12.6), and when the lease ends by the browser's clock (display only). The two scroll apart, so the properties stay in view however long the body grows (wireframe 03's question). When the page is under 840 px wide, the properties sit above the body as a compact grid and the page scrolls as one.
- **Keys:** the page's body has focus when it opens, so ↑ ↓, Page Up and Down, Space, Home and End scroll it; the list's keys are off, and nothing on the list changes which issue the page shows (only the pane follows the selection). Esc returns to the list; Tab reaches the breadcrumb and Back to issues.
- **Returning:** Esc and Back to issues go back in history when this list opened the page (the row's link and Enter put `fromList` in the history entry's state, which the browser keeps across a reload), so Back and Forward stay tidy; from a shared link or another issue's link they go to the list. The breadcrumb is a plain link, and the browser's Back works as usual. However the page closes, focus returns to the issue's row and the selection stays on it.
- **Scroll kept:** the list stays mounted under the page, `invisible` and `inert` (out of Tab order, find in page and screen readers), so its scroll position, selection and live data are as they were when the page closes. Nothing is saved or restored: the router's scroll restoration, which works everywhere else, skips navigations between a project's list and its issues (`keepsListMounted`, `src/issue-view.ts`). It saves a position only after a scroll event, which comes with the next frame, so when a row opened sooner it put back a stale position (SHIP-13.13).
- **Live:** the page refetches on each change like the list; an issue that is deleted, or renamed to another ID, says it is gone and keeps Back to issues. The tab's title is the ID and title while the page is open (`ATL-42 Add email sign-in · ShipFR`).
- **Motion:** a 150 ms fade in; no slide, since it is a page, not a panel.

### The pane, and the switch

- **The switch** is the `shipfr_issue_view` cookie (`src/issue-view.ts`): `pane` opens issues in the pane beside the list; anything else, or none, opens the full page (decision-23). Nothing in the app writes it yet: the setting is SHIP-258, a menu item that writes or clears it with `src/lib/cookies.ts` as the theme menu does. The browser tests set it to keep the pane covered.
- **The pane** (SHIP-11.5, wireframe 01): the issue beside the list, two columns (body, properties) when the panel is at least 520 px wide, otherwise the properties first. Esc closes it and puts focus back on its row. With the issue open, moving the selection opens the next one in its place (replacing the history entry).
- **Width:** the panel opens at 44 % of the main view, and its edge can be dragged or moved with ← and → (16 px a press); the list keeps at least 480 px and the panel at least 360 px. A dragged width is kept in the `shipfr_detail_width` cookie, so it survives a service restart (see Themes). When the main view is under 840 px, the panel is a sheet over the list. This answers wireframe 01's open question.

## Search

Wireframe 04's Search, as a view of its own (`src/screens/search.tsx`), over `POST /v1/search` (SHIP-13.3; the browser's cookie may call it and `indexStatus`, never `rebuildIndex`).

- **Opening it:** `/` from anywhere, except while typing, with a modifier, or in a menu or dialog; on the search view it selects what is typed. Search in the sidebar does the same. Both search the current scope: the project in view, else every project. The scope menu in the header switches between one project and all of them.
- **The URL:** `/search?q=<text>&project=<key or UID>` (project left out for all), the URL contract shared with SHIP-13.5. The text goes in the URL 120 ms after typing stops, replacing the history entry, so a reload, Back or a shared link shows the same search and history holds searches rather than keystrokes.
- **Results:** up to 50, as you type (the previous results stay until the next arrive). Grouped: "Go to" first, the hits the text names exactly (an ID or UID in any case, or a document path), then Issues, then Documents, each in the service's rank. A row shows the status (issues) or a file icon, the ID or path, the title and the project's key, and under it the snippet with the matched words marked. More than 50 says so.
- **Where a hit opens:** an issue's page; a document's page at `/projects/<ref>/docs/<stored path>`, each segment URL-encoded (see Docs).
- **Keys:** the box keeps focus; ↑ ↓ move the active result (shown, and named by `aria-activedescendant`), Enter opens it, the first by default. Enter typed before the results for that text arrive searches at once and opens the first result when it comes, so typing `ATL-42` and Enter goes straight there. Esc clears the box. Rows stay out of the Tab order (the combobox pattern); each is a link, so a middle-click or "open in a new tab" work.
- **Empty and failed:** an empty box says what can be searched; no hits says "No matches for “…” in …", with Search all projects from a project; a failed search says "Search failed." with the service's message and Try again. Skeleton rows show only after 150 ms.

## Docs

Wireframe 04, read-only (`src/screens/project-docs.tsx`), over `listDocs` and `showDoc` (SHIP-13.2, 13.4). Docs sits under Issues in the sidebar for the project in view.

- **The URL:** `/projects/<ref>/docs/<stored path>`, the path relative to the project root with each segment URL-encoded (`docHref`), shared with search. `/projects/<ref>/docs` opens the first mount's landing page (ADR 0010), else its `README.md` or `index.md`, replacing the history entry; else the tree and "Pick a document". With nothing mounted it says so, with `shipfr doc mount docs` to copy.
- **Mounted files:** the documents as a tree by their stored paths, folders first, then files, each by name; only folders that hold a document. A mount that lists nothing (missing, outside the project) and a skipped file (a link out of its mount, too large, not Markdown text) are named under the tree with why. Folders open and close; opening a document opens the folders that hold it. ↑ ↓ move between rows, ← closes a folder or goes to the one holding the row, → opens one, Home and End go to the ends; rows are links and buttons, so Enter, Space and Tab work as usual.
- **The document:** a bar with the stored path (Geist Mono) and the revision's first 12 digits; its problems (a malformed frontmatter); its text at the document size (15 / 26, at most 72ch, `variant="document"`). The rail beside it (above it below 960 px): Linked issues (status, ID, title; each opens the issue page; derived, never stored, ADR 0010), then Properties: each frontmatter key in file order (text, a list of chips, "None", or nested values as JSON text, never Markdown), then mount, modified time and size. The breadcrumb and the tab's title carry the document's title.
- **Paths that aren't documents:** the URL's path goes to `showDoc` as the router decodes it, so ADR 0010's rules judge it in the service: a climb (`..%2F`), a percent sign, an absolute path, a backslash, a link out of its mount, an excluded or non-Markdown file each say "No document at … in …" and why, and nothing is read. A `%2e%2e` segment is resolved by the browser before the app sees it, so it never reaches the docs at all.
- **Links in a document:** see [markdown.md](markdown.md#documents).
- **On the issue page:** a Linked docs property in both the page and the pane, each document by title opening its page; a link that doesn't resolve shows its path and why, muted, with a warning icon (and the issue's `link.document_unresolved` problem above the body).
- **Keys:** G then D opens the project's docs and G then I its issues (the design guide), within a second of each other, never while typing, with a modifier, or in a menu or dialog.

## The index in the status bar

`indexStatus` (read-only) and whether a search is running give one label (`indexLabel`): "Index not built" (no index yet; the first search builds it), "Building index…" or "Updating index…" while a search runs on it, "Index n files behind" (files changed or not yet indexed; the next search reads them), "Index up to date", "Index in memory" (amber: the file is newer, another program's, not a file or unreadable, so each search works from memory) and "Search unavailable" (no FTS5). The tooltip says what it means. It is read again after each search and on every change event. A rebuild run from the CLI has no event, so the label catches up at the next change or search.

## Live

The status bar shows the connection: Live, Reconnecting (the stream dropped and the client is opening it again with its last cursor) or stopped. Queries never refetch on a timer or on focus; the event stream is what makes the app current. A change to an issue refetches its project's list and any of its issues that are open (on the page or in the pane), the search on screen and the index's state; a project change also refetches the project list; `resync` refetches everything. A document changed on disk sends `document.changed` (SHIP-13.12), a change in its project like any other, so the docs tree, an open document, its linked issues and the search on screen all refetch; a document deleted while open says it is gone, and one renamed while open says the same (the new name is in the tree). A row that changes updates in place without motion; a new one fades in. An open issue that was deleted, or renamed to another ID, says so.

## Themes, motion and size

- **Theme:** Light, Dark or System, from the menu at the foot of the sidebar (Tab to it, Enter, the arrows, Enter; in the icon rail, its icon with a tooltip). System is the default and follows the OS setting, also when it changes while the page is open. A choice applies at once, without a reload, and every colour changes in the same frame (`.theme-switching` turns transitions off for it).
- **Where the choice is kept:** the `shipfr_theme` cookie (`light` or `dark`; System clears it; any other value reads as System), for 400 days. Not `localStorage`: the service picks a new port at each start ([ADR 0003](../../../docs/adr/0003-one-local-service-per-user.md)), localStorage belongs to one origin, port included, and would be empty after every restart. A cookie belongs to the host, so every port on 127.0.0.1 shares it, and the choice survives a reload, a new sign-in and a restarted service. Other servers on 127.0.0.1 can read it; it is a preference, never a secret. The detail panel's width uses the same helpers (`src/lib/cookies.ts`).
- **No flash:** `public/theme.js`, a plain script file in `<head>` (the CSP runs no inline script), reads the cookie and sets `.dark` on `<html>` and the `color-scheme` meta before the stylesheet paints anything. It repeats the rule in `src/theme.ts`; `test/theme.test.ts` runs it against every cookie case to keep the two in step. The tokens switch on `.dark`, and `color-scheme` follows, so scrollbars and native controls match. `dark:` utilities match `.dark` too.
- **No bounce:** every element has `overscroll-behavior-y: none`, so neither the page nor any pane rubber-bands or passes its scroll on at its ends; wheel, trackpad and keyboard scrolling are unchanged. The page keeps its sideways overscroll, so the back and forward swipe still works; a pane that scrolls sideways (code blocks and tables in Markdown) adds `overscroll-x-none` itself.
- **Motion and size:** `prefers-reduced-motion` shortens every animation and leaves only colour and opacity transitions. Below 768 px the sidebar becomes an icon rail with the mark only.
