# shipfr

The `shipfr` command: local-first work management for developers and their coding agents. It keeps a project's issues as Markdown files in the project (`.shipfr/`), creates new ones and changes only the value you ask it to change. It needs Node 26.13.1 or later and works offline.

```bash
cd ~/dev/my-project
shipfr project add --init --key MYP   # start a project here (writes .shipfr/project.md)
shipfr issue create --title "Add email sign-in" --priority high
shipfr issue list
shipfr issue show MYP-1
shipfr issue edit MYP-1 --status in_progress
shipfr issue edit MYP-1 --priority high --assignee dana --due 2026-12-15
shipfr issue edit MYP-1 --clear assignee
shipfr open       # ShipFR in your browser, signed in, on this project
shipfr mcp start   # for a coding agent: an MCP server on stdio, in its MCP configuration
shipfr --help
```

This is a pre-release. Install and upgrade steps are in the [ShipFR README](https://github.com/oneneural/shipfr#install); the commands are in the [CLI's README](https://github.com/oneneural/shipfr/tree/main/packages/cli#readme).

## What the package contains

The installable package is one tarball, `shipfr-<version>.tgz`, attached to each GitHub pre-release ([ADR 0002](https://github.com/oneneural/shipfr/blob/main/docs/adr/0002-ship-shipfr-as-one-bundled-file.md)):

- `dist/bin.js`: the whole command, the local service and the MCP server included, in one file. Every ShipFR package and its libraries (commander, yaml, hono, @hono/node-server, zod and the MCP SDK, @modelcontextprotocol/server and core) are bundled in; it loads nothing but Node's own modules.
- `web/`: the web app the service serves (`index.html` and content-hashed scripts, styles and fonts), built from `apps/web` ([ADR 0007](https://github.com/oneneural/shipfr/blob/main/docs/adr/0007-the-web-app-packaging-and-sign-in.md)).
- `THIRD-PARTY-NOTICES.md`: the bundled libraries' licenses, those the MCP SDK carries inside its own files (ajv, ajv-formats, content-type, fast-deep-equal, fast-uri, json-schema-traverse) included, and in a second section those of the web app (React, TanStack Router and Query, Base UI, Lucide, Tailwind CSS and the rest, and the Inter and Geist Mono fonts under the SIL Open Font License 1.1).
- `package.json` (no dependencies; `private`, so npm refuses to publish it) and this README.

## In this repo

This app wires `@shipfr/core` to the filesystem adapters in `@shipfr/store`, the service in `@shipfr/service`, its client in `@shipfr/client`, the MCP server in `@shipfr/mcp` and the command line in `@shipfr/cli`. It holds no logic of its own. The service serves the web app from `web/` beside `dist/` (`apps/shipfr/web/`, written by `pnpm build:web` from `apps/web`, gitignored).

- `src/bin.ts` is the only file of the app that reads `process` (argv, cwd, env, standard input and output).
- `src/compose.ts` builds the in-process `ShipfrApi`, and for the service `createServing`: core's reconciler over the same adapters with the service's event log behind it, the api over the reconciler's sink, and `createProjectWatching` over the store's `watchProjectFolders` (the CLI in-process gets no sink and no watching). The adapters are the data folder from `SHIPFR_HOME` or the platform default, the file registry, the content store, the project locks, the system clock and UUIDv7 IDs. It gives the CLI standard input (read only for `--body-file -`) and file reads relative to the current folder (`--body-file PATH`), and stdout and stderr that drop output once their reader has gone (`shipfr issue list | head -1`), so a closed pipe ends in the command's own exit code rather than a stack trace. Tests can also pass failing `fileOps` to simulate a full disk, their own standard input, `service: "off"` to run in-process while a service runs, and `watch` (a folder watcher that fails, a hold inside each reconcile's lock, a sweep interval) for the service's watching.
- `src/routed-api.ts` is the `ShipfrApi` the CLI gets: for each command it reads the service's record and sends the call through `@shipfr/client`, or runs in-process when no service runs, nothing listens at its address (the request was never sent) or the service is another version (with a `service.version_mismatch` warning).
- `src/service-control.ts` runs the `service` commands: `start` spawns `shipfr service start --foreground` detached (standard input ignored, output to `service/service.log`, its own session) and waits up to 10 s for it to answer; `--foreground` runs `runService` in this process, with a new event log for its stream and the watching `createServing` builds; `open` starts the service when none runs, reads the project the folder (or `--project`) names, asks the service for a one-time code and answers the sign-in link; `status` and `stop` ask the running service, `stop` answering only once the service's pid has exited (`isProcessAlive`, polled for up to 10 s), and `start` and `stop` remove files a stopped one left. `SHIPFR_SERVICE_PORT` and `SHIPFR_SERVICE_IDLE_MS` come through `AppIo.env`.
- `src/browser.ts` opens a link in the person's browser for `shipfr open`: the program in `BROWSER` if set, else `open` on macOS and `xdg-open` elsewhere, started detached with no shell and the link as its only argument. Tests pass their own `browser` in `AppIo`.
- `src/mcp-api.ts` is the `ShipfrApi` the MCP server gets: always through the service, never in-process. Each call reads the record; with none or a stale one it starts the service through `ServiceControl`, and a call that was never sent is sent once more. A running service of another version is the error `service.version_mismatch`. `src/mcp-control.ts` runs `shipfr mcp start`: the server on the process's stdin and stdout, logs on stderr, the service started at once in the background, and exit 0 when stdin closes.
- `scripts/` holds the release tooling, which reads `process` as tools do: `pack.ts` bundles and packs the tarball (with the licenses of code a package carries inside its own files, listed in `vendored.ts` with their texts in `licenses/`), adds the built web app and checks its packages' licenses too (OFL-1.1 only for font files), `smoke.ts` installs a tarball offline and runs the Read journey, field edits, a clear, labels, an estimate, a body edit, a move with `project relocate`, a closed pipe, a quoted `no`, issue creation, the local service (with its event stream and an edit made outside ShipFR) `mcp start` driven by hand-written JSON-RPC, and `open --no-browser` with the sign-in, the app's page and script and an API call with the cookie included, and `release-tag.ts` checks a tag against the version. [Releasing](../../docs/releasing.md) says how they are used.

Run it from a checkout:

```bash
pnpm install && pnpm build && pnpm build:web
node apps/shipfr/dist/bin.js --help
node apps/shipfr/dist/bin.js open   # the web app, served from apps/shipfr/web/
pnpm release:pack && pnpm release:smoke   # the installable tarball, packed and smoke-tested
```

## Test

`pnpm exec vitest run --project shipfr` from the repo root, after `pnpm build` (one suite runs the built binary). The end-to-end tests copy the byte-exact projects in `test/fixtures/` (`atlas` with valid issues, `messy` with every problem file format v1 reports, `edits` with one issue per way of writing a file and its status-edit golden result in `edits-expected/`, `fields` with one issue per way of writing the title, priority, assignee and due date and the golden results of each field edit in `fields-expected/`, the files `issue create` writes in `create-expected/`, and broken descriptors) into a new temporary folder with its own `HOME` and `SHIPFR_HOME`, run every command in-process, and check text, JSON, exit codes, that read commands change nothing, that `issue create` numbers new issues as ADR 0001 says, never overwrites a file and leaves nothing behind when a write fails, that `issue edit` changes only the values asked for, refuses files and values it must not write, fails safely and never loses a racing change, and that `project relocate` follows a renamed, moved or symlinked folder and refuses a copy. The service suites (`service-*.test.ts`) start real services from the built binary: the lifecycle, the network boundary, files left by a killed service, another version, the idle exit, a start that outlives its shell, every command both ways with the same text, JSON, stderr, exit code and file bytes (`service-parity`), and the service and an in-process CLI racing one edit (`service-locks`); `service-stop.test.ts` checks that `service stop` waits for the process to exit. `events.test.ts` follows the service's event stream through `@shipfr/client`: one event per write from the CLI and over MCP, none for a failed, refused, locked or unchanged one, replay after a dropped connection, `resync` after a restart, the token, Host and Origin checks, the idle exit held off by an open stream, and `stopped` on a stop. `external-edits.test.ts` changes project files outside ShipFR while the service runs: one external event within 2 s for a new, edited, renamed and deleted issue file and an edited descriptor, 20 service writes giving exactly 20 events, a burst of 50 files and a `git checkout`, a project added or relocated while it runs, a watcher made to fail or to go quiet, and CLI and MCP writes that wait for a slow reconcile and succeed (the last three run the service in the test's process). `open.test.ts` runs `shipfr open` with a recording `BROWSER`: it starts the service from a project folder, opens a link to that project that signs in once (the exact link replayed gets no cookie), prints the link with `--no-browser` from outside a project, and answers the `--json` envelope. `mcp.test.ts` drives `shipfr mcp start` with the MCP SDK's own client: every tool against the CLI's `--json` data, the service started on demand, two agents sharing it and racing one edit, a killed or idle-stopped service started again, another version refused, stdout only protocol, and exit 0 when the client goes. Every test listener takes its port from the workspace's `test/ports.ts` (4300 to 4399): each test worker has its own block, the service binds the port itself and the test moves to the next port when it is taken, so a second suite on the machine can run beside it; `--port` tests have their own ports, and 4399 is never bound. `test/release-tag.test.ts` covers the tag check. The packed tarball is tested by `pnpm release:smoke`, in CI on every pull request.
