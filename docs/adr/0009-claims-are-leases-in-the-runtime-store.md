# ADR 0009: Claims are leases in the runtime store

- **Status:** Accepted, 2026-12-03
- **Date:** 2026-12-02
- **Task:** SHIP-12.5 (SHIP-37, SHIP-38, SHIP-41, the claim part of SHIP-49), the Coordinate slice (SHIP-12)
- **Deciders:** the maintainers

## Summary

An agent or a person claims an issue and gets a lease: 60 minutes by default, 1 minute to 24 hours. A second claimant gets `conflict.claim_held` naming the owner and when the lease ends. Claims live only in `runtime.sqlite` in the data folder, never in project files ([ADR 0001](0001-file-format-v1.md)). Who holds a claim is proved by a holder token that the caller makes and sends with each claim call. ShipFR keeps only its SHA-256 and never returns the token, so no output, log or event can carry it.

## Context

SHIP-12 asks that two agents never own one issue. Claims must work in-process and through the local service alike ([ADR 0003](0003-one-local-service-per-user.md)), over MCP ([ADR 0004](0004-mcp-through-the-local-service.md)), and across the service's idle exit (decision-17). The runtime store (`runtime.sqlite`, since SHIP-12.2) already serialises writers across processes with `BEGIN IMMEDIATE`. Fenced edits and the epoch are SHIP-12.6's, so this record leaves room for them without building them.

## Decision

- **A holder token per session, made by the caller.** The MCP server makes one random token per process (one agent session). The CLI keeps one per actor in `<data folder>/holders/<sha256(actor)>`, a 0600 file in a 0700 folder, created complete and never replaced, so separate commands by one actor are one holder. No option or tool argument takes a token. The actor (`--actor`, else `SHIPFR_ACTOR`, else the OS user) and `via` (`cli`, or `mcp` and the MCP client's name) are only shown, never trusted.
- **The rule is core's.** A claim is live while now < `expires_at`. Claim grants a free, ended or expired issue with the generation plus one, and renews one the caller already holds. Renew moves `expires_at` for the caller's live claim; after expiry it is `conflict.claim_lost`, never a revival. Release ends the caller's claim, or answers `none`. Revoke (a person taking an issue back) ends any live claim and records who ended it. A live claim under another token is `conflict.claim_held` for claim, renew and release.
- **One transaction per call.** The store's `updateClaim` reads the row and the clock's high-water time in one `BEGIN IMMEDIATE`, and core's `decide` reads the clock inside it, so racing processes order consistently. Claims take no project lock: they write no project file (until SHIP-12.6: a claim and a revoke take it, below).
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
- `conflict.claim_lost` names `expired`, `released`, `revoked` or `never`. Only the latest claim of an issue is kept, so a holder whose claim was taken over after expiry hears `never` (until SHIP-12.6, which adds `superseded` and `reset`, below).
- `issue show` loads `node:sqlite` when `runtime.sqlite` exists. `issue list` doesn't show owners yet, so a list never opens the store. (Since SHIP-260, 2026-12-03, it does: a list reads the project's live claims once, read-only, and still never creates or migrates the store.)
- SHIP-12.6 adds the epoch and checks the holder's live claim on fenced edits; `conflict.claim_lost` and the generation are already in place.

## Since SHIP-12.6: the fence and the claim epoch

Added 2026-12-02 (SHIP-12.6: SHIP-39, SHIP-40; decision-28). The plan was approved in review; one point below was put to the maintainers for acceptance.

- **A fence on execution state.** A write that sets a protected field (`status`, `blocked`, `blocked_reason`: `CLAIM_PROTECTED_FIELDS`; only `status` is editable today) passes only if the caller holds the issue's live claim, or nobody holds one. Someone else's live claim is `conflict.claim_held`; a caller who held an earlier generation is `conflict.claim_lost` with `superseded`. Other fields stay open to anyone. Nothing is written on a refusal, and `details.submitted` carries the fields sent (never the holder), so an agent can claim again and resend.
- **For the maintainers' acceptance: a lapsed claim of your own is refused too.** decision-28 fences edits "on a claimed issue". This reads it a little wider: when nobody holds a live claim but the caller's own claim ended by expiry, a revoke or a reset, the status change is still `conflict.claim_lost`, so an agent that worked past its lease finds out before it marks the work done. An agent that released its claim, or never claimed, edits as before.
- **The fence runs under the project lock**, in this order: the lock, the pause check, settling the journal (which may move the epoch on), finding the issue, the fence, the blocked-entry check, the revision check, the write. So a stale agent hears `claim_lost` before `stale_revision`. A claim and a revoke now take the project lock too, so a claim never lands between a fenced edit's check and its write; renew and release stay lock-free (they can't grant an issue to someone new). A claim made while a write to the same project runs waits for that write.
- **A per-project claim epoch** (refining doc-3's "coordinator epoch", which is per project here). Each claim is stamped with its project's epoch, and is live only while the epoch is current. The epoch moves on when settling the journal finds a write whose process died mid-way (the dead process may have held claims), and on `shipfr project reset-claims` (a person ending every claim at once, with `project.claims_reset` streamed when any ended). A clean stop, the idle exit and a clock step never move it; a clock step already ends leases (above). Earlier holders then hear `conflict.claim_lost` with `reset`.
- **Who held each generation.** `claim_holders` keeps each holder's digest with the generation it got, so a holder that lost the issue to a newer claim hears `superseded`, with `generation` and `your_generation`.
- **Edits carry the holder, outside the idempotency comparison.** `EditIssueInput.holder` is optional; MCP sends the session's on every edit, and the CLI sends its actor's (`issue edit --actor`) only for a protected field and only when that actor already has a token file, so an edit never creates one; an actor without one is sent as `actor` only, to name it in the hint. A replay of a keyed edit by another holder returns the first result.
- **Every `claim_lost` and fenced `claim_held` hint ends with the exact command to claim again:** `shipfr issue claim ATL-42 --actor <actor>` for the CLI, `issue_claim with ref "ATL-42"` over MCP.
- Schema v4 adds `claims.epoch`, `claim_epochs` and `claim_holders`; v3 claims are epoch 1.

## 2026-12-03: Executions (SHIP-277.1)

[ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md) runs each attempt at an issue as an execution under a claim. The lease, the holder token and the fence stay as above; three rules change:

- **A clean MCP close keeps a claim that has a live execution** until its lease ends, so a restarted session can resume it. Claims without one are still released.
- **A resume moves a live claim to the next generation** for the new session, with its own token. The old session then hears `conflict.claim_lost` with `superseded`, as for a claim granted after its own ended. A resume never revives an expired claim.
- **Schema 5** adds `agent` and `session` to `claims` and an `executions` table; a claim and its execution change in one transaction.

## 2026-12-08: A restore imports claims and moves the epoch on (ADR 0032)

[ADR 0032](0032-backup-restore-and-format-upgrades.md#amendment-to-adr-0009-a-restore-imports-claims-and-moves-the-epoch-on) carries a project's claim, epoch and execution rows in a backup (holder digests only, machine paths nulled, never `claim_holders` or a holder token). A restore inserts them only when the store has none for the project, and in the same transaction moves the project's claim epoch on by one with the existing reason `reset` and `rotated_by: restore`, so no carried claim is live and every unfinished execution reads `reset`. A new reason would fail `claim_epochs`' CHECK and make older builds read the store as damaged. No schema change.

## 2026-12-28: Settling keeps the claim an interrupted submit was made under (ADR 0014)

[ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md#2026-12-28-an-attempt-ends-where-it-runs-ship-747-ship-570) refines the recovery epoch: when settling finds an interrupted submit or execution entry, the claim on that issue moves to the new epoch with the project, if it is held, its lease runs and it was granted no later than the write began. Every other claim ends as before, and `project reset-claims` and a restore still end them all.
