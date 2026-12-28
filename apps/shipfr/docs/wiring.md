# How the app is wired and packed

`apps/shipfr` is the `shipfr` binary.
It wires `@shipfr/core` to the filesystem adapters in `@shipfr/store`, the service in `@shipfr/service`, its client in `@shipfr/client`, the MCP server in `@shipfr/mcp` and the command line in `@shipfr/cli`.
It holds no logic of its own.

The service serves the web app from `web/` beside `dist/`: `apps/shipfr/web/`, written by `pnpm build:web` from `apps/web`, and gitignored.
`shipfr export site` imports its renderer from `static/render.js` beside `dist/` (`apps/shipfr/static/`, also written by `pnpm build:web`, and gitignored), in the CLI's process only: `compose.ts` gives the in-process ShipFR its `site` ports (the files reader, `createSiteFolderWriter` and that renderer), and a missing renderer is `internal` with a hint to rebuild.

## Source files

### `src/bin.ts`

The only file of the app that reads `process`: argv, cwd, env, standard input and output.
It first checks this Node against the package's `engines.node` (`src/node-version.ts`): on one outside it, it prints [one line on stderr](../../../packages/cli/docs/output.md#exit-1) and exits 1.
Then it turns on Node's compile cache (`src/compile-cache.ts`) and imports `compose.ts` and everything behind it, so the cache covers all of that code and the next command starts faster.
It imports nothing else statically, and the pack fails if the entry grows past those three files.
The three must load on the Nodes they refuse, so they take Node's modules by default import (`import fs from "node:fs"`): a named import that Node lacks fails before any code runs. The pack fails on a named one.
It makes the log funnel (`src/log-funnel.ts`) over the process's stderr in the process's mode (`logModeOf`: the service's for `service start --foreground`, MCP's for `mcp start`, the CLI's otherwise), passes it to `main`, and sends an `uncaughtException` or `unhandledRejection` through it as one `crash` line, written synchronously, then exits with 1 as Node would.
In the service and MCP it also routes the console and Node's warnings through the funnel (`routeConsole`), and `compose.ts` sends the CLI's stderr in the service through it (`funnelledOutput`).

### `src/log-funnel.ts`

The one funnel every log line goes through ([ADR 0033](../../../docs/adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#private-logs-ship-105-call-6)): core's `logLine`, with the credentials this process holds (`hold`: the service token `runService` made, MCP's claim token and the service token it reads, each holder token the CLI reads).

- `service`: `<ISO time> <code>: <message>`, for `service.log` (the service's stderr).
- `mcp`: `shipfr <code>: <message>`, for MCP's client.
- `crash`: an uncaught error, in the service's form.

### `src/stall-watch.ts`

A thread of the service's process that says which file keeps the service busy: every project runs on the service's one thread, so while it is on a file it answers nobody and can log nothing.
The store and core say which file they work on (`ContentReader.workingOn`), and `createStallWatch` (`@shipfr/service`) keeps that in memory both threads share.
When the service hasn't turned for 2 s and is on the same file, this thread writes a `busy` line to the log and [`service/busy.json`](../../../packages/store/docs/data-folder.md#the-services-files); both end when the service goes on.
A command that gets no answer in time, and `service start`, `status` and `stop`, read that note (`src/busy.ts`) and name the file and the project. The service never sends it, so a page on another computer doesn't get it.
It is a file of its own in the package (`dist/stall-watch.js`), since a thread starts from one.

`test/log-paths.test.ts` fails on a write to stderr, stdout or an appended file anywhere else in the source.
Where the cache lives and how it is kept: [the data folder](../../../packages/store/docs/data-folder.md#the-compile-cache).

### `src/compose.ts`

Builds the in-process `ShipfrApi`, and for the service `createServing`:

- core's reconciler over the same adapters, with the service's event log behind it;
- the api over the reconciler's sink;
- `createProjectWatching` over the store's `watchProjectFolders`.

The CLI in-process gets no sink and no watching.

The adapters:

- the data folder, from `SHIPFR_HOME` or the platform default;
- the home, from `SHIPFR_PROJECTS_HOME` or `~/ShipFR` (with the variable set, the home's calls run in-process, so it is always the command's own);
- the file registry, the content store and the project locks;
- the system clock and UUIDv7 IDs.

It gives the CLI:

- standard input, read only for `--body-file -`;
- file reads relative to the current folder, for `--body-file PATH`;
- stdout and stderr that drop output once their reader has gone (`shipfr issue list | head -1`), so a closed pipe ends in the command's own exit code rather than a stack trace.

Tests can also pass:

- failing `fileOps`, to simulate a full disk;
- their own standard input;
- `service: "off"`, to run in-process while a service runs;
- `watch`, for the service's watching: a folder watcher that fails, a hold inside each reconcile's lock, a sweep interval.

### `src/local-client.ts`

Every client this app makes for the local service: `createLocalClient`, over a `fetch` of its own on `node:http` whose agent asks no proxy, whatever the environment and Node's options say ([ADR 0003](../../../docs/adr/0003-one-local-service-per-user.md#2026-12-26-calls-to-the-service-never-go-through-a-proxy-ship-513)). It keeps its connections for the next call. A test fails on another source file here that calls the service its own way.

It sends a call the service refused because it couldn't check who is calling (`owner_unchecked`, [the owner check](../../../packages/service/docs/http-api.md#the-owner-check)) once more: the same request, key included, under the same time limit, and not once the caller has cancelled. Nothing ran the first time, so a write is safe to send again. No other refusal is sent again, and `packages/client` itself never retries.

### `src/routed-api.ts`

The `ShipfrApi` the CLI gets.
For each command it reads the service's record and sends the call through `@shipfr/client`.
It runs in-process instead when:

- no service runs;
- nothing listens at its address (the request was never sent);
- the service refused the call because it is stopping (`details.reason: "stopping"`: it never ran);
- the connection closed with no answer and the service's files show it stopped cleanly (`closedUnanswered` and `stoppedCleanly`): a clean stop never cuts a call it ran ([HTTP API](../../../packages/service/docs/http-api.md#lifecycle));
- the service has another API major, or is older and lacks this call or would answer it wrongly (`API_SINCE`), with a `service.version_mismatch` warning.

A newer service is used as it is, and an older one at its own API version, with a warning ([`older-service.ts`](#srcolder-servicets)). No command replaces it.

Any other call that was sent and lost its answer is reported, never run again: it may have been applied.

A [read-only](../../../packages/cli/docs/output.md#read-only) run (`--read-only` or `SHIPFR_READ_ONLY`) gets another `ShipfrApi`, `readOnlyApi`: `mcp-api.ts`'s `serviceApi` with `readOnly`, so every call goes through the service with its read token and none runs in-process, except `checkHealth` (`shipfr doctor`), which only reads.
The CLI switches to it once Commander has parsed the global flag; the in-process calls `SHIPFR_PROJECTS_HOME` makes go through the service too.

`shipfr project check` is no `ShipfrApi` call: `compose.ts` gives the CLI `checkProject`, core's check over the content store, the `.shipfr/` listing, doctor's seal check (`createSealChecks`), and the registry and Git reader to find the project of a folder with no descriptor, always in this process, read-only runs included. It reads the registry and uses no index, lock or runtime store, so nothing in the data folder changes ([ADR 0037](../../../docs/adr/0037-the-published-file-format-its-corpus-schemas-and-project-check.md#shipfr-project-check-call-3)).

### `src/older-service.ts`

What every client shares about a service of another version ([ADR 0004](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-26-a-service-of-another-version-ship-421)): how it fits (`fitOf`, core's `serviceFit` over the record, or the service's status when the record doesn't say its API), whether it lacks a call (`lacks`), and the words that say it is older, why it was left and what to do.

### `src/service-control.ts`

Runs the `service` commands:

- `start` spawns `shipfr service start --foreground` detached (standard input ignored, output to `service/service.log`, its own session) and waits up to 10 s for it to answer.
  It starts this process's own Node and script, or once an upgrade removed one of them, the installed `shipfr` (`starterOf`, over the store's `installedShipfr`; [the rule](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-28-a-session-whose-own-files-are-gone-ship-685)). MCP and the read-only CLI start the service here too.
  `judged` holds the installed one's service to the rules for another version: an older one is used and said to be older, one of another API major is stopped again and said as such.
  A child process gets its `error` listener before anything is awaited: Node tells a failed start in the next tick, and an `error` nobody listens for ends the process.
- `--foreground` runs `runService` in this process, with a new event log for its stream and the watching `createServing` builds.
- `open` starts the service when none runs, reads the project the folder (or `--project`) names and answers the board's address on that project's page; there is no sign-in ([ADR 0023](../../../docs/adr/0023-the-board-opens-without-signing-in.md)).
- `status` and `stop` ask the running service. `stop` answers only once the service's pid has exited (`isProcessAlive`, polled for up to 60 s, since closing its file watchers can block for that long on a busy macOS).
- `start` and `stop` remove files a stopped service left.
- `stop` marks that it was asked for before it looks for a service, and that calls off every start in the background that is under way ([the rule](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-29-a-stop-calls-off-the-starts-under-way-ship-757)).
  A start reads the mark before anything else and hands it to the service in `SHIPFR_SERVICE_AFTER_STOP`; the store's `claim` compares it. `replaceOlder` keeps the mark of the start it belongs to, and its own stop makes none. `--foreground` run by anyone else has no mark, so nothing calls it off.
- `replaceOlder` replaces an older service, or says why it stays ([the rule](../../../docs/adr/0004-mcp-through-the-local-service.md#2026-12-26-a-service-of-another-version-ship-421)). `start` and `open` use it, and MCP through `mcp-api.ts`.
  It writes `service/replacing.json` with O_EXCL, so one process does it at a time, stops the service with that service's own token, and starts the next one.
  Whichever process starts the next service reads that note, so it gets the old one's port and settings and none of the starter's own `SHIPFR_*` variables or home (`handoverEnv`). The new service logs what it replaced and removes the note.
  `SHIPFR_SERVICE_BACKGROUND` is how a background start tells the service that ShipFR started it. Nothing else sets it, nor `SHIPFR_SERVICE_AFTER_STOP`.
- `set` writes the port and network settings in `config.json` (the store's `createServiceSettings`) and compares them with a running service's to say whether it needs a restart ([ADR 0022](../../../docs/adr/0022-the-service-can-listen-on-the-local-network.md)).
  `start` and `--foreground` read them at every start: the port when neither `--port` nor `SHIPFR_SERVICE_PORT` gives one, and `network` for `runService`.
  When a background start's service exits on a taken port, `start` answers the same `port_in_use` error the service logged, and on a refused one (EACCES) the same `port_reserved` error.
  The background service is spawned detached, with no stdin, its output to its log, from the data folder, and `windowsHide`, so Windows opens no console window for it (`serviceSpawnOptions`).
- `open` adds the same page at each network address the running service reports (`network_urls`).
- `status` adds the settings as `config.json` has them now.

`SHIPFR_SERVICE_PORT` and `SHIPFR_SERVICE_IDLE_MS` come through `AppIo.env`.

### `src/browser.ts`

Opens a link in the person's browser for `shipfr open`: the program in `BROWSER` if set (on Windows found on the `PATH` and started by its full path, never one from the working folder), else `open` on macOS, `rundll32.exe url.dll,FileProtocolHandler` on Windows (from the system folder, never the `PATH`) and `xdg-open` elsewhere.
It starts it detached, with no shell and no console window, the link one argument (`browserCommand` builds it per platform).
Tests pass their own `browser` in `AppIo`.

### `src/mcp-api.ts`

The `ShipfrApi` the MCP server gets: always through the service, never in-process. `serviceApi` is that, with every method; `mcpApi` adds MCP's two own rules (a review is refused, `health_check` runs here with no service of this version).

- Each call reads the record. With none or a stale one, it starts the service through `ServiceControl`, and a call that never ran is sent once more: never sent, refused by a stopping service (after its record is gone, up to 5 s), or cut off with no answer by a clean stop, as the CLI judges it.
- Calls that wait share one start. A call made after a `service stop` never shares one from before it, which that stop called off: it makes its own.
- A keyed write or a holder's claim call whose answer was lost is sent once more too, after the service that lost it answers its status again or is gone (up to 5 s).
- An older service is replaced when it may be, once for all calls that wait, and looked at again at most every 30 s. One that stays is used at its own API version, and a call it lacks is `service.version_mismatch`, unsent. A newer one is used as it is; another API major is `service.version_mismatch`.
- `mcp doctor` itself never replaces a service, but the `mcp start` it runs is a real one, and may.
- With `readOnly` ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md)), every call and status poll carries the record's `read_token`, never its `token`; a record without one is `service.version_mismatch` (`details.reason: "no_read_token"`).

### `src/mcp-control.ts`

Runs `shipfr mcp start`: the server on the process's stdin and stdout, logs on stderr, the service started at once in the background, and exit 0 when stdin closes.
A read-only session (`read_only`) gets `mcpApi` with `readOnly`, `access: "read"` on its server, and no claim token.

## Release scripts

`scripts/` holds the release tooling, which reads `process` as tools do.
[Releasing](../../../docs/releasing.md) says how they are used.

### `scripts/pack.ts`

Bundles and packs the tarball:

- into two files, the entry `dist/bin.js` (only `bin.ts`, `compile-cache.ts` and `node-version.ts`, with no named import of a Node module) and `dist/compose.js` (the rest), failing on any other split;

- with the licenses of code a package carries inside its own files, listed in `vendored.ts` with their texts in `licenses/`;
- judging each license in `third-party.ts`: the allowlist, an SPDX `OR` by its allowed alternative, and the few manifests without a `license` field by their license file;
- adds the built web app and the site renderer and checks their packages' licenses too (OFL-1.1 only for font files);
- stages the manifest `@oneneural/shipfr` (`npm-package.ts`) and renames npm's `oneneural-shipfr-<version>.tgz` to the Release's `shipfr-<version>.tgz`.

### `scripts/smoke.ts`

Installs a tarball offline, checks its manifest, that `npm publish --dry-run --tag latest --access public` passes on it and that a Node it doesn't run on is told so (`old-node.ts`), and runs, with outbound network denied (`sandbox-exec` on macOS, `unshare` on Linux):

- the Read journey, field edits, a clear, labels, an estimate, a body edit, a move with `project relocate`, a closed pipe and a quoted `no`;
- dependencies and blocks, workflows with gated moves, acceptance criteria and issue creation;
- claims: a race between two processes, a reset, a stale owner refused;
- writes killed mid-way and retried to one receipt;
- Git worktrees on one queue across a branch switch;
- a mounted docs folder with links and search (by words, ID and path, the same with `index.sqlite` deleted and rebuilt, claims unchanged);
- the local service, with its event stream and an edit made outside ShipFR;
- `mcp start` driven by hand-written JSON-RPC;
- `open --no-browser` with the board's address, an old sign-in link, the app's page and script, a document page and API calls with no token or cookie, and the refusals of another site's page and a stop without the token.

Then:

- the journey helper twice, the second time with no `git` on PATH;
- a project in the ShipFR home bound to a repository and reached from its worktree, with a sub-issue, a milestone and a note there;
- the synthetic Backlog.md fixture imported: dry run, apply, verify with zero differences.
- a backup of that project with a live claim, restored on a second HOME and SHIPFR_HOME with the same files and IDs, no claim live, a verify that finds nothing lost and nothing to upgrade;
- the move from a tarball install of the old `shipfr` package to `@oneneural/shipfr`, on a prefix of its own;
- a stranger's first run (`first-run.ts`).

### `scripts/journey.ts`

The journey helper, against the installed `shipfr`, printed as Markdown:

- two scripted MCP agents racing for a claim;
- a stale edit;
- the service killed mid-write and recovered;
- the search index deleted and rebuilt;
- an agent refused Review until it checks its acceptance criteria;
- two launchers racing through the launch recipe;
- the agent loop: the doctor, two agents under profiles racing for one issue, the context pack, progress, a handoff, a reconnect, the criteria and Definition of Done checked, the submit.

With `--without-git` it runs only the agent loop, outside Git.

### `scripts/first-run.ts`

A stranger's first run, end to end, on the packed tarball installed into a prefix, HOME and SHIPFR_HOME of its own ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)). Nine steps, each failing with its number, its name and the command's output:

- install offline, into a prefix not yet on PATH;
- bare `shipfr`;
- completion in bash, zsh and fish, and PowerShell's script printed;
- `doctor` finding the planted problem (no `shipfr` on PATH) with its fix, then passing;
- the web's first run in Chrome, and **Add a folder you have**;
- **Mount a folder** from the browser;
- a `TODO.md` imported as a Markdown backlog, shown on the board;
- a copy of the project forked;
- a site exported and opened from `file://`: search, a result's page, a link between documents, no request outside the folder.

Without Chrome the browser parts go through the CLI and are named as skipped (smoke then prints a warning), and in CI they fail, as the browser tests do. Its PATH holds only Node and Git, so no system-wide `shipfr` stands in for the installed one; each shell runs by its absolute path. SIGTERM or SIGINT stops the service and Chrome before it exits. `smoke.ts` runs it last; `node apps/shipfr/scripts/first-run.ts [tarball] [--port <n>]` runs it alone.

### `scripts/old-node.ts`

What `smoke.ts` and `test/old-node.test.ts` share to run `shipfr` on a Node the package doesn't run on without downloading one: a preload that makes this Node report another version and refuse to load `compose.js`, and the real ones in a GitHub runner's tool cache.
It also finds the named imports the pack refuses in the entry.

### `scripts/offline-install.ts`

What `smoke.ts` and `first-run.ts` share to install a tarball offline: npm's environment (a temporary prefix, cache and config, and a registry at a dead local address) and finding the tarball `release:pack` wrote.

### `scripts/npm-package.ts`

The package npm gets: its name, `@oneneural/shipfr`, the repository URL trusted publishing checks, the staged manifest `pack.ts` writes, and the tarball's two names (npm's and the Release's).

### `scripts/release-tag.ts`

Checks a tag against the version, and that the commit checked out is on `origin/main` as last fetched; without the history to tell, it fails and says so. A maintainer runs it before making the tag, and the Release workflow before anything else ([tag the merge commit](../../../docs/releasing.md#2-tag-the-merge-commit)).
In the Release workflow it also writes the release's kind: a pre-release for `-pre.<n>`, latest for the beta's `-beta.<n>`. `compareVersions` orders two versions, for `npm-publish.ts`.

### `scripts/npm-publish.ts`

The Release workflow's publish: checks the Release's tarball against its `.sha256`, publishes it to npm under `latest` through trusted publishing, and waits until npm serves those bytes.
A version already there with the same bytes is a success, so a rerun is safe ([how the publish job works](../../../docs/releasing.md#how-the-publish-job-works)). `--registry` and `--wait` are for its test, which runs the real npm against a fake registry.

### `scripts/private-refs.ts`

Not a release script: `pnpm lint` runs it. It fails on a private reference in any Markdown or MDX file Git tracks or would add (test fixtures aside), and on an agent name of ours in any file under `packages/*/src` or `apps/*/src`, printing `file:line:column  rule  match`. The rules are shapes, so the file names nothing private: a maintainer's agent names, home paths and folders, the organisation's other repositories, email addresses, tracker IDs and process roles (the last two allowed in the ADRs, whose README explains them). Product examples such as `m-1`, `decision-1` and `/Users/dana` are allowlisted there.

### `scripts/own-keys.ts`

Not a release script: `pnpm lint` runs it. It fails on a lookup of a plain-object table by a computed key that doesn't check the key is the table's own, in any `.ts` or `.tsx` file under `packages/*/src` or `apps/*/src` that Git tracks or would add, printing `file:line:column  rule  match`. A table is a name declared with a `Record<string, …>` or `{ [key: string]: … }` type and an object literal; a read of one by a computed key (`TABLE[key]`, `TABLE?.[key]`, a counter's `TABLE[key] += 1`) or an `in` test needs `Object.hasOwn(TABLE, ` on its line or the three before it, and a key cast `as keyof typeof` is always a finding. A write alone is not. It reads the text, not the types, so these are outside it, and you guard them by hand:

- a table built by a function, parsed YAML or JSON, or a parameter;
- a table imported from another file;
- a table typed by a type alias or with `satisfies Record<…>`;
- a lookup whose key starts on the next line (`TABLE[` at a line's end);
- a destructured read (`const { [key]: value } = TABLE`).

## The installable package

The installable package is one tarball, `shipfr-<version>.tgz`, attached to each GitHub Release, and the same bytes go to npm as `@oneneural/shipfr` ([ADR 0002](../../../docs/adr/0002-ship-shipfr-as-one-bundled-file.md), [ADR 0036](../../../docs/adr/0036-windows-support-release-channels-and-publishing.md#the-npm-package-ship-198-decision-71)). It holds:

- `dist/bin.js` and `dist/compose.js`: the whole command, the local service and the MCP server included. `bin.js` is the entry, a few kB that turn on Node's compile cache and import `compose.js`, which holds the rest. Every ShipFR package and its libraries are bundled in: commander, yaml, mdast-util-from-markdown (for document titles), hono, @hono/node-server, zod and the MCP SDK (@modelcontextprotocol/server and core). It loads nothing but Node's own modules.
- `web/`: the web app the service serves (`index.html` and content-hashed scripts, styles and fonts), built from `apps/web` ([ADR 0007](../../../docs/adr/0007-the-web-app-packaging-and-sign-in.md)).
- `static/render.js`: the static site's renderer, built from `apps/web/src/static/render.tsx`, which `shipfr export site` imports only when it runs ([ADR 0034](../../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#rendering-and-links-call-10)).
- `LICENSE`: ShipFR's license, AGPL-3.0-or-later.
- `THIRD-PARTY-NOTICES.md`: the bundled libraries' licenses, including those the MCP SDK carries inside its own files (ajv, ajv-formats, content-type, fast-deep-equal, fast-uri, json-schema-traverse). A second section holds those of the web app: React, TanStack Router and Query, Base UI, Lucide, Tailwind CSS and the rest, and the Inter and Geist Mono fonts under the SIL Open Font License 1.1. A third holds those the site renderer bundles.
- `package.json`: `@oneneural/shipfr`, public (`publishConfig.access`), with the one `shipfr` command, `engines.node`, `repository.url` exactly as npm's trusted publishing checks it, and no dependencies (`scripts/npm-package.ts`). The workspace package stays `shipfr`.
- `README.md`: the app's README.
