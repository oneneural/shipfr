# ADR 0029: Requests to people, their answers, and the agent delegate

- **Status:** Accepted, 2026-12-07, with the coordinator's go on SHIP-333's plan (calls 1-A to 9-A, as recommended). Requests and resolutions built 2026-12-07 by SHIP-333.1; asking over MCP, waiting and the events built 2026-12-07 by SHIP-333.2 ([as built](#2026-12-07-asking-over-mcp-and-learning-the-answer-as-built-ship-3332)); the agent delegate built 2026-12-07 by SHIP-333.5; the inbox built 2026-12-07 by SHIP-333.3 ([as built](#2026-12-07-the-inbox-as-built-ship-3333)); MCP elicitation built 2026-12-07 by SHIP-333.4 ([as built](#2026-12-07-mcp-elicitation-as-built-ship-3334)), with one change to the counting rule (call 4 of SHIP-333.4); a person's answer under the asker's name counts since 2026-12-26 ([what changed](#2026-12-26-a-persons-answer-under-the-askers-name-ship-560), SHIP-560); a request changed since its answer says so everywhere since 2026-12-27 ([what changed](#2026-12-27-a-changed-request-says-so-everywhere-ship-620), SHIP-620); who may withdraw a request goes by more than its name since 2026-12-29 ([what changed](#2026-12-29-what-a-person-said-stays-the-persons-ship-650), SHIP-650).
- **Date:** 2026-12-07
- **Task:** SHIP-333.1, the first subtask of M4 slice 4, people in the loop (SHIP-333); the format for SHIP-333.2 to SHIP-333.5 and catalog items SHIP-171, SHIP-176, SHIP-183 and SHIP-188
- **Deciders:** the maintainers

## Summary

An agent that needs a person asks through ShipFR instead of writing into its terminal. The question is a durable record linked to its issue and execution. People see pending requests in one inbox and answer there, from a terminal, or inline in an agent's client that supports MCP elicitation. Separately, an issue keeps its accountable person beside the agent it is delegated to.

- **A request** is one file, `.shipfr/requests/<issue ID>-q<n>.md` (`ATL-44-q1.md`): a `question` answered in text, or a `decision` answered by choosing one of its options. It names who asked, from where, the asker's live execution, and whether a person must answer (`answer_by: person`, the default) or anyone may (`anyone`).
- **Its resolution** is one file beside it, `<request ID>-resolution.md` (`ATL-44-q1-resolution.md`), sealed as reviews are: `answered` or `withdrawn`. There is at most one, because it is created exclusively under a fixed name: **the first answer wins** (call 1).
- **States** are derived on read: `pending`, `answered` or `withdrawn`. There is no expiry (call 4).
- **A person's answer** comes from the web, from the CLI in a terminal, or from MCP elicitation (call 3). `anyone` requests may be answered from any surface, a coordinator agent through MCP included (call 2). An asker never answers its own request from a program: a person's surface is the person's, also under the asker's name ([what changed](#2026-12-26-a-persons-answer-under-the-askers-name-ship-560)).
- **Answering never starts, restarts or signals a process.** The agent sees the answer on its next read.
- **Asking doesn't touch the issue file** (call 6). Every request belongs to an issue (call 5).
- **`delegate`** is a new optional issue key naming the agent profile the work is delegated to. `assignee` stays the accountable person (call 7).
- **Format v1 holds.** ADR 0001 reserved every unnamed folder under `.shipfr/`. An older ShipFR keeps `delegate` byte for byte and reports it as `metadata.unknown_key`. `schema_version` stays 1.

## Context

Today an agent that needs a decision stops and writes a question into its pane or into an issue note: this project's agents end a message with a `QUESTION_WAITING` line. Nothing durable says that a decision is pending, who must make it, or what the answer was. Product brief sections 7.1, 12.9 and 17.3 call for durable questions and approvals linked to the issue and execution, with status, options and resolution, in an inbox that is in-app first. The market research of 2026-11-29 adds two table stakes:

- a decision stays visible through reconnects and in other clients, with MCP elicitation where the client supports it;
- the accountable person and the agent delegate show side by side, as Linear and Jira do.

What already exists:

- Executions (ADR 0014) derive a `waiting` state from a blocker or open input.
- Reviews (ADR 0026) are sealed, append-only records, and a person's decision comes only from a terminal or the web.
- The pinned MCP SDK (`@modelcontextprotocol/server` 2.4.0) supports elicitation in the 2026-07-28 revision (`inputRequired`, multi-round-trip) and, through its legacy shim, on 2025 connections.

## Decision

### Layout (call 1)

| Path | Holds |
| --- | --- |
| `<project>/.shipfr/requests/<issue ID>-q<n>.md` | One request |
| `<project>/.shipfr/requests/<issue ID>-q<n>-resolution.md` | That request's resolution, if any |

- **A resolution is named from its request's file name,** never from the request's `id` key: a copied request whose `id` names another is answered beside itself, and reads look for it there.

- **Flat folder.** Files sit directly in the folder; subfolders are reserved.
- **The request's ID** is the issue's readable ID (dotted for a child, `ATL-1.2-q1`), then `-q` and a number one more than the highest among that issue's requests. The highest is found by file name and by frontmatter `id`, under the project lock. Resolution files don't count.
- **The resolution's ID** is the request's ID and `-resolution`.
- **File names** are the ID and `.md`, never renamed. The UID (UUIDv7) is each record's identity.
- **Written as reviews are** ([ADR 0021](0021-comments-are-one-markdown-file-each.md), [ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md)):
  - under the project lock, after the pause check and the write journal;
  - created exclusively through a temporary file hard-linked to its name;
  - never edited or deleted by ShipFR;
  - an `idempotency_key` makes a resend return the first answer.
- **A request is numbered again on a lost race.** A request whose name appears meanwhile is retried with the next number, up to three times.
- **A resolution is never numbered again.** Its name taken means the request is resolved: the first answer wins, and the second is refused with `request.resolved` naming the first.
- **The issue file never changes,** so asking or answering never makes another writer's `expected_revision` stale.
- **Hand edits:** a person may edit or delete either file by hand. ShipFR shows it as it is and never repairs it.

### The request

UTF-8 text in the structure of every v1 file: YAML frontmatter, then a body. The keys, in the order ShipFR writes them:

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | The request's UID |
| `id` | yes | `<issue ID>-q<n>` |
| `project_uid` | yes | The descriptor's `uid`; another is `validation.project_mismatch` |
| `issue_uid` | yes | The issue's UID |
| `kind` | yes | `question` (answered in text) or `decision` (answered by choosing one option, with an optional note) |
| `title` | yes | The question as the inbox shows it: one line, 1 to 200 characters |
| `options` | for `decision`; absent for `question` | A list of 2 to 10 mappings: `key` (a lowercase letter or digit, then lowercase letters, digits and `-`, at most 32 characters; unique in the list), `label` (one line, 1 to 100 characters) and optional `description` (one line, at most 300 characters) |
| `answer_by` | yes | `person` (the default) or `anyone` (call 2) |
| `to` | no | Who should answer, in the form of `assignee` (one line, at most 100 characters). A hint for the inbox's "for you" filter; it limits nothing |
| `execution` | no | The asker's live execution on the issue ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)), by ID: filled in by ShipFR when the asker holds the issue's live claim or is its live execution's agent profile, never taken as given |
| `actor` | yes | Who asked |
| `agent`, `via`, `session` | as comments | ADR 0021's attribution: `via` is `cli`, `terminal`, `mcp <client>` or `web` |
| `created_at` | yes | UTC, whole seconds, stamped under the lock |
| `extensions` | no | Namespaces, as ADR 0001 |

The **body** is the context for whoever answers: free Markdown, at most 16 KiB, possibly empty. Requests are not sealed. An ask is cooperative, as evidence is.

### The resolution

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `schema_version` | yes | Integer, `1` |
| `uid` | yes | The resolution's UID |
| `id` | yes | `<request ID>-resolution` |
| `project_uid` | yes | The descriptor's `uid` |
| `issue_uid` | yes | The request's `issue_uid` |
| `request_uid` | yes | The request's UID; another is `validation.bad_value` and the resolution resolves nothing |
| `request_revision` | yes | `sha256:` and the 64 hex digits of the request file's bytes as the answerer was shown them |
| `outcome` | yes | `answered` or `withdrawn` |
| `option` | for an answered `decision`; absent otherwise | One of the request's option keys |
| `actor` | yes | Who answered or withdrew |
| `agent`, `via`, `session` | as comments | `via` is `web`, `terminal`, `cli`, `mcp <client>` or `elicitation <client>` |
| `created_at` | yes | UTC, whole seconds, stamped under the lock |
| `seal` | no | `hmac-sha256:` and 64 hex digits: [the seal](#the-seal). A resolution without one is unverified |
| `extensions` | no | Namespaces, as ADR 0001 |

The **body** is the answer to a question (required, non-blank), a decision's note, or why the request was withdrawn (both optional): free Markdown, at most 16 KiB.

#### The seal

`seal` is ADR 0026's seal, keyed by the same `review.key` in ShipFR's data folder, of this text. Each line ends with LF, the last included:

```text
shipfr-request-resolution-seal-v1
schema_version=<value>
uid=<value>
id=<value>
project_uid=<value>
issue_uid=<value>
request_uid=<value>
request_revision=<value>
outcome=<value>
option=<value>
actor=<value>
agent=<value>
via=<value>
session=<value>
created_at=<value>
body=<value>
```

Values are as ADR 0026's: canonical JSON of the frontmatter value (mappings' keys sorted, no spaces, `null` for a key the file lacks). `body` is ADR 0026's text revision of the body (`sha256:` of its text with CRLF read as LF and blank lines at both ends left out), as a JSON string, or `null` for an empty body. The seal covers what was answered (`request_revision`) and who answered, and doesn't fit another resolution.

### States, and who moves each

Read from the request and its resolution file:

| State | When | Who moves it there |
| --- | --- | --- |
| `pending` | No resolution file, or one that doesn't [count](#when-a-resolution-counts) (shown with why) | The asker: an agent through MCP or the CLI, or a person through the CLI |
| `answered` | A resolution that counts, with `outcome: answered` | `answer_by: person`: a person, in the web, in a terminal (ADR 0026's terminal rule) or inline through MCP elicitation (call 3). `anyone`: any actor through any surface. Never the asker from a program |
| `withdrawn` | A resolution that counts, with `outcome: withdrawn` | The asker ([who that is](#2026-12-29-what-a-person-said-stays-the-persons-ship-650)), or a person from the web or a terminal, dismissing it with a reason |

- **No expiry** (call 4). A request waits until someone answers or withdraws it.
- **An answer is final.** To change it, the agent asks again.
- **The asker's execution ending changes nothing.** The request stays pending, and the inbox shows that its execution ended. The next session reads the answer from the issue.

#### A person's surfaces

`via` is `web` (the service sets it for a browser call), `terminal` (the CLI with a terminal on standard input and output and without `--json`, after showing the request and asking for confirmation), or `elicitation` followed by the client's name (MCP's elicitation: the client shows the form to its user, not to the model).

#### When a resolution counts

A resolution counts when all of these hold:

1. Its file is valid, and its `request_uid` is the request's UID.
2. Its seal checks on this machine.
3. It follows the rule for its outcome:
   - **An answer:** its agent is not the request's agent when both have one, and its actor is not the request's actor unless its `via` is a person's surface: an agent without a name of its own asks under the person's ([what changed](#2026-12-26-a-persons-answer-under-the-askers-name-ship-560)). For `answer_by: person`, its `via` is a person's surface. A decision's answer names one of the request's options, and a question's answer has a body.
   - **A withdrawal:** it is made by the request's asker ([who that is](#2026-12-29-what-a-person-said-stays-the-persons-ship-650)), or its `via` is a person's surface.

**A request changed since it was resolved.** Requests aren't sealed, but the seal covers `request_revision`, the request as the person was shown it. When the request file's revision is another now, the resolution still counts, with `request_changed: true` and the warning `request.changed_since_answer`, shown wherever the request is. Its `option` stays the key the person chose, and `option_label` is null, so an edited label is never shown as their choice.

A resolution that doesn't count is listed with the request, with why (`no_seal`, `bad_seal`, `no_key`, or the rule it breaks), and the request stays `pending`. Its name is still taken, so a new answer is refused with `request.resolved`. The hint says to remove the file by hand to answer again: ShipFR never removes a file it can't vouch for.

#### Refusals

| Code | When |
| --- | --- |
| `not_found.request` | No request has that ID or UID in the project |
| `request.resolved` | The request already has a resolution file (the stale answer). `details.resolution` is the winner: its outcome, actor, via, time and whether it counts |
| `conflict.stale_revision` | The request file's revision is not the one the answerer was shown (`details.field: "request"`, `details.current_revision`) |
| `request.person_required` | An answer to an `answer_by: person` request, or a withdrawal by someone other than the asker, from a surface that isn't a person's |
| `request.own_request` | The asker answering its own request: with its agent profile, or with its name from a surface that isn't a person's |
| `invalid_input` | An unknown or missing option, a question answered without text, a value out of bounds |

### Asking, and learning the answer

- **Asking:**
  - MCP `issue_ask` (from SHIP-333.2) and `shipfr issue ask <ref>` write the request first, so it is durable before anything else happens.
  - Without elicitation, the call returns at once with the request: `state: pending` and its `id`.
  - The service's token route `askRequest` is the same call.
- **Reading the answer:**
  - `request show` / `request_show` (MCP from SHIP-333.2) gives the state and the resolution. MCP `request_show` takes `wait_seconds` (at most 120). `shipfr issue ask --wait <seconds>` blocks until the request is resolved or the time runs out.
  - The service's change events (`request.created`, `request.resolved`) let a waiting reader return as soon as it is resolved, and it re-reads the file in any case. As built, a waiting reader re-reads every second ([as built](#2026-12-07-asking-over-mcp-and-learning-the-answer-as-built-ship-3332)).
- **Exit code 7.** An `issue ask --wait` or `request show --wait` that times out with the request still pending exits **7**: codes 0 to 6 are taken (0 success, 1 internal, 2 invalid argument, 3 not found, 4 conflict, 5 validation, 6 store or I/O). The JSON envelope is still `ok: true`, with `state: pending`.
- **The issue's requests.** `issue show`, the context pack, `execution show` and `execution resume` carry the issue's pending requests and those resolved since the execution started, with their answers. So a resumed session, or one that lost its memory, sees the answer on its next read.
- **Never restarted.** Answering writes the resolution and emits `request.resolved`, and nothing else happens. No process is started, restarted or signalled. A configured action on an answer is left to run control (M4 slice 5) and is not part of this record.

### Amendment to ADR 0014: a pending request makes an execution `waiting`

An execution is `waiting` (alive, the agent waiting for an answer) when it is running and one of these holds:

- its last entry is a Progress with a Blocker, or a Handoff with Open input, as before;
- **or** the issue has a `pending` request whose `execution` is this execution.

The state is derived, never written. [ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md#states-and-liveness) links here. Built by SHIP-333.2.

### MCP elicitation (call 3)

1. `issue_ask` writes the request, then reads the client's `elicitation` capability: the 2026-07-28 request envelope's `clientCapabilities`, or the capabilities given at `initialize` on 2025 connections.
2. **A capable client** gets `inputRequired` with one form. A decision is a single-select of its option keys, titled with their labels, plus an optional note. A question is one text field. `requestState` carries the request's UID and revision under an HMAC (the SDK's `createRequestStateCodec`). A tampered state is refused by the SDK's hook.
3. **On the client's retry:**
   - **Accepted:** the answer is recorded as the resolution with `via: elicitation <client>`, and the call returns the answered request.
   - **Declined or cancelled:** nothing is written, and the call returns the request still pending, in the inbox.
   - **Resolved meanwhile** (in the web first): the exclusive create loses. The call returns the winning resolution and says the inline answer was not recorded.
4. **A client without the capability,** or a 2025 shim that times out, leaves the request pending. It is the same request every other client shows.
5. **A reconnect** loses only the in-flight form. The request is in a file, and the same `idempotency_key` returns it.

A request is never a gate. Plan approval still needs ADR 0026's review from the web or a terminal. Built by SHIP-333.4 ([as built](#2026-12-07-mcp-elicitation-as-built-ship-3334)).

### The inbox (call 9)

- **The CLI:** `shipfr inbox` lists pending requests across registered projects, newest first, with who asked, about what and since when, `to`, and the asker's execution state. `--for <name>` keeps those for a name, and `--resolved` shows the last 14 days' resolutions.
- **The web:** `/inbox` shows the same rows, as wireframe 06, with a decision's options as buttons, a question's text box and a withdraw action. It also derives review requests: issues in a review-category state whose plan is unreviewed or stale, linking to the issue page's approval. No record is added for those.
- Built by SHIP-333.3 ([as built](#2026-12-07-the-inbox-as-built-ship-3333)).

### Amendment to ADR 0020: the browser answers and withdraws requests

The browser may call `listRequests` and `showRequest` (reads), and `answerRequest` and `withdrawRequest` (writes). A page's write is the local user's, with `via: web`: the service drops any author the page sent, and a service that can't name its user refuses it. A token call can never claim `via: web`, so a program can't pass for a page. [ADR 0020](0020-browser-writes.md) links here. Built by SHIP-333.3 ([as built](#2026-12-07-the-inbox-as-built-ship-3333)).

### The agent delegate (call 7)

An issue gains one optional key, inserted before the closing `---` by `issue edit` when the file lacks it:

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `delegate` | no | The agent profile the work is delegated to: an [ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md#agent-profiles) profile name (a lowercase letter, then up to 31 lowercase letters, digits and `-`), or null. Another value is ADR 0001's `validation.bad_value` |

- **`assignee` is the accountable person.** ADR 0001 lets it name a person or an agent; from here, ShipFR's docs and clients present it as the person, and `delegate` as the agent.
- **Derived, never stored:** the requester (the actor of the edit that set `delegate`, from the activity log) and the current attempt (the issue's live execution and claim).
- **Claims are unchanged:** any agent may claim, because a profile proves nothing in local mode. A claim held by another agent shows as "claimed by X, delegated to Y".
- **`issue_next`** from an MCP session with a profile skips issues delegated to another profile (call 8). Lists show every issue, with a delegate column and filter.
- **Older ShipFR** keeps the key byte for byte and reports `metadata.unknown_key`. A v1 reader that ignores it can't misread the file, so `schema_version` stays 1 (ADR 0001, "When the version changes").
- Built by SHIP-333.5.

#### As built

- **Writing.** `issue create` writes `delegate: "codex"` after `assignee` when given. `issue edit` inserts the key before the closing `---` when the file lacks it, and writes a set value double-quoted the same way, so a set, a clear and the same set again give the same bytes. A clear writes `delegate: null` and keeps the key, as clearing `assignee` does. A value that is not a profile name is `invalid_input` with `details.field` `delegate`, and nothing is written. The profile need not be registered: names are labels in local mode, as the assignee is.
- **Reading.** `delegate` is on every issue summary (`issue show`, `issue list`, `issue_list`, the service's API), null when absent. `issue list --delegate` (MCP `delegate`) keeps issues delegated to any of the names given, ignoring case, and echoes them as `delegate_filter`.
- **Showing.** `issue show` and `issue create` print a `Delegate` line after `Assignee`. `issue list` adds `ASSIGNEE` and `DELEGATE` columns only when a listed issue has a delegate, so other lists keep their columns. The context pack's issue section adds `- Delegate: X` after the assignee only when set. The web's list rows and board cards show the delegate, with an agent icon, beside the assignee; the issue page has a Delegate property with a picker that suggests the agent profiles and the delegates in use, and offers a typed name only when it is a profile name.
- **A claim by someone else.** A live claim whose agent profile (or, without one, its actor) is not the delegate, compared ignoring case, says so: `issue show` adds `, not the delegate (codex)` to `Claimed by`, `issue list` adds `not the delegate` to the row's marks, the context pack adds it to `- Claim:`, and the web's issue page says "Not the delegate (codex)" under Claimed by, or "The delegate is working on it" when the delegate holds it.
- **`issue_next`.** `NextIssueInput` gains `agent`, a profile name; MCP's `issue_next` sends the session's profile on every call, peek or claim, and a claim with a holder that has a profile uses it when `agent` is left out. Issues delegated to another profile are skipped; one with no delegate, or delegated to the session's profile, is offered. Without a profile (the CLI, or `mcp start` without `--agent`) nothing is skipped. The skip is `issue_next`'s alone: `issue ready` and its exclusion counts are unchanged, and `ready.none` adds `details.delegated`, the count skipped, with "N delegated to another agent profile" in its message.
- **Bundles.** `delegate` is an issue slot of the import bundle (ADR 0019), written and read like `assignee`: `export bundle` writes it in its own slot instead of `fields`, and `import bundle` writes it as the issue's `delegate` when it is a profile name, or keeps any other value under `extensions.<namespace>.delegate`, reported as an extension field. A bundle without the slot imports as before.
- **Checked with an older build.** ShipFR 0.11.0-pre.8 (before this key) reads an issue with `delegate: "codex"` as valid, with one `metadata.unknown_key` note naming `delegate`; reading leaves the file's bytes unchanged, and its own `issue edit --priority high` keeps the `delegate` line as it was.

### Bounds

| What | At most |
| --- | --- |
| A request's title | 200 characters, one line |
| A request's options | 10, each key 32, label 100, description 300 characters |
| `to` | 100 characters, one line |
| A request's or a resolution's body | 16 KiB of UTF-8 |

### Versioning: `schema_version` stays 1

`.shipfr/requests/` was reserved by ADR 0001, issue files keep their meaning, and `delegate` is an ignorable key. A v0.11 ShipFR ignores the folder and keeps the key.

### Examples

A decision, asked by an agent through MCP:

```markdown
---
schema_version: 1
uid: "019aa1c2-7f00-7000-8000-000000000001"
id: "ATL-44-q1"
project_uid: "019a0000-0000-7000-8000-000000000000"
issue_uid: "019a0000-0000-7000-8000-000000000044"
kind: decision
title: "Which threshold flags a stale index?"
options:
  - key: "1m"
    label: "After 1 minute"
  - key: "5m"
    label: "After 5 minutes"
    description: "Fewer false alarms on slow disks"
answer_by: person
to: "jo"
execution: "ATL-44-e1"
actor: "jo"
agent: "claude-main"
via: "mcp claude-code"
session: "019aa1c2-0000-7000-8000-00000000abcd"
created_at: "2026-12-07T10:00:00Z"
---
The indicator shows when the index is behind the files. One minute catches more, five minutes flickers less.
```

Its answer, from the web:

```markdown
---
schema_version: 1
uid: "019aa1c3-0000-7000-8000-000000000002"
id: "ATL-44-q1-resolution"
project_uid: "019a0000-0000-7000-8000-000000000000"
issue_uid: "019a0000-0000-7000-8000-000000000044"
request_uid: "019aa1c2-7f00-7000-8000-000000000001"
request_revision: "sha256:4f1c0e…"
outcome: answered
option: "5m"
actor: "jo"
via: "web"
created_at: "2026-12-07T10:12:31Z"
seal: "hmac-sha256:9b2e…"
---
Five minutes; slow disks are common for our users.
```

A question withdrawn by its asker:

```markdown
---
schema_version: 1
uid: "019aa1c4-0000-7000-8000-000000000003"
id: "ATL-44-q2-resolution"
project_uid: "019a0000-0000-7000-8000-000000000000"
issue_uid: "019a0000-0000-7000-8000-000000000044"
request_uid: "019aa1c3-1000-7000-8000-000000000004"
request_revision: "sha256:a07d…"
outcome: withdrawn
actor: "ship-cl"
via: "cli"
created_at: "2026-12-07T11:02:00Z"
seal: "hmac-sha256:51c0…"
---
Found the answer in the design notes.
```

## Alternatives considered

- **Appending the answer to the request file, as executions do (call 1-B):** one file, but ShipFR would edit a file another party wrote, and the seal would have to skip the asker's part.
- **Two folders, `requests/` and `answers/` (call 1-C):** the same safety, with one more watcher and folder.
- **Persons only (call 2-B):** would leave out this project's own pattern, a coordinator agent answering its executors.
- **Elicited answers only for `anyone` requests (call 3-B):** the protocol shows the form to the user, and AC-3 asks for the inline answer to resolve the request.
- **An optional `expires_at` (call 4-B):** another state derived from the clock; a crashed agent's question would vanish from the inbox.
- **Project-level requests (call 5-B):** another numbering and file name, and no issue to give the inbox context.
- **Asking sets `blocked` (call 6-B):** revision churn and claim-fence conflicts with the asker's own edits. `issue block --type decision` stays available.
- **An `owner` key with `assignee` as the agent (call 7-B), or no key (7-C):** against the products taken as reference, or nothing to show before an agent starts.

## Consequences

- An agent's question and its answer are files in the project, committed with it, readable in any editor and kept after the agent is gone.
- The first answer wins without a lock-free race: the file system's exclusive create decides.
- A resolution ShipFR didn't write, or can't check, never resolves a request. Removing it is a person's step by hand.
- `shipfr export archive` carries the request files byte for byte, as every file under `.shipfr/`, with the manifest role `other`; the archive's roles don't change ([ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)).
- Local mode can't promise more than ADR 0026 does: anything that runs as the user can fake a terminal or read the key. The seal tells ShipFR's own answers from files written by hand.
- `delegate` moves the agent out of `assignee`. This workspace keeps the executor in `assignee` until SHIP-333.5 ships; moving it to `delegate` is a rules change for the founder.

## 2026-12-07: Asking over MCP and learning the answer, as built (SHIP-333.2)

[Asking, and learning the answer](#asking-and-learning-the-answer) and the [amendment to ADR 0014](#amendment-to-adr-0014-a-pending-request-makes-an-execution-waiting) are built as written, with these choices:

- **MCP tools.** `issue_ask`, `request_show`, `request_list`, `request_answer` and `request_withdraw` answer with the CLI's envelopes (`issue.ask`, `request.show` and so on). The author is always the session's (actor, profile, `via: mcp <client>`, session), never an argument, so an MCP answer is never a person's: `request_answer` takes only an `answer_by: anyone` request of another asker, and `request_withdraw` only the session's own. Elicitation is SHIP-333.4.
- **Waiting re-reads; it doesn't subscribe.** MCP `request_show` with `wait_seconds` (0 to 50) and the CLI's `--wait <seconds>` (0 to 3600) read the request through the service, then again every second while it is pending, until it is resolved or the time runs out. MCP's cap is 50, not the 120 above: several MCP clients give up on a tool call after 60 seconds by default, and a wait must answer before they do; an agent calls again to wait longer. A call the client cancels, or a connection that closes, ends the wait at once, so nothing reads on for a client that's gone. Each read is a fresh read of the files, so nothing is missed between reads and the reader needs no event stream; an answer reaches a waiting reader within about a second. The events still reach every subscribed client.
- **Exit code 7** for `issue ask --wait` and `request show --wait` when the time runs out, with the envelope `ok: true` and the request `pending`. Without `--wait`, a pending request is exit 0.
- **Events.** An ask publishes `request.created` and an answer or withdrawal `request.resolved`, naming the file written (the request's or the resolution's) and its revision in `Change.request` (`uid`, `id`, `file`, `state`). A request or resolution file changed outside ShipFR is `request.changed` with `state` null ([ADR 0006](0006-watching-project-files.md#2026-12-07-request-files-ship-3332)). Requests are not in the activity log yet, so its schema doesn't change.
- **Waiting executions.** An execution a pending request names is `waiting` in every read that shows it (`execution list` and `show`, the live execution on `issue show`, an entry's answer and the context pack). Its `blocker` is the last entry's Blocker or Open input when it has one, else the request's title.
- **The issue's requests.** `issue show` and the context pack carry the pending requests and those resolved since the issue's execution before the live one started; `execution show` and `execution resume` use the execution before the shown one. So an answer given while the asking session ran, or after it died and before the next session claimed the issue, reaches the next session, and older answers drop out. Every request shows when no execution runs, or none came before it. The pack's `## Requests` comes after the last handoff, at most 10 requests (`CONTEXT_REQUEST_LIMIT`), newest first, each whole or left out with `request_show <id>` to read it; the rest one `limit` omission read with `request_list <ref>`. Each request in is a source of kind `request`. A requests folder that can't be read is a `requests.unreadable` warning, and the rest of the answer stands.

## 2026-12-07: The inbox, as built (SHIP-333.3)

[The inbox](#the-inbox-call-9) and the [amendment to ADR 0020](#amendment-to-adr-0020-the-browser-answers-and-withdraws-requests) are built as written, with these choices:

- **The browser's list.** `showRequest`, `listRequests`, `answerRequest` and `withdrawRequest` join it; `askRequest` stays token-only, so a page never asks. A page's answer or withdrawal drops any author it sent and is the service's local user with `via: "web"`; a service that can't name its user refuses it, naming `shipfr request answer` or `shipfr request withdraw`.
- **`shipfr inbox`.** It lists each registered project's requests through the service (a project that is archived is left out; one ShipFR can't read is named in `unavailable` with why, never left out silently), newest first. `--for <name>` keeps those whose `to` is the name, ignoring case, so a request for anyone is no one's in particular; `--resolved` shows those answered or withdrawn in the last 14 days, latest first; `--project` reads one project, and that project failing is the command's failure. A pending row says where its asker is: `running` or `waiting` while the execution it asked from is live, `ended` once it isn't. The envelope is `inbox`, with `Inbox` (`items` of `{ project, request, execution }`, `resolved`, `for`, `unavailable`).
- **The web's `/inbox`.** Pending and Resolved, All and For you (whose names are the browser's "me" names, as My work's; with none it says so) are links in the URL (`?tab=resolved&for=me`). A decision's options are buttons; choosing one shows Send, which takes the focus, so Enter confirms and Esc clears. A question's box grows with the answer; Send or ⌘ Enter sends it. Withdraw is in the row's menu, with an optional reason. Each write sends the revision the row was shown and a new idempotency key. Someone else answering first leaves a notice in the card's place, naming who, until it is dismissed.
- **Review requests (call 9-A).** Issues in a `review`-category state whose plan reads `unreviewed` or `stale` (one `listReviews` each) are listed above the requests as Plans to review, linking to the issue page's plan review; For you keeps those assigned to one of your names. No record is added for them.
- **Where.** The sidebar's Inbox, under Search, counts the pending requests across the projects. Its chord is G then N: G then I was already a project's Issues (the design guide's map), so the inbox takes N. The palette has Go to Inbox. The issue page lists the issue's requests under Agent work, pending first, with the same actions.
- **Live.** Every request read is under its own query key (`["requests", uid]`), so the change events (`request.created`, `request.resolved`, `request.changed`), a project change and an issue's new ID read them again: an answer from another page, the CLI or MCP leaves the list without a reload. Nothing else does, so a claim renewal or a progress report doesn't read every project's requests on every page for the sidebar's count.
- **Refusals.** A stale revision says so in the card, which reads the request again. A `request.resolved` whose winner counts names who answered or withdrew first; one whose resolution file doesn't count (`details.resolution.counts: false`) gives core's message and hint, to remove the file by hand, and the request stays pending.
- **Where the asker is** reads every page of a project's live executions, in the web and in `shipfr inbox`, so an asker past the first page is never called ended. The issue page's Requests panel shows it too.

## 2026-12-07: MCP elicitation, as built (SHIP-333.4)

[MCP elicitation](#mcp-elicitation-call-3) is built as written, with these choices (the coordinator's calls 1-A to 4-A on SHIP-333.4's plan):

- **The form.** A decision is a single-select (`oneOf`, each option's key titled with its label) plus an optional note; a question is one required text field. The message names the asker, the issue, the request's ID and its title, then up to 2000 characters of its body.
- **2026-07-28 connections.** `issue_ask` returns `inputRequired` with the form and a `requestState` holding the project, the request's UID and its revision. The client's retry carries the answer and the state; the request is read again and the answer written from it.
- **2025 connections (call 1-A).** The server asks with its own `elicitation/create` and waits up to 10 minutes on the same call (`ELICIT_TIMEOUT_MS`), since the SDK's legacy shim turns a timeout into a bare error text. A timeout, a lost connection or a client error leaves the request pending.
- **The state's key (call 3-A).** An HMAC key made at random per process, and each state bound to the method and the MCP session, valid 15 minutes, with the tool's name sealed in it. A tampered, expired or another session's state is the SDK's `-32602` "Invalid or expired requestState", and nothing is written. The SDK checks a state before the tool runs without knowing the tool, so the tool checks the sealed name itself: a state another tool made is `invalid_input` on `requestState`, and nothing is asked or answered. A restarted server, or a reconnect, refuses the old state; the request stays pending and answerable everywhere.
- **Who answers (call 2-A).** The answer is the local user: the service stamps the user it runs as, and the MCP server sends the same OS user's name, so the answer is the agent's actor only when neither can name the user. It carries `via: elicitation <client>` (the client's name from `initialize`, or the 2026 envelope's client info), and no agent or session, like the CLI's terminal mark. The service trusts that `via` only on a token call to `answerRequest`; a page claiming it, or a token call to `askRequest` or `withdrawRequest`, is `invalid_input` on `author.via`.
- **Never the asker's own (call 4-A).** The asking agent and the person share the service's user, so an elicited answer is exempt from `request.own_request`, when written and when counted. Nothing else of the counting rule changes.
- **What the call returns.** Before any form, the request is read as it is now: an ask sent again with its idempotency key gets the first call's answer, `pending` then, so a request answered since (in an earlier form, the web or a terminal) shows no form again and returns as it is, answered. An accepted answer returns the answered request. A decline, a cancel, an answer that doesn't fit the form or no answer returns the pending request with the warning `request.waits_in_inbox`, which says why. An answer that lost to another (the web first) or met a request changed since the form was shown returns the request as it is now, with the warning `request.inline_answer_not_recorded`, naming who resolved it first.
- **Limits.** On 2026 connections the session's own `via` (`mcp <client>`) still lacks the client's name, as before: the SDK gives no client version there.

## 2026-12-26: A person's answer under the asker's name (SHIP-560)

`shipfr mcp setup` writes an entry that names no actor, so its agent asks under the OS user's name. That is the name the person answers under too, on the page and in a terminal. The [counting rule](#when-a-resolution-counts) compared the names, so it refused the person. Now a person's surface decides, as it already did for MCP elicitation (call 4-A):

- **The rule.** An answer is the asker's own when it has the asker's agent profile, or when it has the asker's name and its `via` is not a person's surface (`web`, `terminal`, `elicitation <client>`). One function, `isOwnAnswer`, judges it when an answer is written and when a stored one is counted. It holds for `person` and `anyone` requests alike.
- **What stays refused.** The asker's answer through MCP (`request_answer`), and from the CLI without a terminal or with `--json`, is `request.own_request`. Its hint names where a person answers. Under another name, a `person` request refuses both with `request.person_required`.
- **A terminal whose launcher names the agent.** `SHIPFR_AGENT` gives a profile to an MCP session only; an answer from a terminal carries none, so it is the person's. With `SHIPFR_ACTOR` set to the asker's name it is the person's too, recorded under that name, as a plan's approval is.
- **What the mark proves.** `via` says which surface an answer came through: `terminal` that standard input and output were terminals and someone typed yes, `web` that ShipFR's own page sent it. It doesn't prove who was there. As [ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#only-a-person-approves-calls-b-and-c) says of approvals, ShipFR never records a person's answer through an agent's interface, MCP or a non-interactive CLI, and never trusts one written into a file. It can't stop an agent that sets out to impersonate the owner on the owner's machine: faking a terminal, scripting the browser's routes, or reading the key.
- **How it reads.** Asker and answerer can have one name, so an answer by the asker's own name says that it is a person's: `dana (terminal), a person's answer` in `request show`, `issue show` and the context pack, and "Answered by dana, a person, in the web" on the page. The page says "dana through MCP" of an asker without a profile. The records don't change.
- **Files and versions.** The format, `schema_version` and the API's shape stay. ShipFR 0.13.0-beta.5 and earlier read such an answer as `own_request`, so the request is pending for them.
- **The alternative: an entry that names an actor.** Every entry people have would stay refused until they ran setup again, one name in a shared `.mcp.json` would stand for everyone's agents and win over their `SHIPFR_ACTOR`, and a faked terminal or a scripted page would be taken there just the same.

## 2026-12-27: A changed request says so everywhere (SHIP-620)

[A request changed since it was resolved](#when-a-resolution-counts) keeps its answer, flagged. The flag was in `request show` and the data of a request; now it is wherever the answer is shown:

- **The context pack** says it as the request's first line, calls the options "Options today", and gives the choice as the key "as it read then". `resolution.request_changed` is in the JSON form, and `request.changed_since_answer` is a warning of the pack, naming the request.
- **The CLI's text** says `answered, changed since` in `issue show`, `execution show`, `request show`, `request list` and `inbox --resolved`. `request show` stars no option then, since the text beside the star would be today's.
- **The web's card** says it of an answer and of a withdrawal, each in its own words.
- **The words cover the whole request:** a changed title or context can turn an answer's meaning as a changed option can.
- **Line endings alone are no change (SHIP-579).** Git for Windows checks files out with CRLF by default. The request is unchanged when its bytes, with every line ending as LF or every one as CRLF, have `request_revision`. A file with both kinds when it was answered, converted since, still reads as changed.
- **Nothing written changes:** the files, `request_revision` and the seal stay, so an answer given before this counts as it did. Answering still compares the exact bytes (`conflict.stale_revision`).
- **Not shown: what the option said then.** The resolution holds the option's key and the request's revision, not its text. Git's history has the file as it was.

## 2026-12-28: An answer from the CLI names the revision that was read (SHIP-716)

Off a terminal, `request answer` and `request withdraw` read the request's revision themselves and sent it as the one the answerer was shown, so an option changed in between was recorded as chosen. They now take `--expected-revision` and are refused without it. In a terminal they still show the request, and send the revision shown. The rule and the refusal are in [ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#2026-12-28-the-cli-never-fills-in-the-revision-of-a-text-that-must-have-been-read-ship-716).

## 2026-12-29: What a person said stays the person's (SHIP-650)

The entry `mcp setup` writes names no actor, so an agent acts under its person's login name. [The rules](#when-a-resolution-counts) compared names: an agent could withdraw what its person had asked, and one agent another's question.

- **One rule says who is who,** for writing and for reading: `whoIsWho` (`packages/core/src/who.ts`). Requests, controls ([ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-29-a-persons-cancel-is-the-persons-to-take-back-ship-650)) and evidence ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-29-the-issues-own-worker-also-after-its-claim-ship-567)) use it.
  1. Two agent profiles are compared with each other, and the name says nothing.
  2. Without both, one MCP session is one agent.
  3. Else the names must be equal, and that alone is never enough: an agent (a profile, a session or `mcp`) isn't the person at a person's surface (`web`, `terminal`, `elicitation <client>`), and it can't be told from the plain CLI (`cli`), which both use.
- **A withdrawal** is a person's, from a person's surface, or the asker's own, the way it asked. Anyone else's is `request.person_required`, whose hint says both ways.
- **An agent with a profile** withdraws its own request after a restart, in any session. **An agent without one** has only its session: in the next one it can't be told from another agent of the same name. It leaves the request, or its person dismisses it.
- **A script on the CLI** withdraws what a script asked under the same `--actor`, as before.
- **A stored withdrawal** is judged by the same rule on every read, and no file is edited. One side is wider: a withdrawal by an agent without a profile in another session goes on counting, since it may be the asker's own from before this change. One that was another agent's, or an agent's of a person's request, has the fault `not_a_person`, and the request waits again. The refusal of an answer then names the withdrawal's file, which a person moves out of its folder first.
- **Answers keep their rule** ([SHIP-560](#2026-12-26-a-persons-answer-under-the-askers-name-ship-560)): the asker's name from a program is never an answer to its own request.
