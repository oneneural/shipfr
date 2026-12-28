# The Backlog.md import

`shipfr import backlog-md <folder>` (alias `backlog`) brings a Backlog.md folder into a project by [ADR 0017's mapping](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#the-backlogmd-import), in three modes:
`--dry-run` plans and reports, writing nothing; `--apply` writes the plan into a project, once, all or nothing, adding records only; `--verify` checks that nothing was lost.

## The pipeline

It runs on [ADR 0019](../../../docs/adr/0019-importing-from-any-source.md)'s pipeline: read, map, plan, apply, verify. Only reading is Backlog.md's; the rest takes bundle records (`BundleRecord`, `ImportBundleHeader` in `@shipfr/contracts`) and is what every later source reuses.

1. **Read** (`backlog-source.ts`, `backlog-md-reader.ts`): the folder's files become `SourceRecord`s, then `readBacklogBundle` turns them into a header and bundle records in Backlog.md's own words:
   tasks as `issue` records (the status as written, `@` stripped from the assignee, links matched as Backlog.md matches them, the body with its markers removed, `#n` as `AC-n` and headings moved down), milestones as `milestone`,
   documents and decisions as `document` (with `path`, `series_id` and `updated_at`).
   Every other key, and each source value the extension keeps, goes in `fields`.
   Beside each record the reader gives facts that are not the record: its kind for the report (`task`, `draft`, ...), the source file, the order of `extensions.backlog`'s keys, the field table's rows and the lossy items, and its own diagnostics.
   Its mapping (`ImportMapping`) is ADR 0017's:
   `task:<id>` and `milestone:<id>` UID names, the key's number under the project key, the priorities with MoSCoW's, `dependencies` to `blocked_by`, `documentation` and `references` to `documents`, drafts in the first backlog state, and the workflow file it writes.
2. **Map and plan** (`import-plan.ts`): `planBundleImport(bundle, target)`, a pure function from the bundle and what the project holds now to an `ImportPlan`:
   `writes` (each file's path, bytes and modification time), `descriptor` (the `workflow` value and the kept settings), `namespace`, `records` (each planned record, for the check) and `report`.
   It reads nothing about Backlog.md: a source's words reach it only through the mapping and the facts.
   Without a placement (the `backlog-md` reader), a record holding something it can't place (`criteria`, `estimate`, `due`, `url`, comments, attachments, a relation type the mapping doesn't name) is refused with a diagnostic, never dropped.
   The `bundle` reader's mapping carries a `Placement` built from its config file, and the planner places those ([importing a bundle](#importing-a-bundle)); everything else is the same code.
3. **Apply** (`import-apply.ts`): `applyBacklogImport` writes a plan ([below](#the-import)); the origin goes in `extensions.<namespace>.import`, `backlog` here.
4. **Verify** (`import-verify.ts`, and `checkBacklogBundle` in the reader): two levels ([below](#the-check)).

`import-backlog.ts` wires them: `readBacklogSource` reads the source through the `BacklogReader` port ([where the config is](#where-the-config-is)); `planImport` runs the reader, reads the project (`readTarget`) and plans;
`importBacklogDryRun` (in `import-apply.ts`) answers `ShipfrApi.importBacklog` for `dry_run`. `refusedPlan` says why a plan can't be imported, and `alreadyImported` refuses a finished import (`conflict.already_imported`), for the dry run and the import alike, so a dry run never prints an import that would be refused.
`name-uid.ts`: `nameUid(namespace, name)`, a UUIDv5 (RFC 9562) with SHA-1 written in TypeScript, since core imports no `node:*`.

The store's `createBacklogReader` is the port's adapter:
it reads the config and the folders' `.md` files read-only, never through a symbolic link to a file (it is reported as skipped and its record refused), follows a folder of records that is a link only inside the Backlog.md folder, names whatever else the folder holds, and gives the source's revision ([data folder](../../store/docs/data-folder.md#reading-a-backlogmd-folder)).

## Where the config is

Backlog.md reads `backlog.config.yml` at the project's root when there is one, and `backlog/config.yml` otherwise; Backlog.md 1.57 writes the first. The import does the same:

- **The folder given holds `tasks/` and the rest** (`backlog`).
  Its config is `backlog.config.yml` in its parent when there is one, even beside a `config.yml` inside, and `config.yml` inside otherwise.
  The file is part of the source's files and its revision as `../backlog.config.yml` or `config.yml`, so a folder with `config.yml` keeps the revision it had.
  A `backlog.config.yml` whose `backlog_directory` names another folder refuses the run (`import.source_invalid`, `details.reason` `other_backlog_directory`).
- **The folder given is the project's root,** holding `backlog.config.yml` and no `config.yml`: the import reads the folder `backlog_directory` names (`backlog/` or `.backlog/` when it names none), so the plan, the import and the check are the same from either folder.
  A root whose backlog folder isn't there, or isn't inside it, is `import.source_invalid` (`no_backlog_directory`). One that is a link out of the root is too, naming the link (`unreadable`).

The report's `source.config` says which file the settings came from.

## What the plan does

- **UIDs** are UUIDv5 of `task:<id>` or `milestone:<id>` in the project's UID as the namespace, so planning twice gives the same UIDs and the same bytes.
- **Files** are written with `formatNewFile` in the key order of ADR 0017's examples; every key the mapping doesn't name goes verbatim into `extensions.backlog`, every string quoted.
  A test compares the plan for the ADR's examples with `packages/markdown/test/fixtures/format-v1-records/` byte for byte.
- **Bodies:** marker lines are removed, `#n` criteria become `AC-n` and `DOD-n`, and headings inside a marked section move down one level, fenced code left alone.
  A section that holds a level-1 heading moves every heading in it down two levels (`#` to `###`, `##` to `####`), so `##` still ends nothing inside it and the levels keep their order;
  the issue lists such sections by marker name in `extensions.backlog.headings_down_two` (`[PLAN]`), and the check moves them back up two.
  A heading that would go past level 6 (level 6 anywhere, level 5 in a section moving down two) refuses the record with `import.heading_unmovable` at its source line.
- **Priorities:** ShipFR's own four stay as they are, and MoSCoW's map ignoring case: Must to `high`, Should to `medium`, Could to `low`, Later to no `priority`.
  Whenever `priority` doesn't say the value exactly, the value as written is kept in `extensions.backlog.priority` (the `priority` lossy item).
  Another value is written as it is, and ShipFR's rules refuse the record.
- **Config:** `project_name`, `task_prefix`, `default_status`, `statuses`, `labels` and `definition_of_done` go into the descriptor's `extensions.backlog.config`; the other settings are listed as not kept.
  When the import writes the workflow file, the project-wide Definition of Done is also its `definition_of_done`, which ShipFR copies into new issues as Backlog.md does (ADR 0012), when each item is one line; with the project's own workflow only the extension has it.
  The report's `fields` say where each setting went.
- **Statuses:** with Backlog.md's own statuses the plan writes `.shipfr/workflows/<key>.md` (`config.yml`'s statuses in order, then Canceled) and sets it as the project's workflow.
  With a status of another name it writes no workflow file and maps each status by label onto the project's own workflow; one no state is labelled is `import.unmapped_status`.
  Archived tasks are Canceled and drafts the first backlog state, flagged in `extensions.backlog`.
- **Checks:** each planned file is read back and checked by ShipFR's own rules (`validateIssue` with the workflow's states, `validateWorkflow`, `viewMilestone` and `checkMilestoneSet` as `milestone list` reads milestones ([milestones](milestones.md)), the document record keys).
  A failing record is listed with its diagnostics.
- **Documents' places** (`import-documents.ts`): `placeDocuments` asks for every document, before anything is written, what `doc create` asks (`newDocumentPath`, `documentPlace` and the store's `documentFolder`, the same functions), and whether two documents of the bundle share a path or one needs a folder where another is a file.
  Each no is `import.source_invalid` with the key `path`, so the dry run names them all and the import refuses the same. A document over `limits.document_bytes` is `limit.exceeded`.
  A document without a `path` is named by its ID; one that can't be a file's name gives a plain name, numbered when taken (`document_name` in the report), with the ID in the extension. A document an earlier import wrote under another rule stays at its path, so `--verify` finds it.
- **Secrets:** the dry run asks `importSecrets` too, as the import does, and names every one (`content.secret`, `details.files`).
- **Finished tasks** (`completed/`, where Backlog.md moves them) are tasks like any other: their own status, dates, fields and links. The folder isn't kept (the lossy item `completed`, whose message names each such task whose state is neither done nor canceled).
  An ID in both `tasks/` and `completed/` refuses both records (`import.duplicate_id`, naming the other file), as Backlog.md itself can't tell them apart.
- **What isn't read** is the report's `source.skipped`: every other file and folder of the source, with its reason and how many Markdown files it holds. The dry run and the import report it and still succeed; the check doesn't let Markdown go ([below](#the-check)).
- **Links** (parent, milestone, dependencies) resolve to the plan's UIDs; one that names no record is kept in `extensions.backlog` and listed as unresolved.
  `references` and `documentation` entries that are paths say whether they name a document of the project; a path links only when it is relative, has no `.` or `..` segment and is inside a mount (ADR 0019's 2026-12-05 amendment).
- **Collisions:** an issue or milestone ID, a planned path (`path`: an issue, milestone or comment file; `document_path`), a workflow file, or a planned UID (`uid`, except on a resume) the project already has. The dry run reports collisions and still succeeds; the import refuses them.
- **A project in use** (ADR 0019 section 8): one holding issues, milestones or comments besides the import's own (`othersOf`: files carrying a UID the plan makes are its own, as on a resume).
  The plan picks IDs against the project without its own records, and around records with a UID only (`identified`): a file without one still clashes.
  A renumbered record whose file is already there keeps that file's ID (`settledOf`), so a resume and the check plan the same IDs after the project grew.
  - Backlog.md tasks whose number is taken move with their subtasks to the next free number, and a taken `m-<n>` takes the next one.
  - A document's taken record ID takes the next number of its series, keeping its path (both readers). A bundle's issues come placed (`ids: keep|renumber`).
  - The report gives `target` (what the project holds besides the import), `ids` (each record's source ID and its ShipFR ID, `kept` or not) and `plan_revision` (a SHA-256 over the workflow setting and the planned paths, revisions and times).
  - Into a project in use, Backlog.md writes no workflow: it maps the statuses its tasks use onto the project's (the `simple` preset when none is set).

## The report

`BacklogImportReport` (`@shipfr/contracts`): `project`, `source` (folder, revision, file count, `skipped`, `config`, `project_name`, `task_prefix`), `counts` per kind and Backlog.md status, `statuses` (each source status and its state), `workflow` (the file it writes, or null),
`files` (path, kind, ID, UID, source, status, modification time and lossy items), `fields` (each source field, where it goes, how many records have it, and whether it is kept `exact`, `changed` or in the `extension`), `lossy` (what is not kept byte for byte, with ADR 0017's wording), `collisions`,
`unresolved`, `references`, `invalid` (each refused or invalid record with its diagnostics), `finished_milestones` (milestones whose issues are all finished: they import open), `empty_target` and `valid`.

A plan with an unmapped status fails with `import.unmapped_status`, and one with an invalid record with `import.records_invalid`, both `validation_failed` (exit 5) with the whole report in `details.report`.
A folder that is missing, has no config, whose config doesn't parse, or that is not the folder a `backlog.config.yml` beside it names is `import.source_invalid` ([where the config is](#where-the-config-is)).

## The import

`--apply` needs `--source-revision`, the revision the dry run printed (its last line is the whole command). Under the project lock, after the write gate, as one journaled write (`import.backlog`), it:

1. reads the project again and plans again from the source and the project as they are now, refusing what the dry run refuses;
2. refuses, writing nothing: an origin with `completed_at` (`conflict.already_imported`); a source whose revision is not the one given (`conflict.source_changed`); a resumed run whose source changed or whose written file differs from the plan (`conflict.import_diverged`, `details.paths`);
   and, for a first run, a collision or a descriptor with `extensions.backlog` (`conflict.project_not_empty`), or a project in use without `plan_revision` (`conflict.project_not_empty`, with the hint);
   a `plan_revision` other than the plan's now is `conflict.target_changed` (the project changed since the dry run). A resume also refuses a file carrying one of the plan's UIDs at a path the plan doesn't write (`conflict.import_diverged`);
3. writes the descriptor: `workflow` when the plan has a workflow file, then `extensions.backlog` with `import` (`source_revision`, `started_at` and the counts) and `config`, every other byte kept (`addExtensionNamespace` in the markdown package);
4. creates each planned file with the plan's bytes, through the port for its kind (`PreparedFile`), each journaled with its operation (`issue.create`, `milestone.create`, `doc.create`, `workflow.create`), and never over a file;
5. sets each file's modification time from the plan, adds `completed_at` after `started_at` (`insertNestedKey`), and publishes one change for the whole import: `project.edited` with `fields: ["import"]`.

**All or nothing.** When a step fails in the run, the run is undone before it answers: each file it wrote is removed while it still has the plan's bytes, the folders it made are removed when empty, and the descriptor gets its own bytes back while it still has the run's.
The failure says `The import was undone: the project is as it was.` (`details.undone` true), or names what it had to leave (`details.left`): the undo goes file by file, and one it can't take back never stops the others.
A process killed mid-way leaves the origin without `completed_at`; the next `--apply` with the same revision resumes it, writing only the missing files.
On a resume the descriptor already names the workflow, so the plan maps statuses through it and lists no workflow file.

**One batch.** The service's reconciler takes the import's change as its own write of the whole project: what is there now is the new baseline, so the file events the writes raise publish nothing more (`reconcile.ts`).

## The finished tasks an earlier import left out

`completed: true` (`shipfr import backlog-md <folder> --completed`, `import-left-out.ts`) adds only the tasks of `completed/` that a project doesn't have, for a project imported before that folder was read.
It writes no file that is there, the descriptor included, so the recorded origin stays the first import's.

- **Refused** in this order: a project that can't be written, archived or not; no finished import (`invalid_input`, `details.reason` `no_import` or `import_unfinished`); and a recorded revision that covers `completed/` (`conflict.already_imported`), since nothing was left out then and a task that isn't there was removed.
- **A recorded revision that fits neither** the source nor the source without `completed/` means that the source changed since. Whether the import read `completed/` can't be told, so the plan goes on with `completed.source_changed` true, which text output says before the list.
- **What it plans** (`PlanChoice` of `planBundleImport`): the tasks of `completed/` whose UID isn't in the project. The other records only give links their target, and a link to one the project no longer has is `unresolved` and kept in the extension.
  The statuses map onto the project's workflow by label; one it has no state for is `import.unmapped_status`.
- **An ID another file has too** is in `completed.left_out` with both files, and isn't planned. It doesn't stop the others.
- **IDs** (`idsOf`): a task keeps its number, under the number its parent has in the project. When any file has that number it takes the next free one. No existing issue changes.
- **Links from existing issues** to these tasks are in `completed.links`, since those issues aren't edited: `parent` only where the issue has none.
- **`plan_revision`** covers all of these tasks, those that are there too, and is required with `apply`. So a run killed part-way is finished by the same command, and an issue that took a planned number in between is `conflict.target_changed`.
- **Each file** is created whole with its modification time already set (`PreparedFile.modifiedAt`), through the journal. A run that fails removes the files it wrote.
- **What it can't tell:** the origin doesn't change, so a task that was added this way and removed later is listed again. When some are there already, `completed.present` counts them and text output says so.

## The check

`--verify` reads the source and the project and writes nothing. It runs ADR 0019's two levels, and `BacklogImportCheck` says which ran (`levels`) and which found each difference (`level`).

- **Level 1, `bundle`, shared:** the source's records are planned again against the project as it was before the import (the descriptor now names the workflow, so statuses map through it; the documents the import itself wrote are left out of the target, as they were not there when it ran).
  Each planned file is found in the project, issues and milestones by their name-based UIDs, documents and decisions by record ID, and compared with it: every frontmatter value (`extensions.<namespace>` key by key, other namespaces left alone), the folder it is in and every body byte.
  It also compares the origin (none, unfinished, or another source revision) and the settings the descriptor keeps, and lists records the project holds that the plan doesn't.
  A difference is in ShipFR's terms: `field` `status`, expected `todo` (what the import writes), actual `done` (what the file holds).
- **Level 2, `source`, the reader's:** each bundle record is mapped back to Backlog.md form, frontmatter from the record and its `fields` (a list absent equals an empty one, one string a list of one) and the body with Backlog.md's marker lines put back where the source had them,
  `AC-n` and `DOD-n` back to `#n` and headings moved back up (two levels in the sections `headings_down_two` names), and compared with the source file, every value and body byte, with the folder it came from.
  A source file that can't be read as a record is a difference of its own, and so is each entry of `source.skipped` that holds Markdown, or may (`kind` `file`).
  Entries with no Markdown (a picture) are listed in `source.skipped` and are no difference.

Zero differences at both prove the project kept the source.
`counts` gives, per kind, the records compared and those differing at either level.
Any difference fails with `import.differences` (`validation_failed`, exit 5), the check in `details.report`.
Edits made after the import show as level-1 differences.

**A project imported before `completed/` was read** (up to 0.13.0-beta.6) records the source's revision without that folder.
The check takes that revision for the same source (`formerRevision`), so it doesn't say that the source changed; it names each finished task the project lacks, and each link to one that an imported issue lacks.
Once a person makes such a link, it counts as equal: at the end of `blocked_by`, and with the name the import kept in `extensions.backlog` while it named no record.
A task of `completed/` whose ID another file has too is never counted as imported, although the UID made from that ID is in the project: that is the other file's.

To make the check exact, the reader keeps a source value in `extensions.backlog` whenever the mapping back would not give it:
`parent_task_id`, `milestone` or `dependencies` written another way than the resolved link, and the planner keeps the status of archived tasks, drafts and any task whose state is labelled otherwise, a key it replaced (`id`) and a priority it mapped.

## Checking a bundle

`shipfr import check <bundle>` (`checkImportBundle`, `bundle-check.ts`) checks an import bundle a converter wrote ([ADR 0019](../../../docs/adr/0019-importing-from-any-source.md#2-the-interchange-form-the-import-bundle), [for converter authors](https://shipfr.dev/docs/importing/#import-from-any-tracker)).
It reads the bundle through the `BundleReader` port (the store's `createBundleReader`, [data folder](../../store/docs/data-folder.md#reading-an-import-bundle)), needs no project, and writes nothing.

- **One source of truth.** `IMPORT_BUNDLE_SCHEMA` in `@shipfr/contracts` is the published JSON Schema, and `parseBundle` checks each line by reading it: `$ref`, `oneOf` (the header, or a record told apart by its `kind` constant), `type`, `const`, `enum`, `pattern`, `minLength`, `exclusiveMinimum`, `required`, `properties`, `additionalProperties: false` and `items`.
  A definition's `description` is what a failing value must be (`created_at` must be an RFC 3339 date and time, ...). A test checks with ajv, a test-only dependency, that the schema is valid draft 2020-12 and that ajv and `parseBundle` accept and refuse the same lines of a corpus.
- **Lines.** UTF-8, LF or CRLF, blank lines skipped and counted. A byte order mark is reported and read past; a line that isn't UTF-8 or isn't one JSON object is reported and skipped.
- **What one line can't say:** the first line that isn't blank is the header and no other is (`import.bundle_header`); a header whose `shipfr_import` is above 1 stops the check (`import.bundle_version`); an `id` is used once per kind (`import.duplicate_id`, naming the first line).
- **Links** that name no record of the bundle are warnings (`import.bundle_unresolved`), since the import keeps them as unresolved: an issue's `parent` and `milestone`, a relation's `target` (unless it is a path, holding a `/` or ending in `.md`), a comment's `issue` and `parent`, an attachment's `issue`, and an `assignee` or `author` when the bundle has person records.
- **Documents' paths** that no project takes (a hidden folder, a name that isn't Markdown's or is too long) are errors, and a folder name Windows can't hold is a warning. What depends on the project is the dry run's to say.
- Each problem is a `BundleProblem`: a diagnostic with `line`, `kind`, `record` and `key` (a path into the line).
  `parseBundle` returns the header, the records that passed, the counts per kind and every problem, for the bundle import to read next; `checkImportBundle` turns that into `BundleCheck`, listing at most `BUNDLE_PROBLEMS_SHOWN` (1,000) problems, and fails with `import.bundle_invalid` on any error, the check in `details.report`.

## Importing a bundle

`shipfr import bundle <bundle>` (`importBundle`, `import-bundle.ts`) imports a checked bundle through the config file `.shipfr/imports/<name>.md` ([ADR 0019](../../../docs/adr/0019-importing-from-any-source.md), [for converter authors](https://shipfr.dev/docs/importing/#import-a-bundle)).
`<name>` is `--name`, else the header's `source.name`. The bundle is read and checked first (`readCheckedBundle`): a bundle with any error is refused as `import check` refuses it.

- **The config file** (`import-config.ts`): `readImportConfig` reads every key, refuses an unknown key or a value it can't use as `import.config_invalid` with its key and line, and records each `"?"`.
  A value not built yet is refused by name: a field onto a ShipFR key, `milestones: label|extension`. `comments: wait`, from before comments imported, is refused with "use write or skip".
  `namespace` is lowercase letters and digits, both a valid extensions namespace and a key ShipFR writes unquoted.
- **`--init`** writes the file under the project lock, as one journaled write (`import.init`), never over a file: statuses matched by a state's label or slug, else by category when the workflow has one state of it; priorities and types by name; people by handle, name or ID; everything else `"?"` or the default, with each value's record count as a comment.
  When the file is there it writes nothing and answers what the bundle holds that the file doesn't place (`unmapped`) and what the file maps that the bundle no longer holds (`stale`).
- **The dry run** refuses without a file (`import.config_missing`), with a wrong key, a slug the workflow lacks or `workflow: generate` over a workflow set (`import.config_invalid`), and while a `"?"` is left or a status, priority or type is placed nowhere (`import.config_incomplete`, `details.undecided` and `details.unmapped`).
  Otherwise it plans with the shared planner and reports as the Backlog.md dry run does, with `config` (path and revision) and `resumes`. A config file whose `origin:` has `completed_at` is `conflict.already_imported`, as the import says it.
- **Comments** (`comments: write`, the default): the planner writes each `comment` record as ADR 0021's comment file of its issue, after the issues. It is numbered per issue in time order, with `reply_to` from `parent`, `actor` through `people` and `extensions.import: { source, id }`. Apply creates the comment files from the planned bytes (`createCommentFile` with a `PreparedFile`, journaled as `comment.add`) and undoes or resumes them with the rest of the run. The check matches them by UID. `comments: skip` plans none. See [ADR 0019](../../../docs/adr/0019-importing-from-any-source.md#2026-12-05-as-built-ship-2936).
- **The placement.** Statuses through the config, else a state's label or slug; types through the config, else the lowercase value when it is a valid type; assignees through `people`, else the person's handle or name; a `delegate` that is an agent profile name as written, any other in the extension; labels renamed or dropped; `fields: label` as labels, the rest in the extension (keys made plain, values frontmatter can't hold as JSON text);
  relations as `blocked_by`, `parent`, `documents` or kept under `relations` in the extension, with targets outside the bundle kept there too; attachments as links under `attachments`; criteria as body sections (a body whose code block is never closed would hide them, so the record is `import.source_invalid` with the block's line); `due` and `estimate` written; a missing `created_at` as the import's start time (`origin.started_at` once recorded, so a resume and the check agree).
  IDs: `ids: keep` keeps a key that fits the project and is not taken, the rest take the next number in bundle order; milestones take the next `m-<n>`.
  IDs are chosen as against the project before the import (records with this import's UIDs don't count as taken), so a resume and the check plan the same IDs.
- **The import** needs both revisions the dry run printed and refuses either changed (`conflict.source_changed`, `conflict.config_changed`); then the shared apply step (`applyPlan`) runs with the config file as the origin's place (`configPlace`):
  `origin:` is added to the config file at the start (`addTopLevelMapping`, every other byte kept, journaled as `import.config`) and `completed_at` inserted at the end (`insertNestedKey`); undo writes the file's bytes back.
  With `workflow: generate` the workflow file is planned (`<key>.md`, or `<key>-workflow.md` when Windows keeps the key as a device's name, such as `CON`) and the descriptor's `workflow` set at the start; once the import has set it, the config counts as `existing`.
- **The check** is level 1 only (`compareImport`): a bundle is its own source.

## Importing a CSV or JSON file

`shipfr import csv <file>` and `shipfr import json <file>` (`importFile`) read a spreadsheet saved as CSV or a JSON export through the config file's `columns` or `paths`, then run the bundle import's steps above with `reader` `csv` or `json` ([for people importing](https://shipfr.dev/docs/importing/#import-a-spreadsheet-or-a-json-export)).
`<name>` is `--name`, else the reader; the namespace `--init` writes follows the name.

- **Reading** (`import-file.ts`, through `BundleReader.readFile`): `readTable` decodes UTF-8 and reads a table, its columns and records. CSV goes through `parseCsv` (`csv.ts`: RFC 4180 as spreadsheets write it, a byte order mark read past, CRLF or LF, quoted delimiters, quotes and line breaks, blank rows skipped but counted). JSON flattens each record into leaf paths (keys joined with `.`, a `.` or `\` in a key escaped with `\`, a list one value), the records found at `records`. A file that can't be read is `import.source_invalid` with the line.
  The revision is a SHA-256 over the file's name and its bytes' hash.
- **The config file**: `readImportConfig(source, file, reader)` checks `source` is the reader and reads `columns` or `paths` (a target per column: a bundle key, `estimate.<unit>`, `field`, `skip` or `"?"`), `delimiter`, `list_separator` and `records`, refusing keys that mean nothing for the reader (`comments`, `attachments`, `relations`, and the other reader's keys), a target given by two columns (except `labels`, `blocked_by`, `field` and `skip`), and no `title` or `status`. A JSON path naming an object covers the paths under it, with `field` or `skip` only.
  `coverageOf` lists the columns the config doesn't cover (`unmapped`, refusing the dry run with `import.config_incomplete`) and the entries the file doesn't hold (`import.config_invalid`, or `stale` for `--init`).
- **Rows to records** (`fileBundle`): each row becomes an issue line of a bundle, the ID from the `id` cell, else the `key` cell, else `row-<n>` or `record-<n>` (lossy `row_id`); a milestone per distinct `milestone` value and a person per distinct `assignee`; lists split on `list_separator`; a date-only `created_at` or `updated_at` at midnight UTC. A `parent` or `blocked_by` naming no row's ID but one row's key is linked to that row. The lines go through `parseBundle`, and each problem is said of the row and the column that gave the value; a refused row lands in the report's `invalid`, so the plan fails with `import.records_invalid`.
- **`--init`** guesses the delimiter (`detectDelimiter`) or the records path (`recordsPathOf`, the shallowest array of objects, four levels down), suggests a target per column by its name (a JSON path by its last key, then the key above it), and answers `columns` with each column's record count and up to three samples, which are not written to the file.
- **Everything after** (the planner, the in-use rules, apply, the origin in the config file and the level 1 check) is the bundle import's, with the file's name in the messages and commands.

## Importing Markdown

`shipfr import markdown <path>` (`importFile` with `reader` `markdown`, [ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#generic-markdown-import-ship-232-call-9)) reads a folder of Markdown files, or one, into the same table the CSV and JSON readers make, so `fileBundle`, the planner, apply and the check run unchanged ([for people importing](https://shipfr.dev/docs/importing/#import-markdown)).

- **Reading** (`BundleReader.readMarkdown`, in the store): one Markdown file (`.md` or `.markdown`, in any case), or every one under a folder sorted by path, dot names skipped, and every symbolic link (to a file or a folder, of any name) and entry neither a file nor a folder never followed but listed in `skipped`, which `readMarkdownSource` puts in the source summary (`source.skipped`) and the dry run and `--verify` report as the lossy item `unread`. More than `MARKDOWN_MAX_FILES` (10,000) is `too_many_files` and more than `limits.import_bytes` together is `too_large`, both found while listing, before any file is read. The revision is a SHA-256 over each file's path, a line feed, its hash and a line feed.
- **Splitting** (`import-markdown.ts`, `markdownTable`): `split: file` makes a record per file, its frontmatter's leaf paths as columns (`leaves`, as JSON's); `heading` a record per heading of `heading_level` (`readHeadings`), its opening `key: value` lines as columns, those whose name `knownKey` knows or the config's `keys` names (`MarkdownOptions.keys`); `task` a record per top-level task item (`readTaskItems` in `@shipfr/markdown`), with no columns. Each record carries `given`: its source ID (`<file>` or `<file>#<n>`), the title and body it has without a key, and its status word (`open`, `checked`, `unchecked`). The text outside every record is each file's `preamble`, reported as the lossy item `preamble`.
  A file over `limits.document_bytes`, not UTF-8, or (with `split: file`) with a frontmatter that can't be read is a record with a problem (`limit.exceeded` or `import.source_invalid`), so it lands in the report's `invalid` and the plan fails.
- **Records** (`fileBundle`): a record's own title, body and status word fill what no key gives, a status key a record lacks included (ADR 0034, as built: it takes `open`, which `--init` maps to the workflow's first state); its ID is the `id` key, else its source ID. A `parent` or `blocked_by` that is a relative `.md` or `.markdown` path to another imported file names that file's record (`relativeMarkdown`).
- **The config file**: `source: markdown` reads `split` (`null` when absent: `file` for a folder, `heading` for one file), `heading_level` (2) and `keys`, whose targets are the CSV reader's without `body`; `columns`, `paths`, `delimiter`, `list_separator`, `records`, `comments`, `attachments` and `relations` are refused by name. No key is required.
- **`--init`** writes `split` (for one file with no heading of the level but task items, `task`), `heading_level` and `keys`, and maps the status words (`wordStatuses`), every one when no key is mapped to `status`, else `open` alone: `open` to the workflow's first state; `unchecked` to its first `backlog` state, else its first state; `checked` to its first `done` state; `"?"` when it has none.

## Exporting a bundle

`shipfr export bundle` (`exportBundle`, `export-bundle.ts`) is the pipeline run the other way: a project written as a bundle that `import check` accepts and `import bundle` takes back with no differences ([for users](https://shipfr.dev/docs/importing/#export-a-project-as-a-bundle)).

- **Reads only,** through the content reader: issues (each file read once, for its checked values and its frontmatter as data), milestones, the workflow, documents through the walk `doc list` makes, comments and the executions folder's names. Nothing is written, and the clock is never read.
- **The same project, the same bytes:** a fixed record order (header, people, milestones by number, documents by path, issues by readable number, comments by issue, time and number), keys in a fixed order, one `JSON.stringify` line each, ended by a line feed.
- **Checked before it is answered:** the bytes go through `parseBundle`; an error there is a bug of the export (`internal`), never answered as a bundle.
- **Criteria** become `criteria` and `done_criteria` only when `withCriteria` (`import-plan.ts`, the function the import writes them with) gives the body back byte for byte from the body without the items: both sections, else one, else neither (`criteria_in_body`). The headings stay in the body.
- **A document's `date`** goes in `date` when it is a date, and in `fields` when it is a timestamp (the bundle's `date` is a date).
- **IDs:** a record's readable ID, or its UID when another record of its kind shares the readable ID; a document's record ID, or its path. A link to a record outside the bundle keeps the stored UID or path (`unresolved_link`).
- **Not held** items are collected as the records are written and answered in a fixed order with their counts and up to 5 examples (`not_held`).
- A document record without `series_id` whose `id` is no record ID (a path) gets no frontmatter `id` when imported: it names the file only.
