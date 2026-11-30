# @shipfr/web

The ShipFR web app: every registered project in a sidebar, a page per project, and the first-run screen when there are none, updated live from the local service. The service serves it and `shipfr open` opens it, signed in ([ADR 0007](../../docs/adr/0007-the-web-app-packaging-and-sign-in.md)). It follows the [design guide](../../docs/design/README.md) and wireframes 01 and 08 (in the workspace's `docs/design/wireframes/`).

Private: it is never published on its own. `vite build` writes the app into `apps/shipfr/web/`, which the `shipfr` package ships and the service serves from beside its code.

## Run it

```bash
pnpm install && pnpm build && pnpm build:web
node apps/shipfr/dist/bin.js open          # starts the service and opens the app, signed in
```

While you work on it, rebuild on every change and reload the page; the service reads the files on each request:

```bash
pnpm --filter @shipfr/web exec vite build --watch
```

A service restart signs the browser out: run `shipfr open` again. Use a temporary `HOME` and `SHIPFR_HOME` to try it with throwaway projects.

## Test

`pnpm exec vitest run --project web` from the repo root covers the pure parts (`src/state.ts`). `pnpm typecheck` checks the app with its own `tsconfig.json`. Screens are checked in a real browser, with screenshots in both themes, in each UI task; end-to-end browser tests come with the issue list.

## Owns, and never

- **Owns:** screens, routes, the query cache, live updates from the event stream, the design tokens (`src/styles.css`) and the shadcn components (`src/components/ui/`).
- **Never:** imports core, the store, the service or `node:*`; sees the service token; talks to the service other than through `@shipfr/client`.

How it is built: [docs/structure.md](docs/structure.md).
