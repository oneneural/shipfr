# @shipfr/store

The filesystem adapters core runs on: the user data folder, the project registry (`config.json`) and the files in each project's `.shipfr/` folder.

## Interface

- `resolveDataFolder({ env, platform, home })`: `SHIPFR_HOME`, or the platform's user data folder.
- `createFileRegistry(dataFolder, { lock?, fileOps? })`: core's `Registry` over `config.json`, with a lock file and atomic writes: adding an entry, or moving one (`project relocate`, or recording a home branch: only its `path` and `git` change).
- `createGitReader({ env, timeoutMs?, command? })`: core's `GitReader`: one read-only `git rev-parse` per folder for its repository, work tree and branch, with every `GIT_*` variable removed ([asking Git](docs/data-folder.md#asking-git)). `fileOps` is for tests that fail a step of the write.
- `createFileContentStore({ fileOps? })`: core's `ContentStore` over project folders: the descriptor, the issue files in `.shipfr/issues/`, the issue edit (`editIssueFields`: fields and the body), which splices with `@shipfr/markdown` and replaces the file atomically, and a new issue file (`createIssueFile`), written with `formatNewFile`, claimed by a hard link (never over an existing file) and then replaced by an identical copy that was never linked, so macOS reports its later delete. Both record their plan (file, new revision, temporary file names) in the journal core passes before touching anything; `settleWrite` cleans up after a write that stopped mid-way, back (temporary files removed) or forward (a create's copy takes the name, then the temporary files go), touching only the writer's own temporary files. Each read returns the file's modification time with its bytes (`modifiedAt`, from the same `stat`), and an edit the time after its rename; core gives it as `updated_at`. `fileOps` (the open, rename, link and unlink calls a write makes) is for tests that fail a step.
- `createFileProjectLocks(dataFolder)`: core's `ProjectLocks`, one lock file per project in the data folder's `locks/`.
- `createFileRuntimeStore(dataFolder, { retentionMs?, busyTimeoutMs? })`: core's `RuntimeStore` over `runtime.sqlite` (`node:sqlite`, loaded only when a write first opens it): the receipts of keyed writes, pruned after `RECEIPT_RETENTION_MS` (7 days), the write journal and claims (schema 3). `readClaim` reads a claim without creating, migrating or writing the file (read-only, and only when it exists). A file it can't use is `store.runtime_invalid` and is never recreated. `close()` closes the database.
- `createServiceFiles(dataFolder, { fileOps? })`: the local service's lock, record and log in `service/`: `read` (never creates anything), `claim`, `writeRecord`, `removeRecord` and `releaseLock` (only the owner's session), `removeStale`, `openLog` and `readLogTail`. `staleFiles(state, { unreachable })` says which files a stopped service left.
- `watchProjectFolders(root, onHint)`: `node:fs.watch` on `<root>/.shipfr/` and `<root>/.shipfr/issues/`, not recursively, while the service runs. It hints the names that may have changed (never dot-files or names not ending in `.md`), `all` when the system gives no name or `issues/` appears, goes or is replaced, and `failed` on a watcher error. `current()` says whether the folders are still the ones watched (device, inode and birth time), since a watcher can go quiet without an error after its folder moves. It reads and writes no file.
- `isProcessAlive(pid)`: whether a process with that pid runs on this host, the same check the locks use for a dead holder; `shipfr service stop` uses it to answer only once the service has exited.

- `createHolderTokens(dataFolder)`: the CLI's claim tokens, one per actor in `holders/` (`HOLDERS_FOLDER`), 0600 files in a 0700 folder, created complete and never replaced; `tokenFor(actor)` never prints one.

Paths, the registry format, locking, the runtime store and the write journal, the service's files, how an issue file is replaced and how writes stay atomic are in [docs/data-folder.md](docs/data-folder.md).

## Owns, and never

- **Owns:** every read and write of a file and of `runtime.sqlite`, watching project folders, and making writes safe (locks, temp files, fsync, rename and link, the file's mode, a last revision check before a rename).
- **Never:** decides a rule (core does), writes during a read, creates the data folder before the first write, overwrites a registry or descriptor it can't read, or writes through a symbolic link, over a hard-linked or read-only issue file.

## Test

`pnpm exec vitest run --project store` from the repo root. Tests work in new temporary folders and compare every path's bytes, mode and mtime before and after reads; the write tests fail each step of a replace or a create and check the old file, that no new file appears and that no temporary file is left. The watch tests use real folders and `fs.watch`. The runtime store tests make unusable files (not a database, newer, foreign, damaged, unreadable, a link) and check they are left byte for byte, race two processes for one key, and bring a schema 1 file up to 3. The claim tests check that only the token's hash is stored, that reading a claim never creates or migrates the file, that two processes racing for 20 issues give one owner each, and that holder token files are private and never replaced. The journal tests check the plan is recorded before anything is written, and that settling never touches a name that isn't the writer's own temporary file. The crash tests that kill a real process are in `apps/shipfr` (`test/crash.test.ts`).
