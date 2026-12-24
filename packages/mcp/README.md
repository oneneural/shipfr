# @shipfr/mcp

## What it is

ShipFR's MCP server: the tools coding agents call, over `ShipfrApi`, on the official MCP TypeScript SDK and its stdio transport ([ADR 0004](../../docs/adr/0004-mcp-through-the-local-service.md)).

## How it fits

- **Uses** `@shipfr/contracts`, `@modelcontextprotocol/server` and Zod. **Used by** `apps/shipfr`, which runs it for `shipfr mcp start` and gives it an API that goes through the local service (`apps/shipfr/src/mcp-api.ts`).
- **Owns** the tool names, their input schemas (typed against the contracts' inputs), the mapping from arguments to `ShipfrApi` calls, the envelope each result carries, pagination and the protocol versions.
- **Never** finds or starts the service, reads the filesystem or `process`, or decides a rule.

## Use

From a project's folder, connect a coding agent and check the connection:

```bash
shipfr mcp setup claude-code --write     # or codex
shipfr mcp doctor --client claude-code
```

Any other client runs `shipfr mcp start` as a stdio server. The setup guide: [Connect an agent](https://shipfr.dev/docs/connect-an-agent/).

In code, `runMcpServer(options)` serves the tools on a transport until it closes: [docs/interface.md](docs/interface.md).

## Develop and test

From the repo root:

```bash
pnpm install && pnpm build                     # a package's tests read the others' built code
pnpm exec vitest run --project mcp
pnpm --filter @shipfr/mcp typecheck
```

The tests drive the server with the SDK's own `Client` over its in-memory transport and a fake `ShipfrApi`. The built binary is driven end to end in `apps/shipfr/test/mcp.test.ts`, and from the installed tarball by `pnpm release:smoke`.

## Links

- [docs/tools.md](docs/tools.md): every tool, its arguments and its answer, pagination and the error codes.
- [docs/launch-recipe.md](docs/launch-recipe.md): starting agents on ready work without two taking one issue.
- [docs/interface.md](docs/interface.md): the functions and their options.
