# Evidence

How core writes, judges and reads evidence on acceptance criteria ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#evidence)).
A record is one Markdown file, `.shipfr/evidence/<issue ID>-ev<n>.md`, written once and never edited by ShipFR.
Core decides every rule; the store lists, reads and creates files, since core imports no `node:*`.

## Files

- `evidence.ts`: the rules.
  `loadIssueEvidence` reads an issue's evidence files (the names `<ID>-ev<n>.md`), keeps those whose `issue_uid` is the issue's and judges each against `EVIDENCE_RULES`.
  `nextEvidenceId` numbers a new one; `evidenceBasis` reads what staleness is measured against (the plan's revision, each criterion's digest, the newest verified reopen); `issueEvidenceOf` gives `issue show`'s `evidence`; `loadEvidenceOf` does both for one issue, with the issue's current Git links (`readCurrentGitLinks` when the caller has none).
  `criterionDigest` is a criterion's `text_sha256`.
- `evidence-writes.ts`: `addEvidence`.
- `evidence-reads.ts`: `listEvidence`.

## Writing one

`addEvidence` checks before it locks:

1. `observed`, when given, is true or false.
2. The reference; the criteria (`AC-<n>` or `<n>`, each once, 1 to `EVIDENCE_CRITERIA_MAX` (64), `DOD-<n>` refused); `outcome` (`passed` or `failed`); `source`, one line of at most `EVIDENCE_SOURCE_MAX` (1024) bytes; `artifact`, a relative path without `..` or an `http`/`https` URL; `commit`, 7 to 64 hex digits; the body, at most `EVIDENCE_BODY_MAX` (64 KiB); the author, as for comments.
3. The idempotency key, which covers every field above.

Then, under the project lock, inside `journaledWrite` (operation `evidence.add`, expected revision none):

1. The project must be writable, and the issue is found as `issue show` finds it, with a valid `uid` and `id`.
2. Each criterion must be on the issue once and not struck through; otherwise `not_found.criterion` with `details.reason` `missing`, `removed` or `duplicate`, and nothing is written.
3. **Provenance** is derived from the claim (`readClaim`): the recorder is the issue's own worker when it holds or last held the newest claim, or ran the newest attempt, whatever ended them (`whoIsWho` in `who.ts`: anything but `other`). The worker's record is `self_reported`, with `execution` the live execution's ID while it holds the claim; asking for `observed` as the worker is `invalid_input` (`details: { field: "observed", reason: "self_reported" }`). Anyone else's is `observed`. Claims that can't be read are `io.failure` (`details.reason: "claims_unavailable"`).
4. The number is one more than the highest among the issue's evidence names and IDs (`nextEvidenceId`).
5. The fields are laid out in ADR 0026's order: each criterion with its `text_sha256`, the plan's revision (null without a plan), `created_at` stamped now.
6. If the name exists, the attempt is discarded and the next number is tried, three times in all.
7. `evidence.added` is published with the record's ID, file, outcome, provenance and criteria.

The issue file is never written, so evidence can't make an edit stale.
The journal settles a stopped evidence write as it settles a comment write: a file that was fully written is kept, a partial one removed.

## Judging one

A record that breaks a rule (`EVIDENCE_RULES`) is invalid: listed with its diagnostics, counted for no criterion.
A valid record is **stale** for a criterion it covers, with every reason that holds:

| Reason | When |
| --- | --- |
| `plan_changed` | Its `plan_revision` isn't the plan's now (null and null are equal) |
| `criterion_changed` | The criterion's digest differs, or it is struck through, gone, or has two live lines |
| `reopened` | It was recorded before the newest verified `reopened` review, or before a reopen made on this machine whose review file is missing or altered ([reviews](reviews.md#a-decision-given-here-whose-file-is-gone)); any other unverified one counts for nothing |

Staleness is computed on every read and never written.

## Reading them

`criterionEvidenceOf` gives each criterion's evidence: every live criterion, then removed or gone ones that records name, in ID order.
For each, `current` is the newest valid record that isn't stale for it, `history` the older non-stale ones, and `stale` the stale ones with their reasons.
A checked box is kept as `checked` beside it, never mixed in.

`listEvidence` answers `EvidenceList`: the project, the issue, the plan's revision, each criterion's evidence and every record, oldest first.
`showIssue` carries `evidence` (`IssueEvidence`: the criteria and the records); an evidence folder that can't be listed is the warning `evidence.unreadable`, never a failure.
The context pack puts each criterion's `evidence` (`current` and `stale`) on its acceptance criterion.

## Beside the issue's Git links

A record's `commit` is set beside the issue's newest Git link commit on every read ([ADR 0028](../../../docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-git-links-in-the-context-pack-and-beside-evidence-ship-3315)).
`newestGitCommit` picks, among the current links newest first, the first merged pull request's `merge_commit` or branch's linked `head`, whatever repository it names (a record names none); `evidenceBasis` carries it as `gitCommit`, and `commitCheckOf` gives each record its `commit_check`: the link, `against` (`linked_head` or `merge_commit`), its commit, `same` (one ID a prefix of the other, case ignored) and `text` ("made at 4f1e2ab; branch atl-44 was linked at 9d81b07" or "made at 4f1e2ab; PR #812 was merged as 3310adc").
A linked head is where the branch was when linked, never refreshed, so the text claims no order and no "now".
A record without a commit, or an issue without such a link, has `commit_check: null`; a criterion's summary carries it only when the commits differ.
It reads the link files only (`readCurrentGitLinks`, or the links `issue show` and the pack already read), never Git, and it never makes a record stale: no gate or count reads it.

## Changes made outside ShipFR

The reconciler sees `.shipfr/evidence/` as it sees `.shipfr/reviews/` (`EVIDENCE_RECORDS`): a file created, edited or removed outside ShipFR gives one `evidence.changed` (`outcome` and `provenance` null, `criteria` empty), and ShipFR's own `evidence.added` is never reported again.
