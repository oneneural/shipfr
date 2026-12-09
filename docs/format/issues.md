# Issues

One file per issue, directly in `.shipfr/issues/`, named `<id>-<slug>.md` ([file names](identity.md#file-names)).
The frontmatter holds the issue's facts; the body is its description, with the [sections](files.md#sections) that have a meaning.

## Keys

The value rules (single line, UID, timestamp, date) are on the [files](files.md#values) page.
A missing required key is `validation.missing_key`; every error on this page makes the issue invalid, and every warning leaves it valid.

<!-- keys: issue -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` ([versioning](versioning.md)) | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID: the issue's identity | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | A readable ID whose key is the descriptor's `key` (`ATL-42`, `ATL-42.1`; [identity](identity.md#readable-ids)) | `validation.wrong_type`, `validation.bad_value`; another key is `validation.project_mismatch` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `title` | yes | string | Single line. The title: a heading in the body never is | `validation.wrong_type`, `validation.bad_value` |
| `status` | yes | string | A state's slug of the project's workflow ([below](#status)) | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | yes | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `type` | no | string | 1 to 32 characters: a lowercase letter, then lowercase letters, digits and `-` (`feature`, `bug`). ShipFR gives none a meaning | `validation.wrong_type`, `validation.bad_value` |
| `parent_uid` | no | string | A UID: the parent issue, in this project ([links](links.md#parent_uid)) | `validation.wrong_type`, `validation.bad_value` |
| `milestone_uid` | no | string | A UID: a milestone of this project ([links](links.md#planning-links)) | `validation.wrong_type`, `validation.bad_value` |
| `epic_uid` | no | string | A UID: an epic of this project | `validation.wrong_type`, `validation.bad_value` |
| `cycle_uid` | no | string | A UID: a cycle of this project | `validation.wrong_type`, `validation.bad_value` |
| `release_uid` | no | string | A UID: the release the issue is planned for | `validation.wrong_type`, `validation.bad_value` |
| `blocked` | no | boolean | Omitted or null means `false` | `validation.wrong_type` |
| `blocked_type` | no | string | `prerequisite`, `decision`, `environment`, `external` or `conflict` | `validation.wrong_type`, `validation.bad_value` |
| `blocked_reason` | no | string | Any: why the issue is blocked | `validation.wrong_type` |
| `blocked_owner` | no | string | Single line: who acts next | `validation.wrong_type`, `validation.bad_value` |
| `blocked_next_action` | no | string | Single line: what unblocks the issue | `validation.wrong_type`, `validation.bad_value` |
| `priority` | no | string | `urgent`, `high`, `medium` or `low`. Omitted or null is no priority | `validation.wrong_type`, `validation.bad_value` |
| `assignee` | no | string | Single line: the person or agent accountable | `validation.wrong_type`, `validation.bad_value` |
| `delegate` | no | string | An agent profile name: a lowercase letter, then up to 31 lowercase letters, digits and `-` | `validation.wrong_type`, `validation.bad_value` |
| `labels` | no | list | Single-line strings | `validation.wrong_type` (not a list, or an item not a string), `validation.bad_value` |
| `estimate` | no | mapping | Exactly two keys: `value`, a finite number above 0, and `unit`, `points`, `hours` or `days` | `validation.wrong_type` (not a mapping), `validation.bad_value` |
| `due` | no | string | A date | `validation.wrong_type`, `validation.bad_value` |
| `blocked_by` | no | list | Link entries: the issues this one waits on ([links](links.md#blocked_by)) | `validation.wrong_type`, `validation.bad_value`; an entry naming the issue itself is `validation.bad_value` |
| `related` | no | list | Link entries: related issues ([links](links.md#related-and-duplicate_of)) | `validation.wrong_type`, `validation.bad_value`; an entry naming the issue itself is `validation.bad_value` |
| `duplicate_of` | no | string or mapping | One link entry: the issue this one duplicates | `validation.wrong_type`, `validation.bad_value` |
| `documents` | no | list | Strings: paths of the project's documents from the project root ([links](links.md#documents-and-body-links)) | `validation.wrong_type` |
| `rank` | no | string | 1 to 64 of the digits `0-9`, `A-Z` and `a-z`, not ending in `0`: the issue's place in the project's manual order, compared byte by byte ([ADR 0018](../adr/0018-manual-order.md)) | `rank.invalid`, a warning: the issue stays valid and sorts at its readable number |
| `extensions` | no | mapping | Namespaces ([files](files.md#unknown-keys-and-extensions)) | `validation.wrong_type`, `validation.bad_value` |

Reserved: kept, given no meaning and no diagnostic.

<!-- reserved: issue -->
| Key | Reserved for |
| --- | --- |
| `updated_at` | Never stored: it would change on every edit and every merge. A reader derives it |
| `aliases` | Redirects from former readable IDs |

Any other top-level key is `metadata.unknown_key`, a note.

## Status

- **`status` is the slug of a state of the project's workflow** ([workflows](workflows.md)). Without a `workflow` key that is the `simple` preset: `todo`, `in_progress`, `review`, `done` or `canceled`.
  Any other slug is `validation.bad_value`.
- **While the project's workflow is invalid,** only the slug's form is checked: a lowercase letter, then up to 31 lowercase letters, digits and `_`.
- **A move from one state to another** follows the workflow's `next` and gates when ShipFR makes it. A file edited by hand is judged only by its state: any state of the workflow is valid.

## Blocked

`blocked` is a fact of its own: an issue keeps its status while it is blocked.
`blocked_type`, `blocked_reason`, `blocked_owner` and `blocked_next_action` say why, by whom and what next, and mean nothing while `blocked` is not `true`.
Waiting on another issue is `blocked_by`; it is derived, never copied into `blocked`.

## The body

- **The title is `title`.** A heading in the body is never read as the title or kept in step with it. ShipFR writes new issues without an H1.
- **Sections with a meaning:** Acceptance criteria, Definition of Done, Plan, Notes and Summary, as the [Markdown profile](files.md#the-markdown-profile) gives them.
- **Everything else is the person's,** and an editor keeps it byte for byte.

## What never lives in an issue

Claims, leases and who is working on the issue now; the record of an attempt, which is an execution file; comments, reviews, evidence, Git links and requests, each a file of its own; the reverse of any link; and `updated_at`.

## Examples

The smallest valid issue:

<!-- fixture: cases/valid/minimal/project/.shipfr/issues/ATL-1-plan-a-weekend-trip.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000011"
id: "ATL-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Plan a weekend trip"
status: todo
created_at: "2026-11-29T10:01:00Z"
---
````

An issue with every key, in a project whose workflow is [`delivery.md`](workflows.md#examples).
It links a prerequisite in its own project and one in another, a milestone, an epic, a cycle, a release and a document.
It has a key ShipFR doesn't know, which gets a note, and its body has every section with a meaning:

<!-- fixture: cases/valid/full/project/.shipfr/issues/ATL-42-add-email-sign-in.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000042"
id: "ATL-42"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Add email sign-in"
status: in_progress
created_at: "2026-11-29T10:05:00Z"
type: feature
milestone_uid: "019b3fa1-2ce8-7000-8000-0000000000a1"
epic_uid: "019b3fa1-2ce8-7000-8000-0000000000b1"
cycle_uid: "019b3fa1-2ce8-7000-8000-0000000000c1"
release_uid: "019b3fa1-2ce8-7000-8000-0000000000d1"
blocked: true
blocked_type: decision
blocked_reason: "Waiting for the session design review"
blocked_owner: "dana"
blocked_next_action: "Approve the session lifetime"
priority: high
assignee: "dana"
delegate: "claude-1"
labels:
  - backend
  - security
estimate:
  value: 3
  unit: points
due: "2026-12-15"
blocked_by:
  - "019b3fa1-2ce8-7000-8000-000000000031"
  - project_uid: "019b3fa1-2ce8-7000-8000-000000000101"
    issue_uid: "019b3fa1-2ce8-7000-8000-000000000107"
related:
  - "019b3fa1-2ce8-7000-8000-000000000043"
documents:
  - docs/sign-in.md
rank: "U"
# Not a ShipFR key: kept exactly as written, and noted.
reviewer: "dana"
extensions:
  acme:
    cost_center: "eng-7"
---

## Goal

People sign in to Atlas with an email address and a one-time code, as [the sign-in note](docs/sign-in.md) says. A wiki link reaches it too: [[sign-in]].

## Acceptance criteria

- [x] AC-1 A code sent to the address signs the person in.
- [ ] AC-2 A used or expired code is refused.
- [ ] AC-3 ~~Codes are sent by text message too.~~

## Definition of Done

- [x] DOD-1 Tests cover the change
- [ ] DOD-2 The docs the change affects are updated

## Plan

1. Store a hash of each code with its expiry.
2. Send the code through the email provider.

## Notes

2026-11-30 dana: The provider is chosen.

Only the sections above have a meaning. This list is an ordinary task list:

- [ ] Ask about link previews
````

The acceptance criteria are 1 checked of 2 (AC-3 is removed), and the Definition of Done 1 of 2.
