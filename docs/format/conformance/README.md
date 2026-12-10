# The conformance corpus

Small projects with the result every reader of [ShipFR project format 1](../README.md) must give, and edit cases with the bytes every editor must produce.
ShipFR runs every case in its checks: projects in memory (`packages/core/test/conformance.test.ts`) and through its file readers (`packages/store/test/conformance-store.test.ts`), edit cases in `packages/markdown/test/conformance-edits.test.ts`.

## Layout

| Path | Holds |
| --- | --- |
| `cases/<group>/<name>/project/` | A small project: `.shipfr/` and, when the case needs them, mounted documents |
| `cases/<group>/<name>/expected.json` | The result a reader must give for it |
| `edits/<name>/before.md` | A file before an edit |
| `edits/<name>/edit.json` | The edit ([below](#editjson)) |
| `edits/<name>/after.md` | The exact bytes after it |

The groups are `valid`, `invalid`, `identity`, `links`, `versions` and `workflows`.
Every file is under 4096 bytes, and the folder is byte-exact: read each file's bytes as they are.

## expected.json

```json
{
	"files": {
		".shipfr/issues/ATL-1-plan-a-weekend-trip.md": {
			"valid": false,
			"diagnostics": [
				{ "code": "validation.missing_key", "severity": "error", "key": "title" }
			]
		}
	}
}
```

- **`files`** lists, by path from the project root, every file the format gives a kind. A name a reader skips (a dotfile, another extension, a subfolder of a record folder, a reserved folder, a file no mount lists) is not listed.
- **`valid`** is false when the file has an error, but `workflow.invalid`, which is about the project and leaves the descriptor valid. A file with a newer `schema_version` and no error is valid, with its `schema.unsupported` warning.
- **`diagnostics`** each have a `code`, a `severity`, and a `key` when the diagnostic is about one top-level key. A diagnostic about a body, such as a link in it, has no key.
- **No other key** is allowed: a runner refuses one rather than ignore it.

## Running the project cases

For each case, read `project/` as a project and compare with `expected.json`:

1. Report exactly the files `files` lists: none missing, none more.
2. Give each file the validity listed.
3. Give each file every listed error and warning, by code, severity and key, and no other error or warning. The order doesn't matter, and the same diagnostic listed twice must be given twice.
4. Give each listed note. A reader may give notes the case doesn't list.

Messages and line numbers are never compared. A warning of a reader's own, such as ShipFR's `content.secret_suspected`, is not part of the format: no case triggers one, and a reader leaves it out.

To compare your reader with ShipFR on any folder, a case's `project/` included, run `shipfr project check <folder> --json`: its `files` (in `data`, or in `error.details` when a file has an error) is ShipFR's answer, with messages and lines beside the compared fields ([output](../../../packages/cli/docs/output.md#checking-a-projects-files)).

## edit.json

One edit, as ShipFR's `@shipfr/markdown` takes it (`editSource`), without a revision. Its keys, nested ones too, are exactly these:

```json
{ "fields": [{ "key": "due", "value": "2027-01-31", "quote": true }] }
```

- **`fields`** sets keys, in order: `key`, and `value` (a string, number, boolean, list, mapping, or `null` to clear). A missing key is inserted. `quote: true` double-quotes a string only where the key is inserted or its old value reads as null.
- **`body`** replaces everything after the closing `---` line.
- **`lines`** edits body lines: line 0 is the one after the closing `---` line, and columns count UTF-16 code units. Each has a `kind`: `splice` (`line`, `start`, `end`, `text`), `insert` (`before`, `lines`) or `replace` (`from`, `to`, `lines`); `end` and `to` are exclusive.
- **`section`** writes to a [section](../files.md#sections): `mode` (`append` an entry or `set` the text), `names` (tried in order), `heading` (for a missing section) and `lines`. `set` replaces the text after the heading; `append` adds after the last line that isn't blank; a missing section goes at the body's end. A blank line goes before the new lines, and before a heading that follows.

`fields` comes with at most one of the others. New lines take the file's line break.

## Running the edit cases

Apply each `edits/<name>/edit.json` to its `before.md` and compare the result with `after.md`, byte for byte.
