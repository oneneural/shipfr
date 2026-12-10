# @shipfr/markdown

Reads ShipFR's Markdown files (YAML frontmatter and a body: project descriptors and issues) and makes targeted edits that leave every other byte of the file as it was.
It sets or clears top-level values (single values such as an issue's title, status, priority, assignee and due date, lists such as labels, mappings such as the estimate) and replaces the body, guarded by the revision the caller read, and writes new files.

## Interface

- `parseSource(bytes)`: the revision, the frontmatter as data, each top-level key's line (`keyLines`) and the `body` after the closing `---` line, or diagnostics (code, severity, message, line) for a file it can't read. The result is `ParsedSource` from `@shipfr/contracts`.
- `parseIssue(bytes)`: the same, plus the top-level `status`.
- `formatNewFile(entries, body)`: a new file nobody has edited yet (UTF-8, no BOM, LF, final newline), strings plain when they read back the same and are not a YAML 1.1 boolean (`yes`, `no`, `on`...), double-quoted otherwise or when asked.
  Lists are written as block lists and mappings as block mappings, as in ADR 0001's example, nested to any depth (`extensions`); a list or mapping with `quote` has every string in it double-quoted; the body's CRLF becomes LF.
  It checks that the file reads back as its entries and body.
  Used by `project add --init`, `issue create` and the Backlog.md import's plan; it never rewrites an existing file.
- `editSource(bytes, { fields: [{ key, value, quote? }], body?, expectedRevision })`: sets each key to a string, a number, a list of strings or a mapping of scalars, or clears it with `null`, and replaces the body if given, in one splice:
  the new bytes and revision, the keys it changed and the body as written, or a typed error: `conflict.stale_revision` (with the current revision), `malformed`, `refused` (both with diagnostics) or `invalid_input`.
- `editListItems(bytes, { key, append?, removeAt?, expectedRevision })`: adds or removes one whole item of a top-level block list of block mappings (the descriptor's `documentation`), in one splice, with the same results as `editSource`.
- `parseDocument(bytes, fileName)`: any Markdown file read as a document: its revision, optional frontmatter, body, title (`title_from`: the frontmatter's `title`, the first `#` heading, or the file name) and diagnostics; or `not_markdown` for NUL or invalid UTF-8.
- `documentRevision(bytes)`: the revision `parseDocument` would give, or null where it gives `not_markdown`, without parsing: for comparing a document with what was seen of it.
- `plainText(body)`: a body's text without its Markdown syntax, for search's index and snippets: heading marks, emphasis, link targets (the text stays), images (the alt text stays), code fences and backticks (the code stays), list markers and task boxes, quote marks, table pipes, HTML tags and link definitions go, escapes and entities are read.
  Each line of text stays a line, and each heading comes with its `[at, end)` place in the text and its depth. It reads line by line rather than through a full parse, so indexing stays fast ([ADR 0011](../../docs/adr/0011-search-through-a-rebuildable-index.md#2026-12-05-plain-snippets-headings-and-ranking-ship-3111)).
- `readHeadings(body)` and `openFence(body)`: a body's top-level ATX and setext headings (level, plain text, `[start, end)` and lines; none in code, quotes, lists or HTML), and the line of a top-level code fence never closed, for appending under a heading ([ADR 0027](../../docs/adr/0027-connected-documents.md#append-under-a-heading)).
- `readEntryText(text)`: text an agent sends for an execution entry, split at level-3 headings outside code fences into its text and fields, with the ATX headings, setext underlines and unclosed fence it holds and their lines, for core's checks.
- `readExecutionBody(body)`, `formatExecutionEntry(entry)` and `appendExecutionEntry(bytes, { entry, end? })`:
  an execution file's entries (ADR 0014) read from its body, one entry formatted, and the bytes with one entry appended after the last byte (and, with `end`, `ended_at` and `outcome` inserted before the closing `---`).
  The store writes them ([editing profile](docs/editing-profile.md#execution-files)).
- `entrySource(body, line)`: one execution entry as written, from its heading to the next level-1 or level-2 heading outside code fences, for the context pack's last handoff.
- `renderContextPack(parts)`: the context pack of [ADR 0015](../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#the-context-pack) from the parts core gathered:
  fills the budget in the ADR's order (the required parts, then the handoff, each prerequisite, each document row, the repositories, the body, the project's instructions file, the comments, each document's text), cuts a text at a line keeping at least 512 bytes or leaves it out, and renders the header, the left-out list and the sections.
  It returns the Markdown, its size, the pack revision (SHA-256 of the content) and what was left out or cut, or the bytes the required parts need.
  `contextText` (LF line endings, blank lines trimmed at the ends), `fenceFor` (a backtick fence longer than any run that starts a line) and `capText` (whole lines within a byte count) are its text rules.
- `backlogBody(body, { demote })`: a Backlog.md body as ADR 0017 imports it: the section marker lines removed, `#n` criteria as `AC-n` and `DOD-n`, headings inside a marked section down one level (fenced code left alone), CRLF kept.
  A section holding a level-1 heading moves down two levels and is named in `downTwo`; a heading that would go past level 6 is listed in `unmovable` with its line.
- `backlogMarkers(body)` and `restoreBacklogBody(body, markers, { demote })`: the reverse, for the import's check: the marker lines put back at the source's positions, `AC-n` and `DOD-n` back to `#n`, headings back up a level (two in the sections `downTwo` names).
- `addExtensionNamespace(bytes, { namespace, value, quote, expectedRevision })` and `insertNestedKey(bytes, { path, after, key, value, quote, expectedRevision })`:
  insert a namespace under `extensions`, or one key after another in a nested block mapping, every other byte kept and the result read back before it is returned; the import's origin and its `completed_at`.
- `parseYamlFile(bytes)`: a whole YAML file (Backlog.md's `config.yml`) parsed with the same safe options as frontmatter, or its diagnostics.
- `revisionOf(bytes)`: `sha256:` and the hex SHA-256 of the exact bytes.
- `readLinks(body, { images? })` and `readWikiLinks(body)`: a body's inline links and reference definitions (and its images, when asked), and its wiki links (`[[target#section|label]]`, each with its parts), with their places and lines, never in code or HTML (and wiki links never in images) ([ADR 0027](../../docs/adr/0027-connected-documents.md)).
- `@shipfr/markdown/wiki-links`, also exported here, which the web app imports on its own (it has no runtime import but the contracts): `wikiLinkSyntax` and `wikiLinkFromMarkdown`, the micromark and mdast extensions for wiki links (tried before a link's label, one line, no bracket inside; `\[[` is an escape), `wikiParts`, and `wikiIndex` with `resolveWikiTarget`: a record ID one document has, then a listed path, then a file name without its extension, case and Unicode form ignored; several are ambiguous.

What is preserved, edited and refused, and the diagnostic codes, are in [docs/editing-profile.md](docs/editing-profile.md). The codes themselves are types in `@shipfr/contracts`.

## Owns, and never

- **Owns:** finding frontmatter, parsing it safely, revisions, and splicing a change into the original bytes.
- **Never:** reads or writes files (the store does), re-serialises YAML or Markdown, changes the body unless asked to replace it, or "fixes" a file it doesn't understand.

## Test

`pnpm exec vitest run --project markdown` from the repo root.
Fixtures in `test/fixtures/` are byte-exact; each editable one has a hand-checked `.expected.md`.
To add one, add the fixture and its case in `test/cases.ts`, run once with `SHIPFR_UPDATE_GOLDEN=1` to write the missing golden file, and read its diff against the fixture before committing.

`test/fixtures/format-v1/` holds the complete examples of [file format v1](../../docs/adr/0001-file-format-v1.md).
`test/format-v1.test.ts` keeps them byte-equal to the examples shown in the ADR, so change both together.
`test/fixtures/format-v1-workflows/` and `test/format-v1-workflows.test.ts` do the same for the workflow file, criteria and blocked issue of [ADR 0012](../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md).
`test/fixtures/format-v1-ready-work/` and `test/format-v1-ready-work.test.ts` do the same for the cross-project dependency examples of [ADR 0013](../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md).
`test/fixtures/format-v1-executions/` and `test/format-v1-executions.test.ts` do the same for the execution file of [ADR 0014](../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md), and read its entries by the ADR's rules;
`test/execution-entries.test.ts` writes that file from its frontmatter and six appends and checks the bytes are the fixture's.
`test/fixtures/format-v1-context/` and `test/format-v1-context.test.ts` do the same for ADR 0015's context pack example (the issue, its prerequisite, the execution, the document and both packs);
core's `test/context.test.ts` builds the packs from them byte for byte, and `test/context-pack.test.ts` checks the renderer's text rules.
`test/fixtures/format-v1-records/` and `test/format-v1-records.test.ts` do the same for [ADR 0017](../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md)'s dotted child, milestones, decisions, a workflow file and Backlog.md import examples,
and check that the imported issue is what the ADR's mapping makes of its Backlog.md source.
`test/fixtures/format-v1-reviews/` and `test/format-v1-reviews.test.ts` do the same for [ADR 0026](../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)'s issue with a plan, reviews, evidence and workflow with the new gates,
and read them by the ADR's rules independently of the code: the plan's revision, the seals (made with a test key), the criteria digests and staleness.
`test/conformance-edits.test.ts` runs the format corpus's edit cases ([`docs/format/conformance/edits/`](../../docs/format/conformance/README.md#editjson)): each `edit.json` applied to its `before.md` must give its `after.md`, byte for byte.
