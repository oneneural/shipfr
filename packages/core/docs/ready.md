# Ready work

How core answers "what can I start?" for one project (SHIP-273.3, [ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#ready-work)). The code is `src/ready.ts` (`readyIssues`, behind `ShipfrApi.readyIssues`) and `src/prerequisites.ts`.

## The rule

`readyIssues` reads the project's issue files (`loadProjectIssues`, as `issue list` does) and its live claims, then judges each issue. An issue is **ready** when all of these hold, and otherwise it is left out under the **first** reason that fails, in this order:

| Reason | Fails when |
| --- | --- |
| `invalid` | The file isn't valid (`valid` false), or lacks a UID, ID, title, status or revision |
| `state` | Its state isn't in the `unstarted` category of the project's workflow (`todo` in simple, `ready` in software) |
| `blocked` | `blocked` is true |
| `waiting` | A `blocked_by` entry isn't done by the prerequisite rule (below) |
| `claimed` | Someone holds a live claim on it, the caller included |

A project whose workflow is invalid has no categories to judge: `workflow.invalid` (`checkWorkflowValid`), and nothing is listed.

## One prerequisite rule

`resolvePrerequisite(entry, issues, states)` is the one rule for whether a `blocked_by` entry is done, used by ready work and by the In progress gate (`move.ts`): done only when an issue with that UID is found and its state is in the `done` or `canceled` category; an entry that names no issue is open. Today every entry is in the issue's own project. Cross-project dependencies extend this function with the other projects and their disclosures (`archived`, `unavailable`, `not_registered`, `unresolved`), so both callers change together.

## Order and pages

- **Order:** priority (urgent, high, medium, low, then none), a manual rank slot (0 for every issue until manual ordering lands, SHIP-131), the readable number, then the UID.
- **Rows** are bounded (`ReadyIssue`): no body and no diagnostics.
- **Pages:** `limit` 1 to 100, 20 when left out. The cursor is a keyset cursor: base64url JSON of the project's UID and the last row's sort key. The next page is every ready issue whose key sorts after it, judged again from the files and claims as they are now, so a claim between pages drops that issue without shifting the rest. A cursor that doesn't parse or names another project is `invalid_input` on `cursor`. Unlike `issue list`'s offset cursor (`page.ts`), it carries no filters, as ready work has none.
- **Counts** cover the whole project, not the page: `ready` and `excluded`.

## Reads stay reads

`readyIssues` gets the reading half of each port. The claims come from `liveClaims` (`claims.ts`): one `ClaimReader.readClaims` call, which never creates or migrates `runtime.sqlite` (no file: nothing is claimed), then the lease rule of `issue show`. When the store can't be read the warning `claims.unavailable` says that a claimed issue may be listed as ready, and every issue counts as unclaimed.

## Speed

On 2,500 issues with 100 live claims, `issue ready --json` takes about as long as `issue list --json` (measured in [ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#measured-ready-work-2026-12-03)): both read every issue file, and the claim read is about 2 ms.
