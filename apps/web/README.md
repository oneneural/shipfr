# @shipfr/web

The ShipFR web app: Home, the inbox, My work and the agents at work across projects, each project's issues as a list or a board, an issue as a full page or in a pane, milestones, docs, search and a command palette, all live and keyboard first.
It is a single-page app built with Vite, React, TanStack Router and Query, Tailwind CSS and shadcn/ui, and it follows [DESIGN.md](../../DESIGN.md).
The local service serves it and `shipfr open` opens it, with no sign-in ([ADR 0007](../../docs/adr/0007-the-web-app-packaging-and-sign-in.md), [ADR 0023](../../docs/adr/0023-the-board-opens-without-signing-in.md)). What a user sees: [the guide](../../docs/guide.md#open-the-web-app).

It is private: never published on its own. `vite build` writes the app into `apps/shipfr/web/`, which the `shipfr` package ships and the service serves from beside its code.
A second build (`vite.static.config.ts`) writes `apps/shipfr/static/render.js` from `src/static/render.tsx`: the renderer `shipfr export site` loads to turn records into static pages with this app's own `Markdown` ([markdown](docs/markdown.md#static-pages)).

## Run it

```bash
pnpm install && pnpm build && pnpm build:web
node apps/shipfr/dist/bin.js open                  # starts the service and opens the app
pnpm --filter @shipfr/web exec vite build --watch  # while you work: rebuild on every change, then reload
```

The service reads the files on each request. A service restart signs the browser out: run `shipfr open` again. Use a temporary `HOME` and `SHIPFR_HOME` to try it with throwaway projects.

## Test it

```bash
pnpm exec vitest run --project web   # the pure parts and the Markdown rendering
pnpm --filter @shipfr/web typecheck  # the app with its own tsconfig.json
```

The browser tests are `apps/shipfr/test/web-*.test.ts`: they drive the installed Google Chrome against the built app, so run `pnpm build && pnpm build:web` first. Details: [docs/testing.md](docs/testing.md).

## Owns, and never

- **Owns:** screens, routes, the query cache, live updates from the event stream, the design tokens (`src/styles.css`) and the shadcn components (`src/components/ui/`).
- **Never:** imports core, the store, the service or `node:*`; sees the service token; talks to the service other than through `@shipfr/client`.

## More

- [docs/structure.md](docs/structure.md): how it is built, every file and every screen.
- [docs/markdown.md](docs/markdown.md): how issue bodies and documents are rendered, safely.
- [docs/testing.md](docs/testing.md): what the unit and browser tests cover.
