# ADR 0033: Trust and limits: the owner-only service, secrets, logs, diagnostics, size limits and retention

- **Status:** Accepted, 2026-12-08, with the coordinator's go on SHIP-346's plan (calls 1-A to 9-A, as recommended). Each part names the subtask that builds it. The owner check built 2026-12-08 by SHIP-346.2 ([as built](#2026-12-08-the-owner-check-as-built-ship-3462)). The sealed preferences built 2026-12-08 by SHIP-346.3 ([as built](#2026-12-08-the-sealed-preferences-as-built-ship-3463)). The log funnel built 2026-12-08 by SHIP-346.5 ([as built](#2026-12-08-private-logs-as-built-ship-3465)). The size limits built 2026-12-08 by SHIP-346.7 ([as built](#2026-12-08-the-size-limits-as-built-ship-3467)). Diagnostics built 2026-12-08 by SHIP-346.6 ([as built](#2026-12-08-diagnostics-on-request-as-built-ship-3466)). Retention built 2026-12-09 by SHIP-346.8 ([as built](#2026-12-09-retention-as-built-ship-3468)). Amended 2026-12-09 by ADR 0034 ([The settings screen](#2026-12-09-the-settings-screen-adr-0034)). Amended 2026-12-09 by ADR 0036 ([the owner check and the data folder on Windows](#2026-12-09-the-owner-check-and-the-data-folder-on-windows-adr-0036)); built on Windows 2026-12-11 by SHIP-364.6 ([ADR 0036, as built](0036-windows-support-release-channels-and-publishing.md#2026-12-11-the-owner-check-on-windows-as-built-ship-3646)). The owner check covers every address of this machine and closed connections since 2026-12-26 ([SHIP-519, SHIP-516](#2026-12-26-every-connection-from-this-machine-and-closed-ones-ship-519-ship-516)). A check that can't tell says so since 2026-12-27 ([SHIP-564](#2026-12-27-a-check-that-cant-tell-says-so-ship-564)).
- **Date:** 2026-12-08
- **Task:** SHIP-346.1, the first subtask of M5 slice 2, trust and limits (SHIP-346); the format for SHIP-346.2 to SHIP-346.8 and catalog items SHIP-61, SHIP-104, SHIP-105, SHIP-107 and SHIP-201
- **Deciders:** the maintainers
- **Amends:** [ADR 0003](0003-one-local-service-per-user.md) (the boundary is the owner, checked on each connection), [ADR 0007](0007-the-web-app-packaging-and-sign-in.md) (closes its shared-machine consequence), [ADR 0023](0023-the-board-opens-without-signing-in.md) (another user on this machine is refused), [ADR 0024](0024-activity-is-a-machine-local-log.md) (retention is chosen; schema 6) and [ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md) (the per-file export limits become settings)

## Summary

A stranger can trust ShipFR not to leak or bloat what they give it. As decided:

- **Only the owner reaches the service.** Every connection from this machine is checked for the OS user at its other end; another user's is refused with `service.refused`, `reason: "owner"`, token or not (calls 2, 3).
- **The browser's private preferences are sealed** with a per-user `browser.key`, so another user's server the browser visits learns nothing from them (call 3).
- **A secret never lands in a project file unasked.** A write that would add one is refused with `content.secret`, unless it says `allow_secret`, which activity records where the write has a kind, and the result always warns. The search index masks secrets, and no ShipFR URL carries a credential (calls 4, 5).
- **Logs are private:** one funnel for every line, with secrets masked, 500 characters at most, no bodies, and parse errors reduced to their code (call 6).
- **Diagnostics are made only on request:** `shipfr diagnostics` writes one readable JSON file, redacted, for the person to read before sharing. Nothing is ever sent (call 7).
- **Limits are settings,** machine-wide in `config.json`. A write or an operation over a limit is refused with `limit.exceeded`; a read, serve or archive that skips a file over one keeps today's skip reason, with details naming the limit (calls 1, 8).
- **Retention is chosen:** how long activity is kept and what it records; evidence and finished executions removed only by a person-run `shipfr prune`; transcript paths kept out of project files by a setting (call 9).
- **Format v1 holds.** No project file gains a key or folder. `config.json` gains two keys and the data folder one file, which the current release keeps and ignores, as measured [below](#what-the-current-release-does-with-these-files).

| Part | Built by |
| --- | --- |
| The owner check, `service.refused` `owner`, `owner_check` | SHIP-346.2 |
| `browser.key`, `GET /v1/web/key`, `store.browser_key_invalid` and the sealed cookies | SHIP-346.3 |
| The secret detector, `content.secret`, `allow_secret`, `content.secret_allowed`, `content.secret_suspected`, the index's masking (index schema 12), URLs | SHIP-346.4 |
| The log funnel | SHIP-346.5 |
| `shipfr diagnostics` and `collectDiagnostics` | SHIP-346.6 |
| `limits`, `shipfr settings`, `showSettings`, `setSettings`, `settings_show`, `limit.exceeded` | SHIP-346.7 |
| `retention`, activity schema 6's prune kinds, `shipfr prune` and its journal operations, `pruneProject`, `retention.transcript_refused` | SHIP-346.8 |

## Context

The brief asks for this in sections 18.1 ("keep secrets outside project content"), 19.3 ("secure local IPC ownership"), 19.5 ("logs should help diagnose failures without exposing document bodies, tokens, private code ... A diagnostic bundle should be opt-in and reviewable"), 10.5 ("publish configurable document, asset, and operation limits"), 14.8 ("avoid indexing credentials") and 17.5 ("keep credentials out of Markdown and resource URLs"). The market research adds retention controls and a redacted diagnostic export to inspect before sharing (SHIP-201).

What main (023284cf) does today:

- **Another user on this machine can use the service.** [ADR 0023](0023-the-board-opens-without-signing-in.md) removed the browser sign-in, so a request without the token passes on the 67 browser routes (`BROWSER_ROUTES` in `packages/service/src/app.ts`: 64 methods, images, events and status) when its Host and Origin look like the service's own. Any process of another user can send them, and ADR 0023 says so. The token routes stay the user's: the token is in a 0600 file in a 0700 folder ([ADR 0003](0003-one-local-service-per-user.md)).
- **Two cookies carry private text to every port on 127.0.0.1:** `shipfr_me` (the names a person goes by) and `shipfr_recent_views` (project tags, issue refs and list filters, [ADR 0031](0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md) call 12). No credential cookie is left. [ADR 0007](0007-the-web-app-packaging-and-sign-in.md) left this case to SHIP-61.
- **ShipFR's own credentials are already user-only:** the service token in `service/service.json`, the CLI's holder tokens in `holders/` (only their digests in `runtime.sqlite`), and `review.key`. No output carries them ([ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)). Git link URLs refuse a user or password, and bound remotes are stored without them ([ADR 0016](0016-the-shipfr-home-and-repository-bindings.md), [ADR 0028](0028-git-links-are-one-markdown-file-each.md)).
- **User text is not checked.** An API key pasted into a note goes into a committed file, and `index.sqlite` indexes it and shows it in snippets.
- **Logs are free text.** `service.log` (0600, emptied at each start) gets start, stop, settle and watcher lines, and anything Node prints to stderr. MCP writes `shipfr mcp: <message>` to its client's stderr. Nothing masks or bounds a line. There is no diagnostic bundle, telemetry or license check.
- **Limits are fixed and answer in six ways:** an issue body over 1 MiB (`invalid_input`), a document write over 1 MiB (`invalid_input`, `details.reason: "too_large"`), any other project file a write would leave over 1 MiB (the content store's `io.failure`), a bulk edit over 500 (`bulk.too_many`), a request over 8 MiB (413 `invalid_input`), an import bundle over 64 MiB (`import.source_invalid`, `details.reason: "too_large"`). Reads skip instead: an issue or record file over 1 MiB is `file.unreadable`, a document over 1 MiB is skipped as `too_large`, and an image over 10 MiB or an export file over 64 MiB is skipped as `too_large`.
- **Retention is fixed:** activity keeps 90 days and 100,000 entries ([ADR 0024](0024-activity-is-a-machine-local-log.md)). Evidence and execution files are committed project files, never removed by ShipFR. "Transcript references" have no format: the nearest are an execution entry's links and an evidence record's `artifact`, which can name a path such as an agent's session log on one machine.

## Decision

### Words

- **The owner:** the OS user the service runs as.
- **A secret:** a value that matches one of the patterns [below](#the-secret-patterns), or one of ShipFR's own live credentials.
- **Settings:** the keys `limits` and `retention` in the data folder's `config.json`, beside [ADR 0022](0022-the-service-can-listen-on-the-local-network.md)'s `service`.
- **ShipFR's credential store:** the data folder's user-only files that hold a credential (call 5): `service/service.json` (its `token`), `holders/`, `review.key` and `browser.key`. ShipFR keeps no other credential, and no third party's.

### Only the owner reaches the service (SHIP-61; calls 2, 3)

**When a connection opens,** before any route runs, the service finds which OS user owns the connection's other end, once per socket (the answer is kept with the socket):

| Platform | How | Without root |
| --- | --- | --- |
| Linux | Read `/proc/net/tcp` for an IPv4 peer, `/proc/net/tcp6` for `::1` and mapped (`::ffff:`) peers. The row whose local address is the peer's address and port, and whose remote address is the service's, gives the socket owner's UID; compare it with the owner's UID | Yes: every row is readable |
| macOS | Run `lsof -nP -a -u <owner uid> -iTCP@<peer address>:<peer port>` and look for a row whose local end is the peer's address and port | Yes: lsof shows only the owner's own processes, so another user's socket is not found |
| Windows | Node can't read a socket's owner | Not checked (call 2) |

- **Which connections:** those from loopback (127/8, `::1`, `::ffff:127.x`) and, with network listening on, from this machine's own addresses (`machineAddresses()`), since a local user can connect through the LAN address too. A peer on another machine keeps [ADR 0022](0022-the-service-can-listen-on-the-local-network.md)'s rules: network listening is the person's opt-in to their network.
- **Refused:** `403 service.refused`, `details.reason: "owner"`, message `This ShipFR belongs to another user on this machine.`, hint `Run your own: shipfr service start.`. It applies to token and browser requests alike, before the token is judged, and to `/`, the web app's pages and assets too.
- **Fails closed** on Linux and macOS: an unreadable `/proc` file, no matching row (the connection closed first), lsof missing, failing or taking more than 2 s each refuse that connection with `reason: "owner"` (`owner_unchecked` [since 2026-12-27](#2026-12-27-a-check-that-cant-tell-says-so-ship-564)) and log one line per cause (`owner check failed: <cause>`, never the peer's process).
- **The owner's UID** is read once in `apps/shipfr/src/bin.ts` (the only file that reads `process`) and passed to the service as `ownerUid` in `RunServiceOptions` (`packages/service/src/run.ts`) and `ServiceAppOptions` (`packages/service/src/app.ts`), beside today's `user`; the service and the store never call `process.getuid()` themselves. Tests pass another UID.
- **Windows** serves as today (call 2-A) until slice 5 (SHIP-197) tests Windows: `bin.ts` passes no UID there.
- **What it shows:** `ServiceStatus` gains `owner_check`: `"enforced"`, `"unavailable"` (Windows) or null when the service isn't running. `shipfr service status` prints `Owner check  enforced` (or `unavailable: another user on this machine can reach this service`), and diagnostics carries it. `RefusedReason` gains `"owner"`.

### The browser's private preferences are sealed (call 3)

- **`browser.key`** in the data folder: 32 random bytes, mode 0600, made with the first request for it (written and flushed under a temporary name, then linked to its own, as `review.key` is). A file that isn't a regular file of 32 bytes owned by the user is never used or replaced: the page then keeps its two preferences in memory only and says so once.
- **`GET /v1/web/key`** answers `{ ok: true, data: { key } }` (base64url) with `Cache-Control: no-store`. It is on the browser list (the owner check guards it), and a token call may use it too. The page keeps the key in memory only.
- **A damaged key:** when `browser.key` is there but isn't a regular file of 32 bytes owned by the user, or can't be read or made, the route answers `503` with **`store.browser_key_invalid`** (`store_unavailable`), `details: { reason }`, one of `not_a_file`, `wrong_size`, `not_owned` or `unreadable`, and the hint to remove the file so the next request makes a new one. The file is never repaired or replaced.
- **Two cookies change name and hold sealed values:** `shipfr_me_sealed` and `shipfr_recent_views_sealed`. A value is `v1.<iv>.<ciphertext>`, each base64url: AES-256-GCM with a 12-byte random IV, the cookie's name as additional data (a value moved to another cookie doesn't open). The attributes stay `Path=/; Max-Age=34560000; SameSite=Strict`.
- **The first load of the new build** reads `shipfr_me` and `shipfr_recent_views` if present, seals them under the new names and clears the old ones. A sealed value that doesn't open (another key, damaged, another version) reads as absent and is cleared.
- **The recent views' budget** drops from 3,072 to 2,800 bytes before sealing (`MAX_RECENT_BYTES`), so the sealed cookie stays under 4,000 bytes; older lists go first, as today.
- **Plain cookies stay plain:** `shipfr_theme` (`public/theme.js` reads it before the first paint), `shipfr_issues_layout`, `shipfr_sidebar`, `shipfr_detail_width` and `shipfr_issue_view` say nothing private.
- **A backup leaves `browser.key` out** ([ADR 0032](0032-backup-restore-and-format-upgrades.md#kept-and-left-out), `left_out: browser_key`): losing it only resets the two preferences.

### Secrets stay out (SHIP-104; calls 4, 5)

#### The secret patterns

One detector in core (`packages/core/src/secrets.ts`, no `node:*`), high-confidence formats only, each with a stable name:

| Name | Shape |
| --- | --- |
| `private_key` | `-----BEGIN [A-Z ]*PRIVATE KEY-----` |
| `aws_access_key` | `AKIA` or `ASIA` and 16 of `A-Z0-9` |
| `github_token` | `ghp_`, `gho_`, `ghu_`, `ghs_` or `ghr_` and 36 of `A-Za-z0-9`; `github_pat_` and 82 of `A-Za-z0-9_` |
| `gitlab_token` | `glpat-` and 20 of `A-Za-z0-9_-` |
| `slack_token` | `xoxa-`, `xoxb-`, `xoxp-`, `xoxr-` or `xoxs-` and 10 or more of `A-Za-z0-9-` |
| `stripe_key` | `sk_live_` or `rk_live_` and 24 or more of `A-Za-z0-9` |
| `anthropic_key` | `sk-ant-` and 32 or more of `A-Za-z0-9_-` |
| `openai_key` | `sk-proj-` and 32 or more of `A-Za-z0-9_-`, or `sk-` and 48 of `A-Za-z0-9` |
| `npm_token` | `npm_` and 36 of `A-Za-z0-9` |
| `google_api_key` | `AIza` and 35 of `A-Za-z0-9_-` |
| `jwt` | three base64url parts joined by dots, the first starting `eyJ`, each at least 10 characters |
| `shipfr_credential` | the running service's token, or a holder token the request carried (passed in by the caller) |

- Each match must stand alone: not preceded or followed by a character of its own set, so a longer word that contains a prefix doesn't match.
- The detector answers the pattern's name, the line and the column, never the value. There is no entropy guessing: hashes, UUIDs and commit IDs never match. A placeholder such as `ghp_<token>` doesn't match, and the guide says to write examples that way.
- The set changes only by a dated section in this record; each added pattern is checked against the repository's docs and fixtures and the 19.7 bench project first.

#### Project files (call 4-A)

- **Every write that puts text in a project file is checked:** issue create and edit (title, body, labels, every text field), project edits (the descriptor's name and overview), sections and notes, comments, documents (create, update, append), execution entries, evidence, reviews, requests and their answers, Git link notes, release notes, epics, cycles, milestones, views, and imports. The detector runs over the file as the write would leave it.
- **Only a new secret refuses.** A match the file didn't hold before the write refuses it with `content.secret` (`validation_failed`, 422), `details: { path, field, pattern, line }` (never the value), message `ATL-42's body would hold a secret (github_token, line 12), so nothing was written.`, hint `Remove it, or send the write again with allow_secret if it is meant to be there.`. A secret the file already held (added outside ShipFR) doesn't block an unrelated edit, and stays warned.
- **`allow_secret`:** every such API input gains the optional boolean `allow_secret`; the CLI's `--allow-secret`, MCP's `allow_secret` argument on each writing tool, and the web's dialog (`This looks like a secret (GitHub token). Save it anyway?`, then the same write with `allow_secret`). Every allowed write's result carries the warning **`content.secret_allowed`** (`details: { path, field, pattern, line }`), so its caller always sees it.
- **Activity records it where the write has a kind.** An allowed write's activity entry has `allow_secret: true` (activity schema 6, [below](#activity-schema-6)) for the writes [ADR 0024](0024-activity-is-a-machine-local-log.md) already records: issue creates, edits, moves and renames, project edits, comments, Git links, reviews, evidence, document saves, and an execution's start and end. The exceptions have no activity kind today and get none here: execution progress and handoff entries, requests and their answers, epics, cycles, milestones, views, releases and their notes, and imports. Nothing is recorded either when `activity_days` is 0 or `activity_kinds` leaves the kind out. Why not add kinds: eight new kinds would widen ADR 0024's log for one flag, while the result's warning already tells the caller every time; a later slice that records those writes records the flag with them.
- **Imports** check every file they would write; a match refuses the whole import before anything is written and lists each file, unless `--allow-secret`.
- **Nothing is written on a refusal,** so the file keeps its bytes and revision.

#### Files changed outside ShipFR

Validation warns **`content.secret_suspected`** (a diagnostic of severity `warning`) on a project file that holds a match: `details: { path, pattern, line }`, never the value. It shows where diagnostics show today (`project show`, `issue show`, the web's issue page and the watcher's change). The file is never changed.

#### The search index

Every text column the index stores (`put()` in `packages/store/src/index-store.ts`) has every match replaced by `•` repeated to the same length, so heading positions stay true, a search for the secret finds nothing, and no snippet or title shows it:

- `entries`: `title`, `head` (the body's first characters, for an exact hit), `headings` (their text, inside the JSON), `labels_fold`, `assignee`, `assignee_fold` and `actor`;
- `texts` (the full-text table): `ref`, `title`, `labels`, `headings` and `body`;
- `links`: `path` (a body link's target can carry a key in its query).

The entry is masked once, before any column is written, so every column agrees. **Index schema 12:** an index of schema 11 or older is emptied and built again on first use, as [ADR 0011](0011-search-through-a-rebuildable-index.md) does for every schema change.

#### URLs

- The service never reads a credential from a URL: a request with `token`, `access_token` or `key` in its query string is refused (`401 service.refused`, `reason: "token"`), whatever else it carries.
- No URL ShipFR makes carries a credential: `shipfr open`, `WebOpen.url` and `network_urls`, `shipfr service status`, the MCP setup snippets and the event stream's address.
- Git link URLs keep refusing a user or password, and remotes keep being stored without them; both get planted-secret tests.

#### The credential store (call 5-A)

No new store. ShipFR's credential store is the data folder's user-only files [named above](#words), each 0600 in a 0700 folder. Diagnostics reports each one's presence, mode and owner, never its content. A later feature that holds a credential adds its file under the same rules and amends this list.

### Private logs (SHIP-105; call 6)

- **One funnel, `logLine(code, message)`,** for every line ShipFR logs: `service.log` (the service's start, stop, settle, watcher and activity lines), and MCP's lines to its client's stderr. It:
  - masks every secret (the patterns, the service token, any holder token the process holds) with `[redacted:<pattern>]`;
  - keeps one line: newlines and control characters are escaped;
  - keeps at most 500 characters of the message, then `…`;
  - never takes a request or response body, a document's text, a context pack or a search query: callers pass a code and a short message.
- **Parse errors lose their message:** a YAML, Markdown or JSON parser's message can quote the file, so its log line is the file's project-relative path, the diagnostic code and the error's class (`watch: .shipfr/issues/ATL-42-x.md: validation.frontmatter (YAMLParseError)`).
- **Uncaught errors** in the service go through the funnel: `apps/shipfr/src/bin.ts` (the only file that reads `process`) handles `uncaughtException` and `unhandledRejection` by logging the error's class, code and redacted message and the stack's file and line frames, then exits as Node would.
- **`service.log` stays** 0600 and emptied at each start; no line is ever kept elsewhere.
- **No telemetry, no analytics, no license check,** in any client. ShipFR makes no outbound request (the repository's rule, now recorded here).

### Diagnostics on request (SHIP-105, SHIP-201; call 7)

`shipfr diagnostics [--output <file> | --output -]` is the only thing that makes a bundle.

- **Where:** by default `shipfr-diagnostics-<UTC time as 20261208T104500Z>.json` in the current folder, created exclusively at mode 0600; an existing file is `diagnostics.exists` (`conflict`, 409) and is left alone. `--output -` writes it to standard output.
- **What it prints:** each section with a one-line summary, then `Nothing was sent. Read it before you share it: <path>`. `--json` gives the usual envelope with `data: { path, sections, redactions }`.
- **Through:** `ShipfrApi.collectDiagnostics()` (`POST /v1/collectDiagnostics`, token only, not a browser route), assembled in core over ports, so in-process and through the service give the same bundle. No MCP tool (call 7-A).
- **The file** is one pretty-printed JSON object:

| Key | Holds |
| --- | --- |
| `format` | `"shipfr-diagnostics"` |
| `version` | `1` |
| `created_at` | when it was made |
| `shipfr` | version, Node version, platform, arch, install kind (`package` or `checkout`) |
| `settings` | `service`, `limits` and `retention` as `config.json` gives them, with their defaults filled in |
| `data_folder` | each known file's presence, size, mode and whether the user owns it; the schema versions of `runtime.sqlite`, `index.sqlite` and `activity.sqlite`; the credential files' mode and owner only |
| `service` | running, version, port, network, `owner_check`, uptime |
| `projects` | one per registered project: key, UID, `schema_version`, archived, the count of each record kind, the diagnostic codes with counts and project-relative file names, the number of mounts, the index state |
| `log` | the last 200 lines of `service.log`, through the funnel again |
| `redactions` | how many values were masked, by pattern name |

- **Left out:** bodies, titles, labels, comments, document text, actor, agent and person names, tokens and keys, and absolute paths: the home becomes `~`, a project's folder `<KEY>`, a path outside both `<path>`. A last pass runs the detector over the whole text before it is written.

### Size limits (SHIP-107; calls 1, 8)

#### The settings

`config.json` gains `limits`, an object whose keys are each optional (absent is the default):

```json
{ "schema_version": 1, "projects": [], "limits": { "document_bytes": 2097152, "bulk_items": 200 } }
```

| Key | Default | Lowest | Highest | Covers (replacing) |
| --- | --- | --- | --- | --- |
| `document_bytes` | 1,048,576 (1 MiB) | 4,096 | 16,777,216 | any Markdown file ShipFR writes or reads: issues, documents, comments, execution, evidence, review, request, Git link, planning and view files, and section text (`MAX_BODY_BYTES`, `MAX_DOCUMENT_BYTES`, `MAX_TEXT_BYTES`, the content store's `MAX_FILE_BYTES`, the Backlog.md reader's `MAX_FILE_BYTES`) |
| `image_bytes` | 10,485,760 (10 MiB) | 65,536 | 268,435,456 | an image served (`GET /v1/image`, `showImage`) or archived (`MAX_IMAGE_BYTES`) |
| `asset_bytes` | 67,108,864 (64 MiB) | 65,536 | 1,073,741,824 | any other file archived (`EXPORT_FILE_MAX_BYTES`) |
| `request_bytes` | 8,388,608 (8 MiB) | 65,536 | 67,108,864 | one HTTP request body (`MAX_REQUEST_BYTES`), read when the service starts |
| `bulk_items` | 500 | 1 | 5,000 | issues in one bulk edit (`BULK_MAX_ITEMS`) |
| `import_bytes` | 67,108,864 (64 MiB) | 65,536 | 1,073,741,824 | an import bundle file (`BUNDLE_MAX_BYTES`) |

- Every value is a whole number within its bounds. Anything else (a `limits` that isn't an object, a value out of range or not a whole number) makes the registry `store.registry_invalid`, as a bad `service` does. Keys inside `limits` this version doesn't know are kept.
- A limit set back to its default is removed, and `limits` with it once empty, so a default registry is as before.
- **Fixed, not settings:** the image side (16,384 px), the zip format's ceilings (65,535 entries and 4 GiB, `export.too_large`), the search query (500 characters), the context pack's row limits and the CLI's JSON input (4 MiB, or four times `document_bytes` when that is larger). They are format or safety ceilings.

#### The refusal (call 8-A)

- **One code, `limit.exceeded`** (`validation_failed`, 422; 413 for a request body), `details: { limit, max, size, path? }` (`limit` is the setting's name, `size` what was asked), message `ATL-42's body would be 1,310,720 bytes, more than document_bytes (1,048,576), so nothing was written.`, hint `Raise it with shipfr settings set limits.document_bytes <size>.`.
- **It replaces,** for writes and operations: `bulk.too_many` (`bulk_items`), the issue body's and the document write's `invalid_input` (`document_bytes`), the content store's `io.failure` for a file a write would leave too large (`document_bytes`), the 413's `invalid_input` (`request_bytes`) and the import bundle's `import.source_invalid` with `details.reason: "too_large"` (`import_bytes`, at `packages/core/src/import-bundle.ts:760`). `export.too_large` stays, for the zip ceilings only.
- **A write never grows a file past the limit.** Any write whose file would be larger than `document_bytes` is refused with `limit.exceeded` and writes nothing.
- **Reads keep today's behaviour; only the threshold becomes the setting.** Per kind, a file larger than `document_bytes`:

  | Kind | What a read does over the limit (as today at 1 MiB) |
  | --- | --- |
  | Issue files | Not read: listed as an invalid file with the error `file.unreadable` ("it is larger than ... bytes"), never written |
  | Documents | Skipped as `too_large` (`DocumentRefusal`): `doc list` reports it skipped, `doc show` refuses it, the context pack and an issue's `documents` say `too_large`, the link report says the target is too large (`docs.ts`, `context.ts`, `link-problems.ts`) |
  | Comments | Not read: `file.unreadable` on that comment, the rest shown |
  | The rest (execution, evidence, review, request, Git link, control, milestone and planning files, views) | Not read: `file.unreadable` on that file, as for comments |

  The skipped answer's details gain `limit: "document_bytes"` and `max`, and its message names the setting. Lowering the limit below a file's size hides that file the same way until the limit is raised or the file shrinks; nothing on disk changes.
- **Images and assets are only read, served and archived,** never written, so they never answer `limit.exceeded`: over `image_bytes` an image keeps `not_found.image` with `details.reason: "too_large"`, and over `image_bytes` or `asset_bytes` a file keeps its export skip reason `too_large`. Both gain `limit` (`image_bytes` or `asset_bytes`) and `max` in their details (`ExportSkipped` gains the two fields).

#### The commands

- **`shipfr settings show`** prints each limit and retention setting with its value and whether it is the default.
- **`shipfr settings set <name> <value>`** and **`shipfr settings unset <name>`**, where `<name>` is `limits.<key>` or `retention.<key>`, write under the registry lock with every other key kept (command `settings.set`, `data`: `previous`, `settings`, `restart_needed`, which is true only for `limits.request_bytes` while a service runs, with the warning `service.restart_needed`). A size takes bytes or a unit: `2MiB`, `512KiB`, `1GiB`. A value out of bounds is `invalid_input` naming the bounds, and nothing is written.
- **HTTP:** `showSettings` and `setSettings` (`POST /v1/showSettings`, `/v1/setSettings`), token only.
- **MCP:** `settings_show`, read-only (72 tools). Nothing in MCP changes a setting, so an agent can't raise its own limits.
- **The web** gets no settings page in this slice; a refusal there shows the message and hint.

### Retention (SHIP-201; call 9)

#### The settings

`config.json` gains `retention`, each key optional:

| Key | Default | Values | What it chooses |
| --- | --- | --- | --- |
| `activity_days` | 90 | 0 to 3,650 | how long activity is kept; 0 turns recording off |
| `activity_entries` | 100,000 | 1,000 to 1,000,000 | the most entries kept |
| `activity_kinds` | every kind | a list of `ActivityKind` names | which kinds are recorded |
| `evidence_days` | absent: kept for ever | 1 to 36,500 | the default age for `shipfr prune --evidence` |
| `executions_days` | absent: kept for ever | 1 to 36,500 | the default age for `shipfr prune --executions` |
| `transcripts` | `"keep"` | `"keep"` or `"refuse"` | whether a write may put a transcript reference in a project file |

A bad value is `store.registry_invalid`; unknown keys inside `retention` are kept; a default is removed, and `retention` once empty.

#### Activity schema 6

- `ACTIVITY_RETENTION_DAYS` and `ACTIVITY_MAX_ENTRIES` become the defaults. Pruning keeps today's rule (as it records, at most once an hour) with the chosen values; a lowered value prunes at the next record.
- **Off (`activity_days: 0`)** records nothing and keeps the file as it is. `listActivity`'s `retention` gains `recording: boolean` and `kinds` (null for all), beside `days` and `entries`, and the views and `shipfr activity` say `Activity is off on this machine` or which kinds are left out.
- **Schema 6** adds the column `allow_secret` (0 or 1) and two kinds, `evidence.removed` and `execution.removed` (what `prune` removed, with the file's ID and path). The first write migrates a log of schema 1 to 5 in one transaction; a read never does.

#### `shipfr prune`

`shipfr prune [--project <ref>] [--evidence] [--executions] [--older-than <days>] [--dry-run] [--yes]` removes project files only when a person runs it. Without `--evidence` or `--executions` it does both; `--older-than` defaults to the setting, and with neither it refuses with `invalid_input`.

- **What goes:**
  - an evidence file created more than N days ago, whose issue is in a `done` or `canceled` category state, or that is stale ([ADR 0026](0026-completion-contracts-plan-revisions-reviews-and-evidence.md));
  - an execution file whose last entry is `Ended` more than N days ago, whose issue is in a `done` or `canceled` category state and which has no live claim or attempt in `runtime.sqlite`.
- **What never goes:** reviews (approvals and overrides are the audit record), comments, requests, Git links, controls, issues and documents.
- **How:** it lists each file with its ID, issue, age and SHA-256, asks at a terminal (`--yes` without one, `--dry-run` to only list), then removes each under the project's lock, only if its bytes still have the listed digest, checked before and after it is moved aside (the journal, below), so an edit made outside ShipFR's lock in between is never deleted. A file that changed is skipped with `conflict.stale_revision` in its result line and the rest go on. Each removal is one activity entry. The result has a line per file (`removed`, `changed`, `gone`) and exits 1 if any was skipped.
- **The journal** ([the write journal](../../packages/store/docs/data-folder.md#the-write-journal)) gains two operations, `evidence.remove` and `execution.remove`, one entry per file. The entry holds the file's project-relative path (`.shipfr/evidence/ATL-42-ev3.md`), the revision it expects (the listed digest), no new revision (the file is to be gone), and one temporary name in the same folder. A removal, under the project lock:

  1. reads the file and compares its digest with the listed one (a mismatch: `changed`, nothing recorded);
  2. records the entry;
  3. renames the file to its temporary name `.<name>.<pid>.<8 hex>.tmp` (atomic);
  4. hashes the temporary file. When the digest differs (an edit outside ShipFR's lock landed between steps 1 and 3), it renames the file back to its name if that is still free (else leaves it under the temporary name), deletes the entry and answers `changed`. Nothing is deleted;
  5. deletes the temporary file, then the entry, then records the activity entry (`evidence.removed` or `execution.removed`).

  Settling reads the file's name and the temporary name:

  | It finds | So the removal | ShipFR |
  | --- | --- | --- |
  | No file at the name; the temporary file with the expected revision, or no temporary file | Landed | Rolls forward: deletes the temporary file if there, then the entry |
  | The file at the name with the expected revision, no temporary file | Never landed | Rolls back: deletes the entry; the next `prune` lists the file again |
  | No file at the name; a temporary file of another revision | Moved aside, then changed: never to be deleted | Deletes the entry and keeps the temporary file (never deleted, since its revision was never listed); the service log and `shipfr diagnostics` name it, so a person can rename it back |
  | The file at the name with another revision (made again or edited); or the file at the name with the expected revision and the temporary file there too (for example restored with `git checkout` after the rename) | Can't be told | Leaves both as they are and marks the entry `blocked` with the revisions it found |

  - **Roll forward writes no activity entry,** as settling never publishes or records anything for any write (the write journal's rule). A removal killed between step 5's deletes and its activity entry therefore has none; the file is gone, and the next `prune` doesn't list it.
  - **A blocked removal** blocks only removals of that file (`conflict.write_interrupted`, naming it); a `prune` whose list read the file as it is now (its current digest in `expected`) clears it. Other writes to the project and its issues are unaffected.
  - Settling deletes only that entry's own temporary file, and only when its revision is the expected one.
- **HTTP** `pruneProject` (token only; `dry_run`, `evidence`, `executions`, `older_than_days`, and `expected`, the list of path and digest pairs from the dry run). No MCP tool and no browser route.
- Removing an evidence file of a done issue never reopens it or changes its state; the Done gate is judged only when an issue moves.

#### Transcript references

A **transcript reference** is a link in an execution entry (`links`) or an evidence record's `artifact` that names a place outside the project: an absolute path, a `~/` path or a `file:` URL. With `transcripts: "refuse"`, a write that would put one in a project file is refused with **`retention.transcript_refused`** (`validation_failed`), `details: { field, index }`, never the value, and nothing is written. With `"keep"` (the default) it is written as today. An `https:` URL is never a transcript reference.

### Error and diagnostic codes at a glance

| Code | Kind | Category | Where |
| --- | --- | --- | --- |
| `service.refused`, `reason: "owner"` | error | `store_unavailable`, answered 403 | another user's connection; an owner check that failed is `owner_unchecked` [since 2026-12-27](#2026-12-27-a-check-that-cant-tell-says-so-ship-564) |
| `content.secret` | error | `validation_failed` | a write that would add a secret |
| `content.secret_suspected` | warning | | a project file that holds a secret |
| `limit.exceeded` | error | `validation_failed` (413 for a request body) | a write, input or operation over a limit |
| `content.secret_allowed` | warning | | a write that added a secret with `allow_secret` |
| `store.browser_key_invalid` | error | `store_unavailable` | `GET /v1/web/key` with a damaged `browser.key` |
| `diagnostics.exists` | error | `conflict` | the bundle's file is already there |
| `retention.transcript_refused` | error | `validation_failed` | a transcript reference under `transcripts: "refuse"` |
| `bulk.too_many` | removed | | now `limit.exceeded` with `limit: "bulk_items"` |
| `import.source_invalid`, `reason: "too_large"` | replaced | | now `limit.exceeded` with `limit: "import_bytes"`; the code stays for every other unreadable source |

### Files and keys at a glance

| What | Where | Mode | New in |
| --- | --- | --- | --- |
| `limits` | `config.json`, top level | as the file | SHIP-346.7 |
| `retention` | `config.json`, top level | as the file | SHIP-346.8 |
| `browser.key` | the data folder | 0600 | SHIP-346.3 |
| `shipfr-diagnostics-<time>.json` | where the person runs it | 0600 | SHIP-346.6 |
| `index.sqlite` schema 12 | the data folder | as today | SHIP-346.4 |
| `activity.sqlite` schema 6 | the data folder | as today | SHIP-346.4 (`allow_secret`); its prune kinds SHIP-346.8 |
| `shipfr_me_sealed`, `shipfr_recent_views_sealed`, `shipfr_open_in_sealed`, `shipfr_prompt_sealed` | the browser's cookies | | SHIP-346.3, SHIP-418, SHIP-420 |

| Route, command or tool | Reach |
| --- | --- |
| `GET /v1/web/key` | browser and token |
| `POST /v1/collectDiagnostics`, `/v1/showSettings`, `/v1/setSettings`, `/v1/pruneProject` | token only |
| `shipfr diagnostics`, `shipfr settings show`, `set` and `unset`, `shipfr prune` | CLI |
| `settings_show` | MCP (72 tools) |
| `allow_secret` | every API input, CLI command (`--allow-secret`) and MCP tool that writes text to a project file |

### Versioning: format v1 holds

No project file gains a key or a folder, so `schema_version` stays 1 in every project. `config.json` keeps `schema_version: 1`: its unknown keys have been kept since it was introduced ([data folder](../../packages/store/docs/data-folder.md#the-registry-configjson)), as [ADR 0022](0022-the-service-can-listen-on-the-local-network.md) relied on for `service`. The two SQLite files raise their own `user_version`, by their own rules.

### What the current release does with these files

Measured on 2026-12-08 with v0.12.0-pre.1, installed, in a temporary HOME and `SHIPFR_HOME`, on Linux:

- With `limits` and `retention` written into `config.json` and `browser.key` (32 bytes, 0600) in the data folder: `issue list`, `issue create`, `search`, `service start` and `service stop` worked as before.
- `shipfr service set --port 4745` rewrote `config.json` and kept `limits` and `retention` unchanged beside the new `service`.
- `browser.key` was neither read nor changed (its SHA-256 was the same after).

What follows from the code, not measured:

- The current release ignores the limits and retention: it writes up to its own fixed limits and prunes activity at 90 days and 100,000 entries until this build has migrated the log to schema 6. After that it finds a newer schema and leaves the log alone (activity shows as unavailable there).
- It finds an index of schema 12 newer and reads the files instead; its own rebuild replaces the index and puts unmasked text back, which this build masks again by rebuilding on its next use.
- Its web app doesn't read the sealed cookies (new names), so My work and the recent lists start empty there.

## Amendment to ADR 0003: the owner, checked

ADR 0003 met SHIP-61 with the 0600 token file. [ADR 0023](0023-the-board-opens-without-signing-in.md) let requests without the token in, so the boundary is now also checked on each connection: [only the owner reaches the service](#only-the-owner-reaches-the-service-ship-61-calls-2-3). The token file stays as it was.

## Amendment to ADR 0007: the cookie case

ADR 0007's consequence, "on a shared machine, another user's process could receive it; SHIP-61 keeps that case", is closed: no cookie holds a credential since ADR 0023, and the two cookies with private text [are sealed](#the-browsers-private-preferences-are-sealed-call-3).

## Amendment to ADR 0023: another user on this machine

ADR 0023's consequence "On this machine, it is any other user account" no longer holds on Linux and macOS: [the owner check](#only-the-owner-reaches-the-service-ship-61-calls-2-3) refuses another user's connections. With network listening on, everyone on the local network still reaches the board, as ADR 0023 says. Windows is unchanged until slice 5.

## Amendment to ADR 0024: retention is chosen

The 90 days and 100,000 entries become defaults, recording can be narrowed or turned off, and schema 6 adds `allow_secret` and the `prune` kinds: [retention](#retention-ship-201-call-9).

## Amendment to ADR 0025: export limits are settings

`MAX_IMAGE_BYTES` and `EXPORT_FILE_MAX_BYTES` become the defaults of `limits.image_bytes` and `limits.asset_bytes`; a file over them is still left out of the archive with its reason. The zip ceilings and `export.too_large` don't change: [size limits](#size-limits-ship-107-calls-1-8).

## Calls

| # | Call | Chosen |
| --- | --- | --- |
| 1 | Where limits and retention are set | A: machine-wide in `config.json`. B, per project in the descriptor, would edit a committed file and let a cloned project raise this machine's limits; C, both, doubles the tests |
| 2 | Where a connection's owner can't be read (Windows) | A: fail closed on Linux and macOS; Windows serves as today and says `owner_check: unavailable`, until slice 5. B refused every Windows browser; C added a second sign-in model for Windows |
| 3 | The browser's private cookies | C: sealed with `browser.key`. A, `localStorage`, loses them at each new port; B left them readable to any server on 127.0.0.1 |
| 4 | A secret in text written to a project file | A: refused with `content.secret`, allowed with `allow_secret` and recorded, warned when added outside ShipFR, masked in the index. B wrote it with a warning; C guarded only ShipFR's own credentials |
| 5 | The separate credential store | A: the data folder's user-only files are it. B, a `credentials/` store now, would be unused; C, the OS keychain, breaks [ADR 0002](0002-ship-shipfr-as-one-bundled-file.md)'s single bundle |
| 6 | How much a log line says | A: a code, a class and a redacted message of at most 500 characters; parse errors lose their message. B kept full messages, which can quote a private file |
| 7 | The diagnostics bundle | A: one JSON file, the CLI and its HTTP method only. B, a zip, is harder to read in place; C, an MCP tool, gives agents machine details they don't need |
| 8 | The limits' error code | A: one `limit.exceeded`; `export.too_large` stays for the zip ceilings. B kept four codes for one idea |
| 9 | What retention may remove | A: activity settings, a person-run `prune` with a dry run and per-file checks, transcript paths refused by a setting. B covered evidence by documentation only; C deleted committed files on a timer |

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Check each connection's owner** | No step for the person; needs a per-platform reader | **Chosen** (call 2) |
| Bring back a browser key from `shipfr open` | Works everywhere, but a bookmark or a new browser is signed out again, which decision-62 removed | Rejected |
| A Unix socket for the CLI and MCP | Socket permissions as the boundary, but the browser can't use it, and it was the open case | Rejected, as in ADR 0003 |
| A firewall rule by UID (`iptables -m owner`) | Exact, but needs root and only sees outgoing packets | Rejected |
| Entropy scanning for secrets | Finds unknown formats, and refuses hashes, UUIDs and commit IDs | Rejected (call 4) |
| Redact secrets in the file instead of refusing | Nothing refused, but ShipFR would write something other than what it was given | Rejected: a write is what was asked, or nothing |
| A zip diagnostics bundle with the full log | More to debug with, less to read before sharing | Rejected (call 7) |
| Limits per project in the descriptor | Travel with the project, but a clone could raise them | Rejected (call 1) |
| Automatic pruning of evidence and executions | No command to run, but committed files vanish on their own | Rejected (call 9) |

## Consequences

- On Linux and macOS another user on the same machine can't read, change or follow a person's projects through their service, and learns nothing from their browser's cookies. A shared Windows machine isn't protected yet, and `service status` says so.
- Every new connection costs one owner lookup: one read of `/proc/net/tcp` on Linux, one `lsof` (tens of milliseconds) on macOS. Browsers keep connections alive, so it is paid rarely; SHIP-346.2 measures it with 5,000 sockets.
- An agent that pastes a credential into a note is stopped and told why; it removes it or resends with `allow_secret`, which activity shows. A secret added by hand stays in the file, warned and masked in search.
- `bulk.too_many`, the size refusals' `invalid_input`, the content store's size `io.failure` and the import bundle's size `import.source_invalid` become `limit.exceeded`: a client that branched on them changes. Their HTTP status changes too: `bulk.too_many` and the size `invalid_input` refusals go from 400 to 422, and the content store's refusal from 500 to 422; the request body keeps 413 and the import keeps 422. Pre-1.0; SHIP-346.7's CHANGELOG line states the codes and the 400 to 422 change.
- The first use of this build rebuilds every project's index once (schema 12) and migrates activity to schema 6 on its first record.
- Evidence and finished executions stay until a person prunes them; Git keeps the history of what was pruned.
- Telemetry, analytics and license checks stay out of ShipFR; adding any would need a new record and the founder.

## 2026-12-08: The owner check, as built (SHIP-346.2)

Built as [decided](#only-the-owner-reaches-the-service-ship-61-calls-2-3), in `packages/service/src/owner.ts`:

- **Linux** (`procOwnerCheck`) reads `/proc/net/tcp` for an IPv4 peer and then `tcp6`, where an IPv4 client on an IPv6 socket appears as `::ffff:a.b.c.d`; an IPv6 peer (`::1`) only `tcp6`. A missing `tcp6` (IPv6 off) is skipped. Each 32-bit word of an address is printed in host byte order, so the needle is built for the machine's `endianness()`.
  The row is found by one string search for ` <peer>:<port> <service>:<port> `, not a parse of every row, and a TIME_WAIT row (UID 0) of an earlier connection on the same ports is skipped.
- **macOS** (`lsofOwnerCheck`) runs `/usr/sbin/lsof -nP -a -u <uid> -iTCP@<peer>:<port> -F n` with a 2 s timeout. The service's own socket matches the filter too (its remote end is the peer), so only a socket whose local end is the peer's counts, written plainly or, for an IPv6 socket connected to an IPv4 address, mapped (`[::ffff:127.0.0.1]:51234`). Exit 0, or exit 1 with no output, without such a socket is another user's.
- **The service** (`createServiceApp`) asks once per socket and keeps the answer in a `WeakMap` keyed by the socket, so a kept-alive connection is checked once. A check that throws, or a request with no socket, fails closed like a failed lookup.
- **A reset connection:** a peer that sends a request and resets the connection at once (`SO_LINGER` 0) leaves a socket whose `remoteAddress` is undefined by the time the request is read. So `runService` keeps every connection's ends from the server's `connection` event (`createConnectionEnds`), the peer and owner checks read those, and a request whose peer is still unknown (a connection reset before the service accepted it, whose peer no system keeps, SHIP-386) is checked and refused. Review r1 found the hole: a second user created 40 projects that way. Each cause is logged once per service run, with the service log's timestamp.
- **The order:** with the network on, the peer check (`reason: "peer"`) comes first; then the owner check, before the Host, Origin and token checks, so another user learns nothing from which of those they would fail.
- **The status:** `run.ts` reports `owner_check: "enforced"` when it has a check and `"unavailable"` when not (Windows, or no UID). `service-control.ts` reports a running service of an older build, which has no `owner_check`, as `"unavailable"`, and a stopped one as null.
- **AC-4's cost:** a 5,000-row `/proc/net/tcp` written to a file and read through the same reader is set against a plain read of the file split into lines, taken just before in the same run, as medians of 41 (`packages/service/test/owner.test.ts`). The test passes when the check is under 2 ms or under twice the plain read, so a busy machine slows both alike.
- **The second user** is made without root as UID 1000 of a user namespace (`unshare --user --map-users=auto --map-groups=auto --setuid 1000 --setgid 1000`, kernel UID 101000 from `/etc/subuid`), in the same network namespace. `apps/shipfr/test/owner-second-user.test.ts` sends its requests with curl on loopback and at the network address, and is skipped, with the reason, where `unshare` or curl can't do that.

## 2026-12-08: The sealed preferences, as built (SHIP-346.3)

Built as [decided](#the-browsers-private-preferences-are-sealed-call-3):

- **The key** (`packages/store/src/browser-key.ts`, `createBrowserKey`) is made as `review.key` is: a temporary file created exclusively at 0600, written, flushed and linked to `browser.key`, then the folder synced; a link that finds one there uses it, so racing first loads agree. It is opened once with `O_NOFOLLOW` and `O_NONBLOCK`, and checked, read and set back to 0600 through that descriptor (`fstat`, `fchmod`), so a link swapped in meanwhile is never followed: a folder, a link or a FIFO is `not_a_file`, another length `wrong_size`, another owner `not_owned`, and any other failure to read or make it `unreadable`, each `store.browser_key_invalid` with `details: { path, reason }` and never replaced.
- **The route** (`GET /v1/web/key`) is on `BROWSER_ROUTES`, so it passes after the owner, Host, Origin and `Sec-Fetch-Site` checks, and every answer has `Cache-Control: no-store`, the middleware's refusals too (a middleware on the route sets it after the rest have answered). With the network setting on ([ADR 0022](0022-the-service-can-listen-on-the-local-network.md)), a browser gets the key only from a loopback peer; a browser on another machine is `401 service.refused` `token`, and a token call works anywhere. `ServiceClient.webKey()` calls it.
- **The page** (`apps/web/src/private-cookies.ts`, `src/lib/sealed.ts`) asks for the key once before the first render, waiting at most 2.5 s (a key that comes later still seals from then on, what the page holds in memory over the cookies), and imports it as a non-extractable AES-GCM key. The two values live in memory and each change is sealed in turn; before sealing, a cookie another tab changed is opened and the change applied to it, and a tab coming back into view reads the cookies again. The old plain cookies are sealed, within today's bounds, when no sealed value is there yet, and cleared either way. `shipfr_me` is bounded like the recent lists: at most 2,800 bytes before sealing (`MAX_ME_BYTES`), the first names chosen kept.
- **Memory only:** without the key (refused, not given within 2.5 s, or a failure while the cookies were opened), the page reads the old plain cookies into memory and clears them, writes none, and shows "Preferences kept for this page only" in the status bar (amber, its reason on hover), for as long as that lasts, rather than once.
- **Another data folder in the same browser:** the cookies belong to the host, not the port, so a ShipFR run with another data folder (another `SHIPFR_HOME`) on 127.0.0.1 can't open the main one's sealed cookies, reads them as absent and clears them. Its own then replace them, and the main one starts empty again.
- **One case the decision didn't name:** WebCrypto runs only in a secure context. `http://127.0.0.1` and `localhost` are secure, but a plain `http://` network address ([ADR 0022](0022-the-service-can-listen-on-the-local-network.md)) isn't, so a browser on another machine keeps the two preferences for the page only: its recent lists and names don't survive a reload there. Nothing private reaches a cookie in that case either.
- **A backup** ([ADR 0032](0032-backup-restore-and-format-upgrades.md#kept-and-left-out), SHIP-345.3) never reads `browser.key` and lists it as `left_out: browser_key` with why; `apps/shipfr/test/backup.test.ts` checks that no entry holds it, by name or in its bytes, hex, base64 or base64url, and that the file is unchanged after.
- **Tests:** `packages/store/test/browser-key.test.ts` (made at 0600, racing makers, each damaged case), `packages/service/test/web-key.test.ts` (browser and token calls, `no-store`, 503 with its reason, another user's 403, a cross-site page's 403), `apps/web/test/private-cookies.test.ts` (sealing, another key or name or version reading as absent, the 4,000-byte bound, the move from plain cookies, two tabs, memory only) and the browser test `apps/shipfr/test/web-private-cookies.test.ts`.
  Its AC-2 starts a second user's server (`unshare` as in SHIP-346.2, a Python listener on a test port of 127.0.0.1) after the owner's Chrome used the board, and finds only the two sealed names among the private cookies it receives, with no project tag, issue ref or name in any; that user's `GET /v1/web/key` is refused `owner`. The view recovery across a restart on a new port (`web-recovery.test.ts`) reads the sealed cookie with the data folder's key.

## 2026-12-08: Private logs, as built (SHIP-346.5)

Built as [decided](#private-logs-ship-105-call-6):

- **The line** is core's `logLine(code, message, { credentials, error })` (`packages/core/src/log-line.ts`): `<code>: <message>`, masked with `[redacted:<pattern>]` by SHIP-346.4's detector and the held credentials, escaped to one line (newlines, tabs, control characters, U+2028 and U+2029), then cut to 500 code points and `…`. It masks before it cuts, so a secret past the cut is never half shown, and a key's `BEGIN` line with no `END` after it is masked to the end of the message.
- **The codes** are `LOG_CODES` in contracts: `service`, `owner`, `watch`, `settle`, `activity`, `mcp` and `crash`. Producers take a `LogSink` (`(code, message, error?)`) and pass a failure's error rather than its text. So the decided `owner check failed: <cause>` reads `owner: check failed: <cause>`, and every service line has its code after the time.
- **An error** is its message, then its class and code (`(Error, EACCES)`, a `PortFailure` by its ShipFR code). A parser's error (`SyntaxError`, `YAML…`, any `…ParseError` or `…SyntaxError`) or a schema check's (`ZodError`) is only its code and class. The reconciler keeps what it caught, so the watcher logs the error, not its text. A file that doesn't parse is a diagnostic, never a log line: a malformed issue file the watcher reads logs nothing.
- **The funnel** is `apps/shipfr/src/log-funnel.ts`, made once in `bin.ts` over the process's stderr: `service` writes `<ISO time> <code>: <message>` (service.log is the background service's stderr), `mcp` writes `shipfr <code>: <message>`, and `hold` adds a credential: the token `runService` makes, MCP's claim token and the service token it reads, and each holder token the CLI reads. MCP's transport errors, which can quote what the client sent, are said by their class: a line that is JSON but not a message was a 500-character dump of the schema check, and is now `shipfr mcp: (ZodError)`.
- **A crash:** `bin.ts`'s `uncaughtException` and `unhandledRejection` handlers write one `crash` line (`uncaught exception at bin.js:120, bin.js:88: <message> (TypeError)`: the first 5 frames as `file:line` before the message, so the 500 characters keep them), then exit with 1, as Node does for both.
- **The guard:** `apps/shipfr/test/log-paths.test.ts` fails on a write to stderr, stdout or an appended file in the source of every package but the CLI (whose writes are output), outside the funnel's places in `bin.ts`, `compose.ts` and `stall-watch.ts`; Biome's `noConsole` refuses `console.`.
- **Shown by** `apps/shipfr/test/private-logs.test.ts`: requests with a planted body, code block, GitHub token, private key block and the live token (refused and allowed writes, a search, broken JSON, a wrong shape, an unknown route with the token in its query, a token-less browser call), a malformed issue file, MCP fed a line that isn't JSON, JSON that isn't a message and bad calls, and each producer handed the planted secrets; none reaches `service.log` or MCP's stderr, and no line is longer than its bound. A background service made to throw, then to reject, with all of it in the message, logs one redacted `crash` line and exits, with nothing of Node's own stack.
- **Review r1** closed what still went around the funnel:
  - **Library output:** in the service and MCP processes (`logModeOf`: `service start --foreground`, `mcp start`), `bin.ts` routes every console method (`@hono/node-server` logs a failed response with `console.error`) and Node's warnings (its own `warning` listener removed) through the funnel, as `console` and `warning` lines.
  - **The CLI's output in the service:** a failed serve's `error:` and `hint:` lines (which can carry a store's message) go through the funnel as `service` lines; the two start lines stay as printed.
  - **The guard** also catches `process["stderr"]`, `writeSync(2, …)`, `/dev/stderr`, `emitWarning`, `_rawDebug` and a file opened or streamed for appending, each shown by a self-test.
  - **A live credential** is found wherever it appears, run into other text too (`id_<token>`), in a write's check and the index as in a log: 16 or more random characters are never an ordinary word. The patterns keep the stand-alone rule.
  - **A wrapped parser error:** an error with a parser's error in its `cause` chain is said by its names only (`(PortFailure, store.registry_invalid; SyntaxError)`); the registry's and agent profiles' JSON errors carry it as their cause, and settling says a project's failure through `errorText`. A YAML diagnostic never quotes the file (`prettyErrors` is off, so there is no code frame), and it reaches no log.
  - **The crash line** takes the process's form (`shipfr crash:` under `mcp start`), is written synchronously before the exit, and never throws: an error that can't be described logs `crash: uncaught exception (the error could not be described)`.
- **Review r2:**
  - **A malformed registry or agent profiles** file's message names where the JSON broke (`is not valid JSON at line 1, column 24`), never the parser's quote of the text (`packages/store/src/json-fault.ts`).
  - **A failed serve** (`service start --foreground`, whose stderr is the log) says a thrown error through `errorText`, and names the file when that drops the message: `error: (PortFailure, store.registry_invalid; SyntaxError) in <path>`.
  - **The guard** also catches the streams taken apart from `process` under another name (`const { stderr: e } = process`, or imported from `node:process`) and `writev` to file descriptor 1 or 2.

## 2026-12-08: Diagnostics on request, as built (SHIP-346.6)

Built as [decided](#diagnostics-on-request-ship-105-ship-201-call-7):

- **The command** (`packages/cli/src/commands/diagnostics.ts`) asks `collectDiagnostics` (through the service when it runs, else in-process) and writes the file in the CLI's own process through `CliIo.writeNewFile`: a temporary file created exclusively at 0600, flushed, then linked to its name, so a file there is `diagnostics.exists` (409, exit 4) and keeps its bytes, and no half-written bundle is ever seen. The name is `created_at` to the second.
  `--output -` writes the bundle alone to standard output and the summary to standard error; with `--json` it is refused (exit 2), since the bundle is then the output.
- **Assembled in core** (`packages/core/src/diagnostics.ts`) over the optional `DiagnosticsPorts`: the app passes the version, Node, platform, architecture and install kind (`checkout` when `src/bin.ts` is beside the build), and the store's `createDiagnosticsFiles` reads the data folder without writing.
  The service section is `ServiceControl.status()` in both paths, so inside the service it is a loopback call to its own `GET /v1/service`, and a CLI in-process beside a running service sees the same answer.
- **What each section holds, beyond the table:**
  - `settings` has `readable` (false when `config.json` can't be read; the defaults are then given). `limits` and `retention` are as the file holds them, null when absent: SHIP-346.7 and SHIP-346.8 fill in their defaults when they land.
  - `data_folder` has its `path` (shortened), `exists`, 15 known entries (`DIAGNOSTICS_DATA_FILES`, each `name`, `credential`, `kind` (a link is reported, never followed), `size`, `mode` and `owned`) and `schemas`. A credential's `size` is null.
  - `service` gives `network` as true or false (whether it answers on the local network), not the addresses, and adds `stale`.
  - `projects` adds `state`. `records` counts the `*.md` files of each folder of `.shipfr/` by the folder's name, plus `documents` as the index would hold them.
    `diagnostics` come from the descriptor, its mounts and the issues (`listIssues`, reading no claim, so the runtime store isn't opened), by code with severity, count and files, never the message. Issues that can't be read are the error's code on `.shipfr/issues` (`io.failure`), and a `.shipfr/` that can't be listed is `io.failure` on `.shipfr`, so `DiagnosticsCount.code` is a diagnostic's or an error's code. Documents' and other records' own diagnostics aren't read.
  - `log` adds `present` and `omitted` (the lines before the last 200). A line in the funnel's form keeps its time and code through `logLine` again; any other line (Node's own, an older release's) is masked, escaped and bounded as a message is.
- **Masking:** every string and key of the bundle is masked with `[redacted:<pattern>]`, and the masks are counted then, before a path can hide one with the rest of its text.
  Then every string is bounded to 4,096 characters (`…` past it), settings included, before any path is looked for (review r5).
- **Paths** (`packages/core/src/diagnostics-paths.ts`, reviews r3 to r5): a path is found by where it starts, never by guessing which characters a name may hold: an absolute path (after the text's start or any mark that can't be in a name, `;`, `|`, `{` and `*` too; `//host` too), `C:\` or `C:/`, a UNC path (`\\server\share`), the home as `~/`, `~\`, `$HOME`, `${HOME}`, `$USERPROFILE`, `$env:USERPROFILE`, `%USERPROFILE%` or `%HOMEPATH%`, another user's home (`~bob/`), `./` and `../`, and a `file://` URL in any case; in a log line and a diagnostic's files also a project-relative one in any script (`.shipfr/…`, `docs/…`, `Dökümanlar/…`, `日本語/…`, a document's name alone such as `plan.md`, the file after "Look at ").
  It ends only where no name can go on: a line's end, a colon and a space, the next path, or the closing mark of a quote or bracket it was opened in that a word's character doesn't follow (an escaped `\"` in JSON's text too, and `"}`, so the text stays well-formed). A run of spaces is crossed in one step and each `://` is found once, so a text costs one pass (each slow shape a review found, 100 KB of it, costs about what 100 KB of letters does), and a log line is bounded to 500 characters of message before it is cleaned. What it takes past its real end is hidden with it, so a bundle loses words before it shows a name: `Look at docs/Bob's acme, inc.md, then run the write again.` is `Look at <folder>/<file>.md`.
  Each path is then rebuilt from what ShipFR knows of it:
  - Under a project's folder, `<KEY>`, then only `.shipfr/`, its own folders (`issues`, `milestones` and the rest), a record's ID and the fixed names stay: a record file keeps its ID and drops the rest of its name, which is made from its title (`.shipfr/issues/ATL-42-….md`); a record about an issue keeps its own ID's suffix in its own folder (`ATL-7-c1`, `-ev3`, `-e3`, `-r1`, `-q1`, `-q1-resolution`), and one in a folder of its issue's ID its short ID (`comments/ATL-7/c-3.md`); `project.md`, a preset workflow's file, `AGENTS.md`, `CHANGELOG.md` and `README.md` stay. An issue's ID must use a registered key (`ATL-42`, `ATL-42.3`) and a milestone's, an epic's, a cycle's, a release's, a view's or a request's its folder's series (`m-4`, `epic-3`, `req-4`), so a renamed `acme-2024-notes.md` isn't taken for one.
    Every other folder is `<folder>` and every other file `<file>.<ext>`: `docs/acme-layoffs/plan.md` is `<folder>/<folder>/<file>.md`.
    An extension is shown, lower-cased, only when it is the last one and a kind of file (`md`, `ts`, `png`, `pdf`, `docx`, `mp4`, `tar.gz`, `sqlite` and the rest of `EXTENSIONS`), so text after a dot is never shown: `Bob.Smith notes.md` is `<file>.md`, `x.AcmeCorp` is `<file>` (a file whose extension isn't listed), `ATL-42.acme.md` is `ATL-42-….md`.
  - Under the home and not a project's: `~/<path>`, with no folder (decided in review r3: privacy first); the home itself is `~`. A path written from `~` or the home's variables is read as under the home, so it is shown the same way.
  - The data folder keeps its place (`~/.local/share/shipfr`, or `<path>` outside the home) and its own files' names (`runtime.sqlite-wal`), through both passes; any other name in it, a backup's say, is hidden.
  - Any other path is `<path>`, a UNC path and another user's home too; a `file://` URL is `file://` and its path as shown.
  - A web address keeps only its scheme and host, never a user, a path, a query or a fragment (`https://github.com/<path>`, decided in review r5: a git link can name a private repository). An API route (`/v1/…`) stays, the service's own address's too.
  Cleaning again changes nothing, in the bundle's order (a log line's and a diagnostic's files' relative pass, then the absolute pass over every string).
  **Known limit:** a relative path whose first part holds a space, outside "Look at", shows the words before the part's last space: a document's name alone (`watch: acme plan.md` is `watch: acme <file>.md`) or a first folder (`watch: Acme Corp/notes.md` is `watch: Acme <folder>/<file>.md`). Nothing marks where such a path starts, and hiding every word before a path would hide the log's own. ShipFR's own log lines name a file from its project's folder, absolute, or after "Look at".
- **Read-only:** the SQLite files' `user_version` is read from each file's header (byte 60), never by opening it, so no `-wal`, `-shm` or lock is made, and a version still in the write-ahead log shows after its checkpoint. A credential that is a link is reported as one, with no mode (a link's own is 0777 on Linux), and the summary says `browser.key is a link, not a file`.
- **An older service:** a service of another version is never asked (`service.version_mismatch`, ADR 0021's rule), so a service from before diagnostics, without `/v1/collectDiagnostics`, means the command runs in-process with that warning.
- **Shown by:** `apps/shipfr/test/diagnostics.test.ts`: AC-1 (no other command makes a bundle; one 0600 file; the second run in the same second refused with the bytes kept; `--json`; `--output -`), AC-2 (a GitHub token in a body, a Slack token in a title, an actor named by an npm token who claims and is assigned, a person's name, and a log line with an AWS key, the live token and absolute paths: none in the file, redactions 5) and AC-3 (through the service, in-process beside it and over HTTP give the same bundle apart from `created_at` and `uptime_seconds`; a page's call is 401).
  After review r2: only reads (the project's files and the data folder, the three SQLite files and their `-wal` and `-shm` included, keep their bytes and times), a renamed issue file and an unreadable `.shipfr/issues`, and a log line in the forms the watcher and settling write naming a titled file; `routed-api.test.ts` for an older service.
  On Linux the watcher reports an unreadable issue file as `file.unreadable` and logs nothing, so the test writes those lines itself rather than wait for a reconcile to fail.
  Unit tests in core (`test/diagnostics.test.ts`), the store (`test/diagnostics-files.test.ts`) and the CLI (`test/diagnostics.test.ts`); `no-network.test.ts` runs the command in-process and through the service under the guard.

## 2026-12-08: The size limits, as built (SHIP-346.7)

Built as [decided](#size-limits-ship-107-calls-1-8), with the limits only: `retention.*` comes with SHIP-346.8, and until then `shipfr settings set retention.<key>` is `invalid_input` naming the settings there are.

- **The table** is `LIMIT_SPECS` in `packages/contracts/src/limits.ts` (default, lowest, highest and unit of each), with `DEFAULT_LIMITS` and `SETTING_NAMES`. The constants it replaces stay exported as the defaults (`MAX_DOCUMENT_BYTES`, `MAX_IMAGE_BYTES`, `EXPORT_FILE_MAX_BYTES`, `BULK_MAX_ITEMS`, `BUNDLE_MAX_BYTES`, and `MAX_REQUEST_BYTES`, which moved from the service to the contracts).
- **Reading them:** `createFileLimits` (`packages/store/src/registry.ts`) reads `config.json` synchronously and keeps the result until the file's inode, size or modification time changes, so each read and write sees a change at its next call, in the CLI and in a running service alike. The content store, the Backlog.md reader, the bundle reader and core (`Ports.limits`) share one. `request_bytes` is the exception: the service reads it once, when it starts.
- **Setting them:** `createSettingsFile` writes `limits` under the registry lock and keeps every other key, `service`, `projects`, `home` and keys it doesn't know, inside `limits` too. Core's `setSettings` checks the name and parses the value first (`2MiB`, `512KiB`, `1GiB`, `65536B` or a plain number).
- **`restart_needed`** asks the running service which `request_bytes` it read when it started (the in-process CLI, finding a live service record, can't ask and counts it as different), so setting it back to the running value needs no restart.
- **The write check is one place:** the content store refuses any write whose file would be larger than `document_bytes` with `limit.exceeded`, `path` relative to the project. The 1 MiB checks of an issue body and of section text before the lock are gone, so the size judged is the whole file's, frontmatter included. Core refuses a document's create, update and append before the write from the text's size, as before.
- **Kept, not replaced:** `execution.full`, an execution file that progress would take past `document_bytes`. Its remedy differs (start another execution), so it keeps its code; its message and details now name `document_bytes` and `max`.
- **Reads that cap at the highest bound, not the setting:** a backup's check and restore, and the zip reader, use each limit's highest value, so a backup made with raised limits checks and restores on a machine with the defaults. A restore's `--verify` reads a Markdown file up to the larger of its backup copy and 16 MiB; past that it is changed and stands on the backup's identity, as before.
- **`project upgrade`** (SHIP-345.6, merged beside this) reads each file up to `document_bytes`: a larger one is left `invalid`, naming the limit, and one a step would take past it is left `refused` in the dry run, so an apply never stops there. `replaceShipfrFile` refuses a file past the limit with `limit.exceeded` too, for a limit lowered between the dry run and the apply.
- **The 413:** the service answers `limit.exceeded` with `size` from `Content-Length`, or `max + 1` for a body sent without a length.
- **CLI input:** `--body-file` and the like read up to 16 MiB and leave the limit to the write. `--input` (JSON) reads up to 4 MiB, and past that asks `showSettings` and takes up to four times `document_bytes`.
- **The web:** the document and image refusal words no longer name 1 MiB or 10 MiB ("Larger than the size limit").
- **The web's bulk edit** still splits a selection into calls of at most 500 (`bulkCalls` in `apps/web/src/selection.ts`, `BULK_MAX_ITEMS`), since the browser can't read the settings. With `bulk_items` set below 500, a selection larger than it is refused whole, each call with `limit.exceeded` and its message, and nothing changes; a selection within it works as before. Splitting by the refusal's `max` and sending again would lift this, if it is ever wanted.
- **Recovery reads past the limit:** settling an interrupted write reads its file up to the highest `document_bytes` (`documentRevision`, `shipfrFileRevision`), so lowering the limit while a write is open never rolls it back or blocks it (review r3).
- **An import's document** over `document_bytes` is `limit.exceeded` with its path, and the import is undone as for any refused write (review r3; it was `conflict.project_not_empty`).
- **MCP** has 76 tools with `settings_show` (75 with SHIP-345.6's `project_upgrade`); the count the decision gave (72) predates other tools.
- **Tests:** `packages/store/test/limits.test.ts` (set and unset keeping every key, a bad value as `store.registry_invalid` everywhere, a change seen at the next call, a write one byte over and one at the limit), `packages/service/test/app.test.ts` (413 at a low `request_bytes`, the settings routes token only), `packages/mcp/test/server.test.ts` (`settings_show` alone) and `apps/shipfr/test/limits.test.ts`: AC-1, AC-3 (a hand-made issue grown past 1 MiB, read and edited at a 4 MiB limit, a growing edit refused, then skipped untouched at the default), and AC-4 with each of the six limits at a low value through the CLI, MCP (which has no import, export or image tool) and HTTP, the project's files unchanged, and the document, image and archive skip reasons naming their limit.

## 2026-12-09: The settings screen (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#one-settings-screen-ship-193-call-5) gives the web the settings screen this record left out. It shows the limits and retention read-only through `showSettings`, now a browser read, with the `shipfr settings set` command for each. `setSettings` stays token-only and out of MCP, and publishes `settings.changed`. A site export (`shipfr export site`) refuses a selected page holding a secret with `content.secret`, as a write does, unless `--allow-secret`.

## 2026-12-09: Retention, as built (SHIP-346.8)

Built as [decided](#retention-ship-201-call-9), through SHIP-346.7's settings: `shipfr settings show|set|unset`, `settings_show` over MCP and the registry's one parse. These are the choices the decision left open.

- **The table** is `RETENTION_SPECS` in `packages/contracts/src/retention.ts`, with `DEFAULT_RETENTION` and `RETENTION_NAMES`; `SETTING_NAMES` lists the six `retention.*` names after the limits. A setting's `value` and `default` are now a number, a word, a list or null (`SettingValue`), `min` and `max` are null for a word or a list, and a word's entry lists its `choices`.
- **One reader:** `createSettingsCache` (`packages/store/src/registry.ts`) parses `config.json` once per change of the file. One reader per data folder is shared by `createFileLimits` and `createFileRetention`, so a change is parsed once, and a value set from the terminal reaches a running service at its next call.
- **`activity_kinds`** takes kinds separated by commas from the CLI, or a JSON list over HTTP, at least one: an empty list is refused, pointing at `activity_days 0` to record nothing. It is read in `ACTIVITY_KINDS` order, and a list naming every kind is the default, so it is removed. A kind this ShipFR doesn't know (written by a newer one) is left out when read, never `store.registry_invalid`, and stays in the file when this ShipFR sets the kinds, so a newer list never breaks an older ShipFR. A list of only such kinds reads as every kind (null), never as none.
- **Recording:** the sink asks the retention at each change, so a set takes effect at the next write with no restart; a `config.json` it can't read records as the defaults do. The activity store prunes by the chosen days and entries at most once an hour, and at once when either value changes. Off records nothing, so nothing is pruned; the entries already there stay and are listed.
- **Schema 6** needed no column from this slice (`allow_secret` came with SHIP-346.4). The two kinds need no migration; the removed file's project-relative path is the entry's `fields` (as `project.restored` names its folder), and `shipfr activity` prints `pruned evidence ATL-42-ev3 of ATL-42`.
- **The pages:** the Activity view's line says `Activity is off on this machine` or names the groups not recorded (`Not recorded: comments, some evidence.`), and `shipfr activity` does the same.
- **Which evidence is stale for prune:** stale for every criterion it covers, for a reason other than `reopened`. A reopen makes every earlier record stale, and its issue's work goes on, so a reopened issue's evidence stays until the issue is done or canceled again, and then goes by the first rule.
- **When an execution ended:** its last entry is `Ended`, or `Submitted` (which ends an attempt too, [ADR 0014](0014-agent-profiles-executions-handoffs-and-reconnects.md)), and its frontmatter records the end; the age is from that entry's `At`.
- **Ages:** `--evidence` or `--executions` asked for without an age is `invalid_input`; with neither asked, the kinds that have an age (from `--older-than` or the setting) are pruned, and with none `invalid_input`.
- **The list is current:** the apply lists again under the project lock and removes only what both lists name at the same digest. A file named in `expected` that the rules no longer name is `kept` (its issue reopened, its claim live again), one changed is `changed` with `conflict.stale_revision`, and one gone is `gone`. A removal that fails for another reason is `kept` with its error, and the others go on.
- **Results and the exit code:** `removed`, `changed`, `gone`, `kept`, `blocked`; `skipped` counts `changed`, `kept` and `blocked`, not `gone`, and the CLI exits 1 when it isn't 0, every line still printed.
- **Kept aside during a run:** step 4's file left under its temporary name (changed after the move, and a new file took the name) is a `prune.kept_aside` warning on the answer, as settling gives one, naming both names.
- **Nothing throws after the move aside.** A step that fails then (the hash, the delete, or the link back, which exFAT and some network shares refuse with `EPERM` or `ENOTSUP`) puts the file back: by a link, or by a rename when nothing is at the name (`lstat`). It answers `changed` (the bytes differ) or `kept` (`io.failure`, the listed bytes put back), with `prune.kept_aside` naming the temporary file when the file couldn't be put back. So the journaled write never ends its entry over a file hidden as a `.tmp`.
- **A kept-aside settle is told, never dropped:** it ends the interrupted entry only after making one that keeps the warning (`planned.warnings`, as a rename's are, `isToTell`), and that one ends only when a write's answer carries it; a failed write leaves it for the next. Clearing a blocked removal says `prune.kept_aside` when a temporary file of another revision survives.
- **Diagnostics names what is left:** `shipfr diagnostics` lists each hidden `.<name>.md.<pid>.<8 hex>.tmp` in `.shipfr/evidence/` and `.shipfr/executions/` under `prune.kept_aside`, shown by its record's ID (`.shipfr/evidence/.ATL-1-ev1.md.4242.0000000a.tmp`).
- **A blocked removal** holds no issue (`issueUid` null in its entry), so it never blocks an issue's writes; `blocked` is in the result types, but since the apply always reads the file now, its prune clears the entry before it removes.
- **Where a removal may act:** only `.shipfr/evidence/<name>.md` and `.shipfr/executions/<name>.md`, not hidden and not in a subfolder; anything else is refused before any read. The removal reads up to the highest `document_bytes`, so lowering the limit never strands a file, and goes through the store's `FileOps`, so `crash-entry.ts` kills it after the move aside (`renamed`) or before it (`temp`).
- **Transcript references** are a path outside the project in every form, found anywhere a path can start in the text (its start, after a space, a quote, a bracket or a Markdown link's parenthesis): an absolute path (`/…`, `//host/…`, `\\host\…`, `\…`), a Windows drive with or without a slash (`C:\…`, `C:/…`, `C:foo`), a home (`~/`, `~\`, another user's `~bob/`), a `file:` URL, and a relative path whose `..` segments leave the project root (`../notes.md`, `docs/../../x`). A path that stays inside (`docs/../README.md`) and an `http:` or `https:` URL never are. Under `refuse` the check runs before an artifact's own form check, so an absolute path is `retention.transcript_refused` there; under `keep` the form still takes only a project path or an `http:` or `https:` URL, so of the three only a `~/` path is written. A progress entry's links are checked from `links` and from a body's `### Links` section, and a handoff's `Files` list the same way (`details.field` `files`).
- **HTTP** `pruneProject` is token only and not a browser route; MCP has no prune tool, and `settings_show` lists the retention entries.
- **Tests:** `packages/core/test/prune.test.ts` (activity off and narrowed, the lists, each result, an edit between the list and the removal and between the move and the hash, every row of the settle table, the transcript rule in each form, a kept-aside warning kept over a failed write), `packages/core/test/execution-posts.test.ts` (links and a handoff's files), `packages/core/test/diagnostics.test.ts` (a kept temporary file), `packages/store/test/prune-files.test.ts` (the removal on disk, a link refused with `EPERM`, a failed delete), `packages/store/test/limits.test.ts` and `activity-store.test.ts` (the key, bad values, pruning by the setting) and `apps/shipfr/test/retention.test.ts`: AC-1 through the CLI, AC-2 with `--dry-run` and `--yes` and a reopened issue, a prune killed after and before the move aside and a file restored beside its moved copy, and AC-3 refused and kept.

## 2026-12-09: The read token is a live credential (ADR 0035)

`service.json` gains `read_token` ([ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#the-read-token-ship-190-call-1)), kept like `token`: in the live credentials, so core refuses a write that would put it in a project file and the index masks it; held by the log funnel; never in an answer, an event or a diagnostics bundle, which gives the record's mode only. [URLs](#urls) gains a name: SHIP-363.2 adds `read_token` to `CREDENTIAL_PARAMS` (`token`, `access_token` and `key`), so a query naming it is refused like the others.

## 2026-12-09: The owner check and the data folder on Windows (ADR 0036)

Call 2-A's "Windows serves as today until slice 5" ends. Windows gets the owner check: the peer's PID from `netstat -ano`, then `tasklist` filtered by that PID and the owner, failing closed within 2 s, if a spike on the Windows runner shows it refuses a second user. If it can't, Windows keeps `owner_check: unavailable` and is claimed for single-user machines only. The data folder's ACL is set with `icacls` to the user, SYSTEM and Administrators at creation, and `doctor` checks it. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-owner-check-on-windows-ship-61-call-4) records both.

## 2026-12-26: A third sealed preference (SHIP-418)

`shipfr_open_in_sealed` keeps, for each project, which of its folders a coding tool opens in, by the project's UID and the repository's key ([ADR 0020](0020-browser-writes.md#2026-12-26-the-folder-an-issue-opens-in-ship-418)). A key can be a client's or an unannounced product's name, so it is sealed as the other two are, at most 2,800 bytes before sealing. It holds no path. It is new, so there is no plain cookie to move.

## 2026-12-26: A fourth sealed preference (SHIP-420)

`shipfr_prompt_sealed` keeps a person's own wording of the prompt an issue opens a tool with ([prompts](../../apps/web/docs/prompts.md#the-persons-own-wording)), which can name a client or a project.

- **At most 1,500 bytes,** where the other three take 2,800. The browser sends all of them with every request, and Node refuses more than 16 KiB of headers with a 431. With all four at their most and the plain ones, a request of Chrome 158 takes about 14,300 bytes. The other 2,000 are for the cookies of other programs on the host; a fourth of 2,800 bytes would leave about 300.
- **Only the names and the recent views are ever read from a plain cookie,** once, since they had one before this ADR. Any program on the host can set a plain cookie, so one named `shipfr_prompt` or `shipfr_open_in` is cleared unread: it would write what an agent is told.
- **`shipfr_tools` is plain:** the tools the menu hides and the default, ShipFR's own fixed words.

## 2026-12-26: Every connection from this machine, and closed ones (SHIP-519, SHIP-516)

The [owner check](#only-the-owner-reaches-the-service-ship-61-calls-2-3) missed two kinds of connection from this machine. Both are now checked, and refused unless they are the owner's.

- **From any address.** The check was asked for loopback and `machineAddresses()` only. A program may call 127.0.0.1 from any address of its machine, and the list leaves out an interface that isn't running.
  With the network setting off, every connection is now checked. With it on, a peer the list doesn't have is looked up by asking the system whether the address is its own (`isOwnAddress` in `network.ts`): a UDP bind, which sends nothing. A longer list was rejected: no list has every address, such as a range routed to loopback.
- **Closed by the caller.** Linux lists a socket no process holds with UID 0, which is root's too. Such a row (UID 0, inode 0) is now no one's in every state, not only TIME_WAIT, so a service root runs refuses it. Before Linux 6.17 the UID and the inode of a row are read one after the other, so a socket closed in between can show UID 0 beside its old inode: a row of root's counts only when a second look agrees.
- **macOS** compares both ends of the connection, as Linux and Windows do.
- **The limit:** a caller that closes without waiting for its answer may be refused, the owner's too, root's nearly always: the system may no longer say whose it was. No ShipFR client does that. Looking the owner up as the connection opens, rather than at its first request, didn't help: root's calls went through 0 of 300 times both ways, an ordinary owner's 123 and 124 of 300.
- **The test** (`apps/shipfr/test/owner-second-user.test.ts`) runs the service as root of private user, process and network namespaces, with a second user, an interface that is down and a second computer, without root on the machine itself.

## 2026-12-27: A check that can't tell says so (SHIP-564)

On a slow Windows machine the owner's own calls were refused as another user's: `netstat` and `tasklist` had not answered within their 2 s. The [owner check](#only-the-owner-reaches-the-service-ship-61-calls-2-3) still refuses what it can't tell, and no longer says that it knows whose it was.

- **Its own reason:** `403 service.refused`, `details.reason: "owner_unchecked"`, message `ShipFR couldn't check who is calling, so it refused the call. Nothing was read or changed.` It is retryable, the only `service.refused` that is. Another user the check did find gets the old answer, word for word. A client that doesn't know the reason still reads a refusal, so the HTTP API's version stays 1.5.
- **Nothing ran.** The check comes before every route and before the body is read, so a refused write can be sent again as it is.
- **Sent again once** by ShipFR's own client, for the CLI and MCP: the same request, idempotency key included, under the caller's one time limit, and not when the caller has cancelled. The web app sends no call again by itself: it says the same and offers Try again. Its event stream asks again as after any refusal, 0.5 s to 5 s apart, and the page goes on when it is let in.
- **A failed answer isn't kept.** `owner` and `other` stay with the socket as before; after a failure the next request on that connection is checked afresh. Requests that arrive while a check runs share its answer.
- **No way in.** Someone who makes the check slow is refused each time: one more try is one more check, never a pass. The answer says nothing of whose ShipFR it is.
- **The log** says how long it took and which tool: `owner: check failed after 2003 ms: tasklist took too long (netstat 1810 ms, tasklist 190 ms)`, once per cause. The cause is ShipFR's own words or an error's code, never an error's message, which can hold a command line.
- **The 2 s stay.** The retry gives the check 2 s more, and a longer limit would make every caller wait longer behind a tool that hangs. Asking both Windows tools at once doesn't work: `tasklist` needs the process `netstat` finds.

## 2026-12-29: Secrets as they are read, and no name in the log (SHIP-550, SHIP-621)

- **A value is searched as it is read.** [Secrets stay out](#secrets-stay-out-ship-104-calls-4-5) searched a file's text. YAML writes a tab or a line break in a quoted value as `\t` or `\n`, and the letter hid the token after it. The frontmatter's keys and values are now searched as they are read too, for every write, import and export of a site. The patterns are unchanged.
- **A dry run answers as its write,** for a secret and for a size: `content.secret` or `limit.exceeded`, with the same exit code. A bulk edit's dry run names each issue that would fail. A script that took a passing dry run for a passing write now hears of it first.
- **`--allow-secret` where a refusal offers it:** also `import csv`, `json` and `markdown`, `issue approve`, `issue request-changes` and `issue dod`. A command without it says to remove the secret. `issue plan` reads; it still accepts the flag, out of its help, so that scripts go on.
- **No refusal quotes a secret,** whatever the write was refused for.
- **The log names no one.** The line that says what replaced a service names the command that asked (`shipfr mcp start`), not the agent or person. [The bundle](#diagnostics-on-request-ship-105-ship-201-call-7) takes the name out of lines an older service wrote, by a closed list of commands, and counts files in a `.shipfr/` folder ShipFR doesn't know as `<folder>`.
