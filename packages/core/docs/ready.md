# Ready work

How core answers "what can I start?" for one project, and takes the next issue ([ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#ready-work)).
The code is `src/ready.ts` (`readyWork`, the whole judgement, and `readyIssues`, its pages, behind `ShipfrApi.readyIssues`), `src/next.ts` (behind `ShipfrApi.nextIssue`) and `src/prerequisites.ts`.

## The rule

`readyIssues` reads the project's issue files (`loadProjectIssues`, as `issue list` does) and its live claims, then judges each issue. An issue is **ready** when all of these hold, and otherwise it is left out under the **first** reason that fails, in this order:

| Reason | Fails when |
| --- | --- |
| `invalid` | The file isn't valid (`valid` false), or lacks a UID, ID, title, status or revision |
| `state` | Its state isn't in the `unstarted` category of the project's workflow (`todo` in simple, `ready` in software) |
| `blocked` | `blocked` is true |
| `waiting` | A `blocked_by` entry isn't done by the prerequisite rule (below) |
| `sub_issues` | One of its sub-issues (an issue whose `parent_uid` is its UID) isn't in a `done` or `canceled` state, by the prerequisite rule's categories: a parent waits for its sub-issues |
| `claimed` | Someone holds a live claim on it, the caller included |

A project whose workflow is invalid has no categories to judge: `workflow.invalid` (`checkWorkflowValid`), and nothing is listed.

## One prerequisite rule

`resolvePrerequisite(entry, issues, states)` is the one rule for whether a `blocked_by` entry is done, used by ready work and by the In progress gate (`move.ts`): done only when an issue with that UID is found and its state is in the `done` or `canceled` category;
an entry that names no issue is open.
An entry naming another project's issue is judged by `resolveCrossPrerequisite(entry, linked)` (`src/cross-projects.ts`, ADR 0013): done only when its project is registered and readable, the issue is found there, and its state is in the `done` or `canceled` category of **that project's** workflow.
Each carries a disclosure: `archived` (judged by its state), `unavailable`, `not_registered` or `unresolved` (all three open); a project whose workflow is invalid counts its issues as open.
Ready work reads each project its entries name once (`loadLinked`), and none when no entry names one, so a project without cross-project entries reads only its own files.
The move gate, `issue next`, `issue show` and the context pack use the same rule; a read of one issue reads only the files the entries name there (`loadNamed`).

## Order and pages

- **Order:** priority (urgent, high, medium, low, then none), the issue's place in the manual order (its rank, else its number key; [order](order.md), ADR 0018), the readable number, then the UID.
- **Rows** are bounded (`ReadyIssue`): no body and no diagnostics; `rank` is the stored rank or null.
- **Pages:** `limit` 1 to 100, 20 when left out.
  The cursor is a keyset cursor: base64url JSON of the project's UID and the last row's sort key, the place as a string or null.
  The next page is every ready issue whose key sorts after it, judged again from the files and claims as they are now, so a claim between pages drops that issue without shifting the rest.
  The place in a cursor is null, a rank, or the number key of the cursor's number, however long (an ID of several long numbers has a number key longer than any rank).
  A cursor that doesn't parse or names another project is `invalid_input` on `cursor`.
  Unlike `issue list`'s offset cursor (`page.ts`), it carries no filters, as ready work has none.
- **Counts** cover the whole project, not the page: `ready` and `excluded`.

## Reads stay reads

`readyIssues` gets the reading half of each port.
The claims come from `liveClaims` (`claims.ts`): one `ClaimReader.readClaims` call, which never creates or migrates `runtime.sqlite` (no file: nothing is claimed), then the lease rule of `issue show`.
When the store can't be read the warning `claims.unavailable` says that a claimed issue may be listed as ready, and every issue counts as unclaimed.

## What Home shows of a project

`projectHome` (`src/project-home.ts`, behind `ShipfrApi.projectHome`) answers the web app's Home for one project from one read of its issue files, where `listIssues`, `readyIssues` and `listExecutions` read them once each.

- **Issues:** `listIssues`' own rows and order (`listRowOf`, `byPlace`), for the issues in no done or canceled state, the blocked ones, and the 10 whose files changed last. An issue whose status names no state is open.
- **Ready work:** `judgeReady`, the judgement `readyIssues` pages. An archived project offers none, with the warning `project.archived`.
- **Executions:** `endedExecutions` gives the ended ones of the open issues, however old. It reads every execution file but those whose name holds a closed issue's ID and no open one's.
  A renumbered issue's executions keep their old file names; the runtime store's rows tie them to it by UID.
  One case is missed: an issue renumbered by hand, whose old ID a closed issue now has, and whose executions this machine's runtime store doesn't know.

A part that can't be read is null beside its error, and never fails the others; issues that can't be read fail the whole answer.

## Next, and claiming it in one step

`nextIssue` takes the first entry of `readyWork`, the order above.

- **Looking** (`peekNext`, no `claim`): a read, like `readyIssues`, with the same reading ports.
  Nothing ready is `ready.none` (category `not_found`) with `details.ready` 0 and `details.excluded`.
  A lease, a key or a holder does nothing here, so `lease_minutes` and `idempotency_key` are `invalid_input`.
- **Claiming** (`claimNext`, `claim: true`): `createShipfr` runs it as `claimIssue` runs a claim: in a write scope, under the project lock, after the branch gate (a paused project is `conflict.branch_switched`).
  Under the lock it works out `readyWork` again and claims the first entry with `applyClaim` (`claims.ts`), the claim transaction `issue claim` ends in: one `updateClaim`, the rule decided inside it, then the `issue.claimed` event.
  Every claim that can give an issue a new owner (claim, revoke, reset) takes this lock, and renew and release can't, so no claim lands between the ready list and the grant: two callers get two issues, or the second gets `ready.none`.
  An entry found held after all (`conflict.claim_held`, a lease judged differently inside the transaction) is skipped for the next one.
  The answer is the entry's ready row, read under the lock (so its `revision` is current), and the claim.
  No issue file is written: the status stays.
- **The idempotency key** is taken under the lock before the ready work is read, as writes do (`takeKey`, operation `issue.next`).
  The comparison holds `claim` and `lease_minutes`; the holder is left out, as for edits.
  A claim made completes the key with the answer; nothing claimed frees it, so a retry looks again.
  A process killed between the claim and completing the key leaves it pending (`conflict.idempotency_pending`) while the claim stands, so the holder finds it with `issue show` or by its lease.

## Speed

On 2,500 issues with 100 live claims, `issue ready --json` takes about as long as `issue list --json` (measured in [ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#measured-ready-work-2026-12-03)):
both read every issue file, and the claim read is about 2 ms.
