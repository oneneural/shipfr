# Cycles

A cycle is a span of dates a team plans issues into ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#cycles-ship-157-call-4)).
It is a file, `.shipfr/cycles/cycle-<n>[-<slug>].md`, and an issue points to it with `cycle_uid`.
Cycles are optional: a project has them once it has a cycle file, and one without answers as before.
A cycle is a record, not an issue: it stays off the board, out of ready work and out of claims.
Core owns every rule here; the store only lists, reads, creates and splices the files.

## The file

YAML frontmatter, then a free Markdown body that ShipFR shows and never parses.

| Key | Required | Rule |
| --- | --- | --- |
| `schema_version` | yes | `1` (a newer one is read-only) |
| `uid` | yes | A UID, unique among the project's cycles (`identity.duplicate_uid`, an error) |
| `id` | yes | `cycle-<n>`, a positive integer without leading zeros; a duplicate is the warning `identity.duplicate_id`, and a file name whose prefix differs is `identity.file_name_mismatch` |
| `project_uid` | yes | The project's UID (`validation.project_mismatch` otherwise) |
| `starts`, `ends` | yes | `YYYY-MM-DD`, real dates, both days in the cycle; `ends` before `starts` is `validation.bad_value` and the file is invalid. ShipFR writes them quoted |
| `title` | no | Single line; shown as "Cycle 12" when absent |
| `created_at` | no | A timestamp; ShipFR writes it on create |
| `extensions` | no | As for an issue |

There is no status key. A cycle with an error is listed with its diagnostics and never written until fixed (`validation.failed`).

## Rules

- **IDs:** `cycle create` gives `cycle-<n+1>`, `n` the highest number in any cycle's `id` or file name, or `cycle-1` when there is none. The file is `cycle-<n>.md`, or `cycle-<n>-<slug>.md` with the slug of the title it was created with; it never changes. Commands take the ID in any case (`CYCLE-1`) or the UID, and `current` or `next`.
- **No folder** until the first cycle: `cycle create` makes `.shipfr/cycles/`.
- **Phase from today's local date,** derived on each read and never stored: `upcoming` before `starts`, `current` from `starts` to `ends`, `past` after. A cycle also shows `days` (its length, both ends counted), `days_left` while current (1 on its last day) and `starts_in` while upcoming (1 the day before). Its dates unreadable, all four are null.
- **Progress is derived** as a milestone's: `done` out of `total` (its issues not `canceled`), with `open` (the unfinished ones), `canceled` and a count by status.
- **New cycle dates:** a date left out follows the latest cycle: `starts` the day after it ends, `ends` with the same length. The first cycle needs both dates (`invalid_input`).
- **No overlap:** a create or an edit whose dates share a day with another cycle is refused with `cycle.overlap` (`details.cycle` names the other one), and nothing is written. An overlap made by hand is the warning `cycle.overlap` on both files, which stay valid; `current` then names no one cycle and is refused with `cycle.overlap`.
- **Putting an issue in a cycle:** `issue edit --cycle <ref>|current|next` resolves the cycle under the project lock and writes its UID in `cycle_uid`; `--no-cycle` writes `null`. An unknown cycle, or no current or next one, is `not_found.cycle`, and an invalid one `validation.failed` with its diagnostics; nothing is written.
- **A new sub-issue** is in no cycle unless its create names one: a cycle is planned issue by issue, so the parent's isn't copied.
- **No cycle, no key:** an issue in no cycle has no `cycle_uid` in its JSON and `issue show` has no `cycle`.
- **Links:** a `cycle_uid` that matches no cycle is the warning `link.cycle_unresolved` on the issue, which stays valid.
- **Listing issues:** `issue list --cycle <ref>|current|next` keeps the issues in that cycle and `--cycle none` those in none; `data.cycle_filter` names it. A cycle file with problems still filters, as reads never refuse: its diagnostics come back as warnings naming the file (only one without a readable UID or ID is refused). Putting an issue in such a cycle is refused. `cycle show` lists them by state in workflow order, then by readable ID.
- **A folder that can't be read** never fails a read of issues: `issue list` and `issue show` answer with each `cycle_uid` unresolved and the warning `cycles.unreadable`. Only `issue list --cycle <ref>`, which needs the cycles, fails.
- **No carry-over:** a past cycle keeps its unfinished issues, shown as unfinished.

## Move unfinished

`moveUnfinished` moves a cycle's issues in neither a `done` nor a `canceled` category to another cycle, by default the next one (the first starting after it ends).
Each issue is its own `editIssue` of `cycle_uid`, checked against the revision read and keyed `<key>:<issue UID>` (a key longer than 90 characters gives its SHA-256 digest instead, so two keys never share an issue's key), so the gates, claims and revisions hold per issue and one that fails stays alone; nothing is rolled back.
A cycle to move to that is invalid is refused once, before any issue (`validation.failed`). Moving into a cycle that has ended is allowed, with the warning `cycle.past`.
With a key, the move as a whole is keyed too (`cycle.move-unfinished`, a key without a journal entry): a resend after a lost answer gets the first result again, every issue it moved included, with `idempotency.replayed`. A resend after a run that stopped part way goes on, each issue's own key moving it at most once.
The answer lists each issue as `changed`, `unchanged` or `failed` (with its error), with the counts. `dry_run` answers what it would do and writes nothing.
It is a cycle operation on the CLI (`cycle move-unfinished`), HTTP and the web, with no MCP tool.

## Writes

`createCycle` and `editCycle` (`cycle-writes.ts`) run under the project lock, journaled as `cycle.create` and `cycle.edit`, and take an idempotency key like an issue write.
A create is exclusive; an edit splices only the changed values into the bytes read, refused as `conflict.stale_revision` when the file is no longer at `expected_revision`.
A new `body` replaces text the caller must have read, so it needs `expected_revision` ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)): without it, `invalid_input` with `details.reason: "revision_required"`, nothing written. Clearing the title writes `title: null`.
An interrupted cycle write is settled when the service starts, as an issue write is.

## Change events

A cycle write that wrote something publishes `project.edited` with `fields: ["cycles"]` and the descriptor's revision, which it leaves as it was.
While the service runs, the watcher follows `.shipfr/cycles/` (from its first file) and the reconciler keeps each cycle file's name and revision, so a change made outside ShipFR gives the same event with `origin: "external"`, once.

## Where the code is

| File | Holds |
| --- | --- |
| `planning-records.ts` | The rules cycles share with epics: identity checks, the next ID, refs, links (pure) |
| `cycles.ts` | The cycle kind: its keys, dates and phase, overlaps, refs (`current`, `next`), details and the issue links |
| `cycle-views.ts` | `cycle list` and `show`, with the issues |
| `cycle-writes.ts` | `cycle create`, `edit` and move unfinished |
