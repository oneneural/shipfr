# Records of work

Comments, reviews, evidence, Git links, requests, controls and executions record what happened on an issue.
Each is one Markdown file in its own folder under `.shipfr/`, named by its ID, and points to its issue by `issue_uid`.
ShipFR writes each once and never edits or removes one, but an execution, which gets entries while the attempt runs.
The issue file is never written for them, so a record can't make an edit of the issue stale.

## What they share

- **Identity:** `uid`, `id` and `project_uid`, as the [identity](identity.md) page gives them. The ID is the issue's ID and a suffix (`ATL-42-c1`), and a control's is its execution's (`ATL-42-e1-c1`).
  Two execution files with the same `uid` are `identity.duplicate_uid`, an error; with the same `id`, `identity.duplicate_id`, a warning. The other kinds here are not compared.
- **File names:** `<id>.md`. One rule for every kind: a name that is an ID of the kind, in any case, but not the file's `id`, ignoring case, is `identity.file_name_mismatch`, a warning, on `id`.
  So `atl-1-r9.md` with `id: "ATL-1-r1"` gets the warning, and `atl-1-r1.md` doesn't. A name that is no ID of the kind gets nothing.
  Only a resolution's and an acknowledgement's names are stricter: they must be exactly `<id>.md`.
- **The issue:** `issue_uid` is the UID of an issue of the project. A reader finds an issue's records by the ID in their names and keeps those whose `issue_uid` is the issue's.
- **The author:** every record names who made it.

  | Key | Allowed values |
  | --- | --- |
  | `actor` | Single line: the person or agent, as they name themselves |
  | `agent` | An agent profile name, when an agent made it: a lowercase letter, then up to 31 lowercase letters, digits and `-` |
  | `via` | Single line: the surface it came through. `web` and `terminal` are a person's; `mcp <client>` an agent's; `elicitation [<client>]` a person answering through an agent's client |
  | `session` | A UID: the client session that made it |

- **Values:** the value rules (single line, UID, timestamp) are on the [files](files.md#values) page. A missing required key is `validation.missing_key`, and every error on this page makes the file invalid.
- **Reserved keys:** an execution reserves three keys ([below](#executions)); the other kinds reserve none. Any top-level key a table doesn't list is `metadata.unknown_key`, a note.
- **The body** is the record's text, kept as written: a comment's words, a review's plan, evidence's details, a Git link's note, a request's question, a control's reason. An execution's body holds [entries](#entries).

## Comments

`.shipfr/comments/<issue ID>-c<n>.md`. A comment's body is its text.

<!-- keys: comment -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` ([versioning](versioning.md)) | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The issue's ID, `-c` and a positive number (`ATL-44-c1`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the issue | `validation.wrong_type`, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp. Comments sort by it, then by the number in the ID | `validation.wrong_type`, `validation.bad_value` |
| `reply_to` | no | string | A UID: the comment this one answers | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces ([files](files.md#unknown-keys-and-extensions)) | `validation.wrong_type`, `validation.bad_value` |

<!-- fixture: cases/valid/records/project/.shipfr/comments/ATL-1-c1.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000301"
id: "ATL-1-c1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
actor: "dana"
via: "web"
created_at: "2026-12-01T09:00:00Z"
---

The weekend of the 12th works for everyone.
````

## Reviews

`.shipfr/reviews/<issue ID>-r<n>.md`. A review approves an issue's plan or asks for changes, or records a person's override of a refused move, or a reopen.
For a review of the plan, the body is the plan's text as reviewed.

<!-- keys: review -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The issue's ID, `-r` and a positive number (`ATL-44-r1`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the issue | `validation.wrong_type`, `validation.bad_value` |
| `decision` | yes | string | `approved`, `changes_requested`, `override` or `reopened` | `validation.wrong_type`, `validation.bad_value` |
| `plan_revision` | yes | string or null | The [plan's revision](files.md#the-plans-revision), `sha256:` and 64 lowercase hexadecimal digits, or null when the issue had no plan. The key must be there; null is a value here | `validation.wrong_type`, `validation.bad_value` |
| `move` | no | mapping | Exactly `from` and `to`, each a string: the move overridden or the reopen | `validation.wrong_type`, `validation.bad_value` |
| `refused` | no | list | Mappings of `code` and `message`, each a string: what an override refused | `validation.wrong_type`, `validation.bad_value` |
| `reason` | no | string | Text that isn't only white space | `validation.wrong_type`, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `seal` | no | string | `hmac-sha256:` and 64 lowercase hexadecimal digits ([seals](#seals)) | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

What each decision needs, each a `validation.missing_key` when it is missing, null or an empty list:

| `decision` | Needs |
| --- | --- |
| `approved` | `plan_revision` not null, and `via` `web` or `terminal` (another `via` is `validation.bad_value`): only a person reviews a plan |
| `changes_requested` | As `approved`, and `reason` |
| `override` | `reason`, `move` and `refused` |
| `reopened` | `move` |

- **A review counts only when its seal verifies** ([seals](#seals)). Every valid review whose seal a reader can't verify gets `review.unverified`, a note, on `seal` when the file has one and with no key when it has none: the file stays valid, and it approves nothing. An invalid review gets no such note; it counts for nothing already.
- **A plan is approved** by the newest verified `approved` review whose `plan_revision` is the plan's revision now. A file written by hand, or a key such as `approved_by`, never approves one.

<!-- fixture: cases/valid/records/project/.shipfr/reviews/ATL-1-r1.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000311"
id: "ATL-1-r1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
decision: approved
plan_revision: "sha256:7777777777777777777777777777777777777777777777777777777777777777"
actor: "dana"
via: "web"
created_at: "2026-12-01T09:00:00Z"
---

1. Pick the dates.
2. Book the train.
````

It has no seal, so a reader gives it `review.unverified`.

## Evidence

`.shipfr/evidence/<issue ID>-ev<n>.md`. Evidence records that a check passed or failed for some of an issue's acceptance criteria ([files](files.md#acceptance-criteria-and-definition-of-done)).
The body holds its details, at most 64 KiB of UTF-8; a longer body is `validation.bad_value`, with no key.

<!-- keys: evidence -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The issue's ID, `-ev` and a positive number (`ATL-44-ev1`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the issue | `validation.wrong_type`, `validation.bad_value` |
| `criteria` | yes | list | 1 to 64 mappings of exactly `id`, `AC-<n>` (each once), and `text_sha256`, `sha256:` and 64 lowercase hexadecimal digits of the criterion's text then | `validation.wrong_type` (not a list), `validation.bad_value` |
| `plan_revision` | yes | string or null | The plan's revision, or null when the issue had no plan. The key must be there | `validation.wrong_type`, `validation.bad_value` |
| `outcome` | yes | string | `passed` or `failed` | `validation.wrong_type`, `validation.bad_value` |
| `provenance` | yes | string | `self_reported` (by the issue's own worker) or `observed` (by anyone else) | `validation.wrong_type`, `validation.bad_value` |
| `source` | yes | string | Single line: what produced it, such as a command | `validation.wrong_type`, `validation.bad_value` |
| `artifact` | no | string | A path from the project root (no leading `/`, no empty or `..` segment, no `\`) or an `http` or `https` URL, without white space around it | `validation.wrong_type`, `validation.bad_value` |
| `artifact_sha256` | no | string | `sha256:` and 64 lowercase hexadecimal digits | `validation.wrong_type`, `validation.bad_value` |
| `execution` | no | string | An execution's ID (`ATL-44-e1`): the attempt that recorded it | `validation.wrong_type`, `validation.bad_value` |
| `commit` | no | string | 7 to 64 lowercase hexadecimal digits | `validation.wrong_type`, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

Whether evidence is stale (the plan or a criterion changed since, or the issue was reopened) is derived on each read and never written.

<!-- fixture: cases/valid/records/project/.shipfr/evidence/ATL-1-ev1.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000321"
id: "ATL-1-ev1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
criteria:
  - id: AC-1
    text_sha256: "sha256:7777777777777777777777777777777777777777777777777777777777777777"
plan_revision: null
outcome: passed
provenance: self_reported
source: "pnpm test"
actor: "dana"
agent: "builder"
via: "mcp claude-code"
created_at: "2026-12-01T09:00:00Z"
---

All 12 tests pass.
````

## Git links

`.shipfr/git-links/<issue ID>-g<n>.md`. A Git link ties an issue to a branch, a commit or a pull request. Each change is a new file: the newest valid record of a target is the link now, and one with `removed: true` ends it.
The body is a note.

<!-- keys: git-link -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The issue's ID, `-g` and a positive number (`ATL-44-g1`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the issue | `validation.wrong_type`, `validation.bad_value` |
| `kind` | yes | string | `branch`, `commit` or `pull_request`. Its target key must be there: `branch`, `commit` or `url` | `validation.wrong_type`, `validation.bad_value`; a missing target is `validation.missing_key` on `kind` |
| `repository` | no | string | A repository key ([repositories](project.md#repositories)) | `validation.wrong_type`, `validation.bad_value` |
| `remote` | no | string | A normalized remote: a lowercase host and a path, without `.git` (`github.com/example/atlas`) | `validation.wrong_type`, `validation.bad_value` |
| `branch` | no | string | A branch's short name as Git's `check-ref-format` takes it, at most 255 characters, not starting with `refs/` | `validation.wrong_type`, `validation.bad_value` |
| `head` | no | string | A commit ID: 7 to 64 lowercase hexadecimal digits | `validation.wrong_type`, `validation.bad_value` |
| `base` | no | string | A branch name, as `branch` | `validation.wrong_type`, `validation.bad_value` |
| `commit` | no | string | A commit ID | `validation.wrong_type`, `validation.bad_value` |
| `subject` | no | string | Single line: the commit's subject | `validation.wrong_type`, `validation.bad_value` |
| `url` | no | string | A pull request's `https` URL: a lowercase host and a path, no user, query, fragment or trailing `/` | `validation.wrong_type`, `validation.bad_value` |
| `number` | no | integer | 1 or more: the pull request's number | `validation.wrong_type`, `validation.bad_value` |
| `state` | no | string | `open`, `merged` or `closed` | `validation.wrong_type`, `validation.bad_value` |
| `merge_commit` | no | string | A commit ID | `validation.wrong_type`, `validation.bad_value` |
| `paths` | no | list | At most 500 changed paths, each relative to the repository's root with `/` between segments, no empty, `.` or `..` segment, at most 1024 characters | `validation.wrong_type`, `validation.bad_value` |
| `paths_truncated` | no | integer | 0 or more: changed paths left out | `validation.wrong_type`, `validation.bad_value` |
| `removed` | no | boolean | `true` ends the link | `validation.wrong_type` |
| `source` | yes | string | `told` (someone said so) or `checkout` (read from a work tree) | `validation.wrong_type`, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

<!-- fixture: cases/valid/records/project/.shipfr/git-links/ATL-1-g1.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000331"
id: "ATL-1-g1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
kind: branch
branch: "atl-1-plan-a-weekend-trip"
source: told
actor: "dana"
agent: "builder"
via: "mcp claude-code"
created_at: "2026-12-01T09:00:00Z"
---
````

## Requests and resolutions

A request asks a person a question or for a decision: `.shipfr/requests/<issue ID>-q<n>.md`, its body the question's details.
Its answer or withdrawal is at most one more file beside it, its resolution, named from the request's file: `<request file name without .md>-resolution.md`.
In `requests/`, a name ending `-resolution.md` is a resolution, and every other `.md` name a request.

<!-- keys: request -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The issue's ID, `-q` and a positive number (`ATL-44-q1`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the issue | `validation.wrong_type`, `validation.bad_value` |
| `kind` | yes | string | `question` (answered in text) or `decision` (answered by an option) | `validation.wrong_type`, `validation.bad_value` |
| `title` | yes | string | One line of 1 to 200 characters | `validation.wrong_type`, `validation.bad_value` |
| `options` | no | list | A decision's 2 to 10 options, each a mapping of exactly `key` (1 to 32 characters: a lowercase letter or digit, then lowercase letters, digits and `-`; unique), `label` (one line of 1 to 100 characters) and optionally `description` (one line of 1 to 300). A decision must have them; a question must not | `validation.wrong_type` (not a list), `validation.bad_value`; missing on a decision is `validation.missing_key`, and an empty list on one `validation.bad_value` |
| `answer_by` | yes | string | `person` (only a person's answer counts) or `anyone` | `validation.wrong_type`, `validation.bad_value` |
| `to` | no | string | One line of 1 to 100 characters: who is asked | `validation.wrong_type`, `validation.bad_value` |
| `execution` | no | string | An execution's ID: the attempt that asked | `validation.wrong_type`, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

A resolution's body is a question's answer in text.

<!-- keys: request-resolution -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The request's ID and `-resolution` (`ATL-44-q1-resolution`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the request's `issue_uid` | `validation.wrong_type`, `validation.bad_value`; another than the request's is `validation.bad_value` |
| `request_uid` | yes | string | A UID: the request's `uid` | `validation.wrong_type`, `validation.bad_value`; another than the request's is `validation.bad_value` |
| `request_revision` | yes | string | `sha256:` and 64 lowercase hexadecimal digits: the request file's revision when it was answered | `validation.wrong_type`, `validation.bad_value` |
| `outcome` | yes | string | `answered` or `withdrawn` | `validation.wrong_type`, `validation.bad_value` |
| `option` | no | string | An option's key: a decision's answer. A withdrawal names none | `validation.wrong_type`, `validation.bad_value`; on a withdrawal, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `seal` | no | string | `hmac-sha256:` and 64 lowercase hexadecimal digits ([seals](#seals)) | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

When the request's file is there, a reader judges the resolution with it:

- **`request_uid` or `issue_uid` that isn't the request's** is `validation.bad_value` on that key: the resolution is invalid and resolves nothing.
- **A valid resolution that doesn't count** gets `request.resolution_ignored`, a note with no key (a sealed one included), and leaves the request pending. It doesn't count when its seal doesn't verify, when an answer is the asker's own (an `elicitation` one never is), when a `person` request's answer or someone else's withdrawal didn't come through a person's `via`, or when the answer doesn't fit (a decision's names none of its options, a question's has no text).
- **A request edited after it was resolved**, whose file revision is no longer `request_revision`, gives the resolution `request.changed_since_answer`, a warning with no key. It doesn't change whether the resolution counts. Line endings alone are no edit, since Git converts them: a file that has that revision with every line ending as LF, or with every one as CRLF, gives no warning.

With no request file beside it, a resolution is judged alone: it gets neither note, and resolves nothing.

<!-- fixture: cases/valid/records/project/.shipfr/requests/ATL-1-q1.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000341"
id: "ATL-1-q1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
kind: decision
title: "Train or car?"
options:
  - key: train
    label: "Take the train"
  - key: car
    label: "Drive"
answer_by: person
actor: "dana"
agent: "builder"
via: "mcp claude-code"
created_at: "2026-12-01T09:00:00Z"
---

The train is slower but cheaper.
````

<!-- fixture: cases/valid/records/project/.shipfr/requests/ATL-1-q1-resolution.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000342"
id: "ATL-1-q1-resolution"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
request_uid: "019b3fa1-2ce8-7000-8000-000000000341"
request_revision: "sha256:f743f3831ed518f0372d1be33433a6a368f2689a7b025ab37417e541e4fde9b9"
outcome: answered
option: train
actor: "dana"
via: "web"
created_at: "2026-12-01T09:00:00Z"
---
````

It has no seal, so it doesn't count, and a reader gives it `request.resolution_ignored`.

## Controls and acknowledgements

A control asks an attempt's runner to cancel or retry it: `.shipfr/controls/<execution ID>-c<n>.md`, its body the reason.
The runner's answer is at most one more file beside it, its acknowledgement, named from the control's file: `<control file name without .md>-ack.md`, its body the runner's reason.
In `controls/`, a name ending `-ack.md` (in any case) is an acknowledgement, and every other `.md` name a control.
A control's state (pending, accepted, done and the rest) is derived on each read, from the files, the attempt and the runtime store, and never written.

<!-- keys: control -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The execution's ID, `-c` and a positive number (`ATL-44-e1-c1`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the issue | `validation.wrong_type`, `validation.bad_value` |
| `execution_uid` | yes | string | A UID: the attempt | `validation.wrong_type`, `validation.bad_value` |
| `kind` | yes | string | `cancel` or `retry` | `validation.wrong_type`, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `seal` | no | string | `hmac-sha256:` and 64 lowercase hexadecimal digits ([seals](#seals)) | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

<!-- keys: control-ack -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The control's ID and `-ack` (`ATL-44-e1-c1-ack`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the issue | `validation.wrong_type`, `validation.bad_value` |
| `control_uid` | yes | string | A UID: the control's `uid` | `validation.wrong_type`, `validation.bad_value` |
| `outcome` | yes | string | `accepted`, `refused` or `withdrawn` | `validation.wrong_type`, `validation.bad_value` |
| `runner` | no | string | One line of 1 to 64 characters: the runner that answered | `validation.wrong_type`, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `seal` | no | string | `hmac-sha256:` and 64 lowercase hexadecimal digits ([seals](#seals)) | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

- **A control asks something only when its seal verifies** ([seals](#seals)). Every valid control whose seal a reader can't verify gets `control.unverified`, a note with no key: the file stays valid, and its `actor` and `via` are what the file says, not who asked. A sealed control's copy under another name, beside the first, gets it too.
- **An acknowledgement that doesn't answer its control** gets `control.ack_ignored`, a note with no key, when the control's file is there: one whose seal doesn't verify, one that is invalid or whose `control_uid` isn't the control's `uid`, one with another control's `id`, a `refused` one with an empty body, or a `withdrawn` one by neither the control's asker (the same `agent`, or without one the same name from the same kind of surface; of a retry, the same `agent` or name) nor a person's `via`.
  The control's state is then read as if it had no acknowledgement.

<!-- fixture: cases/valid/records/project/.shipfr/controls/ATL-1-e1-c1.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000361"
id: "ATL-1-e1-c1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
execution_uid: "019b3fa1-2ce8-7000-8000-000000000351"
kind: cancel
actor: "dana"
via: "web"
created_at: "2026-12-01T09:00:00Z"
---

The plan changed: stop this attempt.
````

It has no seal, so a reader gives it `control.unverified`, and its acknowledgement below `control.ack_ignored`.

<!-- fixture: cases/valid/records/project/.shipfr/controls/ATL-1-e1-c1-ack.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000362"
id: "ATL-1-e1-c1-ack"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
control_uid: "019b3fa1-2ce8-7000-8000-000000000361"
outcome: accepted
runner: "local"
actor: "dana"
agent: "builder"
via: "mcp claude-code"
created_at: "2026-12-01T09:00:00Z"
---
````

## Executions

`.shipfr/executions/<issue ID>-e<n>.md`. An execution is the record of one attempt at an issue, under one claim: who worked on it, when, and its entries.
Whether it still runs, and who runs it now, is a machine's, in ShipFR's runtime store, and never in the file: its `agent` and `actor` name who started it, and changing them gives the attempt to nobody.

<!-- keys: execution -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | The issue's ID, `-e` and a positive number (`ATL-44-e1`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `issue_uid` | yes | string | A UID: the issue | `validation.wrong_type`, `validation.bad_value` |
| `agent` | no | string | An agent profile name | `validation.wrong_type`, `validation.bad_value` |
| `actor` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `via` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `session` | no | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `generation` | yes | integer | 1 or more: the claim's generation the attempt ran under | `validation.wrong_type`, `validation.bad_value` |
| `started_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `ended_at` | no | string | A timestamp. It comes with `outcome`: each needs the other | `validation.wrong_type`, `validation.bad_value`; without `outcome`, `validation.missing_key` on `ended_at` |
| `outcome` | no | string | `submitted`, `released`, `revoked`, `expired` or `reset` | `validation.wrong_type`, `validation.bad_value`; without `ended_at`, `validation.missing_key` on `outcome` |
| `runner` | no | mapping | What ran the attempt: `name` (a lowercase letter, then up to 63 lowercase letters, digits and `-`), and optionally `instance` (one line of at most 100 characters) and `controls` (a list of `cancel` and `retry`) | `execution.runner_ignored`, a warning on `runner`: the attempt is read as having no runner. A control of another name is `execution.unknown_control`, a note on `runner`, and is ignored |
| `dispatch_key` | no | string | 1 to 200 characters of `A-Z`, `a-z`, `0-9`, `.`, `_`, `:`, `/` and `-`: the key that started it, so one dispatch starts one attempt | `execution.dispatch_ignored`, a warning on `dispatch_key`: read as absent |
| `retry_of` | no | string | An execution's ID: the attempt this one retries | `execution.dispatch_ignored`, a warning on `retry_of`: read as absent |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

Reserved: kept, given no meaning and no diagnostic.

<!-- reserved: execution -->
| Key | Reserved for |
| --- | --- |
| `requested_by` | Who asked for the attempt |
| `approvals` | Approvals given during it |
| `evidence` | Evidence it produced; evidence is its own file now ([evidence](#evidence)) |

### Entries

The body is a free preamble, then entries: each a level-2 ATX heading of a known form outside fenced code, running to the next level-1 or level-2 heading outside fenced code.

| Heading | Facts | Fields |
| --- | --- | --- |
| `## Progress <n>` | `At`, `Phase` | `Links`, `Blocker` |
| `## Handoff <n>` | `At`, `Branch`, `Revision` | `Done`, `Remaining`, `Files`, `Decisions`, `Checks run`, `Problems`, `Next step`, `Open input` |
| `## Workspace <n>` | `At`, `Repository`, `Branch`, `Head`, `Base`, `Worktree`, `Isolation`, `Source`, `Paths truncated` | `Paths` |
| `## Resumed <n>` | `At`, `Session`, `Actor`, `Via`, `Generation` | |
| `## Submitted` | `At`, `Branch`, `Revision`, `To` | |
| `## Ended` | `At`, `Reason`, `By`, `Control` | |

- **Inside an entry:** the facts are the `- Label: value` lines right after the heading; then the entry's text; then its fields, each a level-3 heading and the Markdown under it, lists as `- item` lines.
- **`<n>`** is a positive number, counting the entries of that kind from 1.
- **Problems are never errors,** and carry the entry's line but no key:
  - another level-2 heading is `execution.unknown_entry`, a note, and is kept;
  - a fact or field an entry doesn't have is `metadata.unknown_key`, a note;
  - an entry after `Submitted` or `Ended`, or one whose number isn't its place among its kind, is `execution.entry_order`, a warning;
  - a last entry that disagrees with `outcome` (`Submitted` for `submitted`, `Ended` with the same `Reason` for the others, and neither without an outcome) is `execution.end_mismatch`, a warning.
- **Writing:** an editor appends an entry after the last one, and when the attempt ends inserts `ended_at` and `outcome` before the closing `---`. Every other byte stays as it was.

<!-- fixture: cases/valid/records/project/.shipfr/executions/ATL-1-e1.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000351"
id: "ATL-1-e1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000011"
agent: "builder"
actor: "dana"
via: "mcp claude-code"
generation: 1
started_at: "2026-12-01T08:00:00Z"
---

## Progress 1

- At: 2026-12-01T08:30:00Z
- Phase: build

The trip's days are listed.
````

## Seals

A review, a resolution, a control and an acknowledgement carry a `seal`: an HMAC-SHA256 that ShipFR makes with a key kept in its data folder, never in the project.

- **What a seal covers:** the file's `schema_version`, `uid`, `id`, `project_uid`, `issue_uid`, the kind's own keys (a review's `decision`, `plan_revision`, `reason`, `move` and `refused`; a resolution's `request_uid`, `request_revision`, `outcome` and `option`; a control's `execution_uid` and `kind`; an acknowledgement's `control_uid`, `outcome` and `runner`), `actor`, `agent`, `via`, `session` and `created_at`, each as read, and the body's text, read with CRLF as LF and the blank lines at both ends dropped. Not `seal` or `extensions`, and not the bytes: a change of line endings, of quoting, or of blank lines around the body keeps a seal, and any change to a covered value or to the body's text breaks it.
- **Another tool may write any of them,** with or without a `seal`. The file is valid when its keys are, but ShipFR reads it as unverified (`review.unverified`, `request.resolution_ignored`, `control.unverified` or `control.ack_ignored`): it approves no plan, answers no request, and starts and stops no attempt.
- **A reader that can't verify a seal** must treat every one of them as unverified, and give those notes. A reader that has no key, as another tool never has, is such a reader.
- **Informative:** the key and the exact input of the HMAC (a header line, each covered value in canonical JSON, the body's text revision) are ShipFR's, in `@shipfr/markdown`'s `reviewSealMessage`, `resolutionSealMessage`, `controlSealMessage` and `controlAckSealMessage`. They are not part of the format, so no tool can forge an approval by following the spec.
