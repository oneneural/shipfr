# Requests

How core writes, judges and reads requests to people and their answers ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md)).
A request is one Markdown file, `.shipfr/requests/<issue ID>-q<n>.md`, and its answer or withdrawal is at most one more beside it, `<request ID>-resolution.md`.
ShipFR writes each once and never edits or removes one.
Core decides every rule; the store lists, reads and creates files, since core imports no `node:*`.

## Files

- `requests.ts`: the rules.
- `who.ts`: who is who, for requests, controls and evidence.
  `viewRequestFile` and `viewResolutionFile` judge a file against `REQUEST_RULES` and `RESOLUTION_RULES` (the resolution's seal checked with `ReviewSeals`).
  `faultOf` and `judge` decide whether a resolution counts and the request's state; `requestViewOf` gives the result's `RequestView`.
  `loadRequests` (newest first), `loadRecord`, `findRequest` (by ID or UID) and `nextRequestId` read the folder.
  `issueRequestsOf`, `currentRequests`, `askingOf` and `askingExecutions` give what agents read (below).
- `request-writes.ts`: `askRequest`, `answerRequest` and `withdrawRequest`.
- `request-reads.ts`: `showRequest` and `listRequests`.

## Asking

`askRequest` checks before it locks: the author (as for comments), the issue reference, `kind` (`question` or `decision`), the title (one line, at most `REQUEST_TITLE_MAX`, 200, characters), the options (a decision has 2 to 10, keys `[a-z0-9][a-z0-9-]*` of at most 32 characters and unique, labels and descriptions one line; a question has none), `answer_by` (`person`, the default, or `anyone`), `to` (one line), the body (at most `REQUEST_BODY_MAX`, 16 KiB) and the idempotency key, which covers every field but the author.

Then, under the project lock, inside `journaledWrite` (operation `request.ask`):

1. The project must be writable, and the issue is found as `issue show` finds it, with a valid `uid` and `id`.
2. `execution` is the issue's live execution when the asker is its worker (its actor is the claim's, or its agent profile is the claim's or the execution's), otherwise null, as it is when the claims can't be read: a question is never lost for want of its context.
3. The number is one more than the highest among the issue's request names and IDs. If the name exists, the next number is tried, three times in all, then `conflict.request_exists`.
4. The fields are laid out in ADR 0029's order, with a new `uid` and `created_at` stamped now.

The issue file is never written, so a request can't make an edit stale.

## Answering and withdrawing

`answerRequest` and `withdrawRequest` take the request's ID or UID, the `request_revision` the person was shown, and an author.
The CLI sends the revision its terminal has just shown, or `--expected-revision`; it never reads one for the caller.
Under the project lock, inside `journaledWrite` (operation `request.resolve`):

1. A request with a resolution file already is `request.resolved`, naming who resolved it, with the resolution in `details`. A resolution that doesn't count is named too, and is never removed: a person removes it by hand.
2. An invalid request can't be answered (`validation.failed`).
3. A request whose revision isn't `request_revision` is `conflict.stale_revision`: it changed since it was shown.
4. The asker's own answer is `request.own_request` (`isOwnAnswer`): one with its agent profile, or with its name from a surface that isn't a person's (rule 5). On a person's surface the name alone decides nothing, since an agent started without a name of its own asks under the OS user's. The hint names the web inbox and the terminal.
5. A `person` request answered, or anyone's request withdrawn by someone other than its asker, from a surface that isn't a person's is `request.person_required`. A person's surfaces are `web`, `terminal` and `elicitation [<client>]`. The asker (`mayWithdraw`) is the same agent profile, or without one the same MCP session, or a script under the same name: never the name alone.
6. A decision's answer names one of its options; a question's answer has text (`invalid_input` otherwise).
7. The resolution is sealed with the data folder's review key (`shipfr-request-resolution-seal-v1`) and created exclusively under its fixed name, `<request file name>-resolution.md`: named from the request's file, as reads look for it, never from its `id` key, so a copied request whose `id` names another is answered beside itself. If another writer's create won meanwhile, the answer is `request.resolved` with the winner: the first answer wins.

## When a resolution counts

A resolution resolves its request only when it is valid, its seal verifies on this machine, and its rule holds: an answer isn't the asker's own (rule 4, the same function), a `person` request's answer came from a person's surface, and the answer fits; a withdrawal is the asker's or a person's (rule 5; one by an agent without a profile in another session counts too, since an earlier release took it).
A `request_uid` that isn't the request's `uid`, or an `issue_uid` that isn't the request's `issue_uid`, is `validation.bad_value` on that key, so the resolution is invalid (ADR 0029).
A resolution that doesn't count leaves the request `pending`, and shows with `counts: false` and its `fault` (`invalid`, `no_seal`, `bad_seal`, `no_key`, `own_request`, `not_a_person` or `bad_answer`); an invalid one shows its errors, and any other fault a `request.resolution_ignored` note.

A resolution whose `request_revision` isn't the request file's revision now (the request was edited after it; line endings alone are no edit, `isRevisionOf` in `@shipfr/markdown`) still counts, with `request_changed: true` and the warning `request.changed_since_answer`, which names the option key chosen; its `option_label` is null, so an edited label is never shown as the person's choice.
The context pack says so in the request, has `request_changed` in its data and the same warning; the CLI's lists say `answered, changed since`.

## Reading

`showRequest` gives one request with its resolution; a missing one is `not_found.request`.
`listRequests` lists the project's requests newest first, filtered by `issue` and by `state` (any of `pending`, `answered`, `withdrawn`; all when omitted).
It reads the request files, then only the issue files the requests are named for, since the web app asks it of every project on every page. All the issues are read only when one of those isn't there (an issue renumbered since).
A malformed request is listed with its diagnostics; an unreadable folder is `io.failure`.

## Changes and events

An ask publishes `request.created`, and an answer or withdrawal `request.resolved`, each once after its file is written and under the project lock, with `Change.request` (`uid`, `id`, `file` and `state`) and the issue.
`revision` and `request.file` are the file written: the request's for an ask, the resolution's for a resolution, whose `request.id` and `request.uid` are its request's.
A refused answer publishes nothing. Requests are not in the activity log yet (`kindOf` gives null for them), so `activity.sqlite` keeps its schema.

The reconciler watches `requests/` as it watches `comments/` (`REQUESTS_SCOPE`, `stampRequestFiles`): a request or resolution file created, edited or removed outside ShipFR is one `request.changed` with `origin: "external"` and `state` null, a resolution named by its request's ID and its `request_uid`.
ShipFR's own `request.created` and `request.resolved` are recorded as seen and never reported again.

## What agents read

Nothing signals an agent: it reads its answer (ADR 0029).

- **The issue's requests.** `issueRequestsOf` reads only the files named for the issue's ID and keeps those whose `issue_uid` is the issue's.
  `currentRequests(views, since)` keeps every pending one and those resolved at or after `since`, all of them when `since` is null.
  `requestsSince(start, starts)` gives `since`: the start of the issue's execution before the one that started at `start`, so an answer given while the previous session ran, or after it stopped and before this one started, reaches this one; null when `start` is null or no execution came before it.
  `issue show` (`IssueShow.requests`) and the context pack pass the live execution's start and the issue's executions' starts from the runtime store; `execution show` and a resume (`ExecutionShow.requests`) pass the shown execution's start and the starts in the issue's execution files (see [context](context.md)).
  A folder that can't be read leaves `requests` out with a `requests.unreadable` warning; the rest of the answer stands.
- **Waiting** ([ADR 0029's amendment to ADR 0014](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md)).
  `askingOf(views)` maps each execution a pending request names (lowercase) to the newest such request's title, and `askingExecutions` does it for the whole project, empty when the folder can't be read.
  `livenessOf` takes the map: a running execution in it is `waiting`, and its `blocker` is the last entry's Blocker or Open input if it has one, else the request's title.
  `execution list` and `show`, the live execution on `issue show`, an entry's answer and the context pack all pass it, so they agree.
- **Waiting for the answer.** MCP `request_show` with `wait_seconds` (at most `REQUEST_WAIT_SECONDS_MAX`, 50: under several clients' 60-second tool timeout) and the CLI's `--wait` (at most `REQUEST_CLI_WAIT_SECONDS_MAX`, 3600) read the request again every `REQUEST_WAIT_POLL_MS` (1 s) through the service until it is resolved or the time runs out. MCP's wait also ends when the client cancels the call or the connection closes (the call's abort signal).
  Each read is a fresh read of the files, so an answer is never missed between reads, and the agent's process is never signalled or restarted.

## Interrupted writes

The journal settles a stopped request or resolution write as it settles a comment write: a file that was fully written (the hard link made) is kept and its temporary file removed, and a write stopped before the link leaves no file.
