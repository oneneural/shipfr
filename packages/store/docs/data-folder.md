# The data folder

ShipFR keeps machine-local state in one user data folder. Project files never hold machine paths (ADR 0001).

## Where it is

| Platform | Folder |
| --- | --- |
| Any, when `SHIPFR_HOME` is set and not empty | `$SHIPFR_HOME` |
| macOS | `~/Library/Application Support/shipfr` |
| Linux and other Unix | `$XDG_DATA_HOME/shipfr` when it is absolute, otherwise `~/.local/share/shipfr` |
| Windows (later target) | `%LOCALAPPDATA%\shipfr` |

`shipfr workspace` prints it. Read commands never create it; the first write (`shipfr project add`, or `issue edit` with a custom `SHIPFR_HOME`) does, with mode 0700.

## The registry, `config.json`

```json
{
  "schema_version": 1,
  "projects": [
    { "uid": "019b3fa1-2ce8-7000-8000-000000000001", "path": "/Users/dana/dev/atlas", "added_at": "2026-11-29T12:00:00Z" }
  ]
}
```

- Only machine-local facts: the project's UID, its root as a real path, and when it was added. Key and name always come from the project's descriptor.
- A missing file is an empty registry. A file that isn't valid JSON, has no valid `schema_version`, a newer one, or a malformed entry is `store.registry_invalid` and is never overwritten.
- Keys this version doesn't know, at the top level or in an entry, are kept when ShipFR writes the file, so preferences can join later.
- **Moving an entry** (`project relocate`): only that entry's `path` changes, to the project's new real path; its `uid`, `added_at`, unknown keys and position in the list stay. Core holds the project's lock (below) and then the registry lock while it decides, so a relocation waits for an edit in flight; edits never take the registry lock and `project add` never takes a project lock, so the two can't deadlock.

## Writing safely

- **The lock:** `config.lock` beside the registry, created with O_EXCL and holding the owner's pid, host, start time and a random token. A lock whose process on this host no longer runs is removed; a live one is waited for (about 2 seconds), then `store.locked`, which is retryable. Only the token's owner removes the lock. Two processes that find the same stale lock at the same moment can race; one-shot CLI runs make that rare, and the service (SHIP-10) becomes the single writer.
- **Under the lock** the registry is read again, core decides (add, move, keep or refuse), and a change is written to a temporary file beside it, fsynced, renamed over `config.json`, and the folder fsynced. A crash leaves the old file or the new one.
- **A new descriptor** (`project add --init`) is created the way an issue file is ([below](#creating-an-issue-file)): hard-linked to `project.md` from a temporary file in `.shipfr/`, then replaced by an identical copy. The link fails if a file appeared in the meantime, so an existing descriptor is never overwritten. The temporary files are always removed. `project add --init` doesn't make `.shipfr/issues/` (Git would drop the empty folder anyway); the first `issue create` does ([below](#creating-an-issue-file)).

## Project locks

- **`locks/<project-uid>.lock`** in the data folder, one per project, so nothing appears in the project or in `git status` (ADR 0001). `locks/` is created, mode 0700, by the first write; reads never create it.
- Each write to a project's files holds its lock while core reads the files, decides and the store writes. The lock file works like `config.lock`: O_EXCL, the owner's pid, host and token, a dead holder on this host broken, a live one waited for about 2 seconds, then `store.locked` (retryable, exit 6).
- The lock keeps ShipFR processes that share a data folder from interleaving. It can't stop an editor or another program; the revision checks below cover them.
- While the service runs, its reconcile of outside changes (ADR 0006) takes the same lock, only when it found a file that differs, while it reads those files again; a write waits for it. Watching itself (`watchProjectFolders`) writes nothing, in the project or the data folder.

## The runtime store, `runtime.sqlite`

ShipFR's own operational records, which are not project content (doc-3): for now the receipts of writes made with an idempotency key (SHIP-36, `--idempotency-key`, MCP's `idempotency_key`). The write journal (SHIP-12.3) and claims (SHIP-12.5) join it later. It is authoritative and never disposable: back it up with the data folder.

- **Opened only by a keyed write.** Reads, and writes without a key, never open or create it (until the write journal, every write will). The first keyed write creates the data folder (0700) and `runtime.sqlite` with mode 0600, before SQLite opens it; SQLite gives its `-wal` and `-shm` files the same mode. A looser mode on an existing file is set back to 0600 once the file is known to be ShipFR's.
- **Format:** SQLite through Node's built-in `node:sqlite`, in WAL mode with `synchronous=FULL`. `PRAGMA application_id` is `0x53485052` ("SHPR") and `PRAGMA user_version` is the schema version, 1. Each version is one migration step applied in a transaction; a step already shipped never changes.
- **Never recreated.** On first use in each process ShipFR checks that the file is a regular file (not a link), that this user can read and write it, that it is an SQLite database, ShipFR's (or empty), not newer than this ShipFR and sound (`PRAGMA quick_check`). Otherwise keyed writes stop with `store.runtime_invalid` (`details.reason`: `unreadable`, `not_a_file`, `not_a_database`, `foreign`, `newer_schema` or `damaged`), and the file is left exactly as it was: not recreated, moved, migrated or written. The next keyed write checks again, so fixing or restoring the file is enough. Moving it aside starts with no receipts.
- **Local disks only.** WAL needs every process on one host and a filesystem with working shared memory: a data folder on a network share is not supported.

### Receipts

One row per key: the key, the operation (`issue.create` or `issue.edit`), the project UID, a SHA-256 of the request (the operation, the project and every value as given, as canonical JSON), the state (`pending` or `done`), the result as JSON, and when it was taken and completed.

1. Core takes the project lock, then asks for the key in one `BEGIN IMMEDIATE` transaction, before it reads anything: expired receipts are deleted, then a new key is stored as `pending`; a `done` key with the same request returns its result (with the warning `idempotency.replayed`); one with another request is `conflict.idempotency_reused`; a `pending` one with the same request is `conflict.idempotency_pending`.
2. The write runs as usual. Once it has written the file, its result (a success, or a failure after the file was written) completes the key as `done` in a second transaction. A write that wrote nothing deletes the pending row, so the key can be used again.
3. **Lock order** is always the project lock, then the database, and a transaction is never held across file I/O or with the registry lock, so the two can't deadlock. Two keyed writes to different projects that use the same key are settled by SQLite: one takes it, the other gets `conflict.idempotency_reused`. A transaction that waits more than 5 s for another process is `store.locked` (retryable).
4. **Retention:** a receipt is kept for 7 days from when its key was taken (`RECEIPT_RETENTION_MS`), then deleted the next time any key is taken. The same key then counts as new. A receipt is a few kB, up to about 2 MB for an edit that replaces a 1 MiB body.

**A keyed write that stopped mid-way** (its process was killed after step 1) leaves its key `pending`. Whether the file was written can't be told yet, so that key answers `conflict.idempotency_pending` and never writes a second time; the person checks the issue and uses a new key. The write journal (SHIP-12.3) records each write before it touches the file and will settle such keys when ShipFR starts.

## Replacing an issue file

`editIssueFields(root, name, { fields, body?, expectedRevision })`, called by core under the project lock with the values that differ and the body, if asked (one write for everything):

1. **Check the entry** with lstat: it must be a regular file, not a symbolic link, with one hard link (a rename would split others from it), and writable by this user (a person's read-only file is respected). Otherwise `io.failure` naming why, and nothing is touched.
2. **Read** it with `O_NOFOLLOW` and `O_NONBLOCK`, at most 1 MiB, and call `@shipfr/markdown`'s `editSource` with the expected revision: a revision mismatch is `stale`, a file the splice can't edit `refused`, the same values `unchanged`. An edit that would make the file larger than 1 MiB (the most ShipFR reads) is `io.failure`. Nothing is written in those cases. `written` carries the keys whose bytes changed and the body as written.
3. **Write the new bytes** to `.<name>.<pid>.<random>.tmp` beside the file (O_EXCL, so never over anything), set the old file's mode explicitly (so the umask can't change it), fsync and close.
4. **Look once more:** read the file again; if its revision is no longer the expected one (an editor saved meanwhile), remove the temporary file and report `stale`.
5. **Rename** the temporary file over the issue file, then fsync the folder.

A failure at any step removes the temporary file and reports `io.failure` with the reason (for example `EACCES` for a read-only folder, `ENOSPC` for a full disk); the old file is complete, since it is only ever replaced by a rename. A folder fsync that the platform can't do (Windows) is ignored, as the rename has happened.

**Limits:** the rename gives the file a new inode, so its owner (when another user owns it), ACLs and extended attributes are not carried over; only the mode is. The gap between step 4 and step 5 is microseconds but not zero: an editor saving in exactly that gap loses its change. A crash between steps 3 and 5 leaves the old file complete and a `.…tmp` file, which listings skip; removing it waits for the write journal (Coordinate slice).

## Creating an issue file

`createIssueFile(root, name, { fields, body })`, called by core under the project lock with the name and keys it chose:

1. **Check the name:** a plain `*.md` name not starting with `.`; otherwise `io.failure`.
2. **Build the bytes** with `@shipfr/markdown`'s `formatNewFile` (UTF-8, no BOM, LF, the body's CRLF written as LF). A file over 1 MiB is `io.failure`.
3. **Make `.shipfr/issues/`** when it is missing (`.shipfr/` must exist: it holds the descriptor). An `issues` that is a file fails with `io.failure`.
4. **Write two temporary files** `.<name>.<pid>.<random>.tmp` in `issues/` with the same bytes, each O_EXCL, mode 0644 less the umask, fsynced and closed: the claim and the copy.
5. **Hard-link the claim to the name.** The link fails if a file has the name, so nothing is ever overwritten: the result is `exists` and core numbers again. The claim's name is then removed.
6. **Rename the copy over the name,** if the name still holds the linked file (same device, inode, size and modification time). If it doesn't (someone wrote or replaced it since the link), or the rename fails, the file in place stays and the copy is removed; the result is still `created`. Then the folder is fsynced.

A failure up to and including the link is `io.failure` with the reason; no new file and no temporary file are left, and an `issues/` folder this call made is removed again. The same create writes the descriptor (`project add --init`).

**Why the copy (SHIP-11.6).** On macOS a file that was ever hard-linked gives no `fs.watch` event when it is deleted, so with the link alone a person deleting an issue ShipFR had created was seen only at the service's 60 s sweep. Measured on macOS 27.0.1 (APFS, Node 26.13.1): deleting a linked file gave no event in 10 of 10 tries, and still none after a stat, open, `utimes`, `chmod`, a rename to itself or away and back; a never-linked file renamed over the name gave the event 10 of 10. Cloning (`copyFile` with `COPYFILE_FICLONE_FORCE`) is not available in Node on macOS (ENOSYS). Linux was never affected; the same code runs on every platform. The cost is one more small write and fsync per create: a median of about 17 ms per create against 11 ms on that Mac (five runs of 200 creates each through `createIssueFile`).

**Crashes and gaps.** At every step the name is absent, or holds the complete claim, or the complete identical copy; never a partial file. A crash can leave `.…tmp` files, which listings skip. The link and the rename are two calls, so two gaps remain, each microseconds: a write landing between the link and the check is kept (the copy is dropped), but one landing between the check and the rename is replaced by the copy, as in an edit's last gap ([above](#replacing-an-issue-file)). After the rename the file's modification time is the copy's, which is what `create` reads back and reports as `updated_at`.

**Limit:** a file created by an earlier version keeps the silent delete on macOS while the system keeps that file's inode cached (how long was not measured); the service's sweep still reports it within a minute. ShipFR doesn't rewrite such files.

## The service's files

The local service ([ADR 0003](../../../docs/adr/0003-one-local-service-per-user.md)) keeps three files in `service/` in the data folder:

| File | Holds | Written |
| --- | --- | --- |
| `service.lock` | The session, pid, host and start time | O_EXCL when the service starts, removed last when it stops |
| `service.json` | The record clients use: `schema_version` 1, the session, pid, host, `address` (`http://127.0.0.1:<port>`), `port`, the bearer `token` and the `version` | Atomically (temp, fsync, rename) once the port is bound; removed first when it stops |
| `service.log` | The start line, the stop line and errors; never a request or the token | Replaced at each start |

- **Private whatever the data folder's mode:** `service/` is created 0700, and on every start it must be a folder (not a link) owned by this user, or the start fails; a looser mode is set back to 0700. The three files are 0600. The data folder itself is still created 0700 when missing.
- **Reads never write:** every command reads `service.json` to find the service; neither it nor `service status` creates the folder or cleans anything.
- **Stale files:** a lock whose pid is dead on this host, one that can't be parsed and is over 5 s old, or a lock and record whose address nothing answers (the pid was reused) are left by a stopped service. `service start` and `service stop` remove them, only after re-reading that they are still the same session's; a record without its session's lock goes too.
- **One service per data folder:** a second start finds the lock held by a live service and reports that service.
- The service writes project files through the same project locks (above) as an in-process CLI, so the two never write at once.

## Reading project files

- The project root is the nearest folder at or above a path holding a regular file `.shipfr/project.md`. Paths are resolved to real paths, so a symlinked checkout registers once.
- A descriptor over 1 MiB, or one that is not a regular file, is reported as unreadable rather than read.
- **Issue files:** the `*.md` entries directly in `.shipfr/issues/`, sorted by name. Names starting with `.` (editor lock files), subfolders and other extensions are skipped. A listed entry is checked with lstat first: a symbolic link is not followed, and it, or anything that is not a regular file, or a file over 1 MiB, is reported as unreadable. Files are then opened with `O_NOFOLLOW` and `O_NONBLOCK` where the platform has them, so a link or a pipe swapped in after the check is not followed or waited on. A missing `issues/` folder lists as empty.
- Reading opens files read-only and never changes a byte, an mtime or a folder entry; the tests check every path before and after.
