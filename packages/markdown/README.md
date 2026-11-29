# @shipfr/markdown

Reads issue files (YAML frontmatter and a Markdown body) and makes targeted edits that leave every other byte of the file as it was. Today it does one edit: set an issue's `status`, guarded by the revision the caller read.

## Interface

- `parseIssue(bytes)`: the revision, the frontmatter as data and the top-level `status`, or diagnostics (code, message, line) for a file it can't read.
- `setStatus(bytes, { status, expectedRevision })`: the new bytes and revision, or a typed error: `conflict.stale_revision` (with the current revision), `malformed`, `refused` (both with diagnostics) or `invalid_input`.
- `revisionOf(bytes)`: `sha256:` and the hex SHA-256 of the exact bytes.

What is preserved, edited and refused, and the diagnostic codes, are in [docs/editing-profile.md](docs/editing-profile.md).

## Owns, and never

- **Owns:** finding frontmatter, parsing it safely, revisions, and splicing a change into the original bytes.
- **Never:** reads or writes files (the store does, later), re-serialises YAML or Markdown, rewrites the body, or "fixes" a file it doesn't understand.

## Test

`pnpm exec vitest run --project markdown` from the repo root. Fixtures in `test/fixtures/` are byte-exact; each editable one has a hand-checked `.expected.md`. To add one, add the fixture and its case in `test/cases.ts`, run once with `SHIPFR_UPDATE_GOLDEN=1` to write the missing golden file, and read its diff against the fixture before committing.

`test/fixtures/format-v1/` holds the complete examples of [file format v1](../../docs/adr/0001-file-format-v1.md). `test/format-v1.test.ts` keeps them byte-equal to the examples shown in the ADR, so change both together.
