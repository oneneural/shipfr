# ADR 0024: Activity is a machine-local log

- **Status:** Accepted, 2026-12-06, with the coordinator's go on option C (2026-12-06). Settles [ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)'s call 11 ("a durable activity log is M3's") in a different place than it expected. Amended 2026-12-06 by SHIP-314.4 ([statuses by name, and who changed a project](#2026-12-06-statuses-by-name-and-who-changed-a-project-ship-3144)) and SHIP-329.2 ([plan reviews, and schema 3](#2026-12-06-plan-reviews-and-schema-3-ship-3292)), SHIP-329.3 ([evidence, and schema 4](#2026-12-06-evidence-and-schema-4-ship-3293)), SHIP-329.5 ([overrides, and schema 5](#2026-12-06-overrides-and-schema-5-ship-3295)), SHIP-331.4 ([Git link files changed outside ShipFR](#2026-12-06-git-link-files-changed-outside-shipfr-ship-3314)), and 2026-12-07 by SHIP-329.6 ([reopens](#2026-12-07-reopens-ship-3296)). Amended 2026-12-08 by ADR 0033 ([retention is chosen, and schema 6](#2026-12-08-retention-is-chosen-and-schema-6-adr-0033)). Amended 2026-12-09 by ADR 0034 ([Three browser writes name the user](#2026-12-09-three-browser-writes-name-the-user-adr-0034)). Amended 2026-12-27 by SHIP-427 ([where an edit was made, and schema 7](#2026-12-27-where-an-edit-was-made-and-schema-7-ship-427)).
- **Date:** 2026-12-06
- **Task:** SHIP-314.3, in M3
- **Deciders:** the maintainers

## Summary

Every attributed change ShipFR makes or sees is kept as one row in `activity.sqlite` in ShipFR's data folder (`~/.local/share/shipfr` on Linux, `SHIPFR_HOME` when set), for 90 days and at most 100,000 entries. It is not in the project and is never committed. The CLI, the MCP server and the web app read it through one method, `listActivity`, newest first, filtered by project, person or agent and kind, in pages.

The trade-off: activity is this machine's. A clone elsewhere, or another person's machine, has its own.

## Context

Until now a change was attributed in its result, the claim and the live event ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md), call 11), and gone once the event was sent. SHIP-314.3 asks for workspace and project Activity views: who changed what, which item, when, newest first, linked to the item; changes made with no page open (the terminal, an agent over MCP) shown after a service restart; live updates, filters and paging; the same entries from `shipfr activity` and an MCP tool; and a stated, tested retention.

ADR 0014 expected a committed `.shipfr/activity/` folder, and [ADR 0001](0001-file-format-v1.md) reserves that name. Three places were weighed (the plan's options A to C):

- **A, files in the project:** one Markdown or JSON Lines file per day under `.shipfr/activity/`.
- **B, the runtime store:** a table in `runtime.sqlite`, beside claims and executions' leases.
- **C, a log of its own:** `activity.sqlite` in the data folder.

## Decision

### Where it lives

`activity.sqlite` in the data folder ([data folder](../../packages/store/docs/data-folder.md)), created with the first change it records, at mode 0600 in a folder at 0700. It is a SQLite database (`node:sqlite`) in WAL mode, `application_id` 0x53485041 ("SHPA") and `user_version` 1, so ShipFR knows its own file and its schema. It holds no project content beyond what an entry names: project UID and key, issue UID, ID and file, document path, comment and execution IDs, the fields an edit changed, a move's from and to, who and when. Titles are read from the index (else the files) when the log is read, so a renamed issue shows its new title and the log never holds a body.

### What is recorded

One entry for each change event ([ADR 0005](0005-live-changes-from-the-local-service.md)) of these kinds: created, edited (with its fields), moved (an edit that changed `status`, with from and to), renamed, deleted, claimed, released, revoked, comment added or changed, document saved, execution started or ended (with its outcome), project added, edited, archived, unarchived and claims reset. Claim renewals, execution progress, relocations and unregistrations aren't: they are routine or say nothing a person looks for. An entry names the actor and agent profile the change named; a change made outside ShipFR (origin `external`) names no one and reads "outside ShipFR".

To have an actor to name, the CLI now sends one with every write that takes it (`SHIPFR_ACTOR`, else the user), `doc create` and `doc update` take `--actor`, MCP's doc tools send the session's agent or actor, and the browser's document save names the local user.

### Who records

Core's event sink does, so every write is recorded whichever client made it: the service records what it writes and what its reconciler sees changed on disk (so a change made outside ShipFR while it runs is kept), and a CLI command with no service running records its own writes. Recording happens inside the write's project lock, after the change, and never fails the write: a log ShipFR can't use is left as it is, the service logs once why entries aren't kept, and it tries again only when the file's stats change.

### Retention

90 days and 100,000 entries (`ACTIVITY_RETENTION_DAYS`, `ACTIVITY_MAX_ENTRIES`), whichever is reached first. A process prunes as it records, at most once an hour, by the entries' own times, so a machine that was off keeps what it had until something new is recorded. Every answer states the retention, and the views and `shipfr activity` say it.

### Reading

`listActivity` (`POST /v1/listActivity`) takes the scope, `all` (every project; a folder in no project means every project too), `actor` (an actor or agent profile, any case), `kind` (a list), `limit` (50 by default, at most 200) and `cursor` (the entry's place in the log, from `next_cursor`). It is a browser read ([ADR 0020](0020-browser-writes.md#2026-12-06-the-browser-reads-activity-and-names-the-user-on-a-document-save-ship-3143)). The CLI's `shipfr activity` and MCP's `activity_list` call it and return its answer as their data, so both give the same entries.

### Failure cases

- **Missing:** no file, or an empty one, reads as no activity yet.
- **Not ShipFR's, newer, damaged or unreadable:** another program's database, a newer schema, a file that fails SQLite's quick check, a symbolic link or a non-file is never written, moved or repaired. Reads answer an empty page with the warning `activity.unavailable`, which the views show.
- **Written at once:** two processes (the service and a CLI, or two CLIs on different projects) record through SQLite's locking with a busy timeout, so entries are neither lost nor doubled; one that still can't be written in time is skipped and logged, and the write it describes stands. Entries are ordered by the log's own sequence, which paging uses.

Each is tested in the store's tests.

## Alternatives considered

| Option | For | Against | Outcome |
| --- | --- | --- | --- |
| A, files in the project (`.shipfr/activity/`) | Shared with the repository; ADR 0014's expectation | A second file in every write, in every commit and diff; merge conflicts between clones; an agent's renewals and edits churn Git; the user's files are the product and this isn't theirs; retention means deleting committed history | Rejected |
| B, a table in `runtime.sqlite` | One database fewer | The runtime store holds leases that must be right; a damaged or busy log must never stop a claim; different retention and growth | Rejected |
| C, `activity.sqlite` in the data folder | Nothing in the project changes; its own failure modes; fast filters and paging; pruned freely | Machine-local: another clone has its own | **Chosen** |
| Recording in each client | No core change | Three copies, and outside changes seen only by the service | Rejected: the event sink is the one place every change passes |
| Storing titles | Reads with no lookup | Stale after a rename, and a copy of content | Rejected: read at read time |

## Consequences

- `.shipfr/activity/` stays reserved ([ADR 0001](0001-file-format-v1.md)), and nothing writes there.
- A shared activity history waits for teams and sync (the shared server), which would carry these entries rather than invent a file format.
- Entries name what changed, not the old and new values; the issue's file and Git have those.
- Deleting `activity.sqlite` (with ShipFR stopped) clears the history and loses nothing else; the next change starts it again.
- A newer ShipFR that changes the schema raises `user_version`; this one then leaves the file alone and says activity is unavailable.

## 2026-12-06: Statuses by name, and who changed a project (SHIP-314.4)

Two changes keep this record's decision, its log and its schema: no entry changes, and an older ShipFR reads the log the same.

- **A move names its statuses as the workflow does.** `ActivityList` carries `workflow_states`: the workflow states of each project its entries name, by project UID, read when the log is read (empty for a project whose workflow is invalid or can't be read). `shipfr activity` says "moved ATL-43 from To Do to In Progress" with them, through the CLI's one status lookup (the project's states, then the presets', then the slug), as the web feed does; entries still hold the slugs.
- **Project writes name who made them.** `addProject`, `relocateProject`, `bindRepository`, `unbindRepository`, `mountDocs`, `unmountDocs`, `createMilestone`, `editMilestone` and the Backlog.md import's `apply` take `actor`, as `createProject` and the archive calls already did. Core checks it as a claim's actor and names it on each change the write publishes, never in a file and never in an idempotency key's comparison; `workflow use` names its holder or actor on its descriptor change and on each issue it moves. The CLI sends its actor (`SHIPFR_ACTOR`, else the user) on `project add`, `create`, `relocate`, `archive`, `unarchive`, `unregister`, `bind` and `unbind`, `doc mount` and `unmount`, `milestone create` and `edit`, `workflow use` and `import backlog-md --apply`; MCP's `doc_mount`, `doc_unmount`, `milestone_create` and `milestone_edit` send the session's actor. So the entry says who added, edited or archived a project instead of "someone". A bundle or file import publishes no change, so it names no one; none of these is a browser write ([ADR 0020](0020-browser-writes.md)).

## 2026-12-06: Git links, and schema 2 (SHIP-331.1)

A Git link recorded ([ADR 0028](0028-git-links-are-one-markdown-file-each.md)) is an entry of the new kind `git_link.added`, which names its link: `git_link` on the entry, its ID, kind and target as shown (`PR #812`, `branch atl-44`). It is kept in a new column, `git_link` (JSON), so `activity.sqlite` moves to `user_version` 2: this ShipFR adds the column to a schema 1 log in place, keeping every entry. An older ShipFR finds schema 2 newer than it knows and shows activity as unavailable, leaving the file as it is, as this record says for any newer schema. The CLI says "linked PR #812 to ATL-44"; the web groups the kind as "Git links".

## 2026-12-06: Plan reviews, and schema 3 (SHIP-329.2)

A plan review ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)) is one entry: `review.added` for ShipFR's own, with the review's ID and decision ("approved the plan of ATL-42", "requested changes to the plan of ATL-42"), and `review.changed` for a review file created, edited or removed outside ShipFR, with its ID and no decision. `ActivityEntry` gains `review: { id, decision } | null`.

- **Schema 3:** the table gains the columns `review_id` and `review_decision`, and `user_version` becomes 3. The first write by this ShipFR migrates a log of schema 1 or 2 in one transaction; a read never does, and reads an older log with `review: null` on every entry.
- **An older ShipFR** then finds a newer schema and, as this record says, leaves the file alone and shows activity as unavailable. Upgrade every copy that shares the data folder.

## 2026-12-06: Evidence, and schema 4 (SHIP-329.3)

Evidence on acceptance criteria ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#evidence)) is one entry: `evidence.added` for ShipFR's own, with the record's ID, outcome, provenance and criteria ("recorded evidence on ATL-44 AC-1, AC-2 (ATL-44-ev1, passed, observed)"), and `evidence.changed` for an evidence file created, edited or removed outside ShipFR, with its ID only. `ActivityEntry` gains `evidence: { id, outcome, provenance, criteria } | null`.

- **Schema 4:** the table gains the column `evidence`, the record as JSON, and `user_version` becomes 4. The first write by this ShipFR migrates a log of schema 1 to 3 in one transaction; a read never does, and reads an older log with `evidence: null` on every entry.
- **An older ShipFR** then finds a newer schema and leaves the file alone, as for schema 3. Upgrade every copy that shares the data folder.

## 2026-12-06: Overrides, and schema 5 (SHIP-329.5)

A move a person overrode ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-overrides-as-built-ship-3295)) stays one `issue.moved` entry, and says so: `ActivityEntry.move` gains `override: { reason, review } | null`, the override's reason and the ID of the `override` review written with it (null when the workflow refused nothing, so none was written). The CLI says "moved ATL-42 from Review to Done by override: Checked by hand. (ATL-42-r3)"; the web says the same after the issue.

- **Schema 5:** the table gains the column `move_override` (JSON), and `user_version` becomes 5. The first write by this ShipFR migrates a log of schema 1 to 4 in one transaction; a read never does, and reads an older log with `override: null` on every move.
- **An older ShipFR** then finds a newer schema and leaves the file alone, as for schema 4.

## 2026-12-06: Git link files changed outside ShipFR (SHIP-331.4)

A Git link file created, edited or removed outside ShipFR ([ADR 0028](0028-git-links-are-one-markdown-file-each.md#2026-12-06-the-web-and-outside-edits-ship-3314)) is one entry of the new kind `git_link.changed`, with origin `external`: "changed Git link ATL-44-g3 on ATL-44". Its `git_link` holds the link's ID, the kind and target the file holds now, and `change` null; the kind and target are null when the file is gone or has errors. `ActivityEntry.git_link`'s `kind`, `target` and `change` may now be null.

- **No schema change:** the entry fits the `git_link` column, so `user_version` stays 5. An older ShipFR at schema 5 leaves out an entry of a kind it doesn't know, as it reads any.
- The web groups the kind with `git_link.added` as "Git links".

## 2026-12-07: Reopens (SHIP-329.6)

A move out of Done that reopened the issue ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-07-reopening-as-built-ship-3296)) stays one `issue.moved` entry, and keeps the `reopened` review written with it in `review` (`{ id, decision: "reopened" }`, the schema 3 column). The CLI says "reopened ATL-44, moving it from Done to In Progress (ATL-44-r4)"; the web says "reopened" with the same move after the issue. An override that reopened says both: the entry's `review` is the reopen's, and `move.override.review` the override's. No schema change: an older ShipFR of schema 5 shows the entry as a move.

## 2026-12-08: A restore's entry (ADR 0032)

[ADR 0032](0032-backup-restore-and-format-upgrades.md#amendment-to-adr-0024-a-restores-entry-call-5) keeps activity out of backups: it stays each machine's log, and old rows inserted after newer ones would sort as new by `seq`. A restore records one entry of the new kind `project.restored` (the backup's `created_at` and `shipfr_version` in its fields) in place of `project.added`. No schema change: a build that doesn't know the kind skips the row.

## 2026-12-08: Retention is chosen, and schema 6 (ADR 0033)

[ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#retention-ship-201-call-9) makes the 90 days and 100,000 entries the defaults of the settings `retention.activity_days` (0 turns recording off) and `retention.activity_entries`, and adds `retention.activity_kinds`, the kinds recorded, all in the data folder's `config.json`. `listActivity`'s `retention` gains `recording` and `kinds`.

- **Schema 6:** the column `allow_secret` (a write that added a secret on purpose) and the kinds `evidence.removed` and `execution.removed` (`shipfr prune`). The first write migrates a log of schema 1 to 5 in one transaction; a read never does.
- **An older ShipFR** then finds a newer schema and leaves the file alone, as for schema 5. Until this build migrates it, an older ShipFR keeps pruning at its fixed 90 days.

## 2026-12-09: Three browser writes name the user (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#browser-routes-added-amends-adr-0020) makes `addProject`, `mountDocs` and `unmountDocs` browser writes, from loopback only. For a browser request the service names the user it runs as, as for `createProject`, so their entries say who added a project or changed its mounts. This amends the 2026-12-06 section's "none of these is a browser write"; the log, its entries and its schema are unchanged.

## 2026-12-27: Where an edit was made, and schema 7 (SHIP-427)

An edit of an issue made in the browser says so: `ActivityEntry` gains `via`, `"web"` or null. The CLI adds "via web" after the change, and so does the web app. The service sets it from the request's own route, never from what the request says ([ADR 0020](0020-browser-writes.md#2026-12-27-the-browser-edits-an-issues-description-ship-427)).

- **Schema 7:** the table gains the column `via`, and `user_version` becomes 7. The first write migrates a log of schema 1 to 6 in one transaction; a read never does, and reads an older log with `via: null`.
- **An older ShipFR** that starts afterwards finds a newer schema and leaves the file alone, as for schema 6: activity is unavailable to it, with a warning, and none of its writes fail. One that already runs goes on recording: its entries have no `via`.
