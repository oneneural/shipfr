# ADR 0018: Manual order

- **Status:** Accepted, 2026-12-04
- **Date:** 2026-12-04
- **Task:** SHIP-289.1, in M3 slice 1 (SHIP-289); the storage and commands of SHIP-131 (manual ordering)
- **Deciders:** the maintainers

## Summary

The user puts issues in the order they want them worked. The CLI and MCP move an issue to the top, to the bottom, or before or after another issue, and every client lists issues in that order. As decided:

- **A move writes one file.** The issue gets a `rank` key in its frontmatter: a short string that sorts byte by byte between its new neighbours'. No other file changes, except a rare rebalance.
- **An issue with no rank sorts at its readable number,** as today. So a project nobody has ordered lists exactly as it does now, new and imported issues need no write, and placing an issue next to one that has no rank still writes only the moved issue.
- **One order per project.** Every view shows its issues in it: the list, a state's column on the board, a parent's children, a milestone's issues.
- **Ready work keeps priority first** and the rank orders issues within a priority, in the slot ADR 0013 reserved. Lists show the manual order alone.
- **Moves are serialised by the project lock** and computed from the files as they are under it, so a move never lands next to a neighbour that has moved since the client looked. Ties, which only a merge or a hand edit can make, settle by readable number then UID on every machine.
- **A rebalance** re-spaces the ranks of the run of ranked issues around the move when a new rank would grow too long or two neighbours tie. It writes its files in an order that keeps the issues' relative order after every single write, so a process stopped part-way leaves the order intact.
- **Format v1 holds:** `rank` is a new optional key that an older ShipFR preserves and ignores, so `schema_version` stays 1.

## Context

SHIP-131 asks for manual ordering with a stable rank, a rebalance when needed and deterministic conflicts, without rewriting every issue. The maintainers asked for it first in M3 (2026-12-04: "yes, ship 131, its important"). It comes before the web's drag to reorder (SHIP-289.3), which will send the same move.

What is built today (v0.10.0-pre.2):

- **Ready work** sorts by priority, a manual-rank slot that is 0 for every issue, the readable number, then the UID ([ADR 0013, order](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#order); `packages/core/src/ready.ts`). Its keyset cursor holds that sort key, with the rank as a number.
- **`issue list`** sorts by readable number (`byNumber` in `packages/core/src/issues.ts`); the CLI and the web group the rows by workflow state and keep that order inside each group.
- **Imported issues** keep Backlog.md's `ordinal` under `extensions.backlog`, unused ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md), call 8).
- **Writes** splice one value into the original bytes or insert one line before the closing `---` ([ADR 0001](0001-file-format-v1.md), the [editing profile](../../packages/markdown/docs/editing-profile.md)), under the project lock, through the write journal, with an expected revision and an idempotency key.

The order is stored data, so its form is fixed before code writes it, as for ADR 0001, 0012 and 0013.

## Decision

### Where the order lives (1-A, decision-46)

| Option | How | A move writes | Merges | Hand edits |
| --- | --- | --- | --- | --- |
| **A. A `rank` key in each issue (chosen)** | A short string per issue; issues sort by it byte by byte | The moved issue only; a rare rebalance writes a run of ranked issues | Two branches that move different issues merge cleanly; the same issue moved on both is a one-line conflict | A person can set or clear one issue's rank |
| B. An integer with gaps, like Backlog.md's `ordinal` | `rank: 1000`, `2000`; a move takes the midpoint | The moved issue until a gap closes: with gaps of 1,000, about 10 moves into the same place, then a renumbering | As A | As A |
| C. One order file per project | `.shipfr/order.md` lists issue UIDs in order | The order file on every move | Every move on two branches conflicts in the one file | Easy to read, but an issue missing from the list needs a rule, and every move rewrites a shared file |

A is SHIP-131's "stable rank, without rewriting every issue" with the fewest rebalances: between any two distinct ranks there is always room for another, so only length, not a closed gap, forces one. B is A with integers, and its gaps close quickly. C puts every move in one file, the conflict ADR 0001 avoided for readable IDs.

### The `rank` key (with option A)

- **Form:** an optional string of 1 to 64 characters from the 62 digits `0-9`, `A-Z`, `a-z`, not ending in `0`. Ranks compare byte by byte, which for these digits is their order in that list. Read as a base-62 fraction after the point (`V` is about one half), every two distinct ranks have another between them, and there is always one before or after any rank. A rank never ends in `0` because nothing fits between `5` and `50`.
- **Written** as a double-quoted string (`rank: "a0V"`), since a plain `1e5` or `123` would read as a number. Any YAML style that reads as such a string is accepted.
- **Omitted or null** means the issue has no rank. Clearing it writes `null` (ADR 0001).
- **A bad value** (a number, a `0` at the end, another character, longer than 64) is a warning, `rank.invalid`, not an error: the issue stays valid and ready, and sorts as if it had no rank. A move of that issue replaces the value.
- **Format version:** `rank` is a new top-level key. A v1 reader that doesn't know it keeps it byte for byte and reports `metadata.unknown_key`, so it can't misread or damage the file, and `schema_version` stays 1 ([ADR 0001, versioning](0001-file-format-v1.md#versioning-and-safety)). An older ShipFR lists such a project by number.
- ShipFR writes `rank` only through the move command, never through `issue edit`, so a rank is always one ShipFR chose.

### Issues with no rank (4-A, the maintainers under decision-46)

| Option | Where an unranked issue sorts | Placing an issue next to one with no rank |
| --- | --- | --- |
| **A. At its readable number (chosen)** | Where its number puts it, among the ranked issues | Writes the moved issue only |
| B. After every ranked issue, by number | Last | First gives a rank to every unranked issue up to that place, so ordering a 300-issue project the first time rewrites up to 300 files |

With A, an issue with no rank sorts as if its rank were its **number key**: its readable ID's numbers, each written as a length digit (`A` for one base-62 digit, `B` for two, up to `Z`) and the number in base 62, then the end mark `1`. The end mark sorts below every length digit, so a parent sorts just before its children, as `issue list` sorts them today.

| Issue | Number key |
| --- | --- |
| `SHIP-7` | `A71` |
| `SHIP-10` | `AA1` |
| `SHIP-42` | `Ag1` |
| `SHIP-62` | `B101` |
| `SHIP-289` | `B4f1` |
| `SHIP-289.1` | `B4fA11` |
| `SHIP-289.3` | `B4fA31` |
| `SHIP-290` | `B4g1` |

Number keys sort exactly as readable IDs do today (ADR 0017: by the numbers, left to right), and never end in `0`. So:

- **A project with no ranks lists as it does now,** and ready work orders as it does now.
- **A new issue,** created or imported, has no rank and sorts at its number: at the end, or beside its siblings for a subtask. Creating it writes no rank.
- **"After `SHIP-9`"**, when `SHIP-9` has no rank, takes a rank between `SHIP-9`'s number key and the next issue's key, and writes only the moved issue.
- **An issue with no readable number** (its `id` and its file name both unreadable), or one whose number needs more than 26 base-62 digits, sorts after every other, by UID. A move never places an issue after it: `before` or `after` such an issue lands just before the first of them.

A number key is derived, never stored. A stored rank may equal some number key; that is a tie like any other.

### One order or one per view (2-A, decision-46)

- **A. One order per project, which every view shows its issues in (chosen).** The board's columns, a parent's children and a milestone's issues are the project's order, filtered. A move in any view moves the issue in all of them. One key per issue.
- B. An order per view (the board's columns, a milestone, a saved view). Each view needs its own key or file, a view needs a stable identity before it can have an order, and an issue's place differs from screen to screen. SHIP-131 and the brief name no such need yet.

### Rank and priority (3-A, decision-46)

- **A. Ready work keeps priority first, and the rank orders issues within a priority, as ADR 0013 reserved; lists show the manual order alone (chosen).** Ready work stays "the most urgent first", and an urgent issue added later still comes up next. `issue list`, the board and the web list show what the user arranged, with priority as a column.
- B. The rank wins everywhere, ready work included. The user's arrangement is then the only order, and priority is a label. An urgent issue sits wherever its rank puts it until someone moves it.

### Where the order sorts

As decided:

| Where | Order |
| --- | --- |
| `issue list` (CLI, MCP, web), every filter | The issue's **place** (its rank, else its number key), then the readable number, then the UID. Issues with no readable number last, by UID |
| Ready work and `next` | Priority (urgent to none), then place, then the readable number, then the UID |
| The web's list and board | The list's order, grouped by state, as today |

The **ready work cursor** keeps its form (ADR 0013): the last row's sort key and the project's UID, with the place as a string (or null, for an issue with no place) where the rank's 0 was. A cursor from an older version doesn't parse and is `invalid_input`, so the caller starts again. `issue list`'s offset cursor is unchanged.

### A move

A move names the issue and where it goes: `top`, `bottom`, `before` another issue, `after` another issue, or `none` to clear its rank. Under the project lock, after the branch gate, the settling of interrupted writes and the idempotency key, as for `issue edit`:

1. **The moved issue** must be valid and writable (a newer schema, an invalid file or a paused project are refused as for an edit). With `expected_revision`, a revision that no longer matches is `conflict.stale_revision`.
2. **The anchor** (`before` or `after`) is read from the files now, not from what the client saw: an issue in the same project, valid or not, other than the moved one. If it has moved since the client looked, the issue lands next to it where it is now.
3. **The new neighbours** are the issues on either side of the target place in the project's order without the moved issue: for `top`, nothing and the first issue; for `bottom`, the last issue and nothing.
4. **The new rank** is a short rank strictly between the neighbours' places (their ranks, else their number keys), chosen by a fixed rule from those two places alone, so the same move on the same files always writes the same rank: the midpoint of the two read as base-62 fractions ("Implementing Fractional Indexing", David Greenspan, 2020). Before the first issue it steps one digit down at the first place there is room (`9` before `A71`, `0z` before `1`), so 60 moves to the top in a row still give two-character ranks. After the last issue it takes the midpoint below the number key the next new top-level issue will get, so new issues still arrive after it.
5. **Nothing to do:** an issue already in the asked place, or `none` on an issue with no rank, writes nothing (`unchanged`).
6. **The write** is one value splice, or one inserted line when the issue had no `rank`, journaled like an edit (operation `issue.rank`): the revision, the journal entry, the idempotency key, the `issue.edited` event naming `rank`. No other byte of the file changes. A process stopped with the entry open has its key freed when the entry is settled, so the same move runs again from the order as it is then, and finds the issue already in place or finishes a rebalance.

"Bottom" is the bottom now. A new issue created later sorts at its number, which is after any rank `bottom` chose, so new issues still arrive at the end.

### Rebalance

A new rank is never more than 32 characters. A rebalance happens when:

- **the rank between the neighbours would pass 32 characters,** which takes dozens of moves into the same place (each halves the room, about one character per six moves), or
- **the neighbours tie** (equal places, from a merge or a hand edit), so nothing fits between them.

It re-spaces **the run**: the ranked issues next to the target place, the moved one left out, up to the nearest issue with no rank on each side, or the end of the order (below the next new issue's number key, as for a move to the bottom). Issues with no rank keep their number keys and bound the run, so a rebalance in a mostly unordered project touches a few files. The run's issues and the moved one in its new place get evenly spaced ranks between the run's bounds, found by halving the room again and again, in their current order (ties by number, then UID). Only issues whose rank changes are written. If any of them is a file ShipFR won't write (invalid, newer, or left by an interrupted write), the move is refused and nothing is written. Two issues with no rank and the same number key (a duplicate readable ID) leave no room between them: an issue moved there takes their number key as its rank and ties with them.

It writes those files one at a time, each a journaled edit, in an order that keeps the issues' relative order after every single write: first the issues whose rank goes down, from the top of the run, then those whose rank goes up, from the bottom. (Each issue going down lands above the next one's old rank and below the previous one's new rank, and the reverse for those going up.) The moved issue's rank is written last. So a process stopped part-way leaves a correct order with some ranks not yet re-spaced, and running the move again finishes it.

A rebalance is the only time a move writes more than the moved issue. The answer says how many files it rewrote.

### Two writers at once

- **On one machine,** moves are serialised by the project lock, and each computes its neighbours from the files under the lock. Two clients moving different issues into the same place both land, the second next to the first's result exactly as the second asked. For a given order of arrival, the outcome is always the same ranks: the rank rule is a function of the files. Two clients moving the same issue with the same `expected_revision`: the first wins and the second gets `conflict.stale_revision`. Without one, the last move wins, as for edits.
- **Across machines,** two branches that move different issues each change one file and merge without a conflict. Two moves that chose the same rank tie, and every client settles the tie the same way: readable number, then UID. The same issue moved on both branches is a one-line conflict in that file, which the person resolves; either side is a valid rank.
- **The order is a function of the files alone,** so every client, the CLI, MCP and the web, shows the same order from the same files.

### Imported ordinals (5-A, the maintainers under decision-46)

- **A. Imported issues start with no rank (chosen),** so they list by number. Backlog.md's `ordinal` stays under `extensions.backlog`, unused, as ADR 0017 left it. In SHIP's 373 imported tasks the ordinals start as 1000 times the number and drifted as Backlog.md reordered them: number order agrees with ordinal order for 85% of pairs of tasks (59,210 of 69,378, measured 2026-12-04). Starting unranked avoids writing 373 ranks that nobody chose in ShipFR.
- B. A one-time command writes ranks from the ordinals. It can be added later without a format change.

### The CLI and MCP

| Client | Surface |
| --- | --- |
| CLI | `shipfr issue rank <ref> (--top \| --bottom \| --before <ref> \| --after <ref> \| --clear) [--expected-revision <revision>] [--idempotency-key <key>] [--actor <name>] [--json]`, command `issue.rank`. `issue move` already moves an issue between states, so the order gets its own verb. Human output: the issue, its place between its neighbours, its rank before and after, and any issues a rebalance re-ranked. `issue show` prints `Rank` when the issue has one |
| MCP | `issue_rank` (`project?`, `ref`, `to`: `top`, `bottom`, `before`, `after` or `none`, `anchor` for `before` and `after`, `expected_revision?`, `idempotency_key?`), the 37th tool. `issue_list`'s and `issue_ready`'s descriptions say the order |
| `ShipfrApi` | `rankIssue(input)`, served at `/v1/rankIssue` like every other call, ready for the web's drag (SHIP-289.3) |
| Answer (`IssueRank`) | The issue's row; `change` (`replaced` or `unchanged`); `to`; `previous_rank` and `rank`; `position` (1-based, in the order now); `previous` and `next`, the issues beside it now (ID, UID, title, rank); `rebalanced`, the other issues re-ranked in the order written; `previous_revision` and `revision` |
| Rows | `issue list`, `issue show` and ready rows gain `rank`: the stored rank, or null |

Errors: `invalid_input` for a missing or unknown `to`, an anchor equal to the issue, a missing `anchor` for `before` or `after`, or one given with another place (the CLI: no place or two places is a usage error, exit 2); `not_found.issue` for an unknown anchor; and an edit's refusals for the moved issue (`conflict.stale_revision`, `validation.failed`, `schema.unsupported`, an interrupted write, a paused project, an invalid workflow).

## Alternatives considered

| Topic | Alternative | Why not |
| --- | --- | --- |
| Storage | An integer with gaps (B) | Gaps close after about ten moves into one place, then a renumbering; strings never run out of room between two ranks |
| Storage | One order file (C) | Every move writes one shared file, so parallel branches always conflict |
| Storage | Ranks in the runtime store or the index | The order is the user's data and must travel with the project in Git; both stores are per machine |
| Rank strings | Ranks with a separate integer part (the "a0" scheme some libraries use) | Shorter ranks after many moves to the very top or bottom, but a stricter form for hand edits and a reader that has to validate it. The stepping rule in a move keeps top and bottom ranks short enough, and a rebalance covers the rest |
| No rank | Sort after every ranked issue (4-B) | Placing an issue among unranked ones must first rank them all up to that place, up to every file in the project |
| No rank | Rank every issue on the first move | Rewrites every issue once, which SHIP-131 rules out |
| New issues | A rank at the bottom on creation | A write nobody asked for, and the same place the number key gives |
| Order per view | 2-B | No view has an identity yet, and one order is what every client can keep |
| Rebalance | Re-space every ranked issue | Writes far more files than the run, for the same result |
| Rebalance | One journaled batch, undone or completed on the next write | Needs a multi-file journal entry; writing in order-keeping order makes every intermediate state correct without one |
| Concurrent moves | Compute from the ranks the client saw | A neighbour that moved since would put the issue somewhere the client never asked |
| Verb | Reuse `issue move` with `--top` and friends | `issue move --to review` already means a state change; one verb with two meanings is easy to misuse |

## Consequences

- One move writes one file, and a project nobody orders lists exactly as before. Ready work's order changes only where ranks exist.
- Every reader has to compute the number key the same way. It is a short, pure function, specified above with examples, tested in core and kept with the format's documentation.
- ADR 0001 (the `rank` key and `rank.invalid`), ADR 0013 (the rank slot is a string, the cursor) and ADR 0017 (ordinals stay unused) each have a dated section for this record.
- The web's drag (SHIP-289.3) sends `before` or `after` the issue it was dropped next to, and gets the same answer and conflicts as the CLI.
- An order per view, a sort picker (SHIP-129) and writing ranks from imported ordinals can be added later without changing this format.
- Limits accepted: two concurrent moves into the same place settle by arrival order, not by a rule that ignores it; and a hand edit can make two issues tie until the next move into that place rebalances them.

## Answers

1-A, 2-A and 3-A: "Go with recommendation" (2026-12-04, decision-46). 4-A and 5-A: decided by the maintainers under decision-46, 2026-12-04.

## 2026-12-05: Edge cases (SHIP-292, SHIP-300.2)

Three rare cases from SHIP-289.1's review, settled within this record:

- **No room between very long IDs.** Next to a rank of 64 characters a move already rebalances, like any move whose rank would pass 32 characters, so it always writes a valid rank. But between issues with no rank whose number keys pass 64 characters (readable IDs of several numbers of twenty-odd digits) no rank fits, and the midpoint, a rebalance or the duplicate-number tie would write one that isn't valid. Such a move is now refused: `invalid_input` with `details.reason` `no_room`, and nothing is written. Moving one of those issues elsewhere first gives it a rank and makes room.
- **A bad rank value is replaced.** `none` (`--clear`) on an issue whose `rank` is a bad value (`rank.invalid`) writes `null` over it, where it used to answer `unchanged` and leave it; a move to the place the issue already sorts at writes a rank over it, as [the `rank` key](#the-rank-key-with-option-a) says a move does.
- **The ready cursor** accepts the number key of an issue with no rank as its place however long it is ([ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#2026-12-05-a-parent-waits-for-its-sub-issues-ship-286-ship-3002)).

## 2026-12-25: Milestones keep a manual order (SHIP-347.1)

A project's milestones have an order of their own, set as an issue's is. This replaces "No order key. Milestones list by ID" in [ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#milestones).

- **Where it lives:** the same optional `rank` key, in each milestone's own file, so a move writes one file and two branches that move different milestones merge. The descriptor could have held a list of IDs instead: every move would then write the one file every branch shares, and a new milestone would need a write to have a place.
- **The rules are this record's,** in the same code: rank strings, number keys (`m-7` is `A71`, `m-0` is `A01`), the move under the project lock, stale revisions, ties, the rebalance and `rank.invalid`. A milestone never ranked sorts at the number in its ID, so a project nobody ordered lists as before.
- **Two orders, not one:** milestones are ranked among milestones. Issues and ready work keep their order, and a milestone's place changes neither.
- **Done milestones keep their place** in `milestone list` and over MCP. Marking one done moves nothing.
- **The commands:** `shipfr milestone rank <ref>` with `--top`, `--bottom`, `--before`, `--after` or `--clear`, and MCP's `milestone_rank`. A move publishes `project.edited` with `fields: ["milestones"]`, as an edit of a milestone does.
- **An older ShipFR** reads the file as valid with one note (`metadata.unknown_key`), keeps the key when it edits the milestone, and lists by number. `schema_version` stays 1.
- **The HTTP API** gains `rankMilestone`, a new method, so its version is 1.1 ([ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md)). A browser may call it ([ADR 0020](0020-browser-writes.md#2026-12-25-the-browser-moves-milestones-in-the-order-ship-3471)).
