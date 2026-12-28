# Search

How core finds issues, documents and comments ([ADR 0011](../../../docs/adr/0011-search-through-a-rebuildable-index.md)).
Code: `src/search.ts` (`search`, `checkSearchInput`), `src/search-query.ts` (words, phrases and exact references), `src/snippet.ts` (snippets and their headings), `src/index-files.ts` (what each file contributes, stamps, updates) and `src/index-admin.ts` (`indexStatus`, `rebuildIndex`).
The index itself is the store's `SearchIndex` port.

## Scope

`createShipfr().search` searches the project the scope resolves to; with `all`, or when `cwd` is in no project and no `--project` is named, every registered project.
A project whose folder is gone is left out of a workspace search, listed in its `unavailable` with a `project.unavailable` warning, and refused (`project.unavailable`) when named.
A workspace search leaves archived projects out and counts them in `archived_left_out`, unless `archived` (refused with a project, `details.field: archived`); a search of one project searches it, archived or not (ADR 0013).
A project paused by a branch switch is searched, with its warning (ADR 0008).
`all` with `project` is `invalid_input` (`details.field: all`).

## Bringing the index up to date

For each project in scope, `currentFiles` lists what the index should hold without opening a file: the issue files' stamps (`ContentReader.stampIssueFiles`) and every document `doc list` would list (`collectDocuments`, the same walk, so exclusions, links and mounts are the same rules).
`updateOf` compares those stamps with the index's (`IndexSession.stamps`), reads only the files that are new or changed, 16 at a time, and drops the ones that are gone.
Each change carries the stamp it expects to replace, so the store applies it only if no other search got there first.

An issue contributes its ID, title, labels (joined by spaces) and body, and is indexed with its UID, status (checked for its form only, as `viewIssue` reads it with no workflow), `idKey` (`ATL-42`, upper case, no leading zeros), its `documents` in NFC as `links` (schema 2),
which `doc show` reads for its linked issues ([documents](documents.md#links)), and its `blocked_by` and `parent_uid` (schema 4), which the lookup below reads. Since schema 13 `blocked_by` holds a link mapping as this project's when it names the descriptor's `uid`, as the view reads it (a fork's carried mapping naming the original is the original's).
A document contributes its path, title and body, its mount key, and its `archived_at` as `doc show` reads it (schema 11; [documents](documents.md#archive)).
An issue's and a document's body links to document paths (`bodyDocumentLinks`, [documents](documents.md#links-between-documents)) are kept too, each with its kind (`documents` or `body`) and a body link's first line (schema 8), and so are its wiki links' targets, raw, of kind `wiki` (`bodyWikiTargets`, schema 9). Since schema 10 a link's line is the file's, frontmatter counted, so `doc links` and the warnings name the line an editor shows.
Every body is indexed as plain text (`plainText` from `@shipfr/markdown`, in NFC): no Markdown syntax, each line of text a line, with its headings as a column of their own and their places in the body (schema 6).
A file that can't be read or is too large is kept with its stamp and no text, so it isn't read again until it changes.
A file on which ShipFR's own reading fails never stops the update of the others: it is kept without its text, found by its path, and each search or rebuild gives one `file.unreadable` warning for each project, which names the first five such files and counts the rest (`src/unread.ts`).
Its row's stamp is `unread <version> <stamp>` (`unreadStamp`), never the file's own, so no reader takes the row for the file; it is read again when it changes or when another version of ShipFR updates the index, and `index status` counts it as current until then.
The reads beside the index (`issue show`, `doc show`, `doc list`, `doc links`) leave such a file out with the same warning, and `viewIssue` shows an issue file whose reading fails as one that can't be read. A port's failure, such as a busy lock, is never taken for a file's.

A comment file ([comments](comments.md)) is an entry of kind `comment`, listed and stamped with the issue files (`stampCommentFiles`; while a comments folder can't be listed, the index's comments stay as they are).
A folder that is a link out of the project holds nothing: its rows go, and the search warns with the link's name (`file.unreadable`).
It contributes its body, with its ID as the reference, and keeps its issue's UID as `parentUid`, its `actor` and `created_at`.
It is never an exact hit.
Its row comes back with its issue's ID and title, and `hitOf` makes it a `CommentHit` whose title is the issue's.
A document's row comes back with its `archived_at`, which `hitOf` gives the `DocumentHit`; the hit's `archived` stays its project's.
`countKeys` counts issues and documents only.

## The query

`parseTerms`: words split on white space; `"..."` is one phrase (an unclosed quote runs to the end); the last plain word is also a prefix; a part with no letter or digit is dropped.
Nothing is syntax.
`exactOf`: the query as a readable ID, a UID (lower-cased) and a path (NFC, lower-cased).
Input is checked first (`checkSearchInput`): a query of 1 to 500 characters without NUL, `limit` 1 to 100 (default 20), `offset` 0 or more.

## Answering

One `IndexSession.commit` applies every project's changes and runs the query in the same transaction.
The exact hits come first (`match` `id` or `path`), then the text hits in the store's order:

1. every word in the ID or path or the title;
2. every word in the headings or the labels;
3. the rest (the words anywhere, the body included).

In each, an archived document after the active hits (since schema 11), then the more linked item first: for an issue, the documents it links (its `documents` and, since schema 8, its body's links; since 9, its wiki links), its `blocked_by` and the issues of its project it blocks; for a document, the issues and documents of its project that link it (a wiki link only when its target is the document's path); a comment has none.
Then bm25 (ID or path 5, title 10, labels 3, headings 4, body 1), then the project and the path.
The store pages the whole answer (`limit` and `offset`, exact rows first), so `total` counts both and only the rows shown have their matches marked.
Tested on fixed fixtures in `packages/store/test/index-store.test.ts` and `apps/shipfr/test/search-snippets.test.ts`.

**Snippets** (`snippetAround`, `snippetHead`): plain text on one line, at most about 160 characters (`SEARCH_SNIPPET_CHARS`).
For a text hit, the store gives the whole plain body and title with every match marked, and core takes the window of the body holding the most matches (the earliest on a tie), kept inside the section the match is in (it never runs across a heading), cut at words, with `…` on a side it cut and the ranges moved to match.
`heading` names that section's heading (the matched heading itself when the match is in one); it is null above every heading and when the heading is the title.
With no match in the body, the snippet is the title when it matched, else the start of the body; an exact hit's is the start of the body, leaving out a first heading that is the title. A heading longer than that start leaves the snippet empty.

An issue hit's `status_label` and `status_category` are its state's in its project's workflow (`readWorkflow`, read only for the projects with issue hits on the page); null when the status isn't one of its states or the workflow can't be read.

`archived` is true for every hit of an archived project (ADR 0013): a workspace search leaves those projects out unless `archived`, and a search of the project finds them.

## Filters

`SearchInput` narrows a search by `kind`, `type`, `status`, `label`, `assignee` and `claimed_by`, alone or with words ([ADR 0011](../../../docs/adr/0011-search-through-a-rebuildable-index.md#2026-12-05-filters-run-in-the-index-ship-3112)); each one given must hold.

- **Checked first** (`checkSearchInput`): the forms, a kind ShipFR knows, labels split at commas, and words or a filter.
- **Status:** each project resolves it in its own workflow: a state by slug or label (`findState`), else every state of that category. A word no project has as a state and that is no category is refused, listing the states and the categories. A project whose workflow is invalid compares the slug as written (ADR 0012).
- **Type:** types are free-form slugs (ADR 0017), so the known ones are those the projects' issues have: the store returns them with the answer, and a type none has is refused with them listed.
- **Claim holder:** the live claims of each project, read once from the runtime store, read-only and only when `claimed_by` or `facets` needs them; the issues the actor holds go to the index as UIDs.
- **In the index:** every filter is SQL over `entries` in the search's own transaction (`IndexFilter`), exact rows included, so no file is read for it. The entry keeps an issue's type, assignee, labels, its place in the manual order and `unread`, the fields its file breaks: a filter on one keeps the issue, and so does the status filter for an issue without a status, as `issue list` does.
- **Kinds:** type, status, label, assignee and claim holder are issue fields, so with any of them documents and comments are left out; `kinds_left_out` says which. `kinds` counts the matches of each kind under every filter but `kind`.
- **No words:** `list` asks the store for every row the filter keeps: issues in their project's manual order (rank, else the ID's number key, ADR 0018), then documents and comments by path.
- **Facets** (`facets`, for the browser): each filter's values among the matches, each counted without its own filter (labels with theirs, since they add up); statuses come with the first workflow's label and category.
- **Speed:** a filtered search of 2,500 issues takes less than twice the CPU time of the same search unfiltered, measured in the same run (`packages/store/test/index-store.test.ts`).

If the commit fails with `store.locked` on the file, the search runs again on `open({ memory: true })` and warns `index.bypassed`. The index's own notes (rebuilt, bypassed) become warnings. Search writes nothing but the index.

## Status and rebuild

`indexStatus` calls `SearchIndex.inspect` (read-only) and compares stamps without reading files: each project is `fresh`, `stale` (with `out_of_date`, the files that differ), `empty` (never indexed) or `unavailable` (its folder or its issue folder can't be listed).
`rebuildIndex` opens the index with `rebuild`, reads every file of the chosen projects (`--project`, else all) and replaces their rows, or all rows.

## Finding issues by UID

A UID is in no file name, so finding one used to read every issue file. `issue show` and the context pack find issues through the lookup instead (`src/issue-lookup.ts`, `lookupIssues`):

1. **List and stamp** the issue folder (`stampIssueFiles`; no file is opened), and read the project's rows from the index read-only (`SearchIndex.issueLinks`). No usable index (missing, older, newer, damaged, busy, no FTS5) is no rows.
2. **A row stands in for its file only while the file's stamp is the one indexed** (`standInIssue`):
   it carries the UID, ID, title, status, `blocked_by` and `parent_uid`, which is all other issues' rows in a view (`blockers`, `blocks`, `parent`, `children`, their progress) and the checks across files (`checkIssueSet`: duplicate UIDs and IDs, unresolved links, cycles) read.
   The row's status counts only when it is one of the workflow's states, as a full read decides.
   Every other listed file (new, changed, renamed, or all of them without rows) is read and viewed as `loadProjectIssues` views it.
   A row whose file is no longer listed is ignored.
3. **The files a read shows are always read** (`complete`): the shown issue, a pack's prerequisites.
   One that no longer says what its row said (it changed after it was stamped) makes the read fall back to every file.
   The set is then checked across files and sorted as `loadProjectIssues` does, so the answer is the one reading every file gives:
   tested in `packages/core/test/issue-lookup.test.ts` (a hand edit, a rename, a UID copied in place or in a new file, a deleted file, no index, an unusable index) and `apps/shipfr/test/uid-lookup.test.ts` (the same and a Git checkout, from the CLI).
4. **Repair** (`repair`, after the answer): the files read in step 2 become rows and the rows of files no longer listed are dropped, in one commit with search's stamp guard.
   Only the index is written, never a project file; `open` is skipped silently when it would use memory (no data folder, busy, newer, another program's file) or fails.
   The first read of a project without rows reads every file and writes them all; later reads read only what changed.
