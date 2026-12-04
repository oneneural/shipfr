# The Backlog.md import

`shipfr import backlog <folder>` brings a Backlog.md folder into a project by [ADR 0017's mapping](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#the-backlogmd-import), in three modes: `--dry-run` (SHIP-282.9) plans and reports, writing nothing; `--apply` (SHIP-282.10) writes the plan into an empty project, once, all or nothing; `--verify` (SHIP-282.10) maps every imported record back and compares it with the source.

## Where the code is

- `backlog-source.ts`: the source's records by folder (`tasks/`, `archive/tasks/`, `drafts/`, `archive/drafts/`, `milestones/`, `archive/milestones/`, `docs/` with its subfolders, `decisions/`) and the config. A file that doesn't parse, has no `id` or has one of the wrong form is a problem of that record, not of the run.
- `backlog-plan.ts`: `planBacklogImport(source, target)`, a pure function from the source's records and what the project holds now to a `BacklogPlan`. It is a value: `writes` holds each file's path, bytes and the modification time to set; `descriptor` the `workflow` value and `extensions.backlog.config` to write; `report` what the dry run prints. SHIP-282.10 applies `writes` and `descriptor` as they are.
- `import-backlog.ts`: `readBacklogSource` reads the source through the `BacklogReader` port ([where the config is](#where-the-config-is)); `planImport` reads the project through the content reader too, then plans; `importBacklogDryRun` answers `ShipfrApi.importBacklog` for `dry_run`, and `refusedPlan` says why a plan can't be imported, for the dry run and the import alike.
- `apply-backlog.ts`: `applyBacklogImport`, the import ([below](#the-import)).
- `verify-backlog.ts`: `verifyBacklogImport`, the check ([below](#the-check)).
- `name-uid.ts`: `nameUid(namespace, name)`, a UUIDv5 (RFC 9562) with SHA-1 written in TypeScript, since core imports no `node:*`.

The store's `createBacklogReader` is the port's adapter: it reads the config and the folders' `.md` files read-only, never through a symbolic link (a link is reported as skipped and its record refused), and names the source's revision ([data folder](../../store/docs/data-folder.md#reading-a-backlogmd-folder)).

## Where the config is

Backlog.md reads `backlog.config.yml` at the project's root when there is one, and `backlog/config.yml` otherwise; Backlog.md 1.57 writes the first (SHIP-290). The import does the same:

- **The folder given holds `tasks/` and the rest** (`backlog`). Its config is `backlog.config.yml` in its parent when there is one, even beside a `config.yml` inside, and `config.yml` inside otherwise. The file is part of the source's files and its revision as `../backlog.config.yml` or `config.yml`, so a folder with `config.yml` keeps the revision it had. A `backlog.config.yml` whose `backlog_directory` names another folder refuses the run (`import.source_invalid`, `details.reason` `other_backlog_directory`).
- **The folder given is the project's root,** holding `backlog.config.yml` and no `config.yml`: the import reads the folder `backlog_directory` names (`backlog/` or `.backlog/` when it names none), so the plan, the import and the check are the same from either folder. A root whose backlog folder isn't there is `import.source_invalid` (`no_backlog_directory`).

The report's `source.config` says which file the settings came from.

## What the plan does

- **UIDs** are UUIDv5 of `task:<id>` or `milestone:<id>` in the project's UID as the namespace, so planning twice gives the same UIDs and the same bytes.
- **Files** are written with `formatNewFile` in the key order of ADR 0017's examples; every key the mapping doesn't name goes verbatim into `extensions.backlog`, every string quoted. A test compares the plan for the ADR's examples with `packages/markdown/test/fixtures/format-v1-records/` byte for byte.
- **Bodies:** marker lines are removed, `#n` criteria become `AC-n` and `DOD-n`, and headings inside a marked section move down one level, fenced code left alone. A section that holds a level-1 heading moves every heading in it down two levels (`#` to `###`, `##` to `####`), so `##` still ends nothing inside it and the levels keep their order; the issue lists such sections by marker name in `extensions.backlog.headings_down_two` (`[PLAN]`), and the check moves them back up two (SHIP-290). A heading that would go past level 6 (level 6 anywhere, level 5 in a section moving down two) refuses the record with `import.heading_unmovable` at its source line.
- **Priorities:** ShipFR's own four stay as they are, and MoSCoW's map ignoring case: Must to `high`, Should to `medium`, Could to `low`, Later to no `priority` (decision-47 2-A). Whenever `priority` doesn't say the value exactly, the value as written is kept in `extensions.backlog.priority` (the `priority` lossy item). Another value is written as it is, and ShipFR's rules refuse the record.
- **Config:** `project_name`, `task_prefix`, `default_status`, `statuses`, `labels` and `definition_of_done` go into the descriptor's `extensions.backlog.config`; the other settings are listed as not kept. When the import writes the workflow file, the project-wide Definition of Done is also its `definition_of_done`, which ShipFR copies into new issues as Backlog.md does (ADR 0012), when each item is one line; with the project's own workflow only the extension has it. The report's `fields` say where each setting went.
- **Statuses:** with Backlog.md's own statuses the plan writes `.shipfr/workflows/<key>.md` (`config.yml`'s statuses in order, then Canceled) and sets it as the project's workflow. With a status of another name it writes no workflow file and maps each status by label onto the project's own workflow; one no state is labelled is `import.unmapped_status`. Archived tasks are Canceled and drafts the first backlog state, flagged in `extensions.backlog`.
- **Checks:** each planned file is read back and checked by ShipFR's own rules (`validateIssue` with the workflow's states, `validateWorkflow`, `viewMilestone` and `checkMilestoneSet` as `milestone list` reads milestones ([milestones](milestones.md)), the document record keys). A failing record is listed with its diagnostics.
- **Links** (parent, milestone, dependencies) resolve to the plan's UIDs; one that names no record is kept in `extensions.backlog` and listed as unresolved. `references` and `documentation` entries that are paths say whether they name a document of the project.
- **Collisions:** an issue or milestone ID (the project's milestones read with `loadMilestones`), a path or a workflow file the project already has. The import needs an empty project (`empty_target`); the dry run reports collisions and still succeeds.

## The report

`BacklogImportReport` (`@shipfr/contracts`): `project`, `source` (folder, revision, file count, `config`, `project_name`, `task_prefix`), `counts` per kind and Backlog.md status, `statuses` (each source status and its state), `workflow` (the file it writes, or null), `files` (path, kind, ID, UID, source, status, modification time and lossy items), `fields` (each source field, where it goes, how many records have it, and whether it is kept `exact`, `changed` or in the `extension`), `lossy` (what is not kept byte for byte, with ADR 0017's wording), `collisions`, `unresolved`, `references`, `invalid` (each refused or invalid record with its diagnostics), `finished_milestones` (milestones whose issues are all finished: they import open), `empty_target` and `valid`.

A plan with an unmapped status fails with `import.unmapped_status`, and one with an invalid record with `import.records_invalid`, both `validation_failed` (exit 5) with the whole report in `details.report`. A folder that is missing, has no config, whose config doesn't parse, or that is not the folder a `backlog.config.yml` beside it names is `import.source_invalid` ([where the config is](#where-the-config-is)).

## The import

`--apply` needs `--source-revision`, the revision the dry run printed (its last line is the whole command). Under the project lock, after the write gate, as one journaled write (`import.backlog`), it:

1. reads the project again and plans again from the source and the project as they are now, refusing what the dry run refuses;
2. refuses, writing nothing: an origin with `completed_at` (`conflict.already_imported`); a source whose revision is not the one given (`conflict.source_changed`); a resumed run whose source changed or whose written file differs from the plan (`conflict.import_diverged`, `details.paths`); and, for a first run, a project that is not empty: an issue or milestone, a planned path that exists, or a descriptor with `extensions.backlog` (`conflict.project_not_empty`);
3. writes the descriptor: `workflow` when the plan has a workflow file, then `extensions.backlog` with `import` (`source_revision`, `started_at` and the counts) and `config`, every other byte kept (`addExtensionNamespace` in the markdown package);
4. creates each planned file with the plan's bytes, through the port for its kind (`PreparedFile`), each journaled with its operation (`issue.create`, `milestone.create`, `doc.create`, `workflow.create`), and never over a file;
5. sets each file's modification time from the plan, adds `completed_at` after `started_at` (`insertNestedKey`), and publishes one change for the whole import: `project.edited` with `fields: ["import"]`.

**All or nothing.** When a step fails in the run, the run is undone before it answers: each file it wrote is removed while it still has the plan's bytes, the folders it made are removed when empty, and the descriptor gets its own bytes back while it still has the run's. The failure says `The import was undone: the project is as it was.` (`details.undone` true), or names what it had to leave (`details.left`). A process killed mid-way leaves the origin without `completed_at`; the next `--apply` with the same revision resumes it, writing only the missing files. On a resume the descriptor already names the workflow, so the plan maps statuses through it and lists no workflow file.

**One batch.** The service's reconciler takes the import's change as its own write of the whole project: what is there now is the new baseline, so the file events the writes raise publish nothing more (`reconcile.ts`).

## The check

`--verify` reads the source and the project and writes nothing. Issues and milestones are found by their name-based UIDs, documents and decisions by record ID. Each is mapped back to Backlog.md form: frontmatter from ShipFR's keys and `extensions.backlog` (status labels through the workflow, links back to source IDs; a list absent equals an empty one, one string a list of one), and the body with Backlog.md's marker lines put back where the source had them, `AC-n` and `DOD-n` back to `#n` and headings moved back up (two levels in the sections `headings_down_two` names), inside marked sections and outside fenced code. A priority kept in `extensions.backlog.priority` maps back while `priority` is still what the import made of it; a priority changed since shows as a difference. Every value and every body byte is compared with the source record; a body reports its first differing line.

It also compares the folder a record came from, the document's subfolder, the config's kept settings with `extensions.backlog.config`, and the origin (none, unfinished, or another source revision), and lists records the project holds that the source has not. `BacklogImportCheck` gives the counts compared and differing per kind and every difference (`kind`, `record`, `source`, `path`, `field`, `expected`, `actual`, `line`). Any difference fails with `import.differences` (`validation_failed`, exit 5), the check in `details.report`. Edits made after the import show as differences.

To make the check exact, the plan keeps a source value in `extensions.backlog` whenever the mapping back would not give it: `parent_task_id`, `milestone` or `dependencies` written another way than the resolved link, and the status of archived tasks, drafts and any task whose state is labelled otherwise.
