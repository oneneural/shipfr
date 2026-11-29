# The data folder

ShipFR keeps machine-local state in one user data folder. Project files never hold machine paths (ADR 0001).

## Where it is

| Platform | Folder |
| --- | --- |
| Any, when `SHIPFR_HOME` is set and not empty | `$SHIPFR_HOME` |
| macOS | `~/Library/Application Support/shipfr` |
| Linux and other Unix | `$XDG_DATA_HOME/shipfr` when it is absolute, otherwise `~/.local/share/shipfr` |
| Windows (later target) | `%LOCALAPPDATA%\shipfr` |

`shipfr workspace` prints it. Read commands never create it; the first `shipfr project add` does, with mode 0700.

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

## Writing safely

- **The lock:** `config.lock` beside the registry, created with O_EXCL and holding the owner's pid, host, start time and a random token. A lock whose process on this host no longer runs is removed; a live one is waited for (about 2 seconds), then `store.locked`, which is retryable. Only the token's owner removes the lock. Two processes that find the same stale lock at the same moment can race; one-shot CLI runs make that rare, and the service (SHIP-10) becomes the single writer.
- **Under the lock** the registry is read again, core decides, and a change is written to a temporary file beside it, fsynced, renamed over `config.json`, and the folder fsynced. A crash leaves the old file or the new one.
- **A new descriptor** (`project add --init`) is written to a temporary file in `.shipfr/`, fsynced, then hard-linked to `project.md`. The link fails if a file appeared in the meantime, so an existing descriptor is never overwritten. The temporary file is always removed.

## Reading project files

- The project root is the nearest folder at or above a path holding a regular file `.shipfr/project.md`. Paths are resolved to real paths, so a symlinked checkout registers once.
- A descriptor over 1 MiB, or one that is not a regular file, is reported as unreadable rather than read.
- **Issue files:** the `*.md` entries directly in `.shipfr/issues/`, sorted by name. Names starting with `.` (editor lock files), subfolders and other extensions are skipped. A listed entry is checked with lstat first: a symbolic link is not followed, and it, or anything that is not a regular file, or a file over 1 MiB, is reported as unreadable. Files are then opened with `O_NOFOLLOW` and `O_NONBLOCK` where the platform has them, so a link or a pipe swapped in after the check is not followed or waited on. A missing `issues/` folder lists as empty.
- Reading opens files read-only and never changes a byte, an mtime or a folder entry; the tests check every path before and after.
