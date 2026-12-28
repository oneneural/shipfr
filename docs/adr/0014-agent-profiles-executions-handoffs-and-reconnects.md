# ADR 0014: Agent profiles, executions, handoffs and reconnects

- **Status:** Accepted, 2026-12-25. Proposed 2026-12-03 (it follows answers 6-A and 7-A, decision-35). Amended 2026-12-07 by [ADR 0029](0029-requests-to-people-and-the-agent-delegate.md) ([a pending request makes an execution `waiting`](#2026-12-07-a-pending-request-makes-an-execution-waiting-adr-0029)) and by [ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md) ([runner, dispatch key, retry and Workspace entries](#2026-12-07-runner-dispatch-key-retry-and-workspace-entries-adr-0030))
- **Date:** 2026-12-03
- **Task:** SHIP-277.1, in the Record the work slice (SHIP-277); the format and rules for SHIP-89 to SHIP-93, SHIP-101, SHIP-113 and the CLI and MCP part of SHIP-110
- **Deciders:** the maintainers

## Summary

An agent works under a named **profile**. Each attempt at an issue is an **execution**: one Markdown file in `.shipfr/executions/` that records who started it, its **progress** reports, its **handoffs**, any **resume** by a new session, and how it ended, such as a **submit for review**. Whether an execution is still alive is known only from `runtime.sqlite`, next to the claim it runs under ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md)). A new MCP session after a restart **resumes** the execution and its claim by naming the execution's ID. That ID is not a secret, and no holder token appears in any output.

- **A profile** is a descriptive label (name, client, notes), kept per user in the data folder, chosen with `shipfr mcp start --agent <name>`. It proves nothing (6-A).
- **Attribution** is the profile, the actor and the session, on the claim, on every execution entry, in the service's change events and in results.
- **An execution file** is `.shipfr/executions/<issue id>-e<n>.md`, for example `ATL-44-e1.md`: frontmatter that names the issue, the profile and the claim, then entries that ShipFR only ever appends.
- **Only the live claim holder writes an execution,** under the project lock and the write journal. An append needs no expected revision, so two writers keep every entry.
- **States** are `running` and `waiting` while alive, then `submitted`, `released`, `revoked`, `expired` or `reset`. `orphaned` marks a file this machine has no record of.
- **The reconnect handle** is the execution's ID. Resuming gives the new session the claim (the next generation), so the old session is fenced out.
- **Submit for review** moves the issue to its workflow's review state through [ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md)'s rule, records the summary and source revision, ends the execution and releases the claim.
- **Nothing changes in issue files or the descriptor.** `schema_version` stays 1. `runtime.sqlite` goes to schema 5.

### Calls made in this draft

These were proposed with the record, and accepted with it.

1. **Profiles live in their own file,** `agents.json` in the data folder, not in the registry and not in the project (6-A).
2. **A session ID is a UUIDv7 per MCP process and is not a secret.** The holder token stays the only proof of a claim, and stays inside the process.
3. **Executions are numbered per issue** (`ATL-44-e1`, `ATL-44-e2`), and the file is named by that ID without a slug.
4. **Entries are Markdown sections with fixed headings,** a short list of facts and `###` fields, so a person reads the file in any editor.
5. **Expiry and a claim reset are recorded lazily,** by the next write that touches the issue; until then reads derive them. Reads never write.
6. **A progress report or a handoff renews the claim's lease,** since it shows the agent is working.
7. **Resuming moves the claim to the next generation** for the new session, and needs the execution's own profile.
8. **A clean MCP close keeps a claim that has a live execution** until its lease ends, so a restarted session can resume it. Claims without one are released as today.
9. **Progress, handoff and submit open an execution** when the caller holds the claim but none is live, so an agent that forgot to start one is not refused.
10. **Submit moves the issue first, then writes the execution,** so a resend after a crash finishes the job ([how](#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570)).
11. **No per-issue activity log in M2.** A move, a criterion check or an edit is attributed in its result, the claim and the change event, not in a file. A durable activity log is M3's.
12. **The CLI takes no `--agent` in M2.** Profiles are for MCP sessions; CLI work stays attributed to its actor.

## Context

Slice 3 (SHIP-277) makes two clauses of doc-1's M2 done-when true: an agent "posts progress, and hands off for review", and "every step is attributable to a named agent profile". The maintainers chose descriptive profiles with no authentication (6-A) and one Markdown file per execution with liveness in `runtime.sqlite` (7-A, decision-35). Decision-40 moved comments and JSON input to M3, general size limits to M5 and the browser execution view to M3, so this record covers the CLI, MCP and HTTP only.

ADR 0001 reserved `.shipfr/executions/` and said execution state is never stored in issue files. ADR 0009 made claims leases with a holder token per MCP process that no output carries, and released an MCP session's claims when its connection closes, so a Claude Code or Codex restart loses the claim (SHIP-113). ADR 0012 gave the workflow's states, categories and gates, and ADR 0013 the ready list and `issue next --claim`. Decision-42 moves projects into a ShipFR home (`~/ShipFR`, M2.1); an execution file sits in its project's `.shipfr/` wherever the project lives.

The inputs are the product brief (sections 9.4, 10.2, 12.3 to 12.8, 16.5 and 17.3), the M2 plan's slice 3 and its questions 6 and 7, the slice's tasks SHIP-277.2 to SHIP-277.7, and the code on `main` at `5354630`.

## Decision

### Agent profiles

`<data folder>/agents.json` holds the user's profiles:

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `agents` | yes | List of profiles, in the order they were added |

Each profile:

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `name` | yes | 1 to 32 characters: a lowercase letter, then lowercase letters, digits and `-` (`ship-cl`). Unique in the file |
| `client` | no | Non-empty string without line breaks, at most 64 characters: what the agent runs in (`claude-code`, `codex`). Shown, never checked |
| `notes` | no | String, at most 1,000 characters |
| `added_at` | yes | Timestamp |

- **Written like the registry** ([data folder](../../packages/store/docs/data-folder.md)): its own lock (`agents.lock`), a temporary file, fsync and rename; keys this version doesn't know are kept; a missing file means no profiles; a file that isn't valid JSON, has a newer `schema_version` or a malformed entry is `store.agents_invalid` and is never overwritten. Reads never create it.
- **A person manages profiles** with `shipfr agent add <name> [--client <c>] [--notes <text>]`, `agent list`, `agent show <name>` and `agent remove <name>`, and HTTP. There is no MCP tool: an agent doesn't name itself.
- **Removing a profile** changes nothing else. Executions keep its name as text. An MCP session can no longer start with it, so it can't resume that profile's executions.
- **A profile is a label, not proof** (6-A, brief section 12.3). Any process running as the user can start a session with any profile, as it can read the files. Scoped, authenticated agent identities are the shared server's (SHIP-216).

### Sessions and attribution

- **`shipfr mcp start --agent <name>`** reads the profile when it starts. An unknown name is a usage error before the server serves anything: `invalid_input`, exit 2, with `details.agents` listing the known names. Without `--agent` the session has no profile and attributes as today: the actor (`--actor`, `SHIPFR_ACTOR`, else the OS user) and `via`.
- **Each MCP process has a session ID,** a UUIDv7 made at start, logged to stderr and shown in results. It is not a secret and proves nothing; the holder token (ADR 0009) is still the only proof, and still never leaves the process. A CLI command has no session ID: its `via` is `cli`.
- **Attribution is the profile, the actor and the session,** wherever ShipFR records who did something:

| Where | What it holds |
| --- | --- |
| The claim (`runtime.sqlite`) | `agent` and `session` beside `actor` and `via`. `ClaimView` and `conflict.claim_held` show them |
| The execution file | `agent`, `actor`, `via` and `session` of the session that started it; each `Resumed` entry names the next session. Every entry belongs to the session in force when it was written |
| The service's change events ([ADR 0005](0005-live-changes-from-the-local-service.md)) | `agent` and `session` beside `actor` on every write an MCP session makes, and on the new `execution.started`, `execution.updated` and `execution.ended` events |
| Results | A write's result names the session's profile and session ID in `meta.attribution` |
| Issue files | Nothing. ADR 0001 keeps who and when out of issue files, so a merge never conflicts on them (call 11) |

So every claim, move, criterion check, edit, progress report and handoff an agent makes is attributed in its result, its event and its claim; the execution file is the durable record of the work itself.

### The execution file

#### Layout and identity

| Path | Holds |
| --- | --- |
| `<project>/.shipfr/executions/<id>.md` | One file per execution. Directly in the folder; subfolders are reserved |

- **In the registered checkout,** like issues ([ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)), and in the project's `.shipfr/` wherever the project lives (decision-42). Committed with the project, so another session, or a person, reads it from Git.
- **The ID** is the issue's readable ID, `-e`, and a number: `ATL-44-e1`. The number is one more than the highest number among that issue's executions, found by scanning the folder's frontmatter `id`s and file names under the project lock, as ADR 0001 numbers issues. Input is case-insensitive (`atl-44-E1`). The **UID** (UUIDv7) is the identity, as for issues.
- **The file name is the ID** plus `.md`, never renamed. Two branches that each start `ATL-44-e2` get a Git add/add conflict on the file; that needs two machines working one issue, which M2 doesn't support (left for M5's sync).
- **No machine paths,** as ADR 0001 requires: a branch name, never a worktree path.

#### Frontmatter

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | UID of the execution |
| `id` | yes | `<issue id>-e<n>`, `<n>` a positive integer without leading zeros |
| `project_uid` | yes | Must equal the descriptor's `uid` |
| `issue_uid` | yes | The issue's UID. An issue that no longer exists is the warning `link.unresolved`, as for `blocked_by` |
| `agent` | no | The profile's name. Omitted for a session without a profile |
| `actor` | yes | Non-empty string without line breaks |
| `via` | yes | Non-empty string without line breaks: `cli`, or `mcp` and the client's name |
| `session` | no | UID of the MCP session that started it. Omitted for the CLI |
| `generation` | yes | Positive integer: the claim generation it started under |
| `started_at` | yes | Timestamp |
| `ended_at` | no | Timestamp. Written once, when it ends |
| `outcome` | no | `submitted`, `released`, `revoked`, `expired` or `reset`. Written with `ended_at`; one without the other is invalid |
| `extensions` | no | Mapping of namespaces, as in ADR 0001 |

Reserved, preserved and not interpreted in M2: `evidence`, `approvals` and `requested_by` (M4). Unknown keys are kept and reported as `metadata.unknown_key`, as in ADR 0001. A rule break is an error with ADR 0001's `validation.*` codes: the file is then invalid, listed with its diagnostics, and never written by ShipFR until a person fixes it.

#### Entries

The body is a list of entries, each a level-2 ATX heading outside fenced code, running to the next level-1 or level-2 ATX heading outside fenced code, or to the end of the file:

| Heading | Written by |
| --- | --- |
| `## Progress <n>` | `execution progress` |
| `## Handoff <n>` | `execution handoff` |
| `## Resumed <n>` | `execution resume` |
| `## Submitted` | `issue submit` |
| `## Ended` | `issue release`, `issue revoke`, and the next write after an expiry or a reset |

`<n>` counts each kind from 1 in file order. `Submitted` and `Ended` appear at most once, as the last entry.

**Inside an entry,** in this order:

1. **Facts:** after one blank line, a list of `- <Label>: <value>` lines, one value per line. `At` (a timestamp in UTC, whole seconds) is always first.
2. **Text:** Markdown, up to the first level-3 heading outside fenced code. The summary.
3. **Fields:** level-3 headings with fixed names, each running to the next heading of level 3 or less outside fenced code. ShipFR writes only the fields it was given, in this table's order.

| Entry | Facts | Text | Fields |
| --- | --- | --- | --- |
| Progress | `At`, `Phase` (optional) | Required: what happened | `Links` (list), `Blocker` |
| Handoff | `At`, `Branch`, `Revision` (both optional) | Optional | `Done`, `Remaining`, `Next step` (required); `Files` (list), `Decisions`, `Checks run` (list), `Problems`, `Open input` (optional) |
| Resumed | `At`, `Session`, `Actor`, `Via`, `Generation` | None | None |
| Submitted | `At`, `Branch` and `Revision` (optional), `To` (the state's slug) | Required: the summary | None |
| Ended | `At`, `Reason` (`released`, `revoked`, `expired` or `reset`), `By` (the actor, for `revoked` and `reset`) | None | None |

The handoff fields are brief section 12.8's list: done, remaining, branch and source revision (as facts), files, decisions, checks run, problems, next step and open input. A `Checks run` item is self-reported text, as a checked criterion is (ADR 0012); evidence with provenance is M4's.

**Reading leniently.** ShipFR reads what a person may have edited by hand and reports, rather than refuses:

- Text before the first entry is a preamble: kept, shown, meaning nothing.
- Another level-2 heading is the note `execution.unknown_entry`; it and its lines are kept and are not an entry.
- An unknown fact label or field name is the note `metadata.unknown_key`, kept.
- A number out of order, a repeated number, or an entry after `Submitted` or `Ended`, is the warning `execution.entry_order`. An `outcome` that disagrees with the last entry is the warning `execution.end_mismatch`. Neither blocks anything.

#### Text that agents send

ShipFR writes an agent's text into a file people read, so it keeps that text from breaking the entries around it:

- **Text fields** (the summary, `Blocker`, `Done`, `Remaining`, `Decisions`, `Problems`, `Next step`, `Open input`) are Markdown. One is refused with `invalid_input` (`details.field` and `details.line`) when, outside fenced code, it holds an ATX heading of level 1, 2 or 3, a setext heading, or a code fence that isn't closed. Headings of level 4 and below are fine.
- **List fields** (`Links`, `Files`, `Checks run`) are lists of single lines, each written as `- <item>`. A link is a URL, an issue ID or a path relative to the project root.
- **Facts** (`Phase`, `Branch`, `Revision`, `To`) are single lines.
- ShipFR changes nothing else: it writes the file's newline in place of the text's, and trims blank lines at the text's start and end. Empty fields are left out.

### States and liveness

| State | Alive | When |
| --- | --- | --- |
| `running` | yes | No end in the file, and its claim is live: held at the execution's generation, in the project's current claim epoch, before `expires_at` |
| `waiting` | yes | Running, and the last entry is a Progress with a `Blocker` or a Handoff with `Open input`. The agent is waiting for an answer |
| `submitted` | no | Ended by `issue submit` |
| `released` | no | Its claim was released: `issue release` by the holder |
| `revoked` | no | A person revoked its claim (`issue revoke`) |
| `expired` | no | Its lease ended without a renewal |
| `reset` | no | The project's claim epoch moved on: a recovery or `project reset-claims` (ADR 0009) |
| `orphaned` | no | No end in the file, and this machine's `runtime.sqlite` has no record of it: it was started on another machine, or before the store was moved aside or restored. ShipFR never writes to it |

- **At most one live execution per issue,** under the issue's live claim. A claim may have no execution, as today; an execution never outlives its claim.
- **Liveness is only in `runtime.sqlite`** (7-A). The file holds what happened; whether the agent is still there is never written to a file, so heartbeats never touch Git (brief section 12.7).
- **`last_update`** is the later of the last entry's `At` and the last call by the holding session on that issue (a renew, an entry, a move, a criterion check, a block, an edit), which the runtime store keeps.
- **An end that nobody ran** (an expiry, or a reset) is derived on read and written to the file by the next write that touches the issue: a new claim on it, an execution write, a resume attempt or a revoke. That write appends `## Ended` with the reason and sets `ended_at` and `outcome` first, under the same lock. An issue nobody touches again keeps a file without an end; reads show it ended with the derived reason (call 5).

### The runtime store, schema 5

One migration step, as ADR 0009's were:

- **`claims` gains `agent` and `session`** (both nullable).
- **A new `executions` table:** one row per execution started on this machine: `uid`, `project_uid`, `issue_uid`, `id`, `file` (relative to the project root), `generation` (the claim generation it holds now), `agent`, `session`, `started_at`, `last_seen_at`, `ended_at` and `outcome`. Rows are kept after the end, like claim rows.
- **The claim and the execution change together.** A claim, a renew, a release, a revoke, a resume and an end run in one `BEGIN IMMEDIATE` transaction over both tables, so an execution's row never says live when its claim has ended.
- **Reads stay reads.** `issue show`, `execution list` and `execution show` open the store read-only, and only when it exists, as `issue show` reads a claim today. Without a store, or with one they can't read, every unended execution is shown `orphaned` with the warning `claims.unavailable`.

### Starting an execution

- **`shipfr execution start <issue>`,** `issue claim <issue> --start`, `issue next --claim --start`, and MCP `issue_claim` or `issue_next` with `start: true`, claim the issue (or renew the caller's live claim) and open an execution in one step under the project lock. The result carries the execution's ID: the handle.
- **One already live under the caller's claim** is returned as it is (`change: "unchanged"`); one under someone else's claim is `conflict.claim_held`, as a claim is.
- **Opening writes the new file:** the frontmatter, and no entries. It is created as an issue file is: a temporary file hard-linked to its name, so an existing file is never overwritten.
- **Progress, handoff and submit open one** when the caller holds the live claim and none is live (call 9).
- **With an `idempotency_key`,** a resend after a lost answer returns the same claim and execution, as `issue next --claim` does.

### Writing safely with concurrent writers

1. **Only the live claim holder writes an execution.** An entry needs the caller's live claim on the issue at the execution's generation, checked under the project lock in ADR 0009's order (the lock, the pause check, settling the journal, the fence). Someone else's claim is `conflict.claim_held`; the caller's lapsed or superseded claim is `conflict.claim_lost` with its reason, and nothing is written. The claim is the append's guard (brief section 16.5: "append-only comments and evidence may use operation-specific guards").
2. **Entries are only appended.** Each append takes the project lock, reads the file again, checks that it is valid, and adds the entry after its last byte (a newline first, if the file doesn't end with one, then one blank line). An entry depends on nothing in the file, so it takes no `expected_revision`, and two writers (two calls of one session, an MCP call and a CLI call, a submit and a revoke) both land, in lock order. ShipFR never edits or removes an entry.
3. **The frontmatter changes once.** `ended_at` and `outcome` are inserted before the closing `---` in the write that appends the last entry. After that the file is closed: a write to it is `execution.ended`. (Since [2026-12-28](#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570) the record says whether an attempt that runs here ended, not the file.)
4. **Each write is atomic and journaled,** as an issue write is: a temporary file, fsync and rename, with a journal entry whose `file` names the execution and whose `issue_uid` is its issue. A write killed mid-way is settled when the service starts or by the next write to the project, and moves the claim epoch on, as today, except for the claim it was made under ([2026-12-28](#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570)). The journal's scope widens from issue files to issue and execution files.
5. **Revisions:** each execution file has one (the SHA-256 of its bytes), shown by `execution show` and `execution list`. A person may edit the file by hand; the next append reads their bytes again. An editor that saves an old buffer over an append can lose that entry, as with any file. ShipFR's own writes never lose one.
6. **A crash leaves the old file or the new one,** never half an entry.

### Progress and handoff

- **`shipfr execution progress <ref>`** and MCP `execution_progress` append a Progress entry: `phase`, the summary (`--summary`, `--body-file` or stdin), `links` (repeatable `--link`) and `blocker`.
- **`shipfr execution handoff <ref>`** and MCP `execution_handoff` append a Handoff entry. The CLI reads the summary and fields from a Markdown file (`--body-file`) or stdin in the entry's own shape (text, then `### Done`, `### Remaining` and so on), with `--branch` and `--revision`. MCP takes each as an argument.
- **`<ref>`** is the execution's ID or UID, or the issue: then its live execution under the caller's claim (brief section 12.8).
- **Both renew the claim's lease** for its length from now (call 6), and take an `idempotency_key`, so a resend after a lost answer never appends twice.
- **`shipfr execution show <ref>`** and MCP `execution_show` give the frontmatter, the state, `last_update`, the last handoff in full, and the entries newest first, paged. With an issue as `<ref>` they show its live execution, else its latest one: this is how the next session reads the handoff.
- **`shipfr execution list`** and MCP `execution_list` list a project's executions, newest first, as bounded rows without text, filtered by `issue`, `agent` and `live`.
- **`issue show`** and MCP `issue_show` carry `execution`: the live execution's ID, state, profile, actor, session and `last_update`, or null.

### The reconnect handle

SHIP-113: a Claude Code or Codex restart starts a new MCP process with a new holder token, and today loses the claim. The execution's ID is the handle that carries the work across.

- **The handle is the execution's ID** (or UID). It is not a secret, appears in results and in the file, and proves nothing on its own. A session that lost its memory finds its handles with `execution_list` (`agent` and `live: true`), or on `issue_show`.
- **`execution_resume`** (CLI `execution resume <handle>`) succeeds when, under the project lock and in one transaction:
  1. the execution exists and has no end, recorded or derived;
  2. its claim is live at its generation;
  3. the caller's session has the execution's profile, or, for an execution without a profile, the same actor.
- **Then the new session holds the claim at the next generation,** with its own holder token, a lease of the claim's length from now, and its own `agent`, `session`, `actor` and `via`; the execution's row takes the new generation and session; and the file gets a `Resumed` entry. The result is `execution_show`'s, last handoff included, so the agent carries on.
- **The old session is fenced out.** Its next write is `conflict.claim_lost` with `superseded` and `details.execution`, whether it is a crashed process's late write or a second live session. A session that resumes its own execution changes nothing (`change: "unchanged"`).
- **Refusals:** a handle that names nothing is `not_found.execution`; an ended execution is `execution.ended` with its `outcome` (an expired one is closed by that call, as any write that touches it); another profile is `execution.wrong_agent`. An execution that expired is not revived (ADR 0009): the next session claims again, which opens a new execution, and reads the old one's handoff with `execution show <issue>`.
- **No holder token in any output.** Tokens are made in the process and sent only to the service as today; the handle, the session ID and the generation are the only identifiers that cross. The resume path's tests check that no result, log line, event or error carries the token.
- **Why it survives reconnects:** the handle lives in the file and in `runtime.sqlite`, not in an MCP protocol session (the 2026-07-28 protocol drops those), nor in the service's memory, so it outlives a client restart, the service's idle exit and a protocol version change.

#### When an MCP connection closes

ADR 0009 released a session's claims when its connection closed cleanly. Now, for each claim the session holds:

- **without a live execution:** released, as today;
- **with a live execution:** kept until its lease ends, so a new session can resume it. The server logs to stderr which executions it kept and until when.

A crashed session leaves its claims to expire, as today. An agent that has finished without submitting ends the execution with `issue_release`, which records `released`.

### Submit for review

`shipfr issue submit <ref>` and MCP `issue_submit`: the agent's last step (SHIP-93).

- **Inputs:** the summary (`--summary`, `--body-file` or stdin), `revision` (the changed source revision: a commit, a tag, or whatever names the change in a project without Git), `branch`, `to` (a state of the `review` category; optional), `keep_claim`, `expected_revision` (the issue's, required on MCP as for `issue_move`) and `idempotency_key`. Without `revision` the result warns `execution.no_revision`.
- **The target** is `to`, or else the first state of the `review` category, in workflow order, that the current state may move to. In `simple` that is `review`; in `software`, from `in_progress`, `review`.
- **Under the claim:** submit always needs the caller's live claim, in every workflow, checked first (the fence). Then the revision check. Then ADR 0012's move rule (the transition and the target's gates: in `software`, every acceptance criterion and Definition of Done item checked).
- **A refused submit writes nothing** and is `workflow.transition_refused` with every reason in `details.reasons`. No review state to move to is the reason `review_state`. `check: true` returns the same reasons without writing.
- **The writes, in order** (call 10): the issue's `status`; then the execution (opened first if none is live), with the `Submitted` entry, `ended_at` and `outcome: submitted`; then, in one runtime transaction, the execution's end and the claim's release, unless `keep_claim`. A crash after the first write leaves the issue in review and the execution running; sending the same submit again moves nothing (a move to the current state is no change, ADR 0012) and finishes the rest ([how, since 2026-12-28](#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570)). With an `idempotency_key` the receipt completes after the last step.
- **`keep_claim`** keeps the claim for review fixes; later work under it opens a new execution.

### Commands, tools and routes

| Surface | Adds |
| --- | --- |
| CLI | `agent add`, `agent list`, `agent show`, `agent remove`; `mcp start --agent <name>`; `execution start`, `list`, `show`, `progress`, `handoff`, `resume`; `issue claim --start`, `issue next --claim --start`; `issue submit` |
| MCP | `execution_list`, `execution_show`, `execution_progress`, `execution_handoff`, `execution_resume` and `issue_submit`, for 28 tools (27 in an earlier draft, which counted one tool too few); `start` on `issue_claim` and `issue_next`. `issue_show` carries `execution`. The server instructions tell an agent to resume after a restart: `execution_list` with `live: true`, then `execution_resume` |
| HTTP | One `POST /v1/<method>` per new `ShipfrApi` method, as today: `listAgents`, `addAgent`, `showAgent`, `removeAgent`, `startExecution`, `listExecutions`, `showExecution`, `postProgress`, `postHandoff`, `resumeExecution` and `submitIssue`. The tasks that build them may rename them |

`issue release` and `issue revoke` end a live execution as `released` and `revoked`. Twenty-eight tools is above the plan's aim of about twenty; the setup preflight (SHIP-112) reports the count, and folding tools is reconsidered there if a client truncates the list.

### Errors and diagnostics

Proposed names, in the style of ADR 0001. The tasks that build them add them to `@shipfr/contracts`, where they become final.

**Errors from operations:**

| Code | Category | When |
| --- | --- | --- |
| `invalid_input` | `invalid_argument` | A bad profile name; an unknown `--agent` (`details.agents`); agent text that breaks the rules above (`details.field`, `details.line`); a value over its bound |
| `not_found.agent` | `not_found` | `agent show` or `remove` names no profile |
| `conflict.agent_exists` | `conflict` | `agent add` with a name in use |
| `store.agents_invalid` | `store_unavailable` | `agents.json` can't be read, is malformed or is newer. Never overwritten |
| `not_found.execution` | `not_found` | A ref names no execution. `details.reason`: `missing`, `duplicate` (two files with that ID), or `none` (an issue with no execution) |
| `execution.ended` | `conflict` | A write to, or a resume of, an ended execution. `details.outcome` and `details.ended_at` |
| `execution.wrong_agent` | `conflict` | A resume from a session with another profile (or, without profiles, another actor). `details.agent` |
| `execution.full` | `conflict` | An entry would take the file past 1 MiB. The hint: hand off, release, and start a new execution |
| `conflict.claim_held`, `conflict.claim_lost` | `conflict` | As today, now also for entries, submit and resume. `claim_lost` with `superseded` names `details.execution` and `details.session` when a resume took the claim |
| `workflow.transition_refused` | `validation_failed` | A refused submit, with every reason; the new reason `review_state` |
| `validation.failed` | `validation_failed` | A write to an execution file that is invalid |

**Diagnostics** on execution files: ADR 0001's `validation.*`, `identity.duplicate_uid` and `identity.duplicate_id`, `metadata.unknown_key` and `link.unresolved`, and three new ones: `execution.unknown_entry` (note), `execution.entry_order` (warning) and `execution.end_mismatch` (warning). **Warnings** in results: `execution.no_revision`, and `claims.unavailable` as today.

### Size bounds

These keep each file readable and each answer bounded. General size limits (SHIP-107) are M5's.

| What | Bound |
| --- | --- |
| A fact (`Phase`, `Branch`, `Revision`, `To`), a list item | 200 characters; a list item 500 |
| A list field | 100 items |
| One entry, all its text together | 64 KiB of UTF-8 |
| An execution file | 1 MiB, as a document ([ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md)) and an issue body. An entry that would cross it is `execution.full` |
| `execution_show` | The last handoff in full, plus entries newest first: `limit` 1 to 50, 10 when left out, with a cursor |
| `execution_list` | Rows without text: `limit` 1 to 100, 20 when left out, with a cursor |
| A profile's `notes` | 1,000 characters |

### Speed budgets

Each budget is relative, on the installed binary on macOS, and the task that builds the command measures it and records the numbers in a dated section of this record, as ADR 0013's was:

| Operation | Budget |
| --- | --- |
| `execution progress` or `handoff` on a file near 1 MiB | At most `issue edit`'s time on one issue plus 50 ms |
| `execution start`, `issue claim --start` | At most `issue claim`'s time plus 50 ms |
| `execution resume` | At most `issue claim`'s time plus 50 ms |
| `issue submit` | At most `issue move`'s time plus 100 ms |
| `issue show` with a live execution | At most v0.7's `issue show` plus 50 ms: one read-only runtime query and one execution file |
| `execution list` over 1,000 execution files | At most `issue list` over 1,000 issues plus 100 ms: frontmatter only, one bulk runtime read |
| `issue list`, `issue ready`, `issue next` | Unchanged, within 5% of v0.7 on ADR 0013's 2,500-issue project: they read no execution file |

### Measured: executions, 2026-12-03

SHIP-277.3, on the installed binary (`shipfr-0.7.0-pre.1.tgz` packed from the executions branch, installed with npm into a temporary prefix, with a temporary `HOME` and `SHIPFR_HOME`), macOS on an Apple M4 Max, with other builds running on the machine (load average 8 to 16). Each command is a new process run from the project folder, with no service running, so it works in-process. One project of 1,000 issue files (todo, minimal frontmatter). Each round runs five pairs: `issue claim` on one issue, then `issue show` and `issue release` of it; `execution start` on the next issue, then `issue show` (with its live execution) and `issue release`, which ends the execution. Then 1,000 execution files (frontmatter and one Progress entry each) are added beside the 50 the rounds left, and `issue list` and `execution list` alternate five times a round. Five rounds; a round's figure is its median.

| Command | Median | Round medians |
| --- | --- | --- |
| `issue claim --json` | 190 ms | 189, 190, 193, 192, 188 ms |
| `execution start --json` | 205 ms | 204, 211, 210, 205, 205 ms |
| `issue show --json`, no execution | 174 ms | 173, 174, 174, 172, 175 ms |
| `issue show --json`, a live execution | 172 ms | 171, 174, 182, 170, 172 ms |
| `issue list --json`, 1,000 issues | 174 ms | 177, 176, 173, 173, 174 ms |
| `execution list --json`, 1,050 execution files | 187 ms | 186, 189, 191, 187, 186 ms |

So each budget measured here holds:

- **`execution start`** takes `issue claim`'s time plus 15 ms (budget: plus 50 ms). The claim is the same transaction with one more row; the rest is the project lock, the journal entry and creating one file. `issue claim --start` takes the same path.
- **`issue show` with a live execution** is within noise of `issue show` without one (budget: plus 50 ms). The executions come with the claim read it already made, and it reads one execution file. The baseline is this build's `issue show` of an issue with no execution, not a v0.7 build's.
- **`execution list` over 1,050 files** takes `issue list`'s time over 1,000 issues plus 13 ms (budget: plus 100 ms). It reads every file's frontmatter and `runtime.sqlite` once, and prints 20 rows where `issue list` prints 1,000.
- Not measured here: `issue list`, `issue ready` and `issue next` on ADR 0013's 2,500 issues. They read no execution file and their code is unchanged. `progress`, `handoff` and `submit` are measured by the tasks that build them; `resume` [below](#measured-resume-2026-12-03).

### Measured: resume, 2026-12-03

SHIP-277.6, on the installed binary (`shipfr-0.7.0-pre.1.tgz` packed from the resume branch, installed with npm into a temporary prefix, with a temporary `HOME` and `SHIPFR_HOME`), macOS on an Apple M4 Max with other builds running (load average 7 to 13). Each command is a new process run from the project folder, with no service running, so it works in-process. One project of 1,000 issue files. Each round runs five triples: `issue claim` on one issue, then its release; `issue claim` on the next issue after removing the actor's CLI holder token (a new token, as a restarted session has), then its release; `execution start` on the next, then the actor's token removed, `execution resume <id>-e1` (which moves the claim to the new token at generation 2 and appends `## Resumed 1`), then its release. Five rounds; a round's figure is its median.

| Command | Median | Round medians |
| --- | --- | --- |
| `issue claim --json` | 211 ms | 221, 213, 209, 211, 210 ms |
| `issue claim --json`, a new token | 229 ms | 237, 225, 229, 232, 229 ms |
| `execution resume --json` | 259 ms | 257, 261, 259, 251, 261 ms |

So **`execution resume`** takes `issue claim`'s time plus 48 ms (budget: plus 50 ms), or plus 30 ms against a claim that also makes a new token, which a resume always has. Beyond the claim's transaction it reads the one execution file named by the handle, appends `## Resumed` with the journal, and answers from the file it wrote. A first build that answered through `execution show` read every issue and every execution file again and took plus 121 ms; it was changed before review.

### Measured: progress and handoff, 2026-12-03

SHIP-277.4, on the installed binary (`shipfr-0.7.0-pre.1.tgz` packed from the progress and handoff branch rebased on SHIP-277.6, installed with npm into a temporary prefix, with a temporary `HOME` and `SHIPFR_HOME`), macOS on an Apple M4 Max, with other builds running on the machine (reported load average 58 to 73). Each command is a new process run from the project folder, with no service running, so it works in-process. One project of three issues; ATL-1's execution file was padded to 1,000,127 bytes with 1,990 Progress entries, as a long session leaves it. Each round runs five sets: `issue edit` on ATL-2, `execution progress ATL-1` (a phase and a summary), `issue edit` on ATL-3, then `execution handoff ATL-1` (a branch, and a body from standard input with Done, Remaining and Next step). Five rounds; a round's figure is its median. CPU time is the process's user and system time (`/usr/bin/time -p`, 10 ms steps).

| Command | Wall, median | Wall, round medians | CPU, median of all runs |
| --- | --- | --- | --- |
| `issue edit --json` | 142 ms | 135, 140, 144, 145, 142 ms | 130 ms (50 runs) |
| `execution progress --json`, file near 1 MiB | 151 ms | 151, 151, 160, 154, 150 ms | 140 ms (25 runs) |
| `execution handoff --json`, file near 1 MiB | 152 ms | 149, 152, 151, 216, 157 ms | 140 ms (25 runs) |

So the budget holds: progress and handoff take `issue edit`'s time plus 9 to 10 ms (budget: plus 50 ms), on wall and CPU time alike. Core reads and parses the 1 MiB file once under the lock, to number the entry, and answers from that read; the store reads it again to check its revision as it appends, and writes it once. An edit reads and writes one small issue. The file ended at 1,005,218 bytes and 2,040 entries, read back with no diagnostics.

A first build read and parsed the file five times per post. On CPU time it took `issue edit`'s time plus 70 to 80 ms, over the budget, so it now reuses the file read under the lock and doesn't read the file again after the append. An earlier run of this build before the rebase, at a load the wall times show (edit 904 ms), gave the same picture on CPU time: edit 220 ms, progress and handoff 250 ms.

### Measured: submit, 2026-12-03

SHIP-277.5, on the installed binary (`shipfr-0.7.0-pre.1.tgz` packed from the submit branch, installed with npm into a temporary prefix, with a temporary `HOME` and `SHIPFR_HOME`), macOS on an Apple M4 Max, Node 26.13.1, with other builds running on the machine (load average 5 to 18). Each command is a new process run from the project folder, with no service running, so it works in-process. One project of 1,000 issues on the `simple` workflow. Each round runs five pairs on fresh issues: `issue move <a> --to review`, then, after an untimed `execution start <b>`, `issue submit <b>` with a summary and a revision, which moves it to `review`, appends `## Submitted`, ends the execution and releases the claim. Five rounds; a round's figure is its median. CPU time is the process's user and system time (`/usr/bin/time -p`, 10 ms steps). Two runs:

| Command | Wall, median | Wall, round medians | CPU, median of all runs |
| --- | --- | --- | --- |
| `issue move --json`, run 1 | 196 ms | 210, 195, 196, 197, 195 ms | 300 ms (25 runs) |
| `issue submit --json`, run 1 | 206 ms | 227, 202, 207, 205, 206 ms | 300 ms (25 runs) |
| `issue move --json`, run 2 | 214 ms | 205, 220, 216, 214, 207 ms | 340 ms (25 runs) |
| `issue submit --json`, run 2 | 219 ms | 217, 218, 232, 230, 219 ms | 340 ms (25 runs) |

So the budget holds: submit takes `issue move`'s time plus 5 to 10 ms of wall time (budget: plus 100 ms), and the same CPU time at this resolution. Both read the project's 1,000 issues once under the lock and write one issue; submit also writes the small execution file once and makes one more runtime transaction (the renewal its append makes, then the end and release).

### Versioning: `schema_version` stays 1

- **Issue files and the descriptor don't change.** No key is added to them.
- **Execution files are new files** in a folder ADR 0001 reserved, which every v1 build ignores. They start at `schema_version: 1`.
- **`agents.json` is a new file** in the data folder, which older builds never open.
- **`runtime.sqlite` moves to schema 5.** An older build then refuses every write and claim with `store.runtime_invalid` (`newer_schema`), as it did when schema 4 arrived; reads still work with a warning. That is safe, and it is the one place an older build is affected.

### What a v0.7 build does with these files

The build of `main` at `5354630` (slice 2's code; its version still reads 0.6.0-pre.1 until the slice's release task) was run on 2026-12-03 as `node apps/shipfr/dist/bin.js`, in a new temporary folder with its own `HOME` and `SHIPFR_HOME` and no service. The project held ADR 0001's descriptor, ADR 0012's ATL-44 and this record's `ATL-44-e1.md` in `.shipfr/executions/`. Then `runtime.sqlite`'s `user_version` was set to 5 by hand. The folder was removed afterwards.

| What | What v0.7 did |
| --- | --- |
| `project add`, `project show` | Registered; State ok, Issues 1. The executions folder is not counted or reported |
| `issue list`, `issue show ATL-44` | As without it: one issue, its criteria; no execution shown |
| `issue show ATL-44-e1` | `invalid_input`, exit 2: "not an issue reference" |
| `issue edit ATL-44 --priority low`, `issue claim`, `issue release` | Succeeded. The execution file's SHA-256 was the same before and after every command |
| `search "revoked link"`, `search Resumed` | Found ATL-44 by its own body; nothing from the execution file (search reads issues and documents only) |
| `doc mount .shipfr/executions` | `invalid_input`, exit 2: "inside `.shipfr`, a hidden folder or `node_modules`" |
| `doc mount .`, then `doc list` | Mounted; 0 documents: `.shipfr` is never walked |
| With `runtime.sqlite` at schema 5: `issue show`, `issue list`, `issue ready` | Worked, with the warning `claims.unavailable` ("has schema version 5, newer than this ShipFR understands (4)") |
| With schema 5: `issue edit`, `issue create`, `issue claim`, `issue next --claim` | Each refused with `store.runtime_invalid`, exit 6, "so it is never written. Nothing was written", hint "Update ShipFR" |

The service's watcher lists only `issues/` and `workflows/` ([data folder](../../packages/store/docs/data-folder.md#project-locks)), so v0.7 never notices an execution file change either.

So a v0.7 build never reads, writes or damages an execution file, and refuses to write at all once a v0.8 build has migrated `runtime.sqlite`. It is safe. The remedy is the same as before: upgrade every copy ([ADR 0002](0002-ship-shipfr-as-one-bundled-file.md)); a service of another version already warns (`service.version_mismatch`).

### Examples

These are the normative examples, kept byte-equal to the test fixtures by `packages/markdown/test/format-v1-executions.test.ts` (the execution, in [packages/markdown/test/fixtures/format-v1-executions/](../../packages/markdown/test/fixtures/format-v1-executions/)) and `packages/store/test/format-v1-executions.test.ts` (the profiles, in [packages/store/test/fixtures/format-v1-executions/](../../packages/store/test/fixtures/format-v1-executions/)). The tests also parse them and read the entries by the rules above.

`agents.json` in the data folder, with two profiles, as ShipFR writes it:

<!-- fixture: format-v1-executions/agents.json -->
````json
{
  "schema_version": 1,
  "agents": [
    {
      "name": "ship-cl",
      "client": "claude-code",
      "notes": "Executor for code tasks.",
      "added_at": "2026-12-03T09:00:00Z"
    },
    {
      "name": "ship-cx",
      "client": "codex",
      "added_at": "2026-12-03T09:01:00Z"
    }
  ]
}
````

`.shipfr/executions/ATL-44-e1.md`: the first execution of ADR 0012's ATL-44 in the `delivery.md` workflow, by `ship-cl`. It posted two progress reports (the second waiting on a question), handed off when its context filled, was resumed by a new session at the next claim generation, reported once more and submitted for review once every criterion was checked:

<!-- fixture: format-v1-executions/ATL-44-e1.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000501"
id: "ATL-44-e1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
issue_uid: "019b3fa1-2ce8-7000-8000-000000000044"
agent: "ship-cl"
actor: "dana"
via: "mcp claude-code"
session: "019b3fa1-2ce8-7000-8000-000000000a01"
generation: 3
started_at: "2026-12-03T10:00:00Z"
ended_at: "2026-12-03T11:40:00Z"
outcome: submitted
---

## Progress 1

- At: 2026-12-03T10:05:00Z
- Phase: plan

Read the issue and the trip page. Plan: a links table, a public route, then revoking from the trip page.

### Links

- ATL-46
- https://github.com/acme/atlas/pull/88

## Progress 2

- At: 2026-12-03T10:30:00Z
- Phase: build

The public route serves a shared trip without signing in (AC-1).

### Blocker

Should a revoked link say the trip is no longer shared, or answer 404?

## Handoff 1

- At: 2026-12-03T10:50:00Z
- Branch: atl-44-share-links
- Revision: 4f2c9e1

The session's context is nearly full, so a fresh session takes over.

### Done

- The links table and the public route. AC-1 is checked.

### Remaining

- AC-2 and AC-4: revoking a link, and the message a revoked link shows.

### Files

- src/share/links.ts
- src/routes/shared-trip.ts

### Decisions

- A revoked link says "This trip is no longer shared" rather than answering 404 (Dana, in review).

### Checks run

- `pnpm test src/share`: 14 passed.

### Problems

- The trip page test is slow (about 4 s) because it builds the whole map.

### Next step

Add the revoke button to the trip page, then the revoked-link message.

## Resumed 1

- At: 2026-12-03T10:55:00Z
- Session: 019b3fa1-2ce8-7000-8000-000000000a02
- Actor: dana
- Via: mcp claude-code
- Generation: 4

## Progress 3

- At: 2026-12-03T11:20:00Z
- Phase: test

The owner revokes a link from the trip page, and a revoked link shows the message. AC-2 and AC-4 are checked.

## Submitted

- At: 2026-12-03T11:40:00Z
- Branch: atl-44-share-links
- Revision: 9d81b07
- To: review

Anyone with the link sees the trip read-only, and the owner revokes it from the trip page. AC-3 was removed: links don't expire in this release.
````

What it shows:

- **While Progress 2 was the last entry,** the execution was `waiting` (a `Blocker`); Handoff 1 recorded the answer as a decision.
- **Progress 1 to 2 and Handoff 1** belong to session `...0a01` at generation 3; **Progress 3 and the submit** to session `...0a02` at generation 4. A late write from `...0a01` after 10:55 was `conflict.claim_lost`, `superseded`.
- **`execution show ATL-44`** after the submit shows this file, `submitted`, with Handoff 1 as the last handoff.
- **The submit moved ATL-44 from `in_progress` to `review`** (the `To` fact), and released the claim.

## Alternatives considered

| Topic | Option | Trade-off | Outcome |
| --- | --- | --- | --- |
| Where profiles live | **`agents.json` in the data folder** | Per user, machine-local; a bad file breaks nothing else | **Chosen** (6-A, call 1) |
| | A key in the registry, `config.json` | One file fewer, but a malformed profile would block every project command | Rejected |
| | `.shipfr/agents/` in the project | Shared through Git, but machine details land in the repo | Rejected (6-C) |
| Profile authentication | **None in M2** | Honest about local trust; nothing to store | **Chosen** (6-A) |
| | A token per profile | Stronger attribution, but credential storage moves into M2 | Rejected (6-B) |
| Where executions live | **One Markdown file each, liveness in `runtime.sqlite`** | Readable, survives a machine move in Git; adds files to history | **Chosen** (7-A) |
| | `runtime.sqlite` only | Quiet diffs, but handoffs are lost on a machine move and invisible in Git | Rejected (7-B) |
| Entries | **One file, appended under the lock** | One file per execution, as decided; the lock and the claim make appends safe | **Chosen** |
| | A file per entry in a folder per execution | Appends need no lock at all, but many small files, and 7-A says one file | Rejected |
| Entry format | **Headings, a facts list and `###` fields** | Reads as a normal document in any editor | **Chosen** (call 4) |
| | A YAML block per entry | Easier to parse, harder to read and write by hand | Rejected |
| Execution IDs | **`<issue id>-e<n>`, file named by it** | Short, typed by people, sorted beside its issue | **Chosen** (call 3) |
| | The UID only | No numbering, never collides, but unreadable | Rejected |
| | A slug from the agent in the file name | Fewer Git add/add conflicts across machines, which M2 doesn't have | Rejected for now |
| Recording an expiry | **Lazily, by the next write that touches the issue** | Reads never write; nothing runs on a timer | **Chosen** (call 5) |
| | When the service notices | Timely, but a service that wakes on timers and writes to Git on its own | Rejected |
| The reconnect handle | **The execution's ID, with the profile checked** | Nothing secret to keep or leak; the claim's generation fences the old session | **Chosen** |
| | A secret resume key returned once | Stronger, but it is a holder token by another name, shown in output and transcripts | Rejected (SHIP-113, ADR 0009) |
| | The same holder token kept in a file | Survives a restart, but a secret on disk per session, readable by any agent | Rejected |
| Resume and the generation | **The next generation for the new session** | The old session's late writes are refused as superseded, with no new rule | **Chosen** (call 7) |
| | Keep the generation, swap the holder | Fewer generations, but the fence can't tell the two sessions' writes apart by generation | Rejected |
| A clean MCP close | **Keep claims with a live execution** | A restart doesn't lose the work; the lease bounds the wait | **Chosen** (call 8) |
| | Release everything, as before | Frees issues sooner, but no restart can resume | Rejected |
| Submit order | **Move the issue, then write the execution** | A resend finishes the job; the issue's state is what others see | **Chosen** (call 10) |
| | Write the execution first | The record leads, but a crash leaves an execution saying submitted for an issue that never moved | Rejected |
| Lease renewal | **Progress and handoff renew** | An agent that reports never loses its claim by forgetting | **Chosen** (call 6) |
| | Only `issue_renew` | One rule for leases, but more lost claims | Rejected |
| Attribution of other writes | **In results, the claim and events** | No new file churn; M3 adds an activity log | **Chosen** (call 11) |
| | An activity line in the execution for every move and check | Durable, but a second file in every write, which the journal doesn't cover as one change | Rejected for M2 |

## Consequences

What a user will notice:

- **Agents have names.** `shipfr agent add ship-cl` once, then `shipfr mcp start --agent ship-cl` in the client's configuration; claims, events and executions say which agent did what.
- **Every attempt at an issue leaves a file** in `.shipfr/executions/`, readable in any editor and in Git: what the agent did, what it handed off, and how it ended.
- **A restarted Claude Code or Codex picks up where it left off,** with `execution_resume`, as long as the lease hasn't ended.
- **An agent finishes with `issue_submit`,** which moves the issue to Review only when the workflow allows it.
- **An older ShipFR stops writing** once the new one has run. Upgrade every copy.

For the next tasks:

- **Profiles** (SHIP-277.2): `agents.json` in the store with its lock and goldens, `agent` commands and HTTP, `mcp start --agent`, the session ID, `agent` and `session` on claims (schema 5) and events, `meta.attribution`.
- **Executions** (SHIP-277.3): the `executions` table, the file's reader and writer in `@shipfr/markdown` (append, insert the end keys) with goldens from this fixture, the frontmatter and entry rules in core, `execution start`, `list`, `show`, `--start`, the end on release and revoke, the lazy end, `issue show`'s `execution`, the journal over execution files, the two-writer test.
- **Progress and handoff** (SHIP-277.4): the two entries, the text rules, the bounds, lease renewal, idempotency.
- **Submit** (SHIP-277.5): the target state, the order of writes, `review_state`, `keep_claim`.
- **Resume** (SHIP-277.6): `execution_resume`, the next generation, `superseded` with the execution, the close rule, the token grep.
- **The journey** (SHIP-277.7): a scripted agent under a profile runs next with claim and start, progress, handoff, a restart with the handle, and submit, offline.
- **Slice 4's context pack** reads "this issue's last handoff" with this record's reader.

Left for later milestones:

| What | Milestone |
| --- | --- |
| The execution state on the issue in the browser, and the agents view (the rest of SHIP-110) | M3 |
| Comments (SHIP-75) and JSON input (SHIP-97) | M3 |
| A durable activity log (`.shipfr/activity/`) attributing every write, `--agent` on the CLI, search over executions, watching the executions folder | M3 |
| Evidence with provenance in place of self-reported `Checks run`, approvals, and the inbox where a person answers a `Blocker` or `Open input` and the answer survives reconnects | M4 |
| States for agents ShipFR dispatches itself (requested, acknowledged, failed), with `requested_by` | M4 |
| Branches and revisions as links to Git and pull requests | M4 |
| General size limits (SHIP-107); executions across machines (add/add conflicts, `orphaned` files after a sync or restore) | M5 |
| Authenticated, scoped agent identities in place of labels (SHIP-216) | The shared server |

Limits accepted for M2: a profile is a label anyone on the machine can use; an execution whose issue is never touched again keeps a file without an end; two machines starting the same execution number conflict in Git; `Checks run` is self-reported.

## 2026-12-07: a pending request makes an execution `waiting` (ADR 0029)

An execution is also `waiting` while its issue has a pending request to a person that names it, as [ADR 0029](0029-requests-to-people-and-the-agent-delegate.md#amendment-to-adr-0014-a-pending-request-makes-an-execution-waiting) records. This amends [States and liveness](#states-and-liveness) above. The state is still derived, never written. Built 2026-12-07 by SHIP-333.2: the execution's `blocker` is then the request's title, unless its last entry has a Blocker or Open input.

## 2026-12-07: runner, dispatch key, retry and Workspace entries (ADR 0030)

An execution may carry three more frontmatter keys, written when its file is created and never changed: `runner` (what runs the attempt and the controls it acts on), `dispatch_key` and `retry_of`. It gains one entry kind, `## Workspace <n>`, appended by the claim holder like Progress, which records where the attempt works with no machine path. [ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md) records them. No `outcome` value is added: a cancelled attempt still ends `released` or `revoked`. Older builds keep the new keys and entries with notes.

## 2026-12-28: this computer's record says who runs a live attempt (SHIP-713)

The file of a running attempt is in Git, so a pull can change its `agent` and `actor`. Neither decides anything about an attempt this machine runs:

- **A resume** asks `runtime.sqlite` alone: the row's profile, or, for a row without one, the actor of the live claim at the row's generation. Before this, a row without a profile let the file name one.
- **Every reader** (`execution list` with its `agent` filter, `execution show`, `issue show`, the context pack, the Agents page) gives the row's `agent`, and while the attempt is live its claim's `actor`. The file's stand only for an attempt this machine has no row for, and its `actor` for one that ended.
- **A row without a profile was started without one.** The table and its `agent` column came in one migration (schema 5), and the first version that wrote a row, v0.8.0-pre.1, wrote its profile, as every later one does. So nothing falls back to the file.
- **A file that says otherwise** is the warning `execution.holder_mismatch` while the attempt is live, on its `diagnostics` and in `issue show`'s warnings. What the file says is in `details.from_file`, never in the sentence.
- **The file names who started the attempt,** and a resume changes only the record. So after a resume, which the store knows by a claim granted after the attempt started, two differences are no mismatch: a file without a profile whose row has one (a session with a profile took over as the same actor), and another actor under one profile.

**Accepted limit:** a pull that removes `actor` makes the file invalid, since the format requires the key, and ShipFR writes to no invalid file. The claim stays with its holder and goes to nobody else, but an entry or a submit is refused (`validation.failed`) until the line is back. The refusal names the missing key, and its hint gives the line to put back.

## 2026-12-28: an attempt ends where it runs (SHIP-747, SHIP-570)

An attempt that runs on this computer goes on until it is ended here, and a submit that was killed is finished once. This settles what call 10 and [Submit for review](#submit-for-review) promised ("sending the same submit again finishes the rest") against [Writing safely](#writing-safely-with-concurrent-writers), whose settling ended every claim of the project, the submitter's too: a submit sent again was refused, and the agent that claimed again got a second attempt.

**The record decides whether an attempt ended.** Its file is in Git, so a pull can bring `outcome` and `ended_at` into it:

- **With a row in `runtime.sqlite`,** the state is the end the row records, else the one its claim derives, else running or waiting. Every reader goes by it. Without a row, the file says it, as before.
- **A file that says otherwise** is the warning `execution.state_mismatch` on an attempt that runs, on its `diagnostics` and in `issue show`'s warnings. What the file says is in `details.from_file`, never in the sentence.
- **An attempt that ended here** has the warning in `execution show` alone. Older versions left files that say `submitted` where the record says `reset` or `expired`, and a list of old attempts must not fill with warnings nobody can act on.
- **An end entry that only the file has** (`## Submitted` or `## Ended`) is marked `unrecorded: true` in `execution show`, and nothing is derived from it: not the state, the latest word, the last update or what the attempt waits on.
- **Reports, handoffs and resumes** go on and leave the file's end as it is. An `outcome` or `ended_at` alone, or one that breaks its rule, stops none of them; every other error in the file still does.
- **A submit puts its own end** in place of the file's, and its answer carries the warning, which says what stood there. A release, a revoke or an expiry leaves a whole end (both keys) that is there: whose it is can't be told, and the record has the true one.
- **Nothing revives an attempt that ended here:** a pull that takes the end out of its file changes nothing, and the next write that touches the issue records it again. A file with another outcome is the same warning, in `execution show`.

**A killed submit is finished once:**

- **The journal entry of the `## Submitted` append stays open until the row has the end.** Settling an entry whose file has exactly the revision it wrote, and ends with `## Submitted`, records that end in the row. Until then a reader that sees the open entry shows the attempt as submitted.
- **The claim the write was made under outlives the settling.** Settling moves the epoch on as before and ends the project's claims, but takes along the claim on the entry's own issue, for a submit's or an execution entry's write: only one still held in that epoch, with its lease running and granted no later than the write began. Claims are granted under the project lock, which the write held, so nobody else can hold that one.
- **The same submit sent again** answers with the attempt it finished (`opened: false`), adds no entry and releases the claim as asked. Everything a person would see must be the same: the issue is in review already, the file ends with a `## Submitted` of the same text, state, branch and revision, the work is at the same place, and the issue, its evidence and its Git links weren't written after that file. Anything else is a submit of its own, on the next attempt.

**Accepted limits:** "written after" goes by the files' modification times, so a checkout that touches the issue in between makes the next submit a new attempt. A pull that changes the file between the kill and the settling leaves the entry blocked and the attempt running, since nothing tells the submit's end from the pull's: the same submit sent again then ends it, without a second entry if the file still ends with the first. A submit killed after everything was recorded, but before its receipt, has released its claim: sending it again is `conflict.claim_lost`, with the issue in review and the attempt submitted.

## 2026-12-28: an attempt started here outlives its file (SHIP-751)

An attempt's runner and dispatch key stood only in its file, which is in Git. Once a pull took the file away, the attempt was in no list, its runner was asked nothing, and its next report made the file again without its runner.

**The record.** `runtime.sqlite` keeps what each attempt was started with on this machine: actor, surface, runner, dispatch key and `retry_of` ([data folder](../../packages/store/docs/data-folder.md#starts-made-here)). As for a control ([ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-control-given-here-outlives-its-file-ship-749)), the row is written in the transaction that ends the file's journal entry, so it is there exactly when the file was put in place, a killed start included.

**What it does:**

- **An attempt that runs here is shown and asked** whatever became of its file: in the lists, `execution show`, `issue show`, the context pack, the overlaps, the web app and its runner's groups. `missing` says `missing`, or `altered` for a file that can't be read. Its reports aren't shown, since only the file has them.
- **Its issue, runner, dispatch key and `retry_of` are the record's.** A file that says otherwise is the warning `execution.holder_mismatch`.
- **Its file is the one with its UID,** under any name. A report goes there.
- **Its next report makes a missing file again,** with everything the record has. The earlier entries are gone from it; Git has them.
- **The warning `execution.missing`** is on such an attempt while it runs, and names the commands that end it: `shipfr issue release` for its holder, `shipfr issue revoke` for anyone else. Once it has ended there is no warning. An attempt without a file that ended is in no list, and `execution show` still tells of it.

**Another attempt's file under its name** is never written. A report is refused (`validation.failed`, `details.reason: "another_attempt"`), and the hint gives the way on: release and start again, which opens the next number, or rename that file. A release, a revoke and a submit are never held up: the end is recorded, the claim is free, and the answer has the warning that the file wasn't written.

**An ID given here is never given again,** on another issue with the same number either.

**No alarm** for an attempt that ended, so none after `shipfr prune`. None off the home branch ([ADR 0008](0008-worktrees-share-the-registered-checkout.md)), where the file may never have been; the attempt still counts there.

**Without a row,** an attempt goes by its file alone, as before: one from before the upgrade, and one started through an older ShipFR that uses the same data folder. A backup leaves the rows out.

The table doesn't raise the schema version, for the reason given for the decisions ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-28-a-decision-given-here-outlives-its-file-ship-710)).
