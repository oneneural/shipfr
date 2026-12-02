# ADR 0004: MCP through the local service

- **Status:** accepted (decision-16, founder 2026-11-30; before that, the coordinator approved the plan in SHIP-10.3's review, 2026-11-30)
- **Date:** 2026-11-30
- **Task:** SHIP-10.3, the Agents slice (SHIP-10)
- **Deciders:** drafted by the executor, reviewed by the coordinator

## Summary

`shipfr mcp start` runs an MCP server on stdio, built on the official MCP TypeScript SDK v2, with six tools for projects and issues. Every call goes through the one local service ([ADR 0003](0003-one-local-service-per-user.md)), which `mcp start` starts when none runs, so any number of agents share one write authority. Each tool answers with the CLI's `--json` envelope.

## Context

Coding agents are ShipFR's other users (decision-5). Doc-3 asks for the official SDK v2 over stdio, a small tool set first, `shipfr mcp start`, MCP always through the service and started on demand, results with the same data and error codes as the service (decision-11), and writes that take the expected revision. The features are SHIP-46 (local MCP server), SHIP-47 (project discovery) and SHIP-48 (issue tools).

## Decision

- **SDK and transport.** `@modelcontextprotocol/server` 2.4.0 with its stdio transport, bundled into `dist/bin.js` (ADR 0002). Stdout carries only JSON-RPC; logs go to stderr.
- **Protocol versions are pinned:** `2026-07-28`, `2025-11-25` and `2025-06-18`, set explicitly so an SDK upgrade can't add or drop one; each is tested.
- **Six tools:** `project_list`, `project_show`, `issue_list`, `issue_show`, `issue_create`, `issue_edit` ([tools](../../packages/mcp/docs/tools.md)). Snake case, without a `shipfr_` prefix, since clients namespace tools by server.
- **Results are the envelope.** `structuredContent` is the `--json` envelope of the matching command and one text block holds the same JSON; a failure sets `isError`. No `outputSchema` yet.
- **Arguments are checked by ShipFR.** The SDK's input check answers with bare text and no code, so each tool lists its JSON Schema but parses the arguments itself and answers `invalid_input` with `details.issues`. Core still checks every value.
- **`expected_revision` is required on `issue_edit`**, so an agent edits only what it read. `IssueSummary` gains `revision`, so a list row is enough to edit from, and `issue list --json` rows carry it too.
- **Lists are paged in `@shipfr/mcp`** with `limit` (1 to 200, default 50) and an opaque `cursor` (the offset and the list it was made for) over the whole list from the service; `ShipfrApi` doesn't change.
- **Always through the service, started on demand.** `apps/shipfr` gives the MCP server a `ShipfrApi` that reads the service's record on each call and, with none or a stale one, starts the service (ADR 0003's detached start; the service lock settles a race between two MCP servers). `mcp start` also starts it at once in the background. A call that was never sent is sent again once after a start; one sent whose answer was lost is `service.unavailable` and never resent (no idempotency keys yet, SHIP-12). There is no in-process path.
- **Another version** of the running service is the error `service.version_mismatch` (category `store_unavailable`, not retryable), with nothing sent; the CLI keeps treating it as a warning and running in-process.
- **Builder's refinement of doc-3's idle rule.** Doc-3 stops the service when no clients are connected. Here the service keeps ADR 0003's rule (30 minutes without a request), so an idle MCP connection does not keep it alive; the next call starts it again (about 0.3 s). There is no new protocol between MCP and the service.
- **Builder's refinement of doc-3's arrows.** Doc-3 draws `client <- mcp`. As ADR 0003 did for the CLI, `@shipfr/mcp` depends only on `contracts` and the SDK and gets a `ShipfrApi`; `apps/shipfr` holds the client, the record and the start. So the arrow is `client <- apps/shipfr`, and the tools are tested with a fake API and no service.
- **Notices for vendored code.** The SDK carries ajv, ajv-formats, fast-uri and others pre-bundled in its own files. The pack finds them by the region markers in those files and requires each in `apps/shipfr/scripts/vendored.ts` with its license text, and appends any bundled package's NOTICE file.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Through the service, started on demand** | One write authority for every agent; a call may wait for a start | **Chosen** (doc-3) |
| In-process fallback when the service can't start | Works without the service, but a second path to keep equal, and none for claims later | Rejected |
| Stop an old-version service and start this one | No error for this agent, but other agents' older servers then hit the mismatch | Rejected |
| Ping the service while an agent is connected | Matches "no connected clients", but a forgotten session keeps a process alive for days | Rejected for now (founder to confirm) |
| A readable text summary beside the envelope | Friendlier text, but a second rendering, and text-only clients lose the codes | Rejected |
| `expected_revision` optional, as in the CLI | Fewer calls, but agents could overwrite a person's edit blind | Rejected |
| Keyset pagination in core | Stable under deletes, but `ShipfrApi`, the service, the client and the CLI change | Rejected for now |
| The SDK's low-level `Server` | Full control of `tools/list` and `tools/call`, but more code; not needed once the SDK's check could be bypassed | Not needed |

## Consequences

- An agent gets the same records, codes and rules as `shipfr --json`; the end-to-end tests compare them call by call.
- Two agents at once share one service pid; racing edits of one issue with one revision give one success and one `conflict.stale_revision`.
- The bundle grows by about 770 kB unminified (818.6 kB to 1588.7 kB), most of it the SDK and its ajv validator; the tarball still installs offline with no dependencies.
- A paged list can shift by one row when an issue is deleted between pages.
- **Since SHIP-12.2 (2026-12-02):** `issue_create` and `issue_edit` take an optional `idempotency_key`, and a keyed call whose answer was lost is sent once more (starting the service again if it is gone); the key applies it at most once, so the agent gets the first result. An unkeyed write is still never resent ([tools](../../packages/mcp/docs/tools.md#the-service)).
- **Since SHIP-12.5 (2026-12-02):** three more tools, `issue_claim`, `issue_renew` and `issue_release`. Each server process claims with its own random token, which no tool takes or returns; `mcp start --actor` names who it claims as, and `via` records the client's name. Claim, renew and release are resent once after a lost answer, since a repeat by the same holder changes nothing more. The server releases its claims when its connection closes cleanly ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md)).
- **Since SHIP-12.6 (2026-12-02):** `issue_edit` sends the session's holder with every call, so only the session holding a claim changes that issue's status; the tool description and the server instructions tell agents to stop and claim again on `conflict.claim_lost` ([ADR 0009](0009-claims-are-leases-in-the-runtime-store.md#since-ship-126-the-fence-and-the-claim-epoch)). Still nine tools: resetting claims is a person's, with the CLI.
- No docs, search, resources or prompts yet (SHIP-13). macOS and Linux only; Windows is untested.
