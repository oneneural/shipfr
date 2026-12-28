# ADR 0027: Connected documents

- **Status:** Accepted, 2026-12-06, with the coordinator's go on SHIP-330's plan and its five calls (1-A, 2-A, 3-A, 4-A, 5-A, 2026-12-06)
- **Date:** 2026-12-06
- **Task:** SHIP-330 (M4 slice 2, connected docs), built in its subtasks SHIP-330.1 to SHIP-330.7; SHIP-330.1 builds the links and backlinks below
- **Deciders:** the maintainers

## Summary

Documents link each other, and a document shows what links to it. A person or an agent sees which documents and issues point to a page, finds broken or ambiguous links, gives a document an optional lifecycle, renames it with a plan that updates the links to it, archives it, and appends under a heading. Documents stay plain Markdown, and everything a document doesn't write stays as it is today.

- **Links:** an ordinary relative Markdown link (`[the guide](../guide.md#install)`), and a wiki link (`[[decision-34]]`, `[[docs/guide.md]]`, `[[guide]]`). An issue still links through its `documents` list, and its body's links count too.
- **Backlinks are derived** from the files, through the search index where it still matches them, and never stored in a document.
- **Optional lifecycle keys** in a document's frontmatter: `type`, `status`, `owner`, `reviewed_at`, `reviewed_revision`, `superseded_by` (now a record ID or a path) and `archived_at`.
- **ShipFR may add a frontmatter block** when a person explicitly sets one of those keys on a document without one, keeping every existing byte.
- **Archive is a key,** `archived_at`: the file stays where it is.
- File format v1 holds: `schema_version` stays 1, and the search index, a projection, goes to schema 8.

## Context

The roadmap's M4 asks that "docs have backlinks, broken-link reports and review state" (doc-1). The catalog items are SHIP-160 (wiki links and backlinks), SHIP-161 (broken references), SHIP-162 (lifecycle and review state), SHIP-163 (rename with link updates), SHIP-164 (archive) and SHIP-179 (heading-level edits); the product brief covers them in sections 8.5, 8.6, 10.6, 10.7, 11.1, 11.3, 11.4, 11.6 and 16.4.

What was built: issues link documents through `documents` ([ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md)), and `doc show` derives the linking issues from the index ([ADR 0011](0011-search-through-a-rebuildable-index.md)). Documents link each other with relative Markdown links, which only the web app resolved, so there were no document backlinks. Record keys (`id`, `title`, `date`, `status`, `superseded_by`) exist, and setting a key on a document without frontmatter was refused ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents)).

A new link syntax and new frontmatter keys are lasting formats, so the plan waited for the coordinator's go (decision-34), which picked every recommended option.

## Decision

### Link forms

Recognized in document bodies and issue bodies, never in code spans, fenced or indented code, HTML or images:

| Form | Example | Resolves to |
| --- | --- | --- |
| Relative Markdown link, inline or reference definition | `[Releasing](../releasing.md#tags)`, `[r]: releasing.md` | The path relative to the linking document's folder, or to the project root in an issue body (as its images, ADR 0010's amendment of 2026-12-05). `?` is dropped and `#` names the section; each segment is percent-decoded once |
| Wiki link | `[[decision-34]]`, `[[docs/releasing.md]]`, `[[releasing]]`, `[[releasing#tags\|how to tag]]` | In order: a record ID; a path from the project root; a file name without its extension (case and Unicode form ignored) among the project's documents |
| An issue's `documents` entry | `documents: [docs/releasing.md]` | As in ADR 0010 |
| `superseded_by` | `superseded_by: decision-40`, `superseded_by: docs/old-guide.md` | A record ID, as in ADR 0017, or a document path from the project root |

A Markdown link is a document link when its address, before any `?` or `#`, ends in `.md` or `.markdown` (any case) and resolves inside the project root: a scheme, `/` or `\` first, a backslash, a bad `%` escape or a climb above the root is no document link. Links to source files, images, `http(s)` and `mailto` are left alone. A wiki link shows as literal `[[...]]` outside ShipFR: that is its cost, and the reason record ID links (which survive a rename) are worth it.

### Backlinks

- **Read from the body alone:** `readLinks` (markdown) gives every inline link and reference definition with its address and position; core keeps the ones that name a document path (`bodyDocumentLinks`), each once with the first line naming it. They depend only on the file's own bytes.
- **Kept in the index** with the file's stamp: each link row has a `kind` (`documents` for an issue's list, `body` for a body's link) and a body link's `line`. Index schema 8; an older index is emptied and built again, as always. Ranking counts body links among an item's links.
- **Resolved when read,** against the documents listed now, never stored resolved: adding, removing or renaming a document changes what a name link means, while the raw rows stay true.
- **`doc show`** gives `linked_documents` (the other documents whose body links it, by path, each with its mount and title) and `linked_issues` (through `documents` or the body, each once). An index row is trusted only while its file's stamp is the one indexed; every other file is read; with no usable index all are read. Nothing is written by the read.

### Broken and ambiguous

- **Broken:** the target is not a listed document. The reason is `missing`, `outside_mount`, `excluded`, `not_markdown`, `too_large`, `case_mismatch` (with the listed path) or `no_record`.
- **Ambiguous:** more than one candidate, a wiki name two documents' file names share or a record ID two documents have; every candidate is named.
- A relative `.md` link that leaves every mount but names an existing file inside the project root is not a document link, and is reported only when that file is missing.
- They are warnings (`link.document_unresolved`, `link.document_ambiguous`) with their line, never errors: documents never become invalid (ADR 0010).

### Lifecycle keys

All optional. A document without them is read, listed, searched and written as before.

```yaml
---
title: Release process
type: runbook            # a slug; suggested: spec, adr, guide, research, runbook, note
status: accepted         # decision series: proposed, accepted, rejected, superseded; others: any single line
owner: dana              # a person or an agent, one line
reviewed_at: 2026-12-06  # a date or an RFC 3339 timestamp
reviewed_revision: sha256:3f9a2c...   # the body's revision when reviewed: SHA-256 of the body only
superseded_by: decision-40            # a record ID or a document path
archived_at: 2026-12-06               # set by doc archive
---
```

- **Status** outside the decision series takes any single line; draft, proposed, accepted, deprecated and superseded are suggested by the help and the web app, so no existing file gets a new warning.
- **`reviewed_revision` names the body,** not the file: a file's revision can't be written inside the file, and a frontmatter edit is no content change. A body that no longer matches shows "changed since review", a hint, never an error.
- **Values of the wrong form** are `document.bad_value` warnings and are ignored, as ADR 0017's record keys are.

### Adding frontmatter on an explicit set

Setting a lifecycle key, or archiving, a document without frontmatter inserts a new block with just that key at the start of the file (after a byte order mark), in the file's newline style; every existing byte follows unchanged. This amends ADR 0017's refusal, which kept ShipFR from adding frontmatter on its own: here a person asked for the key. A document whose frontmatter can't be read is still refused.

### Archive

`doc archive` sets `archived_at` to today, and `doc unarchive` clears it. The file stays where it is, so no link breaks and no rename runs. Archived documents stay readable and writable; lists hide them unless asked, and search marks them and ranks them after active hits of the same band. A search hit's `archived` keeps meaning an archived project (ADR 0013).

### Rename

A rename shows a plan of every file it touches, with each file's revision and each changed line: the document moved (and its own relative links rewritten when its folder changes), every relative and wiki path link to it, wiki name links when the name changes (written as a path when the new name would be ambiguous), `documents` entries and `superseded_by` paths. Record ID links need nothing. It applies only with the plan's digest, re-planned under the project lock, refusing the whole rename when any file changed; journaled as one write that creates the new file first, splices each linking file, and deletes the old file last, so an interrupted rename leaves every link resolving. Links in read-only mounts are listed as breaking and need an explicit allowance.

### Append under a heading

Text is appended at the end of a named heading's section (to the next heading of the same or a higher level), with the expected revision, keeping every other byte. Headings match trimmed, without closing `#`s, as plain text, ignoring case; `## Install` also fixes the level. Two or more matches are refused with the candidates (line, level, text and the headings above), and the caller repeats with the heading's line, which the expected revision pins. No date or name is added.

### Where the code goes

| Package | What |
| --- | --- |
| `contracts` | `DocumentBacklink`, `DocShow.linked_documents`, and later the lifecycle fields, codes and commands |
| `markdown` | `readLinks`; later the wiki link reader, the frontmatter insertion and the heading splice |
| `core` | `resolveAddress` (shared with images), `bodyDocumentLinks`, `linkedDocuments`, the index entries' `bodyLinks`; later resolution, reports, lifecycle, rename and append |
| `store` | Index schema 8: the link rows' `kind` and `line`, and `documentLinks` |
| `cli`, `mcp`, `service`, `apps/web` | `doc show` shows what links to a document; later the reports and the new commands |

## Alternatives considered

- **No new link syntax** (Markdown links and `documents` only). Every link would render on GitHub, but "ambiguous" would only mean a duplicate record ID, and no link would survive a rename without being rewritten.
- **Store backlinks in the document,** or the resolved targets in the index. Either goes stale when another file changes; raw rows resolved at read time stay true.
- **Refuse lifecycle keys on a document without frontmatter,** as ADR 0017 did. Such documents could then never be archived or reviewed through ShipFR.
- **Archive by moving the file** into an archive folder. A rename for every archive, with paths and issue links changing, for what one key says.
- **A fixed status list for every document.** Existing documents with their own words would gain warnings for no gain.
- **Index the target as written and resolve every Markdown link at read time.** A relative link's path depends only on the linking file, so it is resolved once, when indexed, and the index can rank by it.

## Consequences

- A document shows what links to it in every client from SHIP-330.1, and the index rebuilds once to schema 8.
- Search ranking now counts body links, so a document many pages link moves up among equal matches.
- Links in an issue body resolve against the project root, which differs from how GitHub resolves them for a file in `.shipfr/issues/`; images already do the same.
- Comments' links are not counted yet.
- The later subtasks add the wiki link reader, reports, lifecycle keys, archive, rename and heading append to this record's rules; each amends this record only where its build differs.

## 2026-12-06: append under a heading, as built (SHIP-330.7)

"Append under a heading" above is built as written, in every client: `shipfr doc append <path> --heading <text> [--heading-line <n>] --body-file -`, MCP `doc_append` (45 tools), `appendDoc` over HTTP, and "Append here" on a heading in the web app. What the build fixes:

- **Input:** `AppendDocInput` (`path` or a record ID, `expected_revision`, `heading`, `heading_line?`, `text`, `idempotency_key?`, `actor?`). The revision is required over HTTP and MCP; the CLI reads it when not given, as `doc update` does.
- **Headings** are the body's top-level ATX and setext headings (markdown's `readHeadings`): one in code, a quote, a list or HTML is not a section. Lines are the file's, from 1, frontmatter counted, so they match an editor's. Matching also ignores the Unicode form (NFC).
- **Ambiguous:** `invalid_input` with `details.reason` `ambiguous_heading` and `details.candidates`, each `{ line, level, text, parents }` (`parents`: the headings it is under, outermost first). With `heading_line` the match on that line is taken; a line with no match is `not_found.heading`, as is no match at all, both with `details.headings`, every heading in the same form. `not_found.heading` is a new error code (category `not_found`, exit 3).
- **Where:** the section's last non-blank line, at its end before its line ending; the text, without its leading and trailing blank lines, follows after one blank line. It is written as a whole source (SHIP-305.5's `editDocument` path), which makes the edit a pure insertion: every other byte, the byte order mark and each line's own ending stay, new lines take the file's first newline, and a file without a final newline still has none.
- **Refused,** nothing written: `heading_in_text`, `unclosed_fence` (in the text, or, with `details.where: "document"`, a top-level fence left open in the last section, which would swallow the text), `heading`, `heading_line`, `text` (a NUL), `blank`, `too_large`, `read_only`, and `conflict.stale_revision`.
- **Journal and keys:** the write is journaled and keyed as `doc.append`, publishes one `document.changed` from `shipfr` (activity records it as a document update), and names its actor. An append killed after its file was written answers its key with the document and a null `heading` and `line` (`DocAppendResult` allows them): the journal keeps the file, not where in it the text went.
- **The browser** may call `appendDoc`, as the local user, as it may `updateDoc`: this amends [ADR 0020](0020-browser-writes.md#2026-12-06-the-browser-appends-under-a-heading-ship-3307)'s list. The page sends the heading's own line as the query and its file line as `heading_line`, so two headings with one text are told apart.

## 2026-12-06: wiki links, as built (SHIP-330.2)

Wiki links count as backlinks in every client and render as links in the web app. What the build settled:

- **The syntax is a micromark text construct** (`@shipfr/markdown/wiki-links`): `[[`, then one line without `[` or `]` (at most 1,000 characters), then `]]`, tried before a link's label. So CommonMark's own rules keep it out of code spans, fenced and indented code, raw HTML and autolinks; a backslash before the first `[` escapes it; `![[x]]` is never one (the image's label wins); and one inside a link's text stays text. The first `|` starts the label and `\|` does too, so a label works in a GitHub table cell; the first `#` before it starts the section. Parts are trimmed and the target is NFC. `[[#section]]` names a section of the same page and is no document link.
- **Resolution, as decided above, with two details:** a target of a record ID's form that no document has falls through to the path and the name, while one that several documents have is ambiguous and stops there; and a name may carry its extension (`[[guide.md]]`). A path is matched exactly, case included.
- **One code in every client:** the syntax and `resolveWikiTarget` have no runtime import but the contracts, so the web app imports them through a subpath export rather than keep its own copy. This adds one dependency edge, `markdown` ← `apps/web`, for that file only (ARCHITECTURE.md).
- **The index keeps the raw target** as a link row of kind `wiki` with its first line (index schema 9; an older index is emptied and built again). `doc show` resolves the rows of files whose stamp still matches and reads the rest, as for relative links. Most targets are told apart from the shown document by their text; for one that is its path, its record ID or its file name, the documents are walked (no file opened), and their record IDs read only for a target of a record ID's form, once per `doc show`. So adding or removing a document changes what a name link means at once, with no rebuild.
- **Ranking:** an item's wiki links count among its links; a document counts a wiki link to it only when the target is its path, since the index doesn't resolve names.
- **The web app** shows a wiki link's label, else its target and section as written. One that resolves opens the document in the app at the section's heading (slugged as headings are). One that names no document, or several, is marked text with its reason in the tooltip; reporting them is SHIP-330.3.

## 2026-12-06: lifecycle, as built (SHIP-330.4)

"Lifecycle keys" and "Adding frontmatter on an explicit set" above are built as written, except `archived_at`, which comes with archive. What the build settled:

- **Read everywhere:** `DocumentSummary` (so `doc list`, `doc show`, MCP and HTTP) gains `type`, `owner`, `reviewed_at`, `review_state` (`current`, `changed` or null) and `superseded_by`, and its `status` is now any document's, not only a record's. Each is null when unset or of the wrong form. `doc list --status` filters on it for any document.
- **Forms:** `type` is a lowercase slug (letters and digits, single hyphens, at most 40 characters); `owner` and a status outside the decision series are one line; `reviewed_at` a date or a timestamp; `reviewed_revision` `sha256:` and 64 hex digits; `superseded_by` a record ID or a document path from the project root (no empty, `.` or `..` segment, ending `.md` or `.markdown`). A `superseded_by` that names neither a record nor a listed document is `link.document_unresolved`, a warning, as a record ID that resolves to nothing already was.
- **Review state:** `reviewed_revision` is `sha256:` of the body's UTF-8 bytes, the text after the frontmatter as `doc show` gives it (the whole text without a byte order mark when there is no frontmatter). `review_state` is `current` while it matches and `changed` after the body changed; a frontmatter edit keeps a review current.
- **One write path:** no new tool, route or method. `updateDoc` (`doc update`, MCP `doc_update`, HTTP and the web app) takes `type`, `owner` and `review` beside `status` and `superseded_by`. `review: true` writes `reviewed_at` (today in UTC, quoted, as a new record's `date`) and `reviewed_revision` in one write; `review: false` clears both; `review` with `body` is refused, since the body to record would not be the one written. `shipfr doc review <path>` is `doc update` with `review: true`; since 2026-12-28 it needs the revision read, or a yes in a terminal ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#2026-12-28-the-cli-never-fills-in-the-revision-of-a-text-that-must-have-been-read-ship-716)).
- **Clearing** writes `null` in place, one value splice, as `doc update --clear` always has; the key then reads as unset. Clearing a key a document without frontmatter lacks is `unchanged`.
- **A new block** is added only when every key set is a lifecycle key (`status`, `type`, `owner`, `superseded_by`, a review): `title` and `date` on a document without frontmatter stay `edit.refused`. The block is `---`, the keys as a new file writes them, `---`, in the file's first newline, after any byte order mark; it is read back before the write, and the rest of the file follows byte for byte, mixed line endings and a missing final newline included; only a new body given with the keys is written in the file's first newline.
- **The web app** shows a Lifecycle group at the top of the rail's Properties: Type, Status, Owner and Superseded by as type-or-pick pickers (a decision's status picks one of its four), a link to the successor when it resolves, and the review with "Mark reviewed" and "Clear review". Each change is one `updateDoc` under the revision the page shows, so a file changed since is refused and shown again, never written over. In a read-only mount or project, only the keys the document has show, as text.
## 2026-12-06: broken and ambiguous links, as built (SHIP-330.3)

"Broken and ambiguous" above is built as written, in every client. What the build settled:

- **Where they show:** `doc show` and `issue show` carry each problem of the body's links as a warning, `link.document_unresolved` or `link.document_ambiguous` (a new code), with its `line` and a new optional `Diagnostic.details`: `{ target, form, reason, listed_path, candidates }`. `form` is `relative` or `wiki`; a relative link's `target` is its path from the project root, a wiki link's its target as written. `details` is additive output, not a file format. The human output and the web app show the message, which names the reason or the candidates, with the line.
- **The project report:** `shipfr doc links [--problems] [--json]`, MCP `doc_links` (47 tools; `problems` defaults to true there) and `listDocLinks` over HTTP (`ListDocLinksInput { scope, problems? }`) answer `DocLinks`: each link of the project's document and issue bodies (`file`, `source`, `issue`, `line`, `form`, `target`, `state`, `path`, `reason`, `listed_path`, `candidates`), sorted by file then line, and `checked` (documents, issues, links, unresolved, ambiguous). With `problems`, only the unresolved and ambiguous links.
- **Each target once per file,** at the first line naming it, as the index keeps it. A link to a section is checked for its document only: whether the heading exists is not.
- **Lines are the file's,** from 1, frontmatter counted, as an editor and `doc append` count them. The index's link rows now keep that line rather than the body's (index schema 10; an older index is emptied and built again).
- **How a reason is found:** against the documents listed now (the walk `doc list` makes, no file opened). A listed path is resolved unless the file is over 1 MiB (`too_large`) or doesn't read as Markdown text (`not_markdown`); an index row of its current stamp, with a title, says it reads, so it isn't opened. Otherwise: a skipped link out of its mount is `outside_mount`; a listed path that differs only in case is `case_mismatch` with `listed_path`; a path in no mount that exists is `outside_mount` for a wiki link and no document link at all for a relative one; one an exclusion leaves out and that exists is `excluded`; anything else is `missing`. A wiki target of a record ID's form that no document has is `no_record`.
- **Never stale, never a write:** a current index row gives a file's links, every other file is read, and with no usable index all are. A record ID target reads every document's record ID, as backlinks do, since the index doesn't keep them.
- **The browser** may call `listDocLinks`, a read, which amends [ADR 0020](0020-browser-writes.md#2026-12-06-the-browser-reads-a-projects-broken-links-ship-3303)'s list. The docs view shows a "Broken links" entry with the count, opening `/projects/<ref>/docs/links`: each file's problems by line, with the reason, the listed path or the candidates as links to their documents, and the file opening its document or issue.

## 2026-12-07: archive, as built (SHIP-330.5)

"Archive" above is built as written. What the build settled:

- **Read:** `archived_at` is read with the lifecycle keys, a date or an RFC 3339 timestamp; one of another form is `document.bad_value` and reads as not archived. `DocumentSummary.archived_at` carries it (null when unset), so `doc list`, `doc show`, MCP and HTTP show it.
- **One write path, as for the lifecycle:** `archived: true` on `updateDoc` writes `archived_at` (today in UTC, quoted) and `archived: false` writes `null` in place, one splice. `archived_at` is a lifecycle key, so a document without frontmatter gets a new block. Archiving a document archived already writes nothing (`unchanged`) and keeps its day. `shipfr doc archive` and `doc unarchive` are `doc update` with `archived`, as `doc review` is with `review`; MCP's `doc_update` and HTTP take `archived`, so no tool or route is added.
- **Listing:** `listDocs` leaves archived documents out unless `archived: true` (`doc list --archived`, MCP's `doc_list`), after the series and status filters and before paging, and counts them in `DocList.archived_left_out`. Record warnings and each mount's `document_count` still see every document, so a `superseded_by` that names an archived document resolves.
- **Search:** index schema 11 keeps a document's `archived_at` (an older index is emptied and built again). Within each band, archived documents come after the active hits, before the link count and bm25; a search with filters and no words also lists them after the active documents. Exact ID and path hits stay first. `DocumentHit.archived_at` marks them, apart from the hit's `archived`, which stays its project's (ADR 0013). The CLI's text form marks them `archived <day>`.
- **The web app:** the rail's Lifecycle group has an Archived row (No, or Since and the day) with Archive or Unarchive, one `updateDoc` under the revision shown. The docs tree reads every document (`archived: true`) and lists the archived ones by path under an Archived toggle at its end, with their count, closed unless the open document is archived. The Decisions group above the tree leaves archived records out, as `doc list` does. Search results and the command palette mark an archived document.

## 2026-12-07: rename, as built (SHIP-330.6)

"Rename" above is built as written, in every client: `shipfr doc rename <from> <to> [--dry-run] [--plan <digest>] [--allow-broken]`, MCP `doc_rename` (48 tools), `renameDoc` over HTTP, and Rename in a document's bar in the web app. It differs in one place: it is journaled as one entry of its own plus one per file, not as one write. What the build settled:

- **Input and answer:** `RenameDocInput` (`from`, a path or a record ID; `to`; `plan?`, the digest; `dry_run?`; `allow_broken?`; `actor?`) answers `DocRenameResult` (`change` `planned` or `renamed`, the `plan`, and the document read back at `to`, null for a dry run). `DocRenamePlan` holds `from`, `to`, `digest`, `files` and `will_break`. Each file has `path` (an issue as `.shipfr/issues/<name>`), `kind` (`document` or `issue`), `action` (`move` for the document, first; `edit` for the rest, by path), its `id` (an issue's), `revision`, `new_revision` (known ahead for a document, null for an issue) and `changes`, each `{ line, before, after }` with the file's line from 1. An issue's `documents` change is shown on the lines the file has: a block list's entry line (`  - docs/a.md`), or a flow list's whole line.
- **The digest** is `sha256:` of `from`, `to`, each file's path, revision and changes, and `will_break`. Applying plans again under the lock; a different digest is `conflict.stale_revision` with `details.plan`, the plan as the files are now, and nothing is written. Without `plan` and `dry_run`, the call plans and applies at once (the CLI's default); MCP plans when `plan` is absent and applies only with it.
- **What is rewritten:** relative links and reference definitions whose address leads to `from` (or, in the moved document, every relative link, definition and image, to a file of any kind, against its new folder; elsewhere only links to Markdown files are rewritten), keeping `<...>`, percent escapes (added when the new path needs them), a leading `./`, the query and section, and every other byte; wiki path links; wiki name links when the name changes (keeping a `.md` the link had), written as the path when the new name is shared; name links to other documents that the new file would make ambiguous, written the same way; `documents` entries (NFC compared); and a `superseded_by` that is `from`'s path. Record ID links and name links whose name stays are left alone. A changed line keeps its own line ending: a whole-source write now keeps every line's ending when the line count is unchanged (the same `editDocument` path `doc update --source` uses).
- **Will break:** a link in a mount marked `editable: false`, an address that spans lines, a `superseded_by` that can't be edited in place, or a link of the moved document's own to the project root or above it that would lead elsewhere from the new folder, which can't be re-based: `[r](../..)` moved from `docs/a/` to `docs/b/` still leads to the root and is left alone, as is a link that names the same place above the root from both folders; one above the root that climbs to another folder from the new depth (`[up](../../../y.md)` moved from `docs/a/` to `docs/`) breaks (a folder link is re-based and keeps its trailing `/`). Applying with any is `invalid_input` with `details.reason` `will_break` and the list, unless `allow_broken`.
- **Refused,** nothing written: `from` not a document or in a read-only mount; `to` of a refused form (`path_form`), `excluded`, `not_markdown`, `same_path`, `outside_mount`, `read_only`, or a path any file has (`conflict.document_exists`).
- **The journal:** the rename's own entry, operation `doc.rename`, begins first: its file is `from` with the revision it had, its new revision the moved document's, and its plan `{ to }`. Then each step is a journaled write of its own: `doc.create` of `to` (never over a file), `issue.edit` and `doc.update` of each referrer by its revision, and last a new content port, `removeDocument`, which unlinks `from` only while it has its revision, never through a link. Both paths exist until that last step, so every link resolves throughout.
- **Settling** a killed rename comes after its steps' entries: with `to` gone, nothing else was written and it ends; with `to` at the revision written, the rename is finished from the files as they are now (planned again, each link still leading to `from` rewritten, `from` removed if it still has its revision, kept if it changed). It is told as the rename would tell it: the same events (`previous_path` on `to` when `from` went, so the watcher knows the removal as ShipFR's own) and the same `document.rename_incomplete` warnings, on the answer of the first write that succeeds after it, or in the service's log when it settles as it starts. Until then the warnings wait on a journal entry of their own, which settles no file, never moves the claim epoch and blocks nothing (not even archiving or unregistering the project; unregistering tells them on its answer and ends the entry, so no later start reports them), so a failed, refused or interrupted write loses none; a write run inside another (a workflow switch moving issues) leaves them to the outer one. An older build reads that entry as an open rename: it moves the claim epoch on, then ends or blocks it by what it finds at `to`, so its warnings may go untold. A rename killed after its last step, `from`'s removal, before its entry ended is told when it settles: its `document.changed` with `previous_path`; the referrers it rewrote aren't told again. Only when no file still links `from` (by path or by a wiki link), though; otherwise `to` is told as a new document (`previous_path` null). This is a heuristic, since the journal doesn't record which steps ran: a link left usually means the rename never reached its last step and someone else removed `from`, but a rename that skipped a referrer leaves one too, and is then told as no rename; and a person who deletes a `from` nothing links is still told as the rename. A `to` that no mount shows as a document is told by no event. A start ends the waiting warnings of a project no longer registered (amended 2026-12-07, SHIP-339). When it keeps `from`, the entry is also blocked, so the next rename touching either file says so. With `to` holding other bytes it is blocked and both files stay. The next `doc rename` of the same `from` drops a blocked entry and plans afresh.
- **A file changed by an editor while the steps run** (after the plan was checked under the lock), or one the store refuses to write (a symbolic link, hard links, no write permission), is skipped, and the answer warns `document.rename_incomplete` (a new diagnostic code) for each. `from` is still removed, so the document is never left at two paths (a same-name move would make every wiki link by its name name both, and a record ID would name two documents): the skipped file's links to `from` lead nowhere, the warning says so, and `doc links --problems` lists them. `from` stays only when it changed itself or the store can't remove it; then the warning names what now names both (a shared file name, the record ID) and asks to remove one. A settle skips a file the same way, and blocks its entry on any other store failure, so later writes never fail on it; a blocked rename also keeps both files, with the same ambiguity until one is removed.
- **A case-only rename** (`docs/Guide.md` to `docs/guide.md`) on a file system that ignores case finds a file at `to`, so it is refused as `conflict.document_exists` with nothing written: rename through another path in two steps. (Amended 2026-12-11: it is renamed in place, [below](#2026-12-11-a-case-only-rename-in-place-ship-36413).)
- **Not keyed:** a rename takes no `idempotency_key`; a lost answer is checked by showing `to`.
- **Events:** `document.changed` for `to` with `previous_path` `from` (null when `from` was kept), one for each referring document, and `issue.edited` for each issue (`documents`, `body`), each naming the actor. The service's watcher takes `from`'s removal as ShipFR's own write and reports neither path again.
- **The browser** may call `renameDoc`, as the local user: this amends [ADR 0020](0020-browser-writes.md#2026-12-07-the-browser-renames-a-document-ship-3306)'s list. The dialog plans first, shows each file and changed line and the links that will break (a tick to go on), applies with the digest, and opens the document at `to`.

## 2026-12-07: link reports at scale, as built (SHIP-330.8)

The link checks above are unchanged; what changed is how much one call reads, and the report is paged. What the build settled:

- **One walk a call:** `doc show` and `listDocLinks` resolve the mounts, list the documents and read every record ID at most once, through one walk the record lookup, the backlinks and the link checks share. The walk keeps what each read found (a document's record keys, or why it was skipped, never its text), and for `doc show` also the title and link targets of each document with no current index row, so no document is opened twice in one call, with or without a current index (the backlinks match a document the record IDs read on what was kept). A body is parsed for its links only when the backlinks need them: on a current index, none is; `issue show` makes its own walk.
- **Each check once:** the checks are memoized per form and target within a call, so a missing file linked from 500 files is looked for once.
- **Paged:** `ListDocLinksInput` gains `limit` (1 to 200) and `cursor`, and `DocLinks` gains `total` and `next_cursor`, as `listDocs` pages; the cursor is bound to the project and `problems`, and `checked` counts the whole project on every page. MCP `doc_links` takes `limit` (default 50, as the other list tools) and `cursor`; the CLI's `doc links` takes `--limit` and `--cursor`, whole without them. The fields are additive output, not a file format.
- **The web app** keeps the report under its own query key, `["doc-links", uid]`, out of `["project", uid]`: document and project changes, issue creates, renames and deletes refresh it, and an issue edit unless it changed only `status` or `title` (or its fields aren't known): the report shows each link at its line in the file, and any other key can be added, removed or grow by lines, moving the body. A status or title edit doesn't scan the project again. The web app's own rename and quick create refresh it at once.

## 2026-12-11: a case-only rename in place (SHIP-364.13)

A case-only rename, `docs/Guide.md` to `docs/guide.md`, was refused on a file system that ignores case (Windows, and macOS by default), as the rename section above says: `to` is found there, and is `from` itself. The test ADR 0036 asks for showed it on a Linux casefold volume. It is now renamed in place:

- **One file, by identity.** The plan checks a `to` the volume finds by its volume and file number (a new content port, `documentIdentity`, `dev` and `ino`), not by its name: when it is `from` itself, listed under `from`'s name, the rename goes ahead in place; any other file at `to` is still `conflict.document_exists`, the dry run included. A `to` whose folder differs from `from`'s only in case is `invalid_input` with reason `case_only_folder`: a move in one folder can't change a folder's name, so the person renames the folder first.
- **Two moves through a hidden name.** The rename's own entry begins first, its plan `{ to, temp }`, `temp` being `.<name>.rename-<8 hex>` in the same folder. Then a new content port, `moveDocument`, moves `from` to `temp` and `temp` to `to`, each one rename, only while the file has its revision and nothing the volume finds has the new name. Two moves because Linux's casefold ignores a rename to the same name in another case, and so the file never has two names. Then the moved document's own links, if the new name changes them, and every referrer are written as in any rename. `from` is never removed: it is the moved file.
- **Settling** a killed one finds the file by where it is: at `temp` with its revision, it is moved on to `to` and the rename finished; listed under `from`'s name, nothing was written and the entry ends; listed under `to`'s, the links still leading to `from` are rewritten. A `temp` changed since, or a `to` someone made meanwhile, leaves the file at `temp` and the entry blocked, with nothing moved.
- **A wiki link by name** matches in any case, so `[[Guide]]` still leads to `docs/guide.md` and is left as written, as when the name stays.
- **Where it is shown:** `apps/shipfr/test/doc-rename-case.test.ts` (a dry run, the rename, a kill before the first move, after the move to the hidden name, before the final move and after it, and a hidden file changed meanwhile, where the volume ignores case; a different `docs/guide.md` refused where it tells case apart), run on Linux on a casefold tmpfs and on btrfs, and in the platform suite.
