# Import config files

An import config file says how one import maps a source onto the project: `.shipfr/imports/<name>.md`, its frontmatter the mapping and its body free notes.
`<name>` is a lowercase letter, then lowercase letters, digits, `.` and `-`, at most 64 in all. The rule is for an import naming its file: a file in `imports/` whose name breaks it gets no diagnostic.
An import names its file; a reader that checks every file of a project judges each file in `imports/` by the same rules.

An import config file is not a record: it has no `uid`, `project_uid` or readable ID.
What it imports is outside the format: the [import bundle](#the-import-bundle), a CSV file, a JSON export or Markdown.

## Every problem is an error

Unlike the other kinds, a config file is closed: a key it doesn't define, a key its reader doesn't take, and any value of the wrong form or type are each `import.config_invalid`, an error on that key, so a typo is never read as a default.
So is a required key that is missing or null (`schema_version`, `source`, `namespace`, `statuses`, and a CSV file's `columns` or a JSON file's `paths`): `import.config_invalid` on that key, never `validation.missing_key`.

- **`schema_version` must be exactly `1`.** A newer one is `import.config_invalid`, not `schema.unsupported`: an import never runs a mapping it can't read.
- **`source` names the reader,** and decides which keys the file may hold. A value that isn't a reader's is `import.config_invalid` on `source`, and the file is judged as a bundle's.
- **`"?"`** is a value every choice takes (`ids: "?"`), and every value inside a mapping (`statuses: { Doing: "?" }`): undecided. A mapping itself is never `"?"`: `statuses: "?"` is `import.config_invalid`. The file stays valid, and an import refuses to run until each `"?"` is decided.
- **The file's other rules,** such as a status slug the project's workflow lacks, are an import's, judged when it runs, never on the file.

## Keys

<!-- keys: import -->
| Key | Required | Type | Readers | Allowed values |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | all | `1` |
| `source` | yes | string | all | `bundle`, `csv`, `json` or `markdown` |
| `namespace` | yes | string | all | The `extensions` namespace the import writes: a lowercase letter, then up to 63 lowercase letters and digits, not `shipfr` |
| `statuses` | yes | mapping | all | Each source status to the slug of a state of the project's workflow (a lowercase letter, then lowercase letters, digits and `_`) |
| `columns` | no | mapping | `csv`, which needs it | Each column to its target ([below](#targets)) |
| `paths` | no | mapping | `json`, which needs it | Each dotted path to its target |
| `keys` | no | mapping | `markdown` | Each key to its target, `body` excepted |
| `delimiter` | no | string | `csv` | `,` (the default), `;`, a tab (`"\t"`) or `\|` |
| `list_separator` | no | string | `csv`, `json` | Text on one line that separates a list's values in one cell or string (`,` by default) |
| `records` | no | string | `json` | The dotted path to the array of records, such as `data.issues`; absent for a top-level array |
| `split` | no | string | `markdown` | `file` (a record per file), `heading` (per heading) or `task` (per top-level task item) |
| `heading_level` | no | integer | `markdown` | 1 to 6: the level `split: heading` splits at (2 by default) |
| `priorities` | no | mapping | all | Each source priority to `urgent`, `high`, `medium`, `low`, or null for none |
| `types` | no | mapping | all | Each source type to a ShipFR issue type ([issues](issues.md#keys)) |
| `ids` | no | string | all | `keep` (the default) or `renumber` |
| `people` | no | mapping | all | Each person's ID in the source to the assignee written, one line |
| `labels` | no | mapping | all | Each label to its new name, or null to drop it |
| `fields` | no | mapping | all | Each custom field to `extension` or `label` |
| `relations` | no | mapping | `bundle` | Each relation type to `blocked_by`, `parent`, `documents` or `extension` |
| `milestones` | no | string | all | `milestone` (the default) |
| `comments` | no | string | `bundle` | `write` (the default) or `skip` |
| `attachments` | no | string | `bundle` | `link` (the default) or `skip` |
| `workflow` | no | string | all | `existing` (the default) or `generate` |
| `origin` | no | mapping | all | What ShipFR records of the import: `source_revision` (`sha256:` and 64 lowercase hexadecimal digits), `started_at` and, once it finished, `completed_at` (timestamps). A writer must not create it |
| `extensions` | no | mapping | all | Namespaces ([files](files.md#unknown-keys-and-extensions)) |

Every bad value in this table gives `import.config_invalid` on its key.
Reserved: none.

### Targets

A column, path or key maps to one of: `id`, `key`, `title`, `status`, `priority`, `type`, `labels`, `assignee`, `created_at`, `updated_at`, `due`, `estimate.points`, `estimate.hours`, `estimate.days`, `parent`, `milestone`, `blocked_by`, `body` (not for `markdown`), `url`, `field` (placed by `fields`) or `skip`.

- **Each target once,** but `labels`, `blocked_by`, `field` and `skip`, which several may take.
- **A `csv` or `json` file** must map a column or path to `title` and one to `status`, unless one is still `"?"`. A Markdown record has a title and a status word without a key.

<!-- fixture: cases/valid/records/project/.shipfr/imports/notes.md -->
````markdown
---
schema_version: 1
source: markdown
namespace: notes
split: heading
keys:
  "Status": status
statuses:
  "doing": in_progress
---
````

## The import bundle

The bundle an import reads is a format of its own, with its own published JSON Schema (`shipfr import schema`, [ADR 0019](../adr/0019-importing-from-any-source.md)), checked by `shipfr import check`.
This spec refers to it and copies nothing.
