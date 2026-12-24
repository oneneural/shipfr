# Interface

What `@shipfr/mcp` exports.

- `createMcpServer({ api, cwd, version, holder, runner?, serviceVersion?, log?, user?, elicitTimeoutMs?, access? })`: an `McpServer` with every tool in [tools.md](tools.md), the server instructions and the pinned protocol versions, not yet connected.
  `cwd` is the scope of a call that names no project.
  `holder` (`token`, `actor`) is who this session's claims belong to: the app makes a random token per process, and no tool takes or returns it.
  `serviceVersion()` gives `server_info` the running service's version (null when none runs; none given reads as null).
  `runner` is recorded on the attempts this session starts, `user` and `elicitTimeoutMs` serve `issue_ask`'s form, and `access: "read"` adds the read-only line to the instructions.
  `runMcpServer` settles the session's claims when the connection closes: one with a live execution is kept until its lease ends, so a new session can resume it with `execution_resume`, and `log` (a `LogSink`: a code and a message for the app's funnel, ADR 0033) says so; the others are released.
- `runMcpServer({ ...the same options, transport, onError? })`: serves both protocol eras on the transport until it closes. Returns `closed` (resolves when the client went away or `close()` was called) and `close()`.
- `stdioTransport(input, output)`: the SDK's stdio transport over the given streams; nothing but newline-delimited JSON-RPC goes to `output`.
- `TOOLS`, `MCP_PROTOCOL_VERSIONS` (`2026-07-28`, `2025-11-25`, `2025-06-18`), `envelopeOf(command, outcome)`.

What each tool takes and answers, pagination and the error codes: [tools.md](tools.md). Starting agents on ready work without two taking one issue: [launch-recipe.md](launch-recipe.md).
