# ADR 0025: A project exports as a zip of its files with a manifest

- **Status:** Accepted, 2026-12-06, with the coordinator's go on the plan's ten calls (2026-12-06). Amended 2026-12-08 by ADR 0033 ([export limits are settings](#2026-12-08-export-limits-are-settings-adr-0033)). Amended 2026-12-09 by ADR 0034 ([Static sites](#2026-12-09-static-sites-adr-0034)). Amended 2026-12-28 by SHIP-586 ([A picture a mount excludes is skipped](#2026-12-28-a-picture-a-mount-excludes-is-skipped-ship-586)).
- **Date:** 2026-12-06
- **Task:** SHIP-315.2, in M3 (the portable content export of the product brief, sections 14.10 and 21.4)
- **Deciders:** the maintainers

## Summary

`shipfr export archive` writes a project's files, exactly as they are on disk, into one zip archive under a top folder, with a manifest, `shipfr-export.json`, that names the project, lists every file with its size and SHA-256, and says what the archive leaves out. Unpacked anywhere with standard tools, the folder is a project: `shipfr project add` registers it with the same UID, issues, documents and revisions.

- **Zip, written by our own small writer** on `node:zlib`, with no new dependency: Windows Explorer, macOS Finder, `unzip`, `bsdtar` and Python open it with nothing to install.
- **Everything under `.shipfr/`, the mounts' documents and the images in folder mounts** go in byte for byte. Claims, the index, activity, machine paths and the rest of this machine's state stay out, and the manifest says so.
- **The manifest has no clock:** the same files give the same archive.
- **A file changed while exporting is caught,** and the export fails with nothing written.
- **The archive is written by the process that asked,** never the service, and never replaces a file.

## Context

The brief asks for two exports: structured records for other tools, and a portable archive of the plain files for transfer, each with "a manifest with schema versions, project/entity identity, content paths, asset references, and optional checksums" and "a clear statement of what operational data is omitted" (brief 21.4). SHIP-315.1 built the first, `shipfr export bundle` ([ADR 0019](0019-importing-from-any-source.md)'s import bundle). A bundle holds records, so it loses what its schema has no place for (the workflow file, UIDs, unknown keys), and lists that. The archive holds the files themselves, so nothing is lost and nothing needs converting.

A project is already plain files ([ADR 0001](0001-file-format-v1.md)): `.shipfr/` holds the descriptor, issues, milestones, workflows, comments, executions and import configs, all meant to be committed, and the descriptor's mounts name the documentation beside it ([ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md)), always inside the project root. Machine-local state is in the data folder: claims and leases in `runtime.sqlite` ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md)), the index ([ADR 0011](0011-search-through-a-rebuildable-index.md)), activity ([ADR 0024](0024-activity-is-a-machine-local-log.md)), the registry with every path. Copying the project folder would do, but a person wants one file to move, and a way to check it.

The archive's format and its manifest are lasting: archives made today must open, and be checked, later. So the plan stopped for the coordinator's go before building.

## Decision

### The command

`shipfr export archive [--output <file>] [--project <ref>]`, beside `export bundle` in one `export` group. Without `--output` it writes `<project folder name>.zip` in the current folder. `--json` gives the result as data (`ArchiveExport`). It reads the project and writes nothing in it.

### The archive

A zip file (PKWARE APPNOTE 6.3, the 2.0 feature set), written by ShipFR's own writer in `packages/store` (`archive.ts`) on `node:zlib`'s `deflateRawSync` and `crc32`, both in Node 24.16.

- **What it writes:** a local header and data for each entry, then the central directory and the end record. Each file is deflated, or stored when deflate doesn't make it smaller. Names are UTF-8 (general purpose flag bit 11). Each entry has its modification time twice: as DOS time in UTC, and in the extended timestamp field (0x5455) as UTC seconds, which `unzip`, `bsdtar` and Python read. Entries are made by "Unix" with mode 0644 for a file and 0755 for a folder, so unpacking makes plain readable files. Folders have their own entries, each just before what it holds.
- **What it doesn't support:** ZIP64 (so at most 65,535 entries and 4 GiB; a larger project is refused with `export.too_large` before anything is written), encryption, data descriptors, archive or entry comments, spanning, symbolic links, permissions beyond the two modes, owners, and times finer than a second.
- **Why our own:** the writer is about 200 lines, and the format is old and fixed. A library would be a new dependency in the bundle ([ADR 0002](0002-ship-shipfr-as-one-bundled-file.md)) for a fraction of what it does. The tests prove each archive with a reader of their own (every CRC, size, name, mode and time) and with `unzip -t`, `bsdtar` and Python's `zipfile`.

### The layout

One top folder, the project root folder's name (its last segment only, so no machine path), holding the project as it is on disk and the manifest:

```text
atlas/
  shipfr-export.json
  .shipfr/project.md
  .shipfr/issues/ATL-1-sign-in-with-email.md
  .shipfr/comments/ATL-1-c1.md
  decisions/decision-1-use-links.md
  docs/guide.md
  docs/flow.png
```

Unpacking it gives a project root. ShipFR doesn't read the manifest there; a person may delete it.

### What goes in

Byte for byte, valid or not (the archive holds files, not records):

- **Every regular file under `.shipfr/`,** in every folder, except names starting with `.` (editor lock files and ShipFR's own temporary files) and what is under such a name.
- **Every document the mounts list,** found as `doc list` finds them: the same exclusions, and a symbolic link followed only while it stays in its mount, the file archived at the link's path.
- **Images in folder mounts:** files named `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`, the names ADR 0010 shows, at most `MAX_IMAGE_BYTES` (10 MiB), with the mount's exclusions. A file mount holds no image.
- **A folder entry for each folder mount,** so an empty `docs/` or `decisions/` is there once unpacked and the mount isn't reported missing.

A file over `EXPORT_FILE_MAX_BYTES` (64 MiB) is skipped (`too_large`). A symbolic link under `.shipfr/` is never followed or entered (`symlink`), nor is one out of a mount; a pipe or another special file is never opened (`not_regular`); a file that can't be opened is `unreadable`. Each skipped file is listed in the manifest and the output, by path.

### What is left out

Always, and listed in the manifest's `left_out` with why: claims, executions' leases and holder tokens (`runtime.sqlite`); the search index; activity; machine paths (the project's and its bound repositories' locations, in the registry); locks and the write journal; the local service's files; Git history and metadata; files in mounts that are neither documents nor images, and images an issue body names outside every mount; documents of bound repositories, which are referenced, not mounted ([ADR 0016](0016-the-shipfr-home-and-repository-bindings.md)).

An unpacked project so starts with no claims and no history of activity, as the brief asks of a restore (14.10: "invalidate old active claims/sessions").

### The manifest

`shipfr-export.json`, UTF-8 JSON indented by two spaces, ending in a line feed, its keys in this order:

| Key | Holds |
| --- | --- |
| `shipfr_export` | The format's version, `1` |
| `format` | `"archive"` |
| `shipfr_version` | The ShipFR that wrote it |
| `project` | `uid`, `key` and `name`, from the descriptor (`key` and `name` null when it has none) |
| `root` | The top folder's name |
| `revision` | `sha256:` and the SHA-256 over, for each file sorted by path, its path, a line feed, its hexadecimal SHA-256 and a line feed: the form of the Backlog.md and bundle readers' revisions |
| `files` | Every file but the manifest, sorted by path: `path` (relative to the top folder, `/`-separated), `role`, `size` in bytes and `sha256`, the hexadecimal digest, so ShipFR's revision of the file is `sha256:` and it |
| `skipped` | Each file found and not archived, sorted by path: `path` and `reason` (`symlink`, `not_regular`, `too_large` or `unreadable`) |
| `left_out` | Each kind of state never archived, in a fixed order: `what` and `why` |

A file's `role` is where it is: `descriptor` (`.shipfr/project.md`), `issue`, `milestone`, `workflow`, `comment`, `execution` or `import` (a `.md` file directly in that folder of `.shipfr/`), `document`, `image`, or `other` (anything else under `.shipfr/`).

There is no time in the manifest, and the manifest's and folders' entries take the newest file's time, so the same files with the same times give the same archive bytes, and two exports can be compared.

**Versions:** `shipfr_export` stays `1` while keys are only added. Renaming or removing a key, or changing what one means, makes it `2`. This is the bundle's rule (ADR 0019).

### A file changed while exporting

Two passes and a re-list. Pass 1 lists every file and reads and hashes each: that is the manifest. Pass 2 reads each file again and writes it only when its digest is pass 1's. Then the files are listed again, and the set must be the same. Every pass-1 read ends before any pass-2 read starts, so a passing export holds one moment's bytes for every file (a file changed and changed back between the passes is the one change it can't see). A difference fails with `export.changed` (a conflict, exit 4, retryable), naming the paths, and no archive is left. One file is held in memory at a time. The export takes no project lock, as no read does: the check covers ShipFR's writes and every other program's alike.

### The target

The target is checked before any file is read: a file there is `export.exists` (exit 4), and a target inside the project's `.shipfr/` (its folder's real path) is `invalid_input`. The archive is written to a hidden temporary file beside the target, flushed, and hard-linked into place, which fails if a file appeared there meanwhile, so a file is never replaced. Where the volume has no hard links (FAT, exFAT, some network shares) it is copied with `COPYFILE_EXCL`, which never replaces a file either. Any failure, a full disk included (`io.failure` with `details.errno`), removes the temporary file.

### Who writes it

The CLI's process, through `exportArchive`, a core method beside `ShipfrApi` as `readImage` is (`ArchiveExporter` in `packages/contracts`). It has no HTTP route and no MCP tool: a route that writes any path its caller names would let anyone holding the service's token, on the local network too ([ADR 0022](0022-the-service-can-listen-on-the-local-network.md)), write the user's files. The service's ShipFR has no archive writer at all.

### The round trip

Unpack the archive, then run `shipfr project add` in the folder. The files are the same bytes, so the project has the same UID, key, issues, documents, milestones, comments and revisions; the index is built from them. Modification times come back to the second, so times derived from them (an issue's `updated_at`, a document's `modified_at`) lose their fraction of a second. On a machine that still has the original registered, `project add` refuses the copy (`conflict.project_moved`), as for any copy. Repository bindings are made again with `shipfr project bind`. There is no `import archive`: unpacking is the import.

## Alternatives considered

| Question | Option | For and against | Outcome |
| --- | --- | --- | --- |
| Format | **Zip** | Opens with no install on Windows, macOS and Linux; per-entry CRCs; random access | **Chosen** |
| | tar.gz | Native on macOS and Linux; Windows Explorer opens it only on recent Windows 11, Finder unpacks it in two steps, and one damaged byte loses the rest | Rejected |
| | A plain folder copy | Nothing to unpack, but not one file to move | Rejected: `cp -R` already does it |
| Writer | **Our own on `node:zlib`** | No dependency; small and fixed; proven by three readers in the tests | **Chosen** |
| | A zip library | Handles ZIP64 and streaming; a new dependency for a fraction of it | Rejected |
| Layout | **One top folder** | Unpacks as one folder everywhere; the folder is the project | **Chosen** |
| | Files at the archive's top | Unpacking into a folder that holds other files mixes them | Rejected |
| Manifest place | **Beside `.shipfr/`** | Readable first; ShipFR ignores it | **Chosen** |
| | Inside `.shipfr/` | A name ADR 0001 reserves for ShipFR's own files | Rejected |
| Clock in the manifest | **None** | The same files give the same bytes; two exports compare | **Chosen** |
| | `exported_at` | When it was made, at the cost of every export differing | Rejected: the file's own time says it |
| Images | **Images in folder mounts** | What a document shows travels with it; no Markdown image parser in core | **Chosen** |
| | Only images a body names | Exact, but needs every body parsed for images | Rejected for now |
| | Every file in the mounts | A `.` mount would archive the whole repository | Rejected |
| Change check | **Two passes and a re-list** | One file in memory; catches ShipFR's writes and any other program's | **Chosen** |
| | The project lock | Stops ShipFR's writers only, and blocks them for the whole export | Rejected |
| Where it runs | **The CLI's process only** | No route that writes a caller's path | **Chosen** |
| | Through the service, like `export bundle` | One route more to defend, from the network too | Rejected |
| Command | **`export archive`** | Beside `export bundle` | **Chosen** (the plan's call 1) |
| | `project export --archive` | Two places to look for exports | Rejected |

## Consequences

What a user will notice:

- **One file to move a project,** checked file by file with the manifest and `sha256sum` or `shasum -a 256`, unpacked with the tools every system has.
- **Nothing is converted:** an invalid file, a key ShipFR doesn't know and the workflow file arrive as they left.
- **Claims and activity don't travel:** an unpacked project starts with none, and the person registers and binds it again.
- **Times are kept to the second,** and a symbolic link is never archived.
- **A project busy with writes may need a second try** (`export.changed`).

For the next tasks:

- An operational backup (brief 14.10's second export: runtime state with the content) is another command with its own format; this archive is content only.
- `shipfr export check <archive>` could check an archive against its manifest without unpacking it.
- ZIP64, if a project ever needs more than 65,535 files or 4 GiB.
- Images that issue bodies name outside every mount, once core finds a body's images.
- Windows is untested, as for the rest of ShipFR; the writer uses `/` in names and the archive opens there. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) claims Windows from 0.13.0-beta.2.

## 2026-12-08: Images issue bodies name, and backups (ADR 0032)

[ADR 0032](0032-backup-restore-and-format-upgrades.md#amendment-to-adr-0025-images-issue-bodies-name-call-10) closes this record's "images that issue bodies name outside every mount": `export archive` also carries each local image an issue body names, resolved as `images.ts` resolves it (inside the project root, an allowed type, at most `MAX_IMAGE_BYTES`, never through a link), with the role `image`; `other_mount_files` no longer names them. The manifest stays version 1. ADR 0032's backup (`shipfr backup create`) is this archive plus a `shipfr-backup/` folder beside the project folder holding the runtime state and the review key, and it is restored by `shipfr backup restore`, which needs the safe zip reader this record didn't have. The archive keeps its rule: no HTTP route or MCP tool writes a path its caller names. A backup through HTTP or MCP goes only to the data folder's `backups/`.

## 2026-12-08: Export limits are settings (ADR 0033)

[ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8) makes `MAX_IMAGE_BYTES` (10 MiB) and `EXPORT_FILE_MAX_BYTES` (64 MiB) the defaults of the settings `limits.image_bytes` and `limits.asset_bytes` in the data folder's `config.json`. A file over them is still left out of the archive with its reason, as decided here. The zip format's ceilings (65,535 entries and 4 GiB) stay fixed, and `export.too_large` stays their code.

## 2026-12-09: Static sites (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#a-read-only-static-site-ship-202-calls-10-11-12) adds `shipfr export site` to the `export` group: selected issues, documents and decisions as a folder of read-only HTML pages with working links and local search, and its own manifest, `shipfr-site.json`. It keeps this record's rules: the CLI's process only, no route or tool, never replacing a file, `export.changed` for a change during the export, and no clock. It is for reading; the archive and the backup move a project.

## 2026-12-28: A picture a mount excludes is skipped (SHIP-586)

[ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-28-a-mounts-exclusions-hold-for-every-picture-that-leaves-the-project-ship-586) makes a mount's exclusions hold for a picture an issue's body names.

- `skipped` lists each such picture that is there, once, with the new `reason` `excluded`.
- One that only a comment or another record names is listed too, though the archive never carried those records' pictures.
- A file that no record shows is not listed, as before. The manifest stays version 1.
