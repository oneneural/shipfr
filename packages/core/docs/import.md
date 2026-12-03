# The Backlog.md import

`shipfr import backlog <folder> --dry-run` (SHIP-282.9) plans bringing a Backlog.md folder into a project by [ADR 0017's mapping](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#the-backlogmd-import), reports the plan and writes nothing. The import that applies the plan comes with SHIP-282.10.

## Where the code is

- `backlog-source.ts`: the source's records by folder (`tasks/`, `archive/tasks/`, `drafts/`, `archive/drafts/`, `milestones/`, `archive/milestones/`, `docs/` with its subfolders, `decisions/`) and `config.yml`. A file that doesn't parse, has no `id` or has one of the wrong form is a problem of that record, not of the run.
- `backlog-plan.ts`: `planBacklogImport(source, target)`, a pure function from the source's records and what the project holds now to a `BacklogPlan`. It is a value: `writes` holds each file's path, bytes and the modification time to set; `descriptor` the `workflow` value and `extensions.backlog.config` to write; `report` what the dry run prints. SHIP-282.10 applies `writes` and `descriptor` as they are.
- `import-backlog.ts`: `planImport` reads the source through the `BacklogReader` port and the project through the content reader, then plans; `importBacklogDryRun` answers `ShipfrApi.importBacklog`.
- `name-uid.ts`: `nameUid(namespace, name)`, a UUIDv5 (RFC 9562) with SHA-1 written in TypeScript, since core imports no `node:*`.

The store's `createBacklogReader` is the port's adapter: it reads `config.yml` and the folders' `.md` files read-only, never through a symbolic link (a link is reported as skipped and its record refused), and names the source's revision ([data folder](../../store/docs/data-folder.md#reading-a-backlogmd-folder)).

## What the plan does

- **UIDs** are UUIDv5 of `task:<id>` or `milestone:<id>` in the project's UID as the namespace, so planning twice gives the same UIDs and the same bytes.
- **Files** are written with `formatNewFile` in the key order of ADR 0017's examples; every key the mapping doesn't name goes verbatim into `extensions.backlog`, every string quoted. A test compares the plan for the ADR's examples with `packages/markdown/test/fixtures/format-v1-records/` byte for byte.
- **Bodies:** marker lines are removed, `#n` criteria become `AC-n` and `DOD-n`, and headings inside a marked section move down one level, fenced code left alone. A level-1 heading (it would become a second title) or a level-6 one (it can't move down) inside a section refuses the record with `import.heading_unmovable` at its source line.
- **Statuses:** with Backlog.md's own statuses the plan writes `.shipfr/workflows/<key>.md` (`config.yml`'s statuses in order, then Canceled) and sets it as the project's workflow. With a status of another name it writes no workflow file and maps each status by label onto the project's own workflow; one no state is labelled is `import.unmapped_status`. Archived tasks are Canceled and drafts the first backlog state, flagged in `extensions.backlog`.
- **Checks:** each planned file is read back and checked by ShipFR's own rules (`validateIssue` with the workflow's states, `validateWorkflow`, `viewMilestone` and `checkMilestoneSet` as `milestone list` reads milestones ([milestones](milestones.md)), the document record keys). A failing record is listed with its diagnostics.
- **Links** (parent, milestone, dependencies) resolve to the plan's UIDs; one that names no record is kept in `extensions.backlog` and listed as unresolved. `references` and `documentation` entries that are paths say whether they name a document of the project.
- **Collisions:** an issue or milestone ID (the project's milestones read with `loadMilestones`), a path or a workflow file the project already has. The import needs an empty project (`empty_target`); the dry run reports collisions and still succeeds.

## The report

`BacklogImportReport` (`@shipfr/contracts`): `project`, `source` (folder, revision, file count, `project_name`, `task_prefix`), `counts` per kind and Backlog.md status, `statuses` (each source status and its state), `workflow` (the file it writes, or null), `files` (path, kind, ID, UID, source, status, modification time and lossy items), `fields` (each source field, where it goes, how many records have it, and whether it is kept `exact`, `changed` or in the `extension`), `lossy` (what is not kept byte for byte, with ADR 0017's wording), `collisions`, `unresolved`, `references`, `invalid` (each refused or invalid record with its diagnostics), `finished_milestones` (milestones whose issues are all finished: they import open), `empty_target` and `valid`.

A plan with an unmapped status fails with `import.unmapped_status`, and one with an invalid record with `import.records_invalid`, both `validation_failed` (exit 5) with the whole report in `details.report`. A folder that is missing, holds no `config.yml`, or whose `config.yml` doesn't parse is `import.source_invalid`.
