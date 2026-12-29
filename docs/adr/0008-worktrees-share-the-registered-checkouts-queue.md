# ADR 0008: Worktrees share the registered checkout's issue queue

- **Status:** Accepted, 2026-12-03. Amended 2026-12-09 by ADR 0034 ([Attached checkouts](#2026-12-09-attached-checkouts-adr-0034)), 2026-12-28 ([a write waits for a Git command at work](#2026-12-28-a-write-waits-for-a-git-command-at-work-ship-714)) and 2026-12-29 ([one place builds every Git command](#2026-12-29-one-place-builds-every-git-command-ship-507)).
- **Date:** 2026-12-02
- **Task:** SHIP-12.1 (the decision for SHIP-20 and SHIP-21), the Coordinate slice (SHIP-12); SHIP-12.4 builds it
- **Deciders:** the maintainers

## Summary

A project's live issue queue is the `.shipfr/` folder of the checkout it is registered at. A command, an MCP call or the service working from any other Git worktree of the same repository reads and writes that queue, never the worktree's own copy. The registry records the registered checkout's Git repository and its home branch. While that checkout is on another branch or a detached HEAD, the project is paused: reads still work with a warning, while writes and new claims fail with `conflict.branch_switched` until the checkout is switched back or `shipfr project relocate` accepts the new branch. Without Git, nothing changes: one checkout per project, as today.

**Keep the registered checkout on the main branch and do feature work in other worktrees.** A person who switches the registered checkout to a feature branch pauses ShipFR's writes for every agent until they switch back.

## Context

Doc-3 and [ADR 0001](0001-file-format-v1.md) leave the store across branches and worktrees to an ADR in this slice, before multi-agent claims depend on it. Coding agents usually work in their own `git worktree`, each with its own copy of the repository's files, `.shipfr/` included. Today the nearest `.shipfr/project.md` decides the project. From a second worktree it has the registered UID while the registered path still holds the project, so every command there is `conflict.project_moved` ("a copy"), and only `--project` reaches the queue. A branch switch on the registered checkout silently changes the issues every client sees ([prototype](#prototype)).

The research named two policies: a canonical main checkout and a dedicated planning worktree. The maintainers chose the canonical main checkout (decision-26, 2026-12-02): "the registered checkout's .shipfr/ is the live queue; commands in any other worktree of the same repository use it; a branch switch on that checkout pauses writes and claims until switched back or reconciled".

## Decision

### The live queue

- **The registered checkout's `.shipfr/` is the queue.** Every read and write of the project's issues, from any worktree, goes to the files there. The project lock, the runtime store (receipts, the write journal, claims) and the event stream are keyed by the project's UID, so they are shared already.
- **Issue changes are ordinary files in the registered checkout.** Issues created or edited from a feature worktree land, uncommitted, in the registered checkout, and are committed there like any other edit. A worktree's own copy of `.shipfr/` is ignored while ShipFR runs: a hand edit there arrives only when its branch is merged, and then it is an outside change ([ADR 0006](0006-watching-project-files.md)), with duplicate readable IDs reported as ADR 0001 says.

### Finding the live store from any worktree

The store adapter asks Git, once per command, for the folder's common Git directory, its worktree root and its HEAD: one `git rev-parse --path-format=absolute --git-common-dir --show-toplevel --symbolic-full-name HEAD`, run with every `GIT_*` variable removed so a hook's `GIT_DIR` can't point it elsewhere. On an unborn branch it falls back to `git symbolic-ref -q HEAD` for the branch. Core reads the answer through a port and decides; it never runs a process.

A folder is a registered project's when either holds:

1. its common Git directory equals the entry's `git.common_dir`, and the folder is inside that worktree's copy of the project folder (the registered path's place relative to its own worktree root, applied to this worktree's root); or
2. its nearest `.shipfr/project.md` has the registered UID and the same common Git directory.

The first rule works when the other worktree has no `.shipfr/` at all (a branch older than the project, a sparse checkout, a deleted folder); the second when the project folder moved inside the repository on that branch. Either way the scope is the registered entry and its path. A folder in another repository, or outside Git, with the registered UID stays `conflict.project_moved`, as today. `--project` resolves as today.

A linked worktree can sit inside the registered checkout and inherit its descriptor. When the containing registered project wins, ShipFR checks Git for the same repository and a different worktree root and reports that root (SHIP-263).

**The output names the store it used.** The human project line already prints the registered path; from another worktree it adds "(from worktree `<root>`)". In `--json`, `data`'s project path is the registered checkout, and the envelope's `meta.worktree` is the root of the worktree the command ran from, present only then (SHIP-12.4).

### A branch switch

- **The registry records the home branch**: the full ref the registered checkout was on (`refs/heads/main`, or `refs/heads/trunk` in a repository without `main`).
- **Paused** means the registered checkout's HEAD is not the home branch: another branch, a detached HEAD, or a rebase or bisect that detached it. A read checks it once, after finding the project; a write checks it under the project lock, so a switch can't slip between the check and the write; a claim or renewal checks it just before its transaction.
- **While paused:**
  - `issue create`, `issue edit` and settling the write journal ([SHIP-12.3](../../packages/store/docs/data-folder.md#the-write-journal)) fail with `conflict.branch_switched`, and nothing is written. A journal entry planned on the home branch is never settled against another branch's files.
  - `issue claim` and `issue renew` fail with `conflict.branch_switched`. `issue release` and `issue revoke` still work: they only end ownership, and refusing them would keep a stale owner in place.
  - Reads (`issue list`, `issue show`, `project show`, MCP reads, the web) work and carry the warning `project.branch_switched`, because what they show is another branch's files.
- **The hint gives the exact commands**: `git -C <registered path> switch main` to resume; `shipfr project relocate` in `<registered path>` to make the current branch the queue's branch; and, to keep the feature work, `git -C <registered path> worktree add ../<folder> <branch>` after switching back.
- **Clearing it:** switching back clears the pause with no ShipFR command. Accepting the new branch is explicit: `shipfr project relocate` run in the registered checkout records its current branch as the home branch, and says so in its output (it refuses on a detached HEAD). Claims are untouched by either; a claim on an issue that the new branch lacks stays until it is released, revoked or expires.
- **A switch in any other worktree changes nothing.** Git refuses to check out a branch another worktree holds, so a feature worktree can't take the home branch without `--force`.

### Moving the queue to another worktree

`shipfr project relocate` run in another worktree of the same repository moves the registry entry there and records that worktree's branch. Today relocate refuses a folder whose old path still holds the project (a copy); a worktree of the same repository is not a copy, so it is allowed. It is also how ShipFR follows a registered checkout that was removed.

### Without Git

- **No repository, or a project registered before Git was set up:** the entry has no `git` field and ShipFR behaves exactly as today: one checkout per project, copies are `conflict.project_moved`, no pause. `project relocate` records `git` once the checkout is in a repository.
- **Git missing after it was present** (the entry has `git`, but no `git` binary runs): reads work with the warning `project.git_unavailable`; writes, claims and renewals fail with `store.git_unavailable` until Git runs again. Reason: the entry says the queue lives in a repository, and ShipFR can no longer tell whether the checkout is on its home branch. Writing anyway risks the silent write to another branch's files that the pause exists to prevent, and installing Git or fixing `PATH` is a one-step recovery. From another worktree, without Git, the folder can't be matched, so it falls back to today's rule.

### The registry change

Each entry in `config.json` gains an optional `git` object:

```json
{
  "uid": "01a23692-c6e9-70c3-b6fc-e6a8e9ca9d3c",
  "path": "/Users/dana/dev/atlas",
  "added_at": "2026-12-02T12:00:00.000Z",
  "git": { "common_dir": "/Users/dana/dev/atlas/.git", "branch": "refs/heads/main" }
}
```

- `common_dir` is the real absolute path of the repository's common Git directory; `branch` is the full ref name of the home branch.
- **Written by** `project add` and `project relocate`. An entry without `git` whose checkout is in a repository gets it on its first write, which records the branch the checkout is on and says so with the warning `project.home_branch_recorded`; on a detached HEAD that write is `conflict.branch_switched` instead. Reads never write the registry (SHIP-45). That first write takes the registry lock inside the project lock, the order `project relocate` already uses, so it can't deadlock with `project add`.
- **`schema_version` stays 1.** The field is optional, and ShipFR already keeps keys it doesn't know when it adds or moves an entry ([the registry](../../packages/store/docs/data-folder.md#the-registry-configjson)), so an older ShipFR reads and preserves it. An older ShipFR doesn't pause, though: running one against the same data folder skips the protection.

### Error and warning codes

| Code | Kind | Category | When |
| --- | --- | --- | --- |
| `conflict.branch_switched` | error | `recovery_required` (exit 4) | A write, claim or renewal while the registered checkout is off its home branch. `details`: `registered_path`, `home_branch`, `current_branch` (or `null`) and `head` (the detached commit, or `null`) |
| `store.git_unavailable` | error | `store_unavailable` (exit 6) | A write, claim or renewal on an entry with `git` when no `git` binary runs |
| `project.branch_switched` | warning | | A read while paused |
| `project.git_unavailable` | warning | | A read on an entry with `git` when no `git` binary runs |
| `project.home_branch_recorded` | warning | | The first write that records the home branch of an entry registered before this change |

A removed registered checkout needs no new code: `conflict.project_moved` (or `not_found.project`) with a hint to run `shipfr project relocate` in a remaining worktree.

### Edge cases

| Case | Behaviour |
| --- | --- |
| Detached HEAD on the registered checkout | Paused, `current_branch` null and `head` the commit |
| A rebase or bisect in progress there | Paused while HEAD is detached; clears when it finishes or is aborted |
| Removed registered checkout, `git worktree remove` | The entry's path is gone: commands from another worktree say to run `shipfr project relocate` there |
| Removed main checkout, `rm -rf` | The common Git directory goes with it, so linked worktrees are no longer Git work trees; today's rule applies, which finds the registered UID with the registered path gone and says to relocate |
| No `main` branch | The home branch is whatever was checked out at `project add` (`refs/heads/trunk`) |
| Unborn branch (no commit yet) | The home branch is read with `git symbolic-ref` |
| Branch renamed (`git branch -m main trunk`) | Paused, since the ref changed; `project relocate` accepts the new name |
| Bare repository with only linked worktrees | Works: the registered checkout is a linked worktree like any other |
| Registered checkout is itself a linked worktree | Works the same; the main working tree is just another worktree |
| Reftable refs (`git init --ref-format=reftable`) | Works, because Git is asked: the `HEAD` file holds a stub, `ref: refs/heads/.invalid` |
| Symbolic links or case-only differences in paths | Compared as real paths, as the registry already does |
| `.shipfr/` ignored by Git or absent on a branch | Rule 1 above still finds the project |
| Two worktrees on one branch (`--force`) | Allowed by Git only on request; the queue is still the registered checkout's |
| `GIT_DIR` or `GIT_WORK_TREE` set by a hook | Removed before ShipFR runs Git |
| Submodules | A submodule is its own repository; its project resolves within it. Not tried in the prototype |

### Cost

One `git rev-parse` per command measured 9.2 ms on average over 50 runs (macOS on an Apple M4 Max, Git 2.54.0), so a command that resolves a project in a repository takes about 10 ms longer. Outside a repository the same Git call answers that there is none (not measured separately); without a `git` binary there is no call.

SHIP-12.4 measured the built `shipfr`, run in-process 80 times per case, interleaved (2026-12-02, the same machine, Git 2.54.0, under a load average of 12 to 19; medians):

| Case | Git calls | `issue show ATL-42` | `issue edit` (no change) |
| --- | --- | --- | --- |
| A project outside Git | 0 | 116.9 ms | 130.5 ms |
| In the registered checkout | 1 (the pause check) | 129.9 ms | 131.5 ms |
| From another worktree | 2 (the folder, the registered checkout), plus 1 under the lock for a write | 142.1 ms | 155.7 ms |
| `git rev-parse` alone | 1 | 11.2 ms | |

A read from another worktree pays about 25 ms, one in the registered checkout about 13 ms. Within one command each folder is asked once; a write asks again under its lock.

### Out of scope

- Attaching or forking a copied project (another clone, a copied folder): SHIP-73, M2. Only worktrees of one repository share a queue.
- More than one live queue per project, or a queue per branch.
- Syncing hand edits made in a worktree's own `.shipfr/` into the queue before they are merged.
- Committing issue changes on the user's behalf.
- What happens to claims when an accepted branch lacks their issues: they stay until released, revoked or expired; the epoch reset (SHIP-12.6) is the general recovery.

## Prototype

Run on 2026-12-02 in new `mktemp -d` folders with a temporary `HOME` and `SHIPFR_HOME`, then removed. Part one ran today's ShipFR (main at `e327455`, built with `pnpm build`); part two ran a scratch script that applies this record's rule over `git rev-parse` (not product code).

**Today, two worktrees and a branch switch:**

| Step | Command | What it showed |
| --- | --- | --- |
| Register on `main` | `git init -b main repo`, `shipfr project add --init --key ATL`, two `issue create`, commit | `ATL-1`, `ATL-2` |
| Second worktree | `git worktree add ../wt-b -b feat-b`, then `shipfr issue list` in `wt-b` | `conflict.project_moved`: "…/wt-b is a copy", exit 4 |
| The workaround | `shipfr --project ATL issue create --title 'From wt-b'` in `wt-b` | Works; `ATL-3` written, untracked, in `repo` |
| Branch switch | `git switch other` in `repo` (with `ATL-3` committed there as "Only on other") | `issue list` silently shows the other branch's files, plus the untracked `ATL-3` carried over: two `ATL-3`, `identity.duplicate_id` |
| A write meanwhile | `shipfr issue edit ATL-3 --status in_progress` | `identity.ambiguous_id`; an edit by UID would have written to the other branch's file |
| Switch back | `git switch main` | Three issues again |

**The planning-worktree alternative, briefly:**

| Step | Command | What it showed |
| --- | --- | --- |
| Register a planning worktree | `git worktree add ../planning -b shipfr-planning`, `shipfr project add` there, one `issue create`, commit | Registered at `…/planning` |
| Switch code branches | `git switch other` in `repo`, `shipfr --project ATL issue list` | The queue doesn't move: the planning branch's three issues |
| From the main checkout | `shipfr issue list` in `repo` | `conflict.project_moved`, "a copy": every other worktree still needs this record's resolution |
| History | `git log --oneline main -- .shipfr` and `shipfr-planning -- .shipfr` | The planning commit is only on `shipfr-planning` until merged |

**This record's rule** (`resolve` in the scratch script, from the folder named):

| Step | Command | Result |
| --- | --- | --- |
| Register | `shipfr project add` in `repo` on `main` | `git: {common_dir: $T/repo/.git, branch: refs/heads/main}` |
| From a worktree | `wt-b`, and `wt-b/.shipfr` | Resolves to `repo`; live |
| Switch the registered checkout | `git -C repo switch -c other` | Paused from both `repo` and `wt-b`: home `refs/heads/main`, now `refs/heads/other` |
| Switch back | `git -C repo switch main` | Live |
| Detached HEAD | `git -C repo switch --detach` | Paused, now detached |
| Stopped rebase, then abort | `git -C repo rebase -x false HEAD~1`, `git rebase --abort` | Paused while stopped (detached); live after the abort |
| Switch in the worktree | `git -C wt-b switch -c feat-c` | Live: nothing changes |
| Worktree without `.shipfr/` | `git -C wt-b rm -r .shipfr`, commit | Still resolves to `repo` (rule 1) |
| A hook's `GIT_DIR` | `GIT_DIR=/nowhere` in `wt-b` | Resolves to `repo`: the variable is removed |
| No `git` binary | `PATH=/nonexistent` in `repo`; in `wt-b` | `repo`: writes refused, reads warn; `wt-b`: today's rule |
| Registered linked worktree | `git worktree add ../wt-r -b queue`, register `wt-r`, run in `repo` | Resolves to `wt-r`; live on `refs/heads/queue` |
| `git worktree remove` of it | `git worktree remove wt-r`, run in `repo` | Registered checkout missing: run `shipfr project relocate` here |
| `rm -rf` of the main checkout | `rm -rf repo-c`, `git rev-parse` in `wt-c` | Not a Git work tree; today's rule |
| No `main` branch | `git init -b trunk`, register | Home `refs/heads/trunk`; live |
| Unborn branch | `git init -b main` with no commit, register | Home `refs/heads/main`; live |
| Reftable | `git init --ref-format=reftable`, a worktree, `cat .git/HEAD` | `HEAD` file is `ref: refs/heads/.invalid`; the worktree resolves, live on `refs/heads/main` |
| Bare repository | `git clone --bare`, worktrees `bare-main` (main) and `bare-feat` | `bare-feat` resolves to `bare-main`; live |
| Same branch twice | `git -C wt-b switch main` | Git: "fatal: 'main' is already used by worktree at …/repo" |
| Cost | 50 runs of the `git rev-parse` above | 9.2 ms per call |

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Canonical main checkout: the registered checkout's `.shipfr/` is the queue** | No new concept and today's layout; issue changes are ordinary files on the main branch. A feature branch in that checkout pauses writes | **Chosen** (decision-26) |
| A dedicated planning worktree on its own branch | Code branch switches never move the queue, but a new concept to explain, issue history off the main branch until merged, and other worktrees still need this resolution | Rejected (decision-26; tried above) |
| Defer worktrees to M2 | Nothing to build now, but agents in worktrees keep getting `conflict.project_moved` | Rejected (decision-26) |
| Match worktrees by the descriptor's UID only | No Git involved, but a worktree and a copied folder look the same, and a worktree without `.shipfr/` isn't found | Rejected |
| Read `.git` files instead of running Git | No process, but reftable repositories store HEAD elsewhere (the prototype's stub `HEAD`), and Git plans reftable as a future default | Rejected |
| Require the repository's default branch | No branch to record, but a local repository often has no `origin/HEAD`, and some use `trunk` or `master` | Rejected: record the branch at `project add` |
| A new command to accept a branch (`shipfr project accept-branch`) | A clearer name, but one more command; `relocate` already means "the queue lives here, as it is now" | Rejected (SHIP-12.1 review) |
| Write as today when Git goes missing | Never blocks, but can write silently to another branch's files | Rejected: refuse writes, warn on reads |

## Consequences

- SHIP-12.4 built this: core's `GitReader` port with the store's `createGitReader`, the resolution in core's scope (`worktree.ts`), the pause in the write path and claim calls, `project add` and `relocate` recording `git` (relocate answers `branch_accepted`, with `previous_home_branch`, and `other_worktree` when it moves the queue), the codes above in `contracts`, `meta.worktree` in every envelope, `git` on project records, and tests on temporary repositories only. The data-folder doc, the READMEs, the CLI output doc and the MCP tools doc changed with it.
- An entry whose checkout left the recorded repository (`.git` removed, or another repository there now) is treated as Git being missing: reads warn, writes and claims refuse with `store.git_unavailable`, and `project relocate` there records the new state (SHIP-12.4 review, 3-A).
- The web app shows a paused project with a notice naming the registered path, the current and home branch and the command to resume, read from `project.branch_switched` on `showProject` and polled every 2 s for a project in Git, since a branch switch gives no event (SHIP-289.8). Its writes are refused like any other client's.
- Agents can work from their own worktrees with no `--project`, and every one of them sees the same queue, the same claims and the same events.
- Issue changes made by agents accumulate, uncommitted, in the registered checkout. Someone commits them there; ShipFR doesn't.
- Readable IDs are allocated only in the registered checkout, so worktrees no longer create clashing numbers. Branches that carry their own `.shipfr/` edits can still bring duplicates when merged, reported as ADR 0001 says.
- A person who uses the registered checkout for feature work pauses ShipFR until they switch back; the hint says how, and the README's setup advice says to keep it on the main branch.
- Every command in a repository costs about 10 to 25 ms more, for one or two Git processes ([cost](#cost)).
- An older ShipFR on the same data folder keeps the `git` field but doesn't pause.

## 2026-12-03: The ShipFR home and repository bindings (SHIP-282.1)

[ADR 0016](0016-the-shipfr-home-and-repository-bindings.md) adds two things this record's rules carry unchanged:

- **A project in the ShipFR home** (`~/ShipFR/<folder>/`) records the home repository as its `git`, like any checkout in a repository. One branch switch in the home therefore pauses every home project, with `conflict.branch_switched` and the same hint; keep the home on its home branch. A worktree of the home repository works on the home's queues by the rules above.
- **A repository binding** is a fourth way to find a folder's project, tried after `--project`, the nearest descriptor and this record's two worktree rules: a folder in any worktree of a bound repository, inside the binding's `path_base`, is the binding's project. It reuses this record's one `git rev-parse` per folder, now asked also when the registry has bindings. Through a binding, `meta.binding` names the route and `meta.worktree` keeps this record's meaning only.

"Committing issue changes on the user's behalf" stays out of scope, in the home too: ShipFR never writes Git.

## 2026-12-09: Attached checkouts (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#attach-call-6) settles this record's out-of-scope "attaching or forking a copied project" (SHIP-73). A copy that the person attaches with `shipfr project add --attach` is listed in the registry entry's `checkouts` and shares the registered checkout's queue as another worktree does, with or without Git; the output names it as `meta.checkout`. A copy forked with `--fork` becomes a new project with a new UID. A copy that is neither is still `conflict.project_moved`, now with a hint that names both.

## 2026-12-25: Git is asked before the project lock (SHIP-401)

A write asked Git for the registered checkout's branch while it held the project lock. Git may take up to 5 s, and another writer gives a holder about 2 s, so one slow answer refused the second writer with `store.locked`. Git is now asked first, and the promise that a switch can't slip between the check and the write stays:

1. The write takes a mark of the checkout's HEAD, asks Git, takes the lock and takes the mark again.
2. **The same mark:** HEAD didn't move while Git answered or while the write waited, so the answer is as good as one asked under the lock.
3. **Another mark:** the write lets go of the lock and asks Git again. After three tries, or when there is no mark, it asks under the lock as before.

- **The mark only says whether HEAD moved,** from the HEAD file and, for reftable, the work tree's list of tables. Which branch it is still comes from Git, so the rejected "read `.git` files instead of running Git" stays rejected.
- **Under reftable** a commit in the main work tree changes the mark too, which costs one more question to Git, never a wrong answer.
- **What a write is refused for, records and writes is unchanged,** and so are the lock, its waits and when it is broken.
- **`project relocate` still asks under the lock:** a person runs it once, and it records what Git says there.
- **Measured** on Linux with a `git` that takes 3 s a call, in a repository with no commit yet (three calls): an edit held the lock for 9.1 s before and about 0.05 s after, in-process.

## 2026-12-26: Git is asked for nothing newer than 2.15 (SHIP-492)

The question to Git no longer passes `--path-format=absolute`. A Git before 2.31 prints that option back as if it were an answer, and the registry recorded it as the common Git directory.

- **The call** is `git rev-parse --git-common-dir --show-toplevel --symbolic-full-name HEAD`. A directory named relative to the folder is resolved against the folder's real path.
- **The answer** is taken by its lines only when they are three and the last is a ref. Otherwise (an unborn branch, a path with a line break in it, a ref named HEAD) each value is asked for on its own, the branch with `git symbolic-ref -q HEAD`.
- **An answer that is no path or no ref** is Git that can't say, and is never recorded.
- **The registry** is read back before each write, so one ShipFR can't read is never written. A Git record misread earlier reads as none, and the project's next write records it again, as for a project registered before this decision.
- **The oldest supported Git** is 2.31, which reading commits for Git links needs. Older ones, down to 2.15, still register a project and tell its branch.

## 2026-12-28: A write waits for a Git command at work (SHIP-714)

Git changes a checkout's files first and HEAD last. While a `git switch` or `git pull` checks files out, which takes long with Git LFS or a large checkout, HEAD still names the home branch over another commit's files. A write in that time landed on the other branch or was overwritten, and was answered `ok`. So a write now looks for a Git command at work too.

**The sign is Git's own lock file,** in the work tree's own Git folder (`.git`, or `.git/worktrees/<name>` of a linked worktree). Tried with Git 2.56.1, reading it while each command ran:

| Command | `index.lock` |
| --- | --- |
| `switch`, `checkout`, `pull`, `reset --hard`, `restore`, `stash` | Empty for as long as files are checked out, then filled within milliseconds and renamed to `index`; HEAD follows about 1 ms later, under `HEAD.lock` |
| `commit -a`, `commit <path>` with the editor open or a hook at work | Full, and unchanged for all of that time |
| `commit`, `commit --amend`, a merge's message, `rebase -i`'s list | None while the person types |
| `status`, `add`, `rm`, `mv` | Empty while the command reads files: milliseconds, or 4 s to add a 400 MB file |
| A command killed in a checkout, or in an open commit message | Stays, empty or full |

- **At work** is an empty `index.lock`, a full one changed within the last 250 ms, or a `HEAD.lock` (for reftable, the lock of its list of tables). An `index` replaced within the last 250 ms is waited out too, since HEAD may be about to move, but it never refuses a write. A time in the future is no sign that something is recent.
- **An open commit message holds nothing up:** its lock is full and no longer changes.
- **A write waits up to 5 s, before the project lock,** and never under it. Then it is refused as `store.git_busy` (`store_unavailable`, exit 6, retryable), and nothing is written. A lock file older than that isn't waited for.
- **A lock file that a stopped Git left behind** refuses writes until it is gone. The refusal names it, says how long it has been there and what to do. ShipFR never deletes it.
- **`git add` and `git status` can't be told from a checkout** by any file. The 5 s outlast an ordinary one. One that takes longer, such as adding hundreds of megabytes, can get a write refused; the same write succeeds afterwards.
- **A second look** comes right before a write puts its first file in place, or grants or ends a claim. A Git command that came since the first one sends the write back to wait. A write of several files that has begun goes on to its end.
- **Claims:** a renewal writes no file, so it neither waits nor is refused. A release or a revoke waits, then goes through without its `## Ended` entry, as in a paused project. A new claim is refused as a write is.
- **Also refused:** a dry run, and the commands that write a project's files without its lock: `project add --init`, `project create`, a fork and a restore. Settling the write journal waits for the next write.

**What is left:** `git merge`, and so a plain `git pull`, looks over the files before it takes its lock. A write that lands between the two is overwritten, and no file shows it. With 300 files that is about 1 ms of each pull, where it was the whole checkout.

Measured with a real fast-forward of 300 files, begun at a random moment from 10 ms before an edit to 40 ms after its start:

| | Edits | Answered `ok` and lost |
| --- | --- | --- |
| Before | 300 | 75 |
| With this change | 500 | 11 |

**Cost** without a Git command at work, on Linux: an edit takes as long as before: 24.0 and 25.7 ms in two runs, against 25.8 and 23.8 ms (medians of 200, in-process, interleaved). One look at the checkout takes 0.06 ms, 0.02 ms more than before.

## 2026-12-29: One place builds every Git command (SHIP-507)

Every `git` that ShipFR starts gets the same first arguments and the same environment (`gitArgs` and `gitEnv` in the store), `shipfr home`'s included. The table is in [the store's docs](../../packages/store/docs/data-folder.md#asking-git).

- **No network.** In a clone made with a filter, Git fetches an object it lacks, even for a question such as whether a commit is there. `GIT_NO_LAZY_FETCH=1` turns that off from Git 2.45. `GIT_ALLOW_PROTOCOL=none` refuses every transport in any version, before `upload-pack`, `ssh`, a prompt or a credential helper starts. No command ShipFR runs needs a transport.
- **No setting of the person's own in an answer.** The paths come from `diff-tree`, which reads no `diff.relative` or `diff.orderFile`. Replace refs and grafts are off, so a commit reads as it was made.
- **An older Git passes over a setting or variable it doesn't know,** so none makes a command fail. Tried with Git 2.30.0, 2.31.0, 2.34.1, 2.40.0, 2.43.0, 2.45.0 and 2.56.1 on Linux.
- **What still follows the person's settings** is what says whether a work tree has uncommitted changes: `core.excludesFile`, `core.autocrlf`, `core.fileMode`, clean filters and a submodule's `ignore`, and in `home`'s count `status.showUntrackedFiles`. They describe the person's own work tree, and only a warning or a count comes of them.
- **`home` counts a file that was moved and changed as two paths,** since telling that it moved could need a file the clone lacks. One moved without a change counts once, as before.
