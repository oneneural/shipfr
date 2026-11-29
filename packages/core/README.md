# @shipfr/core

The ShipFR engine. Every rule lives here once, as pure commands and queries over ports, so every client gets the same behaviour (doc-3).

## Interface

- `createShipfr(ports)`: the in-process `ShipfrApi`: `addProject`, `listProjects`, `showProject`, `workspace`, `listIssues`, `showIssue`, `editIssue`. Read operations get only the reading half of each port, so they can't write (SHIP-45).
- **Ports** that adapters implement: `ContentStore` (`ContentReader` and `ContentWriter`), `Registry` (`RegistryReader` and `RegistryWriter`), `ProjectLocks`, `Clock`, `IdGenerator`. A port reports an expected failure by throwing `PortFailure` with a `ShipfrError`; anything else becomes `internal`.

## What it decides

- **Validation:** every descriptor, issue and cross-file rule of ADR 0001, each with its code, severity and line ([docs/validation.md](docs/validation.md)).
- **Project scope** (SHIP-44): `--project` matches a UID, a key (case-insensitive) or a path; a key that matches nothing is tried as a path. Without it, the registered project whose root is the deepest folder containing the current directory. None is `scope.no_project` (or `not_found.project` for `--project`), with a hint when an unregistered project is there; several projects with one key is `scope.ambiguous`, listing each.
- **Registering** (SHIP-16, SHIP-17): the root is the nearest folder at or above the path that holds `.shipfr/project.md`, like Git. The descriptor must be valid by v1 rules; one with a newer `schema_version` is registered read-only, with its `schema.unsupported` warning. The same project at the same path is a no-op; the same UID at another path is `conflict.project_moved` until relocation (SHIP-19); a path registered to another UID is `conflict.path_registered`; a key another project uses is a warning. `--init` writes `schema_version`, a UUIDv7 `uid`, `key`, `name` (default: the folder name) and `created_at` at exactly the path, never over an existing file.
- **Lists:** projects sorted by key, then path, each with its issue count (every issue file, valid or not, from the folder listing). Broken projects are listed with their state and diagnostics; a read reports problems and never refuses.
- **Issues** (SHIP-24, SHIP-26, SHIP-27): `listIssues` reads every file in `.shipfr/issues/`, checks each on its own and against the others, and sorts by readable number (from `id`, else the file name's prefix; neither last), then ID, UID and file. A status filter takes slugs or labels in any case (`in_progress`, `In Progress`, `in-progress`), several at once; a file whose status can't be read is kept by every filter. `showIssue` finds a readable ID (any case, leading zeros dropped) or a UID; a file with no readable `id` is found by its file name's prefix. Two matches are `identity.ambiguous_id` with every candidate; none is `not_found.issue`. An invalid or newer-schema file is shown with its diagnostics and `valid: false`, never refused. A registered project that is `missing` on disk fails with `not_found.project`.

- **Editing an issue** (SHIP-25's single-value fields, SHIP-35, SHIP-64): `editIssue` changes any of title, status, priority, assignee and due in one write. The status is a slug or label, written as the slug; the priority is `urgent`, `high`, `medium` or `low` in any case, written lowercase; due is a real `YYYY-MM-DD` date; title and assignee are non-empty single lines without control characters or leading or trailing spaces, written exactly as given. `null` clears priority, assignee or due; the title and status can't be cleared. The expected revision is `sha256:` with at least the first 12 hex digits. Bad input fails before anything is read. Under the project lock, core reads the descriptor and every issue file again, finds the ref as `issue show` does, and refuses a file ShipFR must not write ([validation](docs/validation.md#what-blocks-a-write)). A given revision that the file no longer has is `conflict.stale_revision` with the current one, checked before anything else, even when every value already matches. Only the fields whose value differs go to the writer (a due date asks to be quoted where it is new); none is `unchanged` and writes nothing. The writer gets the revision core just read, so a change made after that read, by anyone, is never overwritten. Core decides; the store splices and writes.

## Owns, and never

- **Owns:** every rule and decision.
- **Never:** imports `node:*`, touches the filesystem, the clock or the network, or formats output. Paths arrive as real paths from the content store and are compared as strings.

## Test

`pnpm exec vitest run --project core` from the repo root. Tests use in-memory ports (`test/memory-ports.ts`) and `@shipfr/markdown` to parse, so they need no disk.
