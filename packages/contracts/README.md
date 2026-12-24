# @shipfr/contracts

## What it is

The types and constants every ShipFR package shares: the records, the diagnostic and error codes, the API and its routes, and the `--json` envelope. The CLI, the MCP server and the web app agree on them because they all read them here.

## How it fits

- **Used by** every other package, `apps/shipfr` and `apps/web`. It depends on none of them and has no runtime dependency.
- **Owns** the shapes and names other packages agree on.
- **Never** holds logic beyond constant tables and the small pure helpers that read them. The service's request schemas (Zod) live in `@shipfr/service`, typed against the inputs here.

## Use

```ts
import { ERROR_CATEGORY, isRetryable, type Outcome, type ShipfrApi } from "@shipfr/contracts";
```

- `ShipfrApi` (`src/api.ts`) is every operation ShipFR has. Each method returns an `Outcome<T>`: a value with its warnings, or one `ShipfrError`.
- `API_ROUTES` gives each method its HTTP route, `ERROR_CATEGORY` each error code its category, and `NEXT_STEPS` each code the step a person takes next.
- `FORMAT_VERSION` is the file format's version, 1 ([ADR 0001](../../docs/adr/0001-file-format-v1.md)).

Everything it exports, by subject: [docs/interface.md](docs/interface.md). A code is added when a change first uses it.

## Develop and test

From the repo root:

```bash
pnpm install && pnpm build                     # a package's tests read the others' built code
pnpm exec vitest run --project contracts
pnpm --filter @shipfr/contracts typecheck
```

After changing one of the file format's schemas (`src/format-schemas.ts`), run `pnpm docs:schemas` to write [docs/format/schemas](../../docs/format/schemas/README.md) again.

## Links

- [docs/interface.md](docs/interface.md): the exports, by subject.
- [The CLI's output](../cli/docs/output.md): the envelope and every error code, as a script sees them.
- [The HTTP API](../service/docs/http-api.md) and [the file format](../../docs/format/README.md).
