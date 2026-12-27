# ADR 0021: Comments are one Markdown file each

- **Status:** Accepted, 2026-12-25. Proposed 2026-12-05 (answers 1-A, 2-a, 3-b), within the direction that comments are Markdown files (decision-48, item 5). Amended 2026-12-27 by SHIP-428 ([comments written in the web app](#2026-12-27-comments-written-in-the-web-app-ship-428)).
- **Date:** 2026-12-05
- **Task:** SHIP-300.4, in M3 (SHIP-300); the comment part of SHIP-75
- **Deciders:** the maintainers

## Summary

People and agents comment on issues from the CLI and MCP, and every reader sees the comments: `issue show`, `issue comments`, the context pack and search. As decided:

- **One file per comment,** flat in `.shipfr/comments/`, named `<issue ID>-c<n>.md` (`ATL-42-c3.md`). The body is the comment's Markdown and nothing else.
- **Attributed** as ADR 0014 attributes writes: `actor`, `agent`, `via` and `session` in the file, in the result and in the change event.
- **Ordered** by `created_at`, then by the number.
- **No clobbering by construction.** Every comment is a new file, created exclusively under the project lock and never overwritten, so two writers commenting at once both keep their comment. A comment needs no claim and no expected revision, and never changes the issue file.
- **Append-only from ShipFR** in this version: ShipFR never edits or deletes a comment. A person may, by hand.
- **Format v1 holds.** The folder was reserved by ADR 0001, issue files don't change, and `schema_version` stays 1. The search index moves to schema 5 and rebuilds itself.

## Context

SHIP-75 asks for comments in M3. The maintainers want them as Markdown files ("are comments also markdown files in our system, im hoping it is, since markdown is a first class candidate", decision-48, item 5, 2026-12-04), and ADR 0001 reserves `.shipfr/comments/` for them. The import design waits on this format: ADR 0019 carries comment records in its bundle and keeps them out (`comments: wait`) until it exists.

What is built today (v0.11.0-pre.4):

- **Executions** are files of their own in `.shipfr/executions/`, named `<issue ID>-e<n>.md`, numbered under the project lock and created through a temporary file hard-linked to its name, so an existing file is never replaced ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)).
- **Writes** take the project lock, settle the write journal and check the pause, and an `idempotency_key` makes a resend return the first answer ([ADR 0001](0001-file-format-v1.md), SHIP-67).
- **Plans, notes and summaries** are body sections of the issue file, written under a claim with an expected revision ([sections](../../packages/core/docs/sections.md)).
- **Search** indexes issue and document files by stamp in `index.sqlite`, which ShipFR can always rebuild ([ADR 0011](0011-search-through-a-rebuildable-index.md)).
- **The context pack** renders an issue's sources within a byte budget and names everything it leaves out ([ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md)).

Comments are stored data, so their form is fixed before code writes them, as for ADR 0001, 0012, 0014 and 0018.

## Decision

### Where comments live (1-A)

| Layout | For | Against |
| --- | --- | --- |
| **A. One file per comment, flat: `.shipfr/comments/<issue ID>-c<n>.md` (chosen)** | Every comment is a new file created exclusively, so no two writers ever touch the same file: not in ShipFR, not in an editor, not in a Git merge of different files. The body is free Markdown with no heading rules. It mirrors executions: the same create path, the same name filter for one issue, one folder to list | Many small files: 2,500 issues with 4 comments each is 10,000 files in one folder, one listing and one stat each for search. Two Git branches that each add `ATL-9-c3` conflict (add/add), the limit ADR 0014 accepts for executions until M5's sync |
| B. One file per comment, a folder per issue: `.shipfr/comments/<ID>/c<n>.md` | Listing one issue's comments reads one small folder | Breaks ADR 0001's "files directly in the folder, subfolders reserved" convention that issues and executions keep; a folder per issue to create, watch and clean up; little gain over A's name filter |
| C. One file per issue: `.shipfr/comments/<ID>.md`, comments appended as entries | Few files; the append model of execution entries | Every comment rewrites a shared file: an editor saving a stale buffer drops comments, two branches commenting on one issue always conflict, and comment text needs heading guards because entries are headings |

A `## Comments` body section in the issue file (ADR 0019's option B) was ruled out by decision-48: it is not a file per comment, and it would change the issue's revision on every comment and make other writers' edits stale.

### Names (2-a)

| Option | Example | For | Against |
| --- | --- | --- | --- |
| **a. Numbered (chosen)** | `ATL-42-c3` | Short, readable references, like executions | Two branches that comment on one issue can both make `-c3` (add/add in Git), accepted as for executions |
| b. Time and a random part | `ATL-42-c20261205T031000Z-7f3a` | Never collide across branches | Long references nobody types |

### The comment file

- **ID:** the issue's readable ID (dotted for a child, `ATL-1.2-c1`), `-c`, and a number. The number is one more than the highest among the issue's comments, by file name and by frontmatter `id`, found under the project lock. Input is any case. The file name is the ID and `.md`, never renamed. The **UID** (UUIDv7) is the comment's identity.
- **Frontmatter,** written in this order:

| Key | Required | Value |
| --- | --- | --- |
| `schema_version` | yes | `1` |
| `uid` | yes | The comment's UID |
| `id` | yes | `<issue ID>-c<n>` |
| `project_uid` | yes | The descriptor's `uid`; another is `validation.project_mismatch` |
| `issue_uid` | yes | The issue's UID |
| `actor` | yes | Who wrote it: `--actor` or `SHIPFR_ACTOR`, else the user name, on the CLI; the session's actor on MCP |
| `agent` | no | The MCP session's agent profile (ADR 0014): a label, not proof |
| `via` | yes | `cli`, or `mcp` and the client's name |
| `session` | no | The MCP session's UID |
| `created_at` | yes | UTC, whole seconds, stamped under the lock |
| `reply_to` | no | Reserved for threads: the UID of the comment it answers. ShipFR doesn't write it in this version; reads show it as the answered comment's ID |
| `extensions` | no | Namespaces, as ADR 0001 |

- Rule breaks are ADR 0001's `validation.*` diagnostics; a file named for one ID whose `id` is another is the warning `identity.file_name_mismatch`. Such a file is listed with its diagnostics, as an issue is, and its body is still shown when it can be read.
- **Body:** the comment's Markdown as given, with line endings written as LF, blank lines trimmed at both ends and one final newline. Nothing else is in the file, so any Markdown is allowed. An empty comment is refused (`invalid_input`, field `body`), and so is one over **64 KiB**, the limit of an execution entry (the plan said 1 MiB; a comment is a message, and 64 KiB keeps 20 of them inside a context pack's reach).
- **The issue file never changes** when it is commented on, so a comment never makes another writer's `expected_revision` stale.

### Attribution and order

- Attribution is ADR 0014's: `actor`, `agent`, `via` and `session`, in the file, in the result's `meta.attribution` (MCP) and in the `comment.added` event. An idempotent resend is matched without the author, so a resend from a new session still gets the first comment.
- **Order:** by `created_at`, then by the number, then by file name. ShipFR's own writes number and stamp under the lock, so both orders agree; an import numbers in the source's time order.

### Writing, and two writers at once (AC-5)

1. `addComment` checks the text and the author, then takes the project lock, checks the pause and settles the write journal, as every write does.
2. Under the lock it finds the issue, lists `.shipfr/comments/`, picks the next number and creates the file through a temporary file hard-linked to its name. Two ShipFR writers land in lock order as `-c1` and `-c2`.
3. If a file with that name appears anyway (a hand copy, or a writer on another machine without this lock), the link fails, and the write takes the next number and tries again, up to three times, then answers `conflict.issue_exists`.
4. The write is journaled (`comment.add`): a process stopped after the file landed is settled forward by the next write, and one stopped before is settled back, so a keyed resend writes the comment once.
5. No claim and no expected revision: people and agents both comment, and a comment depends on nothing.

### What reads see

- **`issue show`** (CLI, MCP `issue_show`, the service): `comments: { total, latest }`, the latest 20 in order. Only the issue's files are read: a name with the issue's ID and `-c` picks the candidates, and `issue_uid` must name the issue. A comments folder that can't be listed gives no comments and the warning `comments.unreadable`. The CLI prints them last, under "Comments", and names `shipfr issue comments <ref>` when some are earlier.
- **`issue comments <ref>`** (CLI) and **`issue_comments`** (MCP): every comment, oldest first, paged with `--limit` and `--offset` (default 50, at most 200), or MCP's cursor.
- **The context pack:** a "Comments" section after the handoff. Each comment is a level-3 heading with its ID, then its source, author, time and revision, then its text fenced. It is filled after the issue's body and before document texts, newest first, each comment whole or not at all, at most 20. What is left out is named: `section: comments`, `reason: limit` ("N more") or `budget`, and `read_with: issue_comments <ref>`.
- **Search:** each comment file is an index entry of kind `comment`, listed and stamped like issue files and read only when it changed. Its body is indexed and its ID is its reference. A hit is a new kind, `comment`, with the comment's ID and UID, its issue's UID, ID and title (the hit's title), its actor, `created_at` and file. The index schema moves to 5, so an older index is emptied and built again, as ADR 0011 does for every schema change. The CLI shows a hit as the comment on its issue. The web leaves comment hits out until it shows comments (below; it does since SHIP-300.5).

### Surfaces

- **CLI:** `shipfr issue comment <ref> [text] [--body-file <path|->] [--actor <name>] [--idempotency-key <key>]`. The text and `--body-file` together, or neither, is a usage error (exit 2). `--body-file -` reads standard input. And `shipfr issue comments <ref> [--limit n] [--offset n]`.
- **MCP:** `issue_comment` (`ref`, `body`, `project`, `idempotency_key`; the author is always the session's, never an argument) and `issue_comments` (paged). Thirty-seven tools become thirty-nine.
- **The service:** `POST /v1/addComment` and `POST /v1/listComments`, as every method. Both need the token: the browser's cookie can't call them (ADR 0020's list is unchanged), though it reads the comments `showIssue` carries.
- **Events:** `comment.added` (origin `shipfr`) on ShipFR's writes, naming the issue and the comment.

### Not in this ADR's task

- **The browser's view** (SHIP-300.4's AC-4) moves to its own sub-issue (3-b): a read-only, live "Comments" section on the issue page and comment hits in the web's search. Watching `.shipfr/comments/` for changes made outside ShipFR goes with it, since only the browser needs those live.
- **Editing and deleting** a comment from ShipFR, guarded by the comment file's revision.
- **Threads:** `reply_to` is reserved and read, not written.

### Importing and exporting comments (ADR 0019)

There is no bundle importer on main yet, so this is the format an import writes, not code:

- A bundle `comment` record becomes a comment file of the imported issue: `issue_uid` the new issue's UID; `actor` the source's author through the config's people map (an unmapped author is kept as text); `via` `import <source>`; `created_at` the source's; `reply_to` the UID of the comment the record's `parent` names; and `extensions.import: { source, id }` with the source's comment ID.
- The import numbers an issue's comments in the source's time order, writes them with given bytes through its write step and undoes them with the rest of the run on failure.
- `comments: wait` becomes `write` once that importer lands. The Backlog.md source has no comments (ADR 0017).
- SHIP-146's export writes each comment file back as a `comment` record.

## Alternatives considered

- **Layouts B and C, and a body section:** above (1-A).
- **Time-based names:** above (2-a).
- **Folding a comment's match into its issue's search hit:** one issue would hit twice, or need a merged snippet; a hit of its own says which comment matched.
- **A claim or an expected revision for a comment:** a comment depends on no state, and requiring a claim would stop a person commenting on an agent's issue.

## Consequences

- A comment can't be lost to another writer, in ShipFR or in Git: different comments are different files.
- The comments folder grows with every comment. Search lists and stamps it each time; reading one issue's comments lists the folder and opens only that issue's files.
- Two branches that comment on one issue can both make the same name (add/add in Git), as with executions, until M5's sync.
- A file a person edits or deletes by hand shows as it is; ShipFR never repairs or removes it.
- An older ShipFR (format v1, index schema 4) ignores `.shipfr/comments/` as ADR 0001 reserved. It leaves a schema 5 index alone and searches in memory, as ADR 0011 says for a newer index, until `shipfr index rebuild` replaces it.

## 2026-12-05: the browser's view, live (SHIP-300.5)

The view this record moved out of SHIP-300.4 (3-b), as built:

- **Where:** a read-only "Comments" section under the issue's body and sub-issues, on the full page and in the pane. Each comment, oldest first, shows its author (`actor`), how it came (`via`, with the agent profile when there is one), its time (the exact time on hover) and its text rendered by the web's Markdown component with the issue body's sanitizing: raw HTML as text, no images, only `http`, `https` and `mailto` links, issue and record IDs linked. Its task-list boxes don't tick.
- **None, or unreadable:** "No comments yet." with the command that adds one. A comment whose file can't be read or parsed shows a notice naming the file and its first problem in its place; a comments folder that can't be listed shows one notice in place of the section. The page never fails on a comment.
- **Earlier comments:** `showIssue` carries the latest 20; "Show N earlier comments" reads them all with `listComments`, which joins the browser's reads ([ADR 0020](0020-browser-writes.md#2026-12-05-the-browser-reads-an-issues-comments-ship-3005)).
- **Live:** `comment.added` from the CLI and MCP, and `comment.changed` for a comment file created, edited or removed outside ShipFR, which the service now watches `.shipfr/comments/` for ([ADR 0006](0006-watching-project-files.md#2026-12-05-comment-files-ship-3005)). Either refreshes the project's reads, so an open issue shows the change without a reload.
- **Search:** the web's search shows comment hits in a "Comments" group after documents, each opening its issue's page at the comment (`#comment-<id>`), reading the earlier comments when it is one of them. The command palette still leaves them out: it opens issues and documents.

## 2026-12-05: imported comments, as built (SHIP-293.6)

The bundle importer now writes the format in "Importing and exporting comments" above. `via` is `import bundle` (the config's `source`), a missing `created_at` is the import's start time, and an author is mapped as an assignee is (the source's name when there is none). `comments: write` is the default and `wait` is refused. Imported comments sort by their `created_at`, then their number, which agree because the import numbers them in time order. The details are in [ADR 0019](0019-importing-from-any-source.md#2026-12-05-as-built-ship-2936).

## 2026-12-27: comments written in the web app (SHIP-428)

The web app adds comments now. The file format, the numbering and the order are as above: `via` is a line of text, and a page's comment has `web` there.

- **The browser may call `addComment`** ([ADR 0020](0020-browser-writes.md#2026-12-27-a-person-comments-from-the-browser-ship-428)): the service writes its own user as the author, with no agent and no session, and refuses a page that names one. This replaces "both need the token" under Surfaces and "read-only" in the browser's view above.
- **A field ends the comments,** on the page and in the pane, in place of the command. It is not there where nothing can be written: an archived or read-only project, an issue whose file isn't valid.
- **What is typed is kept** in the page's memory, by issue, until it is sent or emptied. A description asks before it is left, because it depends on the text it was opened on. A comment depends on nothing, so going to another issue asks nothing and closing the tab does.
- **`comment.added` carries `via` for a page's comment,** so Activity says "via web" as it does of an edit ([ADR 0024](0024-activity-is-a-machine-local-log.md#2026-12-27-where-an-edit-was-made-and-schema-7-ship-427)). It says nothing of the CLI and MCP, as before.
- **Still not there:** replying to a comment, changing or removing one, and images in one.
