# How the service is tested

`pnpm exec vitest run --project service` from the repo root: the app and the event stream through `app.request()` with a fake api,
the browser's calls and the web app's files (`web.test.ts`: no cookie needed, old sign-in links, a foreign Host, Origin or site, the browser's method list, a non-JSON body, a wrong token, a dropped holder and override, the headers, the fallback and refused paths), the network checks and what a page off loopback is told (`network.test.ts`, `paths.test.ts`), the event log on its own,
watching with a fake folder watcher and reconciler, the API version's header and check (`api-version.test.ts`), the 1.0 request fixtures' coverage and schemas (`api-requests.test.ts`, [versions](http-api.md#versions)), the reference kept fresh, versioned and compatible with each released minor (`api-reference.test.ts`, with `api-compat.ts`) and its route (`openapi-route.test.ts`), and `runService` with real listeners on test ports from the repo's `test/ports.ts` (the next port when one is taken) in temporary data folders.
End-to-end runs with the built binary are in `apps/shipfr`.
