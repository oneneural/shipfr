# ADR 0011: Search through an index ShipFR can always rebuild

- **Status:** Accepted, 2026-12-03
- **Date:** 2026-12-03
- **Task:** SHIP-13.3 (SHIP-31, SHIP-32, SHIP-69), the Know slice (SHIP-13)
- **Deciders:** the maintainers

## Summary

`shipfr search`, the MCP tool `search` and `POST /v1/search` find issues and mounted documents by their words, a readable ID, a UID or a path. They answer from `index.sqlite` in the data folder, an SQLite FTS5 index that is only a copy of the files: before each answer the search compares every file's stamp in its scope with the index, reads only the files that changed, and answers in the same transaction. Deleting the file loses nothing.

## Context

ADR 0001 put search, backlinks and derived values in `index.sqlite`, rebuildable, and doc-3 kept it apart from `runtime.sqlite`, which holds claims, receipts and the write journal. SHIP-45 says reads never write a project file. Agents and people search across issues and documents (SHIP-31, SHIP-32). The service watches project folders (ADR 0006), but the CLI also runs in-process without it, and a watcher misses changes, so freshness can't depend on one.

## Decision

### What is indexed

- **Issues:** the readable ID, the title, the labels and the body (the fields a person searches by). An unreadable issue file is remembered by its stamp and matched by its ID only when it has one.
- **Links** (since SHIP-13.4, 2026-12-03, schema 2): each issue's `documents`, the reverse side of a link that `doc show` lists (ADR 0010).
- **Documents:** every document `doc list` lists under the project's mounts (ADR 0010): its title and body, by its path. A file the mount's exclusions leave out is never read, also through a symbolic link inside the mount that leads to it: such a link is not followed while listing, and `doc show` refuses it (reason `excluded`). Files too large or unreadable are remembered by stamp, with no text.

### Freshness without watching

A file's stamp is its inode, size, modification time and change time, read with `lstat`. Every search lists the issue folder and walks the mounts of the projects in scope (never opening a file), compares the stamps with the index, reads only new and changed files, and applies the changes and the query in one `BEGIN IMMEDIATE` transaction. A change is applied only where the index still holds the stamp the search saw, so a slower search never overwrites what a faster one wrote, and every answer reflects the files at the moment its search began.

### Scope

The project the command runs in; every registered project with `--all`, or when the folder is in none; `--project` names one. A workspace search also forgets the index rows of projects no longer registered. A project paused by a branch switch (ADR 0008) is searched with its warning.

### Queries and results

Words are separated by spaces and all must match; `"a phrase"` matches in order; the last word also matches the start of a longer word. Case and accents are ignored (FTS5 `unicode61 remove_diacritics 2`). Nothing else is syntax: each part is quoted for FTS5, so `NEAR(`, `*`, `-`, `:` and `^` are plain text. The query is at most 500 characters.

An exact readable ID (any case, leading zeros ignored), UID or document path comes first, once, with `match` `id` or `path`. Text matches follow, ordered by bm25 with weights ID 5, title 10, labels 3, body 1. Each hit has a one-line snippet and `highlights`, `[start, end)` UTF-16 ranges in it, never markup. `limit` (1 to 100, default 20) and `offset` page the results; MCP pages with an opaque cursor.

### Who writes it

Only `search` and `index rebuild` write `index.sqlite`; `index status` opens it read-only and only compares stamps. `doc show` (since SHIP-13.4) opens it read-only for the links of the issues whose stamps still match, reads the other issue files itself, and never writes it, so its linked issues are current with or without an index. Issue and document reads and writes never touch it. A browser signed in with the cookie may search and read the status, never rebuild.

### The file

`index.sqlite` is created with mode 0600 before SQLite opens it, carries `application_id` `0x53485049` ("SHPI") and `user_version` 2 (1 before SHIP-13.4 added links), and uses a rollback journal (`journal_mode DELETE`, so a read-only look makes no `-wal` or `-shm` file) with `synchronous NORMAL`. A schema change raises `user_version`; there are no migrations.

| Found at `index.sqlite` | Search | `index rebuild` |
| --- | --- | --- |
| Nothing | Makes it (removing a stale `-journal`, `-wal` or `-shm` first) | Makes it |
| ShipFR's, current | Uses it | Empties it and builds it again |
| ShipFR's, older version | Empties it in place and builds it, warning `index.rebuilt` | The same |
| Damaged, or not a database | Replaces it, warning `index.rebuilt` | The same |
| A newer ShipFR's | Leaves it, answers from an index in memory, warning `index.bypassed` | Replaces it |
| Another program's SQLite database | Leaves it, answers from memory, warning naming the file | Refuses: `store.index_unavailable`, reason `foreign`, hint to move it away |
| A link, a folder, unwritable | Leaves it, answers from memory with a warning | Refuses |
| Busy past 5 s | Answers from memory, warning | `store.locked` |

Deleted while a process has it open, it is opened again on the next search. Without FTS5 in Node's SQLite, search and the index commands fail with `store.index_unavailable` (reason `no_fts5`) and everything else works.

## Alternatives considered

- **Watching instead of comparing stamps.** Faster in a running service, but the CLI runs without it and watchers miss changes (SHIP-13.11). Comparing stamps costs one `lstat` per file; on 2,500 issues and 1,000 documents a warm search takes about as long as `issue list`. Watching can later make the comparison skip unchanged projects (SHIP-13.12).
- **A table in `runtime.sqlite`.** One file fewer, but a damaged or foreign index would then put claims and receipts at risk, and the runtime store is never recreated by design.
- **Scanning files on every search with no index.** No state, but no ranking, and every search reads every byte.
- **WAL journal mode,** as for the runtime store. Better concurrency, but `index status` must never create files, and opening a WAL database, even read-only, can create its `-shm` file.

## Consequences

- Search is always current, from every client, with or without the service.
- The first search on a machine builds the index: 0.8 s for 2,500 issues and 1,000 documents, measured on macOS in SHIP-13.3, so no progress message is shown.
- A search writes to the data folder. It is no longer a pure read in the SHIP-45 sense, but it changes only the derived index, never a project file, the registry or the runtime store.
- Two processes that search at once both answer correctly; one may wait for the other's transaction.

## 2026-12-05: Issue show and the context pack read and repair the issue rows (SHIP-300.3)

A UID is in no file name, so finding one read every issue file: about 340 ms for `issue show` and for a context pack with prerequisites on 2,500 issues (ADR 0015). The index already holds each issue file's stamp, UID, ID, title and status, so it becomes the lookup from a UID to its file. The maintainers chose where it lives and how it is repaired (SHIP-300.3 plan, answers 1-A and 2-A, 2026-12-05), within the direction for M3's daily-use slice (doc-1, decision-45).

**What is indexed.** Schema 4 (`user_version` 4) adds each issue's `blocked_by` (a JSON list) and `parent_uid` to its entry, which `issue show` needs for what an issue blocks, its children and the checks across files. As before, an older file is emptied and built again by the next writer; until then reads treat it as no index. A row whose `blocked_by` isn't a list of texts is left out of the rows a read gets, so that file is read.

**Reading, under `doc show`'s rule.** `issue show` and the context pack list and stamp the issue folder, read the project's issue rows read-only, and let a row stand in for its file only while the file's stamp is the one indexed. Every other file (new, changed, renamed, or all of them with no usable index) is read; a row whose file is no longer listed is ignored. The issue a read shows, and a pack's prerequisites, are always read from their files; one that no longer says what its row said makes the read fall back to every file. So the answer is always the one reading every file gives: after a hand edit, a Git checkout, a rename, or a UID copied into another file in place or as a new file. The files stay the source of truth, and a read that can't use the index (missing, older, newer, damaged, busy, no FTS5) is only slower.

**Who writes it, amended.** Search and `index rebuild` write it as before. `issue show` and the context pack also write it, after their answer, and only to bring that project's issue rows up to date with the files they had to read, dropping the rows of files no longer listed: one `BEGIN IMMEDIATE` transaction with search's stamp guard, so a change lands only where the index still holds what the read saw. They never make the data folder, leave document rows alone (so `index status` may still call the project stale until a search), and skip the write silently when the open would use memory (no data folder, busy, newer, another program's file, a link, unwritable) or fails. `doc show`, `index status` and every other read still never write it. The first such read of a project with no rows reads every file and writes them all (372 ms against 322 ms with no index at all, 2,500 issues); every later read reads only what changed.

**Consequences.** Like search, these two reads now write to the data folder: only the derived index, never a project file, the registry or the runtime store. `apps/shipfr/test/read-never-writes.test.ts` checks that they change nothing but `index.sqlite`, and nothing at all once the rows are current. Listing stamps also got faster for search: the store stats each issue file synchronously on a path joined once, instead of awaiting 2,500 stats one after another (about 5 ms against 23 ms on 2,500 files).

## 2026-12-05: Comments are indexed (SHIP-300.4)

[ADR 0021](0021-comments-are-one-markdown-file-each.md) adds comment files to what the index holds.

- **What is indexed.** Schema 5 (`user_version` 5) adds entries of kind `comment`, one per file in `.shipfr/comments/`, listed and stamped with the issue files and read only when their stamp changed. A comment's body is its text, its ID its reference; its entry keeps its issue's UID (in `parent_uid`), its `actor` and its `created_at`. A comments folder that can't be listed leaves comments out of that answer, not the project. As for every schema change, an older file is emptied and built again by the next writer, and a newer one is left alone.
- **What a hit is.** A comment's match is a hit of its own, kind `comment`: the comment's ID and UID, its issue's UID and ID, its issue's title as the hit's title (joined from the issue's row at query time), its actor, `created_at` and file. Exact matches stay issues' and documents'. `index status` still counts issues and documents only.

## 2026-12-05: Plain snippets, headings and ranking (SHIP-311.1)

A result now says why it matched, the same in the CLI, MCP and the browser (SHIP-124, SHIP-267). This replaces the ranking and snippets of [Queries and results](#queries-and-results); the query rules are unchanged.

- **What is indexed.** Schema 6 (`user_version` 6) indexes every body as plain text: `plainText` in `@shipfr/markdown` drops heading marks, emphasis, link targets, code fences and backticks, list and quote marks, table pipes, HTML tags and link definitions, and keeps each line of text a line. Each entry also keeps its headings, as an FTS5 column of their own and as their places in the body, and a `deps` table holds each issue's `blocked_by`. An older file is emptied and built again by the next search, with `index.rebuilt`, as for every schema change; `apps/shipfr/test/search-snippets.test.ts` checks that an old-shape file comes back with the same results.
- **Ranking.** The exact ID, UID or path first, as before. Then text matches in three tiers: every word in the ID or path or the title; every word in the headings or the labels; the rest. Inside a tier the more linked item comes first (an issue's linked documents, its `blocked_by` and the issues it blocks; the issues linking a document), then bm25 with weights ID or path 5, title 10, labels 3, headings 4, body 1, then the project and the path.
- **Snippets.** Plain text, at most about 160 characters, `…` where cut, taken from the window of the body holding the most matches and kept inside the section the match is in; `highlights` mark the words as before. Each hit gains `heading` (the nearest heading above the match, null at the top or under the title's own heading) and `archived` (its project is archived; ADR 0013). The store marks only the rows of the page (`highlight()`), and core cuts the window, so no Markdown parser runs at query time.
- **Why a line reader, not a parser.** On the 478 Markdown files of ShipFR's own tracker (3.1 MB), `mdast-util-from-markdown` took 440 ms (930 ms with GFM) and the line reader 70 ms, on 2026-12-05 on macOS. A full parse would have made a first index several times slower for little gain in a snippet; the line reader's headings matched the parser's on all 558 files compared (tracker, docs and this repository's docs).

## 2026-12-05: Filters run in the index (SHIP-311.2)

A search narrows by kind, issue type, status, label, assignee and claim holder, in the CLI, MCP and the browser (SHIP-123). No file format change.

- **What is indexed.** Schema 7 (`user_version` 7) keeps, on each issue entry, its type, assignee, labels, its place in the project's manual order (ADR 0018) and the fields its file breaks. An older file is emptied and built again by the next search, with `index.rebuilt`, as for every schema change.
- **Where filters run.** In SQL over the entries, in the search's own transaction, exact rows included: a filter reads no file. A status is resolved in each project's workflow first (a state by slug or label, else a category); the claim holder's issues come from the runtime store, read-only, as UIDs. A field a file breaks keeps that issue under that field's filter, as `issue list` does, so a problem never hides behind a filter.
- **Kinds.** Type, status, label, assignee and claim holder are issue fields: with any of them documents and comments are left out, and the result says so.
- **No words.** With filters alone, the answer is what they keep: issues in their project's manual order, then documents and comments by path.
- **Speed.** A filtered search of 2,500 issues, with its counts, takes less than twice the CPU time of the same search unfiltered (`packages/store/test/index-store.test.ts`).

## 2026-12-06: Link rows have a kind (SHIP-330.1)

Schema 8 (`user_version` 8) gives each row of `links` a `kind`: `documents` for an issue's `documents` entry, `body` for a document path an issue's or a document's body links to ([ADR 0027](0027-connected-documents.md)), with that body link's first `line`. A body link's path is derived from the file alone, so it is kept with the file's stamp like every other value. `doc show` reads the document rows read-only (`documentLinks`) as it reads the issue rows, trusting a row only while its stamp holds. Ranking counts body links among an item's links. An older file is emptied and built again by the next search, as for every schema change.
