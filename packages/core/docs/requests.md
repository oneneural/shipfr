# Requests

How core writes, judges and reads requests to people and their answers ([ADR 0029](../../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md)).
A request is one Markdown file, `.shipfr/requests/<issue ID>-q<n>.md`, and its answer or withdrawal is at most one more beside it, `<request ID>-resolution.md`.
ShipFR writes each once and never edits or removes one.
Core decides every rule; the store lists, reads and creates files, since core imports no `node:*`.

## Files

- `requests.ts`: the rules.
  `viewRequestFile` and `viewResolutionFile` judge a file against `REQUEST_RULES` and `RESOLUTION_RULES` (the resolution's seal checked with `ReviewSeals`).
  `faultOf` and `judge` decide whether a resolution counts and the request's state; `requestViewOf` gives the result's `RequestView`.
  `loadRequests` (newest first), `loadRecord`, `findRequest` (by ID or UID) and `nextRequestId` read the folder.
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
Under the project lock, inside `journaledWrite` (operation `request.resolve`):

1. A request with a resolution file already is `request.resolved`, naming who resolved it, with the resolution in `details`. A resolution that doesn't count is named too, and is never removed: a person removes it by hand.
2. An invalid request can't be answered (`validation.failed`).
3. A request whose revision isn't `request_revision` is `conflict.stale_revision`: it changed since it was shown.
4. An answer by the asker (same actor, or same agent profile) is `request.own_request`.
5. A `person` request answered, or anyone's request withdrawn by someone other than its asker, from a surface that isn't a person's is `request.person_required`. A person's surfaces are `web`, `terminal` and `elicitation [<client>]`.
6. A decision's answer names one of its options; a question's answer has text (`invalid_input` otherwise).
7. The resolution is sealed with the data folder's review key (`shipfr-request-resolution-seal-v1`) and created exclusively under its fixed name, `<request file name>-resolution.md`: named from the request's file, as reads look for it, never from its `id` key, so a copied request whose `id` names another is answered beside itself. If another writer's create won meanwhile, the answer is `request.resolved` with the winner: the first answer wins.

## When a resolution counts

A resolution resolves its request only when it is valid, its `request_uid` is the request's, its seal verifies on this machine, and its rule holds: an answer isn't the asker's, a `person` request's answer came from a person's surface, and the answer fits; a withdrawal is the asker's or a person's.
Otherwise the request stays `pending`, and the resolution shows with `counts: false`, its `fault` (`invalid`, `no_seal`, `bad_seal`, `no_key`, `own_request`, `not_a_person` or `bad_answer`) and a `request.resolution_ignored` note.

A resolution whose `request_revision` isn't the request file's revision now (the request was edited after it) still counts, with `request_changed: true` and the warning `request.changed_since_answer`, which names the option key chosen; its `option_label` is null, so an edited label is never shown as the person's choice.

## Reading

`showRequest` gives one request with its resolution; a missing one is `not_found.request`.
`listRequests` lists the project's requests newest first, filtered by `issue` and by `state` (any of `pending`, `answered`, `withdrawn`; all when omitted).
A malformed request is listed with its diagnostics; an unreadable folder is `io.failure`.

## Interrupted writes

The journal settles a stopped request or resolution write as it settles a comment write: a file that was fully written (the hard link made) is kept and its temporary file removed, and a write stopped before the link leaves no file.
