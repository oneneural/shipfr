# ADR 0004: MCP through the local service

- **Status:** Accepted, 2026-11-30
- **Date:** 2026-11-30
- **Task:** SHIP-10.3, the Agents slice (SHIP-10)
- **Deciders:** the maintainers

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
| Ping the service while an agent is connected | Matches "no connected clients", but a forgotten session keeps a process alive for days | Rejected for now (the maintainers to confirm) |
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
- No docs, search, resources or prompts yet (SHIP-13). macOS and Linux only; Windows is untested. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) claims Windows from 0.13.0-beta.2.

## 2026-12-26: A service of another version (SHIP-421)

An upgrade must not cut off agents that are at work. This replaces the "Another version" rule above, and the reason one alternative was rejected.

- **Versions fit by API major, not by exact release** ([ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#2026-12-26-clients-agree-by-api-version-and-a-migration-only-adds-ship-421)).
  MCP and the CLI use a newer service as it is, with no warning. They use an older one at its own API version and say it is older: MCP on a session's first answer, the CLI on each command.
  Only another API major, or a service from before API versions, is still `service.version_mismatch`; the CLI then runs in-process with a warning, as before.
- **A call the older service lacks is never sent.** MCP answers `service.version_mismatch` with `details.reason: "older_service"`; the CLI runs that one command in-process, with a warning.
- **An older service is replaced when that cuts nobody off.** MCP, `shipfr open` and `shipfr service start` ask it to stop and start this version's. Any other command only warns. All of these must hold:
  - **ShipFR started it in the background.** One run with `service start --foreground`, or by a supervisor such as systemd, is whoever's runs it. So is one a systemd unit starts with plain `service start` (`SYSTEMD_EXEC_PID` names that very process), and one whose record doesn't say.
  - **Its record says its API version.** Sessions of a release from before this section refuse any other release's service, so its service is left for a person to restart.
  - **No claim is live** in any registered project. Claims that can't be read count as live. A claim taken between the look and the stop survives, since claims are on disk.
  - **The connection isn't read-only,** since its token can't stop a service.
  - **This process hasn't replaced that version before.** If the package on disk is the older one, the process then works with what runs.
- **The new service keeps the old one's settings.** Its port, idle time, projects home and user home come from the settings and the old service's record, never from the agent that asked. If that port was taken meanwhile and no port is set, it takes another.
- **It is written down.** The new service's log says which version it replaced, its pid, and what asked for it.
- **Why the rejected alternative is now chosen.** "Stop an old-version service and start this one" was rejected because other agents' older servers then hit the mismatch. From the first release with this section they accept a newer service, so a replacement cuts off none of them, and it only ever goes to a newer version, so replacements end.
- **Not covered:** a session of 0.13.0-beta.4 or earlier refuses a newer service by its own code. After an upgrade, restart those sessions.
  An open page of the web app says ShipFR stopped, as after any stop, until it is reloaded; its address stays the same where the port does.
- **2026-12-26: an open page goes on (SHIP-517).** It keeps what was typed in it and goes on with the newer service at the same address, once that gives the browser key the page was opened with ([ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md)).
  It still doesn't keep an old service alive: the page waits for the service, never the other way round ([the web app](../../apps/web/docs/structure.md#when-the-service-goes-away)).

- **2026-12-28: a session whose own files an upgrade removed (SHIP-685)** starts the installed ShipFR instead: [below](#2026-12-28-a-session-whose-own-files-are-gone-ship-685).
- **2026-12-29: a stop calls off the starts under way (SHIP-757):** [below](#2026-12-29-a-stop-calls-off-the-starts-under-way-ship-757).

Alternatives: replace a service of an earlier release too (rejected: it cuts off that release's sessions that hold no claim); let every command replace it (rejected: `issue list` shouldn't restart a service); never replace, only warn (rejected: people stay on the old version without knowing).

## 2026-12-28: A session whose own files are gone (SHIP-685)

Homebrew, mise, nvm, fnm and pnpm keep a folder for each version and remove the old one, so an upgrade can take the Node or the ShipFR that an open session runs from. The session runs on from memory, and needs those files only to start the service again.

- **At each start of the service, ShipFR looks whether its Node and its script are still there.** With both there, nothing changes.
- **With one gone, it starts the installed ShipFR:** the first `shipfr` on the PATH the session was started with, with the arguments, port and settings its own would get. The service then runs that version, by the rules of the section above.
- **What a repository holds can't be the one it starts.** The rule is the one a client's entry is judged by ([ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-27-an-entry-is-shipfrs-when-it-leads-to-shipfr-ship-678-ship-681)): a PATH's folder counts only when it is absolute and outside the project.
  The project here is the work tree the session runs in, any around it, and a linked worktree's main checkout; with no repository, the working folder. A home folder, or one above it, is the person's own even when it is a repository (dotfiles kept in Git), unless it is the nearest one to the session.
  A `node_modules/.bin` never counts, and a `shipfr` that links into the project is refused. The installed ShipFR gets the PATH without the folders left out, since it finds its Node there.
- **In doubt it starts nothing and says so:** `service.start_failed` with `details.reason: "program_gone"`, what is gone, and the command that helps. Any ShipFR a person starts then serves the session, claims kept. Each call looks again.
  Where a `shipfr` was found and not started, the message names it and says why.
  That is what happens where the old version's own folder was the one on the PATH (nvm, fnm, mise without shims): the session's PATH doesn't name the new one.
- **Such a session never replaces an older service:** it might stop one and have none to start. So an installed ShipFR that is older is used at its own API version and said to be older, and the two never replace each other in turn.
- **An installed ShipFR that can't work with the session** (another API major, or from before API versions) is `service.version_mismatch` with `details.reason: "installed_version"`, not a failed start. ShipFR stops the service it had just started, so it is in nobody's way. A read-only session can't stop one, and leaves it to its idle time.
- **On Windows** a running Node can't be removed, nor its folder renamed; only the file itself can be renamed. ShipFR's own folder can go. npm's and pnpm's `shipfr.cmd` name their script, which is started with Node directly. Another kind of shim starts only through a console window that would stay open, so there ShipFR says what is gone.

Alternatives: write down where ShipFR is installed (rejected: a lasting file that is wrong as soon as another tool installs it); look for a newer version's folder beside the old one (rejected: a guess at each tool's layout, about which program to run); only say what is gone (rejected: every open agent would stop until a person acts).

## 2026-12-29: A stop calls off the starts under way (SHIP-757)

Two programs can start the service at the same moment; the lock lets one run and the other exits. One that was still booting when `shipfr service stop` ended the first found the lock free and ran, also in a data folder that was removed meanwhile, which it made again.

- **`service stop` leaves a mark,** a new random id in `service/stop.json`, before it looks for a service, whether one runs or not.
- **A start reads the mark before anything else** and hands it to the service it starts in the background. That service gets the lock only while the mark is the same and its folder, which its starter made, is still there. Otherwise it exits, and the log and the start's answer say why (`service.start_failed`, `details.reason` `stopped` or `folder_removed`).
- **It looks before and after it makes the lock.** The stop marks first and looks for a lock then. So either the stop finds the lock, waits for that service and stops it, or the start finds the mark and gives the lock back.
- **Ids are compared for being the same, never by time:** a computer that slept, a clock set back and coarse file times change nothing.
- **What still starts:** a start asked for after the stop, which has read the new mark; one in the foreground, by a person or a program such as systemd, which reads none; and an agent's next call, which never waits for a start from before the stop.
- **A replacement is no stop.** The stop it sends leaves no mark. A person's `service stop` meanwhile does call its start off.
- **Only `service stop` marks.** A service that ends by a signal or by being idle calls nothing off, since whoever starts one then still wants it.
- **A stop always stops.** When the mark can't be written, the stop goes on and warns with `service.stop_not_marked`.
- **Beside an older version:** it reads the files of `service/` by name and ignores this one. Its `service stop` leaves no mark, and its own late starts look for none.
- **What stays possible:** a start whose program hasn't read the mark yet counts as asked for after the stop. A stop finds nothing to mark while there is no `service/` folder. A data folder removed in the instant after the service has its lock can be made again by what the service writes next.

Alternatives: a time in the mark (rejected: two clocks, or one that was set back, would have to agree); the running service leaves the mark as it stops (rejected: a stop that finds none running yet would call nothing off, and an upgrade's stop would); refuse every start for a while after a stop (rejected: a person who starts it again right away would be refused).
