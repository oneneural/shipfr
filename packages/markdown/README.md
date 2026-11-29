# @shipfr/markdown

Reads ShipFR's Markdown files (YAML frontmatter and a body: project descriptors and issues) and makes targeted edits that leave every other byte of the file as it was. It sets or clears top-level single values, such as an issue's title, status, priority, assignee and due date, guarded by the revision the caller read, and writes new files.

## Interface

- `parseSource(bytes)`: the revision, the frontmatter as data, each top-level key's line (`keyLines`) and the `body` after the closing `---` line, or diagnostics (code, severity, message, line) for a file it can't read. The result is `ParsedSource` from `@shipfr/contracts`.
- `parseIssue(bytes)`: the same, plus the top-level `status`.
- `formatNewFile(entries, body)`: a new file nobody has edited yet (UTF-8, no BOM, LF, final newline), strings plain when they read back the same and double-quoted otherwise or when asked. It checks that the file reads back as its entries. Used by `project add --init`; it never rewrites an existing file.
- `setFields(bytes, { fields: [{ key, value, quote? }], expectedRevision })`: sets each key to its string, or clears it with `null`, in one splice: the new bytes and revision, the keys it changed, or a typed error: `conflict.stale_revision` (with the current revision), `malformed`, `refused` (both with diagnostics) or `invalid_input`.
- `revisionOf(bytes)`: `sha256:` and the hex SHA-256 of the exact bytes.

What is preserved, edited and refused, and the diagnostic codes, are in [docs/editing-profile.md](docs/editing-profile.md). The codes themselves are types in `@shipfr/contracts`.

## Owns, and never

- **Owns:** finding frontmatter, parsing it safely, revisions, and splicing a change into the original bytes.
- **Never:** reads or writes files (the store does, later), re-serialises YAML or Markdown, rewrites the body, or "fixes" a file it doesn't understand.

## Test

`pnpm exec vitest run --project markdown` from the repo root. Fixtures in `test/fixtures/` are byte-exact; each editable one has a hand-checked `.expected.md`. To add one, add the fixture and its case in `test/cases.ts`, run once with `SHIPFR_UPDATE_GOLDEN=1` to write the missing golden file, and read its diff against the fixture before committing.

`test/fixtures/format-v1/` holds the complete examples of [file format v1](../../docs/adr/0001-file-format-v1.md). `test/format-v1.test.ts` keeps them byte-equal to the examples shown in the ADR, so change both together.
