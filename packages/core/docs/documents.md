# Documents

How core mounts a project's documentation where it is,
reads it and writes it ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md); writes and record IDs [ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents)).
Code: `src/doc-paths.ts` (path form), `src/exclusions.ts`, `src/mounts.ts` (the `documentation` value), `src/docs.ts` (`listDocs`, `showDoc`, `findDocument`, `findDocumentOrRecord`), `src/record-ids.ts` (record IDs and their keys), `src/write-docs.ts` (`createDoc`, `updateDoc`), `src/append-doc.ts` (`appendDoc`), `src/rename-doc.ts`, `src/rename-plan.ts` and `src/rename-links.ts` (`renameDoc`),
`src/mount-docs.ts` (`mountDocs`, `unmountDocs`), and for links `src/links.ts` (`resolveLinks`), `src/doc-links.ts` (`bodyDocumentLinks`, `bodyWikiTargets`), `src/relative-address.ts` (`resolveAddress`) and `src/backlinks.ts` (`linkedIssues`, `linkedDocuments`, `wikiMatcher`) and `src/link-problems.ts` (`linkCatalog`, `bodyLinkWarnings`, `listDocLinks`).

## Mounts

A mount is one item of the descriptor's `documentation` list: `key`, `path`, and optionally `exclude`, `landing` and `editable`.
A mount is writable unless `editable: false`, which `doc list` shows on the mount; any other value but `true` is a `documentation.invalid_mount` warning and the mount is read-only, so a typo never opens a folder to writes.
`readMounts` reads the list for every project read.
Every problem is a warning, never an error, and `schema_version` stays 1:

| Code | When |
| --- | --- |
| `documentation.invalid_mount` | The value is not a list, an item is not a mapping, or a mount has a bad or missing `key` or `path`, a path the form rules or default exclusions refuse, a bad `exclude` or `landing`, or the key or path of an earlier mount. The mount is skipped |
| `documentation.missing` | The path is not a folder or a Markdown file in the project (doc list, doc show and project show only) |
| `documentation.outside_root` | The path leads out of the project root through a symbolic link (the same three reads) |
| `documentation.landing_unresolved` | The landing page is not one of the mount's documents (doc list) |
| `document.malformed_frontmatter` | A document's frontmatter doesn't parse: the whole file is its body (doc show) |
| `document.duplicate_id` | Two or more documents of the project have the same record ID; the message names every path (doc list, doc show) |

`documentation.invalid_mount` is also given for a mount inside or around an earlier one, which is kept: a document under both is listed once, under the first.
| `document.bad_value` | A record or lifecycle key of the wrong form: an `id` that isn't one line, a `date` or `reviewed_at` that is neither a date nor an RFC 3339 timestamp, a decision `status` outside `proposed`, `accepted`, `rejected`, `superseded` (another document's must be one line), a `superseded_by` that is neither a record ID nor a document path, a `type` that isn't a lowercase slug, an `owner` that isn't one line, or a `reviewed_revision` that isn't `sha256:` and 64 hex digits (doc list, doc show) |

Unknown keys inside a mount are kept and noted (`metadata.unknown_key`). The checks on disk run only in those three reads, so listing projects never walks a mount.

## Paths

Every path is relative to the project root, `/`-separated and NFC, in input and output alike.
The form is checked first, as text, before anything touches the disk (`checkPathForm`): empty, absolute, a drive letter, a backslash, `%`, a control character or line break, an empty segment, and `.` or `..` are refused.
Only a mount path may be exactly `.` (the project root).

Then, for `doc show` and for a link being added (`findDocument`):

1. **Default exclusions:** `.shipfr`, any segment starting with `.`, any `node_modules` segment.
2. **Markdown name:** `.md` or `.markdown`, extension in any case.
3. **A mount that holds it** and whose `exclude` patterns leave it in (the first such mount).
4. **On disk:** the mount must be inside the root; the path is resolved segment by segment against each folder's listing, exactly in NFC, else as the file the volume itself opens for it (same device and inode), so a Mac finds `docs/Guide.md` as `docs/guide.md` and answers with the listed spelling.
   Where it isn't found but a name differs only in case, the refusal names the listed path (`details.listed_path`).
   Symbolic links are followed only while they stay inside their mount, and never to a file or folder the mount's exclusions leave out (`excluded`).
   Below a link, a path is matched where it really is in the mount too, so a link to a folder above an excluded one is no way around the exclusion. `doc show` and the walk behind `doc list`, search, exports and backups follow the same rule.
5. **The listed spelling** is checked against the exclusions and the Markdown name again.
6. **Size:** at most `limits.document_bytes` (1 MiB by default, [limits](limits.md)), known from the file's size before it is read; a skip says `too_large` with `limit` and `max`.
7. **Content:** UTF-8 without NUL, else `not_markdown`.

Any refusal is `not_found.document` with `details.path` and `details.reason`: `path_form`, `excluded`, `not_markdown`, `outside_mount`, `outside_root`, `missing` or `too_large`. A refused file's bytes are never read.

## Listing

`listDocs` walks every mount (the store follows a link to a folder once, so a cycle ends), gives each document to the first mount that lists it, and reads each document once to title it:
the frontmatter `title` (a non-empty single line), else the first top-level `#` heading as plain text, else the file name without its extension (`title_from`).
Documents are sorted by path in code-unit order.
Files with a Markdown name that are not documents are in `skipped` with a reason (`too_large`, `not_markdown`, `outside_mount`), so a person sees why a file is missing; excluded files are not listed at all.
`--mount <key>` keeps one mount's documents; an unknown key is `not_found.mount`.
A mount that lists nothing has `state` `missing` or `outside_root` and a warning.

## Record IDs

A document whose frontmatter `id` is `<series>-<n>` (a lowercase letter, then lowercase letters and digits, a hyphen and a number from 1: `decision-1`, `doc-1`) is a record (`readRecordKeys`). Its summary carries `id`; every other document has it null. `status` is any document's ([lifecycle](#lifecycle)).

- **By ID:** `doc show` and `doc update` take a record ID where a path goes (`findDocumentOrRecord`).
  `readRecords` reads every document of every mount, so an ID is found, and a duplicate seen, across the project.
  No document with it is `not_found.document` with `reason: "no_record"`, two or more is `duplicate` with `details.paths` sorted.
  A string of a record ID's form is looked up as an ID (it can't be a document path, which ends in `.md` or `.markdown`); anything else as a path.
- **Filtering:** `doc list --series decision --status proposed` keeps the records of that series with that status. Both are checked for form, and the page cursor is bound to them.
- **`superseded_by`** naming an ID no document has, or a path no mount lists, is `link.document_unresolved` on that document.

## Lifecycle

Any document may carry an optional lifecycle in its frontmatter ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-06-lifecycle-as-built-ship-3304)), read by `readRecordKeys` with the record keys: `type` (a lowercase slug), `status` (any one line, a decision's one of its four), `owner` (one line), `reviewed_at` and `reviewed_revision`, and `superseded_by` (a record ID or a document path).
The summary carries `type`, `status`, `owner`, `reviewed_at`, `superseded_by` and `review_state`; each is null when unset or of the wrong form, so a document without them reads as before.

- **Review state:** `reviewed_revision` is `bodyRevision(body)`, `sha256:` of the body's UTF-8 bytes. `review_state` is `current` while it matches, `changed` after the body changed (a hint, never a diagnostic), null without one. A frontmatter edit keeps a review current.
- **Writing:** `updateDoc` sets or clears `type`, `owner`, `status` and `superseded_by`, one splice each; `review: true` writes `reviewed_at` (today in UTC) and `reviewed_revision` of the body as it is, in the same write, and `review: false` clears both. A review with a new `body` is refused (`review`).
- **A new block:** on a document with no frontmatter at all, setting only lifecycle keys passes `insertFrontmatter` to `editDocument`, which writes a new block of those keys at the start, after any byte order mark, in the file's newline, and keeps every other byte. `title` or `date` there, or any key on a frontmatter that can't be read, is still `edit.refused`.

### Archive

`archived_at` (a date or a timestamp, read with the lifecycle keys) marks a document archived ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-07-archive-as-built-ship-3305)); the summary carries it, null when unset or of the wrong form.

- **Writing:** `updateDoc` with `archived: true` writes `archived_at` (today in UTC, quoted) and `archived: false` writes `null`, one splice, a lifecycle key (so a document without frontmatter gets a new block). The file never moves, so no link changes. On a document archived already, `archived: true` writes nothing and answers `unchanged`, keeping its day.
- **Listing:** `listDocs` leaves archived documents out unless `archived: true`, after the filters and before paging, and counts them in `archived_left_out`. The warnings and the mounts' `document_count` still see every document, so a `superseded_by` naming an archived document resolves.
- **Reading and search:** an archived document is shown and written as any other. The index keeps its `archived_at` ([search](search.md)), so a hit is marked and ranks after the active hits of its band.

## Writing documents

`createDoc` and `updateDoc` write a document inside a mount (ADR 0017 amends ADR 0010's "never written").
Each runs as an issue write does:
the form checked before the lock, then under the project lock the branch gate (ADR 0008), the write journal (`doc.create`, `doc.update`, with the document's path as `file`), the idempotency key, and the write, which publishes one `document.changed` with `origin: "shipfr"`.

- **Where:** the path follows the form rules and default exclusions above, then goes to the first mount that holds it and doesn't exclude it (a file mount holds only itself).
  None is `invalid_input` with `outside_mount`; an `editable: false` mount is `read_only`.
  The store then refuses a folder on the way that links out of the mount (`outside_mount`) or the root (`outside_root`), or a file where a folder must be (`not_folder`), and makes the missing folders, the mount's own included.
- **Create** never writes over a file or a link (`conflict.document_exists`).
  Plain, it writes the given text as it is; the path must be Markdown.
  With a series, the path is a folder and ShipFR names the file `<id>-<slug>.md`, numbering one past the highest of the series in the project by `id` or by a number in a file name (`decision-3-x.md` counts), and writes `id`, `title`, `date` (today, from the clock) and `status`,
  then the body after a blank line.
  A decision starts `proposed`.
- **Update** needs the revision the caller read (`expected_revision`; the CLI reads it when not given).
  It replaces the body and keeps the frontmatter byte for byte (`editDocument` in markdown), and sets or clears `title`, `status`, `date`, `superseded_by`, `type`, `owner` and a review, one splice each.
  A file without frontmatter can change its body, and gets a new frontmatter block only for lifecycle keys ([lifecycle](#lifecycle)).
  Or it replaces the whole text with `source` (the browser's editor, [ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-05-the-browser-edits-a-documents-source-ship-3055)): alone, without a body or a key (`source_with_others`), without a NUL, within the size limit, and in a writable mount as any update.
  It is written as given, frontmatter included (`editDocument` with `source`): the file's BOM stays, the lines the edit left alone keep their own line endings (every line keeps its own when the line count is unchanged), new lines take the file's newline (the source's own in a file that has no line ending), and a source that differs only in line endings is `unchanged`.
  The read gives `frontmatter_source`, the frontmatter as it is in the file, so `frontmatter_source` and `body` are the whole text the editor opens.
  A revision that no longer matches is `conflict.stale_revision` with `details.current_revision`, checked under the lock and again just before the rename, so a change made by anything since the read is never overwritten.
- **Append** (`appendDoc`, [ADR 0027](../../../docs/adr/0027-connected-documents.md#append-under-a-heading)) needs the revision read too, and runs under the same lock, gate and journal (`doc.append`).
  The headings are markdown's `readHeadings` over the body: ATX and setext, at the top level only (not in code, quotes, lists or HTML), placed by file line, frontmatter counted.
  The query matches a heading's plain text trimmed, NFC, ignoring case (`## ` fixes the level); `heading_line` picks among the matches. Several without it is `ambiguous_heading` with the candidates and the headings above each; none is `not_found.heading` with every heading.
  The section ends at the next heading of the same or a higher level; the text, without its leading and trailing blank lines, goes at the end of the section's last non-blank line, after `\n\n`, and the result is written as a whole `source`, so it is a pure insertion: every other byte, the BOM and each line's ending stay, and new lines take the file's first newline.
  Refused before anything is written: a heading in the text at the section's level or higher (`heading_in_text`), a fence left open (`openFence`) in the text or in a last section that runs to the end of the file (`unclosed_fence`), a NUL, blank text, too large a result, a read-only mount.
  A killed append that landed answers its key with the document and a null `heading` and `line`: the journal keeps the file, not where the text went.
- **Rename** (`renameDoc` in `rename-doc.ts`, the plan and steps in `rename-plan.ts`, the text side in `rename-links.ts`, [ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-07-rename-as-built-ship-3306)) moves a document and rewrites every link to it.
  `planRename` reads every listed document (its bytes) and every issue, and writes nothing: `rewriteLinks` gives each body's splices (relative links and definitions against the file's folder, wiki links against the documents before and after the move), `superseded_by` and `documents` follow a path, and each document's new bytes and revision come from markdown's `editDocument`, so the plan's `new_revision` is the one written.
  A file in a read-only mount, or a link that can't be rewritten in place, goes to `will_break` instead. So do all links of a text that would not read back as meant (the same links at their places, only the changed ones different): such a text is left as it is. The digest covers `from`, `to`, each file's path, revision and changes, and `will_break`.
  Applying plans again under the lock, gate and journal, refuses a different digest (`conflict.stale_revision` with `details.plan`) or `will_break` without `allow_broken`, then begins its own `doc.rename` journal entry and runs `carryOut`: `createDocument` at `to`, each referrer by its revision (`editDocument` with the whole `source`, `editIssueFields` with field and body line splices), and `removeDocument` of `from` last, each a journaled step of its own.
  A referrer changed meanwhile, or one the store refuses to write, is skipped (`document.rename_incomplete`) and its links to `from` break: `from` is still removed, so the document never stays at two paths, where a shared name or record ID would name both. `from` is kept only when it changed itself or can't be removed, and the warning then says what names both.
  In the moved document every relative link, definition and image is re-based, whatever kind of file it leads to, and a folder link keeps its trailing `/`; one to the project root or above it can't be re-based and goes to `will_break` when it would lead elsewhere from the new folder (not for a move to a folder as deep, nor for one that names the same place above the root from both, its segments decoded once, so `%2E%2E` climbs as `..` does). Elsewhere only links to Markdown files change.
- **Interrupted writes** settle as issue writes do ([the journal](../src/journal.ts)): forward when the file has the new revision, back when it still has the old, and otherwise the document is blocked (`conflict.write_interrupted`) until a write names its revision now.
  A rename's own entry settles after its steps' (`settleRename`): back when `to` was never made, forward when `to` has the bytes written (planned again from the files as they are, then `from` removed if unchanged), blocked when `to` holds other bytes.
  Settled forward, it is told as a rename is (`reportRename`): its events, and its warnings on the answer of the first write that succeeds after it (`journaledWrite`) or in `settleOnStart`'s `warnings`; one that keeps `from` is also blocked. Warnings wait on an entry of their own (`isToTell`, the plan `{ to, warnings }`) until told, so a failed write loses none; that entry settles nothing, never moves the claim epoch and never refuses archiving or unregistering; `unregisterProject` tells them on its answer and ends the entry, and `settleOnStart` ends those of a project no longer registered. A write run inside another (`journaledWrite` nested, as a workflow switch's moves) leaves them to the outermost. One killed after `from` was removed publishes `to`'s `document.changed` as it ends: with `previous_path` when `planRename` (a resume plans a gone `from` in the mount that holds its path, its wiki links still naming it) finds no file still linking `from`, else with none, since someone else removed it; nothing when `findDocument` doesn't find `to`, so its mount is never guessed.
  A case-only rename where the volume ignores case (`docs/Guide.md` to `docs/guide.md`, ADR 0027, 2026-12-11) finds `to` as `from` itself, by `documentIdentity` (volume and file number, and the name its folder lists): it is planned `inPlace`, moved by `moveDocument` to a hidden `.<name>.rename-<8 hex>` and on to `to` under its own entry, whose plan names that hidden name, and `from` is never removed. Its settle (`settleInPlace`) finds the file by where it is: at the hidden name it is moved on, under `from`'s listed name the entry ends, under `to`'s the links are finished; anything else blocks.

## Mounting and unmounting

`mountDocs` and `unmountDocs` write only the descriptor, one whole item of `documentation` each, through `editListItems` in the markdown package ([editing profile](../../markdown/docs/editing-profile.md#lists-of-mappings)). They write nothing under a mount.

- **Checked before the lock:** the path form (`.` allowed), the default exclusions, the key (2 to 32 lowercase letters, digits and hyphens, starting with a letter; when not given it is made from the path's last segment: `docs`, `readme` for `README.md`, `root` for `.`), each exclusion pattern,
  the landing page's form, the expected revision and the idempotency key.
  Each failure is `invalid_input` with `details.reason` (`path_form`, `excluded`, `key`, `exclude`, `landing`).
- **Under the project lock**, as `editIssue` is: the branch gate (ADR 0008), the write journal with the operation `doc.mount` or `doc.unmount` and the file `project.md`, the idempotency key, a descriptor ShipFR must not write, and the expected revision of the descriptor (`conflict.stale_revision`).
  Then a key, path or overlap another mount has is `conflict.mount_exists`; a path that is missing, leaves the root or is a file that isn't Markdown is `invalid_input` (`missing`, `outside_root`, `not_markdown`); a landing page must be a document of the folder mount (`landing`).
- **Unmount** finds the item by `key` in the list as written, so a mount ShipFR skipped as invalid can still be removed; an unknown key is `not_found.mount`.
  Removing the last item removes the `documentation` key's lines too ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-05-the-last-unmount-removes-the-key-and-issues-link-at-creation-ship-3051)), so a project that never had the key gets back the descriptor it had before the mount, byte for byte.
- A list written in a form ShipFR can't change item by item (a flow list, a comment inside it, anchors, tags) is `edit.refused` with the reason, and nothing is written.
- A successful write publishes `project.edited` with `origin: "shipfr"` and `fields: ["documentation"]`. The reconciler records its revision, so the watcher never reports it again.
- It also marks the project's mounts as changed, so the service's watching asks for a reconcile and follows the new mounts ([live changes](#live-changes)).

## Links

An issue links documents through its `documents` list: paths relative to the project root, stored on the issue only. The document is never written.

- **Linking at creation** (`issue create --add-doc`, `CreateIssueInput.documents`): the paths' shape is checked first as for an edit's whole list (text without NUL, each once in NFC); then, under the project lock, each goes through `findDocument` before the file is created.
  A refusal is `not_found.document` with its reason and no file is written; the file gets each listed spelling, as a block list after `due`. A dry run makes the same check.
- **Adding** (`issue edit --add-doc`, `add_documents`, or a whole `documents` list): under the project lock, inside the write journal and after the idempotency receipt is checked, each path the list doesn't hold yet goes through `findDocument` (the steps above).
  A refusal is `not_found.document` with its reason and nothing is written; a found one is written in its listed spelling.
  A path already linked (compared in NFC) is kept where it is.
  The list is spliced like labels (`fieldEdit`), so it is source-preserving and revision-checked, and `issue.edited` lists `documents` in `fields`.
- **Removing** (`--remove-doc`, `remove_documents`) matches entries in NFC without looking at the disk, so a link whose document is gone can always be removed. Removing the last writes `documents: null`.
- **Resolving** (`issue show`): each entry resolves only when `findDocument` finds it and its listed path equals the entry in NFC, case included, so a link that works on a Mac works on Linux.
  Every other entry gets `resolved: false` with a reason and one `link.document_unresolved` warning on the issue; the issue stays valid and writable.
  `issue list` doesn't resolve links, so it never walks a mount.
- **The reverse side** (`doc show`'s `linked_issues`): the search index keeps each issue's links (ADR 0011): its `documents` and its body's links to documents (below).
  `linkedIssues` reads them through `SearchIndex.issueLinks`, which opens the file read-only, trusts them only for an issue file whose stamp is still the one indexed, and reads every other issue file itself (changed, new, or all of them when there is no usable index).
  So it is always current, works without the index, and writes nothing, not even the index.
  An issue that links a document both ways is listed once. Issues are sorted by readable number.

## Links between documents

A body links a document with an ordinary relative Markdown link ([ADR 0027](../../../docs/adr/0027-connected-documents.md)): `[the guide](../guide.md#install)` in a document, `[the spec](docs/spec.md)` in an issue body; or with a wiki link, `[[decision-3]]`, `[[docs/guide.md#install]]`, `[[guide|the guide]]`.

- **What counts** (`bodyDocumentLinks`): inline links and reference definitions (`readLinks` in markdown; code spans, fenced and indented code, HTML and images never), whose address, before any `?` or `#`, ends in `.md` or `.markdown` (any case).
  The address is resolved by `resolveAddress`, the rule images follow and the web app's `resolveDocLink` mirrors: against the document's folder, or the project root for an issue body; a scheme, `/` or `\` first, a backslash, a bad `%` escape or a climb above the root is no link; each segment is decoded once; the result is NFC.
  Each path counts once per body, with the first line of the file that names it (frontmatter counted: `bodyOffset`). A link to a section of the same page (`#install`) is none.
- **Derived from the body alone:** the path is not looked up, so the result holds until that file changes, and the index keeps it with the file's stamp and line (`IndexEntry.bodyLinks`, schema 10, [search](search.md)).
  Whether the path is a document is decided when it is read.
- **Wiki links** (`bodyWikiTargets`): `[[target]]`, `[[target#section]]`, `[[target|label]]`, read by `readWikiLinks` in markdown, where CommonMark reads text: never in code spans, fenced or indented code, HTML, an image (`![[x]]`) or a link's text, and `\[[` is an escape.
  Each target counts once per body (trimmed, NFC), with its first line; a link to a section of the same page (`[[#install]]`) is none.
  The index keeps the target raw (`IndexEntry.wikiLinks`), never resolved: which document a name or a record ID means depends on the other files.
- **Resolving a wiki target** (`resolveWikiTarget` in markdown, the same code the web app runs), in order: a record ID that one document has (several: ambiguous, and nothing later is tried); a listed path from the project root, exactly; for a target without `/`, a file name without its `.md` or `.markdown` (`[[guide]]` or `[[guide.md]]`), case and Unicode form ignored, that one document has (several: ambiguous). Otherwise it names no document.
  `wikiMatcher` decides whether a target names the shown document: a target that is not its path, its record ID or its file name is told apart by its text; for the others it walks the documents (no file opened), and reads their record IDs only for a target of a record ID's form, once per `doc show`.
- **`doc show`'s `linked_documents`** (`linkedDocuments`): every other document `doc list` lists (the same walk, no file opened), whose body links the shown document's listed path exactly, or has a wiki link that names it, by path, each with its mount and title.
  As `linkedIssues`, it reads `SearchIndex.documentLinks` read-only, trusts a row only while the document's stamp is the one indexed, and reads every other document itself, so an edit made outside ShipFR shows at once, without the index or a rebuild. Nothing is written.
  A document's link to itself is left out.

### Broken and ambiguous links

Every body link to a document is checked against the documents listed now ([ADR 0027](../../../docs/adr/0027-connected-documents.md#2026-12-06-broken-and-ambiguous-links-as-built-ship-3303)), never against anything stored resolved.

- **`linkCatalog`** builds, once per read, the listed paths (the walk `doc list` makes, no file opened), their case folds, the links skipped out of their mount and the wiki lookups; the record IDs only when a target of a record ID's form asks.
  `check(form, target)` answers `resolved` (with the path), `unresolved` (with the reason, and `listed_path` for `case_mismatch`), `ambiguous` (with every candidate), or `not_document` for a relative link out of every mount to a file that exists in the project (`../README.md`), which is no problem.
- **The reasons, in order:** a listed path is resolved unless it is over `limits.document_bytes` (`too_large`) or doesn't read as Markdown text (`not_markdown`; a file the caller knows reads, from a current index row with a title, is not opened). Otherwise a link skipped out of its mount is `outside_mount`; one that differs from a listed path only in case is `case_mismatch`; a path in no mount is `outside_mount` for a wiki link when the file exists; one its mount's exclusions leave out, that exists, is `excluded`; the rest are `missing`. A wiki target of a record ID's form that no document has is `no_record`.
- **`doc show` and `issue show`** add a warning for each problem (`bodyLinkWarnings`): `link.document_unresolved` or `link.document_ambiguous`, with the file's line and `details` (`target`, `form`, `reason`, `listed_path`, `candidates`), sorted by line. `doc show` resolves against the document's folder, `issue show` against the project root; both use the index's document rows to avoid opening linked documents, and `doc show` shares that read with its backlinks.
- **`listDocLinks`** reports every link of the project's document and issue bodies, each target once per file, by file then line, with what was checked; with `problems`, only the unresolved and ambiguous ones. It pages like `listDocs` (`limit`, `cursor` bound to the project and `problems`, `total`, `next_cursor`); `checked` counts the whole project. A file's links come from its index row while its stamp holds and from the file otherwise; with no usable index every file is read. Nothing is written.
- **One walk a call** (`DocumentWalk`, `documentWalk` in `src/docs.ts`): `doc show` and `listDocLinks` resolve the mounts, list the documents and read record IDs at most once, through one walk shared by the record lookup, the backlinks and the link checks. The walk notes what each read found (its record keys, or why it was skipped, never the text), so no document is opened twice in one call; `doc show`'s walk (`linksFor`) also notes the title and link targets of each read document with no current index row, so the backlinks never open one the record IDs read, even with no current index, and parse a body for its links only when they need them (on a current index, never). The checks are memoized per form and target, so a missing file linked from many files is looked for once.

## Images

A local image in a document or an issue body ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-05-local-images-in-documents-and-issue-bodies-ship-3053)). Code: `src/images.ts` (`resolveImageAddress`, `readImage`) and `src/image-types.ts` (`sniffImage`); tests: `test/images.test.ts`, `test/image-types.test.ts`.

1. **The document,** when there is one, is found as `doc show` finds it (`findDocument`); its folder is the base and its mount the bound. An issue body's base is the project root, bounded by the root (`.`) with the default exclusions.
2. **The address** is resolved against the base without touching the disk (`resolveImageAddress`): `http` and `https` are `remote`, any other scheme, `/` or `\` first, or a backslash `path_form`; the `?` and `#` part is dropped; each segment is decoded once; `..` climbs, never above the root (`outside_root`); the result passes `checkPathForm`.
3. **The bound:** outside the mount is `outside_mount` (`outside_root` for an issue body), and the mount's exclusions and the defaults are `excluded`. Then the name: `.svg` is `svg`, any name but `.png`, `.jpg`, `.jpeg`, `.gif` and `.webp` is `not_image`, and neither is opened.
4. **The disk:** `locateDocument` and `readDocument`, the document reads, with the mount's path and `limits.image_bytes` (10 MiB by default) as the limit; a file larger on disk is `too_large` before it is read.
5. **The bytes:** `sniffImage` reads PNG, JPEG, GIF and WebP headers for the type and pixel size, and names SVG text and a Git LFS pointer. Anything else is `not_image`; wider or taller than `MAX_IMAGE_SIDE` (16384 px) is `too_large`.

Every refusal is `not_found.image` with `details.path`, `details.resolved` (once known) and `details.reason`. `showImage` answers `ImageShow`; `readImage` adds the bytes, for the service's `GET /v1/image`. Both read only.

## Live changes

While the service runs, the reconciler (`createReconciler`, [ADR 0006](../../../docs/adr/0006-watching-project-files.md)) also compares each project's mounted documents:

- **What it compares** is exactly what `doc list` lists: the same `resolveMounts` and `collectDocuments` walk, with each mount's exclusions, first mount wins, links leaving the mount skipped.
  It keeps each listed file's stamp (its stats, opaque to core) and revision (null for a file that is listed but is not a document: too large, not UTF-8 text).
  A reconcile walks again, reads only the files whose stamp changed (for their revision only: it never parses them), and publishes one `document.changed` (`origin: "external"`) per difference, in path order:
  a new document, changed bytes, one gone (`revision: null`), and a rename (a gone path and a new path with the same revision, uniquely) as one change with `previous_path`.
  A stamp that moved with the same bytes (a `touch`) gives nothing.
- **Mount changes.** When the descriptor's mounts differ from what was seen (`key`, `path`, `exclude`), documents that came into or left view give no change; one listed both before and after is still compared.
  The result carries the new mounts (`mounts`), each with the filter its walk follows (`watchMountOf`), for the store's watcher.
  A mount or unmount through ShipFR marks the mounts stale in the sink and calls `onMountsChanged(uid)`.
- **No echo.** A document ShipFR writes is published as `document.changed` from `shipfr` at once.
  The reconciler's sink records its revision, and its next walk skips that path while it still has that revision, so the write is never reported again as `external`; an edit after it is.
  The reconciler takes no lock.
- **Search doesn't depend on it:** every search compares stamps itself ([search](search.md)).
