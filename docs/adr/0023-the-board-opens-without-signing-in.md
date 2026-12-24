# ADR 0023: The board opens without signing in

- **Status:** Accepted, 2026-12-05, as decision-62 asks (the founder, 2026-12-05). Supersedes the sign-in parts of [ADR 0007](0007-the-web-app-packaging-and-sign-in.md), [ADR 0020](0020-browser-writes.md) and [ADR 0022](0022-the-service-can-listen-on-the-local-network.md). Amended 2026-12-08 by ADR 0033 ([another user on this machine is refused](#2026-12-08-another-user-on-this-machine-is-refused-adr-0033)).
- **Date:** 2026-12-05
- **Task:** SHIP-323, in M3
- **Deciders:** the maintainers

## Summary

The browser sign-in is gone. The board opens at `http://127.0.0.1:<port>/` and, with network listening on, at `http://<machine address>:<port>/`, with no sign-in link, cookie or signed-out page. `shipfr open` opens that address. The checks that keep other web pages and other networks out stay, because they need nothing from the person. The service token stays for the CLI and MCP. Authentication comes back with teams and sync, in the shared server.

The trade-off: anyone who can reach the service can read and edit every project in it, as the local user.

## Context

Since M1 the browser signed in ([ADR 0007](0007-the-web-app-packaging-and-sign-in.md), decision-15): `shipfr open` minted a one-time code with the service token, and the service swapped it for an HttpOnly cookie. On this machine nobody noticed, since `shipfr open` signed in for you. [ADR 0022](0022-the-service-can-listen-on-the-local-network.md) put the board on the local network and kept the sign-in for other machines. On the home server the founder opened `http://192.168.1.20:50445` and saw "You're signed out": a link worked once within 60 s, an expired one redirected without a word, and every restart signed every browser out.

The founder (decision-62, 2026-12-05): "ideally i should not ahve to login because im in the same network", then "remove signin for now completely ... may be that comes only when we work on teams and sync".

## Decision

### What a request without the token may do

A request with no `Authorization` header is a browser's. It passes, with no cookie, when every one of these holds:

- **The Host is an IP literal the service answers** (unchanged, [ADR 0022](0022-the-service-can-listen-on-the-local-network.md)): `127.0.0.1:<port>` or `localhost:<port>`, or with network listening on, one of this machine's own IPv4 addresses on the port. A DNS name, even one that resolves here, is refused (`403`, `reason: "host"`): that is what DNS rebinding sends.
- **The peer may reach it** (unchanged): with network listening off the service listens on 127.0.0.1 only, so nothing else can connect. With it on, a peer outside the private ranges is refused (`reason: "peer"`), and a loopback Host from a peer that isn't loopback is refused (`reason: "host"`).
- **The page is the service's own** (unchanged rules, now the whole guard): an `Origin`, when sent, is exactly the Host's own origin; `Sec-Fetch-Site`, when sent, is `same-origin`; a POST carries `Origin` and `Content-Type: application/json`, so no form or `text/plain` request from another page passes without a preflight, and the service answers no preflight (no CORS). Otherwise `403`, `reason: "origin"`.
- **The route is on [ADR 0020](0020-browser-writes.md)'s browser list** (`BROWSER_ROUTES`: its methods, `GET /v1/image`, `GET /v1/events`, `GET /v1/service`). Any other route, such as stopping the service, claims, mounts, imports, comments or the index rebuild, answers `401 service.refused`, `reason: "token"`.

Its writes are the local user's, as a signed-in browser's were: the service sets `actor` to the user it runs as and drops a `holder` or `override` the page sent ([ADR 0020](0020-browser-writes.md)).

A request with `Authorization` is judged on the token alone, as before: a wrong token is `401`, never judged by the browser's rules.

### What is removed

- `POST /v1/web/code`, the one-time codes, the browser sessions and the `shipfr_session_<port>` cookie. The service keeps no browser state.
- `WebOpen.expires_at`. `WebOpen.url` is the board's address (`http://127.0.0.1:<port>/projects/<KEY>`, or `/` outside a project), and `network_urls` the same page at each network address.
- The web app's signed-out page. When the service stops, can't be reached, or turns the page away (its address changed, say), the app says which and shows `shipfr open`.

### What stays

- `GET /signin`, so old links work: it answers `303` to its `to` (a path on this service, else `/`), with or without a code, and sets nothing.
- The service token, for the CLI and MCP clients on this machine, which read it from the service's record.
- Network listening off by default, the private-peer check, and plain HTTP on the network, as [ADR 0022](0022-the-service-can-listen-on-the-local-network.md) decided.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **No sign-in; keep the Host, Origin and peer checks** | Nothing to do in the browser; anyone who can reach the service can use it | **Chosen** (decision-62) |
| Keep the sign-in, with longer codes and cookies that survive a restart | Fixes the expiry, keeps a step the founder doesn't want on their own network | Rejected |
| No sign-in on this machine, a sign-in from the network | Two models to explain, and the network case is the one the founder asked to open | Rejected |
| Drop the Origin checks too | Any web page the person visits could read and edit their projects through the browser | Rejected: the checks cost the person nothing |

## Consequences

- **Anyone who can reach the service can read and edit every project in it, as the local user.** With network listening on, that is everyone on the local network: guests on the Wi-Fi, other devices, a Tailscale peer. On this machine, it is any other user account (which could reach 127.0.0.1 before, but needed a code). The guide says so beside the network setting.
- What a browser may change is still only ADR 0020's list. Stopping the service, claims, executions, mounts, imports, bindings and the home still need the token.
- Other web pages the person visits still can't use the service: a DNS name is refused, a foreign `Origin` or cross-site request is refused, and the browser's preflight blocks a JSON POST from another origin.
- A restart no longer signs anyone out. A board left open reconnects when the service comes back on the same port (a saved port, [ADR 0022](0022-the-service-can-listen-on-the-local-network.md)).
- Authentication, scoped access and TLS come back with the shared server, for teams and sync.

## 2026-12-08: Another user on this machine is refused (ADR 0033)

The consequence "On this machine, it is any other user account" no longer holds on Linux and macOS: [ADR 0033](0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#only-the-owner-reaches-the-service-ship-61-calls-2-3) refuses a connection from this machine whose OS user isn't the service's (`403 service.refused`, `details.reason: "owner"`), with or without the token, and seals the two cookies with private text. The board still opens without signing in for its owner, and with network listening on everyone on the local network still reaches it, as this record says. Windows is unchanged until slice 5.

## 2026-12-09: A read token, and what it can't stop (ADR 0035)

The service keeps its token for the CLI and MCP and adds a second, `read_token`, made at each start beside it in `service.json`, which may call only the read methods ([ADR 0035](0035-read-only-agents-and-a-versioned-http-api.md#the-read-token-ship-190-call-1)). It isn't the authentication this record left for the shared server: both tokens are per start and per user, with no names or scopes.

This record's trade-off still holds, and is why read-only is [not a sandbox](0035-read-only-agents-and-a-versioned-http-api.md#what-read-only-does-not-stop): a program on this machine that sends the page's headers can call the browser's routes without a token, so read-only limits ShipFR's own connections, not a program with a shell.
