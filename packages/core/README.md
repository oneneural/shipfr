# @shipfr/core

The ShipFR engine. Every rule lives here once, as pure commands and queries over ports, so every client gets the same behaviour (doc-3).

## Interface

- `createShipfr(ports)`: the in-process `ShipfrApi`. Read operations get only the reading half of each port, so they can't write (SHIP-45).
- **Ports** that adapters implement: `ContentStore` (`ContentReader` and `ContentWriter`), `Registry` (`RegistryReader` and `RegistryWriter`), `Clock`, `IdGenerator`. A port reports an expected failure by throwing `PortFailure` with a `ShipfrError`; anything else becomes `internal`.

## What it decides

- **Descriptor validation:** every descriptor rule of ADR 0001, each with its code, severity and line ([docs/validation.md](docs/validation.md)).
- **Project scope** (SHIP-44): `--project` matches a UID, a key (case-insensitive) or a path; a key that matches nothing is tried as a path. Without it, the registered project whose root is the deepest folder containing the current directory. None is `scope.no_project` (or `not_found.project` for `--project`), with a hint when an unregistered project is there; several projects with one key is `scope.ambiguous`, listing each.
- **Registering** (SHIP-16, SHIP-17): the root is the nearest folder at or above the path that holds `.shipfr/project.md`, like Git. The descriptor must be valid by v1 rules; one with a newer `schema_version` is registered read-only, with its `schema.unsupported` warning. The same project at the same path is a no-op; the same UID at another path is `conflict.project_moved` until relocation (SHIP-19); a path registered to another UID is `conflict.path_registered`; a key another project uses is a warning. `--init` writes `schema_version`, a UUIDv7 `uid`, `key`, `name` (default: the folder name) and `created_at` at exactly the path, never over an existing file.
- **Lists:** projects sorted by key, then path. Broken projects are listed with their state and diagnostics; a read reports problems and never refuses.

## Owns, and never

- **Owns:** every rule and decision.
- **Never:** imports `node:*`, touches the filesystem, the clock or the network, or formats output. Paths arrive as real paths from the content store and are compared as strings.

## Test

`pnpm exec vitest run --project core` from the repo root. Tests use in-memory ports (`test/memory-ports.ts`) and `@shipfr/markdown` to parse, so they need no disk.
