# ADR 0020: Browser writes

- **Status:** Accepted, 2026-12-25. Proposed 2026-12-04 (answers 1-A, 2-A, 3-A). Its cookie superseded 2026-12-05 by [ADR 0023](0023-the-board-opens-without-signing-in.md): the browser's list and checks below hold for a request without the token, with no sign-in. Amended 2026-12-05 by SHIP-305.5 ([the browser edits a document's source](#2026-12-05-the-browser-edits-a-documents-source-ship-3055)) and SHIP-301 ([the browser archives and unarchives a project](#2026-12-05-the-browser-archives-and-unarchives-a-project-ship-301)), and 2026-12-06 by SHIP-329.2 ([the browser reviews a plan](#2026-12-06-the-browser-reviews-a-plan-ship-3292)), SHIP-329.3 ([the browser records evidence](#2026-12-06-the-browser-records-evidence-ship-3293)) and SHIP-331.4 ([the browser links Git](#2026-12-06-the-browser-links-git-ship-3314)), and 2026-12-07 by [ADR 0029](0029-requests-to-people-and-the-agent-delegate.md) ([the browser answers and withdraws requests](#2026-12-07-the-browser-answers-and-withdraws-requests-adr-0029)) and [ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md) ([the browser cancels, retries and withdraws controls](#2026-12-07-the-browser-cancels-retries-and-withdraws-controls-adr-0030)). Amended 2026-12-09 by ADR 0034 ([the browser reads settings and health, and adds folders and mounts](#2026-12-09-the-browser-reads-settings-and-health-and-adds-folders-and-mounts-adr-0034)). Amended 2026-12-27 by SHIP-427 ([the browser edits an issue's description](#2026-12-27-the-browser-edits-an-issues-description-ship-427)), and by SHIP-428 ([a person comments from the browser](#2026-12-27-a-person-comments-from-the-browser-ship-428)).
- **Date:** 2026-12-04
- **Task:** SHIP-289.2, M3 slice 1 (SHIP-289)
- **Deciders:** the maintainers

## Summary

A signed-in browser may create an issue and edit its title, status, priority, assignee, labels and task-list boxes, through `@shipfr/client` and the service, and call only a fixed list of reads besides. Every edit sends the revision the page read and every write an idempotency key. A refused move shows the workflow's reasons. A file changed since the page read it is never overwritten without the person seeing both values and choosing. The web still never holds the token, and the service, not the page, decides who the browser writes as.

## Context

The web app was read-only until SHIP-271.8 let it tick task-list boxes (`editIssue` with `task_item` and `expected_revision`, `apps/web/src/ticking.ts`). M3's first slice (SHIP-289) needs the user to create and edit issues in the browser (SHIP-134) and to see a collision instead of losing a change (SHIP-136), with Linear as the reference for how it feels (decision-2).

What exists today:

- **Sign-in** ([ADR 0007](0007-the-web-app-packaging-and-sign-in.md), decision-15): a one-time code swapped for an HttpOnly, `SameSite=Strict` cookie named for the port. Without a bearer header, a valid cookie passes for every `ShipfrApi` route except `rebuildIndex`, plus `GET /v1/events` and `GET /v1/service`, when `Sec-Fetch-Site` (if sent) is `same-origin` and a POST carries the service's own `Origin`. The Host check and the foreign-Origin refusal apply to every request; no CORS headers are sent.
- **Who the browser is**: the local user who ran `shipfr open`. For `editIssue` the service replaces the page's `actor` with the user it runs as (SHIP-271.8), so change events name them.
- **Writes** already carry everything a careful client needs: `expected_revision` (a stale one is `conflict.stale_revision` with `details.current_revision`, nothing written), `idempotency_key` (a repeat returns the first result), workflow transitions and gates (`workflow.transition_refused` with `details.reasons`), the claim fence on status (`conflict.claim_held`), and source-preserving splices (ADR 0001).
- **Live changes** ([ADR 0005](0005-live-changes-from-the-local-service.md), [ADR 0006](0006-watching-project-files.md)): every write and every outside change to a project file is one event; the web reads the project again on each.

So the browser can already reach nearly every write, including ones that touch folders outside any project (`addProject`, `setHome`, `mountDocs`, `importBacklog`). That is wider than the web needs, and a page is a softer place than a terminal: rendered Markdown, an extension or a future bug in the app could turn into calls.

## Decision

### What the web may call

The cookie passes only for this list, kept in the service (`BROWSER_ROUTES`) and mirrored in the HTTP API doc. Anything else answers 403 `service.refused`, `reason: "token"`, as a cookie on a forbidden route does today.

| Kind | Methods |
| --- | --- |
| Reads the app uses | `listProjects`, `showProject`, `listIssues`, `showIssue`, `listMilestones`, `showMilestone`, `listDocs`, `showDoc`, `search`, `indexStatus`, `showWorkflow`, `listAgents` (assignee suggestions) |
| Writes | `createIssue`, `editIssue` |
| Not API methods | `GET /v1/events`, `GET /v1/service` |

`rankIssue` joins the list with SHIP-289.3 and `resetClaims` with SHIP-289.9, each by a dated section in this record. Each later browser write is added the same way, so the list in this record is always the whole of what a page can do.

Within `editIssue` the web sends `title`, `status`, `priority`, `assignee`, `labels` (the whole list), and `task_item` (SHIP-271.8). The service does not restrict the fields: the browser is the local user, who may edit any field from the CLI, and the method list is the boundary that matters (it keeps the page inside the projects' issue files). Body editing waits for SHIP-117.

### How the cookie and Origin checks guard them

ADR 0007's checks stand unchanged: the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, a POST's own `Origin` required, an HttpOnly `SameSite=Strict` cookie, no CORS. One check is added: a cookie POST must send `Content-Type: application/json` (403, `reason: "origin"`, otherwise), so no form or `text/plain` request another page could send without a preflight is ever read as a write. `@shipfr/client` already sends it.

The service decides who writes. For a cookie request it:

- sets `actor` on `editIssue` to the user it runs as, as today;
- drops `holder` and `override` from `editIssue`: the browser holds no claim and has no override in this slice, so a page can't present either;
- passes `createIssue` as sent (it has no actor field).

### Revisions

- Every edit sends `expected_revision`: the full revision of the issue as the page last read it (the list row's or the issue page's `revision`).
- Edits to one issue go one at a time, in the order the person made them, each with the revision the previous answer returned (the queue `ticking.ts` uses, shared by every field edit of that issue). The field shows its new value at once and goes back if the write is refused.
- A read that lands while an edit is on its way (a live event refetches the issue) gets the pending values laid over it, so a field never flicks back before its write is answered (as SHIP-272 does for boxes).

### Idempotency keys

- Each create and each field edit gets one key when the person commits it: `web-` and `crypto.randomUUID()`.
- If the answer was lost (`answerLost`: sent, no ShipFR outcome), the web sends the same input with the same key once more. A second loss shows "may have been saved" and reads the issue again; it never sends a new key for the same change.
- `conflict.idempotency_pending` reads the issue again and shows the same message.
- A choice in the conflict view (below) is a new change, with a new key.

### Allowed moves and refusals

- The status menu offers the current state and the states its `next` allows, from the workflow states that `listIssues` and `showIssue` already return (`any`: every state). Moves the transition forbids are not offered.
- Gates (claim, prerequisites, criteria, Definition of Done) are checked by the write, not guessed in the page. `workflow.transition_refused` puts the status back and shows each reason's `message` (for example "AC-2 is not checked"), with a link to the prerequisite or the criterion where the reason names one.
- `conflict.claim_held` on a status change shows who holds the issue and that only they can move it. The browser has no override; the notice shows the CLI command for one (`shipfr issue move ... --override --reason`).

### The conflict view

On `conflict.stale_revision` the web reads the issue again and compares the field it was writing:

- **The field still has the value the person saw** (another field changed, or a section was appended): the web sends the same edit again with the new revision and a new key, without asking. Nothing is lost: an edit writes only its own key (ADR 0001 splices), and that key had not changed. (answer 1-A)
- **The field changed:** the field shows a conflict in place: "Changed since you opened it", the value now in the file ("theirs", with who changed it when the last event for the issue names an actor, else "another client or an editor") and the person's value ("yours"). **Keep mine** sends the person's value with the revision just read; **Take theirs** drops it. Until one is chosen, the field shows theirs and nothing is written. A further change while the view is open updates "theirs" and the revision that Keep mine will send.

Nothing is ever written over a value the page has not shown.

### Quick create

From the issue list, `C` (as in Linear) or the New issue button opens a row at the top of the list: a title and a status, defaulting to the workflow's first state, or to the state of the group whose `+` was clicked. Enter creates it (`createIssue`, with its key); Escape cancels. The new issue appears in place from the answer, is selected, and appears in other browsers and the CLI from its file and event like any other.

### Live updates

The web's own writes publish `issue.created` and `issue.edited` like the CLI's (ADR 0005), with the local user as `actor`. The web keeps reading the project again on each event, its own included; the revision from a write's answer is set at once, so the next edit does not wait for the event.

### What the web still never does

- Hold, see or send the service token; mint a sign-in code; stop the service; rebuild the index.
- Call a method outside the list above: no project, home, binding, mount, import, workflow, document, milestone, claim, agent or execution writes.
- Claim an issue, present a claim holder, or override a move.
- Write a file, or an issue's body (SHIP-117).
- Send an edit without the revision it read, or retry with a new key.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **An allowlist of methods for the cookie** | A new browser feature amends this record | **Chosen** (answer 2-A) |
| Keep today's rule (every method but `rebuildIndex`) | Nothing to maintain, but a page can add projects, mount folders and import | Rejected |
| A separate browser API with its own routes | A second surface to keep in step with `ShipfrApi` | Rejected: same methods, fewer of them |
| **Re-send without asking when the edited field is unchanged** | Quiet while agents append notes; relies on one-key splices | **Chosen** (answer 1-A) |
| A conflict for every stale revision | Simple, but every agent note between read and edit interrupts the person | Rejected (answer 1-A) |
| Let the service merge (edit without `expected_revision`) | No conflicts, but an edit lands over a value the page never showed | Rejected: AC-4 |
| Pre-check every move with `check: true` when the menu opens | Gates visible before choosing, at one call per state | Not now; the refusal shows the same reasons |
| An override in the browser | A person can force a move from the board | Not now: a later task, with its own amendment |

## Consequences

- `BROWSER_ROUTES` becomes an explicit list. A web feature that calls a new method fails with 403 until this record and the list are amended, which the service's tests pin.
- The page can do less than today: none of the methods it may no longer call is used by the app (checked against `apps/web/src`).
- A cookie POST without `Content-Type: application/json` is refused; `@shipfr/client` always sends it.
- Edits and creates are safe to repeat after a lost answer, and never silently overwrite a changed value.
- On the software preset, moving to In Progress from the browser is refused by the claim gate (the browser claims nothing): the refusal says so. A browser claim, an override and pre-checked moves are later tasks.
- The web app's README, `apps/web/docs` and the service's HTTP API doc describe the write path.

## 2026-12-04: a browser's creates name the local user (SHIP-289.2)

Review found that a browser's creates named no one, while this record says the web's writes carry the local user. `CreateIssueInput` takes an optional `actor`, named in the `issue.created` event and never written to the file or compared for the idempotency key, and for a cookie request the service sets it to the user it runs as, replacing any the page sent, as it does for `editIssue`. This replaces "passes `createIssue` as sent (it has no actor field)" above. MCP keeps naming its callers by their claim holder and sends none.

The same reviews made three rules above exact in the code, with no change to them: an edit sends the revision the page showed when the person made it (an edit with no revision is not sent); what the person saw is the field's value when its editor opened (the title field, or a status, priority, assignee or labels picker), so a change that lands while the editor is open is a conflict, never written over; and a quick-create draft keeps one key until it is answered.

## 2026-12-04: the browser moves issues in the order (SHIP-289.3)

As this record planned, `rankIssue` joins the browser's list, the third write: the web list's drag and keyboard moves put an issue in the project's one manual order ([ADR 0018](0018-manual-order.md)), through the same `rankIssue` the CLI's `issue rank` calls. Nothing else is added.

- **The checks are the other writes':** the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, the service's own `Origin` and `Content-Type: application/json` on the POST, the HttpOnly `SameSite=Strict` cookie, no CORS.
- **Who moves:** for a cookie request the service sets `actor` to the user it runs as, replacing any the page sent, and drops `holder`, as for `editIssue`. A move needs no claim (ADR 0018), so nothing else changes.
- **Revisions:** every move sends `expected_revision`, the moved issue's revision as the page last had it from the service. The rank is the field the person saw: a move is sent only while the issue's rank is the one the page showed when they moved it. On `conflict.stale_revision` the web reads the issue again; with the rank unchanged (another field changed, a note was appended) it sends the move again with the new revision and a new key, as for an edit (answer 1-A); with the rank changed, someone moved the issue since, and the move stops. Nothing is written over a place the page has not shown.
- **Idempotency keys:** each move gets one (`web-` and a UUID). A lost answer is sent once more with the same key; a second loss or `conflict.idempotency_pending` says the move may have been saved.
- **Order of sending:** a project's moves go one at a time, in the order the person made them, since one move's anchor may be another's issue.
- **A failed move** (moved since, refused, no answer) drops out of the list, which goes back to the order the service last gave and reads it again, and a notice above the list says why.

The web moves an issue only within its state's group: `top` or `bottom` for the group's first or last place, otherwise `before` the row it passed moving up or `after` the row it passed moving down. Dropping into another state is not offered; changing status by drag belongs to the board.

## 2026-12-04: filters and sorts read the list (SHIP-289.5)

The web filters and sorts a project's issues in the page, over the one `listIssues` read it already makes: no write and no read is added to the list above. For that read to carry what the filters and sorts need, each row of `IssueList` gains `type`, `milestone_uid` and `created_at`, optional and additive as `rank` is, with the values `showIssue` gives (2026-12-04, answer 1-A). The CLI's text output is unchanged; its `--json` and MCP's `issue_list` carry the three keys on every row.

While the view is sorted by anything but the manual order, the web offers no move in the order (no drag, no Alt and ↑ or ↓), since the rows are not in the one order a move places into; status moves on the board are unchanged.

## 2026-12-05: the browser resets a project's claims (SHIP-289.9)

`resetClaims` joins the browser's list, the fourth write: the user ends a project's stale claims from the status bar, as `shipfr project reset-claims` does ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md), SHIP-40), after a confirmation. Nothing else is added. This amends "What the web still never does" above: resetting every claim of one project is the one claim write a page may make.

- **The checks are the other writes':** the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, the service's own `Origin` and `Content-Type: application/json` on the POST, the HttpOnly `SameSite=Strict` cookie, no CORS.
- **Who resets:** the local user. For a cookie request the service sets `actor` to the user it runs as, replacing the placeholder the page sends to fill the field, so the epoch's record and the `project.claims_reset` event name them. A service that can't name its user refuses a browser's reset (`invalid_input`, its hint naming `shipfr project reset-claims`) rather than record a name the page chose.
- **What it still may not do:** claim an issue, present a holder, renew, release or revoke one claim, or override a move. A reset ends every live claim of the one project the request names, and only that.
- **Why a confirmation:** a reset ends other agents' work at once and can't be undone; each must claim again, and its next write answers `conflict.claim_lost` with `reason: "reset"`. So the web asks first, naming how many live claims it ends and whose (each holder with its issues), counted from the project's `listIssues` read afresh as the dialog opens and kept live while it is open. Focus starts on Cancel, so a stray Enter ends nothing, and Escape cancels. With no live claims it says there is nothing to reset and sends nothing. The answer's `ended` is the truth: when it differs from the number shown (a claim taken while the person confirmed, or a lease the browser's clock still counted), the dialog says so.
- **No key, no repeat:** `ResetClaimsInput` has no idempotency key, and a second reset would end claims taken since the first. So a lost answer is never sent again: the web reads the list again and says the claims may have been reset. A refusal changes nothing (the epoch moves in one runtime-store write) and the dialog says why.
- **Live updates:** core publishes `project.claims_reset` when a reset ends any claim; the web reads the project again on it, as on every project event, so the holders go from the list, the board and the status bar together. The web reads the list itself after its own reset too, for a reset that ended none.

## 2026-12-05: the browser creates a project in the home (SHIP-299.3)

`createProject` joins the browser's list, the fifth write: the user registers a new project from the projects page, the sidebar or the palette, and from the first-run screen, as `shipfr project create` does ([ADR 0016](0016-the-shipfr-home-and-repository-bindings.md)), and lands in it (2026-12-05, answers 1-A, 2-A, 3-A). Nothing else is added. This amends "What the web still never does" above: making one new project folder inside the home is the one project write a page may make.

- **Only a new folder in the home.** The page sends a key, a name and a folder; the home is the service's own, never sent by the page. Core checks everything before it writes: the key's form, a key any registered project has (`conflict.key_taken`), the folder as one name of at most 64 characters with no `/`, `\` or control character and no leading `.` (`invalid_input`), a folder that exists in the home (`conflict.folder_exists`) and a path a gone project's registration holds (`conflict.path_registered`). Each refusal writes nothing.
- **Not `addProject`.** Adding an existing folder takes any path on the machine and, with `init`, writes a descriptor into any folder, which is the reach this record took away from pages. It stays the terminal's (`shipfr project add`), and the page shows that command to copy. `setHome`, bindings, mounts and imports stay with the token too.
- **The checks are the other writes':** the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, the service's own `Origin` and `Content-Type: application/json` on the POST, the HttpOnly `SameSite=Strict` cookie, no CORS. A request without the session is 401, one from another origin 403, and neither reaches core (the service's tests and `web-projects` pin both).
- **Who creates:** the local user. `CreateProjectInput` gains an optional `actor`, checked as a claim's actor is, named in the `project.added` event and written to no file. For a cookie request the service sets it to the user it runs as, replacing any the page sent. A service that can't name its user refuses a browser's create (`invalid_input`, its hint naming `shipfr project create`), as it refuses a reset.
- **No key, no repeat:** `CreateProjectInput` has no idempotency key, and a second send would be refused as a folder that exists. So a lost answer is never sent again: the web reads `listProjects` and opens the project if its key is now registered, else says it may not have been created.
- **Live updates:** registering publishes `project.added`, which the web, the CLI's next read and MCP's `project_list` all see at once; the web reads the projects again on it, as on every project event.

## 2026-12-05: the browser reads an issue's comments (SHIP-300.5)

`listComments` joins the browser's list as a read: the issue page and pane show the latest comments `showIssue` carries and read the earlier ones when asked ([ADR 0021](0021-comments-are-one-markdown-file-each.md)). No write is added: `addComment` still needs the token, so a page can't comment, and the page shows the command that does (`shipfr issue comment <ID> "…"`). The service's tests pin both.

## 2026-12-05: the browser reads ready work and executions for Home (SHIP-299.4)

`readyIssues` and `listExecutions` join the browser's list as reads (2026-12-05, answer 1-A). Home shows each project's next ready work, which only core's rule decides (the list read lacks prerequisites and sub-issues), and the claims whose lease ran out with the work unfinished, which only an execution's derived `expired` state records. No write is added: `nextIssue`, every execution write (`startExecution`, `resumeExecution`, `postProgress`, `postHandoff`, `submitIssue`) and every claim write but a reset still need the token, so the browser makes only the five writes above. The service's tests pin both.

## 2026-12-05: the browser reads the images documents and issue bodies show (SHIP-305.3)

`showImage` joins the browser's list as a read, with one route that is not an API method, `GET /v1/image`, which answers an image's bytes ([ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-05-local-images-in-documents-and-issue-bodies-ship-3053)). An `<img>` on the app's own page sends the cookie with `Sec-Fetch-Site: same-origin` and no `Origin`, which the existing checks accept for a GET; a request from another site is 403 and one without the session 401, and neither reaches core. No write is added: core resolves and bounds the address and reads the bytes through the reader ports only.

## 2026-12-05: the browser edits a document's source (SHIP-305.5)

`updateDoc` joins the browser's list, the sixth write: the user edits a document's Markdown source in the browser and saves it, as `shipfr doc update` does ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents)), with the coordinator's answers 1-A, 2-A and 3-A (2026-12-05). Nothing else is added. This amends "What the web still never does" above: saving one existing document in a writable mount is the one document write a page may make. `createDoc`, mounts, renames and deletes still need the token.

- **The whole source.** `UpdateDocInput` gains `source`: the document's whole text, frontmatter included, without a BOM, sent alone (not with `body` or a key, `invalid_input` with `reason: "source_with_others"`). The read gains `frontmatter_source`, the frontmatter as it is in the file, so the page opens exactly `frontmatter_source` and `body`. The write keeps the file's BOM and the line endings of the lines the edit left alone, new lines taking the file's newline ([the editing profile](../../packages/markdown/docs/editing-profile.md)), so the file's bytes are what was typed. Frontmatter typed so it no longer parses is written: the document stays a document, with `document.malformed_frontmatter`. The CLI and MCP don't offer `source` (answer 3-A); they keep `body` and the keys.
- **The same rules as `doc update`.** The project lock, the branch gate, a writable project, a writable mount (`read_only` otherwise), no link out of the mount, the size limit, the write journal, a temporary file renamed into place after one more revision check, and `document.changed` with origin `shipfr`.
- **The checks are the other writes':** the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, the service's own `Origin` and `Content-Type: application/json` on the POST, the HttpOnly `SameSite=Strict` cookie, no CORS. A request without the session is 401, one from another origin 403, and neither reaches core (the service's tests pin both).
- **Who saves:** `UpdateDocInput` has no `actor`, so the service passes it as sent; there is nothing for a page to claim.
- **Revisions:** a save sends the revision the text was opened at, or last saved at. The 1-A re-send above never applies: the field is the whole text, so any change since the read is a change to it. On `conflict.stale_revision` the page reads the document and shows theirs beside the person's text, the lines only in each marked, with Keep mine (saved at once with their revision and a new key) and Take theirs. Nothing is written over text the page hasn't shown.
- **A change on disk while editing** (a live event reads the document again) never replaces unsaved text: the editor says the file changed and offers theirs (Compare, Take theirs, Keep mine). With nothing unsaved, it takes the new text.
- **Idempotency keys:** each save gets one (`web-` and a UUID). A lost answer is sent once more with the same key; a second loss, or `conflict.idempotency_pending`, reads the document and says it may not have been saved unless the file holds the text sent.
- **A file removed meanwhile** (`not_found.document`, or the watcher's event) keeps the text in the editor, says so and saves nothing; a mount or project that became read-only says why.
- **The editor** is CodeMirror 6 (MIT), loaded on demand: 323 kB, 105 kB gzipped, in its own chunk, with `@lezer/markdown` rather than `@codemirror/lang-markdown`, which would bring HTML, CSS and JavaScript grammars (179 kB gzipped in all) (answer 2-A). Its styles go in through the inline style SHIP-305.4 allowed ([ADR 0007](0007-the-web-app-packaging-and-sign-in.md#2026-12-05-inline-style-for-diagrams-and-the-renderer-loaded-on-demand-ship-3054)); `script-src` stays strict. Superseded 2026-12-26 by [ADR 0038](0038-the-markdown-editor-shows-the-files-own-text.md): the editor hides the marks, and its chunk is 113 kB gzipped.
- **Keys:** E opens the editor; ⌘S saves and Esc leaves; leaving with unsaved text (Esc, Cancel, a link, Back) asks first, and closing the tab gets the browser's question. The app's single keys never fire while the editor has focus.

## 2026-12-05: the browser reads one execution, and resets claims from the agents view (SHIP-314.1)

`showExecution` joins the browser's list as a read, for the agents view, an issue's agent work and an execution's record page ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)). No write is added: every execution and claim write but a reset still needs the token, and the agents view sends none. Reset claims… moves from the status bar's agents list to the header of a project's agents view, with the same dialog, confirmation and single `resetClaims`; the status bar's agent count is now a link to that view. The service's tests pin the list.

## 2026-12-05: the browser archives and unarchives a project (SHIP-301)

`archiveProject` and `unarchiveProject` join the browser's list, the seventh and eighth writes: the user archives or unarchives a project from the projects page, as `shipfr project archive` and `unarchive` do ([ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md), SHIP-300.7), with the coordinator's answer 3-a and SHIP-301's brief. Nothing else is added. This amends "What the web still never does" above: setting or removing one project's `archived_at` in this machine's registry is the one registry write a page may make besides `createProject`'s.

- **Not `unregisterProject`.** Forgetting a project takes it out of every view until `shipfr project add` in its folder brings it back, which a page can't do, so it stays the terminal's. A page's request for it is 401 (`reason: "token"`) and never reaches core (the service's tests pin it).
- **The checks are the other writes':** the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, the service's own `Origin` and `Content-Type: application/json` on the POST, no CORS ([ADR 0023](0023-the-board-opens-without-signing-in.md)).
- **Who archives:** the local user. `ArchiveProjectInput` gains an optional `actor`, checked as a claim's actor is, named in the `project.archived` or `project.unarchived` event and written to no file. For a browser request the service sets it to the user it runs as, replacing any the page sent. A service that can't name its user refuses a browser's archive or unarchive (`invalid_input`, its hint naming `shipfr project archive` or `unarchive`), as it refuses a reset or a create.
- **The same rules as the CLI:** the project lock, archiving refused while the project has a live claim (`conflict.claim_held`) or a write that never finished (`conflict.write_interrupted`), unarchiving never refused for claims, and an unavailable project archived or unarchived by its UID, since only the registry changes. The page names the project by its UID, so a key two projects share, or the unreadable key of an unavailable one, never matters.
- **No revision, no key:** the registry entry has no revision, and each call names the state it wants (`archived_at` set or not), so a page that read an old state can't undo another change: asking for the state the project already has answers `changed: false`, and the page says it already was. A repeat is harmless for the same reason; a lost answer reads the projects and says it may not have been made only when the change doesn't show.
- **No confirmation:** each undoes the other and neither touches a project file. A refusal shows under the project's row, in the service's words with its hint.
- **Live updates:** the change publishes `project.archived` or `project.unarchived`; the web reads the projects again on it, as on every project event, so every open page's projects list, sidebar and palette follow, and a change made in the terminal shows the same way.

## 2026-12-06: the browser reads activity, and names the user on a document save (SHIP-314.3)

`listActivity` joins the browser's list as a read, for the workspace and project Activity pages ([ADR 0024](0024-activity-is-a-machine-local-log.md)). No write is added. The pages send no write; the service's tests pin the list.

- **Who saves a document:** `UpdateDocInput` (and `CreateDocInput`) gain an optional `actor`, checked as a claim's actor is, named in the `document.changed` event and written to no file. For a browser's `updateDoc` the service sets it to the user it runs as, replacing any the page sent, as it does for creates, resets and archives. This amends "Who saves" in the SHIP-305.5 section above. A service that can't name its user saves with no actor, as before.

## 2026-12-06: the browser reviews a plan (SHIP-329.2)

`reviewPlan` joins the browser's list, the ninth write, and `listReviews` as a read: the issue page approves the plan or asks for changes to it, and shows what changed since the last approval ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#only-a-person-approves-calls-b-and-c)). Nothing else is added. This amends "What the web still never does" above: one new review file in `.shipfr/reviews/` is the one review write a page may make.

- **The checks are the other writes':** the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, the service's own `Origin` and `Content-Type: application/json` on the POST, no CORS.
- **Who reviews:** the local user. For a browser request the service sets `author` to `{ actor: <the user it runs as>, via: "web" }`, replacing any the page sent. A service that can't name its user refuses it (`invalid_input`, its hint naming `shipfr issue approve`), as it refuses a reset or an archive.
- **A token caller needs the terminal mark:** `author.via: "terminal"`, which the CLI sends only with a terminal on standard input and output and without `--json`. Without it the service answers `review.person_required` (422) before reading the rest of the body, and nothing is written. MCP has no tool for it.
- **The revision, then a confirmation:** the page shows the plan's revision, asks to confirm in place, and sends that revision; a plan changed meanwhile is `conflict.stale_revision`, which the page shows as such, with nothing written. Each call carries an idempotency key, so a lost answer is sent once more safely.

## 2026-12-06: the browser appends under a heading (SHIP-330.7)

`appendDoc` joins the browser's list, the tenth write: "Append here" on a document's heading appends text at the end of its section, as `shipfr doc append` does ([ADR 0027](0027-connected-documents.md#2026-12-06-append-under-a-heading-as-built-ship-3307)). It has `updateDoc`'s rules: a writable mount of a writable project, the revision the page shows, a key, and the local user as its `actor`, replacing any the page sent. Nothing else is added.

## 2026-12-06: the browser records evidence (SHIP-329.3)

`addEvidence` joins the browser's list, the eleventh write, and `listEvidence` as a read: the issue page records a person's observation on one or more acceptance criteria and shows each criterion's evidence ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#evidence)). Nothing else is added. This amends "What the web still never does" above: one new evidence file in `.shipfr/evidence/` is the one evidence write a page may make.

- **The checks are the other writes':** the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, the service's own `Origin` and `Content-Type: application/json` on the POST, no CORS. The input is strict: it has no `provenance`, which ShipFR derives.
- **Who records:** the local user. For a browser request the service sets `author` to `{ actor: <the user it runs as>, via: "web" }`, replacing any the page sent. A service that can't name its user refuses it (`invalid_input`). A person who holds the issue's claim records `self_reported`; anyone else `observed`.
- **No terminal mark:** unlike a review, evidence may come from an agent or CI, so a token caller needs no `author.via`; MCP's `issue_evidence` records it too. Each call carries an idempotency key, so a lost answer is sent once more safely.

## 2026-12-06: the browser links Git (SHIP-331.4)

`addGitLink` joins the browser's list, the twelfth write, and `listGitLinks` as a read: the issue page adds a branch, a commit or a pull request's URL, marks a pull request merged (with its merge commit, optionally) and removes a link, and shows every record on demand ([ADR 0028](0028-git-links-are-one-markdown-file-each.md#2026-12-06-the-web-and-outside-edits-ship-3314)). Nothing else is added. This amends "What the web still never does" above: one new link file in `.shipfr/git-links/` is the one Git write a page may make, and nothing writes Git.

- **The checks are the other writes':** the Host check, a refused foreign `Origin`, `Sec-Fetch-Site` `same-origin` when sent, the service's own `Origin` and `Content-Type: application/json` on the POST, no CORS.
- **Who links:** the local user. For a browser request the service sets `author` to `{ actor: <the user it runs as>, via: "web" }`, replacing any the page sent (the input's type needs one, so the page sends a placeholder), with no agent or session. A service that can't name its user refuses it (`invalid_input`, its hint naming `shipfr issue link`), as it refuses a review or an archive.
- **Only as told:** the service drops a page's `checkout` and `base`. It never reads its own folder's checkout for a page; the web has no checkout to read.
- **Each call carries an idempotency key,** so a lost answer is sent once more safely. A token caller's author is taken as sent, as before.

## 2026-12-06: the browser reads a project's broken links (SHIP-330.3)

`listDocLinks` joins the browser's list as a read: the docs view lists the project's broken and ambiguous document links ([ADR 0027](0027-connected-documents.md#2026-12-06-broken-and-ambiguous-links-as-built-ship-3303)). It writes nothing, so it needs no user and no confirmation. Nothing else is added.

## 2026-12-07: the browser answers and withdraws requests (ADR 0029)

`listRequests` and `showRequest` join the browser's list as reads, and `answerRequest` and `withdrawRequest` as writes, as [ADR 0029](0029-requests-to-people-and-the-agent-delegate.md#amendment-to-adr-0020-the-browser-answers-and-withdraws-requests) records: a page's answer is the local user's, with `via: web`, and a token call can never claim `via: web`. The methods joined the list with the inbox (SHIP-333.3, [as built](0029-requests-to-people-and-the-agent-delegate.md#2026-12-07-the-inbox-as-built-ship-3333)); `askRequest` stays token-only, and the service still refuses a token call that claims `via: web`.

## 2026-12-07: the browser renames a document (SHIP-330.6)

`renameDoc` joins the browser's list: Rename in a document's bar renames it and rewrites the links to it, as `shipfr doc rename` does ([ADR 0027](0027-connected-documents.md#2026-12-07-rename-as-built-ship-3306)). It has `updateDoc`'s rules: a writable mount of a writable project and the local user as its `actor`, replacing any the page sent. In place of a revision, the page applies the plan it showed by its digest, so a file changed since is refused with nothing written. It takes no key: a lost answer is not sent again. Nothing else is added.

## 2026-12-07: the browser cancels, retries and withdraws controls (ADR 0030)

`cancelExecution`, `retryExecution` and `ackControl` join the browser's list as writes, as [ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md) records (built in SHIP-335.6): a page leaves `author` out and the service makes it the local user, with `via: web`, refusing the write when it can't tell who that is. A page's `ackControl` may only withdraw (`outcome: "withdrawn"`); accepting or refusing is the runner's, so a page's is `invalid_input` (`field: "outcome"`). `listControls` and `showControl` stay token-only: a page reads an attempt's controls on `showExecution`. A token call still names its author, and can never claim `via: web`.

## 2026-12-07: the browser plans: epics, cycles, releases, views, links and bulk edits (ADR 0031)

The browser may create and edit epics, cycles and releases, ship and roll back releases, run bulk edits, save, edit and remove views, add and remove cross-project dependencies and related and duplicate links, and read `listLiveClaims` and `releaseChangelog`, as [ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#amendment-to-adr-0020-the-browser-plans-call-13) records: each write is the local user's, with `via: web`, and a token call can never claim `via: web`. Each method joins the list with the subtask that builds it (SHIP-337.2 to SHIP-337.12); until then it is token-only.

## 2026-12-09: the browser reads settings and health, and adds folders and mounts (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#browser-routes-added-amends-adr-0020) adds seven methods to the browser's list: the reads `showSettings`, `home`, `workspace` and `checkHealth`, for the settings screen, and the writes `addProject`, `mountDocs` and `unmountDocs`, for the empty screens.

- **This supersedes the 2026-12-05 section's "Not `addProject`"** in part. A page may now add a folder that already holds `.shipfr/project.md`; a browser `addProject` with `init` is `invalid_input`, so writing a descriptor into any folder stays the terminal's, as that section decided.
- **Loopback only:** every one of the seven but `showSettings` is refused from a peer that isn't loopback, with `403 service.refused`, `reason: "local_only"`. `GET /v1/service` gains `local`, so a page off loopback offers the commands instead.
- **As the user:** the three writes join `NEEDS_USER` and `asBrowser`, as `createProject` did: the service names the user it runs as, and refuses when it can't.
- Import, `setSettings`, `useWorkflow`, the home's change and the service's settings stay token-only.

## 2026-12-09: the read token, and the API's version (ADR 0035)

[ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#amendment-to-adr-0020-the-read-token-and-the-browser) adds a read token for programs and changes nothing a page may call. A page holds neither token, and a request with a bearer is judged on it alone.

- **`GET /v1/openapi.json`** joins the browser's list as a read: the reference of the running service.
- **Every answer under `/v1/`** carries `ShipFR-API-Version`, a page's included.
- **`removeView`** needs `expected_revision`, which the web already sends.

## 2026-12-25: the browser moves milestones in the order (SHIP-347.1)

`rankMilestone` joins the browser's list: it puts a milestone in the project's order of them ([ADR 0018](0018-manual-order.md#2026-12-25-milestones-keep-a-manual-order-ship-3471)), as `rankIssue` does an issue. The checks are the other writes'. The service sets `actor` to the user it runs as, replacing any the page sent. `createMilestone` and `editMilestone` still need the token.

## 2026-12-25: the browser undoes its moves (SHIP-240)

No method joins the browser's list. Undoing or redoing a move of an issue is a new `editIssue`, `rankIssue` or, for a bulk change, one `editIssue` an issue, under the same checks as any move, so a gate or a claim refuses it alike and it is on record like one.

- **The history is the page's:** kept in memory, never stored, and gone with a reload.
- **It never writes over a change:** it goes only while the issue's status and rank are both what the move left, under the revision read.
- **What a move did besides stays:** an undone reopen keeps its review, and evidence from before it stays stale ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md)).


## 2026-12-26: the browser reads Home in one call a project (SHIP-410.2)

`projectHome` joins the browser's list as a read, in API 1.2. It gives what Home shows of one project: the open and blocked issues, the last changes, the first ready issues and how the open issues' executions ended.

- **Why:** Home read each project's whole issue list, its ready work and its executions, three reads of the same files, and got every Done issue to show none of most of them. With five projects of up to 800 issues that was 1.5 MB, and Home slowed with each issue finished.
- **Nothing new is told.** Every field is one `listIssues`, `readyIssues` or `listExecutions` already gives the browser, with the same checks and, off loopback, the same paths left out. Those three stay on the list: other pages use the first and the last, and an open tab of an older version may use all three.
- **An older claim that ran out shows.** Home read only each project's 100 newest ended executions, so an open issue whose claim ran out before those was missed. `projectHome` gives every open issue's.
- **The rules stay where they were:** what is ready is core's to say, and what needs attention is the page's (`apps/web/src/home.ts`).

## 2026-12-26: the browser reads an issue's context pack (SHIP-419)

`issueContext` joins the browser's list as a read, in API 1.3, so the web app can put an issue's context into the prompt it opens a chat or cloud tool with ([prompts](../../apps/web/docs/prompts.md)). It is the pack of [ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md), built by the same rules, and it writes nothing.

**What a page can newly read** is one text: `AGENTS.md` in the project's root, when no mount holds it. The pack's other texts are ones a page already reads:

| In the pack | Already read with |
| --- | --- |
| The issue, its criteria, evidence and prerequisites | `showIssue`, `listEvidence` |
| The last handoff, requests, comments and Git links | `showExecution`, `listRequests`, `listComments`, `listGitLinks` |
| Linked documents, which resolve only inside a mount, as `doc show` does | `showDoc` |
| The workflow and the repositories | `showWorkflow`, `showProject` |

- **On this machine** a page gets `AGENTS.md` in the pack.
- **From another machine,** with the network setting on, a page gets the same pack without it. The pack names it as left out (`not_shared`), in its header and in `omitted`. Every other text above reaches that page, as it already did.
- **Always a pack to share.** The service asks core for one whatever the page sends: every secret ShipFR recognizes is masked before the budget cuts anything, and ShipFR adds no path of this machine to the pack's text: a bound repository is said to be bound, without its path. A page can't ask for the plain pack, and the input that says so isn't in the HTTP API.
- **The project's folder** is in the answer beside the pack, `project.path`, for a page on this machine only, which can already read it with `showProject`. From another machine it is `""`.
- **Never as a claim's holder.** A `holder` the page sends is dropped, as in every browser call.
- **A token call is unchanged:** the CLI and MCP get the pack they always got, unmasked, `AGENTS.md` included.

## 2026-12-26: the folder an issue opens in (SHIP-418)

The web app opens an issue in a coding tool through the tool's own link, or gives a command or a prompt to copy ([open in](../../apps/web/docs/open-in.md)). ShipFR starts no program. Which folder the tool opens in is a rule, since an agent started in the wrong one works on the wrong code:

1. **A live attempt's recorded work tree** ([ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md)), when it is in a repository of the project.
2. **The project's folder,** when its records are in a repository of their own. Never a folder of the ShipFR home, which holds no code ([ADR 0016](0016-the-shipfr-home-and-repository-bindings.md)).
3. **Each repository bound on this machine,** at the folder its binding covers.

- **Never a guess.** With several folders and none kept for the project, the person picks before any tool is offered. So they do when one is left only because another of the project's isn't found now, since the issue's code may be in the missing one; a live attempt's work tree that is gone doesn't count. With none, the menu gives the command that binds one. A folder that isn't on the disk any more isn't offered, and the menu names it.
- **The person sees the whole path first,** and sends the prompt themselves: a tool whose link can't take a folder, or would send the prompt, gets a command or a copy instead.
- **Whether a folder is there** is core's to say, in two output keys of answers a page already reads: `repositories[].local.folder` of `showProject`, and `work_folder` of a live row of `listExecutions` for one issue, null when it isn't there now or the disk doesn't say within 500 ms. No longer list looks at a folder. The API stays 1.3: a new output key alone doesn't raise it ([ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md)).
- **From another machine** a page has no path to offer ([ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)). It offers the one link that names a repository instead of a folder, and the prompt.
- **The choice is private.** It is kept by the repository's key, which can be a client's name, in a sealed cookie ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md)).

## 2026-12-26: what the shortcut may open (SHIP-420)

A person chooses which tools the menu shows, a default, and their own wording of the short prompt. O then opens the default tool without the menu ([open in](../../apps/web/docs/open-in.md#the-shortcut)). The person no longer sees the path first, so the key is held to more than the menu is:

- **Only a certain folder,** read again at that press: the one the menu would have chosen. With a folder to pick, none known, or a page on another machine, O opens the menu.
- **A live attempt's work tree that isn't found** also opens the menu, though the menu would fall back to the checkout.
- **Never around a notice.** Cowork's says what leaves the machine, and only its button is the link.
- **The page says what it asked for,** with the folder's whole path, after the link.
- **The wording changes the short prompt alone.** The title stays one quoted string, and the prompt that holds the issue's text keeps ShipFR's markers. A wording may drop the line that stops an agent in the wrong folder: the settings say what is lost, and the person decides.
- **The choices stay in the browser,** the wording sealed ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#2026-12-26-a-fourth-sealed-preference-ship-420)). A template in the project's files would be a lasting format, and isn't built.

## 2026-12-27: a row says what it waits on (SHIP-433.3)

The issue list and the board mark an issue that waits on another ("Waits on ATL-2"). The one list read they make didn't say, so each row of `IssueList` and `ProjectHome` gains `waits_on`, optional and additive as `type` was. No read and no write is added to the lists above.

- **Core judges it,** by the rule ready work and the move gate use ([ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md)): only prerequisites still open, each as `{ uid, id, project_uid? }`. It is absent when none is open and on an issue that is itself done or canceled.
- **Of another project's issue it gives the UID and the readable ID,** less than `issue show` does. The ID is null when that project is archived, unavailable or not registered, or when no issue has the UID.
- **No read per row.** This project's files are read already. Another project's are read once for a list, only when a row that isn't finished names one.
- **The HTTP API's version stays.** No input, route or guard changed.

## 2026-12-27: the browser edits an issue's description (SHIP-427)

A person edits an issue's description where it stands, on its page and in the pane, with the editor documents have ([ADR 0038](0038-the-markdown-editor-shows-the-files-own-text.md)). No method is added: `editIssue`, already on the browser's list, takes one more input.

- **`description`, never the body.** The page sends the text of the description alone, with the revision it read, which is required (`revision_required` without it). Core replaces the lines that differ and no other byte, so frontmatter, criteria, plan, notes, summary and line endings stay as they are. A page has no way to send a whole body it has read only in part.
- **What the description is:** the text before the first heading that starts a section read apart (the acceptance criteria, the definition of done, the plan, the notes, the summary), as `issue show` and the issue page read it. The page and core tell those headings apart by one rule, tested on one list.
- **What is refused,** with nothing written: a heading typed that would start one of those sections, and a code block or an HTML block left open, since each would take over text that isn't the description's. The page says what to do instead.
- **A change elsewhere in the file is no conflict.** On `conflict.stale_revision` the page reads the issue again. When the description there is byte for byte the one the person started from, the save goes out again at the new revision with a new key (answer 1-A). When it isn't, theirs is shown beside the person's text, as for a document, and nothing is written until the person keeps one.
- **Idempotency keys:** a lost answer is sent once more with the same key, so a save lands once.
- **Who and how:** the service names the local user, as for every browser write, and now also says that the edit came from the web. It knows that from the request's own route: a request that sends `via` is refused, and one with the token gets none. The activity log keeps it ([ADR 0024](0024-activity-is-a-machine-local-log.md#2026-12-27-where-an-edit-was-made-and-schema-7-ship-427)).
- **From another machine,** with the network setting on, the description can be edited as the title can. It is text, never a path, and nothing new is told there.
- **API 1.5:** the optional input is new, so the minor is.

The same day the browser's document save changed in one way: a save over a file whose text is still the one the person started from is sent again, as here, rather than shown as a conflict with the same text on both sides.

## 2026-12-27: a person comments from the browser (SHIP-428)

`addComment` joins the browser's list, so a person answers an agent where they read it. It appends one file and changes no other ([ADR 0021](0021-comments-are-one-markdown-file-each.md#2026-12-27-comments-written-in-the-web-app-ship-428)).

- **The service alone says who and how.** A page's comment is by the user the service runs as, `via: web`, with no agent and no session. A service that can't name its user refuses it, naming `shipfr issue comment`.
- **A page that names an author is refused** (`invalid_input`, `details.field` `author`), whatever it names, with nothing written. The writes before this one replace what a page sends. A comment is somebody's word, so a page that tries to choose whose hears no.
- **A token call can't claim `web`,** as it can't for an answer to a request (`invalid_input`, `author.via`). ShipFR's own clients never did.
- **Checked as every browser write is:** the service's own origin, `Sec-Fetch-Site`, JSON, the owner. From another machine only with the network setting on, as the description is. The text is no path there, and the answer names no folder.
- **Secrets** ask first, as in every write that adds text ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md)).
- **One comment is written once.** The page sends one at a time. A send whose answer was lost goes again under the same idempotency key, and so does the same text sent later while it is still in the field. Every other send has a new key: "+1" said twice is two comments. So the page's client, which gives any other write made again its first key, leaves this one to its form.
- **No revision,** since nothing is replaced. The page names the issue by its UID, so a comment lands on an issue renamed meanwhile, and one on a deleted issue is refused with the text kept.
- **What the page shows as sent is what the service answered,** never the text it holds.
- **API 1.5:** `author` of `addComment` became optional, since a page leaves it out. Core still refuses any other call without one.
- **Not on the list:** changing or removing a comment. No client can.

## 2026-12-27: the page edits every field of an issue (SHIP-430.1)

Within `editIssue` the web now also sends `type`, `parent`, `milestone`, `due`, `estimate`, the block (`blocked` and its four parts), and the changes to what an issue waits on and to its documents. The method was on the list and never restricted the fields, so the list, the checks and the service stay as they are.

The rules above hold for each: the shown revision, a key per change, and a field changed meanwhile is a conflict. A claim held by somebody else refuses a block or an unblock, as it refuses a status, and the page offers no override. A refusal that may pass, such as a service that couldn't check who calls ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md)), keeps what the person gave beside its words, for any field or link: nothing goes again until they press Try again.

## 2026-12-28: a lost answer keeps the change (SHIP-735)

After a second loss the page reads the issue. A file that has the change means it was saved. Otherwise the change stays under its field or link with Try again, which sends it as it first went, with its key and revision, so core answers one that was saved with its first result and nothing is written over a later change. Two answers let a new key go out for the same change, each after the file was read and under the conflict rule above: `conflict.stale_revision`, since the change was then never saved, and `conflict.idempotency_pending` on Try again, since that key's write stopped halfway and may never finish.

## 2026-12-28: a new issue takes every field in one create (SHIP-430.2)

The quick-create row stays: `C`, a title, Enter. Beside it a full form takes the title, the description with the editor, acceptance criteria and every field the page above can set. No method is added: `createIssue`, already on the browser's list, takes the fields it was missing.

- **One create is one write of one file,** never a create followed by edits. A second write that failed would leave half an issue, and an agent could claim it in between. So `createIssue` takes `description`, `milestone`, the block (`blocked` and its four parts), `blocked_by`, `related` and `duplicate_of`, by the rules, the checks and the messages of `editIssue`, whose code it shares.
- **A refusal writes nothing.** A prerequisite, a milestone or a document that is gone, a heading in the description that would start another section, a gate of the state it would start in, a secret: each refuses the whole create.
- **`description` and `body` don't go together** (`invalid_input`): one is the text before the sections, the other the whole body.
- **A new issue marked a duplicate** starts in the workflow's first `canceled` state unless the create names a state, as marking one moves it.
- **The Definition of Done** is still added by core. The form shows the project's items and sends none.
- **One draft makes one issue.** It has one idempotency key, kept after a lost answer whatever is changed since, until ShipFR says what became of it:
  - The same draft again gets the first answer.
  - A changed draft under that key is refused as reused, which says that the first one landed. The page names that issue and creates this one, under a new key, only when the person asks.
  - A key whose write stopped half way answers `conflict.idempotency_pending` each time. The page says that it can't tell, and offers the list to look at and a create under a new key.
- **The row's draft goes along** when the form opens, with its key, so a create whose answer was lost in the row isn't made again in the form.
- **The page's client doesn't choose the key** of a create any more, as it doesn't for a comment: the draft does.
- **From another machine,** with the network setting on, the new fields can be set as the page's edits can: they are text and names, never a path, and a document only one the project mounts.
- **API 1.6:** the optional inputs are new, so the minor is.

## 2026-12-28: the page writes criteria and records (SHIP-429)

Within `editIssue` the web now also sends `criteria` (add and remove) and `section` (the plan, the notes and the summary). The method was on the list and took both already, so the list, the checks, the service and the API's version stay as they are.

- **Never the body.** The page names one section and sends its text. Core writes only the lines that differ ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#2026-12-28-setting-a-section-writes-only-the-lines-that-differ-ship-429)).
- **Adding needs no revision.** A criterion and a note are appended to the file as it is then, so nothing an agent wrote meanwhile is a conflict. Core gives the criterion its ID and the note its date and the local user's name.
- **Each is written once.** An item or a note has a key of its own, kept until its answer is known, so a lost answer or a second press adds one. The page's client leaves these keys alone, as it does a comment's.
- **Setting a record and removing a criterion name the revision shown.** On `conflict.stale_revision` the page reads the issue again. The same text there means that the change was elsewhere, and the write goes again at the new revision. Another text is a conflict: a record shows both, and a criterion whose words changed is not removed.
- **An approved plan:** the page says before Save that a change ends the approval ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)). Saved unchanged, nothing is written and the approval stands.
- **A claim held by somebody else** stops none of these, as in the CLI: only ticking is the holder's.
- **Not from the page:** changing a criterion's words, putting a removed one back, and removing a record.
