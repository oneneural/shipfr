# Search

How core finds issues and documents (SHIP-13.3, [ADR 0011](../../../docs/adr/0011-search-through-a-rebuildable-index.md)). Code: `src/search.ts` (`search`, `checkSearchInput`), `src/search-query.ts` (words, phrases and exact references), `src/index-files.ts` (what each file contributes, stamps, updates) and `src/index-admin.ts` (`indexStatus`, `rebuildIndex`). The index itself is the store's `SearchIndex` port.

## Scope

`createShipfr().search` searches the project the scope resolves to; with `all`, or when `cwd` is in no project and no `--project` is named, every registered project. A project whose folder is gone is left out of a workspace search and refused (`not_found.project`) when named. A project paused by a branch switch is searched, with its warning (ADR 0008). `all` with `project` is `invalid_input` (`details.field: all`).

## Bringing the index up to date

For each project in scope, `currentFiles` lists what the index should hold without opening a file: the issue files' stamps (`ContentReader.stampIssueFiles`) and every document `doc list` would list (`collectDocuments`, the same walk, so exclusions, links and mounts are the same rules). `updateOf` compares those stamps with the index's (`IndexSession.stamps`), reads only the files that are new or changed, 16 at a time, and drops the ones that are gone. Each change carries the stamp it expects to replace, so the store applies it only if no other search got there first.

An issue contributes its ID, title, labels (joined by spaces) and body, and is indexed with its UID, status, `idKey` (`ATL-42`, upper case, no leading zeros) and its `documents` in NFC as `links` (schema 2, SHIP-13.4), which `doc show` reads for its linked issues ([documents](documents.md#links)). A document contributes its path, title and body, and its mount key. A file that can't be read or is too large is kept with its stamp and no text, so it isn't read again until it changes.

## The query

`parseTerms`: words split on white space; `"..."` is one phrase (an unclosed quote runs to the end); the last plain word is also a prefix; a part with no letter or digit is dropped. Nothing is syntax. `exactOf`: the query as a readable ID, a UID (lower-cased) and a path (NFC, lower-cased). Input is checked first (`checkSearchInput`): a query of 1 to 500 characters without NUL, `limit` 1 to 100 (default 20), `offset` 0 or more.

## Answering

One `IndexSession.commit` applies every project's changes and runs the query in the same transaction. The exact hits come first (`match` `id` or `path`, snippet from the start of the body), then the text hits in the store's order; core asks for `offset + limit` text rows and slices the page, so `total` counts both. A text hit's snippet is the body's when a match is in it, else the title's, else the start of the body.

If the commit fails with `store.locked` on the file, the search runs again on `open({ memory: true })` and warns `index.bypassed`. The index's own notes (rebuilt, bypassed) become warnings. Search writes nothing but the index.

## Status and rebuild

`indexStatus` calls `SearchIndex.inspect` (read-only) and compares stamps without reading files: each project is `fresh`, `stale` (with `out_of_date`, the files that differ), `empty` (never indexed) or `unavailable` (its issue folder can't be listed). `rebuildIndex` opens the index with `rebuild`, reads every file of the chosen projects (`--project`, else all) and replaces their rows, or all rows.
