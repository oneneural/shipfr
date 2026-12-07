# ADR 0012: Workflows, acceptance criteria and blocks in file format v1

- **Status:** Accepted, 2026-12-03 (answers 2 to 5 A, with this draft's call 1)
- **Date:** 2026-12-03
- **Task:** SHIP-271.1, in the Follow the workflow slice (SHIP-271); the format for SHIP-79 to SHIP-84, SHIP-103 and SHIP-106
- **Deciders:** the maintainers

## Summary

A project follows a **workflow**: the states its issues move through, the moves allowed between them, and what a move needs. ShipFR ships two presets, `simple` and `software`. A project can also have its own workflow file in `.shipfr/workflows/`. Issues carry **acceptance criteria** and the project's **Definition of Done** as task lists in their body, with stable IDs. An issue can be **blocked** with a type, a note, an owner and a next action, and it keeps its state while blocked. Everything stays in file format v1 ([ADR 0001](0001-file-format-v1.md)): `schema_version` stays 1.

- **The descriptor's `workflow` key** (reserved by ADR 0001) names a preset or a file. Without it, a project uses `simple` and behaves as in v0.5.0.
- **A state** has a slug, a label and one of six fixed **categories** (`backlog`, `unstarted`, `started`, `review`, `done`, `canceled`). It lists the states it may move to and what entering it **requires**: the caller's live claim, done prerequisites, checked criteria, checked Definition of Done.
- **An issue's `status`** holds a state's slug, as in v1. Only the allowed values change: they are now the project's states.
- **Criteria** are items like `- [ ] AC-1 text` under `## Acceptance criteria`, and `- [x] DOD-2 text` under `## Definition of Done`. Checking one changes one character. A removed item keeps its line and its number, with its text struck through.
- **Blocked** keeps v1's `blocked` and `blocked_reason` and adds `blocked_type`, `blocked_owner` and `blocked_next_action`. Only the claim holder changes them on a claimed issue (decision-28).
- **A refused move** lists every reason (`workflow.transition_refused`), and a check-only move returns the same reasons without writing.
- **Nothing in a workflow file runs.** ShipFR reads it as data and never executes, opens or fetches anything it names (SHIP-106).

### Calls made in this draft

Each of these needs review; accepting this record confirms them.

1. **The default is `simple`, and `simple` has no gates.** This is how a project without a `workflow` key behaves as in v0.5.0. The M2 plan's 4-A also gates In Progress on the claim in `simple`. That gate would refuse a person's `issue edit --status in_progress` that v0.5.0 accepts. See [question 4](#choices-that-waited-for-the-maintainers).
2. **Gates belong to the state being entered** (`requires`), not to each pair of states. Moving back into a gated state (Validation to Review) checks the gate again.
3. **A workflow file is named by its file name,** `workflow: delivery.md`. Preset names never end in `.md`, so the two never collide.
4. **The presets have no Definition of Done.** A project that wants one writes its own workflow file.
5. **Removing a criterion strikes its text through** and keeps its ID (`- [ ] AC-3 ~~text~~`), so a number is never reused by ShipFR.
6. **An item without an ID is a note, not a warning.** v1 issues already hold ID-less task lists under `## Acceptance criteria` (ADR 0001's own example). They count toward gates by their checked state.
7. **ShipFR never writes a workflow file in M2.** People write them. `workflow use` changes only the descriptor.

## Context

The Follow the workflow slice (SHIP-271) makes issues move only along a project's workflow, says exactly what a refused move is missing, and adds acceptance criteria, Definition of Done and blocks. Before any code writes these, the format has to be fixed, as ADR 0001 fixed v1 before the Read slice wrote an issue. ADR 0001 reserved the descriptor's `workflow` key and `.shipfr/workflows/`, fixed the statuses at `todo`, `in_progress`, `review` and `done`, gave the body no meaning, and said acceptance criteria and Definition of Done "arrive with the M2 workflows".

The inputs are the product brief (sections 9.1 to 9.4, 9.6, 9.8, 10.2, 10.4 and 19.4), the M2 plan's slice 1 and its questions 2 to 5, decision-28 (a live claim protects the issue's execution state), [ADR 0009](0009-claims-are-leases-in-the-runtime-store.md) (claims and the fence), and the editing profile of `@shipfr/markdown`.

## Decision

### Layout

| Path | Holds |
| --- | --- |
| `<project>/.shipfr/workflows/<name>.md` | One workflow file per workflow. Directly in the folder; subfolders are reserved |

A project may hold several workflow files. Only the one the descriptor names is read. The rest are ignored.

### The descriptor's `workflow` key

| Value | Meaning |
| --- | --- |
| Omitted or `null` | The `simple` preset |
| `simple` or `software` | That preset, built into ShipFR |
| `<name>.md` | The file `.shipfr/workflows/<name>.md`, where `<name>` is a lowercase letter, then lowercase letters, digits and hyphens, at most 64 characters in all |

Any other value, a file that is missing or unreadable, or a file with an error makes the project's workflow **invalid**. That is the error `workflow.invalid` on the project, not on the descriptor, so the descriptor stays valid and writable. While the workflow is invalid:

- Reads work as before, and an issue's `status` is checked only for its form.
- Every write to an issue is refused with `workflow.invalid`.
- Descriptor writes (`workflow use`, `doc mount`) still work, so ShipFR itself can repair the project.

Like issues and documents, the workflow file is read from the registered checkout ([ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)).

### Workflow files

A workflow file is UTF-8 text in the same structure as every v1 file: YAML frontmatter, then a free Markdown body for people, which ShipFR shows and never parses.

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `name` | yes | Non-empty string without line breaks |
| `description` | no | String |
| `states` | yes | List of 1 to 32 state mappings, in workflow order |
| `definition_of_done` | no | List of non-empty strings without line breaks. Copied into new issues ([Definition of Done](#definition-of-done)) |
| `extensions` | no | Mapping of namespaces, as in ADR 0001 |

Each state is a mapping:

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `slug` | yes | 1 to 32 characters: a lowercase letter, then lowercase letters, digits and `_` (`in_progress`). Unique in the file. `any` is not a slug |
| `label` | yes | Non-empty string without line breaks, unique in the file ignoring case. Clients show it |
| `category` | yes | `backlog`, `unstarted`, `started`, `review`, `done` or `canceled` |
| `next` | yes | `any`, or a list of other states' slugs: the states an issue may move to from here. An empty list means an issue in this state can't move on |
| `requires` | no | List of [gates](#gates), each once: what an issue needs to enter this state |

- **At least one state is in the `done` category.** Otherwise there is no way to tell when a prerequisite is finished.
- **The first state is where a new issue starts** when `issue create` gets no status.
- **The order of `states` is the workflow order.** Lists, boards and filters use it.
- **Reserved, preserved and not interpreted in M2:** `checks`, `approvals` and `evidence`, at the top level and in a state (M4).
- **Unknown keys,** at the top level or in a state, are kept and reported as the note `metadata.unknown_key`, as in ADR 0001.
- **Nothing runs.** A key that looks like a hook or a command (`on_enter: "npm test"`) is an unknown key like any other: ShipFR never executes, opens or fetches what a workflow file names. A repository's workflow is data, whoever wrote it (brief section 19.4, SHIP-106).
- **A rule break** (a missing key, a wrong type, a slug in `next` that names no state, a duplicate slug or label, no `done` state, an unknown gate) is an error with the `validation.*` codes of ADR 0001, and its message names the state. The file is then invalid, and so is the project's workflow.

### Categories

A category is a state's fixed meaning. Lists and the browser use the label. Rules use only the category, so a project can rename and add states without breaking them.

| Category | Means | Used by |
| --- | --- | --- |
| `backlog` | Captured, not yet ready to start | Hidden from ready work (slice 2) |
| `unstarted` | Ready to start | Ready work (slice 2) |
| `started` | Being worked on | |
| `review` | A result is being reviewed or validated | |
| `done` | Finished | A prerequisite in this category is no longer open |
| `canceled` | Won't be done | A prerequisite in this category is no longer open |

### The presets

Built into ShipFR, not written to the project. Their slugs and categories never change in a later version; any other change to a preset needs a new ADR.

**`simple`**, the default: v1's four states plus Canceled. Any state may move to any other state, and no state has gates.

| Slug | Label | Category | Next | Requires |
| --- | --- | --- | --- | --- |
| `todo` | To Do | `unstarted` | any | |
| `in_progress` | In Progress | `started` | any | |
| `review` | Review | `review` | any | |
| `done` | Done | `done` | any | |
| `canceled` | Canceled | `canceled` | any | |

**`software`**, the brief's eight states (section 9.1) with the gates of answer 4-A:

| Slug | Label | Category | Next | Requires |
| --- | --- | --- | --- | --- |
| `triage` | Triage | `backlog` | `specification`, `ready`, `canceled` | |
| `specification` | Specification | `backlog` | `ready`, `triage`, `canceled` | |
| `ready` | Ready | `unstarted` | `in_progress`, `specification`, `canceled` | |
| `in_progress` | In Progress | `started` | `review`, `ready`, `canceled` | `claim`, `prerequisites` |
| `review` | Review | `review` | `validation`, `in_progress`, `canceled` | `acceptance_criteria`, `definition_of_done` |
| `validation` | Validation | `review` | `done`, `in_progress`, `canceled` | |
| `done` | Done | `done` | `ready` | |
| `canceled` | Canceled | `canceled` | `triage` | |

Validation to Done needs nothing more in M2: approvals and evidence arrive in M4. Neither preset has a Definition of Done.

### Status

- **`status` holds a state's slug,** as in v1. It must name a state of the project's workflow. Any other value is `validation.bad_value`: the issue is invalid, and its message lists the states. While the workflow is invalid, only the form is checked.
- **Clients show the state's label.** The `simple` labels are v1's (To Do, In Progress, Review, Done), so nothing changes on screen.
- **Changing a project's workflow changes no issue file.** An issue whose state isn't in the new workflow is invalid until it is moved, and `workflow use` refuses to switch while any would be (SHIP-79 to SHIP-81).

### Moves and gates

A **move** sets an issue's `status`: `issue move`, `issue edit --status`, MCP and the HTTP API all go through one rule in core. It is allowed when both hold:

1. **The transition:** the target is in the current state's `next`, or `next` is `any`. Moving to the current state changes nothing and checks nothing.
2. **The gates:** each gate in the target state's `requires` holds.

#### Gates

| Gate | Holds when |
| --- | --- |
| `claim` | The caller holds the issue's live claim ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md)) |
| `prerequisites` | Every `blocked_by` entry names an issue whose state is in the `done` or `canceled` category. An entry that names no issue counts as open |
| `acceptance_criteria` | Every item of the issue's acceptance criteria, removed ones aside, is checked. An issue with none passes |
| `definition_of_done` | The same for its Definition of Done items |

- **Order:** a move runs decision-28's fence first, as every status change does today: someone else's live claim is `conflict.claim_held`, and the caller's lapsed claim is `conflict.claim_lost`. The revision check comes next. Then the transition and the gates run, on the file as it is under the project lock.
- **A refused move writes nothing.** It is `workflow.transition_refused` with `details.from`, `details.to` and `details.reasons`. `reasons` lists **every** reason, not the first one. Each reason has a `code` (`transition` or the gate's name), a `message` for a person, and the facts an agent needs: the criterion's ID, or the prerequisite's ID and state. Examples of messages: "AC-2 is not checked", "Moving to In Progress needs your live claim", "ATL-31 is In Progress".
- **Check only:** the same rule with `--check` (CLI) or `check: true` (MCP) returns the same reasons, or none, and writes nothing.
- **Creating an issue in a state** runs that state's gates against the new issue. A new issue has no claim, so `software` refuses `issue create --status in_progress`.
- **Blocked doesn't stop a move.** Being blocked is a separate fact (brief section 9.3). Ready work leaves blocked issues out (slice 2).
- **A person's override:** the CLI's `--override --reason <text>` skips the transition and the gates. It never skips the claim fence, the revision check or the file's validity. The reason and the actor are in the result and in the service's event, not in the issue file. MCP has no override. The HTTP API takes one only because the CLI goes through it. This is a recorded convenience, not a boundary: a local agent with a shell can run the CLI too, and the owner controls the files anyway (brief section 9.8).

### Acceptance criteria and Definition of Done

Both live in the issue's body, where a person reads them, as task lists under two headings.

**Sections.** A section starts at a line, outside fenced code, that is a level-2 ATX heading (`## ` at the start of the line, optional closing `#` characters) whose text, trimmed, is `Acceptance criteria` or `Definition of Done`, ignoring case. It runs to the next level-1 or level-2 ATX heading outside fenced code, or to the end of the body. When the same heading appears twice, both sections count, and ShipFR adds items to the first.

**Items.** An item is a line in a section, outside fenced code, that starts at column 0 with `-`, `*` or `+`, one space, then `[ ]`, `[x]` or `[X]` and one space. An indented line, such as a nested list, belongs to the item above it and is not an item of its own. Other lines in a section (paragraphs, plain bullets) are kept and mean nothing.

| Part | Rule |
| --- | --- |
| ID | Right after the box: `AC-<n>` in Acceptance criteria and `DOD-<n>` in Definition of Done, where `<n>` is a positive integer without leading zeros, followed by a space (or by `:` and a space). The ID is stable: ShipFR never renumbers an item |
| Text | The rest of the line, trimmed, non-empty. Only the first line is the item's text |
| Checked | `[x]` or `[X]`. Checked is self-reported: it is not evidence that a test passed (brief section 9.6) |
| Removed | Text wrapped in `~~` (`- [ ] AC-3 ~~The link expires after seven days.~~`). A removed item keeps its ID, doesn't count toward gates or progress, and can't be checked |

- **Progress** is derived per section: checked items out of items that aren't removed (`1/3`). It is never stored.
- **An item without a valid ID,** or with the other section's prefix, is the note `criteria.missing_id`. It still counts toward gates and progress by its checked state. Commands can't name it, and ShipFR never gives it an ID on its own.
- **Two items with the same ID** in one issue are the warning `criteria.duplicate_id`. A command naming that ID is refused (`not_found.criterion`, reason `duplicate`) until a person fixes it by hand.

**Writes.** Each one splices the body like any other edit: one write, under the project lock, revision-checked and idempotent. `@shipfr/markdown` gains line edits in the body for these writes (SHIP-84). Today it can only replace the whole body.

| Write | Bytes changed |
| --- | --- |
| Check, uncheck | The one character between the brackets: `x` to check, a space to uncheck |
| Add | One new line, `- [ ] AC-<n> <text>` with the file's newline, after the section's last item, or after its heading and one blank line when it has none. `<n>` is one more than the highest number in that section's items, removed ones included. With no section yet, ShipFR adds the heading and the item at the end of the body, putting Acceptance criteria before an existing Definition of Done |
| Remove | `~~` before and after the item's text. The box is kept |

Deleting an item's line by hand is allowed. If it held the highest number, that number can be given again: the same known limit as issue numbers in ADR 0001.

**The fence.** On a claimed issue, only the live claim holder may check or uncheck an item. That holds whether it is done by a command or by a body edit that changes an item's checked state. Adding and removing items stays open to anyone, under the revision check, like the rest of the body (decision-28).

#### Definition of Done

When `issue create` makes an issue in a project whose workflow has `definition_of_done`, the new body ends with a Definition of Done section: one unchecked item per entry, in order, numbered `DOD-1` up. A later change to the workflow's list changes no existing issue.

### Blocked

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `blocked` | no | Boolean, as in v1. Omitted or null means `false` |
| `blocked_type` | no | `prerequisite`, `decision`, `environment`, `external` or `conflict` (brief section 9.3) |
| `blocked_reason` | no | String: the note saying why, as in v1 |
| `blocked_owner` | no | Non-empty string without line breaks: who acts next, a person or an agent, in the form of `assignee` |
| `blocked_next_action` | no | Non-empty string without line breaks: what unblocks the issue |

- **Blocking keeps the state.** `issue block` sets `blocked: true` and the keys it is given. Keys the file lacks are inserted before the closing `---` in the table's order. It never touches `status`.
- **Unblocking clears.** `issue unblock` writes `blocked: false`, and `null` in place of each other key that has a value. As in v1, ShipFR never deletes a line.
- **Not blocked means no details.** While `blocked` is false, the other four keys have no meaning and are not shown.
- **v1 files stay valid.** A blocked issue without `blocked_type` (ADR 0001's example) is shown with the type unspecified. A value outside the five types is `validation.bad_value`.
- **The fence covers all five keys** on a claimed issue (decision-28 named `blocked` and `blocked_reason`; this record adds the other three).

### A project without a `workflow` key

It behaves as in v0.5.0. Every file v0.5.0 accepts is accepted with the same meaning, and every v0.5.0 command allows, refuses and writes the same as before:

- The same four statuses with the same labels, any status to any status, no gates, only decision-28's fence.
- New issues start in `todo`.
- Nothing in the body gates a move.

The additions are visible but refuse nothing that v0.5.0 allowed: `canceled` becomes a valid status, `issue show` lists criteria with their progress (and a `criteria.missing_id` note for each ID-less item), and the new blocked keys can be set.

### Versioning: `schema_version` stays 1

ADR 0001 lets a later version give meaning to a reserved key without a new `schema_version` when a v1 reader that ignores the key can't misread or damage the file. This record extends that test to what it adds, and each addition passes:

- **New status values:** an older ShipFR marks the issue invalid and never writes it.
- **New keys** (`blocked_type`, `blocked_owner`, `blocked_next_action`): ShipFR owns the top-level key namespace, so an older ShipFR keeps them byte for byte as unknown keys.
- **Body sections:** an older ShipFR keeps them as body text.

The one place an older reader acts on a newer project without knowing it is described below, and it is accepted under answer 3-A.

### What a v0.5 build does with these files

The v0.5.0-pre.1 build (`node apps/shipfr/dist/bin.js`, main at `15a53ac`) was run on 2026-12-03 in a new temporary folder with its own `HOME`, on a project whose descriptor said `workflow: delivery.md` and which held the examples below plus an issue with `status: triage`. The folder was removed afterwards.

| File | What v0.5 did |
| --- | --- |
| The descriptor's `workflow` | Kept and not reported (reserved). `project show`: State ok |
| `.shipfr/workflows/delivery.md` | Never read (reserved folder); unchanged |
| An issue with `status: triage` | Listed as invalid: `validation.bad_value`, "must be one of todo, in_progress, review, done". `issue edit --status todo` refused with `validation.failed`, exit 5, nothing written |
| The blocked example | Shown blocked with its `blocked_reason`. `blocked_type`, `blocked_owner` and `blocked_next_action` each a `metadata.unknown_key` note, kept |
| The criteria example | Body shown as text. `issue edit ATL-44 --status review` **succeeded**, with AC-2 unchecked: only the status line changed |
| `issue create` | Wrote `status: todo`, which the `delivery.md` workflow doesn't have |
| `shipfr workflow show` | `Unknown command 'workflow'` (`invalid_input`), exit 2 |

So a v0.5 build never damages a v0.6 file: it keeps every new key, value and section, and never writes an issue in a state it doesn't know. But it **ignores the workflow**. It moves an issue among the four v1 statuses without transitions or gates, and it creates issues in `todo` whatever the workflow says. A v0.6 build then reads the first as an ordinary move and the second as an invalid issue (`validation.bad_value`) to fix by hand. This is the same trust as a hand edit. The remedy is to upgrade every copy: ShipFR installs as one file ([ADR 0002](0002-ship-shipfr-as-one-bundled-file.md)), and a service of another version already warns (`service.version_mismatch`).

### Diagnostics and errors

Proposed names, in the style of ADR 0001. The tasks that build them add them to `@shipfr/contracts`, where they become final.

**Diagnostics:**

| Code | Severity | On | When |
| --- | --- | --- | --- |
| `workflow.invalid` | error | project | The descriptor's `workflow` names no preset, has a bad form, or names a workflow file that is missing, unreadable or has an error. Every issue write is refused until it is fixed |
| `validation.missing_key`, `validation.wrong_type`, `validation.bad_value` | error | workflow file | A rule of [workflow files](#workflow-files) is broken. The message names the state |
| `validation.bad_value` | error | issue | `status` is not a state of the workflow, or `blocked_type` is not one of the five types. As in ADR 0001 |
| `criteria.duplicate_id` | warning | issue | Two items share an ID |
| `criteria.missing_id` | note | issue | An item in a criteria section has no ID, or has the other section's prefix |
| `metadata.unknown_key` | note | workflow file | A key this record doesn't define or reserve, at the top level or in a state |

**Errors from operations:**

| Code | Category | When |
| --- | --- | --- |
| `workflow.invalid` | `validation_failed` | A write to an issue in a project whose workflow is invalid. `details.diagnostics` says why |
| `workflow.transition_refused` | `validation_failed` | A move that isn't a transition of the workflow, or whose gates don't hold. `details`: `from`, `to` and `reasons`, every reason |
| `not_found.criterion` | `not_found` | A criteria command names no item it can change. `details.id` is the ID as given, and `details.reason` is `missing`, `removed` or `duplicate`: one code, so every client refuses alike |
| `invalid_input` | `invalid_argument` | A status that is not a state of the workflow (`details.states` lists them), a blocked type outside the five, or empty item text |
| `conflict.claim_held`, `conflict.claim_lost` | `conflict` | As today, now also for the blocked keys and checking criteria on a claimed issue |

### Examples

These are the normative examples, kept byte-equal to the test fixtures in [packages/markdown/test/fixtures/format-v1-workflows/](../../packages/markdown/test/fixtures/format-v1-workflows/) by `packages/markdown/test/format-v1-workflows.test.ts`. The test also parses them and reads their criteria by the rules above.

A descriptor chooses a workflow with one line, `workflow: software` or, for a file:

```yaml
workflow: delivery.md
```

`.shipfr/workflows/delivery.md`, the software preset with Specification and Validation left out and a Definition of Done:

<!-- fixture: format-v1-workflows/delivery.md -->
````markdown
---
schema_version: 1
name: "Atlas delivery"
description: "The software preset, with Specification and Validation left out."
states:
  - slug: triage
    label: "Triage"
    category: backlog
    next: [ready, canceled]
  - slug: ready
    label: "Ready"
    category: unstarted
    next: [in_progress, triage, canceled]
  - slug: in_progress
    label: "In Progress"
    category: started
    next: [review, ready, canceled]
    requires: [claim, prerequisites]
  - slug: review
    label: "Review"
    category: review
    next: [done, in_progress, canceled]
    requires: [acceptance_criteria, definition_of_done]
  - slug: done
    label: "Done"
    category: done
    next: [ready]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: [triage]
definition_of_done:
  - "Tests cover the change"
  - "The docs the change affects are updated"
---

Atlas is small enough to review and validate in one step. This text is for people: ShipFR shows it with the workflow and never parses it.
````

`.shipfr/issues/ATL-44-share-a-trip-by-link.md`, an issue in that workflow. Its acceptance criteria are 1/3 checked (AC-3 is removed), and its Definition of Done, copied from the workflow when the issue was created, is 1/2 checked. Moving it to Review is refused with three reasons: AC-2, AC-4 and DOD-2 are not checked:

<!-- fixture: format-v1-workflows/ATL-44-share-a-trip-by-link.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000044"
id: "ATL-44"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Share a trip by link"
status: in_progress
created_at: "2026-12-03T09:00:00Z"
---

## Goal

Anyone with the link sees the trip, read-only, without an account.

## Acceptance criteria

- [x] AC-1 The link opens the trip without signing in.
- [ ] AC-2 A revoked link says the trip is no longer shared.
- [ ] AC-3 ~~The link expires after seven days.~~
- [ ] AC-4 The owner revokes the link from the trip page.

## Definition of Done

- [x] DOD-1 Tests cover the change
- [ ] DOD-2 The docs the change affects are updated

## Notes

Only the two sections above have a meaning. This list is an ordinary task list:

- [ ] Ask Dana about link previews
````

`.shipfr/issues/ATL-45-send-trip-reminders.md`, blocked on a decision, still In Progress:

<!-- fixture: format-v1-workflows/ATL-45-send-trip-reminders.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000045"
id: "ATL-45"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Send trip reminders by email"
status: in_progress
created_at: "2026-12-03T09:10:00Z"
blocked: true
blocked_type: decision
blocked_reason: "Which email provider sends the reminders?"
blocked_owner: "dana"
blocked_next_action: "Dana picks a provider; the agent then resumes."
---

## Goal

Each traveller gets an email the day before a trip starts.
````

## Choices that waited for the maintainers

The maintainers answered all four as drafted (2026-12-03). The table keeps the alternatives for the record.

| Question (M2 plan, section 5) | This draft | The alternative, and what would change here |
| --- | --- | --- |
| 2. Default workflow and presets | 2-A: the default is `simple`, the four v1 states plus Canceled; `software` is the brief's eight | 2-B: `simple` is the brief's three states (To Do, In Progress, Done). Projects with `review` issues would need a migration, and "behaves as in v0.5.0" would no longer hold. 2-C: `software` only, with no `simple` preset; the default would still have to be v1's states |
| 3. How states are stored | 3-A: `status` holds the slug, categories are fixed, `schema_version` stays 1, and a v0.5 build can move an issue among v1's statuses without gates | 3-B: `schema_version: 2` for issues in a workflow other than the default. A v0.5 build would then refuse to write them at all (safer), at the cost of a migration and two schemas. 3-C: keep v1's statuses and add a `stage` key; old builds keep working, but the two keys can disagree |
| 4. What the workflow enforces | 4-A, with one change ([call 1](#calls-made-in-this-draft)): `software`'s gates as in the table, the holder alone checks criteria, a CLI override with a reason. `simple` has no gates | 4-A as written: `simple` gates In Progress on the claim. A project without a `workflow` key would then refuse an unclaimed move to In Progress that v0.5.0 allows, or the default would need to be a third, gate-free preset. 4-B: criteria gates only, no claim gate. 4-C: warnings only; `requires` would report and never refuse |
| 5. Where criteria live | 5-A: body sections with IDs, the Definition of Done copied from the workflow file | 5-B: frontmatter lists (`acceptance_criteria: [{id, text, checked}]`). Easier to parse, harder to read and edit by hand; needs list-of-mapping edits in `@shipfr/markdown` |

## Alternatives considered

| Topic | Option | Trade-off | Outcome |
| --- | --- | --- | --- |
| Where gates sit | **On the state entered (`requires`)** | One place per state, short files; re-entering a state checks again | **Chosen** (call 2) |
| | On each transition | More exact (Validation back to Review needn't recheck), but a gate repeats on every edge into a state | Rejected |
| Transitions | **A `next` list per state, or `any`** | The file reads as a list of states | **Chosen** |
| | A separate `transitions` list of `{from, to}` | Closer to a state-machine library; harder to read by hand | Rejected |
| Naming a workflow file | **`<name>.md` in the `workflow` key** | Never collides with a preset name | **Chosen** (call 3) |
| | A bare name (`delivery`) | Shorter, but a file named `software.md` would shadow a preset | Rejected |
| Removing a criterion | **Strike its text, keep the line and the ID** | Numbers are never reused; the issue shows what was dropped | **Chosen** (call 5) |
| | Delete the line | Cleaner, but the highest number is reused, and handoffs and evidence that name it would point to new text | Rejected |
| | A counter in the frontmatter | Exact, but every new criterion touches a second place | Rejected |
| Items without IDs | **A note; they still count** | ADR 0001's own example gets notes, not warnings, and is still gated by what is unchecked | **Chosen** (call 6) |
| | Give them IDs automatically | ShipFR would rewrite a person's lines without asking | Rejected |
| | Ignore them | An unchecked item without an ID would let a move through | Rejected |
| Definition of Done | **Copied into each new issue** | Each issue shows and gates on its own items; a changed list doesn't reopen old issues | **Chosen** (5-A) |
| | Read live from the workflow | One copy, but checking an item has nowhere to be stored | Rejected |
| Presets' Definition of Done | **None** | Presets can't know a project's expectations | **Chosen** (call 4) |
| | Generic items (tests, docs, review) | Useful at once, but every issue in every project gets items someone must tick | Rejected |
| Blocked details | **Flat `blocked_*` keys beside v1's** | v1 files stay valid; an older ShipFR keeps them as unknown keys | **Chosen** |
| | One `blocked` mapping | Tidier, but `blocked: true` in every v1 file would become the wrong type | Rejected |
| An invalid workflow | **Refuse issue writes, keep descriptor writes** | Statuses can't be checked against a broken workflow, and ShipFR can still repair it | **Chosen** |
| | An error on the descriptor | The descriptor would be invalid, so `workflow use` couldn't fix it | Rejected |
| | Fall back to `simple` | Writes go on, but under rules the project didn't choose | Rejected |

## Consequences

What a user will notice:

- **Nothing changes in today's projects** until a workflow is chosen. Issues under `## Acceptance criteria` get a progress count and a note per item without an ID.
- **In a `software` project an agent must claim before it starts, and check its criteria before Review.** A refused move says exactly what is missing. A person can override from the CLI with a reason.
- **An older ShipFR on the same machine ignores the workflow.** Upgrade every copy when a project switches workflow.
- **Criteria are plain task lists in the issue.** They are edited in any editor, and checking one changes one character in Git.

For the next tasks:

- **Workflows** (SHIP-79 to SHIP-81, SHIP-106) add the presets, workflow-file validation, `workflow.invalid`, `workflow show`, `use` and `validate` with MCP, and statuses checked against the workflow. They also turn `IssueStatus` in `@shipfr/contracts` from four literals into a slug with the workflow's states beside it.
- **Criteria** (SHIP-84) add line edits in the body to `@shipfr/markdown` with golden tests, the criteria reader in core with these fixtures, the commands, `not_found.criterion` and the fence on checking.
- **Blocks** (SHIP-83) add the three keys, `issue block` and `unblock`, and widen `CLAIM_PROTECTED_FIELDS`.
- **Moves** (SHIP-82, SHIP-103) add the transition and gate rule, `workflow.transition_refused` with every reason, check-only moves and the CLI override.
- **Limits accepted for M2:** checked is self-reported; ShipFR never writes a workflow file; a hand-deleted highest criterion frees its number; an older build moves issues without the workflow's rules.

## 2026-12-03: Body sections, the imported workflow and SHIP's workflow file (SHIP-282.2)

[ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md) (M2.1) builds on this record:

- **Body sections.** The section rule for criteria (a level-2 heading, ignoring case, up to the next level-1 or level-2 heading outside fenced code) also names any section, for two new writes: append a dated, attributed entry, and replace one section's text. Both refuse the Acceptance criteria and Definition of Done sections, so checking an item still goes through the criteria commands and their claim fence.
- **ShipFR writes a workflow file once.** Call 7 ("ShipFR never writes a workflow file in M2") gains one exception: the Backlog.md import writes `.shipfr/workflows/<key>.md` from Backlog.md's statuses when the project has no workflow, and sets `workflow`. Otherwise people still write workflow files.
- **Imported issues keep their states without the gates.** The import writes each issue in the state it had in Backlog.md, so an imported In Progress task has no claim. Every later move follows this record.
- **SHIP's workflow file** (`ship.md`: Backlog, To Do, In Progress, Review, Done and Canceled, with the `software` preset's gates) is ADR 0017's example.

## 2026-12-06: Three more gates (ADR 0026)

[ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md) adds the gates `plan_approval` (a person's verified approval of the plan as it stands), `evidence` (passed, current evidence for every acceptance criterion) and `observed_evidence` (the same, observed by someone other than the issue's worker), and records each override and reopen as a review file. The presets don't change. `checks`, `approvals` and `evidence` stay reserved in workflow files. An older ShipFR reads a workflow that names a new gate as invalid and refuses issue writes, so it never skips one. Built 2026-12-06 ([gates as built](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-06-gates-as-built-ship-3294)).
