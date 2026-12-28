# ADR 0032: Back up a project, restore it on another machine, and upgrade its format

- **Status:** Accepted, 2026-12-08, with the coordinator's go on SHIP-345's plan (calls 1-A to 12-A, as recommended), with call 4 narrowed in the coordinator's review of the same day: only the CLI at a terminal trusts a backup's review key, and only for the reviews the backup carried as verified, in the project restored with it. Each part names the subtask that builds it. Amended 2026-12-09 by ADR 0034 ([Call 7 holds through attach and fork](#2026-12-09-call-7-holds-through-attach-and-fork-adr-0034)). Amended 2026-12-09 by ADR 0036 ([Windows' names are refused when a file is made](#2026-12-09-windows-names-are-refused-when-a-file-is-made-adr-0036)). Amended 2026-12-28 by SHIP-586 ([A picture a mount excludes stays out of a backup](#2026-12-28-a-picture-a-mount-excludes-stays-out-of-a-backup-ship-586)).
- **Date:** 2026-12-08
- **Task:** SHIP-345.1, the first subtask of M5 slice 1, backup, restore and upgrade (SHIP-345); the format for SHIP-345.2 to SHIP-345.7 and catalog items SHIP-195, SHIP-196, SHIP-203 and SHIP-204
- **Deciders:** the maintainers
- **Amends:** [ADR 0001](0001-file-format-v1.md) (how a project's format is upgraded), [ADR 0009](0009-claims-are-leases-in-the-runtime-store.md) (a restore imports claims and rotates the epoch), [ADR 0024](0024-activity-is-a-machine-local-log.md) (a restore's one entry), [ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md) (the archive carries the images issue bodies name) and [ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md) (trusted review keys)

## Summary

A person or an agent backs up one project with its working state into one zip file, restores it on another machine with the same identity, links and verified approvals and no live claim, proves the restore with a report, and upgrades a project's file format safely when a later ShipFR changes it. As decided:

- **A backup is one project** (call 1): an [ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md) archive of its files, plus a `shipfr-backup/` folder beside the project folder holding the backup's manifest, the project's runtime rows and the review key (call 2).
- **Runtime state travels and is ended on arrival** (call 3): claims, the claim epoch, executions and the agent profiles they name are carried; the restore imports them and rotates the project's claim epoch in the same transaction, so no old claim is live and every unfinished execution reads `reset`.
- **Approvals stay verified when a person says so** (call 4): the review key is carried unless `--no-review-key`. Only the CLI's `backup restore` (or `backup trust`) at a terminal, after the person confirms, trusts it: read-only under `review-keys/`, in the registered project restored with it, and only for the reviews the backup carried as verified, with the same bytes. A restore through MCP, HTTP or a CLI without a terminal never trusts a key: it reports the restored approvals unverified, with the terminal command that trusts them.
- **Activity stays the machine's** (call 5): the restore records one `project.restored` entry.
- **Nothing writes a path a caller names over HTTP or MCP** (call 6): those surfaces back up into the data folder's `backups/` and restore into a new folder in the home. The CLI may also use `--output` and `--into` from its own process.
- **A restore never overwrites:** a new folder only, and a UID already registered here is refused while its folder exists, or relocated when it is gone (call 7).
- **A restore is verified** by one report: identity, files, links, attachments, seals, runtime state restored and left out, handoffs that can be continued, and the index. Its dry run lists every link that worked on the source and won't here.
- **Format upgrades** have an engine and a command now, proven by a test-only step, with no production step (call 8): a dry run with a diff and a plan revision, a snapshot first, per-file journaled writes, each file's own `schema_version` as the progress (call 9), unknown keys kept, never from a read.
- **Backups and archives carry the images issue bodies name** (call 10). A backup reads files in two passes and the runtime rows between them, without the project lock (call 11). The web app gets nothing new (call 12).
- **Format v1 holds.** No project file changes. v0.12.0-pre.1 reads a backup unpacked by hand as a project, ignores the folder beside it and the `review-keys/` folder, as measured [below](#what-the-current-release-does-with-a-backup).

| Part | Built by |
| --- | --- |
| This record | SHIP-345.1 |
| The safe zip reader | SHIP-345.2 |
| `backup create` and `backup list`, the source audit, body images in archives and backups | SHIP-345.3 |
| `backup restore`, the runtime import, `backup trust` and trusted review keys, `project.restored` | SHIP-345.4 |
| The link audit, `RestoreReport` and `--verify`, the target's dry run | SHIP-345.5 |
| `project upgrade` and its engine | SHIP-345.6 |
| The two-machine end-to-end test, the release smoke, the guide and the CHANGELOG | SHIP-345.7 |

## Context

M5's done-when (doc-1) asks that pilot users "back up, restore on another machine and upgrade a project format without loss; a restore is verified to keep IDs and links and not show old claims as active". The brief asks for two exports (14.10): a portable content export, which [ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md)'s `export archive` is, and "an operational recovery backup: a consistent snapshot of content plus runtime/journal/access configuration", restored by validating the manifest, preserving source content, rebuilding indexes and invalidating old active claims. Before a format migration (14.11): detect versions, dry-run, snapshot, apply restartable versioned steps, preserve unknown extensions, validate, and report. Never upgrade on a read command (23.9).

What exists on main (`023284cf`, v0.12.0-pre.1):

- **Every project file is `schema_version: 1`.** ADRs 0017 to 0031 added keys and folders within v1 ([ADR 0001](0001-file-format-v1.md#versioning-and-safety)). Core has no migration for project files. The data folder's stores upgrade themselves on first write and never on a read: `runtime.sqlite` step by step to schema 7, `activity.sqlite` to schema 5, `index.sqlite` (11) emptied and rebuilt. This record leaves them as they are.
- **The archive holds every file under `.shipfr/`, the mounts' documents and their images,** and leaves out runtime state and the images an issue body names outside every mount. ShipFR has a zip writer and no zip reader.
- **Runtime state per project** is in `runtime.sqlite`: `claims`, `claim_holders`, `claim_epochs` (its `reason` is `CHECK (reason IN ('recovery', 'reset'))`, and an unknown reason reads as damaged), `executions` (with the machine paths `worktree_path` and `common_dir`), `runner_checkins`, `receipts` and the journal's `writes`. Holder tokens are files in `holders/`.
- **An execution without its runtime row reads `orphaned`** ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md#states-and-liveness)), and ShipFR never writes it again. With its row and a rotated epoch it reads `reset`, and the next write on the issue closes the file.
- **The review key is per data folder:** 32 bytes in `review.key`. A review's seal covers its `schema_version` among its keys, so a sealed file can't change and still verify.
- **Machine-local facts:** a registry entry's `path`, `git` and `bindings`; `archived_at` is a fact about the project. Agent profiles are per user. Slice 2 (SHIP-346, ADR 0033) adds `browser.key`, a per-user key sealing two web preference cookies.

The backup's layout, its manifests, the restore's steps, the trusted keys and the upgrade's rules are lasting: backups made now must restore later. So the plan stopped for the coordinator's go, and this record fixes them before code.

## Decision

### Words

- **Backup:** a zip of one project and its runtime state. **Content part:** the ADR 0025 archive inside it, unchanged. **Runtime part:** the `shipfr-backup/` folder beside it.
- **Source** is the machine that made the backup; **target** the machine that restores it. They may be the same machine.
- **Trusted key:** a review key from another data folder, kept read-only in `review-keys/`, used only to check the reviews a person trusted it for (by project, path and SHA-256) and never to make a seal.

### The backup file (calls 1, 2, 10)

One zip, written by ADR 0025's writer with its rules (the zip subset, no ZIP64, deflate or store, UTF-8 names, Unix modes, times to the second):

```text
atlas/                        the project, exactly as `export archive` writes it
atlas/shipfr-export.json      ADR 0025's manifest, unchanged (`format: "archive"`)
atlas/.shipfr/...
atlas/docs/...
atlas/assets/sketch.png       an image an issue body names (call 10)
shipfr-backup/backup.json     the backup's manifest
shipfr-backup/runtime.json    this project's runtime rows
shipfr-backup/review.key      the 32-byte review key, unless --no-review-key
```

- **Two top folders, in this order:** the project's (its root folder's name, as ADR 0025) and `shipfr-backup/`. Unpacked by hand, the project folder is a project that `project add` registers, and the runtime part lands beside it, never inside it, so the key can't be committed with the project.
- **The content part** is the archive ADR 0025 describes, with this record's [amendment](#amendment-to-adr-0025-images-issue-bodies-name-call-10): every file under `.shipfr/`, the mounts' documents and images, and the images issue bodies name. `atlas/shipfr-export.json` lists and checks all of it.
- **The file is created at mode 0600.** A backup holding the key is a secret: the command's answer carries the note `backup.holds_review_key`, "This backup holds the key that seals approvals: keep it like a password".
- **The key's bytes go only into `shipfr-backup/review.key`** in a backup, and into `review-keys/` on a terminal restore. They are never printed, logged, returned in an answer, put in an error or its `details`, or sent in an event, in any encoding. The tests of SHIP-345.3 and SHIP-345.4 grep every output, `--json` envelope, service log line, event and error of backup, list, restore and trust for the key's bytes in hexadecimal, base64 and base64url, and fail on a match. Only `key_id`, a fingerprint, is ever shown.
- **Case and normalisation collisions** (`Doc.md` and `doc.md`, or one name in NFC and NFD) are valid on Linux and can't both exist on a case-insensitive or normalising volume. A backup keeps both and warns `backup.name_collision`, naming each pair, so a Linux project round-trips to Linux. A restore refuses only on a target that can't tell them apart ([step 1](#restoring-calls-3-4-6-7)). Refusing at backup time would stop a valid Linux backup from ever being made; checking only at restore would surprise the person later, so both happen.

#### `backup.json`

UTF-8 JSON indented by two spaces, ending in a line feed, keys in this order:

| Key | Holds |
| --- | --- |
| `shipfr_backup` | The format's version, `1` |
| `shipfr_version` | The ShipFR that wrote it |
| `created_at` | When the runtime rows were read: an RFC 3339 UTC timestamp to the second. Unlike the archive's manifest, a backup has a time, because its runtime rows do |
| `project` | `uid`, `key` and `name`, from the descriptor, as in `shipfr-export.json` |
| `root` | The project's top folder's name |
| `content_revision` | The content manifest's `revision`, tying the two manifests together |
| `runtime` | `sha256` (hexadecimal, of `runtime.json`'s bytes), `schema` (the source store's `user_version`, 7 today) and `counts` (`claims`, `claim_epochs`, `executions`, `agents`) |
| `review_key` | `included` (`true` or `false`) and `key_id`: the first 16 hexadecimal digits of the key's SHA-256, a fingerprint, or null when not included. Never the key |
| `registry` | `archived_at`: the entry's timestamp, or null |
| `bindings` | The descriptor's repository keys, sorted, without paths (the target binds them again) |
| `links` | Every link of the project, each `kind`, `from`, `to` and `at_source` ([the link audit](#the-link-audit)), sorted by `from`, `kind`, then `to` |
| `seals` | Each review and request resolution, sorted by path: `path`, `id` and `seal` as checked on the source: `verified`, `no_seal`, `bad_seal`, `no_key` or `invalid` |
| `left_out` | Each kind of state never in a backup, in a fixed order: `what` and `why` ([kept and left out](#kept-and-left-out)) |

**Versions:** `shipfr_backup` stays `1` while keys are only added; renaming or removing a key, or changing what one means, makes it `2` (ADR 0025's rule). A restore refuses a newer one.

#### `runtime.json`

UTF-8 JSON indented by two spaces, ending in a line feed, keys in this order. Each row has its table's columns, by the same names and values as in `runtime.sqlite`, so a restore inserts them as read:

| Key | Holds |
| --- | --- |
| `runtime_schema` | The source store's `user_version` (7 today) |
| `claim_epochs` | Always a list of zero or one rows: the project's row (`project_uid`, `epoch`, `rotated_at`, `reason`, `rotated_by`), or none for a project at epoch 1 |
| `claims` | Every claim row of the project, ended ones included: `project_uid`, `issue_uid`, `generation`, `state`, `actor`, `via`, `holder` (the SHA-256 of the holder's token, never a token), `lease_ms`, `claimed_at`, `renewed_at`, `expires_at`, `ended_at`, `ended_by`, `epoch`, `agent` and `session` |
| `executions` | Every execution row of the project: `uid`, `project_uid`, `issue_uid`, `id`, `file`, `generation`, `agent`, `session`, `started_at`, `last_seen_at`, `ended_at`, `outcome`, and `worktree_path` and `common_dir` always null (machine paths) |
| `agents` | The profiles of `agents.json` a claim's or execution's `agent` names, as stored there (`name`, `added_at`, and `client` and `notes` when present), sorted by name |

Rows are sorted by their primary keys. A row whose execution file isn't in the content part is dropped on restore and named in the report (call 11).

### Making a backup (calls 6, 11)

| Surface | Call | Writes to |
| --- | --- | --- |
| CLI | `shipfr backup create [--project <ref>] [--output <file>] [--no-review-key] [--dry-run] [--json]` | `<data folder>/backups/` by default; `--output` anywhere new, written by the CLI's own process |
| HTTP | `createBackup` (`scope`, `review_key` default `true`, `dry_run`) | `<data folder>/backups/` only |
| MCP | `backup_create` (`project?`, `review_key?`, `dry_run?`) | `<data folder>/backups/` only |

- **`backups/`** is a folder of the data folder, mode 0700, made by the first backup. A backup is named `<KEY>-<YYYYMMDDTHHMMSSZ>.zip` from `created_at`, and `-2`, `-3` and so on when the name is taken: it is created exclusively and never replaces a file. ShipFR never prunes the folder.
- **`--output`** is ADR 0025's target: checked before any file is read, never replacing a file (`export.exists`), never inside the project's `.shipfr/` (`invalid_input`), written to a hidden temporary file and hard-linked into place. Only the CLI's process takes it, so no route or tool writes a path its caller names ([ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md#who-writes-it)).
- **Consistency (call 11):** ADR 0025's two passes and re-list for the files, and the project's runtime rows read in one read transaction after pass 1 and before pass 2. A file changed meanwhile fails with `export.changed` (retryable), and no backup is left. No project lock is taken, so writers aren't held up for the backup's length. A runtime read never creates or migrates `runtime.sqlite`; without one, the runtime part has no rows.
- **Open journal entries** are not carried: each is listed in `left_out` by issue, and its file goes in as read.
- **`--dry-run`** (`dry_run`), the source half of the transfer audit: the counts by role, what the backup would leave out, the key's fingerprint, and every link that leaves the backup ([the link audit](#the-link-audit)). Nothing is written.
- **The answer** (`BackupCreated`): the project, the file's path and size, `created_at`, `content_revision`, counts by role and by runtime table, `review_key`, `skipped`, `left_out`, and the links leaving the backup.
- **`shipfr backup list`, HTTP `listBackups` and MCP `backup_list`** list `backups/`, newest first: each file's name, size, project, `created_at` and `review_key.included`, read from its `backup.json` without unpacking the rest. A file that isn't a readable backup is listed with why. Reads only, and a missing folder lists as empty.

### Restoring (calls 3, 4, 6, 7)

| Surface | Call |
| --- | --- |
| CLI | `shipfr backup restore <file> [--into <folder>] [--dry-run \| --verify] [--json]` |
| HTTP | `restoreBackup` (`scope` for its `cwd`, `backup` relative to it, `folder` a name in the home, `mode` `dry_run`, `apply` or `verify`) |
| MCP | `backup_restore` (`backup`, `folder?`, `mode`) |

Without `--dry-run` or `--verify` the CLI applies. The steps, in order:

1. **Read and check the backup.** Nothing is written. The zip reader (SHIP-345.2) refuses, before any byte is written:
   - an entry outside the two top folders, an absolute name, a `..`, a backslash or an empty segment;
   - a symbolic link or special file entry, or a duplicate name;
   - an unsupported method, encryption or a data descriptor, or more entries than the format holds;
   - **an entry larger than its cap:** the size the content manifest gives it (or `backup.json`'s, for `runtime.json`), and never more than `EXPORT_FILE_MAX_BYTES` (64 MiB) for any file, `MAX_IMAGE_BYTES` (10 MiB) for an image, 32 bytes for `review.key` and `EXPORT_FILE_MAX_BYTES` for each manifest. The reader stops inflating an entry at its cap, so a small archive can't expand into the format's 4 GiB;
   - then any manifest file missing, of another size or SHA-256, an entry no manifest lists, a `shipfr_backup` or `shipfr_export` newer than this ShipFR, a `runtime_schema` newer than its store, or a `runtime.json` whose SHA-256 isn't `backup.json`'s.
   - Each is `restore.invalid_backup` with `details.reason` and the entry's path. Names that are equal after case folding or NFC normalisation are listed here and judged in step 4.
2. **Choose the target.** The CLI: `--into <path>`, else `<home>/<root>`. HTTP and MCP: `<home>/<folder>`, `folder` a name directly in the home (default `root`), as `createProject` makes one. An existing folder is `conflict.folder_exists`, **unless** it holds exactly the content part's files (the same paths and SHA-256s, nothing else): that is an earlier run of this restore, and the steps go on from there.
3. **Check the UID (call 7).** Registered here with its folder present: refused with `conflict.project_moved` and its hint (unregister it, or restore elsewhere and relocate), **unless** it is registered at this same target, an earlier run of this restore. Registered here with its folder gone: the restore moves that entry to the new folder in step 6, as `project relocate` does, keeping its other keys, and the report says so (`restore.relocated`). A file whose `project_uid` differs from the descriptor's is restored as read, and reported as ShipFR reports it anywhere (`validation.project_mismatch`).
4. **Write the files.** Into a hidden temporary folder beside the target, `.<root>.restore-<8 hex>`. When step 1 listed colliding names, two probe files made there first tell whether the volume folds case or normalises names; if it does, the restore stops with `restore.invalid_backup` (`details.reason: name_collision`, each pair named), the temporary folder removed and nothing else written. Then each file is created exclusively, written, fsynced, hashed again against the manifest, and given its modification time; folders are made as the zip lists them. The temporary folder is renamed to the target, the commit point, which never replaces a folder holding files (`ENOTEMPTY`). Any failure removes the temporary folder. `shipfr-backup/` is never written to the target. A target that already holds exactly the files (step 2) skips this step.
5. **Import the runtime rows (call 3), before registering,** in one `BEGIN IMMEDIATE` transaction under the project's lock (the lock is named by the UID, so it needs no registration):
   - **Only while the project isn't registered at the target.** Once it is (a rerun after step 6), this step is skipped, so a claim granted after the restore is never ended.
   - **A skipped import is flagged.** Registered at the target with the project's epoch row not `rotated_by: restore` means step 5 never ran: the restore was killed between steps 4 and 6 and someone registered the folder by hand (`project add`). The backup's rows were not imported and the epoch didn't move on, so a claim this machine held on the project may still be live. The report's `runtime.import` is then `skipped`, with the warning `restore.import_skipped` and what to run: `shipfr project reset-claims` to end every old claim now, or `shipfr project unregister` and the same `backup restore` again to import the rows too (the target still holds exactly the backup's files, or the restore says which differ). A `project reset-claims` run after a finished restore also rewrites the epoch row, and a later `--verify` then reads the import as `skipped`: the row keeps no history. The warning says so.
   - When this machine's store has no claim, execution or epoch row for the project, the backup's claims, epoch row and executions are inserted as read, a row whose execution file isn't in the content part dropped. When it has rows (this machine's own history of the project, or an earlier run that stopped before step 6), they are kept and the backup's are not inserted.
   - In the same transaction the project's claim epoch moves on by one, with `reason: reset` and `rotated_by: restore`. A new reason would break the CHECK and make older builds read the store as damaged, so the existing one is used.
   - So every carried claim and every claim this machine held on the project is ended, and every execution without an end reads `reset` and is closed in its file by the next write that touches its issue ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md#states-and-liveness)).
   - Moving the epoch on again in a run that stopped between steps 5 and 6 ends nothing new: no one can claim an issue of a project that isn't registered at a readable folder (step 3 refuses a registered UID whose folder is present).
   - Holder tokens and `claim_holders` never travel, so nothing here can act as an old holder.
6. **Register** the folder as `project add` does: its `git` read from this machine, and `archived_at` from `backup.json`. Bindings are not made: the report gives one `shipfr project bind` command per repository key.
7. **The review key (call 4).** When `backup.json` says `included`, the key is trusted only by a person, at a terminal:
   - **Only the CLI's `backup restore`** with standard input and standard output terminals and no `--json`, as `issue approve` is ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)), after it shows the key's `key_id`, the project and how many of its reviews the key verifies, and the person types `yes`. The CLI writes the trust in its own process, never through the service, so no HTTP route or MCP tool can trust a key.
   - **What it writes:** the key, read-only (0400), as `review-keys/<key_id>.key` in a 0700 folder, created exclusively when missing; and, in `review-keys/<key_id>.json` ([the trust record](#amendment-to-adr-0026-trusted-review-keys)), the UID of the project registered at the target with the list of reviews the key may verify there. That list holds each review and request resolution that `backup.json`'s `seals` gives as `verified`, whose seal the key verifies now, and whose path and SHA-256 are the same in the content manifest and in the restored folder. A review not on the list, a new one, or a listed one whose bytes changed never verifies with the key. The key is never installed as `review.key`, so it never seals, and never verifies another project's reviews.
   - **A key with this machine's own `review.key` fingerprint** (a restore on the machine that made the backup) is not written: the reviews already verify.
   - **Every other restore** (MCP `backup_restore`, HTTP `restoreBackup`, the CLI without a terminal or with `--json`, or a person who doesn't confirm) trusts nothing and writes nothing for the key. The report lists each review verified on the source as unverified here, with the warning `restore.seal_unverified` and the command a person runs at a terminal to trust it: `shipfr backup trust <file>`.
8. **Agent profiles:** each one missing from `agents.json` is added under its lock. One with the same name and other fields keeps this machine's, with the warning `restore.profile_kept`.
9. **Rebuild the project's index** (`rebuildIndex` for its scope).
10. **Record `project.restored`** in activity ([amendment](#amendment-to-adr-0024-a-restores-entry-call-5)), then **verify** and answer the report ([the restore report](#the-restore-report)).

- **Restartable.** Each step finds its own work done and goes on:
  - the target holds exactly the content part's files: steps 2 to 4 go on without writing (step 2's and step 3's exceptions); other bytes there: `conflict.folder_exists`, naming them;
  - not yet registered at the target: step 5 runs (rows kept if present, the epoch moved on); registered there: steps 5 and 6 are skipped, and a step 5 that never ran is flagged (`restore.import_skipped`);
  - the key already trusted for the project: skip; profiles present: skip.
  - A restore killed at any step is finished by running the same command again, and a leftover `.<root>.restore-*` folder is removed by it.
- **`shipfr backup trust <file>`** (CLI only, at a terminal, as step 7): trusts a backup's key for its project later, after a restore through MCP, HTTP or a script. It checks the backup as step 1 does and needs its project's UID registered here. It lists the reviews the key may verify by step 7's rule, read in the registered project's folder: a review is listed only when its path and SHA-256 there are the backup's and the key verifies its seal. It shows them in the confirmation and writes the same files. So a crafted backup naming an existing project's UID trusts its key for no review that wasn't already in the project with those exact bytes, and the person sees which ones before confirming. Without a terminal or with `--json` it is `review.person_required`, and nothing is written. It writes only in the data folder, never in the project.
- **`--dry-run`** (`dry_run`) runs steps 1 to 3 and reports what steps 4 to 9 would do (the target folder, a relocation, the runtime rows, the key, the profiles), with the transfer audit. It writes nothing, not even the data folder.
- **`--verify`** (`verify`) reads a restored project against the backup at any later time ([below](#the-restore-report)). It writes nothing.
- **Who runs it.** With `--into`, the CLI runs the restore in its own process; otherwise through the service, as any write. The service reads the backup the caller names, as `importBundle` reads its bundle, and writes only a new folder in the home. Step 7 always runs in the CLI's own process, after the service has answered steps 1 to 6.

### The link audit

One core module lists a project's links from its files:

| `kind` | From | To |
| --- | --- | --- |
| `blocked_by`, `related`, `duplicate_of` | An issue | An issue UID, or ADR 0013's `project_uid` and `issue_uid` mapping |
| `parent_uid`, `milestone_uid`, `epic_uid`, `cycle_uid`, `release_uid` | An issue | A record UID |
| `shipped` | A release | An issue UID |
| `issue_uid` | A comment, review, evidence record, Git link, request or execution | Its issue |
| `execution` | A control | Its execution |
| `document` | An issue's `documents` | A document path |
| `body_link`, `wiki_link` | An issue body or a document | A document |
| `image` | An issue body or a document | An image path |
| `repository` | The descriptor | A repository key |

`at_source` is `resolved`, `unresolved`, or ADR 0013's disclosure for another project (`archived`, `unavailable`, `not_registered`). `from` is the file's path relative to the project root; `to` is the UID, the mapping as an object, or the path.

- **On the source** (`backup create --dry-run`): each link that leaves the backup: another project's issue, a document of a bound repository, an image too large, outside the project root or reached through a link, and a skipped file.
- **On the target** (`backup restore --dry-run`): each link resolved again against this machine (its registered projects, its bindings, the files to be written), and each one that was `resolved` on the source and won't be here listed as missing with why: `not_registered`, `unavailable`, `archived`, `not_bound` or `not_in_backup`. This is the dry-run transfer that "lists every missing link against the source" (SHIP-203).
- Links already unresolved on the source are listed apart (`already_unresolved`), never as losses.

### The restore report

`RestoreReport`, answered by `apply` and `verify`, and by `dry_run` without the parts that need the files written:

| Part | Shows |
| --- | --- |
| `identity` | The project's UID and key, and every record's UID and readable ID read through core, compared with the backup's: `checked` and `differ[]` |
| `files` | Every manifest file present with the same SHA-256: `checked`, `missing[]`, `changed[]` |
| `links` | Counts by kind; `missing[]` (`kind`, `from`, `to`, `why`); `already_unresolved[]` |
| `attachments` | Images and documents in the backup present here with the same hash, and images named but never carried, with why |
| `seals` | Counts verified on the source and here; `lost[]`, each review verified on the source and not here, with why (`not_trusted` when the key came in the backup and no person trusted it, with the `shipfr backup trust <file>` command) |
| `runtime` | `import`: `imported` (the backup's rows), `kept` (this machine's rows were there, the epoch moved on) or `skipped` (below); claims (all ended), the epoch before and after, executions by state; dropped rows; and `left_out`, as `backup.json` lists it |
| `handoffs` | Each execution without an end in its file: its state here (`reset`), whether its last handoff reads, whether its issue can be claimed now, and the commands to go on (`shipfr issue claim ATL-42 --start`, then `shipfr execution show ATL-42`) |
| `index` | Rebuilt, with its entry count |
| `relocated` | The registry entry moved, or null |
| `bindings` | One `shipfr project bind` command per repository key |
| `ok` | True when no identity differs, no file is missing or changed, no link that resolved on the source is missing, every review verified on the source is verified here or waits only for a person's trust (`not_trusted`, counted apart), the import isn't `skipped`, and no claim of the project is live |

- **`apply`** answers the report as data, with a warning for each problem (`restore.link_missing`, `restore.seal_unverified`). The files and the registration stand whatever the report says.
- **`verify`** with `ok: false` is the error `restore.differences` (`validation_failed`, exit 5) with the whole report in `details.report`, as `import bundle --verify` answers `import.differences`.

### Format upgrades (calls 8, 9)

| Surface | Call |
| --- | --- |
| CLI | `shipfr project upgrade [--project <ref>] --dry-run`, or `--apply --plan-revision <revision>` |
| HTTP | `upgradeProject` (`scope`, `mode` `dry_run` or `apply`, `plan_revision` with `apply`) |
| MCP | `project_upgrade` (`project?`, `mode`, `plan_revision?`) |

Exactly one of `--dry-run` and `--apply` is given, as for `import bundle`.

- **Steps are core's,** a fixed list in order. Each has an ID, a `from` and a `to` version, the files it applies to, and a function from a file's bytes to edits in a closed vocabulary that `@shipfr/markdown` already splices: set a value, insert a key before the closing `---`, set a key to `null`, and set `schema_version`. So unknown keys, `extensions`, comments, quoting, line endings, a byte order mark and the body are kept byte for byte ([editing profile](../../packages/markdown/docs/editing-profile.md)). A step never re-serialises YAML or touches a body, and never writes a file that fails validation afterwards.
- **Which files:** the descriptor and the Markdown files of the record folders ShipFR reads (`issues/`, `milestones/`, `epics/`, `cycles/`, `releases/`, `views/`, `comments/`, `evidence/`, `git-links/`, `requests/` but their resolutions, `controls/`, `executions/`, `imports/`, `workflows/`). Documents in mounts are not ShipFR's format and are never upgraded.
- **Sealed files are never upgraded:** a review's or a request resolution's seal covers its `schema_version` ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#the-seal)). They stay at their version, and ShipFR keeps reading every version it has a step from. A later change to them is a new seal version, decided with that step.
- **No production step today (call 8).** The engine takes its step list as a parameter. Production passes an empty list, so `project upgrade` answers "Atlas is at format 1, the newest this ShipFR knows". Tests pass a test-only step (`test.1-to-2`) over fixture files. The first real format change adds one step and changes nothing else.
- **Detect:** each file's `schema_version`, counted by folder; files at a newer version (`schema.unsupported`, never written); invalid files (left as they are and listed, `upgrade.file_invalid`); and the steps that apply.
- **Dry run:** for each step, the files it changes and a line diff of each; and `plan_revision`, `sha256:` over each planned file's path and revision and the step IDs, one per line, sorted. Nothing is written.
- **Apply:**
  1. Under the project lock, the plan is computed again; one that differs from `plan_revision` is `upgrade.stale_plan` (`conflict`, exit 4), and nothing is written.
  2. A snapshot (call 9): a backup without the review key in `backups/`, named `<KEY>-<stamp>-pre-upgrade.zip`. If it can't be written, nothing else is.
  3. Each planned file is replaced atomically by a journaled write, operation `project.upgrade`, its journal entry naming the file relative to `.shipfr/` (as review temporaries are, `reviews/<temp>`), with the dry run's revision as its expected revision. Record files first, the descriptor last.
  4. A file changed meanwhile stops the run with `conflict.stale_revision`, naming it; files already done stay done.
- **Restartable (call 9).** Each file's own `schema_version` is the progress, and nothing else is kept. After an interruption, the journal settles a half-written file (rolled forward or back), a new `--dry-run` lists only the files still at the old version, and `--apply` finishes them, with a new snapshot. The descriptor moves last, so a project whose descriptor is at the new version has every unsealed, valid file there.
- **Never from a read.** Reads note `schema.upgrade_available` with the command when a step applies, and change nothing. Only `--apply` writes. An older ShipFR keeps refusing to write a file of a newer version (`schema.unsupported`, ADR 0001), so it can't normalise one into loss.
- **One version per data folder** while upgrading: as [ADR 0024](0024-activity-is-a-machine-local-log.md) says of activity, upgrade every copy of ShipFR that shares the data folder first.
- **The answer** (`UpgradePlan`, `UpgradeApplied`): the versions found by folder, the steps, the files each changes with their diffs (dry run) or their new revisions (apply), the files left and why, the snapshot's path, and `plan_revision`.

### Commands, tools and routes

| Operation | CLI | MCP | HTTP | Browser |
| --- | --- | --- | --- | --- |
| Back up | `backup create` | `backup_create` | `createBackup` | No |
| List backups | `backup list` | `backup_list` | `listBackups` | No |
| Restore, dry-run, verify | `backup restore` | `backup_restore` | `restoreBackup` | No |
| Trust a backup's review key | `backup trust`, and `backup restore` at a terminal | No | No | No |
| Upgrade | `project upgrade` | `project_upgrade` | `upgradeProject` | No |

- One CLI group, `backup`, for the brief's `backup` and `restore` families (16.4), and `upgrade` under `project`.
- MCP grows from 71 tools (`TOOLS` in `packages/mcp/src/tools.ts` on main) to 75. The HTTP methods need the token and are not browser routes ([ADR 0020](0020-browser-writes.md) is unchanged). The web app gets nothing new (call 12): a restored project appears in its project list as any registered project does.

### Codes

| Code | Category (exit) | When |
| --- | --- | --- |
| `restore.invalid_backup` | `validation_failed` (5) | The file isn't a backup ShipFR can restore; `details.reason`: `not_zip`, `unsafe_entry`, `no_manifest`, `newer_format`, `missing_file`, `extra_file`, `bad_checksum`, `too_large` (an entry over its cap), `name_collision` (names the target's volume can't tell apart) or `name_not_held` (names Windows can't hold), and `details.path` |
| `restore.runtime_conflict` | `conflict` (4) | The backup's executions name UIDs this machine holds for another project; refused before anything is written (SHIP-345.4, review r1) |
| `restore.differences` | `validation_failed` (5) | `--verify` found a loss; `details.report` is the report |
| `upgrade.stale_plan` | `conflict` (4) | The project changed since the dry run's `plan_revision` |
| `export.exists`, `export.changed`, `export.too_large` | As in ADR 0025 | A backup's target exists, a file changed while backing up, or the zip would be too large |
| `conflict.folder_exists` | `conflict` (4) | A restore's target exists, or holds other bytes than the backup's |
| `conflict.project_moved` | `recovery_required` (4) | The backup's UID is registered here and its folder is present |
| `conflict.stale_revision` | `conflict` (4) | An upgraded file changed since the dry run |
| `review.person_required` | `validation_failed` (5) | `backup trust` without a terminal or with `--json`, as for an approval (ADR 0026) |
| `schema.unsupported`, `io.failure`, `invalid_input` | As today | A newer file; a disk error (`details.errno`); a bad argument |

| Warning or note | When |
| --- | --- |
| `backup.holds_review_key` (note) | A backup made with the key |
| `backup.name_collision` (warning) | Two files whose names are equal after case folding or NFC normalisation, which a case-insensitive or normalising volume can't restore |
| `restore.link_missing` (warning) | A link resolved on the source and not here |
| `restore.seal_unverified` (warning) | A review verified on the source and not here, with why and, for a key no person trusted, the `shipfr backup trust <file>` command |
| `restore.profile_kept` (warning) | A carried profile differs from this machine's of the same name |
| `restore.relocated` (note) | The UID's registry entry, whose folder was gone, moved to the restored folder |
| `restore.row_dropped` (warning) | A carried execution whose file isn't in the content part, left out of the import (SHIP-345.4) |
| `restore.import_skipped` (warning) | The project was already registered at the target and its epoch row isn't `rotated_by: restore`: step 5 never ran (below) |
| `schema.upgrade_available` (note) | On reads, when a step applies |
| `upgrade.file_invalid` (warning) | A file an upgrade leaves because it is invalid |

### Kept and left out

| State | In a backup | On restore |
| --- | --- | --- |
| Files under `.shipfr/`, mount documents and images | Kept, byte for byte | Written, the same bytes and times to the second |
| Images issue bodies name | Kept (call 10) | Written |
| `review.key` | Kept unless `--no-review-key` | Trusted for this project only, and only by a person at a terminal (`backup restore` or `backup trust`); otherwise not used |
| Claims, the claim epoch, executions | Kept, machine paths nulled | Imported, then the epoch moves on: no claim live, executions `reset` |
| Agent profiles they name | Kept | Added when missing |
| `archived_at` | Kept | Set |
| `claim_holders`, holder tokens, receipts, the journal, runner check-ins, the decisions given on this machine ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#2026-12-28-a-decision-given-here-outlives-its-file-ship-710)) and the controls ([ADR 0030](0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-control-given-here-outlives-its-file-ship-749)) and what attempts were started with ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-started-here-outlives-its-file-ship-751)) | Left out | Start empty |
| Activity | Left out (call 5) | One `project.restored` entry |
| The search index | Left out | Rebuilt |
| Paths, `git`, bindings | Left out; repository keys listed | `git` read here; a `project bind` command per key |
| `browser.key` (ADR 0033) | Left out | Made again by the web app; two preferences reset |
| The service's files, the compile cache, Git history | Left out | |

`left_out` names, in this order: `claim_holders`, `holder_tokens`, `receipts`, `journal`, `runner_checkins`, `decisions` (since 2026-12-28, the controls given and the attempts started here too), `activity`, `search_index`, `machine_paths`, `browser_key`, `service`, `git`, `other_mount_files`, `bound_repository_documents`, each with why. An open journal entry adds one item per issue, `journal` with the issue's ID.

### Versioning: project files stay at `schema_version: 1`

No project file gains a key or a folder. `shipfr-backup/` is outside the project, `backups/` and `review-keys/` are in the data folder, and the archive's new images are files the project already holds. The backup and its manifests have their own versions above. `runtime.sqlite` keeps schema 7: the import inserts rows of existing tables, and the rotation uses an existing reason.

### What the current release does with a backup

v0.12.0-pre.1, installed (`shipfr --version`), was run on 2026-12-08 in a new folder under `/var/tmp` with its own `HOME`, `SHIPFR_HOME`, `SHIPFR_PROJECTS_HOME` and `TMPDIR` for each of two machines, A and B. No service was started.

- **On A:** `project create ATL`, a document with an image in `docs/`, an image in `assets/` that ATL-1's body names, ATL-1 with a plan, ATL-1.1 its child, ATL-2 waiting on ATL-1, a comment, `issue approve ATL-1` in a terminal (verified), and `issue claim ATL-1 --start` with a handoff. `export archive` wrote 9 files.
- **The backup by hand:** the archive's entries, then `shipfr-backup/` with a `backup.json` and a `runtime.json` laid out as above (from A's `runtime.sqlite`: one claim, one execution, no epoch row) and A's `review.key`, written with Python's `zipfile`. `unzip -t` found no errors; `bsdtar` listed its 21 entries.
- **On B,** the backup unpacked into the empty home:

| What | What v0.12.0-pre.1 did |
| --- | --- |
| `shipfr home` | Listed `atlas` (`not registered`, with its `project add` command) and nothing for `shipfr-backup/`, which has no descriptor |
| `project add` in the home, the folder holding both | `project.not_initialized`: "No .shipfr/project.md at or above" the home |
| `project add` in `atlas/` | Registered ATL with A's UID; `project show`: state ok, 3 issues, both mounts |
| `issue list`, `issue show ATL-1`, `doc list`, `search rate` | The three issues, the dependency, the child, the comment, the guide; the search found ATL-2 (the index was built). ATL-1's body still names `assets/sketch.png`, which the archive didn't carry |
| The approval | `ATL-1-r1 approved unverified (no key here to check it)`; Review: Unreviewed |
| `execution list`, `execution show ATL-1` | `ATL-1-e1 orphaned`, its handoff in full |
| The files after these reads | The SHA-256 over every file in the home the same as before |
| A's key copied by hand to `review.key` | `ATL-1-r1 approved verified`; Review: Approved |
| `issue claim ATL-1 --start` | Claimed by lee, generation 1, a new execution ATL-1-e2 `running`; ATL-1-e1 still `orphaned`, its handoff readable |
| The key moved to `review-keys/<key_id>.key` | `ATL-1-r1 approved unverified (no key here to check it)`: the folder is ignored |
| `shipfr-backup/` after all of it | The same three files and bytes |

So the current release restores a backup's content by hand, as ADR 0025 promised, and never touches the runtime part beside it. What it can't do is what this record adds: approvals stay unverified until the key is copied by hand, the old execution stays `orphaned` forever (it is never closed, and the new claim starts again at generation 1), the image the body names is missing, and it ignores trusted keys, so on an older build a restored approval checked by a trusted key shows unverified, the safe side.

## Amendment to ADR 0001: upgrading a project's format

[Versioning and safety](0001-file-format-v1.md#versioning-and-safety) said a later version raises `schema_version` when a change could be misread. How a project moves to it is [format upgrades](#format-upgrades-calls-8-9) above: only `shipfr project upgrade --apply`, after a dry run, with a snapshot, per-file journaled writes kept within the editing profile, unknown keys and extensions kept, sealed files never upgraded, restartable by each file's own `schema_version`, and never from a read. ADR 0001 links here.

## Amendment to ADR 0009: a restore imports claims and moves the epoch on

A restore inserts the backup's claim, epoch and execution rows of the project only when the store has none, and in the same transaction moves the project's claim epoch on by one with `reason: reset` and `rotated_by: restore`, as `project reset-claims` does. Every carried claim is then ended (`conflict.claim_lost` with `reset` for any holder, though none can exist here: tokens and `claim_holders` are never carried), and generations go on from the source's. No schema change. ADR 0009 links here.

## Amendment to ADR 0024: a restore's entry (call 5)

Activity is not carried in a backup: it stays each machine's log, and old rows inserted after newer ones would sort as new, since pages go by `seq`. A restore records one entry of the new kind `project.restored`, with the project, the actor and `via`, and in its fields the backup's `created_at` and `shipfr_version`, in place of `project.added`. No schema change: `kind` is free text, and a build that doesn't know the kind skips the row. ADR 0024 links here.

## Amendment to ADR 0025: images issue bodies name (call 10)

`export archive` and backups also carry each local image an issue body names, found as `images.ts` resolves a body's images: relative to the project root, inside it, an allowed image type, at most `MAX_IMAGE_BYTES`, never through a symbolic link, and not already in the archive through a mount. Each has the role `image`. One too large, outside the root or through a link is skipped with its reason (`too_large`, `symlink`) or, outside the root, named by the link audit. The `other_mount_files` item of `left_out` no longer names images bodies name. The manifest's version stays 1: only files and content are added. ADR 0025 links here.

## Amendment to ADR 0026: trusted review keys

A seal is checked with `review.key`, and then with each trusted key whose trust record lists both the project and the review. The project is the UID of the registered project the review file is read in, never the file's own `project_uid`: a review whose `project_uid` differs is never verified by a trusted key. The review is listed by its path in the project and its SHA-256, so only a review the backup carried as verified, with the same bytes, verifies with a trusted key. The answer is `verified` if a key verifies it, `bad_seal` if a key could check it and none does, and `no_key` if none could. Only `review.key` ever seals.

- **`review-keys/`** is a folder of the data folder, mode 0700. For each trusted key it holds `<key_id>.key`, the 32 bytes at 0400, and `<key_id>.json`, its trust record. A `.key` file that isn't a regular file of 32 bytes, one without a readable record, and a record that doesn't parse are never used.
- **The trust record** (`<key_id>.json`), UTF-8 JSON indented by two spaces, keys in this order: `schema_version` (`1`), `key_id`, and `projects`, a list sorted by `uid` of `uid` (the registered project's UID), `trusted_at` (a UTC timestamp), `trusted_by` (the actor), `backup_created_at` (the backup's `created_at`) and `reviews`, a list sorted by `path` of `path` (relative to the project root) and `sha256` (hexadecimal): the reviews and request resolutions this key may verify in that project. It is written under its own lock (`review-keys.lock`, the rules of `config.lock`) to a temporary file, fsynced and renamed, keeping the entries and keys it doesn't know. A key verifies a review only while the record lists the project's UID and that review's path and SHA-256.
- **Who writes it:** only the CLI's `backup restore` and `backup trust`, with standard input and standard output terminals and no `--json`, after the person confirms, in the CLI's own process. MCP, HTTP and every other call never write `review-keys/`, so an agent can't make its own sealed reviews verify by restoring a key it knows ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews): ShipFR never records an approval through an agent's interface and never trusts one written into a file).
- **What it trusts:** only the listed reviews, with their bytes. Whoever holds the key (in the backup, or read from `review-keys/`) can't make a new review verify here: a new or changed file isn't on the list. A backup is still kept like a password, because on the source the key seals. `--no-review-key` leaves the key out: restored approvals then show unverified and stop satisfying `plan_approval` until a person approves again.
- **A limit, beside [ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md#reviews)'s:** a process of the same user can write `review-keys/` itself, a key and a record listing a review it wrote, and that review then verifies. That is the same power as reading `review.key`, which such a process already has. ShipFR's own surfaces never do it except at a person's terminal, and it says so where it shows approvals.
- **Older builds** read only `review.key`, so on them a review checked by a trusted key shows unverified ([measured](#what-the-current-release-does-with-a-backup)).

ADR 0026 links here.

## Calls

All accepted as recommended (A), for the reasons below.

| Call | Chosen (A) | Why | Not chosen |
| --- | --- | --- | --- |
| 1. What a backup covers | One project, with only its runtime rows | Matches `export archive` and the restore unit; a person moves projects one at a time | B: the whole data folder and every project in one file |
| 2. The backup file | An ADR 0025 archive plus `shipfr-backup/` beside the project folder | One writer, one reader, one manifest rule; unpacked by hand it is still a project, and the key never lands inside the project folder | B: a new container (a tar, an SQLite file) |
| 3. Runtime state | Claims, the epoch, executions (paths nulled) and their profiles, then the epoch moved on with `reason: reset`, `rotated_by: restore` | Executions read `reset` and are closed in their files; old leases visibly ended; no store schema change, and a new reason would make older builds read the store as damaged | B: nothing carried; unended executions `orphaned` forever |
| 4. The review key (narrowed in review) | Carried unless `--no-review-key`; trusted read-only under `review-keys/`, only for the reviews the backup carried as verified (by the registered project's UID, path and SHA-256), and only by the CLI at a terminal after the person confirms | Restored approvals stay verified when a person says so; an agent can't restore a zip carrying a key it knows and make its own reviews verify (ADR 0026: never an approval through an agent's interface, never one trusted from a file); a machine with its own reviews loses nothing; older builds show them unverified, the safe side | B: installed only when none, else unverified; C: never carried; the plan's A: trusted by any restore, and installed as `review.key` when none |
| 5. Activity | Left out, one `project.restored` entry | ADR 0024's machine log; old rows would sort as new by `seq` | B: carried and inserted |
| 6. Where writes go | MCP and HTTP: `backups/` and a new folder in the home; the CLI also `--output` and `--into` from its own process | AC-4's three surfaces without a route that writes a caller's path (ADR 0025); `createProject`'s rule | B: backup and restore from the CLI only |
| 7. A registered UID | Refused while its folder exists; relocated when gone | Never two copies of one UID on a machine; a lost disk restores in one step | B: always refused |
| 8. Upgrades without a format change | Engine, command, snapshot, restart and read note now, proven by a test-only step | M5's done-when asks for it; the risky part is tested now; the first change is one step | B: wait for the first change; C: define a v2 now |
| 9. Snapshot and restart | A keyless backup in `backups/`; each file's `schema_version` is the progress, descriptor last | No extra state to disagree with the files; nothing in the project or `git status`; one restore path | B: `.shipfr.pre-upgrade/` in the project with an upgrade record |
| 10. Attachments | Backups and `export archive` carry images bodies name | SHIP-203's attachment links; ADR 0025's listed gap | B: backups only; C: reported only |
| 11. Consistency | Two passes for files, runtime rows between them, no lock | Writers aren't held up for a backup's length | B: the project lock for the whole backup |
| 12. The web | Nothing new | AC-4 names the CLI, MCP and HTTP; a restored project already shows in the web | B: a Backups panel in project settings |

## Consequences

- **One file moves a project with its working state,** and the restore says what came through and what didn't. Approvals keep counting on the new machine once a person trusts the backup's key at a terminal (the restore asks), and no agent appears to still hold work.
- **A restore by an agent or a script** leaves approvals unverified until a person runs `shipfr backup trust <file>`, and the report says so.
- **A backup with its key is a secret.** It lives at 0600 in a 0700 folder by default; the guide and the answer say so.
- **Backups accumulate** in `backups/`, one per run and per upgrade, with no pruning. `backup list` shows their sizes; a retention rule can come later.
- **Unfinished work is continued, not resumed:** an execution that was running reads `reset`, and the next agent claims the issue, which opens a new execution, and reads the old handoff with `execution show`, as after a reset today.
- **Undoing an upgrade on the same machine:** `project unregister`, then either move the upgraded folder aside and `backup restore` the pre-upgrade snapshot, or restore it with `--into` a new folder (HTTP and MCP name a new `folder` in the home). After unregistering, the old folder is still there, and a restore never writes over a folder that holds files (step 2) or a registered one whose folder is present (call 7).
- **Links to other projects stay as written.** On a machine without those projects they are listed as missing, never rewritten.
- **MCP grows from 71 to 75 tools.**
- **Windows is untested,** as for the rest of ShipFR. Names use `/`, and the reader refuses names that collide under case folding. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) claims Windows from 0.13.0-beta.2.
- **Performance:** backup and restore of the bench fixture are measured by SHIP-345.7 and recorded here. No budget is set.

## Alternatives considered

- **The whole data folder in one backup** (call 1 B): many projects' content in one file, and no way to restore one.
- **A new container** (call 2 B): a tar or an SQLite file can't be opened with the tools every system has, and wouldn't share the archive's checks.
- **The runtime part inside the project folder** (call 2's layout): `.shipfr-backup/` in `atlas/` would put the key where `git add .` commits it.
- **Carrying no runtime state** (call 3 B): unfinished executions stay `orphaned` and are never closed, and generations start again at 1.
- **A `restore` epoch reason** (call 3): clearer, but `claim_epochs`' CHECK refuses it, and older builds would read the whole store as damaged.
- **Replacing the target's review key** (call 4): every review the target sealed would show unverified.
- **Installing the key as `review.key`, or trusting it for the whole data folder** (the plan's call 4): it would seal new reviews and verify every project's, so whoever holds the backup could make reviews that verify for projects the backup never held.
- **Trusting a key from any restore** (the plan's call 4): an agent could restore a zip carrying a key it knows, and its own sealed reviews would then verify and satisfy `plan_approval`.
- **Re-sealing restored reviews with the target's key** (call 4): reviews are never edited, and a seal made by the target would vouch for what it never saw.
- **Carrying activity** (call 5 B): full history, but a new ordering rule for the log.
- **Backup and restore from the CLI only** (call 6 B): narrows AC-4.
- **Always refusing a registered UID** (call 7 B): a lost disk takes two commands.
- **Waiting for the first format change** (call 8 B), or **a v2 now** (call 8 C): M5's "upgrade a project format without loss" couldn't be shown, or every pilot's files would churn for nothing.
- **A copy of `.shipfr/` in the project as the snapshot** (call 9 B): visible in the project and in Git, with a record that can disagree with the files.
- **Holding the project lock for a backup** (call 11 B): an exact moment, but writes wait, and fail with `store.locked` after 2 s on a large project.
- **A Backups panel in the web** (call 12 B): a new screen in this slice.

## 2026-12-08: The zip reader, as built (SHIP-345.2)

- **`openZipFile(path, options)` in `packages/store`** opens a zip read-only, checks the end record, the central directory and every local header and name, and holds no entry's data. `read(entry, limit)` reads one entry's range and inflates it with `inflateRawSync`, `maxOutputLength` set to the entry's declared size, then checks the length and CRC-32 (`crc32`). Nothing is written.
- **Caps:** a declared size over `EXPORT_FILE_MAX_BYTES` is refused on opening, and one over the caller's `limit` (the manifest's size, `MAX_IMAGE_BYTES`, 32 for `review.key`) on `read`, before its data is read. The central directory is read whole, so it is capped at `EXPORT_FILE_MAX_BYTES` too, and deflate data larger than its size can need is refused.
- **Each refusal** is `restore.invalid_backup` with `details.reason` from the codes above, `details.path` and `details.problem`, the exact case (`dot_segment`, `symlink`, `inflates_past_size` and the rest, listed in [the data folder doc](../../packages/store/docs/data-folder.md#the-zip-reader)).
- **Beyond step 1's list,** it also refuses control characters in names, names that aren't UTF-8, a file used as a folder, a folder with data, a local header that differs from its central record, and overlapping entries, each a way two unzip tools could read one archive differently.
- **Names are capped** at 1,024 bytes (macOS's `PATH_MAX`, so a restored path fits each system ShipFR runs on, with room for the target folder; Linux allows 4,096), 64 levels and 255 bytes a level (`NAME_MAX` on ext4, APFS and NTFS), refused as `unsafe_entry` with problem `name_too_long` before any work on a name's folders. No project file ShipFR writes comes near them. Duplicates, an entry inside a file and collisions are found by sorting the names, never by building each folder's path, so opening is linear in the directory's size (review r1: 8,000 names 64 levels deep would otherwise build about 475 MB of strings).
- **Messages** quote a name in JSON quotes, cut at 200 characters, and escape C0 and C1 controls, DEL, bidi and invisible marks in it and in the archive's path, so neither can act on a terminal; `details.path` keeps it as stored. A U+FEFF in a name is refused (`byte_order_mark`), never dropped.
- **Colliding names** (folded by NFC, then upper and lower case, which catches final sigma) are refused by default; a restore passes `collisions: "list"` to get them and judge them against its volume (step 4).
- **Times** come from the extended timestamp field when there is one, else the DOS time read as UTC, as ShipFR's writer writes it.
- **Measured:** it reads back the writer's archives and Python's `zipfile`'s with the same names, bytes and times; `bsdtar`'s zips are refused (`data_descriptor`), as step 1 says. Info-ZIP `zip`'s are read in CI.

## 2026-12-08: Restore and trusted keys, as built (SHIP-345.4)

- **Surfaces:** `backup restore <file> [--into <folder>] [--dry-run] [--json]` and `backup trust <file>` in the CLI, `restoreBackup` over HTTP (token only, not a browser route) and MCP's `backup_restore` (74 tools). `mode` is `dry_run` or `apply`; `verify` and the restore report come with SHIP-345.5.
- **Who runs it:** without `--into` the CLI calls the service, as the table says; with `--into` it runs steps 1 to 10 in its own process. Either way it asks about the key after the restore has answered, so step 7 runs last, after steps 8 to 10. A person who says no, or a failed trust, leaves the restore standing with its approvals unverified.
- **Step 1** is `checkBackup` in core over `openZipFile(path, { maxTopFolders: 2, collisions: "list" })`. Beyond the list above it ties `shipfr-export.json` to `backup.json` by recomputing the content revision, and refuses a `runtime.json` whose rows aren't the backup's project's as `no_manifest` with problem `runtime_invalid`. After review r1 (a crafted backup), it also refuses, before anything is written:
  - **a file `backup create` never writes** (`unsafe_entry`): any name with a `.git` segment, in any case, with Windows' trailing dots or spaces, an NTFS stream suffix (`.git::$INDEX_ALLOCATION`) or as a short name (`GIT~1`) (`git_folder`), file or folder; and a file whose path doesn't fit its role (`not_backup_file`): the descriptor only as `.shipfr/project.md`, records only in their `.shipfr/` folder, other `.shipfr` files only inside `.shipfr/`, documents only as Markdown outside it, images only by their type. A restored `.git/config` could otherwise run a command at the next `git status`;
  - **a descriptor that isn't the backup's project** (`no_manifest`, problem `descriptor_uid` or `descriptor_key`), or none (`missing_file`): its UID and key must be `backup.json`'s, so a backup can't restore a second copy of a registered project under another UID, nor move a lost project's entry onto other files;
  - **a claim granted past the backup's epoch row** (`no_manifest`, problem `claim_epoch`), which moving the epoch on by one would leave live.
  - **an execution row ShipFR doesn't write** (`no_manifest`, problem `runtime_invalid`): its UID must be a lowercase UUID and its file `.shipfr/executions/<name>.md` of letters, digits, `.`, `_` and `-`, so a row's text that reaches a message (`restore.row_dropped`) is plain. Messages escape control characters as well.
- **What is shown** comes from the project's files, never from `backup.json`'s text: the answer's and the prompt's key and name are the descriptor's, a review's ID is its file's (shown only when it is an ID ShipFR writes), and the CLI prints every control, bidi and invisible character of a backup's text as `\uXXXX`.
- **Step 4** writes only the content part's files and folders: neither `shipfr-backup/` nor the content manifest `shipfr-export.json` reaches the target, so the restored folder holds what the project held. An apply holds the target's restore lock (`locks/restore-<16 hex>.lock`, by the SHA-256 of its path) from step 2 to step 10, after a dry run's checks without it (so a refusal still writes nothing), and the rename is refused when anything, even an empty folder, is at the target just before it. So two restores of one target never interleave, and one never clears another's temporary folder.
- **Step 5** keeps its rule in core (registered at the target: no import) and its transaction in the store (`importBackupRows`): rows go in only when the store has no claim, execution or epoch row of the project, by the columns this store has, so a newer source's extra columns are dropped. A row that can't be inserted rolls the whole transaction back as `restore.invalid_backup` (problem `runtime_rows`). An execution whose file isn't in the content part is left out with the warning `restore.row_dropped`. The answer's `runtime.import` is `imported`, `kept` (this machine's rows stood), `done` (a rerun: the epoch row is `rotated_by: restore`) or `skipped` (with `restore.import_skipped`).
  - **Holder data never travels** (step 5's last point), so the table above is amended: `backup create` leaves each claim's `holder` digest out of `runtime.json`, and the import writes an empty one, which no token matches. An execution's `worktree_path` and `common_dir` are always this machine's (none), whatever the backup holds.
  - **The epoch moves past every imported claim's**, not only the epoch row's, so no claim is live after the import whatever the rows say.
  - **An execution UID this machine holds for another project** would fail the import and every rerun, so steps 3 and 5 refuse it first, before anything is written (dry run too): `restore.runtime_conflict` (`conflict`, exit 4) with `details.executions`, and what to do.
- **Step 6** registers with the `project add` rules, or moves a lost folder's entry (`restore.relocated`). Another project registered at the target's path is refused as `conflict.path_registered`, as `project add` refuses it.
- **Step 7:** `TrustedKeys` in `packages/store` (`review-keys/`, as the amendment says) is wired only into the CLI's own process. The seal check (`ReviewSeals.check`) now takes the review's subject (project UID, path, SHA-256) and tries the trusted keys whose record lists it. It parses the records again only when `review-keys/` changed (its modification and change times), since every write there creates or renames a file in it. The apply is given the key ID and the reviews (paths and SHA-256s) the person was shown, reads the backup again and is refused (`conflict.stale_revision`, nothing written) when they differ, so a backup swapped while the prompt waits trusts nothing.
- **Step 10** publishes `project.restored` whenever the run registered or relocated the project. A rerun that finds the import done (killed between steps 6 and 10) publishes it only when the log holds no such entry of the project as new as the epoch row that import wrote (`rotated_by: restore`, to the second), so an earlier restore's entry never counts and the rerun never records a second one. A log that can't be read gets the entry only from the run that registers. Its fields are the backup's `created_at` and `shipfr_version`.
- **Restartable, measured:** a test kills the CLI after each of `files`, `rename`, `runtime`, `registry` and `key` (`SHIPFR_TEST_RESTORE` in `test/crash-entry.ts`), and the same command finishes the restore each time.

## 2026-12-08: The link audit, the restore report and verify, as built (SHIP-345.5)

- **Surfaces:** `backup restore <file> --verify` (one of `--dry-run` and `--verify` at a time), MCP's `backup_restore` and HTTP `restoreBackup` with `mode: "verify"`. MCP stays at 74 tools. `BackupRestored` is the report: the parts above are added to SHIP-345.4's answer, whose `files` gains `missing` and `changed`.
- **The target's audit resolves what `backup.json` lists, without auditing the project again.** `backup create`'s audit (the document walk and the link catalog, about 20 s on 400 large documents) never runs on the target. Step 1 already reads and hashes every file, so `checkBackup` keeps each Markdown file's UID and ID (and an execution's issue and whether its file ended it), parsed from the frontmatter only. Each link is then a set lookup: records by folder for UID links, paths for documents, body links and images, `resolveWikiTarget` over the documents and their record IDs for wiki links, `loadNamed` on this machine's registry for other projects, the registered project's bindings for repositories. Apply's dry-run pre-check skips the report, so a restore pays for it once.
- **`why`** is ADR's five plus `missing`: in the backup and gone from the restored folder (`verify`), or another project registered here without that issue.
- **Step 1 checks `backup.json`'s links** (a known `kind` and `at_source`, a `from`, a `to` that is text or the mapping), since their text reaches the report: a malformed one is `restore.invalid_backup` (`no_manifest`). A `to` may be empty: `backup create` records `![shot]()` as an image to `""`, unresolved. Each of `bindings` must be a repository key (as `project bind` makes one), since it reaches a printed `project bind` command: any other is refused the same way.
- **`identity`:** an apply compares the project's UID and key as core reads the registered project, and every record from the bytes it wrote and hashed again. `verify` reads every content file once through `RestoreFolders.read` (no link followed in any segment of the path, capped at `EXPORT_FILE_MAX_BYTES`): a Markdown file for its SHA-256 and its identity, any other only hashed. A file grown past the cap is listed as changed and left unread: its identity isn't compared, and links and handoffs resolve against the backup's record of it.
- **`attachments.not_carried`:** each image a body names that the backup doesn't hold, with why: the content manifest's skip reason, `outside_root`, `too_large` (the one reason a backup leaves out an image that resolved on the source) or `missing` (not on the source either).
- **`ok` checks the backup's claims, not every claim:** `runtime.carried_live` counts the live claims with a backup row's issue, generation and grant time, so a claim made after the restore never fails a later `verify`. `live_claims` still counts every live claim.
- **`handoffs`:** each execution whose file has neither `ended_at` nor `outcome`, with its state from the execution list, whether `execution show` finds its last handoff, and `claimable` when its issue is in the project and no claim on it is live. `commands` are written only from an issue ID that passes the readable-ID check, since a crafted backup's ID would otherwise reach a command line; any other gives `[]`.
- **`verify`** finds the project registered under the backup's UID (none: `project.not_registered`); `--into` or `folder`, when given, must be where it is registered (`invalid_input`). It answers `runtime.import` as a rerun reads it (`done` or `skipped`) and `index: null`, since it rebuilds nothing.
- **Warnings and lists:** an apply warns `restore.link_missing` for the first 20 losses, then one with the count. The human report shows each list's first 20 items, then the count left; `--json` lists every one. Every text from a backup reaches a message or the terminal with its control, bidi and invisible characters as `\uXXXX`.

## 2026-12-08: Format upgrades, as built (SHIP-345.6)

- **Surfaces:** `shipfr project upgrade --dry-run` and `--apply --plan-revision <revision>` in the CLI (service or in-process, as any write), `upgradeProject` over HTTP (token only, not a browser route) and MCP's `project_upgrade` (75 tools). The answer is one type, `ProjectUpgrade`, for both modes: a dry run's files carry their `diff`, an apply's its `snapshot`.
- **Steps are a port,** `Ports.upgrade` (`UpgradePorts`: `steps`, and a test-only `afterFile` hook), not a constant in core. Production wires none, so `upgrade` and its note are absent and every project is `up_to_date`. A step's `to` must be its `from` plus one and its ID unique; a step that sets `schema_version` itself is refused, since the engine sets it.
- **Edits** go through `editSource`, so each step's result is the editing profile's: a file it can't edit within the profile, or that doesn't parse back at the new version, is left (`refused`); a version with no step from it is left (`no_step`). Invalid files (no frontmatter, a missing or non-integer `schema_version`) and newer ones are left and listed, and a newer descriptor refuses the apply (`schema.unsupported`).
- **Validation, before and after (review r1):** a file a step applies to that already breaks one of this ShipFR's rules for its kind (the descriptor's, an issue's form, each record's key rules, a workflow's, an import config's by the reader its own `source` names: bundle, CSV or JSON) is left as `invalid`, and a step whose result would break one is left as `refused`; `schema_version` is judged by the engine. Rules that compare files, and an issue's status against the workflow, are not judged here.
- **Files the write would refuse are left in the plan (review r1):** one the store's `shipfrFileRefusal` names (read-only for this user, more than one hard link, a symbolic link, a folder on the way that is a link) and one another write left `blocked` in the journal are `refused`, with why. While any valid file a step applies to is left (`refused` or `no_step`), the descriptor waits too (`refused`, "moves last"), so a descriptor at the new version still means every unsealed, valid file is there.
- **The plan revision** is `revisionOf` over the sorted lines `file <path> <revision>` and `step <path> <step ID>`. The dry run's diff is per line with one line of context and line numbers.
- **The apply** runs under the project lock and the paused-project gate, re-reads the descriptor, plans again (`upgrade.stale_plan`), then takes the snapshot through `createBackup` (no review key, `<KEY>-<stamp>-pre-upgrade.zip`). A plan with nothing to change takes no snapshot. Each file is one `journaledWrite` step, so the secret check sees its new bytes, and the store's `replaceShipfrFile` replaces it by one rename only at the dry run's revision, keeping its mode. It accepts only `project.md` or `<record folder>/<name>.md`, never a hidden name, a subfolder, a symbolic link, a folder on the way that is a link, or a sealed file (a review or a request's resolution). A refusal raised before the file's journal entry begins (a file made read-only since the plan, a secret) stops the run as a changed file does: the files done stay done, the answer names them and the snapshot, and one `project.edited` is published. A blocked upgrade entry on a planned file is dropped only once the snapshot stands.
- **After a stop,** the journal settles an upgrade entry by the file's revision: forward when it holds the new bytes, back when it holds the old, and blocked otherwise (with the hint to run the dry run again). An apply drops a blocked entry for a file it plans again. Measured: a test kills the CLI after 3 files (`SHIPFR_TEST_UPGRADE_KILL`) and mid-write (`SHIPFR_TEST_CRASH` `temp` and `renamed`), and a new dry run and apply finish the rest.
- **Reads** add `schema.upgrade_available` only when a step applies to the descriptor's version; a read-command sweep (CLI, service and MCP) leaves every byte and modification time as it was.

## 2026-12-09: Call 7 holds through attach and fork (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#a-copied-project-attach-or-fork-ship-73-calls-6-7-8) lets a copy be attached or forked. Attach adds no registry entry, and a fork has a new UID, so a machine still never holds two copies of one UID. A fork's carried records keep their `project_uid`, which its descriptor's `forked_from` names; this record's identity check compares each record's UID and readable ID, so a fork backs up and restores as any project does.

## 2026-12-09: Windows' names are refused when a file is made (ADR 0036)

A backup refuses a `.git` segment in any form a volume may read (Windows' trailing dots or spaces, a short name such as `GIT~1`), control characters, names that collide under case folding and over-long names, but not Windows' device names. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#names-windows-refuses-ship-197) adds the full Windows set (reserved device names, trailing dots and spaces, `<>:"|?*`): ShipFR refuses them when it makes a file or folder, on every system, so a project restores on Windows. "Windows is untested" holds until [ADR 0036](0036-windows-support-release-channels-and-publishing.md#names-windows-refuses-ship-197)'s support claim is made, which it was for 0.13.0-beta.2 ([the support claim](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197)).

## 2026-12-26: One rule for names (SHIP-493)

- **A backup holds no name its own restore refuses.** `backup create` asked only the caps, so one file with a backslash, a control character, a byte order mark or a folder such as `git~1` made a backup that reported success and that no restore read. The rule is now one function in core (`backup-names.ts`), asked by the zip reader, the backup's check and `backup create`.
- **Such a file is skipped** as `name_not_restorable`, with `problem`, and the rest backs up. A restore doesn't read the reasons, so a ShipFR before this one restores the backup too.
- **A project folder named like a drive** (`p:atlas`) is refused before anything is written. Putting another name in the zip was the alternative: the project would come back under a name nobody gave it.
- **The reader stays as strict.** An earlier backup with such a name is still refused, and the hint says how to get the project out of it. Reading it anyway would loosen the checks that keep a hostile zip out.

## 2026-12-26: Names the target's system can't hold (SHIP-498)

- **A restore refuses every name its system can't hold, before anything is written,** and the dry run refuses the same way. Step 4 wrote each file under the backup's name, and Windows reads `Plan 1:2.md` as a stream of `Plan 1`: the document was lost and the restore reported success, since its check read the same stream back.
- **Refused, never renamed.** Links to the file, a rerun that finishes a killed restore, and `--verify` all go by the backup's names, so a new name would break each of them quietly.
- **Case and normalisation are asked before the temporary folder is made** too, by reading only, so a dry run says it. The probe files in the temporary folder stay as the last word, since only they ask the disk itself.
- **The rules for Windows are `windowsNameProblem`'s** ([ADR 0036](0036-windows-support-release-channels-and-publishing.md)), the ones ShipFR's own new names follow. Some versions of Windows hold a name such as `aux.md`; it is refused on all of them, so one backup restores alike.

## 2026-12-28: A picture a mount excludes stays out of a backup (SHIP-586)

A backup's content part is the archive's, so it follows [ADR 0025's amendment](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md#2026-12-28-a-picture-a-mount-excludes-is-skipped-ship-586): the picture is under `skipped` as `excluded`.

- **The link audit** lists each record that shows it, a comment too, as an `image` link that resolved on the source and leaves the backup (`why: skipped`), so `shipfr doctor` doesn't call it a link to nowhere.
- **A restore** names it under `not_carried` with why (`excluded`), never as a link it lost: `--verify` passes without it.

## 2026-12-29: Step 1 reads the rows as the store will (SHIP-587)

Step 1 checked the runtime rows by a list of its own, which was shorter than the store's rules. A backup changed by hand could be restored as fine and then stop every claim of its project, and hide the claims of every other.

- **The store is asked.** It puts the rows into an empty database in memory, with the code that imports them, and reads them back with the code every claim uses. Each row it refuses is named, in the dry run too. A second list in core was the alternative, and it would drift again.
- **Counters have an upper bound,** 2^52. An epoch or a generation at the end of the whole numbers reads back once and then can't move on.
- **The manifests are checked whole:** `skipped`, `left_out` and the project's UID.
- **A descriptor that `project add` refuses is a warning,** not a refusal. `backup create` backs up a project with the descriptor it has, and that backup must come back.
- **The way out** of a store that holds such a row is `project reset-claims`: it takes out what the store can't read of that project, and names it. The error's hint names the command.
