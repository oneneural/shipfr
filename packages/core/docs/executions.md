# Executions

How core opens, ends and reads executions (SHIP-277.3, [ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md)). An execution is the record of one claim's work on an issue: a file in `.shipfr/executions/` for what happened, and a row in the runtime store for whether it is still live. Resuming after a restart is here (SHIP-277.6); progress, handoffs and submit are later tasks, and the append primitive they use is here.

## Files

- `executions.ts`: the rules. `viewExecution` checks a file's frontmatter against `EXECUTION_RULES` (`validateFrontmatter`, as for issues) and its body through `@shipfr/markdown`'s `readExecutionBody`, and gives an `ExecutionFile`. `stateOf` and `summarize` combine it with the runtime store's row and claim into an `ExecutionSummary`. `parseExecutionRef` reads `ATL-44-e1` in any case, a UID, or neither (then an issue reference).
- `execution-writes.ts`: `startExecution`, `claimAndRecord` (a claim call that may open or end executions), `appendEntry`.
- `execution-reads.ts`: `listExecutions`, `showExecution`, and `liveExecutionOf` for `issue show`.
- `execution-resume.ts`: `resumeExecution`, with the rule itself, `decideResume`, in `claims.ts` beside the other claim decisions.

## Opening one

`startExecution`, and `claimIssue` or `nextIssue` with `start`, run under the project lock inside `journaledWrite` (operation `execution.start`):

1. The issue is found as `issue claim` finds it; it needs a valid `id`, since the execution is named by it.
2. The number is one more than the highest among the issue's file names, the `id`s in those files and this machine's rows, so a file someone deleted never gives its number again on this machine.
3. `claimWithExecutions` grants or renews the claim and, in the same `updateClaim` transaction, inserts the row at the claim's generation. A live row under the caller's claim is returned instead (`unchanged`) and touched.
4. The file is created (hard link, never replacing one) with the frontmatter and no entries. A live execution whose file went missing gets it again.
5. `execution.started` is published after the file is in place.

## Ending one

Every claim call works out, inside its transaction, which of the issue's rows end (`withExecutions`):

- A release or revoke ends the live row at the generation it ends, as `released` or `revoked` (with `By`).
- Any other row with no end whose claim is no longer live at its generation is ended as derived: `expired` at `expires_at`, `reset` at the epoch's rotation, otherwise `released` or `revoked` from the claim row.
- The first end recorded stands (`ended_at IS NULL` in the update).

When the project can be written, each ended row's file then gets `## Ended` (`At`, `Reason`, and `By` for revoked and reset) with `ended_at` and `outcome` inserted before the closing `---`, in one journaled append, and `execution.ended` is published. A paused project (ADR 0008) still releases and revokes: the row records the end and the file waits; the next start on the issue closes every file whose row ended. A file that already records an end, is invalid or is gone is left alone: the runtime store has the end.

Release now takes the project lock, since it may write the `## Ended` entry.

## Appending

`appendEntry` is the guarded append the next tasks build on: under the lock the caller holds and with the journal (operation `execution.append`), it checks the caller holds the live claim (`readFence`), finds the live row at the claim's generation, reads the file again (valid, not ended, not newer), numbers the entry from the file (`Progress 3` after two), and appends it after the file's last byte. It takes no expected revision from the caller: two writers both land, in lock order, each numbered after the other. A file a person changed between ShipFR's read and its rename (the store's `beforeRename` check) is read again and the entry appended to their bytes, up to three times. A file that would pass 1 MiB is `execution.full`. It touches the row's `last_seen_at`.

## Resuming one

`resumeExecution` ([ADR 0014, the reconnect handle](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#the-reconnect-handle)) lets a new session take over a live execution by its handle, the execution's ID or UID. Under the project lock and inside `journaledWrite` (operation `execution.append`, no key: a repeat by the same session changes nothing):

1. The handle is found among the project's execution files (an issue's reference is `invalid_input`; none is `not_found.execution` `missing`, two files `duplicate`). A file that records its end is `execution.ended` at once.
2. `decideResume` runs inside one `updateClaim` transaction: no row on this machine is `orphaned` (`not_found.execution`); an end the row records, or one derived from its claim (expired, released, revoked, reset), is `execution.ended`, and a derived one is recorded in that transaction; another profile (or, for an execution without one, another actor) is `execution.wrong_agent`; the caller's own live claim is `unchanged` and writes nothing.
3. Otherwise the caller is granted the claim at the next generation (a new grant, so its token becomes the holder and the old token keeps its earlier generation in `claim_holders`), with the claim's lease length from now and the caller's actor, `via`, profile and session. The decision's `resume` moves the row to that generation, profile and session in the same transaction, so liveness (`derivedEnd` compares the row's generation with the claim's) carries on.
4. `## Resumed <n>` (`At`, `Session` when there is one, `Actor`, `Via`, `Generation`) is appended as any entry is, then `issue.claimed` and `execution.updated` are published, and the answer is `showExecution`'s with `change`, `issue` and `claim`.

An ended execution's file gets its `## Ended` from the same call when it doesn't record the end yet, as any write that touches the issue gives it (call 5). The old session is fenced by the generation: `renew` and fenced edits already answer a token that held an earlier generation with `conflict.claim_lost` `superseded`, and now `appendEntry` does too (`supersededLoss`); `lost` names the live execution at the claim's generation in `details.execution`. `ExecutionSummary.session` is the row's session (the one holding it now), else the file's.

## Settling interrupted writes

An execution write is journaled like an issue write, with the file relative to `.shipfr/executions/`. `settleInterrupted` reads and settles it there; its key is freed rather than given a receipt, since a resend opens or appends from the claim as it is then. A write to an execution file blocked by a person's change doesn't block the issue's own writes: the next append reads the file again and drops the blocked entry.

## Reading

`listExecutions` and `showExecution` read the files' frontmatter (and, for show, the body) and the runtime store once through `readExecutions`, read-only: every row of the project, every claim (ended ones too), the high-water time and the epoch. They never create or migrate `runtime.sqlite`; an unreadable store gives `claims.unavailable` and every execution without an end in its file reads as `orphaned`. `issue show` reuses the claim read it already makes (`readClaim` now returns the issue's rows) and reads at most one execution file.
