# Milestones

A milestone groups a project's issues toward one outcome ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md)).
It is a file, `.shipfr/milestones/m-<n>-<slug>.md`, and an issue points to it with `milestone_uid`.
Core owns every rule here; the store only lists, reads, creates and splices the files.

## The file

YAML frontmatter, then a free Markdown body that ShipFR shows and never parses.

| Key | Required | Rule |
| --- | --- | --- |
| `schema_version` | yes | `1` (a newer one is read-only) |
| `uid` | yes | A UID, unique among the project's milestones (`identity.duplicate_uid`, an error) |
| `id` | yes | `m-<n>`, a positive or zero integer without leading zeros; a duplicate is the warning `identity.duplicate_id`, and a file name whose prefix differs is `identity.file_name_mismatch` |
| `project_uid` | yes | The project's UID |
| `title` | yes | Single line |
| `status` | yes | `open` or `done` |
| `created_at` | no | A timestamp; ShipFR writes it on create, an imported milestone has none |
| `due` | no | `YYYY-MM-DD`, a real date |
| `rank` | no | Its place in the order of milestones, by an issue's rule; a bad value is the warning `rank.invalid` |
| `extensions` | no | As for an issue |

A milestone with an error is listed with its diagnostics and never written until fixed.

## Rules

- **IDs:** `milestone create` gives `m-<n+1>`, `n` the highest number in any milestone's `id` or file name, or `m-1` when there is none. The file name's slug comes from the title at creation and never changes. Commands take the ID in any case (`M-1`) or the UID.
- **Order:** `milestone list` and every other list of milestones follow the project's order of them, by `rank`, else the number in the ID ([order](order.md#milestones)). A done milestone keeps its place.
- **Progress is derived** on each read, never stored: `done` (issues whose status is in the `done` category) out of `total` (every issue filed under it that is not `canceled`), with `open`, `canceled` and a count by status.
- **Done is a person's call.** Only `milestone edit --status done` (or `milestone_edit`) closes one. ShipFR never closes a milestone because its issues are done, a done milestone may have open issues (its progress shows them), and it still takes issues.
- **Filing an issue:** `issue edit --milestone <ref>` resolves the milestone under the project lock and writes its UID in `milestone_uid`; `--no-milestone` writes `null`.
  An unknown milestone is `not_found.milestone` and nothing is written.
  A `milestone_uid` that matches no milestone is the warning `link.milestone_unresolved` on the issue, which stays valid.
- **Listing issues:** `issue list --milestone <ref>` keeps the issues filed under it; `data.milestone_filter` names it. `milestone show` lists them by state in workflow order, then by readable ID.

## Writes

`createMilestone` and `editMilestone` (`milestone-writes.ts`) run under the project lock, journaled as `milestone.create` and `milestone.edit`, and take an idempotency key like an issue write.
An edit splices only the changed values into the bytes read, refused as `conflict.stale_revision` when the file is no longer at `expected_revision`.
A new `body` replaces text the caller must have read, so it needs `expected_revision` ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)): without it, `invalid_input` with `details.reason: "revision_required"`, nothing written.
`rankMilestone` moves one in the order, journaled as `milestone.rank` ([order](order.md#milestones)).
An interrupted milestone write is settled when the service starts, as an issue write is.

## Change events

A milestone write that wrote something publishes `project.edited` with `fields: ["milestones"]` and the descriptor's revision, which it leaves as it was, so clients read the project's milestones again; the browser's milestones page follows it live.
While the service runs, the reconciler (`reconcile.ts`) keeps each milestone file's name and revision, and a change to `.shipfr/milestones/` made outside ShipFR (an editor, git) gives the same event with `origin: "external"`, once.
Its own writes are taken as seen, never reported again.
Progress moves with the issues, whose own events already reach clients.

## Where the code is

| File | Holds |
| --- | --- |
| `milestones.ts` | Reading and checking the files, IDs, references, progress and the issue links (pure) |
| `milestone-views.ts` | `milestone list` and `show`, with the issues |
| `milestone-writes.ts` | `milestone create` and `edit` |
| `rank-milestone.ts` | `milestone rank`, on the move issues share (`rank-move.ts`) |
