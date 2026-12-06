# Git links

How core writes and reads an issue's Git links ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md)). A link record is one Markdown file, `.shipfr/git-links/<issue ID>-g<n>.md`; core decides every rule and the store only lists, reads and creates files. A told link needs no Git; a checkout capture and a told commit ask the store's Git reader, before the lock. Nothing reaches the network.

## Files

- `git-links.ts`: the rules.
  `viewGitLink` checks a file's frontmatter against `GIT_LINK_RULES` (`validateFrontmatter`), the project's UID, the kind's target key and the name against `id`.
  `branchProblem` checks a branch name by Git's `check-ref-format` rules, `pathProblem` a changed path, and `parsePullRequestUrl` a pull request URL (its number and remote for GitHub, GitLab, Bitbucket and Gitea forms).
  `loadIssueGitLinks` reads an issue's candidate files and sorts them; `targetOf` names a record's target; `currentGitLinks` keeps the newest valid record of each target unless it is a removal; `nextGitLinkId` numbers a new one; `issueGitLinksOf` gives `issue show`'s `git_links`.
- `git-link-writes.ts`: `addGitLink`, with the value checks, the checkout capture (`captureCheckout`), a told commit completed from local Git (`findCommit`, `withCommit`) and the repository's resolution.
- `git-link-reads.ts`: `listGitLinks`: the current links and every record.

## Writing one

`addGitLink` checks before it locks: the reference, the kind and exactly its target (a pull request may also name its head branch), the branch name (`refs/heads/` dropped), the commit (7 to 64 hex digits, stored lowercase), the URL (`https`, no user or password, query and fragment dropped), the remote (normalized as ADR 0016's), the paths (relative, at most 500, each once), the note (at most 64 KiB) and the author.
A refusal is `invalid_input` with `details.field`; its message never repeats a user name or password the text carried.
The idempotency key covers every value but the author.

Then local Git, still before the lock, through the `GitReader` port on the caller's folder (`scope.cwd`):

- **`checkout: true`** takes no kind, target, remote or paths (each is `invalid_input`), and a `base` that is a ref name. `git.checkout(folder, base)` answers:
  - `none` or `unavailable`: `git_link.no_checkout` (`details.reason` `not_a_work_tree` or `git_unavailable`), nothing written; `no_such_base`: `invalid_input` (field `base`).
  - a branch: a `branch` record with `source: checkout`, `head`, `base` and the paths (the first 500 valid ones; the rest counted in `paths_truncated`), and `remote` from `origin`. With a head but no base: the warning `git_link.no_base`.
  - a detached HEAD: a `commit` record, with `subject` and paths from `git.commit`.
  - a dirty work tree adds the warning `git_link.dirty`. The warnings come back on the outcome.
- **A told `commit`** asks `git.commit(folder, commit)` and `origin`. When the repository has it, `withCommit` (under the lock, once the repository is resolved) stores the full ID, `subject` and its paths (unless paths were told), but only when the link names no remote or this folder's `origin` is that remote. Anything else, Git missing included, leaves it as told.

Then, under the project lock, inside `journaledWrite` (operation `git_link.add`, expected revision none):

1. The project is read again and must be writable. A checkout whose common Git directory a binding on this machine names takes that binding's key. Otherwise a named `repository` must be a key of the descriptor's `repositories`, whose remote it takes (a different remote given is refused); a remote given, or read from the URL or `origin`, picks the key of the one repository with that remote.
2. The issue is found as `issue show` finds it and needs a valid `uid` and `id`.
3. The folder is listed and the number picked (`nextGitLinkId`), past the issue's names and the `id`s in its files.
4. The file is created with the fields in ADR 0028's order and the note as the body, `source` `told` or `checkout`, `created_at` the clock's time in whole seconds. A name that exists already takes the next number, three times in all, then `conflict.issue_exists`.
5. `git_link.added` is published with the link's `id`, `uid`, `file`, `kind` and `target` as shown (`PR #812`, `branch atl-44`), and the author's `actor`, `agent` and `session`; the activity log records it.

No claim is checked and the issue file is never written.

## Reading them

- **`issue show`** reads the issue's link files after its comments: `current` (the newest valid record of each target, not removed), `records` (how many files) and `invalid` (the files with errors). Each invalid file is a `git_links.invalid` warning; a folder that can't be listed gives none and `git_links.unreadable`.
- **`listGitLinks`** gives `current` and every record, oldest first (by `created_at`, then number, then name).
