# ADR 0013: Ready work, next, cross-project dependencies and archived projects

- **Status:** Accepted, 2026-12-03. Archiving is built (2026-12-05) and cross-project dependencies are built (2026-12-07), as the dated sections at the end say
- **Date:** 2026-12-03
- **Task:** SHIP-273.1, in the Pick up ready work slice (SHIP-273); the format and rules for SHIP-72, SHIP-76 to SHIP-78, SHIP-85 to SHIP-88, SHIP-98, SHIP-100 and SHIP-108
- **Deciders:** the maintainers

## Summary

An agent asks for the **ready work** of a project and gets a short, stable list of issues that are free to take. It can take the first one and **claim it in the same call**, so two agents never start the same issue. An issue can **wait on an issue in another project**. A project can be **archived** or **removed** without losing a file, and a project whose folder can't be read is **unavailable**, never empty. Everything stays in file format v1 ([ADR 0001](0001-file-format-v1.md)): `schema_version` stays 1, for project files and for the registry.

- **A cross-project dependency** is a mapping in the same `blocked_by` list: `project_uid` and `issue_uid`. A same-project entry stays a plain UID, so no existing file changes.
- **A prerequisite is done** only when ShipFR reads its issue and the issue's state is in the `done` or `canceled` category. Anything it can't read counts as open and is disclosed with a reason. An archived project is still read.
- **Ready** means: valid, in an `unstarted` state, not blocked, every prerequisite done, no live claim, in an available project that isn't archived.
- **Order:** priority, then a reserved slot for manual rank, then the readable number, then the UID. Rows are bounded, pages use a keyset cursor, and every answer counts what it left out and why.
- **`issue next --claim`** selects and claims under the project lock, in one step. It never moves the status. With nothing ready it is `ready.none`.
- **Archiving** sets `archived_at` on the project's registry entry. It writes no project file. **Removing** deletes the registry entry and nothing else.
- **Unavailable** is `project.unavailable` wherever a command names the project, and a workspace-wide answer lists it instead of leaving it out.

### Calls made in this draft

Each of these needs review; accepting this record confirms them.

1. **Archived is a field, not a state.** `ProjectState` stays about the descriptor (`ok`, `read_only`, `invalid`, `missing`), and a project summary gains `archived_at`. Clients show "Archived". An archived project can also be invalid or missing, and neither fact hides the other.
2. **`missing` keeps its JSON value** and is shown as "Unavailable". It now also covers a folder that exists but can't be read. Renaming the value would break `--json` readers for a word.
3. **A key can't name an unavailable project.** The key lives in the descriptor, which can't be read. A key that matches no readable project stays `not_found.project`, and its `details.unavailable` lists the unavailable projects (UID and path) so a person sees the likely one. A UID or a path names it, and gets `project.unavailable`.
4. **Archiving waits for live claims,** like removing: `project archive` is refused while the project has a live claim or an open journal entry. Nobody is left holding a claim in a project that refuses claims.
5. **Each left-out issue is counted once,** under its first reason in the order invalid, state, blocked, waiting, claimed.
6. **ShipFR writes a cross-project entry in the list's own style:** a block mapping in a block list, a flow mapping in a flow list, and a block list when there is none.
7. **The CLI's lease flag is `--for`,** as on `issue claim` and `issue renew` (`--for 30m`), not the plan's `--lease`.

## Context

The Pick up ready work slice (SHIP-273) lets an agent ask "what can I start?" and take one issue in a single call, makes dependencies work across projects, and lets a person put a project away without losing it. Two of these change stored data: a cross-project `blocked_by` entry, whose form ADR 0001 reserved ("a mapping form of `blocked_by` entries"), and a new key in the registry. The others are rules agents will build on: what "ready" means, the order, and what `next --claim` guarantees. As with ADR 0001 and [ADR 0012](0012-workflows-acceptance-criteria-and-blocks.md), they are fixed before code writes them.

The inputs are the product brief (sections 8.5, 9.4, 10.4 and 14.7), the M2 plan's slice 2, the slice 2 task plan (section 2, points 1 to 13, and its questions 1 and 3), decision-35 (4-A: software gates In Progress on the caller's claim and done prerequisites), decision-28 (a live claim protects an issue's execution state), [ADR 0009](0009-claims-are-leases-in-the-runtime-store.md) (claims are leases in `runtime.sqlite`), [ADR 0011](0011-search-through-a-rebuildable-index.md) (issue reads stay off the index) and ADR 0012 (categories and gates).

What v0.6.0-pre.1 has today: same-project `issue dep add` and `remove`, with cycles refused (`dependency.cycle`) and another project's ID refused (`dependency.cross_project`); the `prerequisites` gate, where an entry that names no issue counts as open; claims read one at a time; a registry of `uid`, `path`, `added_at` and `git`; and a project whose folder is gone listed as `missing`.

## Decision

### Cross-project entries in `blocked_by`

Rests on [question 1](#choices-the-maintainers-made). The alternatives are plain UIDs resolved across the registered projects (1-B) and one string `project_uid/issue_uid` (1-C).

`blocked_by` stays a list on the dependent issue only. Each entry is one of:

| Entry | Form | Means |
| --- | --- | --- |
| Same project | A UID in lowercase canonical form, as in ADR 0001 | An issue in this issue's project |
| Another project | A mapping of exactly two keys, `project_uid` and `issue_uid`, each a UID in lowercase canonical form | The issue `issue_uid` in the project `project_uid` (brief section 10.4) |

- **Both forms in one list** are allowed, in any order. The order means nothing.
- **A mapping is read in block or flow style** (`- project_uid: ...` then `  issue_uid: ...`, or `- { project_uid: ..., issue_uid: ... }`).
- **A mapping that names the issue's own project** means the same as the plain UID. ShipFR always writes a same-project entry as a plain UID.
- **The same issue twice** (as a UID and as a mapping, or twice as a mapping) counts once, as a repeated UID does today.
- **A rule break is an error** with ADR 0001's codes, and the file is invalid: an entry that is neither a string nor a mapping, a mapping with another key or without one of the two, a value that isn't a canonical UID, or a mapping naming the issue itself. The message names the expected form: "a list of issue UIDs, or mappings of project_uid and issue_uid".
- **Writing** (call 6): `dep add` appends the entry in the list's own style. In a block list it is a block mapping, the dash at the first item's indent and `issue_uid` under `project_uid`. In a flow list it is `{ project_uid: <uid>, issue_uid: <uid> }`. With no list, it starts a block list. Values are written plain, as list items are today. `dep remove` deletes the entry's lines (block) or its text (flow), and every other byte stays. `@shipfr/markdown` gains this mixed-list edit with golden tests: its list edits handle strings only, and `editListItems` handles mappings only.

### Writing and checking dependencies across projects

- **`issue dep add ATL-46 WEB-7`** resolves `WEB-7` in the registered project with the key `WEB`, then writes only ATL-46's file. It is one write in ATL's project, under ATL's lock, revision-checked, journaled and idempotent, like any issue write (brief section 14.7). WEB's files are read, never written, and WEB's lock is not taken.
- **The target must be readable.** Adding is refused when the target project is unavailable (`project.unavailable`) or archived (`project.archived`, call 4's reasoning: archived work is put away, so nothing new should wait on it). A target issue that doesn't exist is `not_found.issue`. Nothing is written.
- **Cycles** are checked over every registered, readable project. A cycle is `dependency.cycle`, exit 4, and `details.path` lists the readable IDs with their project keys. A project that can't be read is not searched, and the result says so in `details.unread`.
- **A hand-made cycle across projects** is the warning `link.cycle`, as today. Only the reads that look across projects report it (`issue show`, `issue deps`, ready work). `issue list` reads one project.
- **Removing always works,** even when the target project is unavailable, archived or unregistered: the entry is matched as written.
- **`dependency.cross_project` is retired** for ID references to registered projects. It stays for a reference that names no registered project's key, with a hint to register it.

### When a prerequisite is done

Rests on [question 3](#choices-the-maintainers-made) for archived projects. The alternative (3-B) is that an archived project's issues count as open.

One rule in core, used by the In progress gate, ready work, `issue next`, `issue show` and `issue deps`. A prerequisite is **done** only when all of these hold:

1. Its project is this issue's project, or a registered project whose folder ShipFR can read.
2. An issue with its UID is found there, in a file ShipFR can read.
3. That issue's state is in the `done` or `canceled` category of **its own project's** workflow.

Otherwise it is **open**. Every prerequisite a read shows carries a disclosure:

| Disclosure | When | Counts as |
| --- | --- | --- |
| None | Read, in its own project's workflow | Done or open by its category |
| `archived` | Read, in an archived project | Done or open by its category, labelled archived |
| `unavailable` | Its project is registered, but the folder can't be read | Open |
| `not_registered` | No registered project has its `project_uid` | Open |
| `unresolved` | Its project was read, but no issue has its UID; also a warning `link.unresolved` on the dependent issue, as today | Open |

- **The move gate's reasons** gain the disclosure: "WEB-7 is In Progress", "WEB-7's project is unavailable", "019b... is in a project not registered here".
- **A project whose workflow is invalid** has no categories, so its issues count as open, with the reason `workflow.invalid`.

### What an issue blocks, across projects

"Blocks" is derived, never stored (ADR 0001). Across projects it is computed by scanning the issue files of every registered, available project, archived ones included, as `issue show` does today for one project. Only `issue show`, MCP `issue_show` and `issue deps` compute it, and their result lists every project they couldn't read (`unread`, with the reason). It is not read from `index.sqlite`, which [ADR 0011](0011-search-through-a-rebuildable-index.md) keeps off issue reads.

### Ready work

An issue is **ready** when all of these hold:

1. **Its file is valid** (no error diagnostics).
2. **Its state's category is `unstarted`** (`todo` in `simple`, `ready` in `software`). `backlog`, `started`, `review`, `done` and `canceled` are not ready.
3. **It is not blocked** (`blocked` is not true).
4. **Every prerequisite is done** by the rule above.
5. **It has no live claim,** by anyone, the caller included. "Ready" means free to take.
6. **Its project is available and not archived,** and its workflow is valid.

- **Scope** is one project, as for `issue list`: the project the caller is in, or `--project` / `project`. Ready work across projects is SHIP-243, unscheduled.
- **A project with an invalid workflow** is `workflow.invalid`: there are no categories to judge.
- **An archived project** returns no rows and the warning `project.archived`.
- **A project paused by a branch switch** ([ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)) is listed with its warning, and `next --claim` there is refused as other claims are (`conflict.branch_switched`).
- **Live claims are read once per query,** in bulk and read-only. A read never creates or migrates `runtime.sqlite`; when it doesn't exist, no issue is claimed.

### Order

1. **Priority:** urgent, high, medium, low, then none.
2. **Manual rank:** a reserved slot, empty until manual ordering lands (SHIP-131, M3). It will sort here without changing the rest.
3. **The readable number,** ascending: oldest first.
4. **The UID,** ascending, which settles duplicate readable IDs.

This is the plan's "priority, then board order, then ID". No board order exists yet.

### Rows, pages and what was left out

- **Each row is bounded,** with no body: `uid`, `id`, `title`, `status` (the slug) and `status_label`, `priority`, `labels`, `criteria_progress`, `revision`, and `prerequisites` (how many entries `blocked_by` holds; all are done, or the issue wouldn't be ready). `issue show` expands one by ID.
- **Limit:** 1 to 100, 20 when left out.
- **The cursor is a keyset cursor:** an opaque string that holds the last row's sort key (priority, rank, number, UID) and the project's UID. The next page is the ready issues that sort after that key, computed again. An issue claimed between two pages drops out without shifting the rest. An issue that becomes ready and sorts before the key shows up in the next fresh query. A cursor from another project, or one that doesn't parse, is `invalid_input`.
- **Every answer counts what was left out** in the whole project, not only this page: `excluded` with `invalid`, `state`, `blocked`, `waiting` and `claimed`. Each issue counts once, under its first reason in that order (call 5). `waiting` includes prerequisites in unavailable or unregistered projects.

### `next` and `next --claim`

- **Names.** `shipfr issue next` is canonical, in the noun grammar (SHIP-99). `shipfr next` is an alias, because the brief and the plan name it. MCP has `issue_next`.
- **Without `--claim` it is read-only:** the first row of the ready list, in the same projection.
- **With `--claim`** (MCP `claim: true`) it takes the project lock, computes the ready list again under it, and claims the first issue with the caller's holder (ADR 0009) in one claim transaction. The lease takes the usual length: `--for` (call 7) or `lease_minutes`, 1 to 1440 minutes, 60 when left out. It returns the issue's row, its revision and the claim. Two concurrent calls are serialised by the lock, so the second sees the first's claim and takes the next issue, or gets `ready.none`.
- **It claims and never moves the status.** The agent moves the issue next. In `software`, the In progress gate then checks that claim.
- **`idempotency_key`** (CLI `--idempotency-key`) makes a retry after a lost reply return the first call's result, the same issue and claim, without claiming another. The same key with other arguments is `conflict.idempotency_reused`, as for writes.
- **Nothing ready** is the error `ready.none` (category `not_found`, exit 3), with the `excluded` counts in `details`. Agents and scripts branch on the exit code.
- **In an archived project** it is `project.archived`; **in an unavailable one** `project.unavailable`; **in a paused one,** with `--claim`, `conflict.branch_switched`.

### Archiving and removing a project

Rests on [question 3](#choices-the-maintainers-made). The alternatives are archived issues counting as open (3-B) and an `archived` key in the descriptor, shared through Git (3-C).

**`shipfr project archive <ref>`** sets `archived_at`, a timestamp in UTC (`2026-12-03T11:00:00Z`, the form of `added_at`), on the project's registry entry. **`project unarchive <ref>`** removes the key. Both change the registry only: no project file is written, and the registry's `schema_version` stays 1. Archiving an archived project changes nothing. Both are refused while the project has a live claim (`conflict.claim_held`) or an open journal entry (`conflict.write_interrupted`), with a hint to settle or run `project reset-claims` (call 4).

An archived project:

- **is listed** by `project list`, MCP `project_list` and `project show`, with `archived_at`, and shown as Archived;
- **is left out** of ready work, of workspace search (`search --all`) and of the web's project list unless asked: `search --all --archived`, a toggle in the web;
- **refuses every write** to its issues and its descriptor, and every claim, with `project.archived`;
- **still answers reads:** `issue list`, `issue show`, `doc show`, search inside the project, and as the target of other projects' dependencies, where its done issues count as done.

**`shipfr project remove <ref>`** deletes the registry entry and nothing else. It is refused while the project has a live claim or an open journal entry, as above. Search then forgets the project's rows, as it does for any unregistered project. The project's rows in `runtime.sqlite` (receipts and the claim epoch) stay, keyed by its UID, so `project add` in the same folder brings it back with the same UID and epoch. Removing works on an unavailable project: that is how a person forgets a deleted folder.

Archive and remove are a person's actions: CLI and HTTP, no MCP tool.

### Unavailable projects

A registered project is **unavailable** when its folder can't be read as that project: the folder or its `.shipfr/project.md` is gone, a disk isn't mounted, or reading fails. Its `state` is `missing`, shown as Unavailable (call 2).

- **A command that names it** by UID or path gets `project.unavailable` (category `store_unavailable`, exit 6), not `not_found.project`. A key can't name it (call 3).
- **A workspace-wide answer** (`project list`, `search --all`, cross-project dependencies, the web's project list) lists it under the unavailable projects and never returns an empty list in its place. Its issues are never shown as none.
- **The web** shows "Unavailable" and not an empty board.

### Speed budget

No measurement exists yet, so the budget is relative. On one project of 2,500 issues, run by the installed binary on macOS, `issue ready` and `issue next` take at most `issue list`'s time plus 100 ms. Live claims are read once per query, read-only. Each project that a cross-project entry names is read at most once per query. The ready work task measures it and records the numbers in a dated section of this record.

### Measured: ready work, 2026-12-03

SHIP-273.3, on the installed binary (`shipfr-0.6.0-pre.1.tgz` packed from the ready work branch, installed with npm into a temporary prefix), macOS, with other builds running on the machine. One project of 2,500 issue files (todo, in progress, review and done; every fifth without a priority; every 17th blocked; every 11th waiting on the issue before it; each with a label and an acceptance criterion) and 100 live claims, a temporary `HOME` and `SHIPFR_HOME`, no service (each command in its own process, start-up included). `issue list --json` and `issue ready --json` (the default page of 20; 1,007 ready, 1,250 left out by state, 72 blocked, 71 waiting, 100 claimed) were run alternately, five rounds of five runs each:

| Command | Median | Round medians |
| --- | --- | --- |
| `issue list --json` | 328 ms | 309, 322, 328, 334, 344 ms |
| `issue ready --json` | 327 ms | 318, 324, 327, 327, 343 ms |

So `issue ready` is within the budget: about `issue list`'s time, far under its plus 100 ms. Both read every issue file; ready work adds one read of the live claims (about 2 ms for 2,500 claim rows, SHIP-273.2) and prints 20 short rows where `issue list` prints 2,500 full ones.

### Commands and tools

| Surface | Adds |
| --- | --- |
| CLI | `issue ready [--limit <n>] [--cursor <c>]`, `issue next [--claim] [--for <length>] [--idempotency-key <key>]` and its alias `next`, `issue deps <ref>`, `project archive`, `unarchive` and `remove <ref>`, `search --archived`. `issue dep add` and `remove` accept another project's readable ID |
| MCP | `issue_ready` (`project?`, `limit?`, `cursor?`) and `issue_next` (`project?`, `claim?`, `lease_minutes?`, `idempotency_key?`), for 21 tools. `issue_show` carries the cross-project "waits on" and "blocks" with their disclosures, so there is no `issue_deps` tool. `issue_dep_add` and `issue_dep_remove` accept another project's readable ID. `project_list` shows `archived_at` |
| HTTP | One `POST /v1/<method>` per new `ShipfrApi` method, as today. The tasks that build them name them |

### Diagnostics and errors

Proposed names, in the style of ADR 0001. The tasks that build them add them to `@shipfr/contracts`, where they become final.

**Errors from operations:**

| Code | Category | When |
| --- | --- | --- |
| `ready.none` | `not_found` | `issue next` finds nothing ready. `details.excluded` counts what was left out |
| `project.archived` | `conflict` | A write, claim or `next` in an archived project, or a new dependency on an issue in one. Unarchiving resolves it |
| `project.unavailable` | `store_unavailable` | A command names, by UID or path, a registered project whose folder can't be read; or a new dependency's target project is unavailable. `details.uid` and `details.path` |
| `dependency.cycle` | `conflict` | As today, across projects; `details.path` carries project keys |
| `dependency.cross_project` | `invalid_argument` | Now only a reference whose key names no registered project |
| `not_found.project` | `not_found` | As today; for a key, `details.unavailable` lists the unavailable projects |
| `invalid_input` | `invalid_argument` | A bad cursor or limit |

No separate `dependency.target_unavailable`: `project.unavailable` with the target's UID says the same.

**Disclosures** on each prerequisite and each "blocks" project: `archived`, `unavailable`, `not_registered`, `unresolved`.

**Diagnostics:** `validation.wrong_type` and `validation.bad_value` on `blocked_by` with the new expected form; `link.unresolved` and `link.cycle` as today, now across projects in the reads that look across them.

### Versioning: `schema_version` stays 1

ADR 0001 lets a later version give meaning to a reserved form without a new `schema_version` when a v1 reader that ignores it can't misread or damage the file. ADR 0001 reserved the mapping form of `blocked_by` entries for this record.

- **A cross-project entry:** a v0.6 build reads the file as invalid and never writes it (measured below). It can't misread it as "no dependency", and it can't damage it.
- **`archived_at`:** the registry keeps keys it doesn't know (data-folder doc), so a v0.6 build keeps it on every registry write and ignores it. It treats the project as not archived. That is the one place an older build acts on a newer workspace without knowing it, and it is accepted below.

### What a v0.6 build does with these files

The v0.6.0-pre.1 build (`node apps/shipfr/dist/bin.js`, main at `550fd08`) was run on 2026-12-03 in a new temporary folder with its own `HOME` and `SHIPFR_HOME` and no service. Two projects were registered: Atlas (ADR 0001's descriptor, ADR 0012's ATL-44 and the ATL-46 example below) and Atlas web (a descriptor with the UID `...0200` and the WEB-7 example). Then `archived_at` was added by hand to Atlas web's registry entry. The folder was removed afterwards.

| What | What v0.6 did |
| --- | --- |
| ATL-46 with a cross-project entry, `issue list` | Listed as invalid: `validation.wrong_type` at line 10, "`blocked_by` must be a list of issue UIDs in lowercase canonical form; found a list". `--json`: `valid: false`, `blocked_by: null` |
| `issue show ATL-46` | The error above, the body, no "Waits on". ATL-44 shows no "Blocks" ATL-46 either |
| `issue edit ATL-46 --status in_progress`, `--title`, `issue move --check`, `issue dep add ATL-46 ATL-44`, `issue dep remove ATL-46 ATL-44` | Each refused with `validation.failed`, exit 5. The file's SHA-256 was the same before and after |
| `issue claim ATL-46` | **Succeeded**: a claim writes no file, and v0.6 doesn't check the file's validity to claim |
| `issue dep add ATL-44 WEB-7` | `dependency.cross_project`, exit 2: "Dependencies on issues in other projects arrive in a later version" |
| `search shared --all` | Found ATL-46 (search indexes invalid files' text) |
| A registry entry with `archived_at` | Read without a note. `project list` and `project show`: State ok; `--json` has no archived field |
| An issue write and a claim in the archived project | Both succeeded (`issue edit WEB-7 --priority low`, `issue claim WEB-7`) |
| `search serve --all` | Found WEB-7 |
| `project add` of a third project, and the home-branch record written by an edit (a registry move) | `archived_at` kept on Atlas web's entry, value unchanged, both times |
| Atlas web's folder moved away | `project list`: state `missing`, `registry.project_missing`. `issue list --project WEB`: `not_found.project`, "No registered project matches". By UID: `not_found.project`, "There is no .shipfr/project.md at ...". `search serve --all`: "No matches for "serve" in 2 projects", leaving the third out without saying so |

So a v0.6 build never damages a v0.7 file or registry: it refuses to write an issue with a cross-project entry and keeps `archived_at`. But it **ignores the archive**: it writes, claims and searches in an archived project as in any other. A v0.7 build then reads those writes as ordinary edits. This is the same trust as a hand edit. The remedy is to upgrade every copy: ShipFR installs as one file ([ADR 0002](0002-ship-shipfr-as-one-bundled-file.md)), and a service of another version already warns (`service.version_mismatch`). A v0.6 build also lets someone claim an invalid issue. This record doesn't change `issue claim`; ready work and `next --claim` never offer an invalid issue.

### Examples

These are the normative examples, kept byte-equal to the test fixtures by `packages/markdown/test/format-v1-ready-work.test.ts` (the issues, in [packages/markdown/test/fixtures/format-v1-ready-work/](../../packages/markdown/test/fixtures/format-v1-ready-work/)) and `packages/store/test/format-v1-ready-work.test.ts` (the registry, in [packages/store/test/fixtures/format-v1-ready-work/](../../packages/store/test/fixtures/format-v1-ready-work/)). The tests also parse them.

`.shipfr/issues/ATL-46-open-a-shared-trip-in-the-web-app.md` in Atlas waits on ATL-44 in its own project (ADR 0012's example, In Progress) and on WEB-7 in Atlas web:

<!-- fixture: format-v1-ready-work/ATL-46-open-a-shared-trip-in-the-web-app.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000046"
id: "ATL-46"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Open a shared trip in the web app"
status: todo
created_at: "2026-12-03T10:00:00Z"
priority: high
blocked_by:
  - "019b3fa1-2ce8-7000-8000-000000000044"
  - project_uid: "019b3fa1-2ce8-7000-8000-000000000200"
    issue_uid: "019b3fa1-2ce8-7000-8000-000000000207"
---

## Goal

A shared trip link opens the trip in the web app, read-only.
````

`.shipfr/issues/WEB-7-serve-shared-trip-pages.md` in Atlas web, done:

<!-- fixture: format-v1-ready-work/WEB-7-serve-shared-trip-pages.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000207"
id: "WEB-7"
project_uid: "019b3fa1-2ce8-7000-8000-000000000200"
title: "Serve shared trip pages"
status: done
created_at: "2026-12-01T09:30:00Z"
---

## Goal

The web app serves `/trips/<link>` without signing in.
````

The registry, `config.json` in the data folder, with Atlas web archived, as ShipFR writes it:

<!-- fixture: format-v1-ready-work/config.json -->
````json
{
  "schema_version": 1,
  "projects": [
    {
      "uid": "019b3fa1-2ce8-7000-8000-000000000001",
      "path": "/Users/dana/dev/atlas",
      "added_at": "2026-11-29T12:00:00Z",
      "git": {
        "common_dir": "/Users/dana/dev/atlas/.git",
        "branch": "refs/heads/main"
      }
    },
    {
      "uid": "019b3fa1-2ce8-7000-8000-000000000200",
      "path": "/Users/dana/dev/atlas-web",
      "added_at": "2026-12-01T09:00:00Z",
      "archived_at": "2026-12-03T11:00:00Z"
    }
  ]
}
````

What these mean together, in the `simple` workflow:

- **WEB-7 counts as done** for ATL-46, labelled `archived` (question 3-A). Under 3-B it would count as open.
- **ATL-46 is not ready:** it waits on ATL-44, which is In Progress. `issue ready` in Atlas leaves it out and counts it under `waiting`. Once ATL-44 is done, ATL-46 is ready (To Do, high priority, not blocked, no claim).
- **If Atlas web's folder were gone,** WEB-7 would count as open with the disclosure `unavailable`, and ATL-46 would stay waiting.
- **If Atlas web were removed from the registry,** WEB-7 would be `not_registered`, still named by its project's UID.
- **In Atlas web,** `issue edit WEB-7` is refused with `project.archived`, and `issue show WEB-7` works.

## Choices the maintainers made

The maintainers accepted the recommendations on 2026-12-03 (decision-40): question 1 is 1-A (a mapping of `project_uid` and `issue_uid` in `blocked_by`) and question 3 is 3-A (`archived_at` in this machine's registry; done issues in an archived project still count as done). Question 2 (who holds each issue, in lists) changes no format here and is SHIP-260's.

## Alternatives considered

| Topic | Option | Trade-off | Outcome |
| --- | --- | --- | --- |
| Cross-project entry | **A mapping in `blocked_by`** | Explicit; names a missing project; invalid for v0.6 | **Chosen** (1-A) |
| | Plain UIDs across projects | No v0.6 impact; can't name a project that isn't registered | Rejected (1-B) |
| | A `project_uid/issue_uid` string | Compact; not the brief's form; also invalid for v0.6 | Rejected (1-C) |
| A dependency on an unavailable project | **Refused** | The target and cycles can't be checked | **Chosen** |
| | Allowed with a warning | More permissive, but cycles go unchecked | Rejected |
| Archived prerequisites | **Read, counted by category** | Archiving finished work blocks no one | **Chosen** (3-A) |
| | Always open | Strict; dependents of finished work stay blocked | Rejected (3-B) |
| Reverse "blocks" | **A scan of every available project's files** | Current; ADR 0011 keeps issue reads off the index | **Chosen** |
| | From `index.sqlite` | Faster on large workspaces, but stale without a stamp pass | Rejected |
| The caller's own claimed issues | **Left out of ready work** | "Ready" means free to take | **Chosen** |
| | Kept in the list | Handy to resume, but the list no longer means one thing | Rejected |
| Order after priority | **Rank slot, then number** | Simple; manual rank drops in later | **Chosen** |
| | Due date before number | Helps deadlines, but most issues have none, and it is one more rule | Rejected |
| Paging | **A keyset cursor** | A claim between pages shifts nothing | **Chosen** |
| | Offsets, like `issue_list` | Simpler, but rows are skipped when agents claim between pages | Rejected |
| `next --claim` | **Claim only** | One rule path for moves; no file write inside a claim | **Chosen** |
| | Claim and move to the first `started` state | One call fewer, but a second path for moves | Rejected |
| Nothing ready | **The error `ready.none`, exit 3** | Scripts branch on the exit code | **Chosen** |
| | ok with `issue: null` | Softer, but every client tests a field | Rejected |
| Where archived lives | **The registry** | Machine-local; no project file write; v0.6 keeps the key | **Chosen** (3-A) |
| | The descriptor | Shared through Git; a project file write and a format change | Rejected (3-C) |
| Archived in the API | **A field, `archived_at`** | An archived project can also be invalid or missing | **Chosen** (call 1) |
| | A `ProjectState` value | One field fewer, but it hides the descriptor's state | Rejected |
| A missing project's error | **`project.unavailable`** | Says the disk isn't there, not that the name is wrong | **Chosen** |
| | `not_found.project` | No change, but reads like a typo | Rejected |
| Speed budget | **Relative: `issue list` plus 100 ms** | Can't be wrong before anything is measured | **Chosen** |
| | An absolute 300 ms | Unmeasured, so it may be wrong either way | Rejected |
| Dependency view over MCP | **On `issue_show`** | No new tool; 21 in all | **Chosen** |
| | An `issue_deps` tool | Easier to find, but one more tool | Rejected |

## Consequences

What a user will notice:

- **Nothing changes in today's files.** Same-project entries stay plain UIDs, and no project file is written to archive a project.
- **An agent asks for ready work and takes one issue in one call.** A second agent gets a different issue or `ready.none`, never the same one.
- **An issue can wait on another project's issue,** and a disk that isn't mounted never makes a prerequisite look done.
- **A finished project can be archived** without blocking work that waited on it, and removed without losing a file.
- **An older ShipFR ignores the archive** and won't write an issue with a cross-project entry. Upgrade every copy.

For the next tasks:

- **Cross-project dependencies** (SHIP-78, the rest of SHIP-76 and SHIP-77) add the entry to core's validation, the mixed-list edit to `@shipfr/markdown` with goldens, writes and cycle checks across projects, and the shared prerequisite rule with its disclosures.
- **Archive, remove and unavailable** (SHIP-72, SHIP-108) add `archived_at` to the store's registry and to project summaries, the three commands and HTTP, `project.archived` on writes and claims, `project.unavailable`, and the unavailable projects in workspace-wide answers.
- **Ready work and next** (SHIP-85 to SHIP-87, SHIP-98, SHIP-100) add the bulk claim read, the rule, the order, the keyset cursor, `ready.none`, `issue_ready`, `issue_next` and the measurement of the budget.
- **The dependency view** (SHIP-88) adds `issue deps` and the cross-project "waits on" and "blocks" to `issue show`, `issue_show` and the web.
- **Limits accepted:** an older build writes and claims in an archived project; ready work covers one project at a time; a key can't name an unavailable project.

## 2026-12-04: The manual rank slot is filled (SHIP-289.1)

[ADR 0018](0018-manual-order.md) (decision-46, 3-A) fills the [order](#order)'s reserved slot: after priority, ready work sorts by the issue's place in the project's manual order, its `rank`, else the number key of its readable ID, so a project with no ranks orders exactly as before. The slot holds that place as a string (null, last, for an issue with no place) where it held the integer 0, and the keyset cursor holds it the same way. A cursor made before this change doesn't parse and is `invalid_input`: start the ready work again. Ready rows gain `rank`, the stored rank or null.

## 2026-12-05: A parent waits for its sub-issues (SHIP-286, SHIP-300.2)

A parent issue was offered as ready work while its sub-issues were open, so an agent taking the next issue could start work its sub-issues already split. The maintainers chose to leave such a parent out until they are done (2026-12-04, "2-A" on SHIP-286). [Ready work](#ready-work) gains one condition, and `excluded` one reason after `waiting` and before `claimed`: `sub_issues`, when an issue whose `parent_uid` names it is in a state outside the `done` and `canceled` categories (the [prerequisite rule](#when-a-prerequisite-is-done)'s categories; a status that isn't a state counts as open). `issue next` and `issue_next` take the first ready issue as before, so they never take such a parent, and `ready.none`'s `details.excluded` counts it. The change is additive: a client that reads only the five earlier reasons keeps working, and a service older than v0.11 sends no `sub_issues`.

A ready cursor's place may also be the number key of an issue with no rank however long it is (an ID of several long numbers has a number key longer than any rank), not only a rank (SHIP-292).

## 2026-12-05: Archive, unregister and unavailable, as built (SHIP-300.7)

[Archiving and removing a project](#archiving-and-removing-a-project) and [unavailable projects](#unavailable-projects) are built in v0.11 with these answers from the maintainers (2026-12-05, "1-a, 2-a, 3-a, 4-a, 5-b" on SHIP-300.7, under decision-40's 3-A):

1. **No MCP write tools.** Archive, unarchive and unregister are a person's actions, on the CLI and HTTP (`/v1/archiveProject`, `/v1/unarchiveProject`, `/v1/unregisterProject`), as this record says. MCP `project_list` shows `archived_at`, and MCP `search` takes `archived`.
2. **No project offers or moves work while it is archived or unavailable.** An archived project's done issues still count as done for other projects ([the prerequisite rule](#when-a-prerequisite-is-done), 3-A); the cross-project disclosures and labels come with cross-project dependencies (SHIP-78).
3. **The browser shows and respects the archive but has no archive button yet.** The web leaves archived projects out of the sidebar, its switcher and the palette (a link says how many and opens the projects page), marks them Archived on the projects page, shows a notice with the unarchive command over an archived project's screens and turns its writes off, and its workspace search names what it left out with a button that searches archived projects too. Archiving from the browser is a follow-up.
4. **The command is `project unregister`,** not `project remove`: it says that only the registry entry goes, never a file. Everything this record says of `project remove` holds for `project unregister`.
5. **`project list` keeps listing archived projects,** marked archived (dimmed in a terminal) and counted in its summary, so `--json` and MCP readers never lose one silently. The sidebar, switcher, palette, ready work, `issue next` and workspace search leave them out by default, each with a way to show them.

Also settled while building:

- **Unarchiving is never refused,** since it only lifts a refusal; archiving is refused while a claim is live, while claims can't be read (`store.runtime_invalid`) or while a write is interrupted. **Unregistering an unavailable project is never refused:** its claims can't matter while its files can't be read.
- **Each result says how to undo it:** `undo` holds `shipfr project unarchive <ref>`, `project archive <ref>` or `project add <path>`, and the CLI prints it with "No project file was written: only this machine's registry." `<ref>` is the key, or the UID when the key is missing, shared with another project or unreadable. `changed` is false for an archive of an archived project.
- **Events:** `project.archived`, `project.unarchived` and `project.unregistered`; the service stops watching an unregistered project's folders.
- **"Unavailable" everywhere:** the CLI and the web label `state: missing` Unavailable. `project.unavailable` carries `details.uid` and `details.path`, and its hint names `project relocate` and `project unregister <uid>`. A path names an unavailable project as written, without resolving links. A key that matches no readable project, while some project is unavailable, is `not_found.project` with `details.unavailable` (each `uid` and `path`) and a hint to name it by UID or path.
- **Search:** a workspace search's result gains `unavailable` (each `uid` and `path`, with one `project.unavailable` warning each) and `archived_left_out`, the number of archived projects it left out; `archived: true` searches them too and is refused with a project scope. Both fields are additive, and a service older than v0.11 sends neither.
- **Ready work in an archived project** returns no rows, `ready: 0` and the warning `project.archived`; `issue next` and `next --claim` are refused with `project.archived` (exit 4).

## 2026-12-07: Link entries also serve related and duplicate links (ADR 0031)

[ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#related-and-duplicate-links-ship-150-calls-8-9) builds this record's cross-project dependencies as decided (SHIP-337.2), and uses its two entry forms, a UID or a mapping of `project_uid` and `issue_uid`, for two new issue keys: `related` (a list) and `duplicate_of` (one entry). They take this record's write rules (the target must be readable to add; removing always works), its disclosures and its scan for the derived side. Nothing here changes.

## 2026-12-07: Cross-project dependencies as built (SHIP-337.2)

[Cross-project entries](#cross-project-entries-in-blocked_by), [writes and cycle checks](#writing-and-checking-dependencies-across-projects), [the done rule](#when-a-prerequisite-is-done), [derived "blocks"](#what-an-issue-blocks-across-projects) and the disclosures are built as written, with [ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#cross-project-dependencies-ship-78-built-as-adr-0013-decided). Settled while building:

- **One entry, two views.** `IssueDetail.blocked_by` stays the same-project UIDs, so every reader of it is unchanged; the entries naming another project are `cross_project_blocked_by`, absent when there are none. A `Blocker` from another project adds `project_uid`, `project_key`, `project_name`, `status_label`, `disclosure` and, as a prerequisite, `done`; `IssueShow.unread` lists the projects a read couldn't use. Each is absent when unused, so a project without cross-project entries gives the same `--json` as before (a test compares `issue show`, `list`, `ready` and `next` before and after another project is registered).
- **Writes keep the file's order and forms.** A dependency edit starts from the entries as written, keeps each in its own form (a mapping naming the issue's own project stays a mapping), appends a new same-project entry as a UID and another project's as a mapping, and `@shipfr/markdown` writes the mixed list in its own style.
- **The target's key** is matched against the registered projects' descriptors. Two projects with the key are `scope.ambiguous`; none is `dependency.cross_project`, whose `details.unavailable` names the unavailable projects, since their keys can't be read.
- **The cycle error** keeps its same-project form. When the cycle's path crosses a project it adds `details.path` (each step's `project_uid`, `project_key`, `uid` and `id`) and `details.unread` beside `details.cycle`. A successful add whose search couldn't read some registered projects warns `dependency.unread_projects`, naming them in `details.unread` (SHIP-337.4).
- **`issue deps <ref>`** is the dependency part of `issue show` (`IssueDeps`: `project`, `issue`, `blockers`, `blocks`, `unread`), with no service method of its own.
- **Reads.** Ready work and `issue next` read each project their entries name once, whole, and nothing more when none names one. A read of one issue (`issue show`, the move gate, `issue submit`, the context pack) reads only the issue files its entries name there, found by their bytes holding the UID (`ContentReader.findIssueFiles`). "Blocks" scans every other registered project's bytes for the issue's UID and parses only the files that hold it.
- **The web's link** into the other project uses its UID (`/projects/<uid>/issues/WEB-7`), since keys may repeat.

Not built here: the warning `link.cycle` for a hand-made cycle across projects, and `link.unresolved` for an entry no issue of its project has (the disclosure `unresolved` says it on the blocker); adding or removing a cross-project dependency from the browser.

### Measured: cross-project reads, 2026-12-07

On the 19.7 fixture (`bench-fixture.ts`, seed 148, 10 projects of 1,000 issues, its documented digest), Linux, each command its own process from the Atlas folder with the tsc build, no service, 15 runs after 2 warm-ups, p50 / p95, under the shared check lock (load 2 to 15 from other work). Main at the branch point beside this build, first on the fixture as written, then with 100 Atlas issues given an entry naming a Boreal or Cedar issue (50 each):

| Command | Main | This build | This build, 100 entries |
| --- | ---: | ---: | ---: |
| `issue ready` | 324 / 332 ms | 335 / 360 ms | 544 / 585 ms |
| `issue next` | 319 / 327 ms | 333 / 339 ms | 546 / 561 ms |
| `issue show` (no entry) | 209 / 213 ms | 258 / 273 ms | 255 / 279 ms |
| `issue show` (one entry) | | | 266 / 279 ms |
| `issue show` of the Boreal issue (blocks ATL-1000) | | | 257 / 268 ms |
| `issue list --limit 50` | 319 / 333 ms | 335 / 360 ms | 366 / 381 ms (main 323 / 335 ms on the same files) |

- **Ready work** reads each named project once, whole: with entries naming two other projects it costs about two project reads more (about 105 ms each in a fresh process, where nothing is cached); without entries it reads only its own project.
- **`issue show`** pays about 45 ms for "blocks" across projects: one pass over the other nine projects' bytes (9,000 files) for the issue's UID, parsing none here. Parsing every file instead took 1,066 ms; reading the whole named project for a prerequisite took 383 ms, and reading only its named files 266 ms.
- `issue list` reads no other project; its gap with entries was measured once, not interleaved with main, and isn't explained here.
