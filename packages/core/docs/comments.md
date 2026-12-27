# Comments

How core writes, orders and reads comments ([ADR 0021](../../../docs/adr/0021-comments-are-one-markdown-file-each.md)). A comment is one Markdown file, `.shipfr/comments/<issue ID>-c<n>.md`; core decides every rule and the store only lists, reads and creates files.

## Files

- `comments.ts`: the rules.
  `viewComment` checks a file's frontmatter against `COMMENT_RULES` (`validateFrontmatter`, as for issues and executions), the project's UID, and the name's ID against `id` ignoring case, as the file was found (`identity.file_name_mismatch`).
  `namesIssueComment` picks an issue's candidate names; `loadIssueComments` reads them, keeps those whose `issue_uid` is the issue's, and sorts them (`sortComments`).
  `nextCommentId` numbers a new one; `commentViewOf` makes the `CommentView` a reader gets (`reply_to` as the answered comment's ID); `issueCommentsOf` gives `issue show`'s `comments`.
- `comment-writes.ts`: `addComment`, with `parseCommentBody` and the author's checks.
- `comment-reads.ts`: `listComments`, the paged list.

## Writing one

`addComment` checks before it locks: the reference, the text and the author.
The text's line endings become LF, blank lines at both ends are trimmed and one final newline is added; empty text or text over `COMMENT_BODY_MAX` (64 KiB) is `invalid_input` with `field: "body"`.
`author.actor` and `author.via` are single lines; `agent` is a profile name and `session` a UID when given. A call without an author is refused: the service gives a page's comment its own user and `web` before core sees it.
The idempotency key covers the reference and the text, not the author, so a resend from a new MCP session matches.

Then, under the project lock, inside `journaledWrite` (operation `comment.add`, expected revision none):

1. The project is read again and must be writable; the issue is found as `issue show` finds it (`not_found.issue`) and needs a valid `uid` and `id` (`validation.failed` otherwise), since the comment is named by the ID and points at the UID.
2. The folder is listed. The number is one more than the highest among the issue's names and the `id`s in those files (`nextCommentId`), so a renamed file still holds its number.
3. The file is created with the fields in order (`schema_version`, `uid`, `id`, `project_uid`, `issue_uid`, `actor`, `agent`, `via`, `session`, `created_at`) and the text as the body. `created_at` is the clock's time in whole seconds, taken under the lock.
4. If the name exists (another writer without this lock, or a hand copy), the attempt's journal entry is discarded and the next number is tried, three times in all, then `conflict.issue_exists`.
5. `comment.added` is published after the file is in place, with the author's `actor`, `agent` and `session`, and `via` when it is `web`, for the activity log.

No claim is checked and the issue file is never written, so a comment can't make an edit stale and can't be refused for one.
The journal settles a stopped comment write as it settles an issue create: a file that landed is rolled forward and its key gets the planned answer; one that didn't is rolled back and its key freed.

## Order

`sortComments`: by `created_at` (one that has none last), then by the number in the ID, then by file name. ShipFR's own writes number and stamp under the lock, so the number and the time agree; files a person or an import made sort by their times.

## Reading them

- **`issue show`** reads the issue's comments after the issue itself (`issueCommentsOf`): `total` and the latest `COMMENTS_SHOWN` (20), oldest first. A folder that can't be listed gives `{ total: 0, latest: [] }` and the warning `comments.unreadable`; the issue still shows.
- **`listComments`** validates `limit` (1 to `COMMENTS_LIMIT_MAX`, default `COMMENTS_LIMIT_DEFAULT`) and `offset`, finds the issue and pages the sorted list.
- **The context pack** ([context](context.md)) and **search** ([search](search.md)) read comments too.
- Every comment is shown as it is: a file with problems keeps its `diagnostics` and, when it can be read, its body. ShipFR never edits or removes a comment file.

## Changes made outside ShipFR

The reconciler (`reconcile.ts`, ADR 0006) follows `.shipfr/comments/` so a browser showing an issue reads it again when a comment file is created, edited or removed by hand:

- **Scope.** A watcher hint or a reconcile's scope names a comment file as `comments/<name>` (`COMMENTS_SCOPE`), which no issue file's name can be, and every comment file as `comments/`. `all`, `comments/` and a project that is back compare every comment file.
- **What is kept.** Each comment file's stamp (`stampCommentFiles`: stats, nothing opened) and, once read, its revision, `uid`, `id` and `issue_uid`.
  The baseline only stamps them, so a service start opens no comment file; a file seen only by its stamp counts as changed when its stamp does (a `touch` of one is reported once), and is read then.
- **Comparing.** Without the lock, the named files and, when every comment is asked for, those whose stamp changed, appeared or went are read and compared; only if one differs is the lock taken, the candidates read again, recorded and published, after the issue changes, by name.
- **The change.** `comment.changed`, origin `external`, with `comment` (`uid`, null when the file has none; `id`, from the file name when the frontmatter has none; `file`), the comment file's revision (null once removed) and `issue`:
  the seen issue file whose `uid` is the comment's `issue_uid`, else whose `id` the comment's ID starts with, else null.
- **ShipFR's own comments** (`comment.added` through the sink) are recorded as seen with their revision, so the watcher never reports them again; neither they nor execution writes touch what is seen of their issue's file, whose revision their `revision` is not.
