# Git links

How core writes and reads an issue's Git links ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md)). A link record is one Markdown file, `.shipfr/git-links/<issue ID>-g<n>.md`; core decides every rule and the store only lists, reads and creates files. A told link needs no Git; a checkout capture and a told commit ask the store's Git reader, before the lock, and one issue's read asks it where the newest commits are. Nothing reaches the network.

## Files

- `git-links.ts`: the rules.
  `viewGitLink` checks a file's frontmatter against `GIT_LINK_RULES` (`validateFrontmatter`), the project's UID, the kind's target key, and the name's ID against `id` ignoring case, as the file was found (`identity.file_name_mismatch`).
  `branchProblem` checks a branch name by Git's `check-ref-format` rules, `pathProblem` a changed path, and `parsePullRequestUrl` a pull request URL (its number and remote for GitHub, GitLab, Bitbucket and Gitea forms).
  `loadIssueGitLinks` reads an issue's candidate files and sorts them; `targetOf` names a record's target; `currentGitLinks` keeps the newest valid record of each target unless it is a removal; `nextGitLinkId` numbers a new one; `isGitLinkId` checks a link ID.
- `git-link-writes.ts`: `addGitLink`, with the value checks, the checkout capture (`captureCheckout`), a told commit completed from local Git (`findCommit`, `withCommit`), the repository's resolution, and how a write settles against the target's records (`settleChange`, `carryForward`, `sameFacts`).
- `git-link-checks.ts`: one issue's read: `issueGitLinksOf` (`issue show`'s `git_links`) and `checkGitLinks`, the local check (`placeAll`, `folderFor`), the words (`proofOf`, `placeText`) and the links executions name (`derivedLinks`).
- `git-link-reads.ts`: `listGitLinks`: the current links, checked and worded, every record, and the derived links.

## Writing one

`addGitLink` checks before it locks: the reference, the kind and exactly its target (a pull request may also name its head branch), the branch name (`refs/heads/` dropped), the commit (7 to 64 hex digits, stored lowercase), the URL (`https`, no user or password, query and fragment dropped), the remote (normalized as ADR 0016's), the paths (relative, at most 500, each once), the note (at most 64 KiB) and the author.
A refusal is `invalid_input` with `details.field`; its message never repeats a user name or password the text carried.
The idempotency key covers every value but the author.

Then local Git, still before the lock, through the `GitReader` port on the caller's folder (`scope.cwd`):

- **`checkout: true`** takes no kind, target, remote or paths (each is `invalid_input`), and a `base` that is a ref name. `git.checkout(folder, base)` answers:
  - `none` or `unavailable`, or a checkout whose diff failed (`diffFailed`, without `gap`): `git_link.no_checkout` (`details.reason` `not_a_work_tree`, `git_unavailable` or `diff_failed`), nothing written; `no_such_base`: `invalid_input` (field `base`).
  - a branch: a `branch` record with `source: checkout`, `head`, `base` and the paths (the first 500 valid ones; the rest counted in `paths_truncated`), and `remote` from `origin`. With a head but no base: the warning `git_link.no_base`.
  - a detached HEAD: a `commit` record, with `subject` and paths from `git.commit`.
  - a checkout with `gap`, whose clone was made with a depth or a filter and can't tell the paths: the branch and its head, with no base and no paths, and the warning `git_link.incomplete`.
  - a dirty work tree adds the warning `git_link.dirty`. The warnings come back on the outcome.
- **`state`, `merge_commit`, `removed` and `link`** ([changes](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-changes-removal-and-merged-proof-ship-3313)): a state or merge commit only for a pull request (a merge commit implies `merged`, and with another state is refused); a removal with nothing but a note; a link ID with no kind, target, `repository`, `remote` or `base`. None goes with `checkout`.
- **A told `commit`** asks `git.commit(folder, commit)` and `origin`. When the repository has it, `withCommit` (under the lock, once the repository is resolved) stores the full ID, `subject` and its paths (unless paths were told), but only when the link names no remote or this folder's `origin` is that remote. Anything else, Git missing included, leaves it as told.
  When the answer has a `gap` (the clone lacks the commit, or what telling its paths needs), what is known is recorded and the warning `git_link.incomplete` says what isn't, why, and what to run (`cloneGapText`, `clone-gap.ts`). It is said only for the link's own repository, and not when the record has paths, told or from before.

Then, under the project lock, inside `journaledWrite` (operation `git_link.add`, expected revision none):

1. The project is read again and must be writable. A checkout whose common Git directory a binding on this machine names takes that binding's key. Otherwise a named `repository` must be a key of the descriptor's `repositories`, whose remote it takes (a different remote given is refused); a remote given, or read from the URL or `origin`, picks the key of the one repository with that remote.
2. The issue is found as `issue show` finds it and needs a valid `uid` and `id`.
3. The issue's link files are read (`loadIssueGitLinks`) and the write settled against its target's newest valid record (`settleChange`): a link ID gives the target, a told short commit matches a record whose commit starts with it.
   A removal of a current link becomes a `removed: true` record; of a removed one, `unchanged`; of a target never linked, `not_found.git_link`.
   A change takes what it doesn't give from the current record (`carryForward`: a pull request's head branch, state and merge commit, a told branch's head, base and paths, a told commit's subject, paths and full ID; never the note), and the same facts with no other note are `unchanged`.
   An `unchanged` write returns the newest record and writes, publishes and records nothing.
4. The folder is listed and the number picked (`nextGitLinkId`), past the issue's names and the `id`s in its files.
5. The file is created with the fields in ADR 0028's order and the note as the body, `source` `told` or `checkout`, `created_at` the clock's time in whole seconds. A name that exists already takes the next number, three times in all, then `conflict.issue_exists`.
6. `git_link.added` is published with the link's `id`, `uid`, `file`, `kind`, `target` as shown (`PR #812`, `branch atl-44`), `change` (`added`, `changed` or `removed`) and `state`, and the author's `actor`, `agent` and `session`; the activity log records it.

No claim is checked and the issue file is never written.

## Reading them

- **`issue show`** reads the issue's link files after its comments: `current` (the newest valid record of each target, not removed), `records` (how many files) and `invalid` (the files with errors). Each invalid file is a `git_links.invalid` warning; a folder that can't be listed gives none and `git_links.unreadable`.
- **`listGitLinks`** gives `current` and every record, oldest first (by `created_at`, then number, then name), and `derived`.
- **The local check** (`checkGitLinks`: `issue show`, `issue links` and the context pack only; never lists, the board or search) gives each current link `local` and `proof`.
  The commits are a merged pull request's merge commit, a branch's head and a commit, then each execution's revision when it is a commit ID; the newest `GIT_LINK_LOCAL_CHECK_MAX` (20) are asked and the rest are `not_checked` with `past_newest`.
  `folderFor` picks each one's folder: the binding's checkout on this machine, else the project folder or the caller's folder whose `origin` is the link's remote; a link naming neither asks the project's only bound checkout, else the caller's folder. Each folder gets one `git.places` call.
  `none` and no folder are `no_repository`, `unavailable` is `git_unavailable` with Git's message; a place that is `unknown` (a clone made with a depth) is `incomplete_clone`, with what to run as the message; `proofOf` words the answer as ADR 0028's table says. A pull request's state is told by the first actor of the newest run of records with that state (`toldBy`); a branch is never worded merged.
- **The context pack** reads them as `issue show` does, with the local check from the project folder instead of the caller's, and lists the current ones newest first in its Git links section ([the context pack](context.md)).
- **Evidence** is compared with the newest current link's linked head or merge commit, from the files alone ([evidence](evidence.md#beside-the-issues-git-links)).
- **Derived links** (`derivedLinks`): the issue's execution files, and in each its newest Handoff or Submitted entry with a `Branch` or `Revision` fact, newest execution first. An executions folder that can't be read gives none.

## Changes made outside ShipFR

The reconciler sees `.shipfr/git-links/` as it sees `.shipfr/comments/` (`GIT_LINK_RECORDS`, [ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-the-web-and-outside-edits-ship-3314)): a file created, edited or removed outside ShipFR gives one `git_link.changed` (origin `external`) with the link's `uid` and `id`, its issue, and the kind, target (as `gitLinkTarget` words it) and state the file holds now, read through `viewGitLink`; all three are null once the file is gone or has no valid kind, and `change` is null. ShipFR's own `git_link.added` is recorded as seen and never reported again.
