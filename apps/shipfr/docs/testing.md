# How the app is tested

From the repo root, after `pnpm build` (one suite runs the built binary):

```bash
pnpm exec vitest run --project shipfr --project shipfr-watch
```

The packed tarball is tested by `pnpm release:smoke`, with the network denied, before every pull request ([wiring](wiring.md#scriptssmokets)).

## The two projects

- **`shipfr`** holds every test that doesn't wait for file events.
- **`shipfr-watch`** holds the files that do, such as `events`, `external-edits` and `web-issues` (`fileEvents` in `vitest.config.ts` lists them). They run after the rest of the suite, one file at a time, since the suite's own writes make a busy macOS `fseventsd` slow or drop events.

Their 2 s live checks are the product's budget, with the documented 5 s for a change the system was late with: the service's log says a stat check found it, or the test's own watcher heard it late.

## Speed budgets and waits

A wait in an end-to-end test is one of two kinds:

- **An arrival check** only says the result came: `until` in `service-harness.ts`, `shows` in `web-harness.ts` and `expect.poll` wait up to 10 s.
  `expect.poll` gets that from `processProject` (`test/timeouts.ts`), not Vitest's 1 s; give one that waits for a write a `message` that says what it waits for.
- **A speed budget** is a product promise checked on the wall clock: a change reaches a client within 2 s (`liveChange`, `showsLive`, `showsFileChange`), or 5 s when the system was late with it.

A budget holds as written on a machine with a core to spare.
On a busy one (another checkout's `pnpm check`, a build), the repo's `test/budgets.ts` stretches it by the 1-minute load per core, up to three times, and keeps it under the next slower way the result could come: the live budget stays under 4 s, inside the 5 s stat check, and the dropped-event bound under 30 s, inside the 60 s sweep.
A missed budget names the load and the stretched value.
Unit tests never use it: they compare CPU time or wait on a lock, a promise or a fake clock.

Commands that race on one project start together, each through `turn` (`racing.ts`): a write waits 2 s for the one that holds the project's lock, and a busy machine can hold it for longer.
`turn` sends the same command again after `store.locked`, and only then, so exit 6 is never a pass and a lost change still fails; `saidBy` puts every writer's output in the assertion's message.

## Two clocks

`machine().run` runs in-process on a fixed clock (2026-11-29T12:00:00.500Z), so its output and files are the same every day; a service a test starts, and every process it spawns, keeps the real clock.
A write made in-process that the service later judges by its age (a receipt, kept 7 days; activity, kept 90) would fall out of that window as the calendar moves on, so such a test writes with `runNow`, `run` on the real clock.
A test that expects a day from the real clock ("Yesterday", a cycle's days left) runs its service or browser in `ZONE`, where it is about noon as the file loads, and takes its dates from `localDate` and `noon` (`noon-zone.ts`), so it never meets a midnight.
To check that no test depends on today's date, run the suite with every Node process's `Date` moved ahead by a few hundred days (a `--import` preload in `NODE_OPTIONS` that also passes itself to child processes): the browser and file times don't move with it, so a test comparing them with `Date.now()` fails there and only there.

A test of the idle exit holds the service off it with an open event stream (`holdOffIdle`) until its requests went through, so a slow process start can't meet the service as it stops.

## Fixtures and the end-to-end tests

The end-to-end tests copy the byte-exact projects in `test/fixtures/` into a new temporary folder with its own `HOME` and `SHIPFR_HOME`:

- `atlas`, with valid issues;
- `messy`, with every problem file format v1 reports;
- `edits`, with one issue per way of writing a file, and its status-edit golden result in `edits-expected/`;
- `fields`, with one issue per way of writing the title, priority, assignee and due date, and the golden results of each field edit in `fields-expected/`;
- the files `issue create` writes, in `create-expected/`;
- broken descriptors.

The temporary folder is a real path from the root's `test/temp.ts` (`tempRoot`), as ShipFR records one: the native real path, which on Windows also expands an 8.3 short name such as `RUNNER~1`.
A test that expects a path in ShipFR's output takes it from `test/tilde.ts`, which writes it as this system shows it: `tilded` for `~/dev/atlas` (`~\dev\atlas` on Windows), `pasted` and `shellPath` for one in a command to paste (whole on Windows), `documented` for output a docs page shows, and `inJson` for one inside JSON text (each `\` doubled on Windows).
A test that expects a file's mode uses `test/private.ts`: `expectPrivate` for a file in a data folder ShipFR made (the mode, and on Windows the access list), `expectMode` for any other (on Windows only the read-only attribute is left of a mode).
A folder that can't be written or listed comes from `test/read-only-folder.ts`, since `chmod` on a folder keeps no one out on Windows.

They run every command in-process and check:

- text, JSON and exit codes, and that read commands change nothing;
- that `issue create` numbers new issues as ADR 0001 says, never overwrites a file and leaves nothing behind when a write fails;
- that `issue edit` changes only the values asked for, refuses files and values it must not write, fails safely and never loses a racing change;
- that `project relocate` follows a renamed, moved or symlinked folder and refuses a copy;
- that a copy of a registered project is attached or forked (`project-copies.test.ts`), and a fork killed at each step is settled (`crash.test.ts`).

## The service

The service suites (`service-*.test.ts`) start real services from the built binary:

- the lifecycle, the network boundary, files left by a killed service, another API major, the idle exit, and a start that outlives its shell;
- every command both ways with the same text, JSON, stderr, exit code and file bytes (`service-parity`);
- the service and an in-process CLI racing one edit (`service-locks`);
- a service of another version (`older-service`): a real service whose record is rewritten to say another release;
- a released agent session replayed across a restart (`old-session`), from `test/fixtures/sessions/`, recorded with `pnpm release:upgrade <tarball> --record`;
- a session or command whose Node or ShipFR folder is removed while it runs (`upgraded-away`): each version is an entry file of its own that loads this build, so its folder can go;
- the test teardown stopping a start that no lock names yet (`service-teardown`).

`service-stop.test.ts` checks that `service stop` waits for the process to exit.

`shipfr` in `service-harness.ts` runs the built binary and kills a run still going after 30 s.
`ranAs(run)` says how a run ended (its exit code, killed at that timeout, killed by a signal, or never started) with what it printed: put it in an assertion's message, as `mcp.test.ts` does, so a failure on a runner no one watches explains itself.
Every run loads `test/run-trace.ts` (`--import`), which writes only to a fourth pipe, never to stdout or stderr.
For a run killed at the timeout, `ranAs` adds what that trace saw, and the number of files in the compile cache it used:

- past its exit event: Node's own teardown, such as writing the compile cache, was still running;
- the event loop held open after 10 s, with what held it (Node's names: `ProcessWrap` for a child, `PipeWrap` for a pipe, the process's stdio included);
- neither: a synchronous call blocked the main thread.

`events.test.ts` follows the service's event stream through `@shipfr/client`:

- one event per write from the CLI and over MCP, and none for a failed, refused, locked or unchanged one;
- replay after a dropped connection, and `resync` after a restart;
- the token, Host and Origin checks;
- the idle exit held off by an open stream, and `stopped` on a stop.

`external-edits.test.ts` changes project files outside ShipFR while the service runs:

- one external event within 2 s for a new, edited, renamed and deleted issue file and an edited descriptor;
- 20 service writes giving exactly 20 events;
- a burst of 50 files and a `git checkout`;
- a project added or relocated while it runs;
- a watcher made to fail or to go quiet, and CLI and MCP writes that wait for a slow reconcile and succeed (these last three run the service in the test's process).

`open.test.ts` runs `shipfr open` with a recording `BROWSER`: it starts the service from a project folder, opens that project's page with no code (the page's API call needs no cookie, and an old sign-in link redirects), prints the address with `--no-browser` from outside a project, and answers the `--json` envelope.

## The browser

The browser tests drive the built web app in the installed Google Chrome through playwright-core, after `pnpm build:web`.

- `web-issues.test.ts`, with issues opening in the pane (the `shipfr_issue_view` cookie): a project's issues grouped by status; an issue opened by click, URL and reload; its body rendered without script, images or unsafe links; the keyboard with a visible focus ring; and the list and an open issue following CLI, MCP and editor changes within 2 s without a reload.
- `web-issue-page.test.ts` covers the default, an issue as a full page: opened by click and by keyboard over a scrolled list; returning by Esc, Back to issues, the browser's Back and the breadcrumb, with the row selected and the scroll kept to the pixel; the keys scrolling the page and not the list; a body rendered safely; and the page following CLI, MCP and editor changes and a delete within 2 s.
- `web-images.test.ts` shows local images on real files: a document's at its size, fitting the column, in light and dark, and an issue body's on the full page and in the pane; a missing, excluded, climbing, linked-out, disguised, SVG, oversized or remote image is a chip with its reason and path, and no request leaves the service. `images.test.ts` calls `GET /v1/image` over HTTP with the token: the bytes and headers, each refusal on real files, a request without the token, and nothing written.
- `web-mermaid.test.ts` draws Mermaid diagrams from real files: a flowchart and a sequence diagram in a document and in an issue body (full page and pane), in light and dark, with the Source toggle; a block that doesn't parse shows its message and source; a hostile diagram (its own config, HTML in labels, `javascript:` links, callbacks) runs nothing, loads nothing and styles nothing outside itself; seven diagrams of six kinds are whole, and the same size, with reduced motion on as with it off; and a page without a diagram loads none of the renderer's chunks.
- `web-docs.test.ts` opens a project's docs from the sidebar and with G then D: the mounted-files tree and its keys; a document's path, rendered text with highlighted code, frontmatter, and the documents and issues under Linked from (one added live through a ShipFR write); a relative link opened in the app; the issue page's Linked docs; a hostile document that runs nothing and sends no request beyond the service; and paths outside a mount (encoded, traversal, absolute, a symlink, excluded) that say not found and return none of the outside file's bytes, in the browser and over HTTP with its cookie.
- `web-wiki-links.test.ts` renders wiki links from real files in light and dark with axe: a record ID and a name with a section open their documents at the heading, a broken one is marked, one in code stays text, the target lists the linking document and issue, and an issue body's wiki link opens its document.
- `web-doc-live.test.ts` follows an open document's file through an edit, a new document and a delete within 2 s.
- `web-doc-edit.test.ts` edits a document's source in light and dark: the file's bytes are exactly what was typed (its BOM and CRLF kept), the view shows it, Esc, Cancel and a link with unsaved text ask first, the app's single keys type into the editor, frontmatter typed by hand is saved, and a read-only mount shows no Edit and says why.
- `web-editor-keys.test.ts` drives the Markdown editor with real keys: typing in the conformance files and the hard cases, Enter, Tab, Backspace and the arrows, text composed as an input method does, find, and the accessibility tree. Its rules key by key are tested in `apps/web/test/editor-*.test.ts`.
- `web-editor-format.test.ts` formats with real keys: each shortcut and its undo, keys as German and French keyboards and AltGr send them, the toolbar and the menu by keyboard alone, a link's field, diagrams, an input method's words, and axe in light and dark. What each command writes is tested in `apps/web/test/editor-inline.test.ts` and `editor-blocks.test.ts`.
- `web-editor-suggest.test.ts` names issues, records and documents with real keys: what each choice writes, down to the file's bytes with CRLF, the ordinary writing it leaves alone, and what a screen reader gets. `web-editor-suggest-lists.test.ts` has the lists slow, failing and away, an input method, and the window's edges. What matches and the link written are tested in `apps/web/test/suggestions.test.ts`, and where the menu opens in `editor-suggest.test.ts`.
- `web-editor-bytes.test.ts` opens files with CRLF, mixed endings and a BOM, types, saves, and compares each file on disk byte for byte.
- `web-doc-edit-live.test.ts` changes the file being edited on disk, in light and dark: unsaved text is never replaced (the editor says the file changed), a save is refused with theirs shown, Keep mine writes mine and Take theirs takes theirs, a change with nothing unsaved is taken, and a file removed meanwhile keeps the text.
- `web-workflow-live.test.ts` shows a project's workflow file edited in an editor as new labels in the list, within the same budget.
- `web-board.test.ts` covers the board: the List and Board switch kept across a reload; a card dragged to another column and within its own; only the columns the workflow allows taking a drop; a refused move (a gate, a held claim, a status changed since, no answer) put back with its reason; and the keyboard's moves with focus kept on the card; each seen by the CLI and a second browser.
- `web-long-list.test.ts` covers a list and a board of 800 issues, 720 Done (the benchmark's project): every row there for find in page and, in a Chrome with its accessibility on in full, for a screen reader; End pressed before the rest of the rows are in; picking, moving, undo and a drag far down; the scroll kept under an issue; a link to an issue far down; and a cleared filter.
- `web-undo.test.ts` undoes and redoes moves on the board: by the button, Ctrl+Z and the palette, one step for a bulk change, with Ctrl+Z in a text field left to it. Two pages and an agent move an issue between a move and its undo, on a page that hears of it and on one that doesn't: nothing is written and the page says who or what moved it.
- `web-theme.test.ts` picks Light, Dark and System by keyboard, follows an OS change on System, keeps the choice and the panel width across a reload and opening a service restarted on another port, paints the theme with the app's code refused, and checks that no pane overscrolls and that wheel and keyboard still scroll.
- `web-palette-early.test.ts` holds the projects back and presses Ctrl+K and Ctrl+Shift+P: nothing typed is lost or acts as a shortcut, and the page still goes back to where you were.
- `web-accessibility.test.ts` checks accessibility: axe-core's WCAG 2.2 AA rules, color contrast included, over the issue list, create row, palette and its theme choices, theme menu, shortcuts reference, board, issue page and its status menu, document page and editor, projects page with its row menu and New project, and the states that come and go (the Blocked view's rows, a refused board move, a field conflict and the status bar's conflict list, the bar reconnecting, a document changed on disk with its comparison and refused save, a paused project with a refused edit, an archived project), in light and in dark, failing on any serious or critical violation; the core actions by keyboard alone (the palette, J and K, opening an issue, editing its title and status, creating one, moving a card on the board, archiving the project) with the 2 px ring-coloured focus outline checked at each step; motion off under `prefers-reduced-motion`; and the roles and names of lists, dialogs, menus, fields and the editor, focus given back when a dialog, menu or the create row closes, and a save and a refused save announced in the status bar's live region.
- `web-reopen.test.ts` reopens an issue from the browser in light and dark with axe: a card dragged out of Done and the issue page's status picker each write a `reopened` review made from the web and state what the reopen did in their notice; the page then lists the reopens among the reviews and the evidence as stale.
- `web-recovery.test.ts` leaves a project filtered, scrolled and with an issue open, and comes back to all three by the sidebar, the switcher and the palette, in light, dark and at 820 px with axe; an issue's URL and a filtered URL win; Clear is kept; after a service restart on another port `shipfr open` comes back to it; the cookie stays within 3 KB with 20 projects; and a second browser keeps its own.
- `web-claims`, `web-worktrees` and `web-search` cover claims, worktrees and search in the browser; `web-search` runs axe on the search page in light and dark, with nothing typed, results, no matches and the scope menu open.

They share Chrome, `mcpCall`, the pane cookie and `forgetPlaces` (a test that loads a project's plain address for its fresh list first forgets where the browser was, ADR 0031's view recovery) through `web-harness.ts`; the root [`test/axe.ts`](../../../test/axe.ts) (shared with the site's tests) puts axe-core (a dev dependency) into a page and returns its serious and critical violations, once the animations that end have finished; if one began while axe ran (an element mounting with a fade), it checks again.
A test that lists a folder of records as soon as a write shows uses `filesOf` (`harness.ts`): the temporary names of ShipFR beside the new file go a moment later.
With a menu open over the page, axe judges the size of targets in the menu alone (`axeViolations` with its `layer`, `test/axe.ts`).
The root's [`test/chrome.ts`](../../../test/chrome.ts) starts that Chrome, for the site's browser tests too, with each context's requests intercepted from the start.
Turned on by a loaded page's first `page.route` instead, interception reaches the page a moment after the call returns, and a key pressed right then could send its request past the route.
So take a context from the harness's `browser`.
Chrome's HTTP cache is off in it, and a command the test waits for (`shipfr`) holds the page's requests until it ends: a test that can't have that, and routes nothing, calls `context.unrouteAll()` before its first page, as `web-unsaved-address.test.ts` does.
Wait for every read a screen makes before checking it, as `web-settings.test.ts` waits for each overview section's count.
Without Chrome they are skipped, except in CI where they fail.
`SHIPFR_TEST_CHROME` names another Chrome.
The web app's own tests and the rest of the browser tests: [apps/web/docs/testing.md](../../web/docs/testing.md).

## Crashes

`crash.test.ts` kills a real `shipfr` process with SIGKILL at each step of an issue create and edit: after the journal entry, after the temporary files, after the rename or link, before the receipt.
It goes through `test/crash-entry.ts`: the real app with a test-only way to stop itself, which never ships.
Before each kill it names the step on standard error, and `test/crash-point.ts` tells the kill from any other end: SIGKILL on macOS and Linux, exit code 1 and no signal on Windows.
Every test that kills through `crash-entry.ts` checks the kill with its `diedAt`, never by the signal alone.
On Windows a signal sent to a child only ends it, so a test of Ctrl-C there presses a real one in the child's console (`test/ctrl-c.ts`).
The built binary then retries with the same key: one consistent file, no temporary file, exactly one receipt.

It also covers:

- an unkeyed write settled by the next one;
- a file changed in an editor before the retry: left alone, that issue blocked, others writable, cleared by an edit with the current revision;
- a service killed mid-write, settled after a restart without an event;
- a CLI write killed after its rename or before it, which reads leave alone and starting the service alone settles (file, journal, receipt and the claim epoch checked before any other write).

## MCP

`mcp.test.ts` drives `shipfr mcp start` with the MCP SDK's own client:

- every tool against the CLI's `--json` data;
- the service started on demand;
- two agents sharing it and racing one edit;
- a killed or idle-stopped service started again;
- another API major refused;
- stdout only protocol, and exit 0 when the client goes.

## No network

`no-network.test.ts` loads `test/network-guard.ts` into every `shipfr` process through `NODE_OPTIONS`, the service and the MCP server included.
The guard records and refuses any connection, UDP send or DNS lookup beyond loopback, and a self-test shows it catches `fetch`, `http`, `https`, `net`, `tls`, DNS and UDP.

On Atlas, with a mounted doc and an issue full of remote images, links, raw HTML and CSS, these make no request beyond the machine:

- every command group, in-process and through the service;
- all twelve MCP tools;
- the web app's issue list, issue page, search view and document page in Chrome (every browser request goes to the service, with no CSP violation).

`backup-journey.test.ts` loads the same guard into every process of a two-machine run: a project backed up on one machine (its own HOME, SHIPFR_HOME and SHIPFR_PROJECTS_HOME), restored, verified, picked up from its handoff and upgraded on the other, each step a real `shipfr` process ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md)).

## The rest

- `claims.test.ts`, `fencing.test.ts` (with `test/clock-entry.ts`, a test-only clock), `idempotency.test.ts` and `worktrees.test.ts` cover claims, stale owners, keyed retries and Git worktrees.
- `docs.test.ts`, `doc-links.test.ts`, `wiki-links.test.ts` and `search.test.ts` cover mounted documents, links (wiki links too) and search with its index.
- `reopen.test.ts` reopens a Done issue from `issue move`, `issue edit --status` and MCP's `issue_move`: the `reopened` review written with the move, the consequences each prints or answers, `issue show` and activity.
- `test/release-tag.test.ts` covers the tag check, and the check of its commit in temporary Git repositories: a branch's head, a commit never pushed, main's head and an older commit of it, an annotated tag, and histories too short to tell.
- `test/third-party.test.ts` covers the pack's license judgement: SPDX `OR` and `AND`, the license-field fixes, the code mermaid and its parser carry inside their files, the pack refusing elkjs if it ever entered the build, and (once `pnpm build:web` has run) the web build bringing in mermaid without elkjs or KaTeX.
- `test/private-refs.test.ts` covers the private-reference check: each rule and allowlist entry, the one rule source files get, a reference added to a temporary Git repository, and this repository passing.
- `test/own-keys.test.ts` covers the own-keys check: the tables it finds and leaves out, each kind of lookup, the guards it accepts, a lookup added to a temporary Git repository, and this repository passing.

## Services and ports

Every service a test starts stops after it.
`harness.ts` stops each service of a machine's data folder (from `service start`, `shipfr open` or an MCP server), after each test and again after the file, before it removes the machine.
Each of those teardowns reads the process list once for all its machines (`stopServices` takes every data folder), since on Windows each read is a PowerShell process.
It finds them by the lock and record, and by the data folder in each service process's environment, so a start still booting that no lock names yet is stopped too (`service-teardown.test.ts`): two MCP servers that connect at once can each start one.
The run's end check (`test/services.ts`) fails the run and names the test if one still runs.
On Windows, which has no `ps`, the process list comes from CIM through PowerShell, with each process's parent and start, and without PowerShell's progress output.
Windows can't show another process's environment, so there a machine's services are those the lock and record name and every service the test worker started, directly or through processes still running; a start whose starter has already exited is left to the end check, which can't name the test there.
A process list that can't be read leaves the end check out rather than failing the run.
`mcp.test.ts` reads a process's parent and the running services through the same helpers (`parentOf`, `runningServices`), not `ps` or `pgrep`.

A process a test starts gets its environment from `childEnv` (`test/child-env.ts`): what the test names (PATH, a temporary HOME, SHIPFR_HOME), and on Windows the system variables a process needs there (SystemRoot, TEMP, TMP and the like) and USERPROFILE, APPDATA and LOCALAPPDATA inside that HOME, so the child never finds the real home.
It also gets the run's one compile cache (`NODE_COMPILE_CACHE`), which `test/compile-cache.ts`, a globalSetup, makes and fills with one run of the built binary.
Every test's HOME is new, so with ShipFR's own cache folder each test's first run wrote Node's whole cache (about 770 files) after its exit event, which on a loaded Windows runner at times took past the 30 s kill.
A test of the cache itself names `NODE_COMPILE_CACHE` or `NODE_DISABLE_COMPILE_CACHE`, even as undefined, and keeps ShipFR's own folder (`compile-cache.test.ts`).

The run holds tests to it: the setup file every worker loads (`test/real-home-guard.ts`) refuses a node process started with an environment `childEnv` didn't make, on every system, and the run fails at its end naming the test.
`childEnv` marks what it makes, and a copy with more variables (`{ ...childEnv(…), SHIPFR_ACTOR: "dana" }`) keeps the mark.
An environment built by hand (`{ PATH, HOME }`) has no USERPROFILE, so on Windows the process found the runner's own profile: a restore through MCP went into the runner's own `~\ShipFR` (MCP's stdio transport adds the runner's USERPROFILE), and on a person's Windows machine it would go into theirs.
A preload a process loads through `--import` is a file URL (`new URL("./network-guard.ts", import.meta.url).href`): Node on Windows takes no `D:\` path there.

A test that stands in for a program ShipFR starts by its path (Git for the Git reader, `$BROWSER` for `shipfr open`) writes it in JavaScript with `program` (`test/program.ts`).
ShipFR starts such a program without a shell, and Windows then runs only an .exe, so there the stand-in is a Node single executable (`node --build-sea`) that runs the script beside it; on macOS and Linux it is the script, with node on its `#!` line.
The single executable is built once a run, in a folder `test/program.ts`'s globalSetup makes and removes.

Every test listener takes its port from the repo's `test/ports.ts` (4300 to 4399):

- each test worker has its own block of the shared ports, 4300 to 4389, or the block `SHIPFR_TEST_PORTS` names (`4520-4539`), so each checkout on a shared machine can have its own;
- the service binds the port itself, and the test moves to the next port when it is taken (`startService`, and `serveOnTestPort` for a service in the test's process, which know the service's `port_in_use` refusal), so a second suite on the machine can run beside it, even on the same ports;
- a port refused with EACCES, as Windows refuses the ranges it reserves for Hyper-V, WSL and Docker, is passed over the same way (`portRefused`);
- `--port` tests have their own ports, 4391 to 4398, and 4399 is never bound.

`SHIPFR_TEST_WORKERS` caps the run's Vitest workers (`8`, `40%`) on a machine others share ([releasing](../../../docs/releasing.md#run-the-release-checks-on-a-busy-machine)).
`ports.test.ts` holds a port as another run would and shows both kinds of service move to the next one, and fakes an EACCES refusal, which Linux never gives above port 1024.
