# @shipfr/markdown

## What it is

Reads ShipFR's Markdown files (YAML frontmatter and a body) and makes targeted edits that leave every other byte of the file as it was. An edit is guarded by the revision the caller read. It also writes new files, reads links and wiki links, and renders the context pack.

## How it fits

- **Uses** `@shipfr/contracts`, `yaml` and mdast. **Used by** `core` and `store`, and by `apps/web` through `@shipfr/markdown/wiki-links` alone, which imports nothing at runtime but the contracts.
- **Owns** finding frontmatter, parsing it safely, revisions, and splicing a change into the original bytes.
- **Never** reads or writes files (the store does), re-serialises YAML or Markdown, changes the body unless asked to replace it, or "fixes" a file it doesn't understand.

## Use

```ts
import { editSource, parseSource } from "@shipfr/markdown";

const source = parseSource(bytes); // the revision, the frontmatter as data, the body, or diagnostics
const result = editSource(bytes, {
	fields: [{ key: "status", value: "in_progress" }],
	expectedRevision: source.revision,
}); // the new bytes and revision, or a typed error such as `conflict.stale_revision`
```

Every function: [docs/interface.md](docs/interface.md). What an edit preserves, changes and refuses: [docs/editing-profile.md](docs/editing-profile.md).

## Develop and test

From the repo root:

```bash
pnpm install && pnpm build                     # a package's tests read the others' built code
pnpm exec vitest run --project markdown
pnpm --filter @shipfr/markdown typecheck
```

Fixtures in `test/fixtures/` are byte-exact: never let an editor or formatter touch them. How to add one, and which hold an ADR's examples: [docs/testing.md](docs/testing.md).

## Links

- [docs/editing-profile.md](docs/editing-profile.md): what is preserved, edited and refused, and the diagnostic codes.
- [docs/interface.md](docs/interface.md): each function and what it answers.
- [docs/testing.md](docs/testing.md): the fixtures and golden files.
- [The file format](../../docs/format/README.md).
