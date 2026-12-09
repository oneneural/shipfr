# Epics

An epic groups the issues of one larger piece of work ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#epics-ship-156-calls-1-to-3)).
It is a file, `.shipfr/epics/epic-<n>-<slug>.md`, and an issue points to it with `epic_uid`.
An epic is a record, not an issue: it stays off the board, out of ready work and out of claims.
Core owns every rule here; the store only lists, reads, creates and splices the files.

## The file

YAML frontmatter, then a free Markdown body that ShipFR shows and never parses.

| Key | Required | Rule |
| --- | --- | --- |
| `schema_version` | yes | `1` (a newer one is read-only) |
| `uid` | yes | A UID, unique among the project's epics (`identity.duplicate_uid`, an error) |
| `id` | yes | `epic-<n>`, a positive integer without leading zeros; a duplicate is the warning `identity.duplicate_id`, and a file name whose prefix differs is `identity.file_name_mismatch` |
| `project_uid` | yes | The project's UID (`validation.project_mismatch` otherwise) |
| `title` | yes | Single line |
| `status` | yes | `open`, `done` or `canceled` |
| `created_at` | no | A timestamp; ShipFR writes it on create |
| `due` | no | `YYYY-MM-DD`, a real date; ShipFR writes it quoted |
| `extensions` | no | As for an issue |

An epic with an error is listed with its diagnostics and never written until fixed (`validation.failed`).

## Rules

- **IDs:** `epic create` gives `epic-<n+1>`, `n` the highest number in any epic's `id` or file name, or `epic-1` when there is none. The slug comes from the title at creation and never changes. Commands take the ID in any case (`EPIC-1`) or the UID.
- **No folder** until the first epic: `epic create` makes `.shipfr/epics/`.
- **Progress is derived** on each read, never stored, as a milestone's: `done` (issues in the `done` category) out of `total` (its issues not `canceled`), with `open`, `canceled` and a count by status.
- **Closing is a person's call.** Only `epic edit --status done|canceled` (or `epic_edit`) closes one; ShipFR never does because its issues are done.
- **Putting an issue in an epic:** `issue edit --epic <ref>` resolves the epic under the project lock and writes its UID in `epic_uid`; `--no-epic` writes `null`. An unknown epic is `not_found.epic`, and an invalid one (a project mismatch, a UID another file shares) `validation.failed` with its diagnostics; nothing is written. Two epics sharing an ID (a warning) are named by UID.
- **A new sub-issue** is in its parent's epic: `issue create --parent` copies the parent's `epic_uid` unless the create names an epic (`--epic`) or none (`--no-epic`, `epic: null`). A copied UID that names no epic is kept, with the warning `link.epic_unresolved` on the create. Membership is only what the key says: moving a parent to another epic doesn't move its children.
- **No epic, no key:** an issue in no epic has no `epic_uid` in its JSON and `issue show` has no `epic`, so a project without epics answers as before.
- **Links:** an `epic_uid` that matches no epic is the warning `link.epic_unresolved` on the issue, which stays valid.
- **Listing issues:** `issue list --epic <ref>` keeps the issues in it and `--epic none` those in none; `data.epic_filter` names it. `epic show` lists them by state in workflow order, then by readable ID.
- **A folder that can't be read** (`.shipfr/epics` a plain file, say) never fails a read of issues: `issue list`, `issue show` and the context pack answer with each `epic_uid` unresolved and the warning `epics.unreadable`. Only `issue list --epic <ref>`, which needs the epics, fails.
- **The context pack** names the issue's epic. It reads the epics only when the issue has an `epic_uid`.

## Writes

`createEpic` and `editEpic` (`epic-writes.ts`) run under the project lock, journaled as `epic.create` and `epic.edit`, and take an idempotency key like an issue write.
A create is exclusive; an edit splices only the changed values into the bytes read, refused as `conflict.stale_revision` when the file is no longer at `expected_revision`.
A new `body` replaces text the caller must have read, so it needs `expected_revision` ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)): without it, `invalid_input` with `details.reason: "revision_required"`, nothing written.
An interrupted epic write is settled when the service starts, as an issue write is.

## Change events

An epic write that wrote something publishes `project.edited` with `fields: ["epics"]` and the descriptor's revision, which it leaves as it was.
While the service runs, the watcher follows `.shipfr/epics/` and the reconciler keeps each epic file's name and revision, so a change made outside ShipFR gives the same event with `origin: "external"`, once.

## Where the code is

| File | Holds |
| --- | --- |
| `planning-records.ts` | The rules epics share with later planning records: identity checks, the next ID, refs, links (pure) |
| `epics.ts` | The epic kind: reading the files, refs, details and the issue links |
| `epic-views.ts` | `epic list` and `show`, with the issues |
| `epic-writes.ts` | `epic create` and `edit` |
