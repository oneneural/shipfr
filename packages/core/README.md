# @shipfr/core

The ShipFR engine. Every rule lives here once, as pure commands and queries over ports, so every client gets the same behaviour ([architecture](../../ARCHITECTURE.md)).

## Interface

- `createShipfr(ports)`: the in-process `ShipfrApi`, with `readImage` beside it (`Shipfr`, the service's `ImageReader`): `addProject`, `relocateProject`, `detachCheckout`, `archiveProject`, `unarchiveProject`, `unregisterProject`, `listProjects`, `showProject`, `workspace`, `listIssues`, `readyIssues`, `nextIssue`, `showIssue`, `issueContext`, `editIssue`, `createIssue`,
  `addComment`, `listComments`, `reviewPlan`, `listReviews`, `addEvidence`, `listEvidence`, `askRequest`, `showRequest`, `listRequests`, `answerRequest`, `withdrawRequest`, `cancelExecution`, `retryExecution`, `showControl`, `listControls`, `ackControl`, `claimIssue`, `renewClaim`, `releaseClaim`, `revokeClaim`, `resetClaims`, `listDocs`, `showDoc`, `showImage`, `mountDocs`, `unmountDocs`, `search`, `indexStatus`, `rebuildIndex`, `listAgents`, `showAgent`, `addAgent`, `removeAgent`, `startExecution`, `listExecutions`,
  `showExecution`, `listActivity`, `resumeExecution`, `postProgress`, `postHandoff`, `submitIssue`, `importBacklog`, `checkImportBundle`, `importBundle` and `exportBundle`.
  Read operations get only the reading half of each port, so they can't write; `showIssue` and `issueContext` also get the search index, which they write only to repair its issue rows.
- **Ports** that adapters implement: `ContentStore` (`ContentReader` and `ContentWriter`), `Registry` (`RegistryReader` and `RegistryWriter`), `AgentStore` (the user's agent profiles), `GitReader` (which work tree, repository and branch a folder is in), `ProjectLocks`, `Clock`, `IdGenerator`,
  `RuntimeStore` (receipts of keyed writes: `reserveKey`, `completeKey`, `releaseKey`; the write journal; claims: `updateClaim`, and `readClaim` and `readClaims` (a project's held claims in one read) from its reading half, `ClaimReader`; executions: their rows change in `updateClaim`'s transaction,
  `touchExecution`, and `readExecutions` from `ClaimReader`), the `ContentStore`'s execution files (`listExecutionFiles`, `readExecutionFile`, `readExecutionTexts`, `createExecutionFile`, `appendExecutionFile`, `settleExecutionWrite`) and comment files (`listCommentFiles`, `readCommentFile`, `stampCommentFiles`,
  `createCommentFile`, `settleCommentWrite`; [comments](docs/comments.md); `listGitLinkFiles`, `readGitLinkFile`, `stampGitLinkFiles`, `createGitLinkFile`, `settleGitLinkWrite`; [Git links](docs/git-links.md)) and review files (`listReviewFiles`, `readReviewFile`, `stampReviewFiles`, `createReviewFile`, `settleReviewWrite`) and evidence files (`listEvidenceFiles`, `readEvidenceFile`, `stampEvidenceFiles`, `createEvidenceFile`, `settleEvidenceWrite`; [evidence](docs/evidence.md)) and request files (`listRequestFiles`, `readRequestFile`, `stampRequestFiles`, `createRequestFile`, `settleRequestWrite`; [requests](docs/requests.md)) and control files (`listControlFiles`, `readControlFile`, `stampControlFiles`, `createControlFile`, `settleControlWrite`; [controls](docs/controls.md)), `ReviewSeals` (`seal` and `check` with the data folder's review key; [reviews](docs/reviews.md)), and the optional `EventSink`: each write that changed something calls `publish` once with its `Change`, after the write and under the project lock where it holds one (the service passes its event log and the activity log's sink, `fanOut(createActivitySink(...), log)`;
  in-process, the activity log's sink alone), and the optional `ActivityStore` (`record`, `read`; [ADR 0024](../../docs/adr/0024-activity-is-a-machine-local-log.md)).
  A failed, refused or unchanged write publishes nothing, and a sink that throws never fails the write.
  Each `Change` names its `origin` (`shipfr` for these) and, for an issue, its `file`.
  A port reports an expected failure by throwing `PortFailure` with a `ShipfrError`; anything else becomes `internal`.

## What it decides

- **Validation:** every descriptor, issue and cross-file rule of ADR 0001, each with its code, severity and line ([docs/validation.md](docs/validation.md)).
- **Checking a whole project** ([ADR 0037](../../docs/adr/0037-the-published-file-format-its-corpus-schemas-and-project-check.md)): `project-check.ts`'s `checkProjectFiles` judges every file of a folder as the reads do, writing nothing, and `checkProject` finds the folder for `shipfr project check`; the conformance corpus runs through it in `test/conformance.test.ts` ([docs/validation.md](docs/validation.md#checking-a-whole-project)).
- **Size limits** ([ADR 0033](../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8)): `limits.ts` (`limitsOf`, `limitExceededError`, `showSettings`, `setSettings`); every write or operation over a limit is `limit.exceeded` and writes nothing, and a skipped file names its limit ([docs/limits.md](docs/limits.md)).
- **Retention** ([ADR 0033](../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#retention-ship-201-call-9)): `retention.ts` (the settings, the transcript rule) and `prune.ts` (`pruneProject`, which lists, then removes each listed file only at its listed digest, journaled); activity follows `activity_days`, `activity_entries` and `activity_kinds` ([docs/retention.md](docs/retention.md)).
- **Doctor** ([ADR 0034](../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#shipfr-doctor-ship-147-call-3-go-note-2)): `health.ts` answers `checkHealth` over the optional `HealthPorts` and `DiagnosticsPorts`, each check with its code and fix, reading only ([docs/doctor.md](docs/doctor.md)).
- **Diagnostics** ([ADR 0033](../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#diagnostics-on-request-ship-105-ship-201-call-7)): `diagnostics.ts` answers `collectDiagnostics` over the optional `DiagnosticsPorts` (this machine's facts), never reading a project's text ([docs/diagnostics.md](docs/diagnostics.md)).
- **Secrets** ([ADR 0033](../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#secrets-stay-out-ship-104-calls-4-5)): `secrets.ts` (`findSecrets`, `maskSecrets`) and `secret-writes.ts`; every write the journal begins refuses a new secret with `content.secret` unless the call says `allow_secret`, and a file holding one is warned `content.secret_suspected` ([docs/secrets.md](docs/secrets.md)).
- **Project scope**: `--project` matches a UID, a key (case-insensitive) or a path; a key that matches nothing is tried as a path.
  Without it (or for a path), the project the folder is in: the nearest folder at or above it holding `.shipfr/project.md` wins, like Git, when it is registered; a registered project whose own descriptor is gone still matches its folder.
  A project folder whose UID is registered at another path is `conflict.project_moved`, with a hint that follows what the old path holds (moved: relocate; still there: a copy; unreadable: fix it first).
  None is `scope.no_project` (or `not_found.project` for `--project`), with a hint when an unregistered project is there, also one nested in another registered project's folder; several projects with one key is `scope.ambiguous`, listing each.
- **Worktrees and the branch pause** ([ADR 0008](../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md)): `worktree.ts`.
  When today's scope rule finds no registered project for a folder, core asks Git about it:
  a folder in another work tree of a registered checkout's repository is that project when it is inside that work tree's copy of the project folder (needs the repository recorded in the registry) or its nearest descriptor has the project's UID (also for an entry with no record,
  by asking Git about the registered path); a nearer descriptor of another project still wins.
  When a containing registered project wins, core also checks whether the folder is in a different worktree of that repository.
  The outcome's `worktree` names the work tree it ran in.
  Reads of a project whose registered checkout is off its recorded home branch carry `project.branch_switched` (`project.git_unavailable` when Git can't tell);
  `createIssue` and `editIssue` check it under the project lock before the write journal, and `claimIssue` and `renewClaim` before their transaction, failing with `conflict.branch_switched` or `store.git_unavailable`; release and revoke are never refused.
  The first such call on an entry with no record records the branch checked out (registry lock inside the project lock), with `project.home_branch_recorded`; on a detached HEAD it is refused instead.
  Reads never record it.
- **Registering**: the root is the nearest folder at or above the path that holds `.shipfr/project.md`, like Git.
  The descriptor must be valid by v1 rules; one with a newer `schema_version` is registered read-only, with its `schema.unsupported` warning.
  The same project at the same path is a no-op; the same UID at another path is `conflict.project_moved`, with the same hints as scope, except from another Git worktree of its repository, which answers `already_registered` with the registered project;
  the registry records the repository and the branch checked out (`git`), none outside Git or on a detached HEAD; a path registered to another UID is `conflict.path_registered`; a key another project uses is a warning.
  `--init` writes `schema_version`, a UUIDv7 `uid`, `key`, `name` (default: the folder name) and `created_at` at exactly the path, never over an existing file.
- **The home** ([ADR 0016](../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)): `home.ts` and `create-project.ts`.
  The home is `SHIPFR_PROJECTS_HOME` (absolute, else `invalid_input`), else the registry's `home`, else `~/ShipFR`, from the `HomeFolders` port's inputs.
  `showHome` lists the folders in it holding a descriptor as `registered`, `unregistered` (with its `project add` command), `registered_elsewhere` or `missing`, and its Git state; it never creates the home.
  `setHome` refuses a path inside the data folder or onto a file, and warns `home.overridden` while the variable is set.
  `createProject` checks the key, name, description and folder (`--folder`, else the name's slug, else the key in lowercase), refuses a registered key (`conflict.key_taken`) and an existing folder (`conflict.folder_exists`) before writing, makes the folder with `docs/`, `decisions/` and `.shipfr/`,
  writes the descriptor whole with the two mounts (removing the empty folders if that fails), and registers it as `project add` does; an `actor` it is given (checked as a claim's is) is named in the `project.added` event and written nowhere.
  `listProjects` gives each project's `location`, `home` or `folder`.
- **Relocating**: `relocateProject` finds the root as registering does and needs the same valid (or newer, read-only) descriptor.
  Its UID picks the registry entry: none is `project.not_registered`; the same path is `already_registered`.
  The old path must show the project left it: no descriptor there, another project's, or its real path is now the new folder (a symbolic link, a case-only rename); or the folder is another Git worktree of the same repository (`other_worktree`, which moves the queue there);
  otherwise `conflict.project_present` (a copy, or a descriptor there that can't be read or parsed).
  Run where the project is registered, it records the branch checked out as the home branch (`branch_accepted`), or removes the record when the folder left Git; a detached HEAD is `conflict.branch_switched`.
  Under the project's lock and then the registry's, another entry at the folder is `conflict.path_registered`; otherwise only the entry's path and Git record change.
  Nothing in the project is written, and no read relocates on its own.
- **Archiving and unregistering** ([ADR 0013](../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#archiving-and-removing-a-project)): `archive-project.ts`.
  Under the project lock, `archiveProject` sets the registry entry's `archived_at` and `unregisterProject` deletes the entry; both are refused while a claim is live, claims can't be read or a write is interrupted (an unavailable project is unregistered without those checks);
  `unarchiveProject` is never refused.
  Each returns its undo and publishes `project.archived`, `project.unarchived` or `project.unregistered` when something changed.
  An archived project's writes and claims are refused with `project.archived` (`archivedError`, `writable.ts`) in `inProject` and again under the lock in `guardWrite`; ready work returns no rows and `next` is refused.
  A registered project that can't be read is `project.unavailable` (`unavailableError`), and a workspace search lists it under `unavailable` and leaves archived projects out unless `archived`.
- **Lists:** projects sorted by key, then path, each with its issue count (every issue file, valid or not, from the folder listing). Broken projects are listed with their state and diagnostics; a read reports problems and never refuses.
- **Issues**: `listIssues` reads every file in `.shipfr/issues/`, checks each on its own and against the others, and sorts by readable number (from `id`, else the file name's prefix; neither last), then ID, UID and file.
  A status filter takes slugs or labels in any case (`in_progress`, `In Progress`, `in-progress`), several at once; a file whose status can't be read is kept by every filter.
  `label`, `assignee`, `delegate` and `type` filters keep an issue with any of their values, ignoring case, each value comma-separated; every filter combines with the others and with `parent` and `milestone`, and a file whose key can't be read is kept.
  `listIssues` and `listDocs` page when asked (`page.ts`): `limit` 1 to 200 and an opaque offset `cursor` tagged with the list it came from (the project UID and the filters as resolved), so a cursor from another list is `invalid_input` on `cursor`; without a limit the rest of the list comes whole.
  Each `listIssues` row has its live `claim`, from one `liveClaims` read for the page, made only when the page has a row.
  `showIssue` finds a readable ID (any case, leading zeros dropped) or a UID; a file with no readable `id` is found by its file name's prefix.
  Two matches are `identity.ambiguous_id` with every candidate; none is `not_found.issue`.
  An invalid or newer-schema file is shown with its diagnostics and `valid: false`, never refused.
  Each issue carries `updated_at`, the file's modification time as the store read it (null when the file can't be read); an edit's result has the time after its write.
  A registered project that is `missing` on disk fails with `not_found.project`.

- **Agent profiles and attribution** ([ADR 0014](../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#agent-profiles)): `agents.ts`.
  `listAgents`, `showAgent`, `addAgent` and `removeAgent` over the `AgentStore` port: a name is `AGENT_NAME` (a lowercase letter, then lowercase letters, digits and `-`, 32 at most) and unique (`conflict.agent_exists`);
  `client` is one line of at most 64 characters, `notes` at most 1,000 with no control characters but tabs and line breaks; an unknown name is `not_found.agent` with the known names.
  A claim holder may carry an `agent` (a profile name) and a `session` (a lowercase UUID):
  `claims.ts` records both on a new claim, shows them in `ClaimView` and the `conflict.claim_held` and `conflict.claim_lost` details, and `attributionOf` puts `actor`, `agent` and `session` on the change event of every claim call and of every edit made with a holder.

- **Ready work** ([ADR 0013](../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#ready-work)): `ready.ts`.
  `readyIssues` lists the issues free to take (valid, `unstarted` category, not blocked, every prerequisite done, no live claim) by priority, then the manual order, then number and UID, with a keyset cursor, and counts the others under their first reason.
  `nextIssue` (`next.ts`) gives the first (`peekNext`), or with `claim` picks and claims it under the project lock in one claim transaction (`claimNext`, through `applyClaim` in `claims.ts`).
  With `agent` (or a holder's profile) it skips issues delegated to another profile (`forProfile`, ADR 0029), counted in `ready.none`'s `details.delegated`.
  Prerequisites are judged by `resolvePrerequisite` (`prerequisites.ts`), the In progress gate's rule too; claims by one read-only `liveClaims`.
  The rules: [docs/ready.md](docs/ready.md).

- **Changes made outside ShipFR** ([ADR 0006](../../docs/adr/0006-watching-project-files.md)): `createReconciler({ content, registry, locks, events, pause? })` remembers what it last saw of each project (the descriptor's revision; each issue file's revision, uid and id).
  Its `sink` goes to core's write commands in the service: each change the service makes is recorded as seen, then passed on, so it is never reported again.
  `reconcile(entry, "all" | names)` reads the listing and the named, new or gone files without the lock; when something differs it takes the project lock, reads those files again, and publishes one change with `origin: "external"` per difference: `issue.created`, `issue.edited` (`fields` null),
  `issue.renamed` (a gone name and a new name with the same uid, on one file each), `issue.deleted` (the last-seen uid, id and file, revision null) and `project.edited` (the descriptor's revision, or null once it is gone,
  after which issue changes wait until it is back or relocated and are compared then; `fields: ["workflow"]` when only the workflow file the descriptor names changed).
  A comment file (named `comments/<name>` in the scope, `COMMENTS_SCOPE`, `comments/` for every one) created, edited or removed gives `comment.changed`, after the issues;
  A review file (`reviews/<name>`, `REVIEWS_SCOPE`, `reviews/` for every one) gives `review.changed` the same way ([reviews](docs/reviews.md#changes-made-outside-shipfr)), and an evidence file (`evidence/<name>`, `EVIDENCE_SCOPE`, `evidence/` for every one) gives `evidence.changed` ([evidence](docs/evidence.md#changes-made-outside-shipfr)), and a Git link file (`git-links/<name>`, `GIT_LINKS_SCOPE`) `git_link.changed` ([Git links](docs/git-links.md#changes-made-outside-shipfr)), and a request or resolution file (`requests/<name>`, `REQUESTS_SCOPE`) `request.changed` ([requests](docs/requests.md#changes-and-events)), and a control or acknowledgement file (`controls/<name>`, `CONTROLS_SCOPE`) `control.changed` ([controls](docs/controls.md#changes-and-events)).
  ShipFR's own comments, reviews, evidence, Git links, requests, controls and execution writes are never reported, nor taken for an edit of their issue's file ([comments](docs/comments.md#changes-made-outside-shipfr)).
  The descriptor change comes first, then the issues by file name.
  The first reconcile of a project is its baseline and publishes nothing; a write the service makes while it is read is kept.
  A reconcile awaits `pause` before every `READS_PER_TURN` (100) issue files or documents it reads, so the service can give its requests a turn between them; what lands in a pause is handled as with any slow read.
  A held lock is `locked`, never thrown.
  `projects()` lists the registry; `onProjectsChanged` is called after a project add or relocate through the sink.
  `reconcile(entry, scope, { documents })` also compares the mounted documents (by default with `all`) and publishes `document.changed`;
  its result carries `mounts` when they are new or changed, `watchMounts(uid)` gives them as last seen, and `onMountsChanged` is called after a mount or unmount through the sink ([documents](docs/documents.md#live-changes)).

- **Workflows** ([ADR 0012](../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md)):
  `workflow.ts` reads the descriptor's `workflow` value as a preset or a file in `.shipfr/workflows/` (`resolveWorkflow`), `validate-workflow.ts` checks a file ([rules](docs/validation.md#workflow-files)), and `use-workflow.ts` answers `showWorkflow`, `validateWorkflow` and `useWorkflow`.
  Statuses are checked against the workflow's states when issues are read, and given ones by slug or label (`parseState`).
  An invalid workflow refuses issue writes (`checkWorkflowValid`, under the lock) and nothing else.
  `useWorkflow` refuses with `workflow.unmapped_status` while an issue's status isn't a target state, unless mapped;
  mapped issues get their status line written first, each its own journaled `issue.edit` write fenced by its claim, then the descriptor's `workflow` value through `editDescriptorFields`, keyed as `workflow.use`;
  a `workflow` written as a list or mapping is replaced by the value (`replaceCollection`), and one the splice still refuses gets a hint naming the line to replace.

- **Moves and gates** ([ADR 0012](../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#moves-and-gates)): `move.ts`.
  Every status change in `editIssue` is a move judged by one rule, `moveReasons`: the transition, then each gate of the state entered (`claim`, `prerequisites`, `acceptance_criteria`, `definition_of_done`, and ADR 0026's `plan_approval`, `evidence` and `observed_evidence`, which read the issue's review and evidence files), after the fence and the revision check and on the issue as the write would leave it.
  A refused move is `workflow.transition_refused` with every reason; `check` writes nothing; a person's `override` skips the transition and gates, never the fence, revision or validity, and is in the result and the event; a move out of Done writes a `reopened` review with it and answers `reopen`, what that does ([moves](docs/moves.md#reopening)).
  `createIssue` runs the gates of the state it starts in.
  The rules: [docs/moves.md](docs/moves.md).

- **Manual order** ([ADR 0018](../../docs/adr/0018-manual-order.md)): `rank.ts` and `rank-issue.ts`.
  Each issue sorts by its `rank`, else the number key of its readable ID, so `listIssues` (every filter) and ready work share one project-wide order.
  `rankIssue` moves an issue to the top or bottom, before or after another, or out of the order, writing only its `rank` under the project lock and the journal (`issue.rank`), unless a rebalance re-ranks the run of ranked issues around the place,
  in an order that keeps them in order after every write.
  The rules: [docs/order.md](docs/order.md).
- **Milestones** (ADR 0017): `milestones.ts`, `milestone-views.ts` and `milestone-writes.ts`.
  `listMilestones`, `showMilestone`, `createMilestone` and `editMilestone` over milestone files in `.shipfr/milestones/`, with progress derived from the issues whose `milestone_uid` names each; `editIssue` takes `milestone` and `listIssues` filters by it ([docs/milestones.md](docs/milestones.md)).
- **Epics** (ADR 0031): `planning-records.ts`, `epics.ts`, `epic-views.ts` and `epic-writes.ts`.
  `listEpics`, `showEpic`, `createEpic` and `editEpic` over epic files in `.shipfr/epics/` (ADR 0031), with the same derived progress; `createIssue` and `editIssue` take `epic`, a new child is in its parent's epic, and `listIssues` filters by it or by none ([docs/epics.md](docs/epics.md)).
- **Cycles** (ADR 0031): `cycles.ts`, `cycle-views.ts` and `cycle-writes.ts`, on `planning-records.ts`.
  `listCycles`, `showCycle`, `createCycle`, `editCycle` and `moveUnfinished` over cycle files in `.shipfr/cycles/`: a phase from today's local date, days left, overlaps refused, and each unfinished issue moved by its own edit; `createIssue` and `editIssue` take `cycle`, and `listIssues` filters by it, `current`, `next` or none ([docs/cycles.md](docs/cycles.md)).
- **Releases** (ADR 0031): `releases.ts`, `release-views.ts`, `release-writes.ts` and `release-notes.ts`.
  `listReleases`, `showRelease`, `createRelease` and `editRelease` over release files in `.shipfr/releases/`; `editRelease` ships a planned release (freezing its done issues, the time and the source commit in one write) and rolls a released one back with a reason; `createIssue` and `editIssue` take `release`, `listIssues` filters by it, and `showIssue` names the releases that shipped an issue. A ship writes notes into an empty body; `releaseNotes` reads them with what regenerating would write, `editRelease` with `regenerate_notes` rewrites them, and `releaseChangelog` derives the changelog ([docs/releases.md](docs/releases.md)).

- **Creating an issue**: `createIssue` checks every value first with the same rules as an edit (a title is required; the status defaults to the workflow's first state; an empty list of labels is none; nothing is cleared), so a bad value is `invalid_input` before the lock.
  Under the project lock, core reads the descriptor again and refuses a project that is not writable (as for an edit), then reads every issue file.
  The next readable number is one more than the highest number in any file name's ID prefix or any frontmatter `id` as written, valid or not: unreadable and unparsable files count by their names, an `id` that breaks its rule (another key, another case, leading zeros, a number) by its digits;
  a lowercase file-name prefix counts only when it is the project's key.
  Numbers are compared as big integers.
  An unreadable `issues/` folder is `io.failure`.
  The file is `<id>-<slug>.md`: the slug is the title in lowercase ASCII letters and digits (accents dropped) joined by single hyphens, at most 50 characters, cut at a word boundary; a title with none gives `<id>.md`.
  The keys are written in ADR 0001's order, quoted as in its example, the optional ones only when given, with a new UUIDv7 `uid` and `created_at` in whole seconds; the body is exactly what was given, and no H1 is added.
  The writer never writes over a file: when the name appeared after the scan, core numbers again (3 tries, then `conflict.issue_exists`).
  The result is the new file as `showIssue` reads it.

- **Editing an issue**: `editIssue` changes any of title, status, priority, assignee, delegate, labels, estimate, due and the body in one write.
  The status is a slug or label, written as the slug; the priority is `urgent`, `high`, `medium` or `low` in any case, written lowercase; due is a real `YYYY-MM-DD` date; the delegate is an agent profile name (ADR 0029), written double-quoted; title and assignee are non-empty single lines without control characters or leading or trailing spaces, written exactly as given.
  Labels are a whole new list (`labels`), or labels removed and then appended (`remove_labels`, `add_labels`, matched exactly; adding one already there or removing one that isn't changes nothing); a list left empty is written as `null`.
  The estimate is a number above 0 and `points`, `hours` or `days` (any case, singular or plural, written as the plural).
  The body is text without NUL; the file it makes is at most `limits.document_bytes` ([limits](docs/limits.md)).
  `null` clears priority, assignee, delegate, labels, estimate or due; the title, status and body can't be cleared.
  The expected revision is `sha256:` with at least the first 12 hex digits.
  Bad input fails before anything is read.
  Under the project lock, core reads the descriptor and every issue file again, finds the ref as `issue show` does, and refuses a file ShipFR must not write ([validation](docs/validation.md#what-blocks-a-write)).
  A given revision that the file no longer has is `conflict.stale_revision` with the current one, checked before anything else, even when every value already matches.
  Only the fields whose value differs go to the writer (labels compared as ordered lists, the estimate by value and unit, the body as text; a due date asks to be quoted where it is new); none is `unchanged` and writes nothing.
  `changes` lists only what the writer changed, so a body that differed only in its line breaks is not listed.
  The writer gets the revision core just read, so a change made after that read, by anyone, is never overwritten.
  Core decides; the store splices and writes.

- **Dependencies** (ADR 0001): `dependencies.ts`.
  `editIssue` takes `add_blocked_by` or `remove_blocked_by` (readable IDs or UIDs, never both);
  under the lock `nextBlockedBy` resolves each against the issues just read and gives the new `blocked_by` as written (entries kept as they are, new ones appended in order; one already listed is left) and what happened to each issue named (`IssueEdit.dependencies`).
  A readable ID with another key names an issue of the registered project with that key (ADR 0013): it is read through a `CrossReader` (`cross-projects.ts`), each project once, never written, and the entry is a mapping of `project_uid` and `issue_uid`, which `@shipfr/markdown` appends in the list's own style.
  An archived target project is `project.archived`, one that can't be read `project.unavailable`.
  An issue waiting on itself or closing a cycle, in any readable project, is `dependency.cycle` with the path (`details.cycle`; when the path crosses a project also `details.path` and `details.unread`); a key no registered project has is `dependency.cross_project`; a UID that matches nothing here is `not_found.issue`.
  An add whose cycle search couldn't read some registered projects warns `dependency.unread_projects` (`unreadWarning`).
  A removed UID is matched as stored, without lookup, in any project.
  `blocked_by` is not claim-protected.
  The rest is an ordinary edit: revision, journal, key, event.
  `showIssue` adds `blocks`, the issues whose `blocked_by` names this one, from every issue file as it is now:
  through the lookup, the search index's row stands in for a file whose stamp it still holds and every other file is read, so it is current with or without the index ([finding issues by UID](docs/search.md#finding-issues-by-uid)).
  Then the other registered projects (`crossBlocks`): each is scanned once for files whose bytes hold the issue's UID (`ContentReader.findIssueFiles`), only those are parsed, and a project that can't be read is listed in `unread`. The same pass finds the issues whose `related` or `duplicate_of` names it. Its prerequisites in other projects are judged from only the files their entries name (`loadNamed`).

- **The issue query and bulk edits** ([ADR 0031](../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#one-issue-query-ship-151-call-10)): `issue-query.ts` (lists of references with `none`, priority, claimed and the web's sort) and `bulk-edit.ts` (`bulkEditIssues`: one change to at most 500 issues, each its own `editIssue`, keyed `<key>:<issue UID>`, with a result per item and counts per project).
  The rules: [docs/bulk.md](docs/bulk.md).
- **Saved views** ([ADR 0031](../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-saved-views-as-built-ship-33711)): `views.ts`, `view-reads.ts` and `view-writes.ts`.
  `listViews`, `showView`, `saveView`, `editView` and `removeView` over view files in `.shipfr/views/`, each a named issue query; `listIssues` takes `view` and runs it, other filters narrowing it. The rules: [docs/views.md](docs/views.md).
- **Related and duplicate links** ([ADR 0031](../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#related-and-duplicate-links-ship-150-calls-8-9)): `related-links.ts`.
  `editIssue` takes `add_related` or `remove_related`, and `duplicate_of` (null clears) with `keep_status`; under the lock `nextRelated` and `nextDuplicate` resolve each reference as a dependency's is (the same `CrossReader`), and `changesOf` writes `related` and `duplicate_of` in ADR 0013's entry forms (a mapping `duplicate_of` replaces a UID with `replaceScalar`, a UID a mapping with `replaceCollection`).
  A target already related from either side is `already`. A removal the other issue holds is collected as an `OtherSide` and written by its own `editIssue` once the first write ends, under a key derived from the first's (`other_sides`, or the warning `link.other_side_unwritten`).
  Marking a duplicate sets `status` to the workflow's first `canceled`-category state before the claim fence (so `status` is fenced), unless `keep_status` or a status is asked; `nextDuplicate` refuses a loop through every readable project with `dependency.cycle` and `details.reason` `duplicate`.
  `showIssue` adds `related` (its own entries, then those naming it here and in other projects), `duplicate_of` and `duplicates`, with `linkWarnings` (`link.related_unresolved`, `link.duplicate_unresolved`, once per issue) and `duplicateLoop` (`link.duplicate_cycle`, followed hop by hop through a `FileAt`). The index's rows carry no link keys, so `showIssue` reads whole the files of its project whose bytes hold the issue's UID and `related` or `duplicate_of` (`linkingFiles`).

- **Acceptance criteria and Definition of Done** ([ADR 0012](../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#acceptance-criteria-and-definition-of-done)): `criteria.ts`.
  `showIssue` reads both sections from the body (items, IDs, checked and removed state, progress, `criteria.missing_id` and `criteria.duplicate_id`).
  `editIssue` takes `criteria` (add, check, uncheck, remove) and changes only those characters, through the markdown package's line edits; checking and unchecking, by command or by a body that changes a box, are claim-protected.
  `createIssue` adds `acceptance_criteria` and the workflow's Definition of Done.
  The rules: [docs/criteria.md](docs/criteria.md).

- **Body sections** ([ADR 0017](../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#issue-body-sections)): `sections.ts`.
  `editIssue` takes `section` (`name`, `mode` `append` or `set`, `text`): an append adds `<date> <who>: <text>` after the section's text, a set replaces it, a missing section is added at the end, and no other byte changes.
  `plan`, `notes` and `summary` also match Backlog.md's headings; criteria sections and text that would end a section early are refused.
  The rules: [docs/sections.md](docs/sections.md).

- **Dry runs**: `createIssue` and `editIssue` take `dry_run`.
  Every check of the write runs (values, the branch gate, the claim fence, the revision, documents, parents, dependencies, criteria and a move's gates), outside the project lock and with `dryRunWrite`'s session,
  which reads blocked journal entries and the fence through the `RuntimeStore`'s read-only `peekInterruptedWrites` and `peekFence` and throws if a write begins.
  The answer is the write's (`IssueEdit` with the would-be changes and the current revision; `IssueCreate` with the issue its file would read as, parsed from the bytes it would write), with `dry_run: true`.
  Nothing is written: no file, lock, journal entry, key, index row, home branch or event, and an idempotency key is neither taken nor replayed.
  `check` and `dry_run` together are `invalid_input`.
- **Safe retries**: `createIssue` and `editIssue` take an optional `idempotency_key` (1 to 128 of `A-Z a-z 0-9 . _ : -`, else `invalid_input` before the lock).
  `takeKey` runs under the project lock, before anything is read: it asks the `RuntimeStore` for the key with the request as canonical JSON (the operation, the project UID and the input as given, keys sorted, without `scope` and the key).
  A finished key with the same request returns its stored result again with the warning `idempotency.replayed`, whatever the issue holds now, and publishes nothing; another request is `conflict.idempotency_reused`;
  a key whose write stopped and couldn't be settled is `conflict.idempotency_pending` (or `conflict.write_interrupted`, below).
  A new key runs the write: once the file is written its outcome (even a failure after the write, and an `unchanged` edit) completes the key; a write that wrote nothing frees it.

- **The write journal**: `journaledWrite` wraps every issue write under the project lock.
  First `settleInterrupted` reads the project's entries left by writers that died:
  a file with the new revision is rolled forward (the key gets the result the write would have returned), one with the expected revision (a create: no file) is rolled back (the key is freed), anything else is `blocked` and left untouched.
  Then the key is taken, and the writer records each attempt (`WriteJournal.begin`) before touching the file; the entry ends with the receipt in one transaction.
  An edit of a blocked issue (by file name or UID) is `conflict.write_interrupted`, naming the issue and the way out: an edit with `expected_revision` equal to its current revision clears the block, even one that changes nothing.
  An edit with only an expected revision checks it and changes nothing.
  Settling publishes no event.
  `settleOnStart(ports)` runs the same settling for every registered project with an open entry (`RuntimeStore.projectsWithOpenWrites`, a read), each under its lock after the branch check, and says per project what it settled or why it left it; the service runs it as it starts.
  The rule and its table are in [the store's data-folder doc](../store/docs/data-folder.md#the-write-journal).

- **Documents** ([ADR 0010](../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)): a project's documentation is mounted where it is, in the descriptor's `documentation`, and read in place.
  `listDocs` and `showDoc` read through the reader ports only, by path or by record ID (`decision-1`), with `series` and `status` filters and a duplicate ID reported with every path; the path form is checked before any disk access, and a refused path is `not_found.document` with its reason.
  `mountDocs` and `unmountDocs` write one item of `documentation` under the project lock, the branch gate and the write journal (`doc.mount`, `doc.unmount`), as `editIssue` does.
  `createDoc` and `updateDoc` (`write-docs.ts`, [ADR 0017](../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents)) write a document inside a writable mount the same way (`doc.create`, `doc.update`),
  numbering a new record of a series and refusing a document changed since it was read; `appendDoc` (`append-doc.ts`, [ADR 0027](../../docs/adr/0027-connected-documents.md#append-under-a-heading)) appends under a named heading (`doc.append`); `renameDoc` (`rename-doc.ts`, `rename-plan.ts`, `rename-links.ts`, [ADR 0027](../../docs/adr/0027-connected-documents.md#2026-12-07-rename-as-built-ship-3306)) moves a document with every link to it, each step journaled, and the `ContentStore` gains `removeDocument` for its last step.
  `showImage` and `readImage` (`images.ts`, `image-types.ts`) find an image a document or an issue body shows, by the same path rules, and read its type and size from its bytes.
  The rules are in [docs/documents.md](docs/documents.md).
- **The Backlog.md import** ([ADR 0017](../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#the-backlogmd-import)): `importBacklog` runs ADR 0019's pipeline: the `backlog-md` reader (`backlog-md-reader.ts`) turns a Backlog.md folder,
  read through the `BacklogReader` port, into bundle records; the shared planner (`planBundleImport`, `import-plan.ts`) is a pure function from those records and the project to an `ImportPlan` whose `writes` (path, bytes, modification time) the dry run reports,
  the import applies (`import-apply.ts`) and the check plans again (`import-verify.ts`, level 1, with the reader's level 2).
  UIDs are UUIDv5 (`nameUid`).
  The rules are in [docs/import.md](docs/import.md).
- **The import bundle's check** ([ADR 0019](../../docs/adr/0019-importing-from-any-source.md)): `checkImportBundle` reads a bundle through the `BundleReader` port, and `parseBundle` (`bundle-check.ts`) checks each line against `IMPORT_BUNDLE_SCHEMA` by reading the schema itself,
  plus the rules one line can't say ([docs/import.md](docs/import.md#checking-a-bundle)).
- **The JSON Schema checker** (`json-schema.ts`): `checkSchema` reads the subset of Draft 2020-12 `SchemaNode` lists, with no dependency. The bundle's check and the tests that hold the file format's schemas (`FORMAT_SCHEMAS`, [docs/format/schemas](../../docs/format/schemas/README.md)) to core's rules use it.
- **The bundle import** ([ADR 0019](../../docs/adr/0019-importing-from-any-source.md)): `importBundle` (`import-bundle.ts`) is the `bundle` reader: it reads the checked bundle and the config file `.shipfr/imports/<name>.md` (`import-config.ts`),
  turns the config into the planner's placements (statuses, priorities, types, people, labels, fields, relations, IDs, the workflow), and runs the same planner, apply and check, the origin kept in the config file ([docs/import.md](docs/import.md#importing-a-bundle)).
- **The export** ([ADR 0019](../../docs/adr/0019-importing-from-any-source.md)): `exportBundle` (`export-bundle.ts`) reads a project through the content reader and writes it as an import bundle, checked with `parseBundle` before it is answered, with what the format can't hold listed.
  It writes nothing, and the same project gives the same bytes ([docs/import.md](docs/import.md#exporting-a-bundle)).
- **The archive** ([ADR 0025](../../docs/adr/0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)): `exportArchive` (`export-archive.ts`), beside `ShipfrApi` as `readImage` is, lists `.shipfr/` through the `ShipfrFilesReader` port and the mounts through the content reader, hashes every file (the manifest), then reads each again and adds it to the `ArchiveWriter`'s sink only when it is unchanged, and lists the files again before the sink commits.
  It needs `Ports.archive`, which only the CLI's in-process ShipFR has; it writes nothing in the project.
- **The static site** ([ADR 0034](../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#a-read-only-static-site-ship-202-calls-10-11-12)): `exportSite` (`export-site.ts`), beside `ShipfrApi` as `exportArchive` is, reads the selected issues (refs, the issue query, a view), documents and decisions once each with their revisions, refuses a secret in any of them, and in every text a page shows (`content.secret`, unless `allow_secret`), builds each page's link map (every link to a selected page relative, every other one left out), copies the images `readImage` allows, and hands the pages to `Ports.site`'s renderer and writer.
  It reads every record again after writing (`export.changed`), sorts everything so the same selection gives the same bytes, and needs `Ports.site`, which only the CLI's in-process ShipFR has.
- **Search** ([ADR 0011](../../docs/adr/0011-search-through-a-rebuildable-index.md)): `search` brings the index up to date with every file in scope (comparing stamps, reading only changed files) and answers in the same commit: exact ID, UID or path first, then text matches.
  It writes only the index, through the `SearchIndex` port; `showIssue` and `issueContext` read its issue rows to find issues by UID and repair the rows of files they read; `indexStatus` only inspects it; `rebuildIndex` replaces all of it or one project's part.
  The rules are in [docs/search.md](docs/search.md).

- **The context pack** ([ADR 0015](../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#the-context-pack)): `context.ts`.
  `issueContext` gathers the issue, its criteria, its completion policy, its last handoff, its prerequisites and its linked documents through the reading ports, and `@shipfr/markdown`'s `renderContextPack` fills the budget and renders it ([context](docs/context.md)).
- **Executions** ([ADR 0014](../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#the-execution-file)): `executions.ts`, `execution-writes.ts`, `execution-reads.ts`, `execution-places.ts`.
  `startExecution`, and `claimIssue` or `nextIssue` with `start`, claim and open an execution (its row in the claim's transaction, then its file, journaled); a release or revoke ends it, and any claim on the issue records an expiry or reset it finds;
  `postProgress` and `postHandoff` (`execution-posts.ts`) check an agent's text and append through `appendEntry`, which renews the live claim and opens an execution when none is live;
  `submitIssue` (`submit.ts`) moves the issue to review under the live claim, records `## Submitted` and ends the execution and the claim; `listExecutions` and `showExecution` read files and the runtime store once, read-only ([docs/executions.md](docs/executions.md)).
  A start writes its `runner` and a submit, a start or a post with `checkout` writes a `## Workspace <n>` entry, read from Git before the lock or told (`execution-places.ts`, [ADR 0030](../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md), [docs/executions.md](docs/executions.md#runner-and-workspace)).
- **Activity** ([ADR 0024](../../docs/adr/0024-activity-is-a-machine-local-log.md)): `activity.ts`.
  `createActivitySink(store, clock)` turns each published `Change` into one entry (`activityOf`: an edit that changed `status` is `issue.moved`; renewals, execution progress, relocations and unregistrations aren't kept) and never throws; `fanOut` publishes to several sinks.
  `listActivity` checks the input, reads a page of the projects in scope (a folder in no project, or `all`, is every registered project), and adds each issue's current title from the index rows, else the files ([docs/activity.md](docs/activity.md)).
- **Claims** ([ADR 0009](../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md)): `claims.ts`.
  A claim is a lease on one issue for one holder (a token the caller makes; core checks its shape and never returns it), live while now < `expires_at`.
  Claim grants a free, ended or expired issue (generation + 1) and renews the caller's own; renew moves `expires_at` for the caller's live claim, else `conflict.claim_lost` with the reason; release ends the caller's claim or answers `none`; revoke ends any live claim.
  A live claim under another holder is `conflict.claim_held`.
  The store calls core's `decide` inside one transaction, and `decide` reads the clock there; a clock more than 1 s behind the high-water time (`CLOCK_STEP_MS`) ends every live lease.
  The issue is found by ref and must have a UID (else `validation.failed`).
  One event per real change, none for `none` or a conflict.
  `showIssue` adds the live `claim` from `ClaimReader`, or null with the warning `claims.unavailable`.
  `liveClaims` gives every live claim of a project by issue UID from one `readClaims`, for lists and ready work, with the same warning when the store can't be read.
- **The fence and the claim epoch** ([ADR 0009](../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md#since-ship-126-the-fence-and-the-claim-epoch)): `fenceCheck` in `claims.ts`, called by `edit-issue.ts` under the project lock after the journal is settled and before the revision check.
  An edit that sets a field in `CLAIM_PROTECTED_FIELDS` (the status and the five blocked keys) passes if the caller (`EditIssueInput.holder`, not part of the idempotency request) holds the live claim or nobody holds one;
  otherwise `conflict.claim_held`, or `conflict.claim_lost` (`superseded`, `expired`, `revoked`, `reset`) with `details.submitted`.
  A claim is live only in its project's current epoch (`RuntimeStore.rotateEpoch`), which `journal.ts` moves on when it settles a write that was open, and `resetClaims` on request.
  Claim and revoke take the project lock; renew and release don't.

## Owns, and never

- **Owns:** every rule and decision.
- **Never:** imports `node:*`, touches the filesystem, the clock or the network, or formats output. Paths arrive as real paths from the content store and are compared as strings.
- **Checked:** `pnpm lint` fails on an import from Node in `src/`, a type or a bare name (`path`) too (the `packages/core/src/**` override in `biome.json`). It can't see a type written inline, `import("node:path").ParsedPath`: leave those out by hand.

## Test

`pnpm exec vitest run --project core` from the repo root. Tests use in-memory ports (`test/memory-ports.ts`, with a scripted `MemoryGit`) and `@shipfr/markdown` to parse, so they need no disk.
