# The issue query and bulk edits

[ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-the-issue-query-and-bulk-edits-as-built-ship-3379) defines one issue query and one bulk edit for every client. Core owns both: `issue-query.ts` and `issues.ts` (`listIssues`), and `bulk-edit.ts` (`bulkEditIssues`).

## The query

`listIssues` takes these fields, each optional, and every one given must hold:

| Field | Values | Keeps |
| --- | --- | --- |
| `status`, `label`, `assignee`, `delegate`, `type`, `priority` | Lists | Issues with any of the values, ignoring case; `priority` takes `none` for no priority, and keeps an issue whose priority can't be read |
| `blocked`, `claimed` | Booleans | `claimed` reads live claims by the service clock |
| `parent`, `milestone`, `epic`, `cycle`, `release` | One reference or a list (ID or UID; a release also by version; a cycle also `current` or `next`); `none` among them | Issues pointing to any of them, or to none for `none` |
| `sort`, `direction` | `manual` (default), `priority`, `created`, `updated`, `title`, `id`; `asc` or `desc` | The order, below |

- **Order.** `manual` is the project's manual order ([order](order.md)). Any other key sorts as the web app does: by the field, missing values last whatever the direction, ties in the manual order, titles and IDs compared as text with numbers as numbers (`ATL-9` before `ATL-10`). Without a direction, priority, created and updated sort descending and title and id ascending.
- **The answer** names each filter: `priority_filter`, `claimed_filter`, `sort` (when not manual), and for each reference filter a `*_filters` list (`{ uid, id }` or `"none"` each), present whenever the filter is used. The singular `parent_filter`, `milestone_filter`, `epic_filter`, `cycle_filter` and `release_filter` stay as before when one value is given, so a field's type never depends on how many values were given.
- **Paging.** The cursor binds every field of the query, so a cursor from another query is refused.

## Bulk edits

`bulkEditIssues({ scope, items, change, dry_run?, idempotency_key?, holder?, actor? })` applies one change to many issues, each its own `editIssue`.

1. **Checks first, writing nothing:** 1 to `limits.bulk_items` items (500 by default; `limit.exceeded` above, with `details.limit`, `details.max` and `details.size`), each with a `ref`; every item with an `expected_revision` unless it is a dry run (`invalid_input`, `reason` `revision_required`), and every revision given of the right shape (`reason` `bad_revision`); `reopen` only with a status change; a `change` with at least one of status, priority, assignee, delegate, labels, add_labels, remove_labels, type, milestone, epic, cycle and release, and no other field; a well-formed key.
2. **Each item's project:** its `project` when given; otherwise the project whose key a readable ID names, when exactly one registered project has it (a key no readable project has is resolved as that key, so it fails with `not_found.project`, naming any unavailable project); otherwise the scope's. Each project is resolved once, and items are grouped by project in the order first seen. An item whose project can't be resolved fails with that error and `project: null`.
3. **Per project:** an archived or unavailable project fails each of its items with its code. Otherwise each item is found as `issue show` finds it (`not_found.issue` fails it alone), an issue named twice fails its second item (`duplicate_item`), and each runs through `editIssue` with the change, its revision, the dry run, the holder, the actor and `reopen` (how a reopen was made: a page's bulk is `web`). So gates, claims, reopen rules and the write journal apply per item, under the project's lock.
4. **Keys:** with `idempotency_key`, each item's edit is keyed `<key>:<issue UID>` (the key's SHA-256 digest instead when it is longer than 90 characters). There is no receipt for the whole call, since it can span projects: a resend replays the items already done and applies the rest. A dry run takes no key.
5. **No rollback:** an item that fails (a stale revision, someone else's claim, a gate, or any other failure a port reports with its code) fails alone and the next goes on. Only an unexpected error (`internal`: an exception no rule expects) stops the bulk: that item fails and the rest are `not_reached`.
6. **A locked project is waited for once:** when an item fails `store.locked` (another process held the project's lock, or the runtime store, past its wait), that project's later items fail with the same error at once, though the lock may be free by then. The other projects still apply, and a resend with the key applies what failed. A dry run takes no project lock, so a held one doesn't fail it.

The answer, `IssueBulkEdit`, lists every item in the given order with `ref`, `project`, `issue`, `result` (`changed`, `unchanged`, `failed`, `not_reached`), `revision` (after the edit; in a dry run, the current one, to send back), `error` and its own `warnings` (`idempotency.replayed` for an edit a resend answered from its receipt, a settled interrupted write's, and the rest), then `projects` (each with its counts) and `counts` in all.
