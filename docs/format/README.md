# ShipFR project format 1

This is the specification of the files ShipFR keeps in a project: what they hold, what each key means, and what a reader must report when a file breaks a rule.
It is written so another tool can read, write and edit the same files as ShipFR, and check its work against ShipFR.

Format 1 is the format every file's `schema_version: 1` names.
The decision to publish it, and how it is versioned and tested, is [ADR 0037](../adr/0037-the-published-file-format-its-corpus-schemas-and-project-check.md).

## Scope

The spec covers every file under a project's `.shipfr/` folder, and the record and lifecycle keys of the documents a project mounts.
A document's other frontmatter and its body are the person's, and the spec gives them no rules.

Two related formats are outside it:

- **The import bundle** has its own published JSON Schema (`shipfr import schema`, [ADR 0019](../adr/0019-importing-from-any-source.md)). The spec refers to it and copies nothing.
- **The export archive's manifest and the backup** are described in [ADR 0025](../adr/0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md) and [ADR 0032](../adr/0032-backup-restore-and-format-upgrades.md). They are informative and may change with an ADR.

## Contents

| Page | Holds |
| --- | --- |
| [Layout](layout.md) | `.shipfr/` and every folder in it, what a reader skips, what never lives in project files |
| [Files](files.md) | Encoding, frontmatter, YAML, values, unknown keys and extensions, and the Markdown profile |
| [Identity](identity.md) | UIDs, readable IDs and record IDs, allocation, duplicates, file names, forks |
| [Links](links.md) | Every link key, body links and wiki links, and which problems are warnings |
| [Versioning](versioning.md) | `schema_version`, a newer file, when the version changes, how a project upgrades |
| [The descriptor](project.md) | `.shipfr/project.md` |
| [Issues](issues.md) | `.shipfr/issues/*.md` |
| [Workflows](workflows.md) | `.shipfr/workflows/*.md`, the presets, a status against its workflow |
| [Planning records](planning.md) | Milestones, epics, cycles, releases and saved views |
| [Records of work](records.md) | Comments, reviews, evidence, Git links, requests and resolutions, controls and acknowledgements, executions, and seals |
| [Import config files](imports.md) | `.shipfr/imports/*.md`, and the import bundle by reference |
| [Documents](documents.md) | Mounts, documents' record and lifecycle keys, decisions |
| [Conformance](conformance.md) | The classes, the corpus, how another tool runs it, and ShipFR's answer |
| [Changes](changes.md) | The spec's own dated changes |

Each file kind's frontmatter has a JSON Schema in [schemas/](schemas/README.md), a necessary check of its keys.

## Words

- **Rules:** sentences with must, must not or may, the key tables, and every statement of which diagnostic a file gets and with what severity are rules of the format ([what is normative](#what-is-normative)). Examples and text marked informative describe or explain.
- **A reader** reads the files and reports what it finds. **A writer** creates files. **An editor** changes files that exist.
- **A file kind:** the kind of file a folder holds, such as an issue or a workflow. Each has a key table.
- **Diagnostic:** what a reader reports about a file: a code, a severity, and the key it is about when there is one.
- **Single line:** a string with something other than whitespace in it and no line break (CR, LF, NEL, U+2028 or U+2029).

## Conformance

A tool conforms to format 1 in one or more of three classes:

| Class | Must |
| --- | --- |
| Reader | Give every corpus case's expected validity per file, and its error and warning codes, each with its severity and key |
| Writer | Write files that `shipfr project check` passes with no error |
| Editor | Give every edit case's exact bytes, and keep unknown keys, `extensions`, YAML comments and bodies byte for byte |

The corpus is `docs/format/conformance/`: small projects with the result every reader must give, and edit cases with the bytes every editor must produce. [Conformance](conformance.md) says how any tool runs it.
Each example in these pages is a file of the corpus, marked `<!-- fixture: <path> -->` above it, and a test keeps them byte-equal.

## What is normative

| Normative | Informative |
| --- | --- |
| The rules in these pages: sentences with "must", "must not" and "may", and each statement of which diagnostic a file gets | Examples not marked as corpus files |
| The key tables and reserved keys | The ADRs, the history of why |
| The diagnostic codes and their severities | The package docs |
| The JSON Schemas, as a necessary check: a file that fails its schema is invalid, and passing it is not enough | Messages, line and column numbers, the order of diagnostics of one severity |
| The corpus's expected results and edit bytes | Size limits, which are ShipFR settings ([files](files.md#reading-a-file)) |
| | The seal's key and its HMAC input |
| | Everything about ShipFR's runtime store, index, registry and data folder |

A JSON Schema can't say everything: the rules that compare files and a status against a custom workflow need the prose, and the corpus covers them ([what the schemas check](schemas/README.md#a-necessary-check-not-a-sufficient-one)).

## Severity and validity

- **An error** makes the file it is given on invalid. ShipFR shows an invalid file and never writes it until a person fixes it.
  One error is about the project, not its file: `workflow.invalid`, given on the descriptor's `workflow` line, leaves the descriptor valid and writable, so the value can be fixed, and stops issue files being written while it holds ([workflows](workflows.md#the-projects-workflow)).
- **A warning** is a problem a person should see. The file stays valid and usable.
- **A note** is information, such as a key ShipFR doesn't know. The file stays valid.
- **A file is valid** when it has no error but `workflow.invalid`.
  A file with a newer `schema_version` is read-only: shown as far as format 1 reads it, never written ([versioning](versioning.md)).

A reader must give every error and warning the spec gives for a file, with its code, severity and key, and no other error.
It may give notes the spec doesn't list.
A diagnostic's message and line are for people, and a reader may word them as it likes.

**Warnings of a reader's own** (informative): a reader may give further warnings of its own, such as ShipFR's `content.secret_suspected` for a file that looks like it holds a secret.
They are never errors, never change a file's validity, and no corpus case triggers one. Conformance compares only the codes the spec lists.

## Diagnostics

Every code a file can get, by the page that gives it. The Key column is the `key` the diagnostic carries, which the conformance corpus compares; "none" means it carries no `key`.

| Code | Severity | Key | Given when | Page |
| --- | --- | --- | --- | --- |
| `malformed.binary` | error | none | The file holds a NUL byte | [Files](files.md#reading-a-file) |
| `malformed.encoding` | error | none | The file is not valid UTF-8 | [Files](files.md#reading-a-file) |
| `malformed.unterminated_frontmatter` | error | none | The frontmatter has no closing `---` line | [Files](files.md#frontmatter) |
| `malformed.yaml` | error | none | The frontmatter is not valid YAML, expands too many aliases, or has a value that contains itself | [Files](files.md#yaml) |
| `malformed.duplicate_key` | error | none | A mapping in the frontmatter has the same key twice | [Files](files.md#yaml) |
| `malformed.not_a_mapping` | error | none | The frontmatter is not a mapping | [Files](files.md#yaml) |
| `refused.no_frontmatter` | error | none | A file under `.shipfr/` doesn't start with `---` | [Files](files.md#frontmatter) |
| `file.unreadable` | error | none | An entry is a symbolic link, not a regular file, or over the reader's size limit | [Files](files.md#reading-a-file) |
| `validation.missing_key` | error | the key (for a Git link's missing target, `kind`) | A required key is missing or null | [Files](files.md#values) |
| `validation.wrong_type` | error | the key | A value has the wrong type | [Files](files.md#values) |
| `validation.bad_value` | error | the key | A value of the right type is outside its allowed values or form | [Files](files.md#values) |
| `validation.project_mismatch` | error | `project_uid`, or an issue's `id` | A record's `project_uid`, or the key in an issue's `id`, is not the project's | [Identity](identity.md#the-project-a-record-belongs-to) |
| `schema.unsupported` | warning | `schema_version` | The file's `schema_version` is newer than 1 | [Versioning](versioning.md) |
| `metadata.unknown_key` | note | the key; none for a fact or field of an execution's entry | A top-level key the kind neither defines nor reserves | [Files](files.md#unknown-keys-and-extensions) |
| `identity.duplicate_uid` | error | `uid` | Two files of one kind have the same `uid` | [Identity](identity.md#duplicates) |
| `identity.duplicate_id` | warning | `id` | Two files of one kind have the same `id` | [Identity](identity.md#duplicates) |
| `identity.file_name_mismatch` | warning | `id` | A file's name doesn't start with its `id` | [Identity](identity.md#file-names) |
| `link.unresolved` | warning | `blocked_by` | A `blocked_by` entry of the project names no issue | [Links](links.md#blocked_by) |
| `link.cycle` | warning | `blocked_by` | `blocked_by` entries lead back to the issue | [Links](links.md#blocked_by) |
| `link.parent_unresolved` | warning | `parent_uid` | `parent_uid` names no issue | [Links](links.md#parent_uid) |
| `link.parent_cycle` | warning | `parent_uid` | Following `parent_uid` leads back to the issue | [Links](links.md#parent_uid) |
| `link.milestone_unresolved` | warning | `milestone_uid` | `milestone_uid` names no milestone | [Links](links.md#planning-links) |
| `link.epic_unresolved` | warning | `epic_uid` | `epic_uid` names no epic | [Links](links.md#planning-links) |
| `link.cycle_unresolved` | warning | `cycle_uid` | `cycle_uid` names no cycle | [Links](links.md#planning-links) |
| `link.release_unresolved` | warning | `release_uid` | `release_uid` names no release | [Links](links.md#planning-links) |
| `link.related_unresolved` | warning | `related` | A `related` entry names no issue | [Links](links.md#related-and-duplicate_of) |
| `link.duplicate_unresolved` | warning | `duplicate_of` | `duplicate_of` names no issue | [Links](links.md#related-and-duplicate_of) |
| `link.duplicate_cycle` | warning | `duplicate_of` | `duplicate_of` entries lead back to the issue | [Links](links.md#related-and-duplicate_of) |
| `link.document_unresolved` | warning | `documents` or `superseded_by`; none for a body link | A `documents` entry or a body link names no document | [Links](links.md#documents-and-body-links) |
| `link.document_ambiguous` | warning | none | A wiki link names more than one document | [Links](links.md#wiki-links) |
| `rank.invalid` | warning | `rank` | An issue's or a milestone's `rank` breaks its rule | [Issues](issues.md#keys), [milestones](planning.md#milestones) |
| `criteria.missing_id` | note | none | An acceptance criterion or Definition of Done item has no ID | [Files](files.md#acceptance-criteria-and-definition-of-done) |
| `criteria.duplicate_id` | warning | none | Two items of one section have the same ID | [Files](files.md#acceptance-criteria-and-definition-of-done) |
| `workflow.invalid` | error | `workflow` | The project's workflow can't be used; the descriptor stays valid | [Workflows](workflows.md#the-projects-workflow) |
| `documentation.invalid_mount` | warning | `documentation` | A mount in the descriptor's `documentation` breaks its rule | [The descriptor](project.md#keys) |
| `repositories.invalid` | warning | `repositories` | An item of the descriptor's `repositories` breaks its rule | [The descriptor](project.md#repositories) |
| `cycle.overlap` | warning | `starts` | Two cycles' dates share a day | [Planning records](planning.md#cycles) |
| `release.duplicate_version` | warning | `version` | Two releases have the same `version` | [Planning records](planning.md#releases) |
| `view.unknown_query_key` | warning | `query` | A view's `query` has a key the query doesn't define | [Planning records](planning.md#the-query) |
| `review.unverified` | note | `seal` when the file has one; none otherwise | A review's seal can't be verified, so it counts for nothing | [Records of work](records.md#reviews) |
| `request.resolution_ignored` | note | none | A valid resolution doesn't count for its request | [Records of work](records.md#requests-and-resolutions) |
| `request.changed_since_answer` | warning | none | The request changed after it was resolved | [Records of work](records.md#requests-and-resolutions) |
| `control.unverified` | note | none | A control's seal can't be verified, so nobody acts on it | [Records of work](records.md#controls-and-acknowledgements) |
| `control.ack_ignored` | note | none | An acknowledgement doesn't answer its control | [Records of work](records.md#controls-and-acknowledgements) |
| `execution.runner_ignored` | warning | `runner` | An execution's `runner` breaks its rule and is read as absent | [Records of work](records.md#executions) |
| `execution.unknown_control` | note | `runner` | A runner's `controls` names a control the format doesn't define | [Records of work](records.md#executions) |
| `execution.dispatch_ignored` | warning | `dispatch_key` or `retry_of` | An execution's `dispatch_key` or `retry_of` breaks its rule and is read as absent | [Records of work](records.md#executions) |
| `execution.unknown_entry` | note | none | A level-2 heading of an execution's body is no entry | [Records of work](records.md#entries) |
| `execution.entry_order` | warning | none | An entry comes after the end, or out of its number | [Records of work](records.md#entries) |
| `execution.end_mismatch` | warning | none | The last entry disagrees with `outcome` | [Records of work](records.md#entries) |
| `import.config_invalid` | error | the key | An import config file has a key, or a value, it may not hold | [Import config files](imports.md#every-problem-is-an-error) |
| `document.malformed_frontmatter` | warning | none | A document's frontmatter can't be read; the whole file is its body | [Documents](documents.md#frontmatter) |
| `document.bad_value` | warning | the key | A document's record or lifecycle key is of the wrong form, and is ignored | [Documents](documents.md#record-and-lifecycle-keys) |
| `document.duplicate_id` | warning | `id` | Two documents have the same record ID | [Documents](documents.md#record-and-lifecycle-keys) |

`documentation.missing`, `documentation.outside_root` and `documentation.landing_unresolved` are about a mount, not a file: ShipFR gives them when it lists documents, and no file gets them ([documents](documents.md#warnings-about-the-listing)).
A reader's own warnings, outside the format, are not listed ([severity and validity](#severity-and-validity)).

## Version and changes

This is format 1, and the spec has no version of its own.
A change that keeps `schema_version: 1` is a dated entry in [changes](changes.md), naming the first ShipFR release that reads it, and changes the spec, the schemas and the corpus in one pull request.
A change that raises `schema_version` starts format 2 beside format 1 ([versioning](versioning.md#when-the-version-changes)).
Renaming a diagnostic code, or changing its severity, is a format change.
