# Working on ShipFR

Rules for every agent and person changing this repo. Everything you need is in the clone: this file, [README.md](README.md), [ARCHITECTURE.md](ARCHITECTURE.md), the ADRs in [docs/adr/](docs/adr/README.md) and each package's README and `docs/`. People start with [CONTRIBUTING.md](CONTRIBUTING.md).

## What this repo is

ShipFR is a local-first way to plan, document and ship with your coding agents: issues, docs and decisions in one place, a powerful agent harness for solo developers building complex software. One engine holds every rule, and three clients use it: a CLI, an MCP server and a web app. The data is Markdown files in the user's project, and they stay the user's: ShipFR changes only the bytes it means to change.

## Setup and commands

You need Node 26.13.1 or later (`.node-version`) and pnpm 12 (`packageManager` pins the version, and pnpm switches itself to it). The browser tests need Google Chrome installed. The installed package runs on Node 24 (24.16.0 or later) or Node 26.1.0 or later (`engines` in `apps/shipfr/package.json`, ADR 0002).

```bash
pnpm install
pnpm check            # build, web app, site, types, Biome, sherif, knip, private references, own keys, then every test
pnpm test             # every test (after a build)
pnpm format           # fix formatting and import order
pnpm release:pack     # pack the installable tarball
pnpm release:smoke    # install that tarball in a temporary prefix and run it end to end, offline
pnpm release:upgrade <last .tgz>   # run the last release and the packed one against each other (docs/releasing.md); not part of check
pnpm docs:images      # make the docs' screenshots again (docs/assets/README.md says when)
pnpm docs:schemas     # write the file format's JSON Schemas, docs/format/schemas/, after changing one in contracts
pnpm bench            # measure the performance budgets on the 19.7 fixture (docs/performance.md); not part of check
pnpm api:reference    # write the HTTP API's reference, packages/service/docs/openapi.json, after a route, input or guard change
pnpm test:durations   # write test/durations.json, each test file's time in CI that CI's shards are split by, from downloaded reports (docs/releasing.md)
```

`pnpm check` runs, in order: `tsc -b`, `pnpm build:web`, `pnpm build:site`, each package's `tsc --noEmit` over its source and tests, `biome ci` (which also keeps Node's modules out of `packages/core/src`), `sherif`, `knip`, the private-reference and own-keys checks, then Vitest. Run one package's tests with `pnpm vitest run --project core`.

Run your build of `shipfr` from the checkout:

```bash
pnpm build && pnpm build:web
alias shipfr="node $PWD/apps/shipfr/dist/bin.js"
export HOME="$(mktemp -d)"   # try it in a throwaway home, never on your own projects
```

The committed `.mcp.json` gives coding agents ShipFR's MCP server (`shipfr mcp start`) if `shipfr` is on your PATH. Working on the code doesn't need it.

## Stack rules

- **Node 26 and pnpm 12, pinned,** for development. The shipped bundle runs on Node 24 (24.16.0 or later) or Node 26.1.0 or later: don't use a Node API that 24.16.0 or 26.1.0 lacks in code the bundle includes, and smoke it on 24.16.0 ([releasing](docs/releasing.md#smoke-test-on-the-oldest-supported-node)). TypeScript strict, ES modules only.
- **Erasable syntax only:** no enums, namespaces or parameter properties, so Node runs `.ts` by type stripping. Use `import type`, and write `.ts` on relative imports (`tsc` rewrites them in `dist`).
- **No default exports, no `any` outside tests, explicit return types on public functions.** Each package has one public entry, `src/index.ts`.
- **Add a library with `pnpm add` in the package that uses it.** Versions several packages share go in the catalog (`pnpm-workspace.yaml`, used as `catalog:`). Internal packages are `workspace:*`. A release must be a day old before it installs (`minimumReleaseAge`); keep that gate on.
- **Add a package only when a change needs it.** Shared packages publish built ESM (`dist/`) through `exports` with types. Never import another package's files by path.

## Packages and boundaries

| Package | Owns | Never |
| --- | --- | --- |
| [`packages/contracts`](packages/contracts/README.md) | Types and constants every package shares: records, diagnostic and error codes, the API, the `--json` envelope | Has runtime dependencies or logic beyond constant tables |
| [`packages/markdown`](packages/markdown/README.md) | Parsing frontmatter and bodies, and splicing a change into the original bytes ([editing profile](packages/markdown/docs/editing-profile.md)) | Reads or writes files; re-serialises YAML or Markdown |
| [`packages/core`](packages/core/README.md) | Every rule: validation, commands and queries over ports ([docs](packages/core/docs/)) | Imports `node:*`, the filesystem, the clock or an adapter; formats output |
| [`packages/store`](packages/store/README.md) | The filesystem and SQLite adapters: project files, locks, the runtime store, the search index, atomic writes, watching ([data folder](packages/store/docs/data-folder.md)) | Decides a rule; writes during a read |
| [`packages/service`](packages/service/README.md) | The local service: the HTTP API, its token and checks, what a browser may call, the event stream, serving the web app ([HTTP API](packages/service/docs/http-api.md)) | Decides a rule; listens beyond 127.0.0.1 unless the person turns on the network setting; logs a body or the token |
| [`packages/client`](packages/client/README.md) | `ShipfrApi` over `fetch` to the service, and the event subscription | Imports `node:*`; retries a request |
| [`packages/mcp`](packages/mcp/README.md) | The MCP server's tools over one `ShipfrApi` ([tools](packages/mcp/docs/tools.md)) | Finds or starts the service; reads `process` or files; decides a rule |
| [`packages/cli`](packages/cli/README.md) | Commands, human output, `--json` envelopes and exit codes ([output](packages/cli/docs/output.md)) | Reads `process`; calls core or the store directly |
| [`apps/web`](apps/web/README.md) | The web app: screens, routes, the query cache, live updates | Imports core, the store, the service, `node:*` or any of `markdown` but `@shipfr/markdown/wiki-links`; sees the token |
| [`apps/site`](apps/site/README.md) | `shipfr.dev`, the website and docs: static pages, the theme, the Cloudflare build settings | Makes a request to another origin; ships in the `shipfr` package |
| [`apps/shipfr`](apps/shipfr/README.md) | The `shipfr` binary: wires everything, picks the service or in-process per command | Holds logic; reads `process` outside `src/bin.ts` |

Dependencies point one way:

- `contracts` ← `markdown` ← `core` ← `store` ← `service`
- `contracts` ← `client` ← `apps/web`
- `markdown` ← `apps/web` through `@shipfr/markdown/wiki-links` only (the wiki link syntax and resolver, which import nothing at runtime but the contracts), so every client reads wiki links alike
- `contracts` ← `mcp`, and `contracts` ← `cli`
- everything ← `apps/shipfr`, which gives the CLI and MCP their client and serves the web app's build

The full picture is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Tests

- **Test first.** Tests live in each package's `test/` folder, one Vitest project per package (`vitest.config.ts`).
- **Ports come from `test/ports.ts`** (4300 to 4399; `SHIPFR_TEST_PORTS` gives a checkout its own block). A listener binds its port itself and moves to the next when it is taken or refused (EACCES, a port Windows reserves); never probe a port and bind it later.
- **No real HOME, no network.** A test that needs files uses a new temporary folder. Use temporary fixture projects and fake providers, never your own accounts or data. The run fails, naming the test, if a test reaches the real `~/ShipFR` (`test/real-home.ts`).
- **A process a test starts gets its environment from `childEnv`** (`test/child-env.ts`), which on Windows points USERPROFILE into the test's HOME; the run refuses node started with any other. A stand-in for a program ShipFR starts (Git, a browser) comes from `test/program.ts`, which Windows can run without a shell. A `shipfr` on PATH comes from `test/shipfr-shim.ts`: `shipfr.cmd` there.
- **No service outlives its test.** apps/shipfr's `machine()` stops every service of its data folder after each test, one still starting included; the run fails at its end if one still runs (`test/services.ts`). A test that starts a service elsewhere stops it itself.
- **An ended process's id is soon another's,** on Windows within seconds. A test that needs an id nobody has uses `NO_PROCESS`, one that ends a process it isn't the parent of notes it first (`noted`, `end`: `test/processes.ts`), and one that needs a killed service uses `killService` (`apps/shipfr/test/service-harness.ts`).
- **A clean-up removes its temporary folder with `removeFolder`** (`test/temp.ts`): Windows holds a folder for a moment after a program in it ended, and only that one waits for it, up to 5 s.
- **Timeouts.** A test that starts a process gets 60 s (`test/timeouts.ts`). Every other test keeps Vitest's defaults (on Windows, 20 s a test: its runners' file work is at times several times slower) and sets its own only to go above them.
- **Pass on a loaded machine.** A unit test stays well under Vitest's 5 s at a load near 30: a property loop compares plainly and calls `expect` only on a failure, and a wait is on a lock, a promise or a fake clock, never a real timer's length. Writers that queue on a lock file on purpose wait longer than its 2 s default (`packages/store/test/queued.ts`), and racing `shipfr` commands go through `turn` (`apps/shipfr/test/racing.ts`).
- **No test depends on today's date.** `machine().run` has a fixed clock and a service has the real one: an in-process write the service judges by its age (a receipt's 7 days, activity's 90) uses `runNow` ([testing](apps/shipfr/docs/testing.md#two-clocks)).
- **Speed budgets** compare CPU time (`process.cpuUsage`) with a baseline taken in the same run, never the wall clock. The end-to-end tests' product budgets (a live change within 2 s) are the one exception: they stretch with the machine's load through `test/budgets.ts`, and every other end-to-end wait is an arrival check.
- **File-event tests** run after the rest, one file at a time, as the projects `store-watch` and `shipfr-watch` (`vitest.config.ts`), because a busy macOS `fseventsd` is slow or drops events. A test that waits for file events goes there and uses `test/file-events.ts`.
- **Browser tests** (`apps/shipfr/test/*web*`, `apps/site/test/*.e2e.test.ts`) use playwright-core with the installed Google Chrome, never a downloaded browser, against the built web app or site. `test/chrome.ts` starts it, with requests intercepted from a page's start. Without Chrome they skip locally and fail in CI.
- **The platform suite** (`test/platform.ts`) is the tests of the seven areas Windows support rests on ([ADR 0036](docs/adr/0036-windows-support-release-channels-and-publishing.md)). `SHIPFR_TEST_SUITE=platform pnpm test` runs it; on Windows and macOS it runs through `.github/workflows/ci.yml`, which is switched off ([releasing](docs/releasing.md#run-the-tests-on-windows)), so say in the pull request when a change there is untested. A skip there names its reason in its title and skips through `it.skipIf` (`it.skipIf(why !== undefined)(skipped(title, why), …)`, `test/skips.ts`); `platform-suite.test.ts` fails on either missing.
- **Fixtures are byte-exact** (`.gitattributes` marks `test/fixtures/` as `-text`). Never let an editor or formatter touch them.
- **One heavy run at a time.** `pnpm check`, the full test run and the release smoke each load the machine; don't run two at once.

## Durable data

The user's files are the product. Treat every write to them with care:

- **Explicit revisions.** A write names the revision it read and fails visibly if the file changed since.
- **Source-preserving edits.** Splice the change into the original bytes; never re-serialise YAML or Markdown or rewrite a body.
- **Failure-case tests** for every write path: a stale revision, a killed write, a malformed file, a file changed outside ShipFR.

The file format is [specified in `docs/format/`](docs/format/README.md), with [ADR 0001](docs/adr/0001-file-format-v1.md) as its history; what an edit may change is the [editing profile](packages/markdown/docs/editing-profile.md).

## Verify through the user's entry point

Tests passing is not enough. Use the change the way a user would, in a temporary HOME:

- a CLI change: run the command from a project folder;
- an MCP change: call the tool from a client, or through `shipfr mcp start`;
- a web change: exercise it in a browser, in light and dark themes.

Put the commands you ran and what you saw in the pull request, so a reviewer can repeat them.

## Docs move with the code

- **Three levels, checked on every change:** the repo root (`README.md`, `AGENTS.md`, `ARCHITECTURE.md`, `docs/`), each app (`README.md`, `docs/`) and each package (`README.md`, `docs/`). Update what your change affects, at the minimum needed.
- **A README is the short entry** at its level: what it is, how to run and test it, links. How it works goes in that level's `docs/`.
- **The user docs are the site's pages,** in `apps/site/src/content/docs/`, served at [shipfr.dev/docs](https://shipfr.dev/docs/). A change a user sees updates its page there; how to write one is in [apps/site/README.md](apps/site/README.md#write-the-docs).
- **Architecture decisions** are ADRs in `docs/adr/`; how to write one is in [docs/adr/README.md](docs/adr/README.md).
- **UI changes** follow the design system in `DESIGN.md` and update it together with `apps/web/src/styles.css`.

## Git, commits and pull requests

- **One branch per change**, `type/short-summary` (for example `feat/issue-search`), from `main`.
- **Labels come from the branch and the paths.** A pull request gets a `type:` label from its branch prefix and `area:` labels from the paths it changes (`.github/labels.yml` defines them, `.github/labeler.yml` holds the rules). Add `needs: maintainer` by hand when it waits for a decision.
- **[Conventional Commits](https://www.conventionalcommits.org/):** `type(scope): summary`, lowercase and imperative, for example `fix(store): keep the lock when a write fails`.
- **Sign off every commit** (`git commit -s`) to certify the [Developer Certificate of Origin](https://developercertificate.org/).
- **No test runs on GitHub for a pull request.** `pnpm check`, `pnpm release:pack` and `pnpm release:smoke` on its last commit are the proof ([what runs where](docs/releasing.md#what-runs-where)).
- **Scope each commit to the change.** Look at the staged paths (`git diff --cached --stat`) before you commit.
- **Keep out of Git:** secrets, env files, dependencies, caches, build output and temporary files.
- **Before a pull request,** `pnpm check`, `pnpm release:pack` and `pnpm release:smoke` pass locally.
- **The pull request says** what changed and why, how you verified it (commands and results), the checks you ran, and the docs you updated. The maintainers squash-merge it.

## Writing

For docs, comments, commit messages and pull requests:

- **Short and plain.** Lead with the result. Sentence-case headings, short paragraphs, lists for parallel items, tables for comparisons.
- **One idea per line in Markdown;** keep lines under about 300 characters.
- **ISO dates** (`2026-12-05`).
- **No em dashes.** Use commas, colons, parentheses or separate sentences.
- **Relative links** between files in the repo.

## Security and secrets

- **Never commit credentials,** and never print or copy their values into code, tests, logs or docs.
- **The service listens on 127.0.0.1 only** unless the person turns on the network setting ([ADR 0022](docs/adr/0022-the-service-can-listen-on-the-local-network.md)); then only for this machine's own addresses, from private peers. It needs its per-session token, except on the web app's own routes from its own pages, which need no sign-in ([ADR 0023](docs/adr/0023-the-board-opens-without-signing-in.md)), and never logs a request body or the token.
- **Nothing ShipFR does reaches the network.** The CLI, the service, MCP and the web app work offline; don't add an outside request.
- **Look up a table by its own keys.** A plain object inherits `constructor`, `toString` and `__proto__`, so a lookup keyed by text a person or a file gives uses `Object.hasOwn(table, key)` or a `Map`. `pnpm lint` runs `apps/shipfr/scripts/own-keys.ts`, which fails on a computed read or `in` test of a `Record<string, …>` object literal without that guard, naming the file, line and rule.
- **No private references.** `pnpm lint` runs `apps/shipfr/scripts/private-refs.ts`, which fails on a maintainer's agent names, home paths, folders, addresses, other repositories or tracker IDs (outside the ADRs) in Markdown, naming the file, line and rule. It checks the source under `packages/*/src` and `apps/*/src` for agent names too: an example agent there is `agent-1`. A new product example goes in its allowlist.
- Report a vulnerability privately, as [CONTRIBUTING.md](CONTRIBUTING.md#security) says, not in a public issue.
