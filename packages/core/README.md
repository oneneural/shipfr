# @shipfr/core

## What it is

The ShipFR engine. Every rule lives here once, as pure commands and queries over ports, so every client gets the same behaviour.

## How it fits

- **Uses** `@shipfr/contracts` and `@shipfr/markdown`. **Used by** `store`, which implements its ports, and by `apps/shipfr`, which wires the two for the CLI and the service.
- **Owns** every rule and decision.
- **Never** imports `node:*`, touches the filesystem, the clock or the network, or formats output. Paths arrive as real paths from the content store and are compared as strings.
- **Checked:** `pnpm lint` fails on an import from Node in `src/`, a type or a bare name (`path`) too (the `packages/core/src/**` override in `biome.json`). It can't see a type written inline, `import("node:path").ParsedPath`: leave those out by hand.

## Use

```ts
import { createShipfr, type Ports } from "@shipfr/core";

const shipfr = createShipfr(ports); // `ShipfrApi` in-process, over the adapters given
const outcome = await shipfr.listIssues({ scope: { cwd } });
```

- The ports an adapter implements: [docs/interface.md](docs/interface.md).
- What core decides, subject by subject, and the file that holds each rule: [docs/rules.md](docs/rules.md).

## Develop and test

From the repo root:

```bash
pnpm install && pnpm build                     # a package's tests read the others' built code
pnpm exec vitest run --project core
pnpm --filter @shipfr/core typecheck
```

The tests use in-memory ports (`test/memory-ports.ts`, with a scripted `MemoryGit`) and `@shipfr/markdown` to parse, so they need no disk.

## Links

- [docs/rules.md](docs/rules.md): the index of the rules, which links to a page for each subject in [docs/](docs/), such as [validation](docs/validation.md), [moves and gates](docs/moves.md), [ready work](docs/ready.md), [documents](docs/documents.md) and [search](docs/search.md).
- [docs/interface.md](docs/interface.md): `createShipfr` and the ports.
- [ARCHITECTURE.md](../../ARCHITECTURE.md): where core sits, and the path of a write.
