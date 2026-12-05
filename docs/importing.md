# Importing from any tracker

ShipFR imports from a tracker it doesn't know through one file, the **import bundle**: you (or your coding agent) write a short converter that turns the tracker's export into a bundle, check it with `shipfr import check`, and import it.
ShipFR never runs your converter and never opens the network: the bundle is the snapshot every later step reads ([ADR 0019](adr/0019-importing-from-any-source.md)).

Today ShipFR publishes the bundle's schema and checks a bundle against it. Importing a bundle into a project, with a dry run, a mapping file kept in the project and a check that nothing was lost, comes next; a Backlog.md folder imports already ([the guide](guide.md#importing-from-backlogmd)).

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
| `issue` | `kind`, `id`, `title`, `status` | `key` (the readable ID, `ENG-123`), `priority`, `type`, `labels`, `assignee`, `created_at`, `updated_at`, `due`, `estimate` (`value` above 0, `unit` `points`, `hours` or `days`), `parent` (or null), `milestone`, `relations` (each `type` and `target`), `body`, `criteria` and `done_criteria` (each `text` and `checked`), `fields`, `url`, `archived` |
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
Ticket,Summary,Stage,Owner,Opened,Depends on,Notes
OPS-1,Rotate the API keys,closed,asha,2026-11-02,,"Rotated on Monday; the old keys stop working on Friday."
OPS-2,Renew the TLS certificate,open,ben,2026-11-20,OPS-1,
OPS-3,"Move backups to the new bucket, then delete the old one",waiting,asha,2026-11-28,OPS-2,Waiting on storage quota.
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
Bundle   ~/ops/bundle.jsonl  6 lines  0 files in files/  sha256:9dbd02a93f2e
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
- A bundle that can't be read (no file there, a folder without `bundle.jsonl`, or larger than 64 MiB) is `import.source_invalid` (exit 5), with `details.reason` `missing`, `no_bundle`, `too_large` or `unreadable`.
- The check reads the bundle and writes nothing: no project is needed, and neither the bundle nor any project changes.
- The JSON data is `BundleCheck`: `bundle` (`path`, `revision`, `lines`, `files`), `source` (the header's), `counts` per kind, `problems`, `errors`, `warnings`, `truncated` and `valid` ([the output contract](../packages/cli/docs/output.md#checking-an-import-bundle)).

The `revision` is a SHA-256 over `bundle.jsonl` and every file under `files/`: the import will refuse to apply a bundle that changed since its dry run.
