# How the web app is tested

## The pure parts

From the repo root:

```bash
pnpm exec vitest run --project web
pnpm --filter @shipfr/web typecheck   # the app with its own tsconfig.json
```

The `web` project covers the pure parts:

- `src/state.ts`, `src/issues.ts`, `src/edits.ts`, `src/criteria.ts`, `src/checklist.ts`, `src/issue-view.ts`, `src/search.ts`, `src/comments.ts`, `src/docs.ts`, `src/milestones.ts`, `src/issue-refs.ts`, `src/theme.ts`, `src/sidebar-state.ts`, `src/hints.ts` and `src/places.ts`;
- a comment or a note being written and sent, `src/entry-draft.ts`: one landing for a lost answer, two for one said twice;
- criteria being added, `src/criteria-adding.ts` (each once, in order, two quick ones both), and one removed, `src/criterion-removal.ts`;
- `src/palette.ts`, with the command registry `src/commands.ts`;
- Home and My work's rules, `src/home.ts`, the inbox's, `src/inbox.ts`, and the names you go by, `src/me.ts`;
- a refusal's next step: its code spans and commands to copy (`src/next-step.ts`), and `Hint` rendered with no backtick (`next-step.test.ts`);
- the shortcut map's reading, `src/keys.ts`;
- the settings screen's words and commands, `src/settings.ts`;
- the first-paint script, `public/theme.js`;
- the theme's text colours against every surface in both themes, and the highlight bar and a text field's border at 3:1, `src/styles.css` (`contrast.test.ts`);
- the Markdown rendering's safety, highlighting and extras: `src/components/markdown.tsx`, `src/components/markdown-extras.ts` and `src/components/highlight.ts`.

## The browser tests

The browser tests are `apps/shipfr/test/web-*.test.ts`.
playwright-core drives the installed Google Chrome against the built binary and this app's build, so run `pnpm build && pnpm build:web` first (`pnpm check` does).
Without Chrome they are skipped with the reason, except in CI, where they fail; `SHIPFR_TEST_CHROME` names another Chrome.

They cover:

- the issue list with the pane, the full issue page, the theme and scrolling;
- a list and a board of 800 issues: find in page, a screen reader's tree, keys, picking, drag, undo, the scroll and a link far down (`web-long-list`);
- a claim's owner shown live;
- a software-preset project's states, filter, blocks and criteria;
- filtering and sorting, with reordering off under a sort (`web-filter-sort`);
- picking issues by X, Shift and an arrow, Shift-click, the boxes, ⌘A and Esc in the list and the board, a bulk edit with one issue changed meanwhile failing alone with Retry failed (and a Retry failed whose read fails keeping it), nothing offered while one is saving, focus back on the list when the bar goes, the epic, cycle (`current` too, and with no current cycle or two overlapping) and release filters from the URL, with axe in light, dark and at 820 px (`web-bulk`);
- undoing and redoing a move by the button, the keys and the palette, a bulk change in one step, Ctrl+Z left to a text field, an undo refused by a gate or a claim, one that never writes over another page's or an agent's move, and what an undone reopen leaves, with axe in light, dark and at 390 px (`web-undo`);
- the Backlog and Blocked views with their counts, filters on top and live changes (`web-views`);
- ticking checklist boxes;
- creating and editing issues, with a refused move and conflicts (`web-edits`);
- the full create form: how it opens and what goes along (`web-new-issue`); every field by keyboard against the one file written, and its fields compared with those the issue page offers (`web-new-issue-fields`); each refusal at its field with nothing written (`web-new-issue-refused`); two presses, a lost answer and a stopped write (`web-new-issue-once`); leaving it, with axe in light and dark (`web-new-issue-leave`);
- Done's completion gates: a drag to Done and the status picker refused with every reason in both themes, then let through by a person's approval and observation from the page (`web-done-gates`);
- the command palette: opening, finding each kind, its issue edits, New issue, settings and focus (`web-palette`);
- the palette while the projects are being read, held by the test: every letter lands in it, what is highlighted stays, a read that fails, a service that refuses or goes away, and axe (`web-palette-early`);
- every empty screen: one sentence and its step through `EmptyState`, in light and dark with axe; adding a folder from the browser, with a copy forked from the question; mounting and unmounting docs at the revision read, a descriptor changed meanwhile refused; and a page on the network shown the commands instead (`web-empty-states`);
- a refused write's next step in each form that shows one (new project, add a folder, mount, unmount, archive, rename, saved view, reset claims, an inbox answer): no backtick, each command as code with a copy button that copies it, with axe in light and dark (`web-hints`);
- the settings screen: the workspace's and a project's settings in light and dark with axe, every command shown checked against the CLI's own help, doctor's problems with their fixes, a limit set and a mount added by the CLI shown without a reload, Archive, the sidebar, G then `,` and the palette, and a page on the network shown "Shown on this machine only" for health, home and data folder (`web-settings`);
- the board at the machine's network address, as from another machine: a plan reviewed, evidence recorded, a control withdrawn, a criterion ticked, Git links, an issue and a milestone dragged, a view saved, Activity filtered and a search by kind, with no call refused, and what only this machine may do still refused (`web-network-board`);
- Home and My work: the sections across projects, an unavailable project, the keys, the names you go by, live changes from the CLI, one read a project, and a project's list read only once its link is hovered or focused (`web-home`);
- the inbox: requests from the CLI listed, a decision, a question and a withdrawal written as the local user from the web and read back by the CLI, a second page following live, For you and Resolved, an answer someone else beat, the plan to review, the issue's Requests panel, the sidebar's count, G then N and the palette, with axe in light, dark and at 820 px (`web-inbox`);
- cancel and retry: a cancel from the Agent work panel written as the local user from the web, acknowledged by an MCP runner and done when it releases, shown live without a reload; a retry from the palette, started by the runner with the control as its dispatch key, and the attempts chain with the retry of e1 and e1 kept, on the panel and the record page; a runner that takes cancel only shown unable to retry, with no Retry in the palette; a withdrawal; no Retry, with a line saying why, on an issue held by another claim or canceled, live; with axe in light, dark, and light and dark at 820 px (`web-controls`);
- every list by keyboard: one table of lists, each walked with J, K and Enter and found again on the way back; no key taken while typing or under a menu or dialog; a row that leaves while selected; the inbox, where no key answers anything (`web-list-keys`);
- what a row and a card wait on, live and across projects (`web-waits-on`);
- Skip to content on each page, and the sidebar: the order of its entries, the current one in view, and the rail's named icons (`web-sidebar`);
- the issue list's toolbar at 390 px, by keyboard and in a screen reader's tree (`web-toolbar`);
- smaller windows: the list, the pane and the shortcut bar at 1280 and 768 px with nothing wrapped, overflowing or scrolling sideways, and the sidebar collapsed with `[` and kept across a reload (`web-responsive`);
- the look the pages share: the one issue row on every page that lists issues, wide and folded, the empty assignee cell, the bar on the selected row and on one sidebar entry, one 48 px header line a page with the project's name first, and a text field's border (`web-approved-look`);
- the shortcut map: the reference, the G chords, ⌘⇧P, S, P and A on a selected issue and on an open one (the page loaded directly and the pane, in turn, with a task-list box focused), the priority menu's type-ahead, B, and keys never firing while typing or in a menu or dialog (`web-shortcuts`);
- search, with its keys and the index's state, and with axe in light and dark;
- docs: the tree and its keys, a document and its links, a hostile document and paths outside a mount; `web-doc-live` follows a document's file on disk; `web-doc-edit` edits a document's source and `web-doc-edit-live` edits one that changes on disk; `web-editor-keys` types in the Markdown editor with real keys, `web-editor-format` formats in it (the shortcuts, the toolbar, the menu of blocks, a link's field, diagrams, with axe in light and dark), `web-editor-suggest` and `web-editor-suggest-lists` name issues and documents in it, and `web-editor-bytes` compares what it saves on disk;
- where projects live, bindings, sub-issues, milestones, decisions and record IDs (`web-move`); `web-milestone-live` follows a milestone's file on disk;
- a comment written: by its key and its button, before the editor loads, with an input method, a paste, what is refused, each issue's draft (`web-comment`); and what changes meanwhile: somebody else's comment, a lost answer, a stopped service, an issue archived, removed or renamed (`web-comment-changes`);
- criteria added and removed, with real keys against the file's bytes (`web-criteria-edit`); the plan, the notes and the summary written in place and what is refused (`web-records-edit`), an agent's writes meanwhile, two editors open and an approved plan (`web-records-changes`); a note added (`web-note-add`). They share `records-harness.ts`;
- an issue in parts: the question first and its number keys, the description in one place from its first frame however late the question is read, the records and the links into them, an issue with nothing, an agent writing meanwhile (`web-issue-parts`); its properties while they are read, Add property, keys typed as a picker opens or closes and before a menu's first frame, and the narrow page (`web-issue-properties`); its type, parent, milestone, due date and estimate set, changed and cleared by keyboard on the page and in the pane (`web-issue-fields`), its block, prerequisites and documents (`web-issue-blocks`), the same by mouse and under axe (`web-issue-fields-mouse`), what core refuses (`web-issue-fields-refused`), what is kept to send again when the service couldn't check who called (`web-issue-fields-again`), a change whose answer was lost, saved or not, with somebody else's change after it, and under a key whose write stopped halfway (`web-issue-fields-lost`), a field somebody else changed meanwhile (`web-issue-fields-conflict`), its box whole at three widths (`web-issue-conflict-box`), the place of every flag of `issue edit` and `issue block`, read from their help (`web-issue-flags`), and each picker and form mounted without an issue (`web-field-editors`); next and previous over every kind of list (`web-issue-walk`); every action by keyboard alone (`web-issue-keyboard`); forms whose subject changes under them (`web-held-forms`). Their full issue comes from `issue-harness.ts`;
- an issue's comments in order, safely, on the page and in the pane, none, an unreadable one, the earlier ones, a comment found by search, and comments from the CLI, MCP and the files followed live (`web-issue-comments`);
- accessibility: axe over every main screen in both themes, the core actions by keyboard with the focus ring, reduced motion, names, focus return and live announcements (`web-accessibility`).

How each browser suite works and what it checks in detail: [apps/shipfr/docs/testing.md](../../shipfr/docs/testing.md#the-browser).

## Accessibility

The app keeps to WCAG 2.2 AA in light and dark (DESIGN.md, [Accessibility](../../../DESIGN.md#accessibility)). It is checked three ways:

- **axe in the browser tests.** `web-accessibility` runs axe-core's WCAG 2.0, 2.1 and 2.2 A and AA rules, color contrast included, on each main screen and its dialogs and menus, in both themes. It scans the states that come and go too: the Blocked view's rows, a board move refused with its reason, a field conflict and the status bar's list of conflicts, the bar reconnecting, a document changed on disk with its comparison and refused save, a paused project (with a refused edit) and an archived one, and the status bar's agents outside a project, active and not known. Any serious or critical violation fails the run with the rule and the elements. A new screen, dialog, menu or notice gets a scan there.
- **The keyboard and the screen reader's view.** The same suite walks the core actions by keyboard alone and checks the focus ring at each step, reduced motion, and the roles, names, focus return and live announcements.
- **By hand,** in each UI change: Tab through what changed in both themes, check the ring and that Esc gives focus back, and check a new colour pair with a contrast tool.

axe can't see a state the scans don't reach (a warning only some data shows), so a colour token's contrast is also checked when it is chosen. It skips disabled controls, so a control that is enabled only in some state (Save, once there is unsaved text) is checked in that state.

## By hand

Screens are also checked by hand, with screenshots in both themes, in each UI change.
