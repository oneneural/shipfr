# shipfr

The `shipfr` command: wires `@shipfr/core` to the filesystem adapters in `@shipfr/store` and the command line in `@shipfr/cli`. It holds no logic of its own.

## Run it from a checkout

```bash
pnpm install && pnpm build
node apps/shipfr/dist/bin.js --help
```

Or with an alias, from any project folder: `alias shipfr="node <checkout>/apps/shipfr/dist/bin.js"`, then `shipfr project add` and `shipfr issue list`. The commands are in [the CLI's README](../../packages/cli/README.md); packaging for install comes with the Read slice's pre-release (SHIP-9).

- `src/bin.ts` is the only file in the repo that reads `process` (argv, cwd, env, streams).
- `src/compose.ts` builds the in-process `ShipfrApi`: the data folder from `SHIPFR_HOME` or the platform default, the file registry, the content store, the project locks, the system clock and UUIDv7 IDs. Tests can also pass failing `fileOps` to simulate a full disk.

## Test

`pnpm exec vitest run --project shipfr` from the repo root, after `pnpm build` (one suite runs the built binary). The end-to-end tests copy the byte-exact projects in `test/fixtures/` (`atlas` with valid issues, `messy` with every problem file format v1 reports, `edits` with one issue per way of writing a file and its golden result in `edits-expected/`, and broken descriptors) into a new temporary folder with its own `HOME` and `SHIPFR_HOME`, run every command in-process, and check text, JSON, exit codes, that read commands change nothing, and that `issue edit` changes only the status value, refuses files it must not write, fails safely and never loses a racing change.
