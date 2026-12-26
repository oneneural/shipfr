# ADR 0022: The service can listen on the local network

- **Status:** Accepted, 2026-12-05, as decision-60 asks (the founder, 2026-12-05). Signing in from another machine superseded 2026-12-05 by [ADR 0023](0023-the-board-opens-without-signing-in.md): the board opens there without signing in. What a call from another machine may send narrowed 2026-12-26 by SHIP-515 ([below](#2026-12-26-another-machine-names-no-folder-of-this-one-ship-515)).
- **Date:** 2026-12-05
- **Task:** SHIP-318, in M3
- **Deciders:** the maintainers

## Summary

A person can open their own ShipFR board from another machine on their network, at `http://<machine address>:<port>`. Two settings, both opt-in, kept in the data folder's `config.json`:

- **The port** (`shipfr service set --port 50445`): every start listens on it. A port that is taken is a clear error, never a silent other port.
- **Network listening** (`shipfr service set --network`): the service also listens on the local network. Off by default, and with it off nothing changes: 127.0.0.1 only, the same checks.

With network listening on, the service answers for this machine's own IPv4 addresses as well as 127.0.0.1 and localhost, only from peers on this machine or a private network, and never stops when idle. A browser on another machine still signs in with a one-time link that only someone with the service token can make. Every other host, origin and peer is refused as before. The traffic is plain HTTP: the guide says so.

## Context

[ADR 0003](0003-one-local-service-per-user.md) made the user the boundary: the service listens on 127.0.0.1 only, on a port the OS picks at each start, and refuses requests for any other host (DNS rebinding) or from any other page. [ADR 0007](0007-the-web-app-packaging-and-sign-in.md) signs the browser in with a one-time code swapped for an HttpOnly cookie, so the token never reaches a page.

On a home server the founder wanted to open the board from other machines on the home network, the way other self-hosted tools there are reached (decision-60, 2026-12-05): "can we add a feature for shipfr port to be configurable and implement it, make sure we also expose the posrt from this machine so i can access it from 192.168.1.10:{port} like dagu". Today the only way in is a tunnel, and its port changes after every restart. Reaching ShipFR from other machines had been planned for the shared server; decision-60 brings in only this: one person's own service, reached from their own network, still signed in.

## Decision

### The settings

`config.json` gains a top-level `service` object beside `projects` and `home`:

```json
{ "schema_version": 1, "projects": [], "service": { "port": 50445, "network": true } }
```

- `port`: a whole number from 1 to 65535; absent, the OS picks one at each start. `network`: `true` or `false`; absent is `false`.
- Anything else (a `service` that isn't an object, a port outside the range, a `network` that isn't a boolean) makes the registry `store.registry_invalid`, as a bad `home` does ([ADR 0016](0016-the-shipfr-home-and-repository-bindings.md)). Other keys inside `service` are kept.
- A setting back at its default is removed, and `service` with it once it is empty, so a default registry is as before. `schema_version` stays 1: an older ShipFR keeps the key and ignores it.

`shipfr service set [--port <port> | --port auto] [--network | --no-network]` writes them under the registry lock (command `service.set`, `data`: `previous`, `settings` and `restart_needed`).

- **It complements `service start --port`,** which stays a one-off override. The port is `--port`, then `SHIPFR_SERVICE_PORT`, then the setting, then 0 (the OS picks). Network listening has no override: it is the setting.
- **A running service keeps what it started with.** When the new settings differ from what it does, `service set` warns `service.restart_needed`: the person runs `shipfr service stop`, and the next command, `shipfr open` or `shipfr service start` starts it again with them. Nothing restarts on its own, since a restart signs every browser out.
- `--network` with no port warns `service.port_not_set`: the address would change at every start.

### Listening and the checks

| | Network off (default) | Network on |
| --- | --- | --- |
| Listens on | 127.0.0.1 | 0.0.0.0 (every IPv4 interface) |
| Hosts answered | `127.0.0.1:<port>`, `localhost:<port>` | those, and `<address>:<port>` for each of this machine's own non-loopback IPv4 addresses |
| Peers | this machine (nothing else can connect) | loopback, 10/8, 172.16/12, 192.168/16, 169.254/16 and 100.64/10; for a loopback host, loopback only |
| Idle stop | after 30 minutes with no request | never |

- **Only IP literals.** A request whose `Host` is a DNS name is refused, even one that resolves to this machine, such as `server.lan`: that is what DNS rebinding sends. The addresses are read from the interfaces on each request, so a new DHCP lease needs no restart.
- **Origins stay same-origin.** A request for a loopback host keeps today's rule. A request for a network address carries no `Origin` or exactly `http://<that address>:<port>`. The network address's page can't call 127.0.0.1, and the reverse.
- **Peers outside a private network are refused,** `403 service.refused` with `details.reason: "peer"`, checked first on every request whatever its `Host` names. The setting means the local network, not the internet, and this holds on a machine that has a public address too. 100.64/10 is included because Tailscale and carrier-grade NAT use it. IPv6 is left out: the service listens on IPv4 only.
- **127.0.0.1 and localhost only from this machine.** With network listening on, a request whose `Host` is `127.0.0.1:<port>` or `localhost:<port>` must come from a loopback peer (127/8, `::1`, `::ffff:127.x`). Another machine that names a loopback host, even one on the private network, is refused with `403 service.refused`, `details.reason: "host"`: its Host is a lie about where it sent the request, so it can't pass as this machine to reach `/signin`, the web app or the API.
- **The token and the cookie don't change.** The token works on any host it answers. A cookie works for [ADR 0020](0020-browser-writes.md)'s browser routes only, from the service's own pages, as before.
- **Clients on this machine** still use `http://127.0.0.1:<port>`, from the service's record.
- **No idle stop on the network:** a board reached from elsewhere would otherwise vanish 30 minutes after its last visit, until something on the machine started it again. The guide shows a systemd user unit that starts it at boot.

### Signing in from another machine

- `POST /v1/web/code` still needs the token, so only someone at a terminal on the machine (or one of their agents) can make a link.
- `shipfr open --no-browser` prints the loopback link and, when the service is on the network, the same one-time link at each network address (`WebOpen.network_urls`). There is one code: whichever link opens first uses it, within 60 s.
- The cookie stays `HttpOnly; SameSite=Strict; Path=/`, named by port; the browser keeps it for the address the link used. It has no `Secure`, since the connection is plain HTTP. Sessions stay in the service's memory, so a restart signs every browser out.

### What it shows

- `ServiceStatus` gains `network` (the `http://<address>:<port>` addresses it answers at; empty with network off, null when not running) and `settings` (what `config.json` says now, also when it isn't running).
- `shipfr service status` prints a `Network` line per address, and a `Settings` line when a setting is saved.
- When the port is taken, `service.start_failed` with `details.reason: "port_in_use"`, `port` and `host`, the message `Port 50445 is in use by another program, ...` and the hint to choose another one. A background start reports the same error from the service's log, not "exited before it answered".

## Alternatives considered

- **Bind one chosen address** (`--listen 192.168.1.20`). Precise, but it breaks when DHCP changes the address, and asks the person for something the machine knows. Listening on every IPv4 interface with the Host and peer checks keeps the boundary without that.
- **Accept any Host when network listening is on.** Simplest, and it would let any web page the person visits reach the service through a DNS name rebound to this machine. Refused.
- **Accept named hosts** (`server.lan`, mDNS names). They are what DNS rebinding uses; a list of allowed names could come later as its own setting.
- **No peer check.** On a machine with a public address, network listening would open the board to the internet behind only the sign-in link. The private ranges cost one check and keep "local network" true.
- **TLS.** Certificates a browser trusts for a LAN address need a local CA or a domain; that is the shared server's work. The guide states the plain-HTTP trade-off instead.
- **Keep the idle stop.** The board would disappear after 30 quiet minutes, and nothing on another machine can start it again.

## Consequences

- One person's own service can be reached from their own network, signed in, over plain HTTP. Anyone on that network can see the traffic, cookie included, and can reach the port: the guide says so, and shows a firewall rule limited to the local network.
- Authenticated multi-user access, scoped access, TLS and remote MCP stay with the shared server.
- The default is unchanged: with no `service` key the service listens on 127.0.0.1 only, refuses other hosts and stops when idle, as [ADR 0003](0003-one-local-service-per-user.md) decided.
- `config.json` has a third top-level key a person can write by hand; a bad value stops every command until it is fixed, as a bad `home` does.

## 2026-12-09: A page on the network is told no paths

A page on another machine reads the board but is told no place on this machine: every folder, Git directory, home and data folder in its answers is `""`, and a path in a message reads as words. A token call is unchanged. [ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#2026-12-09-a-page-on-the-network-is-told-no-paths) records the rule.

## 2026-12-26: Another machine names no folder of this one (SHIP-515)

The API was made for callers on this machine, so its inputs hold folders: the caller's own (`cwd`), a project named by its path, a file to import. A caller elsewhere has no folder here. One it names was still looked up, which reaches a place its sender chose, and the answer said what was there.

**Decided:** a call from a peer that isn't loopback names its project by key or UID, and no place on this machine.

- **Who:** pages and token calls alike, by the line [ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#2026-12-09-a-page-on-the-network-is-told-no-paths) draws for `local_only`: this machine's own network address counts as elsewhere. The CLI and MCP call 127.0.0.1, and the web app names projects by UID, so none of them changes.
- **Where:** once, in the service, on the checked input and before core is called (`packages/service/src/off-machine.ts`), and on the image route. It reads text only, so neither the answer nor its timing depends on the disk.
- **What:** a table says for every text field of every method whether it is a caller's folder (dropped), a project's reference, a place here (refused), a path inside the project (refused when it could lead out of it, by one rule on every system) or plain text. A field in no table is refused, and a test over the schemas fails on it. A field with fixed words (an outcome, a kind) is judged by its schema, which takes no other text, so it needs no entry (SHIP-561). [The HTTP API](../../packages/service/docs/http-api.md#what-another-machine-may-send) lists them.
- **In core:** a `cwd` of `""` (`NO_CALLER_FOLDER`) is a caller with no folder: `resolveProject` then matches a key or a UID and stops, with one `not_found.project` for everything else, and Git is asked about no folder but the project's own. It is a value of `cwd`, not a second field, so a scope made from another (a bulk edit's items) keeps it.

**Kept:**

- An image's address may climb with `..`, since documents write `../assets/flow.png`. It is worked out from the text and refused when it leaves the project.
- `createProject` answers `conflict.folder_exists` when the home has a folder of that name: without it, it would write over the folder. It is the one answer that depends on a folder, and tells it to someone who may create projects there.

**Not chosen:** refusing any `cwd` but `/`, which breaks a program that sends its own folder beside a project's key for no gain; and leaving token calls as they were, since a token says who calls, not that the folder it names is on this machine.
