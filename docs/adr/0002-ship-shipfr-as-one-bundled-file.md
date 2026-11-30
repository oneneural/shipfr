# ADR 0002: Ship shipfr as one bundled file

- **Status:** accepted (decision-16, founder 2026-11-30; before that, the coordinator approved the approach in SHIP-9.5's plan review, 2026-11-30; packaging is the builder's call in doc-3)
- **Date:** 2026-11-30
- **Task:** SHIP-9.5, the Read slice's pre-release (SHIP-9)
- **Deciders:** drafted by the executor, reviewed by the coordinator

## Summary

The `shipfr` command installs from one tarball, `shipfr-<version>.tgz`, attached to a GitHub pre-release and installed with `npm install -g`. The tarball holds a single bundled file with every workspace package and third-party library inside it, so it has no dependencies, installs offline, and needs nothing else from this repo. Nothing goes to npm while the repo is private.

## Context

The Read slice ends with a pre-release the founder can install on a real project (doc-3: each slice ends with a tagged pre-release). Doc-3 settles the channel: while the repo is private, pre-releases are GitHub release tarballs installed with `npm install -g <tarball>`, and nothing is published to npm. It leaves to the builder the build tool and whether `apps/shipfr` bundles or depends on the workspace packages.

The workspace packages (`@shipfr/contracts`, `core`, `markdown`, `store`, `cli`) are private and not published, so a tarball cannot depend on them by name. The app also uses two libraries, commander (MIT) and yaml (ISC). The product must install with npm alone, with no native add-ons, on Node 26.13.1 or later. The license is still open (workspace doc-2), so nothing bundled may close that choice. Every later slice reuses this packaging.

## Decision

- **One bundle.** [Rolldown](https://rolldown.rs) bundles the tsc-built `apps/shipfr/dist/bin.js` and everything it imports, except Node's own modules, into the package's `dist/bin.js`: ESM, not minified, no source map, so stack traces stay readable. `tsc -b` stays the only build; the bundle starts from its output.
- **A package with no dependencies.** `apps/shipfr/scripts/pack.ts` stages `package.json` (name, version, description, `bin`, `engines.node`, `private: true`, no dependencies, no scripts), the app's `README.md`, `dist/bin.js` and `THIRD-PARTY-NOTICES.md`, then runs `npm pack`. It fails if the bundle loads anything but Node's own modules.
- **Notices and an allowlist.** The pack script collects every bundled third-party package's name, version, license and license text into `THIRD-PARTY-NOTICES.md`, and fails on a license outside MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0 and 0BSD. Those are compatible with AGPL-3.0 and with permissive licenses, so the choice in doc-2 stays open. ShipFR itself ships no license file until the founder decides.
- **Never on npm.** `private: true` makes npm refuse to publish the package (EPRIVATE); no workflow holds an npm token or runs `npm publish`.
- **Versions** follow `0.<slice>.0-pre.<n>` (coordinator's proposal): the Read slice's first is `0.1.0-pre.1`, the Agents slice starts at `0.2.0-pre.1`. Only `apps/shipfr` carries the version; the internal packages stay `0.0.0`.
- **Releases come from tags.** Pushing `v<version>` runs every check, packs, smoke-tests the installed tarball and creates a GitHub pre-release with the tarball and its SHA-256. A tag that doesn't match the version fails before anything is installed. Every release is marked pre-release while the repo is private. [Releasing](../releasing.md) has the steps.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **Bundle with rolldown** | One dev dependency (already in the lockfile through Vite); one file, no dependencies, offline by construction | **Chosen** |
| Bundled dependencies: copy the built workspace packages, commander and yaml into a staged `node_modules` and pack them as `bundledDependencies` | No bundler, but a copier that must mirror pnpm's layout, and every internal package's manifest in the tarball | Rejected |
| tsdown (rolldown-based, named in doc-3) | Same output as rolldown with one more tool and its config | Rejected for now |
| Publish to npm | Simplest for users, but the repo is private and the name reservation and license are the founder's (decision-6, doc-2) | Waits for a public repo |

## Consequences

- Installing needs only Node 26.13.1 or later and npm: no pnpm, no checkout, no network.
- Later slices add their entry points (the service, MCP and the web build) to the same bundle and package; a web build's static files join the staged package as files, not dependencies.
- A bundled library's license is checked on every pack, in CI on every pull request.
- Changesets (doc-3 standards) wait until there are several published packages or a public repo; release notes come from the pull request titles (`gh release create --generate-notes`).
- The bundle is about 440 kB unminified (about 110 kB packed). Minifying would save little and cost readable stack traces.
