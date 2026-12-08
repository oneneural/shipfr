# @shipfr/mcp

ShipFR's MCP server: [the tools](docs/tools.md) coding agents call, over `ShipfrApi`, on the official MCP TypeScript SDK (v2) and its stdio transport.
`shipfr mcp start` runs it ([ADR 0004](../../docs/adr/0004-mcp-through-the-local-service.md)).

## Interface

- `createMcpServer({ api, cwd, version, holder, serviceVersion?, log? })`: an `McpServer` with every tool in [docs/tools.md](docs/tools.md), the server instructions and the pinned protocol versions, not yet connected.
  `cwd` is the scope of a call that names no project.
  `holder` (`token`, `actor`) is who this session's claims belong to: the app makes a random token per process, and no tool takes or returns it.
  `serviceVersion()` gives `server_info` the running service's version (null when none runs; none given reads as null).
  `runMcpServer` settles the session's claims when the connection closes: one with a live execution is kept until its lease ends, so a new session can resume it with `execution_resume`, and `log` (a `LogSink`: a code and a message for the app's funnel, ADR 0033) says so; the others are released.
- `runMcpServer({ api, cwd, version, transport, onError? })`: serves both protocol eras on the transport until it closes. Returns `closed` (resolves when the client went away or `close()` was called) and `close()`.
- `stdioTransport(input, output)`: the SDK's stdio transport over the given streams; nothing but newline-delimited JSON-RPC goes to `output`.
- `TOOLS`, `MCP_PROTOCOL_VERSIONS` (`2026-07-28`, `2025-11-25`, `2025-06-18`), `envelopeOf(command, outcome)`.

What each tool takes and answers, pagination and the error codes: [docs/tools.md](docs/tools.md). Starting agents on ready work without two taking one issue: [docs/launch-recipe.md](docs/launch-recipe.md).

## Owns, and never

- **Owns:** the tool names, their input schemas (Zod, typed against the contracts inputs), the mapping from arguments to `ShipfrApi` calls, the envelope each result carries, pagination and the protocol versions.
- **Never:** finds or starts the service, reads the filesystem or `process`, or decides a rule. It gets a `ShipfrApi`; in the app that one always goes through the local service (`apps/shipfr/src/mcp-api.ts`).

## Use it from an agent

Add `shipfr mcp start` to the agent's MCP configuration as a stdio server; [the guide](../../docs/guide.md#use-shipfr-from-a-coding-agent) has the lines for common clients.

## Test

`pnpm exec vitest run --project mcp` from the repo root: the SDK's own `Client` over its `InMemoryTransport`, with a fake `ShipfrApi`. The built binary is driven end to end in `apps/shipfr/test/mcp.test.ts`, and from the installed tarball by `pnpm release:smoke`.
