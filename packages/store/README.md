# @shipfr/store

The filesystem adapters core runs on: the user data folder, the project registry (`config.json`) and the files in each project's `.shipfr/` folder.

## Interface

- `resolveDataFolder({ env, platform, home })`: `SHIPFR_HOME`, or the platform's user data folder.
- `createFileRegistry(dataFolder)`: core's `Registry` over `config.json`, with a lock file and atomic writes.
- `createFileContentStore()`: core's `ContentStore` over project folders: the descriptor, and the issue files in `.shipfr/issues/`.

Paths, the registry format, locking and how writes stay atomic are in [docs/data-folder.md](docs/data-folder.md).

## Owns, and never

- **Owns:** every read and write of a file, and making writes safe (locks, temp files, fsync, rename or link).
- **Never:** decides a rule (core does), writes during a read, creates the data folder before the first registration, or overwrites a registry or descriptor it can't read.

## Test

`pnpm exec vitest run --project store` from the repo root. Tests work in new temporary folders and compare every path's bytes, mode and mtime before and after reads.
