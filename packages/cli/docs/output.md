# Output, errors and exit codes

What `shipfr` prints, for people and for scripts. Version 1 of the envelope (`ENVELOPE_VERSION` in `@shipfr/contracts`).

## Text and JSON

- **Text** (the default) goes to stdout; errors, hints and warnings go to stderr. Colour only on a TTY when `NO_COLOR` is unset. Paths under the home folder are shown as `~/...`.
- **`--json`** prints exactly one envelope on stdout, pretty-printed, and nothing on stderr. No colour, no banners. Paths are absolute.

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

- `command` is `project.add`, `project.list`, `project.show`, `issue.list`, `issue.show`, `issue.edit`, `workspace`, or `shipfr` for a usage error before a command is known.
- `data` is the record from `@shipfr/contracts`: `AddProjectResult`, `ProjectList`, `ProjectDetail`, `IssueList`, `IssueShow`, `IssueEdit` or `WorkspaceInfo`. Field names are snake_case.
- `issue_count` on a project counts its issue files, valid or not (the rows `issue list` shows without a filter); null when the project or its `.shipfr/issues/` can't be read. Text output shows it as the ISSUES column and the Issues line, `-` for null.
- `meta.warnings` holds diagnostics with severity `warning` that didn't stop the command, such as `registry.duplicate_key`, or `schema.unsupported` when `project add` registers a newer-schema project read-only.
- `hint` is null when there is no obvious next step. `details` is always an object; `validation.failed`, `schema.unsupported` (from a write) and `edit.refused` put the `file` and its `diagnostics` there, `conflict.stale_revision` the `file`, `expected_revision` and `current_revision`, `scope.ambiguous` and `identity.ambiguous_id` their `candidates`.

## Issue records

`issue list` (`IssueList`):

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "status_filter": ["in_progress", "review"],
  "issues": [
    {
      "uid": "019b...", "id": "ATL-31", "title": "Design the session flow", "status": "in_progress",
      "priority": "urgent", "blocked": false, "assignee": "dana", "labels": [],
      "file": ".shipfr/issues/ATL-31-design-the-session-flow.md", "state": "ok", "valid": true, "diagnostics": []
    }
  ],
  "total": 5
}
```

- `issues` are sorted by readable number. `status_filter` is null without `--status`; a file whose status can't be read is kept by every filter, so problems stay in view. `total` counts every issue file before the filter.
- Every file in `.shipfr/issues/` that v1 reads is listed, even one that can't be parsed: its values are null and `diagnostics` say why. `state` is `ok`, `read_only` (a newer schema) or `invalid`; `valid` is true only for `ok`.

`issue show` (`IssueShow`) has `project`, `issue` and `blockers`. `issue` adds to the summary fields `project_uid`, `created_at`, `blocked_reason`, `estimate` (`{ "value": 3, "unit": "points" }` or null), `due`, `blocked_by` (UIDs as stored), `body` (as written, null when the file can't be parsed) and `revision` (`sha256:...` of the exact bytes, null when they can't be read). `blockers` has one entry per `blocked_by` UID: `{ "uid", "resolved", "id", "title", "status" }`, with nulls and `resolved: false` when no issue has that UID.

An invalid or newer-schema issue is shown with exit 0 and `valid: false`: reads report problems, only writes refuse.

`issue edit` (`IssueEdit`):

```json
{
  "project": { "uid": "019b...", "key": "ATL", "name": "Atlas", "path": "/Users/dana/dev/atlas", "state": "ok" },
  "issue": { "uid": "019b...", "id": "ATL-42", "status": "in_progress", "...": "the IssueSummary after the edit" },
  "change": "replaced",
  "changes": [
    { "field": "status", "previous": "todo", "value": "in_progress" },
    { "field": "assignee", "previous": "dana", "value": null }
  ],
  "previous_status": "todo",
  "previous_revision": "sha256:3f1b...",
  "revision": "sha256:5e96..."
}
```

- `changes` lists only the fields whose value changed, in the order title, status, priority, assignee, due; `null` means no value (a cleared field, or one the issue didn't have). A field asked for that already had the value is not listed.
- `change` is `unchanged` when the issue already had every value asked for: `changes` is empty, nothing was written and `revision` equals `previous_revision`. Clearing a field that has no value is unchanged too.
- `previous_status` is the status before the edit, whether or not the status was edited. `issue` is the summary after the edit (it has no `due`; `changes` carries it).
- To edit only what you read, pass `--expected-revision` with `.data.issue.revision` from `issue show --json` (or the short form `issue show` prints, `sha256:` and 12 hex digits). A file that changed since fails with `conflict.stale_revision` (exit 4) and is left as it is; read it again and retry.
- Without `--expected-revision`, ShipFR edits the bytes it reads under the project lock, and still never overwrites a change made after that read.
- A version 1 reader can rely on these fields; new fields may be added without a new version.

## Error codes and exit codes

The exit code comes from the error's category, so scripts can branch without parsing.

| Exit | Category | Codes | Means |
| --- | --- | --- | --- |
| 0 | | | Success. Lists that contain broken projects or issues still succeed and show them; so does `issue show` of an invalid or newer-schema file |
| 1 | `internal` | `internal` | A bug in ShipFR |
| 2 | `invalid_argument` | `invalid_input` | A bad argument, option or value (such as an unknown `--status` or `--priority`, a `--due` that is not a real `YYYY-MM-DD` date, an empty title or assignee, one with a line break or leading or trailing spaces, clearing the title or status, or an issue ref that is neither an ID nor a UID), an unknown command, or no such folder |
| 2 | `invalid_argument` | `project.already_initialized` | `--init` where `.shipfr/project.md` already exists |
| 3 | `not_found` | `scope.no_project` | The current directory is in no registered project |
| 3 | `not_found` | `not_found.project` | `--project` matches no registered project, or an issue command's project is missing on disk |
| 3 | `not_found` | `not_found.issue` | `issue show` found no issue with that ID or UID |
| 3 | `not_found` | `project.not_initialized` | `project add` found no `.shipfr/project.md` at or above the folder |
| 4 | `ambiguous_project` | `scope.ambiguous` | Several registered projects match `--project` |
| 4 | `ambiguous_issue` | `identity.ambiguous_id` | Several issue files have the ID or UID `issue show` was given; `details.candidates` lists each UID, ID, title and file |
| 4 | `recovery_required` | `conflict.project_moved` | The project is already registered at another path (relocation is SHIP-19) |
| 4 | `recovery_required` | `conflict.path_registered` | The folder is registered to another project |
| 4 | `conflict` | `conflict.stale_revision` | `issue edit`: the file no longer has the expected revision, or changed while ShipFR was writing; nothing was written. `details.current_revision` is the revision now |
| 5 | `validation_failed` | `validation.failed` | The descriptor breaks file format v1 (`project add`, or any write to the project), or `issue edit` was asked to write an issue with errors; `details.diagnostics` lists every problem |
| 5 | `validation_failed` | `edit.refused` | `issue edit`: a field is written so that ShipFR can't change it by replacing one value (an alias, anchor, tag or a value over several lines); `details.diagnostics` has the `refused.*` diagnostic, with the field in `key` |
| 5 | `schema_unsupported` | `schema.unsupported` | `issue edit` on an issue, or in a project, with a newer schema. Reads and `project add` show such a project read-only with a `schema.unsupported` warning instead |
| 6 | `store_unavailable` | `store.registry_invalid` | `config.json` can't be read; it is never overwritten |
| 6 | `store_unavailable` | `store.locked` | Another ShipFR process holds the registry lock or the project's lock; retryable |
| 6 | `io_failure` | `io.failure` | A filesystem operation failed, such as listing `.shipfr/issues/` or writing an issue (a read-only folder, a full disk; the old file is left complete), or `issue edit` refused a symbolic link, a hard-linked or a read-only file |

**Changed after v0.1.0-pre.1:** the refusals that named the status (`refused.status_alias`, `_anchor`, `_tag`, `_not_scalar`, `_multiline`) are now `refused.value_alias`, `refused.value_anchor`, `refused.value_tag`, `refused.value_not_scalar` and `refused.value_multiline`, for every field `issue edit` changes, with the field in the diagnostic's `key`.

Diagnostic codes (`validation.*`, `identity.*`, `link.*`, `malformed.*`, `file.unreadable`, `registry.*` and the rest) are listed in [core's validation reference](../../core/docs/validation.md) and the [editing profile](../../markdown/docs/editing-profile.md).
