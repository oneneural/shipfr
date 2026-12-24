# Identity

Every record has a UID, which is its identity, and every record but the descriptor has a readable ID, which is for people.
File names are hints.

A **record** is the descriptor or a file in one of `.shipfr/`'s record folders: `issues/`, the planning folders (`milestones/` to `views/`) and `comments/` to `executions/` ([layout](layout.md#the-folders)).
Workflow and import config files are not records: they have no `uid`, no `project_uid` and no readable ID, and are found by name.
A document's identity is its path; it may also carry a record ID ([below](#readable-ids)).

## UIDs

- **The `uid` is the identity.** A record keeps its UID whatever happens to its title, its readable ID or its file name.
- **References between files use UIDs,** never readable IDs, because readable IDs can be duplicated ([links](links.md)).
- **A writer must give every new file a UID no other file has.** ShipFR generates UUIDv7. A reader accepts any UUID in the [UID form](files.md#values).
- **The descriptor's `uid`** is the project's. Only a fork gives a project a new one ([below](#forks)).

## Readable IDs

An issue's `id` is the project's key, `-`, a positive integer, then any number of `.` and a positive integer, none with leading zeros: `ATL-42`, `ATL-42.1`, `ATL-42.1.3`.

- **The key** must be the descriptor's `key`. Another key is `validation.project_mismatch`, an error, unless the descriptor's own `key` is invalid.
- **A dotted ID** is a child's: `ATL-42.1` was created under `ATL-42`. The parent is `parent_uid`, never the ID, so a child moved to another parent keeps its ID.
- **Order:** IDs sort by their numbers, left to right, a shorter one first: `ATL-42`, `ATL-42.1`, `ATL-42.2`, `ATL-42.10`, `ATL-43`.
- **Forms that are not IDs,** such as `ATL-042`, `ATL-42.` or `ATL-42.0`, are `validation.bad_value`. A reader must not read them as another ID.

Other records have IDs of their own form. Their pages give the rules; the forms are:

| Record | ID |
| --- | --- |
| Milestone, epic, cycle, release, saved view | `m-<n>`, `epic-<n>`, `cycle-<n>`, `release-<n>`, `view-<n>` |
| Document with a record ID | `<series>-<n>`, such as `doc-1` or `decision-3` |
| Comment, review, evidence, Git link, request, execution | The issue's ID, then `-c<n>`, `-r<n>`, `-ev<n>`, `-g<n>`, `-q<n>` or `-e<n>` (`ATL-42-c1`, `ATL-42.1-e2`) |
| Control | The execution's ID, then `-c<n>` (`ATL-42-e1-c1`) |

`<n>` is a positive integer without leading zeros. A milestone's may also be 0.

## Allocation

No counter is stored, so two people creating issues on two branches never edit the same line.

- **A new top-level issue** must take a number no file in `issues/` holds.
  A writer counts the first number of each ID in every file's `id`, whatever its key or case, and at the start of every file's name, with leading zeros, including files it can't otherwise read, so a broken file keeps its number.
  A name's prefix counts when its key is all uppercase, or is the project's own key in another case: in project `ATL`, `atl-7-x.md` holds 7, and `release-2026-plan.md` holds nothing.
  ShipFR takes one more than the highest it finds (`ATL-50.1` holds 50), under the project's lock.
- **A new child of `P`** takes `P.<m+1>`, where `m` is the highest last number of any ID that is `P` plus exactly one number. It counts IDs, not current children.
- **Names starting with `.`** hold no number.
- **A known limit:** deleting the highest-numbered issue frees its number for the next one.

Record IDs are allocated the same way, within their own folder.

## Duplicates

Two branches can each create `ATL-42`, and a copied file has another file's UID. Both are reported, and nothing is renumbered.

- **Two files of one folder with the same `uid`** are `identity.duplicate_uid`, an error, on each of them. Neither is written until a person gives one a new UID.
- **Two files of one folder with the same `id`** are `identity.duplicate_id`, a warning, on each. Both stay usable by UID; a lookup by that ID is ambiguous.

Both rules hold in `issues/`, `executions/` and the planning folders (`milestones/`, `epics/`, `cycles/`, `releases/`, `views/`).
A file whose `uid` or `id` breaks its own rule is not compared.

## File names

A file's name is a hint: a reader finds records by reading the folder, and identifies them by `uid`. A renamed file in the right folder is the same record.

- **An issue file** is named `<id>-<slug>.md`, such as `ATL-42-add-email-sign-in.md`.
  ShipFR makes the slug from the title when it creates the issue: lowercase ASCII letters, digits and single hyphens, at most 50 characters, cut at a word boundary. A title with nothing usable gives `ATL-42.md`.
  The file is never renamed, so links to it stay valid.
- **The ID in a name** is the longest readable ID, in the form above, that starts it and is followed by `-` or `.md`.
- **An issue file's name whose ID differs from `id`,** or that starts with no ID at all, is `identity.file_name_mismatch`, a warning. The name's ID is read only in the form above: `atl-42-x.md` starts with no ID. The other kinds' pages give their own name rules.
- **Two branches that create `ATL-42`** give two files with different slugs, so Git merges both, and a reader reports the duplicate.

## The project a record belongs to

Every record but the descriptor has a `project_uid`. (Documents, workflow files and import config files have none.)

- **It must be the descriptor's `uid`, or a UID in the descriptor's `forked_from`.** Any other is `validation.project_mismatch`, an error: usually a file copied from another project.

## Forks

A fork is a copy of a project that becomes a project of its own.

- **The fork's descriptor gets a new `uid`,** and lists the UIDs it was forked from in `forked_from`, newest first, each with when (`at`).
- **Records carried into the fork keep their `project_uid`.** They belong to the fork, because that UID is in `forked_from`, and they are never rewritten.
- **New records get the fork's `uid`.**
- **A link entry naming a UID in `forked_from`** names that other project, not the fork ([links](links.md#entries-for-another-project)).
- **`forked_from` must not list the project's own `uid`:** that is `validation.bad_value`.

A fork of Atlas, with a record carried from Atlas and one made in the fork:

<!-- fixture: cases/identity/fork/project/.shipfr/project.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000201"
key: "ATL"
name: "Atlas for the travel team"
created_at: "2026-12-09T10:00:00Z"
forked_from:
  - uid: "019b3fa1-2ce8-7000-8000-000000000001"
    at: "2026-12-09T10:00:00Z"
---
````

<!-- fixture: cases/identity/fork/project/.shipfr/issues/ATL-1-plan-a-weekend-trip.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000011"
id: "ATL-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Plan a weekend trip"
status: done
created_at: "2026-11-29T10:01:00Z"
---
````

<!-- fixture: cases/identity/fork/project/.shipfr/issues/ATL-2-share-the-plan-with-the-team.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000212"
id: "ATL-2"
project_uid: "019b3fa1-2ce8-7000-8000-000000000201"
title: "Share the plan with the team"
status: todo
created_at: "2026-12-09T10:05:00Z"
blocked_by:
  - "019b3fa1-2ce8-7000-8000-000000000011"
---
````
