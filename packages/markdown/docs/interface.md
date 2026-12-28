# Interface

What `@shipfr/markdown` exports. `src/index.ts` lists every export, and each options type says what its fields do.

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
  Each line of text stays a line, and each heading comes with its `[at, end)` place in the text and its depth. It reads line by line rather than through a full parse, so indexing stays fast ([ADR 0011](../../../docs/adr/0011-search-through-a-rebuildable-index.md#2026-12-05-plain-snippets-headings-and-ranking-ship-3111)).
- `readHeadings(body)`, `openFence(body)` and `openBlock(body)`: a body's top-level ATX and setext headings (level, plain text, `[start, end)` and lines; none in code, quotes, lists or HTML), the line of a top-level code fence never closed, and of a fence or HTML such as a comment, for appending under a heading ([ADR 0027](../../../docs/adr/0027-connected-documents.md#append-under-a-heading)).
- `readEntryText(text)`: text an agent sends for an execution entry, split at level-3 headings outside code fences into its text and fields, with the ATX headings, setext underlines and unclosed fence it holds and their lines, for core's checks.
- `readExecutionBody(body)`, `formatExecutionEntry(entry)` and `appendExecutionEntry(bytes, { entry, end? })`:
  an execution file's entries (ADR 0014) read from its body, one entry formatted, and the bytes with one entry appended after the last byte (and, with `end`, `ended_at` and `outcome` inserted before the closing `---`).
  The store writes them ([editing profile](editing-profile.md#execution-files)).
- `entrySource(body, line)`: one execution entry as written, from its heading to the next level-1 or level-2 heading outside code fences, for the context pack's last handoff.
- `renderContextPack(parts)`: the context pack of [ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#the-context-pack) from the parts core gathered:
  fills the budget in the ADR's order (the required parts, then the handoff, each prerequisite, each document row, the repositories, the body, the project's instructions file, the comments, each document's text), cuts a text at a line keeping at least 512 bytes or leaves it out, and renders the header, the left-out list and the sections.
  It returns the Markdown, its size, the pack revision (SHA-256 of the content) and what was left out or cut, or the bytes the required parts need.
  Its own lines go through `oneLine` (contracts) and texts into a fence; its type for pack text (`PackText`) refuses a value put in any other way, so a new field uses `linesOf` or `fenced`.
  `contextText` (LF line endings, blank lines trimmed at the ends), `fenceFor` (a backtick fence longer than any run that starts a line) and `capText` (whole lines within a byte count) are its text rules.
- `backlogBody(body, { demote })`: a Backlog.md body as ADR 0017 imports it: the section marker lines removed, `#n` criteria as `AC-n` and `DOD-n`, headings inside a marked section down one level (fenced code left alone), CRLF kept.
  A section holding a level-1 heading moves down two levels and is named in `downTwo`; a heading that would go past level 6 is listed in `unmovable` with its line.
- `backlogMarkers(body)` and `restoreBacklogBody(body, markers, { demote })`: the reverse, for the import's check: the marker lines put back at the source's positions, `AC-n` and `DOD-n` back to `#n`, headings back up a level (two in the sections `downTwo` names).
- `addExtensionNamespace(bytes, { namespace, value, quote, expectedRevision })` and `insertNestedKey(bytes, { path, after, key, value, quote, expectedRevision })`:
  insert a namespace under `extensions`, or one key after another in a nested block mapping, every other byte kept and the result read back before it is returned; the import's origin and its `completed_at`.
- `addTopLevelMapping(bytes, input)`: adds one new top-level mapping, refused when the key is there already; the origin an import records in its config file.
- `forkDescriptor(bytes, input)`: a project descriptor's edit for a fork, its new `uid` and its `forked_from`.
- `editDocument(bytes, input)`: as `editSource`, for any Markdown document, with or without frontmatter.
- `readSections(body)`, `planSection(body, write)`, `sectionTextProblem(text)` and `sectionKey(name)`: a body's `##` sections and one change to a section; `bodyLines(body)` and `applyBodyLines(body, edits)`: a body's lines and edits to them ([editing profile](editing-profile.md)).
- `readTaskItems(body)`: a body's top-level task items, for the Markdown import.
- `readPlan(body)`, `planText(text)` and `planTextRevision(text)`: an issue's plan, its text as compared and its revision; `reviewSealMessage(data, body)`, `resolutionSealMessage(data, body)`, `controlSealMessage(data, body)` and `controlAckSealMessage(data, body)`: the bytes a review, a request's resolution, a control or its acknowledgement is sealed over ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)).
- `parseYamlFile(bytes)`: a whole YAML file (Backlog.md's `config.yml`) parsed with the same safe options as frontmatter, or its diagnostics.
- `revisionOf(bytes)`: `sha256:` and the hex SHA-256 of the exact bytes.
- `isRevisionOf(bytes, revision)`: whether the revision names these bytes, or the same ones with every line ending as LF or every one as CRLF, as Git converts them.
- `readLinks(body, { images? })` and `readWikiLinks(body)`: a body's inline links and reference definitions (and its images, when asked), and its wiki links (`[[target#section|label]]`, each with its parts), with their places and lines, never in code or HTML (and wiki links never in images) ([ADR 0027](../../../docs/adr/0027-connected-documents.md)).
- `nestingOf(body)`: how many levels a body nests at its deepest (quotes and list items, then emphasis and brackets), counted in one pass without a tree, so what draws a body can ask before the Markdown library, which calls itself for each level. It may be a few levels off.
- `@shipfr/markdown/wiki-links`, also exported here, which the web app imports on its own (it has no runtime import but the contracts): `wikiLinkSyntax` and `wikiLinkFromMarkdown`, the micromark and mdast extensions for wiki links (tried before a link's label, one line, no bracket inside; `\[[` is an escape), `wikiParts`, and `wikiIndex` with `resolveWikiTarget`: a record ID one document has, then a listed path, then a file name without its extension, case and Unicode form ignored; several are ambiguous.

What is preserved, edited and refused, and the diagnostic codes, are in [editing-profile.md](editing-profile.md). The codes themselves are types in `@shipfr/contracts`.
