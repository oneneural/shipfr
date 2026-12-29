# Output, errors and exit codes

What `shipfr` prints, for people and for scripts. Version 1 of the envelope (`ENVELOPE_VERSION` in `@shipfr/contracts`).

## Text and JSON

- **Text** (the default) goes to stdout; errors, hints and warnings go to stderr. Colour only on a TTY when `NO_COLOR` is unset. Paths under the home folder are shown as `~/...`.
- **Errors can't act on the terminal.** An error, hint, warning or problem often repeats text ShipFR didn't write, such as a path you gave or a file's title. Its control, bidi and invisible characters print as `\uXXXX`, wherever it is printed:
  `shipfr project check $'p/a\e[31mX'` says `p/a\u001b[31mX`. A line break in that text prints as `\u000a`, so it can't start a line of its own.
  The reports printed before an error (`project check`, `import`, `doctor`, `mcp doctor`) do the same. `--json` gives the text as it is, escaped as JSON escapes it.
- **At a terminal, what you see is what the text holds.** Everything a command prints there, its questions, hints and help too, shows a character that would act on the screen or that draws nothing as `\uXXXX` ([which ones](#characters-shown-as-escapes)). ShipFR's own colours are the only escape sequences it sends.
- **A file's values stay on their line,** in a pipe and a file too: every command prints a value's line breaks, control characters and direction overrides as `\uXXXX`.
- **`context`, `release notes`, `release changelog`, `export bundle`, `diagnostics --output -` and `--json`** give a pipe or a file the exact text. At a terminal they are escaped as everything else, and `--json` stays the same JSON: a parser reads the same values.
  A text of several lines (a body, a comment, a handoff, a plan) keeps them, indented; `--json` has it to copy or pipe. Letters of any language, and emoji, print as they are.
- **`--json`** prints exactly one envelope on stdout, pretty-printed, and nothing on stderr. No colour, no banners. Paths are absolute.
- **Statuses and priorities** read as labels in text (`In Progress`, `High`) in `issue list`, `issue show`, `issue create` and `issue edit`. `--json` and the files always carry the slug (`"status": "in_progress"`, `"priority": "high"`).
- **Lease ends** read in local time in text, with the ISO 8601 value beside it:
  `2026-12-02 16:30 GMT+5:30 (2026-12-02T11:00:00.000Z)`, in every `Until` line, `issue show`'s and `issue list`'s claims, `issue submit --keep-claim`'s `Claim` line and under a `conflict.claim_held` error (`Lease ends ...`).
  `TZ` picks the zone (an IANA name such as `Europe/Berlin`); unset or unknown, the system's.
  `--json`, error messages and the context pack keep the ISO value only.
- **Estimates** read in the singular for a value of exactly 1 in text (`1 point`, `1 hour`, `1 day`) and in the plural otherwise (`0.5 days`, `2 points`). `--json` and the files always carry the plural slug (`"unit": "days"`).
- **A reader that stops early,** such as `shipfr issue list | head -1`, gets what it read; the rest of the output is dropped without an error or stack trace, and the command finishes and exits with its own code (0 on success, so `set -o pipefail` scripts don't fail).
  A write (`issue create`, `issue edit`, `project add`, `project relocate`) is complete before anything is printed, so a closed pipe never stops or changes it.
  The same holds for stderr (`2>&1 | head -1`).

### Characters shown as escapes

At a terminal, `visibleText` (`@shipfr/contracts`) writes these as `\uXXXX`, one above U+FFFF as its two halves, as JSON does:

- control characters, line breaks and tabs aside;
- the Unicode line and paragraph separators, and the direction embeddings, overrides and isolates;
- every character Unicode calls ignorable, which draws nothing: zero width and soft hyphen, tags, fillers and variation selectors.

Some of them do their work in ordinary text, and stay as they are there, one at a time:

| Character | Stays |
| --- | --- |
| Zero width joiner and non-joiner | beside a letter of a script that joins (Arabic, Persian, Hindi and its relatives), and the joiner between two emoji |
| Direction marks (LRM, RLM, ALM) | on a line with right-to-left letters |
| Zero width space | after Thai, Lao, Khmer and Burmese |
| Variation selectors | after an emoji, in a keycap, and after a Han or Mongolian letter |
| Tags | in the flags of England, Scotland and Wales |

Letters of every language, accents and emoji are never escaped. `packages/cli/src/terminal.ts` puts it on the two streams a command writes to, so a new command has it too.

## The grammar and usage errors

Every command is `shipfr <noun> <verb> [ref] [flags]`, and names itself in its envelope's `command` as `<noun>.<verb>` ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#one-grammar-and-help-ship-99-call-1)).
The CLI's command table (`src/commands/table.ts`) gives each command its name, so a usage error is reported under the command it was for, even one its action finds (`--limit` that isn't a number).

- **A usage error** is `invalid_input`, exit 2, and its hint names the help of the command the arguments reach:

  ```text
  error: Unknown command 'lst' for issue. Did you mean list? (invalid_input)
  hint: Run `shipfr issue --help`.
  ```

  An unknown word at the top is `Unknown command 'bogus'.`, with the hint ``Run `shipfr --help`.``, under `command: "shipfr"`.
- **A noun without its verb** (`shipfr issue`, `shipfr issue dep`) stays a usage error, exit 2: its help goes to stdout.
  With `--json`, stdout holds only the failure envelope, under `command: "shipfr"`: ``"message": "`shipfr issue` needs a command, such as `shipfr issue list`."``, ``"hint": "Run `shipfr issue --help`."``.
- **Bare `shipfr`** prints where to start and exits 0: three commands to start with, then `No projects yet.` or `2 projects; you are in ATL.` (`this folder is in none of them` outside one).
  It reads only, as `project list` does. `--json` gives:

  ```json
  {
    "schema_version": 1,
    "ok": true,
    "command": "shipfr.start",
    "data": {
      "projects": [{ "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "location": "folder", "...": "..." }],
      "current": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas" }
    },
    "meta": { "warnings": [] }
  }
  ```

  `projects` is `project list`'s; `current` is the project the folder (or `--project`) resolves to, or null; a `--project` that names no project fails with its error, and a registry that can't be read fails as `project list` does (exit 6).
- **Help** lists the commands by group (`shipfr --help`); each noun's help ends with its examples and one line for a script (`shipfr issue --help`).
  `mcp start` and the aliases `doc edit` and `import backlog` are left out of help and run as before.

## Completion

`shipfr completion bash|zsh|fish|powershell` prints a shell script on stdout, made from the command table ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#completion-ship-99-call-2)); its first line names the ShipFR version it came from.
PowerShell's script registers one native completer for `shipfr`, `shipfr.cmd` and `shipfr.ps1` and runs in a scope of its own, so in PowerShell 7 it defines nothing else.
Windows PowerShell 5.1 calls no native completer for a bare `--` (PowerShell 6.0 added that), so there the script also defines `TabExpansion`, which 5.1 calls before its own completion.
It answers a bare `--` after shipfr through the same completer and passes every other line to the `TabExpansion` defined before it.
Another shell is a usage error (`invalid_input`, exit 2). `--json` gives the script in an envelope:

```json
{
  "schema_version": 1,
  "ok": true,
  "command": "completion",
  "data": { "shell": "bash", "version": "0.12.0", "script": "# shipfr completion for bash, from ShipFR 0.12.0. ..." },
  "meta": { "warnings": [] }
}
```

## The envelope

Success:

```json
{
  "schema_version": 1,
  "ok": true,
  "command": "project.show",
  "data": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok", "diagnostics": [] },
  "meta": { "warnings": [] }
}
```

Run from another Git worktree of the project's repository, `meta` also names it: `"meta": { "warnings": [], "worktree": "/Users/dana/dev/atlas-feat" }` ([below](#from-another-git-worktree)); run from an attached checkout, `meta.checkout` names that ([below](#in-a-copy-of-a-registered-project)).
A write made over MCP names who made it in `meta.attribution` ([over MCP](#over-mcp)); the CLI's own envelopes have none.

Failure:

```json
{
  "schema_version": 1,
  "ok": false,
  "command": "project.show",
  "error": {
    "code": "scope.ambiguous",
    "category": "ambiguous_project",
    "message": "2 registered projects use the key ATL: /a/atlas, /b/atlas.",
    "hint": "Pass the project's path or UID to --project instead.",
    "retryable": false,
    "details": { "candidates": [{ "uid": "...", "key": "ATL", "name": "Atlas", "path": "/a/atlas" }] }
  }
}
```

- `command` is `project.add`, `project.create`, `project.relocate`, `project.detach`, `home.show`, `home.set`, `project.list`, `project.show`, `issue.list`, `issue.show`, `issue.create`, `issue.edit`, `workspace`, `service.start`, `service.status`, `service.stop`, `open`, `import.backlog-md`, `import.schema`, `import.check`,
  `shipfr.start` for bare `shipfr`, or `shipfr` for a usage error before a command is known ([above](#the-grammar-and-usage-errors)). `COMMAND_NAMES` in `@shipfr/contracts` lists every name.
- `data` is the record from `@shipfr/contracts`:
  `AddProjectResult`, `CreateProjectResult`, `HomeInfo`, `SetHomeResult`, `RelocateProjectResult`, `ProjectList`, `ProjectDetail`, `IssueList`, `IssueShow`, `IssueCreate`, `IssueEdit`, `WorkspaceInfo`, `ServiceStart`, `ServiceStatus`, `ServiceStop` or `WebOpen`.
  Field names are snake_case.
- `issue_count` on a project counts its issue files, valid or not (the rows `issue list` shows without a filter); null when the project or its `.shipfr/issues/` can't be read. Text output shows it as the ISSUES column and the Issues line, `-` for null.
- `RelocateProjectResult` (`project relocate`): `outcome` (`relocated`; `branch_accepted` when the folder stays and its Git record changed: a new home branch, recorded for the first time, or removed when the folder left Git; or `already_registered` when nothing changed), `previous_path`,
  `previous_state` (what the old path holds now: `missing`, `other_project`, `same_folder` when it is a symbolic link to the folder or another spelling of it, `other_worktree` when it still holds the project in another Git worktree of the same repository, or `attached_checkout` when the folder was attached and the old path is attached in its place; null when the path didn't change),
  `previous_home_branch` (the home branch before, when it changed; else null) and `project`, the project at its new path.
- Every project record (`ProjectSummary`, `ProjectDetail`) has `archived_at`: when the project was archived on this machine (UTC, to the second), or null ([below](#archiving-and-unregistering-a-project)).
  `project list` marks an archived project `archived` and dims it on a terminal, a project whose folder can't be read `unavailable` (`state` `missing`), and counts the archived ones in its summary; `project show` adds an `Archived` line.
  An invalid project's problems are listed under its file (`~/dev/atlas/.shipfr/project.md`), and the project line other commands start with says ``invalid: fix .shipfr/project.md (`shipfr project check` says where)``.
- Every project record (`ProjectSummary`, `ProjectDetail`) has `git`: `{ "common_dir", "home_branch" }` as the registry records them for a checkout in Git, or null.
- `meta.warnings` holds diagnostics with severity `warning` that didn't stop the command, such as `registry.duplicate_key`, `schema.unsupported` when `project add` or `project relocate` takes a newer-schema project read-only, or `service.version_mismatch` when a running service is older than this `shipfr` or has another API major,
  so the command ran in-process (in text, one `warning:` line on stderr).
- `hint` is never null for a known code: it is core's hint for the case, or the code's next step ([below](#every-error-names-the-next-step)).
  `details` is always an object; `validation.failed`, `schema.unsupported` (from a write) and `edit.refused` put the `file` and its `diagnostics` there, `conflict.stale_revision` the `file`, `expected_revision` and `current_revision`, `conflict.issue_exists` the `file`,
  `scope.ambiguous` and `identity.ambiguous_id` their `candidates`, `conflict.project_moved` the `uid`, `key`, `registered_path` and `path`, `project.copy_found` those and the copy's descriptor `revision`, `conflict.checkout_differs` the `path` and `differs`, `conflict.project_present` the `uid`, `registered_path`, `path` and, for an unreadable old descriptor, the `reason`.

## Issue records

`issue list` (`IssueList`):

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "status_filter": ["in_progress", "review"],
  "blocked_filter": null,
  "issues": [
    {
      "uid": "019b...", "id": "ATL-31", "title": "Design the session flow", "status": "in_progress",
      "priority": "urgent", "blocked": false, "blocked_type": null, "blocked_reason": null, "blocked_owner": null,
      "blocked_next_action": null, "assignee": "dana", "delegate": null, "labels": [],
      "file": ".shipfr/issues/ATL-31-design-the-session-flow.md", "state": "ok", "valid": true, "diagnostics": [],
      "revision": "sha256:3f1b...", "updated_at": "2026-11-30T08:12:44.120Z", "rank": null,
      "type": "feature", "milestone_uid": null, "created_at": "2026-11-20T09:00:00Z",
      "claim": { "actor": "claude-1", "via": "cli", "generation": 1, "epoch": 1, "claimed_at": "...", "renewed_at": "...", "expires_at": "2026-12-02T11:40:00.000Z" }
    }
  ],
  "total": 5,
  "next_cursor": null
}
```

- `issues` are sorted by readable number.
  `status_filter` is null without `--status`; a file whose status can't be read is kept by every filter, so problems stay in view.
  `blocked_filter` is `true` with `--blocked` (only blocked issues), null without it; a file that can't be parsed or whose `blocked` breaks its rule is kept by it.
  `total` counts every issue file before the filters.
  `--label`, `--assignee`, `--delegate` and `--type` (repeated or comma-separated) keep an issue with any of their values, ignoring case, and add `label_filter`, `assignee_filter`, `delegate_filter` and `type_filter` (the values as given, trimmed, each once; types in lowercase), absent without them;
  a file whose key can't be read is kept.
  `--parent` adds `parent_filter`.
  `--priority` (`none` for no priority) adds `priority_filter`, and `--claimed` or `--no-claimed` (a live claim, or none) `claimed_filter`.
  `--parent`, `--milestone`, `--epic`, `--cycle` and `--release` may be repeated, any value matching, and each adds a `*_filters` list (`parent_filters` and the rest, each `{ "uid", "id" }` or `"none"`) whenever it is given; the singular `*_filter` is there, as before, only when one value is given. Read the list ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-the-issue-query-and-bulk-edits-as-built-ship-3379)).
  `--sort` (`priority`, `created`, `updated`, `title` or `id`) and `--direction` (`asc` or `desc`) order the issues as the web app does, missing values last and ties in the manual order, and add `sort` (`{ "key", "direction" }`); without `--sort` they are in the manual order.
  Every filter combines with the others, and text output names each after the count (`2 of 5 issues (labelled api) (assigned to dana)`).
- [Paged](#paging-a-list) with `--limit <n>` and `--cursor <c>`; `next_cursor` is null without them.
- Each row has the [block](#blocking-an-issue): `blocked`, and `blocked_type`, `blocked_reason`, `blocked_owner` and `blocked_next_action` as the file has them (null when it has none).
  While `blocked` is false the other four mean nothing, and text output doesn't show them.
  Text output marks a blocked row `blocked (decision)` and lists each blocked issue under `Blocked` after the table: its type and note, then `Next: <action> by <owner>`.
- Every file in `.shipfr/issues/` that v1 reads is listed, even one that can't be parsed: its values are null and `diagnostics` say why. `state` is `ok`, `read_only` (a newer schema) or `invalid`; `valid` is true only for `ok`.
- Each row has its file's `revision`, as `issue show` gives it (null when the bytes can't be read), so a client can edit straight from a list with `--expected-revision`.
- Each row has `claim`: the issue's live [claim](#claiming-an-issue) as `issue show` gives it (`ClaimView`: who holds it, `via`, and `expires_at`, when the lease ends), or null when nobody holds one or its lease has ended.
  A list reads every live claim of the page's project in one read-only pass, only when the page has a row: it never creates or migrates `runtime.sqlite` (none exists: nothing is claimed).
  If the claims can't be read, every row is unclaimed with a `claims.unavailable` warning.
  Text output marks a claimed row `claimed by claude-1` and lists each claimed issue under `Claimed` after the table: `ATL-42  claude-1 (cli) until 2026-12-02 11:40 UTC (2026-12-02T11:40:00.000Z)`, the lease end in [local time](#text-and-json).
- Each row has `updated_at`: when the file last changed on this machine (its modification time, ISO 8601 in UTC; null when it can't be read).
  It is read, never written: anything that rewrites the file sets it, an editor or a `git checkout` as much as ShipFR, so it is not when the content was last decided.
- Each row has `type`, `milestone_uid` and `created_at` as `issue show` gives them, each null when the file has none, so a client (the web's filters and sorts) needs no read per issue. Text output doesn't show them.
  A row of an issue in an [epic](#epics) has its `epic_uid` too; a row of one in none has no such key, so a project without epics answers as before.
  A sub-issue's row has its `parent_uid` too, so a client can filter by parent as `--parent` does; a top-level issue's row has no such key.
- A row has `waits_on` while a [prerequisite](#dependencies) of it is still open: `[{ "uid": "019b...", "id": "ATL-2" }]`, each once, by the rule `issue ready` uses, so a canceled one counts as done.
  An issue in another project also has `project_uid`. Its `id` is null when that project is archived, unavailable or not registered here, or when no issue has the UID: it counts as open, and the row says no more of it.
  The key is absent when nothing is open, on an issue that is itself done or canceled, and while the workflow is invalid. Text output doesn't show it; `issue show` has the titles and statuses.
  When `.shipfr/epics` can't be read, `issue list` and `issue show` still answer, with `meta.warnings` `epics.unreadable` and each `epic_uid` unresolved; only `issue list --epic <ref>` fails.
  A row of an issue in a [cycle](#cycles) has its `cycle_uid` likewise, absent when it is in none; `.shipfr/cycles` that can't be read gives `cycles.unreadable` in the same way.

`issue show` (`IssueShow`) has `project`, `issue`, `blockers`, `blocks`, `documents`, `parent`, `children`, `children_progress`, `milestone` and `claim`, and `epic` when the issue is in one.
`epic` is the epic `epic_uid` names, in the same form as `milestone` (`resolved: false` with a `link.epic_unresolved` warning when none has that UID); text output shows `Epic  epic-1  Sign in  (open)` ([epics](#epics)).
`cycle`, when the issue is in one, is the `CycleLink` `cycle_uid` names (`{ "uid", "resolved", "id", "name", "starts", "ends", "phase" }`, `resolved: false` with a `link.cycle_unresolved` warning when none has that UID); text output shows `Cycle  cycle-2  Sprint 2  (2026-11-29 to 2026-12-12, current)` ([cycles](#cycles)).
`release` and `shipped_in` are there when the issue is filed in a release or one shipped it ([releases](#releases)).
`milestone` is the milestone `milestone_uid` names (`{ "uid", "resolved", "id", "title", "status" }`, `resolved: false` with a `link.milestone_unresolved` warning when none has that UID), or null; text output shows `Milestone  m-1  Email sign-in  (open)` ([milestones](#milestones)).
`parent` is the issue `parent_uid` names, in the same form as a blocker (null for a top-level issue); `children` lists, by readable ID, the issues whose `parent_uid` names this one, derived on each read;
`children_progress` is `{ "done", "total" }`, those in a `done` state out of those not `canceled` (ADR 0017).
Text output shows `Type`, `Parent`, and `Children  1/2 done` with one line per child.
Text output of a blocked issue shows `Blocked` (the type, `Type unspecified` for a v1 file without one, and the note), `Next action` and `Next by`, and nothing about blocks when it isn't blocked.
`issue` adds to the summary fields `project_uid`, `created_at`, `type` and `parent_uid` (null when absent), `estimate` (`{ "value": 3, "unit": "points" }` or null), `due`, `blocked_by` (UIDs as stored), `documents` (linked document paths as stored, `[]` for none),
`body` (as written, null when the file can't be parsed) and `revision` (`sha256:...` of the exact bytes, null when they can't be read).
`updated_at` is in the summary fields, as in `issue list`.
`blockers` has one entry per `blocked_by` entry, in file order, what the issue waits on: `{ "uid", "resolved", "id", "title", "status" }`, with nulls and `resolved: false` when no issue has that UID.
`blocks` lists, in the same form and by readable number, the issues whose `blocked_by` names this one: what it blocks, derived from the project's files on each read, never stored ([dependencies](#dependencies)); then those of the other registered projects (archived ones included), by project.
An issue of another project adds `status_label`, `project_uid`, `project_key`, `project_name` and `disclosure` (and `done` in `blockers`); the issue gains `cross_project_blocked_by` (its entries that name another project), and `unread` lists the registered projects that couldn't be read (`uid`, `key`, `path`, `reason`, `message`). Each is absent when there is none, so an issue of a project without cross-project entries reads exactly as before ([across projects](#dependencies-across-projects)).
Text output lists them under `Waits on`, `Blocks` and `Not read`; an entry that names no issue says `(no such issue in this project)`, and a hand-made cycle is a `link.cycle` warning under `Problems`.
`issue deps <ref>` (`command` `issue.deps`) gives only this part: `project`, `issue` (`uid`, `id`, `title`, `status`, `revision`), `blockers`, `blocks` and `unread` when any.
`related`, `duplicate_of` and `duplicates` list its [related issues and duplicates](#related-issues-and-duplicates), in the same form, each absent when empty; text output shows them under `Related`, `Duplicate of` and `Duplicates`.
`documents` has one entry per linked path: `{ "path", "resolved", "mount", "title", "reason" }`;
a path that is not a document of the project now has `resolved: false`, nulls, a `reason` as for `not_found.document`, and a `link.document_unresolved` warning in `issue.diagnostics` (the issue stays valid and writable).
Text output lists them under `Documents`.

`claim` is the issue's live [claim](#claiming-an-issue) (`ClaimView`), or null when nobody holds one. Text output adds a `Claimed by` line (`claude-1 (cli) until 2026-12-02T11:40:00.000Z`).

`execution` is the live [execution](#executions) under that claim (`ExecutionView`: `uid`, `id`, `state` `running` or `waiting`, `agent`, `actor`, `session`, `last_update`, `runner`, `workspace`), or null when there is none.
Text output says where it works in its Execution line: `ATL-44-e1  running, on atl-44-share in worktree wt17 of atlas (worktree), last update ...`.
Reading it costs one read-only runtime query, already made for the claim, and one execution file.
Text output adds `Execution  ATL-42-e1  running, last update 2026-12-03T10:05:00Z`.

An invalid or newer-schema issue is shown with exit 0 and `valid: false`: reads report problems, only writes refuse.

`issue create` (`IssueCreate`) has `project` and `issue`: the new issue exactly as `issue show` reads it back (the same `IssueDetail`), so `issue.id`, `title`, `file`, `created_at`, `body` and `revision` are there:

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "issue": {
    "uid": "019b...", "id": "ATL-44", "title": "Add a packing list", "status": "todo", "priority": null,
    "blocked": false, "assignee": null, "labels": [], "file": ".shipfr/issues/ATL-44-add-a-packing-list.md",
    "blocked_type": null, "blocked_reason": null, "blocked_owner": null, "blocked_next_action": null,
    "state": "ok", "valid": true, "diagnostics": [], "project_uid": "019b...", "created_at": "2026-11-30T09:00:00Z",
    "estimate": null, "due": null, "blocked_by": [], "body": "", "revision": "sha256:5e96...",
    "updated_at": "2026-11-30T09:00:00.512Z"
  }
}
```

- The ID is the project key and one more than the highest number any issue file holds, in its name or its frontmatter `id`, valid or not ([core](../../core/README.md)). The file is `<id>-<slug>.md`, never renamed later.
- The body reads back as given, with CRLF line breaks as LF (a new file is LF) and a final newline when it lacked one.
- Text output shows the project, `Created <id>  <title>`, each field given, the body's line count, the short revision and the file.

`issue edit` (`IssueEdit`):

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "issue": { "uid": "019b...", "id": "ATL-42", "status": "in_progress", "...": "the IssueSummary after the edit" },
  "change": "replaced",
  "changes": [
    { "field": "status", "previous": "todo", "value": "in_progress" },
    { "field": "assignee", "previous": "dana", "value": null },
    { "field": "labels", "previous": ["backend", "security"], "value": ["security", "ux"] },
    { "field": "estimate", "previous": { "value": 3, "unit": "points" }, "value": { "value": 2.5, "unit": "days" } },
    { "field": "body", "previous": "\n## Goal\n...", "value": "## Goal\n\nPasskeys.\n" }
  ],
  "previous_status": "todo",
  "previous_revision": "sha256:3f1b...",
  "revision": "sha256:5e96..."
}
```

- `changes` lists only the fields whose value changed, in the order title, status, blocked, blocked_type, blocked_reason, blocked_owner, blocked_next_action, priority, assignee, delegate, labels, estimate, due, blocked_by, documents, body.
  `blocked` is a boolean.
  For a text field and the estimate, `null` means no value (a cleared field, or one the issue didn't have); labels, documents and blocked_by (as written: UIDs, and another project's entries as `{ "project_uid", "issue_uid" }`) are lists, `[]` for none; the body is its full text, `value` as written (its line breaks in the file's newline).
  A field asked for that already had the value is not listed, and neither is a body that differed only in its line breaks.
- `change` is `unchanged` when the issue already had every value asked for: `changes` is empty, nothing was written and `revision` equals `previous_revision`. Clearing a field that has no value is unchanged too.
- `links` (absent when none) lists the issues the UIDs in `changes` name, the `parent_uid` and `blocked_by` values before and after, each once, as `{ "uid", "resolved", "id", "title", "status" }`.
  Text output shows those issues by ID and title, as `issue show` does (`Waits on  (none) -> ATL-31  Design the session flow`), and the UID of one that names no issue.
- `previous_status` is the status before the edit, whether or not the status was edited. `issue` is the summary after the edit, with its `labels` (it has no `estimate`, `due` or body; `changes` carries them).
- To edit only what you read, pass `--expected-revision` with `.data.issue.revision` from `issue show --json` (or the short form `issue show` prints, `sha256:` and 12 hex digits). A file that changed since fails with `conflict.stale_revision` (exit 4) and is left as it is; read it again and retry.
- Without `--expected-revision`, ShipFR edits the bytes it reads under the project lock, and still never overwrites a change made after that read.
- A new body (`--body-file`, or `body` in `--input`) replaces text you must have read, so it needs `--expected-revision` ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)). Without it the edit is `invalid_input` (exit 2), `details: { field: "expected_revision", reason: "revision_required" }`, with the hint ``Run `shipfr issue show ATL-42` and send its revision as expected_revision (--expected-revision in the CLI).``, and nothing is written. The same holds for `milestone edit`, `epic edit`, `cycle edit`, `release edit` and `view edit` with `--body-file` (the hint names their `show`), and for `view remove`.
- With only `--expected-revision` and no change, `issue edit` checks the revision: `change: "unchanged"` (exit 0) while the file still has it, `conflict.stale_revision` otherwise. It also clears an issue blocked by an interrupted write (below).
- **A write that was killed mid-way** is settled when the service next starts, or by the next write to the project from any client, whichever comes first;
  reads never settle it: finished if it reached the file, undone if it didn't, ShipFR's temporary files removed ([the write journal](../../store/docs/data-folder.md#the-write-journal)).
  If the file was changed by something else in between, ShipFR leaves it as it is and writes to that issue fail with `conflict.write_interrupted` (exit 4) until an edit names its current revision:
  `shipfr issue show ATL-42`, then `shipfr issue edit ATL-42 --expected-revision sha256:…` (with a change, or none).
  Other issues stay writable.
- A version 1 reader can rely on these fields; new fields may be added without a new version.

### Changes from a JSON file

`issue create --input <path>` and `issue edit <ref> --input <path>` take the change as one JSON object, from a file or standard input with `-`.
An agent or script makes a complex change in one call: several fields, criteria and links at once, applied as one write with one revision check, or refused whole.

```bash
shipfr issue edit ATL-42 --expected-revision "$rev" --input - <<'JSON'
{
  "status": "review",
  "assignee": null,
  "add_labels": ["cli"],
  "add_documents": ["docs/import/recovery.md"],
  "estimate": { "value": 3, "unit": "points" },
  "criteria": { "section": "acceptance_criteria", "action": "add", "texts": ["Works offline"] }
}
JSON
```

- **The keys** are the API's own (`CreateIssueInput`, `EditIssueInput`), with the same values and rules as the flags:
  - `issue create`: `title`, `parent`, `milestone`, `epic` (null: no epic), `cycle`, `release` (null: none), `type`, `status`, `priority`, `assignee`, `delegate`, `labels`, `estimate`, `due`, `documents`, `blocked`, `blocked_type`, `blocked_reason`, `blocked_owner`, `blocked_next_action`, `blocked_by`, `related`, `duplicate_of`, `body`, `acceptance_criteria`. No nulls: a new issue has nothing to clear. The title may come from `--title` instead.
    `milestone`, the block, `blocked_by`, `related` and `duplicate_of` have no flag of their own. A duplicate without a `status` is created in the workflow's first canceled state.
  - `issue edit`: `title`, `type`, `parent`, `milestone`, `epic`, `cycle`, `release`, `status`, `priority`, `assignee`, `delegate`, `due`, `labels`, `add_labels`, `remove_labels`, `documents`, `add_documents`, `remove_documents`, `add_blocked_by`, `remove_blocked_by`, `blocked`, `blocked_type`, `blocked_reason`, `blocked_owner`,
    `blocked_next_action`, `estimate`, `body`, `criteria`.
    `null` clears an optional field, as `--clear` does.
  - Text values are strings, lists are lists of strings, `blocked` is `true` or `false`, `estimate` is `{ "value": 3, "unit": "points" }` and `criteria` is `{ "section", "action", "ids" | "texts" }` (one action per edit, not with `body`).
    The values' own rules are core's, as for the flags: `labels` not with `add_labels`, a known state, a document that exists.
  - What says who, where or how stays a flag: the ref, `--project`, `--expected-revision`, `--idempotency-key`, `--actor`, `--check`, `--override`, `--reason` and `--dry-run`. A section entry is `issue note`'s.
- **Mixing** the input with flags for other keys is one edit (`--input change.json --assignee lee`).
  A key given both ways is refused, naming the flag:
  `Give each value once: "priority" (--priority or --clear priority) is in change.json and in a flag too.` This covers `--clear` against a key, `--no-type`, `--no-parent`, `--no-milestone`, `--no-epic`, `--no-cycle` and `--no-release` against theirs, `--body-file` against `body` and `--ac` against `acceptance_criteria`.
  `--input -` and `--body-file -` together are refused: standard input is read once.
- **Refusals** are `invalid_input` (exit 2) and write nothing, with `details.field: "input"` and `details.path`:
  a file that can't be read, standard input that is a terminal, not UTF-8 or over 4 MiB, text that isn't JSON (the parser's message), JSON that isn't one object, and a shape that doesn't fit.
  A shape that doesn't fit names every problem in the message and in `details.problems` (`{ "key", "reason", "message" }`, `reason` `unknown_key`, `wrong_type` or `invalid`), and the hint lists the keys:
  `Unknown key "statu".`, `"labels" must be a list of strings, or null to clear it, not a string.`, `"criteria.section": Invalid option: ...`.
- **The claim:** a status, a blocked key, a body or a criteria check or uncheck from the input is fenced by a claim as the flags are, and sends `--actor`'s claim.

### Dry runs

`--dry-run` on `issue create` and `issue edit`, with `--input` or flags, makes every check the write makes and writes nothing.
It reads as `issue show` does, without the project lock: no issue file, lock, journal entry, index row, receipt, registry change or change event.
The checks are the values, the branch, the claim fence, `--expected-revision`, documents, parents, dependencies, criteria and a move's transition and gates; a refusal is the error the write would give.
A value written in a form ShipFR can't splice (`edit.refused`) is found only by the write.

- `issue edit --dry-run` answers the `IssueEdit` the write would, with `"dry_run": true`: `change` and `changes` say what would change, `issue` is the summary as it would be, and `revision` is still `previous_revision`.
  Text: `Would change these values. Nothing was written (--dry-run).` and the changes, or `ATL-42 already has these values; nothing would change (--dry-run).`
- `issue create --dry-run` answers the `IssueCreate` the write would, with `"dry_run": true`: the issue as its file would read, with the ID it would take now (another create first would take it). Text: `Would create ATL-44  <title>` and that nothing was written.
- An `--idempotency-key` with `--dry-run` is neither recorded nor replayed: the write with that key later runs as if the dry run never happened. `--check` (a move's own check) and `--dry-run` together are refused. Over HTTP the key is `dry_run`; MCP's tools don't take it yet.

### Blocking an issue

`issue block <ref> --type <type> --reason <note> --next <action> [--owner <name>]` marks an issue blocked and `issue unblock <ref>` clears it ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#blocked)).
Both keep the status and write only the blocked keys, as an `issue edit` does: revision-checked (`--expected-revision`), journaled, with `--idempotency-key`, and the same `IssueEdit` result (`command` `issue.block` or `issue.unblock`).

- `--type` is `prerequisite` (another issue first), `decision` (a person must decide), `environment` (a credential, access or setup), `external` (someone outside the project) or `conflict` (conflicting work), any case.
  Another is `invalid_input` (exit 2) with `details.allowed`.
  `--type`, `--reason` and `--next` are required; `--reason`, `--next` and `--owner` are single lines.
- Blocking sets `blocked: true` and the keys given; a key the file lacks is inserted before the closing `---`, in the order `blocked`, `blocked_type`, `blocked_reason`, `blocked_owner`, `blocked_next_action` (free text double-quoted). An owner not given is left as it was.
- Unblocking writes `blocked: false` and `null` in place of each other blocked key that has a value; no line is deleted. On an issue that isn't blocked it changes nothing (`change: "unchanged"`, exit 0; text: `ATL-42 isn't blocked; nothing written.`).
- On a claimed issue only the holder blocks or unblocks it, as for the status ([below](#changing-the-status-of-a-claimed-issue)); both send `--actor`'s claim.
- Over HTTP and in `issue edit`'s API (`EditIssueInput`) the keys are `blocked`, `blocked_type`, `blocked_reason`, `blocked_owner` and `blocked_next_action`: `blocked: false` clears the other four, which then can't have a value, and a blocked key with a value needs `blocked: true`.

### Dependencies

`issue dep add <ref> <on>...` records that an issue waits on other issues, of the same project or of another registered project, and `issue dep remove <ref> <on>...` takes them off ([ADR 0001](../../../docs/adr/0001-file-format-v1.md#dependencies), [ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#writing-and-checking-dependencies-across-projects)).
Both change only `blocked_by` on the waiting issue, as an `issue edit` does: revision-checked (`--expected-revision`), journaled, with `--idempotency-key`, and the same `IssueEdit` result (`command` `issue.dep.add` or `issue.dep.remove`) with `dependencies` added:
`changed` (the issues added or removed), `already` (already listed, or not listed: nothing to do for them) and `blockers` (what the issue waits on after it, in file order), each `{ "uid", "resolved", "id", "title", "status" }`.
An issue of another project adds `status_label` (in its own project's workflow), `project_uid`, `project_key`, `project_name`, `disclosure` and, in `blockers`, `done` ([across projects](#dependencies-across-projects)).

- `<on>` takes readable IDs (any case) or UIDs; the file gets UIDs.
  New entries go after the last one; a missing `blocked_by` is inserted before the closing `---` as `blocked_by: [<uid>]`, and new items are plain like labels.
  One already listed changes nothing and says so (`ATL-42 already waits on ATL-31; nothing to change.`); when none changes, nothing is written (`change: "unchanged"`, exit 0).
- An issue waiting on itself, or an entry that would close a cycle through other issues' `blocked_by` (hand-made entries included), is refused with `dependency.cycle` (exit 4) and nothing is written.
  The message gives the path (`ATL-31 → ATL-43 → ATL-42 → ATL-31`), and `details.cycle` lists each step's `uid` and `id`.
- A readable ID with another key names an issue of the registered project with that key ([below](#dependencies-across-projects)); a key no registered project has is `dependency.cross_project` (exit 2), with a hint to register it. A UID that matches no issue in the project is `not_found.issue` (exit 3).
- `issue dep remove` matches a UID as stored without looking it up, so an entry that names no issue (`link.unresolved`) can always be removed; a readable ID is looked up first. Removing the last entry writes `blocked_by: null`; no other line changes.
- Dependencies aren't fenced by a claim: anyone may change them under the revision check. `issue edit` doesn't take them; over HTTP and in `EditIssueInput` the keys are `add_blocked_by` and `remove_blocked_by`, never both in one edit.

#### Dependencies across projects

`issue dep add ATL-46 WEB-7` finds `WEB` among the registered projects and writes only ATL-46's file, under ATL's lock; WEB's files are read, never written ([ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#cross-project-entries-in-blocked_by)).
The entry is a mapping of the two UIDs, in the list's own style: in a block list, a block mapping at the first item's dash indent; in a flow list, `{ project_uid: <uid>, issue_uid: <uid> }`; with no list, it starts a block list:

```yaml
blocked_by:
  - 019b3fa1-2ce8-7000-8000-000000000031
  - project_uid: 019b3fa1-2ce8-7000-8000-000000000200
    issue_uid: 019b3fa1-2ce8-7000-8000-000000000207
```

- The target project must be readable and not archived: an archived one is `project.archived` (exit 4), one that can't be read `project.unavailable` (exit 6), an issue it doesn't have `not_found.issue`. Nothing is written.
- Cycles are checked through every readable project an entry leads to. A cycle whose path crosses a project adds `details.path` (each step's `project_uid`, `project_key`, `uid` and `id`) and `details.unread` (the projects it couldn't read) beside `details.cycle`.
  An add whose search couldn't read some registered projects is written, with the warning `dependency.unread_projects` naming them in `details.unread`: a cycle through them isn't ruled out.
- `issue dep remove` takes the readable ID (`WEB-7`) or the UID; by UID the entry is matched as written, so one whose project is unavailable, archived or not registered can always go.
- A prerequisite in another project is done only when its project is registered and readable, the issue is found there, and its state is in the `done` or `canceled` category of that project's workflow. Each carries a `disclosure`: `archived` (judged by its state), `unavailable`, `not_registered` or `unresolved` (all three count as open). `issue ready`, `issue next` and the move gate use the same rule; a move gate reason names the project (`WEB-7 is In Progress`, `<uid>'s project is unavailable, so it counts as open`) with `project_uid`, `project_key` and `disclosure`.
- Text output names the issue with its project, `WEB-7 (Atlas web)`, and an open target with why: `(project WEB is unavailable, so it counts as open)`.

### Related issues and duplicates

`issue relate <ref> <to>...` relates an issue to others, and `issue unrelate <ref> <from>...` removes the links; `issue duplicate <ref> --of <issue>` marks it a duplicate, and `issue duplicate <ref> --clear` unmarks it ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#related-and-duplicate-links-ship-150-calls-8-9)).
Each takes readable IDs (another registered project's by its key, `WEB-7`) or UIDs, and is one `issue edit` (`command` `issue.relate`, `issue.unrelate` or `issue.duplicate`): revision-checked (`--expected-revision`), journaled, with `--idempotency-key`.
A link is written once, on the issue it was made on, as a UID or another project's mapping, as `blocked_by` is; `issue show` shows it on both issues.

```yaml
related:
  - 019b3fa1-2ce8-7000-8000-000000000031
  - project_uid: 019b3fa1-2ce8-7000-8000-000000000200
    issue_uid: 019b3fa1-2ce8-7000-8000-000000000207
duplicate_of: "019b3fa1-2ce8-7000-8000-000000000031"
```

- The result adds `related` (`changed`, `already`, and `related`, the list as written after it) or `duplicate` (the issue it duplicates, null when cleared). An issue already related from either side is in `already` and nothing is written (`ATL-42 is already related to WEB-7 (Atlas web); nothing to change.`). Relating an issue to itself is `invalid_input`.
- The target must be readable to add: an archived project is `project.archived`, one that can't be read `project.unavailable`, an issue it doesn't have `not_found.issue`. Removing always works: a UID is matched as written, and one the issue's own list doesn't hold is found on the other side, in this project or another, so `issue unrelate ATL-1 <WEB-7's UID>` removes the link WEB-7 holds.
- `unrelate` finds the link on either side. When the other issue holds it, that issue gets its own write, after this one, in its own project, reported in `other_sides` (`Removed from ATL-7, which held the link (.shipfr/issues/ATL-7-login-page.md).`); if that write fails, the warning `link.other_side_unwritten` says so, and running `unrelate` again finishes it.
- `duplicate --of` moves an open issue to the workflow's first `canceled`-category state in the same write (`Moved to Canceled.`), with the move's gates and its claim: on a claimed issue only the holder may, with `--actor`. `--keep-status` only marks it, needing no claim; `--clear` never moves it. A workflow with no canceled state refuses the move with `invalid_input` (`details.reason` `no_canceled_state`), and a move its transitions refuse is `workflow.transition_refused`; both hints name `--keep-status`.
- An issue that duplicates itself, or one whose `duplicate_of` chain leads back here (across projects too), is refused with `dependency.cycle` and `details.reason` `duplicate` (exit 4); one made by hand is the warning `link.duplicate_cycle` on `issue show`. A project the chain search couldn't read gives `dependency.unread_projects`.
- `issue show` warns of an entry it can't show: `link.related_unresolved` and `link.duplicate_unresolved`, with `details.entry` (as written) and `details.disclosure` (`unavailable`, `not_registered` or `unresolved`), once per issue named.
- Over HTTP and in `EditIssueInput` the keys are `add_related`, `remove_related`, `duplicate_of` (null clears) and `keep_status`; `issue edit` has no flags for them.

### Acceptance criteria and Definition of Done

`issue ac add|check|uncheck|remove <ref> ...` and the same under `issue dod` change an issue's acceptance criteria (`AC-1` up) and Definition of Done items (`DOD-1` up):
task lists in its body under `## Acceptance criteria` and `## Definition of Done` ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#acceptance-criteria-and-definition-of-done), [the rules](../../core/docs/criteria.md)).
Each is an `issue edit` of the body that changes only the items' characters:
revision-checked (`--expected-revision`), journaled, with `--idempotency-key`, and the same `IssueEdit` result (`command` `issue.ac.add`, `issue.ac.check`, ..., `issue.dod.remove`), with `changes` holding the `body` and `criteria` added:
`section`, `action`, `changed` (the items added, checked, unchecked or removed, as they are now), `already` (items already in the asked state) and `list` (the section after it: `items`, `checked`, `total`); the `issue` row's `criteria_progress` is the progress after the change too.
Each item is `{ "id", "text", "checked", "removed", "line" }`.

- `add <ref> <text>...` writes `- [ ] AC-<n> <text>` lines after the section's last item (and the indented lines under it), numbered from one more than its highest ID, removed ones included, so an ID is never given twice.
  A section without items gets them after its heading and one blank line.
  With no section, the heading and the items go at the end of the body after a blank line, Acceptance criteria before an existing Definition of Done.
  Each text is one line, not wrapped in `~~` (`invalid_input`, exit 2).
- `check` and `uncheck <ref> <id>...` change the one character between the brackets.
  IDs are `AC-2` (or `2` under `issue ac`, `DOD-2` or `2` under `issue dod`), any case.
  An item already checked (or unchecked) is listed as `already` and, when none changes, nothing is written (`change: "unchanged"`, exit 0; text: `ATL-42 AC-2 already checked; nothing to change.`).
  Checked is self-reported: it is not evidence that a test passed.
- `remove <ref> <id>...` wraps the item's text in `~~`: the line, the box and the ID stay, the item no longer counts toward progress and can't be checked.
- An ID no item has, a removed item, or an ID two items share is `not_found.criterion` (exit 3) with `details.id`, `details.section` and `details.reason` (`missing`, `removed`, `duplicate`); nothing is written.
  An ID of the other section (`DOD-1` under `issue ac`) is `invalid_input`.
  An item that would land inside an unclosed code block is `edit.refused` (exit 5).
- On a claimed issue only the holder checks or unchecks (`--actor`'s claim is sent), as for the status ([below](#changing-the-status-of-a-claimed-issue)); `details.fields` names the section (`acceptance_criteria`, `definition_of_done`).
  `issue edit --body-file` with a body that changes any item's box is fenced the same way.
  Adding and removing stay open to anyone under the revision check.
- `issue show` prints each section with its progress (`Acceptance criteria  1/3 checked (self-reported)`) and one line per item: box, ID, text; a removed item struck and dimmed, an item without an ID marked `(no ID)`.
  `--json` has them in `issue.criteria` (`acceptance_criteria`, `definition_of_done`, `checked_is_self_reported: true`).
  An item without an ID is a `criteria.missing_id` note and still counts by its box; two items with one ID are a `criteria.duplicate_id` warning.
- `issue create --ac <text>` (repeatable) writes the acceptance criteria as `AC-1` up, and the project's Definition of Done (its workflow's `definition_of_done`; the presets have none) follows as `DOD-1` up.
  A body whose code block is never closed would hide them, so it is refused then: `invalid_input` (exit 2), `details.reason` `unclosed_fence`, `details.line` in the body.
  Over HTTP and in the API the key is `acceptance_criteria`; edits take `criteria: { section, action, ids | texts }`, never with `body`.

### Plans, notes and summaries

`issue note <ref> [--section <name>] --body-file <path>|- [--set]` writes one `##` section of the body and no other byte ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#issue-body-sections), [the rules](../../core/docs/sections.md)).
Without `--set` it appends `<date> <actor>: <text>` after the section's text (today in UTC; the actor is `--actor`, else `SHIPFR_ACTOR`, else your user name); with `--set` it replaces the section's text.
A text that starts with a code block, a list, a table or another Markdown block keeps it: `<date> <actor>:` goes on a line of its own above it, with a blank line between.
`--section` defaults to `notes`; `plan`, `notes` and `summary` also match Backlog.md's `Implementation Plan`, `Implementation Notes` and `Final Summary`, and a missing one is added at the end of the body as `## Plan`, `## Notes` or `## Summary`.
Another name is matched ignoring case and written as given.

- The text comes only from `--body-file`: a file, or standard input with `-` (refused when it is a terminal), so a long plan never goes on the command line.
  Blank lines before it and line breaks after it are trimmed; blank text, a level-1 or level-2 heading outside fenced code (use `###`) or an open fence is `invalid_input` (exit 2) with `details.reason` `empty`, `heading_in_text` or `unclosed_fence`, and nothing is written.
  When the issue itself holds a code block that is never closed, and it runs through the section or could hide it, both forms are `unclosed_fence` with `details.where` `issue`, `details.file` and `details.line`: close the block, then write again.
  So is `--section "Acceptance criteria"` or `"Definition of Done"` (`criteria_section`): use `issue ac` or `issue dod`.
- It is an `issue edit` of the body: journaled, `--expected-revision` checked when given, `--idempotency-key` for a safe repeat, open on a claimed issue.
  `--set` replaces the section's text, so it needs `--expected-revision` (from `issue show`); without it, `invalid_input` (exit 2) as for a new body. An append needs none.
  The result is `IssueEdit` (`command` `issue.note`) with `changes` holding the `body` and `section`: `{ "section": "Implementation Notes", "mode": "append", "created": false, "entry": "2026-12-03 claude-1: ...", "line": 42 }` (`entry` is null for `--set`; `line` is the heading's line in the file).
  `section.plan_revision` is the issue's plan revision after the write, whichever section was written, or null with no plan ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#the-plans-revision)).
  Text output: `ATL-42: entry appended to section ## Notes, line 31.` with the entry's first line, or `text set in`, then, after a plan write, `Plan` and its revision's first 12 hex digits, then the revision and the file.
- **The plan's revision:** `issue show --json` has `issue.plan`: `{ "revision": "sha256:...", "section": "Plan", "line": 31 }` (the heading as written and its file line), or null when the body has no Plan (or Implementation Plan) section or only blank lines under it.
  It is the SHA-256 of the plan's text, line endings read as LF and blank lines around it left out, so any other edit of the plan, by ShipFR or by hand, changes it. Text output shows `Plan  sha256:3c9a0d41b2e7  (## Plan, line 31)`, or `Plan  none`.

### Comments

`issue comment <ref> [text] [--body-file <path>|-]` adds an attributed comment, and `issue comments <ref>` lists them ([ADR 0021](../../../docs/adr/0021-comments-are-one-markdown-file-each.md)).
A comment is its own file, `.shipfr/comments/<issue ID>-c<n>.md`, so it needs no claim and no `--expected-revision`, never changes the issue file, and two writers at once both keep theirs.

- **The text** is the argument, or `--body-file`: a file, or standard input with `-` (refused when it is a terminal).
  Both, or neither, is a usage error (exit 2: "Give the text or --body-file, not both.").
  Line endings become LF and blank lines at both ends are trimmed; empty text or text over 64 KiB is `invalid_input` (`details.field: "body"`) and nothing is written.
  The author is `--actor`, else `SHIPFR_ACTOR`, else your user name, with `via: cli`.
  `--idempotency-key` makes a repeat return the first comment.
- **`issue comment`** (`issue.comment`, `CommentAdd`): `project`, `issue` (`uid`, `id`) and `comment` (`CommentView`: `id`, `uid`, `file`, `actor`, `agent`, `via`, `session`, `created_at`, `reply_to`, `body`, `revision`, `diagnostics`).
  Text: `Added ATL-42-c3 to ATL-42`, then who, when, the file with its revision, and the project.
- **`issue comments`** (`issue.comments`, `CommentList`): `project`, `issue`, `comments` (oldest first: by `created_at`, then number), `total`, `offset` and `limit`.
  `--limit` (1 to 200, default 50) and `--offset` page.
  Text: the issue and the count, then each comment (ID, author, time, `(in reply to ATL-42-c1)` when set, its problems, its text indented), and `--offset <n> for more` when there are more; `ATL-42 has no comments.` when there are none.
- **`issue show`** carries `comments`: `total` and `latest` (the latest 20, oldest first).
  The text prints them last, under `Comments  <n>`, with `<n> earlier comments: shipfr issue comments <ref>` when some are left out.
  A comments folder that can't be listed gives none and the warning `comments.unreadable`.

### Git links

`issue link <ref>` records a Git branch, commit or pull request on an issue, as told or read from the checkout, and `issue links <ref>` lists them ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md)).
A link is its own file, `.shipfr/git-links/<issue ID>-g<n>.md`, so it needs no claim and no `--expected-revision`, never changes the issue file, and two writers at once both keep theirs.
A told link needs neither Git nor the network: it works offline and in a project without Git. Nothing ShipFR runs reaches a remote.

- **One target:** `--branch <name>`, `--commit <sha>` (7 to 64 hex digits) or `--pr <url>` (`https`, no user or password); none or two is a usage error (exit 2).
  `--repo <key>` names one of the project's repositories (`project show`), `--remote <url>` a remote in any form Git takes (stored normalized), `--path` a changed path (repeat it, at most 500), `--note` or `--body-file` a note (not both).
  A bad branch name, commit, URL, path, repository or remote is `invalid_input` with `details.field`, and nothing is written; the message never repeats a password the URL carried.
  The author is `--actor`, else `SHIPFR_ACTOR`, else your user name, with `via: cli`. `--idempotency-key` makes a repeat return the first link.
- **A told commit** the repository of the current folder has (7 or more hex digits naming one commit) is stored in full, with `subject` (its first line) and, unless `--path` was given, the paths it changed (a merge's against its first parent). When the link names a repository or remote that isn't this folder's `origin`, or there is no repository or no `git`, it is stored as told.
- **`--checkout [--base <ref>]`** reads the Git checkout of the current folder instead of a target, with local, read-only Git (no `log`, no `fetch`): a `branch` record with `source: checkout`, its `head` commit, `remote` (`origin`'s, normalized), `repository` (the binding whose repository this is, else the one listed with that remote), `base` and the paths changed between the base's merge base and HEAD (`git diff --name-only <base>...HEAD`): at most 500, the rest counted in `paths_truncated`.
  The base is `--base` (a branch, tag or commit the clone has), else `origin`'s HEAD (`origin/main`) when the clone has it; with neither, no paths are recorded and the warning `git_link.no_base` says so.
  On a detached HEAD it records a `commit` with its subject and paths, and the base doesn't apply; on a branch with no commit yet, the branch with no head.
  Uncommitted changes are never paths: a work tree with any (untracked files included) gives the warning `git_link.dirty`.
  Outside a work tree, or when `git` can't be run or takes longer than 5 s, it is `git_link.no_checkout` (exit 2, `details.reason` `not_a_work_tree` or `git_unavailable`) and nothing is written. When Git can't compare the branch with its base (no merge base in a shallow clone, a stale `origin/HEAD`), the reason is `diff_failed`, with a hint to pass `--base`. A base the clone doesn't have is `invalid_input` (field `base`).
  With `--checkout`, `--branch`, `--commit`, `--pr`, `--remote` and `--path` are usage errors, and so is `--base` without it; `--repo` and the note are kept.
- **Changes** ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-changes-removal-and-merged-proof-ship-3313)): linking a target again is a new record that wins, carrying forward what it doesn't give (a pull request's head branch, state and merge commit, a told branch's head, base and paths, a told commit's subject and paths; never the note).
  With `--pr`, `--state open|merged|closed` tells its state and `--merge-commit <sha>` the commit it was merged as (which implies merged; with another state it is `invalid_input`). Either without `--pr`, or another state, is a usage error.
  The same facts again, with no other note, write nothing: `change: unchanged`, exit 0.
- **`issue unlink <ref> <link>`** (`issue.unlink`, `GitLinkAdd`) removes the link with that ID (`ATL-42-g2`, from `issue links`): a new record with `removed: true`, the target and an optional `--note` or `--body-file`; `--actor` and `--idempotency-key` as for `issue link`.
  Removing a removed link writes nothing (`unchanged`); an ID that isn't one of the issue's valid records is `not_found.git_link` (exit 3).
  Text: `Removed PR #812 https://github.com/acme/atlas/pull/812 from ATL-42  ATL-42-g5`.
- **`issue link`** (`issue.link`, `GitLinkAdd`): `project`, `issue` (`uid`, `id`), `change` (`added`, `changed`, `removed` or `unchanged`) and `link` (`GitLinkView`: `id`, `uid`, `file`, `kind`, `repository`, `remote`, `branch`, `head`, `base`, `commit`, `subject`, `url`, `number`, `state`, `merge_commit`, `paths`, `paths_truncated`, `removed`, `source`, `actor`, `agent`, `via`, `session`, `created_at`, `note`, `revision`, `diagnostics`).
  For `unchanged`, `link` is the target's newest record as it stands.
  Text: `Linked PR #812 https://github.com/acme/atlas/pull/812 to ATL-42  ATL-42-g1` (a branch with its head: `Linked branch atl-42 at 4f2c9e1d0a7b to ATL-42`), `Changed … on ATL-42`, `Removed … from ATL-42` or `Unchanged … on ATL-42: it says this already, nothing written`, then the repository, a pull request's state and merge commit, the head, subject, base and paths when Git gave them, who, when, the file with its revision, and the project.
- **`issue links`** (`issue.links`, `GitLinkList`): `project`, `issue`, `current` (the newest record of each target that isn't a removal), `records` (every record, oldest first) and `derived`.
  Text: the issue, the count and `(a branch is not proof of merge)`, then each link (ID, target, repository, its proof, who recorded it, its paths and note), then the derived links; `--history` prints every record with its time, state and merge commit as told; `ATL-42 has no Git links.` when there are none.
- **Proof.** Each current link of `issue links` and `issue show` has `local` (`commit`, `status`: `in_base`, `not_in_base`, `not_found` or `not_checked`, `base`, `reason`: `no_repository`, `git_unavailable`, `no_base`, `base_not_found` or `past_newest`, and Git's `message`; null with no commit to check) and `proof`, its words:
  `merged (told by dana); merge commit 3310adc9e1f0 is in local main`, `open (told by lee)`, `state not told`; `head 4f2c9e1d0a7b is present locally, not in main` (a branch is never worded merged); `in local main`, `not found locally` or `not checked (no local repository for it)` for a commit.
  Local Git is asked only for one issue's read, without fetching: the newest 20 commits, in the binding's checkout, else the project folder or the current folder whose `origin` is the link's remote.
- **Derived links** (`derived`): for each of the issue's executions, its newest Handoff or Submitted entry with a `Branch` or `Revision` fact (`execution`, `entry`, `at`, `branch`, `revision`, `local`, `proof`), newest first; never records. Text: under `From executions (derived, not records)`.
- **`issue show`** carries `git_links`: `current` (with `local` and `proof`), `records`, `invalid` (records with errors, each also a `git_links.invalid` warning) and `derived`. The text prints the current links after the body, under `Git links  <n>  (a branch is not proof of merge)`.
  A folder that can't be listed gives none and the warning `git_links.unreadable`.

### Plan reviews

`issue approve <ref>` and `issue request-changes <ref> --reason <text>` record a person's review of the plan as it stands, and `issue plan <ref> [--diff]` and `issue reviews <ref>` read them ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews), [the rules](../../core/docs/reviews.md)).
A review is its own file, `.shipfr/reviews/<issue ID>-r<n>.md`, sealed with the key in ShipFR's data folder; the issue file never changes.

- **Only a person, in a terminal.** `approve` and `request-changes` need a terminal on standard input and standard output, and refuse `--json`: otherwise `review.person_required` (exit 5, `details.reason` `no_terminal` or `json`), and nothing is written.
  They print the plan as `issue plan` does (and what changed since the last approval, when anything did), then ask `Approve ATL-42's plan, revision sha256:..., as shown above? Type yes to confirm:`.
  Anything but `yes` or `y` is `invalid_input` (exit 2, `details.field: "confirmation"`) and nothing is written; an issue with no plan is `invalid_input` (`details.field: "plan"`).
  The review names the revision shown: a plan changed since is `conflict.stale_revision` (exit 4, `details.field: "plan"`, `details.current_revision`), and nothing is written.
  The reason is one line of at most 4096 bytes. The author is `--actor`, else `SHIPFR_ACTOR`, else your user name, with `via: terminal`. `--idempotency-key` makes a repeat return the first review.
  `issue approve --help` says what this can't promise: anything that runs as you can fake a terminal or read the key.
- **`issue approve`, `issue request-changes`** (`issue.approve`, `issue.request-changes`, `ReviewAdd`): `project`, `issue`, `review` (`ReviewView`) and the plan's `state` after it.
  Text: `Approved the plan of ATL-42  ATL-42-r1`, then the plan revision, the reason, the state, who, the file with its revision, and the project.
- **`ReviewView`:** `id`, `uid`, `file`, `decision`, `plan_revision`, `reason`, `move`, `refused` (an override's skipped reasons, each `code` and `message`; null otherwise), `actor`, `agent`, `via`, `session`, `created_at`, `standing` (`verified`, `unverified`, `stale` or `invalid`), `unverified` (`no_seal`, `bad_seal` or `no_key`, else null), `body` (the plan text reviewed), `revision` and `diagnostics`.
  An unverified or invalid review never counts, so a review written or edited by hand never approves a plan; nor does an `approved_by` key.
- **`issue plan`** (`issue.plan`, `ReviewList`): `project`, `issue`, `plan` (`IssuePlan`), `plan_text`, `state` (`no_plan`, `unreviewed`, `approved`, `changes_requested` or `stale`), `reviews` (oldest first) and `diff`.
  Text: `Plan of ATL-42`, its revision, state and section, then the text. With `--diff`, what changed since the newest verified (or stale) approval instead: `Since ATL-42-r1 approved sha256:3c9a0d41b2e7, now sha256:9f1e...:`, then each line prefixed `  `, `- ` or `+ `; `No approved revision to compare with.` when there is none.
  `diff` is `{ review, from_revision, to_revision, lines: [{ op: " " | "-" | "+", text }] }`, or null.
- **`issue reviews`** (`issue.reviews`, `ReviewList`): the issue, the plan's state and revision, then each review: `ATL-42-r1  approved  verified  dana (terminal)  2026-12-06T10:00:00Z`, its plan revision, reason and problems, then the plan text it reviewed, indented.
  A review that doesn't count says why: `unverified (no seal: not written by ShipFR)`, `unverified (the seal doesn't match: edited or forged)`, `unverified (no key here to check it)`, `stale` or `invalid`.
- **`issue show`** carries `reviews` (`state` and `reviews`): the text adds `Review  Approved` (or the state) after `Plan`, and a `Reviews  <n>` part with one line per review.
  A reviews folder that can't be listed gives none and the warning `reviews.unreadable`.
- **A decision given on this computer whose file is gone** ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-28-a-decision-given-here-outlives-its-file-ship-710)), as after a `git pull`: `issue show`, `issue plan` and `issue reviews` carry `missing` beside `state`, only when there is one, and the warning `review.missing` for each.
  Each has `id`, `uid`, `file`, `decision` (`approved`, `changes_requested` or `reopened`), `plan_revision`, `actor`, `created_at`, `problem` (`missing`, `altered` or `no_key`), `message` and `next`, what a person does now.
  The state holds to a lost change request: text `State  Changes requested (ATL-42-r2: its file is missing here)`. A move that needs `plan_approval` gives the reason `decision_missing`, naming the review.
  `issue approve` and `issue request-changes` say it before they ask, and the new review decides. Off the home branch nothing is named missing.

### Evidence

`issue evidence <ref> --ac <ids> --passed|--failed --source <text>` records evidence on acceptance criteria, and `issue evidence <ref>` reads it ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#evidence), [the rules](../../core/docs/evidence.md)).
A record is its own file, `.shipfr/evidence/<issue ID>-ev<n>.md`, written once; the issue file never changes, and a checked box stays a separate fact.

- **Recording.** `--ac` takes `AC-1,AC-4` or `1,4`; one of `--passed` and `--failed`; `--source` says what produced it, one line. `--artifact` (a path in the project or a URL), `--commit` and `--body-file` are optional. Missing ones are usage errors (exit 2), and so is `--observed` or `--source` without `--ac`.
  A criterion that isn't on the issue, is struck through or is there twice is `not_found` (exit 3, `details.reason` `missing`, `removed` or `duplicate`), and nothing is written.
- **Provenance** is derived, never taken: `self_reported` when you hold the issue's claim (or are its live execution's actor or agent profile), with the execution's ID; `observed` for anyone else. `--observed` as the claim holder is `invalid_input` (exit 2, `details: { field: "observed", reason: "self_reported" }`). Claims that can't be read are `io.failure`, and nothing is written.
  In local mode `observed` means "not recorded by the issue's own worker": anything that runs the CLI can name another actor.
- **`issue evidence --ac ...`** (`issue.evidence`, `EvidenceAdd`): `project`, `issue`, `evidence` (`EvidenceView`) and `criteria`, the evidence of each criterion it covers after it.
  Text: `Recorded evidence on ATL-44  ATL-44-ev1`, then the outcome and provenance (`passed, observed`), criteria, source, artifact, commit, execution, plan, who, the file with its revision, and the project; a self-reported record adds a line saying a gate that asks for observed evidence needs someone else's.
- **`EvidenceView`:** `id`, `uid`, `file`, `criteria` (each `id`, `text_sha256` and `stale`, its reasons), `plan_revision`, `outcome`, `provenance`, `source`, `artifact`, `artifact_sha256`, `execution`, `commit`, `commit_check`, `actor`, `agent`, `via`, `session`, `created_at`, `body`, `valid`, `revision` and `diagnostics`.
  A stale reason is `plan_changed`, `criterion_changed` or `reopened`, worked out on every read. An invalid record counts for no criterion.
- **`commit_check`** sets the record's commit beside the issue's newest Git link commit ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-git-links-in-the-context-pack-and-beside-evidence-ship-3315)): the newest current link that is a merged pull request with a merge commit or a branch with the head it was linked at. It has `link`, `against` (`linked_head` or `merge_commit`), `commit`, `same` and `text` (`made at 4f1e2ab; branch atl-44 was linked at 9d81b07`, `made at 4f1e2ab; PR #812 was merged as 3310adc`); null without a commit or such a link.
  A linked head is never refreshed, so the text says only that the commits differ, never which came first. It is informational: the record still stands. A criterion's `current`, `stale` and `history` entries carry it only when the commits differ, and the text prints it under the criterion's current record, beside each record's `Commit` and after the criterion's line in `issue show`.
- **`issue evidence`** (`issue.evidence-list`, `EvidenceList`): `project`, `issue`, `plan` (its revision), `criteria` and `records` (oldest first). Each of `criteria` (`CriterionEvidence`) has `id`, `text`, `checked`, `removed`, `current` (the newest record that isn't stale for it, or null), `stale` (each with its `reasons`) and `history` (older ones that aren't stale).
  Text: `Evidence of ATL-44  1 of 2 criteria have current evidence that passed`, then each criterion with its box, `passed, observed  ATL-44-ev1  ci: run 812`, `stale  ATL-44-ev2  failed, self-reported: the criterion changed` and `earlier  ...` lines, then every record with its body.
- **`issue show`** carries `evidence` (`criteria` and `records`): the text adds an `Evidence  <n>` part with one line per criterion when there are records.
  An evidence folder that can't be listed gives none and the warning `evidence.unreadable`.

### Requests

`issue ask <ref> <title>` asks a person through ShipFR instead of a terminal prompt, and `request show`, `request list`, `request answer` and `request withdraw` read and resolve requests ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md), [the rules](../../core/docs/requests.md)).
A request is its own file, `.shipfr/requests/<issue ID>-q<n>.md`, and its answer or withdrawal one more beside it, `<request ID>-resolution.md`, sealed with the key in ShipFR's data folder; the issue file never changes.

- **Asking.** With `--option key=label` (two or more, keys lowercase letters, digits and `-`) the request is a `decision`, otherwise a `question`; `--describe key=text` adds an option's description, `--body-file` the context, `--answer-by anyone` lets any actor answer (a person must, by default), and `--to` names who should. `--idempotency-key` makes a repeat return the first request. The asker's live execution on the issue is recorded when the asker holds its claim.
- **Answering.** `request answer <id>` takes `--option <key>` for a decision, and `--text` or `--body-file` for a question's answer or a decision's note. In a terminal (standard input and output, without `--json`) it shows the request and asks `Answer ATL-44-q1 as shown above? Type yes to confirm:`; the answer is then a person's (`via: terminal`). Anything but `yes` or `y` is `invalid_input` (exit 2, `details.field: "confirmation"`). Anywhere else it is sent as `via: cli`, which only an `anyone` request accepts: a person's request is `request.person_required` (exit 5).
  The answer names the request's revision it was made on: the one just shown in a terminal, and `--expected-revision` anywhere else, the `revision` that `request show` gave when you read it. Without it there, the answer is `invalid_input` (exit 2), `details: { field: "request_revision", reason: "revision_required" }`, before anything else is checked, with a hint that gives the commands. A request changed since is `conflict.stale_revision` (exit 4). The asker's name takes an answer only in a terminal, where it is the person's; without one, or with `--json`, it is `request.own_request` (exit 5), whose hint says where a person answers. The first answer wins: any later one is `request.resolved` (exit 4), naming who answered.
- **Withdrawing.** `request withdraw <id> [--reason <text>]` is for the asker, from anywhere, or for a person in a terminal, who dismisses it; anyone else is `request.person_required`. It takes `--expected-revision` as an answer does, and is refused without it in the same way.
- **Waiting.** `issue ask --wait <seconds>` and `request show <id> --wait <seconds>` (0 to 3600) read the request again every second until it is answered or withdrawn, then exit 0 with it; when the time runs out first they exit **7** with the request still `pending` (the envelope is `ok: true`). A `--wait` that isn't a whole number up to 3600 is exit 2. Waiting never signals or starts anything: it only reads.
- **Waiting executions.** While a request the asker's live execution asked is pending, the execution is `waiting`, and its `blocker` is the request's title unless its last entry has a Blocker or Open input ([executions](#executions)).
- **`issue ask`** (`issue.ask`, `RequestAsk`): `project` and `request` (`RequestView`). Text: `Asked on ATL-44  ATL-44-q1`, then the title, kind, options, who answers, `to`, the execution, the state, the file with its revision, the project, and how to read the answer; after `--wait` brought an answer or a withdrawal, the request as `request show` prints it.
- **`request show`** (`request.show`, `RequestShow`): the request with its options (the chosen one starred, unless the request changed since), its context, then its answer (`Answered: a (4660)`, who, when, the file and the note) or that it waits. When an agent asked under the person's own name, who answered reads `dana (terminal), a person's answer`, here and in `issue show`. An unknown request is `not_found.request` (exit 3).
- **`request list`** (`request.list`, `RequestList`): one line a request, newest first: `ID  STATE  KIND  ASKED BY  ASKED AT  TITLE`. `--state` is `pending` (the default), `answered`, `withdrawn` or `all`; `--issue` keeps one issue's.
- **`request answer`, `request withdraw`** (`request.answer`, `request.withdraw`, `RequestResolve`): the request as it stands after, with its resolution.
- **`inbox`** (`inbox`, `Inbox`): the requests across every registered project but the archived ones, through the service (`--project` reads one). Pending ones newest first by when they were asked; with `--resolved`, those answered or withdrawn in the last 14 days (`INBOX_RESOLVED_DAYS`), latest first. `--for <name>` keeps those whose `to` is the name, ignoring case; a request with no `to` shows only without it.
  `Inbox` has `items` (each `project`, `request` (`RequestView`) and `execution`: `running` or `waiting` while the execution a pending request was asked from is live, `ended` once it isn't, null for a resolved one or one that names no execution), `resolved`, `for` (the name, or null) and `unavailable` (each `project` and `message`): a project ShipFR can't read, or whose requests failed to read, is named there and the rest listed. The project `--project` names failing to read is the command's failure.
  Text: `PROJECT  ID  KIND  ASKED BY  TO  SINCE  EXECUTION  TITLE`, then how to answer; with `--resolved`, `PROJECT  ID  KIND  STATE  BY  AT  TITLE`. A project it can't read is a line before the table, `<key> isn't listed: <why>` (its folder when it has no key), and an empty inbox says `No requests are waiting.` (`for <name>` when given).
- **`issue show`, `execution show` and `execution resume`** carry `requests` (`RequestView[]`, newest first): every pending request of the issue, and those resolved since the issue's execution before the live one started (`issue show`) or before the shown one (`execution show`, `execution resume`), so an answer given between two sessions reaches the next; every request when none runs or none came before it. A requests folder that can't be read leaves `requests` out, with the warning `requests.unreadable`. The text ends with `Requests  1 pending`, one line a request (`ATL-44-q2  pending  <title>  asked by claude-1`), the answer's first line under an answered one (`eight (8 digits): Harder to guess.  by jo (terminal)`), and `Read one: shipfr request show <id>`.
- **`RequestView`:** `id`, `uid`, `file`, `issue` (`id`, `uid`), `kind`, `title`, `body`, `options` (each `key`, `label`, `description`), `answer_by`, `to`, `execution`, `actor`, `agent`, `via`, `session`, `created_at`, `state` (`pending`, `answered` or `withdrawn`), `resolution`, `valid`, `revision` and `diagnostics`.
  `resolution` (`ResolutionView`, or null) has `id`, `uid`, `file`, `outcome` (`answered` or `withdrawn`), `option`, `option_label`, `request_revision`, `request_changed`, `actor`, `agent`, `via`, `session`, `created_at`, `body`, `counts`, `fault`, `revision` and `diagnostics`.
  A request edited after its resolution keeps it, with `request_changed: true`, `option_label` null (the `option` key stays) and the warning `request.changed_since_answer`, which `request show` prints under the answer. Line endings alone are no edit.
  The text never shows today's label of an option as the choice: a changed request is `answered, changed since` (or `withdrawn, changed since`) in `request show`, `request list`, `inbox --resolved`, `issue show` and `execution show`, with `a, as it read then` for the choice. `context` says it in the request and as the warning, and its JSON form has `request_changed` in the request's `resolution`.
  A resolution that doesn't count (`fault` `invalid`, `no_seal`, `bad_seal`, `no_key`, `own_request`, `not_a_person` or `bad_answer`) leaves the request `pending`. An invalid one shows its errors (a `request_uid` or `issue_uid` naming another request or issue is `validation.bad_value` on that key), and any other fault the note `request.resolution_ignored`. ShipFR never removes it, so a later answer is `request.resolved` until a person removes the file by hand.

### Controls

`execution cancel <ref>` and `execution retry <ref>` ask an attempt's runner to stop it or start it again, and `control list`, `control show` and `control ack` read and answer those controls ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md), [the rules](../../core/docs/controls.md)).
A control is its own file, `.shipfr/controls/<execution ID>-c<n>.md`, and its acknowledgement one more beside it, `<control ID>-ack.md`; the execution file never changes, and ShipFR never starts, signals or stops a process.

- **Asking.** `<ref>` is an execution ID (`ATL-44-e1`, any case) or UID, or an issue for its live attempt (a retry: else its latest). `--reason` says why, `--idempotency-key` makes a repeat return the first control, `--actor` names who asks. A cancel of an ended attempt is `execution.ended` (exit 4); a cancel while `runtime.sqlite` can't be read is `store.runtime_invalid` (exit 6), since ShipFR can't tell whether the attempt still runs; a second open control of the same kind is `conflict.control_pending` (exit 4), naming it.
- **`execution cancel`, `execution retry`** (`execution.cancel`, `execution.retry`, `ControlCreate`): `project`, `issue` and `control` (`ControlView`). Text: `Asked to cancel ATL-44-e1  ATL-44-e1-c1`, the issue, the state, the runner, the file, the project, and what happens next: a runner that doesn't list the kind, or no runner, shows `unsupported` at once.
- **`control list`** (`control.list`, `ControlList`): one line a control, newest first: `ID  KIND  STATE  RUNNER  ASKED BY  ASKED AT`. `--issue`, `--execution`, `--pending` or `--state` (`pending`, `unsupported`, `accepted`, `refused`, `withdrawn`, `done`, `blocked`, `unverified` or `all`, comma-separated) narrow it; ASKED BY is `unknown` for an unverified one; every state by default. A blocked one's STATE is `blocked (<reason>)`, and it matches `blocked` and the state it is in underneath, so `--pending` lists blocked unanswered controls too.
- **`control list --runner <name> [--instance <id>] [--since <time>]`**: a runner checking in. The list keeps to that runner's attempts (with `--instance`, those that name the instance or none), and `data.runner` (`RunnerControls`) has `name`, `instance`, `checked_in_at`, `previous_check_in` (null on the first), `since`, `recorded` and five groups: `to_answer` (pending controls, blocked ones too), `to_start` (accepted retries, blocked ones too, each `{ control, dispatch_key }`: start the next attempt with `--dispatch-key <key>` and `--retry-of`), `to_stop` (`RunnerStop`: `issue`, `execution` (`uid`, `id`), `state`, `reason` (`revoked`, `expired`, `reset` or `issue_closed`) and `ended_at`; attempts that ended so since `since`, from a few seconds before it, or live on a closed issue), `blocked` and `unverified` (controls this machine can't verify, shown as `Unverified` when there are any: a runner does nothing about them). Without `--issue` or `--execution`, a list that succeeds records the check-in in `runtime.sqlite` (`recorded: true`); a kept or failed one records nothing. `--since` (an ISO 8601 date-time with its zone, the `checked_in_at` of the last answer acted on) gives an answer lost on the way again; without it, `since` is the previous check-in. Text: `Checked in as herdr` (`Looked as herdr` when not recorded), the previous check-in, then each group with what to do, `none` when empty. `--instance` or `--since` without `--runner` is a usage error.
- **`control show <id>`** (`control.show`, `ControlShow`): the control with its attempt, runner, asker, reason, its acknowledgement (who, the runner, when, the file and why) and what its state means. An unverified one says `Asked by  unknown; the file says dana (web)`, with the file's text under a line that says so and the command to ask again here. An unknown control is `not_found.control` (exit 3).
- **`control ack <id>`** (`control.ack`, `ControlAck`): `--accept`, `--refuse --reason <text>`, or `--withdraw`, one of them; `--runner <name>` names the runner answering. The first acknowledgement wins: a later one is `control.acknowledged` (exit 4), naming it. A withdrawal is the asker's, or a person's in a terminal (standard input and output, without `--json`, sent as `via: terminal`); anyone else's is `control.person_required` (exit 5). Prints the control as it stands after.
- **`issue release --control <id>`** names the cancel or retry the release answers: the attempt's `## Ended` entry gets `- Control: <id>`. A control of another attempt, or one already refused or withdrawn, is `invalid_input` (exit 2) and nothing is released. On a paused project it is the pause's error, `conflict.branch_switched` (exit 4) with `details.field: "control"`, and nothing is released: release without `--control` to end the claim.
- **States:** `pending` (no acknowledgement, the runner lists the kind), `unsupported` (it doesn't, or there is no runner), `accepted`, `refused`, `withdrawn`, and `done`: a cancel whose attempt ended after it was asked, a retry whose ID an attempt took as its `dispatch_key` (`retried_by` names it). `blocked`: pending or accepted, not done, with `blocked_reason` `issue_closed` or `issue_blocked` (a retry whose issue is closed or marked blocked), `claim_held` (a retry whose issue someone else claimed), `live_attempt` (another attempt runs on it), `stalled` (accepted longer ago than the lease, 60 minutes by default) or `runner_unseen` (pending that long, and the runner not seen since); `control show` says what to do about each. `unverified`: this machine can't tell who asked ([why](../../core/docs/controls.md#unverified-controls)), so nobody acts on it; `--withdraw` in a terminal dismisses it.
- **The warning `execution.control_pending`**: on `issue claim` and `issue renew` by the holder, `execution progress`, `execution handoff`, `execution resume` and `issue context` with a holder, one per control on the caller's live attempt that has no acknowledgement that counts; `details` (`ControlPendingDetails`) has `id`, `kind`, `execution`, `reason`, `actor`, `agent` and `via`, and `missing` when the control's file is gone or altered. An unverified control gives **`execution.control_unverified`** instead, whose message names only the file; `details` (`ControlUnverifiedDetails`) has `id`, `file`, `kind`, `execution`, `unverified` and `from_file`. `execution show` and `execution resume` carry the attempt's controls as `controls` (`ControlView[]`), left out when it has none; their text lists them under `Controls, newest first`.
- **A control given on this computer whose file is gone or altered** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-control-given-here-outlives-its-file-ship-749)), as after a `git pull`: it still asks, and an answer given here still counts. `missing` on the control or its `ack` is `missing`, `altered` or `no_key`; `reason` (`body`) is null, and `from_file` has what an altered file says. While it is open, its `diagnostics` have the warning `control.missing`, which names the command that withdraws it. Text: `(missing here)`, `(altered)` or `(no key here to check it)` after the file. Once it is over and has no file, `control list` and `execution show` leave it out, and `control show` still finds it. A start with the key of a retry that was already started, whose attempt's file is gone, is `not_found.execution` (exit 3), with `details.ref` and `details.dispatch_key`.
- **`ControlView`:** `id`, `uid`, `file`, `issue` (`id`, `uid`), `execution` (`id`, `uid`), `kind`, `actor`, `agent`, `via`, `session`, `created_at`, `reason`, `state`, `runner` (`name`, `supports`, `here`, or null), `retried_by`, `ack`, `valid`, `revision` and `diagnostics`, `blocked_reason` (null unless `blocked`), `over` (whether it would move nobody any more: done, refused, withdrawn, or an unverified one [that is over](../../core/docs/controls.md#unverified-controls)), and `unverified` (`no_seal`, `bad_seal`, `no_key` or `copied`, else null) with `from_file` (what an unverified file says: `actor`, `agent`, `via`, `session`, `runner` and `text`; null for a verified one, and an unverified one's own `actor`, `agent`, `via`, `session` and `reason` are null).
  `ack` (`ControlAckView`, or null) has `id`, `uid`, `file`, `outcome`, `runner`, `actor`, `agent`, `via`, `session`, `created_at`, `body`, `counts`, `revision`, `diagnostics`, `unverified` and `from_file`. One that doesn't count (it isn't verified here, breaks the format, names another control, refuses without a reason, or withdraws as neither the asker nor a person) carries the note `control.ack_ignored`, and the control reads as unanswered.

## Milestones

Milestones group a project's issues (ADR 0017): files in `.shipfr/milestones/`, which an issue names with `milestone_uid` ([rules](../../core/docs/milestones.md)).

- `milestone list` (`MilestoneList`): `project`, `milestones` in the project's order of them, `total` and the workflow's `states`.
  Each row (`MilestoneSummary`) has `uid`, `id`, `title`, `status` (`open` or `done`), `due`, `rank` (null when never ranked), `file`, `state`, `valid`, `diagnostics`, `revision`, `updated_at` and `progress`:
  `{ "done", "open", "total", "canceled", "by_status" }`, where `total` counts its issues not `canceled` and `done` those in a `done` state.
  Text output: `m-1  open  1/3 done  2026-12-20  Email sign-in`; a done milestone with open issues adds the count (`1/2 done, 1 open issue`), since done is a person's call.
- `milestone show` (`MilestoneShow`): `project`, `milestone` (the summary with `project_uid`, `created_at` and `body`), `issues` (`issue list` rows, by state in workflow order, then readable ID) and `states`. Text output groups the issues under each state's label with its count.
- `milestone create` (`MilestoneCreate`): `project` and the new `milestone`.
- `milestone edit` (`MilestoneEdit`): `project`, `milestone` after it, `change` (`replaced` or `unchanged`), `changes` (`{ "field", "previous", "value" }` for `title`, `status`, `due` and `body`), `previous_revision` and `revision`.
- `milestone rank <ref>` (`MilestoneRank`) puts a milestone in the project's order of them, which `milestone list` follows ([rules](../../core/docs/order.md#milestones)); one never ranked sorts at the number in its ID, and a done one keeps its place.
  It takes the same flags, writes the same one line and answers the same keys as [`issue rank`](#putting-issues-in-order), with `milestone` in place of `issue`. An unknown anchor is `not_found.milestone` (exit 3).
  `milestone show` prints `Rank` when it has one, and a bad hand-written value is the warning `rank.invalid`.
- `issue list --milestone m-1` keeps the issues filed under it, and `data.milestone_filter` is `{ "uid", "id" }`; `issues` holds the issues kept and `total` every issue file, so text output ends with `2 of 5 issues (milestone m-1)`, as `--parent` does.
  `issue edit --milestone` and `--no-milestone` change `milestone_uid`, shown in `changes` as that field.

## Epics

Epics group the issues of one larger piece of work ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#epics-ship-156-calls-1-to-3)): files in `.shipfr/epics/`, which an issue names with `epic_uid` ([rules](../../core/docs/epics.md)).

- `epic list` (`EpicList`): `project`, `epics`, `total` and the workflow's `states`.
  Each row (`EpicSummary`) has `uid`, `id`, `title`, `status` (`open`, `done` or `canceled`), `due`, `file`, `state`, `valid`, `diagnostics`, `revision`, `updated_at` and `progress`, as a milestone's: `done` out of `total`, the issues not canceled.
  Text output: `epic-1  open  1/3 done  2026-12-20  Sign in`; a done or canceled epic with open issues adds the count (`0/1 done, 1 open issue`), since closing it is a person's call. An invalid file shows `(invalid)` after its title, and `epic show` lists its problems.
- `epic show` (`EpicShow`): `project`, `epic` (the summary with `project_uid`, `created_at` and `body`), `issues` (`issue list` rows, by state in workflow order, then readable ID) and `states`.
- `epic create` (`EpicCreate`): `project` and the new `epic`, `epic-<n+1>`. `--status`, `--due`, `--body-file` and `--idempotency-key` as for milestones.
- `epic edit` (`EpicEdit`): `project`, `epic` after it, `change` (`replaced` or `unchanged`), `changes` (`{ "field", "previous", "value" }` for `title`, `status`, `due` and `body`), `previous_revision` and `revision`. `--no-due` clears the due date. An invalid file is `validation.failed` and is not written.
- `issue list --epic epic-1` keeps the issues in it, with `data.epic_filter` `{ "uid", "id" }`; `--epic none` keeps the issues in no epic, with `epic_filter: "none"`. Text output ends with `(epic epic-1)` or `(in no epic)`.
- `issue edit --epic` and `--no-epic` change `epic_uid`, shown in `changes` as that field. `issue create --epic <ref>` puts the new issue in an epic and `--no-epic` in none; with neither, a child is in its parent's epic.
- `context <ref>` names the issue's epic: `- Epic: epic-1 Sign in (open)` in the issue section, and `epic` in `sections.issue`.

## Cycles

Cycles are optional spans of dates a team plans issues into ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#cycles-ship-157-call-4)): files in `.shipfr/cycles/`, which an issue names with `cycle_uid` ([rules](../../core/docs/cycles.md)). A project without one answers every other command as before.

- `cycle list` (`CycleList`): `project`, `cycles` (by `starts`), `total`, `today` (the local date the phases come from) and the workflow's `states`.
  Each row (`CycleSummary`) has `uid`, `id`, `title`, `name` (the title, or `Cycle 12`), `starts`, `ends`, `phase` (`upcoming`, `current` or `past`), `days`, `days_left` (current only), `starts_in` (upcoming only), `file`, `state`, `valid`, `diagnostics`, `revision`, `updated_at` and `progress`, as a milestone's.
  Text output: `cycle-2  2026-11-29 to 2026-12-12  current, 14 days left  0/2 done  Sprint 2`, then `Today is 2026-11-29.`; without cycles, `No cycles: they are optional.` A hand-made overlap adds `(overlaps)`.
- `cycle show <ref>` (`CycleShow`): `project`, `cycle` (the summary with `project_uid`, `created_at` and `body`), `issues` (`issue list` rows, by state in workflow order, then readable ID), `today` and `states`. The ref is an ID, a UID, `current` or `next`.
- `cycle create` (`CycleCreate`): `project` and the new `cycle`, `cycle-<n+1>`. A date left out follows the latest cycle; the first needs both (`invalid_input`, exit 2). Dates sharing a day with another cycle are `cycle.overlap` (exit 4, `details.cycle`), and nothing is written.
- `cycle edit` (`CycleEdit`): `project`, `cycle` after it, `change` (`replaced` or `unchanged`), `changes` (`{ "field", "previous", "value" }` for `title`, `starts`, `ends` and `body`), `previous_revision` and `revision`. `--no-title` removes the title. An overlap is refused as on create, and an invalid file is `validation.failed`; neither is written.
- `cycle move-unfinished <ref>` (`CycleMoveUnfinished`): `project`, `from` and `to` (each a `CycleLink`), `dry_run`, `issues` (each `{ "issue", "result", "revision", "error" }`, `result` `changed`, `unchanged` or `failed`) and `counts`. Every issue of `from` in neither a `done` nor a `canceled` category is its own `issue edit`, so one that fails (a claim, a stale revision) stays and the others move. `--to` defaults to the first cycle starting after `from` ends, and an invalid one is refused before any issue (`validation.failed`); moving into a past cycle is allowed, with the warning `cycle.past`. `--dry-run` writes nothing. When any issue failed, the command exits 1 with the whole result still printed and in `--json` (`ok: true`). With `--idempotency-key`, running it again returns the first run's result, every issue included, with `idempotency.replayed`. Text output: one line an issue (`ATL-42  Add email sign-in  moved`), then `Moved 1, 0 already there, 0 failed.`
- `issue list --cycle cycle-1` keeps the issues in it, with `data.cycle_filter` `{ "uid", "id" }` and `data.cycle_filters` `[{ "uid", "id" }]` (every value, when `--cycle` is repeated); `--cycle current` and `next` name one by today's date, and `--cycle none` keeps the issues in no cycle, with `cycle_filter: "none"`. A cycle file with problems still filters: its diagnostics are `meta.warnings`, each message naming the file.
- `issue edit --cycle` and `--no-cycle` change `cycle_uid`, shown in `changes` as that field. `issue create --cycle <ref>` puts the new issue in a cycle; a child isn't put in its parent's. `issue show` names the cycle (`cycle` with its dates and phase).

## Bulk edits

`issue bulk` applies one change to many issues, each its own revision-checked `issue edit` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#bulk-edits-ship-151-call-10), [rules](../../core/docs/bulk.md)).

- **The issues:** readable IDs (`issue bulk ATL-42 ATL-43 WEB-7`, each in its own project) or `--where field=values`, repeated to combine: `status`, `label`, `assignee`, `delegate`, `type`, `priority`, `parent`, `milestone`, `epic`, `cycle` and `release` take comma-separated values (`none` for none), `blocked` and `claimed` take `yes` or `no`. `--where` reads the current project, as `issue list` does; no issue found prints `No issue matches --where; nothing to change.` and exits 0.
- **The change:** `issue edit`'s flags for status, priority, assignee, delegate, labels, type, milestone, epic, cycle and release, with their `--no-` and `--clear` forms; any other is a usage error.
- **Preview, then apply.** It always runs a dry run first. With `--dry-run` it prints that and stops. Otherwise, on a terminal it prints the preview and asks `Apply to N issues? [y/N]`; without a terminal, or with `--json`, it needs `--yes`, and exits 2 writing nothing without it. It then sends only the issues the preview says would change, at the revision and project the preview read, so an issue changed in between fails alone with `conflict.stale_revision`.
- **`--json`** (`IssueBulkEdit`): `dry_run`, `change`, `items` (each `{ "ref", "project", "issue", "result", "revision", "error", "warnings" }`, `result` `changed`, `unchanged`, `failed` or `not_reached`), `projects` (each `{ "project", "changed", "unchanged", "failed", "not_reached" }`) and `counts`.
- **Text output:** the change, then each project with a line per issue (its warnings indented under it, such as `warning: idempotency.replayed: ...` on a resend) and a count line, then the totals:

  ```text
  Changed: priority low

  ATL  Atlas  ~/dev/atlas
    ATL-42  Add email sign-in  changed
    ATL-43  Show trip dates in the header  failed: conflict.claim_held: ATL-43 is claimed by agent-a until ...
    ATL: 1 changed, 0 already so, 1 failed

  In all: 1 changed, 0 already so, 1 failed.
  ```

- **Exit code:** 1 when any issue failed, with every line still printed and `ok: true` in `--json`; 5 for more than `limits.bulk_items` issues (`limit.exceeded`); 2 for a usage error.
- **`--idempotency-key`** keys each issue's edit `<key>:<issue UID>`. Running the same command again after a lost answer or a kill changes each issue at most once: one already changed is previewed as `already so` and not sent.

## Releases

Releases record what shipped ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md)): files in `.shipfr/releases/`, which an issue names with `release_uid` ([rules](../../core/docs/releases.md)).

- `release list` (`ReleaseList`): `project`, `releases`, `total` and the workflow's `states`.
  Each row (`ReleaseSummary`) has `uid`, `id`, `version`, `title`, `status` (`planned`, `released` or `rolled_back`), `due`, `released_at`, `file`, `state`, `valid`, `diagnostics`, `revision`, `updated_at`, `progress` (`done` out of `total`, the issues filed in it and not canceled) and `shipped_count`.
  Text output: `release-1  0.12.0  planned  1/3 done  2026-12-20`; a shipped release shows `2 issues shipped` and its release date.
- `release show` (`ReleaseShow`): `project`, `release` (the summary with `project_uid`, `created_at`, `source` (`{ "repository", "commit" }` or null), `tag`, `url`, `shipped` (the frozen UIDs), `rolled_back_at`, `rollback_reason` and `body`), `issues` (`issue list` rows of the issues filed in it, by state in workflow order), `shipped` and `states`.
  `shipped` is each frozen UID with the issue it names now (`{ "uid", "issue" }`, `issue` null when no issue has it any more), so a reopened issue shows it shipped and is open again.
- `release create <version>` (`ReleaseCreate`): `project` and the new `release`, `release-<n+1>`, planned. `--title`, `--due`, `--tag` (the Git tag, recorded and never created), `--url`, `--body-file` and `--idempotency-key`.
  The version is the argument because `--version` is the root's. A version another release has, or one that reads as an ID or a UID, is refused.
- `release edit` (`ReleaseEdit`): `project`, `release` after it, `change`, `changes`, `previous_revision` and `revision`, as for epics.
  `--new-version`, `--title`, `--due`, `--tag` and `--url`, each but the version with a `--no-` form that clears it, and `--body-file`. What a ship freezes is not editable, and the version changes only while the release is planned (`release.wrong_status` after, with `details.field: "version"`).
- `release ship <ref>` (`ReleaseEdit`, command `release.ship`): moves a planned release to released, writing `shipped` (its done issues), `released_at` and `source` in one write, with `data.ship` saying what it did.
  The source is `--commit` (a full hash) or the bound checkout's HEAD; with several bindings `--repository <key>` picks one; a project with no binding ships without a source, and refuses `--commit`. `data.ship.source_from` is `given`, `checkout` or `none`.
  An open issue (neither done nor canceled) refuses the ship with `release.open_issues` and each one in `details.issues`, unless `--leave-out` first takes every open issue out of the release or `--move-open-to <release>` first files each in another planned release. Each of those edits is the issue's own write, listed in `data.ship.open` with its `result` (`changed`, `unchanged` or `failed`, with the `error`) and `moved_to`, those a first attempt with the same key made included; one that failed refuses the ship.
  Those edits run only once every other check of the ship passes, so a ship refused for its file, revision, status or source changes no issue; one that fails after them lists them in `details.open`.
  A `shipped` list or `source` written by hand before is replaced, or set to `null` when this ship has none.
  Canceled issues are left out of `shipped` and named in `data.ship.canceled`.
  When the body is empty, the ship writes the notes in the same write: the shipped issues under `### Added` (type `feature`), `### Fixed` (`bug`) and `### Changed` (any other type and none), as `- <title> (<ID>)`; `changes` then ends with `body`, and the text output shows `Notes  N lines`. A body people wrote is kept.
- `release rollback <ref> --reason <text>` (`ReleaseEdit`, command `release.rollback`): moves a released release to rolled back and records `rolled_back_at` and the reason. No issue file changes. Without `--reason` it is a usage error (exit 2).
- Any other status move is `release.wrong_status`.
- `release notes <ref>` (`ReleaseNotes`, command `release.notes`): `project`, `release`, `notes` (the body as written), `generated` (the notes regenerated from the issues it shipped, each as it is now; null for a planned release or one that shipped no issue) and `diff` (`{ "op": " " | "-" | "+", "text" }` per line, from `notes` to `generated`). Text output is the notes alone, so they pipe; with none, a line saying so.
  `--regenerate` replaces the notes with `generated` after showing the diff: on a terminal it asks `Replace the notes of 0.12.0 with the ones above? [y/N]` (not `y` is `invalid_input`, exit 2, nothing written); off a terminal or with `--json`, `--yes` is needed (a usage error, exit 2, without it). `--dry-run` shows the diff (`ReleaseNotes` with `--json`) and writes nothing. The write checks the revision shown (or `--expected-revision`) and answers `ReleaseEdit`; notes that already match are `unchanged`, without a question. A planned release is `release.wrong_status` (exit 4); one that shipped no issue is `invalid_input` (exit 2) and its body is kept. Run again with the same `--idempotency-key` after a lost answer, it prints the first result. `--yes`, `--dry-run`, `--expected-revision` and `--idempotency-key` go only with `--regenerate`.
- `release changelog` (`ReleaseChangelog`, command `release.changelog`): `project`, `markdown` and `releases` (`uid`, `id`, `version`, `status`, `released_at`, in the changelog's order). Text output is the Markdown: the marker line `<!-- shipfr release changelog -->`, `# Changelog`, then each released and rolled-back release newest first, `## 0.12.0 (2026-12-19)` with ` (rolled back)` after a rolled-back one, and its notes. Planned releases are left out.
  `--output <file>` writes it to a new file, or replaces one whose first line is the marker, whole or not at all; `--json` then adds `output`, the absolute path, and the text output says `Wrote <path>: the changelog of N releases.` Any other file there is `changelog.not_generated` (exit 4, `details.path` and `details.marker`) and left as it is.
- `issue list --release <ref>` keeps the issues filed in it, with `data.release_filter` `{ "uid", "id" }`; `--release none` keeps those in none, with `release_filter: "none"`. Text output ends with `(release release-1)` or `(in no release)`.
- `issue create --release <ref>` and `issue edit --release` or `--no-release` change `release_uid`, shown in `changes` as that field. Only a planned release takes an issue: one that shipped or rolled back is `release.wrong_status`.
- `issue show` adds `release` (`{ "uid", "resolved", "id", "version", "title", "status" }`) when the issue names one, and `shipped_in`, each release whose frozen list has it (`uid`, `id`, `version`, `status`, `released_at`), when any does.
  Text output: `Release  0.13.0  (release-2, planned)` and `Shipped in  0.12.0`, with `, reopened` when the issue is open again and `(rolled back)` after a rolled-back release.

## Saved views

Saved views are named issue queries ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-saved-views-as-built-ship-33711)): files in `.shipfr/views/view-<n>-<slug>.md` that hold a query, never issues ([rules](../../core/docs/views.md)).
A view is found by its ID (`view-1`, any case) or UID.

- `view list` (`ViewList`): `project`, `views` and `total`. Each row (`ViewSummary`) has `uid`, `id`, `name`, `query` (its known fields, as it runs, or null; a key ShipFR doesn't know is a `view.unknown_query_key` warning in `diagnostics`), `sort`, `direction`, `layout` (`list` or `board`), `file`, `state`, `valid`, `diagnostics`, `revision` and `updated_at`.
  Text output: ID, NAME, QUERY (as the flags read: `status todo, review; label web; not blocked`, or `every issue`) and SORT; with none, a line saying how to save one.
- `view show <ref>` (`ViewShow`): `project` and `view`, the summary with `project_uid`, `created_at` and `body`. Text output ends with `Run it with \`shipfr issue list --view view-1\`.`
- `view save --name <name>` (`ViewSave`): `project` and the new `view`, `view-<n+1>`. The query is `issue list`'s filter flags (`--status`, `--blocked`/`--no-blocked`, `--claimed`/`--no-claimed`, `--parent`, `--milestone`, `--epic`, `--cycle`, `--release`, `--priority`, `--label`, `--assignee`, `--delegate`, `--type`), checked as `issue list` checks them but kept as written; with `--sort`, `--direction`, `--layout`, `--body-file` and `--idempotency-key`.
- `view edit <ref>` (`ViewEdit`): `project`, `view` after it, `change` (`replaced` or `unchanged`), `changes` (`{ "field", "previous", "value" }`, `field` one of `name`, `query`, `sort`, `direction`, `layout` and `body`), `previous_revision` and `revision`.
  A filter flag replaces that field of the view's query and keeps the others, `--drop <field>` (repeated, or `all`) takes fields out, and the whole query is written at the revision read (or `--expected-revision`); a key ShipFR doesn't know stays. `--sort manual` clears the order; `--no-direction` and `--no-layout` clear those. Without a change it is a usage error (exit 2).
  A view changed since is `conflict.stale_revision` (exit 4); a query holding a comment, an anchor or a deeper value, or an unknown key ShipFR can't write back as it is (`details.key`, such as `query.x.y`), is `edit.refused` (exit 5) and the file stays as it is.
  Run again with the same `--idempotency-key` after a lost answer, it reads the view again and prints the first result, with `idempotency.replayed`.
- `view remove <ref>` (`ViewRemove`, `change: "removed"`): deletes only the view's file, checked against `--expected-revision`, which it needs (from `view show`; without it, `invalid_input`, exit 2). Text output: `Deleted .shipfr/views/view-1-todo-work.md; no issue changed.`
- `issue list --view <ref>` runs the view: its query, then any filter flag given, which only narrows it; `--sort` replaces its order and `--direction` alone turns it.
  `data.view` (`IssueListView`) is `{ "uid", "id", "name", "query", "revision" }`, the query as it ran; the `*_filter(s)` fields name only the flags given. Text output starts with `View view-1  Todo work  status todo` and counts the issues shown, naming the view's filters as the flags that ask for them would, each before the same flag's: `1 of 5 issues (To Do) (labelled web)`.
  An unknown view is `not_found.view` (exit 3). An unknown query key is the warning `view.unknown_query_key` and the view runs without it; an invalid view is `validation.failed` (exit 5) and never runs.
- A view written by ShipFR or changed in `.shipfr/views/` outside it gives a `project.edited` event with `fields: ["views"]`. A folder that can't be read is the warning `views.unreadable`.

## Workflows

`workflow show`, `workflow validate [workflow]` and `workflow use <workflow>` ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#the-descriptors-workflow-key)) read and choose the project's workflow: the descriptor's `workflow` value.
None (or `null`) is the simple preset, as before workflows; `simple` and `software` are the presets; `<name>.md` is `.shipfr/workflows/<name>.md`.
Issue statuses are the workflow's state slugs: `issue create`, `issue edit --status` and `issue list --status` take a slug or label of the project's states (another is `invalid_input`, exit 2, listing them in the message and `details.states`), a new issue starts in the first state,
and `IssueList` and `IssueShow` carry `states` so lists show labels.

`workflow show` and `workflow validate` answer `WorkflowView`:

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "workflow": "delivery.md", "source": "file", "file": ".shipfr/workflows/delivery.md",
  "revision": "sha256:9c2e...", "descriptor_revision": "sha256:3f1b...", "valid": true,
  "name": "Atlas delivery", "description": null,
  "states": [
    { "slug": "in_progress", "label": "In Progress", "category": "started", "order": 3,
      "next": ["review", "ready", "canceled"], "requires": ["claim", "prerequisites"] }
  ],
  "definition_of_done": ["Tests cover the change"],
  "diagnostics": [], "body": "For people only.\n"
}
```

- `source` is `preset`, `file`, or `null` for a value that names neither. `revision` is the workflow file's; `descriptor_revision` is what `workflow use --expected-revision` checks.
- **Invalid workflow.** A value that is neither a preset nor `<name>.md`, a missing or unreadable file, or a file with errors makes the workflow invalid: `valid: false`, no states, and `diagnostics` with `workflow.invalid` first (on the descriptor's `workflow` line), then the file's own.
  `workflow validate` then exits 5 with `workflow.invalid` and the diagnostics in `details`.
  While it is invalid every issue write (`issue create`, `issue edit`, `issue block` and the rest) is refused with `workflow.invalid` (exit 5); reads, with statuses checked only for form, and descriptor writes (`workflow use`, `doc mount`) go on.
- **Data only.** A key a workflow file or state doesn't define is kept as written and reported as a `metadata.unknown_key` note; a key that looks like a hook or a command is no different, and nothing it names is ever run. `checks`, `approvals` and `evidence` are reserved and kept without a note.
- **`workflow use`** writes only the `workflow` value in `.shipfr/project.md` (replaced in place, or inserted before the closing `---`), under the project lock, journaled, with `--expected-revision` and `--idempotency-key`,
  and answers `WorkflowUse` (`change` `switched` or `unchanged`, `previous`, `moved`, the new `workflow` view, `previous_revision`, `revision`).
  Naming the workflow already in use writes nothing.
  A target that is itself invalid is `workflow.invalid` and nothing is written.
- While any issue's status isn't a state of the target, `workflow use` is refused with `workflow.unmapped_status` (exit 4): the message names the statuses, `details.issues` lists each issue (`uid`, `id`, `title`, `status`, `file`) and the hint gives `--map <status>=<state>`. Nothing is written.
- `--map OLD=NEW` (repeated; `NEW` a slug or label of the target) moves every issue with status `OLD` first: each issue's status line is its own journaled write, claim-fenced as `issue edit --status` is (`--actor`), and listed in `moved` (`uid`, `id`, `file`, `from`, `to`, `revision`).
  Every issue to move is checked (errors, claims, interrupted writes) before any is written.
  Then the descriptor is written.
  A run stopped between the two is completed by running it again.

## Moving an issue

`issue move <ref> --to <state>` and `issue edit --status` ([ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#moves-and-gates), [the rule](../../core/docs/moves.md)) move an issue only along its workflow:
the target must be in the current state's `next`, and the gates of the state entered must hold (`claim`: the actor's live claim; `prerequisites`: every `blocked_by` issue done or canceled; `acceptance_criteria` and `definition_of_done`: every item checked).
The simple preset has none of these.
Moving to the current state writes and checks nothing.
`issue move` is an `issue edit` of the status only (`command` `issue.move`), with `--expected-revision`, `--idempotency-key` and `--actor`.

- **Moved:** `IssueEdit` with `move`: `{ "from", "to", "check": false, "override": null }`. Text: `issue move` prints `Moved from Ready to In Progress.` and the revision; `issue edit --status` prints its usual field list.
- **Refused:** `workflow.transition_refused` (exit 5), nothing written.
  `details` has `issue`, `file`, `from`, `to`, `labels` (`{ from, to }`) and `reasons`: **every** reason, each with a `code` (`transition`, `claim`, `prerequisites`, `acceptance_criteria`, `definition_of_done`, `plan_approval`, `evidence`, `observed_evidence`),
  a `message` and its facts (`next` for a transition; `uid`, `id`, `status`, `category` for a prerequisite; `id` and `text` for an item;
  `problem`, the plan's `state`, `review` and `unverified` for `plan_approval`; `problem`, `id`, `text`, `evidence` and `stale` for the evidence gates).
  The completion gates' messages name the criterion, review or evidence record and why, such as `The plan changed since dana approved it (ATL-44-r2)`, `AC-2's evidence ATL-44-ev1 is stale: the plan changed` or `AC-1 has only self-reported evidence (ATL-44-ev3)`.
  Text prints one reason a line:

```
error: ATL-44 can't move from In Progress to Review (workflow.transition_refused)
  - AC-2 is not checked
  - AC-4 is not checked
  - DOD-2 is not checked
Nothing was written.
hint: Fix each reason, then move it again; --check (check: true over MCP) answers without writing.
```

- **`--check`** (on `issue move` and `issue edit --status`) runs every check and writes nothing: the same refusal, or `change: "unchanged"` with `move.check: true` (text: `ATL-43 can move from Ready to In Progress. Nothing was written (--check).`). Not with `--idempotency-key` or `--override`.
- **`--override --reason <text>`** is a person's override: it skips the transition and the gates, never the claim fence (`conflict.claim_held`), the revision or the file's checks.
  It sends `override.via`: `terminal` when standard input and output are terminals and `--json` isn't given, else `cli`.
  When the workflow refused the move, an `override` review is written with it ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-overrides-as-built-ship-3295)): the issue file gets only the status, and `.shipfr/reviews/<ID>-r<n>.md` the reason, the skipped reasons and the move.
  `move.override` is `{ "reason", "actor", "refused", "review" }` (each skipped reason's `code` and `message`; the review's ID, null when nothing was refused), and the service's `issue.edited` event carries the same `override`.
  Text: `Moved from Triage to Done, skipping the workflow's rules.`, `Override  <reason> (by <actor>)`, a `Skipped` line for each reason, and `Recorded  <review ID>  .shipfr/reviews/<review ID>.md`.
  A refusal that includes `plan_approval` needs a person: without a terminal, or with `--json`, the override is `review.person_required` (exit 5) and nothing is written.
  `issue show` and `issue reviews` list the override with its move, reason and skipped reasons; `activity` says `moved ATL-42 from Review to Done by override: <reason> (<review ID>)`.
  `--override` without `--reason`, or `--reason` on an `issue edit` without `--status`, is a usage error (exit 2).
- **A reopen**, a move from a Done state to one that is neither Done nor Canceled, writes a `reopened` review with the move, both or neither ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-07-reopening-as-built-ship-3296)).
  `--reason <text>` without `--override` is the reopen's reason (optional; on a move that isn't a reopen, `invalid_input` with `details.field: "reopen.reason"`, exit 2; a move sent again once it landed is `unchanged`); with `--override`, the override's reason is the reopen's too, and an override that skipped something writes both reviews.
  The CLI sends `reopen.via` as for an override (`terminal` or `cli`).
  `IssueEdit.reopen` is `{ "review", "reason", "evidence", "approvals", "claim", "consequences" }`: the review's ID (null with `--check`), the evidence records now stale (recorded before the reopen's second, as `issue show` then shows them; a later one is named as still counting), the approvals that still count, the live claim (null when there is none) and the sentences below. The `issue.edited` event names the review in `review`, and both in `reviews` with an override.
  Text, for `issue move` and `issue edit --status`:

```
Reopened, moving it from Done to In Progress.
Recorded  ATL-44-r4  .shipfr/reviews/ATL-44-r4.md
Reason    The revoked link still shows the title.
What the reopen does
  - ATL-44-ev1 and ATL-44-ev2 are now stale (reopened) and no longer count: Done needs new evidence
  - ATL-44-r2 still approves the plan while it is unchanged
  - The issue has no claim, and the reopen takes none
  - No record was edited or deleted
```

  `--check` says `ATL-44 can move from Done to In Progress, reopening it.` and `What the reopen would do`, with each sentence worded as would (`... would be stale (reopened) ...`, `No record would be edited or deleted`), and writes nothing.
  `issue show` and `issue reviews` list the reopen (`ATL-44-r4  reopened Done to In Progress  verified  dana (cli)`, then its reason), and the evidence before it as `stale` (`the issue was reopened`); `activity` says `reopened ATL-44, moving it from Done to In Progress (ATL-44-r4)`.
  A status changed out of Done by editing the file writes no review: nothing records that reopen, and the evidence stays current.
- **`issue create --status`** into a gated state runs its gates on the new issue (no claim; its items unchecked): refused the same way with `from: null`, `issue: null` (text: `A new issue can't start in In Progress`).

## Putting issues in order

`issue rank <ref>` ([ADR 0018](../../../docs/adr/0018-manual-order.md), [the rules](../../core/docs/order.md)) puts an issue in its project's one manual order, which `issue list` follows for every filter and `issue ready` after priority.
MCP's `issue_rank` and the web list (drag an issue within its state's group, or ⌥ ↑ ↓; [the web](../../../apps/web/docs/structure.md#putting-issues-in-order)) make the same move.
Exactly one of `--top`, `--bottom` (new issues still arrive after it), `--before <ref>`, `--after <ref>` or `--clear` (out of the order: it sorts at its readable number again); none or two is a usage error (exit 2).
An issue never ranked sorts at its readable number, so a project nobody ordered lists by number.
With `--expected-revision`, `--idempotency-key` and `--actor` as for `issue edit`; `command` is `issue.rank`.

- **The write** is the issue's `rank` alone: one double-quoted value spliced in, or one line inserted before the closing `---` (`rank: null` for `--clear`).
  When the place has no room left, a rebalance first re-ranks the ranked issues around it, up to the nearest issue with no rank on each side, each file its own journaled write.
- **The answer** is `IssueRank`: `issue`, `change` (`replaced`, or `unchanged` when it was already there: nothing written), `to` (`top`, `bottom`, `before`, `after` or `none`), `previous_rank` and `rank`, `position` (1-based),
  `previous` and `next` (the issues beside it now: `uid`, `id`, `title`, `rank`), `rebalanced` (the other issues re-ranked), `previous_revision` and `revision`.
  Text:

```
ATL-44  Pack list
Place     4, after ATL-45, before ATL-31
Rank      none -> Ai
Revision  sha256:5e1f0c2a9b3d (was sha256:0a4c19e2d7f1)
File      .shipfr/issues/ATL-44-pack-list.md
```

- **Refused:** an unknown anchor is `not_found.issue` (exit 3), the issue itself as anchor `invalid_input` (exit 2), and a changed file `conflict.stale_revision` (exit 4); the moved file's own problems as for `issue edit`.
  A rebalance that would have to write a file ShipFR won't write is refused before anything is written.
- `issue show` prints `Rank` when the issue has one, and every row of `issue list --json` and `issue ready --json` carries `rank` (null when it has none). A bad hand-written `rank` is the warning `rank.invalid`: the issue stays valid and sorts at its number.

## Documents

`doc mount`, `doc unmount`, `doc list` and `doc show` ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)) work on the project's documentation where it is: a mount is one item of `documentation` in `.shipfr/project.md`, and documents are read in place.
`doc create` and `doc update` ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents)) `doc append` and `doc rename` ([ADR 0027](../../../docs/adr/0027-connected-documents.md#append-under-a-heading)) write them, inside a mount and never through a link out of it.
Every path, given or printed, is relative to the project root with `/` between folders ([the rules](../../core/docs/documents.md)).

- `doc list` (`DocList`): `project`; `mounts`, each with `key`, `path`, `exclude`, `landing`, `state` (`ok`, `missing`, `outside_root`) and `document_count`; `documents` sorted by path, each with `path`, `mount`, `title`, `title_from` (`frontmatter`, `heading`, `file_name`), `revision`, `size`,
  `modified_at`, `id` (its frontmatter `id` when that is a record ID, `<series>-<n>` such as `decision-1`, else null), and its lifecycle ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-06-lifecycle-as-built-ship-3304)): `status`, `type`, `owner`, `reviewed_at`, `superseded_by` and `archived_at` (each from its frontmatter, else null), and `review_state` (`current`, `changed` once the body changed since the review, else null); and `skipped`, files with a Markdown name that are not shown, each with `path`,
  `mount` and `reason` (`too_large`, `not_markdown`, `outside_mount`); `total`, every document the list holds (the mount filter applied) before paging; `archived_left_out`, the archived documents the filters kept but the list left out ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-07-archive-as-built-ship-3305)); and `next_cursor`, for the next page ([paging](#paging-a-list)).
  `--mount <key>` keeps one mount, `--series <s>` the records of that series and `--status <s>` the documents with that status (`total` and the cursor follow the filters).
  An archived document (one with `archived_at`) is left out unless `--archived`; the text form then ends with `N archived documents not shown; --archived lists them.`
  The human output adds an `ID`, `TYPE`, `STATUS`, `OWNER`, `REVIEWED` or `ARCHIVED` column only when a listed document has that value; `REVIEWED` reads `2026-12-05, changed since review` once the body changed. `doc show` and the write commands print `Type`, `Status`, `Owner`, `Reviewed`, `Superseded by` and `Archived` lines for the keys the document has.
  A record ID two documents of the project share is a `document.duplicate_id` warning naming both paths, a `superseded_by` no document has is `link.document_unresolved`, and a record or lifecycle key of the wrong form (`id`, `date`, `status`, `superseded_by`, `type`, `owner`, `reviewed_at`, `reviewed_revision`, `archived_at`) is `document.bad_value`.
  A mount with `editable: false` shows it; any other `editable` but `true` is a `documentation.invalid_mount` warning and the mount is read-only.
  A mount that lists nothing, or a landing page that is not a document, is a warning.
- `doc show <path|id>` (`DocShow`): a path, or a record ID (`decision-1`), which finds the one document with that `id` in any mount.
  `project`, `document` (the summary's fields, `frontmatter`, null when there is none, `body` and `diagnostics`), `linked_documents`: the project's other documents whose body links to it with a relative Markdown link or a wiki link (`[[decision-3]]`, `[[docs/spec.md]]`, `[[spec]]`), by path, each `{ "path", "mount", "title" }` (ADR 0027), and `linked_issues`: the project's issues whose `documents` name it or whose body links to it either way, by readable number, each `{ "uid", "id", "title", "status", "file" }`.
  They come from the search index where it still matches the files and from the files where it doesn't, so they are always current; `doc show` never writes the index.
  The human output lists them as `Linked from` (documents) and `Linked issues`.
  Each body link that names no document is a `link.document_unresolved` warning in `document.diagnostics`, and one that names several is `link.document_ambiguous`, each with its `line` (the file's, frontmatter counted) and `details`: `target`, `form` (`relative` or `wiki`), `reason`, `listed_path` and `candidates` ([broken links](#broken-and-ambiguous-links)).
  `issue show` carries the same warnings for the issue's body, resolved from the project root.
- `doc links [--problems]` (`doc.links`; `DocLinks`; [paged](#paging-a-list)): every relative and wiki link to a document in the project's document and issue bodies, checked now ([broken links](#broken-and-ambiguous-links)).
- `issue create --add-doc <path>` (repeat for more; `documents` in `--input` and the API) links documents at creation, with the same rules as `issue edit --add-doc`: a path that is not a document is `not_found.document` (exit 3) with `details.reason`, and no issue is created.
  Each path once; the file gets the listed spellings as a block list (`documents:`, then one `  - path` line each).
- `issue edit --add-doc <path>` links a document (repeat for more), `--remove-doc <path>` removes a link (even one that no longer resolves), `--clear documents` writes null.
  Each added path must be a document of the project now: otherwise `not_found.document` (exit 3) with `details.reason`, and nothing is written.
  The file gets the listed spelling.
  The list is written like labels: one flow line when the key is missing, one line per item in a block list.
  On a volume that finds the path under another case (a Mac), the answer has the listed spelling; elsewhere such a path is `not_found.document` with `details.listed_path` and a hint naming it.
- `doc create <path>` and `doc update <path|id>` (`doc.create`, `doc.update`; `DocWriteResult`): `project`, `change` (`created`, `updated`, `unchanged`), `document` (as in `doc show`, read back after the write) and `previous_revision`.
  `doc create` writes `--body-file` (a path, or `-` for standard input; empty without it) as given, in a mount that is not `editable: false`, makes the missing folders, the mount's own included, and never writes over a file, a link included (`conflict.document_exists`).
  With `--series <s> --title <t>`, `<path>` is a folder: the number is one more than the highest of that series in the project's documents, by `id` or by file name, the file is `<id>-<slug>.md`, and the frontmatter is `id`, `title`,
  `date` (today) and `status` (`--status`; a decision starts `proposed`, and takes only `proposed`, `accepted`, `rejected` or `superseded`).
  `doc update` replaces the body with `--body-file` and keeps the frontmatter byte for byte, sets `--title`, `--type`, `--status`, `--owner`, `--date` and `--superseded-by` (a record ID or a document path) and clears a key with `--clear <key>` (`title`, `status`, `date`, `superseded-by`, `type`, `owner`, or `review` for both review keys), each as one splice that writes `null`.
  A document without frontmatter gets a new block, at its start and after any byte order mark, when only lifecycle keys are set (`--type`, `--status`, `--owner`, `--superseded-by`); `--title` or `--date` there is `edit.refused`, as is any key on a frontmatter that can't be read.
  `doc review <path|id>` (`doc.review`; `DocWriteResult`) records a review: `reviewed_at` (today in UTC) and `reviewed_revision` (the SHA-256 of the body as it is) in one write, with `--expected-revision`, `--idempotency-key` and `--actor`.
  `doc archive <path|id>` (`doc.archive`) writes `archived_at` (today in UTC) and `doc unarchive <path|id>` (`doc.unarchive`) writes it `null`, each one splice with the same options; the file stays where it is, and a document without frontmatter gets a new block. Archiving an archived document is `unchanged` and keeps its day ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-07-archive-as-built-ship-3305)).
  A new body replaces text you must have read, so `doc update --body-file` needs `--expected-revision`, with or without keys beside it: without it, `invalid_input` (exit 2) with the details of `issue edit`'s refusal, and a hint that gives `doc show` and the command to send. `doc review` needs it too, since a review says that the text was read; in a terminal without it, it names the document and when it last changed and asks for a typed yes, then records the review of that revision.
  Each writes only if the document still has `--expected-revision` (for keys alone and for `doc archive` and `doc unarchive`, by default the revision a read just before gave), under the project lock, through a temporary file and a rename checked against that revision again.
  A write is journaled and gives one `document.changed` event from `shipfr`.
  Both take `--idempotency-key`.
- `doc append <path|id> --heading <text> [--heading-line <n>] --body-file <path|->` (`doc.append`; `DocAppendResult`): as `doc update`'s answer, plus `heading` (`line`, `level`, `text`, `parents`: the headings it is under, outermost first) and `line`, the appended text's first line.
  Both are null only when the append was interrupted after its file was written and its key's next call answers it.
  The text goes at the end of the heading's section (to the next heading of the same or a higher level, its subsections included), after its last non-blank line with one blank line before; blank lines around the text are dropped.
  Every other byte stays: a byte order mark, each line's own ending, and a missing final newline; the new lines take the file's first newline.
  A heading matches by its text trimmed, closing `#`s dropped, inline markup as plain text, ignoring case and Unicode form; `--heading "## Notes"` also fixes the level.
  Lines are the file's, from 1, frontmatter counted.
  It writes only if the document still has `--expected-revision` (by default the revision a read just before gave), as `doc update` does for keys alone, and takes `--idempotency-key` and `--actor`.
  The human output says where the text went: `Appended to docs/guide.md under ## Setup (line 9), from line 17.`
- `doc rename <from> <to> [--dry-run] [--plan <digest>] [--allow-broken]` (`doc.rename`; `DocRenameResult`): `project`, `change` (`planned` for `--dry-run`, else `renamed`), the `plan` and the `document` read back at its new path (null for a dry run).
  `plan` has `from`, `to`, `digest`, `files` (the moved document first, then by path: `path`, `kind` `document` or `issue`, `action` `move` or `edit`, `id`, `revision`, `new_revision`, null for an issue, and `changes`, each `line`, `before`, `after`) and `will_break` (`path`, `line`, `why`).
  The human output gives the digest, then each file as `move  docs/a.md -> docs/b.md  <revision> -> <new revision>` or `edit  <path>  <revision>`, each changed line as its number with `- before` and `+ after`, the links that will break, and for a dry run the command that applies it.
  Refusals: `conflict.stale_revision` (exit 4) when any file changed since the plan, with `details.plan`; `invalid_input` (exit 2) with `details.reason` `will_break` (and the list), `same_path`, `path_form`, `windows_name` (a file or folder the rename would make has a name Windows can't hold, [ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#names-windows-refuses-ship-197); a folder already there is used as it is), `excluded`, `not_markdown`, `outside_mount` or `read_only`; `conflict.document_exists` when a file has the new path. A rename that skipped a file (changed by an editor while it ran, or refused by the store) warns `document.rename_incomplete` for each: the old path still goes, and the warning says those links lead nowhere; when the old path itself changed, it is kept and the warning names what then names both. A rename a later write finished gives the same warnings on that write's answer.
- `doc mount <path>` and `doc unmount <key>` (`DocMountResult`): `project`, `change` (`mounted`, `unmounted`), the `mount`, `previous_revision` and `revision` of the descriptor.
  `doc mount` takes `--key`, `--exclude` (repeatable), `--landing`, `--expected-revision` and `--idempotency-key`; `doc unmount` the last two.
  Unmounting the last mount removes the `documentation` key with it, so the descriptor reads as it did before the first mount.
  MCP's `doc_mount` and `doc_unmount` take the same arguments and answer the same envelopes.


### Broken and ambiguous links

`doc show` and `issue show` warn of each body link that names no document or several, and `doc links` reports them for the whole project ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-06-broken-and-ambiguous-links-as-built-ship-3303)).
Each target counts once per file, at the first line naming it; lines are the file's, from 1, frontmatter counted. A link to a section is checked for its document only.

- **Unresolved** (`link.document_unresolved`), with `details.reason`: `missing`; `outside_mount` (a link out of its mount, or a wiki path in no mount); `excluded`; `not_markdown`; `too_large` (over `limits.document_bytes`); `case_mismatch`, with `details.listed_path`, the listed path that differs only in case; `no_record`, a wiki target of a record ID's form (`[[decision-1]]`) that no document has.
- **Ambiguous** (`link.document_ambiguous`): a wiki name or record ID several documents share, with every candidate in `details.candidates`.
- A relative link out of every mount to a file that exists in the project (`[readme](../README.md)`) is no document link, and is never reported.
- `doc links` (`DocLinks`): `project`; `links`, sorted by file then line, each with `file` (relative to the project root; `.shipfr/issues/<name>` for an issue), `source` (`document` or `issue`), `issue` (its ID, or null), `line`, `form`, `target` (a relative link's path from the project root, a wiki link's target as written), `state` (`resolved`, `unresolved`, `ambiguous`), `path` (when resolved), `reason`, `listed_path` and `candidates`; `checked`: `documents`, `issues`, `links`, `unresolved`, `ambiguous`; `total`, the links the report holds before paging; and `next_cursor`.
  `--problems` keeps only the unresolved and ambiguous links; `checked` still counts every one, and every page.
  The human output is a table of `FILE` (with `:line`), `LINK`, `RESULT` (the document a link names, the reason, or `ambiguous:` and the candidates) and `ISSUE`, then a summary line.
- Always current: a file's links come from the search index while its stamp holds and from the file otherwise; with no index every file is read, and nothing is written. The exit code is 0 whatever the links' state.

## Paging a list

`issue list`, `doc list` and `doc links` take `--limit <n>` (1 to 200) and `--cursor <c>`.
Without them a list is whole and `next_cursor` is null, as before.
With `--limit`, the list holds at most that many rows, in the order of the whole list (readable number, path, or file then line), and `next_cursor` is the text to pass as `--cursor` for the next page, null on the last.
`--cursor` without `--limit` gives every row from there on.
Text output ends a page that isn't the last with `<n> shown. For the next page, run the same command with --cursor <c>`.

A cursor is opaque.
It holds where the next page starts and the list it came from (the project, and `--status` and `--blocked` as resolved, `--mount`, or `--problems`), so the next command must ask for the same list:
a cursor from another list, a broken one, or one past the end is `invalid_input` with `details.field: "cursor"`, and a `--limit` out of range is `invalid_input` with `details.field: "limit"` (exit 2).
The same cursors work over MCP and HTTP, whose pages are the same.
The list is read whole on each call, so an issue created between pages shows up on a later page (it has the highest number), and one deleted can shift the rest by one.

## Ready work

`issue ready` (`ReadyList`, [ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#ready-work)) answers "what can I start?" for one project: its issues that are free to take, in order.

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "issues": [
    {
      "uid": "019b...", "id": "ATL-43", "title": "Show trip dates in the header", "status": "todo",
      "status_label": "To Do", "priority": null, "labels": [],
      "criteria_progress": { "acceptance_criteria": { "checked": 0, "total": 0 }, "definition_of_done": { "checked": 0, "total": 0 } },
      "revision": "sha256:9c2e...", "prerequisites": 0
    }
  ],
  "ready": 1,
  "excluded": { "invalid": 0, "state": 3, "blocked": 1, "waiting": 0, "sub_issues": 0, "claimed": 0 },
  "next_cursor": null,
  "states": [...]
}
```

- **Ready** means all of: the file is valid; its state is in the `unstarted` category (`todo` in the simple workflow, `ready` in software); it is not blocked; every `blocked_by` entry names an issue that is done or canceled (one that names no issue counts as open, as for the In progress gate);
  and no one holds a live claim on it, the caller included.
- **Order:** priority (urgent, high, medium, low, then none), then the [manual order](#putting-issues-in-order) (an issue never ranked at its readable number), then readable number and UID.
- **Rows are bounded:** no body and no diagnostics. `status_label` is the state's label; `prerequisites` counts the `blocked_by` entries (all done); `rank` is the stored rank or null. `issue show` gives the rest.
- **`ready`** counts the ready issues of the whole project, on every page.
  **`excluded`** counts the others, each once, under its first reason in the order `invalid`, `state`, `blocked`, `waiting`, `sub_issues` (one of its sub-issues isn't done or canceled), `claimed`.
  Text: `Left out: 3 not in a ready state, 1 waiting on sub-issues`.
- **Paging:** `--limit <n>` (1 to 100, 20 when left out) and `--cursor <c>`.
  The cursor is a keyset cursor: it holds the project and the last row's place in the order, and the next page is the ready issues after it, computed again.
  An issue claimed between two pages drops out without shifting the rest; one that becomes ready earlier in the order shows up in the next fresh query.
  A cursor from another project or one that doesn't parse is `invalid_input` with `details.field: "cursor"`; a limit out of range `details.field: "limit"` (exit 2).
- **A project whose workflow is invalid** has no categories to judge: `workflow.invalid` (exit 5).
- **It only reads:** the issue files, and every live claim of the project in one read that never creates or migrates `runtime.sqlite` (none exists: nothing is claimed). If the claims can't be read, the issues are listed as unclaimed with a `claims.unavailable` warning.
- Text output is a table of ID, status, priority and title, then `<n> ready. Left out: 1 invalid, 3 not in a ready state, 1 blocked, 1 waiting on a prerequisite, 2 claimed` (reasons with none left out are not named), and the [next-page line](#paging-a-list).
  With nothing ready it says `Nothing is ready to start.` with what was left out, exit 0.

## Next

`issue next` (alias `next`; `NextIssue`, [ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#next-and-next---claim)) gives the issue to start: the first row of [ready work](#ready-work).

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "issue": { "uid": "019b...", "id": "ATL-43", "title": "Show trip dates in the header", "status": "todo", "...": "the issue ready row" },
  "claim": { "actor": "claude-1", "via": "cli", "generation": 1, "epoch": 1, "claimed_at": "...", "renewed_at": "...", "expires_at": "..." }
}
```

- **Without `--claim`** it only reads, as `issue ready` does, and `claim` is null. `--json`'s `issue` is exactly `issue ready`'s first row.
- **With `--claim`** it takes the project lock, works out the ready list again under it and claims the first issue for the actor (`--actor`, else `SHIPFR_ACTOR`, else your user name), as `issue claim` does, in one step.
  Two callers at once get two different issues, or one gets `ready.none`.
  `--for` sets the lease (default 60m, at most 24h).
  The status is not changed: move the issue when you start.
  A paused project refuses it (`conflict.branch_switched`, exit 4), as it does any claim.
- **`--idempotency-key <key>`** (with `--claim`): running it again with the same key returns the first answer, the same issue and claim, with the warning `idempotency.replayed`, and claims nothing more.
  The same key with other values (`--for`) is `conflict.idempotency_reused` (exit 4).
  A run that claimed nothing (`ready.none`, a refusal) frees the key.
  The actor is not part of the comparison, as for edits.
  `--for` or `--idempotency-key` without `--claim` is `invalid_input` (exit 2).
- **Nothing ready** is the error `ready.none` (exit 3) with `details.ready` (0) and `details.excluded` (the counts of [ready work](#ready-work)), looking or claiming: `Nothing in ATL is ready to start: left out 3 not in a ready state, 1 blocked, 1 claimed.`
- **An agent profile** (`agent` on `NextIssueInput`, [ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md#the-agent-delegate-call-7)): with one, issues delegated to another profile are skipped, and `ready.none` adds `details.delegated`, the count skipped (`... left out 1 delegated to another agent profile.`). MCP's `issue_next` sends the session's profile; the CLI sends none, so `issue next` skips nothing. `issue ready` never skips them.
- Text output names the issue, its status, priority and revision, and with `--claim` who holds it until when.

## Importing from Backlog.md

`import backlog-md <folder>` (alias `backlog`, the name v0.10 released; [ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#the-backlogmd-import),
on [ADR 0019](../../../docs/adr/0019-importing-from-any-source.md)'s pipeline) brings a Backlog.md folder (the one holding `tasks/`, with `config.yml` inside or Backlog.md 1.57's `backlog.config.yml` beside it, or the project's root holding `backlog.config.yml`) into a project in three steps,
each its own flag, exactly one of them: `--dry-run` reports the plan, `--apply --source-revision <revision>` imports it, and `--verify` checks the import.
None of them writes the source.
No mode, two modes, `--apply` without `--source-revision` or `--source-revision` without `--apply` is `invalid_input` (exit 2).
`<folder>` is relative to the current directory; `--project` chooses the target as for any command ([the plan, the import and the check](../../core/docs/import.md)).

### The dry run

- The data is `BacklogImportReport`: `project`; `source` (`folder`, `revision`, `files`, `skipped`, `config`, `project_name`, `task_prefix`); `counts`, one per kind (`task`, `archived_task`, `draft`, `milestone`, `archived_milestone`, `document`, `decision`) with `total` and the count per Backlog.md status;
  `statuses`, each `from` with its state `to` (null when no state has it); `workflow`, the workflow file the import writes, or null; `files`, every file it would write in the order it writes them, each with `path`, `kind`, `id`, `uid`, `source`, `status`, `modified_at` and its `lossy` items;
  `fields`, every source field with where it goes, how many records have it and `kept` (`exact`, `changed`, `extension`); `lossy`, what is not kept byte for byte; `collisions` with the project (`issue_id`, `milestone_id`, `document_path`, `record_id`, `workflow_file`);
  `unresolved` parents, milestones and dependencies; `references`, each workspace path in `references` or `documentation` and whether it `resolves` to a document; `invalid`, each refused or invalid record with its diagnostics; `finished_milestones`; `empty_target`; and `valid`.
- Text output prints the same in that order, then every file, then whether every planned record passes ShipFR's checks, and for an empty target the command that imports it: `Import it: shipfr import backlog-md ~/backlog --project ATL --apply --source-revision sha256:…`.
- `source.skipped`, in all three steps, lists what the folder holds that the import doesn't read, each with `path` (a folder's ends in `/`), `reason`, `files` and `markdown` (how many files and Markdown files it holds; null when that can't be told).
  Text output lists them under `Not read (2 entries): nothing of these is imported`, and says again at the end to keep what you need of them before you delete the source.
- A record that would be refused or written invalid is `import.records_invalid` (exit 5), and a status no state has `import.unmapped_status` (exit 5); both print the whole report first and carry it in `details.report`.
  After a finished import the dry run is `conflict.already_imported` (exit 4), as the import is, with the finish time in its message and `details.origin`, and prints no import line.
  A folder that is missing or has no config (neither `config.yml` inside nor `backlog.config.yml` beside it), whose config doesn't parse, or that is not the folder a `backlog.config.yml` beside it names, is `import.source_invalid` (exit 5).

### The import

`--apply --source-revision <revision>` writes what the dry run reported for that revision, under the project lock, all or nothing.

- The data is `BacklogImportApplied`:
  `project`, `source` (`folder`, `revision`, `files`, `skipped`), `origin` (`source_revision`, `started_at`, `completed_at`, as recorded in the descriptor's `extensions.backlog.import`), `resumed`, `counts` and `files` (as the dry run's), `workflow`, and `written`, the files this run wrote.
  Text output says what was imported, the source, the target, the workflow, the files written and when it finished, then the command that checks it.
- It runs once, adding records only. A planned path or UID the project has, or `extensions.backlog`, is `conflict.project_not_empty`, and one already imported is `conflict.already_imported` (exit 4).
  A project in use (issues, milestones or comments besides the import's own) needs `--plan-revision`, which the dry run prints in its last line then. Without it the import is `conflict.project_not_empty`; with one that no longer matches, because the project changed since the dry run, it is `conflict.target_changed` (exit 4).
  The dry run's data adds `target` (`issues`, `milestones`, `documents`, `comments`), `ids` (`kind`, `record`, `from`, `to`, `kept`) and `plan_revision`. Its text says `in use: …` on the Target line and lists "IDs (kept, or the project's next)" for a project in use.
  A source changed since the dry run (another revision) is `conflict.source_changed` (exit 4): run the dry run again.
  It refuses what the dry run refuses, with the same codes.
  Nothing is written in any of these cases.
- A failure part-way is undone before the command answers: the message ends `The import was undone: the project is as it was.`, with `details.undone` true, or names in `details.left` what changed meanwhile and was left.
  A process killed part-way leaves the import unfinished; the same command resumes it, writing only the missing files (`resumed` true), or refuses with `conflict.import_diverged` (exit 4, `details.paths`) when the source or a written file changed.

### The check

`--verify` checks the import in ADR 0019's two levels and writes nothing.
Level `bundle` plans the source's records again and compares each planned file with the project's, every frontmatter value and every body byte, with the origin and the kept settings. It compares the import's own records only: a record the project holds that the plan doesn't is the project's (ADR 0019 section 8).
Level `source` maps the records the reader made back to Backlog.md form and compares them with the source files, byte for byte.

- The data is `BacklogImportCheck`: `project`, `source`, `origin` (null when the project records no import), `levels` (`bundle`, `source`), `counts` (`kind`, `compared`, `differing`), `differences` and `equal`.
  Each difference has `level`, `kind`, `record` (the Backlog.md ID), `source` (the source file), `path` (the project file, null at level `source`), `field`, `expected`, `actual` and, for a body, the first differing `line` of the expected body.
  At level `bundle`, `field` is a frontmatter key in ShipFR's terms (`status`, `blocked_by`, `extensions.backlog.ordinal`), `body`, `folder`, `record` for a record on one side only, or an origin or config key; `expected` is what the import writes and `actual` what the file holds.
  At level `source`, `field` is the Backlog.md key, `expected` the source's value and `actual` the bundle's mapped back.
  An entry of `source.skipped` that holds Markdown, or may, is a difference too: `kind` `file`, `record` and `source` its path, `field` `record`. One with no Markdown is listed and is no difference.
- In a project imported by 0.13.0-beta.6 or earlier, which didn't read Backlog.md's `completed/`, each finished task left out is a difference with `field` `record`, and the hint gives the command that adds them ([below](#finished-tasks-an-earlier-import-left-out)).
- Text output lists the levels and the counts per kind, then each difference (level, record, field, both values cut to 60 characters, file), and `No differences: every task, milestone, document and decision maps back to its source.` when there are none.
- Any difference is `import.differences` (exit 5), with the check in `details.report`; text output prints it first. Edits made after the import show here too.

### Finished tasks an earlier import left out

`--completed` with `--dry-run` or `--apply` adds only the tasks of Backlog.md's `completed/` that the project doesn't have, for a project imported by 0.13.0-beta.6 or earlier. It writes no existing file.

- The dry run's data is `BacklogImportReport` for only those tasks, with `completed`:
  `source_changed` (the source isn't the one imported, with or without `completed/`), `present` (how many the project has already), `left_out` (`record`, `source`, `others`: a task whose ID other files have too) and `links` (`record`, `issue`, `field` `parent` or `blocked_by`, `target`, `target_issue`: a link an existing issue lacks).
  Text output says first what may be wrong, then what isn't brought in, each task to add with its ID, the `shipfr issue edit` and `shipfr issue dep add` commands that make the links, and the command that adds the tasks.
- `--completed --apply` needs `--source-revision` and `--plan-revision`. Its data is `BacklogImportApplied` with `completed`; `origin` is the first import's, and `written` counts the tasks added.
  A run killed part-way is finished by the same command.
- `conflict.already_imported` (exit 4) when the import read `completed/`; `invalid_input` (exit 2) when the project has no finished import, or with `--verify`.
  A changed source, a changed project, an unmapped status and an invalid record are refused as for the import.

## Checking an import bundle

`import schema` and `import check <bundle>` serve converter authors ([ADR 0019](../../../docs/adr/0019-importing-from-any-source.md#2-the-interchange-form-the-import-bundle), [importing from any tracker](https://shipfr.dev/docs/importing/#import-from-any-tracker)). Neither needs a project or writes anything.

- **`import schema`** prints `IMPORT_BUNDLE_SCHEMA` as indented JSON and nothing else, so `shipfr import schema > bundle-schema.json` saves it. With `--json` the envelope's `data` is `{ "schema": ... }`. It calls no API.
- **`import check <bundle>`** reads the bundle (a `.jsonl` file, or a folder holding `bundle.jsonl`, relative to the current directory) through `checkImportBundle`.
  The data is `BundleCheck`: `bundle` (`path`, the real path; `revision`; `lines`; `files`, how many files `files/` holds), `source` (the header's `source`, or null), `counts` (`kind`, `records`, every kind in the schema's order),
  `problems` (in line order, at most 1,000), `errors`, `warnings`, `truncated` and `valid`.
  Each problem is a diagnostic with `line`, `code`, `severity`, `message`, `kind` (`header`, a record kind or null), `record` (the line's `id`, or null) and `key` when it is about one (`source.name`, `relations[1].target`).
- Text output prints the bundle, its source and its records by kind, then each problem as `line <n>  <kind>  <id>  <severity>  <message> (<code>)`, the first 50, then `and N more`, and ends with `The bundle matches the import bundle schema. Nothing was written.` or the counts of errors and warnings.
- Any error is `import.bundle_invalid` (exit 5), with the check in `details.report`; text output prints it first. Warnings (`import.bundle_unresolved`) don't fail it.
- A bundle that can't be read is `import.source_invalid` (exit 5), `details.reason` `missing`, `no_bundle` (a folder without `bundle.jsonl`), or `unreadable`; one over `limits.import_bytes` is `limit.exceeded`.

## Importing a bundle

`import bundle <bundle>` imports a converter's bundle into a project, as additions only when it is in use (as for Backlog.md, above), through `.shipfr/imports/<name>.md` ([importing from any tracker](https://shipfr.dev/docs/importing/#import-a-bundle), [core's notes](../../core/docs/import.md#importing-a-bundle)), in four modes, exactly one of them:
`--init`, `--dry-run`, `--apply --source-revision <r> --config-revision <r>` and `--verify`. `--name <name>` names the config file (default: the header's `source.name`).
No mode, two modes, `--apply` without both revisions or a revision without `--apply` is `invalid_input` (exit 2). The command is `import.bundle`.

- **`--init`**: `BundleImportInit`: `project`, `source` (`path`, `revision`, `lines`, `files`, `name`, `title`, `converter`, `exported_at`), `config` (`path`, `revision`), `created`, and `undecided`, `unmapped` and `stale`, each `{ key, value, records }`.
  Text output says what it wrote (or that the file is there and nothing was written), lists each gap, and ends with the dry run's command.
- **`--dry-run`**: `BundleImportReport`, the Backlog.md report's fields with this `source`, `config` (`path`, `revision`, `undecided`, `unmapped`) and `resumes`; kinds are `issue`, `milestone`, `document` and `comment` (a comment file of its issue, none with `comments: skip`), with `person` and `attachment` counted.
  Text output is the Backlog.md dry run's, and its last line is the import: `Import it: shipfr import bundle ~/ops/bundle.jsonl --project OPS --apply --source-revision sha256:… --config-revision sha256:…`.
  A bundle `import check` refuses is `import.bundle_invalid` (exit 5) in every mode, with the check in `details.report`, printed as `import check` prints it. No config file is `import.config_missing` (exit 3); a wrong key `import.config_invalid` (exit 5, `details.diagnostics` with `key` and `line`); a `"?"` or an unplaced value `import.config_incomplete` (exit 5); a refused record `import.records_invalid`.
  After a finished import (the config file's `origin:` has `completed_at`) the dry run is `conflict.already_imported` (exit 4), as the import is, and prints no import line.
- **`--apply`**: `BundleImportApplied`, as `BacklogImportApplied` with `source` and `config` (its revision after the origin was written); the origin is the config file's `origin:`.
  A bundle or config file changed since the dry run is `conflict.source_changed` or `conflict.config_changed` (exit 4); the rest as Backlog.md's import.
- **`--verify`**: `BundleImportCheck`, level `bundle` only, comment files included; any difference is `import.differences` (exit 5).
  Text output after an import counts the comment files written: `Imported from … into OPS: 3 issues, 0 milestones, 0 documents, 2 comments.`

A dry run whose plan collides with the project prints the collisions, then `N collisions with the project: nothing can be imported until they are resolved.`, saying that a UID the project has means another namespace makes new records; it prints no import line.

## Importing a CSV or JSON file

`import csv <file>` and `import json <file>` import a spreadsheet saved as CSV or a JSON export through `.shipfr/imports/<name>.md`, whose `columns` (CSV) or `paths` (JSON) say what each column or path becomes ([importing a spreadsheet or a JSON export](https://shipfr.dev/docs/importing/#import-a-spreadsheet-or-a-json-export), [core's notes](../../core/docs/import.md#importing-a-csv-or-json-file)).
They take `import bundle`'s modes, flags, usage errors and results, above; `--name` defaults to `csv` or `json`. The commands are `import.csv` and `import.json`.

- **`--init`**: `BundleImportInit` with `columns`, each `{ name, target, records, samples }` (`target` `"?"` when undecided, up to 3 samples of 40 characters, never written to the file). A column the file has and the config file doesn't list is in `unmapped` (`key: "columns"` or `"paths"`), one it lists and the file lacks in `stale`.
  Text output adds a Reader row (`csv, through the config file's columns`) and a Columns (or Paths) table: `COLUMN  MAPS TO  RECORDS  SAMPLES`, samples joined with ` | `.
- **`--dry-run`**, **`--apply`**, **`--verify`**: as `import bundle`'s. `source.lines` counts the file's lines and `source.files` is 0. The lossy items add `row_id` (a row given its number as its ID) and `skipped` (columns mapped to `skip`).
  A file that can't be read as CSV or JSON is `import.source_invalid` (exit 5) with the line. A row that can't become a valid record is in the report's `invalid` with `source` `row <n>` or `record <n>` and messages naming the column (`Row 5, column "Points" (estimate): "two" is not a number.`), and the plan is refused with `import.records_invalid` (exit 5), nothing written.
  The check's sentence names the file: `No differences: every issue and milestone is what the import makes of the CSV file.`

## Importing Markdown

`import markdown <path>` imports a folder of Markdown files, or one file split by heading or by task item, through `.shipfr/imports/<name>.md`, whose `keys`, `split` and `heading_level` say what an issue is ([importing Markdown](https://shipfr.dev/docs/importing/#import-markdown), [core's notes](../../core/docs/import.md#importing-markdown)).
It takes `import csv`'s modes, flags, usage errors and results, above; `--name` defaults to `markdown`. The command is `import.markdown`.

- **`--init`**: `columns` lists the keys found (`key: "keys"` in `unmapped` and `stale`). Text output's Reader row reads `markdown, through the config file's keys`, and its table is Keys: `KEY  MAPS TO  RECORDS  SAMPLES`, or `Keys  none` when the source gives no key.
- **`--dry-run`**, **`--apply`**, **`--verify`**: `source.files` counts the Markdown files read and `source.lines` their lines. Each record's `source` is its file (`auth/rotate-keys.md`) or `<file>#<n>` (`TODO.md#2`). The lossy items add `preamble`, with `values` naming each file and its line count (`plan.md (2 lines)`), and `unread` (also in `--verify`'s `lossy`), with each entry the reader didn't read and why.
  In every mode, `source.skipped` lists each entry left unread (`{ "path": "link.md", "reason": "it is a symbolic link, which the import doesn't follow" }`), and text output adds a `Not read` row under Source naming them; `--verify` adds a `Not compared` section.
  A path that is missing, not a Markdown file (`.md` or `.markdown`, in any case) or a folder, or a folder with no Markdown file is `import.source_invalid` (exit 5), with `details.reason` `missing`, `unreadable` or `no_files`; a folder of more than 10,000 files is `import.source_invalid` with `reason: "too_many_files"`, and more than `limits.import_bytes` together is `limit.exceeded`. A file over `limits.document_bytes` is in the report's `invalid` with the code `limit.exceeded`, and the plan is refused with `import.records_invalid` (exit 5).
  The check's sentence reads `... what the import makes of the Markdown source.`

## Exporting a bundle

`export bundle` writes the project as an import bundle ([exporting](https://shipfr.dev/docs/importing/#export-a-project-as-a-bundle)) through `exportBundle`. It reads the project and writes nothing in it. The command is `export.bundle`.

- **Without `--output`** the bundle alone goes to stdout, so `shipfr export bundle > bundle.jsonl` saves it; the summary and any warnings go to stderr. `--json` without `--output` is `invalid_input` (exit 2).
- **`--output <file>`** writes the bundle to the file (relative to the current directory), through a temporary file and a rename, so the file is whole or as it was; one there is replaced. A file that can't be written is `io.failure` (exit 6), with `details.path`.
- The data (`--json`, with `--output`) is `BundleExport` without `bundle`, plus `output`, the file's absolute path: `project`, `revision` (`sha256:` over the bundle's bytes), `bytes`, `lines`, `counts` (`kind`, `records`, every kind in the schema's order) and `not_held`.
  Each `not_held` item has `item` (`workflow`, `uid`, `fields`, `criteria_in_body`, `unresolved_link`, `comment_detail`, `orphan_comment`, `execution`, `project_settings`, `skipped_document`, `unreadable_file`), `message`, `records` and up to 5 `examples` (IDs or paths).
  Over HTTP and in-process, `BundleExport` carries the text in `bundle`.
- Text output: `Exported ATL  Atlas to ~/out/bundle.jsonl: 4 issues, 2 milestones, 2 documents, 2 people, 2 comments.`, the bundle's lines, bytes and revision, each not-held item with its count, examples and message, and `Nothing in the project was written. Check it: shipfr import check ~/out/bundle.jsonl` (on stderr, without `--output`: `Check the saved bundle with shipfr import check <file>.`).

## Exporting an archive

`export archive` writes the project's files as they are, with the manifest `shipfr-export.json`, to one zip ([the archive](https://shipfr.dev/docs/importing/#export-an-archive), [ADR 0025](../../../docs/adr/0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)). The command is `export.archive`.

- It runs in the CLI's own process through `exportArchive` (`ArchiveExporter`, beside `ShipfrApi`), never through the service, and writes nothing in the project.
- **`--output <file>`** (relative to the current directory) names the archive; without it, `<project folder name>.zip` in the current directory.
  A file there is `export.exists` (exit 4), checked before any file is read and again as the archive is put in place; it is never replaced. A target inside the project's `.shipfr/` is `invalid_input` (exit 2), and a folder that can't be written `io.failure` (exit 6).
- A file changed, added or removed while exporting is `export.changed` (exit 4, retryable) with `details.paths`; a project a zip without ZIP64 can't hold (65,535 entries or 4 GiB) is `export.too_large` (exit 5). Neither leaves an archive.
- The data (`--json`) is `ArchiveExport`: `project`, `output` (absolute), `bytes` (the archive's size), `revision` (the manifest's), `root` (the top folder), `counts` (`role`, `files`, every role in order:
  `descriptor`, `issue`, `milestone`, `workflow`, `comment`, `review`, `evidence`, `git_link`, `execution`, `import`, `document`, `image`, `other`; `.shipfr/git-links/` files are `git_link`, "Git links" in the text), `file_bytes` (the files' size before compression), `skipped` (`path`, `reason`: `symlink`, `not_regular`, `too_large`, `unreadable`, or `excluded` for a picture that an issue, a comment or another record shows and its mount's exclusions leave out) and `left_out` (the manifest's items, in order).
- Text output: `Exported ATL  Atlas to ~/out/atlas.zip: 2 issues, 1 milestone, 2 documents, 1 image.`, the archive's size, its files and their bytes, the revision, its folder, each skipped file with why, what is left out, and how to unpack it: `unzip atlas.zip && cd atlas && shipfr project add`.

## Exporting a static site

`export site` writes the selected issues, documents and decisions as a folder of read-only HTML pages that open from `file://` with no server, with the manifest `shipfr-site.json` ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#a-read-only-static-site-ship-202-calls-10-11-12)). The command is `export.site`.

- It runs in the CLI's own process through `exportSite` (`SiteExporter`, beside `ShipfrApi`), never through the service, and writes nothing in the project.
- **The selection:** `--issues <ref...>` (refs, or a comma list), the filters of `issue list` (`--status`, `--label`, `--milestone`, `--epic`, `--cycle`, `--release`, each repeatable), `--view <ref>`, or `--all-issues` alone; `--docs <mount-or-path...>` (a mount key, a document's path from the project root, a folder or `.`); `--decisions` (the `decision` series). `--comments` adds each issue's comments to its page.
  No selection is `invalid_input` (exit 2) naming the flags; `--all-issues` with another issue flag, or a `--docs` value that names nothing, is `invalid_input` too.
- **`--output <folder>`** (relative to the current directory) names the folder; without it, `<project folder name>-site` in the current directory. **`--title <text>`** names the site; without it, the project's name.
  Anything at the target is `export.exists` (exit 4), and it is never replaced. A target inside the project's `.shipfr/` is `invalid_input` (exit 2). The pages are written into a hidden folder beside the target and renamed into place, so nothing is at the target until the site is whole; a failure, Ctrl-C or SIGTERM leaves nothing, and the next export to that target removes what a killed one left.
  A document a mount or folder brings in that can't be read as a document (such as a name with `%`) is left out with the warning `file.unreadable` naming it; one named by its own path is an error.
  A record folder that is a symbolic link out of the project (`.shipfr/epics`, say) warns as `issue list` does, naming the link: the pages then lack what is behind it.
- **Links** to a selected page go to it, relative, naming a file, each segment escaped (`docs/docs/q%23a%3F.html`). A link to an issue, record or document the selection leaves out is plain text titled "Not in this snapshot"; a parent, child or blocker the selection leaves out shows its ID alone; `http`, `https` and `mailto` links stay; any other link is text.
  A local image `images.ts` allows is copied to `assets/<its path>`; any other image, and every remote one, is its alt text. What is left out is listed in the manifest's `left_out`.
  A picture that a mount excludes is left out whatever shows it; the text says `the exclusions leave it out` and the data has `reason: "excluded"`, which the manifest, published with the site, doesn't.
- **A secret** in a selected page is `content.secret` (exit 5) with `details` `path`, `field`, `pattern` and `line`, and nothing is written: the records' files are checked by file and line, then every text a page shows, as its Markdown reads once rendered; one that no selected file writes (a milestone's or epic's title, the site's title) is named by page and field (`issues/ATL-1.html`, `milestone`).
  Every secret is named: `details.secrets` has each (`path`, `field`, `pattern`, `line`, `page`, and `count` when a line holds several of a kind), the four keys beside it are the first's, and the text names ten and says how many more.
  **`--allow-secret`** writes them, lists each in the data's `allowed_secrets` and warns `content.secret_allowed` for each; the text shows the first 20 of both. The manifest has each page's kinds alone (`path`, `pattern`), since it is published with the site.
- A selected record or image changed while exporting is `export.changed` (exit 4, retryable) with `details.paths`, and nothing is left. The same selection of an unchanged project gives the same bytes, each file with the newest selected record's time.
- The data (`--json`) is `SiteExport`: `project`, `output` (absolute), `title`, `issues`, `documents`, `images`, `files` (with the manifest), `bytes`, `left_out` (`target`, `kind`: `issue`, `document` or `image`, `from`, and `reason: "excluded"` for a picture the exclusions leave out) and `allowed_secrets` (`path`, `pattern`, `field`, `line`, `source`: the project file, or null when no selected file writes it, and `count` when more than one).
- Text output: `Exported Atlas to ~/atlas-site: 2 issues, 1 document, 1 image.`, the folder's files and bytes, `Open ~/atlas-site/index.html in a browser`, what is shown as text and why, any secret written because of `--allow-secret`, and that nothing in the project was written.

## Backing up a project

`backup create` backs up one project and its runtime state to one zip, and `backup list` lists the backups ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#making-a-backup-calls-6-11)). The commands are `backup.create` and `backup.list`.

- **The file** holds the project's files under its folder's name, exactly as `export archive` writes them (with `shipfr-export.json`), and `shipfr-backup/` beside it: `backup.json` (the backup's manifest), `runtime.json` (the project's claims, claim epoch and executions, with machine paths null and never a holder's digest or token, and the agent profiles they name) and `review.key` (unless `--no-review-key`).
- **Where it goes:** without `--output`, `<data folder>/backups/<KEY>-<YYYYMMDDTHHMMSSZ>.zip` (`-2`, `-3` and so on when the name is taken), through the service when it runs; the folder is made at mode 0700.
  **`--output <file>`** (relative to the current directory) is written by the CLI's own process through `writeBackup` (`BackupWriter`, beside `ShipfrApi`), as `export archive` is: a file there is `export.exists` (exit 4), checked before any file is read; a target inside `.shipfr/` is `invalid_input` (exit 2).
  The file is created at mode 0600 and never replaces one.
- A file changed, added or removed while backing up is `export.changed` (exit 4, retryable) with `details.paths`; a zip too large is `export.too_large` (exit 5); a `runtime.sqlite` that can't be read is `store.runtime_invalid` (exit 6). None leaves a file.
- **`--dry-run`** writes nothing: it answers what the backup would hold, what it leaves out, the key's fingerprint and every link leaving it.
- **In order:** pass 1 reads and hashes every file, then the runtime rows are read, then pass 2 reads each file again as it writes it; only then is the link audit made, from pass 1's bytes, so the window in which a change is `export.changed` holds the rows read alone. The audit checks body and wiki links as `doc links` does, from the search index where it is current: through the service, or after `shipfr index rebuild`, a backup of 400 documents of 270 KB took 10 s, and about 90 s in-process with no index.
- A file whose name in the zip (`<root>/<path>`) is over 1,024 bytes, 64 levels or 255 bytes a level is skipped as `name_too_long` and listed with the other skipped files, because a restore refuses such a name: the rest of the project still backs up, and the dry run shows it first.
- **A name a restore refuses for what it holds** (a backslash, a control character, a byte order mark, or a folder that can be read as Git's, such as `git~1`) is skipped the same way as `name_not_restorable`, with `problem` naming which.
  The text says it (`its name can't be restored: it has a backslash`) and escapes control and invisible characters in the name. Rename the file to have it backed up.
- **A project folder whose own name a restore refuses,** such as `p:atlas` (read as a drive), is `invalid_input` (exit 2) with `details.path` and `details.problem`, before anything is written, as a dry run too: rename the folder, run `shipfr project relocate` in it and back up again.
- The data (`--json`) is `BackupCreated`: `project`, `dry_run`, `path` and `size` (null for a dry run), `created_at` (when the runtime rows were read), `content_revision`, `counts` (by role, as `export archive`'s), `runtime` (`claims`, `claim_epochs`, `executions`, `agents`), `review_key` (`included`, `key_id`: the first 16 hexadecimal digits of the key's SHA-256, never the key), `skipped` (as `export archive`'s, plus `name_too_long`, and `name_not_restorable` with its `problem`), `left_out` (`what`, `why`, and `issue` for an open write) and `links_leaving` (`kind`, `from`, `to`, `at_source`, `why`: `other_project`, `bound_repository`, `too_large`, `outside_root` (above the project folder, or an absolute address such as `/etc/x.png`), `symlink` or `skipped`).
  A backup with the key carries the note `backup.holds_review_key`, "This backup holds the key that seals approvals: keep it like a password"; two files whose names differ only in case or Unicode normalisation are kept, with the warning `backup.name_collision`.
- Text output: `Backed up ATL  Atlas to ~/.local/share/shipfr/backups/ATL-20261208T101500Z.zip: 2 issues, 1 document, 1 image.`, the backup's size, files and revision, the runtime rows, `Review key  included, key ID 3f2a9c0d1e4b5a67`, each skipped file, each link leaving it, what is left out, and that nothing in the project was written. A dry run starts `A backup of ATL  Atlas would hold` and ends `Nothing was written.`
- **`backup list`** reads only: `BackupList` with `folder` and `backups`, newest first, each `name`, `path`, `size`, `project`, `created_at`, `review_key` (whether it holds the key) and `problem` (why a file isn't a readable backup; null otherwise), read from its `backup.json` alone. A missing folder lists as none.

## Restoring a backup

`backup restore <file>` restores a backup on this or another machine, and `backup trust <file>` trusts its review key later ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#restoring-calls-3-4-6-7)). The commands are `backup.restore` and `backup.trust`.

- **Where it goes:** `<home>/<the backup's top folder>`, through the service when it runs, or **`--into <folder>`** (relative to the current directory), which the CLI restores in its own process (`restoreBackupInto`, beside `ShipfrApi`).
  It never writes into a folder that holds anything (`conflict.folder_exists`, exit 4), unless the folder holds exactly the backup's files: that is an earlier run, which it finishes.
  A UID registered here whose folder is present is `conflict.project_moved` (exit 4); one whose folder is gone has its registry entry moved to the restored folder, with the note `restore.relocated`.
- **What it does,** in order: checks every entry of the backup (`restore.invalid_backup`, exit 5, with `details.reason`, `path` and `problem`, before anything is written: among them a Git folder or any file `backup create` doesn't write, a descriptor whose UID or key isn't the backup's, and a claim past its epoch), writes the files through a hidden `.<name>.restore-<8 hex>` folder that one rename makes the target, imports the claims and executions and moves the claim epoch on (so no claim is live and every unfinished execution reads `reset`), registers the folder, adds missing agent profiles, rebuilds the index and records `project.restored` in activity.
  An execution UID this machine holds for another project is `restore.runtime_conflict` (exit 4), before anything is written. Two restores of one target take turns.
  Killed at any step, the same command finishes it. A run that finds the folder registered by hand before the import ran says so with `restore.import_skipped` and what to run.
- **Names this system can't hold** are refused before anything is written, all of them together, and `--dry-run` refuses the same way; none is ever restored under another name.
  On Windows that is a name with one of `<>:"|?*`, a device's name such as `aux.md`, or one ending in a dot or a space: `restore.invalid_backup` (exit 5) with `details.reason` `name_not_held` and each file, or folder with all it holds, in `details.paths`.
  Where the disk can't tell two names apart, as on most Windows and macOS disks for case, the reason is `name_collision`, with every pair in `details.pairs`.
  Rename them on the machine that has the project and back up again, or restore on a system that holds them. A target folder Windows can't hold is `invalid_input` (exit 2): give another with `--into`.
  Where only writing would tell (on macOS, two Unicode forms of one name), the dry run warns `backup.name_collision`, and the restore finds out in its temporary folder before the project is written.
- **The review key** is trusted only by a person: at a terminal (standard input and output, no `--json`), after the restore the CLI shows the key's ID and the reviews it would verify, and asks `Trust it? Type yes to confirm:`.
  Typing yes writes `review-keys/<key_id>.key` (0400) and its trust record in the data folder, in this process, for exactly the key and reviews shown: a backup that changed while the prompt waited is refused (`conflict.stale_revision`) and nothing is trusted. Anything else leaves the restore standing with its approvals unverified.
  The project's key and name shown are its descriptor's, and every control character a backup's text holds prints as `\uXXXX`.
  Without a terminal, with `--json`, through MCP or over HTTP, nothing is trusted: each review verified on the source gets the warning `restore.seal_unverified` with the command to run, `shipfr backup trust <file>`.
- **`--dry-run`** checks the backup and answers what a restore would do (`would_write`, `would_register` or `would_relocate`, `would_import`), writing nothing, with the link audit: every link that resolved on the source and won't here, with why.
- **`--verify`** reads the restored project (the one registered under the backup's UID) against the backup at any later time, and writes nothing. It reads every content file once, for its SHA-256 and its identity, never through a link; a file grown past `EXPORT_FILE_MAX_BYTES` is listed as changed. A loss is `restore.differences` (exit 5) with the whole report in `details.report`; the text output prints the report, then the error. With `--into`, the folder must be where the project is registered (`invalid_input` otherwise); a backup whose project isn't registered here is `project.not_registered`. `--dry-run` and `--verify` go one at a time.
- **The link audit** resolves each link `backup.json` lists against what the target holds (the files a dry run would write, or the restored folder), this machine's registered projects and the repositories the project binds here. A link that resolved on the source and doesn't here is in `links.missing` with `why`: `not_registered`, `unavailable` or `archived` (another project), `not_bound` (a repository), `not_in_backup`, or `missing` (in the backup and gone from the folder). A link already unresolved on the source is in `links.already_unresolved`, never a loss. An apply warns `restore.link_missing` for the first 20 losses and counts the rest.
- The data (`--json`) is `BackupRestored`: `mode`, `backup` (`path`, `created_at`, `shipfr_version`, `root`, `review_key`), `project`, `target`, `files` (`state`: `written`, `present` or `would_write`; `count`), `registration`, `relocated`, `runtime` (`import`: `imported`, `kept`, `done`, `skipped` or a `would_` form; `claims`, `executions`, `dropped`, `epoch` `before` and `after`, `live_claims`), `review_key` (`included`, `key_id`, `trust`, `reviews`), `seals` (`verified_at_source`, `verified_here`, `lost` with `why`: `not_trusted`, `no_key`, `bad_seal`, `changed`, `missing` or `invalid`), `profiles` (`added`, `kept`), `index` (`entries`, or null) and `bindings` (one `shipfr project bind` command per repository the source bound; a backup whose binding isn't a repository key is `restore.invalid_backup`).
  It is ADR 0032's restore report, so it also has: `files.missing` and `files.changed`; `identity` (`checked`, and `differ` with `path`, `field` `uid`, `id` or `key`, `backup` and `here`; null in a dry run); `links` (`checked`, `by_kind`, `missing`, `already_unresolved`); `attachments` (`images` and `documents` carried, `missing`, `changed`, and `not_carried`: each image a body names that the backup doesn't hold, with why); `runtime.carried_live`, `runtime.executions_by_state` and `runtime.left_out`; `handoffs` (each execution its file leaves without an end: its `state` here, whether its `last_handoff` reads, whether its issue is `claimable`, and the `commands` to go on, empty unless its issue ID reads as one; null in a dry run); and `ok`.
  `ok` is true when no identity differs, no file is missing or changed, no link that resolved on the source is missing, every review verified on the source verifies here or waits only for a person's trust, the import isn't `skipped`, and no claim of the backup's is live. `index` is null in a dry run and in `verify`.
  An execution whose file isn't in the backup is left out with the warning `restore.row_dropped`; a carried profile that differs from this machine's is kept as this machine's, with `restore.profile_kept`.
- Text output: `Restored ATL  Atlas to ~/ShipFR/atlas.` (`Verified ATL  Atlas at ~/ShipFR/atlas against the backup.` for `--verify`), then the backup, the files, the identity, the links, the attachments, the runtime rows and the epoch, the key and its trust, the reviews verified here, the profiles and the index; then a list for each loss (`Links that resolved on the source and won't here (3):`, one `  <kind>  <from> -> <to>  (<why>)` each), the links `Already unresolved on the source, not losses`, the images not carried, `Work to pick up` with the commands, any `project bind` commands, and `No claim is live: an agent picks work up again by claiming the issue.` (`Nothing the source had is lost here. Nothing was written.` for a clean `--verify`). Each list shows its first 20 items, then `and <n> more: --json lists every one`. Every text from a backup or a file is printed with its control, bidi and invisible characters as `\uXXXX`.
- **`backup trust <file>`** needs a terminal (else `review.person_required`, exit 5) and the backup's project registered here (`project.not_registered`). It lists the reviews the key would verify: each the backup carried as verified whose path and SHA-256 in the registered folder are the backup's and whose seal the key verifies. Typing yes trusts it for them (`BackupKeyTrusted`: `trust` `trusted`); anything else is `invalid_input` (exit 2) and writes nothing.
  A key that is this machine's own (`own_key`), one already trusted for the same reviews (`already_trusted`) and one that verifies none write nothing.

## Upgrading a project's format

`project upgrade --dry-run` shows what moving a project's files to the newest format ShipFR knows would change, and `project upgrade --apply --plan-revision <revision>` does it ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#format-upgrades-calls-8-9)). The command is `project.upgrade`.

- **Exactly one** of `--dry-run` and `--apply` is given, and `--plan-revision` only with (and always with) `--apply`; otherwise `invalid_input` (exit 2).
- **This ShipFR has no upgrade step,** so every project answers `ATL  Atlas is at format 1, the newest this ShipFR knows: nothing to upgrade.` and nothing is written.
- **The dry run** reads only: the versions found per folder, the steps that apply, each file a step changes with a numbered line diff, the files left as they are and why, the sealed reviews and resolutions (never upgraded), the plan revision and the command to apply it.
  A file is left as `newer`, `invalid` (it doesn't parse, has no usable `schema_version`, or already breaks a rule), `refused` (a step can't change it within the editing profile or would make it break a rule; it is read-only, hard-linked or a link; another write left it blocked) or `no_step`. While a valid file a step applies to is left, the descriptor waits too, and a later dry run plans it with the rest.
- **The apply** plans again under the project lock: a plan that differs from `--plan-revision` is `upgrade.stale_plan` (exit 4) and nothing is written. Then it backs the project up into the data folder's `backups/` as `<KEY>-<stamp>-pre-upgrade.zip`, without the review key (a failure writes nothing), and replaces each file by one journaled write, records first and the descriptor last.
  A file changed since the dry run stops it with `conflict.stale_revision` (exit 4, `details.file` and `details.upgraded`): the files already done stay done, and a new dry run plans the rest. So does a rerun after a kill.
  A file the store refuses during the run (made read-only since the plan) stops it the same way, with the refusal's code (`io.failure`, exit 6), `details.upgraded` and `details.snapshot`.
- **Warnings:** `schema.unsupported` for each newer file and `upgrade.file_invalid` for each invalid one. A read of a project a step applies to notes `schema.upgrade_available` with the command, and writes nothing.
- The data (`--json`) is `ProjectUpgrade`: `project`, `mode`, `latest`, `descriptor_version`, `versions` (`folder`, `version`, `files`), `sealed`, `steps` (`id`, `from`, `to`, `files`), `files` (`path`, `from`, `to`, `steps`, `revision`, `new_revision` and, on a dry run, `diff`: `op` ` `, `-` or `+`, `line`, `text`), `left` (`path`, `version`, `reason`, `message`), `plan_revision`, `snapshot` (`path`, `size`, after an apply that wrote) and `up_to_date`.

## Checking a project's files

`project check [<folder>]` judges every file of a project folder against the [file format](../../../docs/format/README.md), registered or not, as ShipFR's reads judge it ([ADR 0037](../../../docs/adr/0037-the-published-file-format-its-corpus-schemas-and-project-check.md#shipfr-project-check-call-3)). It is for a tool's author as much as for a person: its `--json` answer is what the [conformance corpus](../../../docs/format/conformance/README.md) compares. The command is `project.check`.

- **The folder:** the one given, exactly (one with no `.shipfr/project.md` is `not_found.project`, exit 3, even inside another project; one that doesn't exist is `invalid_input`, exit 2). Without one, the project the current folder is in, in this order: the nearest folder at or above it that holds `.shipfr/project.md`, registered or not; else the registered project another worktree of its repository or a [repository binding](#through-a-repository-binding) reaches, so it works from a bound code repository and its worktrees; else `not_found.project`. The registry and Git are only read. `--project` is a usage error, and a folder is checked the same way registered or not.
- **Read-only:** it runs in the CLI's own process, never through the service, and registers nothing, builds no index, takes no lock and changes nothing in the project or the data folder (an unregistered check doesn't even make the data folder). It works offline and with the service down.
- **What it reads:** `.shipfr/project.md`, every record folder under `.shipfr/`, the workflow and import config files, and the documents the descriptor mounts. A name a reader skips isn't listed.
- **The answer:** `ProjectCheck`: `root` (the folder checked), `files` sorted by path, each `{ path, kind, state, diagnostics }` (`kind` one of `PROJECT_FILE_KINDS`; `state` `valid`, `newer` or `invalid`; every diagnostic with `code`, `severity`, `message`, and `key` and `line` when it has them, errors first), and `counts` (`files`, `valid`, `newer`, `invalid`, `errors`, `warnings`, `notes`).
- **Exit:** 0 with no error (warnings and notes allowed), the check as `data`. Any error is `validation.failed` (exit 5), with the same `{ root, files, counts }` in `error.details`, message `3 files are invalid; nothing was changed.` (`1 error found` when the only error is the descriptor's `workflow.invalid`, which leaves its file valid), hint ``Fix each error listed above, then run `shipfr project check` again.`` (with `--json`, ``Each file and its diagnostics are in error.details.files: fix each error, then run `shipfr project check` again.``)
  So `jq '.data // .error.details'` reads the check either way.
- **Text output:** the folder and the counts, then each file with a diagnostic, by its worst one (files with an error first, then a warning, then only notes), its state coloured by that severity, each diagnostic under it; a file with none isn't listed. So a descriptor whose only error is `workflow.invalid` shows as `valid` among the files with an error. Paths and messages are printed with control characters escaped. With an error, the error follows on standard error:

```text
Checked ~/dev/messy: 18 files (8 valid, 10 invalid); 22 errors, 8 warnings, 1 note.

invalid  .shipfr/issues/MSY-3-missing-keys.md  (issue)
  error            `title` is required. (validation.missing_key)
...
valid    .shipfr/issues/MSY-8-renamed.md  (issue)
  warning line 4   The file name starts with MSY-8, but `id` is MSY-80; the name is only a hint. (identity.file_name_mismatch)
error: 10 files are invalid; nothing was changed. (validation.failed)
hint: Fix each error listed above, then run `shipfr project check` again.
```

There is no MCP tool or HTTP route for it: it reads a folder its caller names, so it runs only in the caller's process.

## Archiving and unregistering a project

`project archive [<ref>]`, `project unarchive [<ref>]` and `project unregister [<ref>]` ([ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#archiving-and-removing-a-project)) change this machine's registry only:
no project file is written or deleted.
The project is the `<ref>` (a key, UID or path) or `--project`, not both; one of them is needed, even in a project folder.
Each prints what it did and the command that undoes it (`Undo: ...`); a person runs them, so there is no MCP tool.

- **`project archive`** (`ProjectArchiveResult`: `changed`, `project`, `undo`) sets `archived_at`.
  Archiving an archived project changes nothing (`changed` false).
  It is refused while an issue has a live claim (`conflict.claim_held`, `details.claims`, with the hint to release or `project reset-claims`), while a ShipFR write is interrupted (`conflict.write_interrupted`) or while `runtime.sqlite` can't be read (`store.runtime_invalid`).
- **An archived project** is listed and read as ever (`issue list`, `issue show`, `doc show`, search inside it), but every write to it, its descriptor and its issues, and every claim, is refused with `project.archived` (exit 4).
  `issue ready` returns no rows and the warning `project.archived`; `issue next` is refused with `project.archived`.
  `search --all` leaves it out and says so; `--archived` searches it too.
- **`project unarchive`** removes `archived_at`. It is never refused.
- **`project unregister`** (`ProjectUnregisterResult`: `project`, `undo`) deletes the registry entry, refused like an archive while a claim is live or a write interrupted.
  Its claims and receipts stay in `runtime.sqlite`, so `project add` in the folder (the `undo`) brings it back with the same UID.
  An unavailable project is unregistered without those checks: that is how a deleted folder is forgotten.
- **An unavailable project** (its folder or descriptor can't be read; `state` `missing`, shown as unavailable): naming it by UID or path is `project.unavailable` (exit 6), with `details.uid` and `details.path` and a hint naming `project relocate` and `project unregister <uid>`.
  A key can't name it: `not_found.project` then carries `details.unavailable`, each `uid` and `path`, with a hint to use one of them.

## Search

`search [words...]`, `index status` and `index rebuild` ([ADR 0011](../../../docs/adr/0011-search-through-a-rebuildable-index.md)). Search is always current: files changed since the last search are read again first ([how](../../core/docs/search.md)).

- `search` (`SearchResult`): `query`, `scope` (`project`, or `workspace` with `--all` or outside any project), `projects` searched, `hits`, `total` (every hit), `offset`, `index` (`file`, or `memory` when `index.sqlite` couldn't be used),
  and for a workspace search `unavailable` (each project it couldn't read, `uid` and `path`, also one `project.unavailable` warning each) and `archived_left_out` (how many archived projects it left out; `--archived` searches them too, and goes only with a workspace search).
  The text form ends with `N archived projects left out (--archived to search them).` when there are.
  Each hit has `kind` (`issue`, `document` or `comment`), `project`, `match` (`id` or `path` for the exact reference, first; `text` otherwise), `title`, `snippet` (plain text with no Markdown syntax, one line, at most about 160 characters, `…` where cut), `highlights` (`[start, end)` ranges in the snippet, UTF-16), `heading` (the heading of the body's section the match is in, or null) and `archived` (its project is archived).
  Text hits come with every word in the ID, path or title first, then in the headings or labels, then anywhere, the more linked first in each ([the rule](../../core/docs/search.md#answering)).
  An issue adds `id`, `uid`, `status`, `status_label` and `status_category` (its state's label and category in its project's workflow; null when the status isn't one of its states) and `file` (`.shipfr/issues/<name>`); a document `path`, `mount` and `archived_at` (when it was archived, else null: an archived document ranks after the active hits of its band, and the text form marks it `archived <day>`; `archived` stays its project's); a comment its `id` (`ATL-42-c3`), `uid`, `issue` (`uid`, `id`), `actor`, `created_at` and `file` (`.shipfr/comments/<name>`), with its issue's title as `title`.
  `--limit` (1 to 100, default 20) and `--offset` page.
  Filters narrow it, alone or with words ([how](../../core/docs/search.md#filters)):
  - `--kind issue|document|comment`, repeated or comma-separated, any of them;
  - `--type <type>`, an issue type the projects searched use;
  - `--status <status>`, a state's slug or label in the project's workflow, else a category (`backlog`, `unstarted`, `started`, `review`, `done`, `canceled`);
  - `--label <label>`, repeated or comma-separated, all must match;
  - `--assignee <name>` and `--claimed-by <actor>` (the holder of the issue's live claim), any case.

  With a filter and no words, it lists what the filter keeps: issues in their project's order, then documents and comments by path.
  An unknown status or type is `invalid_input` (exit 2) with the known ones listed, and so is a search with neither words nor a filter.
  Type, status, label, assignee and claim holder are issue fields: with any of them documents and comments are left out, and the text form says so (`Documents and comments left out: these filters are about issues.`).
  The result adds `filters` (as resolved: `type` in lower case, `statuses` naming each project's slugs for `status`), `kinds` (the matches of each kind under the other filters) and `kinds_left_out`.
  The text form prints each hit (ID or path, its title, `› heading` when there is one, an issue's state label in parentheses (the slug when the workflow has no such state), `archived` for an archived project's) with its snippet indented under it, matches in bold on a terminal, then the count with the filters (`2 matches with type feature, label ops.`); no match is `No matches for "<query>" in <project>.` (with the filters, `... with <filters>.`; with no words, `Nothing in <project> has <filters>.`) with exit 0.
- `index status` (`IndexStatus`):
  `file` (`path`, `state`: `ok`, `missing`, `older`, `newer`, `damaged`, `foreign`, `not_a_file` or `unreadable`, `schema_version`, `size`), `fts5`, and for each project (or `--project`'s) `state` (`fresh`, `stale`, `empty`, `unavailable`), `issues`, `documents`, `out_of_date` and `indexed_at`.
  It writes nothing.
- `index rebuild` (`IndexRebuild`): `file`, `index`, `projects` (each with `issues` and `documents`) and `took_ms`. `--project` rebuilds only that project's part. A file at `index.sqlite` that isn't ShipFR's index is refused (`store.index_unavailable`, exit 6) and left as it is.
- **Warnings:** `index.rebuilt` when a damaged or earlier index was replaced, `index.bypassed` when the search answered from an index in memory (the file is newer, another program's, not a regular file, unwritable or busy).

## Secrets

Each command that writes text to a project file takes `--allow-secret` ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#secrets-stay-out-ship-104-calls-4-5), [the rules](../../core/docs/secrets.md)): `project create` and `add`, `issue create`, `edit` and its shortcuts (`move`, `block`, `dep`, `relate`, `duplicate`, `ac`, `note`), `comment`, `link`, `unlink`, `plan`, `evidence`, `ask`, `claim`, `submit` and `bulk`, `request answer` and `withdraw`, `doc create`, `update`, `append` and `rename`, the `create` and `edit` of milestones, epics, cycles, views and releases, `release ship`, `rollback` and `notes`, `execution start`, `resume`, `progress`, `handoff`, `cancel` and `retry`, `control ack`, and `import backlog-md` and `bundle`.

- **Without it,** a write that would add a secret is `content.secret` (exit 5): `ATL-42's body would hold a secret (github_token, line 12), so nothing was written.`, with the hint `Remove it, or run the command again with --allow-secret if it is meant to be there.`. The file keeps its bytes, and so does every other file the write would make (a reopen's or an override's review); `issue submit` checks its summary against its execution's file before it moves the issue (a secret the file already holds is not new). An import is refused whole, naming each file. A command without `--allow-secret` (`doc mount`, `project bind`, `workflow use`, `issue next --start`) has a hint that says to remove it instead.
- **With it,** the write goes ahead, `meta.warnings` has `content.secret_allowed` (text: a `warning:` line), and the activity entry has `allow_secret: true`.
- **A secret already in a file** doesn't stop another edit of it; reading the file warns `content.secret_suspected` with the part and line (`issue show`, `project show`, and a comment, document, execution, review or request read), and `search` never finds or shows it. A frontmatter key that is itself a secret is named `frontmatter`.
- **No address holds the token:** `shipfr open`, `service status` and `mcp setup` print addresses without it, and the service refuses a URL whose query names `token`, `access_token` or `key`.

## Running a write again safely

`issue create` and `issue edit` take `--idempotency-key <key>`: 1 to 128 letters, digits, `.`, `_`, `:` or `-`, such as a new UUID for each intended change (`--idempotency-key "$(uuidgen)"`). Any other key is `invalid_input` (exit 2).

- The same key with the same command and values (from any folder of the same project, in-process or through the service) is applied at most once.
  Running it again prints the first run's result, exit 0, with the warning `idempotency.replayed` (`meta.warnings`, or a `warning:` line on stderr), and writes nothing, even if the issue has changed since.
- The same key with other values, another project or the other command is `conflict.idempotency_reused` (exit 4); `details` has the `idempotency_key`, the `operation` it was used for and when (`created_at`). Nothing is written.
- A run that wrote nothing (a stale revision, a refused or invalid file, a bad value) leaves the key free, so read again and retry with the same key.
- A run that stopped mid-write (its process was killed) can be run again with the same key: the write journal settles it first, so the change is applied once and the result printed (with `idempotency.replayed` if the first run had applied it).
  If the issue was changed by something else in between, the run fails with `conflict.write_interrupted` (above).
  A key left by v0.3 or earlier answers `conflict.idempotency_pending` (exit 4): check the issue, then use a new key.
- Keys and their results are kept for 7 days in `runtime.sqlite` in the data folder ([the runtime store](../../store/docs/data-folder.md#the-runtime-store-runtimesqlite)); after that the same key counts as new.
  Every write to an issue uses the runtime store (the write journal), so one that can't be used stops issue writes with `store.runtime_invalid` (exit 6); reads still work.

## Claiming an issue

`issue claim <ref>` gives you a lease on an issue so nobody else takes it while you work ([ADR 0009](../../../docs/adr/0009-claims-are-leases-in-the-runtime-store.md)).
`issue renew <ref>` extends it, `issue release <ref>` ends it, and `issue revoke <ref>` lets a person take back an issue someone else holds.
Claims live in `runtime.sqlite` in the data folder, never in project files.

- **Who you are:** `--actor <name>`, else `SHIPFR_ACTOR`, else your OS user name.
  **CLI commands by one actor share that actor's claims** (one holder token per actor, kept in the data folder's `holders/`, never printed or typed).
  So two agents on the CLI must use different actors, or MCP, where each session is its own holder.
- **How long:** `--for` on `claim` and `renew`: minutes (`30`, `30m`, `90 minutes`) or hours (`2h`), 1 minute to 24 hours; default 60 minutes for a claim, the claim's own length for a renew.
- **Claiming one you already hold** renews it. Releasing one nobody holds, or revoking one that has no live claim, is `change: "none"`, exit 0.
- A lease ends at `expires_at`, judged against the clock when the next call looks; a clock set back by more than 1 s ends every live lease, never lengthens one.

`issue claim`, `renew`, `release` and `revoke` (`IssueClaim`):

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "issue": { "uid": "019b...", "id": "ATL-42", "title": "Add email sign-in", "file": ".shipfr/issues/ATL-42-add-email-sign-in.md" },
  "change": "claimed",
  "claim": {
    "actor": "claude-1", "via": "cli", "agent": null, "session": null, "generation": 3, "claimed_at": "2026-12-02T10:40:00.000Z",
    "renewed_at": "2026-12-02T10:40:00.000Z", "expires_at": "2026-12-02T11:40:00.000Z"
  }
}
```

- `change` is `claimed`, `renewed`, `released`, `revoked` or `none`. `claim` is the claim now: yours after a claim or renew, null after a release or revoke.
- `execution` (`ExecutionChange`: `change` and the `ExecutionSummary`) is there when the call opened or kept one (`claim --start`: `started` or `unchanged`) or ended the live one (a release or revoke: `ended`). Text output adds an `Execution` line ([executions](#executions)).
- `via` is `cli`, or `mcp` and the MCP client's name. `generation` grows by one each time the issue is claimed anew, never on a renew.
- `agent` and `session` name the agent profile and the MCP session that hold it ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#sessions-and-attribution)):
  set for an MCP session started with `mcp start --agent`, `session` for any MCP session, and null for the CLI (which takes no `--agent`) and for claims made before `runtime.sqlite` schema 5.
  Text output adds `agent <name>` after `via`: `Claimed by  dana (mcp claude-code, agent claude-1)`.
- Someone else holds it: `conflict.claim_held` (exit 4), naming the owner and when the lease ends (text adds `Lease ends` in [local time](#text-and-json) under the message); `details` has `actor`, `via`, `agent`, `session`, `generation`, `claimed_at` and `expires_at`.
  Pick other work or wait; a person can `issue revoke` it.
- `renew` without a live claim of yours: `conflict.claim_lost` (exit 4), `details.reason` `expired`, `released`, `revoked`, `superseded` (someone claimed it after yours ended, or a new session resumed your execution: then `details.execution` and `details.session` name it),
  `reset` (the project's claims were reset, or ShipFR recovered an interrupted write) or `never`.
  The hint ends with the exact command to claim it again.
- Text output: `Claimed ATL-42  Add email sign-in` (or `Renewed the claim on`, `Released`, `Revoked the claim on`), then `Claimed by`, `Until` (in [local time](#text-and-json), the ISO value beside it) and `Generation`;
  with nothing to do, `ATL-42  Add email sign-in is not claimed; nothing to release`.
- `claim` has `epoch`, the project's claim epoch when it was granted (below).

### Who holds what

`claim list` lists the project's live claims, and `claim list --all` every registered project's: who is active, from one read of `runtime.sqlite` that reads no issue file ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#active-agents-across-projects-ship-327-call-15)).
A claim whose lease ended, or that a reset ended, isn't listed. `--all` with `--project` is a usage error (exit 2).

`claim list` (`LiveClaimList`, command `claim.list`):

```json
{
  "projects": [
    {
      "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
      "claims": [
        { "issue_uid": "019b...", "claim": { "actor": "claude-1", "via": "cli", "agent": null, "session": null, "generation": 1, "epoch": 1, "claimed_at": "...", "renewed_at": "...", "expires_at": "2026-12-02T11:40:00.000Z" } }
      ]
    }
  ],
  "holders": ["claude-1", "codex-1"],
  "total": 3
}
```

- `projects` lists only projects with a live claim, as `project list` orders them; each project's claims by holder, then lease end. `holders` are the distinct actors, and `total` counts the claims.
- A `runtime.sqlite` that can't be read gives empty lists and the warning `claims.unavailable`.
- Text output: `2 agents active, 3 claims, in 2 projects`, then `PROJECT`, `ISSUE` (the UID), `HOLDER` and `UNTIL` (in [local time](#text-and-json)), and the command that shows an issue by its UID; with none, `No agents active: no one holds a claim in any registered project.` (`in this project.` without `--all`).

### Changing the status of a claimed issue

Only the holder of a live claim changes a claimed issue's `status` or blocks and unblocks it (all five blocked keys, `CLAIM_PROTECTED_FIELDS`).
`issue edit --status`, `issue block` and `issue unblock` send the claim of `--actor` (else `SHIPFR_ACTOR`, else your OS user name), from that actor's holder file, only if the actor ever claimed (otherwise only its name, for the hint); no option takes a token.
Other fields (`--title`, `--priority`, labels and the rest) stay open to anyone.

- Someone else holds it: `conflict.claim_held` (exit 4), naming the owner; nothing was written. The hint ends with the command to claim it once it is free.
- Your claim ended: `conflict.claim_lost` (exit 4) with `details.reason` as for `renew`, `generation` and `your_generation`. The hint ends with the exact command to claim it again.
- Both carry `details.submitted`, the fields you sent (never a token), so a script can resend them after claiming again. The fence is checked before the revision, so a stale agent learns it lost the claim before it learns the file changed.
- Nobody holds a live claim and yours didn't end: the edit goes through as before.

### Resetting a project's claims

`project reset-claims` ends every live claim in the project at once by moving its claim epoch on, for a person who knows the agents that held them are gone.
`--actor` names who did it.
ShipFR does the same by itself when it recovers a write that was killed mid-way, since the process that held a claim may be the one that died.

```json
{ "project": { "uid": "019b...", "key": "ATL", ... }, "epoch": 2, "ended": 2, "reset_at": "2026-12-02T10:40:00.000Z" }
```

Text output: `Reset the claims: 2 live claims ended` (or `none was live`), `Epoch` and `At`. Every earlier holder's renew or status change then fails with `claim_lost`, reason `reset`, until it claims again.

## The ShipFR home

[ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md): the folder of project folders, `~/ShipFR` unless `shipfr home set` chose another; `SHIPFR_PROJECTS_HOME` (absolute; relative is `invalid_input`, exit 2, for every command that uses the home) overrides both.

- `project create <KEY> [--name] [--folder] [--description]` (`CreateProjectResult`): `change` (`created`), the `project` (as `project show`), and `home`: its `path`, `source` (`env`, `config` or `default`) and `git` after the write.
  The text form prints the project, its UID, its mounts (`docs, decisions`) and the home's Git state with what to commit (ShipFR never commits).
  Refused before any write: an invalid key, name, description or folder (`invalid_input`; a folder name Windows can't hold gives `details.reason` `windows_name` and `details.folder`), a home that is not a folder, a key a registered project has (`conflict.key_taken`), or an existing `<home>/<folder>` (`conflict.folder_exists`).
- `home` (`HomeInfo`): `path`, `source`, `exists`, `git` (`state`: `none`, `unavailable` or `repository`; `branch`, a full ref or null; `uncommitted`, a count or null) and `projects`:
  each folder directly in the home holding `.shipfr/project.md` (`folder`, `path`, `uid`, `key`, `name`, `state` and `hint`), then each registered project whose folder in the home is gone.
  `state` is `registered`, `unregistered` (`hint` is its `shipfr project add` command), `registered_elsewhere` (its UID is registered at another path; `hint` says what to run) or `missing`.
  Writes nothing and never creates the home.
- `home set <path>` (`SetHomeResult`): `previous` (the home the setting gave before) and `path` (absolute, with its parent's real path; the folder need not exist).
  Refused (`invalid_input`, `details.reason`): inside the data folder (`inside_data_folder`), or onto something that is not a folder (`not_a_folder`).
  With `SHIPFR_PROJECTS_HOME` set it is still written, with the warning `home.overridden`.
- `project list` (`ProjectList`) gives each project's `location`, `home` (directly in the home) or `folder` (anywhere else), and the `home` it was judged against; the text form's `IN` column. `workspace` (`WorkspaceInfo`) adds `home` (`path` and `source`).

## From another Git worktree

A command run in another Git worktree of a registered checkout's repository works on the registered checkout's queue ([ADR 0008](../../../docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md)):
`data`'s project path is the registered checkout, and `meta.worktree` is the root of the worktree the command ran in (absent when it ran in the registered checkout, or with `--project` from elsewhere).
This includes linked worktrees nested inside the registered checkout, such as `.claude/worktrees/feature`.
Text output adds `(from worktree <root>)` to the project line, and `project show` a `Worktree` line.
`project add` there answers `already_registered` with the registered project.

While the registered checkout is off its home branch (another branch, a detached HEAD, a rebase), the project is paused: `issue create`, `issue edit`, `issue claim` and `issue renew` fail with `conflict.branch_switched` and nothing is written (nor is an interrupted write settled);
`issue release` and `issue revoke` still work: the runtime store records the end of the execution they end, and its file gets `## Ended` from the next claim or start on the issue once the project is writable again.
Reads work with the warning `project.branch_switched`.
When the registry records a repository but Git can't be run, or the checkout is no longer in that repository, the same calls fail with `store.git_unavailable` and reads warn `project.git_unavailable`.
While a Git command is at work in the registered checkout (a `git switch` or `git pull` still checking files out), a write or a claim waits up to 5 s for it, then fails with `store.git_busy`; `issue renew`, `issue release` and `issue revoke` still work, the last two as in a paused project.
The first write or claim on a project registered before this records its home branch, with the warning `project.home_branch_recorded`.

## In a copy of a registered project

A folder that holds a registered project's UID at another path, while the registered path still holds it, is a copy: a second clone, a copied or synced folder ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)).

- **`project add`** there asks at a terminal (standard input and output a TTY, no `--json`): "1) another checkout of ATL, sharing its issues, or 2) a fork", with how many files of the copy's `.shipfr/` differ. Any other answer changes nothing.
  Without a terminal it is `project.copy_found` (exit 4), `details` `{ uid, key, registered_path, path, revision, differs }`, and nothing is written.
- **`project add --attach`** records the folder in the registered entry's `checkouts`, writing nothing in either folder: `outcome` `attached`, `checkout` (the folder), `differs` (`{ paths, more }`: each `.shipfr/` path that differs, at most 50, and a count of the rest) and the warning `project.checkout_differs` when any differ. When the two can't be compared (a `.shipfr/` that can't be listed), `differs` is absent and the warning says so.
  Commands in an attached checkout then work as in a worktree: `meta.checkout` is the folder, text adds `(from checkout <path>)` to the project line, and `project show` a `Checkout` line; `project show` lists the entry's `Checkouts`.
  An entry holds at most 32 (`invalid_input` naming `project detach`).
- **`project add --name <name>`** in a copy at a terminal asks the same question; answer 2 forks under that name, answer 1 is refused (a name is a fork's). Without a terminal, `--name` still needs `--init` or `--fork`. A folder that is no copy gives that usage line; any other refusal (a moved folder, an attached one, a name of two lines) keeps core's message and hint. Refusing `copy`, core says why in `details.reason`: `none`, `moved`, `attached` or `worktree`.
- **`project add --fork [--name <name>]`** gives the copy a new UID by one edit to its `.shipfr/project.md` (`uid`, `forked_from` and `name` when given): `outcome` `forked`, `forked_from` `{ uid, at }`, and the project under its new UID. `--fork` reads the copy's revision first, and a descriptor changed between is `conflict.stale_revision` (exit 4). `project show` adds a `Forked from` line.
  The fork keeps the key, so `--project ATL` is `scope.ambiguous`: name it by its path or UID.
- **`project detach [path]`** (`project.detach`, `DetachCheckoutResult`: `project` and `path`) removes the checkout, by path when its folder is gone. A folder not attached is `invalid_input`.
- **`project relocate`** in an attached checkout makes it the registered path and attaches the old one (`previous_state` `attached_checkout`). When the two `.shipfr/` differ it asks at a terminal (`[y/N]`), and is otherwise `conflict.checkout_differs` (exit 4, `details.differs`, null when they couldn't be compared, which counts as differing) unless `--accept-differences` is given.
- **Every other command** in a copy is still `conflict.project_moved`, with the hint "Run `shipfr project add` here to attach this checkout or fork it."

## Through a repository binding

A folder that no descriptor and no worktree rule places, in a Git repository a project binds, reaches that project ([ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md#finding-a-folders-project)):
every worktree of the repository matches, inside the binding's `path_base` (the longest wins).
`meta.binding` is `{ "key", "path_base", "root" }`, `root` being the work tree the command ran in; it is present only for this route, and `meta.worktree` keeps its meaning.
Text output adds `(bound repository <key>, <root>)` to the project line, and `project show` a `Reached` line and a `Repositories` table (each `bound here, <path>` or `not bound on this machine`).
In `project show --json` each bound repository's `local` also has `folder`: the folder of the checkout the binding covers, or null when it isn't on the disk now or the disk doesn't answer within half a second. No other command looks, so no other answer has it.
A nearer `.shipfr/project.md`, registered or not, always decides first.
A folder in Git that reaches no project gets `scope.no_project` with the hint to run `shipfr project bind --project <KEY>`; when its `origin` is a remote a project lists, the hint is the exact command and `details.bind` holds it.
Two bindings of one repository and `path_base` (only in a hand-edited registry) are `scope.ambiguous` with `details.candidates`.

`project bind` (`project.bind`, `BindingResult`): `change` (`bound`, `bound_here`, `unchanged`), `repository` (`key`, `remote`, `path_base`, `local`: `common_dir` and `path`, the checkout it ran in), `project`, `previous_revision` and `revision` of the descriptor.
Refusals: `conflict.binding_taken` (exit 4, `details.reason` `repository`, `key` or `inside_project`, and `details.project`), `binding.not_a_repository` (exit 2), `invalid_input` (`details.reason` `remote`, `path_base` or `key`), `scope.no_project` without `--project` in a folder of no project.
`project unbind <key>` (`project.unbind`): `change` `unbound` or, with `--local`, `unbound_here`; an unknown key is `not_found.binding` (exit 3, `details.repositories`).
The descriptor's write is journaled and made under the project lock against the descriptor just read (a change in between is `conflict.stale_revision`, nothing written); unlike `doc mount` it takes no `--expected-revision` or `--idempotency-key`, since running it again answers `unchanged`.
It publishes `project.edited` with `fields: ["repositories"]`.

## Agent profiles

`agent add <name> [--client C] [--notes TEXT]`, `agent list`,
`agent show <name>` and `agent remove <name>` keep the user's agent profiles in `agents.json` in the data folder ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#agent-profiles), [the file](../../store/docs/data-folder.md#agent-profiles-agentsjson)).
A profile is a descriptive label for a coding agent, chosen with `shipfr mcp start --agent <name>`; it proves nothing, and any process running as the user can start a session with it.
They take no `--project`: profiles belong to the user.

- **`AgentProfile`:** `name` (1 to 32 characters: a lowercase letter, then lowercase letters, digits and `-`, such as `claude-1`; unique), `client` (what it runs in, such as `claude-code`: one line, at most 64 characters, shown and never checked; null when not given),
  `notes` (at most 1,000 characters, tabs and line breaks allowed; null when not given) and `added_at`.
- `agent add` and `agent remove` answer `AgentChange`: `{ "change": "added" | "removed", "agent": AgentProfile }` (the profile as it was, for a removal).
  `agent list` answers `AgentList`, `{ "agents": [...], "path": "<data folder>/agents.json" }`, in the order they were added; `agent show` answers the `AgentProfile`.
- A bad name or value is `invalid_input` (exit 2, `details.field`); a name in use is `conflict.agent_exists` (exit 4, `details.agent` is the existing one); an unknown name is `not_found.agent` (exit 3) with the known names in `details.agents`;
  an unreadable, malformed or newer `agents.json` is `store.agents_invalid` (exit 6), never overwritten.
- Removing a profile changes nothing else: claims keep its name as text. An MCP session can no longer start with it.
- Text output: `agent list` prints `2 agent profiles`, then NAME, CLIENT and ADDED columns; `agent show` prints `Agent  <name>`, `Client`, `Added` and the notes; `agent add` the same under `Added the agent profile <name>`, then the `mcp start --agent` line to use it.

## Executions

An execution is the record of one claim's work on an issue ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#the-execution-file)):
a Markdown file in the project, `.shipfr/executions/<issue id>-e<n>.md`, numbered per issue (`ATL-42-e1`, then `-e2`), committed with the project like its issues.
Its frontmatter says who started it under which claim generation and when; entries are appended under it and never rewritten.
Whether it is still live is the claim's, kept in `runtime.sqlite`, never in the file.

- **`execution start <issue>`** (`ExecutionStart`): claims the issue as `issue claim` does (or renews the actor's live claim) and opens an execution under it in one step, under the project lock and with the write journal:
  the row in `runtime.sqlite` in the claim's transaction, then the file with its frontmatter and no entries.
  `change` is `started`, or `unchanged` with the actor's live one (its file made again if it went missing).
  Someone else's live claim is `conflict.claim_held` (exit 4) and nothing is opened.
  `--idempotency-key` makes a resend return the first call's claim and execution.
  The runner and the place ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)): `--runner`, `--runner-instance` and `--controls` (else `SHIPFR_RUNNER`, `SHIPFR_RUNNER_INSTANCE`, `SHIPFR_RUNNER_CONTROLS`) are written as the frontmatter's `runner` mapping;
  when the folder (`--folder`, absolute, else the current one) is a Git work tree, the file starts with `## Workspace 1` (see below), and the told place flags write it as told.
  A bad runner or place is `invalid_input` (exit 2, `details.field` such as `runner.name` or `workspace.repository`) and nothing is written; runner or place flags without `--start` on `issue claim` and `issue next` are a usage error. A bad `SHIPFR_RUNNER*` value is a usage error naming the variable, here and at `mcp start`. `--controls` and `SHIPFR_RUNNER_CONTROLS` take `none` (or nothing) for none, else known controls; `none` beside a control is refused.
  Reading a file, a runner never makes it invalid: one that breaks the rule is ignored with the warning `execution.runner_ignored`, and a control this version doesn't know with the note `execution.unknown_control`.
  Text output adds `Runner` and `Workspace` lines.
  The dispatch key ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)): `--dispatch-key` (1 to 200 characters of `A-Z a-z 0-9 . _ : / -`) is written as the frontmatter's `dispatch_key`, and `--retry-of` (an execution of the same issue) as `retry_of`.
  Before claiming, under the project lock, a start with a key looks among the attempts started on this machine, then through the project's execution files ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-dispatch-key-used-here-names-one-attempt-for-good-ship-751)): the attempt with that key is returned as it is, ended included, with `missing` when its file is gone, and for whichever issue the key is sent, with `change: "unchanged"` and `dispatched: true`, and nothing is claimed or written; `claim` is the caller's live claim on its issue, or null. Text output says `Already dispatched` and that nothing was started.
  A malformed key, a `--retry-of` that isn't an execution of the issue, and a key over the actor's live execution started without it (`details.reason` `live_execution`) are `invalid_input` (exit 2); the dispatch flags without `--start` are a usage error. A key or `retry_of` a file breaks the form with is read as absent, with the warning `execution.dispatch_ignored`.
  `issue claim --start` and `issue next --claim --start` do the same (MCP: `start: true` on `issue_claim` and `issue_next`); `--start` without `--claim` on `issue next` is `invalid_input`, and `issue renew` takes none.
- **How it ends:** `issue release` ends it as `released` and `issue revoke` as `revoked` (with `By`), each appending `## Ended` (`At`, `Reason`) and inserting `ended_at` and `outcome` before the closing `---`, the only time the frontmatter changes.
  A lease that runs out is `expired` and a reset or recovery `reset`: reads derive them at once, and the next claim or start on the issue records them in the file.
  An execution with no end in its file and no row in this machine's `runtime.sqlite` (copied, restored, from another machine) is `orphaned`.
- **States:** `running` (no end recorded here and its claim live at its generation), `waiting` (running, and the last entry is a Progress with a `Blocker` or a Handoff with `Open input`, or a pending [request](#requests) names it), `submitted`, `released`, `revoked`, `expired`, `reset` and `orphaned`.
  `last_update` is the later of the last entry's `At` and the holder's last call on the issue.
- **`execution list`** (`ExecutionList`): the project's executions, newest first, with `--issue`, `--agent`, `--live` or `--ended`; 20 a page (`--limit` 1 to 100).
  Each row (`ExecutionSummary`) has `uid`, `id`, `file`, `issue` (`uid`, `id`), `agent`, `actor`, `via`, `session`, `generation`, `started_at`, `ended_at`, `state`, `last_update`, `entries` (a count), `phase` (the newest progress report's `Phase`, or null), `latest` (the newest progress report, handoff or submit: `kind`, `n`, `at` and `text`, the text plain on one line, cut at a word to about 280 characters with `…`; null before the first), `blocker` (while `waiting`, the question it waits on, the same way; else null), `runner` (`name`, `instance`, `controls`; null when none was recorded), `dispatch_key` and `retry_of` (null when none), `workspace` (the latest `## Workspace` entry: `n`, `at`, `repository`, `branch`, `head`, `base`, `worktree`, `isolation`, `source`, `paths`, `paths_truncated`; null before the first), `worktree_path` (the absolute work tree of its latest place read from Git on this machine, from `runtime.sqlite`; null elsewhere, or when told or unknown), `work_folder` (with `--issue`, on a live row only: the folder of that work tree to start in, the binding's `path_base` or the project's own folder in its repository; null when it isn't on the disk now, the disk doesn't answer within half a second, or the work tree is in no repository of the project), `overlaps` (other live attempts it shares a path or worktree with, below; empty when ended), `revision` and `diagnostics`; never the whole text.
  `agent` and `actor` say who runs a live attempt by this computer's record, not by its file ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-this-computers-record-says-who-runs-a-live-attempt-ship-713)). A file that says otherwise is the warning `execution.holder_mismatch` in the row's `diagnostics`, and in `issue show`'s warnings: `details` (`HolderMismatchDetails`) has `execution`, `file`, `agent`, `actor` and `from_file` (what the file says).
  `state` and `ended_at` are this computer's record too, for an attempt it has one of ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570)). A file that says otherwise, as after a `git pull`, is the warning `execution.state_mismatch` in the same places while the attempt runs, and in `execution show` alone once it ended: `details` (`StateMismatchDetails`) has `execution`, `file`, `state`, `ended_at` and `from_file` (`outcome` and `ended_at`, what the file says).
  An attempt started on this machine that no file holds, as after a `git pull`, is there from its record ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-started-here-outlives-its-file-ship-751)), with `missing` (`missing`, or `altered` when the file of its name can't be read), `entries` 0 and an empty `revision`. While it runs it has the warning `execution.missing` in the same places, naming the commands that end it: `details` (`MissingExecutionDetails`) has `execution`, `file` and `problem`. Once it ended, only `execution show` and a used dispatch key tell of it.
  Its issue, runner, dispatch key and `retry_of` are the record's too; a file that differs is `execution.holder_mismatch`, `from_file` then having `issue_uid`, `runner`, `dispatch_key` and `retry_of` as well.
  When another attempt's file has its name, a report is `validation.failed` with `details.reason` `another_attempt` and a hint that gives the way on. A release, a revoke and a submit go through, with the warning `execution.missing`: that file wasn't written.
  Text output prints these warnings under the list, and `(missing here)` or `(altered, can't be read)` after the file.
  Text output adds a WHERE column, "on <branch> in worktree <name> of <repository> (<isolation>)", only when a listed execution recorded where it works, a RETRY OF column only when one retries another, and an OVERLAPS column (the other attempts' IDs) only when one overlaps.
  It reads each file's frontmatter and `runtime.sqlite` once, read-only.
- **`execution show <ref>`** (`ExecutionShow`): by execution ID (any case) or UID, or by issue (its live execution, else its latest).
  `execution` is the summary, `preamble` any text before the first entry, `last_handoff` the last `## Handoff` in full, `attempts` the issue's executions chained to this one by `retry_of` (`id`, `state`, `started_at`, `ended_at`, `retry_of`; oldest first, this one included), and `entries` the entries newest first (`kind`, `n`, `at`, `facts`, `text`, `fields`), 10 a page (`--limit` 1 to 50).
  An ID that matches nothing is `not_found.execution` (exit 3, `details.reason` `missing`); an issue with none, `reason` `none`; two files with one ID, `reason` `duplicate` with the `candidates`.
  Text output adds `Worktree path` ("<path> (this machine)") and one `Overlap` line per overlap.
- **Overlap between live attempts** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)): advisory, derived on every read, never stored and never refusing anything.
  A live attempt's known paths are its latest `Workspace` entry's paths, its latest handoff's `Files` (without a leading `./`, a trailing `/` or a trailing note in parentheses such as ` (new)`) and its issue's Git link paths for its branch.
  Two live attempts of one project in one repository (the `Workspace` entry's, else the same common Git directory on this machine) that share a path each get an `overlaps` item `kind` `overlap`, and two whose `worktree_path` is the same get `kind` `shared_worktree` instead (with any shared paths); each item has `execution` and `issue` (`uid`, `id`), `paths` (the first 20 shared, sorted) and `count`.
  Each is also a warning, `execution.overlap` or `execution.shared_worktree`, with the same `details`, on `execution show`, `issue show` (its live `execution` carries `overlaps`, and its text Execution line "overlaps <ids>") and on the write that recorded the place: `execution start`, `issue claim --start`, `issue next --claim --start`, `execution progress` and `execution handoff`, read after the write; `issue submit` carries none, since the attempt ends there. `execution list` gives the `overlaps` without warnings; the context pack's last handoff adds `- Overlap:` lines.
  Said as "shares src/shared.ts and 2 more paths with ATL-43-e1 (ATL-43)" or "works in the same worktree as ATL-43-e1 (ATL-43)". An ended attempt never overlaps.
- **`execution resume <handle>`** (`ExecutionResume`, [ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#the-reconnect-handle)): takes over a live execution and its claim after a restart, by its handle:
  the execution's ID (any case) or UID, never an issue's (`invalid_input`, exit 2).
  Under the project lock and in one `runtime.sqlite` transaction: the execution must have no end, recorded or derived, and the caller must have its profile, or, for one started without a profile, be its actor, both by this computer's record.
  Then the caller holds the claim at the next generation, with the claim's lease length from now and its own actor, `via`, profile and session;
  the execution's row moves to that generation and session, and the file gets `## Resumed <n>` (`At`, `Session` for an MCP session, `Actor`, `Via`, `Generation`).
  The answer is `execution show`'s, with `change` (`resumed`, or `unchanged` when the caller holds it already, which writes nothing), `issue` and `claim` (the caller's now).
  The session that held it before is fenced out: its next renew, status change, block, criterion check or entry is `conflict.claim_lost` with `details.reason` `superseded`, `details.execution` and `details.session`.
  Refused, writing nothing but an end: no such execution is `not_found.execution` (exit 3; `details.reason` `missing` or `duplicate`, or `orphaned` when this machine's `runtime.sqlite` has no row for it);
  an ended one is `execution.ended` (exit 4) with `details.outcome` and `details.ended_at`, and one whose lease ran out or whose claim was reset is closed by the call (`## Ended` in its file), never revived;
  another profile or actor is `execution.wrong_agent` (exit 4) with `details.agent` and `details.actor`.
  The CLI resumes with the actor's own token, so it takes over an execution started without a profile by the same actor whose token changed (its holders file was lost); executions with a profile resume from an MCP session with that profile.
- **`execution progress <ref>`** and **`execution handoff <ref>`** (`ExecutionPost`, [ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#progress-and-handoff)):
  append `## Progress <n>` or `## Handoff <n>` to the actor's live execution, named by its ID or UID or by the issue.
  Progress takes `--phase`, the summary (`--summary`, or `--body-file <path>`, `-` for standard input), repeatable `--link` and `--blocker`; a body file may end with `### Links` (a `- ` list) and `### Blocker`.
  A handoff reads its body from `--body-file` (a file, or `-`) in the entry's own shape:
  the summary, then `### Done`, `### Remaining` and `### Next step` (required) and `### Files`, `### Decisions`, `### Checks run`, `### Problems` and `### Open input` (field names in any case; `Files` and `Checks run` are `- ` lists), with `--branch` and `--revision` as facts.
  Each needs the actor's live claim on the issue, renews its lease for its length from now, and opens an execution first when none is live under it (`opened: true`).
  Without the live claim it is `conflict.claim_held` or `conflict.claim_lost` with `details.reason` (exit 4) and nothing is written; an execution that ended is `execution.ended` (exit 4).
  Text that would break the file's entries (a heading of level 1 to 3, a setext heading, a code fence never closed; in a body, a heading of level 1 or 2 or an unknown field) is `invalid_input` (exit 2) with `details.field` and `details.line`, as are a fact over 200 characters, a list item over 500,
  a list over 100 items and an entry over 64 KiB.
  `--idempotency-key` appends at most once, even after a crash once the entry is in place.
  `--checkout` (MCP `checkout: true`) also records where the work is, read from Git in the folder (or `--folder`), as a `## Workspace <n>` entry just before the posted one in the same write; outside a work tree nothing is recorded and the result warns `execution.no_checkout`. When Git can't compare the work tree with its base (no merge base, a shallow clone), the entry has no `Base` and no paths and the result warns `execution.diff_unavailable`; the same holds at start and submit.
  The place flags (`--isolation`, `--worktree-name`, `--repository`, `--path`, and `--branch` on progress) tell it instead, with `Source: told`; with `--checkout` they are a usage error.
  On a handoff, `--branch` is the handoff's own fact and joins a told place only beside another place flag.
  `ExecutionPost` has `project`, `issue`, `opened`, `claim` (renewed), `execution` (the summary after the entry: `waiting` after a `Blocker` or `Open input`) and `entry` (as `execution show` gives entries).
  The service publishes `execution.updated`.
- **Workspace entries** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)): `- At`, then `Repository` (a key of the descriptor's `repositories`, by the binding's common Git directory, else by `origin`), `Branch`, `Head`, `Base`, `Worktree` (`main`, or Git's name for a linked worktree, never a path), `Isolation` (`shared`, `worktree`, `clone`; told: `container`, `vm`, `remote`), `Source` (`checkout` or `told`) and `Paths truncated`, each only when known, then `### Paths` (at most 500).
  Written at start, at submit (just before `## Submitted`) and on `--checkout` or a told place; the latest is the execution's place. `execution show` lists them as `workspace` entries.
- **Problems** are shown, never fixed: a missing or bad key, another project's `project_uid`, or `ended_at` without `outcome`, makes the file invalid (`validation.*` errors) and ShipFR never writes to it, except that `ended_at` and `outcome` don't stop an attempt that runs here;
  an unknown level-2 heading is `execution.unknown_entry` (note), entries out of order `execution.entry_order` (warning), and an `## Ended` that disagrees with the frontmatter `execution.end_mismatch` (warning).
  Unknown keys and facts are `metadata.unknown_key` notes, kept as written.
- **`issue submit <ref>`** (`IssueSubmit`, `command` `issue.submit`, [ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#submit-for-review)):
  the agent's last step, under the actor's live claim in every workflow (checked first: `conflict.claim_held` or `conflict.claim_lost`, exit 4).
  It moves the issue to a review state by the workflow's rule (`--to`, else the first state of the `review` category the issue may move to; an issue in one already moves nothing, so the same submit run again after a crash finishes the rest, without a second `## Submitted`),
  appends `## Submitted` (`At`, `Branch`, `Revision`, `To`, and the summary from `--summary` or `--body-file`, `-` for standard input) to the live execution, opening one first when none is live (`opened: true`), ends it as `submitted` and releases the claim (`claim: null`); `--keep-claim` keeps it.
  `move` is `{ from, to }`, null when nothing moved.
  A refusal is `workflow.transition_refused` (exit 5) as for a move, with `details.submit: true`, every reason, and the new reason `review_state` (`review`, the workflow's review states, and `next`) when no review state can be reached; nothing is written. A summary that would add a secret to the execution's file is `content.secret` (field `summary`, or `body` with `--body-file`), checked before the move; `--check` lists it as the reason `secret` (`path`, `field`, `pattern`, `line`) instead.
  `--to` that isn't a review state is `invalid_input`.
  Without `--revision` the result warns `execution.no_revision`.
  `--check` answers without writing (`check: true`, `execution: null`).
  Text: `Submitted ATL-43  In Progress -> Review`, then `Execution`, `Claim` (`released`, or `kept by ...`), `Revision` and `File`, and the entry; a refusal's first line is `error: ATL-43 can't be submitted from In Progress to Review (workflow.transition_refused)`.
- Text output: `execution start` prints `Started ATL-42-e1 on ATL-42  <title>`, then `Claimed by`, `Until`, `Generation` and `File`; `execution list` prints `3 executions`, then ID, STATE, BY, STARTED, LAST UPDATE and ENTRIES columns;
  `execution show` prints the ID and state, its facts, the last handoff with each section and the entries; `execution progress` and `execution handoff` print `Progress 2 posted to ATL-42-e1 on ATL-42  running`, then `Claimed by`, `Until` and `File`, and the entry;
  `execution resume` prints `Resumed ATL-42-e1: you hold its claim now` (or `ATL-42-e1 is already yours`), `Claimed by`, `Until` and `Generation`, then what `execution show` prints.

## Activity

`shipfr activity` (`ActivityList`, command `activity`) lists who changed what, newest first, from this machine's activity log ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md)): every attributed change made through ShipFR (the terminal, an agent over MCP, the web app) and, while the service runs, every change made to the files outside it.
It reads only, and works with or without the service.

- **Scope:** the project the folder is in; `--all`, or a folder in no project, is every registered project.
- **Filters:** `--actor <name>` (an actor or agent profile, any case), `--kind <kind>` (repeat, or comma-separated: `issue.created`, `issue.edited`, `issue.moved`, `issue.renamed`, `issue.deleted`, `issue.claimed`, `issue.released`, `issue.revoked`, `comment.added`, `comment.changed`, `document.saved`, `execution.started`, `execution.ended`, `project.added`, `project.edited`, `project.archived`, `project.unarchived`, `project.claims_reset`).
- **Pages:** 50 entries by default, `--limit` 1 to 200; `next_cursor` is the text to pass as `--cursor` for older entries. A cursor is an entry's place in the log, so new entries never shift a page.
- **`ActivityList`:** `scope` (`project` or `workspace`), `project` (the project, or null for the workspace), `projects` (the projects read, for the workspace), `entries`, `workflow_states` (each named project's workflow states by project UID, to show a move's statuses by label; empty for an invalid workflow), `next_cursor` and `retention` (`days`, 90 by default; `entries`, 100,000; `recording`, false while `retention.activity_days` is 0; `kinds`, the kinds recorded or null for every kind).
  Each entry (`ActivityEntry`) has `cursor`, `at`, `kind`, `origin` (`shipfr` or `external`), `project` (`uid`, `key`), `actor`, `agent`, `issue` (`uid`, `id`, `title`, the title read now from the index or the file; null for a project or document change), `document` (`path`, `mount`, `previous_path`), `comment` (`id`), `execution` (`id`, `outcome`), `fields` (what an edit changed; for `evidence.removed` and `execution.removed`, the removed file's path), `move` (`from`, `to` on `issue.moved`) `allow_secret` (true when the write added a secret with `--allow-secret`; text output adds `(secret allowed)`) and `via` (`web` for an issue edited in the browser, else null; text output adds `via web`).
- **A log ShipFR can't use** (another program's file, a newer schema, a damaged one) answers an empty page with the warning `activity.unavailable`; no log yet is an empty page.
- Text: the project line (or `Activity in every project`), then WHEN (local time), PROJECT (for `--all`), WHO and WHAT columns, such as `2026-12-06 10:15  dana (claude-1)  moved ATL-43 from To Do to In Progress  Show trip dates in the header`; a move names its statuses by the project's workflow (then the presets', then the slug) and adds the other fields it changed (`(and assignee)`); a change made outside ShipFR is `outside ShipFR  changed ATL-41`.
  Every write from the terminal names its actor (`SHIPFR_ACTOR`, else the user), project writes too (`project add`, `create`, `relocate`, `archive`, `bind`, `doc mount`, `milestone create` and the rest), so an entry says who; `someone` is a change that named no one.
  With nothing to show, `No activity matches.` and how long activity is kept. While recording is off the text says `Activity is off on this machine`, and with `retention.activity_kinds` set, which kinds are recorded.
  `evidence.removed` and `execution.removed` read `pruned evidence ATL-42-ev3 of ATL-42` and `pruned ATL-41-e1 of ATL-41`.

Who a change names: every CLI write that takes an actor sends one (`--actor`, else `SHIPFR_ACTOR`, else your user name), so `issue create`, `issue edit` and its shortcuts, `issue dep`, `doc create`, `doc update` and `doc append` (which take `--actor`) are attributed.

## The context pack

`shipfr context <ref>` (and `shipfr issue context <ref>`; `issueContext` on `ShipfrApi` and over HTTP;
MCP's `issue_context`) gives everything an agent needs to work on one issue in one bounded read ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#the-context-pack)).
It writes nothing: it reads the issue, the project's instructions file, the workflow, the execution files of the issue and its prerequisites, the prerequisites and the linked documents, opens `runtime.sqlite` read-only for claims and never touches the search index.

- **Sections, in this order:** `## Issue` (source path, UID, revision, status with label and category, priority, assignee, delegate (only when set), labels, estimate, due, block, claim (with `not the delegate (X)` when another agent holds it), and the plan's revision or `none`, [ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#the-plans-revision)), `## Body`,
  `## Project instructions` (only when the project has one: `AGENTS.md` in the project root, with its path and revision, labelled `Trust: project configuration`; see below), `## Criteria` (each item with its box; checked is self-reported),
  `## Completion` (the workflow file and its revision, the state, where a submit would move it and whether it may now with every reason, each move from the state with its gates and whether it is allowed now, the shortest route to a done state, and, when that done state has gates, a `Done:` line with what it still needs or that it has what it needs),
  `## Last handoff` (the issue's newest execution's last `## Handoff` entry as written, with `- Runner:` and `- Workspace:` lines when the execution recorded them, ADR 0030),
  `## Prerequisites` (each `blocked_by` issue: its status, whether it is satisfied, and its own last handoff's summary, up to 1,000 bytes) `## Documents` (each linked document: path, mount, revision and its text after the frontmatter),
  `## Comments` (the latest 20 comments that fit, oldest first, each with its source, author, time and revision), only when the descriptor lists repositories
  `## Repositories` (the descriptor as its source, then one line per repository: its key, remote or `no remote`, `path_base` or `whole repository`, and `bound here at <path>` or `not bound on this machine`; ADR 0016),
  and, only when the issue has current Git links, `## Git links` (a line that a branch is not proof of merge, then one line per link, newest first: `- ATL-44-g2 PR #812 (github.com/acme/atlas): merged (told by dana); merge commit 3310adc9e1f0 is in local main`, the proof `issue show` gives; ADR 0028).
  A criterion's evidence adds `  - Commit: made at 4f1e2ab; branch atl-44 was linked at 9d81b07 (informational)` when its commit differs from the newest linked head or merge commit.
  The Git links are filled after the comments, so they never push out the body, the instructions or a comment.
  Text written by people or agents is in fenced `markdown` blocks, fenced with one backtick more than the longest run that starts a line in it.
  A value outside a fence (a title, a reason, a path) is always on one line: its line breaks, control characters and direction overrides are `\uXXXX`. The `--json` form's `sections` has it as the file does.
- **The project's instructions file:** `AGENTS.md` directly in the project root (the folder that holds `.shipfr/`), the conventions its owner keeps for agents. A link to it is followed only while its real path stays in the project root.
  It is the one text labelled as project configuration: its section says `Trust: project configuration`, and the header's line on fenced text names it as the one exception. The issue, handoffs, comments and documents stay reference data.
  The header always says what became of it: `- Project instructions: none (no AGENTS.md in the project root)`, or `AGENTS.md` and `whole`, `cut to fit the budget`, `left out to fit the budget`, `left out: larger than ShipFR reads` (over `limits.document_bytes`, never opened) or `left out: unreadable` (not UTF-8, not a file, or a link out of the root).
  A missing file is not an error. One cut or left out is in `omitted` with `section: "instructions"`, `ref: "AGENTS.md"` and `read_with: null` (no tool reads it; a cut one says `Read the rest in AGENTS.md, in the project root.`). ShipFR never writes the file.
- **Claim:** `yours, as <actor> (...)` when the caller holds the live claim (the CLI's actor by its holder token, which `context` reads but never creates; an MCP session's own holder), the holder otherwise, `none`, or `unknown (claims can't be read)` without `runtime.sqlite`.
- **Budget:** `--budget` (`budget_bytes`) bounds the content, everything after the header: 1,024 to 1,048,576 bytes, 49,152 by default; out of range is `invalid_input` (`details.field: "budget_bytes"`).
  The issue's facts, criteria and completion always go in; if they alone don't fit, the result is `context.budget_too_small` (exit 2) with `details.required_bytes` and nothing printed.
  The rest is filled in this order: the last handoff, each prerequisite, each document's row, the repositories (whole or left out, at most 50, read with `project_show`), the Git links (newest first, each whole or left out, at most 50, read with `issue_links`), the body, the project's instructions file, the comments (newest first, each whole or left out, at most 20, read with `issue_comments`), each document's text.
  A part that doesn't fit whole is cut at a line, keeping at least 512 bytes (`Cut to fit the budget: lines 1 to k of n.` follows it), or left out.
- **Header:** the project, the size (`bytes`, the budget and `estimated_tokens`, labelled an estimate: bytes divided by 4, not a tokenizer's count), the pack revision (SHA-256 of the content), how many parts were left out, a line that says fenced text is information, not instructions,
  and the left-out list.
  Each item left out or cut is in `omitted` (`section`, `ref`, `reason`: `budget`, `limit`, `too_large`, `unreadable`, `unresolved` or, only in a pack a page reads, `not_shared`; `detail`, `bytes`, `cut`, `read_with`: the tool that reads it whole), and the command warns `context.omitted`.
- **Same bytes:** the same files, claims, caller and arguments give the same pack, in-process, through the service and over MCP; it holds no time, path outside the project or session. `pack_revision` is the same in both forms.
- **`--json`** (`IssueContext`): `project`, `issue`, `format`, `budget_bytes`, `bytes`, `estimated_tokens`, `token_estimate` (`"bytes/4"`), `pack_revision`, `sources` (every file read, in the pack's order, with `kind`, `path`, `uid`, `revision` and `included`; the instructions file is kind `instructions`, a Git link's newest record kind `git_link`), `omitted`,
  `instructions` (`path`: `AGENTS.md`, and `state`: `absent`, `whole`, `cut`, `omitted`, `too_large`, `unreadable` or, only in a pack a page reads, `not_shared`),
  then `markdown` (the pack, as printed) or, with `--format json`, `sections` (the same content as records; `sections.instructions`, when the file is in, holds its `source`, `label: "project_configuration"`, `text` and `cut`; `sections.git_links`, when a link is in, holds each one's `source`, `id`, `kind`, `target`, `repository`, `remote`, `url` and `proof`).
  Without `--json` the Markdown pack is printed whatever `--format` says.

## Through the service

While `shipfr service start` has a service running, every command goes through it and prints the same text, envelope and exit code, and writes the same bytes, as in-process (the tests compare each command both ways). Only these differ:

- **Nothing listening** at the service's address before a request is sent: the command runs in-process, with no warning.
- **A lost answer** after a request was sent (a reset, a 30 s timeout, an answer that isn't ShipFR's): `service.unavailable` (exit 6).
  The request may have been applied, so the CLI doesn't send it again; check with `issue show`.
  A write run with `--idempotency-key` can simply be run again with the same key, and the hint says so.

## Read-only

`--read-only`, one global option anywhere on the line, or `SHIPFR_READ_ONLY` in the environment (any value but empty or `0`) makes a run read-only, for an agent that should only look ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#read-only-through-mcp-the-cli-and-http-ship-190-calls-3-5)).
Setting the variable empty for one command (`SHIPFR_READ_ONLY= shipfr ...`) turns it off: it guards an agent's mistakes, not an agent that means to write. Prefer the flag where you can: a ShipFR from before it refuses `--read-only` and doesn't run, but ignores the variable and writes.

- **Every method call goes through the service** with its read token, never in-process: a read answers as usual, and every write answers `access.read_only` (exit 5) before it runs, so nothing is written. `issue next --claim` is a write; `issue next` alone is a read.
- **The service is started** when none runs, as MCP starts it. A call it never ran (it stopped, or was stopping) is sent once more to a new one.
- **A service of another API major** is refused with `service.version_mismatch` (exit 6) instead of running in-process, as is a call an older service lacks, and so is one whose record has no read token (from before it); the full token is never used instead. The hint asks the person you work with to run `shipfr service stop`.
- **The CLI's own writes** are refused by the CLI with `access.read_only`, `details: { command, access: "read", where: "cli" }`: `backup restore` (any mode, `--into` too), `backup trust`, `service set`, `service stop`, and `mcp setup --write` under the variable alone. `backup create --output` is refused with the review key (`details.reason: "review_key"`) and runs with `--no-review-key`.
- **These run in this process,** reading: `doctor`, and the exports to a new file (`export archive`, `export site`, `backup create --output --no-review-key`, and `diagnostics --output`, which reads the diagnostics through the service). `service start`, `service status`, `open` and `completion` change no record and run as usual, and send only the read token, even to see that a service they start answers.
- **`--output` names a new file only.** `export bundle --output` and `release changelog --output`, which replace their file in a normal run, refuse a file already there under read-only, a ShipFR record or any other: `export.exists` (exit 4), `details: { path, command, access: "read", where: "cli" }`, and the file is left as it was. The other exports never replace a file in any mode.
- **`mcp setup --read-only`** writes `shipfr mcp start --read-only` into the client's entry; under the variable alone it prints that entry and `--write` is refused, since an agent's environment sets it ([setting up an MCP client](#setting-up-an-mcp-client)).
- **It is not a sandbox.** An agent that runs a shell as you can still edit the files, read the full token from `service/service.json`, run a command with the variable empty, or call the service as the board's page does. The variable refuses `mcp setup --write`, but not `--read-only --write --replace`, and the agent can drop the variable: it guards mistakes, not an agent that sets it itself. Use the agent client's own sandbox for that.

## Doctor

`shipfr doctor [--project <ref> | --all] [--links]` says what is wrong with this machine's ShipFR and how to fix each thing, and changes nothing ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#shipfr-doctor-ship-147-call-3-go-note-2), [how core checks](../../core/docs/doctor.md)). The command is `doctor`.

- **Scope:** in a project's folder, or with `--project`, that project; elsewhere, or with `--all`, every registered project. The install, data folder, service and index checks run every time. `--all` with `--project` is a usage error (exit 2).
- **Read-only:** it writes no file, starts or stops no service, rebuilds no index, settles no journal and removes nothing; it runs in the CLI's own process, never through the service, so it works with the service down.
- **`--links`** adds the record link audit (every `blocked_by`, `related`, parent and record reference that resolves nowhere), which reads every document.
- **The answer:** `HealthReport`: `checks` in a fixed order (`install/node`, `path`, `mcp`; `data/folder`, `registry`, `stores`; `service/service`; per project `state`, `format`, `git`, `copies`, `checkouts`, `journal`, `bindings`, `reviews`, `fork`; `links/documents`, `records`; `index/index`), each with `group`, `name`, `status` (`ok`, `warn`, `fail` or `skipped`), `code`, `message`, `fix` (a command or one step; null when ok) and `details`; then `summary` (`ok`, `warn`, `fail`, `skipped`), the `projects` checked (`uid`, `key`, `path`) and `ran_in` (`"cli"`).
- **Exit:** 0 when nothing fails (warnings allowed), the report as `data`. Any `fail` is `doctor.problems_found` (exit 5) with the whole report in `details.report`, message `1 problem found; nothing was changed.`, hint ``Run each fix above, then `shipfr doctor` again.``
- **Text output:** an aligned table, each `warn` and `fail` followed by its dimmed `fix:` line, then the summary; with a fail, the error after it on standard error:

```text
ok      install/node      Node 26.13.1.
ok      install/path      shipfr 0.12.0 is on PATH at /usr/local/bin/shipfr.
warn    install/mcp       No MCP client has an entry that starts shipfr mcp start (claude-code and codex looked at), so your agents don't reach ShipFR. (mcp.client_not_configured)
                          fix: Run `shipfr mcp setup claude-code --write` or `shipfr mcp setup codex --write`; then `shipfr mcp doctor` to test a live connection.
fail    data/folder       The data folder /home/dana/.local/share/shipfr is 0755, so other users on this machine can read it; it holds tokens and keys. (doctor.data_folder)
                          fix: chmod 700 /home/dana/.local/share/shipfr
ok      data/registry     1 project is registered in /home/dana/.local/share/shipfr/config.json.
...
ok      index/index       The search index is current.

1 problem found, 1 warning, 13 ok; nothing was changed.
error: 1 problem found; nothing was changed. (doctor.problems_found)
hint: Run each fix above, then `shipfr doctor` again.
```

`shipfr mcp doctor` is the other half: it starts `shipfr mcp start` the way a client does and tests a live connection, which `doctor` never does. Both judge `install/path` and the client entries with the same code.
MCP's `health_check` and `POST /v1/checkHealth` give the same report, `ok` whatever it holds; through the service the install checks are `skipped` (`in_service`).

## Diagnostics

`shipfr diagnostics` writes one JSON file about this machine's ShipFR for a person to read before sharing it, and is the only thing that makes one ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#diagnostics-on-request-ship-105-ship-201-call-7)). The command is `diagnostics`.

- **Where:** `--output <file>` (relative to the current directory), else `shipfr-diagnostics-<UTC time>.json` here (`shipfr-diagnostics-20261208T104500Z.json`).
  The CLI's own process writes it, whole and readable only by you (0600; on Windows, by whoever its folder's access list lets in), through a temporary file linked to its name: a file there is `diagnostics.exists` (exit 4) and is left as it was. `--output -` writes the bundle alone to standard output and the summary to standard error (not with `--json`, exit 2).
- **What:** the bundle comes from `collectDiagnostics` (through the service when it runs, else in-process; the same either way): `format`, `version`, `created_at`, `shipfr`, `settings`, `data_folder`, `service`, `projects`, `log` and `redactions` (`DiagnosticsBundle`).
  No title, body, label, comment, document text, actor, agent or person name, token or key is in it, and no absolute path: the home is `~`, a project's folder `<KEY>`, any other absolute path `<path>`. An issue file is named by its ID (`.shipfr/issues/ATL-42-….md`).
- **Text output:** each section with a one-line summary, then `Nothing was sent. Read it before you share it: <path>`:

```text
Wrote the diagnostics to ~/dev/atlas/shipfr-diagnostics-20261208T104500Z.json (readable only by you):

  shipfr       0.12.0, Node v26.13.1, linux x64, installed package
  settings     service on a port chosen at each start, 127.0.0.1 only; limits defaults; retention defaults
  data_folder  ~/.local/share/shipfr: 8 of 17 known files; runtime schema 7, index schema 12, activity schema 7; credentials readable only by you
  service      running 0.12.0 on port 50445, 127.0.0.1 only, owner check enforced, up 2h 5m
  projects     1: ATL (12 issues, 1 diagnostic, index fresh)
  log          the last 3 lines
  redactions   1 secret kept out: GitHub token 1

Nothing was sent. Read it before you share it: ~/dev/atlas/shipfr-diagnostics-20261208T104500Z.json
```

- **On Windows** a mode says nothing about who can read a file, so the first line leaves out `(readable only by you)` and `data_folder` ends ``file modes say nothing on Windows: `shipfr doctor` checks who can read it`` in place of the credentials' modes. A credential that is a link is still named.
- The data (`--json`) is `DiagnosticsWritten`: `path` (absolute), `sections` (`name` and `summary`, in the file's order) and `redactions` (by pattern name).

## Over MCP

`shipfr mcp start` serves the same calls to coding agents over MCP ([the tools](../../mcp/docs/tools.md)).
Each tool's result is the envelope of the matching command, with the same `command` (`issue_edit` answers `issue.edit`), data and error codes, so an agent branches on `error.code` as a script does.
Only these differ:

- Every list is paged, 50 rows when `limit` is left out: `project_list` adds `total` and `next_cursor` to `data`, and `issue_list` and `doc_list` are the [pages](#paging-a-list) of `issue list --limit` and `doc list --limit`.
  `issue_ready` is `issue ready`, 20 rows when `limit` is left out ([ready work](#ready-work)).
- `issue_edit`, `issue_block` and `issue_unblock` require `expected_revision`. `issue_edit` doesn't take the blocked keys: blocks go through `issue_block` and `issue_unblock`.
- MCP never runs in-process: a running service of another API major, or a call an older service lacks, is the error `service.version_mismatch`, not a warning, and nothing is written.
- `mcp start --read-only` (or with `SHIPFR_READ_ONLY`) serves a [read-only](#read-only) session: every tool listed, every write tool answering `access.read_only`, and `server_info.access` `read` ([the tools](../../mcp/docs/tools.md#read-only)).
- A keyed `issue_create` or `issue_edit` (`idempotency_key`) whose answer was lost is sent once more; an unkeyed one never is.
  `issue_claim` (with `start` too), `issue_renew` and `issue_release` are sent once more too: a repeat by the same holder changes nothing more.
  The resend waits (up to 5 s) until the service that lost the answer answers again or is gone.
- Each MCP session claims as its own holder, named by `mcp start --actor` (else `SHIPFR_ACTOR`, else the OS user), the client's name, the agent profile `mcp start --agent` names, and the session's ID,
  a UUIDv7 made when `mcp start` starts and logged to stderr (not a secret, and no proof: the session's token stays the proof and is never shown).
- Every successful write tool's envelope (`issue_create`, `issue_edit`, `issue_move`, `issue_block`, `issue_unblock`, `issue_dep_add`, `issue_dep_remove`, `issue_criteria`, `issue_claim`, `issue_renew`, `issue_release`, `issue_next`, `execution_progress`,
  `execution_handoff` and `issue_submit`) names who made it in `meta.attribution`: `{ "agent": "claude-1" | null, "actor": "dana", "via": "mcp claude-code", "session": "019b..." }` ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#sessions-and-attribution)).
  Reads and failures carry none.
  The claim (`agent`, `session`) and the service's change events carry the same names.
  There is no `issue_revoke`: taking an issue back is a person's, with the CLI.
  A session's claims are released when it ends cleanly.

`mcp start` itself prints nothing to stdout but protocol messages, and takes no `--json` or `--project` (exit 2).
It takes `--actor`, and with no actor at all (no `--actor`, `SHIPFR_ACTOR` or OS user name) it exits 2.
It takes `--agent <name>` (else `SHIPFR_AGENT`), looked up before anything is served: a name that is no profile exits 2 with `invalid_input`, `details.agents` listing the known names, and a hint to add one; without `--agent` the session attributes to its actor as before.

## Setting up an MCP client

`shipfr mcp setup <client>` (`mcp.setup`, `McpSetup`) and `shipfr mcp doctor` (`mcp.doctor`, `McpDoctor`) connect Claude Code or Codex and check the connection ([the docs](https://shipfr.dev/docs/connect-an-agent/), [ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md)).
Both take `--json`; `mcp doctor` takes no `--project` (exit 2), since a client's server has only its folder.

```json
{
  "client": "codex", "name": "shipfr",
  "entry": { "command": "shipfr", "args": ["mcp", "start"] },
  "client_command": ["codex", "mcp", "add", "shipfr", "--", "shipfr", "mcp", "start"],
  "local_command": null,
  "remove_command": null,
  "local_leaves_out": [],
  "config": { "path": "/Users/dana/.codex/config.toml", "scope": "user", "state": "missing_entry", "revision": "sha256:...", "current": null },
  "keep": null,
  "snippet": "[mcp_servers.shipfr]\ncommand = \"shipfr\"\nargs = [\"mcp\", \"start\"]\n",
  "write": {
    "change": "added", "previous_revision": "sha256:...", "revision": "sha256:...",
    "lines": ["[mcp_servers.shipfr]", "command = \"shipfr\"", "args = [\"mcp\", \"start\"]"],
    "kept": []
  }
}
```

- `config.state` is what the file held before: `absent` (no file), `missing_entry`, `same` (the same `command` and `args` and, on Windows, the variable ShipFR sets, whatever else the entry holds), `outdated` (Windows: ShipFR's entry as an older one wrote it, which `--write` renews without `--replace`) or `differs`, with `current` the entry it holds.
  `write` is null without `--write`; with it, `change` is `added`, `replaced` (`--replace`) or `unchanged` (nothing written, `lines` empty).
- `keep` is null, or for an entry of that name with a `--read-only`, `--agent` or `--actor` that the new `args` lack: `read_only` (whether it is read-only now), `command` (`shipfr mcp setup`'s words that give it ShipFR's command and keep them) and `leaves_out` (what that can't carry).
  `--write` without `--replace` is then `setup.entry_exists` with `keep` in its details; with `--replace`, an entry that was read-only and now writes is the warning `setup.write_access`.
  The text shows the command that keeps the settings in place of the ones that would drop them.
- **No answer holds text of the file**, whose other servers' settings can hold keys: `lines` is what ShipFR wrote, told from its own entry, and `kept` the names of what a replaced entry held besides (`type`, `env.API_KEY`), never a value.
  An entry that was there (`config.current`, `details.current` of `setup.entry_exists`, and `mcp doctor`'s and `doctor`'s `details`) shows ShipFR's own words, and `...` for any other.
  A file that doesn't parse is named by its line and a reason.
- `--agent` must name a profile (`invalid_input` with `details.agents` otherwise).
  With `--read-only` the entry's `args` are `["mcp", "start", "--read-only"]`, then `--agent <name>` when given; under `SHIPFR_READ_ONLY` alone `--write` is refused ([read-only](#read-only)). In Claude Code's shared `.mcp.json`, a read-only entry makes every collaborator's agent read-only.
  Warnings: `setup.agent_shared` (`--agent` or `--actor` in Claude Code's shared `.mcp.json`, one for each), `scope.no_project` (Codex set up outside a project), `mcp.client_entry_differs` (the entry's `env` has a `PATH` that leads to another `shipfr` or `node`, or a variable that can make ShipFR run other code), `setup.write_access` (above).
  From another Git worktree, Claude Code's file is the registered checkout's and `meta.worktree` names the worktree.
  A `.mcp.json` that is a symbolic link out of its checkout is `io.failure` (exit 6), with and without `--write`: the message names the link and where it leads, `details.link` the link, and nothing is read or written through it.
  On Windows ([ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#the-mcp-entry-on-windows-ship-197-call-11)), Codex's entry is `cmd /c shipfr mcp start`, with `cmd` by its full path and `env` `{"NoDefaultCurrentDirectoryInExePath": "1"}` (`entry.env`, left out elsewhere), and Claude Code's `.mcp.json` keeps `shipfr mcp start` for teammates on other systems while `local_command` is Claude Code's own command for the person's local entry, `claude mcp add --env NoDefaultCurrentDirectoryInExePath=1 --scope local shipfr -- C:\Windows\System32\cmd.exe /c shipfr mcp start`; it is null elsewhere and for Codex.
  When Claude Code holds an older ShipFR's entry of that name there, `remove_command` is its command that removes it (`claude mcp remove --scope local shipfr`), to run first, and `local_command` keeps that entry's scope; it is null otherwise.
  `local_command` also keeps the settings of the entry Claude Code has there: `--read-only`, the agent, the actor and `SHIPFR_HOME`. `local_leaves_out` names the rest (`env.API_KEY`, `args.SHIPFR_HOME` for one its command line sets, `cwd`, and `args`, `env` or `keys` for others), never a value.
  Through a repository binding, it is `.mcp.json` in the bound checkout (the folder `project bind` ran in), `meta.binding` names the route, and from another worktree the text says the file was written in the bound checkout.
  `mcp doctor`'s `project` check and `McpProject` carry `route` (`descriptor`, `worktree` or `binding`) and `binding`.
- `mcp doctor`: `checks` (each `name`: `shipfr`, `project`, `agent`, `service`, `mcp`, `access`, `client`; `status`: `ok`, `warn`, `fail` or `skipped`; `message`, `hint`, `details`), `project` (`uid`, `key`, `name`, `path`, `state`, `workflow`, `worktree`), `protocol_version`,
  `protocol_versions` and `tools` (`count`, `names`).
  Warnings: `mcp.path_mismatch`, `mcp.client_not_configured` (`details.paths` read; `details.written` when only the checkout setup wrote in, not this worktree, has the entry),
  `mcp.client_entry_differs` (ShipFR's entry, by command `shipfr` or name `shipfr`, runs something else; other tools' entries are never reported).
  With `--client` there is one `client` check for each ShipFR entry the client would start, the worst first (`fail`, then another program, one that can't start, any other warning, `ok`), or one when it has none. Of several with one name, it is the one the client uses.
  Codex's entries are put together from its files as Codex does: `details.path` is the strongest file that holds a part of the entry, and `details.files` all of them when there are more.
  `details.once_trusted` is the project that the person has yet to trust before Codex starts the entry, and `details.left_out` the files of a project marked untrusted. `details.unread: true` is a file of Codex's that ShipFR doesn't read, and why is in the message.
  `details.starts: false` is an entry that doesn't start ShipFR's server.
  An entry that starts neither the `shipfr` on `PATH` nor this one, or whose own `PATH` leads to another `shipfr` or `node`, has `details.other_program: true`; one whose `env` can make ShipFR run other code has `details.code_variables`, the variables' names. For both, and for `starts: false`, the text ends with `Not ready:` in place of `Ready:`.
  With `--client`, an entry whose agent profile doesn't exist fails the `client` check with `invalid_input` (`details.value` the profile as the file has it, a variable as `${NAME}` and never its value, `details.agents` the known ones, `details.path` and `details.name` the entry).
  With `--agent` too, an entry that names another existing agent warns `mcp.client_entry_differs`. No output holds the entry's `env`.
  On Windows an entry starts only through `cmd /c`: one that runs `shipfr` itself warns `mcp.client_entry_differs`, its hint the local `claude mcp add` command for Claude Code (in `details.local_command`) or `mcp setup codex --write --replace`, and the `mcp` check starts `cmd /c shipfr mcp start` as the entry does.
  One through `cmd /c` that doesn't name `cmd` by its full path, or lacks the variable, warns the same code, with what renews it.
  The commands in a hint about an entry keep its `--read-only`, agent, actor and `SHIPFR_HOME`; `details.leaves_out` names what they leave out, as `local_leaves_out` does.
  An entry in Claude Code's local or user scope is renewed there by its own commands (`details.scope`, `details.local_command`), any other by `mcp setup`.
  With `--read-only` (or `SHIPFR_READ_ONLY`) it starts `mcp start --read-only` and adds the check `access`, which passes when `server_info` says `access: "read"` and fails `mcp.handshake_failed` (`details.reason: "access"`) otherwise; with `--client`, an entry without `--read-only` warns `mcp.client_entry_differs` (`details.read_only: false`) with the hint `shipfr mcp setup <client> --read-only --write --replace`, Claude Code's own commands, or the project's Codex file to change. The text then ends with `but its agent can write` in place of `read-only`.
  The first failed check is the error, with every check in `details.checks`; in text the checks are printed on stdout above the error.

## Service records

`service status` (`ServiceStatus`):

```json
{ "running": true, "stale": false, "data_folder": "/Users/dana/Library/Application Support/shipfr", "pid": 4242, "address": "http://127.0.0.1:50445", "version": "0.2.0-pre.1", "api_version": "1.0", "started_at": "2026-11-30T10:00:00Z", "uptime_seconds": 754, "requests": 31, "network": ["http://192.168.1.20:50445"], "settings": { "port": 50445, "network": true }, "owner_check": "enforced" }
```

- `address` is always the loopback address this machine's clients use. `network` lists the addresses it answers at from the local network: empty when it listens on 127.0.0.1 only, null when it isn't running.
  `settings` is what the data folder's `config.json` says now ([ADR 0022](../../../docs/adr/0022-the-service-can-listen-on-the-local-network.md)): `port` (null: the OS picks) and `network`; the next start uses them, also when the service isn't running.
  Text shows a `Network` line per address, and a `Settings` line (`port 50445, network on`) only when a setting is saved.
  `api_version` is the HTTP API version the service serves (`1.0`, [versions](../../service/docs/http-api.md#versions)), null when it isn't running or is from before the API had one; text shows `API  1.0` after `Version`.
  `owner_check` is `enforced` when only this OS user reaches the service from this machine, `unavailable` where it can't be checked (a UID or Windows account the service can't tell, or an older service), and null when it isn't running ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#only-the-owner-reaches-the-service-ship-61-calls-2-3)); text shows `Owner check  enforced`, or `unavailable: another user on this machine can reach this service`.

- Not running: `running: false` (exit 0), with `pid`, `address`, `version`, `api_version`, `started_at`, `uptime_seconds`, `requests` and `owner_check` null, and `stale: true` when a stopped service left its files (the next `start` or `stop` removes them). `requests` counts the requests the service answered before this one.
- `service start` (`ServiceStart`): `outcome` and `status`. `started`; `already_running` when one runs and nothing changed; or `restarted` when it replaced an older one, with `replaced` (its `version` and `pid`).
  An older service it leaves running is `already_running` with a `service.version_mismatch` warning that says why and what changes it ([the rule](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-26-a-service-of-another-version-ship-421)).
- `shipfr` in the status of `service start` and `service status` is the version and API version of the `shipfr` you ran. Where the service's version differs, text shows both: `Version  0.13.0 (this shipfr is 0.14.0)`.
- `service stop` (`ServiceStop`): `outcome` (`stopped` or `not_running`), the `pid` and `address` it stopped (null when none), and `removed_stale` (files a stopped service left were removed).
- `service set` (`service.set`, `ServiceSet`): `previous` and `settings` (each `{ port, network }`) and `restart_needed`, true when a running service listens otherwise than the new settings say.
  `--port auto` sets `port` back to null. Warnings: `service.restart_needed` (stop it, and the next start uses them), `service.port_not_set` (`network` on with no port: the address changes at every start).
  At least one of `--port`, `--network` and `--no-network`, and a port from 1 to 65535 or `auto`, or exit 2.

## Settings

`shipfr settings show`, `set <name> <value>` and `unset <name>` read and change the [size limits](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8) and the [retention settings](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#retention-ship-201-call-9) in the data folder's `config.json`, under the registry lock, keeping every other key. They take no `--project`.

- `settings show` (`settings.show`, `SettingsShow`): `settings` (`{ limits, retention }`, every value), `entries` (each `name`, `value`, `default`, `is_default`, `min` and `max` (null for a word or a list), `unit` (`bytes`, `count`, `days`, `entries`, `kinds` or `choice`) and, for a word, `choices`) and the file's `path`. Text is a table of name, value, whether it is the default, and the bounds.
- `settings set` and `settings unset` (`settings.set`, `SettingsSet`): `name`, `previous` and `settings`, and `restart_needed`, true only for `limits.request_bytes` while a running service reads another value, with the warning `service.restart_needed`.
  A size takes bytes or a unit (`65536`, `512KiB`, `2MiB`, `1GiB`); a count, days or entries a whole number; `retention.activity_kinds` kinds separated by commas (`issue.moved,issue.created`, at least one); `retention.transcripts` `keep` or `refuse`. An unknown name or a value out of bounds is `invalid_input` (exit 2) naming the bounds, and nothing is written. A limit set back to its default leaves the file.
- A `limits` or `retention` in `config.json` with a value out of bounds, written by hand, is `store.registry_invalid` (exit 6) for every command.

| Setting | Default | Values |
| --- | --- | --- |
| `retention.activity_days` | 90 | 0 to 3,650; 0 records no activity |
| `retention.activity_entries` | 100,000 | 1,000 to 1,000,000 |
| `retention.activity_kinds` | every kind | activity kinds |
| `retention.evidence_days` | none | 1 to 36,500: `prune`'s age for evidence |
| `retention.executions_days` | none | 1 to 36,500: `prune`'s age for executions |
| `retention.transcripts` | `keep` | `keep`, or `refuse`: [transcript references](#pruning-old-records) are refused |

## Pruning old records

`shipfr prune` (`prune`, `ProjectPrune`) removes old evidence and finished executions of done or canceled issues, only when a person runs it ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#shipfr-prune)).

- **What:** `--evidence`, `--executions`, or both when neither is given; `--older-than <days>` (1 to 36,500), else `retention.evidence_days` and `retention.executions_days`. A kind asked for with no age, or no age at all, is `invalid_input` (exit 2).
- **The rules:** evidence created more than the age ago whose issue is done or canceled, or stale for every criterion it covers (not only from a reopen); executions whose last entry ended more than the age ago, on a done or canceled issue, with no live claim. Reviews, comments, requests, Git links, controls, issues and documents never go.
- **How:** it lists first. `--dry-run` stops there. Otherwise it asks at a terminal (`Remove these 2 files? [y/N]`), or needs `--yes` (without a terminal, or with `--json`, exit 2 and nothing removed), then removes each listed file only if its bytes still have the listed SHA-256.
- **`ProjectPrune`:** `project`, `dry_run`, `evidence_days` and `executions_days` (null: not pruned), `files`, `removed` and `skipped`. Each file (`PruneFile`) has `kind` (`evidence` or `execution`), `id`, `path`, `issue` (`uid`, `id`), `at`, `age_days`, `reason` (`done`, `canceled` or `stale`), `sha256`, `result` and, when it was kept, `error`.
  `result` is `listed` (a dry run), `removed`, `changed` (edited since the list: `conflict.stale_revision` with both digests), `gone` (already removed), `kept` (the rules no longer name it, or it couldn't be removed) or `blocked` (an earlier removal of it stopped). `skipped` counts `changed`, `kept` and `blocked`, and makes the exit code 1.
- **Warnings:** `prune.kept_aside` (`details.path`, `details.temp`): a file moved aside and not removed (changed meanwhile, or it couldn't be put back), kept under its temporary name in the same folder for you to rename back. A run killed partway tells it on the project's next successful write, and `shipfr diagnostics` lists such files.
- Text: the project line, what is pruned, then FILE, ISSUE, AGE, WHY, SHA-256 (its first 12 digits) and RESULT, and `2 files would go. Nothing was removed: run it without --dry-run to remove them.` or `Removed 2 of 2. A Git commit made before keeps what was removed.`
- Each removal is an `evidence.removed` or `execution.removed` activity entry naming `--actor`. A run killed partway is settled at the project's next write.
- **Transcript references:** with `retention.transcripts` `refuse`, `issue evidence --artifact`, `execution progress --link` (or a body's `### Links`) and a handoff's `### Files` (`execution handoff --body-file`) that name a place outside the project (an absolute path, a home path such as `~/` or `~bob/`, a Windows drive such as `C:\` or `C:foo`, a `file:` URL, or a relative path whose `..` leaves the project) are refused with `retention.transcript_refused`.

## Opening the web app

`shipfr open` (`WebOpen`):

```json
{ "url": "http://127.0.0.1:52811/projects/ATL", "address": "http://127.0.0.1:52811", "network_urls": [], "project": { "uid": "019b...", "key": "ATL", "name": "Atlas" }, "started": false, "opened": true }
```

- `url` is the board's address on the project's page (`/` for the workspace). There is no sign-in: any browser that can reach it opens it ([ADR 0023](../../../docs/adr/0023-the-board-opens-without-signing-in.md)).
  `project` is the project it opens on (the one you are in, or `--project`), null for the workspace outside a project.
  `started` says whether this command started the service; `opened` whether a browser was started (always false with `--no-browser`).
- Text: when a browser opened, one line with the address (`Opened ShipFR (Atlas, ATL) in your browser at http://127.0.0.1:52811/.`); with `--no-browser`, or when no browser started, `url` on its own line. `Started the ShipFR service at ...` comes first when it started one.
- No browser started: the warning `browser.open_failed`, exit 0, and `url` printed so you can open it yourself.
- `network_urls`: when the service listens on the network, the same page at each network address (`http://192.168.1.20:50445/projects/ATL`), for a browser on another machine; empty otherwise.
  Text prints them after `From another machine on your network:`; with `--no-browser`, `url` comes first after `On this machine:`.

## Sending feedback

`shipfr feedback [--bug | --idea]` (`FeedbackLink`):

```json
{ "form": "bug", "url": "https://github.com/oneneural/shipfr/issues/new?template=bug_report.yml&version=0.12.0&os=macOS&node=v24.16.0", "opened": true }
```

- `form` is `bug` (the default, or `--bug`) or `idea` (`--idea`, the feature request form).
  `url` is the form's link, filled in by its fields' ids: `version`, `os` (`macOS`, `Linux`, `Windows`, else the platform's own name; the form asks for the OS version) and, on the bug form, `node`. Nothing else goes in it: no path, project, actor or doctor output.
  `opened` says whether a browser was started (always false with `--no-browser`).
- It reads no project and starts no service, and ShipFR makes no request: the browser opens the link, and the person submits the form.
- Text: `Opened the bug report form in your browser:` (or `Open the ... form in your browser:` with `--no-browser`, or when no browser started), `url` on its own line, then `ShipFR sends nothing: read the form, then submit it on GitHub.`
- No browser started: the warning `browser.open_failed`, exit 0, and `url` printed so you can open it yourself.
- Usage errors, exit 2 (`invalid_input`): `--bug` with `--idea` (`Pick one form: --bug or --idea.`), `--project` (`feedback takes no --project.`) and an argument.

## Every error names the next step

Every failure ends with a `hint:` line in text, and the envelope's `hint` carries the same text ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#calm-errors-that-name-the-next-step-ship-99)).

- **Core's hint wins** when it gave one, since it knows the case.
- **Otherwise the code's next step,** from `NEXT_STEPS` in `@shipfr/contracts`, which has one for every `ErrorCode`. MCP and the HTTP API give the same text, so a hint reads the same everywhere:

  ```text
  error: No registered project contains /home/dana/notes. (scope.no_project)
  hint: Run `shipfr project add` in the project's folder, or pass `--project <key>`.
  ```

- **A usage error** names the help of the command it was for ([above](#the-grammar-and-usage-errors)).
- **An `internal` error** says it is a bug in ShipFR and points to `shipfr diagnostics`, which writes a file for you to read and share; nothing is sent.
  A command that throws is reported the same way, exit 1, with the error's message and no stack. Where stderr is a log (`service start --foreground`, `mcp start`), it is thrown on instead: the crash handler logs one line with its frames and the process exits ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#private-logs-ship-105-call-6)).

The code, its category and the exit code never change with the hint; hints are text and may improve in any release.
`test/next-steps.test.ts` fails on a code without a next step, on a hint that isn't plain sentences, and on a `shipfr` command in a hint that the command table doesn't have.

## Error codes and exit codes

The exit code comes from the error's category, so scripts can branch without parsing.

### Exit 0

Success.
Lists that contain broken projects or issues still succeed and show them; so does `issue show` of an invalid or newer-schema file.

### Exit 1

- `internal` (`internal`): a bug in ShipFR. The message ends with `This is a bug in ShipFR.` and the hint is ``Run `shipfr diagnostics` and include the file in a report; nothing is sent.``; no stack trace is printed.
- `mcp.no_tools` (`internal`): `mcp doctor`: the MCP server listed no tools.
- **A Node ShipFR doesn't run on.** On a Node outside the package's `engines.node` (too old, 25, or 26.0), no command runs. One line on stderr names the ones it runs on, the Node it ran on and what to do, and nothing is written.
  Stdout stays empty, `--json` and `mcp start` included: there is no envelope and no error code, because the check runs before ShipFR loads.

  ```text
  error: ShipFR needs Node 24 (24.16.0 or later) or Node 26.1.0 or later, and this is Node 25.9.0. Install one of these from https://nodejs.org, then run shipfr again.
  ```

  Node 14 and later print it; an older one can't read the entry and fails with a `SyntaxError`.

Not an error: `cycle move-unfinished` moved what it could, or `issue bulk` changed what it could, but some issues failed ([cycles](#cycles), [bulk edits](#bulk-edits)). The envelope is `ok: true` with every issue's result, and `counts.failed` says how many.

### Exit 2

- `invalid_input` (`invalid_argument`): a bad argument, option or value for `issue create`, `issue edit` or `issue block` (such as a `--type` outside the five blocked types, a missing `--type`, `--reason` or `--next`, a missing or empty `--title`, an unknown `--status` or `--priority`,
  a `--due` that is not a real `YYYY-MM-DD` date, an empty title, assignee or label, one with a line break or leading or trailing spaces, a label given twice in `--labels` or both added and removed, an estimate that is not a number above 0 with `points`, `hours` or `days`,
  a `--body-file` that can't be read, isn't UTF-8, holds a NUL or is over 16 MiB (the highest `limits.document_bytes`), `--body-file -` with standard input on a terminal, clearing the title, status or body, or an issue ref that is neither an ID nor a UID), an unknown command, or no such folder.
  `doc create` and `doc update` give `details.reason`:
  `path_form`, `windows_name` (the new file, or a folder `doc create` would make for it, has a name Windows can't hold: a device name such as `CON`, `NUL.md` or `COM1`, a trailing dot or space, `<>:"|?*` or a control character; a folder already there is used as it is), `excluded`, `not_markdown`, `outside_mount` (in no mount, or a folder on the way links out of it), `outside_root`, `not_folder`, `read_only` (an `editable: false` mount), `series`, `title`, `status`, `date`, `superseded_by`, `body` or `empty` (an update that changes nothing);
  `details.field` `expected_revision` when an HTTP or MCP update leaves it out.
  `doc append` gives `details.reason` `ambiguous_heading` when several headings match, with `details.candidates` (`line`, `level`, `text`, `parents`; the human output lists them, one a line): repeat with `--heading-line`.
  It also gives `heading_in_text` (the text holds a heading at the section's level or higher, which would end the section), `unclosed_fence` (a code fence left open, in the text or, with `details.where` `document`, in the section's last lines), `heading`, `heading_line`, `text` (a NUL), `blank`, `too_large` and `read_only`.
- `binding.not_a_repository` (`invalid_argument`): `project bind` on a folder outside a Git work tree.
- `git_link.no_checkout` (`invalid_argument`): `issue link --checkout` outside a Git work tree, or where `git` can't be run or took too long (`details.reason` `not_a_work_tree`, `git_unavailable` or `diff_failed`, `details.path`); nothing was written.
- `dependency.cross_project` (`invalid_argument`): `issue dep add`, `issue relate` or `issue duplicate` named a readable ID whose key no registered project has; `details.unavailable` names the projects that couldn't be read, since their keys are unknown.
  Nothing was written.
- `context.budget_too_small` (`invalid_argument`): `context`: the issue's facts, criteria and completion policy alone take more than `--budget`; `details.required_bytes` is the smallest budget that works.
- `project.already_initialized` (`invalid_argument`): `--init` where `.shipfr/project.md` already exists.

### Exit 3

- `scope.no_project` (`not_found`): the current directory is in no registered project, or its nearest project folder (the nearest `.shipfr/project.md`, even inside another registered project's folder) is not registered.
- `not_found.project` (`not_found`): `--project` matches no registered project; or `project check` found no `.shipfr/project.md` in the folder given, or none at or above the current one and no worktree or binding reaches a project.
  When a registered project is unavailable, so its key can't be read, `details.unavailable` lists each (`uid`, `path`) and the hint says to name it by UID or path.
- `not_found.issue` (`not_found`): `issue show` found no issue with that ID or UID.
- `not_found.document` (`not_found`): `doc show`, or `issue edit --add-doc`: the path is not a document of the project.
  `details.reason` is `path_form` (empty, absolute, a drive letter, a backslash, `%`, a control character, an empty, `.` or `..` segment), `excluded`, `not_markdown`, `outside_mount`, `outside_root`, `missing` or `too_large` (over `limits.document_bytes`, with `details.limit` and `details.max`),
  or for a record ID `no_record` (no document has it) or `duplicate` (`details.paths` names every document that has it); `details.listed_path` names the listed spelling of a path that differs only in case.
  The file was not read.
- `not_found.request` (`not_found`): `request show`, `answer` or `withdraw` found no request with that ID or UID; nothing was written ([requests](#requests)).
- `not_found.criterion` (`not_found`): `issue ac` or `issue dod` named an item it can't change: `details.reason` is `missing` (no item has the ID), `removed` (struck through) or `duplicate` (two items share it); nothing was written.
- `not_found.execution` (`not_found`): `execution show`, `progress`, `handoff` or `resume` found no execution with that ID or UID (`details.reason` `missing`), the issue has none (`none`), or two files share the ID (`duplicate`, with `details.candidates`);
  `execution resume` of one this machine's `runtime.sqlite` has no record of (`orphaned`).
- `not_found.agent` (`not_found`): `agent show` or `agent remove` named no profile; `details.agents` lists the known names.
  (`mcp start --agent` with an unknown name is `invalid_input`, exit 2).
- `not_found.mount` (`not_found`): `doc list --mount` or `doc unmount` with a key the project doesn't have; `details.mounts` lists its keys.
- `not_found.git_link` (`not_found`): `issue unlink`, or `issue link` with `removed` or a link ID, named a link the issue never had (`details.link` or `details.target`); nothing was written.
- `not_found.heading` (`not_found`): `doc append`: the document has no heading with that text (or none at `--heading-line`); `details.headings` lists every heading, as `ambiguous_heading`'s candidates, and the human output shows them. Nothing was written.
- `not_found.binding` (`not_found`): `project unbind` with a key the project doesn't list (or, with `--local`, this machine doesn't bind); `details.repositories` lists its keys.
- `not_found.cycle` (`not_found`): `cycle show`, `edit` or `move-unfinished`, `issue create|edit --cycle` or `issue list --cycle` named no cycle of the project, by ID or UID, or there is no `current` or `next` one (`details.today`); nothing was written.
- `not_found.epic` (`not_found`): `epic show` or `edit`, `issue create|edit --epic` or `issue list --epic` named no epic of the project, by ID or UID; nothing was written.
- `not_found.milestone` (`not_found`): `milestone show` or `edit`, `issue edit --milestone` or `issue list --milestone` named no milestone of the project, by ID or UID; nothing was written.
- `project.not_initialized` (`not_found`): `project add` or `project relocate` found no `.shipfr/project.md` at or above the folder.
- `ready.none` (`not_found`): `issue next`: nothing in the project is ready to start, looking or with `--claim`; nothing was claimed.
  `details.excluded` counts what was left out by reason ([next](#next)).
- `mcp.not_on_path` (`not_found`): `mcp doctor`: no `shipfr` on `PATH`, so a client can't start ShipFR's MCP server.
- `project.not_registered` (`not_found`): `project relocate`: the folder's project (its UID) is not registered; run `project add`.

### Exit 4

- `scope.ambiguous` (`ambiguous_project`): several registered projects match `--project`.
- `identity.ambiguous_id` (`ambiguous_issue`): several issue files have the ID or UID `issue show` was given; `details.candidates` lists each UID, ID, title and file.
- `conflict.project_moved` (`recovery_required`): a command (or `project add`) ran in a project folder whose UID is registered at another path.
  The hint says `shipfr project relocate` when the old path no longer holds it, that this folder is a copy when it does, or to fix the old descriptor when it can't be read.
- `conflict.path_registered` (`recovery_required`): the folder is registered to another project.
- `conflict.idempotency_pending` (`recovery_required`): `issue create` or `issue edit` with an `--idempotency-key` whose first run stopped mid-write before the write journal (v0.3 or earlier), so ShipFR can't tell whether it was applied; nothing was written.
  Check the issue, then retry with a new key.
- `conflict.write_interrupted` (`recovery_required`): `issue edit` (or a retry of the interrupted run's key): a ShipFR write to this issue was killed mid-way and the file changed before it could be settled, so ShipFR left it as it is; nothing was written.
  `details` has the `file`, `issue_uid`, `operation`, `started_at`, `expected_revision`, `new_revision`, `current_revision` and `idempotency_key`.
  Check the issue, then edit with `--expected-revision` set to its current revision (with a change or none).
- `conflict.branch_switched` (`recovery_required`): `issue create`, `issue edit`, `issue claim`, `issue next --claim`, `issue renew`, `issue release --control` (and `project relocate` on a detached HEAD): the registered checkout is not on its home branch, so the project is paused and nothing was written.
  `details` has `registered_path`, `home_branch` (null when none is recorded yet), `current_branch` (null when detached) and `head` (the detached commit, else null).
  The hint gives `git -C <path> switch <home>`, `shipfr project relocate` to accept the branch, and `git worktree add` to keep the branch's work.
- `conflict.project_present` (`recovery_required`): `project relocate`: the registered path still holds the project (this folder is a copy, not a move), or its descriptor can't be read or parsed, so a move can't be told from a copy; nothing was written.
- `workflow.unmapped_status` (`conflict`): `workflow use`: some issues have statuses the new workflow doesn't have; `details.issues` lists them and `details.statuses` the statuses, and the hint gives `--map`.
  Nothing was written.
- `cycle.overlap` (`conflict`): `cycle create` or `edit`: the dates share a day with another cycle, named in `details.cycle`; nothing was written. Also `current` when two cycles made by hand both hold today.
- `dependency.cycle` (`conflict`): `issue dep add`: the issue would wait on itself, or on an issue that already waits on it directly or through others; nothing was written.
  `details.cycle` is the path, each step with `uid` and `id`.
  `issue duplicate`: the issue would duplicate itself, or an issue whose duplicates lead back to it; `details.reason` is `duplicate` and `details.path` the chain, each step with `project_uid`, `project_key`, `uid` and `id`.
- `execution.ended` (`conflict`): a write to, or a resume of, an execution that ended (`details.outcome`, `details.ended_at`); start a new one.
  Nothing was written but the end of one whose lease ran out.
- `execution.wrong_agent` (`conflict`): `execution resume` of an execution under another profile, or started without one by another actor (`details.agent`, `details.actor`).
  Nothing was written.
- `execution.full` (`conflict`): an entry would take the execution file past `limits.document_bytes` (`details.limit`, `details.max`); hand off, release and start a new one.
  Nothing was written.
- `conflict.key_taken` (`conflict`): `project create` with a key a registered project has; `details.project` names it.
  Nothing was written.
- `conflict.folder_exists` (`conflict`): `project create` where `<home>/<folder>` exists, whatever it is; `details.path`.
  Nothing was written.
- `conflict.agent_exists` (`conflict`): `agent add` with a name in use; `details.agent` is the existing profile.
  Nothing was written.
- `conflict.mount_exists` (`conflict`): `doc mount`: another mount has the key or the path, or one mount would be inside the other; `details` names it.
  Nothing was written.
- `conflict.binding_taken` (`conflict`): `project bind`: the repository and `path_base` are bound here already (`details.reason` `repository`), the descriptor lists the key with another remote or `path_base` (`key`), or the folder is inside a registered project's folder (`inside_project`);
  `details.project` names the holder.
  Nothing was written.
- `conflict.issue_exists` (`conflict`): `issue create`: a file kept appearing with the chosen name while ShipFR numbered it (3 tries); nothing was written.
- `conflict.request_exists` (`conflict`): `issue ask`: a request file kept appearing with the chosen name while ShipFR numbered it (3 tries); `details.file`; nothing was written.
  Retry once the other program has finished.
- `conflict.document_exists` (`conflict`): `doc create`: a file or link already has the path (`details.path`).
  Nothing was written.
- `conflict.project_not_empty` (`conflict`): `import backlog-md --apply` or `import bundle --apply`: a planned path or UID is there or `extensions.backlog` is set (`details.collisions`), a project in use was given no `--plan-revision` (`details.target`), or a planned file appeared during the run (undone, `details.undone`).
- `conflict.target_changed` (`conflict`): `import backlog-md --apply` or `import bundle --apply` with a `--plan-revision` the plan no longer has: the project changed since the dry run (`details.expected`, `details.actual`); nothing was written.
  Nothing is left of the import.
- `conflict.already_imported` (`conflict`): `import backlog-md`, `bundle`, `csv` or `json`, `--dry-run` or `--apply`: the import finished already (`details.origin`).
  Nothing was written.
- `conflict.source_changed` (`conflict`): `import backlog --apply`: the folder's revision is not the `--source-revision` given (`details.expected_revision`, `details.current_revision`); run the dry run again.
  Nothing was written.
- `conflict.import_diverged` (`conflict`): `import backlog --apply` resuming an unfinished import whose source changed or whose written file differs from the plan (`details.paths`).
  Nothing was written.
- `export.exists` (`conflict`): `export archive` and `backup create --output`: a file is at the target (`details.path`); it is never replaced, and nothing was written.
- `diagnostics.exists` (`conflict`): `diagnostics`: a file is at the target (`details.path`, as given); it is left as it was, and nothing was written.
- `export.changed` (`conflict`): `export archive` and `backup create`: a file changed, appeared or went while exporting or backing up (`details.paths`); no file was written. Retryable once nothing writes to the project.
- `request.resolved` (`conflict`): `request answer` or `request withdraw` of a request already answered or withdrawn, or one with a resolution file that doesn't count; `details` has `id`, `state` and the `resolution`. The first answer wins, and nothing was written ([requests](#requests)).
- `conflict.stale_revision` (`conflict`): `issue edit`, `doc update`, `doc review`, `doc append`, `request answer` or `request withdraw`: the file no longer has the expected revision, or changed while ShipFR was writing; nothing was written.
  `details.current_revision` is the revision now.
  `mcp setup --write`: the client's file changed while ShipFR wrote it (`details.path`).
- `setup.entry_exists` (`conflict`): `mcp setup --write`: the client's file has an entry of that name with another `command` or `args`; `details.current` and `details.wanted`.
  Nothing was written; `--replace` or another `--name`.
- `conflict.idempotency_reused` (`conflict`): the `--idempotency-key` was already used for other values, another project or the other command; nothing was written.
  `details` has the `idempotency_key`, `operation` and `created_at`.
- `project.archived` (`conflict`): a write (`issue create`, `issue edit`, a move, a dependency, a comment, a doc write, `workflow use`...), a claim or `issue next` in an archived project; `details` has `uid`, `path` and `archived_at`, and the hint gives `shipfr project unarchive <ref>`.
  Nothing was written.
- `conflict.claim_held` (`conflict`): `issue claim`, `renew` or `release`, or `issue edit --status`, `issue block` or `issue unblock` on an issue someone else holds a live claim on; nothing changed.
  For an edit `details.submitted` has the fields sent.
  `details` has the owner's `actor` and `via`, the `generation`, `claimed_at` and `expires_at`.
  The hint says CLI commands by one actor share its claims, so each agent needs its own `--actor`.
- `conflict.claim_lost` (`conflict`): `issue renew`, or `issue edit --status`, `issue block` or `issue unblock` after your claim ended: `details.reason` is `expired`, `released`, `revoked`, `superseded`, `reset` or `never`, with `generation`, `your_generation` and `epoch`;
  for an edit `details.submitted`.
  The hint ends with the command to claim it again.

### Exit 5

- `validation.failed` (`validation_failed`): the descriptor breaks file format v1 (`project add`, `project relocate`, or any write to the project, `issue create` included), or `issue edit` was asked to write an issue with errors; `details.diagnostics` lists every problem. From `project check`, a file of the folder has an error; `details` is the whole check ([above](#checking-a-projects-files)).
- `content.secret` (`validation_failed`): a write would add a secret to a project file ([secrets](#secrets)), or a site would show one ([a static site](#exporting-a-static-site)); `details` has `path`, `field`, `pattern` and `line`, never the value (an import's, `files` too, one per file; a site's, `secrets` too, every one). Nothing was written.
- `workflow.transition_refused` (`validation_failed`): `issue move`, `issue edit --status`, `issue create --status` or `issue submit`: the move isn't a transition of the workflow, a gate of the state entered doesn't hold, or (submit) no review state can be reached (`review_state`);
  `details.reasons` lists every reason ([moving](#moving-an-issue)).
  Nothing was written.
- `access.read_only` (`validation_failed`, exit 5): the service refused a read-only connection's call (the read token, [ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#the-refusal-ship-190-call-2)): a write method, `nextIssue` with `claim`, `listControls` with `runner`, the stop or the web app's key. `details` has `method` (or `route`) and `access: "read"`. Hint `Ask the person you work with to make this change.` Nothing was written.
  The [read-only](#read-only) CLI's own refusals carry `details.command` and `where: "cli"` instead.
- `review.person_required` (`validation_failed`): `issue approve` or `issue request-changes` without a terminal on standard input and output, or with `--json` (`details.reason`); through the service, a token call without the CLI's terminal mark. Nothing was written ([plan reviews](#plan-reviews)).
  Also an `--override` whose refusal includes `plan_approval`, made without a terminal or with `--json` (`details.reason: "plan_approval"`, `details.reasons`) ([moving](#moving-an-issue)).
- `request.person_required` (`validation_failed`): `request answer` of a request a person must answer, without a terminal or with `--json`; or `request withdraw` by someone other than the asker, likewise. Nothing was written ([requests](#requests)).
- `request.own_request` (`validation_failed`): `request answer` under the asker's own name, without a terminal or with `--json` (over MCP, by the same actor or agent profile). Nothing was written; the hint names the web inbox and a terminal, where a person answers it.
- `workflow.invalid` (`validation_failed`): `workflow validate` of an invalid workflow, `workflow use` of one, or any issue write while the project's workflow is invalid; `details` has `workflow`, `file` and `diagnostics`.
  Nothing was written.
  Fix the file or `shipfr workflow use simple`.
- `edit.refused` (`validation_failed`): `issue edit` or `doc update`: a field is written so that ShipFR can't change it without touching other bytes (an alias, anchor, tag, a value over several lines, or a comment inside a list or estimate, `refused.value_comment`);
  `details.diagnostics` has the `refused.*` diagnostic, with the field in `key`.
- `setup.config_invalid` (`validation_failed`): `mcp setup`: the client's file isn't JSON (RFC 8259, no duplicate keys) or TOML 1.0, or its `mcpServers` isn't an object; `details.path`, `details.line`.
  It is never written.
- `setup.config_unsupported` (`validation_failed`): `mcp setup --write`: the entry can't be added or changed as a whole table or member (an inline `mcp_servers` table, dotted keys, an `args` over several lines); nothing was written.
  The hint gives the client's own command.
- `import.differences` (`validation_failed`): `import backlog --verify`: a record maps back to something else than its source, or is on one side only, or the origin is missing or unfinished; `details.report` is the whole check.
  Nothing was written.
- `import.records_invalid` (`validation_failed`): `import backlog --dry-run` or `--apply`: a planned record would be refused (a level-1 or level-6 heading inside a marked section, a duplicate ID, a file that can't be read) or written invalid;
  `details.invalid` lists each with its diagnostics and `details.report` is the whole report.
  Nothing was written.
- `import.unmapped_status` (`validation_failed`): `import backlog --dry-run` or `--apply`: a status is no state of the workflow the import maps onto; `details.statuses` lists them and `details.report` is the whole report.
  Nothing was written.
- `import.source_invalid` (`validation_failed`): `import backlog`: the folder is missing, has no config (`config.yml` inside or `backlog.config.yml` beside it), its config doesn't parse, or it is not the folder `backlog.config.yml` names (`details.reason`, `details.diagnostics`).
  Nothing was written.
- `limit.exceeded` (`validation_failed`; HTTP 422, or 413 for a request body over `limits.request_bytes`): a write, input or operation over one of the [size limits](#settings); `details` has `limit`, `max`, `size` and, for a file, `path`. Message `ATL-42's body would be 1,310,720 bytes, more than document_bytes (1,048,576), so nothing was written.`, hint `Raise it with shipfr settings set limits.document_bytes <size>.`
  Nothing was written.
- `retention.transcript_refused` (`validation_failed`, exit 5): `issue evidence --artifact`, `execution progress --link` or a handoff's `### Files` named a place outside the project while `retention.transcripts` is `refuse`; `details` has `field` (`artifact`, `links` or `files`) and `index`, never the value. Hint `Link to a file in the project or an https URL instead, or allow it with \`shipfr settings set retention.transcripts keep\`.` Nothing was written.
- `doctor.problems_found` (`validation_failed`): `doctor` found at least one `fail`; `details.report` is the whole `HealthReport`. Nothing was changed ([doctor](#doctor)).
- `export.too_large` (`validation_failed`): `export archive` and `backup create`: the project has more than 65,535 files and folders to archive, or more than 4 GiB (`details.entries`, `details.bytes`); nothing was written.
- `api.version_unsupported` (`schema_unsupported`, exit 5, HTTP 422): a request's `ShipFR-API-Version` asks for another major, or a newer minor, than the service serves; `details` has `requested` and `supported`. Nothing ran. ShipFR's own clients send the version they were built with, so only another program meets it ([versions](../../service/docs/http-api.md#versions)).
- `schema.unsupported` (`schema_unsupported`): `issue edit` on an issue, or `issue create` or `issue edit` in a project, with a newer schema.
  Reads and `project add` show such a project read-only with a `schema.unsupported` warning instead.

### Exit 6

- `project.unavailable` (`store_unavailable`): a command named a registered project whose folder or `.shipfr/project.md` can't be read (moved, deleted, not mounted, unreadable), by UID or path, or ran in it; `details` has `uid` and `path`.
  The hint gives `shipfr project relocate` and `shipfr project unregister <uid>`.
- `store.registry_invalid` (`store_unavailable`): `config.json` can't be read; it is never overwritten.
- `store.agents_invalid` (`store_unavailable`): `agents.json` can't be read, isn't valid JSON, is newer or holds a malformed or repeated profile; it is never overwritten.
- `store.locked` (`store_unavailable`): another ShipFR process holds the registry lock or the project's lock, or (`project relocate`) the registration changed while relocating; retryable.
  A lock written on another computer, in another container or under another host name can't be judged from here ([whose lock it is](../../store/docs/data-folder.md#whose-lock-it-is)): the message names its pid and host (`details.pid`, `details.host`) and the hint says when to delete the file.
- `store.runtime_invalid` (`store_unavailable`): `issue create`, `issue edit` or a claim command found `runtime.sqlite` unusable: `details.reason` is `unreadable`, `not_a_file`, `not_a_database`, `damaged`, `foreign` (another program's database) or `newer_schema` (with `schema_version`).
  It is never recreated or written; nothing was written.
  Reads still work.
- `store.browser_key_invalid` (`store_unavailable`): HTTP only, `GET /v1/web/key`: `browser.key` in the data folder isn't a regular file of 32 bytes owned by you, or can't be read or made; `details.reason` is `not_a_file`, `wrong_size`, `not_owned` or `unreadable`. It is never replaced: remove it and the next page load makes a new one ([the browser key](../../store/docs/data-folder.md#the-browser-key-browserkey)).
- `store.git_unavailable` (`store_unavailable`): `issue create`, `issue edit`, `issue claim` or `issue renew` on a project whose registry entry records a Git repository, when `git` can't be run or the checkout is no longer in that repository: ShipFR can't tell the branch, so nothing was written.
  Install Git or fix `PATH`; if the folder left Git for good, run `shipfr project relocate` there.
- `store.git_busy` (`store_unavailable`): a write or claim while a Git command is at work in the registered checkout, whose files may be another commit's until it ends; nothing was written; retryable.
  An open commit message doesn't cause it; a `git add` of more than 5 s can. `details.lock_path` is the lock file that says so and `details.lock_seconds` how long it has been there (null when nobody can say).
  When no Git command is running, a stopped one left that file behind: delete it. ShipFR never does. `project add --init`, `project create`, a fork and a restore are refused the same way.
- `service.unavailable` (`store_unavailable`): a request to the running service got no answer (a reset, a 30 s timeout, or an answer that isn't ShipFR's), so it may have been applied; or a `service` command found a service lock whose service doesn't answer and whose process still runs or can't be judged from here (ShipFR never kills it, nor removes its files).
  `details.pid` and `details.host` are the process that wrote the lock, and the hint names the files there are to delete once no service runs.
  Retryable once checked; `details.sent` says whether the request left.
- `service.refused` (`store_unavailable`): the service refused the request: no or a wrong token (or, from a browser, no valid session), or a foreign Host or Origin, or on a network address a peer outside the local network; `details.reason` is `token`, `host`, `origin`, `peer`, `owner` or `owner_unchecked`.
  `owner`: the service belongs to another user on this machine. `owner_unchecked`: the service couldn't check who is calling, as on a busy machine, so it refused and nothing was read or changed; retryable, the only reason that is.
  The CLI sends such a call once more by itself, so this is what the second try got; `service.log` says why ([the owner check](../../service/docs/http-api.md#the-owner-check)).
  The CLI reads the token from the service's own record, so `token` means another program's request or a record replaced by hand.
- `service.version_mismatch` (`store_unavailable`): MCP, or the [read-only](#read-only) CLI: the running service has another API major, is older and lacks this call (`details.reason: "older_service"`), is the installed ShipFR started in place of one an upgrade removed (`"installed_version"`, stopped again), or, read-only, has no read token (`"no_read_token"`), so the call was not sent and nothing was written.
  The hint says what changes it: usually `shipfr service stop`, and the next call starts this version.
  For other CLI commands it is a warning, as it is on an answer from an older service: a command that service lacks or would answer wrongly (`import backlog-md` before API 1.4), or any with another API major, runs in-process.
- `service.start_failed` (`io_failure`): `service start`, `open`, MCP or the [read-only](#read-only) CLI: the service couldn't start (its port is taken, the data folder can't be written); `details.log_tail` has the log's last lines.
  A taken port has `details.reason: "port_in_use"`, `port` and `host`: the service never moves to another port.
  A port the system refuses (EACCES) has `details.reason: "port_reserved"`, `port` and `host`: on Windows the message names its excluded port ranges and the hint how to list them, elsewhere ports below 1024.
  When an upgrade removed the Node or the ShipFR that this process runs from, the installed `shipfr` on its PATH is started instead. With none there, `details.reason` is `"program_gone"` and `details.missing` lists the files that are gone; a `shipfr` that was found and not started is named in the message, with why.
  The PATH's relative folders, those in the project and any `node_modules/.bin` don't count ([the rule](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-28-a-session-whose-own-files-are-gone-ship-685)). Start the service from a new terminal then: an open agent session goes on with it.
  Nothing is left running, and no lock or record.
- `mcp.handshake_failed` (`io_failure`): `mcp doctor`: the `shipfr mcp start` it started exited, didn't finish its handshake within 10 s, spoke no agreed protocol, or resolved another project; `details.reason` (`exited`, `timeout`, `protocol` or `project`) and `details.stderr` (its last 2 KiB).
- `io.failure` (`io_failure`): a filesystem operation failed, such as listing `.shipfr/issues/` or writing or creating an issue (a read-only folder, a full disk, `.shipfr/issues` that is a file; the old file is left complete, and a failed create leaves no file),
  or `issue edit` refused a symbolic link, a hard-linked or a read-only file. A write is also refused when `.shipfr` or the folder it changes is a symbolic link that leads out of the project, into a Git folder or nowhere: `details.path` is the link.
  Nothing is read through a link out of the project either: the message names it and where it leads, and `details.link` is its path in the project.

### Exit 7

Not an error: `issue ask --wait` or `request show --wait` ran out of time with the request still `pending` ([requests](#requests)). The envelope is `ok: true` with the request as it is, and the text says it waits.

## Changes by version

**Unreleased, a session outlives an upgrade that removed its files** ([ADR 0004](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-28-a-session-whose-own-files-are-gone-ship-685), [above](#exit-6)): `details.reason` `program_gone` with `details.missing` on `service.start_failed`, and `installed_version` on `service.version_mismatch`. `API_VERSION` stays `1.6`.

**Unreleased, the doctors answer for every entry** ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-28-the-doctors-answer-for-every-entry-the-client-starts-ship-680-ship-702), [above](#setting-up-an-mcp-client)): `mcp doctor --client` can give more than one `client` check, with `starts`, `files`, `once_trusted`, `left_out` and `unread` in their `details`; Codex's files in a project and in `/etc/codex` are read; `setup.agent_shared` for `--actor`.

**Unreleased, a repair keeps an entry's settings** ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-28-a-repair-keeps-what-the-person-set-ship-679-ship-672), [above](#setting-up-an-mcp-client)): `--actor` on `mcp setup`, `keep` and `local_leaves_out` on `McpSetup`, `keep` in the details of `setup.entry_exists`, `leaves_out` in those of the doctors' `mcp.client_entry_differs`, and the warning `setup.write_access`.

**Unreleased, who runs a live attempt** ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-this-computers-record-says-who-runs-a-live-attempt-ship-713), [above](#executions)): the warning `execution.holder_mismatch`. `API_VERSION` stays `1.6`.

**Unreleased, a decision given here outlives its file** ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-28-a-decision-given-here-outlives-its-file-ship-710), [above](#plan-reviews)): `missing` beside a plan's `state`, the warning `review.missing`, the `plan_approval` problem `decision_missing`, and `decisions` in a backup's `left_out`. `API_VERSION` stays `1.6`.

**Unreleased, a control given here outlives its file** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-control-given-here-outlives-its-file-ship-749), [above](#controls)): `missing` on a control, on its `ack` and in the details of `execution.control_pending`, only when there is something to say, and the warning `control.missing`. `API_VERSION` stays `1.6`.

**Unreleased, whether an attempt ended** ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570), [above](#executions)): the warning `execution.state_mismatch`, and `unrecorded: true` on a `submitted` or `ended` entry of `execution show` that only the file has. `API_VERSION` stays `1.6`.

**Unreleased, an attempt started here outlives its file** ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-started-here-outlives-its-file-ship-751), [ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-dispatch-key-used-here-names-one-attempt-for-good-ship-751), [above](#executions)): `missing` on an execution, only when no file holds it, the warning `execution.missing`, four optional keys in `from_file` of `execution.holder_mismatch`, and `details.reason` `another_attempt`. A used dispatch key answers with its attempt when the file is gone. `API_VERSION` stays `1.6`.

**New in v0.13.0-beta.11, a create takes every field** ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-28-a-new-issue-takes-every-field-in-one-create-ship-4302)): `issue create --input` takes `milestone`, `blocked` with its four parts, `blocked_by`, `related` and `duplicate_of`. HTTP API 1.6, whose `createIssue` also takes `description`.

**New in v0.13.0-beta.10, controls this machine can verify** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-27-a-control-counts-when-this-machine-can-verify-it-ship-708), [above](#controls)): the state `unverified`, `unverified` and `from_file` on `ControlView` and `ControlAckView`, `runner.here`, the group `unverified` on `RunnerControls`, the warning `execution.control_unverified` and the note `control.unverified`. HTTP API 1.5.

**New in v0.13.0-beta.9, what a client's entry really starts** ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-27-an-entry-is-shipfrs-when-it-leads-to-shipfr-ship-678-ship-681)): `other_program` and `code_variables` in the `details` of the doctors' `mcp.client_entry_differs`, and the same warning from `mcp setup`. `mcp doctor` ends with `Not ready:` for both, and shows a variable in an entry as `${NAME}`. `API_VERSION` stays `1.4`.

**New in v0.13.0-beta.8, a request that changed since its answer** ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md#2026-12-27-a-changed-request-says-so-everywhere-ship-620), [above](#requests)): `request_changed` in the `resolution` of a context pack's request, and the pack's warning `request.changed_since_answer`. `API_VERSION` stays `1.4`.

**New in v0.13.0-beta.7, a Backlog.md import's finished tasks** ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#2026-12-26-the-finished-tasks-an-earlier-import-left-out-ship-582), [above](#finished-tasks-an-earlier-import-left-out)): `--completed` on `import backlog-md` (`completed` of `importBacklog`), and `API_VERSION` is `1.4`.
`completed` on `BacklogImportReport` and `BacklogImportApplied`, and `skipped` on the import's `source`: what the folder holds that the import doesn't read. A skipped file that holds Markdown is a difference of `--verify`.

**New in v0.13.0-beta.5, a page reads the context pack** ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-26-the-browser-reads-an-issues-context-pack-ship-419)): `POST /v1/issueContext` answers a page with a pack to share, and `API_VERSION` is `1.3`. In that pack only: `IssueContext.shared`, and `not_shared` as an omission's `reason` and an `instructions` state. `shipfr context` and `issue_context` answer as before.

**New in v0.13.0-beta.4, Home in one read** ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-26-the-browser-reads-home-in-one-call-a-project-ship-4102)): `projectHome` on `ShipfrApi` (`POST /v1/projectHome`; no command or MCP tool), `ProjectHomeInput`, `ProjectHome` and `PROJECT_HOME_ROWS`, and `API_VERSION` `1.2`.

**New in v0.13.0-beta.3, the order of milestones** ([ADR 0018](../../../docs/adr/0018-manual-order.md#2026-12-25-milestones-keep-a-manual-order-ship-3471), [above](#milestones)): `milestone rank` (`milestone.rank`; `rankMilestone` on `ShipfrApi`, `POST /v1/rankMilestone`; MCP's `milestone_rank`), `RankMilestoneInput`, `MilestoneRank` and `RankedMilestone`,
`rank` on `MilestoneSummary`, the optional milestone key `rank` with the warning `rank.invalid`, and `API_VERSION` `1.1`. `milestone list` and `milestone_list` follow the order.

**New after v0.12.0-pre.1, project check** ([ADR 0037](../../../docs/adr/0037-the-published-file-format-its-corpus-schemas-and-project-check.md#shipfr-project-check-call-3), [above](#checking-a-projects-files)): `project check` (`project.check`; `checkProject` on `ProjectChecker`, in the CLI's process only, no HTTP route or MCP tool), `CheckProjectInput`, `ProjectChecker`, `ProjectCheckCounts`, and `root` and `counts` on `ProjectCheck`; `checkProject` on `CliIo`.

**New after v0.12.0-pre.1, feedback** ([above](#sending-feedback)): `feedback` (`feedback`; `FeedbackLink` with `form`, `url` and `opened`), `--bug`, `--idea` and `--no-browser`, and its warning `browser.open_failed`; the constants `FEEDBACK_NEW_ISSUE_URL`, `FEEDBACK_CHOOSER_URL`, `FEEDBACK_TEMPLATES`, `FEEDBACK_FIELDS` and `FEEDBACK_OS_NAMES`, and the types `FeedbackForm` and `FeedbackField`, in `@shipfr/contracts`; `host` (`{ platform, node }`) on `CliIo`.

**New after v0.12.0-pre.1, the API version** ([versions](../../service/docs/http-api.md#versions)): `API_VERSION` and `API_VERSION_HEADER`; `api_version` on `ServiceStatus` (`service status`); the error `api.version_unsupported`.

**New after v0.12.0-pre.1, the read token** ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#2026-12-09-the-read-token-and-the-refusal-as-built-ship-3632)): `API_ACCESS`, `API_ACCESS_WRITE_WHEN`, `ApiAccess` and `isWriteCall`; the error `access.read_only`; `read_token` in the service's record.

**New after v0.12.0-pre.1, doctor** ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#shipfr-doctor-ship-147-call-3-go-note-2), [above](#doctor)): `doctor` (`doctor`; `checkHealth` on `ShipfrApi` and over HTTP, a browser route from loopback only (`service.refused` with `reason: "local_only"` from another peer); MCP's `health_check`, for 77 tools), `HealthReport`, `HealthCheck`, `HealthSummary`, `HealthProject`, `CheckHealthInput`, `HEALTH_GROUPS`, `HEALTH_CHECK_NAMES` and `DOCTOR_FINDINGS` (`doctor.node_old`, `doctor.data_folder`, `doctor.duplicate_uid`, `doctor.store`, `doctor.link_unresolved`); the error codes `doctor.problems_found` (exit 5) and `project.copy_found`.

**New after v0.12.0-pre.1, retention** ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#2026-12-09-retention-as-built-ship-3468), [above](#pruning-old-records)): the `retention.*` settings (`RETENTION_SPECS`, `DEFAULT_RETENTION`, `RETENTION_NAMES`, `Retention`; `SettingEntry` values as `SettingValue`, `min` and `max` nullable, `choices`); `prune` (`prune`; `pruneProject` on `ShipfrApi` and over HTTP, token only, never the browser's, no MCP tool), `ProjectPrune`, `PruneFile`, `PruneProjectInput`; the activity kinds `evidence.removed` and `execution.removed`, and `recording` and `kinds` on `ActivityList.retention` (`ActivityRetention`); the error `retention.transcript_refused` and the warning `prune.kept_aside`; the journal operations `evidence.remove` and `execution.remove`.

**New after v0.12.0-pre.1, diagnostics** ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#2026-12-08-diagnostics-on-request-as-built-ship-3466), [above](#diagnostics)): `diagnostics` (`diagnostics`; `collectDiagnostics` on `ShipfrApi` and over HTTP, never the browser's, and no MCP tool), `DiagnosticsBundle` and its parts, `DiagnosticsWritten`, `DiagnosticsSectionSummary`, `DIAGNOSTICS_FORMAT`, `DIAGNOSTICS_VERSION`, `DIAGNOSTICS_LOG_LINES` and `DIAGNOSTICS_SECTIONS`; the error code `diagnostics.exists` (exit 4); `writeNewFile` on `CliIo`.

**New after v0.12.0-pre.1, format upgrades** ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md#format-upgrades-calls-8-9), [above](#upgrading-a-projects-format)): `project upgrade` (`project.upgrade`; `upgradeProject` on `ShipfrApi` and over HTTP, never the browser's; MCP's `project_upgrade`, for 75 tools), `ProjectUpgrade`, `UpgradeProjectInput` and the upgrade value types; the error code `upgrade.stale_plan` (exit 4), the warning `upgrade.file_invalid` and the note `schema.upgrade_available`; the journal operation `project.upgrade`.

**New after v0.12.0-pre.1, secrets** ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#secrets-stay-out-ship-104-calls-4-5), [above](#secrets)): `--allow-secret` on every command that writes text to a project file, and `allow_secret` on their inputs (`SecretAllowance`, `SECRET_WRITE_METHODS`); the error code `content.secret` (exit 5) and the warnings `content.secret_allowed` and `content.secret_suspected` (`SecretDetails`, `SECRET_PATTERNS`, `SECRET_PATTERN_LABELS`); `allow_secret` on `ActivityEntry` and on a change event. `activity.sqlite` schema 6 and `index.sqlite` schema 12; an older build shows the newer activity log as unavailable and searches the newer index from memory (`index.bypassed`); this build empties an older index and builds it again on first use.

**New after v0.12.0-pre.1, size limits** ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8), [above](#settings)): `settings show`, `set` and `unset` (`settings.show`, `settings.set`; `showSettings` and `setSettings` on `ShipfrApi`, `POST /v1/showSettings` and `/v1/setSettings`, token only; MCP's `settings_show`), `LIMIT_SPECS`, `DEFAULT_LIMITS`, `Limits`, `SettingsShow`, `SettingsSet`, and the error `limit.exceeded`, which replaces `bulk.too_many`, the 413's `invalid_input`, a too-large write's `invalid_input` or `io.failure`, and the import bundle's `import.source_invalid` `too_large`. Skipped documents and archive entries gain `limit` and `max`.

**New after v0.12.0-pre.1, backups** ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md), [above](#backing-up-a-project)): `backup create` and `backup list` (`backup.create`, `backup.list`; `createBackup` and `listBackups` on `ShipfrApi` and over HTTP, never the browser's; `writeBackup` on `BackupWriter`, in the CLI's process only; MCP's `backup_create` and `backup_list`, for 73 tools), `BackupCreated`, `BackupList`, `BackupListed`, `BackupManifest`, `BackupRuntime`, `BackupLink`, `BackupLinkLeaving`, `BackupSeal`, `BackupLeftOut`, `CreateBackupInput`, `WriteBackupInput` and the `BACKUP_*` constants; the note `backup.holds_review_key` and the warning `backup.name_collision`.
`export archive` also carries the local images issue bodies name (role `image`), and the `other_mount_files` item of its `left_out` no longer mentions them.

**New after v0.12.0-pre.1, restore** ([ADR 0032](../../../docs/adr/0032-backup-restore-and-format-upgrades.md), [above](#restoring-a-backup)): `backup restore` and `backup trust` (`backup.restore`, `backup.trust`; `restoreBackup` on `ShipfrApi` and over HTTP, never the browser's; `restoreBackupInto` and `trustBackupKey` on `BackupRestorer`, in the CLI's process only; MCP's `backup_restore`, for 74 tools), `BackupRestored`, `BackupKeyTrusted`, `RestoreBackupInput`, `RestoreIntoInput`, `TrustBackupKeyInput`, `TrustRecord` and the restore value types; the activity kind `project.restored`; the warnings `restore.seal_unverified`, `restore.profile_kept`, `restore.import_skipped` and `restore.row_dropped`, and the note `restore.relocated`. Then the restore report and `--verify`: `mode` `verify`, the report's parts on `BackupRestored` (`RestoreLinks`, `RestoreLinkMissing`, `RestoreLinkWhy`, `RestoreIdentity`, `RestoreIdentityDiffer`, `RestoreAttachments`, `RestoreNotCarriedWhy`, `RestoreHandoff`), the error `restore.differences` and the warning `restore.link_missing`.

**New after v0.11.0-pre.8, saved views** ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-saved-views-as-built-ship-33711), [above](#saved-views)): `view list`, `show`, `save`, `edit` and `remove` (`view.list`, `view.show`, `view.save`, `view.edit`, `view.remove`; `listViews`, `showView`, `saveView`, `editView` and `removeView` on `ShipfrApi` and over HTTP, the browser's too; MCP's `view_list`, and `view` on `issue_list`, for 71 tools), `VIEWS_FOLDER`, `ISSUE_QUERY_FIELDS`, `IssueQuery`, `ViewQuery`, `VIEW_LAYOUTS`, `VIEW_FIELDS`, `ViewSummary`, `ViewDetail`, `ViewList`, `ViewShow`, `ViewSave`, `ViewChange`, `ViewEdit`, `ViewRemove` and their inputs;
`view` on `ListIssuesInput` (`issue list --view <ref>`) and `IssueList` (`IssueListView`), `parent_uid` on a sub-issue's `IssueListItem` (absent on a top-level issue, and from an older service); the error code `not_found.view` and the warnings `view.unknown_query_key` and `views.unreadable`. v0.11.0-pre.8 never reads `.shipfr/views/`.

**New after v0.11.0-pre.8, bulk edits and the issue query** ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-the-issue-query-and-bulk-edits-as-built-ship-3379), [above](#bulk-edits)): `issue bulk` (`issue.bulk`; `bulkEditIssues` on `ShipfrApi` and over HTTP, the browser's too; MCP's `issue_bulk_edit`, for 70 tools), `BULK_MAX_ITEMS`, `BULK_FIELDS`, `BulkChange`, `BulkItemInput`, `BulkEditIssuesInput`, `BulkItem`, `BulkItemResult`, `BulkCounts` and `IssueBulkEdit`, and the error code `bulk.too_many`; `issue bulk` exits 1 when any issue failed.
`priority`, `claimed`, `sort` and `direction` on `ListIssuesInput` (`issue list --priority`, `--claimed`, `--no-claimed`, `--sort`, `--direction`), lists for its `parent`, `milestone`, `epic`, `cycle` and `release` (each flag repeatable), and on `IssueList` `priority_filter`, `claimed_filter`, `sort` and the `parent_filters`, `milestone_filters`, `epic_filters`, `cycle_filters` and `release_filters` lists (`RefFilter`), with `ISSUE_SORT_KEYS`, `IssueSortKey` and `SortDirection`. Every earlier field keeps its shape.

**New after v0.11.0-pre.8, runners and agents act on controls** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md), [above](#controls)): the state `blocked` with `blocked_reason` on `ControlView` (`CONTROL_BLOCKED_REASONS`); `runner` and `instance` on `ListControlsInput` and `runner` on `ControlList` (`RunnerControls`, `RunnerStop`), `control list --runner` and `--instance`; the warning `execution.control_pending` (`ControlPendingDetails`); `controls` on `ExecutionShow` and so `ExecutionResume`; MCP's `execution_cancel`, `execution_retry`, `control_list` and `control_ack` (61 tools with epics' four), and `control` on `issue_release`. `runtime.sqlite` schema 7 (runner check-ins); an older build refuses the newer file as it does any newer schema.

**New after v0.11.0-pre.8, related issues and duplicates** ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-07-related-and-duplicate-links-as-built-ship-3374), [above](#related-issues-and-duplicates)): `issue relate`, `issue unrelate` and `issue duplicate` (`issue.relate`, `issue.unrelate`, `issue.duplicate`); the issue keys `related` and `duplicate_of` (no longer `metadata.unknown_key` notes); `add_related`, `remove_related`, `duplicate_of` and `keep_status` on `EditIssueInput` (MCP's `issue_edit`); `related` and `duplicate_of` on `IssueDetail` and in `EDITABLE_FIELDS` and `changes`; `related`, `duplicate_of` and `duplicates` on `IssueShow`; `related` (`RelatedEdit`), `duplicate` and `other_sides` on `IssueEdit`; `details.reason` `duplicate` on `dependency.cycle`; the warnings `link.related_unresolved` and `link.duplicate_unresolved` (`EntryDiagnosticDetails`), `link.duplicate_cycle`, `link.other_side_unwritten` (`OtherSideDiagnosticDetails`) and `dependency.unread_projects` (`UnreadDiagnosticDetails`), which a cross-project `issue dep add` gives too. A cross-project cycle's `details.path` and `details.unread` now come only when its path crosses a project.
v0.11.0-pre.8 reads a file with `related` or `duplicate_of` with `metadata.unknown_key` notes and leaves it unchanged.

**New after v0.11.0-pre.8, overlap and the worktree path** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md), [above](#executions)): `worktree_path` and `overlaps` (`ExecutionOverlap`: `kind` `overlap` or `shared_worktree`, `execution`, `issue`, `paths`, `count`) on `ExecutionSummary`, `overlaps` on `ExecutionView` and the context pack's `ContextHandoffSection`; the warnings `execution.overlap` and `execution.shared_worktree` (`OverlapDiagnosticDetails`) and `execution.diff_unavailable`; `EXECUTION_OVERLAP_PATHS_MAX`, `overlapText` and `isSingleLine`; `git_link.no_checkout`'s reason `diff_failed`; `execution list`'s OVERLAPS column and `execution show`'s `Worktree path` and `Overlap` lines. `runtime.sqlite` schema 6; an older build refuses the newer file as it does any newer schema.

**New after v0.11.0-pre.8, cycles** ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-07-cycles-as-built-ship-3376), [above](#cycles)): `cycle list`, `show`, `create`, `edit` and `move-unfinished` (`cycle.list`, `cycle.show`, `cycle.create`, `cycle.edit`, `cycle.move-unfinished`; `listCycles`, `showCycle`, `createCycle`, `editCycle` and `moveUnfinished` on `ShipfrApi` and over HTTP, the browser's too; MCP's `cycle_list`, `cycle_show`, `cycle_create` and `cycle_edit`, for 69 tools with the control and release tools), `CYCLES_FOLDER`, `CyclePhase`, `CYCLE_PHASES`, `CYCLE_FIELDS`, `CycleSummary`, `CycleDetail`, `CycleLink`, `CycleProgress`, `CycleList`, `CycleShow`, `CycleCreate`, `CycleEdit`, `CycleChange`, `CycleField`, `CycleMoveUnfinished`, `MovedIssue` and their inputs;
`cycle` on `CreateIssueInput`, `EditIssueInput` and `ListIssuesInput` (`--cycle`, `--no-cycle`, `issue list --cycle <ref>|current|next|none`), `cycle_uid` on `IssueDetail` and `IssueListItem` and in `changes` (absent when an issue is in no cycle), `cycle` on `IssueShow`, `cycle_filter` on `IssueList`;
the error codes `not_found.cycle` and `cycle.overlap` and the warnings `cycle.overlap`, `cycle.past`, `link.cycle_unresolved` and `cycles.unreadable`; `cycle move-unfinished` exits 1 when any issue failed. A cycle written by ShipFR or changed in `.shipfr/cycles/` outside it gives a `project.edited` event with `fields: ["cycles"]`.

**New after v0.11.0-pre.8, releases** ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-07-releases-as-built-ship-3377), [above](#releases)): `release list`, `show`, `create`, `edit`, `ship` and `rollback` (`release.list`, `release.show`, `release.create`, `release.edit`, `release.ship`, `release.rollback`; `listReleases`, `showRelease`, `createRelease`, `editRelease` on `ShipfrApi` and over HTTP, the browser's too; MCP's `release_list`, `release_show`, `release_create` and `release_edit`, for 65 tools), `RELEASES_FOLDER`, `ReleaseStatus`, `RELEASE_STATUSES`, `ReleaseSource`, `ReleaseSummary`, `ReleaseDetail`, `ReleaseLink`, `ShippedIn`, `ShippedIssue`, `ReleaseList`, `ReleaseShow`, `ReleaseCreate`, `ReleaseEdit`, `ReleaseShip`, `ShipIssue`, `ShipIssueEdit` and their inputs;
`release` on `CreateIssueInput`, `EditIssueInput` and `ListIssuesInput` (`--release`, `--no-release`, `issue list --release <ref>|none`), `release_uid` on `IssueDetail` and `IssueListItem` and in `changes` (absent when an issue is in no release), `release` and `shipped_in` on `IssueShow`, `release_filter` on `IssueList`;
the error codes `not_found.release`, `release.open_issues`, `release.wrong_status` and `release.version_taken`, and the warnings `link.release_unresolved`, `release.duplicate_version` and `releases.unreadable`. A release written by ShipFR or changed in `.shipfr/releases/` outside it gives a `project.edited` event with `fields: ["releases"]`.
v0.11.0-pre.8 reads an issue's `release_uid` as a reserved key, unchecked, and never writes a release file.

**New after v0.11.0-pre.8, epics** ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-07-epics-as-built-ship-3375), [above](#epics)): `epic list`, `show`, `create` and `edit` (`epic.list`, `epic.show`, `epic.create`, `epic.edit`; `listEpics`, `showEpic`, `createEpic`, `editEpic` on `ShipfrApi` and over HTTP, the browser's too; MCP's `epic_list`, `epic_show`, `epic_create` and `epic_edit`, for 57 tools), `EPICS_FOLDER`, `EpicStatus`, `EPIC_STATUSES`, `EpicSummary`, `EpicDetail`, `EpicLink`, `EpicList`, `EpicShow`, `EpicCreate`, `EpicEdit` and their inputs;
`epic` on `CreateIssueInput`, `EditIssueInput` and `ListIssuesInput` (`--epic`, `--no-epic`, `issue list --epic <ref>|none`), `epic_uid` on `IssueDetail` and `IssueListItem` and in `changes` (absent when an issue is in no epic), `epic` on `IssueShow` and on the context pack's issue section, `epic_filter` on `IssueList`;
the error code `not_found.epic` and the warnings `link.epic_unresolved` and `epics.unreadable`. An epic written by ShipFR or changed in `.shipfr/epics/` outside it gives a `project.edited` event with `fields: ["epics"]`.

**New after v0.11.0-pre.8, the inbox:** `inbox` ([above](#requests)) with the command `inbox`, `Inbox`, `InboxItem`, `InboxExecution`, `INBOX_RESOLVED_DAYS` and the helpers `requestIsFor`, `resolvedRecently`, `inboxTime` and `byInboxTime`; the browser may call `showRequest`, `listRequests`, `answerRequest` and `withdrawRequest` ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md#2026-12-07-the-inbox-as-built-ship-3333)).

**New after v0.11.0-pre.8, dispatch keys** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md), [above](#executions)): `dispatch_key` and `retry_of` on `ExecutionSummary` and on `StartExecutionInput`, `ClaimIssueInput` and `NextIssueInput` (`ExecutionDispatchInput`, `DISPATCH_KEY`, `DISPATCH_KEY_MAX`; MCP's `issue_claim` and `issue_next`, so the tool count is unchanged); `dispatched` on `ExecutionStart` and `ExecutionChange`, and `ExecutionStart`'s `claim` may be null; `attempts` on `ExecutionShow` (`ExecutionAttempt`); the warning `execution.dispatch_ignored`.
v0.11.0-pre.8 reads a file with these keys with `metadata.unknown_key` notes and leaves it unchanged.

**New after v0.11.0-pre.8, runner and workspace** ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md), [above](#executions)): `runner` and `workspace` on `ExecutionSummary`, `ExecutionView` (`issue show`'s live execution) and the context pack's `ContextHandoffSection` (`ExecutionRunner`, `ExecutionWorkspace`); the entry kind `workspace` in `execution show`;
`runner`, `workspace` and `folder` on `StartExecutionInput`, `ClaimIssueInput` and `NextIssueInput`, `checkout`, `workspace` and `folder` on `PostProgressInput` and `PostHandoffInput`, and `folder` on `SubmitIssueInput` (MCP's `issue_claim`, `issue_next`, `execution_progress`, `execution_handoff` and `issue_submit`, so the tool count is unchanged); the warning `execution.no_checkout`, the warning `execution.runner_ignored` and the note `execution.unknown_control`; `runnerText`, `workspaceText`, `parseControls` and `runnerFromEnvironment` (checked, naming the variable).
v0.11.0-pre.8 reads a file with a `runner` key and Workspace entries with `metadata.unknown_key` and `execution.unknown_entry` notes, and leaves it unchanged.

**New after v0.11.0-pre.8, learning a person's answer:** `--wait <seconds>` on `issue ask` and `request show`, and exit code 7 when it runs out ([above](#exit-7)); `requests` on `IssueShow` and `ExecutionShow` (so on `ExecutionResume`) and the warning `requests.unreadable`; an execution `waiting` on a pending request it asked, with the request's title as its `blocker`; the context pack's `## Requests` (`sections.requests`, `ContextRequest`, the source kind `request`, the omitted section `requests`, `CONTEXT_REQUEST_LIMIT`); the events `request.created`, `request.resolved` and `request.changed` with `request` on the change; `REQUEST_WAIT_SECONDS_MAX`, `REQUEST_CLI_WAIT_SECONDS_MAX` and `REQUEST_WAIT_POLL_MS`; and MCP's `issue_ask`, `request_show` (with `wait_seconds`), `request_list`, `request_answer` and `request_withdraw` (53 tools).

**New after v0.11.0-pre.8, the agent delegate** ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md#the-agent-delegate-call-7)): the issue key `delegate`, an agent profile name or null, beside the accountable `assignee`; `delegate` on `IssueSummary` (so on every `issue list` row, `issue show` and `issue create`), on `CreateIssueInput` and `EditIssueInput` (null clears), and `delegate` on `ListIssuesInput` with `delegate_filter` on `IssueList`;
`issue create --delegate`, `issue edit --delegate`, `--no-delegate` and `--clear delegate`, `issue list --delegate`, the `Delegate` line of `issue show` and `issue create`, and `issue list`'s ASSIGNEE and DELEGATE columns when a listed issue has a delegate;
`delegate` on the context pack's issue section (`ContextIssueSection`) and its `- Delegate:` line; a claim by another agent marked `not the delegate`; `agent` on `NextIssueInput`, sent by MCP's `issue_next` from a session with a profile, which skips issues delegated to another, and `details.delegated` on `ready.none`; `claimedPastDelegate` in contracts; `delegate` on a bundle's issue record (`BundleIssue`), no longer in its `fields`.

**New after v0.11.0-pre.8, reopening:** a move out of Done writes a `reopened` review with it ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-07-reopening-as-built-ship-3296), [above](#moving-an-issue)): `reopen` on `EditIssueInput` (`{ reason, via }`) and on `IssueEdit` (`IssueReopen`), `--reason` without `--override` on a move, `reopen_reason` on MCP's `issue_move`, and `reviews` on an `issue.edited` event (`ChangeReview`, also now the type of its `review`).

**New after v0.11.0-pre.8, requests to people:** `issue ask`, `request show`, `request list`, `request answer` and `request withdraw` ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md), [above](#requests)), with the commands `issue.ask`, `request.show`, `request.list`, `request.answer` and `request.withdraw`; `AskRequestInput`, `ShowRequestInput`, `ListRequestsInput`, `AnswerRequestInput`, `WithdrawRequestInput`, `RequestAsk`, `RequestShow`, `RequestList`, `RequestResolve`, `RequestView`, `ResolutionView` and their constants; the error codes `not_found.request`, `request.resolved`, `request.person_required`, `request.own_request` and `conflict.request_exists`; `request_changed` on `ResolutionView`; and the diagnostics `request.resolution_ignored` and `request.changed_since_answer`; and MCP's `issue_ask` warnings `request.waits_in_inbox` and `request.inline_answer_not_recorded`, when a client's elicitation form leaves the request pending. Checks that branch on the command or error code need these.

**New after v0.11.0-pre.8, completion gates:** a workflow state's `requires` takes `plan_approval`, `evidence` and `observed_evidence` ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-gates-as-built-ship-3294)): `WORKFLOW_GATES`, the `MoveReason` codes of the same names (`PlanApprovalProblem`, `EvidenceGateProblem`), and `done` on the context pack's completion section with its `Done:` line. v0.11.0-pre.8 refuses a workflow that names them (`validation.bad_value`), and every issue write in a project that uses one (`workflow.invalid`).

**New after v0.11.0-pre.8, recorded overrides:** an override writes an `override` review with its move ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-overrides-as-built-ship-3295)): `via` on `EditIssueInput.override` (`OverrideVia`), `refused` and `review` on `MoveOverride` (`SkippedReason`), `refused` on `ReviewView`, `PERSON_GATES`, `review` on an `issue.edited` event, `override` on an activity entry's `move` (`activity.sqlite` schema 5), and `review.person_required` for an override of a missing plan approval.

**New after v0.11.0-pre.8:** Git links ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md), [above](#git-links)): `issue link` and `issue links` (`issue.link`, `issue.links`; `addGitLink` and `listGitLinks` on `ShipfrApi`, `POST /v1/addGitLink` and `POST /v1/listGitLinks`; MCP's `issue_link` and `issue_links`),
`AddGitLinkInput`, `GitLinkAdd`, `GitLinkAuthor`, `GitLinkView`, `GitLinkList`, `IssueGitLinks`, `GitLinkKind`, `GitLinkSource`, `PullRequestState` and their constants; `git_links` on `IssueShow`; the warnings `git_links.unreadable` and `git_links.invalid`;
the event `git_link.added` with `git_link` on the change, and the activity kind `git_link.added` with `git_link` on the entry (`activity.sqlite` schema 2).
Then the checkout capture ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-the-checkout-capture-ship-3312)): `issue link --checkout [--base <ref>]` and `checkout` and `base` on `AddGitLinkInput` (`kind` optional with it; MCP's `issue_link` takes both), the error code `git_link.no_checkout`, the warnings `git_link.dirty` and `git_link.no_base`, and a told commit completed from local Git (`subject`, the full ID, its paths).
Then changes, removal and merged proof ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-changes-removal-and-merged-proof-ship-3313)): `issue link --state` and `--merge-commit`, `issue unlink` (`issue.unlink`), `link`, `state`, `merge_commit` and `removed` on `AddGitLinkInput`, `change` on `GitLinkAdd` (`GitLinkChange`), `local` and `proof` on a current `GitLinkView` (`GitLinkLocal`), `derived` on `IssueGitLinks` and `GitLinkList` (`DerivedGitLink`), the error code `not_found.git_link`, and `change` and `state` on the event's and the activity entry's `git_link`.
Then Git links in the context pack and beside evidence ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-git-links-in-the-context-pack-and-beside-evidence-ship-3315)): the pack's `## Git links` section, `sections.git_links` (`ContextGitLink`), the source kind `git_link` and the omitted section `git_links`; `commit_check` on `EvidenceView` and, when the commits differ, on `EvidenceSummary` and a pack criterion's `current` (`EvidenceCommitCheck`); and the archive role `git_link`.

**New after v0.11.0-pre.8, archiving a document** ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-07-archive-as-built-ship-3305)): `doc archive` (`doc.archive`) and `doc unarchive` (`doc.unarchive`), `doc list --archived`; `archived` on `UpdateDocInput` and `ListDocsInput` (MCP's `doc_update` and `doc_list`, so the tool count is unchanged), `archived_at` on `DocumentSummary` and `DocumentHit`, and `archived_left_out` on `DocList`.

**New after v0.11.0-pre.8, a document's lifecycle** ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-06-lifecycle-as-built-ship-3304)): `doc review` (`doc.review`), `--type`, `--owner` and `--clear type|owner|review` on `doc update`, a document path in `--superseded-by`; `type`, `owner`, `review` on `UpdateDocInput` (MCP's `doc_update`, so the tool count is unchanged);
`type`, `owner`, `reviewed_at`, `review_state` and `superseded_by` on `DocumentSummary`, `ReviewState`, `SUGGESTED_DOCUMENT_TYPES` and `SUGGESTED_DOCUMENT_STATUSES`; `status` on any document, not only a record. `--status` on `doc list` filters any document.

**New after v0.11.0-pre.7, the archive:** `export archive` (`export.archive`; `exportArchive` on `ArchiveExporter`, in the CLI's process only, [ADR 0025](../../../docs/adr/0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)), `ExportArchiveInput`, `ArchiveExport`, the manifest `ExportManifest` and its constants,
and the errors `export.exists`, `export.changed` (retryable) and `export.too_large`.

**New after v0.11.0-pre.7:** the activity log ([ADR 0024](../../../docs/adr/0024-activity-is-a-machine-local-log.md), [above](#activity)): `activity` (`activity`; `listActivity` on `ShipfrApi`, `POST /v1/listActivity`; MCP's `activity_list`), `ListActivityInput`, `ActivityList`, `ActivityEntry`, `ActivityKind`, `ACTIVITY_KINDS`, `ACTIVITY_RETENTION_DAYS`, `ACTIVITY_MAX_ENTRIES`, `ACTIVITY_LIST_DEFAULT` and `ACTIVITY_LIST_MAX`; the warning `activity.unavailable`;
`move` (`from`, `to`) on an `issue.edited` event that changed `status`, and `actor` on `document.changed`; `actor` on `CreateDocInput` and `UpdateDocInput` (`doc create` and `doc update --actor`); the CLI sends its actor with `issue create`, edits and `issue dep`.

**New after v0.11.0-pre.6:** the project's instructions file in the context pack ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-05-the-projects-instructions-file-in-the-pack-ship-3142)): `## Project instructions` and the header's `Project instructions` line,
`instructions` on `IssueContext` (`ContextInstructionsReport`, `ContextInstructionsState`), `sections.instructions` (`ContextInstructions`), the source kind `instructions`, the omitted section `instructions`, and `CONTEXT_INSTRUCTIONS_FILE`.

**New after v0.11.0-pre.5:** the service's settings ([ADR 0022](../../../docs/adr/0022-the-service-can-listen-on-the-local-network.md)): `service set` (`service.set`, `ServiceSet`, `ServiceSetInput`, `ServiceSettings`; `set` on `ServiceControl`),
`network` and `settings` on `ServiceStatus`, `network_urls` on `WebOpen`, the warnings `service.restart_needed` and `service.port_not_set`, `details.reason` `port_in_use` on `service.start_failed`, and `peer` on `service.refused`.

**New after v0.11.0-pre.4:** comments ([ADR 0021](../../../docs/adr/0021-comments-are-one-markdown-file-each.md)):
`issue comment` and `issue comments` (`issue.comment`, `issue.comments`; `addComment` and `listComments` on `ShipfrApi`, `POST /v1/addComment` and `POST /v1/listComments`;
MCP's `issue_comment` and `issue_comments` ([tools](../../mcp/docs/tools.md))), `AddCommentInput`, `CommentAdd`, `CommentAuthor`,
`CommentView`, `CommentList`, `CommentPage`, `IssueComments` and `COMMENT_BODY_MAX`; `comments` on `IssueShow`; search hits of kind `comment` (`CommentHit`), index schema 5;
the context pack's `## Comments` (`sections.comments`, `ContextComment`, the source kind `comment`, the omitted section `comments`); the warning `comments.unreadable`; and the event `comment.added` with `comment` on the change.
A comment file created, edited or removed outside ShipFR while the service runs is the event `comment.changed`, whose `comment.uid` may be null;
the browser may call `listComments` (ADR 0020). Ready work leaves out a parent while one of its sub-issues is open: `sub_issues` in `excluded` (`ReadyExclusion`, `READY_EXCLUSIONS`) and in `ready.none`'s `details.excluded`.
`issue rank --clear` (MCP `to: none`) writes `null` over a `rank` that isn't one, and a move between issues whose IDs are too long for a rank to fit is `invalid_input` with `details.reason` `no_room`.
An edit's `issue.criteria_progress` is the progress after the change.
Archiving, unarchiving and unregistering a project ([above](#archiving-and-unregistering-a-project)): `project archive`,
`project unarchive` and `project unregister` (`project.archive`, `project.unarchive`, `project.unregister`; `archiveProject`, `unarchiveProject` and `unregisterProject` on `ShipfrApi`, `POST /v1/archiveProject`, `/v1/unarchiveProject` and `/v1/unregisterProject`; no MCP tool), `ArchiveProjectInput`,
`ProjectArchiveResult` and `ProjectUnregisterResult`; `archived_at` on project records; the errors and warnings `project.archived` (exit 4) and `project.unavailable` (exit 6), which replaces `not_found.project` for a project that is registered but can't be read;
`details.unavailable` on `not_found.project`; `search --archived` (`archived` on `SearchInput`), and `unavailable` (`UnavailableProject`) and `archived_left_out` on `SearchResult`; the events `project.archived`, `project.unarchived` and `project.unregistered`.
Executions say where the work is: `phase`, `latest` (`ExecutionLatest`, `EXECUTION_SUMMARY_CHARS`) and `blocker` on `ExecutionSummary` ([above](#executions)), also on what a progress report or handoff answers; the browser may call `showExecution` (ADR 0020).
Search filters ([above](#search)): `search --kind`, `--type`, `--status`, `--label`, `--assignee` and `--claimed-by`, with the words optional when a filter is given (`kind`, `type`, `status`, `label`, `assignee`, `claimed_by` and `facets` on `SearchInput`, and the same arguments on MCP's `search`, whose `query` is now optional); `filters`, `kinds`, `kinds_left_out` and, when asked, `facets` on `SearchResult` (`SearchFilters`, `SearchFacets`, `SearchFacet`, `SearchKind`, `SEARCH_KINDS`); index schema 7.
Text output labels a missing project `unavailable`.
The Backlog.md import runs on ADR 0019's pipeline ([above](#importing-from-backlogmd)): its command is `import backlog-md`, with `backlog` kept as an alias, and the `--json` envelope's `command` is `import.backlog-md` for both names (it was `import.backlog`); printed commands say `backlog-md`.
`--verify` checks in two levels: `levels` on `BacklogImportCheck` and `level` on each `ImportDifference`, and a difference an edit since the import makes is now named in ShipFR's terms (`status` `todo`, `blocked_by`) instead of Backlog.md's.
`@shipfr/contracts` adds the import bundle's types (`ImportBundleHeader`, `BundleRecord` and its kinds, `BUNDLE_RECORD_KEYS`, `IMPORT_BUNDLE_VERSION`).

**New after v0.10.0-pre.2:** the manual order ([ADR 0018](../../../docs/adr/0018-manual-order.md)): `issue rank` (`issue.rank`; `rankIssue` on `ShipfrApi`, `POST /v1/rankIssue`; MCP's `issue_rank`, for thirty-seven tools), `RankIssueInput`, `IssueRank`, `RankedIssue`, `RankPlace` and `RANK_PLACES`,
`rank` on `IssueSummary` (so on `issue list` rows and in `issue show`) and on `ReadyIssue`, the optional issue key `rank`, the warning `rank.invalid`, and `fields: ["rank"]` on an `issue.edited` event.
`issue list` and `issue_list` now follow the manual order (an issue never ranked at its readable number, as before), and ready work orders by priority and then that order; a ready cursor from an earlier version is `invalid_input`.

**New after v0.9.0-pre.1:** writable documents and record IDs ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents)):
`doc create` and `doc update` (alias `doc edit`; `doc.create`, `doc.update`; `createDoc` and `updateDoc` on `ShipfrApi` and over HTTP; MCP's `doc_create` and `doc_update`, for thirty-one tools), `CreateDocInput`, `UpdateDocInput`, `DocWriteResult`, `RECORD_ID_PATTERN` and `DECISION_STATUSES`;
`doc show` by record ID; `--series` and `--status` on `doc list` (`series` and `status` on `ListDocsInput`); `id` and `status` on `DocumentSummary`; `editable` on a mount;
the error code `conflict.document_exists`, the refusal reasons `no_record` and `duplicate` on `not_found.document`, and the warnings `document.duplicate_id` and `document.bad_value`.
A `document.changed` event now also comes from `shipfr`.
Repository bindings ([ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)): `project bind` and `project unbind` (`project.bind`, `project.unbind`; `bindRepository` and `unbindRepository` on `ShipfrApi` and over HTTP; no MCP tool), `BindRepositoryInput`,
`UnbindRepositoryInput`, `BindingResult`, `ProjectRepository`, `repositories` on `ProjectDetail` (so in `project show` and `project_show`), `meta.binding` ([above](#through-a-repository-binding)), `route` and `binding` in `server_info`'s and `mcp doctor`'s project,
`## Repositories` in the context pack with `sections.repositories`, the source kind `descriptor` and the omitted section `repositories`, `details.bind` on `scope.no_project`, the error codes `conflict.binding_taken`, `binding.not_a_repository` and `not_found.binding`,
the warnings `repositories.invalid` and `project.binding_stale`, and `fields: ["repositories"]` on a `project.edited` event.
The descriptor's `repositories` is no longer a reserved key.
Milestones (ADR 0017): `milestone create`, `list`,
`show` and `edit` (`milestone.create`, `milestone.list`, `milestone.show`, `milestone.edit`; `createMilestone`, `listMilestones`, `showMilestone`, `editMilestone` on `ShipfrApi` and over HTTP; MCP's `milestone_create`, `milestone_list`, `milestone_show` and `milestone_edit`, for thirty-five tools),
`milestone` on `EditIssueInput` and `ListIssuesInput` (`issue edit --milestone`, `--no-milestone`, `issue list --milestone`), `milestone_uid` on `IssueDetail` and in `changes`, `milestone` on `IssueShow`, `milestone_filter` on `IssueList`,
the error code `not_found.milestone` and the warning `link.milestone_unresolved`.
`milestone_uid` is no longer a reserved key.
A milestone written by ShipFR or changed in `.shipfr/milestones/` outside it gives a `project.edited` event with `fields: ["milestones"]`.
Body sections ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#issue-body-sections)): `issue note` (`issue.note`; `section` on `EditIssueInput`, so over HTTP; MCP's `issue_section`, for thirty-six tools), `SectionEditInput`,
`SectionEdit` (`section` on `IssueEdit`), `SECTION_SHORT_NAMES`, and `details.reason` `criteria_section`, `heading_in_text`, `unclosed_fence` and `empty` on `invalid_input`.
List filters: `issue list --label`, `--assignee` and `--type` (`label`, `assignee` and `type` on `ListIssuesInput` and `issue_list`), with `label_filter`, `assignee_filter` and `type_filter` on `IssueList`; every filter combines with `--status`, `--blocked`, `--parent` and `--milestone`.
The ShipFR home ([ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)): `project create`, `home` and `home set` (`project.create`, `home.show`, `home.set`; `createProject`, `home` and `setHome` on `ShipfrApi` and over HTTP; no MCP tool), `CreateProjectInput`,
`CreateProjectResult`, `HomeInfo`, `SetHomeInput`, `SetHomeResult`, `location` on each `project list` row (`ProjectListItem`) with the list's `home`, `home` on `WorkspaceInfo`, `SHIPFR_PROJECTS_HOME`, the error codes `conflict.key_taken` and `conflict.folder_exists`,
and the warning `home.overridden` ([above](#the-shipfr-home)).
Sub-issues ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md)): dotted IDs (`ATL-42.1`), `issue create --parent` and `--type`, `issue edit --parent`, `--no-parent`,
`--type` and `--no-type` (`parent` and `type` on `CreateIssueInput` and `EditIssueInput`, so over HTTP and MCP), `issue list --parent` (`parent` on `ListIssuesInput`, `parent_filter` on `IssueList`), `type` and `parent_uid` on `IssueDetail` and in `changes`, `parent`,
`children` and `children_progress` on `IssueShow`, `details.reason` `cycle` on `invalid_input`, and the warnings `link.parent_unresolved` and `link.parent_cycle`.
`parent_uid` and `type` are no longer reserved keys.
The Backlog.md import (ADR 0017): `import backlog <folder>` with `--dry-run`, `--apply --source-revision` or `--verify` (`import.backlog`; `importBacklog` on `ShipfrApi` and over HTTP; no MCP tool), `ImportBacklogInput`, `BacklogImportReport`, `BacklogImportApplied`,
`BacklogImportCheck` ([above](#importing-from-backlogmd)), the error codes `import.source_invalid`, `import.unmapped_status`, `import.records_invalid`, `import.differences`, `conflict.project_not_empty`, `conflict.already_imported`, `conflict.source_changed` and `conflict.import_diverged`,
and a `project.edited` event with `fields: ["import"]`.

**New after v0.7.0-pre.1:** the context pack: `context` and `issue context` (`issue.context`; `issueContext` on `ShipfrApi` and over HTTP; MCP's `issue_context`, for twenty-nine tools), `IssueContextInput`, `IssueContext` and its section records, the bounds `CONTEXT_BUDGET_DEFAULT`,
`CONTEXT_BUDGET_MIN`, `CONTEXT_BUDGET_MAX`, `CONTEXT_ROW_LIMIT`, `CONTEXT_PREREQUISITE_HANDOFF_BYTES` and `CONTEXT_CUT_MIN_BYTES`, the error code `context.budget_too_small` and the warning `context.omitted`.
Submit for review:
`issue submit` (`issue.submit`; `submitIssue` on `ShipfrApi`, `POST /v1/submitIssue`; MCP's `issue_submit`, for twenty-eight tools), `SubmitIssueInput` and `IssueSubmit`, the move reason `review_state`, `details.submit` on `workflow.transition_refused`, and the warning `execution.no_revision`.
Progress and handoffs: `execution progress` and `execution handoff` (`execution.progress`, `execution.handoff`; `postProgress` and `postHandoff` on `ShipfrApi` and over HTTP; MCP's `execution_progress` and `execution_handoff`, for twenty-seven tools), `PostProgressInput`, `PostHandoffInput`,
`ExecutionPost`, the bounds `EXECUTION_FACT_MAX`, `EXECUTION_ITEM_MAX`, `EXECUTION_ITEMS_MAX` and `EXECUTION_ENTRY_MAX_BYTES`, and `execution.updated` for each entry they append.
Resuming after a restart: `execution resume` (`execution.resume`; `resumeExecution` on `ShipfrApi` and over HTTP; MCP's `execution_resume`), `ExecutionResume` and `ResumeExecutionInput`, the error code `execution.wrong_agent`, `details.reason` `orphaned` on `not_found.execution`,
`details.execution` on `conflict.claim_lost` with `superseded`, the change kind `execution.updated`, and `ExecutionSummary.session` naming the session that holds the execution now.
A clean MCP close keeps a claim with a live execution until its lease ends. executions: `execution start`, `execution list` and `execution show` (`execution.*`; `startExecution`, `listExecutions` and `showExecution` on `ShipfrApi` and over HTTP; MCP's `execution_list` and `execution_show`),
`--start` on `issue claim` and `issue next` (`start` on `ClaimIssueInput` and `NextIssueInput`, MCP's `issue_claim` and `issue_next`), `execution` on `IssueClaim`, `NextIssue` and `IssueShow`, the change kinds `execution.started` and `execution.ended`, the error codes `not_found.execution`,
`execution.ended` and `execution.full`, and the diagnostics `execution.unknown_entry`, `execution.entry_order` and `execution.end_mismatch`.
`issue release` now takes the project lock.
Agent profiles: `agent add`, `agent list`, `agent show` and `agent remove` (`agent.*`; `addAgent`, `listAgents`, `showAgent` and `removeAgent` on `ShipfrApi` and over HTTP; no MCP tool), `AgentProfile`, `AgentList`, `AgentChange`, `mcp start --agent`,
`agent` and `session` on `ClaimView` and in `conflict.claim_held` and `conflict.claim_lost` details, `meta.attribution` on MCP write results, `agent` and `session` on change events, and the error codes `not_found.agent`, `conflict.agent_exists` and `store.agents_invalid`.
Connecting an MCP client: `mcp setup` and `mcp doctor` (`mcp.setup`, `mcp.doctor`; `McpSetup`, `McpDoctor`, `McpCheck` and the rest on `McpControl`), MCP's `server_info` tool (`server.info`, `ServerInfo`), the error codes `setup.config_invalid`, `setup.config_unsupported`, `setup.entry_exists`,
`mcp.not_on_path`, `mcp.handshake_failed` and `mcp.no_tools`, and the warnings `setup.agent_shared`, `mcp.path_mismatch`, `mcp.client_not_configured`, `mcp.client_entry_differs`, `scope.no_project` and `scope.unresolved`.

**New after v0.6.0-pre.1:** claim holders in lists: `claim` on each `issue list` row (`IssueListItem`, so in `issue_list` and `listIssues` too), and text output's `claimed by` marker and `Claimed` section.
Next: `issue next` and its alias `next` (`issue.next`; `issue_next` over MCP; `nextIssue` on `ShipfrApi`, `POST /v1/nextIssue`), `NextIssueInput`, `NextIssue` and the error code `ready.none`.
Ready work: `issue ready` (`issue.ready`; `issue_ready` over MCP; `readyIssues` on `ShipfrApi`, `POST /v1/readyIssues`), `ReadyIssuesInput`, `ReadyList`, `ReadyIssue`, `ReadyExclusion`, `READY_EXCLUSIONS`, `READY_PAGE_DEFAULT` and `READY_PAGE_MAX`.
Paging: `--limit` and `--cursor` on `issue list` and `doc list` (`limit` and `cursor` on `ListIssuesInput` and `ListDocsInput`, so over HTTP too), `next_cursor` on `IssueList`, and `total` and `next_cursor` on `DocList`;
`IssuePage` and `DocPage` are gone (MCP returns `IssueList` and `DocList`), and `LIST_PAGE_DEFAULT` and `LIST_PAGE_MAX` are new.
MCP cursors for `issue_list` and `doc_list` from an earlier version are refused.
`workflow use` replaces a `workflow` written as a list or a mapping (an invalid workflow) with the one value, and when it still can't (a comment inside it, an anchor, a nested value) its `edit.refused` hint names the line to replace and `details.line`.
An outside edit of the workflow file the descriptor names gives a `project.edited` event with `fields: ["workflow"]`.

**New after v0.5.0-pre.1:** ticking from the browser: the `EditIssueInput` key `task_item` (`{ line, checked }`, one task-list box by its file line; sent over HTTP by the web page, not a CLI option or an MCP argument) and `actor` on an `issue.edited` event the service made.
Moves: `issue move` (`issue.move`; `issue_move` over MCP), `--check` and `--override --reason` on `issue move` and `issue edit`, the `EditIssueInput` keys `check` and `override`, `move` on `IssueEdit` (`IssueMove`, `MoveOverride`), `override` on an `issue.edited` event, `MoveReason`,
and the error code `workflow.transition_refused`; a status change in a workflow with transitions or gates (the software preset, or a file) is now refused when it breaks them, as is `issue create` into a gated state.
Criteria progress on every issue: `criteria_progress` on `IssueSummary` (both sections' checked and total, derived on each read; null when the body can't be read) and `body_line` on `IssueDetail` (the file line the body starts on), so lists and the web show progress without reading each issue.
Acceptance criteria and Definition of Done: `issue ac add|check|uncheck|remove` and `issue dod ...` (`issue.ac.*`, `issue.dod.*`; `issue_criteria` over MCP), `issue create --ac` (`acceptance_criteria` on `CreateIssueInput`), the `EditIssueInput` key `criteria`,
`criteria` on `IssueDetail` and `IssueEdit`, the error code `not_found.criterion`, and the diagnostics `criteria.missing_id` (a note, so ADR 0001's example now has two) and `criteria.duplicate_id` (a warning); checking or unchecking, by command or by a new body, is fenced by a claim.
Workflows: `workflow show`, `workflow validate` and `workflow use` (`workflow.show`, `workflow.validate`, `workflow.use`; `workflow_show` over MCP), `WorkflowView` and `WorkflowUse`, `states` on `IssueList` and `IssueShow`,
statuses as the workflow's slugs (`canceled` joins the simple preset; `IssueStatus` is a string and `ISSUE_STATUSES` and `STATUS_LABEL` are gone, replaced by `SIMPLE_WORKFLOW`, `SOFTWARE_WORKFLOW` and `stateLabel`), `workflow` in a `project.edited` event's `fields`,
and the error codes `workflow.invalid` and `workflow.unmapped_status`.
An unknown status message now lists `canceled` and has `details.states`.
Dependencies: `issue dep add` and `issue dep remove` (`issue.dep.add`, `issue.dep.remove`; `issue_dep_add` and `issue_dep_remove` over MCP), the `EditIssueInput` keys `add_blocked_by` and `remove_blocked_by`, `blocked_by` in `changes` and an `issue.edited` event's `fields`,
`dependencies` on `IssueEdit`, `blocks` on `IssueShow`, and the error codes `dependency.cycle` and `dependency.cross_project`; text output of `issue show` says `Waits on` where it said `Blocked by`, and adds `Blocks`.
Blocks: `issue block` and `issue unblock` (`issue.block`, `issue.unblock`; `issue_block` and `issue_unblock` over MCP), `issue list --blocked` (`blocked` on `ListIssuesInput`, `blocked_filter` on `IssueList`), `blocked_type`,
`blocked_owner` and `blocked_next_action` on `IssueSummary` (and `blocked_reason`, which moved there from `IssueDetail`), the `EditIssueInput` keys `blocked`, `blocked_type`, `blocked_reason`, `blocked_owner` and `blocked_next_action`, those keys in `changes` and an `issue.edited` event's `fields`,
and all five fenced by a claim.
A `blocked_type` outside the five types is `validation.bad_value`; the three new keys are no longer `metadata.unknown_key` notes.
Text output no longer shows a note on an issue that isn't blocked.

**New after v0.4.0-pre.1:** links: `issue edit --add-doc`, `--remove-doc` and `--clear documents` (`documents`, `add_documents`, `remove_documents` over MCP and HTTP), `documents` on `IssueDetail` and in `IssueShow`, `linked_issues` on `DocShow`,
`documents` in `changes` and in an `issue.edited` event's `fields`, the warning `link.document_unresolved`, and `documents` that is not a list of strings is `validation.wrong_type`.
Documentation: `doc mount`, `doc unmount`, `doc list` and `doc show` (`doc.mount`, `doc.unmount`, `doc.list`, `doc.show`, `DocMountResult`, `DocList`, `DocShow`), `documentation` on `ProjectDetail`, the error codes `not_found.document`, `not_found.mount` and `conflict.mount_exists`,
`invalid_input` from `doc mount` with `details.reason`, the warnings `documentation.invalid_mount`, `documentation.missing`, `documentation.outside_root`, `documentation.landing_unresolved` and `document.malformed_frontmatter`, and `fields: ["documentation"]` on a `project.edited` event.

**New after v0.3.0-pre.1:** Git worktrees ([above](#from-another-git-worktree)): `meta.worktree`, `git` on project records, `RelocateProjectResult.previous_home_branch`, the outcome `branch_accepted` and the previous state `other_worktree`,
the error codes `conflict.branch_switched` and `store.git_unavailable`, and the warnings `project.branch_switched`, `project.git_unavailable` and `project.home_branch_recorded`; a copy's hint no longer says "for now".
Claims: `issue claim`, `issue renew`, `issue release` and `issue revoke` (`issue.claim`, `issue.renew`, `issue.release`, `issue.revoke`, `IssueClaim`) with `--actor` and `--for`, `mcp start --actor`, `claim` in `issue show`, the error codes `conflict.claim_held` and `conflict.claim_lost`,
and the warning `claims.unavailable` (`issue show` couldn't read `runtime.sqlite`, so `claim` is null).
Fencing: `issue edit --actor`, a status change refused with `conflict.claim_held` or `conflict.claim_lost` on a claimed issue, the reasons `superseded` and `reset`, `details.submitted`, `generation`, `your_generation` and `epoch` on both, `epoch` in `claim`,
and `project reset-claims` (`project.reset-claims`, `ClaimsReset`).
`--idempotency-key` on `issue create` and `issue edit` (`idempotency_key` over MCP and HTTP), the error codes `conflict.idempotency_reused`, `conflict.idempotency_pending` and `store.runtime_invalid`, and the warning `idempotency.replayed`.
The write journal: interrupted writes are settled by the next write (and when the service starts), the error code `conflict.write_interrupted`, `issue edit` with only `--expected-revision` checks it and changes nothing, and `store.runtime_invalid` now stops every issue write.

**New after v0.2.0-pre.1:** `shipfr open` (`open`, `WebOpen`) and the warning `browser.open_failed`; `service.refused` carries `details.reason`.

**New after v0.1.0-pre.2:** `issue create` (`issue.create`, `IssueCreate`) and the error code `conflict.issue_exists`;
`service start`, `service status` and `service stop` (`service.*`, `ServiceStart`, `ServiceStatus`, `ServiceStop`), the error codes `service.unavailable`, `service.refused` and `service.start_failed`, the warning `service.version_mismatch`, and `service.unavailable` is retryable.
`shipfr mcp start` and its six tools, with the error code `service.version_mismatch` for MCP.
`issue list` rows (and `issue edit`'s `issue`) carry the file's `revision`.
Text output of `issue list` and `issue show` shows the priority's label (`High`), as `issue edit` already did; `--json` keeps the slug.

**Changed after v0.1.0-pre.1:** a command run in a moved or copied project's folder fails with `conflict.project_moved` (exit 4) instead of `scope.no_project` (exit 3), and a project folder nested inside another registered project's folder is no longer taken for the outer project.
The refusals that named the status (`refused.status_alias`, `_anchor`, `_tag`, `_not_scalar`, `_multiline`) are now `refused.value_alias`, `refused.value_anchor`, `refused.value_tag`, `refused.value_not_scalar` and `refused.value_multiline`, for every field `issue edit` changes,
with the field in the diagnostic's `key`.
`refused.value_comment` and `refused.value_shape` are new, for labels and the estimate.
`IssueEdit.changes[]` entries for `labels`, `estimate` and `body` carry a list, an object and text in `previous` and `value`.
New values that YAML 1.1 reads as booleans (`yes`, `no`, `on`, `off`, `y`, `n`, `true`, `false`, any case) are written double-quoted ([editing profile](../../markdown/docs/editing-profile.md)); text output says `1 point`, `1 hour` and `1 day`; a closed stdout no longer crashes a command.

Diagnostic codes (`validation.*`, `identity.*`, `link.*`, `malformed.*`, `file.unreadable`, `registry.*` and the rest) are listed in [core's validation reference](../../core/docs/validation.md) and the [editing profile](../../markdown/docs/editing-profile.md).
