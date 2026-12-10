# The conformance corpus

Small projects with the result every reader of [ShipFR project format 1](../README.md) must give, and edit cases with the bytes every editor must produce.

| Path | Holds |
| --- | --- |
| `cases/<group>/<name>/project/` | A small project: `.shipfr/` and, when the case needs them, mounted documents |
| `cases/<group>/<name>/expected.json` | The result a reader must give for it |
| `edits/<name>/before.md` | A file before an edit |
| `edits/<name>/edit.json` | The edit |
| `edits/<name>/after.md` | The exact bytes after it |

The folder is byte-exact: read each file's bytes as they are, and keep a checkout from converting line endings.

- **How to run it,** in any language, and what `expected.json` and `edit.json` hold: [conformance](../conformance.md).
- **ShipFR's answer** on any folder: `shipfr project check <folder> --json`.
- **ShipFR runs every case** in its checks: the `conformance*.test.ts` of `packages/core`, `store` and `markdown`.
