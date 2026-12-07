# Plan reviews

How core writes, judges and reads plan reviews ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)).
A review is one Markdown file, `.shipfr/reviews/<issue ID>-r<n>.md`, sealed with the data folder's review key.
Core decides every rule; the store lists, reads and creates files, and holds the key behind the `ReviewSeals` port, since core imports no `node:*`.

## Files

- `reviews.ts`: the rules.
  `loadIssueReviews` reads an issue's review files (the names `<ID>-r<n>.md`, `namesIssueReview`), keeps those whose `issue_uid` is the issue's and judges each (`REVIEW_RULES`, the cross-key rules, then the seal).
  `nextReviewId` numbers a new one; `issueReviewsOf` gives `issue show`'s `reviews`; `planDiffOf` gives the difference since the last approval.
- `review-writes.ts`: `reviewPlan`.
- `review-reads.ts`: `listReviews`.
- `@shipfr/markdown`'s `reviewSealMessage` is the text a seal covers, so the store and core seal and check the same bytes.

## Writing one

`reviewPlan` checks before it locks, in this order:

1. `author.via` is `web` or `terminal`; anything else, or no author, is `review.person_required` (the service sets a browser's author and checks a token call's mark before this).
2. The reference, `decision` (`approved` or `changes_requested`), `plan_revision` (`sha256:` and 64 hex digits) and the reason: one line of at most `REVIEW_REASON_MAX` (4096) bytes, required for a change request and refused on an approval.
3. The idempotency key, which covers the reference, the decision, the revision and the reason.

Then, under the project lock, inside `journaledWrite` (operation `review.add`, expected revision none):

1. The project must be writable, and the issue is found as `issue show` finds it, with a valid `uid` and `id`.
2. The plan is read from the issue file. No plan, or a plan whose revision isn't `plan_revision`, is `conflict.stale_revision` with `details: { field: "plan", current_revision }` (null for no plan), and nothing is written.
3. The number is one more than the highest among the issue's review names and IDs (`nextReviewId`).
4. The fields are laid out in ADR 0026's order, the file is formatted and parsed back as it will be read, and `reviewSealMessage` of that reading is sealed (`ports.seals.seal`); the seal is the last field. The body is the plan text.
5. If the name exists, the attempt is discarded and the next number is tried, three times in all.
6. `review.added` is published with the review's ID, file and decision.

The issue file is never written, so a review can't make an edit stale.
The journal settles a stopped review write as it settles a comment write.

## An override's review

An override that skipped something writes an `override` review with its move, and a reopen a `reopened` review, in one journaled write ([reopening](moves.md#reopening); [moves](moves.md#a-persons-override), [ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-overrides-as-built-ship-3295)).

1. The move's reasons are judged; the review's ID is numbered under the lock as above, its fields made and sealed, with an empty body.
2. The store links the review into place, then replaces the issue file: that rename commits both. A stale or failed issue write takes the review back.
3. A name that appeared meanwhile is numbered again, three times in all, then `conflict.issue_exists`.
4. The journal lists the review's temporary files with the issue's (`reviews/<temp>`). A killed write settles by the issue file's revision: moved, the review is finished; not moved, it is removed when a temporary file proves it ShipFR's (`undoReviewWrite`), else kept.
5. The `issue.edited` event names the review, so the reconciler never reports it as `review.changed`.
6. An override that reopens writes both, the override's then the reopen's, numbered one after the other: the store links each in turn and takes back those already linked when one can't be, or when the issue write fails. The event names both in `reviews`.

## Judging one

Each review gets a `standing`:

| Standing | When |
| --- | --- |
| `invalid` | The file breaks a rule; its diagnostics say which, and its seal isn't read |
| `unverified` | No seal (`no_seal`), a seal that doesn't match (`bad_seal`), or no key here (`no_key`); the note `review.unverified` says which |
| `stale` | A verified approval or change request of a revision that isn't the plan's now |
| `verified` | Its seal checks, and it names the plan's revision now (or is an override or reopen) |

The plan's `state` is read from the verified reviews only, newest first by `created_at`, then number: `no_plan`, `unreviewed`, `approved`, `changes_requested` or `stale`.
A file written or edited by hand, or an `approved_by` key anywhere, never makes a plan approved.

## Reading them

`listReviews` answers `ReviewList`: the project, the issue, the plan (`IssuePlan`) and its text, the state, every review oldest first, and `diff`.
`diff` is a line diff (`" "`, `"-"`, `"+"`) of the newest verified or stale approval's body against the plan now, null with no such approval.
`showIssue` carries `reviews` (`IssueReviews`: the state and every review); a reviews folder that can't be listed is the warning `reviews.unreadable`, never a failure.

## Changes made outside ShipFR

The reconciler sees `.shipfr/reviews/` as it sees `.shipfr/comments/` (`REVIEW_RECORDS`): a file created, edited or removed outside ShipFR gives one `review.changed` (`decision` null), and ShipFR's own `review.added` is never reported again.
