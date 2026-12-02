# ADR 0007: The web app: packaging and sign-in

- **Status:** accepted (decision-21, founder 2026-12-02; before that, the coordinator approved the plan in SHIP-11.4's review, 2026-11-30; the sign-in design is decision-15)
- **Date:** 2026-11-30
- **Task:** SHIP-11.4, the See slice (SHIP-11)
- **Deciders:** drafted by the executor, reviewed by the coordinator

## Summary

The local service serves the ShipFR web app from a `web/` folder that ships inside the same tarball as `dist/bin.js`. `shipfr open` mints a one-time code with the service token and opens `http://127.0.0.1:<port>/signin?code=...`. The service swaps the code for a browser session id in an HttpOnly cookie and redirects to a URL without the code. With that cookie the app may call the API and follow the event stream, and nothing else. The app never holds the token.

## Context

The See slice adds the web UI (doc-3: Vite, React 19, TanStack Router and Query, Tailwind CSS 4, shadcn/ui), served by the one local service per user ([ADR 0003](0003-one-local-service-per-user.md)). The install must stay one tarball with no dependencies that installs offline ([ADR 0002](0002-ship-shipfr-as-one-bundled-file.md)), and every bundled library must keep the license choice open (workspace doc-2).

The service refuses any request without its bearer token, and checks Host and Origin against DNS rebinding and cross-site requests. A browser page can't hold the token safely: a page's script, an extension, the history or a referrer could leak it. Decision-15 (founder) chose a one-time code swapped for an HttpOnly cookie. The design guide (docs/design) uses Inter and Geist Mono, which are under the SIL Open Font License 1.1, outside ADR 0002's allowlist.

## Decision

### Packaging

- **The build lands beside the app's code.** `vite build` in `apps/web` writes `apps/shipfr/web/` (gitignored). The app finds it at `../web/` from its own module, the same rule in the repo (`apps/shipfr/dist/` and `apps/shipfr/web/`) and in the installed package (`dist/` and `web/`), so there is no setting.
- **The pack adds it.** `pnpm release:pack` runs `pnpm build:web`, copies `web/` into the staged package (without the build's `.vite/` notes) and adds it to `files`. It fails if the build is missing.
- **Its licenses are checked like the bundle's.** The web build writes `.vite/bundled.json`, every `node_modules` file it took in (modules, assets, and the packages a stylesheet imports). The pack names each package, refuses one outside the allowlist, and writes a second section of `THIRD-PARTY-NOTICES.md` for the web app.
- **Fonts may be OFL-1.1, and only fonts.** The pack accepts OFL-1.1 for a package whose every bundled file is a `.woff2`. The OFL covers the font files and lets them be bundled with any software, so ShipFR's own license stays open. Only the Latin and Latin Extended subsets ship (171 kB); other scripts fall back to the system font.
- **The service serves it.** `GET /` and the app's routes answer `index.html` (`Cache-Control: no-store`); `/assets/*` (content-hashed names) answer `immutable`. Only a single path segment, or one under `assets/`, of a fixed set of characters names a file; anything else gets the page, so `..` never reaches the disk. Every page and asset carries a strict Content Security Policy (`default-src 'self'`, no inline script or style, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. The Host check applies to the app as to the API. A build without `web/` answers a short page saying so.

### Sign-in (decision-15)

- **A one-time code.** `POST /v1/web/code` with the bearer token answers a code: 32 random bytes, base64url. It works once (any attempt uses it up) and for 60 s. The service keeps only its SHA-256, at most 16 waiting.
- **Swapped for a cookie.** `GET /signin?code=<code>&to=<path>` answers `303` to `to` (a path on the same origin, else `/`) with `Set-Cookie: shipfr_session_<port>=<id>; Path=/; HttpOnly; SameSite=Strict`: no `Domain`, so only this host; no `Max-Age`, so it ends with the browser session. The id is 32 random bytes; the service keeps its digest, in memory, at most 64. A used, expired or unknown code answers the same `303` with no cookie, and the app shows its signed-out page. The redirect leaves the code out of the address bar; it stays in the browser's history, where it no longer works.
- **What the cookie may do.** With no `Authorization` header, a valid cookie passes for the `ShipfrApi` routes, `GET /v1/events` and `GET /v1/service`, and only when `Origin`, if sent, is the service's own and `Sec-Fetch-Site`, if sent, is `same-origin`. A cookie request that changes something must send `Origin`. It can't mint a code or stop the service. A request with a bearer header is judged on the token alone, as before.
- **Refusals say why.** `service.refused` carries `details.reason`: `token` (401: no valid token or session, which the app shows as signed out), `host` or `origin` (403).
- **A restart signs browsers out.** Sessions live in the service's memory. `shipfr open` signs in again.

## Alternatives considered

| Option | Trade-off | Outcome |
| --- | --- | --- |
| **One-time code swapped for an HttpOnly cookie** | Token never in the page or URL; a code in history is spent | **Chosen** (decision-15) |
| The token in the URL (`?token=`) | Lands in history and logs, and works forever | Rejected |
| The token injected into the page | Readable by any script or extension on the page | Rejected |
| A per-service `*.localhost` host for cookie isolation | Isolated cookies in Chrome and Firefox, unreliable in Safari and some resolvers | Not now; see consequences |
| A `Max-Age` on the cookie | Shorter life, but tabs sign out mid-work; the service restart already ends it | Not now |
| The build in `apps/web/dist/` with an env override | One more setting, different in the repo and the package | Rejected |
| A system font stack instead of bundled fonts | Smaller install, but diverges from the design guide | Rejected; OFL fonts allowed for font files only |
| The web app as its own package or server | A second process or install | Rejected: one service, one tarball |

## Consequences

- The tarball grows from 390.7 kB to 750.9 kB packed (SHIP-11.4): the web app's JS is 528 kB (171 kB gzip), its CSS 24 kB and its fonts 171 kB.
- Browsers send a cookie for `127.0.0.1` to every port on it, so another server on this machine that the browser visits receives the cookie. The name carries the port and the id is a session id, never the token: it can't mint codes or stop the service, and it dies with the service. On a shared machine, another user's process could receive it; SHIP-61 keeps that case.
- Every new web library goes through the pack's license check. A font package that brings anything but `.woff2` files, or a non-font package under the OFL, fails the pack.
- A browser without a session, or after a restart, sees the signed-out page and the command to run. Nothing in the browser can sign in by itself.
- Issue bodies are rendered as Markdown without HTML, images or unsafe links: [the rules](../../apps/web/docs/markdown.md) (SHIP-11.5).
