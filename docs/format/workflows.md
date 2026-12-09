# Workflows

A workflow is the list of states an issue moves through. A project uses one: a preset built into ShipFR, or a workflow file of its own.

## The project's workflow

The descriptor's `workflow` key names it:

| `workflow` | The project's workflow |
| --- | --- |
| Omitted or null | The `simple` preset |
| `simple` or `software` | That [preset](#the-presets) |
| `<name>.md` | The file `.shipfr/workflows/<name>.md`, where `<name>` is a lowercase letter, then lowercase letters, digits and `-`, at most 64 characters |

Any other value, a file that is missing or can't be read, or a file with an error or a newer `schema_version`, makes the project's workflow invalid.
That is `workflow.invalid`, an error on the project, given on the descriptor's `workflow` line.
It makes no file invalid: the descriptor stays valid and writable, so the value can be fixed. While it holds:

- an issue's `status` is checked only for its form ([issues](issues.md#status));
- ShipFR writes no issue file.

A project may hold several workflow files. Only the one the descriptor names is the project's; the others change nothing.
A reader that checks every file of a project judges each workflow file by the rules below.

## Workflow files

One file per workflow, directly in `.shipfr/workflows/`. The body is for people: shown, never parsed.
A workflow file is data: a key that looks like a hook or a command is an unknown key like any other, and a reader must never run, open or fetch anything a workflow file names.

Every error below makes the file invalid, and with it the workflow of a project that uses it.

<!-- keys: workflow -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` ([versioning](versioning.md)) | As [versioning](versioning.md#schema_version) says |
| `name` | yes | string | Single line: the workflow's name | `validation.wrong_type`, `validation.bad_value` |
| `description` | no | string | Any | `validation.wrong_type` |
| `states` | yes | list | 1 to 32 states, in workflow order ([below](#states)) | `validation.wrong_type` (not a list), `validation.bad_value` (no state, or more than 32) |
| `definition_of_done` | no | list | Single-line strings: the items ShipFR copies into a new issue's Definition of Done | `validation.wrong_type`, `validation.bad_value` |
| `extensions` | no | mapping | Namespaces ([files](files.md#unknown-keys-and-extensions)) | `validation.wrong_type`, `validation.bad_value` |

### States

Each item of `states` is a mapping. One that isn't is `validation.wrong_type`.

<!-- keys: workflow-state -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `slug` | yes | string | 1 to 32 characters: a lowercase letter, then lowercase letters, digits and `_` (`in_progress`). Not `any`. Unique in the file. What an issue's `status` holds | `validation.wrong_type`, `validation.bad_value` |
| `label` | yes | string | Single line, unique in the file ignoring case: what clients show | `validation.wrong_type`, `validation.bad_value` |
| `category` | yes | string | `backlog`, `unstarted`, `started`, `review`, `done` or `canceled` ([below](#categories)) | `validation.wrong_type`, `validation.bad_value` |
| `next` | yes | string or list | `any`, or a list of this workflow's slugs, its own included: the states an issue may move to from here. An empty list means it can't move on | `validation.wrong_type` (neither `any` nor a list of strings), `validation.bad_value` (a slug no state has) |
| `requires` | no | list | [Gates](#gates), each once: what an issue needs to enter this state | `validation.wrong_type` (not a list of strings), `validation.bad_value` (an unknown gate, or one listed twice) |

- **At least one state is in the `done` category.** Otherwise `states` is `validation.bad_value`: a reader couldn't tell when a prerequisite is finished.
- **The first state** is where a new issue starts when none is asked.
- **The order of `states`** is the workflow's order, which lists and boards follow.
- **Every diagnostic about a state** is given on the `states` key, and names the state in its message.

Reserved at the top level and in a state: kept, given no meaning and no diagnostic.

<!-- reserved: workflow -->
| Key | Reserved for |
| --- | --- |
| `checks` | A later version |
| `approvals` | A later version |
| `evidence` | A later version |

Any other key, at the top level or in a state, is `metadata.unknown_key`, a note.

### Categories

A category is a state's fixed meaning. Rules use only the category, so a project can rename and add states without breaking them.

| Category | Means |
| --- | --- |
| `backlog` | Captured, not yet ready to start |
| `unstarted` | Ready to start |
| `started` | Being worked on |
| `review` | A result is being reviewed or validated |
| `done` | Finished: a prerequisite in this state is no longer open |
| `canceled` | Won't be done: a prerequisite in this state is no longer open |

### Gates

A gate is checked when ShipFR moves an issue into the state. It is not a rule of the file: an issue file edited by hand into a state is valid whatever its gates say.

| Gate | Holds when |
| --- | --- |
| `claim` | The one moving the issue holds its live claim |
| `prerequisites` | Every `blocked_by` entry names an issue in a `done` or `canceled` state. An entry that names no issue counts as open |
| `acceptance_criteria` | Every acceptance criterion, removed ones aside, is checked. An issue with none passes |
| `definition_of_done` | The same for the Definition of Done items |
| `plan_approval` | A person's verified approval of the plan as it is now ([ADR 0026](../adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)) |
| `evidence` | Passing, current evidence for every acceptance criterion |
| `observed_evidence` | The same, observed by someone other than the issue's worker |

A move is allowed when the target is in the current state's `next` (or `next` is `any`) and every gate of the target holds. Moving to the current state changes nothing.

## The presets

Built into ShipFR and never written to the project. Their slugs and categories never change.

`simple`, the default: any state may move to any other, and no state has gates.

| Slug | Label | Category | Next | Requires |
| --- | --- | --- | --- | --- |
| `todo` | To Do | `unstarted` | `any` | |
| `in_progress` | In Progress | `started` | `any` | |
| `review` | Review | `review` | `any` | |
| `done` | Done | `done` | `any` | |
| `canceled` | Canceled | `canceled` | `any` | |

`software`:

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

Neither preset has a Definition of Done.

## A status against its workflow

An issue's `status` must be the slug of a state of the project's workflow; another is `validation.bad_value` ([issues](issues.md#status)).
Changing the descriptor's `workflow` changes no issue file, so an issue whose state the new workflow lacks is invalid until it is moved.

## Examples

`.shipfr/workflows/delivery.md`, the workflow of the [full example](issues.md#examples):

<!-- fixture: cases/valid/full/project/.shipfr/workflows/delivery.md -->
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
