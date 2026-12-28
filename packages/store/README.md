# @shipfr/store

## What it is

The filesystem and SQLite adapters core runs on: the user data folder, the project registry (`config.json`), the files in each project's `.shipfr/` folder, the runtime store, the search index and the activity log.

## How it fits

- **Uses** `@shipfr/contracts`, `@shipfr/core` (whose ports it implements), `@shipfr/markdown` and `smol-toml`. **Used by** `service` and `apps/shipfr`.
- **Owns** every read and write of a file and of ShipFR's SQLite databases (an MCP client's configuration file included), watching project folders, and making writes safe: locks, temporary files, fsync, rename and link, the file's mode, and a last revision check before a rename.
- **Never** decides a rule (core does), writes a project's files during a read, creates the data folder before the first write, overwrites a registry or descriptor it can't read, writes over a linked, hard-linked or read-only issue file, or changes anything through a folder link that leads out of the project or into a Git folder ([data folder](docs/data-folder.md#writing-only-inside-the-project)).
  An MCP client's file is the client's: its link's target is written, as the client itself would.

## Use

```ts
import { createFileContentStore, createFileRegistry, resolveDataFolder } from "@shipfr/store";

const dataFolder = resolveDataFolder({ env, platform, home }); // `SHIPFR_HOME`, or the platform's folder
if (!dataFolder.ok) throw new Error(dataFolder.error.message); // not an absolute path
const registry = createFileRegistry(dataFolder.value); // core's `Registry` port, over `config.json`
const content = createFileContentStore(); // core's `ContentStore` port, over project folders
```

`apps/shipfr/src/compose.ts` makes every adapter and hands them to core. Each one: [docs/interface.md](docs/interface.md).

## Develop and test

From the repo root:

```bash
pnpm install && pnpm build                     # a package's tests read the others' built code
pnpm exec vitest run --project store
pnpm --filter @shipfr/store typecheck
```

The file-event tests are a project of their own and run one file at a time: `pnpm exec vitest run --project store-watch`. What each suite checks: [docs/testing.md](docs/testing.md).

## Links

- [docs/data-folder.md](docs/data-folder.md): every file ShipFR keeps, locking, the write journal, and how a write stays atomic.
- [docs/interface.md](docs/interface.md): each adapter and its options.
- [docs/testing.md](docs/testing.md): the write, crash, watch and database tests.
