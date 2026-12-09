# ADR 0001: File format v1 for projects and issues

- **Status:** Accepted, 2026-11-29. Amended 2026-12-09 by ADR 0034 ([`forked_from`](#2026-12-09-forked_from-adr-0034)) and ADR 0037 ([the published specification](#2026-12-09-the-published-specification-adr-0037)).
- **Date:** 2026-11-29
- **Task:** SHIP-9.1, in the Read slice (SHIP-9)
- **Deciders:** the maintainers

## Summary

ShipFR v1 stores a project as plain Markdown files under `<project>/.shipfr/`: one descriptor, `project.md`, and one file per issue in `issues/`. Each file is YAML frontmatter followed by a free Markdown body. People can read and edit every file in any editor, and ShipFR changes only the value it was asked to change.

- **Identity** is a UUID (`uid`), generated as UUIDv7. The readable ID (`ATL-42`) is the project key plus the next number, found by scanning the issue files under the project lock.
- **Issue files** are named `<id>-<slug>.md`, with the slug taken from the title at creation and never renamed.
- **Status** is one of `todo`, `in_progress`, `review`, `done`. Being blocked is a separate `blocked` flag. Dependencies are stored once, as `blocked_by` on the dependent issue.
- **The frontmatter `title`** is the title. A body heading is never read as the title or kept in sync.
- **Safety:** every file carries `schema_version: 1`. ShipFR preserves keys it doesn't know, never writes a file from a newer schema, and never writes a file that fails validation. Third-party data goes under `extensions`.
- **Machine paths** stay in the local registry. Project files hold nothing specific to one machine.
- **Later slices** decide docs mounts, workflows, milestones, the store across worktrees and the rest; v1 reserves their keys.

### Choices confirmed

The maintainers made these calls inside the format (2026-11-29). Each is explained below, and all six were confirmed when this ADR was approved ("1-A", 2026-11-29).

1. Stored status values are snake_case slugs (`in_progress`), shown as "In Progress". See [Status](#status-and-blocked).
2. Issue files are named `<id>-<slug>.md`, the slug fixed at creation. See [File names](#file-names).
3. `blocked_by` lists issue UIDs in the same project; a cross-project form is reserved ([ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md), proposed, defines it). See [Dependencies](#dependencies).
4. This ADR stays open as a pull request until the maintainers approve it; its status then becomes accepted in the same pull request.
5. `estimate` and `due` are in v1, because the Read slice edits them (SHIP-25). `updated_at` is reserved, not stored. See [Issue keys](#issue-keys).
6. Readable IDs are not zero-padded: `ATL-42`, not `ATL-042`. ShipFR sorts them by number.

## Context

The Read slice (SHIP-9) builds `shipfr project add`, `issue list`, `issue show` and status edits on real files. Before that code reads or writes a person's project, the format has to be fixed, so nobody migrates a real project because of an early guess (SHIP-9 acceptance criterion 4).

The inputs are the product brief (sections 8.4 to 8.6 and 10.1 to 10.6), the architecture in doc-3, whose calls already settle the workflow, identity, title and dependency rules, and the features the slice delivers (SHIP-15 to SHIP-19, SHIP-22, SHIP-24 to SHIP-27, SHIP-62 to SHIP-65). The format must stay inside what `@shipfr/markdown` can edit without touching other bytes: its [editing profile](../../packages/markdown/docs/editing-profile.md) (SHIP-1).

v1 covers what M1 needs: the layout, the project descriptor and issue files. Keys that later milestones will use are reserved here, not specified.

## Decision

### Layout

| Path | Holds |
| --- | --- |
| `<project>/.shipfr/project.md` | The project descriptor (required) |
| `<project>/.shipfr/issues/*.md` | One file per issue, no subfolders |

Every other name under `.shipfr/` is reserved for later slices: `milestones/`, `workflows/`, `epics/`, `cycles/`, `releases/`, `executions/`, `comments/`, `activity/` and anything else. v1 never creates them and ignores what it finds there. In `issues/`, v1 reads only `*.md` files directly inside the folder; subfolders are reserved (for example, for an archive). Everything under `.shipfr/` is meant to be committed with the project.

### File structure

Every file is UTF-8 text: a frontmatter block, then a Markdown body.

- **Frontmatter** starts on the first line (after an optional byte order mark) with `---` and ends at the next line that is exactly `---`. It is YAML 1.2, core schema: plain data only (strings, numbers, booleans, null, lists, mappings). No custom tags are constructed, duplicate keys are an error, and alias expansion is limited. The exact reading rules are the editing profile's.
- **The body** is free Markdown. v1 gives it no meaning: headings, task lists and sections are for people. Templates and section semantics (acceptance criteria, Definition of Done) arrive with the M2 workflows.
- **Line endings and encoding:** an edit keeps the file's existing newlines (LF, CRLF or mixed) and byte order mark. A new file is written as UTF-8 without a byte order mark, with LF newlines and a final newline. Lone CR newlines are not supported (editing profile).
- **New keys** are written plain when the value reads back as the same string, otherwise double-quoted, as in the editing profile. ShipFR quotes timestamps and dates it writes.

### Values: types, omitted and null

- **Required keys** must be present and not null.
- **Optional keys:** omitted and `null` mean the same thing, "no value". An empty list means the same as an omitted list.
- **Clearing a value** writes `null` in place of the old value (the same one-value splice as a status edit), so ShipFR never deletes a line a person wrote.
- **Strings** may use any YAML style that reads as a string (plain, single- or double-quoted). A value of the wrong type, such as `title: 2026`, which reads as a number, makes the file invalid.
- **Timestamps** are RFC 3339 strings in UTC ending in `Z`, such as `"2026-11-29T10:05:00Z"`. Fractional seconds are accepted on read; ShipFR writes whole seconds. **Dates** are `YYYY-MM-DD` strings and must be real calendar dates.
- **UIDs** are RFC 9562 UUIDs in lowercase canonical form (36 characters with hyphens). Any UUID version is accepted on read; ShipFR generates UUIDv7.

### Project descriptor keys

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | UID of the project |
| `key` | yes | 2 to 10 characters: an uppercase letter, then uppercase letters or digits (`ATL`). Fixed after creation in v1 |
| `name` | yes | Non-empty string without line breaks |
| `description` | no | String |
| `created_at` | no | Timestamp |
| `extensions` | no | Mapping of namespaces (see [Extensions](#unknown-keys-and-extensions)) |

Reserved, preserved and not interpreted in v1: `workflow`, `path_base`, `repositories`, `documentation`, `aliases`. The body is the project overview. [ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md) defines `workflow`, and [ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md) `documentation`.

### Issue keys

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | UID of the issue |
| `id` | yes | Readable ID: the project's key, `-`, then a positive integer without leading zeros (`ATL-42`). The key must equal the descriptor's `key` |
| `project_uid` | yes | Must equal the descriptor's `uid`. A mismatch means the file was copied from another project, and it is reported |
| `title` | yes | Non-empty string without line breaks |
| `status` | yes | `todo`, `in_progress`, `review` or `done` |
| `created_at` | yes | Timestamp |
| `blocked` | no | Boolean. Omitted or null means `false` |
| `blocked_reason` | no | String: why the issue is blocked |
| `priority` | no | `urgent`, `high`, `medium` or `low`. Omitted or null means no priority |
| `assignee` | no | String naming one person or agent. Actor identities arrive with M2 agent profiles (SHIP-89) |
| `labels` | no | List of non-empty strings without line breaks |
| `estimate` | no | Mapping: `value`, a positive number, and `unit`, one of `points`, `hours`, `days`. Both are required inside the mapping |
| `due` | no | Date |
| `blocked_by` | no | List of issue UIDs in the same project |
| `extensions` | no | Mapping of namespaces |

Reserved, preserved and not interpreted in v1: `type`, `parent_uid`, `milestone_uid`, `cycle_uid`, `release_uid`, `documents`, `updated_at`, `aliases`. `updated_at` is not stored because every edit, and every merge of two branches, would then touch an extra line; the index derives it. Claims, leases and execution state are never stored in files: they live in `runtime.sqlite` (doc-3). The record of an execution, its progress and its handoffs is a file of its own in `executions/` ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)), never a key in the issue.

### Identity

- **The UID is the identity.** References between records use UIDs. A UID never changes, whatever happens to the title, the readable ID or the file name.
- **Readable IDs** are for people. To create an issue, ShipFR takes the project lock, scans `issues/*.md`, takes the highest number found in any frontmatter `id` and in any file name, and adds one. Counting file names too means a file whose frontmatter can't be read still holds its number. No counter is stored, so two people never edit the same line to create issues.
- **A known limit:** deleting the highest-numbered issue frees its number for the next issue. The Read slice has no delete, and `aliases` is reserved for redirects when one is added.
- **Duplicate readable IDs**, typically two branches that each created `ATL-42`, are reported as `identity.duplicate_id` on both files. Both stay readable and editable by UID; a lookup by `ATL-42` fails and lists both UIDs. Nothing is renumbered automatically.
- **Duplicate UIDs**, typically a copied file, are reported as `identity.duplicate_uid`. Neither file is written until a person resolves it.

### File names

An issue file is named `<id>-<slug>.md`, for example `ATL-42-add-email-sign-in.md`. The slug is made from the title when the issue is created: lowercase ASCII letters, digits and single hyphens, at most 50 characters, cut at a word boundary. A title with no usable characters gives `ATL-42.md`.

- **The file is never renamed** when the title changes, so links to it from docs and other files stay valid.
- **The file name is a hint.** ShipFR finds issues by scanning the folder and identifies them by `uid`. A renamed file inside `issues/` is the same issue. A file name whose ID prefix differs from the frontmatter `id` is a warning, `identity.file_name_mismatch`.
- **Parallel branches merge cleanly:** two `ATL-42` issues get different slugs, so Git merges both files and ShipFR reports the duplicate, instead of a Git add/add conflict.

### Status and blocked

- **Stored status** is one of `todo`, `in_progress`, `review`, `done`, the fixed M1 workflow (doc-3). Clients show them as To Do, In Progress, Review and Done. Slugs stay stable when per-project workflows later map their own labels onto these categories (brief section 9.2), and they never need YAML quoting. Any other value makes the file invalid in v1.
- **`blocked` is a separate fact** (brief section 9.3): an issue keeps its status while blocked. `blocked_reason` says why. Waiting on another issue is expressed by `blocked_by` and derived in the index; ShipFR doesn't copy it into `blocked`.

### Title

The frontmatter `title` is the title. A body H1 is optional, is never read as the title and is never synced with it. ShipFR writes new issues without an H1, so a file never shows two titles that can drift apart.

### Dependencies

`blocked_by` is stored on the dependent issue only (brief section 8.5). The reverse, "blocks", is derived in the index. Entries are UIDs, because readable IDs can be duplicated; the CLI accepts readable IDs and stores the UIDs. An issue listing itself is invalid. An entry that matches no issue (`link.unresolved`) and a cycle introduced by a hand edit (`link.cycle`) are warnings: the issue stays usable and the problem stays visible. ShipFR's own commands refuse to create a cycle. A cross-project form is reserved for a later version: [ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md), proposed, defines it as a mapping of `project_uid` and `issue_uid`.

### Versioning and safety

- **`schema_version` is per file.** A missing or non-integer `schema_version` makes the file invalid.
- **A newer schema** (greater than the version this ShipFR supports) is read and shown as far as possible, and never written: every write returns `schema.unsupported`. A project whose descriptor has a newer schema is read-only.
- **When the version changes:** a later version may give meaning to a reserved key without a new `schema_version` only if a v1 reader that ignores the key can't misread or damage the file. Any other change raises `schema_version`.
- **Invalid files** keep their bytes. They are listed with their diagnostics, excluded from scheduling and ready work, and never written by ShipFR until a person fixes them (SHIP-63). ShipFR never "fixes" a file on its own.
- **Severity:** errors make a file invalid; warnings and notes are shown and don't block anything.

### Unknown keys and extensions

- **ShipFR owns the top-level key namespace.** A top-level key that v1 neither defines nor reserves is preserved byte for byte and reported as a note, `metadata.unknown_key`, so a typo like `stauts` stays visible.
- **Third-party data** goes under `extensions`, keyed by a namespace: lowercase letters, digits, hyphens and dots, starting with a letter (`acme`, `com.example.sync`). ShipFR never interprets or rewrites what is inside a namespace. The `shipfr` namespace is reserved.

### Diagnostics (proposal)

The codes below follow the editing profile's style. They are proposals; their final names live in `packages/contracts` once it exists.

| Code | Severity | When |
| --- | --- | --- |
| `malformed.*`, `refused.*` | error | As in the editing profile (encoding, frontmatter, YAML, duplicate keys) |
| `validation.missing_key` | error | A required key is missing or null |
| `validation.wrong_type` | error | A value has the wrong type |
| `validation.bad_value` | error | A value is outside its allowed values or form |
| `validation.project_mismatch` | error | `project_uid` or the key in `id` differs from the descriptor |
| `schema.unsupported` | error on write | The file has a newer `schema_version` |
| `identity.duplicate_uid` | error | Two files have the same `uid` |
| `identity.duplicate_id` | warning | Two files have the same readable `id` |
| `identity.file_name_mismatch` | warning | The file name's ID prefix differs from `id` |
| `link.unresolved` | warning | A `blocked_by` entry matches no issue |
| `link.cycle` | warning | `blocked_by` entries form a cycle |
| `metadata.unknown_key` | note | A top-level key v1 doesn't define or reserve |

### Outside the project

| What | Where |
| --- | --- |
| Registry: project UIDs and their checkout paths, preferences | The user data folder (`config`) |
| Search, backlinks, reverse dependencies, derived `updated_at` | `index.sqlite` in the user data folder, rebuildable |
| Claims, journal, receipts, locks | `runtime.sqlite` and lock files in the user data folder |

The user data folder follows platform conventions (doc-3). Project files hold no absolute paths and nothing specific to one machine. Any path a later key adds is relative to the project root and uses `/` separators.

### Examples

These are the normative examples, kept byte-equal to the test fixtures in [packages/markdown/test/fixtures/format-v1/](../../packages/markdown/test/fixtures/format-v1/) by `packages/markdown/test/format-v1.test.ts`, which also parses them and sets the issue's status.

`.shipfr/project.md`:

<!-- fixture: format-v1/project.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000001"
key: "ATL"
name: "Atlas"
description: "A trip planner, used as the ShipFR example project."
created_at: "2026-11-29T10:00:00Z"
extensions:
  acme:
    team: "platform"
---

Atlas plans trips for small groups. This overview is free Markdown: ShipFR shows it on the project page and never parses it.
````

`.shipfr/issues/ATL-42-add-email-sign-in.md`, using every M1 key, a comment and a key ShipFR doesn't know:

<!-- fixture: format-v1/ATL-42-add-email-sign-in.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000042"
id: "ATL-42"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Add email sign-in"
status: todo
created_at: "2026-11-29T10:05:00Z"
blocked: true
blocked_reason: "Waiting for the session design review"
priority: high
assignee: "ship-cl"
labels:
  - backend
  - security
estimate:
  value: 3
  unit: points
due: "2026-12-15"
blocked_by:
  - "019b3fa1-2ce8-7000-8000-000000000031"
# Not a ShipFR key: kept exactly as written.
reviewer: "dana"
extensions:
  acme:
    cost_center: "eng-7"
---

## Goal

People sign in to Atlas with an email address and a one-time code.

## Acceptance criteria

- [ ] A code sent to the address signs the person in.
- [ ] A used or expired code is refused.

## Notes

The body is free Markdown. ShipFR v1 gives its headings no meaning and never rewrites it:

```yaml
---
status: done
---
```
````

A minimal valid issue needs only the seven required keys:

```markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000043"
id: "ATL-43"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Show trip dates in the header"
status: todo
created_at: "2026-11-29T10:06:00Z"
---
```

### Deferred to later decisions

| Part | Decided in | Reserved here |
| --- | --- | --- |
| Docs mounts and issue-to-doc links | Know slice, SHIP-13 (feature SHIP-28) | `documentation` (descriptor), `documents` (issue) |
| Store across branches and worktrees | Coordinate slice, SHIP-12, by its own ADR | Nothing in files: the registry records each project's store path |
| Workflows and transitions | M2, from SHIP-79: [ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md), which also adds states to `status`, criteria sections in the body and blocked keys | `workflow`, `.shipfr/workflows/` |
| Repository bindings | M2, SHIP-74 | `repositories`, `path_base` |
| Agent and actor identities, executions | M2, from SHIP-89: [ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md), which defines `.shipfr/executions/` and profiles in the data folder | The form of `assignee`, `executions/` |
| Parent and subtasks, issue types | M3, SHIP-114 | `parent_uid`, `type` |
| Milestones | M3, SHIP-115 | `milestone_uid`, `.shipfr/milestones/` |
| Epics, cycles, releases | M4 | `cycle_uid`, `release_uid`, `.shipfr/epics/`, `cycles/`, `releases/` |
| Key changes and readable-ID redirects | A later ADR | `aliases` |
| Cross-project dependencies | M2, from SHIP-78: [ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md) (proposed) | A mapping form of `blocked_by` entries |

### Backlog.md mapping for the importer (sketch)

A sketch for the M3 importer (SHIP-143), not a specification. Imported data is never treated as verified evidence (brief section 21.1).

| Backlog.md | v1 |
| --- | --- |
| `id` (`SHIP-15`) | `id`, the number kept with the new project's key; the original under `extensions.backlog` |
| (none) | A new UUIDv7 `uid` |
| `title` | `title` |
| `status` | Once M2 workflows exist, mapped onto the project's workflow. Until then: `To Do`, `In Progress`, `Review`, `Done` to their slugs, and any other status, such as the `Backlog` status the project's own Backlog.md tracker uses for most items, to `todo` with the original under `extensions.backlog` |
| `priority` | `priority` |
| `labels` | `labels` |
| `assignee` (a list) | The first entry as `assignee`; the rest under `extensions.backlog` |
| `dependencies` | `blocked_by`, as the UIDs of the imported issues |
| `created_date` | `created_at` |
| `parent_task_id`, `milestone` | `parent_uid`, `milestone_uid` once those slices exist; under `extensions.backlog` until then |
| `ordinal`, `references`, `documentation`, `type` and every other key | `extensions.backlog` |
| The body, with its section markers | The body, copied byte for byte |

## Alternatives considered

| Topic | Alternative | Why not |
| --- | --- | --- |
| Status values | Store the display labels (`"In Progress"`) | Needs quoting care, and renaming a label later would rewrite every file |
| File names | `<id>.md` | Shortest stable path, but two branches creating the same number become a Git add/add conflict instead of a ShipFR diagnostic, and the folder is unreadable in an editor |
| File names | Renamed whenever the title changes (Backlog.md) | Breaks links to the file and churns Git history |
| `blocked_by` | `{project_uid, issue_uid}` mappings (brief section 10.4) | Heavier for every hand edit, with no M1 use for other projects |
| `blocked_by` | Readable IDs | Readable IDs can be duplicated across branches |
| Dependencies | `blocks` and `blocked_by` both stored | Independent edits can disagree (brief section 8.5) |
| Readable IDs | A `next_number` counter in the descriptor | Every creation edits the same line, so parallel branches always conflict |
| Readable IDs | Zero-padded (`ATL-042`) | The padding runs out or becomes inconsistent; ShipFR sorts by number anyway |
| Clearing a value | Deleting the key's line | Can remove a comment or formatting a person wrote; `null` is one value splice |
| `updated_at` | Stored in every file | An extra changed line on every edit and every merge; the index derives it |
| Title | Body H1 synced with `title` | Two copies of one fact drift; syncing means rewriting the body |
| Custom data | Any unknown top-level key | A later ShipFR key could collide with a person's key; `extensions` gives a safe namespace, and unknown keys are still preserved |

## Consequences

- The Read slice can build `project add`, `issue list`, `issue show` and edits against a fixed format, and every rule here becomes a validation in the engine and a test.
- Editing more fields (SHIP-25) reuses the status splice: one value replaced, or one line inserted before the closing `---`. Clearing writes `null`.
- Validation lives in the engine (later in `packages/contracts`), not in `@shipfr/markdown`, which stays format-agnostic. The examples sit with that package's fixtures for now and move to a shared test package when a second package needs them.
- Hand edits stay first-class: unknown keys, comments and bodies survive, and every problem is a diagnostic rather than a silent change.
- Two limits are accepted for M1: a deleted highest-numbered issue frees its number, and readable IDs are unique only within one checkout until the store policy (SHIP-12) is decided.
- The published format specification (M5, SHIP-199) starts from this ADR.

## 2026-12-03: Repositories, and projects in the ShipFR home (SHIP-282.1)

[ADR 0016](0016-the-shipfr-home-and-repository-bindings.md) gives the reserved descriptor key `repositories` its meaning: a list of the code repositories the project binds, each a mapping of `key`, an optional normalized `remote` and an optional `path_base` inside that repository. Every problem in it is a warning (`repositories.invalid`), as in `documentation`. Where each repository is on one machine stays in the registry (`bindings` in the project's entry), so project files still hold no machine path. The top-level `path_base` key stays reserved and unused: every descriptor path is already relative to the project root.

A project may also live in the ShipFR home (`~/ShipFR/<folder>/`), made by `shipfr project create`; its layout is this record's, unchanged. Both changes meet the rule in [Versioning and safety](#versioning-and-safety): a v1 reader that ignores `repositories` can't misread or damage the file, so `schema_version` stays 1. The repository bindings row of [Deferred to later decisions](#deferred-to-later-decisions) is decided there, in M2.1.

## 2026-12-03: Dotted IDs, parents, milestones and imported records (SHIP-282.2)

[ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md) (M2.1) gives meaning to keys and a folder this record reserved, and widens one form, all within `schema_version: 1`:

- **Readable IDs** may carry dotted suffixes for child issues: `SHIP-282.2`, the key, `-`, a positive integer, then any number of `.` and a positive integer, none with leading zeros. They sort by their numbers from left to right. A new top-level ID counts only the first number of every ID, as v0.9 already does. A file name's ID prefix is the longest match followed by `-` or `.md`. A build that knows only `KEY-n` marks a dotted issue invalid and never writes it.
- **`parent_uid` and `type`** are defined: the parent issue in the same project (children derived, no cycles), and a free lowercase slug.
- **`milestone_uid`** points to a milestone file in **`.shipfr/milestones/`**, `m-<n>-<slug>.md`, with its own keys.
- **Given identity:** only the Backlog.md import writes an issue with an ID, UID and `created_at` it did not allocate, and its UIDs are UUIDv5, which this record already accepts on read. ShipFR still generates UUIDv7 for everything it creates.
- **The `backlog` extension namespace** is written by the import and read back only by it and its check. Everywhere else, [unknown keys and extensions](#unknown-keys-and-extensions) hold as written.
- **The Backlog.md mapping sketch** above is replaced by ADR 0017's mapping, made from the project's own Backlog.md tracker.

## 2026-12-04: The `rank` key (SHIP-289.1)

[ADR 0018](0018-manual-order.md) (decision-46) adds one optional issue key, `rank`: the issue's place in its project's manual order, a string of 1 to 64 base-62 digits (`0-9`, `A-Z`, `a-z`) not ending in `0`, compared byte by byte. ShipFR writes it double-quoted, only through `issue rank`, as one value splice or one inserted line; clearing it writes `null`. A bad value is the warning `rank.invalid`, never an error: the issue stays valid and sorts at its readable number. A v1 reader that doesn't know `rank` keeps it and reports `metadata.unknown_key`, so it can't misread or damage the file and `schema_version` stays 1 ([Versioning and safety](#versioning-and-safety)).

## 2026-12-05: Comment files (SHIP-300.4)

[ADR 0021](0021-comments-are-one-markdown-file-each.md) gives the reserved folder **`.shipfr/comments/`** its meaning: one Markdown file per comment, `<issue ID>-c<n>.md` directly in the folder, with the frontmatter keys `schema_version`, `uid`, `id`, `project_uid`, `issue_uid`, `actor`, `via` and `created_at`, and the optional `agent`, `session`, `reply_to` and `extensions`. The body is the comment's Markdown. ShipFR creates a comment file exclusively and never edits or removes one. Issue files don't change: no new key, and a comment never changes an issue's revision. A v1 reader that doesn't know the folder ignores it, as this record says of every reserved name, so `schema_version` stays 1 ([Versioning and safety](#versioning-and-safety)).

## 2026-12-05: Import config files (SHIP-293.5)

[ADR 0019](0019-importing-from-any-source.md#4-the-per-import-config-file) gives the reserved folder **`.shipfr/imports/`** its meaning: one Markdown file per bundle import, `<name>.md` directly in the folder, whose frontmatter maps the source's values onto the project (`schema_version`, `source`, `namespace`, `statuses` and the optional mappings) and records the import's `origin`; the body is free notes. `shipfr import bundle --init` creates it exclusively, and the import adds `origin:` to it with every other byte kept. People edit it and commit it with the project. Issue, milestone and descriptor files don't change, and nothing in the folder is shown as a record. A v1 reader that doesn't know the folder ignores it, as this record says of every reserved name, so `schema_version` stays 1.

## 2026-12-06: Reviews and evidence (ADR 0026)

[ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md) gives the reserved folders **`.shipfr/reviews/`** and **`.shipfr/evidence/`** their meaning: one Markdown file per review (`<issue ID>-r<n>.md`: a person's approval of a plan revision or request for changes, a recorded override, a reopen) and per evidence record (`<issue ID>-ev<n>.md`), created exclusively by ShipFR and never edited by it, as comments are. Issue files don't change: the plan's revision is derived from the body, never stored. A v1 reader that doesn't know the folders ignores them, so `schema_version` stays 1.

## 2026-12-06: Git link files (SHIP-331.1)

[ADR 0028](0028-git-links-are-one-markdown-file-each.md) gives the reserved folder **`.shipfr/git-links/`** its meaning: one Markdown file per Git link record, `<issue ID>-g<n>.md` directly in the folder, with the frontmatter keys `schema_version`, `uid`, `id`, `project_uid`, `issue_uid`, `kind`, `source`, `actor`, `via` and `created_at`, and the optional `repository`, `remote`, `branch`, `head`, `base`, `commit`, `subject`, `url`, `number`, `state`, `merge_commit`, `paths`, `paths_truncated`, `removed`, `agent`, `session` and `extensions`. The body is an optional note. ShipFR creates a link file exclusively and never edits or removes one. Issue files don't change, and a link never changes an issue's revision. A v1 reader that doesn't know the folder ignores it, so `schema_version` stays 1.

## 2026-12-07: Request files (SHIP-333.1)

[ADR 0029](0029-requests-to-people-and-the-agent-delegate.md) gives the folder **`.shipfr/requests/`** its meaning: one Markdown file per request to a person, `<issue ID>-q<n>.md`, and at most one resolution beside it, `<request ID>-resolution.md`, an answer or a withdrawal sealed as a review is. Their keys are in ADR 0029. ShipFR creates each file exclusively and never edits or removes one. Issue files don't change, and a request never changes an issue's revision. A v1 reader that doesn't know the folder ignores it, so `schema_version` stays 1.

## 2026-12-07: Control files (SHIP-335.4)

[ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md) gives the folder **`.shipfr/controls/`** its meaning: one Markdown file per control on an attempt, a cancel or a retry, `<execution ID>-c<n>.md`, and at most one acknowledgement beside it, `<control ID>-ack.md`. Their keys are in ADR 0030. ShipFR creates each file exclusively and never edits or removes one. Execution and issue files don't change, and a control never changes their revisions. A v1 reader that doesn't know the folder ignores it, so `schema_version` stays 1.

## 2026-12-07: The `delegate` key (SHIP-333.5)

[ADR 0029](0029-requests-to-people-and-the-agent-delegate.md#the-agent-delegate-call-7) adds one optional issue key, **`delegate`**: the agent profile the work is delegated to, an ADR 0014 profile name (a lowercase letter, then up to 31 lowercase letters, digits and `-`), or null. Another value is `validation.bad_value`. `assignee` stays the accountable person. `issue edit` inserts the key before the closing `---` when the file lacks it and writes it double-quoted, as `issue create` does. A v1 reader that doesn't know the key keeps it byte for byte and reports `metadata.unknown_key`, so `schema_version` stays 1.

## 2026-12-07: Planning records, link keys and views (ADR 0031)

[ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md) gives meaning to the reserved folders **`.shipfr/epics/`**, **`cycles/`** and **`releases/`**, and to **`.shipfr/views/`**: one Markdown file per epic (`epic-<n>-<slug>.md`), cycle (`cycle-<n>.md`), release (`release-<n>-<version slug>.md`) and saved view (`view-<n>-<slug>.md`), each with the milestone's rules and its own keys. It gives meaning to the reserved issue keys **`cycle_uid`** and **`release_uid`**, and adds three optional issue keys: **`epic_uid`**, **`related`** (a list of [ADR 0013](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md)'s link entries) and **`duplicate_of`** (one entry). A v1 reader that doesn't know them keeps the keys byte for byte, noting the three new ones as `metadata.unknown_key`, and ignores the folders, as ADR 0031 measured, so `schema_version` stays 1.

## 2026-12-08: Upgrading a project's format (ADR 0032)

[ADR 0032](0032-backup-restore-and-format-upgrades.md#amendment-to-adr-0001-upgrading-a-projects-format) says how a project moves to a later `schema_version` once one exists: only `shipfr project upgrade --apply`, after a dry run with a plan revision, with a snapshot (a backup) first, by per-file journaled writes within the [editing profile](../../packages/markdown/docs/editing-profile.md), unknown keys and `extensions` kept byte for byte, sealed files (reviews, request resolutions) never upgraded, restartable by each file's own `schema_version`, and never from a read. No step exists yet: every file stays at `schema_version: 1`. A backup adds nothing to a project: its runtime part is a folder beside the project folder.

## 2026-12-09: `forked_from` (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#amendment-to-adr-0001-forked_from) adds `forked_from` to the descriptor: an optional list, newest first, of the UIDs a project was forked from and when (`{ uid, at }`). A record whose `project_uid` is in it belongs to the project, as one whose `project_uid` is the `uid` does; every other mismatch is still `validation.project_mismatch`. Only a fork, which makes a new project, gives a descriptor a new `uid`. Format v1 holds: an older ShipFR keeps the key as an unknown one and shows the carried records as invalid, writing none of them.

## 2026-12-09: The published specification (ADR 0037)

[ADR 0037](0037-the-published-file-format-its-corpus-schemas-and-project-check.md#amendment-to-adr-0001-the-published-specification) publishes the format as a specification, "ShipFR project format 1", in `docs/format/`, with a JSON Schema per file kind and a conformance corpus ShipFR passes in every check. The spec is the format's reference from now on; this record and its dated sections stay as its history. Where they and the code disagreed, ADR 0037 lists each case and which holds. Nothing in a project file changes, so `schema_version` stays 1.
