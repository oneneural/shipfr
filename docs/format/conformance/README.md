# The conformance corpus

Small projects with the result every reader of [ShipFR project format 1](../README.md) must give.
ShipFR runs every case in its own checks: in memory (`packages/core/test/conformance.test.ts`), and through its own file readers (`packages/store/test/conformance-store.test.ts`).

## Layout

| Path | Holds |
| --- | --- |
| `cases/<group>/<name>/project/` | A small project: `.shipfr/` and, when the case needs them, mounted documents |
| `cases/<group>/<name>/expected.json` | The result a reader must give for it |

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
- **No other key** is part of the shape: a runner refuses an expected.json with one, rather than ignore it.

## Running it

For each case, read `project/` as a project and compare with `expected.json`:

1. Report exactly the files `files` lists: none missing, none more.
2. Give each file the validity listed.
3. Give each file every listed error and warning, by code, severity and key, and no other error or warning. The order doesn't matter, and the same diagnostic listed twice must be given twice.
4. Give each listed note. A reader may give notes the case doesn't list.

Messages and line numbers are informative and never compared. A warning of a reader's own, such as ShipFR's `content.secret_suspected`, is not part of the format: no case triggers one, and a reader leaves it out of the comparison.
