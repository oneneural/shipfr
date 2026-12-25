# ADR 0031: Planning: epics, cycles, releases, links across projects, bulk edits and saved views

- **Status:** Accepted, 2026-12-07, with the coordinator's go on SHIP-337's plan (calls 1-A to 15-A, as recommended). Each part names the subtask that builds it. Active agents across projects built 2026-12-07 by SHIP-337.3 ([as built](#2026-12-07-active-agents-across-projects-as-built-ship-3373)). Epics built 2026-12-07 by SHIP-337.5 ([as built](#2026-12-07-epics-as-built-ship-3375)). Cycles built 2026-12-07 by SHIP-337.6 ([as built](#2026-12-07-cycles-as-built-ship-3376)).
- **Date:** 2026-12-07
- **Task:** SHIP-337.1, the first subtask of M4 slice 6, planning (SHIP-337); the format for SHIP-337.2 to SHIP-337.12 and catalog items SHIP-78, SHIP-150, SHIP-151, SHIP-156, SHIP-157, SHIP-158, SHIP-159, SHIP-175, SHIP-178 and SHIP-327
- **Deciders:** the maintainers
- **Amends:** [ADR 0001](0001-file-format-v1.md) (gives meaning to the reserved keys `cycle_uid` and `release_uid` and the reserved folders `epics/`, `cycles/`, `releases/` and `views/`), [ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md) (its link entries also serve `related` and `duplicate_of`), [ADR 0020](0020-browser-writes.md) (the browser may write everything this record adds) and [ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md) (closes its open release-links row)

## Summary

A person or an agent groups issues into epics with their progress, optionally plans work in cycles, records a release with the issues it shipped and produces its notes and a changelog from them, links issues across projects as dependencies, related issues or duplicates, changes many issues at once, and saves views and finds them again. As decided:

- **Epics, cycles and releases are planning records:** optional, one Markdown file each in a folder ADR 0001 reserved, built on the milestone's rules ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#milestones)). An issue points to at most one of each with one key (calls 1 to 4).
- **A release freezes what it shipped** in its own file at ship. A reopen or a later release never edits it (calls 5, 6).
- **Release notes are the release file's body**, written once at ship from the shipped issues. The changelog is derived from the releases and never overwrites a hand-written file (call 7).
- **Links across projects** use ADR 0013's two entry forms. `blocked_by` is built as ADR 0013 decided. `related` and `duplicate_of` are stored once, where the link was made, and the other side is derived (calls 8, 9).
- **One issue query** serves the CLI, HTTP, MCP, the web and saved views. **A bulk edit** applies one change to at most 500 issues, each its own revision-checked write, with a result per issue and no rollback (call 10).
- **A saved view is a query** in a project file, the same in every client (call 11). Where you were in a project is kept in one browser cookie (call 12).
- **The status bar counts active agents across projects** from one read of `runtime.sqlite` (call 15).
- **Format v1 holds.** `schema_version` stays 1. The current release keeps every new key, ignores every new folder, and reads a cross-project `blocked_by` entry as invalid without writing it, as measured [below](#what-the-current-release-does-with-these-files).

| Part | Built by |
| --- | --- |
| Cross-project `blocked_by` (ADR 0013 as decided) | SHIP-337.2 |
| `listLiveClaims` and the status bar's active agents | SHIP-337.3 |
| `related` and `duplicate_of` | SHIP-337.4 |
| Epics and `epic_uid` | SHIP-337.5 |
| Cycles and `cycle_uid` | SHIP-337.6 |
| Releases and `release_uid`, ship and roll back, the reopen's release facts | SHIP-337.7 |
| Release notes and the changelog | SHIP-337.8 |
| The shared issue query and bulk edits (core, CLI, MCP, HTTP) | SHIP-337.9 |
| Selecting and changing many issues in the web | SHIP-337.10 |
| Saved views | SHIP-337.11 |
| View recovery per project | SHIP-337.12 |

## Context

ADR 0001 reserved most of what this slice needs: the issue keys `cycle_uid` and `release_uid` (kept, not interpreted) and the folders `.shipfr/epics/`, `cycles/` and `releases/`, with every other name under `.shipfr/` reserved too (`views/`). An unknown top-level issue key is kept byte for byte and noted as `metadata.unknown_key`. ADR 0017 built milestones on that model: one file per milestone, `m-<n>` IDs, `status` set by a person, progress derived, an issue pointing to one milestone with one key, an unresolved UID a warning.

ADR 0013 decided cross-project dependencies and none of it is built. On main, `blocked_by` takes UIDs only, `issue dep add` refuses another project's key with `dependency.cross_project` ("Dependencies on issues in other projects arrive in a later version"), and a prerequisite is resolved in one project. ADR 0026 left one row open: "Release links: None exist yet; M4's releases (slice 6) add what a reopen does to them."

The filters differ by surface. The CLI's and HTTP's `listIssues` filter by status, blocked, parent, milestone, label, assignee, delegate and type. The web filters in the page by state, blocked, claimed, label, priority, type, assignee and milestone, plus sort, as URL search values. The web keeps its preferences in cookies, because the service picks a new port at each start and localStorage belongs to one origin. The list and board have one selected row and no multi-select. Outside a project, the status bar shows "n agent profiles" from `listAgents`; live claims are rows in `runtime.sqlite`, read one project at a time.

Brief 7.5 and 14.7: a bulk action keeps per-issue revision checks and reports each failure, without a rollback. Brief 8.5: store one authoritative direction of a link and derive the other. Brief 9.5: never quietly erase the history of a previously shipped result. Brief 27.3: cycles are optional.

## Decision

### Words

- **Planning records** are epics, cycles and releases.
- **Link entries** are ADR 0013's two forms: a UID in lowercase canonical form for an issue in the same project, or a mapping of exactly `project_uid` and `issue_uid` for an issue in another project. `blocked_by`, `related` and `duplicate_of` use them.
- **The disclosures** of an entry whose project can't be used are ADR 0013's: `archived`, `unavailable`, `not_registered` and `unresolved`.

### Cross-project dependencies (SHIP-78, built as ADR 0013 decided)

No format choice is open: ADR 0013's [entries](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#cross-project-entries-in-blocked_by), [writes and cycle checks](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#writing-and-checking-dependencies-across-projects), done rule, derived "blocks" and disclosures are built as written.

- `issue dep add ATL-46 WEB-7` resolves `WEB` across the registered projects and writes only ATL-46's file, under ATL's lock. `@shipfr/markdown` gains the mixed-list edit (strings and mappings) with golden tests in block and flow style.
- A cycle across projects is `dependency.cycle` with `details.path` (IDs with their project keys) and `details.unread`. `dependency.cross_project` stays only for a key that names no registered project.
- Each read loads a project an entry names at most once (its issues and workflow), and only those, so a project without cross-project entries reads exactly as today.
- **Shown in every client:** the CLI prints the target as `WEB-7 (Atlas web)` with its disclosure; MCP gives `project_key`, `project_uid` and `disclosure` for each blocker; the web's issue page lists "Waits on" and "Blocks" with the project key, a badge for each disclosure and a link into the other project; cards keep the blocked marker.

### Related and duplicate links (SHIP-150; calls 8, 9)

Two optional issue keys:

```yaml
related:
  - "019b3fa1-2ce8-7000-8000-000000000044"
  - project_uid: "019b3fa1-2ce8-7000-8000-000000000200"
    issue_uid: "019b3fa1-2ce8-7000-8000-000000000207"
duplicate_of: "019b3fa1-2ce8-7000-8000-000000000031"
```

| Key | Type | Means |
| --- | --- | --- |
| `related` | A list of link entries, block or flow style | Issues related to this one. Order means nothing and a repeat counts once. An entry naming the issue itself makes the file invalid, as for `blocked_by` |
| `duplicate_of` | One link entry, or null | The canonical issue this one duplicates |

- **Stored once,** on the issue where the link was made (call 8). The other side is derived on read, by the same scan as ADR 0013's "blocks": ATL-44 shows "Related: ATL-46", and the canonical issue shows "Duplicates: ATL-46".
- **Writes:** `issue relate A B`, `issue unrelate A B`, `issue duplicate A --of B` and `issue duplicate A --clear`, and the same fields on MCP's `issue_edit`. Each is one revision-checked, journaled, idempotent write to the issue that holds the entry, in that issue's project. `unrelate` finds the entry on either side; when both sides hold one (made by hand), it is two writes, one per issue and perhaps in two projects, each reported.
- **A target must be readable to add,** as in ADR 0013: `project.unavailable`, `project.archived` and `not_found.issue` refuse it and nothing is written. Removing always works, matching the entry as written.
- **A duplicate never loops:** an issue that duplicates itself, or a chain that comes back to itself, is refused with `dependency.cycle` and `details.reason: "duplicate"`. A loop made by hand is the warning `link.duplicate_cycle`.
- **Marking a duplicate moves it** (call 9): an open issue moves to the workflow's first `canceled`-category state in the same write, through the move's gates and claim rules. `--keep-status` (MCP `keep_status`) only links it. Clearing `duplicate_of` moves nothing.
- **Unresolved entries** are the warnings `link.related_unresolved` and `link.duplicate_unresolved`, with the entry's disclosure. Neither key affects readiness: related is information, and a duplicate leaves ready work through its status.

### Planning records: the shared rules

Epics, cycles and releases (and views, below) follow ADR 0017's milestone rules unless their section says otherwise:

- **One file per record** in its folder, created exclusively, named `<id>.md` or `<id>-<slug>.md` with the slug from the title (or version, or name) at creation, never renamed. YAML frontmatter, then a free Markdown body that ShipFR shows and never parses (a release's body is its notes).
- **IDs** are `<kind>-<n>`, `n` a positive integer without leading zeros, lowercase, unique in the project: a new record gets one more than the highest number in any record's `id` or file name of its kind (call 2). Commands take the ID or the UID.
- **Rules break as in ADR 0001:** a missing key, a wrong type or a bad value makes the record invalid. It is listed with its diagnostics and never written by ShipFR until fixed. Duplicate IDs and UIDs are `identity.duplicate_id` and `identity.duplicate_uid`; a file whose name doesn't start with its ID is `identity.file_name_mismatch`. Unknown keys are kept and noted (`metadata.unknown_key`). Third-party data goes under `extensions`.
- **`project_uid`** must equal the descriptor's `uid`. A record and the issues pointing to it are in the same project: initiatives across projects stay deferred (brief 8.1).
- **An issue points to one record of each kind** with one key holding the record's UID, or null. A UID that matches no record is a warning (`link.<kind>_unresolved`); the issue stays valid.
- **Progress is derived,** never stored: the issues pointing to the record, by state, and `done` as done-category issues out of the non-canceled ones.
- **Every write** is an exclusive create or a revision-checked edit under the project lock and the write journal, and takes an `idempotency_key`.
- **No folder is created** until the first record of its kind.
- **Read from the registered checkout,** as issues are ([ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)).

### Epics (SHIP-156; calls 1 to 3)

`.shipfr/epics/epic-3-sign-in.md`:

```markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-0000000000e3"
id: "epic-3"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Sign in"
status: open
created_at: "2026-12-08T10:00:00Z"
due: 2027-01-15
---

People sign in with an email code or Google.
```

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | UID of the epic |
| `id` | yes | `epic-<n>` |
| `project_uid` | yes | The descriptor's `uid` |
| `title` | yes | Non-empty string without line breaks |
| `status` | yes | `open`, `done` or `canceled`, set by a person: ShipFR never closes an epic because its issues are done |
| `created_at` | no | Timestamp, written at creation |
| `due` | no | Date |
| `extensions` | no | Mapping of namespaces |

- **An epic is a record, not an issue** (call 1): it stays off the board, out of ready work and out of claims, and an issue in an epic can still have its own parent and sub-issues.
- **An issue points to one epic** with **`epic_uid`**. An unresolved UID is `link.epic_unresolved`.
- **A new sub-issue copies its parent's `epic_uid`** when it is created, as a stored key (call 3). Membership is only what the key says: moving a parent to another epic doesn't move its children.
- **Surfaces:** CLI `epic list|show|create|edit`, `issue create|edit --epic <ref>|--no-epic` and `issue list --epic <ref>|none`; MCP `epic_list`, `epic_show`, `epic_create` and `epic_edit`, and `epic` on `issue_create` and `issue_edit`; the web's Epics page with progress, an epic page with its issues by status, an Epic property and filter and palette commands. The context pack names the issue's epic.
- Built by SHIP-337.5 ([as built](#2026-12-07-epics-as-built-ship-3375)).

### Cycles (SHIP-157; call 4)

`.shipfr/cycles/cycle-12.md`:

```markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-0000000000c1"
id: "cycle-12"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
starts: 2026-12-07
ends: 2026-12-20
created_at: "2026-12-06T09:00:00Z"
---
```

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version`, `uid`, `project_uid` | yes | As for every record |
| `id` | yes | `cycle-<n>` |
| `starts`, `ends` | yes | Dates, both inclusive; `ends` not before `starts`, else `validation.bad_value` and the file is invalid |
| `title` | no | Non-empty string without line breaks; shown as "Cycle 12" when absent |
| `created_at` | no | Timestamp |
| `extensions` | no | Mapping of namespaces |

- **The file** is `cycle-<n>.md`, or `cycle-<n>-<slug>.md` when it has a title.
- **No status key:** upcoming, current and past are derived from the local date.
- **No overlap:** a create or edit whose dates overlap another cycle is refused with `cycle.overlap` (`details.cycle`, the other one), and nothing is written. An overlap made by hand is a warning of the same code on both cycles. So `current` names at most one cycle.
- **An issue points to one cycle** with the reserved key **`cycle_uid`**. An unresolved UID is `link.cycle_unresolved`.
- **Optional with no switch** (call 4): a project has cycles once it has a cycle file. The web shows Cycles in a project's navigation only then; "Create cycle" stays in the palette and the project menu. A new cycle defaults to starting the day after the latest one ends, with the same length.
- **No automatic carry-over:** a past cycle keeps its unfinished issues, shown as unfinished. "Move unfinished to the next cycle" is a [bulk edit](#bulk-edits-ship-151-call-10) with a result per issue.
- **Surfaces:** CLI `cycle list|show|create|edit`, `issue create|edit --cycle <ref>|current|next|--no-cycle` and `issue list --cycle <ref>|current|none`; MCP `cycle_list`, `cycle_show`, `cycle_create` and `cycle_edit`; the web's Cycles page (current first, with progress and days left), a Cycle property and filter.

### Releases (SHIP-158; calls 5, 6)

A planned release, `.shipfr/releases/release-4-0-12-0.md`:

```markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-0000000000f4"
id: "release-4"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
version: "0.12.0"
status: planned
created_at: "2026-12-08T10:00:00Z"
due: 2026-12-20
---
```

The same file after `release ship`:

```markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-0000000000f4"
id: "release-4"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
version: "0.12.0"
status: released
created_at: "2026-12-08T10:00:00Z"
due: 2026-12-20
released_at: "2026-12-19T16:20:00Z"
source:
  repository: app
  commit: "9f2c4e1d0a7b3c5e8f6a1b2c3d4e5f6a7b8c9d0e"
shipped:
  - "019b3fa1-2ce8-7000-8000-000000000042"
  - "019b3fa1-2ce8-7000-8000-000000000046"
---

### Added

- Open a shared trip in the web app (ATL-46)

### Fixed

- Sign-in code email arrives once (ATL-42)
```

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version`, `uid`, `project_uid` | yes | As for every record |
| `id` | yes | `release-<n>` |
| `version` | yes | One line, unique in the project, compared as written. Commands take it beside the ID and UID |
| `status` | yes | `planned`, `released` or `rolled_back` |
| `title` | no | Non-empty string without line breaks |
| `created_at` | no | Timestamp |
| `due` | no | Date |
| `released_at` | no | Timestamp, written at ship |
| `source` | no | Mapping of `repository` (a key of the descriptor's `repositories`) and `commit` (a full commit hash), written at ship |
| `tag` | no | A Git tag name, recorded and never created |
| `url` | no | A URL, recorded |
| `shipped` | no | A list of issue UIDs, written at ship |
| `rolled_back_at` | no | Timestamp, written at roll back |
| `rollback_reason` | no | One line, written at roll back |
| `extensions` | no | Mapping of namespaces |

- **The file** is named from the ID and the version (`release-4-0-12-0.md`).
- **Two releases with one version,** made by hand, are each listed with the warning `release.duplicate_version`, and the version names neither: commands take the ID or UID. A create or edit with a version another release has is refused with `release.version_taken` and nothing is written.
- **The four release states of brief 9.5,** derived for each issue: unscheduled (no `release_uid`), planned (`release_uid` names a planned release), released (its UID is in a released release's `shipped`) and rolled back (in a rolled-back release's `shipped`).
- **Planned membership is the issue's key,** the reserved **`release_uid`**; an unresolved UID is `link.release_unresolved`. **What shipped is frozen in the release** (call 5).
- **`release ship <ref>`** writes `status: released`, `released_at`, `source` and `shipped`, and the notes when the body is empty ([below](#release-notes-and-the-changelog-ship-159-call-7)). It is one revision-checked, journaled write of the release file under the project lock. No issue file is written. A release that isn't `planned` is refused with `release.wrong_status` (`details.status`).
- **`source`** is captured from the bound repository's checkout through the store's Git reader (ADR 0028's capture: HEAD, read locally). `--commit <sha> [--repository <key>]` gives it instead. A project with no repository binding ships without `source`.
- **Open issues refuse the ship** (call 6): an issue pointing to the release that is in neither the `done` nor the `canceled` category is listed in `release.open_issues` (`details.issues`), and nothing is written. `--leave-out` first clears `release_uid` on each open issue, and `--move-open-to <ref>` moves them to another planned release, each as a [bulk edit](#bulk-edits-ship-151-call-10) with a result per issue. Canceled-category issues are left out of `shipped` and named in the answer.
- **`release rollback <ref> --reason <text>`** writes `status: rolled_back`, `rolled_back_at` and `rollback_reason`. A release that isn't `released` is `release.wrong_status`. Issues are untouched. Shipping again is a new release.
- **Reopening** a shipped issue edits no release (the [amendment to ADR 0026](#amendment-to-adr-0026-release-links)).
- **Evidence:** a release shows its shipped issues' evidence and Git links (ADRs 0026, 0028), derived. It has no evidence of its own.
- **Surfaces:** CLI `release list|show|create|edit|ship|rollback`, `issue create|edit --release <ref>|--no-release` and `issue list --release <ref>|none`; MCP `release_list`, `release_show`, `release_create` and `release_edit` (ship and roll back are its `status` moves, with the same rules and fields); the web's Releases page, a release page (notes, shipped issues, source, evidence), Ship with a confirmation that lists the open issues and what happens to them, Roll back with a reason, and a Release property and filter.

### Release notes and the changelog (SHIP-159; call 7)

- **Notes are the release file's body.** When it is empty at ship, ShipFR writes the shipped issues grouped by `type`: `feature` under `### Added`, `bug` under `### Fixed`, every other type and none under `### Changed`; in each group, `- <title> (<ID>)` in readable-number order; empty groups left out.
- **After that the body is people's text.** ShipFR never rewrites it. `release notes <ref>` prints it; `release notes <ref> --regenerate` replaces it on request after showing the diff, as one revision-checked write.
- **The changelog is derived, newest first:** `# Changelog`, then for each released or rolled-back release `## <version> (<date of released_at>)`, a rolled-back one marked "(rolled back)", and its body. Planned releases are left out.
- **Where it goes:** `release changelog` prints it; HTTP `releaseChangelog` and MCP `release_list` with `format: changelog` return it. `release changelog --output <file>` writes a new file, or replaces one whose first line is ShipFR's marker, `<!-- shipfr release changelog -->`. Any other existing file is refused with `changelog.not_generated` and left untouched, so a hand-written `CHANGELOG.md` is never overwritten.

### One issue query (SHIP-151; call 10)

`IssueQuery`, defined once in `@shipfr/contracts`, is the filter of HTTP's `listIssues`, MCP's `issue_list`, the CLI's `issue list` flags, the web's URL values and saved views:

| Field | Values |
| --- | --- |
| `status`, `label`, `priority`, `assignee`, `delegate`, `type` | Lists of values, any of which matches, ignoring case as today |
| `blocked`, `claimed` | Booleans |
| `parent`, `milestone`, `epic`, `release` | Lists of references (ID or UID; for a release, also its version) |
| `cycle` | Lists of references, or `current` |
| `sort`, `direction` | The web's sort keys and `asc` or `desc`; `manual` by default |

- **`none`** in a reference list matches issues without the key.
- **Additive:** the CLI gains `--priority`, `--claimed`, `--epic`, `--cycle`, `--release`, `--sort` and `--view`, HTTP and MCP the same fields, and the web's filter epic, cycle and release. Every existing field keeps its meaning.

### Bulk edits (SHIP-151; call 10)

A bulk edit applies one change to a list of issues:

```json
{ "items": [{ "ref": "ATL-42", "expected_revision": "sha256:..." }], "change": { "status": "done" }, "idempotency_key": "...", "dry_run": false }
```

- **The change** is any of `issue_edit`'s fields: status, priority, assignee, delegate, labels (set, add, remove), type, milestone, epic, cycle and release.
- **Each item is its own write** in its own project, under that project's lock, journaled and revision-checked: the same code as `issue edit` and `issue move`, so gates, claims and reopen rules apply per item. Items are grouped by project; each project's items apply in the given order, one project after another. There is no rollback (brief 14.7).
- **Revisions come from the scope.** A preview (`dry_run: true`, or the scope the CLI and the web show) returns each item's revision; the apply sends them back, so an issue changed in between fails alone with `conflict.stale_revision`. A dry run writes nothing.
- **The result** lists every item as `changed`, `unchanged`, `failed` (with its code, message and reasons) or `not_reached` (the bulk stopped first), with a count per project. An unavailable or archived project fails its items with its code (`project.unavailable`, `project.archived`), and the other projects still apply. The CLI exits non-zero when any item failed.
- **A resend** with the same `idempotency_key` gives each item the key `<key>:<issue UID>`, so each applies at most once and a lost answer is safe to send again.
- **At most 500 items a call;** more is refused with `bulk.too_many` and nothing is written.
- **Surfaces:**
  - CLI `issue bulk <ref...>` or `issue bulk --where` with the list flags, and `issue edit`'s change flags. On a terminal it prints the scope (the issues by project and what changes) and asks to confirm; without one it needs `--yes`, or `--dry-run` to only show the scope.
  - MCP `issue_bulk_edit`, and HTTP `bulkEditIssues`.
  - The web's list and board: `X` toggles the focused row, Shift-click selects a range, Mod+A selects every visible issue and Esc clears. A bar shows "N selected" with Status, Priority, Assignee, Labels, Milestone, Epic, Cycle and Release, and the palette's commands act on the selection. It applies at once, since the selection is the visible scope, then a notice lists each failure with its reason and "Retry failed".

### Saved views (SHIP-175; call 11)

`.shipfr/views/view-2-open-bugs-in-this-cycle.md`:

```markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-0000000000d2"
id: "view-2"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
name: "Open bugs in this cycle"
query:
  type: [bug]
  status: [todo, in_progress]
  cycle: [current]
sort: priority
direction: desc
layout: list
created_at: "2026-12-08T10:00:00Z"
---
```

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version`, `uid`, `project_uid` | yes | As for every record |
| `id` | yes | `view-<n>` |
| `name` | yes | Non-empty string without line breaks; the slug comes from it |
| `query` | no | A mapping of `IssueQuery` fields, values as written, `none` allowed |
| `sort`, `direction` | no | As in `IssueQuery` |
| `layout` | no | `list` or `board` |
| `created_at` | no | Timestamp |
| `extensions` | no | Mapping of namespaces |

- **A view is a query, never data:** it names no issue. A value no issue has filters to nothing and is shown as written. A `query` key ShipFR doesn't know is the warning `view.unknown_query_key`, and the view still runs without it.
- **Surfaces:** CLI `view list|show|save|edit|remove` and `issue list --view <ref>` (flags narrow it further); MCP `view_list` and `issue_list` with `view`; the web's "Save view" in the filter bar, saved views under the project in the sidebar and palette at `/projects/$ref/views/$view`, and "Save changes" or "Save as new view" for an edited one.
- **`view remove`** deletes the view's file under the lock and the journal: the only delete in this slice, since a view is a setting and Git keeps its history. The built-in Backlog and Blocked views stay as they are.

### View recovery (SHIP-178; call 12)

- **Kept per project and per view route, in this browser:** the last issues URL (filters, sort, open issue), the selected row and the list's scroll position. Going to the project from the sidebar, switcher or palette restores it. An explicit link (an issue URL, a saved view) wins over it. "Clear filters" and Esc reset it.
- **One cookie, `shipfr_recent_views`:** the last 20 project and route states, compact, at most 3 KB, oldest out first. It survives a service restart on a new port, which localStorage would not.
- **No service call and no file:** two browsers recover independently, as Linear does per device.
- Built by SHIP-337.12 ([as built](#2026-12-08-view-recovery-as-built-ship-33712)).

### Active agents across projects (SHIP-327; call 15)

- **A new read, `listLiveClaims`,** answers from one `runtime.sqlite` query: held claims with an unexpired lease, in registered projects, by project, each with its holder, agent and issue UID. It reads no issue file. The browser may call it; `claim list --all` prints it.
- **The status bar outside a project** shows "n agents active", the distinct holders, linking to `/agents`.
- The projects page still reads a row's issues only when it comes into view.
- Built by SHIP-337.3 ([as built](#2026-12-07-active-agents-across-projects-as-built-ship-3373)).

### MCP tools (call 14)

`epic_*`, `cycle_*` and `release_*`, each `list`, `show`, `create` and `edit` (twelve; ship and roll back are `release_edit` status moves), plus `issue_bulk_edit` and `view_list`: fourteen new tools, from 53 to 67 as counted on main when the plan was made. Each subtask counts the tools from main when it lands, and says in its PR if the tool list costs agents real context instead of adding tools silently.

### Diagnostics and errors

Codes this record names, final once their subtask adds them to `@shipfr/contracts`. The plan named most of them. Five are named here for cases the plan describes without a code: `link.release_unresolved`, `release.duplicate_version`, `release.version_taken`, `release.wrong_status`, and `view.unknown_query_key` for "a query key ShipFR doesn't know is a warning".

**Errors from operations:**

| Code | Category | When |
| --- | --- | --- |
| `dependency.cycle` | `conflict` | A `blocked_by` cycle, now across projects (`details.path` with project keys, `details.unread`); a duplicate loop, with `details.reason: "duplicate"` |
| `dependency.cross_project` | `invalid_argument` | Only a reference whose key names no registered project |
| `project.unavailable`, `project.archived`, `not_found.issue` | as today | A new dependency, related or duplicate link to an issue that can't be used; a bulk item in such a project |
| `cycle.overlap` | `conflict` | A cycle create or edit whose dates overlap another cycle |
| `release.open_issues` | `conflict` | A ship with issues in neither `done` nor `canceled`; `details.issues` |
| `release.wrong_status` | `conflict` | A ship of a release that isn't `planned`, or a roll back of one that isn't `released`; `details.status` |
| `release.version_taken` | `conflict` | A create or edit with another release's version |
| `changelog.not_generated` | `conflict` | `release changelog --output` on an existing file without ShipFR's marker |
| `bulk.too_many` | `invalid_argument` | A bulk edit of more than 500 items |
| `conflict.stale_revision` | `conflict` | As today, for one bulk item, which fails alone |

**Warnings on read:** `link.related_unresolved`, `link.duplicate_unresolved`, `link.duplicate_cycle`, `link.epic_unresolved`, `link.cycle_unresolved`, `link.release_unresolved`, `cycle.overlap` (made by hand), `release.duplicate_version` and `view.unknown_query_key`. A record's rule breaks use ADR 0001's codes (`validation.*`, `identity.*`, `metadata.unknown_key`).

**Disclosures** on each cross-project entry: `archived`, `unavailable`, `not_registered`, `unresolved`.

### IDs, files and keys at a glance

| What | Where | ID | Issue key |
| --- | --- | --- | --- |
| Epic | `.shipfr/epics/epic-<n>-<slug>.md` | `epic-<n>` | `epic_uid` (new) |
| Cycle | `.shipfr/cycles/cycle-<n>[-<slug>].md` | `cycle-<n>` | `cycle_uid` (reserved by ADR 0001) |
| Release | `.shipfr/releases/release-<n>-<version slug>.md` | `release-<n>`, or its `version` | `release_uid` (reserved by ADR 0001) |
| Saved view | `.shipfr/views/view-<n>-<slug>.md` | `view-<n>` | none |
| Related, duplicate | On the issue | | `related`, `duplicate_of` (new) |
| Recovered views | The browser's `shipfr_recent_views` cookie | | none |

The IDs don't clash with suffixes already in use (`-e1`, `-ev1`, `-r1`, `-c1`, `-g1`, `-q1`) or with `m-<n>` (call 2).

### Without planning records, offline

- **A project without epics, cycles, releases or views reads and writes as today.** No folder is created until its first record. New JSON fields are additive (null or absent when unset), so `--json` readers and the golden tests still pass. The web shows Epics as an empty page with a create action, and Cycles and Releases only once the project has one (the palette's New release… is there either way, SHIP-337.13).
- **Offline:** nothing uses the network. Git is only read, locally, through the store's reader.

### Versioning: `schema_version` stays 1

ADR 0001 lets a later version give meaning to a reserved key or folder without a new `schema_version` when a v1 reader that ignores it can't misread or damage the file.

- **`cycle_uid`, `release_uid` and the four folders** were reserved for this; a reader that ignores them keeps every byte.
- **`epic_uid`, `related` and `duplicate_of`** are new keys: an older reader keeps them byte for byte and notes them (`metadata.unknown_key`). It can't act on them, which only loses the link's meaning, not the link.
- **A cross-project `blocked_by` entry** is read as invalid by an older reader, which then never writes the file (ADR 0013). It can't misread it as "no dependency" or damage it.

### What the current release does with these files

Main at `cd878f0`, which reports 0.11.0-pre.8 (`node apps/shipfr/dist/bin.js`), was run on 2026-12-07 in a new temporary folder with its own `HOME`, `SHIPFR_HOME` and `TMPDIR`. Two projects were registered: Atlas (the CLI tests' fixture, ATL-9 to ATL-43) and Atlas web (UID `...0200`, with WEB-7). By hand: ATL-9 got `epic_uid`, ATL-31 `related` with a UID and a cross-project mapping, ATL-41 `duplicate_of`, ATL-43 `cycle_uid` and `release_uid`, and the four folders got the examples of this record (a released release, a view with flow-style lists). The folder was removed afterwards.

| What | What main did |
| --- | --- |
| `issue list --json`, `issue show` | ATL-9, ATL-31 and ATL-41 valid, each with one note, `metadata.unknown_key`: "`epic_uid` is not a ShipFR key; it is kept as written" (and the same for `related` and `duplicate_of`). ATL-43 valid with no diagnostic: `cycle_uid` and `release_uid` are reserved |
| `issue edit <id> --priority low` on each | Exit 0. The only change in each file was the priority line: every new key, the mapping entry included, kept byte for byte |
| `.shipfr/epics/`, `cycles/`, `releases/`, `views/` | Ignored: `issue list`, `project show` (no warning or diagnostic), `milestone list` ("No milestones yet") and `issue create` (ATL-44) as without them. The SHA-256 of every record file was the same after every command |
| `search Zanzibarword`, a word only in the epic's and the release's bodies | No match: the records aren't indexed |
| `export bundle` | Each new issue key carried as written under the issue's `fields` (the mapping as a JSON object). No record: the bundle has no epics, cycles, releases or views |
| `export archive` | The four folders and their files in the zip, as every file under `.shipfr/` is |
| The service running, an epic file edited | `issue list` through it as before, no warning; nothing about the folders in its log |
| ATL-44 with a cross-project `blocked_by` mapping | Invalid: `validation.wrong_type` at line 9, "`blocked_by` must be a list of issue UIDs in lowercase canonical form; found a list". `issue edit ATL-44 --priority low` refused with `validation.failed`; the file's SHA-256 the same before and after |
| `issue dep add ATL-43 WEB-7` | `dependency.cross_project`: "Dependencies on issues in other projects arrive in a later version" |

So the current release never damages a file this record adds. It loses the meaning of the new keys (no epic, no related or duplicate shown, nothing derived), ignores the records, and refuses to write an issue with a cross-project dependency, as v0.6 did in ADR 0013. As there, the remedy is to upgrade every copy; a service of another version already warns (`service.version_mismatch`).

## Amendment to ADR 0020: the browser plans (call 13)

The browser may create and edit epics, cycles and releases, ship and roll back releases, run bulk edits (`bulkEditIssues`), save, edit and remove views, add and remove cross-project dependencies and related and duplicate links, and read `listLiveClaims` and `releaseChangelog`. Each write is the local user's, with `via: web`: the service drops any author the page sent, and a service that can't name its user refuses the write. A token call can never claim `via: web`. Each method joins the browser's list with the subtask that builds it; until then it is token-only. [ADR 0020](0020-browser-writes.md) links here.

## Amendment to ADR 0026: release links

This closes [ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reopening)'s open row, "Release links: None exist yet":

- **A reopened issue stays shipped:** it stays in the `shipped` list of every release that holds it, and keeps its `release_uid`. No release file is edited.
- **The reopen's consequences gain a sentence** naming each such release: "It shipped in 0.12.0; the release keeps it". Its issue page shows "Shipped in 0.12.0, reopened".
- **Filing it into a later release** moves its `release_uid` and never edits the earlier release.

Built by SHIP-337.7.

## Calls

All accepted as recommended (A), for the reasons below.

| Call | Chosen (A) | Why | Not chosen |
| --- | --- | --- | --- |
| 1. Epics | Records in `.shipfr/epics/`, with `epic_uid` on the issue | An epic stays off the board, out of ready work and claims; an issue keeps its own parent; Linear's project and issue split; reuses the milestone code | B: an issue with `type: epic` and children by `parent_uid` |
| 2. Record IDs | `epic-<n>`, `cycle-<n>`, `release-<n>`, `view-<n>`, and a release's version | Readable, and no clash with `-e1`, `-ev1`, `-r1`, `-c1`, `-g1` or `m-<n>` | B: `e-<n>`, `c-<n>`, `r-<n>`, `v-<n>` |
| 3. A sub-issue's epic | Copied from its parent at creation and stored | One explicit rule; the file says the truth; progress is a plain count | B: derived through the parent chain |
| 4. Cycles | Off until the first cycle, no switch; dated, state derived, no overlap, no carry-over | Answers brief 27.3 without a setting; nothing changes files behind a person's back | B: a descriptor key that schedules cycles and carries work over |
| 5. What a release records | `release_uid` while planned; `shipped`, `released_at` and `source` frozen at ship | Brief 9.5: never quietly erase what shipped; one write of one file | B: derived only from issues' `release_uid` |
| 6. Shipping with open issues | Refused, listing them, with `--leave-out` or `--move-open-to` per issue; canceled ones dropped and named | A release says exactly what shipped, and the person chooses | B: ship anyway and record them as shipped |
| 7. Notes and changelog | Notes written into the body at ship, people's text after; the changelog derived, `--output` only to a new or marked file | Notes stay editable Markdown beside the record; no hand-written CHANGELOG.md is overwritten | B: generate into the repository's CHANGELOG.md between markers on each ship |
| 8. Related and duplicate | `related` and `duplicate_of`, stored once with ADR 0013's entries, the other side derived | Brief 8.5's one authoritative direction; the same entry and scan as `blocked_by` | B: stored on both issues |
| 9. Marking a duplicate | Moves an open duplicate to the first canceled-category state, `--keep-status` to opt out | A duplicate leaves ready work and the board at once, as in Linear | B: the link only |
| 10. Bulk semantics | Per-issue writes, revisions from the scope, no rollback, per-item and per-project results, per-item keys, at most 500, confirmation or `--yes` | Brief 7.5 and 14.7; reuses `issue edit` and `issue move` unchanged | B: all or nothing in one project through a journal over many files |
| 11. Saved views | `.shipfr/views/` files, shared through Git | Brief 7.5: a view is a query definition; agents and every machine see the same views; export includes them | B: machine-local, personal; C: both |
| 12. View recovery | One bounded cookie (20 states, 3 KB) | The web's preference store; survives the new port at each start; no new format or service call | B: a file in the ShipFR home through HTTP; C: localStorage |
| 13. Browser writes | Every write this slice adds, as the local user | AC-1 to AC-4 say every client; these are a person's actions | B: shipping and rolling back stay in the CLI |
| 14. MCP tools | `epic_*`, `cycle_*`, `release_*` (12), `issue_bulk_edit`, `view_list` | The milestone tools' shape, which agents already use correctly | B: generic `record_*` tools with a `kind` (59 tools) |
| 15. Workspace claims | `listLiveClaims`, browser-allowed | One SQLite query, no issue file; the agents view can use it | B: widen `listAgents` with live holders |

## Consequences

- A project that uses none of this sees nothing new: no folder, no key, the same `--json`.
- Epics, cycles and releases cost about one milestone each to build, and they share its rules, so a person who knows milestones knows them.
- What shipped stays true after reopens and refiling, at the price of two places to look: the issue's `release_uid` for plans and the release's `shipped` for history. The derived release state joins them.
- A link is one write to one file, and the other side costs a scan. The scan reads only projects an entry names, once per read.
- A bulk edit can partly apply. Its result says exactly what did, and a resend with the same key finishes it without applying anything twice.
- Views travel with the project through Git and `export archive`. `export bundle` carries none of the records, only the issues' keys; a later task may add them.
- MCP grows to about 67 tools, watched by each subtask.
- Older builds keep every new key and ignore every new folder, as measured. They show no epics, links or releases, and refuse to write an issue that waits on another project.

## Alternatives considered

- **Epics as issues** (call 1 B): agents would see epics as ready work, an issue couldn't have a parent outside its epic, and "type is free" (ADR 0017) would gain a meaning.
- **Short record IDs** (call 2 B): `e-1`, `c-1` and `r-1` are easy to confuse with execution, comment and review IDs.
- **A derived epic for sub-issues** (call 3 B): every read walks parents, and moving a parent silently moves its children's progress.
- **Scheduled cycles with carry-over** (call 4 B): a new descriptor key and automatic writes.
- **Release contents derived from issues alone** (call 5 B): reopening or refiling an issue would rewrite what an old release shipped.
- **Shipping open issues** (call 6 B): the record would say something untrue.
- **Writing the repository's CHANGELOG.md** (call 7 B): ShipFR would write a code repository file on each ship.
- **Links stored on both issues** (call 8 B): two files, perhaps in two projects, per link, which can't be atomic and can disagree.
- **A duplicate link that moves nothing** (call 9 B): the duplicate would stay on the board and in ready work until someone moves it.
- **All-or-nothing bulk edits** (call 10 B): a new journal form, still partial across projects.
- **Personal views** (call 11 B, C): agents on another machine couldn't use them; both kinds is twice the work, and can come later on top of A.
- **View recovery in the ShipFR home or localStorage** (call 12 B, C): a new machine-local format, or lost at every restart.
- **Web without ship and roll back** (call 13 B): the web couldn't finish the release loop.
- **Generic record tools** (call 14 B): arguments that change meaning with `kind`, beside separate milestone tools.
- **Live holders in `listAgents`** (call 15 B): mixes profiles, which are files, with claims, which are runtime state.

## 2026-12-07: Active agents across projects, as built (SHIP-337.3)

- **One read.** The runtime store reads, in one read transaction on its read-only handle (which never creates or migrates `runtime.sqlite`), a query each for every project: the claim epochs, the held claims and the clock's high-water mark. It keeps the registered projects' claims only. Core applies [ADR 0009](0009-claims-are-leases-in-the-runtime-store.md)'s lease rule per project, so a claim whose lease ended, or that a reset or a recovered write ended, is left out, as `issue list` leaves it out.
- **`listLiveClaims({ scope? })`** answers `LiveClaimList`: the projects with live claims, each with its `ProjectRef` and claims (`issue_uid` and the `ClaimView`, by holder, then lease end), the distinct `holders` and the `total`. With a scope it reads that project only. Across the projects it reads the registry and the descriptors only: no issue file, and no issues folder is listed (the project's `issue_count` is left out), so the web's reads after each claim event touch no project's issues; a test makes every issue read and folder listing throw and still gets the list.
- **A store that can't be read** gives an empty list with the warning `claims.unavailable`, not a refusal, so the status bar never breaks on it.
- **`shipfr claim list`** prints the project's live claims, and `--all` every registered project's (`claim.list` in the envelope). `--all` with `--project` is a usage error.
- **The status bar** outside a project shows "n agents active" from `["live-claims"]`, counting holders whose lease is still running by the browser's clock, and reads it again on a claim, execution or project event. With `claims.unavailable`, or a failed read, it says "Agents" (the reason on hover), never "No agents active". Inside a project it still counts from the project's issue list.
- **No MCP tool**: call 14 adds none for it; an agent sees who holds what with `issue_list`.

## 2026-12-07: Cross-project dependencies as built (SHIP-337.2)

The first part of this record is built: cross-project `blocked_by`, as [ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#2026-12-07-cross-project-dependencies-as-built-ship-3372) says, with `@shipfr/markdown`'s mixed-list edit (strings and mappings, block and flow style) and `shipfr issue deps`. Each other part is built by its own subtask, as its dated section says. Adding or removing a cross-project dependency from the browser waits for the subtask that adds the issue page's dependency editing.

## 2026-12-07: Related and duplicate links as built (SHIP-337.4)

[Related and duplicate links](#related-and-duplicate-links-ship-150-calls-8-9) are built as decided, on [ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md)'s entries, its linked-projects reader and its "blocks" scan, which now finds `blocked_by`, `related` and `duplicate_of` entries naming the issue in one pass. The format is the one above. Settled while building:

- **Written forms.** A new `related` list is written as `blocked_by`'s is: a flow list of UIDs, or a block list once it holds a mapping. A key that is there but empty (`related:` or `related: []`) keeps its form, so a mapping added to it starts a flow list (`[{ project_uid: ..., issue_uid: ... }]`); this holds for `blocked_by` too. `duplicate_of` is a double-quoted UID, or a flow mapping `{ project_uid: ..., issue_uid: ... }`. Changing it between the two forms rewrites its value only: `@shipfr/markdown`'s `replaceScalar` lets a mapping replace a UID on its line, and `replaceCollection` lets a UID replace a block mapping, a comment after the value kept. Clearing writes `duplicate_of: null`, and an emptied `related` is `related: null`, as `blocked_by` is.
- **Reads.** `issue show` gives `related` (its own entries in file order, then the issues whose `related` names it, in this project by readable number and then in other projects, each once), `duplicate_of` and `duplicates`, each a `Blocker` with ADR 0013's project fields and disclosure, and each absent when empty. `IssueDetail` adds `related` and `duplicate_of` as written, with a mapping that names the issue's own project read as its UID. The search index's rows carry neither key, so `issue show` reads whole the files of its own project whose bytes hold the issue's UID and the word `related` or `duplicate_of`, found by passes over the project's bytes as other projects' are for "blocks" (one pass when no other file names the issue); a file that names it only as a prerequisite or parent is still left to its row.
- **Writes** go through `editIssue` (`add_related`, `remove_related`, `duplicate_of`, `keep_status`), so the CLI commands, MCP's `issue_edit` and the web share one path. The answer adds `related` (`changed`, `already` and the list as written) and `duplicate`. A target already related from the other side is `already`, and nothing is written. Relating an issue to itself is `invalid_input`. A removed UID that isn't in the issue's own entries is matched against an issue of its project, then against the issues of other projects whose `related` names it (the scan `issue show` uses), and only then taken as an issue of its project, so unrelating by the other issue's UID works when only that issue holds the link.
- **Unrelating the other side.** When the other issue holds the entry, it gets its own `editIssue` write after the first one's project lock is released, keyed from the first write's key (`<key>:side-<n>`, cut to fit 128 characters), and is reported in `other_sides`. If that write fails, or throws, the first one still stands and the answer warns `link.other_side_unwritten` (`details.ref`, `details.error`); unrelating again finishes it. A resend of the first write's key replays its receipt and does not redo the other side.
- **The duplicate's move** is decided under the lock before the claim fence, so `status` joins the fenced fields and only the holder of a live claim may close a claimed issue as a duplicate. A status the edit also asks for wins. A workflow with no `canceled`-category state refuses the mark with `invalid_input` (`details.reason: "no_canceled_state"`); `keep_status` marks it anyway. A move the workflow refuses (`workflow.transition_refused`) adds `--keep-status` (`keep_status: true`) to its hint when only the mark asked for it.
- **The loop check** follows `duplicate_of` from the target through every readable project. A project it can't read ends the search there, and a successful mark warns `dependency.unread_projects` (`details.unread`), as a cross-project `dep add` now does.
- **Warnings on show:** `link.related_unresolved` and `link.duplicate_unresolved` carry `details.entry` (as written) and `details.disclosure` (`unavailable`, `not_registered` or `unresolved`); an archived project's issue is shown with its badge and no warning; one issue written twice (its UID and a mapping of its own project) warns once. `link.duplicate_cycle` follows the chain hop by hop, reading each hop's issue in its own project (in another project only the files that name it, as `loadNamed` does), until it ends, comes back, or reaches an issue that can't be read, so every issue on a loop warns.
- **The web** adds and removes related issues and marks or clears a duplicate (with Keep status) from the issue page's properties, and from the palette (Relate to issue, Remove related issue, Mark as duplicate of, Mark as duplicate of, keep status, Not a duplicate). Another project's issue is typed by its ID (WEB-7).

## 2026-12-07: Epics, as built (SHIP-337.5)

- **`due` is written quoted** (`due: "2027-01-15"`), as a milestone's is; the example above leaves it unquoted. Both read the same.
- **No epic, no key.** An issue in no epic has no `epic_uid` in its `--json` (the list's rows, `issue show`, the context pack) and `issue show` has no `epic`, so a project without epics answers as before. A golden test (`apps/shipfr/test/no-epics-golden.test.ts`) recorded, before epics, the CLI's `--json` of `project show`, `issue list`, `issue show`, `issue ready`, `context`, `milestone list`, a sub-issue's create and show, an edit and the export bundle, and compares each answer parsed and printed again: the keys, their order and their values must match, the whitespace need not. MCP and HTTP answers, built from the same core results, aren't recorded. A filter by epic adds `epic_filter` to `issue list` (`{ uid, id }`, or `"none"` for `--epic none`).
- **The parent's epic is a default.** A new sub-issue copies its parent's `epic_uid` only when the create names no epic: `--epic <ref>` puts it in another, and `--no-epic` (`epic: null` over MCP and HTTP) in none. `epic_uid` is written after `parent_uid`.
- **One module for the shared rules.** Core's `planning-records.ts` holds the identity checks, the next ID, the ref and the links of a record kind; epics use it, and cycles and releases are meant to. Milestones keep their own code, unchanged.
- **Live.** The watcher follows `.shipfr/epics/` (from its first file) and reconcile counts it; a change there is `project.edited` with `fields: ["epics"]`, as milestones are.
- **Codes added:** `not_found.epic` (an epic ref that names none), `link.epic_unresolved` (a warning on the issue, which stays valid) and `epics.unreadable` (a warning on `issue list`, `issue show` and the context pack when the folder can't be read: they answer with the links unresolved; only `issue list --epic <ref>` fails). An edit of an invalid epic file is `validation.failed` and writes nothing, and so is putting an issue in one. A new sub-issue that copies an `epic_uid` naming no epic gets `link.epic_unresolved` on its create.
- **The browser:** `listEpics`, `showEpic`, `createEpic` and `editEpic` join its list. Its writes are the local user's: the service drops the page's actor, and without a user name it refuses them, naming `shipfr epic create` or `shipfr epic edit`. The web has an Epics view (G then E) with progress, an epic page (by UID, since two epics may share an ID) whose title, status, due date and body edit under the revision read, New epic, an Epic property and filter on issues (shown once the project has an epic), and the palette's New epic and Set epic.
- **MCP:** from 53 tools to 57. The whole list is about 126 KB of JSON (some 32,000 tokens at four bytes a token); the four epic tools are 5.5 KB of it (about 1,400 tokens, 4 %). The list as a whole costs agents real context, so later subtasks should weigh a tool against it.

## 2026-12-07: Cycles, as built (SHIP-337.6)

- **`starts` and `ends` are written quoted** (`starts: "2026-12-07"`), as an epic's `due` is; the example above leaves them unquoted. Both read the same. A new cycle's file is `cycle-<n>.md`, or `cycle-<n>-<slug>.md` from the title it was created with.
- **Today is the service's local date.** `phase`, `days_left` and `starts_in` come from it, and `cycle list` and `cycle show` answer it as `today`, so a client never derives a phase from its own clock.
- **No cycle, no key.** An issue in no cycle has no `cycle_uid` in its `--json` and `issue show` has no `cycle`; the no-epics golden test still passes unchanged, so a project without cycles answers as before. A filter by cycle adds `cycle_filter` to `issue list`.
- **`current` and `next` everywhere a cycle is named:** `issue create|edit --cycle`, `issue list --cycle` (`next` added to the decision's list), `cycle show` and `cycle move-unfinished`. `next` is the first cycle starting after today. When two hand-made cycles both hold today, `current` is refused with `cycle.overlap`.
- **A sub-issue doesn't take its parent's cycle,** unlike an epic: a cycle is planned issue by issue, so a new child is in the cycle its create names, or none.
- **Move unfinished (call A on SHIP-337.6's plan):** a cycle operation on the CLI (`cycle move-unfinished <ref> [--to <ref>] [--dry-run]`), HTTP (`moveUnfinished`) and the web, with no MCP tool: an agent edits each issue's `cycle`. Bulk edits (SHIP-151) aren't built yet, so each issue in neither a `done` nor a `canceled` category is its own `issue edit` of `cycle_uid`, revision-checked and keyed `<key>:<issue UID>`; the answer lists each as `changed`, `unchanged` or `failed`, with counts, and nothing is rolled back. `--to` defaults to the first cycle starting after the moved cycle ends; an invalid one is refused once, before any issue, and a past one is allowed with the warning `cycle.past`. As the bulk rule says, the CLI exits 1 when any issue failed, with the whole result printed and in `--json` (review r1). With a key, the whole move is keyed too (`cycle.move-unfinished`, key only): a resend after a lost answer returns the first result, every moved issue included; a resend after a run that stopped part way goes on under the per-issue keys. A key longer than 90 characters gives the per-issue keys its SHA-256 digest, so two keys never collide.
- **One module for the shared rules.** Cycles use `planning-records.ts` as epics do; the module now takes a kind's own keys (`RecordKind.rules`), any issue key of the planning kinds (`RecordKind.issueKey`) and gives a file's checked values (`RecordFile.values`), additions epics don't use.
- **Live.** The watcher follows `.shipfr/cycles/` (from its first file) and reconcile counts it; a change there is `project.edited` with `fields: ["cycles"]`. Moved issues each send their own `issue.edited`.
- **Codes added:** `not_found.cycle` (a ref that names none, or no current or next cycle, with `details.today`), `cycle.overlap` (an error on create and edit with `details.cycle`, and a warning on each hand-made overlapping file), `link.cycle_unresolved` and `cycles.unreadable` (as their epic counterparts), and `cycle.past` (a warning: moved into a cycle that has ended). `issue list --cycle` reads a cycle with problems, its diagnostics as warnings naming the file, where `--epic` gives none; only writes refuse it.
- **The browser:** `listCycles`, `showCycle`, `createCycle`, `editCycle` and `moveUnfinished` join its list, as the local user's writes. The web shows Cycles in the sidebar, G then C and the palette's Go to Cycles only once the project has a cycle; New cycle is in the palette (it opens the Cycles view with the dialog) and on the Cycles view, which a project without cycles reaches only that way. There is no project menu to put it in: the projects page's row menu holds archiving only. The Cycles view groups current, upcoming and past with progress and days left; a cycle's page edits its name, dates and body under the revision read and offers Move unfinished with a notice per issue; issues have a Cycle property and filter (`cycle=` in the URL) and the palette's Set cycle.
- **MCP:** four more tools: 69 with the control and release tools that reached main first (65 there). The whole list is about 153 KB of JSON (some 38,300 tokens at four bytes a token); the four cycle tools are 5.6 KB of it (about 1,400 tokens, 3.7 %).

## 2026-12-07: Releases, as built (SHIP-337.7)

[Releases](#releases-ship-158-calls-5-6) and the [amendment to ADR 0026](#amendment-to-adr-0026-release-links) are built on `planning-records.ts`, which gains three additive parts shared with cycles: `RecordKind.issueKey` as a union of the kinds' keys, an optional `RecordKind.rules` for a kind's own keys, and `RecordFile.values` for each file's checked values. Calls beyond this record (the coordinator's go, 2026-12-07, 1-A to 4-A):

- **Only a planned release takes issues.** Filing an issue in a release that shipped or rolled back is `release.wrong_status`; refiling a shipped issue in a later release moves its `release_uid` only, and the earlier file keeps its bytes.
- **Leave out and move open** are per-issue `editIssue` writes made before the ship takes the project lock, each keyed `<key>:<issue UID>`; a ship key longer than 90 characters is replaced there by `h-` and the SHA-256 of the whole key, so two keys alike at the start never share an issue's key. They run only after a check under the lock, with a session that writes nothing, has run the locked ship's own checks but the open-issue one (the project, the file's state, an interrupted write, the revision, the status and the source), so a refused ship changes no issue. Each is reported in `data.ship.open` with its result, those a first attempt under the same key made included (their per-issue keys give them back); any failure refuses the ship and the release isn't written, and a ship that fails after the issue edits landed lists them in `details.open`. A retry of a ship that already happened replays from its key without the per-issue writes.
- **The source.** `--commit` (a full hash) with the only binding, or with `--repository` when there are several (`invalid_input` naming the keys otherwise); without `--commit`, the bound checkout's HEAD. A HEAD that can't be read refuses the ship (`io.failure`, hint `--commit`). A project with no binding ships without `source` and refuses `--commit`. `data.ship.source_from` says which.
- **Block style.** `@shipfr/markdown`'s insert gains an additive `block` option, so an inserted `shipped` list and `source` mapping are written one entry per line, as the example above. A ship with no done issue writes no `shipped` key (an empty list is never inserted); a `shipped` list or `source` written by hand on the planned release is replaced, or set to `null` when the ship has none.
- **The version.** `release create <version>` takes it as an argument, since `--version` is the CLI's own; `release edit --new-version` changes it while the release is planned; a released or rolled-back release's version is frozen (`release.wrong_status`, the coordinator's call in review, 2026-12-07), so a changelog heading can't drift. A version that reads as an ID or a UID is refused (`invalid_input`), so a ref is never ambiguous; two versions alike made by hand are each `release.duplicate_version` and the version names neither.
- **Commands.** Ship and roll back are `editRelease` status moves; the CLI's `release ship` and `release rollback` answer the envelope commands `release.ship` and `release.rollback`. Anything but planned to released and released to rolled back (with a reason) is `release.wrong_status`. Clearing an issue's release writes `release_uid: null`, as epics do.
- **Codes added:** `not_found.release`, `release.open_issues`, `release.wrong_status`, `release.version_taken`, and the warnings `link.release_unresolved`, `release.duplicate_version` and `releases.unreadable`. `release_uid` leaves file format v1's reserved keys and becomes a checked UID.
- **Live.** The watcher follows `.shipfr/releases/` (from its first file) and reconcile counts it; a change is `project.edited` with `fields: ["releases"]`. The journal's operations gain `release.create` and `release.edit`, with no runtime migration.
- **The browser:** `listReleases`, `showRelease`, `createRelease` and `editRelease` join its list, its writes the local user's as for epics. The web pages are a following subtask; this change stops at HTTP.
- **MCP:** from 61 tools (with the four control tools) to 65. The whole list is about 147 KB of JSON (some 36,700 tokens at four bytes a token); the four release tools are 6.4 KB of it (about 1,600 tokens, 4.4 %), `release_edit` carrying ship and roll back so no separate tools are needed.
- **A project without releases** answers as before: the epics golden test, recorded from the previous main, still passes unchanged.

## 2026-12-08: Release notes and the changelog, as built (SHIP-337.8)

[Release notes and the changelog](#release-notes-and-the-changelog-ship-159-call-7) are built on the releases code. Calls beyond this record (the coordinator's go, 2026-12-08, 1-A to 4-A):

- **The notes at ship** are part of the ship's one write, when the body is empty or blank lines only, whether it was empty before the ship or the ship's own `body` left it so; a body people wrote is kept. The text starts with a blank line after `---`, as the example above; a title is put on one line, and an issue without one is named by its ID. A ship with no done issue writes no notes.
- **Reading them** is `releaseNotes` (CLI `release notes <ref>`): `notes`, the body as written, and for a released or rolled-back release `generated`, the notes regenerated from the frozen `shipped` list in its order with each issue as it is now (one no longer in the project is named by its UID under Changed), and `diff`, the line diff from one to the other. A planned release, or one that shipped no issue, has `generated: null`.
- **Regenerating** (call 1-A) is `editRelease` with `regenerate_notes: true`, one revision-checked, journaled write; notes that already match are `unchanged`. A planned release is `release.wrong_status` (`details.allowed`), and `regenerate_notes` with `body` or `status` is `invalid_input`. The CLI's `release notes <ref> --regenerate` shows the diff and asks `[y/N]` on a terminal; off a terminal or with `--json` it needs `--yes` (a usage error, exit 2, without it), `--dry-run` shows the diff and writes nothing, and the write checks the revision the diff was made from. That revision is a precondition, not part of what is asked: a keyed regenerate leaves `expected_revision` out of its idempotency key, so a resend after a lost answer, which reads the release again at the revision the first write left, replays the first result instead of answering `conflict.idempotency_reused`. A release that shipped no issue has nothing to regenerate: `regenerate_notes` is `invalid_input` (`details.field`) and its body is kept. The diff is core's line diff, now `line-diff.ts`, shared with plan reviews, which past a million cells shows every line removed, then added.
- **The marker** (call 2-A) starts every changelog text, on every surface: `<!-- shipfr release changelog -->` (`CHANGELOG_MARKER` and `isGeneratedChangelog` in `@shipfr/contracts`). A file whose first line is the marker, past a byte order mark and trailing spaces, is one ShipFR wrote.
- **The changelog's order and dates.** The date is `released_at`'s UTC date. A tie in `released_at` puts the higher release number first; a hand-written release without a readable `released_at` comes last as `(no date)`. Each body is shown with its surrounding blank lines trimmed. A project with nothing shipped gives the marker and `# Changelog`.
- **The API** (call 3-A): `releaseNotes({ scope, ref })` answers `ReleaseNotes` (`project`, `release`, `notes`, `generated`, `diff`) and `releaseChangelog({ scope })` answers `ReleaseChangelog` (`project`, `markdown`, and `releases`: `uid`, `id`, `version`, `status`, `released_at` in the changelog's order); both read only. The CLI's envelope commands are `release.notes` and `release.changelog`.
- **`--output`** reads the file there first: none, or one with the marker, is written whole through a temporary file and a rename; any other is `changelog.not_generated` (409, exit 4, `details.path` and `details.marker`) and left as it is. A file changed between the check and the write isn't caught: the check is the CLI's, not a lock. `--json` adds `output`, the absolute path.
- **MCP:** no new tool. `release_list` takes `format: "changelog"` (not paged: `limit` or `cursor` with it is `invalid_input`) and `release_edit` takes `regenerate_notes`. Still 69 tools, as on main with cycles and the releases pages; the list grows by 894 bytes of JSON, from 153,285 to 154,179 (about 220 tokens).
- **The web** (call 4-A): a Changelog view at `/projects/<ref>/changelog`, after Epics, Cycles and Releases in the sidebar, G then L and the palette's Go to Changelog, rendering the Markdown without its marker line, with Copy Markdown (marker included) and an empty state naming `shipfr release ship`. It reads `releaseChangelog`, live on any change in the project. `releaseNotes` and `releaseChangelog` join the browser's list as reads; ship and roll back in the web are the releases pages' (SHIP-337.13), and regenerating stays in the CLI and MCP.
- **Codes added:** `changelog.not_generated`.

## 2026-12-08: The issue query and bulk edits, as built (SHIP-337.9)

[One issue query](#one-issue-query-ship-151-call-10) and [bulk edits](#bulk-edits-ship-151-call-10) are built in core, HTTP, the client, MCP and the CLI; the web's selection is SHIP-337.10. Calls beyond this record (the coordinator's word on the plan, 2026-12-08: 1-A, 2-A, 3-A, 5-A and 6, and 4-A as changed):

- **An item can name its project** (call 1). An item is `{ ref, project?, expected_revision? }`. Without `project`, a readable ID whose key names exactly one registered project goes there; one whose key no readable project has fails with `not_found.project` (its `details.unavailable` naming any unavailable project, whose key can't be read); anything else goes to the scope's project. Each project is resolved once a call and its items are grouped by project in the order first seen. A dry run answers each item's project and current revision, and the CLI applies with both, so an item of a project that became unavailable after the preview fails with `project.unavailable`; one that can't be resolved at all has `project: null`.
- **An apply needs each item's revision** (call 2). Every item of a bulk that isn't a dry run carries `expected_revision`; one missing is `invalid_input` (`details.field` `items.expected_revision`, `reason` `revision_required`), and so is one that isn't a revision (`reason` `bad_revision`); nothing is written. An issue named twice fails its second item (`invalid_input`, `reason` `duplicate_item`).
- **Result and keys** (call 3). `IssueBulkEdit { dry_run, change, items, projects, counts }`: each item has `ref`, `project`, `issue`, `result` (`changed`, `unchanged`, `failed`, `not_reached`), `revision` (after the edit, or the current one in a dry run) and `error` (`code`, `message`, `details`); `projects` counts each result per project and `counts` in all. There are only per-item receipts, keyed `<key>:<issue UID>` (a key longer than 90 characters gives its SHA-256 digest, as `cycle move-unfinished` does), since a call can span projects. Each item carries its own `warnings` (`idempotency.replayed` on a replayed item, a settled write's, and the rest). Only an unexpected error stops the bulk: that item fails with `internal` and the rest are `not_reached`; a failure a port reports with its code, such as `store.locked`, fails its item alone (review r1).
- **Reference filters take lists** (call 4, changed). `parent`, `milestone`, `epic`, `cycle` and `release` take one reference or a list, `none` among them. A field's type never depends on how many values were given: each singular `*_filter` of `IssueList` keeps today's shape when one value is given (for `parent` and `milestone`, a value naming one), and a plural `*_filters` list (`{ uid, id }` or `"none"` each) is present whenever the filter is used; clients read the list. `priority_filter`, `claimed_filter` and `sort` (only when not `manual`) are added the same way. The cursor binds every new field.
- **Sort in the query** (call 5). `sort` (`manual`, `priority`, `created`, `updated`, `title`, `id`) and `direction` (`asc`, `desc`; by default descending for priority, created and updated, ascending otherwise) sort as the web does: by the field, missing values last, ties in the manual order, titles and IDs compared as numbers where they hold digits. `claimed` reads live claims by the service clock; an issue whose priority can't be read is kept by a priority filter, as by the web.
- **`bulk.too_many`** (call 6) is `invalid_argument` (exit 2), with `details.count` and `details.max`, and nothing is written.
- **The CLI.** `issue bulk <ref...>` or `issue bulk --where <field=values>`, repeated to combine: `--where` takes `issue list`'s filters as `field=values` (comma-separated, `none` for none; `blocked=yes|no`, `claimed=yes|no`), so they never collide with the change flags, which are `issue edit`'s. It always previews by a dry run first, then sends only the items the preview says would change, with the preview's project and revision: an issue a killed or lost run of the same bulk already changed is reported `unchanged` and never written twice. On a terminal it prints the preview and asks `Apply to N issues? [y/N]`; without one, or with `--json`, it needs `--yes` (or `--dry-run`), a usage error otherwise. Human output has a line per issue under its project, a count line per project and one in all; any failed item exits 1 with every line printed.
- **The browser.** `bulkEditIssues` joins its list as the local user's write: the service drops the actor and the holder the page sent, gives a status change `reopen: { via: "web" }` so each reopen's review says so, and refuses it when it can't name its user (naming `shipfr issue bulk`). `listIssues` gains the query's fields there as everywhere.
- **The web's filter is the reference.** `apps/web/test/fixtures/issue-query-parity.json` is one table of filters run through `issue list --json` and through the web's `filterIssues` and `sortIssues` on the same issues, its release filter (SHIP-337.13) included.
- **MCP:** `issue_bulk_edit` makes 70 tools, counted from main after release notes (SHIP-337.8, which added none: 69). `issue_list` gains `priority`, `claimed`, `sort`, `direction` and lists for its references.

## 2026-12-08: The web's selection and bulk edits, as built (SHIP-337.10)

[Bulk edits](#bulk-edits-ship-151-call-10) in the web's list and board, as decided, with no change to a contract or a format:

- **Picking:** `X` toggles the focused row and sets the anchor, Shift-click and Shift with ↑ ↓ (J K) pick from the anchor, Mod+A picks every issue in view (never while typing), and Esc closes an open issue first, then clears. A checkbox on each row and card picks by pointer, out of the Tab order. Issues that leave the view leave the selection.
- **The bar and the palette:** the bar's fields and `S`, `P`, `A` open the palette at the selection's choices; with nothing picked they act on the issue in focus as before. Milestone, Epic, Cycle and Release show once the project has one or a picked issue names one. Status offers every state, each issue's gates deciding for it.
- **Applying:** `bulkEditIssues` at once with each item's project and the revision the list holds, in calls of at most `BULK_MAX_ITEMS` (500), in order, each with a new idempotency key and one resend with it on a lost answer; a call refused as a whole stops the rest and covers them. A row ShipFR won't write is never sent and is listed with why. One runs at a time in a project, and while it does the selection's commands offer nothing. The notice says a refused call once, lists each item's failure with its reason, and offers Retry failed only when trying again can change the outcome (an item refused, or a call `isRetryable` refused); Retry failed reads the list again and sends the failed items with their current revisions under a new key, so an issue changed meanwhile is changed only when the person asks again, and when that read fails it sends nothing and keeps them.
- **`cycle=current`** in the web's URL keeps the cycle running today by the service's clock, as `issue list --cycle current` does. Like core's `cycleWhen`, it names no cycle when none holds today (`not_found.cycle`) or two overlap (`cycle.overlap`): the CLI fails, and the web keeps nothing and says why on the filter's chip and under the empty list. The parity table gains the three cases.

## 2026-12-08: Saved views, as built (SHIP-337.11)

[Saved views](#saved-views-ship-175-call-11) are built in core, the store, HTTP, the client, MCP, the CLI and the web, on [the one issue query](#one-issue-query-ship-151-call-10). Calls beyond this record (the coordinator's word on the plan, 2026-12-08: 1-A to 4-A):

- **The query is replaced whole** (call 1). `@shipfr/markdown` gains a whole-mapping replacement (`whole` on a field): a block mapping's entry lines become the new entries at their indent, each list on one line (`status: [todo, review]`); a flow mapping is replaced where it stands; null clears it; a missing one is inserted as block lines. Every byte outside `query` stays. A query holding a comment, an anchor, a tag, an alias or anything deeper than a list of values is refused (`edit.refused`) and nothing is written. A key ShipFR doesn't know is carried over with its value, after the known keys.
- **`issue list --view` with flags** (call 2). The view's query applies, then each flag as its own filter, so flags only narrow it; `--sort` replaces the view's order, and `--direction` alone turns the view's sort. A reference the project lacks filters to nothing, never an error. `IssueList.view` names the view that ran (`uid`, `id`, `name`, `query` as it ran, `revision`); the `*_filter(s)` fields name only the flags'. A view's unknown query keys come back as `view.unknown_query_key` warnings.
- **An invalid view never runs** (call 3). A view that breaks a rule (a known query key of the wrong type, a bad `sort`, `direction` or `layout`) is listed and shown with its problems and never written by ShipFR; `issue list --view` refuses it with `validation.failed` and its diagnostics, so a broken key never widens the list. A newer `schema_version` is `schema.unsupported`. Only an unknown query key runs without it.
- **The web reads `parent` and `delegate`** (call 4). Its filter gains both, as URL values (`parent=ATL-3,none`, `delegate=claude`) and removable chips, with no menu to add them yet; `IssueListItem` gains `parent_uid`, additive, so the web treats it as optional. A view saved anywhere lists the same issues in the web: `apps/web/test/fixtures/issue-query-parity.json` gains a `views` table run through `issue list --view` and the web's view page.
- **Writes.** `saveView` checks the values as `issue list` does, then creates `view-<n>-<slug>.md` exclusively under the project lock and the journal (`view.save`); `editView` (`view.edit`) is a revision-checked splice of name, query, sort, direction, layout and body; `removeView` (`view.remove`) unlinks only the view's file, checking its revision once more just before, and lands in the journal when the file is gone. Each takes an `idempotency_key`; a write killed at any step and resent with its key lands once with one receipt. Each publishes `project.edited` with `fields: ["views"]`, and the watcher reports a view file changed outside ShipFR the same way.
- **The CLI.** `view list`, `view show <ref>`, `view save --name <name>` with `issue list`'s filter flags, `--sort`, `--direction`, `--layout` and `--body-file`, `view edit <ref>` (each filter given replaces that filter, `--drop <field>` or `--drop all` takes filters away, `--no-direction`, `--no-layout`; the CLI reads the view and sends the whole query with the revision it read), and `view remove <ref>`. `issue list --view <ref>` names the view above the list.
- **The web.** "Save view" beside the filter and sort saves the page's filter, sort and layout as a new view and opens it at `/projects/$ref/views/$view` (its ID). The view's query is the filter's chips and its layout the list or board; a change to any of them goes into the URL (always with `sort` and `layout`, so even a cleared filter reads as changed) and offers Save changes, Save as new view and Reset. Its menu renames or removes it. Saved views are listed under the project in the sidebar and found by name in the palette; issues open over the view at `/projects/$ref/views/$view/issues/$issue`.
- **MCP:** `view_list` makes 71 tools, counted from main after the issue query (SHIP-337.9: 70). `issue_list` gains `view`.
- **After review (r1).** An unknown query key ShipFR can't write back refuses an edit as `edit.refused` naming it, before writing. An edit's and a remove's idempotency key leaves out `expected_revision`, as `editRelease`'s does, so the CLI's resend replays. The web resolves a view's references as core does (ID, UID, a release's version, a cycle's `current` and `next`) and keeps a value that names nothing, a priority too, filtering to nothing. Save changes and Remove go under the revision the page's change started from. A hand-written `query: {}` reads as no query and can be filled.
- **After review (r2), with SHIP-337.10 merged.** A rename from the page moves the revision its unsaved changes started from; a view's values are split at commas and trimmed as core reads them. `current` and `next` have one resolver in the web, `currentCycle` and `nextCycle` in `apps/web/src/issues.ts`, for the URL and saved views alike; a saved view's page runs its query leniently (`filterIssues`' `lenient`), so `current` or `next` naming no cycle keeps nothing for that value alone, as `issue list --view` does, where the URL's keeps nothing at all, as `issue list --cycle current` fails.

## 2026-12-08: View recovery, as built (SHIP-337.12)

[View recovery](#view-recovery-ship-178-call-12) is built in the web only (`apps/web/src/recent-views.ts`): no contract, file or service call changed.

- **What is kept,** per project and list (Issues, Backlog, Blocked, a saved view by the ref in its URL): the search values, the open issue, the selected row and the list's scroll, recorded as they change, so Clear and Esc are kept as they leave the list.
- **The cookie** is scoped as the other preferences are (host only, `Path=/`, `SameSite=Strict`, 400 days). Its value is `1|` and up to 20 states, newest first, each `project:list:open:selected:scroll:search` URL-encoded (but for `=` and `&`), the project as the last 16 letters and digits of its UID; at most 3072 bytes for `name=value`, older states dropped first. Twenty projects, each with four filter fields and a sort, an issue open, another row selected and a scroll, take 2,484 bytes (the unit test's states, measured 2026-12-08).
- **Going to a project** (sidebar row, switcher, palette, projects page) recovers its newest list with the open issue; **going to a list** (sidebar's Issues, Backlog and Blocked, G chords, the palette's Go to) recovers that list without reopening the issue. A page loaded at a project's plain address counts as going to the project, so `shipfr open` comes back to it after a restart on a new port; a test that wants the fresh list first clears the cookie.
- **A link wins:** an issue's URL, a filtered URL and a saved view's URL, including the sidebar's and the palette's saved views, which open as saved.
- **Closing an issue keeps the URL's filter.** Esc on an issue not opened from the list, and the pane following the selection, now keep the search values, which they dropped before.
- **After review (r1).** A saved view the project's list doesn't have, removed in this browser or anywhere else, is never recorded and is forgotten as the page learns it; an open issue the project's issues don't have is recorded as the list without it. Either way the next plain address shows a list, not the missing page. `forgetPlaces` keeps a scroll the page still holds back before it clears the cookie.

## 2026-12-09: Removing a view, and replacing a body, need the revision (ADR 0035)

`removeView` (`view remove`) deletes a whole file, so it now needs `expected_revision`, where it was checked only when given ([ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)). So do `editEpic`, `editCycle`, `editRelease` and `editView` with `body`, and `editRelease` with `regenerate_notes`, which replace a whole body. Without it the call is `invalid_input`, `details.reason: "revision_required"`, and the hint names `shipfr <noun> show <ref>`. The web already sends the revision it showed wherever it makes one of these; an edit of other fields keeps its optional revision.

## 2026-12-25: A bulk edit waits for a locked project once (SHIP-342)

Each item takes its project's lock by itself, so 10 items of a project whose lock another process held took 21 s, about 2 s each. Once an item fails `store.locked`, its project's later items now fail with that same error without trying the lock: the same bulk takes 2.8 s.

- **No contract change.** Those items are `failed` with the error the first one got (code, message and details), not `not_reached`, which says that the bulk stopped. The other projects still apply, and a resend with the key applies what failed, none twice.
- **A lock let go of while the bulk still runs** doesn't bring the project back: its later items have failed, and the resend applies them.
