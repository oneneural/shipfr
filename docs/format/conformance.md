# Conformance

How a tool shows it reads, writes and edits ShipFR project format 1 as ShipFR does: the three classes, the corpus every class is tested with, and how any tool runs it.
This page is enough to write a runner, in any language.

## Classes

A tool conforms in one or more of three classes:

| Class | Must |
| --- | --- |
| Reader | Give every project case's expected files, each file's validity, and its errors and warnings, each with its code, severity and key, and its listed notes ([running the project cases](#running-the-project-cases)) |
| Writer | Write files that a conforming reader, such as `shipfr project check`, finds no error in |
| Editor | Give every edit case's exact bytes ([running the edit cases](#running-the-edit-cases)), and keep unknown keys, `extensions`, YAML comments and bodies byte for byte in every edit it makes |

ShipFR is all three, and runs the whole corpus in every check of its own code.
An editor that reformats YAML or rewrites a body doesn't conform, whatever its output means: keeping the person's bytes is the format's promise ([files](files.md#editing-a-file)).

## The corpus

The corpus is [`docs/format/conformance/`](conformance/README.md), plain files and JSON:

| Path | Holds |
| --- | --- |
| `cases/<group>/<name>/project/` | A small project: `.shipfr/` and, when the case needs them, mounted documents |
| `cases/<group>/<name>/expected.json` | The result a reader must give for it |
| `edits/<name>/before.md` | A file before an edit |
| `edits/<name>/edit.json` | The edit |
| `edits/<name>/after.md` | The exact bytes after it |

- **Groups:** `valid`, `invalid`, `identity`, `links`, `versions` and `workflows`. Every file kind has a valid and an invalid case.
- **Bytes:** the folder is byte-exact. Read each file's bytes as they are: a case may hold CRLF line breaks, a byte order mark, or a file that isn't UTF-8 on purpose. A checkout must not convert line endings (the repository's `.gitattributes` marks the folder `-text`).
- **Size:** every file is under 4096 bytes, the lowest size limit a reader may set ([files](files.md#reading-a-file)), so no case depends on one.
- **Machines:** no case depends on a clock, a machine, a network or ShipFR's data folder. A case holds no seal a reader could verify.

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

- **`files`** lists, by path from the project root with `/` between segments, every file the format gives a kind: the descriptor, each `.md` file directly in one of the folders [layout](layout.md#the-folders) names, and each document of a mount ([documents](documents.md#what-a-mount-holds)).
  It lists none of what a reader skips: a name starting with `.`, another extension, a subfolder of a record folder, a reserved folder, a file no mount holds, or a listed Markdown file that isn't a document ([documents](documents.md#what-a-reader-skips)).
- **`valid`** is false when the file has an error other than `workflow.invalid`, which is about the project and leaves the descriptor valid ([severity and validity](README.md#severity-and-validity)). A file with a newer `schema_version` and no error is valid, with its `schema.unsupported` warning.
- **`diagnostics`** each have a `code`, a `severity` (`error`, `warning` or `note`), and a `key` when the diagnostic is about one top-level key. A diagnostic about a body, such as a link in it, or about the file as a whole, has no key. The Key column of the [diagnostics](README.md#diagnostics) table gives each code's key, cross-file ones included.
- **No other key** is allowed, at any level: a runner refuses one rather than ignore it.

## Running the project cases

For each case, read `cases/<group>/<name>/project/` as a project, and compare with its `expected.json`:

1. **Files:** report exactly the files `files` lists, none missing and none more.
2. **Validity:** give each file the `valid` listed.
3. **Errors and warnings:** give each file every listed error and warning, matched by code, severity and key (a missing `key` matches only a diagnostic with no key), and no other error or warning. The order doesn't matter. A diagnostic listed twice must be given twice.
4. **Notes:** give each listed note. A reader may give notes the case doesn't list.

A case passes when every file passes all four. Messages, line and column numbers, and the order of diagnostics are never compared.
A diagnostic of a reader's own is one whose code the [diagnostics](README.md#diagnostics) table doesn't list, such as ShipFR's `content.secret_suspected`. It is outside the format: no case triggers one, and a runner leaves it out before it compares. A runner that reads only the format's codes needs no such step.

## edit.json

One edit, as ShipFR's `@shipfr/markdown` takes it (`editSource`), without a revision. Its keys, nested ones too, are exactly these:

```json
{ "fields": [{ "key": "due", "value": "2027-01-31", "quote": true }] }
```

- **`fields`** sets top-level keys, in order: each `key`, and `value` (a string, number, boolean, list, mapping, or `null` to clear). A missing key is inserted. `quote: true` double-quotes a string only where the key is inserted or its old value reads as null.
- **`body`** replaces everything after the closing `---` line.
- **`lines`** edits body lines: line 0 is the one after the closing `---` line, and columns count UTF-16 code units. Each has a `kind`: `splice` (`line`, `start`, `end`, `text`), `insert` (`before`, `lines`) or `replace` (`from`, `to`, `lines`); `end` and `to` are exclusive.
- **`section`** writes to a [section](files.md#sections): `mode` (`append` an entry or `set` the text), `names` (tried in order), `heading` (for a missing section) and `lines`. `set` replaces the text after the heading, and the blank lines around that text stay; `append` adds after the last line that isn't blank; a missing section goes at the body's end. Where a section had no text, or its lines are added, a blank line goes before the new lines, and before a heading that follows.

`fields` comes with at most one of the others. New lines take the file's line break.
What each edit may change, and what it must keep, is the [editing](files.md#editing-a-file) part of the files page.

## Running the edit cases

Apply each `edits/<name>/edit.json` to its `before.md`, and compare the result with `after.md`, byte for byte. A case passes when every byte is the same.

## ShipFR's answer

`shipfr project check <folder> --json` gives ShipFR's reader's answer for any folder, a case's `project/` among them, and writes nothing. An author can run it on their own tool's output, or diff it with their reader's answer on a case.

- **The envelope:** with no error, `ok` is true and the files are in `data.files`; with any error, the exit code is 5, `ok` is false, `error.code` is `validation.failed` and the files are in `error.details.files`. A folder with no descriptor is `not_found.project`, exit 3.
- **Each file** is `{ path, kind, state, diagnostics }`. `path` is from the project root. `kind` is the file kind, as the [schemas](schemas/README.md) name them. `state` is `valid`, `newer` (valid, with a newer `schema_version`) or `invalid`, so `valid` in `expected.json` is `state != "invalid"`.
- **Each diagnostic** has the `code`, `severity` and `key` of `expected.json`, plus a `message` and a `line`, which a runner drops.

ShipFR's own runners are `packages/core/test/conformance.test.ts` (every project case, through the function `project check` uses), `packages/store/test/conformance-store.test.ts` (the cases through its file readers) and `packages/markdown/test/conformance-edits.test.ts` (every edit case).

## The schemas are a necessary check

Each file kind's frontmatter has a JSON Schema in [`schemas/`](schemas/README.md).

- **A file that fails its schema is invalid,** and a conforming reader gives it an error.
- **A file that passes may still be invalid:** the rules that compare files, a status against its workflow, a cycle's `ends` against its `starts`, and a body's rules need the spec's pages. The corpus covers them.
- So a reader built on the schemas alone does not conform, and a writer should run both its schema and a reader.

## Changes to the corpus

The corpus changes with the format: a pull request that changes a rule changes the spec, its schema and the corpus together, and is a dated entry in [changes](changes.md) when other tools must follow it.
A new case that only pins what the spec already says is no format change.
