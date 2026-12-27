# ADR 0002: Ship shipfr as one bundled file

- **Status:** Accepted, 2026-11-30. Amended 2026-12-05 by SHIP-307 ([the package runs on Node 24.16.0 or later](#2026-12-05-the-package-runs-on-node-24160-or-later-ship-307)) and 2026-12-06 by SHIP-148.4 ([the bundle is an entry and the code it loads](#2026-12-06-the-bundle-is-an-entry-and-the-code-it-loads-ship-1484)). Amended 2026-12-09 by ADR 0036 ([npm, the beta's version and the Release](#2026-12-09-npm-the-betas-version-and-the-release-adr-0036)) and 2026-12-25 by SHIP-309 ([the entry refuses an older Node](#2026-12-25-the-entry-refuses-an-older-node-ship-309)) and SHIP-148.5 ([the bundle is ASCII](#2026-12-25-the-bundle-is-ascii-ship-1485)). Amended 2026-12-28 by SHIP-697 ([not on Node 25 or 26.0](#2026-12-28-not-on-node-25-or-260-ship-697)).
- **Date:** 2026-11-30
- **Task:** SHIP-9.5, the Read slice's pre-release (SHIP-9)
- **Deciders:** the maintainers

## Summary

The `shipfr` command installs from one tarball, `shipfr-<version>.tgz`, attached to a GitHub pre-release and installed with `npm install -g`. The tarball holds a single bundled file with every workspace package and third-party library inside it, so it has no dependencies, installs offline, and needs nothing else from this repo. Nothing goes to npm while the repo is private.

## Context

The Read slice ends with a pre-release the maintainers can install on a real project (doc-3: each slice ends with a tagged pre-release). Doc-3 settles the channel: while the repo is private, pre-releases are GitHub release tarballs installed with `npm install -g <tarball>`, and nothing is published to npm. It leaves to the builder the build tool and whether `apps/shipfr` bundles or depends on the workspace packages.

The workspace packages (`@shipfr/contracts`, `core`, `markdown`, `store`, `cli`) are private and not published, so a tarball cannot depend on them by name. The app also uses two libraries, commander (MIT) and yaml (ISC). The product must install with npm alone, with no native add-ons, on Node 26.13.1 or later. The license is still open (doc-2), so nothing bundled may close that choice. Every later slice reuses this packaging.

## Decision

- **One bundle.** [Rolldown](https://rolldown.rs) bundles the tsc-built `apps/shipfr/dist/bin.js` and everything it imports, except Node's own modules, into the package's `dist/bin.js`: ESM, not minified, no source map, so stack traces stay readable. `tsc -b` stays the only build; the bundle starts from its output.
- **A package with no dependencies.** `apps/shipfr/scripts/pack.ts` stages `package.json` (name, version, description, `bin`, `engines.node`, `private: true`, no dependencies, no scripts), the app's `README.md`, `dist/bin.js` and `THIRD-PARTY-NOTICES.md`, then runs `npm pack`. It fails if the bundle loads anything but Node's own modules.
- **Notices and an allowlist.** The pack script collects every bundled third-party package's name, version, license and license text into `THIRD-PARTY-NOTICES.md`, and fails on a license outside MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0 and 0BSD. Those are compatible with AGPL-3.0 and with permissive licenses, so the choice in doc-2 stays open. ShipFR itself ships no license file until the maintainers decide.
- **Never on npm.** `private: true` makes npm refuse to publish the package (EPRIVATE); no workflow holds an npm token or runs `npm publish`.
- **Versions** follow `0.<slice>.0-pre.<n>` (the maintainers' proposal): the Read slice's first is `0.1.0-pre.1`, the Agents slice starts at `0.2.0-pre.1`. Only `apps/shipfr` carries the version; the internal packages stay `0.0.0`.
- **Releases come from tags.** Pushing `v<version>` runs every check, packs, smoke-tests the installed tarball and creates a GitHub pre-release with the tarball and its SHA-256. A tag that doesn't match the version fails before anything is installed. Every release is marked pre-release while the repo is private. [Releasing](../releasing.md) has the steps.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Bundle with rolldown** | One dev dependency (already in the lockfile through Vite); one file, no dependencies, offline by construction | **Chosen** |
| Bundled dependencies: copy the built workspace packages, commander and yaml into a staged `node_modules` and pack them as `bundledDependencies` | No bundler, but a copier that must mirror pnpm's layout, and every internal package's manifest in the tarball | Rejected |
| tsdown (rolldown-based, named in doc-3) | Same output as rolldown with one more tool and its config | Rejected for now |
| Publish to npm | Simplest for users, but the repo is private and the name reservation and license are the maintainers' call (decision-6, doc-2) | Waits for a public repo |

## Consequences

- Installing needs only Node 26.13.1 or later and npm: no pnpm, no checkout, no network.
- Later slices add their entry points (the service, MCP and the web build) to the same bundle and package; a web build's static files join the staged package as files, not dependencies.
- A bundled library's license is checked on every pack, in CI on every pull request.
- Changesets (doc-3 standards) wait until there are several published packages or a public repo; release notes come from the pull request titles (`gh release create --generate-notes`).
- The bundle is about 440 kB unminified (about 110 kB packed). Minifying would save little and cost readable stack traces.

## 2026-12-05: The package runs on Node 24.16.0 or later (SHIP-307)

The installed package needs Node 24.16.0 or later, not 26.13.1, so people on the Node 24 long-term-support line can install it. Contributors keep Node 26.13.1 (`.node-version` and the root `engines`): the source and tests run `.ts` by type stripping against Node 26's types, and one pinned toolchain keeps `pnpm check` reproducible. Only the bundle has to run on the minimum.

**Why 24.16.0.** On 2026-12-05 the supported Node lines were 22 (maintenance, ends 2027-04-30), 24 (maintenance, ends 2028-04-30) and 26 (active LTS). The tarball packed from 0.11.0-pre.4 was smoke-tested with official nodejs.org builds (darwin-arm64, each checked against its SHASUMS256):

| Node | Result |
| --- | --- |
| 20.20.2, 22.23.5, 24.15.0 | Fails at load: `node:crypto` has no `randomUUIDv7` (added in 24.16.0, in no 22.x) |
| 22.23.5, with `randomUUIDv7` replaced | Fails: `node:sqlite` is experimental on 22 and prints an `ExperimentalWarning` on stderr whenever the runtime store opens, which breaks the `--json` contract |
| 24.16.0, 24.23.0, 26.13.1 | Passes all 315 smoke checks |

What the bundle needs beyond Node 22.0: `crypto.randomUUIDv7` (24.16.0), `node:sqlite` without the experimental warning (release candidate from 24.15.0), FTS5 in its SQLite, `DatabaseSync#isTransaction` (22.16.0) and commander 15's own `engines` (22.12.0). Its other built-ins, globals and syntax are older. Reaching Node 22 would need our own UUIDv7 and a filter for that warning, for a line that ends in under five months; the maintainers chose 24.16.0.

**What changes.**

- `engines.node` in `apps/shipfr/package.json`, which the pack stages, is `>=24.16.0`. The pack takes the bundle's build target from it (`node24.16.0`, `apps/shipfr/scripts/node-target.ts`) and fails on a range that isn't a plain `>=X.Y.Z`. The target lowers syntax only; the smoke test on the minimum proves the APIs.
- The Release workflow packs once on the toolchain Node, then smoke-tests that tarball on the minimum and on the toolchain Node. Locally, [releasing](../releasing.md#smoke-test-on-the-oldest-supported-node) says how to run the smoke test on the minimum.
- Code the bundle includes may use only Node APIs that 24.16.0 has. A newer one raises the minimum through a new amendment.

Windows wasn't tested (no Windows machine). What the code relies on there: the data folder in `%LOCALAPPDATA%\shipfr`, `windowsHide` on its Git calls, per-folder file watching (recursive only on macOS), `chmod` on atomic writes, `lutimes`, npm's `.cmd` shim for the `bin`, and cross-spawn inside the MCP SDK. The smoke test's network sandbox has no Windows form. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) claims Windows from 0.13.0-beta.2.

The [context](#context) and [consequences](#consequences) above name Node 26.13.1 as they stood on 2026-11-30.

## 2026-12-06: The bundle is an entry and the code it loads (SHIP-148.4)

The bundle is two files: `dist/bin.js`, the entry, and `dist/compose.js`, everything else. The entry turns on Node's compile cache, then imports `compose.js`.

**Why.** Starting the process was most of each command's time: 131 / 154 ms (p50 / p95) of `shipfr issue create`'s 174 / 207 ms through the CLI, so create missed the 200 ms budget ([performance](../performance.md)). Most of the start is V8 compiling the 4.1 MB bundle. Node's compile cache keeps the compiled code on disk, but `module.enableCompileCache()` covers only modules loaded after the call, and a one-file bundle is already compiled by the time its first line runs. A small entry that turns the cache on and then loads the rest gets the whole saving: `shipfr --version` went from 123 to 128 ms p50 (125 to 134 ms p95) to 86 to 93 ms (92 to 97 ms), and `issue create` through the CLI met 200 ms at p95 in every round, on the maintainers' home server ([performance](../performance.md#the-process-start)).

**What changes.**

- `apps/shipfr/scripts/pack.ts` bundles to the two files and fails if there is any other chunk, or if the entry holds any module but `bin.ts` and `compile-cache.ts` (only Node's own modules besides), so the cache keeps covering the rest. The second file keeps its module's name, as in the tsc build.
- The package still has no dependencies and loads nothing but Node's own modules; `bin` still names `dist/bin.js`.
- Where the cache lives, how it follows ShipFR's version and how a missing, stale, damaged or unwritable cache is handled: [the data folder](../../packages/store/docs/data-folder.md#the-compile-cache).

**Alternatives.** Setting `NODE_COMPILE_CACHE` before Node starts would cache the one file, but a `bin` can't set its own environment portably, and the variable would reach every process ShipFR starts. Re-importing the one file after turning the cache on would compile it twice on the first run and keep both copies in memory.

The [decision](#decision) and [consequences](#consequences) above say "one file" as they stood on 2026-11-30.

## 2026-12-09: npm, the beta's version and the Release (ADR 0036)

The package goes to npm as `@oneneural/shipfr` under `latest`, published by the Release workflow through npm's trusted publishing with a staged publish the founder approves with 2FA. The staged manifest drops `private: true` and gains `publishConfig.access` and an exact `repository.url`; the Release keeps `shipfr-<version>.tgz` and its `.sha256`, the same bytes npm holds. The beta's version is `0.13.0-beta.<n>`, and its Release is marked latest, not pre-release. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-npm-package-ship-198-decision-71) records the rules. Since 2026-12-25 it is published directly, with no approval ([why](0036-windows-support-release-channels-and-publishing.md#2026-12-25-a-release-publishes-to-npm-directly-ship-409)).

"Never on npm" and "every release is marked pre-release" in the [decision](#decision) above stand as they were on 2026-11-30, and the Windows paragraph of the [2026-12-05 section](#2026-12-05-the-package-runs-on-node-24160-or-later-ship-307) holds until ADR 0036's claim is made, which it was for 0.13.0-beta.2 ([the support claim](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197)).

## 2026-12-25: The entry refuses an older Node (SHIP-309)

npm only warns (`EBADENGINE`) when it installs the package on a Node below `engines.node`, and `shipfr` then failed with a `SyntaxError` about `randomUUIDv7`. Now the entry checks first: on an older Node it prints one line on stderr with the minimum, the running version and what to do, and exits 1. The package stays two files.

**What changes.**

- `dist/bin.js` holds a third module, `node-version.ts`. It compares `process.versions.node` with the minimum before the compile cache and `compose.js`.
- The minimum is `engines.node` in the package's own `package.json`, which the entry already read for its version. There is no second copy of the number and no second read, so the start takes no longer.
- The entry has to load on the Nodes it refuses. It took `enableCompileCache` and `constants` from `node:module` by name, which Node 20 and older lack, so the entry itself failed there. It now takes Node's modules by default import only, and the pack fails on a named one.
- Nothing goes to stdout: an MCP client gets no line that isn't JSON-RPC, and `--json` gives no envelope.

Checked with official nodejs.org builds (linux-x64, each against its SHASUMS256): 14.21.3, 16.20.2, 18.20.8, 20.20.2, 22.24.0, 24.0.0 and 24.15.0 print the line; 24.16.0 and 26.13.1 run. Node 12 can't parse the entry's top-level `await` and still ends in a `SyntaxError`.

**In CI** the smoke test runs the installed command with its own Node reporting itself as 22.0.0, so both Nodes it runs on cover the check with no download. That can't show that the entry links on a real old Node, so it also runs every older Node the runner's tool cache already holds. The import rule in the pack holds where there is none.

**Alternatives.** A separate launcher file that imports `bin.js` adds a third file and a module load to every start. `engine-strict` is the installing person's npm setting, not the package's. A `preinstall` script would run code at install, which the package never does, and npm can be told to skip it.

## 2026-12-25: The bundle is ASCII (SHIP-148.5)

`dist/bin.js` and `dist/compose.js` hold no character past U+007F, and no JSDoc.

**Why.** V8 holds a source that is all ASCII in one byte a character, but one `…` anywhere in it makes that two for the whole file. The idle service held the bundle's source in 11.7 MB, and holds it in 4.9 MB now; its RSS is about 11 MB lower ([performance](../performance.md#the-bundles-source)).

**What changes.**

- `apps/shipfr/scripts/pack.ts` gives rolldown `charset: "ascii"`, which writes a non-ASCII character in a string, a template, a regular expression or a name as its escape. The program gets the same text, so nothing a person reads changes.
- That option leaves comments as they are, so the pack drops JSDoc (`comments: { jsdoc: false }`), the only comments with such characters. Comments with `@license`, `@preserve` or `/*!` stay, and `THIRD-PARTY-NOTICES.md` is made from the packages' own license files, so no notice is lost. The comment that names each module stays too: a stack trace's line still leads to its source file.
- The option also leaves a tagged template's text, since its tag can read it raw. `pnpm release:pack` fails on the first non-ASCII character left in either file and names it and its place.
- The `source` of a regular expression written with such characters now reads as escapes. Nothing in the bundle reads the `source` of one of those; code that needs to should build the expression from a string.

**What it costs.** A process starts about 1 ms later, of about 107 ms ([measured](../performance.md#the-bundles-source)). Dropping JSDoc without the escapes would start 1.2 ms sooner than before, but keep two bytes a character.

**Alternatives.** Minifying drops the comments too, but costs readable stack traces ([consequences](#consequences)). A pass of our own over the output would repeat what the bundler does.

## 2026-12-28: Not on Node 25 or 26.0 (SHIP-697)

The package runs on Node 24 (24.16.0 or later) or Node 26.1.0 or later: `engines.node` is `^24.16.0 || >=26.1.0`. "24.16.0 or later" in the sections above also let in 25 and 26.0, where no command ran.

**Why.** `crypto.randomUUIDv7` came to the 24 line in 24.16.0 and to the 26 line in 26.1.0, and never to 25. On 25.9.0 and 26.0.0 the entry's check passed, and `compose.js` then failed to link with a `SyntaxError` and a stack. Node 25 has had its last release, and 26.0 has newer 26s that run, so ShipFR says no clearly there and adds no UUIDv7 of its own.

**What changes.**

- The entry still judges by the version alone, from the one range in `package.json`, which npm warns by too. Looking for the function instead would be a second rule, to change by hand each time the range does.
- Only the numbers count: a nightly or a pre-release counts as its release, so one of Node 27 runs. npm reads the range alike, but for a pre-release of 24.16.0 or 26.1.0 itself, which it warns about.
- The pack takes `>=X.Y.Z`, with any older majors before it as `^X.Y.Z`, oldest first, and fails on any other form, which the entry couldn't read. The bundle's build target stays the oldest Node, `node24.16.0`.
- `shipfr doctor` judges by core's own copy of the range, since core can't read the package and the entry can load nothing of core's. One table of versions holds the two together (`apps/shipfr/test/nodes.ts`), and a test holds every page that names the Nodes to the same words.

**Checked** with official nodejs.org builds (linux-x64, each against its SHASUMS256): 25.9.0 and 26.0.0 print the line, and 24.16.0, 24.24.0, 26.1.0 and 26.15.1 run. Every built-in those Nodes have was compared with what the bundle calls: `randomUUIDv7` is the only one it uses that a Node between 24.16.0 and 26.15.1 lacks.

**Alternatives.** Making the UUIDv7 in ShipFR's own code would run on 25 and 26.0 too, for a line that has ended and a release nobody has to stay on.
