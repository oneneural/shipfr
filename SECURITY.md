# Security policy

## Supported versions

ShipFR is in pre-release. Only the latest pre-release gets security fixes; upgrade to it before you report.

## Report a vulnerability

Don't open a public issue. Report it privately through GitHub's [private vulnerability reporting](https://github.com/oneneural/shipfr/security/advisories/new).

Say what you found, the ShipFR version (`shipfr --version`), your OS and Node version, and the steps that show it. We aim to acknowledge a report within 7 days and to agree a fix and a disclosure date with you.

## In scope

- The local service: that it listens on 127.0.0.1 only (or with the network setting on, answers only private peers), its per-session token, the checks that keep other web pages out of the browser's routes, and on Linux and macOS the owner check that refuses another user on the same machine.
- The web app's private preferences: that the names a person goes by and where they were in each project reach the browser's cookies only sealed with `browser.key`, so another server on 127.0.0.1 learns nothing from them.
- Any write to a user's files: a write that loses data, ignores a stale revision or changes bytes it didn't mean to.
- Anything that makes ShipFR send a request beyond the machine: it works offline and never should.

## Out of scope

- Attacks that need control of the user's account or machine already (another process running as the same user, or root).
- Another user on a shared Windows machine reaching the service: Windows has no owner check yet, and `shipfr service status` says so.
- Vulnerabilities in a dependency with no path to exploit them through ShipFR. Report those upstream.
