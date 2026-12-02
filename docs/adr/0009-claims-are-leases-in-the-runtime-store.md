# ADR 0009: Claims are leases in the runtime store

- **Status:** proposed (the coordinator approved the plan in SHIP-12.5's review, 2026-12-02; the founder's review is pending)
- **Date:** 2026-12-02
- **Task:** SHIP-12.5 (SHIP-37, SHIP-38, SHIP-41, the claim part of SHIP-49), the Coordinate slice (SHIP-12)
- **Deciders:** drafted by the executor, reviewed by the coordinator

## Summary

An agent or a person claims an issue and gets a lease: 60 minutes by default, 1 minute to 24 hours. A second claimant gets `conflict.claim_held` naming the owner and when the lease ends. Claims live only in `runtime.sqlite` in the data folder, never in project files ([ADR 0001](0001-file-format-v1.md)). Who holds a claim is proved by a holder token that the caller makes and sends with each claim call. ShipFR keeps only its SHA-256 and never returns the token, so no output, log or event can carry it.

## Context

SHIP-12 asks that two agents never own one issue. Claims must work in-process and through the local service alike ([ADR 0003](0003-one-local-service-per-user.md)), over MCP ([ADR 0004](0004-mcp-through-the-local-service.md)), and across the service's idle exit (decision-17). The runtime store (`runtime.sqlite`, since SHIP-12.2) already serialises writers across processes with `BEGIN IMMEDIATE`. Fenced edits and the epoch are SHIP-12.6's, so this record leaves room for them without building them.

## Decision

- **A holder token per session, made by the caller.** The MCP server makes one random token per process (one agent session). The CLI keeps one per actor in `<data folder>/holders/<sha256(actor)>`, a 0600 file in a 0700 folder, created complete and never replaced, so separate commands by one actor are one holder. No option or tool argument takes a token. The actor (`--actor`, else `SHIPFR_ACTOR`, else the OS user) and `via` (`cli`, or `mcp` and the MCP client's name) are only shown, never trusted.
- **The rule is core's.** A claim is live while now < `expires_at`. Claim grants a free, ended or expired issue with the generation plus one, and renews one the caller already holds. Renew moves `expires_at` for the caller's live claim; after expiry it is `conflict.claim_lost`, never a revival. Release ends the caller's claim, or answers `none`. Revoke (a person taking an issue back) ends any live claim and records who ended it. A live claim under another token is `conflict.claim_held` for claim, renew and release.
- **One transaction per call.** The store's `updateClaim` reads the row and the clock's high-water time in one `BEGIN IMMEDIATE`, and core's `decide` reads the clock inside it, so racing processes order consistently. Claims take no project lock: they write no project file.
- **A clock that moves backwards never extends a lease.** Claim calls keep a high-water time. A step back of 1 s or less is jitter: the high-water time stands. A larger step ends every live lease, and time resets to the clock, so a clock corrected from a far-future time can't freeze leases.
- **Rows are kept.** A released or revoked claim keeps its row, state and `ended_by`, so the generation per issue only grows (SHIP-12.6's fencing generation). Schema v3 adds `claims` and `claim_clock`.
- **Reads stay reads (SHIP-45).** `issue show` reads a claim with a read-only connection, and only if `runtime.sqlite` exists: it never creates, migrates or writes it. A read-only connection to a WAL database leaves its `-wal` and `-shm` files beside it; those are SQLite's side files, not a change to the store. An unreadable store gives the warning `claims.unavailable` and no claim.
- **The service may still exit when idle.** Claims are durable and expire lazily against the clock, so nothing needs the service up while claims are live (refining doc-3's lifetime line).
- **An MCP session releases its claims when its connection closes cleanly**, best effort. Its token ends with its process, so a claim left behind by a crash can only expire or be revoked.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **A holder token per session, made by the caller** | Results never carry it, and SHIP-12.6's edits can send it the same way | **Chosen** |
| The service issues a token per claim | Clients store one per claim, and every output path must strip it | Rejected |
| Claims in issue frontmatter | Visible in Git, but every claim rewrites a user's file and races with editors | Rejected (ADR 0001) |
| Measure leases against the high-water time | Simpler, but a lease lasts the size of a clock step longer, and a far-future clock freezes them | Rejected |
| Renew revives an expired claim | Fewer conflicts, but work after the lease ended would belong to the old claim | Rejected |
| Keep the service up while claims are live | Timely expiry events, but a service that never exits | Rejected (decision-17) |

## Consequences

- CLI commands by one actor share that actor's claims. Two agents on the CLI need different actors (`--actor` or `SHIPFR_ACTOR`), or MCP, where each session is its own holder; the conflict hint says so.
- A lease ends without an event: clients judge expiry from `expires_at` (the web hides an expired owner by its own clock).
- `conflict.claim_lost` names `expired`, `released`, `revoked` or `never`. Only the latest claim of an issue is kept, so a holder whose claim was taken over after expiry hears `never`.
- `issue show` loads `node:sqlite` when `runtime.sqlite` exists. `issue list` doesn't show owners yet, so a list never opens the store.
- SHIP-12.6 adds the epoch and checks the holder's live claim on fenced edits; `conflict.claim_lost` and the generation are already in place.
