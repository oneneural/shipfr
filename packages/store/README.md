# @shipfr/store

The filesystem adapters core runs on: the user data folder, the project registry (`config.json`) and the files in each project's `.shipfr/` folder.

## Interface

- `resolveDataFolder({ env, platform, home })`: `SHIPFR_HOME`, or the platform's user data folder.
- `createFileAgents(dataFolder, { lock?, fileOps? })`: core's `AgentStore` over `agents.json`, the user's agent profiles (ADR 0014), with its own lock file and atomic writes, like the registry.
- `createFileRegistry(dataFolder, { lock?, fileOps? })`: core's `Registry` over `config.json`, with a lock file and atomic writes:
  adding an entry, moving one (`project relocate`, or recording a home branch: only its `path` and `git` change), or setting its repository `bindings` (`project bind`, ADR 0016).
- `createHomeFolders({ env, home, timeoutMs?, command? })`: core's `HomeFolders`, the ShipFR home (ADR 0016):
  `SHIPFR_PROJECTS_HOME` and `~/ShipFR` as core's inputs, listing the home's folders, its read-only `git status`, and making a project folder with its mounts' folders ([the home](docs/data-folder.md#the-shipfr-home)).
  The registry's `setHome` records `home` in `config.json`.
- `createMachinePaths(platform)`: core's `MachinePaths` (ADR 0036, call 7): resolving and comparing machine paths, on Windows in any case and with either separator, on macOS and Linux exactly.
- `createGitReader({ env, timeoutMs?, command? })`: core's `GitReader`: one read-only `git rev-parse` per folder for its repository, work tree and branch, with every `GIT_*` variable removed; `origin`, and for Git links a checkout's head, base and changed paths, a commit's subject and paths, and where commits are against a base (`places`) ([asking Git](docs/data-folder.md#asking-git)). `fileOps` is for tests that fail a step of the write.
- `createFileContentStore({ fileOps?, parseCacheBytes?, limits?, platform? })`: core's `ContentStore` over project folders, carrying `platform`'s machine path rules (`createMachinePaths`, below) for core: the descriptor, the issue files in `.shipfr/issues/`, the issue edit (`editIssueFields`: fields and the body), workflow files (`readWorkflowFile`) and the descriptor's `workflow` value (`editDescriptorFields`),
  which splices with `@shipfr/markdown` and replaces the file atomically, and a new issue file (`createIssueFile`), written with `formatNewFile`, claimed by a hard link (never over an existing file) and then replaced by an identical copy that was never linked, so macOS reports its later delete.
  Both record their plan (file, new revision, temporary file names) in the journal core passes before touching anything;
  `settleWrite` cleans up after a write that stopped mid-way, back (temporary files removed) or forward (a create's copy takes the name, then the temporary files go), touching only the writer's own temporary files.
  Each read returns the file's modification time with its bytes (`modifiedAt`, from the same `stat`), and an edit the time after its rename; core gives it as `updated_at`.
  Each read of an issue file reads its bytes, and reuses their parse only when they have the revision it was made from; `parseCacheBytes` bounds the parses kept (16 MiB of files; [data folder](docs/data-folder.md#reading-project-files)).
  `removeRecordFile` removes one evidence or execution file for `shipfr prune`, only at the digest it was listed with (moved aside, hashed, then unlinked), and `readRemoval` and `dropRemovalTemp` settle one that stopped ([data folder](docs/data-folder.md#the-write-journal)).
  `fileOps` (the open, rename, link and unlink calls a write makes) is for tests that fail a step.
  It also lists, reads, stamps and creates comment files in `.shipfr/comments/` (`listCommentFiles`, `readCommentFile`, `stampCommentFiles`, `createCommentFile`, never replacing one, and `settleCommentWrite`; ADR 0021), and Git link files in `.shipfr/git-links/` (`listGitLinkFiles`, `readGitLinkFile`, `stampGitLinkFiles`, `createGitLinkFile`, `settleGitLinkWrite`; ADR 0028).
  It also lists, reads, stamps and creates comment files in `.shipfr/comments/` (`listCommentFiles`, `readCommentFile`, `stampCommentFiles`, `createCommentFile`, never replacing one, and `settleCommentWrite`; ADR 0021), and review files in `.shipfr/reviews/` the same way (`listReviewFiles`, `readReviewFile`, `stampReviewFiles`, `createReviewFile`, `settleReviewWrite`; ADR 0026), and evidence files in `.shipfr/evidence/` likewise (`listEvidenceFiles`, `readEvidenceFile`, `stampEvidenceFiles`, `createEvidenceFile`, `settleEvidenceWrite`; ADR 0026), and request files and their resolutions in `.shipfr/requests/` likewise (`listRequestFiles`, `readRequestFile`, `stampRequestFiles`, `createRequestFile`, `settleRequestWrite`; ADR 0029), and control files and their acknowledgements in `.shipfr/controls/` likewise (`listControlFiles`, `readControlFile`, `stampControlFiles`, `createControlFile`, `settleControlWrite`; ADR 0030), and writes an override's review with its issue edit in one journaled write (`editIssueFields` with `review`, `undoReviewWrite`).
- `createReviewSeals(dataFolder)`: core's `ReviewSeals`, an HMAC-SHA256 seal with `review.key` in the data folder (`REVIEW_KEY_FILE`), made with the first seal and read on every call ([the review key](docs/data-folder.md#review-files-and-the-review-key-reviewkey)).
  It also reads a project's documents in place (`inspectMount`, `listMount`, `locateDocument`, `readDocument`; links followed only inside their mount, nothing written), creates and edits documents (`createDocument`, `editDocument`, `documentRevision`,
  `settleDocumentWrite`) and writes one item of the descriptor's `documentation` (`editDescriptorList`, journaled like an issue edit; `settleDescriptorWrite`) ([data folder](docs/data-folder.md#reading-project-files)); `openDocument` is for tests that record which files a read opens.
- `createDiagnosticsFiles(dataFolder)`: what `shipfr diagnostics` reads of the data folder (ADR 0033): each known file's kind, size, mode and owner (`DIAGNOSTICS_DATA_FILES`; a credential's mode and owner only), the SQLite files' `user_version` from their headers, `config.json`'s `service`, `limits` and `retention`, and `service.log`'s last lines; it never writes, creates or follows a link ([diagnostics](docs/data-folder.md#diagnostics)).
- `createHealthFiles(dataFolder)` and `findShipfr({ path, entry, version })`: what `shipfr doctor` reads (ADR 0034): the data folder's kind, mode and owner, the stores' known schema versions, the write journal's unsettled entries without adding a `-wal` or `-shm` file, and the first `shipfr` on PATH and whether it is this one ([doctor](docs/data-folder.md#doctor)).
- `createBrowserKey(dataFolder, { ownerUid? })`: the service's `BrowserKey`, whose `read()` answers the 32 bytes of `browser.key` in the data folder (`BROWSER_KEY_FILE`) in base64url, made with the first read; a damaged file is `store.browser_key_invalid` and is never replaced ([the browser key](docs/data-folder.md#the-browser-key-browserkey)).
- `createBacklogReader()`: core's `BacklogReader` for the Backlog.md import:
  the config (`config.yml` inside, or Backlog.md 1.57's `backlog.config.yml` beside the folder) and the `.md` files of the folders the import reads, read-only and never through a symbolic link, with the source's revision ([data folder](docs/data-folder.md#reading-a-backlogmd-folder)).
- `createBundleReader()`: core's `BundleReader` for `import check`: a bundle file, or a folder's `bundle.jsonl`, read-only and at most `limits.import_bytes` (64 MiB by default), with its revision over the bundle and `files/` beside it, never through a symbolic link ([data folder](docs/data-folder.md#reading-an-import-bundle)).
- `openZipFile(path, options?)` and `openZip(source, options?)`: the safe zip reader a restore reads a backup with (ADR 0032): every header and name checked on opening, then one entry at a time, never inflated past its declared size or the caller's cap; an unsafe archive is `restore.invalid_backup` with its reason, and nothing is written ([the zip reader](docs/data-folder.md#the-zip-reader)).
- `createSiteFolderWriter()`: core's `SiteWriter` for `shipfr export site` (ADR 0034): the folder written into a hidden one beside its target, every file given one time, and renamed into place, never over anything ([data folder](docs/data-folder.md#writing-a-static-site)).
- `createBackupArchiveReader()`, `createRestoreFolders()` and `createTrustedKeys(dataFolder)`: core's ports for `backup restore` and `backup trust` (ADR 0032): the backup opened with the zip reader, the target written through a hidden folder one rename makes it, and trusted review keys in `review-keys/` that the seal check also tries; the runtime store's `importBackupRows` imports a backup's rows and moves the epoch on in one transaction ([restoring a backup](docs/data-folder.md#the-restores-adapters)).
- `createFileProjectLocks(dataFolder)`: core's `ProjectLocks`, one lock file per project in the data folder's `locks/`.
- `createFileRuntimeStore(dataFolder, { retentionMs?, busyTimeoutMs? })`: core's `RuntimeStore` over `runtime.sqlite` (`node:sqlite`, loaded only when a write first opens it):
  the receipts of keyed writes, pruned after `RECEIPT_RETENTION_MS` (7 days), the write journal, claims, the claim epoch and earlier generations' holders (schema 4); `readFence` and `rotateEpoch` for the fence.
  `readClaim` reads a claim, and `readClaims` a project's held claims in one transaction, without creating, migrating or writing the file (read-only, one handle kept, and only when it exists).
  A file it can't use is `store.runtime_invalid` and is never recreated.
  `close()` closes the database.
- `createFileSearchIndex(dataFolder, { busyTimeoutMs? })`: core's `SearchIndex` over `index.sqlite` (`node:sqlite` with FTS5, loaded only for a search or an index command; `INDEX_FILE`, `INDEX_SCHEMA_VERSION`):
  made 0600, rebuilt when damaged or older, bypassed for an index in memory when it is newer, another program's, not a regular file, unwritable or busy, and opened again when deleted.
  Each commit applies a search's changes only where the stored stamp is the one it saw, then answers its query (exact ID, UID or path, then text matches ranked by where the words are, links and bm25, with the page's bodies marked) in the same transaction.
  It keeps each issue's links (`documents`), `blocked_by` and `parent_uid` beside its entry; `issueLinks(projectUid)` reads a project's issues with them read-only, null without a usable file (core's lookup by UID and `doc show` read it).
  `inspect()` writes nothing.
  `close()` closes it ([data folder](docs/data-folder.md#the-search-index-indexsqlite)).
  `createFileContentStore` also stamps issue files (`stampIssueFiles`: `lstat` inode, size and times, no file opened) and gives each listed document its stamp.
- `createFileActivityStore(dataFolder, { retentionMs?, maxEntries?, retention?, busyTimeoutMs? })`: core's `ActivityStore` over `activity.sqlite` (`ACTIVITY_FILE`, `ACTIVITY_SCHEMA_VERSION`, [ADR 0024](../../docs/adr/0024-activity-is-a-machine-local-log.md)): records one entry per change and prunes to 90 days and 100,000 entries, or to `config.json`'s `retention` through its `retention` option;
  a file it can't use (another program's, newer, damaged, a link, unreadable) is left byte for byte and the entry skipped, and reads open it read-only, answering `missing` or `unavailable`.
  `close()` closes it ([data folder](docs/data-folder.md#the-activity-log-activitysqlite)).
- `createServiceFiles(dataFolder, { fileOps? })`: the local service's lock, record and log in `service/`: `read` (never creates anything), `claim`, `writeRecord`, `removeRecord` and `releaseLock` (only the owner's session), `removeStale`, `openLog` and `readLogTail`.
  `staleFiles(state, { unreachable })` says which files a stopped service left, and `stoppedCleanly(state, session)` whether that run stopped cleanly or is stopping (its record gone, its lock held by a live process or released), so a client it cut off may run the call another way.
- `watchProjectFolders(root, onHint, mounts?, options?)`: `node:fs.watch` on `<root>/.shipfr/`, `<root>/.shipfr/issues/`, `<root>/.shipfr/workflows/`, `<root>/.shipfr/milestones/`, `<root>/.shipfr/epics/` `<root>/.shipfr/cycles/`, `<root>/.shipfr/releases/` and `<root>/.shipfr/views/` (each from its first file), `<root>/.shipfr/comments/`, `<root>/.shipfr/reviews/`, `<root>/.shipfr/evidence/`, `<root>/.shipfr/git-links/`, `<root>/.shipfr/requests/` and `<root>/.shipfr/controls/`, not recursively, while the service runs.
  It hints the names that may have changed (never dot-files or names not ending in `.md`; no names for `project.md`, a workflow file, a milestone file, an epic file, a cycle file, a release file or a saved view file; a comment file as `comments/<name>` and an unnamed event in `comments/` or the folder coming or going as `comments/`, core's `COMMENTS_SCOPE`, and a review file likewise as `reviews/<name>` or `reviews/`, `REVIEWS_SCOPE`, an evidence file as `evidence/<name>` or `evidence/`, `EVIDENCE_SCOPE`, a Git link file as `git-links/<name>` or `git-links/`, `GIT_LINKS_SCOPE`, and a request or resolution file as `requests/<name>` or `requests/`, `REQUESTS_SCOPE`, and a control or acknowledgement file as `controls/<name>` or `controls/`, `CONTROLS_SCOPE`),
  `all` when the system gives no name or `issues/` appears, goes or is replaced, and `failed` on a watcher error.
  `current()` says whether the folders are still the ones watched (device, inode and birth time), since a watcher can go quiet without an error after its folder moves.
  `check()` compares the stats (`lstat`: inode, size, modification and change time) of `project.md`, the workflow files, the milestone files, the epic files, the cycle files, the release files, the saved view files, each watched issue file, each comment file, each review file, each evidence file, each Git link file and each request file with its last check,
  and gives the names that differ (`comments/` when the comments folder appeared, went or was replaced), `all` when `issues/` appeared, went or was replaced, or null: it finds a change whose event a busy macOS `fseventsd` dropped.
  It reads and writes no file's content.
  With `mounts` (core's `watchMountOf`), it also watches the mounts' documents:
  on macOS (`options.recursive`) each folder mount by one recursive watcher, dropping events under an excluded path first, since closing a watcher there blocks the event loop ([ADR 0006](../../docs/adr/0006-watching-project-files.md#2026-12-03-mounted-documents-ship-1312));
  elsewhere each folder `scanMount` walks, one by one and never an excluded one, up to `MOUNT_FOLDER_CAP` (256, shallowest first; `options.mountFolderCap`).
  It hints `documents` with project-relative paths, or `all` when a folder came or went.
  `checkDocuments()` walks the mounts again and compares each document's stats and the set of folders, naming the paths in folders beyond the cap as `unwatched`; `mounts(next)` follows new mounts, opening and closing only the folders that differ; `folders()` counts them.
- `scanMount(root, mount, filter)` (in `documents.ts`): the one synchronous walk of a mount that `listMount` (doc list and search), the watcher and its check share.
- `isProcessAlive(pid)`: whether a process with that pid runs on this host, the same check the locks use for a dead holder; `shipfr service stop` uses it to answer only once the service has exited.

- `readClientConfig(path, format)`, `entryState`, `planEntry`, `writeClientEntry({ path, format, name, entry, replace })` (in `client-config.ts`):
  an MCP client's own file, Claude Code's `.mcp.json` (`json`) or Codex's `config.toml` (`toml`), for `shipfr mcp setup` and `mcp doctor` ([ADR 0015](../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#with---write-add-the-entry-and-nothing-else)).
  JSON is read by a scanner that keeps each value's place and refuses duplicate keys, TOML 1.0 by `smol-toml`; a file that doesn't parse is `setup.config_invalid` with its line, and is never written.
  The write splices one entry into the file's text (the last member of `mcpServers`, indented as its first member; a `[mcp_servers.<name>]` table after one blank line; with `replace`, only the `command` and `args` values where they stand),
  checks that the new text parses to the old value plus that entry (else `internal`), and replaces the file atomically after reading it again (`conflict.stale_revision` if it changed), keeping its mode and following a symbolic link to its target.
  A missing file is created 0600 in a 0700 folder.
  `serversAt` and `entryOf` read entries for the doctor, which never writes.
- `createHolderTokens(dataFolder)`: the CLI's claim tokens, one per actor in `holders/` (`HOLDERS_FOLDER`), 0600 files in a 0700 folder, created complete and never replaced; `tokenFor(actor)` never prints one; `existingToken(actor)` returns it only if it exists, and creates nothing.

Paths, the registry format, locking, the runtime store and the write journal, the service's files, how an issue file is replaced and how writes stay atomic are in [docs/data-folder.md](docs/data-folder.md).

## Owns, and never

- **Owns:** every read and write of a file, of `runtime.sqlite` and of `index.sqlite` (an MCP client's configuration file included), watching project folders, and making writes safe (locks, temp files, fsync, rename and link, the file's mode, a last revision check before a rename).
- **Never:** decides a rule (core does), writes during a read, creates the data folder before the first write, overwrites a registry or descriptor it can't read, or writes through a symbolic link, over a hard-linked or read-only issue file.
  (An MCP client's file is the client's: its link's target is written, as the client itself would.)

## Test

`pnpm exec vitest run --project store` from the repo root.
Tests work in new temporary folders and compare every path's bytes, mode and mtime before and after reads; the write tests fail each step of a replace or a create and check the old file, that no new file appears and that no temporary file is left.
The watch tests use real folders and `fs.watch`; they run after the rest of the suite, one file at a time, as `pnpm exec vitest run --project store-watch`.
The runtime store tests make unusable files (not a database, newer, foreign, damaged, unreadable, a link) and check they are left byte for byte, race two processes for one key, and bring a schema 1 file up to 3.
The claim tests check that only the token's hash is stored, that reading a claim never creates or migrates the file, that two processes racing for 20 issues give one owner each, and that holder token files are private and never replaced.
The journal tests check the plan is recorded before anything is written, and that settling never touches a name that isn't the writer's own temporary file.
The search index tests make each state of `index.sqlite` (missing, empty, older, newer, damaged, another program's, a link, a folder, busy, deleted while open) and check what is rebuilt and what is left byte for byte, that FTS5 is there,
that hostile query terms are plain text and that a change applies only over the stamp it expected.
The activity log tests record and read pages with each filter, prune by age and count, make unusable files (not a database, another program's, newer, a link, moved aside, emptied, an unwritable folder) and check they are left as they were, and write from two processes at once and find every entry once.
The crash tests that kill a real process are in `apps/shipfr` (`test/crash.test.ts`).
