# Manual order

How core keeps a project's one manual order ([ADR 0018](../../../docs/adr/0018-manual-order.md)).
The code is `src/rank.ts` (rank strings, number keys, the rank a move picks, the rebalance plan and its write order; pure),
`src/rank-issue.ts` (`rankIssue`, behind `ShipfrApi.rankIssue`, which the CLI's `issue rank`, MCP's `issue_rank` and the web list's drag and keys call), `src/rank-milestone.ts` ([milestones](#milestones)), `src/rank-move.ts` (the move both share) and the order of issues in `src/issues.ts`.

## Where an issue sorts

- **Its place** is its `rank` when it has a valid one, else the **number key** of its readable ID (from `id`, else the file name): each number as a length digit (`A` for one base-62 digit, `B` for two) and the number in base 62, then the end mark `1`.
  `ATL-289` is `B4f1`, `ATL-289.1` is `B4fA11`.
  Number keys sort exactly as readable IDs do, so a project nobody ordered lists as before.
- **The order** is by place (an issue with none last), then readable number, ID, UID and file. `issue list` uses it for every filter; ready work puts priority first and then the place (`ready.ts`, its `SortKey` and cursor).
- **A rank** is 1 to 64 of `0-9A-Za-z`, not ending in `0` (`isRank`). Another value is the warning `rank.invalid` from `viewIssue`, and the issue sorts at its number. `validate-issue.ts` lists `rank` as known (no `metadata.unknown_key`) and leaves the check to the view.

## A move

`rankIssue` checks the input (`to`, the anchor only for `before` and `after`, the revision, the key, who moves), then under the project lock, the branch gate and `journaledWrite` (operation `issue.rank`):

1. Reads the project and every issue file again, refuses an invalid workflow, and finds the moved issue and the anchor in those files: an anchor that moved since the caller looked is followed to where it is now.
2. Refuses as `issue edit` does: an interrupted write not acknowledged by the current revision, a newer or invalid file, a stale `expected_revision`.
3. Sorts the files by place, leaves the moved one out, and finds the index it goes to: 0 for `top`, the end for `bottom`, the anchor's index (plus one for `after`).
   An issue already there writes nothing (`unchanged`), and so does `none` on an issue with no rank.
   An issue whose `rank` is a bad value (`rank.invalid`) is written either way: `none` writes `null` over it, and a move to where it already sorts writes a rank.
4. `planRank` picks the rank from the two neighbours' places alone: the base-62 midpoint, a one-digit step down before the first issue, and, after the last, the midpoint below the number key the next new top-level issue gets (`nextNumberKey`).
   A rank over 32 characters, or no room (equal neighbours), is a **rebalance**: the run of ranked issues around the index, up to the nearest unranked issue on each side, gets evenly spaced ranks (`spreadRanks`) in its order, the moved issue in its place.
   `planRank` is null when a rank it would write isn't valid, which only happens beside issues with no rank whose number keys pass 64 characters (IDs of several numbers of twenty-odd digits):
   no rank fits between them, so the move is `invalid_input` with `details.reason` `no_room`, and nothing is written.
   Next to a 64-character rank, a move rebalances like any other whose rank would pass 32 characters.
5. Writes: a rebalance's files first, in `rebalanceOrder` (ranks going down from the top, then ranks going up from the bottom, so the order holds after every single write), each one journal entry ended at once (`session.finish()`); then the moved issue, whose entry stays open for the key.
   Each write is `editIssueFields` with the one field `rank` (double-quoted; `null` to clear), and publishes `issue.edited` with `fields: ["rank"]`.
   A rebalance that would write a file ShipFR won't write is refused before anything is written.
6. Answers `IssueRank`: the issue, `previous_rank` and `rank`, its 1-based `position` and the `previous` and `next` issues in the order as written, and `rebalanced`.

Settling an interrupted `issue.rank` entry frees its key (`journal.ts`), so the same move runs again from the order as it is then: it finds the issue in place, or finishes the rebalance.

## Milestones

A project's milestones have an order of their own, by the same rules and the same code (`moveInOrder` in `rank-move.ts`): `rankMilestone`, behind the CLI's `milestone rank` and MCP's `milestone_rank`.

- **Its place** is its `rank`, else the number key of its ID (`m-1` is `A11`; the number 0 gives `A01`); ties go by that number, then file name. `milestone list` and `listMilestones` use it (`inOrder` in `milestones.ts`), done milestones in their places.
- **A move** is journaled as `milestone.rank` and publishes `project.edited` with `fields: ["milestones"]`. It answers `MilestoneRank`, as `IssueRank` with `milestone`.
- **Issues are apart:** a milestone's place never changes the order of issues or of ready work.
- An import and a bundle export still go through milestones by number.

## Two writers

Moves are serialised by the project lock and planned from the files under it, so for one order of arrival the outcome is always the same ranks.
Ties (equal ranks from a merge, or a hand edit) sort by readable number, then UID, on every machine, and the next move between them rebalances them.
Tests: `test/rank.test.ts` (property tests of the rank rules, among them ranks of 64 characters) and `test/rank-issue.test.ts` (moves, concurrent callers, ties, rebalance and a rebalance stopped part-way), and `test/rank-milestone.test.ts` for milestones.
