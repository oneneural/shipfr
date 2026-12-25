# @shipfr/web

## What it is

The ShipFR web app: Home, the inbox, My work and the agents at work across projects, each project's issues as a list or a board, an issue as a full page or in a pane, milestones, docs, search and a command palette, all live and keyboard first.
It is a single-page app built with Vite, React, TanStack Router and Query, Tailwind CSS and shadcn/ui.

## How it fits

- **Uses** `@shipfr/client`, `@shipfr/contracts` and `@shipfr/markdown/wiki-links`. The local service serves it, with no sign-in ([ADR 0023](../../docs/adr/0023-the-board-opens-without-signing-in.md)).
- **Ships in** the `shipfr` package, never on its own. The build writes the app into `apps/shipfr/web/`, and a second build writes `apps/shipfr/static/render.js`, which `shipfr export site` renders static pages with ([markdown](docs/markdown.md#static-pages)).
- **Owns** screens, routes, the query cache, live updates from the event stream, the design tokens (`src/styles.css`) and the shadcn components (`src/components/ui/`).
- **Never** imports core, the store, the service, `node:*` or the rest of `@shipfr/markdown`; sees the service token; or talks to the service other than through `@shipfr/client`.

## Use

`shipfr open` starts the service if none runs and opens the app on the project you are in. From a clone:

```bash
pnpm install && pnpm build && pnpm build:web
node apps/shipfr/dist/bin.js open
```

What a person sees in it: [the docs](https://shipfr.dev/docs/web-app/). Use a temporary `HOME` and `SHIPFR_HOME` to try it with throwaway projects.

## Develop and test

From the repo root:

```bash
pnpm --filter @shipfr/web exec vite build --watch  # rebuilds on every change; reload the page to see it
pnpm exec vitest run --project web                 # the pure parts and the Markdown rendering
pnpm --filter @shipfr/web typecheck
```

In a checkout the service reads the built files on each request, so it needs no restart; an installed one holds them from its start, so an upgrade under it changes nothing it serves. The browser tests are `apps/shipfr/test/web-*.test.ts`: they drive the installed Google Chrome against the built app, so run `pnpm build && pnpm build:web` first.
A change to how the app looks follows [DESIGN.md](../../DESIGN.md) and updates it.

## Links

- [docs/structure.md](docs/structure.md): how it is built, every file and every screen.
- [docs/markdown.md](docs/markdown.md): how issue bodies and documents are rendered, safely.
- [docs/prompts.md](docs/prompts.md): the prompt an issue opens another tool with, and each tool's limit.
- [docs/testing.md](docs/testing.md): what the unit and browser tests cover.
- [DESIGN.md](../../DESIGN.md) and [ADR 0007](../../docs/adr/0007-the-web-app-packaging-and-sign-in.md): the design system, and how the app is packaged.
