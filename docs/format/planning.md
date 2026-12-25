# Planning records

Milestones, epics, cycles and releases group a project's issues, and a saved view keeps a query of them.
Each is one file in its own folder under `.shipfr/`, with YAML frontmatter and a free Markdown body that ShipFR shows and never parses (a release's body is its notes).
An issue points to a milestone, an epic, a cycle or a release by its UID ([planning links](links.md#planning-links)); a planning record never lists its issues.

## What they share

- **Identity:** `uid`, `id` and `project_uid`, as the [identity](identity.md) page gives them. Two files of one folder with the same `uid` are `identity.duplicate_uid`, an error; with the same `id`, `identity.duplicate_id`, a warning.
- **File names:** `<id>-<slug>.md`, or `<id>.md`. A name that doesn't start with the file's `id` followed by `-` or `.md` is `identity.file_name_mismatch`, a warning. ShipFR makes the slug from the title, or a release's from its version, when it creates the file, and never renames it.
- **Values:** the value rules (single line, UID, timestamp, date) are on the [files](files.md#values) page. A missing required key is `validation.missing_key`, and every error on this page makes the file invalid.
- **Derived, never stored:** progress (how many of the record's issues are done), a cycle's phase (upcoming, current or past, from today's local date) and anything else read from the issues.
- **Reserved keys:** none of these kinds reserves a key. Any top-level key a table doesn't list is `metadata.unknown_key`, a note.

## Milestones

`.shipfr/milestones/m-<n>-<slug>.md`. A milestone groups issues toward one outcome; done is a person's call, never derived from its issues.

<!-- keys: milestone -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` ([versioning](versioning.md)) | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | `m-<n>`: `m-` and a number from 0 without leading zeros, in lowercase (`m-1`) | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `title` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `status` | yes | string | `open` or `done` | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | no | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `due` | no | string | A date | `validation.wrong_type`, `validation.bad_value` |
| `rank` | no | string | 1 to 64 of the digits `0-9`, `A-Z` and `a-z`, not ending in `0`: the milestone's place in the project's order of milestones, compared byte by byte ([order](#the-order-of-milestones)) | `rank.invalid`, a warning: the milestone stays valid and sorts at the number in its ID |
| `extensions` | no | mapping | Namespaces ([files](files.md#unknown-keys-and-extensions)) | `validation.wrong_type`, `validation.bad_value` |

<!-- fixture: cases/valid/planning/project/.shipfr/milestones/m-1-email-sign-in.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000161"
id: "m-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Email sign-in"
status: open
created_at: "2026-11-29T10:00:00Z"
due: "2026-12-18"
rank: "U"
---
````

### The order of milestones

A project has one order of its milestones, and `rank` holds a milestone's place in it, by the same rules as an issue's `rank` in the order of issues ([ADR 0018](../adr/0018-manual-order.md#2026-12-25-milestones-keep-a-manual-order-ship-3471)). The two orders never mix.

- **Its place** is its `rank` when it has a valid one, else the number key of its ID: a length digit (`A` for a number of one base-62 digit, `B` for two), the number in base 62, then `1`. `m-1` is `A11`; the number 0 gives `A01`, 11 gives `AB1` and 62 gives `B101`.
- **The order** is by place, compared byte by byte, a milestone with neither last. Equal places sort by the number in the ID, then file name.
- So milestones no one has ranked list by number, and a done milestone keeps its place.

## Epics

`.shipfr/epics/epic-<n>-<slug>.md`. An epic groups the issues of one larger piece of work. It is a record, not an issue: it has no workflow state and is never claimed.

<!-- keys: epic -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | `epic-<n>`: `epic-` and a positive number without leading zeros, in lowercase | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `title` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `status` | yes | string | `open`, `done` or `canceled` | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | no | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `due` | no | string | A date | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

<!-- fixture: cases/valid/planning/project/.shipfr/epics/epic-1-accounts.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000177"
id: "epic-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Accounts"
status: done
created_at: "2026-11-29T10:00:00Z"
due: "2026-12-31"
---
````

## Cycles

`.shipfr/cycles/cycle-<n>.md` or `cycle-<n>-<slug>.md`. A cycle is a span of days; it has dates in place of a status, and its phase is derived.

<!-- keys: cycle -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | `cycle-<n>`: `cycle-` and a positive number without leading zeros, in lowercase | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `starts` | yes | string | A date: the cycle's first day | `validation.wrong_type`, `validation.bad_value` |
| `ends` | yes | string | A date: its last day, the same as `starts` or later | `validation.wrong_type`, `validation.bad_value`; before `starts` is `validation.bad_value` on `ends` |
| `title` | no | string | Single line. Without one, a reader may show "Cycle 12" | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | no | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

- **No two cycles share a day.** Two cycles whose dates overlap are each `cycle.overlap`, a warning on `starts`. A cycle is compared when its `starts` and `ends` follow their rules and `ends` is not before `starts`, even if another of its keys is an error. The warning makes no file invalid; a writer must not make an overlap.
- **Both days are in the cycle,** so a one-day cycle has `starts` equal to `ends`.

<!-- fixture: cases/valid/planning/project/.shipfr/cycles/cycle-1-first-week.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000193"
id: "cycle-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "First week"
created_at: "2026-11-29T10:00:00Z"
starts: "2026-12-07"
ends: "2026-12-07"
---
````

## Releases

`.shipfr/releases/release-<n>-<version slug>.md`, such as `release-1-0-12-0.md` for version `0.12.0`. A release plans issues for a version and, once shipped, records what shipped, when and from which commit.

<!-- keys: release -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | `release-<n>`: `release-` and a positive number without leading zeros, in lowercase | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `version` | yes | string | Single line, compared as written | `validation.wrong_type`, `validation.bad_value` |
| `status` | yes | string | `planned`, `released` or `rolled_back` | `validation.wrong_type`, `validation.bad_value` |
| `title` | no | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | no | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `due` | no | string | A date | `validation.wrong_type`, `validation.bad_value` |
| `released_at` | no | string | A timestamp: when it shipped | `validation.wrong_type`, `validation.bad_value` |
| `source` | no | mapping | Exactly `repository`, a repository key in the form [repositories](project.md#repositories) gives (it is not compared with the descriptor's list), and `commit`, a full lowercase commit hash of 40 or 64 hexadecimal digits | `validation.wrong_type` (not a mapping), `validation.bad_value` |
| `tag` | no | string | A Git tag name without white space, recorded and never created | `validation.wrong_type`, `validation.bad_value` |
| `url` | no | string | A URL with its scheme, without white space | `validation.wrong_type`, `validation.bad_value` |
| `shipped` | no | list | UIDs: the issues it shipped | `validation.wrong_type`, `validation.bad_value` |
| `rolled_back_at` | no | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `rollback_reason` | no | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

- **Versions are unique.** Two releases with the same `version` are each `release.duplicate_version`, a warning on `version`; both stay valid.
- **A release's issues** are those whose `release_uid` names it. `shipped` records what a ship found then; a reader must not take it as the list of planned issues.

<!-- fixture: cases/valid/planning/project/.shipfr/releases/release-1-1-0-0.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000209"
id: "release-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
version: "1.0.0"
title: "Sign-in"
status: released
created_at: "2026-11-29T10:00:00Z"
released_at: "2026-12-08T09:00:00Z"
source:
  repository: atlas
  commit: 4b825dc642cb6eb9a060e54bf8d69288fbee4904
tag: "v1.0.0"
url: "https://example.com/atlas/releases/1.0.0"
shipped:
  - "019b3fa1-2ce8-7000-8000-000000000011"
---
````

## Saved views

`.shipfr/views/view-<n>-<slug>.md`, the slug made from `name`. A view holds an issue query, never issues.

<!-- keys: view -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID | `validation.wrong_type`, `validation.bad_value` |
| `id` | yes | string | `view-<n>`: `view-` and a positive number without leading zeros, in lowercase | `validation.wrong_type`, `validation.bad_value` |
| `project_uid` | yes | string | A UID: the descriptor's `uid`, or one in its `forked_from` | `validation.wrong_type`, `validation.bad_value`; another project's is `validation.project_mismatch` |
| `name` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `query` | no | mapping | The query's fields ([below](#the-query)). `{}` is no filter | `validation.wrong_type` |
| `sort` | no | string | `manual`, `priority`, `created`, `updated`, `title` or `id` | `validation.wrong_type`, `validation.bad_value` |
| `direction` | no | string | `asc` or `desc` | `validation.wrong_type`, `validation.bad_value` |
| `layout` | no | string | `list` or `board` | `validation.wrong_type`, `validation.bad_value` |
| `created_at` | no | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces | `validation.wrong_type`, `validation.bad_value` |

### The query

- **Fields:** `status`, `label`, `assignee`, `delegate`, `type`, `priority`, `parent`, `milestone`, `epic`, `cycle` and `release` each take a value or a list of values, each a string or a number as written (`none` among them); `blocked` and `claimed` take `true` or `false`. A field of another type is `validation.wrong_type` on `query`. A field that is null is no filter, and gets no diagnostic.
- **A value the project lacks** (a status, a milestone) is no problem in the file: the view keeps no issue for it.
- **A key the query doesn't define** is `view.unknown_query_key`, a warning on `query`, once per key. The view stays valid and runs without it, and an editor keeps it with its value.

<!-- fixture: cases/valid/planning/project/.shipfr/views/view-1-open-work.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000225"
id: "view-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
name: "Open work"
created_at: "2026-11-29T10:00:00Z"
query:
  status: [todo, in_progress]
  priority: high
  blocked: false
sort: priority
direction: desc
layout: board
---
````
