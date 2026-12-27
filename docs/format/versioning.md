# Versioning

Every file says which format it is in, with its own `schema_version`.
This spec is format 1, and today every file is at version 1.

## schema_version

Every file under `.shipfr/` must have `schema_version`. ShipFR writes it as the first key.

| The file has | Diagnostic | The file is |
| --- | --- | --- |
| `1` (any number equal to 1, `1.0` included) | none | Read and written as format 1 |
| No `schema_version`, or null | `validation.missing_key`, an error | Invalid |
| A value that is not an integer, such as `"1"` or `1.5` | `validation.wrong_type`, an error | Invalid |
| An integer below 1 | `validation.bad_value`, an error | Invalid |
| An integer above 1 | `schema.unsupported`, a warning | Read-only |

Import config files are the exception: a config is read only to run an import, which writes, so any `schema_version` but 1 is the error `import.config_invalid` there.

## A newer file

A file whose `schema_version` is above the version a reader knows is from a newer format.

- **A writer or editor must not write it,** nor change it in any way. ShipFR refuses every write to it with `schema.unsupported`.
- **A reader may show it** as far as it can read it: format 1's key rules still run on the keys it shares with format 1, and their errors are given.
- **A reader must not give `metadata.unknown_key`** for its keys: a newer format is expected to add keys.
- **A descriptor at a newer version makes the whole project read-only:** no file of the project is written.

An issue from a later format. Its unknown key gets no note, and it is read-only:

<!-- fixture: cases/versions/newer-issue/project/.shipfr/issues/ATL-1-plan-a-weekend-trip.md -->
````markdown
---
schema_version: 2
uid: "019b3fa1-2ce8-7000-8000-000000000011"
id: "ATL-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Plan a weekend trip"
status: todo
created_at: "2026-11-29T10:01:00Z"
checklist_style: compact
---
````

## When the version changes

A change to the format keeps `schema_version: 1` only when a format 1 reader that ignores the change can't misread or damage a file:

- **a reserved key gets a meaning;**
- **a new optional key** that a format 1 reader keeps, byte for byte, as an unknown key;
- **a new folder** under `.shipfr/`, which a format 1 reader ignores as a reserved name;
- **a new body section,** which a format 1 reader keeps as text.

Such a change is a dated entry in the spec's changes page, naming the first ShipFR release that reads it, and it changes the spec, the JSON Schemas and the corpus in one pull request.

Any other change raises `schema_version` to 2. Format 2 is specified beside format 1, which stays, and its schemas' IDs are `urn:shipfr:format:2:<kind>`.
Renaming a diagnostic code, or changing its severity, is a format change too: a dated entry at least, and a new version when a format 1 reader could then judge a file wrongly.

## Upgrading a project

A project moves to a later version only by an explicit upgrade, never by a read ([ADR 0032](../adr/0032-backup-restore-and-format-upgrades.md)). ShipFR's is `shipfr project upgrade`:

- **A dry run first,** listing each file a step changes, with a plan revision. The upgrade applies only that plan.
- **A snapshot,** a backup of the project, before the first write.
- **One journaled write per file,** within the [editing rules](files.md#editing-a-file): unknown keys, `extensions`, comments and bodies are kept byte for byte. Record files go first and the descriptor last.
- **Invalid and newer files are left as they are,** and listed.
- **Sealed files are never upgraded:** reviews, request resolutions, controls and acknowledgements stay at the version their seal covers, and a reader keeps reading them.
- **Restartable:** each file's own `schema_version` is the progress.

No upgrade step exists yet: every file is at version 1.
