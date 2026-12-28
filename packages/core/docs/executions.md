# Executions

How core opens, ends, appends to, resumes, submits and reads executions ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md)).
An execution is the record of one claim's work on an issue: a file in `.shipfr/executions/` for what happened, and a row in the runtime store for whether it is still live.

## Files

- `executions.ts`: the rules.
  `viewExecution` checks a file's frontmatter against `EXECUTION_RULES` (`validateFrontmatter`, as for issues) and its body through `@shipfr/markdown`'s `readExecutionBody`, and gives an `ExecutionFile`.
  It keeps that view beside the parse the store keeps, so a file whose bytes are the same is checked once ([ADR 0006](../../../docs/adr/0006-watching-project-files.md#2026-12-26-an-execution-files-parse-and-view-are-kept-too-ship-4102)).
  `stateOf` and `summarize` combine it with the runtime store's row and claim into an `ExecutionSummary`; `livenessOf` also takes the executions pending requests name ([requests](requests.md#what-agents-read)), which are `waiting`, the request's title their `blocker` unless the last entry has one.
  `loadAttempts` joins the files with the record of the attempts started here, and `findAttempts` finds the ones a reference names ([Started here](#started-here)).
  `parseExecutionRef` reads `ATL-44-e1` in any case, a UID, or neither (then an issue reference).
- `execution-writes.ts`: `startExecution`, `claimAndRecord` (a claim call that may open or end executions), `appendEntry`, and `recordSubmit` (a submit's execution steps).
- `execution-posts.ts`: `postProgress` and `postHandoff`: the text an agent sends, checked, then `appendEntry`; `checkSubmitText`, a submit's summary and facts.
- `submit.ts`: `submitIssue`, the submit for review; `requireLiveClaim` and `endSubmitted`, its claim rules, are in `claims.ts`.
- `execution-reads.ts`: `listExecutions`, `showExecution`, `endedExecutions` for [Home](ready.md#what-home-shows-of-a-project), and `liveExecutionOf` for `issue show`.
- `execution-resume.ts`: `resumeExecution`, with the rule itself, `decideResume`, in `claims.ts` beside the other claim decisions.

## Opening one

`startExecution`, and `claimIssue` or `nextIssue` with `start`, run under the project lock inside `journaledWrite` (operation `execution.start`):

1. The issue is found as `issue claim` finds it; it needs a valid `id`, since the execution is named by it.
2. The number is one more than the highest among the issue's file names, the `id`s in those files and every row of the project under that issue number, so an ID given here is never given again, on another issue with the same number either.
3. `claimWithExecutions` grants or renews the claim and, in the same `updateClaim` transaction, inserts the row at the claim's generation. A live row under the caller's claim is returned instead (`unchanged`) and touched.
4. The file is created (hard link, never replacing one) with the frontmatter and no entries, or with `## Workspace 1` when the start read or was told a place. A live execution whose file went missing gets it again, with what it was started with and without its place.
5. `execution.started` is published after the file is in place.

## Ending one

Every claim call works out, inside its transaction, which of the issue's rows end (`withExecutions`):

- A release or revoke ends the live row at the generation it ends, as `released` or `revoked` (with `By`).
- Any other row with no end whose claim is no longer live at its generation is ended as derived: `expired` at `expires_at`, `reset` at the epoch's rotation, otherwise `released` or `revoked` from the claim row.
- The first end recorded stands (`ended_at IS NULL` in the update).

When the project can be written, each ended row's file then gets `## Ended` (`At`, `Reason`, and `By` for revoked and reset) with `ended_at` and `outcome` inserted before the closing `---`, in one journaled append, and `execution.ended` is published.
A paused project (ADR 0008) still releases and revokes: the row records the end and the file waits; the next start on the issue closes every file whose row ended.
A file that already records an end, is invalid or is gone is left alone: the runtime store has the end.

Release now takes the project lock, since it may write the `## Ended` entry.

## Runner and workspace

`execution-places.ts` holds what runs an attempt and where it works ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)):

- `parseRunner` checks a start's `runner` (name in the profile-name form, at most 64 characters, instance one line of at most 100 characters, controls from `cancel` and `retry`, no other key) and `runnerMapping` gives the frontmatter mapping, written after `started_at`. A runner without a start is `invalid_input` (`shipfr.ts`'s `prepareStart`). Reading a file, `executions.ts`'s `readRunner` never makes it invalid: a runner that breaks the rule is ignored with the warning `execution.runner_ignored`, and an unknown control with the note `execution.unknown_control`, the known ones kept.
- `readPlace` runs before the project lock: it checks a told `workspace` (`parseWorkspace`) or reads the folder's checkout through the Git reader (`scope.cwd`, or the absolute `folder`). A start and a submit read it always; a post only with `checkout`. Outside a work tree there is nothing to write, and an asked checkout warns `execution.no_checkout`.
- `workspaceEntry`, under the lock, builds the `## Workspace <n>` entry: the repository by the binding's common Git directory, else by `origin`; the isolation (`shared` for the binding's own checkout, `worktree` for another work tree, `clone` for a remote match, as told otherwise); the worktree's name (`main`, else the last part of the Git directory, left out when it breaks the told rule); at most 500 paths, with `Paths truncated`. A told repository must be one of the project's. No folder is ever written.
- A post's entry goes in the same append as the posted one (`appendExecutionEntry`'s `before`), and a submit's just before `Submitted`. A submit that names no folder (`PlaceRead`'s `named`) writes none when the latest place was told, or another repository or worktree (`submitPlace`). A checkout whose diff failed without timing out (`diffFailed`) gives an entry without `Base` and paths. `summarize` gives `runner` and the latest `workspace` to every summary, `issue show`'s live execution and the context pack's last handoff.
- A place read from Git gives `machinePlaceOf` (the work tree's root and common Git directory), which goes in the runtime row with the open (`NewExecution.place`), on a post's append and at submit (`RuntimeStore.placeExecution`); a told place clears it. `summarize` gives it as `worktree_path`. A submit with no folder named compares the folder read with that path, else the two repositories, and two without a repository never match. A diff that failed warns `execution.diff_unavailable`.

## Overlap

`execution-overlap.ts` derives overlap between live attempts on each read ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)); nothing is stored.

- An attempt's known paths are its latest Workspace entry's paths, its latest Handoff's `Files` and its issue's Git link paths for its branch (`branch` and `pull_request` links in its repository). Its repository is the Workspace entry's, else its runtime common directory.
- `projectSummaries` reads only the files of runtime rows with no end, and none when fewer than two have none, so a post or a read never walks every past attempt. A handoff's `Files` item loses a leading `./`, a trailing `/` and a trailing note in parentheses.
- `withOverlaps` fills `overlaps` on the live summaries of a list (`listExecutions`, `showExecution`); `liveWithOverlaps` on `issue show`'s live execution; the context pack's last handoff reads them for a live attempt through `overlapsNow`, from the project's runtime rows (its own claim read holds only the issue's).
- `startExecution`, `claimAndRecord` (with start) and `appendEntry` wrap their write: `overlapsNow` reads the project again after it, so the answer names attempts and its own `worktree_path` as they are, and `overlapWarnings` turns each overlap into `execution.overlap` or `execution.shared_worktree`.
- Same worktree path wins over shared paths for a pair; at most `EXECUTION_OVERLAP_PATHS_MAX` paths are named, with the `count`.

## Dispatch keys and retries

`dispatch.ts` and `execution-writes.ts` make a start idempotent for whoever dispatches the work ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)):

- `parseDispatch` checks a start's `dispatch_key` (`DISPATCH_KEY`, 1 to 200 characters of `A-Z a-z 0-9 . _ : / -`) and `retry_of` (an execution ID); either without a start is `invalid_input` (`shipfr.ts`'s `prepareStart`).
- `dispatchedFirst`, under the project lock and before any claim, looks for the key among the attempts started here, and refuses the start (`store.runtime_invalid`) when their record can't be read. Then `findDispatched` looks for attempts from elsewhere: it reads every execution file's text (`readExecutionTexts`) and parses only those that could name the key. A match is returned as it is (`dispatched: true`, `change: "unchanged"`), with the caller's live claim on its issue or null, and nothing is written; `startExecution`, `claimIssue` and `nextIssue` each check it first.
- `openExecution` refuses a keyed start over the caller's live attempt that has another key or none (`liveUnkeyed`, `reason: "live_execution"`), unless that attempt is a start killed before its file landed: `writeExecutions` then makes the file with the key. `checkRetryOf` checks `retry_of` against the issue's executions under the lock.
- Reading a file, `readDispatch` takes a key or `retry_of` that breaks the form as absent with the warning `execution.dispatch_ignored`. `attemptChain` gives `execution show` its `attempts`: the executions linked to the shown one through `retry_of`, oldest first.

## Progress and handoffs

`postProgress` and `postHandoff` check the input before anything is read (ADR 0014's text that agents send):

- **Facts** (`phase`, `branch`, `revision`) and **list items** (`links`, `files`, `checks_run`) are single lines without control characters, trimmed, at most 200 and 500 characters; a list holds at most 100 items. Blank ones are left out.
- **Text fields** (the summary, `blocker`, `done`, `remaining`, `decisions`, `problems`, `next_step`, `open_input`) are Markdown read by `@shipfr/markdown`'s `readEntryText`:
  an ATX heading of level 1 to 3, a setext heading or a fence never closed, outside fenced code, is `invalid_input` with `details.field` and `details.line`.
  Blank lines at their start and end are trimmed.
- **`body`** (the CLI's `--body-file`) is the entry in its own shape: the text, then a level-3 heading per field, by name in any case; a heading of level 1 or 2, an unknown or repeated field, or a list field line that isn't `- item`, is refused with its line in the body.
  It can't be given with the summary or a field it carries.
- **Required:** a progress report's summary; a handoff's `done`, `remaining` and `next_step`. The entry's facts, text and fields together are at most 64 KiB of UTF-8.
- Fields are written in ADR 0014's order (Links, Blocker; Done, Remaining, Files, Decisions, Checks run, Problems, Next step, Open input), lists as `- item` lines.

## Appending

`appendEntry` runs under the lock the caller holds and with the journal (operation `execution.append`, which also names the idempotency key):

1. The ref is an execution's ID or UID (then its file's issue) or an issue. A named execution that ended is `execution.ended` before anything else: by its row, or by its file when this machine has no row.
2. The caller's claim is renewed for its own length from now (ADR 0014, call 6) through `claimWithExecutions` with operation `renew`.
   That is the claim check, in the runtime store's transaction: someone else's live claim is `conflict.claim_held` (its message says nothing was written to the execution), the caller's ended one `conflict.claim_lost` with `details.reason`, and nothing is written.
   Ends found on the way are recorded, as by any claim call.
3. With the claim held and no live execution under it, one is opened in the same transaction and its file created (call 9), unless the ref named an execution: then one that isn't the live one is `execution.ended` with how it ended, or `not_found.execution` when this machine has no record of it.
4. The file is read again (`takesEntries`: no error but on `outcome` or `ended_at`; not newer), the entry numbered from it (`Progress 3` after two) and appended after its last byte.
   It takes no expected revision from the caller: two writers both land, in lock order, each numbered after the other.
   A file a person changed between ShipFR's read and its rename (the store's `beforeRename` check) is read again and the entry appended to their bytes, up to three times.
   A file that would pass `limits.document_bytes` is `execution.full`, its details naming the limit and `max`.
5. The row's `last_seen_at` is touched and `execution.updated` published, with the poster's `actor`, `agent` and `session`.
6. The answer is built from the file as read in step 4 and the revision written, never by reading the file again.
   Steps 3 and 4 reuse the files `openExecution` read under the lock, so a file near 1 MiB is read and parsed once by core (twice when the ref is an execution ID, which is looked up first), then read once more by the store as it appends (ADR 0014's measured section).

**With an idempotency key** the key is taken before anything is read, and the input it stands for leaves out the holder, so a resend from a reconnected session with a new token still matches.
The append's journal entry carries the answer planned before the write (`ExecutionPost`, with the revision it writes), so a process killed after the rename leaves a key that settling completes with that answer: the resend replays it and appends nothing.
A file creation for call 9 frees its key when settled, as for `execution start`; the resend then finds the live execution and appends once.

## Submitting for review

`submitIssue` ([ADR 0014, submit for review](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#submit-for-review)) is an agent's last step on an issue.
Its input is checked first: the summary (`summary` or `body`, not both; required; Markdown with no heading of level 1 to 3, no setext heading and no open fence, as a progress report's text), `branch` and `revision` as single-line facts, the 64 KiB entry bound, `to`, `keep_claim`,
`check` (not with a key), `expected_revision` and the key.
Then, under the project lock and in one `journaledWrite` (operation `issue.submit`, which also names the key; the holder is left out of the input it stands for):

1. The project, its issues and its workflow are read again; an invalid workflow refuses it, as any issue write.
2. **The fence first, in every workflow** (`requireLiveClaim`, from `readFence`): someone else's live claim is `conflict.claim_held`, the caller's lapsed, released or superseded claim, or none, `conflict.claim_lost` with `details.reason`. The `claim` gate of a move is then met by definition.
3. An interrupted write that left the issue blocked, a newer or invalid file, and a stale `expected_revision` are refused as for `issue edit`.
4. **The target:** `to` (a state of the `review` category, else `invalid_input`); else the issue's own state when it is in one already, so a resend moves nothing; else the first `review` state in workflow order that the current state may move to.
   None is the reason `review_state` (`review`: the workflow's review states; `next`: where the issue may move).
   Otherwise `moveReasons` gives every reason, as for a move.
   A refusal is `workflow.transition_refused` with `details.submit: true`, and nothing is written.
   `check` answers here without writing.
5. **The writes, in order** (call 10): the issue's `status` (an `issue.submit` journal entry), with `issue.edited`; then `recordSubmit`, whose writes are journaled as `execution.append`:
   the claim is renewed and an execution opened when none is live under it (call 9), the `## Submitted` entry (`At`, `Branch`, `Revision`, `To`, then the summary) appended with `ended_at` and `outcome: submitted` in the same append, and `execution.ended` published;
   then `endSubmitted`, one `updateClaim` transaction that ends the row as `submitted` and releases the claim unless `keep_claim`, publishing `issue.claim_released`.
   The entry's journal row stays open until that transaction is done (`WriteSession.hold`), and ends with the submit's receipt.
   An end the file had from elsewhere is replaced by this one, with the warning `execution.state_mismatch`.

**Sending it again** ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570)) completes a submit that stopped at any step, once.
Settling moves the claim epoch on but takes the submitter's claim along (`heldBy`), and records the end of an entry that is in place (`recordSubmittedEnd`).
`alreadySubmitted` then answers with that execution when its file ends with this very submit (`sentAgain`): the issue didn't move, the text, state, branch, revision and place are the same, and the issue, its evidence and its Git links weren't written after the file (`modifiedAt`). It opens nothing and adds no entry.
Other words are a submit of their own and open the next execution.
A settled `issue.submit` entry frees its key, so that resend may reuse it.
Without `revision` the result warns `execution.no_revision`.

## Resuming one

`resumeExecution` ([ADR 0014, the reconnect handle](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#the-reconnect-handle)) lets a new session take over a live execution by its handle, the execution's ID or UID.
Under the project lock and inside `journaledWrite` (operation `execution.append`, no key: a repeat by the same session changes nothing):

1. The handle is found among the project's execution files (an issue's reference is `invalid_input`; none is `not_found.execution` `missing`, two files `duplicate`). A file that records its end, of an execution without a row here, is `execution.ended` at once.
2. `decideResume` runs inside one `updateClaim` transaction: no row on this machine is `orphaned` (`not_found.execution`); an end the row records, or one derived from its claim (expired, released, revoked, reset), is `execution.ended`, and a derived one is recorded in that transaction;
   another profile (or, for an execution without one, another actor) is `execution.wrong_agent`, judged by the row's profile and the live claim's actor, never the file's; the caller's own live claim is `unchanged` and writes nothing.
3. Otherwise the caller is granted the claim at the next generation (a new grant, so its token becomes the holder and the old token keeps its earlier generation in `claim_holders`), with the claim's lease length from now and the caller's actor, `via`, profile and session.
   The decision's `resume` moves the row to that generation, profile and session in the same transaction, so liveness (`derivedEnd` compares the row's generation with the claim's) carries on.
4. `## Resumed <n>` (`At`, `Session` when there is one, `Actor`, `Via`, `Generation`) is appended as any entry is, then `issue.claimed` and `execution.updated` are published, and the answer is `showExecution`'s with `change`, `issue` and `claim`.

An ended execution's file gets its `## Ended` from the same call when it doesn't record the end yet, as any write that touches the issue gives it (call 5).
The old session is fenced by the generation: `renew` and fenced edits already answer a token that held an earlier generation with `conflict.claim_lost` `superseded`, and so does `appendEntry`, through the renewal it makes first;
`lost` names the live execution at the claim's generation in `details.execution`.
`ExecutionSummary.session` is the row's session (the one holding it now), else the file's.
Its `agent` is the row's too, null included, and its `actor` a live attempt's claim's; the file's stand only without a row, and its `actor` for an ended attempt ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-this-computers-record-says-who-runs-a-live-attempt-ship-713)).
`summarize` adds the warning `execution.holder_mismatch` to a live attempt whose file says otherwise (`holderMismatch`), and `liveExecutionOf` hands it to `issue show`.
`stateOf` goes by the row, then the claim, and by the file only without a row. A file whose end differs is the warning `execution.state_mismatch`: on a live attempt everywhere, handed on the same way, and on an ended one in `showExecution` alone (`endedMismatch`). `recordedEntries` leaves out the ends only the file has, and `shownEntries` marks them `unrecorded` ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570)).

## Started here

What an attempt was started with here (`ExecutionStartRecord`: actor, surface, runner, dispatch key, `retry_of`) comes with its row ([ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-started-here-outlives-its-file-ship-751), [the table](../../store/docs/data-folder.md#starts-made-here)). `loadAttempts` joins the two:

- **An attempt is held by the file with its UID,** under any name. Its issue, runner, key and `retry_of` are the record's (`byRecord`); a file that differs is `execution.holder_mismatch`.
- **Without such a file** it comes from the record (`lostAttempt`), with `missing` on its summary: `missing`, or `altered` when the file of its name can't be read. A readable file with another UID is another attempt, listed for itself.
- **`execution.missing`** is on it while it runs, with what ends it. Not off the home branch (`Liveness.atHome`), and not once it ended; a list then leaves it out (`isListedAttempt`).
- **A write** goes to the file with the attempt's UID. A missing file is made again from the record. `appendTo` refuses another attempt's file under the name (`anothersFile`), while a release, a revoke and a submit go on and warn (`endNotWritten`).

## Settling interrupted writes

An execution write is journaled like an issue write, with the file relative to `.shipfr/executions/`.
A journal attempt may name its own operation, so a submit's execution writes are `execution.append` entries inside the `issue.submit` write.
`settleInterrupted` reads and settles it there; its key is freed rather than given a receipt, since a resend opens or appends from the claim as it is then, except a keyed append that planned its answer (above), whose key gets that answer.
A `## Submitted` that landed also ends its execution's row, and the claim it was made under goes on ([above](#submitting-for-review)).
A write to an execution file blocked by a person's change doesn't block the issue's own writes: the next append reads the file again and drops the blocked entry.

## Reading

`listExecutions` and `showExecution` read the files' frontmatter (and, for show, the body) and the runtime store once through `readExecutions`, read-only: every row of the project, every claim (ended ones too), the high-water time and the epoch.
They never create or migrate `runtime.sqlite`; an unreadable store gives `claims.unavailable` and every execution without an end in its file reads as `orphaned`.
`issue show` reuses the claim read it already makes (`readClaim` now returns the issue's rows) and reads at most one execution file.
`loadExecutions` compares the files it reads, as `checkIssueSet` does for issues: each that shares a `uid` with another gets `identity.duplicate_uid` (an error), and each that shares an `id` gets `identity.duplicate_id` (a warning), naming the others.
The error makes the file invalid where it was read with its copy: progress, handoff and submit, which write to the file `loadExecutions` gave them, are refused with `validation.failed` until the copy gets its own `uid`.
Ends from release, revoke and reset are still written, since `appendTo` reads the file again on its own.
A list reads every file (or the issue's, filtered by issue), and `showExecution` by ID reads the files named for its issue, so a copy beside the original shows on both.
