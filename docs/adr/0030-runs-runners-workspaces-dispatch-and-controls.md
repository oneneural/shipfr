# ADR 0030: Runs: runners, workspaces, dispatch keys and controls

- **Status:** Accepted, 2026-12-07, with the coordinator's go on SHIP-335 (calls 1 to 11 accepted as proposed, option A each). Runner and workspace built 2026-12-07 (SHIP-335.1); dispatch keys and `retry_of` built 2026-12-07 (SHIP-335.3); overlap and the worktree path built 2026-12-07 (SHIP-335.2); controls from the CLI and the service built 2026-12-07 (SHIP-335.4); MCP control tools, the pending-control warning, runner check-ins and `blocked` built 2026-12-07 (SHIP-335.5); cancel and retry from the web built 2026-12-07 (SHIP-335.6). Amended 2026-12-27 ([seals](#2026-12-27-a-control-counts-when-this-machine-can-verify-it-ship-708)), 2026-12-28 ([a control outlives its file](#2026-12-28-a-control-given-here-outlives-its-file-ship-749), [a dispatch key names one attempt for good](#2026-12-28-a-dispatch-key-used-here-names-one-attempt-for-good-ship-751)) and 2026-12-29 ([a person's cancel is the person's to take back](#2026-12-29-a-persons-cancel-is-the-persons-to-take-back-ship-650)).
- **Date:** 2026-12-07
- **Task:** SHIP-335.1, in M4 (slice 5, SHIP-335); the format for SHIP-335.2 to SHIP-335.6 and catalog items SHIP-184, SHIP-186 and SHIP-187
- **Deciders:** the maintainers
- **Amends:** [ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md) (three frontmatter keys and one entry kind on an execution) and [ADR 0020](0020-browser-writes.md) (the browser may write cancel, retry and withdraw, from SHIP-335.6)

## Summary

An agent's attempt at an issue says what runs it and where it works, can be started once by a key a runner keeps, and can be asked to stop or start again by anyone, with the runner's answer on record. As decided:

- **An attempt is an execution** ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)). A retry is the issue's next execution, with `retry_of` naming the one it retries. No new attempt record (call 1).
- **A runner** is the program that runs the agent and can act on a control: a harness such as Herdr, an orchestrator, or the agent session itself. The attempt names it in a `runner` frontmatter mapping, written at start (call 3).
- **Where the attempt works** is a `## Workspace <n>` entry, appended by the claim holder; the latest one wins. The worktree is Git's name for it, never a path (calls 7, 8).
- **Overlap** between live attempts that share paths is a warning, derived on read; nothing is reserved or blocked (call 9).
- **A dispatch key** names one attempt for good, per project, in its frontmatter: a resend returns that attempt in any state (call 6).
- **Cancel and retry are controls:** a file in `.shipfr/controls/`, answered by an acknowledgement file beside it, first answer winning by name. ShipFR never starts, signals or kills a process (calls 2, 4, 5, 10).
- **Format v1 holds.** `schema_version` stays 1, no `outcome` value is added, and older builds read every new file with notes only.

| Part | Built by |
| --- | --- |
| `runner` frontmatter, `## Workspace <n>` entries, the place on every surface | SHIP-335.1 |
| Overlap warnings, the worktree's absolute path in `runtime.sqlite` | SHIP-335.2 |
| `dispatch_key` and `retry_of` | SHIP-335.3 |
| `.shipfr/controls/`, cancel and retry from the CLI, derived states | SHIP-335.4 |
| MCP control tools, the pending-control warning, runner check-ins, `blocked` | SHIP-335.5 |
| Cancel and retry from the web | SHIP-335.6 |

## Context

ADR 0014 made each claim's work on an issue an execution: one file per attempt, numbered per issue and kept after it ends, appended to only by the live claim holder at its generation, its frontmatter changed once (`ended_at` and `outcome`). Liveness lives in `runtime.sqlite`. What it lacks is the link between attempts, any way for someone other than the holder to ask something of an attempt, and where the work happens. ADR 0014 bans machine paths in the file.

Older builds read new things in three ways: an unknown frontmatter key is kept and noted as `metadata.unknown_key`; an unknown level-2 heading is kept and noted as `execution.unknown_entry`; an `outcome` outside ADR 0014's list makes the file invalid, and ShipFR never writes an invalid file. So new keys and entries are safe, and a new outcome value is not.

ADR 0028's checkout capture already reads a folder's repository, branch, head, `origin` and changed paths through the store's Git reader (5 seconds, no `GIT_*` variables), matching the binding by the common Git directory. `idempotency_key` receipts live in `runtime.sqlite` for 7 days, so they can't serve as a durable dispatch key. ADR 0029 gives an ask and an answer as two files created exclusively, the first answer winning by name.

Brief 12.6: fencing protects ShipFR's state and cannot stop a stale agent editing its own checkout. Brief 12.10: path reservations and overlap detection are advisory.

## Decision

### The attempt's frontmatter: runner, dispatch key, retry of

Three optional keys, written when the execution file is created and never changed, after `started_at`:

```yaml
---
schema_version: 1
uid: "01a24f00-0000-7000-8000-000000000002"
id: "ATL-44-e2"
project_uid: "019a0000-0000-7000-8000-000000000000"
issue_uid: "01a24ec2-c36b-7a0f-9984-0fe663c0e951"
agent: "claude-1"
actor: "claude-1"
via: "mcp claude-code"
session: "019aa1c2-0000-7000-8000-00000000abcd"
generation: 3
started_at: "2026-12-07T11:00:00Z"
runner:
  name: "herdr"
  instance: "claude-1"
  controls:
    - "cancel"
    - "retry"
dispatch_key: "ATL-44-e1-c1"
retry_of: "ATL-44-e1"
---
```

| Key | Meaning |
| --- | --- |
| `runner.name` | The runner, in the form of an agent profile name but longer: a lowercase letter, then up to 63 lowercase letters, digits and `-` (`herdr`, `symphony`, `claude-code`) |
| `runner.instance` | Optional: which instance of the runner (a pane, a worker, a job), one line of at most 100 characters. Gives a runner back its own attempts after it reconnects |
| `runner.controls` | The controls the runner acts on, written in the order `cancel`, `retry`; left out when none. A control the runner doesn't list is `unsupported` the moment it is asked |
| `dispatch_key` | Optional, SHIP-335.3. A start with this key returns this attempt and never starts another |
| `retry_of` | Optional, SHIP-335.3. The attempt this one retries, by ID: an issue's attempts form a chain |

A `runner` with another key, a bad name, a multi-line or long instance, or a control outside the list is `invalid_input` at start and writes nothing. Read from a file, a runner never makes the file invalid, so its holder can always append: a mapping that breaks the rule (not a mapping, a bad name, a bad instance, `controls` not a list) is ignored with the warning `execution.runner_ignored`, and the attempt has no runner; a control this build doesn't know is ignored with the note `execution.unknown_control`, and the known ones are kept. Other keys of the mapping are kept and not read.

**Where the runner comes from,** at `execution start`, `issue claim --start` and `issue next --claim --start` (MCP `issue_claim` and `issue_next` with `start: true`):

1. the CLI's `--runner <name>`, `--runner-instance <id>` and `--controls cancel,retry` (or `none`), or MCP's `runner` argument;
2. else `SHIPFR_RUNNER`, `SHIPFR_RUNNER_INSTANCE` and `SHIPFR_RUNNER_CONTROLS` (comma-separated), which a harness sets in the agent's environment. `shipfr mcp start` reads them when it starts, and the CLI on each start. Both check them by the rules above and refuse a bad value as a usage error naming the variable, `mcp start` before it serves anything. `--controls` and `SHIPFR_RUNNER_CONTROLS` read alike: `none`, or nothing, for none, else each a known control; `none` beside a control is refused;
3. else, for an MCP session, the session itself: its client's name, lower-cased with other characters as `-` (`Claude Code` is `claude-code`; `mcp` when nothing is left), with `controls: [cancel]`, since it hears of a cancel on its next call;
4. else, from the CLI, no `runner` key: the attempt supports no controls and is shown as one ShipFR can't cancel or retry.

A runner without a start is `invalid_input`: only a start writes it.

### Where the attempt works: Workspace entries

A new entry kind, appended like Progress and only by the claim holder at its generation. The latest one is the attempt's place.

```markdown
## Workspace 1

- At: 2026-12-07T11:00:05Z
- Repository: atlas
- Branch: atl-44-share-links
- Head: 6b5c4d1d0f3e9a1c2b7d8e4f5a6b7c8d9e0f1a2b
- Base: origin/main
- Worktree: wt17
- Isolation: worktree
- Source: checkout

### Paths

- apps/web/src/share.ts
- packages/core/src/share-token.ts
```

| Fact or field | Meaning |
| --- | --- |
| `Repository` | A key of the descriptor's `repositories`. Read from Git: matched by the common Git directory (this machine's binding), else by the normalized `origin` remote. Left out when none matches |
| `Branch`, `Head`, `Base` | As a checkout capture's `branch` record (ADR 0028). `Head` is left out on an unborn branch; without a base there are no paths. When the diff with the base fails without timing out (a stale `origin/HEAD`, no merge base in a shallow clone), the entry is written without `Base` and paths; ADR 0028's capture still refuses then |
| `Worktree` | `main` for a repository's main work tree, else Git's name for the linked worktree (the last part of its Git directory, `<common dir>/worktrees/<name>`). Never a path. Told or read: letters, digits, `.`, `_` and `-`, at most 100; a name read from Git that breaks this is left out |
| `Isolation` | `shared`, `worktree` or `clone` when read; `container`, `vm` or `remote` only when told. Left out when unknown |
| `Source` | `checkout` (read from Git) or `told` |
| `Paths truncated` | How many changed paths were left out past 500 |
| `### Paths` | Changed paths from `diff --name-only <base>...HEAD`, relative to the repository, at most 500 |

Facts are written in this order, each only when known. At least one of repository, branch, worktree, isolation or paths is present.

- **Isolation read from Git:**
  - `shared`: the folder is the bound repository's registered checkout on this machine (its binding's `path`), which [ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md) shares with the queue;
  - `worktree`: another work tree of the bound repository (the same common Git directory);
  - `clone`: another clone, matched only by its `origin` remote.
- **Read automatically:** when the attempt opens (Workspace 1 goes in the new file, one write) and when it submits (just before `Submitted`, the same append), if the folder is a work tree; and on `execution progress` and `execution handoff` with `--checkout` (MCP `checkout: true`), just before the posted entry in the same append.
- **The folder** is the caller's: the CLI's current folder, or `--folder <absolute path>`; MCP's server folder, or its `folder` argument, since an MCP server runs where the client was launched. A relative folder is `invalid_input`. The folder is never written.
- **At submit,** a folder that isn't named may not be the attempt's: an MCP server's own folder is where its client was launched. So an MCP session submits from the folder its start named, unless the submit names one. And a submit that names no folder records nothing when the attempt's latest place was told, or was another repository or worktree than the folder read; the latest place stands.
- **Git is read before the project lock,** as ADR 0028's capture does; the binding is matched under it. A folder outside a work tree, or no Git, writes no Workspace entry and fails nothing. Only an asked `checkout` then warns, `execution.no_checkout`.
- **Told:** `--isolation`, `--worktree-name`, `--repository`, `--path` (repeatable) and `--branch` (MCP `workspace`), with `Source: told`, for a sandbox ShipFR can't read. On `execution handoff`, whose `--branch` is the handoff's own, `--branch` joins the told place only beside another of these. A told repository must be one of the project's. A told place and `--checkout` together are `invalid_input`.
- **Idempotency:** a post's `checkout` and told place are part of its `idempotency_key` input; the folder, a machine path, is not.

The place is said the same way everywhere, each part only when known: "on `<branch>` in worktree `<name>` of `<repository>` (`<isolation>`)". It appears in `issue show`'s Execution line, `execution show` (with the runner, "herdr pane-3, acts on cancel and retry"), `execution list` (a WHERE column, only when a listed attempt has a place), the context pack's last handoff, MCP results (`runner` and `workspace` on every execution summary), and the web's Agent work panel, agents views and record page (with the changed paths).

The absolute path of the worktree is kept in `runtime.sqlite` and shown only on this machine (built in SHIP-335.2):

- **Columns:** `executions.worktree_path` and `executions.common_dir` (runtime schema 6), the work tree's root and its common Git directory, both absolute.
- **Set** when the attempt opens with a place read from Git, on each post that reads one, and at submit; a told place clears them, and an ended row never changes.
- **Shown** as "Worktree path" in `execution show` ("`<path>` (this machine)") and as `worktree_path` on the execution summary (null on another machine, or when unknown). It is never written to a file.
- **At submit** with no folder named, the folder read must be the recorded worktree path; with none recorded, the latest Workspace entry and the one read must name the same `Repository` (one of the project's repository keys, matched by the binding, else by `origin`) and the same worktree name, and two that name no repository never match.
- **A diff Git can't make** (no merge base, a shallow clone) still records the place, without a Base or paths, and warns `execution.diff_unavailable`.

### Overlap (SHIP-335.2)

Advisory and derived on read; nothing is stored or blocked. Built 2026-12-07.

- **A live attempt's known paths:** its latest Workspace entry's paths, its latest Handoff's `Files`, and the paths of the issue's Git link records for its branch (ADR 0028).
- **`execution.overlap`:** two live attempts (`running` or `waiting`) of one project, in the same repository (the latest Workspace entry's `Repository` key; without one, the same common Git directory recorded on this machine), share a path. `details` names the other attempt, its issue, the first 20 shared paths and the count.
- **`execution.shared_worktree`:** two live attempts on this machine record the same worktree path in `runtime.sqlite`, whatever their paths. It replaces `execution.overlap` for that pair and still lists any shared paths.
- **Shown** in `execution show` (an Overlap line each, and the warnings), `execution list` (an OVERLAPS column, only when a listed attempt overlaps), `issue show` (on the Execution line, and the warnings), the context pack's last handoff (`- Overlap:` lines), MCP and HTTP (`overlaps` on every execution summary, and the warnings), the Agent work panel and agents views, and in the result of the write that recorded the paths: a start, a claim or next with start, and a progress or handoff post. A write's overlaps are read after the write. A submit's result carries none: the attempt ends there, so it overlaps nothing.
- **Said** as "shares `<path>` and `<n>` more paths with ATL-43-e1 (ATL-43)", or "works in the same worktree as ATL-43-e1 (ATL-43)".
- Paths are compared exactly, relative to the repository; a handoff's `Files` item is read without a leading `./`, a trailing `/` or a trailing note in parentheses (`src/a.ts (new)`). Overlap never claims work is conflict-free.

### The dispatch key (SHIP-335.3)

- `dispatch_key` on every start: `execution start`, `issue claim --start`, `issue next --claim --start`, MCP `issue_claim` and `issue_next` with `start: true`, and the HTTP API's `startExecution`, `claimIssue` and `nextIssue`. 1 to 200 characters of `A-Z a-z 0-9 . _ : / -`; anything else is `invalid_input`, and so is a key or `retry_of` without a start.
- **Under the project lock,** before claiming, ShipFR looks for an execution of the project whose frontmatter `dispatch_key` equals the key. The files are the authority, with no cache: it reads every execution file's bytes and parses only those whose frontmatter could name the key (its `dispatch_key` line's plain or simply quoted value is the key, or the value is anything else, such as a YAML escape). At 2,000 execution files this adds 20 to 30 ms to a start at the service, against 150 ms for parsing them all, whatever the key's length (built, SHIP-335.3 and SHIP-335.4).
  - **Found:** that attempt is returned in whatever state it is, ended included, with `change: "unchanged"` and `dispatched: true` beside it (built: a field of the answer, not `details`). Nothing is claimed or written. `claim` is the caller's live claim on that attempt's issue, or null when it holds none; `issue next` returns that issue as it is now, even if it isn't ready.
  - **Not found:** the start runs and writes the key into the new file.
- **A keyed start over the caller's own live attempt** at the issue, started without this key, is `invalid_input` (`reason: "live_execution"`, built): returning that attempt would leave the key naming nothing. When that attempt's file is missing (a start killed before its file landed), the start makes the file again, with the key.
- **A start killed at any step** leaves at most one attempt with its key: a resend finds the file, or makes it (the next number, when the write was settled before the resend).
- A key or `retry_of` in a file that isn't of this form is read as absent, with an `execution.dispatch_ignored` warning; the file stays valid.
- **`retry_of`** must name an execution of the same issue, else `invalid_input` (`field: "retry_of"`). `execution show` lists the attempts chained to the shown one, oldest first, and `execution list` shows each one's `retry_of`.
- One key names one attempt for good: across a service restart, a lost `runtime.sqlite` and another machine. Another attempt needs a retry, which carries a new key.
- **A retry's dispatch key is its control's ID** (`ATL-44-e1-c1`), so a runner that sees one accepted retry twice starts it once.
- `idempotency_key` keeps its meaning (a resend of the same call within 7 days). Both may be given.

### Controls and acknowledgements (SHIP-335.4 to SHIP-335.6)

Two files per control, written as ADR 0029's request and resolution are: under the project lock, after the pause check and with the write journal; created exclusively through a temporary file hard-linked to its name; never edited or deleted by ShipFR; with an `idempotency_key`. The execution file is never touched, so ADR 0014's fence stays as it is.

| Path | Holds |
| --- | --- |
| `.shipfr/controls/<execution ID>-c<n>.md` | One control on the attempt; `n` is one more than the highest of the attempt's controls, found under the lock and numbered again on a lost race up to three times |
| `.shipfr/controls/<control ID>-ack.md` | Its acknowledgement. The first one wins by name; a second is `control.acknowledged`, naming the first |

```yaml
---
schema_version: 1
uid: "01a24f10-0000-7000-8000-000000000003"
id: "ATL-44-e1-c1"
project_uid: "019a0000-0000-7000-8000-000000000000"
issue_uid: "01a24ec2-c36b-7a0f-9984-0fe663c0e951"
execution_uid: "01a24ec2-d000-7000-8000-000000000001"
kind: retry
actor: "dana"
via: "web"
created_at: "2026-12-07T10:40:00Z"
---
The tests hang on the port clash; start again from main.
```

```yaml
---
schema_version: 1
uid: "01a24f11-0000-7000-8000-000000000004"
id: "ATL-44-e1-c1-ack"
project_uid: "019a0000-0000-7000-8000-000000000000"
issue_uid: "01a24ec2-c36b-7a0f-9984-0fe663c0e951"
control_uid: "01a24f10-0000-7000-8000-000000000003"
outcome: accepted
runner: "herdr"
actor: "claude-2"
via: "mcp claude-code"
created_at: "2026-12-07T10:41:12Z"
---
```

- **A control:** `kind` is `cancel` or `retry`; the body is the reason, optional Markdown of at most 16 KiB; `agent`, `via` and `session` attribute it as [ADR 0021](0021-comments-are-one-markdown-file-each.md) does.
- **An acknowledgement:** `outcome` is `accepted`, `refused` or `withdrawn` (the asker's or a person's taking back of a control not yet acknowledged). The body says why: required for `refused`.
- **Refused at write:** a cancel of an ended attempt (`execution.ended`); a second pending control of the same kind on one attempt (`conflict.control_pending`, naming it); an unknown attempt (`not_found.execution`). Built: "pending" here is any control still open, `pending`, `unsupported` or `accepted` and not done; a withdrawn, refused or done one lets the attempt be asked again, as the next number. A withdrawal by anyone else is `control.person_required`; a refusal without a reason is `invalid_input`. A cancel is refused with `store.runtime_invalid` while the runtime store can't be read and the attempt's file records no end, since it may name an ended attempt and then block the next cancel.
- **Who:** anyone, through any surface, attributed and shown (call 10).
- **Retry of a live attempt is allowed:** the runner ends it (released) and starts the next with `retry_of` (call 4).
- **A cancelled attempt ends as ADR 0014 has it:** `released` by `issue release`, or `revoked`. "Cancelled" is derived from the acknowledged cancel, and the `Ended` entry gets a `Control: <control ID>` fact when the release names it (call 5). Built: `issue release --control <id>` (`control` on `releaseClaim`) names a cancel or retry of the attempt it ends, else `invalid_input` (`field: "control"`) and nothing is released. A control refused or withdrawn by an acknowledgement that counts is closed, so naming it is `invalid_input` too. On a paused project a release that names a control is refused with the pause's error, since the attempt's file can't be written then; a release without it still ends the claim.

States, derived on read and never stored:

| State | When |
| --- | --- |
| `pending` | No acknowledgement, and the attempt's runner lists the control |
| `unsupported` | No acknowledgement, and the runner doesn't list it, or there is no runner |
| `accepted` | Acknowledged `accepted`, not yet done |
| `refused` | Acknowledged `refused` |
| `withdrawn` | Acknowledged `withdrawn` |
| `done` | Cancel: the attempt ended after the control was made. Retry: an execution exists whose `dispatch_key` is the control's ID |
| `blocked` (SHIP-335.5) | Pending or accepted, not done, with a reason: `claim_held`, `live_attempt`, `issue_blocked` or `issue_closed` (a retry), `stalled` (accepted longer ago than the lease length), `runner_unseen` (pending, and the runner hasn't checked in since, for longer than the lease length) |

**How a runner learns** (SHIP-335.5):

- An agent session that is its own runner hears of a control on its next call on the issue: the warning `execution.control_pending`, with the control's ID, kind, reason and who asked. `execution_show`, `execution_resume` and `issue_context` carry the attempt's controls.
- A harness calls `control_list` (CLI `shipfr control list --runner <name> [--instance <id>]`), which records its check-in in `runtime.sqlite` and answers in four groups: `to_answer` (pending controls on its attempts), `to_start` (accepted retries with no attempt yet, each with its dispatch key), `to_stop` (its attempts ShipFR no longer counts: claim revoked, expired or reset, or the issue closed; a superseded claim isn't one, as built) and `blocked`.
- After a service restart the journal settles a cut-off control write, and every state is recomputed from the files and `runtime.sqlite`. After a client reconnect, ADR 0014's handle carries the attempt and `execution_resume` returns its pending controls.
- Events: `control.created` and `control.acknowledged`. The watcher arms `controls/` as it does `git-links/`. Built: a control or acknowledgement file changed outside ShipFR gives `control.changed`, naming the control (an acknowledgement by its control's ID and `control_uid`).
- Built (SHIP-335.5): `blocked` is judged only for a control that is pending or accepted and not done, the first reason that holds winning, in this order: `issue_closed` and `issue_blocked` (a retry whose issue is in a done or canceled state, or has `blocked` set), `claim_held` (a retry whose issue has a live claim other than the retried attempt's own, with no attempt under it), `live_attempt` (the same, with an attempt running under it), `stalled` (accepted longer ago than the lease length), `runner_unseen` (pending, made longer ago than the lease length, and its runner not seen since). The lease length is the attempt's claim lease while that claim is live, else the default of 60 minutes. The runner is seen by a check-in that lists the attempt (the same runner name, and no instance on one side or the same on both, as `control list --runner` matches), by the check-in being answered now, or when the attempt's holder called on the issue (a claim, renew, progress or handoff), as an agent session that is its own runner does. A new control is judged on the same rules, so a retry on an issue someone else holds answers `blocked` at once. A blocked control still counts as open for `conflict.control_pending`.
- Built (SHIP-335.5): a check-in is one row per project, runner name and instance (`''` for none) in `runtime.sqlite`, schema 7, with the time it was last seen. Only a list without `issue` or `execution` records it, after every read has succeeded (`recorded` in the answer): a partial or failed list never moves it. `to_answer` and `to_start` are worked out from the files each time: an unanswered or accepted retry is listed on every check-in until it is answered or an attempt takes its dispatch key, never twice in one answer, and a blocked one too (with its reason in `blocked`). `to_stop` lists the runner's attempts that ended revoked, expired or reset since `since` (the `checked_in_at` of the last answer the runner acted on, else its previous recorded check-in; every such attempt without either), less five seconds and to the second, so a stop is listed twice rather than lost, and its live attempts on a closed issue with their own state. A runner that passes `since` hears again what an answer lost on a reconnect told. A superseded claim isn't listed: the session that resumed it carries the attempt on. With `--instance`, the runner's attempts that name that instance or none.
- Built (SHIP-335.5): the warning `execution.control_pending` comes once per control with no acknowledgement that counts on the caller's live attempt, on `issue claim` and `issue renew`, `execution progress`, `execution handoff`, `execution resume` and `issue context`. It costs one runtime read and one listing of `controls/`, then reads only the attempt's control files. `execution show` and `execution resume` carry the attempt's controls as `controls`, left out when it has none; the context pack has no controls section, since the warning on `issue context` already names each unanswered one. `issue_release` takes `control` over MCP.
- Built (SHIP-335.6): the web cancels, retries and withdraws. `cancelExecution`, `retryExecution` and `ackControl` joined the browser's list (ADR 0020); a page leaves `author` out and the service makes it the local user with `via: web`, refusing the write with a hint naming the CLI command when it can't tell who that is. A page's `ackControl` may only withdraw: an acceptance or refusal from a page is `invalid_input` (`field: "outcome"`), since only the runner answers. `listControls` and `showControl` stay token calls: a page reads an attempt's controls on `showExecution`. The issue's Agent work panel shows Cancel (on a live attempt) and Retry when the attempt's runner lists each and no control of that kind is open, in a project ShipFR writes on an issue file that reads (one check for the panel and the palette). Retry is also left out when its issue would block it at once, by the blocked rules above: the issue in a done or canceled state, marked blocked, or held by a claim other than the retried attempt's own. A line says why when the runner doesn't take one, no runner started it, or the issue would block a retry, each control with its state, who asked and when, its reason, the runner's acknowledgement and the attempt a retry started, Withdraw on one not yet acknowledged, and the attempts chain once there was a retry. The palette's "Cancel the agent's attempt…" and "Retry the agent's attempt…" are offered on the same terms and open the same form on the open issue, at its reason; one that no longer applies when it arrives, or that the panel doesn't take within two seconds, is dropped with a notice in the status bar saying why. A pending control turns `runner_unseen`, or an accepted one `stalled`, with time alone and no event, so the page reads the attempt again a second after the attempt's lease (its own claim's, else an hour) from when it was made or accepted. The record page shows the attempt's controls and chain, read-only. Each answer reaches the page live through `control.*` events. Pending controls in the agents views aren't built.
- Built (SHIP-335.4): the states are worked out in this order: a counting withdrawal, then refusal, then `done`, then a counting acceptance, then `pending` or `unsupported`. A cancel's attempt that ended at an unknown time counts as ended after the control. An acknowledgement that breaks the format, names another control, refuses without a reason or withdraws as neither the asker nor a person doesn't count: the control is read as unanswered, with the note `control.ack_ignored`, and a second acknowledgement is still `control.acknowledged`. The acknowledgement's file is named from its control's file, as reads find it, and its `id` is the control's `id` and `-ack`, so the answer to a renamed control counts (each file warns of its name). List, show, numbering and the open-control check all read every Markdown file in `controls/` but acknowledgements, so a renamed control is found by its `id` in each.

**Surfaces:**

| Surface | Adds |
| --- | --- |
| CLI | `execution cancel <ref> [--reason]`, `execution retry <ref> [--reason]`, `control list`, `control show <id>`, `control ack <id> --accept\|--refuse --reason \| --withdraw`; `--dispatch-key` on starts |
| MCP | `execution_cancel`, `execution_retry`, `control_list` and `control_ack` (four tools); `dispatch_key` on `issue_claim` and `issue_next`. Tool counts are taken from main when each subtask lands |
| HTTP | `cancelExecution`, `retryExecution`, `listControls`, `showControl` and `ackControl`, as `POST /v1/<method>`. The browser may write cancel, retry and withdraw as the local user, with `via: web` |
| Web | Cancel and Retry in the Agent work panel and the palette; the control's state and acknowledgement, the attempts chain, the place and overlap warnings; pending controls and overlaps in the agents views; controls in the record page's timeline. As built (SHIP-335.6): the record page shows its controls and chain in a section of their own, read-only; the agents views show overlaps and not yet pending controls |

## Consequences

- An attempt's history stays in one place: the issue's executions, chained by `retry_of`. Every reader, the fence and the handle stay as ADR 0014 built them.
- A runner needs no setup: a harness sets three environment variables, and an MCP session is its own runner.
- Where work happens is visible on every surface without putting any machine's folder layout in the project. The worktree name is unique within one clone only, so two machines may both show `wt17`; the repository and branch tell them apart.
- A Workspace entry costs one Git read before the lock on each start and submit, within ADR 0028's limits; outside Git it costs nothing.
- ShipFR still never controls a process: a runner that ignores a control leaves it pending, then `blocked` with a reason. `issue revoke` ends ShipFR's side.
- Older builds (v0.11.0-pre.8 and earlier) read a file with a `runner` key and Workspace entries as valid, with `metadata.unknown_key` and `execution.unknown_entry` notes, and leave it unchanged. They append to it as before.

## Alternatives considered

- **A new run record grouping executions** (call 1 B): a second record for the same thing, with its own numbering.
- **Controls as entries in the execution file** (call 2 B): needs an exception to "only the live claim holder writes an execution". **Controls in `runtime.sqlite` only** (call 2 C): lost with the store, never seen on another machine.
- **Runner profiles registered per project** (call 3 B): one more setup step before anything works.
- **A new `cancelled` outcome** (call 5 B): older builds would read every cancelled attempt as invalid and stop writing the project's executions.
- **A dispatch key per issue** (call 6 B) can't serve `issue next`; **in receipts** (call 6 C) it is machine-local and gone after 7 days.
- **The place in frontmatter at open only** (call 7 B): often wrong, since agents create the branch or worktree after they start.
- **The worktree's relative or absolute path in the file** (call 8 B, C): puts a machine's layout in the project, against ADR 0014.
- **Declared path reservations** (call 9 B) and **overlap across projects** (call 9 C): more to build and explain than brief 12.10 asks.
- **Cancel and retry only by a person** (call 10 B): the coordinator agent couldn't stop or restart an executor.
- **One `execution_control` tool with an action** (call 11 B): a tool whose arguments change meaning with its action.

## 2026-12-27: A control counts when this machine can verify it (SHIP-708)

A control and its acknowledgement are project files, so they also come with a pull. ShipFR took their `actor` and `via` at their word.
Now both are sealed with the data folder's review key, as reviews ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md)) and resolutions ([ADR 0029](0029-requests-to-people-and-the-agent-delegate.md)) are.

- **Format:** `seal` is a new optional key of both; `schema_version` stays 1. A valid control whose seal doesn't verify gets the note `control.unverified`, and such an acknowledgement `control.ack_ignored`.
- **The state `unverified`** names nobody: `actor`, `via` and `reason` are null, and what the file says is in `from_file`, marked as the file's on every surface.
- **An agent** hears `execution.control_unverified` in place of `execution.control_pending`: a fixed sentence with the file's name, that says to go on and to tell its person. A silent drop would lose a person's real cancel from another machine.
- **A runner** gets `to_answer`, `to_start` and `to_stop` only for attempts in this machine's runtime store and controls that verify. The others that still ask something are in `unverified`.
- **A person's own control** is answered only by an acknowledgement that verifies. The runtime store, when it knows the attempt, says whether it ended, and a retry is done only by an attempt it knows.
- **An unverified control blocks nothing.** A person asks again, or dismisses it with a withdrawal, which no agent can.
- **One that is over warns nobody.** Every control from before has no seal, and most are long done. `over` says that it would move nobody even if its writer were known, so no agent, runner or page raises it. While an attempt runs, no file from elsewhere makes a cancel of it quiet.
- **One person, two machines:** a cancel given on one is unverified on the other. The agent's warning, `control show` and the issue page say to ask again there. Trusting another machine's key for controls is left out: a key is trusted for the reviews of one backup, by a person.
- **At the upgrade,** a control still waiting has no seal and turns unverified, and the agent says so on its next call. A receipt proves only a keyed write, for 7 days, so it isn't used as a proof. An answer or a release that names such a control still works.

## 2026-12-28: A control given here outlives its file (SHIP-749)

A control and its answer are files in Git, so a pull can take them away or alter them. A person's cancel then reached nobody, and a retry that was refused or withdrawn asked again once its answer was gone.

**The record.** `runtime.sqlite` keeps one row for each control ShipFR seals on this machine, and one for each acknowledgement ([data folder](../../packages/store/docs/data-folder.md#controls-given-here)): who, what, on which attempt, when, and the outcome. Not the reason. As for a decision ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-28-a-decision-given-here-outlives-its-file-ship-710)), the row is written in the transaction that ends the file's journal entry, so it is there exactly when the file was put in place, a killed write included.

**What it does:**

- **A control given here asks until it is answered here,** whatever became of its file. The list, `control show`, `execution show`, the runner's groups and the agent's warning all have it, with `missing`: `missing`, `altered`, or `no_key` when no key here can check it.
- **An answer given here ends its control for good.** It answers the control with its UID and its ID, so dismissing a copy never ends the first.
- **One control is asked once.** Its sealed file holds it under any name, its own name first. A second sealed file is a copy. When no sealed file is left, one ShipFR can't vouch for that has its UID or its name is that altered file, not a second control. An edited copy beside the sealed file goes by its own file's name, so dismissing it never answers the first. A renamed control's answer is also looked for under the control's own ID.
- **A number given here is never given again,** since a retry's ID is a dispatch key.
- **It never makes a file a person's.** An altered file's text is only in `from_file`. The agent's warning says who asked and that the file is missing or altered, and nothing from the file.

**A retry starts once.** The row also keeps which attempt a start with the retry's key opened, and the retry is `done` when either the row or an attempt's file says so. So `shipfr prune`, a cleared folder or another branch can't offer it to a runner again. A start with that key, once the attempt's file is gone, is `not_found.execution` and opens nothing; only the attempt's own holder, while it runs, gets its file made again.

It is recorded with the attempt's file, not with the claim before it. A start killed between the two has nothing running, so the retry is still offered, and the same key finishes it.

**A person ends it.** While such a control is open it has the warning `control.missing`, which names the command that withdraws it. The answer is a new file under the control's ID; the control's own file is not put back. Once it is over, a control without a file is no longer listed, and `control show` still tells of it.

**Off the home branch** ([ADR 0008](0008-worktrees-share-the-registered-checkout.md)) it still asks, without `control.missing`: that branch may not have the file. Whether it is over comes from the record: the answer, the retry's start, and the attempt's row when the attempt's file isn't there.

**Without a row,** a control, an answer and a start count by their files alone, as before: those from before the upgrade, and those through an older ShipFR that uses the same data folder. So a retry an older ShipFR started is offered again if its attempt's file goes. A backup leaves the rows out, a fork starts with none, and a project added again finds its own.

**When `runtime.sqlite` can't be read,** a list has the files alone and says so (`claims.unavailable`).

The tables don't raise the schema version, for the reason given for the decisions.

## 2026-12-28: A dispatch key used here names one attempt for good (SHIP-751)

[The dispatch key](#the-dispatch-key-ship-3353) made the files the authority. A pull, `shipfr prune`, `git clean` or another branch can take an attempt's file away, and the same start sent again then opened a second attempt.

- **The record is asked first,** then the files. It has the key of every attempt started on this machine ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-started-here-outlives-its-file-ship-751)). The files still answer for attempts that came from elsewhere.
- **A used key answers with its attempt,** `dispatched: true`, in whatever state it is, with `missing` when its file is gone. This replaces the `not_found.execution` that a retry's key had ([above](#2026-12-28-a-control-given-here-outlives-its-file-ship-749)). Nothing is claimed or written, for the holder either: the holder's next report makes the file again.
- **`claim` is the caller's own or null,** as before, so the answer never lets anyone act as the holder.
- **A key is asked by project, not by issue.** Sent for another issue, it answers with the attempt it named first, and that attempt's issue.
- **When `runtime.sqlite` can't be read,** a start with a key is refused as every start is (`store.runtime_invalid`). It is never taken for unused from the files alone.
- **A start with another key** never takes over the caller's live attempt because its file is gone: `invalid_input`, `live_execution`.
- **A retry is `done`** by the first start made with its ID as key after it was given; of two retries with one ID, the one of the start's own issue. So an older attempt whose key happens to be that ID leaves it open. A start that isn't on record counts by its file: on the retry's issue, and not started before the retry was given. A new control's ID also passes over every key already used here.
- **An issue that a pull renumbered** keeps its retry's key: the ID its runner was given still starts it, once.

## 2026-12-29: A person's cancel is the person's to take back (SHIP-650)

An agent that ran under its person's login name could withdraw the cancel the person had given it, since both had one name. Who is who is now [ADR 0029's rule](0029-requests-to-people-and-the-agent-delegate.md#2026-12-29-what-a-person-said-stays-the-persons-ship-650), when a withdrawal is written and when it is read.

- **A cancel or retry from the web or a terminal** is withdrawn by a person only. The agent's own shell and its MCP session get `control.person_required`.
- **`execution cancel` and `execution retry` in a terminal** (standard input and output, without `--json`) record `via: terminal`, as an answer there does. Elsewhere they record `cli`, and a script withdraws what a script asked under the same `--actor`.
- **An agent's own control** is withdrawn by the same profile in any session, or without a profile in the session that asked.
- **A stored withdrawal of a cancel that isn't the asker's or a person's** doesn't count, in its file or in [the record](#2026-12-28-a-control-given-here-outlives-its-file-ship-749). No file is edited.
  - **While the attempt runs,** its cancel is `pending` again. The warning to the agent names the file that is in the way and says to stop and release with the control's ID, since a second acknowledgement can't be written.
  - **Once the attempt has ended,** the cancel is `done` and warns nobody.
  - **To answer or withdraw it here,** a person moves the old withdrawal's file out of its folder first: the refusal and the page name it. The name of an acknowledgement is fixed, so the first answer wins, and a second file beside it would need a new format.
- **A stored withdrawal of a retry goes on counting** by the rule it was given under, the same name or profile: an update never starts an agent on something taken back long ago.
- **Who withdrew it** is in the state of `control list` and `execution show`: `withdrawn by dana (terminal)`. The issue page names them too, and says why an answer doesn't count.
