# Releases

A release plans issues for a version and, once shipped, records what shipped, when and from which commit ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#releases-ship-158-calls-5-6)).
It is a file, `.shipfr/releases/release-<n>-<version slug>.md`, and an issue is planned for it with `release_uid`.
A release is a record, not an issue: it stays off the board, out of ready work and out of claims.
Core owns every rule here; the store only lists, reads, creates and splices the files.

## The file

YAML frontmatter, then a Markdown body: the release notes, which a ship writes when the body is empty and ShipFR otherwise shows and never parses ([notes](#notes-and-the-changelog)).

| Key | Required | Rule |
| --- | --- | --- |
| `schema_version` | yes | `1` (a newer one is read-only) |
| `uid` | yes | A UID, unique among the project's releases (`identity.duplicate_uid`, an error) |
| `id` | yes | `release-<n>`, a positive integer without leading zeros; a duplicate is the warning `identity.duplicate_id`, and a file name whose prefix differs is `identity.file_name_mismatch` |
| `project_uid` | yes | The project's UID (`validation.project_mismatch` otherwise) |
| `version` | yes | Single line, compared as written. Two files with one version are each the warning `release.duplicate_version` |
| `status` | yes | `planned`, `released` or `rolled_back` |
| `title` | no | Single line |
| `created_at` | no | A timestamp; ShipFR writes it on create |
| `due` | no | `YYYY-MM-DD`, a real date; ShipFR writes it quoted |
| `released_at` | no | A timestamp, written at ship |
| `source` | no | A mapping of `repository` (a repository key) and `commit` (a full lowercase hash, 40 or 64 digits), written at ship |
| `tag` | no | A Git tag name without spaces, recorded and never created |
| `url` | no | A URL with its scheme |
| `shipped` | no | A list of issue UIDs, written at ship |
| `rolled_back_at` | no | A timestamp, written at roll back |
| `rollback_reason` | no | Single line, written at roll back |
| `extensions` | no | As for an issue |

A release with an error is listed with its diagnostics and never written until fixed (`validation.failed`); a newer schema is `schema.unsupported`.

## Rules

- **IDs and names:** `release create <version>` gives `release-<n+1>` and names the file from the ID and the version's slug (`0.12.0` becomes `release-1-0-12-0.md`). The name never changes, even when the version does.
- **Refs:** commands take the ID in any case, the UID, or the version as written. A version two releases share names neither (`identity.ambiguous_id`): use the ID. A version that reads as an ID or a UID is refused on create and edit.
- **Versions are unique:** a create or edit with another release's version is `release.version_taken`, and nothing is written.
- **A shipped version is frozen:** the version changes only while the release is planned; on a released or rolled-back one it is `release.wrong_status` (`details.field: "version"`), so a changelog heading never drifts. Its title, due date, tag, URL and notes stay editable.
- **No folder** until the first release.
- **Progress is derived** as an epic's, over the issues whose `release_uid` names it.
- **Planning an issue:** `issue edit --release <ref>` (or `issue create --release`) resolves the release under the project lock and writes its UID in `release_uid`; only a `planned` release takes issues (`release.wrong_status`, with `details.status`). `--no-release` writes `null`. A child never copies its parent's release.
- **No release, no key:** an issue planned for none has no `release_uid` in its JSON and `issue show` has no `release`, so a project without releases answers as before.
- **Links:** a `release_uid` that matches no release is the warning `link.release_unresolved`; the issue stays valid. A folder that can't be read is the warning `releases.unreadable` on `issue list` and `issue show`; only `issue list --release <ref>` fails.

## Ship

`editRelease` with `status: released` (CLI `release ship`, MCP `release_edit`) ships a planned release in one revision-checked write of its file, under the project lock and the write journal:

- `status: released` and `released_at` now.
- `source` from `commit` (and `repository` when the project has several bound), else from the bound checkout's HEAD, read through the Git reader. A project with no repository binding ships without `source`, and refuses a commit given. A checkout whose HEAD can't be read refuses the ship (`io.failure`, hinting at `--commit`).
- `shipped`: the UIDs of the issues planned for it in a `done`-category state, in readable-number order. With none, no `shipped` key is written.
- A `shipped` list or `source` written by hand on the planned release is replaced, or set to `null` when this ship has none, so the file says what this ship froze.
- Written one entry per line (block style), as the ADR shows them.
- The notes, when the body is empty (or blank lines only), from the issues in `shipped` ([below](#notes-and-the-changelog)). A body people wrote, before the ship or in it, is kept.

No issue file is written by the ship. An issue planned for it in neither a `done` nor a `canceled` state refuses it (`release.open_issues`, `details.issues`), unless:

- `leave_out` first clears each open issue's `release_uid`, or
- `move_open_to` first files each into another planned release (not the one shipping).

Each is its own issue edit, before the ship takes the lock, keyed `<key>:<issue UID>` so a retry with the same key repeats none (a key longer than 90 characters is replaced there by `h-` and its SHA-256, so two long keys alike at the start never collide). They run only after every other check of the ship has passed, by the same code the locked ship runs (the project, the file's state, an interrupted write, the revision, the status and the source), so a ship refused for any of those changes no issue. Each is reported in `data.ship.open`, with those a first attempt under the same key already edited (read back from their keys). One that fails refuses the ship, with every result; a ship that fails after its issue edits landed lists them in `details.open`. Canceled issues are left out of `shipped` and named in `data.ship.canceled`.

A release that isn't planned is `release.wrong_status`. A release is never moved back to planned.

## Roll back

`status: rolled_back` with a `reason` (CLI `release rollback --reason`) on a released release writes `status`, `rolled_back_at` and `rollback_reason`, and touches no issue. A release that isn't released is `release.wrong_status`. Shipping again is a new release.

## Notes and the changelog

The notes are the body ([ADR 0031, call 7](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#release-notes-and-the-changelog-ship-159-call-7)). `release-notes.ts` holds the pure parts.

- **At ship,** an empty body gets the shipped issues grouped by their `type`: `feature` under `### Added`, `bug` under `### Fixed`, any other type and none under `### Changed`; in each group `- <title> (<ID>)` in the `shipped` order (readable number), the title on one line; empty groups left out. The body starts with a blank line after `---`. A ship with no done issue writes no notes. The notes are part of the ship's one write.
- **After that** the body is people's text: a roll back or any other edit leaves it alone.
- **`releaseNotes`** (CLI `release notes`) reads the body as `notes` and, for a released or rolled-back release, `generated`: the notes regenerated from `shipped`, each issue as it is now (an issue no longer in the project is named by its UID under Changed), with `diff`, the line diff from `notes` to `generated`. A planned release, or one that shipped no issue, has `generated: null`. It writes nothing.
- **`regenerate_notes`** on `editRelease` replaces the body with `generated`, as one revision-checked, journaled write; `unchanged` when they already match. A planned release is `release.wrong_status` (`details.allowed`), one that shipped no issue is `invalid_input` with its body kept, and with `body` or `status` it is `invalid_input`. It needs `expected_revision`, as a new `body` does ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)): without it, `invalid_input` with `details.reason: "revision_required"`. The revision is a precondition left out of the idempotency key, so a keyed resend after a lost answer replays the first result.
- **`releaseChangelog`** (CLI `release changelog`, MCP `release_list` with `format: "changelog"`) derives the changelog on each read: the marker line `<!-- shipfr release changelog -->` (`CHANGELOG_MARKER` in `@shipfr/contracts`), `# Changelog`, then for each released and rolled-back release `## <version> (<UTC date of released_at>)`, with ` (rolled back)` after a rolled-back one, and its notes with their surrounding blank lines trimmed. Newest first by `released_at`, a tie by the higher release number; a hand-written release without a readable `released_at` comes last as `(no date)`. Planned releases are left out. `releases` lists the ones shown, in order.
  A code block that a release's notes never close is closed after them, in the changelog only, so it can't take in the older releases.
- **`--output`** is the CLI's: it writes a new file, or replaces one whose first line is the marker (`isGeneratedChangelog`); any other file is `changelog.not_generated` (conflict) and left as it is.

## Reopening a shipped issue

A reopened issue stays in the `shipped` list of every release that holds it and keeps its `release_uid`; no release file is edited. The reopen's consequences add "It shipped in 0.12.0; the release keeps it" for each, and `issue show` lists them in `shipped_in` (text: `Shipped in  0.12.0, reopened`). Filing it into a later release moves only its `release_uid`.

## Change events

A release write that wrote something publishes `project.edited` with `fields: ["releases"]` and the descriptor's revision. While the service runs, the watcher follows `.shipfr/releases/` and the reconciler keeps each release file's name and revision, so a change made outside ShipFR gives the same event with `origin: "external"`, once.

## Where the code is

| File | Holds |
| --- | --- |
| `releases.ts` | The release kind on `planning-records.ts`: its keys, refs by version, duplicates, links and `shipped_in` |
| `release-views.ts` | `release list` and `show`, with the issues, the notes read and the changelog |
| `release-writes.ts` | `release create`, `edit`, ship (with its notes), roll back and `regenerate_notes` |
| `release-notes.ts` | The notes' groups, regenerated notes, and the changelog's order and Markdown |
| `lineDiff` (`packages/markdown/src/line-diff.ts`) | The line diff shared with plan reviews; past a million cells it shows every line removed, then added |
