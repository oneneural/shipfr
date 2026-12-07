# Controls

How core writes, judges and reads controls on an attempt, a cancel or a retry, and their acknowledgements ([ADR 0030](../../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)).
A control is one Markdown file, `.shipfr/controls/<execution ID>-c<n>.md`, and its acknowledgement is at most one more beside it, `<control ID>-ack.md`.
ShipFR writes each once and never edits or removes one, and never starts, signals or stops a process: the attempt's runner reads the control and acts.
The execution file is never written, so ADR 0014's fence stays as it is.

## Files

- `controls.ts`: the rules.
  `viewControlFile` and `viewAckFile` judge a file against `CONTROL_RULES` and `ACK_RULES`.
  `controlContext` reads the project's attempts once (their files and the runtime store): each one's runner, whether it is live or ended and when, and the dispatch keys taken.
  `judge` decides whether an acknowledgement counts and the control's state; `controlViewOf` gives the result's `ControlView`.
  `loadControls` (newest first), `loadRecord`, `findControl` (by ID or UID) and `nextControlId` read the folder.
- `control-writes.ts`: `cancelExecution`, `retryExecution`, `ackControl`, and `releaseControl`, the check `issue release --control` runs.
- `control-reads.ts`: `showControl` and `listControls`.

## Asking

`cancelExecution` and `retryExecution` check the author (as for requests), the reference, the reason (at most `CONTROL_BODY_MAX`, 16 KiB) and the idempotency key, which covers every field but the author.
Then, under the project lock, after the pause check, inside `journaledWrite` (operation `control.create`):

1. The project must be writable. The attempt is an execution ID (any case) or UID, or an issue: its live attempt, else (a retry) its latest. None is `not_found.execution`.
2. A cancel of an attempt that has ended is `execution.ended`. A cancel is refused with `store.runtime_invalid` when the runtime store can't be read and the attempt's file records no end, since ShipFR can't tell whether it still runs: a cancel of an ended attempt would never be done and would block the next one. A retry of a live attempt is allowed: the runner ends it and starts the next.
3. An open control of the same kind on the attempt (`pending`, `unsupported`, or `accepted` and not done) is `conflict.control_pending`, naming it in `details.id` and `details.state`. A withdrawn, refused or done one lets the attempt be asked again.
4. The number is one more than the highest among the attempt's control names and the attempt's IDs in every control file's frontmatter, so a renamed file keeps its number. If the name exists, the next number is tried, three times in all, then `conflict.control_exists`.
5. The fields are laid out in ADR 0030's order, with a new `uid` and `created_at` stamped now, and the reason as the body.

## Acknowledging

`ackControl` takes the control's ID or UID, an outcome (`accepted`, `refused` or `withdrawn`), a reason (required for `refused`), the runner's name (one line, at most 64 characters) and an author.
Under the project lock, inside `journaledWrite` (operation `control.ack`):

1. An unknown control is `not_found.control`. A control with an acknowledgement file already is `control.acknowledged`, naming who answered and how, with the state and the acknowledgement in `details`, whether that file counts or not; ShipFR never removes it.
2. An invalid control can't be acknowledged (`validation.failed`).
3. A withdrawal by someone other than the asker (same actor, or same agent profile), from a surface that isn't a person's (`web`, `terminal`, `elicitation`), is `control.person_required`. The service refuses a token call that claims `web` or `elicitation`.
4. The acknowledgement is created exclusively under its fixed name, `<control file name>-ack.md`, named from the control's file, as reads look for it. Its `id` is the control's own `id` and `-ack`, so the answer to a renamed control counts; the name mismatch is a warning on each file. If another writer's create won meanwhile, the answer is `control.acknowledged` with the winner: the first answer wins.

## States

Derived on read, never stored, in this order:

| State | When |
| --- | --- |
| `withdrawn`, `refused` | The acknowledgement counts and says so |
| `done` | A cancel whose attempt ended at or after the control's `created_at` (an end at an unknown time counts); a retry whose ID is an attempt's `dispatch_key` (`retried_by` names it) |
| `accepted` | The acknowledgement counts and accepts |
| `pending` | Otherwise, when the attempt's runner lists the control's kind |
| `unsupported` | Otherwise: the runner doesn't list it, or the attempt has no runner |

An acknowledgement counts when it is valid, its `control_uid` is the control's, a refusal has a reason, and a withdrawal is the asker's or a person's.
One that doesn't shows with `counts: false` and the note `control.ack_ignored`, and the control reads as unanswered.
When the runtime store can't be read, no attempt counts as live or ended, so a cancel is never `done` for want of it, and a new cancel is refused (step 2 above).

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
