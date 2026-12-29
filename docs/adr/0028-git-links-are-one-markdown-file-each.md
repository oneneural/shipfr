# ADR 0028: Git links are one Markdown file each

- **Status:** Accepted, 2026-12-06, with the coordinator's go on SHIP-331 (calls A to F accepted as proposed). Amended 2026-12-06 by SHIP-331.2 ([the checkout capture](#2026-12-06-the-checkout-capture-ship-3312)), SHIP-331.3 ([changes, removal and merged proof](#2026-12-06-changes-removal-and-merged-proof-ship-3313)) and SHIP-331.4 ([the web and outside edits](#2026-12-06-the-web-and-outside-edits-ship-3314)), and 2026-12-29 by SHIP-507 ([what a clone can't know](#2026-12-29-what-a-clone-cant-know-ship-507)).
- **Date:** 2026-12-06
- **Task:** SHIP-331.1, in M4 (slice 3, SHIP-331); the format for SHIP-331.2 to SHIP-331.5 and catalog item SHIP-177
- **Deciders:** the maintainers

## Summary

An issue records the Git work that implements it as facts: branches, commits and pull requests, each with its repository, and for a branch its checkout revision and changed paths. People and agents add them from the CLI, MCP and (from SHIP-331.4) the web. As decided:

- **One file per record,** flat in `.shipfr/git-links/`, named `<issue ID>-g<n>.md` (`ATL-44-g3.md`), created exclusively under the project lock and never edited by ShipFR, exactly as comments are ([ADR 0021](0021-comments-are-one-markdown-file-each.md)). The issue file gains nothing (call A).
- **Three kinds:** `branch`, `commit` and `pull_request`. Each names its repository by a binding key (`repository`, [ADR 0016](0016-the-shipfr-home-and-repository-bindings.md)) and by its normalized `remote`.
- **A change is a new record** for the same target; the newest wins and the older ones stay as history. A removal is a record with `removed: true` (call B).
- **Merged is never guessed.** A pull request is merged only when someone said so (`state: merged`); local Git may confirm its merge commit. A branch is never shown as merged. Merge facts from Git are computed when one issue is read and never stored (call C).
- **Offline and without Git.** Every told link works with no network and no Git; nothing scans history and nothing writes Git.
- **Format v1 holds.** The folder was reserved by [ADR 0001](0001-file-format-v1.md), issue files don't change and `schema_version` stays 1.

## Context

SHIP-177 (brief sections 15.5 and 8.5) asks that an issue link its repository remotes, branches, commits, PR URLs, checkout revision and changed paths, with two rules: a local branch name is not proof of a merged change, and issue IDs in branch names or commit messages are conventions, not a reason to parse all history. ShipFR works offline and without Git (brief 15.1), so none of it may need a Git host or a repository.

What is built (v0.11.0-pre.8):

- The store's Git reader asks one `git rev-parse` for a folder's repository and HEAD, and reads `remote.origin.url` from the configuration ([ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md), ADR 0016). Nothing runs `git log`, `diff` or `cat-file`.
- Repository bindings name a project's code repositories: a `key`, a normalized `remote` and a `path_base`, with each machine's checkout in its registry (ADR 0016).
- Executions hold `Branch` and `Revision` facts in Handoff and Submitted entries ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)).
- Comments are one append-only file each, journaled, with idempotency keys (ADR 0021); slice 1 keeps reviews and evidence the same way (ADR 0026), and evidence records an optional `commit`.

Until now a PR was named only in free text ("PR 181 merged as 3310adc"). Links are stored data, so their form is fixed before code writes them.

## Decision

### Where links live (call A)

| Layout | For | Against |
| --- | --- | --- |
| **One file per record in `.shipfr/git-links/` (chosen)** | Committed, readable and diffable in the project; a link never changes the issue's revision, needs no claim, and two writers never touch one file; it matches comments, reviews and evidence | Many small files; two branches that both add `ATL-44-g3` conflict (add/add in Git), the limit ADR 0021 accepts |
| A `git_links:` key in the issue frontmatter | One file to read | Every link rewrites the issue and stales other writers' expected revisions; the readable issue fills with commit IDs |
| A table in the data folder | No files | Lost with the machine, invisible in the project, not committed |

Other names were weighed: `.shipfr/changes/` with `-ch<n>` (the brief's "implemented by change"). `git-links` says what the folder holds, and "change" already names change events.

### The file

- **ID:** the issue's readable ID (dotted for a child), `-g`, and a number: one more than the highest among the issue's link files, by file name and by frontmatter `id`, found under the project lock. The file name is the ID and `.md`, never renamed. The **UID** (UUIDv7) is the record's identity.
- **Frontmatter,** written in this order (keys a record doesn't have are left out):

| Key | Kinds | Value |
| --- | --- | --- |
| `schema_version` | all | `1` |
| `uid`, `id`, `project_uid`, `issue_uid` | all | As a comment's (ADR 0021); another `project_uid` is `validation.project_mismatch` |
| `kind` | all | `branch`, `commit` or `pull_request` (required) |
| `repository` | all | A key of the descriptor's `repositories`; written when the link names one, or when exactly one binding has the link's remote |
| `remote` | all | The normalized remote (`github.com/acme/atlas`), as ADR 0016 stores it: never a user, password or scheme |
| `url` | `pull_request` | `https`, a host and a path; no user or password (refused, so no credential lands in a shared file); query, fragment and trailing `/` dropped. Required for the kind |
| `number` | `pull_request` | Parsed from GitHub's `/pull/N`, GitLab's `/-/merge_requests/N`, Bitbucket's `/pull-requests/N` and Gitea's or Forgejo's `/pulls/N`; absent for any other form. Those forms also give `remote` |
| `branch` | `branch`, `pull_request` | A branch's short name, never `refs/heads/` (given that way, it is dropped), checked against Git's `check-ref-format` rules without Git. Required for `branch`; a pull request's head branch, optionally |
| `head` | `branch` | The commit the branch pointed at when recorded: the checkout revision (written by SHIP-331.2's checkout capture) |
| `base` | `branch` | What `paths` were compared with (SHIP-331.2) |
| `commit` | `commit` | 7 to 64 lowercase hex digits: full when read from local Git, as given when told. Required for the kind |
| `subject` | `commit` | The commit's first line, when read from local Git (SHIP-331.2) |
| `state` | `pull_request` | `open`, `merged` or `closed`, only as told (SHIP-331.3) |
| `merge_commit` | `pull_request` | The commit it was merged as, when told (SHIP-331.3) |
| `paths` | `branch`, `commit` | Changed paths, relative to the repository's root with `/`, no `..`; at most 500 |
| `paths_truncated` | `branch`, `commit` | How many paths a checkout capture left out past 500 (SHIP-331.2) |
| `removed` | all | `true` on a record that removes its target's link (SHIP-331.3) |
| `source` | all | `told` (by whoever recorded it) or `checkout` (read from local Git, SHIP-331.2) |
| `actor`, `agent`, `via`, `session`, `created_at` | all | Attribution as ADR 0021's |
| `extensions` | all | Namespaces, as ADR 0001 |

- **Body:** an optional note in Markdown, written as a comment's body (line endings as LF, blank lines trimmed, one final newline), at most 64 KiB. No note, no body.
- Rule breaks are ADR 0001's `validation.*` diagnostics, plus `validation.missing_key` for a kind without its target. A file with errors is listed with them and takes no part in the issue's current links; `issue show` warns `git_links.invalid` for it and `git_links.unreadable` when the folder can't be listed. The show never fails on a link file.

### Targets and changes (call B)

- A record's **target** is its kind, its repository (the key, else the remote) and its branch name or commit; a pull request's target is its URL, which names its repository already.
- The issue's **current links** are, for each target, its newest valid record (by `created_at`, then number), unless that record is a removal. Older records are history: `issue links --history` lists every record.
- A later state of a pull request (merged a day later) is a second record; a removal is a record with `removed: true`. Nothing is edited or deleted.
- SHIP-331.3 adds the CLI and MCP for state, merge commit and removal, and answers a repeat with the same facts as `unchanged`, writing nothing. Until then a repeat writes a new record, which reads the same.

### Merged, without the network (call C)

ShipFR never asks a Git host. What it shows comes only from what someone said and from local Git, computed when one issue is read (`issue show`, `issue links`, MCP and `showIssue`), never for lists, the board or search, and never stored:

| Link | Shown as merged when | Otherwise shown |
| --- | --- | --- |
| Pull request | `state: merged` was told, naming who told it. With a `merge_commit`, local Git adds whether it is in the local base branch, or not found locally | Its told state, or "state not told" |
| Branch | Never: a branch name is not proof of merge | Its head commit "is in local main" only when that commit is an ancestor of the base locally |
| Commit | Never "merged" | "In local main", "present locally, not in main", "not found locally" or "not checked (why)" |

The local check (SHIP-331.3) asks the repository the link names: the binding's checkout on this machine, else the project's checkout when its `origin` matches the link's remote, else the caller's folder when its `origin` matches. It runs `git cat-file --batch-check` for the commits at once and `git merge-base --is-ancestor` for the newest 20, inside the reader's timeout; no `git log`, no fetch. The base is the link's `base`, else `refs/remotes/origin/HEAD` when it exists locally, else the binding checkout's current branch.

### The checkout revision and changed paths

`shipfr issue link --checkout [--base <ref>]` and MCP `issue_link` with `checkout: true` (SHIP-331.2) read the caller's folder: one `git rev-parse` for the branch and HEAD, `origin` for the remote, and `git diff --name-only -z <base>...HEAD` for the paths (one diff against the merge base). It writes one `branch` record with `source: checkout` (a `commit` record on a detached HEAD). Uncommitted changes are not paths; a dirty work tree warns. Outside a work tree or with no `git`, it is refused and writes nothing. The web has no checkout to read.

### Links ShipFR already knows (call D)

An issue's execution `Branch` and `Revision` facts (ADR 0014) are shown beside its Git links as derived entries, never copied into records, and are never shown as merged (SHIP-331.3).

### With evidence (call E)

An evidence record's `commit` (ADR 0026) is compared, when read, with the issue's newest branch head or merge commit, and a difference is shown (SHIP-331.5). It is informational: no staleness reason or gate is added.

### Writing, and two writers at once

1. `addGitLink` checks every value first: the kind and its target, the URL, the branch name, the commit, the remote, the paths, the note and the author. Nothing asks Git or the network.
2. It takes the project lock, checks the pause and settles the write journal, as every write does; a named repository must be one of the descriptor's `repositories`, and its remote must agree with one given.
3. Under the lock it finds the issue, lists `.shipfr/git-links/`, picks the next number and creates the file through a temporary file hard-linked to its name. A name that appears anyway is numbered again, up to three times, then `conflict.issue_exists`.
4. The write is journaled (`git_link.add`): stopped after the file landed, the next write settles it forward and a keyed resend gets the planned answer; stopped before, it is settled back and the resend writes it once.
5. No claim and no expected revision: a person may link a PR to an agent's issue, and a link depends on nothing.

### Surfaces in SHIP-331.1

- **CLI:** `shipfr issue link <ref> (--branch <name> | --commit <sha> | --pr <url>) [--repo <key>] [--remote <url>] [--path <path>]... [--note <text> | --body-file <path|->] [--actor <name>] [--idempotency-key <key>]`, and `shipfr issue links <ref> [--history]`. `issue show` prints the current links after the body, headed "Git links  N  (a branch is not proof of merge)".
- **MCP:** `issue_link` (`ref`, `kind`, `branch`, `commit`, `url`, `repository`, `remote`, `paths`, `note`, `project`, `idempotency_key`; the author is always the session's) and `issue_links`. Forty-two tools become forty-four. `issue_show` carries `git_links`.
- **The service:** `POST /v1/addGitLink` and `POST /v1/listGitLinks`, both with the token; the browser reads the links `showIssue` carries. SHIP-331.4 adds the browser's write (call F) and amends [ADR 0020](0020-browser-writes.md).
- **Events and activity:** `git_link.added` (origin `shipfr`) names the link (`id`, `uid`, `file`, `kind`, and `target` as shown: `PR #812`, `branch atl-44`). The activity log ([ADR 0024](0024-activity-is-a-machine-local-log.md)) records it as `git_link.added` with the link's ID, kind and target, in a new `git_link` column: `activity.sqlite` moves to `user_version` 2, adding the column and keeping every entry. SHIP-331.4 watches the folder and adds `git_link.changed` for outside edits.

### Examples

A branch captured from an agent's checkout (the format SHIP-331.2 writes):

<!-- fixture: ATL-44-g1.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000301"
id: "ATL-44-g1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
kind: branch
repository: atlas
remote: "github.com/acme/atlas"
branch: "atl-44-share-links"
head: "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001"
base: "main"
paths:
  - apps/web/src/share.ts
  - packages/core/src/share-token.ts
source: checkout
actor: "ship-cl"
agent: "claude-code"
via: "mcp claude-code"
session: "019b4a0f-0000-7000-8000-00000000aa01"
created_at: "2026-12-06T12:10:00Z"
---
````

The pull request a person said was merged, with a note:

<!-- fixture: ATL-44-g2.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000302"
id: "ATL-44-g2"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
kind: pull_request
repository: atlas
remote: "github.com/acme/atlas"
url: "https://github.com/acme/atlas/pull/812"
number: 812
branch: "atl-44-share-links"
state: merged
merge_commit: "3310adc9e1f04b7a8c2d5e6f708192a3b4c5d6e7"
source: told
actor: "dana"
via: "web"
created_at: "2026-12-07T09:30:00Z"
---
Squash-merged after review.
````

A commit told by hand:

<!-- fixture: ATL-44-g3.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000303"
id: "ATL-44-g3"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
kind: commit
remote: "github.com/acme/atlas"
commit: "9d81b07"
source: told
actor: "dana"
via: "cli"
created_at: "2026-12-07T09:31:00Z"
---
````

The branch's link removed:

<!-- fixture: ATL-44-g4.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000304"
id: "ATL-44-g4"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
kind: branch
repository: atlas
branch: "atl-44-share-links"
removed: true
source: told
actor: "dana"
via: "cli"
created_at: "2026-12-07T09:32:00Z"
---
The branch was deleted after the merge.
````

A file with errors (a pull request without its URL, a branch name with a space, a commit that isn't hex, an unknown source): it is listed with its diagnostics and is not one of the issue's links:

<!-- fixture: ATL-44-g5.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000305"
id: "ATL-44-g5"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
kind: pull_request
branch: "two words"
commit: "not-a-commit"
source: guessed
actor: "dana"
via: "cli"
created_at: "2026-12-07T09:33:00Z"
---
````

The issue's current links from these files are `ATL-44-g2` and `ATL-44-g3`: `ATL-44-g4` removes `ATL-44-g1`'s target and `ATL-44-g5` has errors.

## Alternatives considered

- **Keys in the issue, or a data-folder table:** above (call A).
- **Editing one record per link in place,** with its revision: a PR's later state would rewrite a file another writer may hold open, and lose the history of who said what. A new record per change keeps both, as comments do.
- **Reading a PR's state from its host:** needs the network and credentials, which ShipFR never uses (AGENTS.md); the shared server's hosted integrations may add it as a separate source.
- **Finding links by scanning commit messages and branch names for issue IDs:** the brief rules it out; it is a convention, and a scan grows with history.
- **Treating a branch whose name contains the issue ID as merged when it is gone:** a branch name is not proof (brief 15.5).

## Consequences

- A Git link can't be lost to another writer: different records are different files.
- An issue's links survive a clone, a branch and an export (ADR 0025 carries `.shipfr/` files; the manifest's role for them is `other` until SHIP-331.5).
- A merge is shown only with someone's word or a commit local Git can find, so the board never claims more than it knows; a person who never says a PR merged sees it as "state not told".
- Two branches that link one issue can both make the same name (add/add in Git), as with comments, until M5's sync.
- An older ShipFR (format v1) ignores `.shipfr/git-links/`, as ADR 0001 reserved. It finds `activity.sqlite` at `user_version` 2, newer than it knows, and shows activity as unavailable without touching the file, as ADR 0024 says for a newer schema.

## 2026-12-06: The checkout capture (SHIP-331.2)

SHIP-331.2 builds the checkout capture and fixes what the decision above left open.
The commands go through the store's Git reader, in the caller's folder, as `inspect` runs: without any `GIT_*` variable, with `--no-optional-locks` and `core.fsmonitor=false`, each within the reader's 5-second limit.
The Context's "nothing runs `git log`, `diff` or `cat-file`" was true of `inspect`. A capture runs `diff`, and a commit read runs `cat-file`; still nothing runs `log` or `fetch`, or reaches a remote.

- **A capture's commands, in order:**
  1. `rev-parse --path-format=absolute --git-common-dir --show-toplevel --symbolic-full-name HEAD`, then `rev-parse --verify -q HEAD` for a branch's commit.
  2. `config --get remote.origin.url`, then `status --porcelain -z --untracked-files=normal`.
  3. The base: `rev-parse --verify -q --end-of-options <base>^{commit}` for one given, else `symbolic-ref -q --short refs/remotes/origin/HEAD`.
  4. `diff --name-only -z --no-renames <base>...HEAD`.
- **The base** is `--base` (MCP `base`), a ref name the clone has, else `origin`'s HEAD as the clone knows it (`origin/main`). The record's `base` is that name. With neither, the record has no `base` and no `paths`, and the warning `git_link.no_base` says so. A base the clone doesn't have is `invalid_input` (field `base`): nothing is fetched to find it.
- **The record.** On a branch: `kind: branch`, `source: checkout`, `branch`, `head` and `base`, with `remote` from `origin` normalized (a user name or password dropped). `repository` is the binding whose common Git directory is the checkout's, else the one repository listed with that remote. The paths are the first 500 valid ones in Git's order, and `paths_truncated` counts the rest.
  - On an unborn branch: the branch alone, with no `head` and no paths.
  - On a detached HEAD: `kind: commit` with its `subject` and paths from the commit read below. The base doesn't apply there.
- **Dirty.** Any `status` output, untracked files included, is the warning `git_link.dirty`. The record is still written: it records committed work only.
- **Refusals.** Outside a work tree it is `git_link.no_checkout` (exit 2, `details.reason: not_a_work_tree`). Without `git`, or when a command fails or takes too long, it is the same code with `details.reason: git_unavailable`; a diff with the base that fails without timing out (no merge base, a stale `origin/HEAD`) is `details.reason: diff_failed` (amended by SHIP-335.2). Nothing is written, and told links are untouched by any of this.
- **A told commit** is completed from the caller's repository: `rev-parse --verify -q --end-of-options <id>^{commit}`, `cat-file commit` and `diff-tree -r --no-commit-id --name-only -z --no-renames --root --diff-merges=first-parent`.
  - When the repository has exactly that commit, the record stores the full ID, `subject` (the message's first line) and the paths, a merge's against its first parent; paths given are kept instead.
  - Only when the link names no repository or remote, or the caller's `origin` is the link's remote: a short ID may name another commit elsewhere.
  - Outside a work tree, without `git`, or when the commit isn't there, it is stored as told, with no warning. Its `source` stays `told`.
- **Order.** Git is read before the project lock, as it decides nothing about the project's files; a binding is matched under the lock with the project read again.


## 2026-12-06: Changes, removal and merged proof (SHIP-331.3)

SHIP-331.3 builds calls B, C and D as decided above and fixes what they left open.

- **Inputs.** `addGitLink` takes `state` and `merge_commit` (pull requests only), `removed: true`, and `link`, a link ID that names the target instead of the kind and its target (with no `repository` or `remote` either). A merge commit is 7 to 64 hex digits and implies `state: merged` when no state is given; with another state it is `invalid_input`. A removal takes no other fact than a note. `checkout` takes none of these. The CLI has `issue link --pr <url> --state <state> --merge-commit <sha>` and `issue unlink <ref> <link ID> [--note | --body-file]`; MCP `issue_link` takes the same fields, so the tool count stays forty-four.
- **Settling a write.** Under the project lock, core reads the issue's link files and finds the target's newest valid record, removals included; a record with errors takes no part. A told short commit also matches a record of the same repository whose commit starts with it. Then:
  - A removal of a current link writes a record with the target's kind and target, `removed: true` and the note. A removal of a removed target writes nothing; of a target never linked, or a link ID that isn't one of the issue's, it is `not_found.git_link`.
  - A change carries forward what it doesn't give from the current record: a pull request's head branch, state and merge commit (a state other than merged drops the merge commit); a told branch's head, base and paths; a told commit's subject, paths and full ID. A note is never carried forward. A checkout capture is a fresh read, so its Git facts aren't carried either.
  - When the facts equal the current record's, and the note is left out or the same, nothing is written: no file, no event, no activity. The answer is `change: unchanged` with the newest record, and an idempotency key keeps that answer as its receipt.
  - Otherwise the record is written as before, and `change` is `added` (no current link) or `changed`.
- **The record.** `state` and `merge_commit` are written after `subject`, and `removed: true` before `source`, in the frontmatter order above.
- **Events and activity.** `git_link.added` keeps its name and gains `change` (`added`, `changed` or `removed`) and `state`. The activity entry's `git_link` holds both; an entry written before has `change: added` and `state: null`. Activity reads "changed PR #812 (merged, as told) on ATL-44" and "removed PR #812 from ATL-44".
- **Who told it.** A pull request's state is worded as told by the actor of the first record in the newest run of the target's records with that state, so a later note doesn't change who said it merged.
- **The local check.** Only `showIssue` (CLI `issue show`, MCP `issue_show`, the browser's read) and `listGitLinks` run it. It checks commits only: a merged pull request's merge commit, a branch's head, a commit, and an execution's revision when it is a commit ID. The newest 20 are asked (the current links newest first, then the executions); the rest are "not checked (only the newest 20 commits are checked)".
  - **The repository**, per link: the binding's checkout on this machine; else the project folder when its `origin` is the link's remote; else the caller's folder when its `origin` is. A link that names no repository or remote, such as an execution's revision, asks the project's only bound checkout on this machine, else the caller's folder. None is "not checked (no local repository for it)", as is a folder in no repository.
  - **The commands**, once per repository through the store's Git reader: `cat-file --batch-check=%(objectname) %(objecttype)` with every commit on standard input, then `merge-base --is-ancestor <commit> <base>` for each commit found. Finding the default base adds `symbolic-ref -q --short refs/remotes/origin/HEAD`, and without it `symbolic-ref -q --short HEAD`, only when a commit has no base of its own; a link's `origin` match reads `config --get remote.origin.url`. So the checks themselves are two kinds of call; the rest locate the repository and its base. Nothing runs `log` or `fetch`.
  - **The base**, per commit: a branch link's `base`; else `origin`'s HEAD (`origin/main`); else the checkout's current branch. A detached HEAD without `origin` has none: "not checked (no base branch)". A base the clone doesn't have is "not checked (base X not found locally)".
  - **Failures.** Git missing, failing or past its 5-second limit makes every link of that repository "not checked" with Git's message, such as "not checked (git took longer than 5000 ms)". The read never fails on it.
- **The words** (`proof`, the same in every client), with `local` carrying the answer (`in_base`, `not_in_base`, `not_found` or `not_checked` with a `reason`):

| Link | Shown as |
| --- | --- |
| Pull request | "merged (told by dana); merge commit 3310adc9e1f0 is in local main", "… is present locally, not in main", "… is not found locally" or "… is not checked (why)"; "open (told by lee)", "closed (told by lee)"; else "state not told" |
| Branch | "head 4f2c9e1d0a7b is in local main", "… is present locally, not in main", "… is not found locally" or "… is not checked (why)"; "head not recorded" without a head. Never "merged" |
| Commit | "in local main", "present locally, not in main", "not found locally" or "not checked (why)" |
| Execution | "revision 3310adc9e1f0 is in local main" and the like; "revision X not checked (not a commit ID)"; "no revision recorded" |

- **Derived links** (`derived`, on `issue show` and `issue links`): for each of the issue's executions, its newest Handoff or Submitted entry that has a `Branch` or `Revision` fact, newest execution first, with the execution's ID, the entry, its `At`, the branch, the revision, `local` and `proof`. They are never written as records. The CLI prints them under "From executions (derived, not records)".

## 2026-12-06: The web and outside edits (SHIP-331.4)

SHIP-331.4 builds call F, the browser's write, and the watch the surfaces section promised.

- **The issue page** shows a Git links section between the plan review and the comments: the count of current links and "a branch is not proof of merge", then each current link with its kind's icon, its target (a pull request's URL opens in a new tab), its repository, the `proof` the issue's read gives, who told it, when and its ID, with its subject, paths and note. Records with errors follow ("has errors, not counted", with their diagnostics), then "From executions (derived, not records)". "History" lists every record, oldest first, through `listGitLinks`.
- **Writes, all as told:** "Link a branch, commit or PR" opens a form in place (kind, the branch, commit or URL, and an optional note); "Mark merged" on a pull request not merged as told takes an optional merge commit; the remove button asks to confirm in place. Each sends `addGitLink` with an idempotency key, by `link` ID for a change or a removal. A refusal shows under the form, with focus on the field `details.field` names; the same facts again say that nothing was written. Escape closes a form. An archived project's page shows no write.
- **The browser's write** is the local user's, from the web, and drops `checkout` and `base` ([ADR 0020](0020-browser-writes.md#2026-12-06-the-browser-links-git-ship-3314)).
- **Live:** the store's watcher reports `.shipfr/git-links/` as it reports comments and reviews ([ADR 0006](0006-watching-project-files.md#2026-12-06-git-link-files-ship-3314)). A file created, edited or removed outside ShipFR gives `git_link.changed` (origin `external`), naming the link and its issue, with the kind, target and state the file holds now (null once it is gone or has errors) and `change` null; its `uid` is null when the file has none. The activity log records it ([ADR 0024](0024-activity-is-a-machine-local-log.md#2026-12-06-git-link-files-changed-outside-shipfr-ship-3314)). Any change in the project reads the issue again, so a link from the CLI, MCP or a file shows without a reload.

## 2026-12-06: Git links in the context pack and beside evidence (SHIP-331.5)

SHIP-331.5 builds call E and puts an issue's links in the context pack ([ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-06-git-links-ship-3315)).

- **The commit evidence is compared with.** Among the issue's current links, newest first, the first that is a pull request with a `merge_commit` (`against: merge_commit`) or a branch with a `head` (`against: linked_head`). A commit link names no branch and is passed over. The comparison reads the link files only, never Git, so it is the same in every client and offline.
- **What it knows.** A branch link's `head` is where the branch was when it was linked; nothing refreshes it. So the comparison says only that the two commits differ, never which came first or where the branch is now: evidence recorded after the link, at a later commit, differs from the linked head as much as evidence made before it. An evidence record names no repository either, so with links in two repositories the newest link wins, whichever repository it names.
- **The comparison.** An evidence record with a `commit` gets `commit_check`: the link's ID, `against`, the link's `commit`, `same` (one ID is a prefix of the other, case ignored) and `text`. The text uses seven hex digits: "made at 4f1e2ab; branch atl-44 was linked at 9d81b07", "made at 4f1e2ab; PR #812 was merged as 3310adc", or, when they are the same, "made at 9d81b07, where branch atl-44 was linked" and "made at 3310adc, the merge commit of PR #812". A record without a commit, or an issue without such a link, has `commit_check: null`.
- **Informational only.** It adds no staleness reason, and no gate, check or count reads it ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md)'s rules are unchanged). A record whose commit differs still stands for its criteria.
- **Where it shows.** `EvidenceView.commit_check` on every record; a criterion's summary (`current`, `stale`, `history`) carries it only when the commits differ. The CLI's `issue evidence` prints the note under a criterion's current record and beside each record's `Commit`; `issue show` prints it after the criterion's line. MCP's `issue_show` and `issue_evidence` carry the same fields. The issue page's Evidence panel shows it as a muted line under the current record. The context pack adds `- Commit: <text> (informational)` under the criterion's evidence, and its JSON criterion `current` carries `commit_check`.
- **The context pack's Git links.** `issueContext` reads the issue's links with the local check, as `showIssue` does (the local check now runs in three reads), but from the project folder and the bound checkouts only, never the caller's folder: ADR 0015's pack gives the same bytes from any folder, so what local Git answers there is one more input, like the files. The pack's "Git links" section follows Repositories, and is filled after the comments (step 5c), so links never push out the body, the project instructions or a comment: a line that a branch is not proof of merge, then one line per current link, newest first: `- ATL-44-g2 PR #812 (github.com/acme/atlas): merged (told by dana); merge commit 3310adc9e1f0 is in local main`. Each line is in whole or left out; at most `CONTEXT_ROW_LIMIT` (50) are offered. What doesn't fit is a `git_links` omission naming the link (`budget`), or the issue with "N more" (`limit`), each read with `issue_links <ref>`. Derived execution links are not in the section: the pack's last handoff already names its branch and revision.
- **Sources.** Each offered link's newest record is a source of kind `git_link` (its path, UID and revision), `whole` or `omitted`. The JSON form has `sections.git_links` (`id`, `kind`, `target`, `repository`, `remote`, `url`, `proof` and `source`) when one is in.
- **Export.** The archive gives `.shipfr/git-links/*.md` the role `git_link` instead of `other` ([ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)); `export archive` counts them as "Git links". The import bundle holds no Git links, as it holds no reviews or evidence.

## 2026-12-29: What a clone can't know (SHIP-507)

A clone made with a depth (`git clone --depth`, a shallow clone) ends its history early, and one made with a filter (`--filter`, a partial clone) lacks objects that Git fetches when it needs them. ShipFR took what such a clone showed for the whole, and let Git fetch. Now a link holds what the clone does know, says what it doesn't, and fetches nothing.

| Asked | Known when | Otherwise |
| --- | --- | --- |
| The files a commit changed | The first parent that the commit itself names is there, or it names none | The full ID and the subject, no `paths`, and the warning `git_link.incomplete` |
| The files a branch changed | The merge base is there and no cut commit is newer than it on either side, so that no nearer one can hide | The branch and its `head`, no `base` and no `paths`, and the same warning |
| Whether a commit is in the base | `merge-base --is-ancestor` finds it there, or every cut commit that the base reaches is the commit's own ancestor | "not checked (the local clone's history is cut; ...)", `reason: incomplete_clone` |
| A commit that isn't in the clone | Never | Stored as told, with the same warning when the clone was made with a depth or a filter |

- **This changes two things said above.** A branch in a shallow clone without a merge base was refused with `diff_failed`: it is now linked without paths, since its name and head are certain. Other failed comparisons are still refused. A told commit that isn't there still gives no warning in a whole clone.
- **The commands** for the paths are `merge-base <base> <head>`, then `diff-tree -r --name-only -z --no-renames --ignore-submodules=none <from> <to>`, from the merge base for a branch and from the first parent for a commit. `git diff` follows the person's `diff.relative`, `diff.orderFile` and `diff.ignoreSubmodules`, so it isn't used. How every command is built is in [ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md#2026-12-29-one-place-builds-every-git-command-ship-507).
- **What to do is said each time:** `git fetch --unshallow`, or for a clone made with a filter the command that lets Git fetch what is missing. Linking again then records it.
- **The format is unchanged,** and links already written stay as they are. For scripts it only adds: a `reason`, `incomplete_clone`, and a warning code. `not_in_base` is no longer answered where the clone can't know it.
- **An attempt's Workspace entry** (ADR 0030) reads the same checkout: it has no Base and no paths then, and its warning says what to run.
