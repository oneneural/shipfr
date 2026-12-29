# ADR 0026: Completion contracts: plan revisions, reviews and evidence

- **Status:** Accepted, 2026-12-06, with the coordinator's go on SHIP-329's plan (calls A, B, C, E and G as proposed; D as recommended; F with SHIP's own workflow left as it is). Reviews built 2026-12-06 by SHIP-329.2 ([reviews as built](#2026-12-06-reviews-as-built-ship-3292)); evidence built 2026-12-06 by SHIP-329.3 ([evidence as built](#2026-12-06-evidence-as-built-ship-3293)); overrides recorded 2026-12-06 by SHIP-329.5 ([overrides as built](#2026-12-06-overrides-as-built-ship-3295)); gates built 2026-12-06 by SHIP-329.4 ([gates as built](#2026-12-06-gates-as-built-ship-3294)); reopening built 2026-12-07 by SHIP-329.6 ([reopening as built](#2026-12-07-reopening-as-built-ship-3296)); amended 2026-12-28 ([a decision given here outlives its file](#2026-12-28-a-decision-given-here-outlives-its-file-ship-710)) and 2026-12-29 ([the issue's own worker, also after its claim](#2026-12-29-the-issues-own-worker-also-after-its-claim-ship-567))
- **Date:** 2026-12-06
- **Task:** SHIP-329.1, the first subtask of M4 slice 1, completion contracts (SHIP-329); the format for SHIP-181, SHIP-182, SHIP-153, SHIP-154, SHIP-155, SHIP-168 and SHIP-169
- **Deciders:** the maintainers

## Summary

A project can say what Done needs beyond checked boxes: a person's approval of the issue's plan as it stands now, and evidence for each acceptance criterion. Everything stays in file format v1 ([ADR 0001](0001-file-format-v1.md)): `schema_version` stays 1, and the issue file gains nothing.

- **The plan's revision** is the SHA-256 of the issue's Plan section, derived on every read and never stored in the issue. Any edit of the plan, by ShipFR or by hand, gives a new revision.
- **Reviews** are one file each in `.shipfr/reviews/`, created by ShipFR and never edited: a person's approval of a plan revision or request for changes, a recorded override, and a reopen. An approval keeps the plan text it approved.
- **Only a person approves.** ShipFR records an approval only from the web app or from the CLI in a terminal, never through MCP or a non-interactive command, and seals it with a key kept in ShipFR's data folder. An approval written or edited by hand is shown as unverified and never counts.
- **Evidence** is one file each in `.shipfr/evidence/`: who or what produced it, whether the issue's own worker reported it or someone else observed it, its source and outcome, and the plan revision and criterion texts it covered. It is stale when any of those changes, or when the issue was reopened after it.
- **Three new gates,** `plan_approval`, `evidence` and `observed_evidence`, let a workflow file require them. A move short of them is refused with every reason, as today. The presets don't change.
- **An override** is recorded as a review, on the issue and in its activity. **A reopen** is recorded too, and makes earlier evidence stale while approvals of an unchanged plan still count.

This record fixes the format. SHIP-329.1 builds the plan's revision in every client; SHIP-329.2 to SHIP-329.6 build the rest, each against this record.

## Context

Doc-1's M4 done-when starts with "an issue can require evidence and a human approval bound to a specific plan revision". Until now:

- The plan is the issue's `## Plan` section (`Implementation Plan` for a Backlog.md import), open to anyone, with no revision of its own ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#issue-body-sections)).
- Acceptance criteria are task lists with IDs, and checked is self-reported ([ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md)). The gates are `claim`, `prerequisites`, `acceptance_criteria` and `definition_of_done`. Workflow files reserve `checks`, `approvals` and `evidence`, and an unknown gate makes the workflow invalid.
- An override (`--override --reason`, CLI only) skips the transition and the gates, and its reason and actor live only in the result and the change event. Activity ([ADR 0024](0024-activity-is-a-machine-local-log.md)) records the move, not the override.
- Comments are one append-only file each, created exclusively under the project lock and journaled, with idempotency keys ([ADR 0021](0021-comments-are-one-markdown-file-each.md)).
- The service tells a browser's call (no token, from its own page) from a token call (the CLI and MCP), and the browser's actor is the local user the service runs as ([ADR 0020](0020-browser-writes.md), [ADR 0023](0023-the-board-opens-without-signing-in.md)).

The inputs are the product brief (sections 9.4 to 9.8, 16.5, 17.3 and 19.1), the catalog items above, decision-34 (a lasting format waits for the coordinator's go) and SHIP-329's plan, accepted with the calls in [Calls](#calls).

## Decision

### Layout

| Path | Holds |
| --- | --- |
| `<project>/.shipfr/reviews/<issue ID>-r<n>.md` | One review: an approval, a change request, an override or a reopen |
| `<project>/.shipfr/evidence/<issue ID>-ev<n>.md` | One evidence record |

Both folders were reserved by ADR 0001. Files sit directly in the folder; subfolders are reserved. The ID is the issue's readable ID (dotted for a child, `ATL-1.2-r1`), then `-r` or `-ev` and a number one more than the highest among that issue's records in the folder, by file name and by frontmatter `id`, found under the project lock. The file name is the ID and `.md`, never renamed. The UID (UUIDv7) is the record's identity.

Both are written as comments are (ADR 0021): under the project lock, after the pause check and the write journal; created exclusively through a temporary file hard-linked to its name, retried with the next number up to three times; never edited or deleted by ShipFR; an `idempotency_key` makes a resend return the first record. Neither changes the issue file, so neither makes another writer's `expected_revision` stale. A person may edit or delete one by hand; ShipFR shows it as it is and never repairs it.

### The plan's revision

The **plan** is the section `issue note --section plan` writes ([ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#issue-body-sections)): the first `## Plan`, else the first `## Implementation Plan`, found by ADR 0012's section rule.

The **plan's revision** is `sha256:` and the hex SHA-256 of the plan's text: the lines after its heading to the section's end, with a CRLF read as LF, blank lines (empty or only spaces and tabs) at both ends left out, joined by LF with no final line break. Stored with its 64 hex digits; clients show the first 12, as for a file's revision.

- **No plan** is null: no such section, or nothing but blank lines under it.
- **Any edit of the plan text** gives a new revision: a word, a blank line inside it, trailing spaces, an appended entry (`issue note --section plan` without `--set` appends one). A change of line endings, or of the blank lines around the text, keeps it.
- **Never stored in the issue.** The issue gains no key. An `approved_by:` (or any such) key written by hand is an unknown key, the note `metadata.unknown_key` as ADR 0001 says, and means nothing.
- **Shown** by `issue show` (text and `--json`), MCP `issue_show`, the service's `showIssue`, the web issue page and the context pack (`- Plan:` in the issue's facts, `plan_revision` in its JSON); a section write's answer gives the plan's revision after it (`section.plan_revision`).

### Reviews

A review file is UTF-8 text in the structure of every v1 file: YAML frontmatter, then a body. Frontmatter keys, in the order ShipFR writes them:

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | The review's UID |
| `id` | yes | `<issue ID>-r<n>` |
| `project_uid` | yes | The descriptor's `uid`; another is `validation.project_mismatch` |
| `issue_uid` | yes | The issue's UID |
| `decision` | yes | `approved`, `changes_requested`, `override` or `reopened` |
| `plan_revision` | yes | The plan's revision the review was made on (`sha256:` and 64 hex digits), or null when the issue had no plan. Required non-null for `approved` and `changes_requested` |
| `move` | for `override` and `reopened` | Mapping of `from` and `to`, the states' slugs |
| `refused` | for `override` | List of mappings of `code` and `message`: the reasons the move was refused and the override skipped, in the refusal's order |
| `reason` | for `changes_requested` and `override`; optional for `reopened` | Non-empty string: what to change, or why |
| `actor` | yes | Who made it |
| `agent` | no | The agent profile of the session that moved the issue (an override or reopen made through MCP or with a claim) |
| `via` | yes | How it was made: `web`, `terminal` (the CLI with a terminal on standard input and output), `cli` (the CLI without one) or `mcp` and the client's name. Only `web` or `terminal` for `approved` and `changes_requested` |
| `session` | no | The MCP session's UID, as `agent` |
| `created_at` | yes | UTC, whole seconds, stamped under the lock |
| `seal` | no | `hmac-sha256:` and 64 hex digits: ShipFR's [seal](#the-seal). A review without one is unverified |
| `extensions` | no | Namespaces, as ADR 0001 |

The **body**: for `approved` and `changes_requested`, the plan text as the person reviewed it, exactly the text whose revision `plan_revision` names, so every reviewed version of the plan is kept and "what changed since it was approved" is the difference between the last approval's body and the plan now. For `override` and `reopened`, nothing.

Rule breaks are ADR 0001's `validation.*` diagnostics on the review file; a file named for one ID whose `id` is another is `identity.file_name_mismatch`, as for comments. A review with an error is listed with its diagnostics and never counts.

#### Who writes each

| Decision | Written when | By |
| --- | --- | --- |
| `approved` | A person approves the plan revision they were shown | A person: the web app, or `shipfr issue approve` in a terminal |
| `changes_requested` | A person asks for changes to the plan revision they were shown, with a reason | A person: the web app, or `shipfr issue request-changes --reason` in a terminal |
| `override` | A move refused by the workflow is made with `--override --reason` | Whoever overrides, as today; a person when the refusal names `plan_approval` ([Overrides](#overrides)) |
| `reopened` | A move from a `done`-category state to one that is neither `done` nor `canceled` | Whoever makes the move ([Reopening](#reopening)) |

An approval or change request names the plan revision the page or the terminal showed. If the plan changed since, it is refused with `conflict.stale_revision` (`details.field: "plan"`, `details.current_revision` the plan's revision now) and nothing is written.

#### Only a person approves (calls B and C)

1. **Only a person's surfaces record an approval or a change request.** The web issue page, and the CLI's `issue approve` and `issue request-changes` only when standard input and standard output are terminals and `--json` isn't given, after the person has seen the plan and its revision and confirmed. MCP has no tool for either. The service accepts the call (`reviewPlan`) from a browser page, or from a token call carrying the CLI's terminal mark; anything else is `review.person_required` and nothing is written. A coding agent runs commands without a terminal, so its CLI call is refused too.
2. **A review ShipFR didn't write isn't trusted.** ShipFR seals each review it writes. A review whose seal checks on this machine is **verified**; one with no seal, a seal that doesn't match, or a seal this machine can't check (no key here: written on another machine, or the key was lost) is **unverified**. An unverified review is shown with why, and never satisfies a gate.
3. **What local mode can honestly promise** (brief sections 9.8 and 19.1): ShipFR never records an approval through an agent's interface, MCP or a non-interactive CLI, and never trusts one written into a file. It can't stop an agent that sets out to impersonate the owner on the owner's machine: faking a terminal, scripting the browser's routes, or reading the key. The owner controls the files and the processes, and ShipFR says so where it shows approvals (`issue approve --help`, the docs) rather than claim more. With network listening on, anyone who can open the board is the local user ([ADR 0023](0023-the-board-opens-without-signing-in.md)) and can approve; the network setting's guide says so. Authenticated people arrive with the shared server.

#### The seal

`seal` is `hmac-sha256:` and the hex HMAC-SHA256, keyed by the 32 bytes of `review.key` in ShipFR's data folder ([data folder](../../packages/store/docs/data-folder.md)), of this UTF-8 text:

```text
shipfr-review-seal-v1
schema_version=<value>
uid=<value>
id=<value>
project_uid=<value>
issue_uid=<value>
decision=<value>
plan_revision=<value>
reason=<value>
move=<value>
refused=<value>
actor=<value>
agent=<value>
via=<value>
session=<value>
created_at=<value>
body=<value>
```

Each line ends with LF, the last included. A key's `<value>` is its value as read from the frontmatter, in JSON with every mapping's keys sorted, no spaces and non-ASCII characters as they are; a key the file lacks is `null`. `body`'s value is the plan text revision of the body by the rule above, as a JSON string, or `null` for an empty body. So a seal covers what the review says and the text it reviewed, survives a change of line endings or YAML quoting, and doesn't fit another review (it covers the UID and ID).

- **The key** is 32 random bytes in `review.key`, mode 0600, created with the first review this data folder writes. It is never printed, logged, sent or put in a project. Deleting it makes every review this machine sealed unverified; a new key is made with the next review.
- **Not sealed:** evidence (its provenance is a cooperative label, [Evidence](#evidence)), and nothing in the issue.

#### The plan's state

Read from the issue's verified `approved` and `changes_requested` reviews, newest first by `created_at`, then number:

| State | When |
| --- | --- |
| No plan | The issue has no plan |
| Unreviewed | It has a plan, and no verified review is of its current revision |
| Approved | The newest verified review of the current revision is `approved` |
| Changes requested | The newest verified review of the current revision is `changes_requested` |
| Stale | No verified review is of the current revision, and the newest verified one was of an earlier revision: the plan changed since it was reviewed |

Each review is shown as verified, unverified (with why: `no_seal`, `bad_seal`, `no_key`) or, for `approved` and `changes_requested`, stale when its `plan_revision` isn't the plan's current revision.

### Evidence

An evidence file's frontmatter keys, in the order ShipFR writes them:

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | The record's UID |
| `id` | yes | `<issue ID>-ev<n>` |
| `project_uid` | yes | The descriptor's `uid` |
| `issue_uid` | yes | The issue's UID |
| `criteria` | yes | List of 1 to 64 mappings of `id` (an acceptance criterion's ID, `AC-<n>`) and `text_sha256` (`sha256:` and the hex SHA-256 of the criterion's text as ADR 0012 reads it, a removed one's without its `~~`), each ID once |
| `plan_revision` | yes | The plan's revision when it was recorded, or null when the issue had no plan |
| `outcome` | yes | `passed` or `failed` |
| `provenance` | yes | `self_reported` or `observed` ([below](#provenance)) |
| `source` | yes | Non-empty string without line breaks: what produced it, a command, a check, a CI run, or what a person looked at |
| `artifact` | no | A path relative to the project root, or an `http` or `https` URL, of what the evidence rests on |
| `artifact_sha256` | no | `sha256:` and 64 hex digits, the artifact's bytes when it is a file ShipFR read |
| `execution` | no | The recorder's live execution on the issue ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)), by ID |
| `commit` | no | A Git commit the evidence was produced on, 7 to 64 hex digits. Recorded and shown; nothing compares it until Git links (M4 slice 3) |
| `actor` | yes | Who recorded it |
| `agent`, `via`, `session` | as comments | ADR 0021's attribution |
| `created_at` | yes | UTC, whole seconds, stamped under the lock |
| `extensions` | no | Namespaces, as ADR 0001 |

The body is free Markdown, at most 64 KiB: what was run or looked at and what it showed. ShipFR never runs a command a record names (brief section 19.4).

#### Provenance

Derived by ShipFR when it records, never taken as given:

- **`self_reported`** when the recorder is the issue's own worker: it holds or last held the newest claim, or ran the newest attempt ([what changed](#2026-12-29-the-issues-own-worker-also-after-its-claim-ship-567)).
- **`observed`** when anyone else records it (CI, a reviewer agent, a person in the web app), with a `source`. The claim holder asking for `observed` is refused (`invalid_input`, `details.reason: "self_reported"`).

In local mode, `observed` means "not recorded by the issue's own worker". It is a label cooperating clients keep, not proof: anything that can run the CLI can record as another actor. The docs say so.

#### Staleness

Computed on every read and never written. A record is **stale** for a criterion it covers when any of these holds, and each reason is shown:

| Reason | When |
| --- | --- |
| `plan_changed` | Its `plan_revision` isn't the plan's current revision (null and null are equal) |
| `criterion_changed` | The criterion's text digest differs, or the criterion was removed or is gone |
| `reopened` | It was recorded before the issue's newest `reopened` review (by `created_at`) |

A criterion's **evidence** is the newest record covering it that isn't stale for it; older ones are shown as superseded history. A checked box stays a separate, self-reported fact.

### Gates

Three gates join ADR 0012's, for a state's `requires` in a workflow file:

| Gate | Holds when | Reasons (every one) |
| --- | --- | --- |
| `plan_approval` | The plan's state is Approved | "ATL-44 has no plan"; "The plan has no approval"; "The plan changed since dana approved it (ATL-44-r2)"; "dana requested changes to the plan (ATL-44-r5)"; and "ATL-44-r6 is unverified, so it doesn't count" for each unverified review of the current revision |
| `evidence` | Every acceptance criterion, removed ones aside, has evidence that passed | "AC-2 has no evidence"; "AC-2's evidence ATL-44-ev1 is stale: the plan changed"; "AC-4's evidence ATL-44-ev5 failed" |
| `observed_evidence` | The same, counting only `observed` records | As `evidence`, and "AC-1 has only self-reported evidence" |

- A reason has `code` (the gate's name), `message`, and the facts an agent needs: the criterion's `id`, the review's or record's `id`, and the stale reasons. `workflow.transition_refused` lists every reason, as ADR 0012 says, so the CLI, MCP's `issue_move` and `issue_submit`, the web board and status picker show the same list, and `--check` returns it without writing.
- The evidence gates cover acceptance criteria only (call G). The Definition of Done keeps its own gate on its boxes.
- An issue with no acceptance criteria passes the evidence gates, as it passes `acceptance_criteria`.
- **The presets don't change** (call F). A project opts in through its own workflow file, as the example below does. SHIP's own workflow (`ship.md`) stays as it is.

### Overrides

`--override --reason` keeps ADR 0012's rule: it skips the transition and the gates, never the workflow's validity, the claim fence, the revision check or the file's validity. It now also writes an `override` review with the reasons it skipped, in the same journaled write as the move: both land or neither does.

- **Shown** on the issue (every client lists its reviews) and in activity: the move's entry says it was by override and gives the reason. The `issue.edited` event carries it as today.
- **A person for a missing approval** (call E): an override whose refusal includes a `plan_approval` reason needs a person, as an approval does (the CLI in a terminal); otherwise it is `review.person_required`. Any other override works as today.
- MCP still has no override, and the web app gets none here ([ADR 0020](0020-browser-writes.md) is unchanged).

### Reopening

A **reopen** is a move from a `done`-category state to a state in neither the `done` nor the `canceled` category. ShipFR writes a `reopened` review with the move, in the same journaled write, and its answer states the consequences, which the issue then shows (call D):

| What | After a reopen |
| --- | --- |
| Claims | Unchanged: the claim fence already decides who may move the issue, and a Done issue normally has none, since a submit releases it. A reopen takes no claim |
| Approvals | Kept, and still count while the plan is unchanged: they approved the plan, not the result. Editing the plan stales them as always |
| Evidence | Every record from before the reopen is stale (`reopened`) and stays in its file as history: Done needs new evidence |
| Overrides and earlier reviews | Kept as history |
| Release links | The issue stays in every release's frozen `shipped` list and keeps its `release_uid`; the consequences name each release ([release links](#2026-12-07-release-links-adr-0031)) |

Nothing is edited or deleted. A status changed out of Done by hand writes no `reopened` review, so its evidence stays current: the local-mode limit, documented with the rest.

### Surfaces

| Surface | Adds |
| --- | --- |
| CLI | `issue approve <ref>`, `issue request-changes <ref> --reason <text>`, `issue plan <ref> [--diff]`, `issue reviews <ref>`, `issue evidence <ref> --ac <ids> --passed\|--failed --source <text> [--observed] [--artifact <path\|url>] [--body-file <path\|->]` and a listing; `issue show` lists the plan's state, reviews and each criterion's evidence |
| MCP | `issue_evidence` (provenance from the session); `issue_show` carries the plan, reviews and evidence. No approve or override tool |
| Service | `reviewPlan` (a browser method; a token caller needs the terminal mark), `addEvidence`, `listReviews` and `listEvidence`, with ADR 0020's list amended for what the browser may call |
| Web | The plan's revision and state, Approve and Request changes, what changed since the last approval, each criterion's evidence, the reviews and overrides, and a person's own observation recorded as evidence |
| Events and activity | `review.added` (with its decision) and `evidence.added`; a file created, changed or removed outside ShipFR is `review.changed` or `evidence.changed`, both folders watched as `comments/` is ([ADR 0006](0006-watching-project-files.md)). Each is one activity entry |
| Context pack | The plan's revision now (SHIP-329.1); its state and each criterion's evidence in the completion part with the gates |
| Export | Both folders, with roles of their own ([ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)) |

### Diagnostics and errors

Proposed names, in the style of ADR 0001; each subtask adds the ones it builds to `@shipfr/contracts`, where they become final.

| Code | Kind | When |
| --- | --- | --- |
| `review.unverified` | note on a review | No seal, a seal that doesn't match, or no key on this machine; `details.reason` `no_seal`, `bad_seal` or `no_key` |
| `validation.*`, `identity.file_name_mismatch` | on a review or evidence file | A rule of its keys is broken, as for comments |
| `review.person_required` | error, `validation_failed` | An approval, a change request or an override of a missing approval from anything but a person's surface. Nothing is written |
| `conflict.stale_revision` | error, `conflict` | An approval or change request of a plan revision that is no longer the plan's (`details.field: "plan"`) |
| `not_found.criterion` | error, `not_found` | Evidence for a criterion the issue lacks or has removed, as ADR 0012's |
| `workflow.transition_refused` | error, `validation_failed` | As ADR 0012, with the new gates' reasons |

### Versioning: `schema_version` stays 1

ADR 0001's test for giving meaning to reserved names holds for each addition:

- **The two folders** were reserved by ADR 0001. An older ShipFR never reads them, so it shows no approvals or evidence and never writes them. Checked with v0.11.0-pre.8 on 2026-12-06, with the examples below copied into both folders: `project show` said State ok, `issue list`, `issue edit` and `search` worked as before, search didn't index them, and every file kept its bytes.
- **The issue file** gains nothing.
- **The new gates:** a workflow that names one is, to an older ShipFR, a workflow with an unknown gate. It fails closed: v0.11.0-pre.8, run on 2026-12-06 in a temporary home on a project whose workflow file had `requires: [plan_approval, evidence]`, refused `workflow use` naming both gates (`validation.bad_value`), and with the descriptor set by hand it showed issues but refused every issue write (`workflow.invalid`). It never skips the gate.

### Examples

These are the normative examples, kept byte-equal to the test fixtures in [packages/markdown/test/fixtures/format-v1-reviews/](../../packages/markdown/test/fixtures/format-v1-reviews/) by `packages/markdown/test/format-v1-reviews.test.ts`. The test also reads them by this record's rules, independently of the code: the plan's revision, the seals, the criteria digests and staleness. The reviews are sealed with a test key, the 32 bytes 0 to 31, never a real one.

The story: Dana asked for changes to ATL-44's first plan (`r1`), then approved the plan as it stands from a terminal (`r2`). The agent reported tests for AC-1 and AC-4 (`ev1`), CI observed AC-2 (`ev2`). Done needs observed evidence, so Dana overrode the refusal for AC-1 and AC-4 (`r3`), then reopened the issue the next day (`r4`). Now `r2` still approves the unchanged plan, and both evidence records are stale (`reopened`): Done needs new evidence.

`.shipfr/workflows/delivery.md`, ADR 0012's delivery workflow with the new gates on Done:

<!-- fixture: format-v1-reviews/delivery.md -->
````markdown
---
schema_version: 1
name: "Atlas delivery"
description: "ADR 0012's delivery workflow, with a person's approval of the plan and observed evidence before Done."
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
    requires: [acceptance_criteria]
  - slug: done
    label: "Done"
    category: done
    next: [in_progress]
    requires: [plan_approval, observed_evidence]
  - slug: canceled
    label: "Canceled"
    category: canceled
    next: [triage]
---

Done needs a person's approval of the plan as it stands and, for every acceptance criterion, passed evidence that someone other than the issue's own worker recorded. This text is for people: ShipFR shows it with the workflow and never parses it.
````

`.shipfr/issues/ATL-44-share-a-trip-by-link.md`, reopened and In Progress. Its plan's revision is `sha256:bec6a2aa019d…`:

<!-- fixture: format-v1-reviews/ATL-44-share-a-trip-by-link.md -->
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
- [x] AC-2 A revoked link says the trip is no longer shared.
- [ ] AC-3 ~~The link expires after seven days.~~
- [x] AC-4 The owner revokes the link from the trip page.

## Plan

1. Add a share token to trips, stored hashed.
2. `GET /t/:token` renders the trip read-only.
3. Revoking deletes the token; the link then says the trip is no longer shared.
````

`.shipfr/reviews/ATL-44-r1.md`, a change request of the earlier plan, now stale:

<!-- fixture: format-v1-reviews/ATL-44-r1.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000101"
id: "ATL-44-r1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
decision: changes_requested
plan_revision: "sha256:ddb049c950c1137f798d4ebc3fdfc6ab85fc02497f0f6f33fb08a9748400ec3b"
reason: "Say what a revoked link shows."
actor: "dana"
via: web
created_at: "2026-12-06T09:00:00Z"
seal: "hmac-sha256:11d133ae3d6b5e39fb944308c7b8b1d2355d765262bf36fdb2b14639794aed68"
---

1. Add a share token to trips, stored hashed.
2. `GET /t/:token` renders the trip read-only.
````

`.shipfr/reviews/ATL-44-r2.md`, the approval of the plan as it stands, from a terminal:

<!-- fixture: format-v1-reviews/ATL-44-r2.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000102"
id: "ATL-44-r2"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
decision: approved
plan_revision: "sha256:bec6a2aa019d6424f2c61da9f2e9e85b7035edd37fb3e22e5e12c43fce7f49fa"
actor: "dana"
via: terminal
created_at: "2026-12-06T09:30:00Z"
seal: "hmac-sha256:51612e641e804947ac94ea9d610331a6bed505990dd6faff0c2a56fb7a344676"
---

1. Add a share token to trips, stored hashed.
2. `GET /t/:token` renders the trip read-only.
3. Revoking deletes the token; the link then says the trip is no longer shared.
````

`.shipfr/reviews/ATL-44-r3.md`, an override of the refused move to Done:

<!-- fixture: format-v1-reviews/ATL-44-r3.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000103"
id: "ATL-44-r3"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
decision: override
plan_revision: "sha256:bec6a2aa019d6424f2c61da9f2e9e85b7035edd37fb3e22e5e12c43fce7f49fa"
move:
  from: review
  to: done
refused:
  - code: observed_evidence
    message: "AC-1 has only self-reported evidence"
  - code: observed_evidence
    message: "AC-4 has only self-reported evidence"
reason: "Checked AC-1 and AC-4 by hand on staging."
actor: "dana"
via: terminal
created_at: "2026-12-06T11:10:00Z"
seal: "hmac-sha256:56eb30809ca1b66ce05b1cf6c5808216354b4d087b5890fae6d462adfbefebb4"
---
````

`.shipfr/reviews/ATL-44-r4.md`, the reopen:

<!-- fixture: format-v1-reviews/ATL-44-r4.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000104"
id: "ATL-44-r4"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
decision: reopened
plan_revision: "sha256:bec6a2aa019d6424f2c61da9f2e9e85b7035edd37fb3e22e5e12c43fce7f49fa"
move:
  from: done
  to: in_progress
reason: "The revoked link still shows the trip's title."
actor: "dana"
via: web
created_at: "2026-12-07T08:20:00Z"
seal: "hmac-sha256:35a96a54341ef64556c2bf3c986b97591442680f7c899de026fa1129fae8bdff"
---
````

`.shipfr/evidence/ATL-44-ev1.md`, self-reported by the agent's execution:

<!-- fixture: format-v1-reviews/ATL-44-ev1.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000201"
id: "ATL-44-ev1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
criteria:
  - id: "AC-1"
    text_sha256: "sha256:f4886769543fd1999cba36a585f8f05c6b5c3a31b36b4c0a37254703a91b8cf0"
  - id: "AC-4"
    text_sha256: "sha256:a64674d9b69c177191005f5b85cad48da02cf611291e1f73aa6321c64cf838b7"
plan_revision: "sha256:bec6a2aa019d6424f2c61da9f2e9e85b7035edd37fb3e22e5e12c43fce7f49fa"
outcome: passed
provenance: self_reported
source: "pnpm vitest run --project web test/share-link.test.ts"
execution: "ATL-44-e1"
commit: "4f1e2ab"
actor: "dana"
agent: "ship-cl"
via: "mcp claude-code"
session: "019b4a10-7c00-7000-8000-000000000a01"
created_at: "2026-12-06T10:40:00Z"
---

`pnpm vitest run --project web test/share-link.test.ts`: 14 passed. The share-link suite opens a link signed out (AC-1) and revokes one from the trip page (AC-4).
````

`.shipfr/evidence/ATL-44-ev2.md`, observed by CI:

<!-- fixture: format-v1-reviews/ATL-44-ev2.md -->
````markdown
---
schema_version: 1
uid: "019b4a10-7c00-7000-8000-000000000202"
id: "ATL-44-ev2"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
criteria:
  - id: "AC-2"
    text_sha256: "sha256:4428833584604d42a41057584853501771c36f6df63d9deb2c78150f69bcafda"
plan_revision: "sha256:bec6a2aa019d6424f2c61da9f2e9e85b7035edd37fb3e22e5e12c43fce7f49fa"
outcome: passed
provenance: observed
source: "ci: GitHub Actions run 812, job test"
artifact: "https://github.com/acme/atlas/actions/runs/812"
commit: "4f1e2ab"
actor: "ci"
via: cli
created_at: "2026-12-06T10:55:00Z"
---

Run 812 passed on 4f1e2ab. Its revoked-link test shows the "no longer shared" page.
````

What `issue show ATL-44` will say once SHIP-329.2 to SHIP-329.6 are built (the layout is theirs to settle):

```text
Plan       sha256:bec6a2aa019d  approved by dana (ATL-44-r2, terminal, verified)
Reviews    ATL-44-r1  changes requested by dana  stale: the plan changed
           ATL-44-r2  approved by dana
           ATL-44-r3  override Review to Done by dana: Checked AC-1 and AC-4 by hand on staging.
           ATL-44-r4  reopened by dana: The revoked link still shows the trip's title.
Acceptance criteria  3/3 checked (self-reported)
  [x] AC-1  The link opens the trip without signing in.  stale (reopened): passed, self-reported  ATL-44-ev1
  [x] AC-2  A revoked link says the trip is no longer shared.  stale (reopened): passed, observed  ATL-44-ev2
  [x] AC-4  The owner revokes the link from the trip page.  stale (reopened): passed, self-reported  ATL-44-ev1
```

## Calls

The coordinator's go on SHIP-329's plan (2026-12-06) settled these:

| Call | Settled |
| --- | --- |
| A. Where reviews and evidence live | One file per record in `.shipfr/reviews/` and `.shipfr/evidence/`, append-only like comments; the issue file gains nothing |
| B. What makes a review verified | A seal with a key in the data folder; verified only on the machine that holds the key |
| C. Who is a person | The web app, or the CLI in a terminal; MCP and non-interactive CLI calls can't approve, and the local-mode limit is stated |
| D. What a reopen does | Evidence goes stale; approvals of an unchanged plan still count |
| E. Overrides | Overriding a missing approval needs a person; other overrides are unchanged, and every override is recorded |
| F. The presets | Unchanged; projects opt in through their workflow file, and SHIP's `ship.md` doesn't adopt the gates |
| G. What the evidence gates cover | Acceptance criteria only |

## Alternatives considered

| Topic | Option | Trade-off | Outcome |
| --- | --- | --- | --- |
| Plan revision | **Derived from the section's text** | Works for hand edits too; nothing to store or keep in step | **Chosen** |
| | A counter or revision key in the issue | Readable numbers, but a hand edit doesn't bump it, and every plan write touches the frontmatter | Rejected |
| | The plan as a file of its own | Its own Git history, but a second file per issue and a move away from ADR 0017's sections | Rejected |
| Where reviews and evidence live | **One file per record** | Committed with the project, readable, never clobbered, never stale another writer | **Chosen** (A) |
| | Keys in the issue's frontmatter | Every review rewrites the issue and stales other writers; trivially written by hand | Rejected |
| | A ledger only in the data folder | Invisible in the project and lost with the machine | Rejected |
| | Entries in execution files | Only the claim holder writes an execution, so CI and reviewers couldn't record | Rejected |
| Trust in a review | **A seal keyed in the data folder** | A hand-written or edited review is unverified; checked offline | **Chosen** (B) |
| | A ledger row per review in the data folder | The same trust, one more database | Rejected |
| | An `approved_by` field | Anyone can write it (brief section 9.8) | Rejected |
| Who approves | **The web app or a terminal** | Both are a person's; an agent's tools are neither | **Chosen** (C) |
| | The web app only | A person in a terminal is a person too | Rejected |
| A reopen | **Stale evidence, approvals kept while the plan is unchanged** | The result was wrong, not the plan; editing the plan still asks again | **Chosen** (D) |
| | Stale both | Stricter: a person re-approves an unchanged plan | Rejected |
| Provenance | **Derived from the recorder** | The worker can't call its own evidence observed | **Chosen** |
| | Given by the caller | Any agent could say "observed" | Rejected |
| Staleness | **Computed on read** | Never out of date, nothing written on a plan edit | **Chosen** |
| | Written into the record | Records would change after they are made | Rejected |

## Consequences

What a user will notice:

- **Every issue shows its plan's revision** from SHIP-329.1 on; nothing else changes until a project's workflow names a new gate.
- **An agent can't approve its own plan,** and a hand-written approval says it is unverified. A person approves from the board or a terminal.
- **Evidence says where it came from and when it no longer applies.** A checked box is still only a box.
- **Overrides and reopens are on the record,** in the project's files, not only in this machine's activity.
- **An older ShipFR** shows none of this, and refuses issue writes in a project whose workflow uses a new gate. Upgrade every copy.

Limits accepted:

- Local mode trusts the owner's machine: an agent determined to impersonate the owner can (brief section 9.8).
- A seal is checked only where its key is. A second machine or a fresh data folder shows earlier approvals as unverified until a person approves again.
- `observed` is cooperative, not proof.
- A status moved out of Done by hand writes no reopen, so its evidence stays current.

For the next tasks:

| Task | Builds |
| --- | --- |
| SHIP-329.2 | Reviews: approve and request changes from the web and a terminal, the seal and its key, verified and unverified, the plan's state, `issue plan --diff`; closes SHIP-181 and SHIP-182 |
| SHIP-329.3 | Evidence: recording from the CLI, MCP and the web, provenance, staleness; closes SHIP-168 and SHIP-169 |
| SHIP-329.4 | The three gates; closes SHIP-153 |
| SHIP-329.5 | Recorded overrides, and a person for a missing approval; closes SHIP-154 |
| SHIP-329.6 | Reopening with its consequences; closes SHIP-155 |

## 2026-12-06: Reviews as built (SHIP-329.2)

SHIP-329.2 builds [Reviews](#reviews), its seal and the plan's state, as decided above. What it settles that the decision left open:

- **Standing `invalid`:** a review file that breaks a rule is listed with its diagnostics as `invalid`, and its seal isn't read. With `verified`, `unverified` and `stale`, it is `ReviewView.standing`; `unverified` carries `no_seal`, `bad_seal` or `no_key`, also given as the note `review.unverified`.
- **The reason** of a change request is one line of at most 4096 bytes (`REVIEW_REASON_MAX`); an approval refuses one.
- **The next number** is one more than the highest `r<n>` among the issue's review file names and IDs, so a gap is never filled. Two reviews at once each get their own, under the project lock.
- **The key** is made under a temporary name and linked into place, so two writers at once use the same key and neither replaces it. A `review.key` that isn't a regular file of 32 bytes is never used or replaced: a seal is refused (`io.failure`, nothing written) and a check says `no_key`. A looser mode is set back to 0600.
- **The difference since the last approval** (`issue plan --diff`, the web's Changes since approval, `ReviewList.diff`) is a line diff of the newest verified, or stale, approval's plan text against the plan now. An unverified approval is never compared with.
- **Reads:** `listReviews` answers the plan, its text, its state, every review and the difference. `showIssue` carries `reviews` (the state and every review); a reviews folder that can't be listed is the warning `reviews.unreadable` and an issue with no reviews, never a failure.
- **Where it shows:** the CLI's `issue approve`, `issue request-changes`, `issue plan` and `issue reviews`, and the plan's state and reviews in `issue show`; MCP's `issue_show`; the issue page's Plan review panel; the activity log and the event stream ([ADR 0024](0024-activity-is-a-machine-local-log.md#2026-12-06-plan-reviews-and-schema-3-ship-3292), [ADR 0006](0006-watching-project-files.md#2026-12-06-review-files-ship-3292)); the browser's list ([ADR 0020](0020-browser-writes.md#2026-12-06-the-browser-reviews-a-plan-ship-3292)); and export, as the role `review`.

## 2026-12-06: Evidence as built (SHIP-329.3)

SHIP-329.3 builds [Evidence](#evidence), its provenance and staleness, as decided above. What it settles that the decision left open:

- **Criteria** are named `AC-<n>` or `<n>`, each once, at most 64 (`EVIDENCE_CRITERIA_MAX`); the definition of done (`DOD-<n>`) is refused. A criterion that isn't on the issue, is removed or has two live lines with its ID is `not_found` (`details.reason` `missing`, `removed` or `duplicate`), and nothing is written.
- **Limits:** the source is one line of at most 1024 bytes (`EVIDENCE_SOURCE_MAX`), the body at most 64 KiB (`EVIDENCE_BODY_MAX`). `artifact_sha256` is read and checked but never written: ShipFR doesn't read the artifact.
- **Provenance** comes from the recorder's actor and agent profile against the claim: the claim's actor, or the agent profile of the claim or of its live execution, is the issue's own worker, and the record is `self_reported` with that execution's ID. Claims that can't be read refuse the write (`io.failure`, `details.reason: "claims_unavailable"`), so provenance is never guessed. Asking for `observed` as the worker is `invalid_input` with `details.field: "observed"` and `details.reason: "self_reported"`.
- **Reopening** counts only a verified `reopened` review; an unverified one changes nothing.
- **The next number** is one more than the highest `ev<n>` among the issue's evidence file names and IDs, as for reviews; two writes at once each get their own, under the project lock.
- **Reads:** `listEvidence` answers the plan's revision, each criterion's evidence (every live criterion, then removed or gone ones that records name, in ID order) and every record, oldest first. A record that breaks a rule is listed with its diagnostics and counts for no criterion. `showIssue` carries `evidence`; an evidence folder that can't be listed is the warning `evidence.unreadable` and an issue with no evidence, never a failure.
- **Where it shows:** the CLI's `issue evidence <ref> --ac ... --passed|--failed --source ...` and `issue evidence <ref>`, and an Evidence part in `issue show`; MCP's `issue_evidence`, with `issue_show` for reading (no separate list tool); the issue page's Evidence panel, shown when the issue has criteria or records, where a person records an observation; the context pack, a line under each criterion that has evidence (none for one without, so packs without evidence are unchanged); the activity log and the event stream ([ADR 0024](0024-activity-is-a-machine-local-log.md#2026-12-06-evidence-and-schema-4-ship-3293), [ADR 0006](0006-watching-project-files.md#2026-12-06-evidence-files-ship-3293)); the browser's list ([ADR 0020](0020-browser-writes.md#2026-12-06-the-browser-records-evidence-ship-3293)); and export, as the role `evidence`.

## 2026-12-06: Overrides as built (SHIP-329.5)

SHIP-329.5 builds [Overrides](#overrides) and call E, as decided above. What it settles that the decision left open:

- **When a review is written:** a move with `override` is judged as one without. When the workflow would have refused it, the move and an `override` review are written together; when nothing was refused, the move is written alone, with no review, and `override.refused` is empty and `override.review` null. A `check: true` move writes neither.
- **What the review says:** the frontmatter of [Reviews](#reviews) for `override`: `plan_revision` (the plan's revision then, or null), `move` (the states' slugs), `refused` (the code and message of each reason, duplicates kept, in the refusal's order), `reason`, `actor` (the claim holder's, else the edit's), `agent` and `session` when a holder sent them, `via` and `created_at`, then the seal. The body is empty.
- **`via`** is `terminal` when the CLI ran with standard input and output terminals and without `--json`, else `cli`. The edit carries it as `override.via` (`terminal` or `cli`, default `cli`); anything else is `invalid_input` on `override.via`.
- **Call E's person check** is on the refusal's reasons: when one has the code `plan_approval` and `override.via` isn't `terminal`, the move is `review.person_required` (`details.reason: "plan_approval"`, `details.reasons` every reason) and nothing is written. The `plan_approval` gate itself arrives with SHIP-329.4.
- **Both or neither:** the store writes the review's two temporary files, links the first to the review's name (an existing name is never replaced), then replaces the issue file: that rename commits both. If the issue file can't be replaced, or changed since it was read (`conflict.stale_revision`), the review is taken back. The journal entry lists the issue's temporary file and the review's (as `reviews/<temp>`), so a write killed in between settles at the next start by the issue file's revision: moved, the review is kept and its temporary files go; not moved, the review goes too, but only when a temporary file proves it is ShipFR's (the same file, or the same bytes), else it is kept.
- **Numbering:** the review's ID is numbered under the project lock, as [reviews as built](#2026-12-06-reviews-as-built-ship-3292) says. A name that appears between the numbering and the link (written outside ShipFR) is numbered again, at most three times, then `conflict.issue_exists` and nothing is written. A dry run names the review it would write.
- **The result and the event:** `MoveOverride` gains `refused` (each skipped reason's `code` and `message`) and `review` (its ID, or null). The `issue.edited` event carries them in `override`, and the review as `review` (`decision: "override"`, with the review file's `revision`), so the watcher counts the review as seen; no `review.added` is sent for it.
- **Where it shows:** the CLI's `issue move --override` names the reasons it skipped and the review; `issue show` lists the override among the reviews with its move, reason and skipped reasons, as `issue reviews` does; MCP's `issue_show` carries it in `reviews`; the web issue page's Plan review panel lists it with the move and the skipped reasons. Activity says the move was by override, with the reason and the review ([ADR 0024](0024-activity-is-a-machine-local-log.md#2026-12-06-overrides-and-schema-5-ship-3295)).
- **No new power:** MCP still has no override, and the web app none.

## 2026-12-06: Gates as built (SHIP-329.4)

SHIP-329.4 builds [Gates](#gates), calls F and G, as decided above. What it settles that the decision left open:

- **Where they're judged:** `moveReasons`, the one rule of ADR 0012, runs them with the other gates, in the order the state's `requires` lists them, on the issue as the write would leave it (its plan revision and criteria after the same edit). The issue's review and evidence files are read under the project lock, each review's seal checked, only when the state entered requires one of the three gates; a folder that can't be read is `io.failure` and nothing is written. A new issue has none, so creating one in a gated state is refused with "A new issue has no plan" and each criterion's "has no evidence".
- **`plan_approval`** counts verified reviews only, as the plan's state does. Its reasons: the plan's (`problem` `no_plan`, `no_approval`, `plan_changed` naming the newest approval of an earlier revision, or `changes_requested` naming the newest request), then one for each review of the current revision that doesn't count (`unverified`, with why, or `invalid`: "ATL-44-r6 has errors, so it doesn't count"). Each carries the plan's `state`, the `review` and `unverified`.
- **The evidence gates** take, for each acceptance criterion that isn't removed, in the body's order and once per ID, its current record: the newest that isn't stale, among all records for `evidence` and among `observed` records for `observed_evidence`. Reasons: `failed` (the current record didn't pass), `self_reported_only` (only a self-reported record would count), `stale` (with its reasons, such as "the plan changed and the criterion changed"), `no_evidence`, and `no_id` for an item without an ID, which can't have evidence. Each carries the criterion's `id` and `text`, the `evidence` record and its `stale` reasons. The Definition of Done is never covered, and an issue with no acceptance criteria passes.
- **The same from every client:** `issue move` and its `--check`, `issue edit --status`, `issue submit` and MCP's `issue_move` and `issue_submit` return the same `workflow.transition_refused` with the same reasons, and nothing is written. The board's notice and the status picker's show its message, which lists every reason. Overriding a refusal that has a `plan_approval` reason takes a person in a terminal (call E, [overrides as built](#2026-12-06-overrides-as-built-ship-3295)); the override's review lists every reason it skipped.
- **The context pack:** the completion section gains `done`, the state at the end of the route to done with its gates, whether they hold now and their reasons (the transition aside). The Markdown adds a `Done:` line with what it still needs, or that it has what it needs, only when that state has gates of its own. Other packs change in one way: a reason mid-sentence lowers only the first words ShipFR writes (`The`, `A`, `An`, `Moving`, `Someone`, `Submitting`, `No`), so an ID, a state's label or a person's name stays as written where earlier packs lowered its first letter (`sHIP-12 is To Do`, `in Progress can't move to Done`).
- **Files that can't be read:** a gated move, its check or a submit whose review or evidence folder can't be read is `io.failure` (`details.folder` names it) and writes nothing. The context pack instead leaves those gates unjudged: their reasons are left out, the move, submit or `done` lists them in `unjudged` and isn't allowed, and the Markdown says they can't be judged now, under the folder's own warning (`reviews.unreadable` or `evidence.unreadable`).
- **Workflows:** `workflow validate` accepts the three gates and `workflow show` lists them in each state's `requires`. The presets and SHIP's own workflow file are unchanged.
- **An older ShipFR:** checked again on 2026-12-06 with v0.11.0-pre.8 in a temporary home and data folder, on a copy of the example project with a workflow file whose Review requires `[evidence]` and Done `[plan_approval, observed_evidence]`. `workflow validate` and `workflow use` refused it, naming each new gate (`validation.bad_value`, exit 5), and kept the project on `simple`. With `workflow:` set to the file by hand, `project show` said State ok and `issue list` and `workflow show` worked (the latter saying the workflow is invalid), but `issue move`, `issue move --override` and `issue edit` were each refused with `workflow.invalid`, and every issue file kept its bytes. It fails closed: no gate is skipped.

## 2026-12-07: Reopening as built (SHIP-329.6)

SHIP-329.6 builds [Reopening](#reopening) and call D, as decided above, on the overrides' journaled write. What it settles that the decision left open:

- **When a review is written:** a move whose state before is in the `done` category and whose state after is in neither `done` nor `canceled` writes a `reopened` review with the move, in the same journaled write, all or none: a stale or failed issue write takes the review back, and a write killed in between settles at the next start as an override's does. A `check: true` move writes neither and names no review (`reopen.review` null); a dry run writes neither and names the review it would write. Done to Canceled, Done to another Done state, and a status that names no state of the workflow are not reopens.
- **The input:** `EditIssueInput.reopen` is `{ reason?, via? }`, each one line, and needs a `status` (`invalid_input` on `reopen`). The reason is optional; a reason given with a move that isn't a reopen is `invalid_input` on `reopen.reason`, and nothing is written. A move sent again once it landed (the status already the target) is `unchanged`, its reason ignored. An override that reopens and gives no reopen reason records the override's reason on both reviews. A move that isn't a reopen ignores `reopen.via`.
- **What the review says:** the frontmatter of [Reviews](#reviews) for `reopened`: `plan_revision` (the plan's revision then, or null), `move`, `reason` only when one was given, `actor` (the claim holder's, else the edit's), `agent` and `session` when a holder sent them, `via` and `created_at`, then the seal. The body is empty.
- **Someone must be named:** a review needs its `actor`, so a reopen with neither a holder nor an actor is `invalid_input` on `actor` and nothing is written. The CLI always names one. An HTTP call with the token must send `actor` or `holder` for a move out of Done. A browser's move names the user the service runs as ([ADR 0020](0020-browser-writes.md)); a service that can't name its user refuses a browser's reopen, as it refuses a reset, with a hint naming `shipfr issue move`. A move that isn't a reopen needs no name, as before.
- **`via`** is the claim holder's when an agent moved it (MCP's `mcp <client>`), else `reopen.via` as the client sends it: `terminal` or `cli` from the CLI, as for an override, and `web` from the browser, which the service sets on every browser move, replacing what the page sent.
- **An override that reopens** writes two reviews with the move, the override's then the reopen's, numbered one after the other: both reviews and the move land, or none does.
- **The answer's consequences:** `IssueEdit.reopen` is `{ review, reason, evidence, approvals, claim, consequences }`: the review's ID (null on a check), the evidence records the reopen makes stale (those recorded before the second of the review's `created_at`, the rule [staleness](#evidence) applies, so the answer and `issue show` agree; a valid record from the same second or later still counts, and a sentence names it; an invalid record counts for nothing and is in neither list), the verified approvals of the plan as the move leaves it (they still count), the live claim (unchanged, null when there is none) and the sentences that state them, the last always "No record was edited or deleted". A check or a dry run says what the reopen would do ("would be stale", "No record would be edited or deleted"). Every client shows those sentences.
- **The event and activity:** the `issue.edited` event names the reopen's review in `review` (`decision: "reopened"`, with its file's revision), and both in `reviews` when an override reopened the issue, so the watcher counts each as seen. The move's activity entry keeps `review` (ADR 0024's schema 3 column), so activity says "reopened ATL-44, moving it from Done to In Progress (ATL-44-r4)". No schema change.
- **Where it shows:** the CLI's `issue move` and `issue edit --status` print the review, the reason and what the reopen does (`--reason` without `--override` is the reopen's reason); MCP's `issue_move` takes `reopen_reason`, and `issue_move` and `issue_edit` answer `reopen`; the web board's drag out of Done and the issue page's status picker show the consequences in their notice. `issue show`, `issue reviews`, MCP's `issue_show` and the Plan review panel list the reopen, and the evidence before it as stale (`reopened`).
- **By hand:** a status changed out of Done by editing the issue file writes no `reopened` review, so nothing records the reopen and its evidence stays current. Only a move through ShipFR reopens.

## 2026-12-07: Release links (ADR 0031)

[ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#amendment-to-adr-0026-release-links) fills the open row of [Reopening](#reopening), "Release links": a reopened issue stays in the `shipped` list of every release that holds it and keeps its `release_uid`, so no release file is edited. The reopen's consequences name each such release ("It shipped in 0.12.0; the release keeps it"), and the issue shows "Shipped in 0.12.0, reopened". Filing it into a later release moves its `release_uid` and never edits the earlier one. Built by SHIP-337.7.

## 2026-12-08: Trusted review keys (ADR 0032)

[ADR 0032](0032-backup-restore-and-format-upgrades.md#amendment-to-adr-0026-trusted-review-keys) carries `review.key` in a backup (unless `--no-review-key`), so approvals restored on another machine can stay verified. Only a person trusts it: the CLI's `backup restore` or `backup trust` with standard input and standard output terminals and no `--json`, after the person confirms, as for `issue approve`. It is then kept read-only as `review-keys/<key_id>.key` (`key_id`: the first 16 hexadecimal digits of the key's SHA-256), with a trust record, `review-keys/<key_id>.json`, listing for each project it is trusted in (the registered project's UID) the reviews it may verify there, by path and SHA-256: the ones the backup carried as verified, with the same bytes. A seal is checked with `review.key`, then with each trusted key whose record lists the project the file is read in (never the file's own `project_uid`: a review whose `project_uid` differs is never verified by a trusted key) and that review with its current bytes. The answer is `verified` if a key verifies it, `bad_seal` if a key could check it and none does, and `no_key` if none could. Only `review.key` seals, so a new or changed review never verifies with a trusted key. A limit beside this record's own: a process of the same user that writes `review-keys/` itself gets a key trusted, the same power as reading `review.key`. MCP, HTTP and every non-terminal restore trust no key and report the restored approvals unverified, so an agent can't make its own sealed reviews verify by restoring a key it knows. Older builds read only `review.key` and show such reviews unverified, as measured in ADR 0032.

## 2026-12-28: A decision given here outlives its file (SHIP-710)

A review is a file in Git, so a pull can take it away or alter it. A seal shows that a file was altered; nothing in the project shows that one is gone. Before this, losing the newest `changes_requested` let the approval before it stand again, and losing a reopen let the evidence from before it count.

**The record.** `runtime.sqlite` keeps one row for each `approved`, `changes_requested` and `reopened` review ShipFR seals on this machine ([data folder](../../packages/store/docs/data-folder.md#decisions-given-here)): its UID, the project and the issue, its ID, the decision, the plan revision, who gave it and when. Not its reason, and not the plan's text. The row is written in the transaction that ends the review's journal entry, so it is there exactly when the file was put in place, a killed write included.

**The record can only hold a gate or take evidence away. It never approves.** A decision is lost when no verified file has its UID, under the name it was given or any name the issue's reviews can have.

| Lost | What follows |
| --- | --- |
| The newest decision on the plan's current revision, `changes_requested` | The plan's state stays Changes requested, and `plan_approval` refuses, naming the review |
| The same, `approved` | The state comes from the files that are left. If that isn't Approved, the refusal names the lost approval too |
| A reopen | The evidence from before it stays stale (`reopened`) |
| Anything older, or on another revision | Nothing: it decides nothing now |

- **The refusal's reason** is `plan_approval` with `problem: "decision_missing"`: "dana requested changes to the plan (ATL-44-r2), and the file of that review is missing here", or "has been altered". Without a key to check it: "this machine has no key to check the file of that review".
- **Every read says so,** while it still matters: the warning `review.missing` on `issue show`, `issue plan`, `issue reviews`, the context pack and their MCP tools, and `reviews.missing`, there only when there is one, with `message` and `next`.
- **What a person does next** is to decide again, in one step: the same `issue approve`, `issue request-changes` or buttons as before, and still nobody else can. A lost reopen has another way out, since an approval says nothing about evidence: new evidence for the criteria it names, or bringing the file back. A file that comes back as it was counts again by itself.
- **An `override` review has no row.** It records what a move skipped, and nothing decides by it afterwards: the plan's state reads `approved` and `changes_requested`, staleness reads `reopened`, and the gates and a submit read those two.
- **A new review never takes a lost one's number.**

**No false alarm:**

- **Off the home branch** ([ADR 0008](0008-worktrees-share-the-registered-checkout.md)) no review is named as missing: the files are that branch's, and every read already says so.
- **An issue renumbered by hand** has no review named as missing: rows go by the issue's UID, and a review is also looked for under the name it was given. An approval found only there doesn't count for the new ID, as before. A request for changes and a reopen found only there still hold: the refusal names the request as any other, and the evidence from before the reopen stays stale. So a pull that renumbers the issue and renames only the approval with it doesn't make the plan read Approved.
- **`shipfr prune`** never removes a review, and judges evidence by the files alone.
- **A fork** has a new UID, so it starts with no rows. A project removed from the registry keeps its rows, and they apply again when it is added again.

**Decisions without a row** count by their files alone, as before this change:

- those given before the upgrade, or through an older ShipFR that uses the same data folder;
- those sealed on another machine and trusted here with a backup's key (`backup trust`). A backup leaves the rows out (`decisions` in `left_out`): they say what was given on this machine.

A backup from before a decision, restored over the project on the same machine, is named like a pull that took the file away.

**When `runtime.sqlite` can't be read,** a move that needs `plan_approval` or evidence is refused (`store.runtime_invalid`), and the context pack leaves those gates unjudged, as with a folder that can't be read. The reads still answer, from the files, with a warning.

**The table doesn't raise the schema version.** An older ShipFR refuses to write a file whose version is newer than its own. It ignores a table it doesn't know, so an older service and a newer command can share the data folder during an upgrade.

**Accepted limit:** the record is a file in the data folder, as the review key is. A process that runs as the user and sets out to change it can ([what local mode can promise](#only-a-person-approves-calls-b-and-c)).

## 2026-12-29: The issue's own worker, also after its claim (SHIP-567)

[Provenance](#provenance) looked at the live claim, so a worker that had submitted, released, or lost its claim recorded `observed` evidence of its own work, and passed the gate for it.

- **The worker** is who holds or last held the issue's newest claim, and who ran its newest attempt: after a submit, a release, a revoke and a lapsed lease too. This machine's runtime store says who.
- **Who is who** is [ADR 0029's rule](0029-requests-to-people-and-the-agent-delegate.md#2026-12-29-what-a-person-said-stays-the-persons-ship-650). Under one login name, a reviewer agent with another profile observes, and so does a person on the page or in a terminal when an agent did the work.
- **`issue evidence` in a terminal** (standard input and output, without `--json`) records `via: terminal`. From a script the name could be the agent's own shell, so it counts as the worker's.
- **A person who claimed the issue by hand** is its worker: what they record is `self_reported`, on the page too.
- **The worker before** observes once the next one has started an attempt. `observed` means "not recorded by the issue's own worker", and that is now the next one. A claim without an attempt doesn't change who ran the newest attempt.
- **`execution`** is filled in while the attempt is live, as before. Evidence already recorded keeps its provenance.
