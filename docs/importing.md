# Importing from any tracker

ShipFR imports from a tracker it doesn't know through one file, the **import bundle**: you (or your coding agent) write a short converter that turns the tracker's export into a bundle, check it with `shipfr import check`, and import it.
ShipFR never runs your converter and never opens the network: the bundle is the snapshot every later step reads ([ADR 0019](adr/0019-importing-from-any-source.md)).

`shipfr import bundle` imports a checked bundle into a project, new or [already in use](#importing-into-a-project-in-use), through a mapping file kept in the project, `.shipfr/imports/<name>.md`, with a dry run before anything is written and a check after that nothing was lost. A Backlog.md folder imports without a converter ([the guide](guide.md#importing-from-backlogmd)), and so does a spreadsheet saved as CSV or a JSON export, whose mapping file says which column or path is which field ([below](#importing-a-spreadsheet-or-a-json-export)), and a folder of Markdown notes or one TODO file ([importing Markdown](#importing-markdown)).
Linear's and Jira's CSV exports import through the CSV reader ([recipes](#recipes-linear-and-jira)).
`shipfr export bundle` writes a ShipFR project as a bundle ([exporting a project](#exporting-a-project)), and `shipfr export archive` writes its files as they are, in one zip with a manifest ([exporting an archive](#exporting-an-archive)).

## The bundle

A bundle is a UTF-8 [JSON Lines](https://jsonlines.org) file, `bundle.jsonl`: one JSON object per line.

- **Line 1 is the header:** `shipfr_import` (the format's version, `1`) and `source.name`, a short name for the source (lowercase letters, digits, hyphens and dots, starting with a letter).
- **Every other line is one record** with a `kind`: `issue`, `milestone`, `document`, `person`, `comment` or `attachment`.
- **Values are in the source's own words:** a status is `"waiting"`, not a ShipFR state; a person is the source's user ID. The import's mapping turns them into ShipFR's later, in one file you can read and change.
- **`id` is the record's stable ID in the source,** unique per kind. Links (`parent`, `milestone`, a relation's `target`, a comment's `issue`) name records by their `id`.
- **A key the schema doesn't name is refused,** so a typo is caught instead of dropped. Put the source's other fields in `fields`, which holds anything.
- **Blank lines are skipped,** and CRLF line ends are read like LF. Write no byte order mark.

```jsonl
{"shipfr_import":1,"source":{"name":"linear","title":"Linear team ENG","converter":"linear-csv 1"},"statuses":[{"name":"Todo","category":"unstarted"},{"name":"In Review","category":"review"}]}
{"kind":"person","id":"u-7f2","name":"Asha Rao","handle":"asha"}
{"kind":"milestone","id":"pm-12","title":"Beta","status":"open","due":"2027-01-15"}
{"kind":"issue","id":"0b6e","key":"ENG-123","title":"Sign in with email","status":"In Review","priority":"High","labels":["auth"],"assignee":"u-7f2","created_at":"2026-10-01T09:00:00Z","milestone":"pm-12","relations":[{"type":"blocked_by","target":"0b6d"}],"body":{"format":"markdown","text":"Users sign in with a link."},"fields":{"Customer":"Acme"}}
{"kind":"comment","id":"c-91","issue":"0b6e","author":"u-7f2","created_at":"2026-11-02T10:00:00Z","body":{"format":"markdown","text":"Blocked on the mail provider."}}
```

| Kind | Required | Optional |
| --- | --- | --- |
| header | `shipfr_import`, `source.name` | `source.title`, `source.exported_at`, `source.converter`, `statuses` (each `name`, optional `category`: `backlog`, `unstarted`, `started`, `review`, `done`, `canceled`), `priorities`, `revision` |
| `issue` | `kind`, `id`, `title`, `status` | `key` (the readable ID, `ENG-123`), `priority`, `type`, `labels`, `assignee`, `delegate` (the agent profile the work is delegated to, by name: written as the issue's `delegate` when it is a profile name, else kept in the extension), `created_at`, `updated_at`, `due`, `estimate` (`value` above 0, `unit` `points`, `hours` or `days`), `parent` (or null), `milestone`, `relations` (each `type` and `target`), `body`, `criteria` and `done_criteria` (each `text` and `checked`), `fields`, `url`, `archived` |
| `milestone` | `kind`, `id`, `title` | `status`, `due`, `body`, `fields` |
| `document` | `kind`, `id`, `title` | `path`, `series_id`, `status`, `date`, `updated_at`, `body`, `fields` |
| `person` | `kind`, `id` | `name`, `handle` (no email address: the bundle names people as the source shows them) |
| `comment` | `kind`, `id`, `issue` | `author`, `created_at`, `body`, `parent` (the comment it answers) |
| `attachment` | `kind`, `id`, `issue` | `title`, `url`, `file` (a path inside the bundle's folder), `sha256` |

- A `body` is `{"format": "markdown" | "text", "text": "..."}`. Turn HTML or a rich-text tree into Markdown in the converter.
- Times are RFC 3339 with a zone (`2026-12-04T09:00:00Z`, `2026-12-04T14:30:00+05:30`); `due` and `date` are dates (`2027-01-15`).
- Strings that name something (`id`, `title`, `status`, a label) can't be empty.
- A bundle may sit in a folder beside a `files/` folder that holds attachment bytes. Give `shipfr import check` the file, or the folder holding `bundle.jsonl`.

### The schema

`shipfr import schema` prints the bundle's [JSON Schema](https://json-schema.org) (draft 2020-12), the exact rules `shipfr import check` applies to each line. Give it to your agent, or validate with any JSON Schema tool:

```bash
shipfr import schema > bundle-schema.json
```

It describes one line: the header or one record, told apart by `kind`. Two rules are about the whole file and only `shipfr import check` applies them: the first line is the header and no other line is, and an `id` is used once per kind.

**Versions.** `shipfr_import` stays `1` while the schema only gains optional keys; renaming or removing a key, or changing what one means, makes it `2`, and ShipFR keeps reading `1`. A bundle of a newer version than your ShipFR reads is refused by name, so update ShipFR.

## A worked example: a spreadsheet export

A team keeps its tickets in a spreadsheet and exports it as `export.csv`:

```csv title=export.csv
Ticket,Summary,Stage,Priority,Owner,Opened,Depends on,Notes
OPS-1,Rotate the API keys,closed,P1,asha,2026-11-02,,"Rotated on Monday; the old keys stop working on Friday."
OPS-2,Renew the TLS certificate,open,P1,ben,2026-11-20,OPS-1,
OPS-3,"Move backups to the new bucket, then delete the old one",waiting,P2,asha,2026-11-28,OPS-2,Waiting on storage quota.
```

A converter is any program that writes the bundle. This one is plain Node.js with no packages, `to-bundle.mjs`:

```js title=to-bundle.mjs
// Turns the spreadsheet's CSV export into a ShipFR import bundle on standard output.
import { readFileSync } from "node:fs";

const [columns, ...rows] = parseCsv(readFileSync(process.argv[2], "utf8"));
const at = (row, column) => row[columns.indexOf(column)] ?? "";
const line = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

line({
	shipfr_import: 1,
	source: { name: "ops-sheet", title: "Ops tickets spreadsheet", converter: "to-bundle.mjs 1" },
	statuses: [
		{ name: "open", category: "unstarted" },
		{ name: "waiting", category: "started" },
		{ name: "closed", category: "done" },
	],
});
for (const owner of new Set(rows.map((row) => at(row, "Owner")).filter(Boolean))) {
	line({ kind: "person", id: owner, handle: owner });
}
for (const row of rows) {
	const issue = {
		kind: "issue",
		id: at(row, "Ticket"),
		key: at(row, "Ticket"),
		title: at(row, "Summary"),
		status: at(row, "Stage"),
	};
	if (at(row, "Priority")) issue.priority = at(row, "Priority");
	if (at(row, "Owner")) issue.assignee = at(row, "Owner");
	if (at(row, "Opened")) issue.created_at = `${at(row, "Opened")}T00:00:00Z`;
	if (at(row, "Depends on")) issue.relations = [{ type: "depends", target: at(row, "Depends on") }];
	if (at(row, "Notes")) issue.body = { format: "text", text: at(row, "Notes") };
	line(issue);
}

// RFC 4180 CSV: quoted fields may hold commas, line breaks and doubled quotes.
function parseCsv(text) {
	const rows = [[]];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') field += text[++i];
			else if (c === '"') quoted = false;
			else field += c;
		} else if (c === '"') quoted = true;
		else if (c === ",") rows.at(-1).push(field), (field = "");
		else if (c === "\n") rows.at(-1).push(field.replace(/\r$/, "")), rows.push([]), (field = "");
		else field += c;
	}
	if (field !== "" || rows.at(-1).length > 0) rows.at(-1).push(field);
	return rows.filter((row) => row.some((cell) => cell !== ""));
}
```

Run it and check what it wrote:

```console
$ node to-bundle.mjs export.csv > bundle.jsonl
$ shipfr import check bundle.jsonl
Bundle   ~/ops/bundle.jsonl  6 lines  0 files in files/  sha256:fc3ae98c1573
Source   ops-sheet  Ops tickets spreadsheet  converter to-bundle.mjs 1
Records  3 issues, 2 people

The bundle matches the import bundle schema. Nothing was written.
```

The first version of a converter rarely passes. Had the script left out OPS-2's title and written its owner's email address as a key of its own, the check lists each problem by line and exits 5:

```console
$ shipfr import check bundle.jsonl
Bundle   ~/ops/bundle.jsonl  6 lines  0 files in files/  sha256:d925360dde25
Source   ops-sheet  Ops tickets spreadsheet  converter to-bundle.mjs 1
Records  3 issues, 2 people

line 5  issue  OPS-2  error    Missing required key `title`. (import.bundle_key_missing)
line 5  issue  OPS-2  error    Unknown key `owner_email`; a field the schema doesn't name goes in `fields`. (import.bundle_key_unknown)

2 errors, 0 warnings. Nothing was written.
error: bundle.jsonl has 2 problems on 1 line; it can't be imported until they are fixed. (import.bundle_invalid)
hint: Fix each line listed (`shipfr import schema` prints the schema every line must match), then check it again.
```

Fix the converter, run it again and check again. `shipfr import check --json` gives every problem as data, for an agent fixing its own script.

## Importing the bundle

The walkthrough imports into an empty project, one with no issues, milestones or comments yet; a project you already use takes the import too, as additions only ([below](#importing-into-a-project-in-use)). Make one, or use one you have:

```console
$ shipfr project create OPS --name Ops
```

### The mapping file

The bundle keeps the source's own words; the mapping file says what each becomes in this project. `--init` writes it pre-filled, matching every value it can, and never overwrites it:

```console
$ shipfr import bundle bundle.jsonl --project OPS --init
Wrote .shipfr/imports/ops-sheet.md for Ops tickets spreadsheet into OPS.

Source  ~/ops/bundle.jsonl  6 lines  sha256:fc3ae98c1573
Bundle  ops-sheet, written by to-bundle.mjs 1
Config  .shipfr/imports/ops-sheet.md  sha256:6ba7b7c3f53b
Target  OPS  Ops  ~/ShipFR/ops

To decide (each "?" in the file)
  KEY         VALUE  RECORDS
  priorities  P1     2
  priorities  P2     1

Decide those 2 values in .shipfr/imports/ops-sheet.md, then run the dry run: shipfr import bundle ~/ops/bundle.jsonl --project OPS --dry-run
```

It named the file after the header's `source.name` (`--name` gives another) and wrote, in the project's folder:

```markdown title=.shipfr/imports/ops-sheet.md
---
schema_version: 1
source: bundle
namespace: opssheet
statuses:
  "open": "todo" # 1 record, by category
  "waiting": "in_progress" # 1 record, by category
  "closed": "done" # 1 record, by category
priorities:
  "P1": "?" # 2 records
  "P2": "?" # 1 record
ids: keep # keep: the source key when it fits the project; renumber: always the next number
people:
  "asha": "asha" # 2 records, handle
  "ben": "ben" # 1 record, handle
relations:
  "depends": "extension" # 2 records
milestones: milestone
comments: write # 0 comments: write (as comment files on their issues) or skip
attachments: link # 0 attachments: link (kept as links) or skip
workflow: existing # existing: the project's workflow; generate: one written from the statuses
---
How ops-sheet (Ops tickets spreadsheet, written by to-bundle.mjs 1) imports into OPS. Decide every value marked "?", check the rest, then run the dry run again.
```

- **Statuses** map to the project's workflow states by slug. `--init` matched each by a state's label or slug, else by the header's category when the workflow has one state of it (the simple workflow has one of each); anything else is `"?"`.
- **Priorities** map to `urgent`, `high`, `medium` or `low`, matched by name. **Types** keep their own name when it is a valid type (`bug`, `feature-request`).
- **People** map a person's `id` to the name ShipFR shows: the handle, else the name, else the `id`.
- **Labels** stay as they are. Add `labels:` to rename one (`"needs-design": design`) or drop it (`"spam": null`).
- **Fields** go to `extension` (kept under the namespace, `extensions.opssheet`) or `label` (the value becomes a label).
- **Relations** go to `blocked_by`, `parent`, `documents` or `extension` (kept under the namespace).
- An issue without `created_at` gets the import's start time, the same for every such issue and kept in `origin.started_at`; the dry run's fields table counts them as `created_at (none)`.
- `ids: keep` keeps a source key that fits the project (`OPS-1` in OPS) and is not taken; every other issue gets the next number, and the source key stays in the extension. Milestones get the next `m-<n>`.
- `workflow: generate` writes a workflow from the header's statuses (each needs its `category`) instead of mapping onto the project's. It is refused when the project already has a workflow set.
- The `namespace` is where the source's own values are kept on each record: lowercase letters and digits.

The file is yours: edit it, keep notes in its body, and commit it with the project. A key ShipFR doesn't know, or a value it can't use, is refused with its line (`import.config_invalid`).

### The dry run

The dry run refuses to guess. While a value is `"?"`, or the bundle holds a status, priority or type the file places nowhere, it plans nothing:

```console
$ shipfr import bundle bundle.jsonl --project OPS --dry-run
error: .shipfr/imports/ops-sheet.md leaves 2 values undecided: priorities "P1", priorities "P2"; nothing is guessed, so nothing was planned. (import.config_incomplete)
hint: Give each a value in .shipfr/imports/ops-sheet.md (a "?" is a value to decide), then run the dry run again.
```

Decide the two priorities, and make `depends` a ShipFR dependency:

```diff title=ops-sheet.md
-  "P1": "?" # 2 records
-  "P2": "?" # 1 record
+  "P1": "high" # 2 records
+  "P2": "medium" # 1 record
-  "depends": "extension" # 2 records
+  "depends": "blocked_by" # 2 records
```

Then the dry run reports every file it would write and writes none (shortened here):

```console
$ shipfr import bundle bundle.jsonl --project OPS --dry-run
Dry run: import from Ops tickets spreadsheet into OPS. Nothing was written.

Source    ~/ops/bundle.jsonl  6 lines  sha256:fc3ae98c1573
Bundle    ops-sheet, written by to-bundle.mjs 1
Config    .shipfr/imports/ops-sheet.md  sha256:4b43e94e5f6b
Target    OPS  Ops  ~/ShipFR/ops  empty
Workflow  the project's own (statuses mapped by the config file)
...
Statuses
  SOURCE   STATE
  open     todo
  waiting  in_progress
  closed   done
...
Not kept byte for byte
  file_name          3 records    File names follow ShipFR's <id>-<slug>.md.
  frontmatter_style  3 records    Frontmatter key order and quoting are ShipFR's; the values are equal.
  text_body          2 records    A plain-text body is written as the Markdown body as it is.
  person             2 records    Person records are used only through people: no person is written.
...
Every planned record passes ShipFR's checks.
Import it: shipfr import bundle ~/ops/bundle.jsonl --project OPS --apply --source-revision sha256:fc3ae98c1573b38c89fdc73f4026e5b564280d01dedb093da1255bd0931f6289 --config-revision sha256:4b43e94e5f6b747107435d4ac260018be0b9bd53641d136a0d99236073ecff54
```

Read it, the "Not kept byte for byte" list most of all: each line is something the import changes or keeps elsewhere. Change the file or the converter and run the dry run again until the report is what you want.

### The import and its check

The dry run's last line is the import, with the bundle's revision and the mapping file's: a bundle or a file changed since is refused (`conflict.source_changed`, `conflict.config_changed`), so the import writes exactly what the dry run reported.

```console
$ shipfr import bundle ~/ops/bundle.jsonl --project OPS --apply --source-revision sha256:fc3ae98c1573b38c89fdc73f4026e5b564280d01dedb093da1255bd0931f6289 --config-revision sha256:4b43e94e5f6b747107435d4ac260018be0b9bd53641d136a0d99236073ecff54
Imported from Ops tickets spreadsheet into OPS: 3 issues, 0 milestones, 0 documents, 0 comments.
...
Written   3 files
...
Check that nothing was lost: shipfr import bundle ~/ops/bundle.jsonl --project OPS --verify
$ shipfr import bundle ~/ops/bundle.jsonl --project OPS --verify
...
Records
  KIND   COMPARED  DIFFERING
  issue  3         0

No differences: every issue, milestone, document and comment is what the import makes of the bundle.
```

- **All or nothing.** The import writes under the project's lock and its write journal. A failure part-way undoes every file it wrote.
- **A stopped import resumes.** If the process is killed, the mapping file keeps `origin:` with `started_at` and no `completed_at`. That changed the file, so run the dry run again (it says it resumes) and run the import it prints: it writes only what is missing, and refuses a file changed since it was written.
- **Once.** When it finishes, `origin:` gains `completed_at`, and a second import is refused (`conflict.already_imported`). The dry run then says so too, with when it finished, and prints no import. The mapping file is the record of where the project's records came from.
- **The check** plans the bundle again and compares each record with what the import made of it: any difference (a value, a body byte, a record missing) is `import.differences`, listed by record and field.

Attachments are kept as links on their issue (`attachments: link`), under the namespace.

### Comments

With `comments: write`, the default, each `comment` record becomes a comment file of its issue, written with the issues in the same import (all or nothing, resumed with them) and compared by the check. `comments: skip` writes none, and the dry run lists them as not kept. A bundle with a comment and its reply:

```jsonl
{"kind":"comment","id":"c-1","issue":"r-1","author":"u-1","created_at":"2026-11-02T10:00:00Z","body":{"format":"markdown","text":"Blocked on the mail provider."}}
{"kind":"comment","id":"c-2","issue":"r-1","author":"u-2","created_at":"2026-11-03T09:00:00Z","parent":"c-1","body":{"format":"markdown","text":"Unblocked: the key came."}}
```

The reply becomes `.shipfr/comments/OPS-1-c2.md`, next to OPS-1-c1:

```markdown
---
schema_version: 1
uid: "019b..."
id: "OPS-1-c2"
project_uid: "019a..."
issue_uid: "019b..."
actor: "ben"
via: "import bundle"
created_at: "2026-11-03T09:00:00Z"
reply_to: "019b..."
extensions:
  import:
    source: "ops-sheet"
    id: "c-2"
---
Unblocked: the key came.
```

- **Numbered per issue** from `c1`, in the source's time order: `created_at` (in UTC, whole seconds), then the bundle's order. A comment without `created_at` gets the import's start time, as an issue does.
- **`actor`** is the author through `people`, else the person's handle or name, else the `author` as written; a comment without an author gets the source's name.
- **`reply_to`** is the UID of the comment `parent` names. A `parent` that is no comment of the bundle is reported as unresolved and kept in `extensions.import.parent`.
- **`extensions.import`** keeps the source's name and the record's `id`, so the check finds each comment again.
- **Refused, never dropped:** a comment whose `issue` is no issue of the bundle, one with no text, or one over 64 KiB. The dry run lists each (`import.records_invalid`) and nothing is written.

A mapping file written before comments imported may say `comments: wait`: it is refused with its line (`import.config_invalid`). Change it to `write` or `skip`.

## Importing a spreadsheet or a JSON export

A spreadsheet saved as CSV, or a tracker's JSON export, needs no converter: `shipfr import csv` and `shipfr import json` read the file through the mapping file's `columns` (CSV) or `paths` (JSON), which say what each column or path becomes. Everything after that is the bundle's: the same modes, revisions, dry run, import and check, into an empty project or [one in use](#importing-into-a-project-in-use).

```text
shipfr import csv export.csv --project OPS --init      write .shipfr/imports/csv.md, pre-filled
shipfr import csv export.csv --project OPS --dry-run   report the plan; write nothing
shipfr import csv export.csv --project OPS --apply --source-revision sha256:… --config-revision sha256:…
shipfr import csv export.csv --project OPS --verify    compare every imported record with the file
```

`shipfr import json` takes the same options. The mapping file is `csv.md` or `json.md` unless `--name` names another, and its `namespace` follows that name, so a second sheet imported with `--name` gets records of its own.

### Columns and paths

`--init` lists each column (or JSON path) with how many rows give it and a few sample values, and writes the mapping file with every column it can match by name already mapped and `"?"` for the rest. The samples are printed, never written into the file. For the spreadsheet above:

```text
$ shipfr import csv export.csv --project OPS --init
Wrote .shipfr/imports/csv.md for export.csv into OPS.
...
Columns
  COLUMN      MAPS TO     RECORDS  SAMPLES
  Ticket      key         3        OPS-1 | OPS-2 | OPS-3
  Summary     title       3        Rotate the API keys | Renew the TLS certificate | Move backups to the new bucket, then de…
  Stage       status      3        closed | open | waiting
  Priority    priority    3        P1 | P2
  Owner       assignee    3        asha | ben
  Opened      created_at  3        2026-11-02 | 2026-11-20 | 2026-11-28
  Depends on  blocked_by  2        OPS-1 | OPS-2
  Notes       body        2        Rotated on Monday; the old keys stop wo… | Waiting on storage quota.
...
```

```yaml
source: csv
namespace: csv
delimiter: ","        # ",", ";", "\t" (a tab) or "|"; --init guesses it from the header
list_separator: ","   # what separates labels and blocked_by in one cell
columns:
  "Ticket": "key"
  "Summary": "title"
  "Stage": "status"
  # ...
```

The rest of the file (`statuses`, `priorities`, `people`, `labels`, `fields`, `ids`, `milestones`, `workflow`) is the bundle's, [above](#the-mapping-file).

- **Each column maps to one target:** `id`, `key`, `title`, `status`, `priority`, `type`, `labels`, `assignee`, `created_at`, `updated_at`, `due`, `estimate.points`, `estimate.hours`, `estimate.days`, `parent`, `milestone`, `blocked_by`, `body` or `url`; `field`, a custom field, placed by `fields`; or `skip`.
- **Every column is listed.** One the file has and the mapping file doesn't, or a `"?"`, is `import.config_incomplete`; one listed that the file doesn't have is `import.config_invalid`. `--init` run again writes nothing and lists both.
- **A target comes from one column**, except `labels`, `blocked_by`, `field` and `skip`. `title` and `status` are required.
- **Values:** `labels` and `blocked_by` split on `list_separator` (or are a JSON list); an estimate is a number; a `created_at` or `updated_at` given as a date (`2026-11-02`) is that day at midnight UTC.
- **Records:** each row is one issue. Its ID is the `id` cell, else the `key` cell, else `row-<n>` (lossy `row_id`). A `milestone` cell makes one milestone per name, and an `assignee` cell one person per value, for `people` to map. A `parent` or `blocked_by` that names no row's ID but one row's key is that row.
- **Not read from a file:** comments, attachments and other relations: `comments`, `attachments` and `relations` are refused in the mapping file.

### CSV

The file is read as spreadsheets write it: a header row naming the columns, then one row per issue. A byte order mark is read past, CRLF and LF line ends both work, and a cell in quotes may hold the delimiter, a line break or a quote written as `""`. Blank rows are skipped. Rows are numbered as the spreadsheet numbers them, the header being row 1.

A file that isn't CSV (a quote that never closes, a header with an empty or repeated name, a row with more cells than the header) is `import.source_invalid`, naming the line.

### JSON

The file is an array of objects, or an object holding one: `records` names it by its path (`issues`, `data.items`), and `--init` finds it. Each record's paths are its keys joined with `.`, down to the values: `fields.status.name`. A key holding a `.` or `\` writes it as `\.` or `\\`. A list is one value. A path that names an object (`fields.custom`) covers every path under it, as `field` or `skip`, and keeps that object whole as one custom field.

```yaml
source: json
namespace: json
records: "data.items"
paths:
  "id": "id"
  "key": "key"
  "name": "title"
  "state.name": "status"
  "owner.login": "assignee"
  "custom": "field"
```

`--init` matches a path by its last key, then by the key above it (`state.name` is the status, `owner.login` the assignee).

### A row that can't be imported

A row that can't become a valid issue is refused by its number, with the column that gave the value, and nothing is written (`import.records_invalid`, exit 5):

```text
Refused or invalid records
  OPS-4  issue  row 5
    error   line 5   Row 5, column "Points" (estimate): "two" is not a number. (import.bundle_value)
    error   line 5   Row 5 has no title: its cell in "Summary" is empty. (import.bundle_key_missing)
```

Fix the file and run the dry run again: the file's revision changed, so the import needs the new one.

## Importing Markdown

A folder of Markdown notes, or one Markdown file such as a plan or a TODO list, imports as issues with `shipfr import markdown <path>`: the bundle's modes, revisions, dry run, import and check, through `.shipfr/imports/markdown.md` (or `--name`), into an empty project or [one in use](#importing-into-a-project-in-use) ([ADR 0034](adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#generic-markdown-import-ship-232-call-9)).
The source is only read: nothing in it is ever written, moved or renamed.

```text
shipfr import markdown notes --project OPS --init      write .shipfr/imports/markdown.md, pre-filled
shipfr import markdown notes --project OPS --dry-run   report the plan; write nothing
shipfr import markdown notes --project OPS --apply --source-revision sha256:… --config-revision sha256:…
shipfr import markdown notes --project OPS --verify    compare every imported record with the source
```

### What becomes an issue

`<path>` is a folder or one Markdown file: a name ending in `.md` or `.markdown`, in any case (`NOTES.MD` too). A folder gives every Markdown file under it, sorted by path, and names starting with `.` and what is under them are skipped.
A symbolic link, to a file or a folder and whatever its name, is never followed, and never dropped silently. Neither is an entry that is neither a file nor a folder (a socket or a pipe). Every mode names each on a `Not read` line (`source.skipped` with `--json`), and the dry run and the check list them as the lossy item `unread`. A regular file that is not Markdown (`readme.txt`, an image) is simply not part of the source.
`split` in the mapping file says what one issue is:

| `split` | One issue per | Title | Body | Source ID |
| --- | --- | --- | --- | --- |
| `file` (a folder's default) | file | the key mapped to `title`, else the first heading, else the file name without its extension | the file after its frontmatter and that heading | the key mapped to `id`, else the path in the folder (`auth/rotate-keys.md`) |
| `heading` (one file's default) | heading of `heading_level` (2 unless set) | the heading's text | the section under it, up to the next heading of that level or higher | the key mapped to `id`, else `<file>#<n>`, the heading's place from 1 |
| `task` | top-level task-list item (`- [ ]`, `- [x]`) | the item's first line | its nested lines, unindented | `<file>#<n>`, the item's place from 1 |

- **Bodies keep their text,** less the heading or item marker taken off, the indentation a task item's lines lose, and blank lines at the start and end. Line endings become LF (`\n`), as in every ShipFR file. Links and wiki links in them are never rewritten.
- **Text outside every issue** (before the first heading or task item, or between them) is not imported: the dry run lists it as the lossy item `preamble`, with each file's line count.
- **Keys:** with `split: file`, a file's frontmatter keys, nested ones joined with `.` as JSON paths are (`meta.owner`). With `split: heading`, the `key: value` lines that open a section, before its first blank line, whose key ShipFR knows by name (`Status`, `Labels`, `Assignee`, `Due date`, as `--init` matches columns) or the mapping file's `keys` names. So a first paragraph such as `Note: check a real export first.` stays prose, and a key of your own (`Sprint: 4`) is read once you add it to `keys`. Every line stays in the body either way. With `split: task`, none.
- **Status:** the value of the key mapped to `status`. With no key mapped to it, every record has the word `open`, or with `split: task` the words `unchecked` and `checked`, and `statuses` maps the words. Key lines are optional, so a record without the key mapped to `status` takes the word `open` too, which `--init` maps to the workflow's first state, where a new issue starts. (A CSV row with an empty status cell is still refused.)
- **Links:** a key mapped to `parent` or `blocked_by` names another record by its source ID, and a relative path to another imported file (`parent: ../harden.md`) names that file's issue.

A `TODO.md` such as this one:

```markdown
# TODO

- [ ] Rotate the keys
  Every key, then check.
- [x] Renew the cert
```

`shipfr import markdown TODO.md --init` writes `split: task` for a file with task items and no heading to split at, and maps the words for you: `unchecked` to the workflow's first backlog state (else its first state, where a new issue starts), `checked` to its first done state, and `open` to its first state:

```yaml
source: markdown
namespace: markdown
split: task
heading_level: 2
keys: {}
statuses:
  "unchecked": "todo" # 1 record, the first state
  "checked": "done" # 1 record, the first done state
```

### The keys

`--init` lists each key with how many records give it and a few samples, as it lists a CSV file's columns, and maps the ones it can match by name. `keys` takes the CSV reader's targets (`id`, `key`, `title`, `status`, `priority`, `type`, `labels`, `assignee`, `created_at`, `updated_at`, `due`, `estimate.points`, `estimate.hours`, `estimate.days`, `parent`, `milestone`, `blocked_by`, `url`, `field`, `skip`), but not `body`: the body is the text.

- **Every key found is listed,** and one the mapping file leaves out or marks `"?"` is `import.config_incomplete`, as for a column.
- **Lists:** a frontmatter list is a list; a key line's labels or `blocked_by` are split on commas.
- **Refused for `markdown`,** by name (`import.config_invalid`): `columns`, `paths`, `delimiter`, `list_separator`, `records`, `comments`, `attachments` and `relations`.

### Limits

- A file over `limits.document_bytes` is refused on its own as `limit.exceeded`, listed in the dry run's refused records, and nothing is imported until it is split or the limit raised.
- The files together are bounded by `limits.import_bytes`, and a folder holds at most 10,000 Markdown files (`import.source_invalid`, `reason: "too_many_files"`). Both are checked while listing, before any file is read.
- A file that is not UTF-8, or whose frontmatter can't be read (with `split: file`), is refused on its own.

## Recipes: Linear and Jira

Linear and Jira export CSV, and the CSV reader imports it ([above](#importing-a-spreadsheet-or-a-json-export)). `--init` matches most columns by name; the steps below say what to decide.
The column names and date formats below were not checked against a real export. Check your export's header (`--init` lists every column with samples), map a column by the name it has there, and map `created_at`, `updated_at` or `due` only if its cells hold ISO dates (`2026-12-09` or `2026-12-09T10:15:00Z`); otherwise map it to `field`.

### Linear

Export from Linear's settings (Import/Export, Export CSV), then:

```text
shipfr import csv linear.csv --project ENG --name linear --init
```

| Column | Map to | Why |
| --- | --- | --- |
| `ID` (`ENG-123`) | `key` | the readable ID; `ids: keep` keeps it when it fits the project's key |
| `Title` | `title` | |
| `Description` | `body` | Markdown already |
| `Status` | `status` | then map each status in `statuses` |
| `Priority` | `priority` | `Urgent`, `High`, `Medium` and `Low` match by name; map `No priority` to `null` in `priorities` |
| `Assignee` | `assignee` | then `people` if your handles differ |
| `Labels` | `labels` | one cell, comma-separated |
| `Estimate` | `estimate.points` | |
| `Due Date` | `due` | only if its cells are ISO dates; else `field` |
| `Created`, `Updated` | `created_at`, `updated_at` | only if their cells are ISO dates; else `field` |
| `Parent issue` | `parent` | names the parent's `ID`, which is its key |
| `Project Milestone` | `milestone` | one milestone per name |
| `Team`, `Project`, `Cycle Name` and the rest | `field` or `skip` | `field` keeps a value in the issue's extension |

### Jira

Export from an issue search (Export, Export Excel CSV, all fields). If your export repeats a column's name for a field with several values (`Labels`, `Labels`), note that a CSV header may not repeat a name (`import.source_invalid`): rename the repeats in a spreadsheet (`Labels`, `Labels 2`), or export only the fields you need. Then:

```text
shipfr import csv jira.csv --project OPS --name jira --init
```

| Column | Map to | Why |
| --- | --- | --- |
| `Issue key` (`OPS-12`) | `key` | the readable ID |
| `Issue id` | `id` | the number other columns link by |
| `Summary` | `title` | |
| `Description` | `body` | Jira's wiki markup is kept as written |
| `Status` | `status` | then map each status in `statuses` |
| `Priority` | `priority` | `Highest` and `Lowest` need a value in `priorities` |
| `Issue Type` | `type` | written in lowercase (`Story` is `story`); `types` renames one (`Story` to `feature`) |
| `Assignee` | `assignee` | |
| `Labels`, `Labels 2`, ... | `labels` | several columns may map to `labels` |
| `Parent`, or `Parent id` | `parent` | names the parent's `Issue id` |
| `Custom field (Story Points)` | `estimate.points` | |
| `Created`, `Updated`, `Due date` | `field`, or `created_at`, `updated_at` and `due` | Jira writes dates in its site's own format, often not ISO; map them to the dates only if they are ISO, or once you convert them in a spreadsheet |
| `Sprint`, `Reporter`, the other custom fields | `field` or `skip` | |

Comments, attachments and issue links other than the parent are not read from a CSV file. To bring them, write a converter that makes a [bundle](#the-bundle) from Jira's JSON or XML export.

## Importing into a project in use

A project that already has issues, milestones or comments takes an import as additions only: the import writes new files and never changes or removes one that is there. The same commands do it, for a bundle, a CSV or JSON file, Markdown, and a Backlog.md folder.

- **The dry run says so.** Its Target line reads `in use: 4 issues, 1 milestone, 2 documents, 3 comments (the import adds records only)`, and an "IDs" section lists each record's source ID and the ID it gets.
- **IDs:**
  - A source key that is free is kept. One the project has takes the project's next number, and the source key stays in the extension. With `ids: keep`, `ENG-7` stays `ENG-7` unless the project has `ENG-7`; then it becomes, say, `ENG-12`.
  - A Backlog.md task moves with its subtasks (`task-3` and `task-3.1` become `KEY-12` and `KEY-12.1`).
  - Milestones take the next `m-<n>`. A document whose record ID the project has (`doc-1`, `decision-1`) takes the next free number of its series and keeps its path.
- **Statuses** map onto the project's workflow: `workflow: generate` is refused (`import.config_invalid`), since the project's issues keep the workflow they have. A Backlog.md folder maps its statuses by label onto the project's workflow (the `simple` workflow when none is set), and only the statuses its tasks use need a state.
- **Nothing is written over.** A planned file that is there (an issue, milestone, comment, document or workflow file), or a UID the project already has, is a collision. The dry run lists each one, and the import is refused (`conflict.project_not_empty`).
- **Links** resolve inside the import only. Link an imported issue to one of yours afterwards with a normal edit.
- **The plan's revision.** The dry run's last line carries a third revision, `--plan-revision sha256:…`, for the files it plans:

```text
Import it: shipfr import bundle ~/ops/bundle.jsonl --project OPS --apply --source-revision sha256:… --config-revision sha256:… --plan-revision sha256:…
```

  If the project changes after the dry run so that the plan moves (someone takes a key the import would keep), the import is refused (`conflict.target_changed`) and writes nothing: run the dry run again. Without `--plan-revision` an import still needs an empty project.
- **Once, and resumable.** A second run of the same mapping file, and its dry run, are refused (`conflict.already_imported`). A stopped run resumes from a new dry run: the IDs are chosen as against the project without the import's own records, and a renumbered record the import already wrote keeps its ID, so they come out the same. A resume is refused (`conflict.import_diverged`) when a file it wrote changed or now sits where the plan doesn't put it.
- **The check** compares the import's own records only, found by their UIDs (documents by record ID). A record of yours, made before or after the import, is not a difference.

## What the check reports

Each problem has its line, the record's kind and `id` when it could read them, the key (a path such as `relations[1].target`) and a code:

| Code | Meaning |
| --- | --- |
| `import.bundle_encoding` | The line is not UTF-8, or the file starts with a byte order mark |
| `import.bundle_json` | The line is not one JSON object |
| `import.bundle_header` | The first line is not the header, another line is, or the file is empty |
| `import.bundle_version` | The header's `shipfr_import` is newer than this ShipFR reads; nothing after it is checked |
| `import.bundle_key_missing` | A required key is missing |
| `import.bundle_key_unknown` | A key the schema doesn't name |
| `import.bundle_value` | A value of the wrong type or form: the message says what it must be |
| `import.duplicate_id` | Another record of the same kind has this `id`; the message names its line |
| `import.bundle_unresolved` | A warning: a link names no record of the bundle. The import keeps it and reports it as unresolved. A relation's target that is a path (it holds a `/` or ends in `.md`) is left to the import |

- **Exit 0** with no error (warnings allowed), **exit 5** (`import.bundle_invalid`) with any. Text output prints the first 50 problems; `--json` lists up to 1,000 and counts them all (`errors`, `warnings`, `truncated`).
- A bundle that can't be read (no file there, or a folder without `bundle.jsonl`) is `import.source_invalid` (exit 5), with `details.reason` `missing`, `no_bundle` or `unreadable`.
- A bundle larger than `limits.import_bytes` (64 MiB by default; `shipfr settings set limits.import_bytes 256MiB` raises it) is `limit.exceeded` (exit 5) with `details.limit`, `max` and `size`, and is never read.
- The check reads the bundle and writes nothing: no project is needed, and neither the bundle nor any project changes.
- The JSON data is `BundleCheck`: `bundle` (`path`, `revision`, `lines`, `files`), `source` (the header's), `counts` per kind, `problems`, `errors`, `warnings`, `truncated` and `valid` ([the output contract](../packages/cli/docs/output.md#checking-an-import-bundle)).

The `revision` is a SHA-256 over `bundle.jsonl` and every file under `files/`: the import will refuse to apply a bundle that changed since its dry run.

## Exporting a project

`shipfr export bundle` writes a ShipFR project as an import bundle: another tool reads its records, and another ShipFR imports it with the steps above and finds no differences.
It reads the project and writes nothing in it, and the same project gives the same bytes, so two exports can be diffed.

```console
$ shipfr export bundle --output ~/out/atlas.jsonl
Exported ATL  Atlas to ~/out/atlas.jsonl: 2 issues, 1 milestone, 1 document, 1 person, 1 comment.

Bundle  ~/out/atlas.jsonl  7 lines  1509 bytes  sha256:bb62cf75c55d

Not held in the bundle
  workflow          1 record   the default workflow
    The header keeps each workflow state's slug and category; the workflow's name, labels, transitions and other rules are not in the bundle.
  uid               5 records  m-1, docs/guide.md, ATL-1, ATL-2, ATL-1-c1
    Records are named by their readable IDs; an import gives them new UIDs.
  fields            2 records  m-1, ATL-2
    Keys the bundle has no place for (blocked, rank, extensions and others) are in `fields`; an import keeps them as extension values, not as those keys.
  comment_detail    1 record   ATL-1-c1
    A comment's agent, via, session and extensions have no place in a comment record.
  project_settings  2 records  mount docs, mount decisions
    The project's description, documentation mounts and repository bindings are not in the bundle; an import needs the same mounts for its documents.

Nothing in the project was written. Check it: shipfr import check ~/out/atlas.jsonl
```

The revision is a SHA-256 over the bundle's bytes; `import check` reports another, which also covers a `files/` folder beside the bundle.
Without `--output` the bundle alone goes to standard output (`shipfr export bundle > bundle.jsonl`) and the summary to standard error. `--json` with `--output` gives the summary as data ([the output contract](../packages/cli/docs/output.md#exporting-a-bundle)).

What each record holds:

- **The header:** `source.name` is the project key in lowercase, `source.title` its name; `statuses` are the workflow's states, each its slug and category, in order; `priorities` are ShipFR's four.
- **People:** every assignee and comment author, `id` and `handle` the name as written.
- **Milestones:** `id` (`m-2`), title, status, due and body; `created_at` and `extensions` in `fields`.
- **Documents:** every document the project's mounts list, by path. `id` is its record ID (`decision-1`), else its path; `path` is the mount's key and the path inside it; `series_id`, `status`, `date`, `updated_at` (the file's modification time) and body. Other frontmatter keys go in `fields`, and so does a `date` that is a timestamp, since the bundle's `date` is a date.
- **Issues:** `id` and `key` the readable ID, title, status (the state's slug), priority, type, labels, assignee, `delegate`, `created_at`, `updated_at` (the file's modification time), due, estimate, parent and milestone.
  `relations` are each `blocked_by` (the blocker's `id`) and each `documents` link (the document's `id`, else its path). The body is Markdown.
  `criteria` and `done_criteria` are the acceptance criteria and Definition of Done as items, taken out of the body only when an import puts them back byte for byte; otherwise they stay in the body.
  Keys the bundle has no place for (`blocked` and its reason, `rank`, `extensions`, keys ShipFR doesn't know) go in `fields` under their own names.
- **Comments:** `id` (`ATL-1-c2`), issue, author, `created_at`, body and `parent`, the comment it answers.

A record is named by its readable ID; one whose readable ID another record of its kind shares is named by its UID instead.

**What the bundle can't hold** is listed by the summary (`not_held`), never dropped silently: the workflow beyond each state's slug and category, record UIDs, keys kept in `fields`, criteria left in the body, links to records outside the bundle (another project's issue, a missing document), a comment's agent, via and session, comments whose issue isn't exported, executions and claims, the project's description, mounts and repository bindings, files in a mount that aren't documents, and invalid files (left out, by path).

To import an export into another project, give that project the same documentation mounts first (`shipfr doc mount docs`): a document goes into the mount its path names.
An import keeps a readable key only when it fits the project, as `<KEY>-<n>`; any other key, a dotted one such as `ATL-1.1` included, takes the project's next number and stays in the extension. Milestones are numbered from `m-1` in the bundle's order.

## Exporting an archive

`shipfr export archive` writes the project's files, exactly as they are on disk, into one zip with a manifest, to move the project to another machine or keep a copy ([ADR 0025](adr/0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)).
Where a bundle holds records another tool reads, the archive holds the files themselves: nothing is converted, so nothing is lost.

```console
$ shipfr export archive --output ~/out/atlas.zip
Exported ATL  Atlas to ~/out/atlas.zip: 2 issues, 1 milestone, 1 comment, 2 documents, 1 image.

Archive  ~/out/atlas.zip  4585 bytes  8 files of 1281 bytes  sha256:572c9255b22a
Folder   atlas/, with the manifest shipfr-export.json

Left out: claims, search_index, activity, machine_paths, locks_and_journal, service, git, other_mount_files, bound_repository_documents (shipfr-export.json says why).

Nothing in the project was written. Unpack it anywhere and register it: unzip atlas.zip && cd atlas && shipfr project add
```

Without `--output` it writes `<project folder>.zip` in the current folder. It never replaces a file (`export.exists`), and writes nothing in the project.

**What it holds,** byte for byte, under one folder named after the project's folder:

- every file under `.shipfr/`: the descriptor, issues, milestones, workflows, comments, executions and import configs, valid or not, except names starting with `.` (editor and temporary files);
- every document the mounts list, as `shipfr doc list` finds them;
- images in folder mounts (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, each at most `limits.image_bytes`, 10 MiB by default), so a document's pictures travel with it;
- images an issue's body shows from inside the project folder, by the same rules, so an issue's pictures travel too (one outside the project folder, through a link or not, is listed as skipped);
- `shipfr-export.json`, the manifest, beside `.shipfr/`.

**What it leaves out** is this machine's state, listed in the manifest with why: claims and executions' leases, the search index, activity, where the project and its bound repositories are on this machine, locks and the write journal, the local service's files, Git history, other files in the mounts, and documents in bound repositories.
A symbolic link is never followed out of the project or archived; it is listed as skipped, as is a file over `limits.asset_bytes` (64 MiB by default; an image over `limits.image_bytes`), a pipe or a file that can't be read.

**The manifest,** `shipfr-export.json`, names the project and every file:

```json
{
  "shipfr_export": 1,
  "format": "archive",
  "shipfr_version": "0.11.0-pre.7",
  "project": { "uid": "019b3fa1-2ce8-7000-8000-000000000001", "key": "ATL", "name": "Atlas" },
  "root": "atlas",
  "revision": "sha256:572c9255b22a...",
  "files": [
    { "path": ".shipfr/comments/ATL-1-c1.md", "role": "comment", "size": 264, "sha256": "f45e0018..." },
    { "path": ".shipfr/project.md", "role": "descriptor", "size": 213, "sha256": "..." },
    { "path": "docs/guide.md", "role": "document", "size": 44, "sha256": "..." }
  ],
  "skipped": [],
  "left_out": [
    { "what": "claims", "why": "Claims, executions' leases and holder tokens are this machine's runtime state (runtime.sqlite); an unpacked project starts with none." }
  ]
}
```

Each file's `sha256` is the digest of its bytes, so `sha256sum` (or `shasum -a 256` on macOS) checks an unpacked file, and ShipFR's revision of the file is `sha256:` and that digest.
The manifest has no time in it, so the same files give the same archive. `shipfr_export` stays `1` while keys are only added.

**A file changed while exporting** stops the export with `export.changed` and no archive: every file is read twice and the files are listed again, so the archive holds one moment's bytes. Run it again once nothing is writing.

**Unpacking it** with any zip tool (Windows Explorer, macOS Finder, `unzip`, `tar -xf` on macOS and Windows) gives a project folder. Run `shipfr project add` in it: the project has the same UID, issues, documents and revisions, and starts with no claims.
Modification times come back to the second. On the machine that still has the original registered, `project add` asks whether the copy is another checkout of it or a fork ([a second copy of a project](guide.md#a-second-copy-of-a-project)); `shipfr project relocate` in the copy moves the registration to it instead.
Bind its repositories again with `shipfr project bind`.

**To carry the working state too,** the claims, executions and the key that seals approvals, use `shipfr backup create` and `shipfr backup restore` instead: a backup is this archive plus that state, restored with a report of what it kept ([back up, restore and upgrade](guide.md#back-up-restore-and-upgrade)).
