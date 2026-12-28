# ADR 0017: Subtasks, milestones, decisions, writable documents and the Backlog.md import

- **Status:** Accepted, 2026-12-25. Proposed 2026-12-03. It follows decisions 39, 42 and 43, and the proposals in decision-41
- **Date:** 2026-12-03
- **Task:** SHIP-282.2, in M2.1 slice A (SHIP-282); the format and rules for SHIP-282.5 to SHIP-282.11
- **Deciders:** the maintainers

## Summary

M2.1 moves ShipFR's own tracker and knowledge from Backlog.md into ShipFR, with its full history and its IDs (decision-39). This record fixes the formats that move needs, so the tasks that build them, and the import, build against one design. Everything stays in file format v1 ([ADR 0001](0001-file-format-v1.md)): `schema_version` stays 1.

- **Child issues have dotted IDs.** A child of `SHIP-282` is `SHIP-282.1`, the next number under its parent. The ID never changes, even when the parent does. The child names its parent with `parent_uid`, and the parent's children are derived. An issue may also carry a `type`, a free slug.
- **Milestones are files,** `.shipfr/milestones/m-<n>-<slug>.md`, with an `id` (`m-6`), a `title`, a `status` (`open` or `done`) and a Markdown body. An issue points to its milestone with `milestone_uid`. Progress is derived.
- **Decisions are documents** in the project's `decisions` mount, with `id`, `title`, `date` and `status` in their frontmatter. Any document whose `id` has the form `<series>-<n>` (`decision-42`, `doc-1`) can be looked up by that ID, filtered by series and status, and numbered by ShipFR. Tracker documents sit at the top of the `docs` mount. Research and design notes are documents known by their path only.
- **Documents are writable.** ShipFR creates and updates documents inside a mount, under the project lock, with the revision read before. It never deletes or moves them in M2.1. This amends ADR 0010's read-only rule. A mount opts out with `editable: false`.
- **Issue body sections.** A person or an agent appends a dated, attributed entry to a `##` section of an issue (`2026-12-03 claude-1: ...`), or replaces one section's text. Every other byte stays.
- **The Backlog.md import** maps every key and section this tracker uses, and names each item that is not kept byte for byte. It runs once, into an empty project. Its dry run repeats freely and writes nothing, and the import can prove afterwards that nothing was lost.
- **ShipFR's own workflow** is a workflow file under [ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md): Backlog, To Do, In Progress, Review, Done and Canceled, with M2's gates.

### Calls made in this draft

The design points in SHIP-282.2's notes (plan v2) are kept, except where a call below says otherwise. Each is open to review.

1. **Every mount is writable unless it says `editable: false`.** SHIP-282.2's plan made every mount writable. The opt-out uses the key ADR 0010 reserved, so a project that mounts its repository's root or its README can keep ShipFR from writing there. ADR 0016's `project create` then needs no extra key.
2. **Imported UIDs are name-based:** a UUIDv5 of the Backlog.md ID in the project's UID as namespace. The dry run then shows the UIDs the import will write, a second dry run gives the same plan, and an interrupted import resumes by writing only the files that are missing. ADR 0001 accepts any UUID version on read. ShipFR keeps generating UUIDv7 for everything it creates.
3. **Imported files keep Backlog.md's `updated_date` as their modification time.** Today `updated_at` is the file's modification time. Setting it at import shows the Backlog.md date until the first edit, with no special rule in the index. SHIP-282.2's plan had the index read the extension instead.
4. **A decision's `status` may also be `rejected`,** Backlog.md's fourth decision status. **Its `date` is a date or a timestamp,** so imported decisions keep their full timestamp. ShipFR writes a date when it creates one.
5. **The original `references` and `documentation` lists stay verbatim** in `extensions.backlog`, beside the `documents` derived from them. Proving that nothing was lost then needs no reverse mapping.
6. **Headings inside an imported section move down one level** (`## Open points` becomes `### Open points`). 43 plans and 14 notes in this tracker hold 354 `##` headings of their own. Left as they are, each would end its section, and an append to Implementation Plan would land in the middle of the plan. A heading the demotion can't reverse is not changed: a level-1 heading would become a section heading, and a level-6 heading can't move down. The dry run reports it as an item the import can't keep, and the record is refused (`import.heading_unmovable`). This tracker has none.
7. **The import writes the project's workflow file,** once, when the project has none (an exception to ADR 0012 call 7, "ShipFR never writes a workflow file").
8. **Imported milestones start `open`.** Backlog.md has no milestone status. The dry run lists each milestone whose issues are all finished, and a person closes it.
9. **Body sections are for issues only in M2.1.** Documents are replaced whole, or have one frontmatter key set.

## Context

Decision-39 moves ShipFR's own work from Backlog.md into ShipFR in M2.1, with every milestone, task, document and decision, in every status, keeping their IDs (SHIP-n, doc-n, decision-n), and then retires Backlog.md. Decision-42 puts projects in one ShipFR home holding both their issues and their knowledge. ADR 0016 (SHIP-282.1, written beside this one) gives a home project two mounts, `docs` and `decisions`. Decision-43 keeps the product repository's ADRs where they are, referenced by repository and path.

ADR 0001 reserved `type`, `parent_uid`, `milestone_uid` and `.shipfr/milestones/`, and fixed readable IDs as `KEY-n`. ADR 0010 made documents read-only and identified them by path. ADR 0012 gave the body meaning only for acceptance criteria and Definition of Done, and kept ShipFR from writing workflow files. ADR 0001 also sketched a Backlog.md mapping for an importer, which this record replaces.

Decision-41, a proposal applied pending review, chose dotted IDs (point 2), decisions as Markdown documents in a `decisions/` mount (point 3), the project's own workflow file (point 4), ShipFR-native imported text with every other byte kept (point 5), and plans, notes and final summaries as body sections with commands to append and set one (point 6).

The mapping's source is the project's own Backlog.md tracker, read without writing on 2026-12-03:

| Folder | Files | Frontmatter keys (files that have the key) |
| --- | --- | --- |
| `tasks/` | 366 | `id`, `title`, `status`, `assignee`, `created_date`, `labels`, `dependencies`, `ordinal` (all 366); `milestone` 325; `type` 294; `updated_date` 202; `references` 91; `parent_task_id` 90; `documentation` 50; `modified_files` 44; `priority` 1 |
| `archive/tasks/` | 7 | `id`, `title`, `status`, `assignee`, `created_date`, `updated_date`, `labels`, `milestone`, `dependencies`, `documentation`, `priority`, `ordinal` (all 7); `references` 1 |
| `drafts/`, `archive/drafts/`, `archive/milestones/` | 0 | |
| `milestones/` | 7 | `id`, `title` |
| `docs/` | 3 | `id`, `title`, `type`, `created_date`, `updated_date` |
| `decisions/` | 44 | `id`, `title`, `date`, `status` (all 44); `updated_date` 12 |
| `config.yml` | 1 | 16 settings, among them `project_name`, `task_prefix`, `default_status`, `statuses` and `labels` |

Values seen:

- **Statuses:** tasks are Done 173, Backlog 159, To Do 32, In Progress 2 (the archived 7 are To Do). Decisions are accepted 42, proposed 1, superseded 1.
- **Types:** feature 287, chore 4, docs 2, bug 1. Priority: high 1, medium 7.
- **Milestones:** `m-0` to `m-6`.
- **IDs:** 283 top-level and 90 dotted IDs, all one level deep (`SHIP-282.2`). Every `dependencies` entry and every `parent_task_id` names a task that exists.
- **Assignees:** each list has at most one entry; 35 are written with a leading `@` (`'@claude-1'`), the other 47 without.
- **Dates:** every `created_date` and `updated_date` is a quoted RFC 3339 UTC timestamp with seconds; every decision `date` is one too.
- **Labels:** 37 distinct, 18 of them not in `config.yml`'s list.
- **References:** 80 task IDs, 40 decision IDs, 3 doc IDs and 2 file paths (`docs/research/product-brief-and-research.md` and the wireframe `docs/design/wireframes/03-issue-full.svg`). **`documentation`:** `doc-1` and `doc-3`.

Task bodies have five sections, each wrapped in Backlog.md's hidden markers:

| Heading | Markers | Tasks |
| --- | --- | --- |
| `## Description` | `<!-- SECTION:DESCRIPTION:BEGIN -->`, `...:END -->` | 373 |
| `## Acceptance Criteria` | `<!-- AC:BEGIN -->`, `<!-- AC:END -->`; items `- [x] #1 text` (416 checked, 131 not) | 129 |
| `## Implementation Plan` | `<!-- SECTION:PLAN:BEGIN -->` ... | 80 |
| `## Implementation Notes` | `<!-- SECTION:NOTES:BEGIN -->` ... | 208 |
| `## Final Summary` | `<!-- SECTION:FINAL_SUMMARY:BEGIN -->` ... | 141 |

They always appear in that order, and nothing in a body sits outside them. Inside the markers, 43 plans and 14 notes have their own headings (354 at level 2, 7 at level 3), none inside a fenced code block. No body has a level-1 heading, a Definition of Done or comments. Decision bodies have Context, Decision and Consequences (44) and Alternatives (33), wrapped the same way. Milestone bodies have a plain `## Description`, and document bodies have no markers. Every file is LF, without a byte order mark, and ends with a newline.

## Decision

### Readable IDs and dotted child IDs

**The form.** An issue's `id` is the project's key, `-`, a positive integer, then zero or more `.` and a positive integer, none with leading zeros: `SHIP-282`, `SHIP-282.2`, `SHIP-282.2.1`. One parser in core reads it for every use: lookups, references in commands, search's exact-ID match, ready order, `blocked_by` entered by readable ID, and the ID prefix of a file name. A file name is still `<id>-<slug>.md` (`SHIP-282.2-decide-how-subtasks-milestones-documents-decisions.md`), and its ID prefix is the longest match of the form followed by `-` or `.md`.

**Order.** IDs sort by their numbers from left to right: `SHIP-282`, `SHIP-282.1`, `SHIP-282.2`, `SHIP-282.10`, `SHIP-283`. That is ADR 0001's "sorted by number", extended. ADR 0013's ready order, lists and search use it.

**Allocation**, under the project lock, without a stored counter, as in ADR 0001:

| Creating | The new ID |
| --- | --- |
| A top-level issue | `KEY-<n+1>`, where `n` is the highest first number of any ID in a frontmatter `id` or a file name. The suffixes are ignored, so `ATL-50.1` counts as 50 |
| A child of `P` (`issue create --parent P`) | `P.<m+1>`, where `m` is the highest last number of any ID that is `P` plus exactly one `.m`, in a frontmatter `id` or a file name. It counts IDs, not current children, so a child moved to another parent still holds its number |

- **The ID never changes with the parent.** `issue edit --parent` and `--clear parent` change `parent_uid` only, so `SHIP-282.5` moved under `SHIP-283` stays `SHIP-282.5`, and links and commit messages that name it still resolve. A dotted ID says where the issue was created, not where it is now.
- **No depth limit,** apart from ADR 0001's file-name rules. This tracker uses one level.
- **ADR 0001's known limit holds:** deleting the highest child frees its number.
- **Duplicates** are ADR 0001's `identity.duplicate_id`, dotted or not.

**Given identity, for the import only.** ShipFR's commands never take an ID, a UID or a `created_at`: there is no general `--id` option. The import alone writes an issue with the identity it maps (the Backlog.md ID, a UID and the original creation time). It goes through the same core rule as `issue create`, which then checks that the ID is free instead of allocating one.

### Parents and type

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `parent_uid` | no | The UID of another issue in the same project: the parent |
| `type` | no | 1 to 32 characters: a lowercase letter, then lowercase letters, digits and hyphens (`feature`, `bug`, `chore`, `docs`). Free: ShipFR keeps no list of types and gives none a meaning |

- **Children are derived,** in the index and in the files: an issue's children are the issues whose `parent_uid` is its UID. `issue show` lists them with their states and a count (`3/12 done`, done-category issues out of all children not in the canceled category). Nothing is stored on the parent.
- **No cycles.** ShipFR refuses a parent that is the issue itself or one of its descendants (`invalid_input`, `details.reason` `cycle`, with the path). A cycle written by hand is the warning `link.parent_cycle` on each issue in it, and the issues stay usable.
- **An unknown parent** (a UID that matches no issue) is the warning `link.parent_unresolved`. The issue stays usable.
- **A parent is not a prerequisite.** A parent with open children can move to any state its workflow allows, and a child is ready whatever its parent's state. A prerequisite is `blocked_by`, as before.
- **Same project only.** Like `blocked_by` in v1, a parent in another project is not a form this record defines.

### Milestones

A milestone is a file in `.shipfr/milestones/`, the folder ADR 0001 reserved, named `<id>-<slug>.md` with the slug from the title at creation, never renamed. It has the structure of every v1 file: YAML frontmatter, then a free Markdown body that describes the milestone, which ShipFR shows and never parses.

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | UID of the milestone |
| `id` | yes | `m-` then a non-negative integer without leading zeros (`m-0`, `m-6`). Lowercase, unique in the project |
| `project_uid` | yes | Must equal the descriptor's `uid` |
| `title` | yes | Non-empty string without line breaks |
| `status` | yes | `open` or `done` |
| `created_at` | no | Timestamp. ShipFR writes it when it creates a milestone; an imported one has none |
| `due` | no | Date |
| `extensions` | no | Mapping of namespaces, as in ADR 0001 |

- **An issue points to one milestone** with `milestone_uid`, the milestone's UID. A UID that matches no milestone is the warning `link.milestone_unresolved`.
- **IDs:** a new milestone gets `m-<n+1>`, where `n` is the highest number in any milestone's `id` or file name, and `m-1` when there is none. Imported IDs are kept (`m-0` to `m-6`), and new ones continue from `m-7`. Commands take the ID or the UID.
- **Progress is derived:** the issues pointing to it, by state, and `done` as done-category issues out of all its issues not in the canceled category. Nothing is stored.
- **Done is a person's call.** `status` is set by hand or by `milestone edit --status done`. ShipFR never closes a milestone because its issues are done, and a done milestone still takes issues.
- **Rules break as in ADR 0001:** a missing key, a wrong type or a bad value makes the milestone file invalid. It is listed with its diagnostics and never written by ShipFR until fixed. Duplicate IDs and UIDs are `identity.duplicate_id` and `identity.duplicate_uid`. Unknown keys are kept and noted (`metadata.unknown_key`).
- **No order key.** Milestones list by ID. A roadmap order other than that is written in a document (doc-1).
- **Like issues,** milestone files are read from the registered checkout ([ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)).

### Decisions and document IDs

A document keeps ADR 0010's identity, its path. A document may also carry these frontmatter keys, which give it a **record ID**:

| Key | Type and allowed values | Meaning |
| --- | --- | --- |
| `id` | `<series>-<n>`: a series of a lowercase letter then lowercase letters and digits, `-`, then a positive integer without leading zeros (`decision-42`, `doc-1`, `rfc-3`) | The document's record ID, unique in the project |
| `title` | As in ADR 0010 | The title |
| `date` | Date or timestamp | When the record was made (a decision's date) |
| `status` | For the `decision` series: `proposed`, `accepted`, `rejected` or `superseded`. Any other series: a non-empty single-line string | The record's state |
| `superseded_by` | A record ID | The record that replaces this one |

- **A record ID gives a lookup:** `shipfr doc show decision-42` (MCP `doc_show`, the HTTP route) finds the document whose `id` is `decision-42` in any mount of the project. A path is still accepted, and a string that has the form of a record ID is looked up as an ID first.
- **Filters:** `doc list --series decision --status accepted`.
- **Numbering:** `doc create <folder> --series decision --title <title>` takes the highest `<n>` of the series in any document's `id` or file name in the project, adds one, and writes `<folder>/decision-<n+1>-<slug>.md`, under the project lock.
- **A duplicate record ID** is the warning `document.duplicate_id` on both documents, naming both paths. A lookup by that ID fails and lists both paths.
- **A value of the wrong form** (an `id` that is not `<series>-<n>`, a `date` that is neither form, a decision `status` outside its four values) is the warning `document.bad_value`, and the key is ignored. Documents still never become invalid (ADR 0010). A `superseded_by` that names no record is `link.document_unresolved`.
- **Documents without an `id`** (research and design notes, a README) are documents as before, known by their path.

**Where they live in a home project** (agreed with ADR 0016): the `decisions` mount (`decisions/`) holds decision records, `decisions/decision-42-projects-live-in-one-shipfr-home-shipfr-not-inside.md`. The `docs` mount (`docs/`) holds the tracker documents at its top level (`docs/doc-1-product-scope-and-release-roadmap.md`), and research and design notes below it (`docs/research/`, `docs/design/`). The product repository's ADRs are not mounted (decision-43, 2-A).

### Writable documents

ShipFR writes documents in M2.1. This amends ADR 0010's "never written in M1".

| Command (MCP, HTTP) | Writes |
| --- | --- |
| `doc create <path> [--file <f> \| -]` | A new document at `<path>`, with the text given. Refused if anything exists there |
| `doc create <folder> --series <s> --title <t> [--status <v>] [--file <f> \| -]` | A new record `<folder>/<s>-<n>-<slug>.md`, with frontmatter `id`, `title`, `date` (today, a date) and `status` (`proposed` for decisions unless given), then the text given as its body |
| `doc update <path or id> (--file <f> \| -)` | Replaces the document's body; the frontmatter is kept byte for byte. Over HTTP, `source` replaces the whole text instead ([ADR 0020, SHIP-305.5](0020-browser-writes.md#2026-12-05-the-browser-edits-a-documents-source-ship-3055)) |
| `doc update <path or id> --title <t> --status <v> --date <d> --superseded-by <id>` | Sets or clears those frontmatter keys, one value splice each, as an issue edit does |

- **Create and update only.** There is no delete, rename or move in M2.1.
- **Where:** the path passes ADR 0010's [path rules](0010-documents-are-mounted-in-place-and-linked-by-path.md#path-rules) and must be a `.md` or `.markdown` file inside a mount that is writable, matched by no exclusion. Missing folders inside the mount, and the mount's own folder, are created ([ADR 0016](0016-the-shipfr-home-and-repository-bindings.md) call 4). Nothing is ever created outside a mount, and a path whose real location leaves its mount through a symbolic link is refused.
- **Which mounts:** every mount, unless it says `editable: false` ([call 1](#calls-made-in-this-draft)). `editable` takes `true` or `false`; any other value is the warning `documentation.invalid_mount` and the mount is read-only. `doc mount --read-only` writes `editable: false`.
- **Safely, as an issue write:** under the project lock, through the write journal, written to a temporary file in the same folder (hidden, so mounts and the watcher ignore it), synced and renamed. A create links the new file so it never overwrites one.
- **Guarded by the revision.** An update needs the revision the caller read: MCP and HTTP require it, and the CLI takes `--expected-revision` and otherwise uses the revision it reads itself (for a new body, not since [2026-12-28](#2026-12-28-the-cli-never-fills-in-the-revision-of-a-text-that-must-have-been-read-ship-716)). A document changed since then, by ShipFR or anything else, is refused with `conflict.stale_revision`, and nothing is written. Keyed writes repeat as other writes do (`--idempotency-key`).
- **Frontmatter is only spliced.** Setting a key on a document without frontmatter, or with frontmatter ShipFR can't read, is refused (`edit.refused`, with a hint to edit by hand): ShipFR still never adds or "fixes" a document's frontmatter on its own. A create with `--series` writes a new file, so it writes the frontmatter it needs.
- **The size limit** for reads (SHIP-13.2) also limits a write.
- **Documents of the registered checkout.** As documents are read from the registered checkout (ADR 0008), they are written there. An agent in another worktree of a repo-local project writes to the registered checkout's working tree, not to its own branch. A home project has no worktrees.
- **After a write,** the index updates the document, and the service sends `document.changed`, as for an edit made outside ShipFR.

### Issue body sections

Plans, notes and final summaries stay in the issue's body as `##` sections (decision-41, point 6). Two writes change one section and nothing else.

**A section** starts at a line, outside fenced code, that is a level-2 ATX heading whose text, trimmed and compared ignoring case, is the section's name. It runs to the next level-1 or level-2 ATX heading outside fenced code, or to the end of the body: ADR 0012's rule for criteria sections, applied to any name. When a heading appears twice, the first section is used.

| Write | Bytes changed |
| --- | --- |
| **Append** an entry | After the section's last line that is not blank: one blank line, then the entry, using the file's newline. When a heading follows, the blank line before it is kept or added. The entry is `<date> <who>: ` followed by the text given, where `<date>` is today in UTC as `YYYY-MM-DD` and `<who>` is the session's agent profile, or else the actor. The text may run over several lines and paragraphs; its final newlines are trimmed |
| **Set** a section | Every line between the heading and the end of the section is replaced by one blank line, the text given, and one blank line when a heading follows. The heading line is kept byte for byte |
| Either, when the section is missing | `## <name>` is added at the end of the body, after one blank line, followed by the entry or the text |

- **Commands:** `shipfr issue section append <ref> <name> (--file <f> | -)` and `issue section set <ref> <name> (--file <f> | -)`, and MCP `issue_section` with `mode` `append` or `set`. SHIP-282.8 builds them and may refine the names.
- **Revision:** a set needs the revision read before (MCP and HTTP require it, as for `issue_edit`). An append is computed on the file as it is under the lock, so it never loses another edit. It takes a revision when one is given, and works without one. Keyed writes repeat as every write does.
- **Refused:** the Acceptance criteria and Definition of Done sections (`invalid_input`, `details.reason` `criteria_section`, with a hint to use the criteria commands, which keep the claim fence of ADR 0012); a name with a line break or a `#`; empty text.
- **No fence.** Like the rest of the body, sections are open to anyone under the revision check, on a claimed issue too (decision-28).
- **Example:** in ATL-42.1 below, `issue section append ATL-42.1 Notes` by the profile `ship-cl`, with the text "Sent through the provider's test mode; real sends wait for the key.", wrote the last paragraph.

### SHIP's workflow file

ShipFR's own project follows `.shipfr/workflows/ship.md` (decision-41, point 4), with the descriptor's `workflow: ship.md`. Its states are Backlog.md's five statuses, with the same labels, plus Canceled. Its gates are M2's: the `software` preset's `claim` and `prerequisites` on In Progress, and `acceptance_criteria` and `definition_of_done` on Review ([ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md#the-presets)).

| Slug | Label | Category | Next | Requires |
| --- | --- | --- | --- | --- |
| `backlog` | Backlog | `backlog` | `todo`, `canceled` | |
| `todo` | To Do | `unstarted` | `in_progress`, `backlog`, `canceled` | |
| `in_progress` | In Progress | `started` | `review`, `todo`, `canceled` | `claim`, `prerequisites` |
| `review` | Review | `review` | `done`, `in_progress`, `canceled` | `acceptance_criteria`, `definition_of_done` |
| `done` | Done | `done` | `todo` | |
| `canceled` | Canceled | `canceled` | `backlog` | |

- **The agent doing the work claims, then starts.** Moving a task to In Progress needs the mover's live claim, so the agent takes it with `issue claim` (or `issue next --claim`) and then moves it, rather than someone else setting the status. SHIP-283.4 rewrites the rules to say so.
- **A failed review** returns from Review to In Progress, as the project's rules say. Done goes back to To Do when work reopens.
- **New issues start in Backlog,** the first state. Backlog.md's `default_status: To Do` has no equivalent in a workflow file: `issue create --status todo` gives it.
- **No Definition of Done.** The tracker has none today (`config.yml` sets none, and no task has one).

### The Backlog.md import

`shipfr import backlog <folder> [--project <ref>] [--dry-run | --verify] [--json]` reads a Backlog.md folder (the one holding `config.yml`, `tasks/` and the rest) and maps it into a ShipFR project. It reads the source and never writes it. It imports Backlog.md's records only: copying the `docs/design/` and `docs/research/` folders beside the tracker into the project is a separate step of the move (SHIP-283.2), done first so that references to them resolve.

#### Tasks

| Backlog.md | Count here | ShipFR | Kept exactly |
| --- | --- | --- | --- |
| `id` (`SHIP-13.7`) | 373 | `id`, unchanged. With a project key other than `task_prefix`, the key is replaced and the original kept in `extensions.backlog.id` | yes |
| (none) | | `uid`: UUIDv5 of `task:<id>` in the project's UID ([call 2](#calls-made-in-this-draft)) | |
| (none) | | `project_uid`, `schema_version: 1` | |
| `title` | 373 | `title` | yes |
| `status` | 373 | `status`: the slug of the state whose label equals it, ignoring case (Backlog, To Do, In Progress, Review, Done) | yes, through the label |
| A task in `archive/tasks/` | 7 | `status: canceled`, with `extensions.backlog.archived: true` and the original `extensions.backlog.status` | yes |
| A task in `drafts/` | 0 | `status: backlog`, with `extensions.backlog.draft: true` and the original `extensions.backlog.status` | yes |
| `assignee` (a list) | 373 (82 with one entry) | `assignee`: the first entry without a leading `@`. The original list goes to `extensions.backlog.assignee` when it differs from that: an `@`, or more than one entry | yes |
| `created_date` | 373 | `created_at`, the same timestamp. A date or a `YYYY-MM-DD HH:mm` value (other Backlog.md projects) is read as UTC, and the original kept in `extensions.backlog.created_date` | yes |
| `updated_date` | 209 | `extensions.backlog.updated_date`, and the file's modification time ([call 3](#calls-made-in-this-draft)) | yes |
| `labels` | 373 (337 non-empty) | `labels`; an empty list is omitted | yes |
| `priority` | 8 | `priority` (`high`, `medium`, `low`) | yes |
| `type` | 294 | `type` | yes |
| `milestone` (`m-0`) | 332 | `milestone_uid`: the imported milestone's UID | yes, through the milestone's `id` |
| `parent_task_id` | 90 | `parent_uid`: the imported parent's UID | yes, through the parent's `id` |
| `dependencies` | 373 (84 non-empty, 120 entries) | `blocked_by`: the imported issues' UIDs, in order; an empty list is omitted. An entry that names no task stays in `extensions.backlog.dependencies` and is reported (none here) | yes |
| `documentation` (`doc-3`) | 57 | `documents`: each `doc-n` becomes the imported document's path. The list is also kept verbatim in `extensions.backlog.documentation` ([call 5](#calls-made-in-this-draft)) | yes |
| `references` | 92 (125 entries) | `documents` also gets each `decision-n` and `doc-n` as the imported document's path, and each path that is a document of a mount once the move has copied it (`docs/research/product-brief-and-research.md`), after `documentation`'s, without repeats. Task IDs (80) and anything else (the wireframe `.svg`) are only in the verbatim `extensions.backlog.references` | yes |
| `modified_files` | 44 | `extensions.backlog.modified_files` | yes |
| `ordinal` | 373 | `extensions.backlog.ordinal` | yes |
| Any other key | 0 | `extensions.backlog.<key>`, verbatim | yes |
| The file name (`ship-13.7 - Prove-ShipFR-works-....md`) | | `<id>-<slug>.md` by ADR 0001's rule | no |
| The frontmatter's key order, quoting and comments | | ShipFR's order and quoting for new files | no |

**The body** is copied with three changes, which the import's check reverses:

| Backlog.md | ShipFR |
| --- | --- |
| The marker lines (`<!-- SECTION:DESCRIPTION:BEGIN -->`, `<!-- AC:END -->` and the rest: every line that is only a `SECTION:<NAME>:BEGIN` or `:END` marker, or an `AC`, `DOD` one) | Removed, with their newline. The headings, blank lines and text around them stay |
| Acceptance criteria items `- [x] #1 text` | `- [x] AC-1 text` ([ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md#acceptance-criteria-and-definition-of-done)). `## Acceptance Criteria` matches ADR 0012's section ignoring case, so the heading stays |
| Definition of Done items `- [ ] #1 text`, between `DOD` markers (none here) | `- [ ] DOD-1 text` under `## Definition of Done` |
| A heading inside a marked section, outside fenced code (354 at level 2, 7 at level 3) | One level lower: `## Open points` becomes `### Open points`, `###` becomes `####`, up to level 5. A level-1 or level-6 heading there refuses the record ([call 6](#calls-made-in-this-draft)) |

The section headings themselves (`## Description`, `## Implementation Plan`, `## Implementation Notes`, `## Final Summary`) are kept, so `issue section append SHIP-13.7 "Implementation Notes"` appends a note as Backlog.md's notes were written (`2026-12-03 claude-1: ...`).

#### Milestones, documents and decisions

| Backlog.md | Count here | ShipFR |
| --- | --- | --- |
| `milestones/m-<n> - <title>.md`: `id`, `title`, body | 7 | `.shipfr/milestones/m-<n>-<slug>.md`: `schema_version`, `uid` (UUIDv5 of `milestone:m-<n>`), `id`, `project_uid`, `title`, `status: open` ([call 8](#calls-made-in-this-draft)); the body byte for byte |
| `archive/milestones/` | 0 | The same, with `status: done` and `extensions.backlog.archived: true` |
| `docs/doc-<n> - <title>.md`: `id`, `title`, body | 3 | `docs/doc-<n>-<slug>.md` in the `docs` mount: `id`, `title`; the body byte for byte |
| A document's `type`, `created_date`, `updated_date` | 3 each | `extensions.backlog.type`, `.created_date`, `.updated_date`; `updated_date` also as the modification time |
| `decisions/decision-<n> - <title>.md`: `id`, `title`, `date`, `status` | 44 | `decisions/decision-<n>-<slug>.md` in the `decisions` mount: `id`, `title`, `date` (the timestamp as it was), `status` |
| A decision's `updated_date` | 12 | `extensions.backlog.updated_date`, and the modification time |
| A decision's body | 44 | Byte for byte, its marker lines removed (Context, Decision, Consequences, Alternatives) |
| `config.yml` | 1 | `project_name`, `task_prefix`, `default_status`, `statuses` and `labels` in the descriptor's `extensions.backlog.config`. The workflow file is made from `statuses` (below) |

Backlog.md decisions have no `superseded_by` (the one superseded decision, decision-1, says what replaced it in its text), so the import writes none.

#### The workflow

When the project has no `workflow` key, the import writes `.shipfr/workflows/<key>.md` (`ship.md`) and sets `workflow` in the descriptor ([call 7](#calls-made-in-this-draft)). Its states are `config.yml`'s `statuses` in order, then Canceled. Each status maps by name: Backlog, To Do, In Progress, Review and Done get the slugs, categories, next states and gates of [SHIP's workflow file](#ships-workflow-file). A status with another name is refused in the dry run (`import.unmapped_status`, naming it). A person then writes a workflow file whose labels name every status and sets `workflow` first, and the import maps statuses onto it by label, ignoring case. Imported issues keep their states without the gates being checked: an imported In Progress task has no claim.

#### What is not kept byte for byte

Every key and section is accounted for above. These items change form, and the check compares them after the change:

1. **File names** follow ShipFR's rule (`SHIP-13.7-prove-shipfr-works-with-the-network-off-and-script.md`). Nothing refers to a Backlog.md file name.
2. **Frontmatter style:** key order, quoting (`'2026-11-29T10:12:31Z'` becomes `"2026-11-29T10:12:31Z"`) and the block form of long titles. The values are equal.
3. **Section markers** are removed, so Backlog.md could not read the files back as they are.
4. **Criteria IDs** `#n` become `AC-n` (and `DOD-n`).
5. **Headings inside sections** move down one level. A record with a level-1 or level-6 heading inside a section is refused, not changed.
6. **Leading `@` in assignees** is dropped from `assignee`, and kept in `extensions.backlog.assignee`.
7. **`updated_date`** becomes ShipFR's `updated_at` (the modification time) only until the first edit, and a Git checkout resets modification times anyway. The original stays in the extension.
8. **Settings with no meaning in ShipFR:** `ordinal` (manual ordering; ShipFR orders by state, priority and ID), task references to other tasks (kept, not shown), `modified_files`, a document's `type`, and `config.yml`'s other 11 settings (Backlog.md's own ports, browser and Git behaviour), which are not kept.
9. **Archived and draft** become states (Canceled, Backlog), with the flag in the extension.
10. **`default_status`** is kept in the extension, but new issues start in the workflow's first state.

#### Repeat rules

- **The dry run** writes nothing and can run any number of times. It prints the plan: every file it would write, with its path and UID, counts by kind, each record's lossy items, every reference it can't resolve, every status it can't map, every heading it can't move down (a refused record), and each milestone whose issues are all finished. Given the same source and project, it always gives the same plan.
- **The import runs once, into an empty project:** a project with no issue and no milestone, where none of the planned document paths exists, and whose descriptor has no `extensions.backlog`. Other documents may be there already, such as the copied design and research folders. A non-empty project is refused before anything is written (`conflict.project_not_empty`).
- **The origin is recorded once.** The descriptor gets `extensions.backlog.import` with the source's revision (a SHA-256 over each file's path and SHA-256, sorted by path) and `started_at`, then the files are written, then `completed_at` is added. Nothing in the origin names a machine path.
- **A second import** into a project whose origin has `completed_at` is refused (`conflict.already_imported`), and nothing is written.
- **An interrupted import resumes.** When the origin has `started_at` without `completed_at`, the import continues. The source must still have the same revision. Each planned file that exists must be byte-for-byte what the plan says, and each missing one is written. Then `completed_at` is added. A changed source or a file that differs is refused (`conflict.import_diverged`, listing the files), and nothing is written.
- **The check** (`--verify`) reads the source and the project and lists every difference against the mapping. Each item that is not kept byte for byte is compared after its change. Zero differences prove that nothing was lost. It writes nothing, and runs at any time. Once people edit the imported issues, their edits show as differences, so the move (SHIP-283.2) runs it right after the import.
- **Writes** are ordinary new-file writes under the project lock, with the modification times set last.

#### The `backlog` namespace

ADR 0001 says ShipFR never interprets what is inside an `extensions` namespace. The import is the one exception, for the `backlog` namespace it writes: the import reads `extensions.backlog.import` for its repeat rules, and the check reads the rest. Everything else in ShipFR keeps the extension byte for byte and never reads it.

### What a v0.9 build does with these files

The v0.9.0-pre.1 build (`node apps/shipfr/dist/bin.js`, main at `5dd658b`) was run on 2026-12-03 in a new temporary folder with its own `HOME` and `SHIPFR_HOME`, on two projects: Atlas with the ATL-42.1, `m-1` and decision-3 examples below and a parent ATL-42, and a ShipFR project with the imported examples. Atlas's descriptor declared `docs` and `decisions` with `editable: true`. The folder was removed afterwards.

| File | What v0.9 did |
| --- | --- |
| An issue with a dotted ID (`ATL-42.1`, `SHIP-13.7`) | Listed as invalid with no ID: `validation.bad_value` on `id`. Shown by its UID with its criteria and body. `issue show ATL-42.1` is `invalid_input` (not an issue reference). An edit by UID is refused (`validation.failed`, exit 5), nothing written. Left out of `issue ready` as invalid |
| `type` and `milestone_uid` on a valid issue (`ATL-42`) | Kept and not shown, no note (reserved keys, as `parent_uid` is). An edit of `ATL-42`'s priority inserted one line and kept them |
| `issue create` beside dotted IDs | `ATL-43` beside `ATL-42.1`. With a file `ATL-50.1-...md` present and no `ATL-50`, it created `ATL-51`: v0.9 already counts the first number |
| `.shipfr/milestones/` | Never read (reserved folder); unchanged. `shipfr milestone` is an unknown command |
| Documents with `id`, `date`, `status` | Listed and shown as documents, titled by `title`. `doc show decision-3` is `not_found.document` (not a `.md` path). Search finds their text |
| `editable` on a mount | Kept, and noted on each mount (`metadata.unknown_key`). v0.9 never writes a document |
| `.shipfr/workflows/ship.md` and imported states | Read and shown by `workflow show`, as any workflow file since v0.6 |
| `extensions.backlog` | Kept, never reported |

So a v0.9 build never damages these files: it keeps every new key, file and folder, and writes no issue it can't read. But it **can't use a subtask:** every issue with a dotted ID is invalid to it, can't be looked up by its ID and is never written. After the import, ShipFR's own tracker has 90 such issues. The remedy is ADR 0012's: upgrade every copy (one file, [ADR 0002](0002-ship-shipfr-as-one-bundled-file.md)); a service of another version already warns (`service.version_mismatch`).

### Versioning: `schema_version` stays 1

ADR 0001 lets a later version give meaning to a reserved key or folder without a new `schema_version` when a v1 reader that ignores it can't misread or damage the file. `type`, `parent_uid`, `milestone_uid`, `.shipfr/milestones/`, `editable`, the document keys and the body sections pass, as the table shows. Dotted IDs are a new value of a defined key, which ADR 0012 accepted for new status values under the same terms: an older reader marks the issue invalid and never writes it. No file needs a migration. The `--json` envelope stays version 1.

### Diagnostics and errors

Proposed names, in the style of ADR 0001. The tasks that build them add them to `@shipfr/contracts`, where they become final.

**Diagnostics:**

| Code | Severity | On | When |
| --- | --- | --- | --- |
| `validation.bad_value` | error | issue, milestone | An `id` not of the forms above, a `type` not a slug, a milestone `status` other than `open` or `done`. As in ADR 0001 |
| `validation.missing_key`, `validation.wrong_type`, `validation.project_mismatch` | error | milestone | As for issues in ADR 0001 |
| `identity.duplicate_id`, `identity.duplicate_uid`, `identity.file_name_mismatch` | as in ADR 0001 | milestone | As for issues |
| `link.parent_unresolved` | warning | issue | `parent_uid` matches no issue |
| `link.parent_cycle` | warning | issue | `parent_uid` entries form a cycle |
| `link.milestone_unresolved` | warning | issue | `milestone_uid` matches no milestone |
| `document.duplicate_id` | warning | document | Two documents have the same record `id`. The message names both paths |
| `document.bad_value` | warning | document | `id`, `date` or a decision's `status` has the wrong form; the key is ignored |
| `link.document_unresolved` | warning | document | `superseded_by` names no record. As for issues in ADR 0010 |
| `documentation.invalid_mount` | warning | descriptor | Also: `editable` is not `true` or `false` |

**Errors from operations:**

| Code | Category | When |
| --- | --- | --- |
| `not_found.issue` | `not_found` | As today; a dotted ID is a valid reference |
| `not_found.milestone` | `not_found` | A milestone ID or UID that matches none |
| `not_found.document` | `not_found` | As in ADR 0010, and for a record ID that matches none (`details.reason` `no_record`) or more than one (`duplicate`, `details.paths`) |
| `invalid_input` | `invalid_argument` | A parent that would make a cycle (`details.reason` `cycle`, `details.path`), a section name with a line break or `#`, empty text, a section write to a criteria section (`criteria_section`), a document path outside a writable mount (`read_only`, or ADR 0010's reasons) |
| `conflict.document_exists` | `conflict` | `doc create` where a file exists. `details.path` |
| `conflict.stale_revision` | `conflict` | As today, for documents and sections too |
| `edit.refused` | `validation_failed` | A frontmatter key set on a document without readable frontmatter, as for any refused splice |
| `import.source_invalid` | `validation_failed` | A source file the import can't read (no frontmatter, invalid YAML, a missing `id`). `details.path` |
| `import.unmapped_status` | `validation_failed` | A Backlog.md status with no state to map to. `details.statuses` |
| `import.heading_unmovable` | `validation_failed` | A heading inside a marked section that the demotion can't reverse: level 1 (it would become a section heading) or level 6 (it can't move down). The record is refused and listed by the dry run. `details.path`, `details.line` |
| `conflict.project_not_empty` | `conflict` | The import's target has issues, milestones or a planned document path |
| `conflict.already_imported` | `conflict` | The origin has `completed_at` |
| `conflict.import_diverged` | `conflict` | A resumed import whose source changed, or whose written file differs from the plan. `details.paths` |

### Where the code goes

A proposal for the tasks that build it, which may refine it within the boundaries of the repo's `AGENTS.md`:

| Package | Gets |
| --- | --- |
| `contracts` | The ID form as a constant, the milestone and record types, the new codes and commands |
| `markdown` | Section reads and the two section splices; a body replace for documents; heading demotion and marker removal as pure text functions for the import |
| `core` | The ID parser, sort and allocation; parents, types, milestones and their rules; record IDs; the writable-mount rule; sections; the Backlog.md mapping, plan, repeat rules and check, over ports |
| `store` | Milestone files; document writes (temporary file and rename, folders inside the mount); reading a Backlog.md folder as bytes; setting modification times |
| `service`, `client`, `mcp`, `cli` | The routes, tools and commands; `import` is CLI-only in M2.1 |

| Task | Builds |
| --- | --- |
| SHIP-282.5 | Dotted IDs, `parent_uid`, `type` |
| SHIP-282.6 | Milestones |
| SHIP-282.7 | Writable documents, record IDs and `doc create --series` |
| SHIP-282.8 | Body sections, and list filters by type, parent and milestone |
| SHIP-282.9 | The import's reading, mapping and dry run |
| SHIP-282.10 | The import's apply, resume and check |
| SHIP-282.11 | Children, milestones and decisions in the browser |

### Speed budgets

Targets for the tasks that build them, measured on the installed binary on macOS and recorded in a dated section of this record: the dry run and the check of this tracker (428 files, 1.8 MB) each within 5 s; the import within 10 s; `doc show decision-42` within `doc show` by path plus 20 ms; an append within `issue edit` plus 20 ms.

### Measured: the dry run, 2026-12-03

SHIP-282.9, on the installed binary (`shipfr-0.9.0-pre.1.tgz` packed from the dry run's branch, installed with npm into a temporary prefix), macOS, with other projects' test runs on the machine (load average 12 to 31). A temporary copy of this tracker (428 files: 366 tasks, 7 archived tasks, 7 milestones, 3 documents, 44 decisions and `config.yml`) into an empty project made with `project create SHIP`, a temporary `HOME` and `SHIPFR_HOME`, no service (each run in its own process, start-up included). `import backlog backlog --project SHIP --dry-run --json`, five rounds of five runs:

| Command | Median | Round medians |
| --- | --- | --- |
| `import backlog --dry-run --json` | 288 ms | 285, 290, 289, 288, 286 ms |

So the dry run is well within its 5 s budget. The check of the tracker and the import itself are measured by the tasks that build them.

### Examples

These are normative, kept byte-equal to the test fixtures in [packages/markdown/test/fixtures/format-v1-records/](../../packages/markdown/test/fixtures/format-v1-records/) by `packages/markdown/test/format-v1-records.test.ts`. The test also parses them and checks that the imported ones are what the mapping makes of the Backlog.md source, UIDs included.

**A dotted child.** `.shipfr/issues/ATL-42.1-send-the-sign-in-code-by-email.md` in Atlas: a child of ATL-42 in milestone `m-1`, linked to decision-3, with two appended notes:

<!-- fixture: format-v1-records/ATL-42.1-send-the-sign-in-code-by-email.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000421"
id: "ATL-42.1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Send the sign-in code by email"
status: todo
created_at: "2026-12-03T16:00:00Z"
type: task
parent_uid: "019b3fa1-2ce8-7000-8000-000000000042"
milestone_uid: "019b3fa1-2ce8-7000-8000-0000000000a1"
documents:
  - decisions/decision-3-send-sign-in-codes-through-one-email-provider.md
---

## Goal

The code reaches the inbox within a minute.

## Acceptance criteria

- [ ] AC-1 A code requested on the sign-in page arrives by email.

## Notes

2026-12-03 dana: The provider is settled in decision-3.

2026-12-04 ship-cl: Sent through the provider's test mode; real sends wait for the key.
````

**A milestone.** `.shipfr/milestones/m-1-email-sign-in.md`, made by `milestone create`:

<!-- fixture: format-v1-records/m-1-email-sign-in.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-0000000000a1"
id: "m-1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Email sign-in"
status: open
created_at: "2026-12-03T15:30:00Z"
due: "2026-12-20"
---

People sign in to Atlas with an email address and a one-time code. Done when ATL-42 and its subtasks are done.
````

**A decision.** `decisions/decision-3-send-sign-in-codes-through-one-email-provider.md`, made by `doc create decisions --series decision` and then accepted with `doc update decision-3 --status accepted`:

<!-- fixture: format-v1-records/decision-3-send-sign-in-codes-through-one-email-provider.md -->
````markdown
---
id: decision-3
title: "Send sign-in codes through one email provider"
date: "2026-12-03"
status: accepted
---

## Context

ATL-42 needs codes delivered within a minute, and the team has no mail server.

## Decision

Dana, 2026-12-03: "One transactional provider, chosen for delivery speed; no fallback provider yet."

## Consequences

ATL-42.1 sends through the provider's API. A second provider is a later decision.
````

**SHIP's workflow file**, `.shipfr/workflows/ship.md`:

<!-- fixture: format-v1-records/ship.md -->
````markdown
---
schema_version: 1
name: "ShipFR delivery"
description: "Backlog.md's five statuses plus Canceled, with M2's gates."
states:
  - slug: backlog
    label: "Backlog"
    category: backlog
    next: [todo, canceled]
  - slug: todo
    label: "To Do"
    category: unstarted
    next: [in_progress, backlog, canceled]
  - slug: in_progress
    label: "In Progress"
    category: started
    next: [review, todo, canceled]
    requires: [claim, prerequisites]
  - slug: review
    label: "Review"
    category: review
    next: [done, in_progress, canceled]
    requires: [acceptance_criteria, definition_of_done]
  - slug: done
    label: "Done"
    category: done
    next: [todo]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: [backlog]
---

The coordinator refines a task in To Do and an executor claims it to start; Review needs every acceptance criterion checked. Imported issues keep the states they had in Backlog.md, and archived tasks are Canceled.
````

**The imported project.** The descriptor after the import, with the origin, `config.yml`'s settings and the workflow the import set (the project was made by `project create SHIP`, ADR 0016):

<!-- fixture: format-v1-records/project.md -->
````markdown
---
schema_version: 1
uid: "019b4a2c-5f10-7000-8000-000000000001"
key: "SHIP"
name: "ShipFR"
created_at: "2026-12-03T16:00:00Z"
documentation:
  - key: docs
    path: docs
  - key: decisions
    path: decisions
workflow: ship.md
extensions:
  backlog:
    import:
      source_revision: "sha256:e655afd4052c990e7829bd039d05a4430bca59b853f1ebf5f40b782b141d3355"
      started_at: "2026-12-03T16:05:00Z"
      completed_at: "2026-12-03T16:05:07Z"
      tasks: 366
      archived_tasks: 7
      drafts: 0
      milestones: 7
      documents: 3
      decisions: 44
    config:
      project_name: "ShipFR"
      task_prefix: "SHIP"
      default_status: "To Do"
      statuses:
        - "Backlog"
        - "To Do"
        - "In Progress"
        - "Review"
        - "Done"
      labels:
        - "projects"
        - "issues"
        - "workflow"
        - "planning"
        - "docs"
        - "search"
        - "agents"
        - "coordination"
        - "cli"
        - "mcp"
        - "web-ui"
        - "import-export"
        - "integrations"
        - "security"
        - "reliability"
        - "server"
        - "release"
        - "later"
        - "not-planned"
---

ShipFR's own tracker and knowledge base.
````

**An imported issue.** The Backlog.md source, `tasks/ship-13.7 - Prove-ShipFR-works-with-the-network-off-and-script-the-M1-journey.md`, abridged: the lists and sections are shortened, and a `## Open points` heading is added to the plan to show the demotion:

<!-- fixture: format-v1-records/backlog-ship-13.7.md -->
````markdown
---
id: SHIP-13.7
title: Prove ShipFR works with the network off, and script the M1 journey
status: Done
assignee:
  - ship-cl5
created_date: '2026-12-02T11:40:56Z'
updated_date: '2026-12-02T20:38:48Z'
labels:
  - release
  - test
milestone: m-0
dependencies:
  - SHIP-13.6
references:
  - decision-33
documentation:
  - doc-3
modified_files:
  - .github/workflows/release.yml
  - apps/shipfr/scripts/journey.ts
  - docs/m1-journey.md
parent_task_id: SHIP-13
type: feature
ordinal: 293000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A check that runs the installed package with outbound network denied, so works offline and no hidden requests are proven, not assumed.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 release:smoke runs its whole journey with outbound network denied except loopback (macOS sandbox-exec locally) and passes
- [x] #2 A test proves no code path makes an outbound request
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
ship-cl5, 2026-12-03. Building at once (decision-34). Branch test/ship-13.7-offline-journey.

## Open points

1. Linux (Release workflow) network denial. A (recommended, taking it): try `unshare -rn`.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-03 ship-cord-4: started early, in parallel (decision-34), against main 44f5518.

2026-12-03 ship-cl5: in Review. PR 40, branch test/ship-13.7-offline-journey, commit 70577a5.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
release:smoke now re-runs itself with outbound network denied except loopback and proves the denial first.
<!-- SECTION:FINAL_SUMMARY:END -->
````

What the import writes, `.shipfr/issues/SHIP-13.7-prove-shipfr-works-with-the-network-off-and-script.md`. Its UID is the UUIDv5 of `task:SHIP-13.7` in the project's UID, and `parent_uid`, `milestone_uid` and `blocked_by` are those of `task:SHIP-13`, `milestone:m-0` and `task:SHIP-13.6`. The assignee had no `@`, so no `extensions.backlog.assignee` is written. The file's modification time is 2026-12-02T20:38:48Z:

<!-- fixture: format-v1-records/SHIP-13.7-prove-shipfr-works-with-the-network-off-and-script.md -->
````markdown
---
schema_version: 1
uid: "c9c586c2-8dda-5f90-9e1f-73c7ce7bc128"
id: "SHIP-13.7"
project_uid: "019b4a2c-5f10-7000-8000-000000000001"
title: "Prove ShipFR works with the network off, and script the M1 journey"
status: done
created_at: "2026-12-02T11:40:56Z"
type: feature
assignee: "ship-cl5"
labels:
  - release
  - test
parent_uid: "5036aadd-7fd3-56a5-8f8e-137bccbf2ba4"
milestone_uid: "9c3839aa-0d33-5753-8e07-ddc8184c14c2"
blocked_by:
  - "1ee45219-b016-5d00-9a31-c53ed9a7a18f"
documents:
  - docs/doc-3-architecture-and-tech-stack.md
  - decisions/decision-33-the-m1-offline-run-uses-scripted-agents-with.md
extensions:
  backlog:
    updated_date: "2026-12-02T20:38:48Z"
    ordinal: 293000
    references:
      - "decision-33"
    documentation:
      - "doc-3"
    modified_files:
      - ".github/workflows/release.yml"
      - "apps/shipfr/scripts/journey.ts"
      - "docs/m1-journey.md"
---

## Description

A check that runs the installed package with outbound network denied, so works offline and no hidden requests are proven, not assumed.

## Acceptance Criteria
- [x] AC-1 release:smoke runs its whole journey with outbound network denied except loopback (macOS sandbox-exec locally) and passes
- [x] AC-2 A test proves no code path makes an outbound request

## Implementation Plan

ship-cl5, 2026-12-03. Building at once (decision-34). Branch test/ship-13.7-offline-journey.

### Open points

1. Linux (Release workflow) network denial. A (recommended, taking it): try `unshare -rn`.

## Implementation Notes

2026-12-03 ship-cord-4: started early, in parallel (decision-34), against main 44f5518.

2026-12-03 ship-cl5: in Review. PR 40, branch test/ship-13.7-offline-journey, commit 70577a5.

## Final Summary

release:smoke now re-runs itself with outbound network denied except loopback and proves the denial first.
````

**An imported milestone**, `.shipfr/milestones/m-0-m1-offline-delivery-loop.md`, still `open` until a person closes it:

<!-- fixture: format-v1-records/m-0-m1-offline-delivery-loop.md -->
````markdown
---
schema_version: 1
uid: "9c3839aa-0d33-5753-8e07-ddc8184c14c2"
id: "m-0"
project_uid: "019b4a2c-5f10-7000-8000-000000000001"
title: "M1 Offline delivery loop"
status: open
---

## Description

Two projects, one linked issue and wiki page, three clients. Pass offline, stale-write, single-claim and rebuild checks.
````

**An imported decision**, `decisions/decision-33-the-m1-offline-run-uses-scripted-agents-with.md` (abridged: Consequences and Alternatives left out). The date keeps its timestamp, and the marker lines are gone, with the blank lines around them kept:

<!-- fixture: format-v1-records/decision-33-the-m1-offline-run-uses-scripted-agents-with.md -->
````markdown
---
id: decision-33
title: "The M1 offline run uses scripted agents with networking off"
date: "2026-12-02T11:39:50Z"
status: accepted
---
## Context


SHIP-13 AC 3: the founder completes the doc-1 journey with networking disabled; a real coding agent needs the network.

## Decision

Founder, 2026-12-02: "Go with recommendation", answering the coordinator's eight questions on SHIP-12 and SHIP-13 (all A).
````

**An imported tracker document**, `docs/doc-3-architecture-and-tech-stack.md` (abridged):

<!-- fixture: format-v1-records/doc-3-architecture-and-tech-stack.md -->
````markdown
---
id: doc-3
title: "Architecture and tech stack"
extensions:
  backlog:
    type: "specification"
    created_date: "2026-11-29T08:03:54Z"
    updated_date: "2026-12-02T13:05:48Z"
---
## Status

Accepted direction for M1.
````

## Alternatives considered

| Topic | Option | Trade-off | Outcome |
| --- | --- | --- | --- |
| Child IDs | **Dotted, fixed at creation (`SHIP-282.2`)** | Keeps every imported ID and every commit message that names one; a moved child keeps an ID that names its first parent | **Chosen** (decision-41, point 2) |
| | Plain numbers, the parent only in `parent_uid` | No new ID form, but 90 imported IDs change and the links to them break | Rejected (decision-39 keeps the IDs) |
| | Renumber when the parent changes | IDs always say the parent, but a link breaks on every move | Rejected |
| Imported UIDs | **UUIDv5 of the Backlog.md ID** | The dry run shows the real UIDs, and an interrupted import resumes byte for byte; not time-ordered | **Chosen** (call 2) |
| | UUIDv7 at apply | ShipFR's usual form; a resume would need the plan stored somewhere | Rejected |
| Milestones | **Files in `.shipfr/milestones/`, pointed to by `milestone_uid`** | Reviewable in Git; one more kind of file | **Chosen** (ADR 0001 reserved them) |
| | A list in the descriptor | One file, but every milestone change edits the descriptor | Rejected |
| | Labels (`m-6`) | Nothing new, but no title, body, status or progress | Rejected (decision-39 lists milestones) |
| Milestone status | **`open` and `done`, set by a person** | Simple; closing is a decision | **Chosen** |
| | Derived from the issues | Never stale, but a milestone with no issues yet would be done | Rejected |
| Decisions | **Documents with a record `id`, in a `decisions` mount** | One kind of file for all knowledge; humans and agents read them where they live | **Chosen** (decision-41, point 3; decision-42) |
| | A new record kind in `.shipfr/decisions/` | Validated like issues, but hidden from the docs view and its links | Rejected |
| Writable mounts | **Every mount, unless `editable: false`** | Home projects need nothing more; a repo-local project can protect a mount | **Chosen** (call 1) |
| | Only mounts with `editable: true` | Safer by default, but every home project and ADR 0016's `create` must say it | Rejected |
| | Every mount, with no opt-out | SHIP-282.2's plan; no way to protect a README mount | Rejected |
| Document writes | **Create and update, revision-guarded** | Enough for decisions and the roadmap; a rename stays a hand edit | **Chosen** (M2.1 scope) |
| | Also delete and move | Moves would have to update every link (SHIP-163, M4) | Later |
| Plans, notes, summaries | **Body sections with append and set** | Readable in any editor, as in Backlog.md | **Chosen** (decision-41, point 6) |
| | Frontmatter keys | Easy to parse, unreadable for long text | Rejected |
| | Execution entries (ADR 0014) | Already attributed, but a plan exists before any execution, and a reviewer writes notes too | Rejected |
| Headings inside imported sections | **Move down one level** | A `##` section then holds its own headings; reversible | **Chosen** (call 6) |
| | Keep them | Byte for byte, but 57 tasks' sections would end early and appends would land mid-plan | Rejected |
| | End a section only at a known heading | No change to the text, but a section rule that depends on a list of names | Rejected |
| `updated_date` | **The file's modification time, and the extension** | Shown without a special rule until the first edit | **Chosen** (call 3) |
| | The index reads the extension | Same display, but the index interprets a namespace | Rejected |
| References | **Verbatim in the extension, plus derived `documents`** | Nothing to reverse; documents link at once | **Chosen** (call 5) |
| | Only the unmapped entries in the extension | Smaller, but the check must rebuild the original order | Rejected |
| The import's target | **An empty project, once, resumable** | Simple to reason about; a second run is refused, not merged | **Chosen** |
| | Merge into a project with issues | Re-runnable, but every conflict needs a rule | Rejected (one move, decision-39) |

## Consequences

What the maintainers will notice:

- **Subtasks keep their dotted IDs,** `SHIP-282.2` everywhere, and `issue create --parent SHIP-282` makes the next one. Moving a subtask to another parent keeps its ID.
- **Milestones have their own files and progress.** Imported milestones, M1 included, start open until someone closes them (SHIP-283.9 organizes the roadmap).
- **Decisions and the roadmap are documents** in `decisions/` and `docs/`, read by `doc show decision-42`, written by `doc create` and `doc update` from the CLI and MCP.
- **Plans and notes are sections in the issue,** appended with a date and a name, as the project writes them today.
- **The import** has a dry run, refuses a second run, resumes an interrupted one and proves nothing was lost. Backlog.md's markers, ordinals and file names don't survive, as listed.
- **In ShipFR's own workflow an agent claims before it starts,** and Review needs every criterion checked.
- **An older ShipFR can't use subtasks.** Upgrade every copy before the import.

For the next tasks:

- **SHIP-282.5** widens the ID form, ordering and allocation, adds `--parent`, `type` and the parent rules, and turns the fixtures' child into a golden test.
- **SHIP-282.6** adds milestone files, `milestone create`, `list`, `show` and `edit`, `issue edit --milestone`, and derived progress.
- **SHIP-282.7** adds document writes, `editable`, record IDs, `doc create --series` and `doc update`, with the boundary tests of ADR 0010 for writes.
- **SHIP-282.8** adds `issue section append` and `set`, and list filters.
- **SHIP-282.9 and SHIP-282.10** build the import from these tables, with the fixtures as their golden output and a synthetic Backlog.md project in the smoke (SHIP-282's AC 2).
- **Limits accepted for M2.1:** no delete or move of documents; body sections on issues only; a moved child keeps an ID that names its first parent; a v0.9 build can't use subtasks.

## 2026-12-03: Body sections and list filters as built (SHIP-282.8)

The decision stands; SHIP-282.8 refined the names, as [Issue body sections](#issue-body-sections) allowed, and added two rules:

- **One command, `issue note`,** in place of `issue section append` and `set`: `shipfr issue note <ref> [--section <name>] --body-file <path>|- [--set]`, appending unless `--set`, with `notes` as the default section. MCP's tool is `issue_section` (`mode` `append` or `set`), as proposed. Both are `issue.note` in the envelope.
- **Short names.** `plan`, `notes` and `summary` try ShipFR's heading, then Backlog.md's: `Plan` or `Implementation Plan`, `Notes` or `Implementation Notes`, `Summary` or `Final Summary`. A missing one is written as `## Plan`, `## Notes` or `## Summary`, ATL-42.1's form. So `issue note SHIP-13.7` appends to an imported task's Implementation Notes without naming it. Other names match as the rule above says.
- **Text that would move a section's end is refused:** a level-1 or level-2 heading outside fenced code (`invalid_input`, `details.reason` `heading_in_text`), or a fence it leaves open (`unclosed_fence`), each with `details.line`. Use `###` inside a section, as the import's demotion does (call 6).
- **MCP needs the revision for a set only,** as this record's revision rule says; an append without one is made on the file as read under the lock.
- **List filters:** `issue list` and `issue_list` take `label`, `assignee` and `type` lists beside `status`, `blocked`, `parent` and `milestone` (SHIP-282.6); each keeps an issue with any of its values, ignoring case, and every filter combines. The paging cursor is bound to all of them.

The rules as built: [packages/core/docs/sections.md](../../packages/core/docs/sections.md).

## 2026-12-04: The import and its check as built (SHIP-282.10)

The decision stands. SHIP-282.10 built `--apply` and `--verify` to the [repeat rules](#repeat-rules), with these refinements:

- **`--apply` needs `--source-revision`,** the revision the dry run printed; the dry run's last line is the whole command. A source whose revision is another is refused before anything is written: `conflict.source_changed` (`conflict`, exit 4), a code this record didn't list.
- **All or nothing, in both senses.** A failure in the run (an I/O error, a planned file that appears meanwhile) is undone before the command answers: the files it wrote are removed while they still have its bytes, the folders it made are removed when empty, and the descriptor gets its own bytes back. Only a process killed mid-way leaves `started_at` without `completed_at`, which the next `--apply` resumes as this record says. On a resume the descriptor already names the workflow, so the plan maps statuses through it and lists no workflow file.
- **The check is `import.differences`** (`validation_failed`, exit 5) when it finds any difference, with the check in `details.report`, so a script can tell a clean import from a lossy one by the exit code. It maps records back with the marker positions taken from the source. To make that exact, the plan keeps a source value in `extensions.backlog` whenever the mapping back would not give it: `parent_task_id`, `milestone` or `dependencies` written another way than the resolved link, and the status of archived tasks, drafts and any task whose state is labelled otherwise. The ADR's examples are unchanged.
- **One batch.** The service publishes one `project.edited` with `fields: ["import"]`, and its reconciler takes that as its own write of the whole project, so the file events of the imported files publish nothing more and the web app reads the project once. The watcher's stat check now judges a change younger than a file event's usual delay (1 s) at the next check, by the events heard meanwhile, so a burst of writes is not taken for dropped events. macOS can still deliver a large burst's events seconds late (measured below), and then the service logs its one line and checks every second for a minute, as [ADR 0006](0006-watching-project-files.md) says; it publishes nothing more.

The rules as built: [packages/core/docs/import.md](../../packages/core/docs/import.md).

### Measured: the import and the check, 2026-12-04

SHIP-282.10, on the installed binary (`shipfr-0.9.0-pre.1.tgz` packed from the branch in a fresh clone, installed with npm into a temporary prefix), macOS, other projects' runs on the machine (load average 3 to 6). A temporary copy of this tracker (430 files: 366 tasks, 7 archived tasks, 7 milestones, 4 documents, 45 decisions and `config.yml`) into an empty project made with `project create SHIP`, a temporary `HOME` and `SHIPFR_HOME`, no service, three rounds:

| Command | Rounds | Result |
| --- | --- | --- |
| `import backlog --dry-run --json` | 0.35, 0.31, 0.31 s | 430 files planned, none invalid |
| `import backlog --apply --json` | 7.77, 8.10, 7.55 s | 373 issues, 7 milestones, 4 documents, 45 decisions and the workflow file written |
| `import backlog --verify --json` | 0.29, 0.29, 0.29 s | 0 differences for every task, milestone, document and decision |

So the import is within its 10 s budget and the check within 5 s. Most of the import's time is one fsync per file and per journal entry. The source was not written: the copy's SHA-256 list was the same before and after a run, and the copy equalled the tracker after the last round. Through a running service, the import took 8.5 to 9.7 s, published one change, and the service logged none or one `a change came with no file event` line across three runs. On the same machine, `fs.watch` delivered the events of 430 fsynced files written in a row with a median delay of 0.6 s, a 90th percentile of 2.7 s and one never delivered.

## 2026-12-04: Imported ordinals stay unused (SHIP-289.1)

[ADR 0018](0018-manual-order.md) gives ShipFR a manual order, and imported issues start with no rank (5-A, decided by the maintainers under decision-46): Backlog.md's `ordinal` stays under `extensions.backlog`, unused, as call 8 says, and an imported issue sorts at its readable number until `issue rank` moves it.

## 2026-12-04: Backlog.md 1.57 folders (SHIP-290)

The decision stands. A dry run on copies of two other Backlog.md 1.57 projects refused 153 and 96 records (decision-47), so the reader and the mapping take four more forms. Everything new goes in the `backlog` namespace this record already defines; file format v1 is unchanged.

- **The config beside the folder.** Backlog.md 1.57 keeps its settings in `backlog.config.yml` at the project's root, beside `backlog/`, and reads it before `backlog/config.yml`. The import does the same. Given the backlog folder, it reads `backlog.config.yml` from the folder's parent when there is one, and `config.yml` inside otherwise. The file is part of the source's revision as `../backlog.config.yml`, so a folder with `config.yml` keeps its revision. Given the project's root, it reads the folder `backlog_directory` names. A backlog folder that `backlog.config.yml` doesn't name is `import.source_invalid`. The report's `source.config` names the file.
- **MoSCoW priorities (decision-47 2-A).** Ignoring case, Must becomes `high`, Should `medium`, Could `low`, and Later no `priority`. The value as written stays in `extensions.backlog.priority`, the new lossy item `priority`. The check maps it back while `priority` still says what the import made of it.
- **A level-1 heading inside a section** no longer refuses the record (amends [call 6](#calls-made-in-this-draft)). In each section that holds one, every heading moves down two levels instead of one: `# Plan` becomes `### Plan` and `## Step` becomes `#### Step`. So the section's `##` heading stays the only one that ends it, and the levels keep their order. The issue lists those sections by marker name in `extensions.backlog.headings_down_two` (`[PLAN]`), and the check moves them back up two. A heading that would pass level 6 still refuses the record: level 6 anywhere, or level 5 in a section that moves down two.
- **The project-wide Definition of Done.** The config's `definition_of_done` is a sixth kept setting in `extensions.backlog.config`, and the check compares it. When the import writes the workflow file, the list is also the workflow's `definition_of_done` ([ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md)), which ShipFR copies into new issues as Backlog.md does. A project with its own workflow keeps the list only in the extension: the person who wrote that workflow copies it in. The dry run's `fields` say where the list went.

Out of scope here: the `docs` and `decisions` mounts and a workflow with every status (such as Ready) are still set up before the import. SHIP-291 designs the general import architecture this reader will sit on.

The rules as built: [packages/core/docs/import.md](../../packages/core/docs/import.md#where-the-config-is).

## 2026-12-06: The plan's revision (ADR 0026)

[ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#the-plans-revision) derives a revision from the plan section (`## Plan`, else `## Implementation Plan`): the SHA-256 of its text, line endings read as LF and blank lines around it left out. Issue reads carry it, and a section write's answer gives it after the write; nothing about how sections are found or written changes.

## 2026-12-09: Setting a section, and a milestone's body, need the revision (ADR 0035)

Setting a body section replaces every line of it, so a set (`issue note --set`, `editIssue` with `section` and `mode: "set"`) needs `expected_revision` on every surface, as MCP's `issue_section` already required ([ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)). `issue note` takes `--expected-revision` for it. A milestone's whole body (`editMilestone` with `body`, `milestone edit --body-file`) needs it too. Without it the write is `invalid_input`, `details.reason: "revision_required"`, and the hint names the command that gives the revision: `shipfr issue show <id>` for an issue, `shipfr milestone show <ref>` for a milestone. Appending is unchanged: it is made on the file as read under the project lock.

## 2026-12-25: Milestones keep a manual order (SHIP-347.1)

"No order key. Milestones list by ID" above no longer holds. A milestone may have a `rank`, set by `shipfr milestone rank` or MCP's `milestone_rank`, and milestones list in that order; one never ranked sorts at the number in its ID. The rules are [ADR 0018](0018-manual-order.md#2026-12-25-milestones-keep-a-manual-order-ship-3471)'s.

## 2026-12-26: An entry keeps its first block, and an open code block is refused (SHIP-541)

The entry `<date> <who>: <text>` above took the start of its line from the text. A code block there came apart: its closing fence opened a new block, which hid every section after it, the acceptance criteria among them.

- **An entry whose text starts with a block** (a code fence, a heading, a list, a quote, a table, a rule, indented code, an HTML block, a link or footnote definition) is `<date> <who>:` on a line of its own, a blank line, and the text. Any other entry is written as before.
- **A section that a never closed code block runs through** can't be appended to or set, and neither can one that isn't found outside the block: `invalid_input` with `details.reason` `unclosed_fence` and the fence's line, as [`doc append`](0027-connected-documents.md#append-under-a-heading) answers. A set would have replaced every line to the end of the file.
- **A new issue's criteria** and an imported issue's are refused the same way when the body given would hide them.

The file format is unchanged: an entry is free Markdown, and nothing reads its date line. The rules as built: [packages/core/docs/sections.md](../../packages/core/docs/sections.md).

## 2026-12-26: Finished tasks, and what the import doesn't read (SHIP-582)

The mapping above left out one folder of tasks and said nothing of what it didn't read, so a check could find no difference while records were missing. As built since:

- **`completed/` is read,** in `tasks/`'s way. Backlog.md moves a task of its last status there (`task archive`, `cleanup`) without changing the file. Each becomes an issue with its own status, dates, fields and links; it is not Canceled, as an archived one is, and nothing is flagged in the extension. The folder is a lossy item, `completed`, which names each of its tasks that is not finished by its status.
- **One ID in `tasks/` and `completed/`** refuses both records (`import.duplicate_id`), naming the other file.
- **Whatever else the folder holds is named** in `source.skipped` of the dry run, the import and the check, with why and how many Markdown files it holds. That includes `archive/docs/` and `archive/decisions/`, which Backlog.md 2 writes and this mapping has no place for: move a file of theirs to `docs/` or `decisions/` to import it.
- **Zero differences still prove that nothing was lost:** each entry left out that holds Markdown, or may, is a difference of the check (`kind` `file`).
- **A record whose name ends in `.MD`** is read as one, in any folder.
- **The source's revision** covers `completed/`, so a folder with files there has another revision than before; one without keeps its revision. The check takes the revision without `completed/` for the same source, so in a project imported earlier it names the tasks left out and doesn't say that the source changed.

## 2026-12-26: The finished tasks an earlier import left out (SHIP-582)

The import runs once, so a project imported before `completed/` was read had no way to get those tasks. `--completed` is that way, and the one exception to running once. As built:

- **Only `completed/`.** No import before read that folder, so none of its tasks can have been removed from the project on purpose. For any other missing record that can't be known, so this is no general top-up.
- **The reason ends with the fix.** Once the recorded revision covers `completed/`, the command is refused (`conflict.already_imported`): a task that isn't there was removed. When the source changed since the import, the recorded revision fits neither form, and the dry run says so before it lists anything.
- **It writes new issue files only.** No existing issue is edited or renumbered, and the descriptor keeps the origin of the import, so the file format doesn't change. A link from an existing issue to an added task is reported with the command that makes it.
- **An added task keeps its number,** or takes the next free one when an issue has it.
- **An ID in `completed/` and in another folder** is named with both files and not brought in. Both records would have one UID (call 2), so the check doesn't take the other's issue for it.
- **A killed run is finished by the same command,** and leaves the same files and times as one that wasn't killed.
- **An older service that still runs isn't asked.** It would leave the tasks out and find nothing missing. So the dry run, the import and the check all need a service of API 1.4, and the CLI runs them itself beside an older one ([ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#2026-12-26-clients-agree-by-api-version-and-a-migration-only-adds-ship-421)).
- **A limit:** the project doesn't record this run, so a task added this way and removed later is listed again. The dry run says so when some of the tasks are there already.

## 2026-12-28: Setting a section writes only the lines that differ (SHIP-429)

The "Set a section" row above no longer holds as written: a set replaced every line after the heading, with its line endings and the blank lines around the text. Now it writes the lines of the text that differ, as a description's edit does ([ADR 0020](0020-browser-writes.md#2026-12-27-the-browser-edits-an-issues-description-ship-427)), since people write these sections on the issue page too.

- **Every other line keeps its bytes,** its line ending with it, and the blank lines around the text stay as they are. So a set over a text right under its heading adds no blank line there.
- **A section without text,** or none at all, is written as before.
- **Unchanged:** the revision a set needs, what is refused, the answer's shape, and a set of the same text, which writes nothing. The plan's revision is still the one of its text in the file, so an approval ends when the text changes and only then.

## 2026-12-28: The CLI never fills in the revision of a text that must have been read (SHIP-716)

"Guarded by the revision" above let the CLI read the revision itself, a moment before the write, and send it as the one the caller read. The check then always passed: `doc update --body-file` replaced what somebody had saved since the caller read the document. [ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9) had ended that for an issue's, milestone's, epic's, cycle's, release's and view's body. Now it holds for every command that speaks for a text its caller has read:

| Command | Off a terminal, or with `--json` | In a terminal |
| --- | --- | --- |
| `doc update --body-file`, with or without keys | Needs `--expected-revision` | Needs `--expected-revision` |
| `doc review` | Needs `--expected-revision` | The same, or a typed yes after the document's title, path and last change are shown |
| `request answer`, `request withdraw` | Need `--expected-revision`, the API's `request_revision` | The request is shown, and a typed yes sends the revision shown |

- **The refusal** is `invalid_input` with `details.reason: "revision_required"`, as an issue's body gives, before anything is read or written. Its hint gives the show command and the same command with the option, and never the revision: nobody can paste one of a text they haven't read.
- **A review is the same fault.** It records the body's revision as read, and hides the "changed since review" that an edit in between should show.
- **In a terminal a revision given for a request is checked against the one shown.** Another is refused as stale, and nothing is asked.
- **Unchanged:** a change of keys alone, `doc archive`, `doc unarchive` and `doc append`, which splice and so lose no text, read the revision when none is given. The API, MCP, HTTP and the file format asked for the revision before and are as they were, so a session of an older release goes on as it did.
- **A script that sent no revision** is refused with exit 2 and told what to add. Filling it in with a warning was the alternative: the text would be gone by the time anybody read the warning.

## 2026-12-28: The Backlog.md import follows no link out of the folder (SHIP-511)

The import never read a file through a symbolic link, but listed a folder of records that was one, wherever it led. Now:

- **A folder of records that leads out of the Backlog.md folder** (`docs`, `tasks`, `archive`, or one a chain of links ends outside) stops the dry run and the import, as a linked file does. Both name the link, where it leads and what to do.
- **`docs` linked to `../docs` leads out too,** also when the project's root is given: the plan is the same from either folder. The way on is to put the folder itself in the link's place.
- **A link that stays inside the folder** is read, as before.
- **Given the project's root,** the backlog folder must be inside it: a link out of it, or a `backlog_directory` such as `../other/backlog`, is refused (`import.source_invalid`).
- **The folder the person names** may be reached through a link: that is their own word.
- **A file that can't be found by the name its folder lists,** which on Linux is a name that isn't UTF-8, is a refused record. It was left out without a word.
