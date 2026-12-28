# Controls

How core writes, judges and reads controls on an attempt, a cancel or a retry, and their acknowledgements ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)).
A control is one Markdown file, `.shipfr/controls/<execution ID>-c<n>.md`, and its acknowledgement is at most one more beside it, `<control ID>-ack.md`.
ShipFR writes each once and never edits or removes one, and never starts, signals or stops a process: the attempt's runner reads the control and acts.
The execution file is never written, so ADR 0014's fence stays as it is.
Each file is sealed with this machine's review key, as a review is, and counts only while the seal verifies ([unverified controls](#unverified-controls)).
What was given here is also in the runtime store, and counts when its file is gone or altered ([given here](#given-here)).

## Files

- `controls.ts`: the rules.
  `viewControlFile` and `viewAckFile` judge a file against `CONTROL_RULES` and `ACK_RULES`.
  `controlContext` reads the project's attempts once (their files and the runtime store): each one's runner, whether it is live or ended and when, and the dispatch keys taken.
  `judge` decides whether an acknowledgement counts and the control's state; `controlViewOf` gives the result's `ControlView`.
  `nextControlId` numbers a new one.
- `control-records.ts`: the files and this machine's record of the controls given here, joined.
  `loadControls` (newest first), `loadAttemptControls` (one attempt's) and `findControl` (by ID or UID) read both; `controlWrittenBy` and `startWrittenBy` say what a landed file records.
- `control-writes.ts`: `cancelExecution`, `retryExecution`, `ackControl`, and `releaseControl`, the check `issue release --control` runs.
- `control-reads.ts`: `showControl`, `listControls` (with a runner's check-in and its groups) and `attemptControls`, an attempt's controls for `execution show` and `execution resume`.
- `control-notices.ts`: `controlNotices`, the `execution.control_pending` and `execution.control_unverified` warnings for a holder's call on an issue.

## Asking

`cancelExecution` and `retryExecution` check the author (as for requests), the reference, the reason (at most `CONTROL_BODY_MAX`, 16 KiB) and the idempotency key, which covers every field but the author.
Then, under the project lock, after the pause check, inside `journaledWrite` (operation `control.create`):

1. The project must be writable. The attempt is an execution ID (any case) or UID, or an issue: its live attempt, else (a retry) its latest. None is `not_found.execution`.
2. A cancel of an attempt that has ended is `execution.ended`. A cancel is refused with `store.runtime_invalid` when the runtime store can't be read and the attempt's file records no end, since ShipFR can't tell whether it still runs: a cancel of an ended attempt would never be done and would block the next one. A retry of a live attempt is allowed: the runner ends it and starts the next.
3. An open control of the same kind on the attempt (`pending`, `unsupported`, `blocked`, or `accepted` and not done) is `conflict.control_pending`, naming it in `details.id` and `details.state`. A withdrawn, refused, done or unverified one lets the attempt be asked again.
4. The number is one more than the highest among the attempt's control names and the attempt's IDs in every control file's frontmatter and in this machine's record, so a renamed or missing file keeps its number. An ID that is a dispatch key used here is passed over. If the name exists, the next number is tried, three times in all, then `conflict.control_exists`.
5. The fields are laid out in ADR 0030's order, with a new `uid` and `created_at` stamped now, and the reason as the body; `seal` comes last. When it can't be sealed, nothing is written.

The answer's state is judged as a read would judge it then: `pending` or `unsupported`, or `blocked` when a retry's issue is closed, blocked or held by someone else (below).

## Acknowledging

`ackControl` takes the control's ID or UID, an outcome (`accepted`, `refused` or `withdrawn`), a reason (required for `refused`), the runner's name (one line, at most 64 characters) and an author.
Under the project lock, inside `journaledWrite` (operation `control.ack`):

1. An unknown control is `not_found.control`. A control with an acknowledgement file already is `control.acknowledged`, naming who answered and how, with the state and the acknowledgement in `details`, whether that file counts or not; ShipFR never removes it.
2. An invalid control can't be acknowledged (`validation.failed`).
3. A withdrawal by someone other than the asker (`mayWithdrawControl`: the same agent profile, or without one the same MCP session, or a script under the same name), from a surface that isn't a person's (`web`, `terminal`, `elicitation`), is `control.person_required`. The service refuses a token call that claims `web` or `elicitation`.
4. The acknowledgement is created exclusively under its fixed name, `<control file name>-ack.md`, named from the control's file, as reads look for it. Its `id` is the control's own `id` and `-ack`, so the answer to a renamed control counts; the name mismatch is a warning on each file. If another writer's create won meanwhile, the answer is `control.acknowledged` with the winner: the first answer wins.

An acknowledgement of an unverified control is written too: a person's withdrawal dismisses it, and an agent that was stopping for it can finish.

## States

Derived on read, never stored, in this order:

| State | When |
| --- | --- |
| `withdrawn`, `refused` | The acknowledgement counts and says so |
| `unverified` | The control doesn't verify here, whatever its attempt or its acceptance says |
| `done` | A cancel whose attempt ended at or after the control's `created_at` (an end at an unknown time counts), by the runtime store when it knows the attempt, else by its file; a retry that the record says was started, or whose ID is the `dispatch_key` of an attempt of its issue that the runtime store knows and that started no earlier than the retry was given (`retried_by` names it) |
| `accepted` | The acknowledgement counts and accepts |
| `pending` | Otherwise, when the attempt's runner lists the control's kind |
| `unsupported` | Otherwise: the runner doesn't list it, the attempt has no runner, or it ran on another machine (`runner.here` is false) |
| `blocked` | A `pending` or `accepted` one for which a reason below holds, in `blocked_reason` |

`blocked_reason` is the first of these that holds; it is judged only where the project's issues are read (show, list, ack and the answer to a new control), and null in every other state:

| Reason | When |
| --- | --- |
| `issue_closed` | A retry whose issue's status is a done or canceled state |
| `issue_blocked` | A retry whose issue has `blocked` set |
| `claim_held` | A retry whose issue has a live claim other than the retried attempt's own, with no attempt running under it |
| `live_attempt` | The same, with an attempt running under that claim |
| `stalled` | Accepted longer ago than the lease length |
| `runner_unseen` | Pending, made longer ago than the lease length, and the runner not seen since it was made |

The lease length is the attempt's claim lease while that claim is live, else the default, 60 minutes.
The runner is seen by a check-in (below) that would list the attempt: the same runner name, and the check-in or the attempt names no instance, or both name the same one (`seesAttempt`). The check-in being answered counts too, recorded or not, so a runner is never shown a control as `runner_unseen`.
It is also seen when the attempt's own `last_update` in the runtime store is at or after the control (a claim, renew, progress or handoff by its holder).

A `blocked` control is `pending` or `accepted` underneath (`underlyingState`): a `state` filter matches either, so `--pending` still lists the unanswered ones that are blocked.

An acknowledgement counts when it is valid, its seal verifies here, its `id` and `control_uid` are the control's, a refusal has a reason, and a withdrawal is the asker's or a person's (one by an agent without a profile in another session counts too, since an earlier release took it). A recorded one is judged by the same rule. A stored withdrawal of a retry counts by the same name or profile too, as it was given, so an update never starts what was taken back.
One that doesn't shows with `counts: false` and the note `control.ack_ignored`, and the control reads as unanswered.
When the runtime store can't be read, no attempt counts as live or ended, so a cancel is never `done` for want of it, and a new cancel is refused (step 2 above).

## Unverified controls

A control or an acknowledgement can come with a pull, from another machine or by hand, and its `actor` and `via` say only what its writer put there.
`verifyControlFile` and `verifyAckFile` check the seal (`controlSealMessage` and `controlAckSealMessage` of `@shipfr/markdown`), and `unverified` on each view says why it failed:

| `unverified` | When |
| --- | --- |
| `no_seal` | The file has no `seal`: another tool wrote it, or a ShipFR before 0.13.0-beta.10 |
| `bad_seal` | Another key made the seal, or the file changed since |
| `no_key` | This machine has no key yet, or can't read it |
| `copied` | A sealed control again: another file holds it, the one under its own name first |

- **Nobody is named.** `actor`, `agent`, `via`, `session` and `reason` (`body` on an acknowledgement) are null, and `from_file` has what the file says.
- **Nobody acts on it.** It is in none of a runner's groups to act on, and blocks no new control.
- **What a person does:** ask again here if it is theirs, or dismiss it by withdrawing it. That is a person's alone (`web` or `terminal`): an agent under the name the file gives isn't its asker (`mayWithdrawControl`).
- **One that is over warns nobody.** `over` on the view (`movesNobody`) is true once it would move nobody even if its writer were known: a cancel whose attempt ended, one of an attempt that didn't run here, a retry whose issue closed or after which an attempt started, or a retry refused or withdrawn in a file while its attempt no longer runs. So the controls from before the seals stay quiet, and one that still waits doesn't.
- **An unverified acknowledgement** answers nothing: the control stays as it was.

A backup restored elsewhere, and a control asked before 0.13.0-beta.10, are unverified too.

## Given here

The runtime store has a row for each control and each acknowledgement sealed on this machine, and for the attempt a retry's key started ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-control-given-here-outlives-its-file-ship-749), [the tables](../../store/docs/data-folder.md#controls-given-here)). `placed` joins them with the files:

- **A control is held by its sealed file,** its own name first, else any other name. Without one it is the row's: `missing` on the view is `missing`, `altered` or `no_key`, `reason` is null, and an altered file's text is in `from_file`.
- **A file that can't be verified** and has the control's name, or its UID when no sealed file is left, is that altered file, not listed beside it. Any other one that gives a known control's ID is shown and answered by its file's name (`namedByFile`).
- **An answer with a row** is the control's (`control_uid` and `control_id` both match), whatever its file says; `ack.missing` says what became of the file. Without a row, the acknowledgement beside the control's file counts, else the one under the control's own ID.
- **A retry with `startedAs`** is `done`. A start with its key answers with that attempt, whatever became of the attempt's file ([executions](executions.md#dispatch-keys-and-retries)).
- **The attempt's file missing,** as on another branch: its runner and whether it ended come from its record ([Started here](executions.md#started-here)); from its row alone for one without a start (`fileless`).
- **The warning `control.missing`** is on an open one, with the command that withdraws it. It isn't given off the home branch (`atHome`).
- **A control without a file that is over** is left out of the lists (`isListed`); `showControl` finds it.

A control from before the record counts by its files alone.

## A runner's check-in

`listControls` with `runner` (and `instance`, which needs it) keeps to that runner's attempts (`runner.name`, and `runner.instance` when given, or attempts that name none).
It reads the previous check-in, works the answer out, and only then, for a list without `issue` or `execution` whose reads all succeeded, records the check-in: `checkInRunner` in the runtime store (schema 7, `runner_checkins`) keeps the time per project, runner and instance.
A list kept to an issue or an attempt, or one that fails, records nothing, since its groups are partial.
The answer's `runner` gives `checked_in_at`, `previous_check_in`, `since`, `recorded` and five groups, worked out from every state before the `state` filter:

- `to_answer`: pending controls, blocked ones too;
- `to_start`: accepted retries, blocked ones too, each with `dispatch_key`, its own ID. Listed on every check-in until an attempt takes the key, so a restart repeats nothing and loses nothing;
- `to_stop`: attempts that ended `revoked`, `expired` or `reset` since `since`, and live attempts on a closed issue (`issue_closed`) with their own state (`running` or `waiting`). `since` is the one the runner passed (the `checked_in_at` of the last answer it acted on, so an answer lost on a reconnect is given again), else the previous recorded check-in; ends from five seconds before it count, to the second (`STOP_MARGIN_MS`), so a revoke stamped before a check-in but committed after its reads isn't lost, and a stop may come twice. Without either, every such attempt, and any whose end time is unknown. A superseded claim isn't listed: the attempt goes on under the session that resumed it. An ended attempt without a file is listed only when it ended since the last check-in, and on a first one only within a day, so a prune brings no old stops;
- `blocked`: blocked controls;
- `unverified`: unverified controls that aren't `over`, for the harness to tell its person.

The first four keep to attempts the runtime store knows and controls that verify.

The check-in is a write, which is why MCP's `control_list` isn't a read-only tool.
`readRunnerCheckins` on the reader reads the rows without creating or migrating the store, so `control show` stays a read.

## The control warnings

`controlNotices` gives one `execution.control_pending` warning per control with no acknowledgement that counts (`faultOf`) on the caller's live attempt at the issue: `details` has the control's `id`, `kind`, the attempt, the `reason`, and who asked.
An unverified one gives `execution.control_unverified` instead: a fixed sentence that names the file, tells the agent to go on and to tell its person, and never who the file says asked. What the file says is only in `details.from_file`.
Core adds them to `issue claim` and `issue renew` (the caller holds the claim after), `execution progress`, `execution handoff`, `execution resume` and `issue context` with a holder.
A control whose file is gone or altered is told from the record: who asked, and that its file is missing or altered (`details.missing`), never anything the file says.
It reads the claim by the caller's token and the issue's recorded controls, lists `controls/` once, and reads only the files named for the live attempt, and the others only when a recorded control isn't among them; a caller with no live attempt there costs one runtime read.

## Releasing with a control

`issue release --control <id>` (`control` on `releaseClaim`) runs `releaseControl` under the lock before the claim ends: the control must exist, be valid, and ask of the caller's live attempt at the issue, else `not_found.control`, `validation.failed` or `invalid_input` (`field: "control"`), and nothing is released.
A control whose counting acknowledgement refused or withdrew it is closed: naming it is `invalid_input` (`details.outcome`).
On a paused project (ADR 0008) a release still works, but it can't write the attempt's file, so one that names a control is refused with the pause's error and `details.field: "control"`; nothing is released, and a release without `--control` ends the claim.
The ended attempt's `## Ended` entry then gets `- Control: <control ID>` after `Reason`.
`control` on any other claim call is `invalid_input`.

## Reading

`showControl` gives one control with its acknowledgement and state; a missing one is `not_found.control`.
`listControls` lists the project's controls newest first, filtered by `issue`, by `execution` and by `state` (any of `CONTROL_STATES`; all when omitted).
List, show, numbering and the open-control check read the same files: every Markdown file in the folder but an acknowledgement (`-ack.md`, any case), so a renamed control is found by its frontmatter `id` everywhere.
A malformed control is listed with its diagnostics; an unreadable folder is `io.failure`.

## Changes and events

A control publishes `control.created`, and an acknowledgement `control.acknowledged`, each once after its file is written and under the project lock, with `Change.control` (`uid`, `id`, `file` and `state`) and the issue.
`revision` and `control.file` are the file written: the control's, or the acknowledgement's, whose `control.id` and `control.uid` are its control's.
A refused write publishes nothing. Controls are not in the activity log yet (`kindOf` gives null for them), so `activity.sqlite` keeps its schema.

The reconciler watches `controls/` as it watches `requests/` (`CONTROLS_SCOPE`, `stampControlFiles`): a control or acknowledgement file created, edited or removed outside ShipFR is one `control.changed` with `origin: "external"` and `state` null, an acknowledgement named by its control's ID and its `control_uid`.
ShipFR's own `control.created` and `control.acknowledged` are recorded as seen and never reported again.

## Interrupted writes

The journal settles a stopped control or acknowledgement write as it settles a request write: a file that was fully written (the hard link made) is kept and its temporary file removed, and a write stopped before the link leaves no file.
A keyed write's planned answer is its receipt, so a resend with the same idempotency key gets the first answer and writes nothing.
