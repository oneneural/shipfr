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

- `command` is `project.add`, `project.list`, `project.show`, `workspace`, or `shipfr` for a usage error before a command is known.
- `data` is the record from `@shipfr/contracts`: `AddProjectResult`, `ProjectList`, `ProjectDetail` or `WorkspaceInfo`. Field names are snake_case.
- `meta.warnings` holds diagnostics with severity `warning` that didn't stop the command, such as `registry.duplicate_key`, or `schema.unsupported` when `project add` registers a newer-schema project read-only.
- `hint` is null when there is no obvious next step. `details` is always an object; `validation.failed` puts the file's `diagnostics` there, `scope.ambiguous` its `candidates`.
- A version 1 reader can rely on these fields; new fields may be added without a new version.

## Error codes and exit codes

The exit code comes from the error's category, so scripts can branch without parsing.

| Exit | Category | Codes | Means |
| --- | --- | --- | --- |
| 0 | | | Success. Lists that contain broken projects still succeed and show them |
| 1 | `internal` | `internal` | A bug in ShipFR |
| 2 | `invalid_argument` | `invalid_input` | A bad argument, option or value, an unknown command, or no such folder |
| 2 | `invalid_argument` | `project.already_initialized` | `--init` where `.shipfr/project.md` already exists |
| 3 | `not_found` | `scope.no_project` | The current directory is in no registered project |
| 3 | `not_found` | `not_found.project` | `--project` matches no registered project |
| 3 | `not_found` | `project.not_initialized` | `project add` found no `.shipfr/project.md` at or above the folder |
| 4 | `ambiguous_project` | `scope.ambiguous` | Several registered projects match `--project` |
| 4 | `recovery_required` | `conflict.project_moved` | The project is already registered at another path (relocation is SHIP-19) |
| 4 | `recovery_required` | `conflict.path_registered` | The folder is registered to another project |
| 5 | `validation_failed` | `validation.failed` | The descriptor breaks file format v1; `details.diagnostics` lists every problem |
| 5 | `schema_unsupported` | `schema.unsupported` | A write to a file with a newer schema (from the edit commands on). Reads and `project add` show such a project read-only with a `schema.unsupported` warning instead |
| 6 | `store_unavailable` | `store.registry_invalid` | `config.json` can't be read; it is never overwritten |
| 6 | `store_unavailable` | `store.locked` | Another ShipFR process holds the registry lock; retryable |
| 6 | `io_failure` | `io.failure` | A filesystem operation failed |

Diagnostic codes (`validation.*`, `malformed.*`, `registry.*` and the rest) are listed in [core's validation reference](../../core/docs/validation.md) and the [editing profile](../../markdown/docs/editing-profile.md).
