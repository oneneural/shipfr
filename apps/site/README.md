# @shipfr/site

## What it is

`shipfr.dev`: ShipFR's landing page, docs and changelog. A static [Astro](https://astro.build/) site with [Starlight](https://starlight.astro.build/) for `/docs/`, Tailwind CSS and shadcn/ui, in System, Light and Dark.

## How it fits

- **Uses** `@shipfr/cli` at build time only, for the CLI reference, and the web app's design tokens, fonts and logo ([DESIGN.md](../../DESIGN.md)).
- **Served by** Cloudflare Workers as static files. It ships nothing in the `shipfr` package.
- **Owns** the landing page, the user docs (`src/content/docs/docs/`), the changelog page and the Cloudflare build settings.
- **Never** makes a request to another origin.

## Use

```bash
pnpm install
pnpm --filter @shipfr/site dev    # http://localhost:4321, live reload
pnpm build:site                   # writes apps/site/dist
```

The build writes the reference pages from the CLI's help, [tools.md](../../packages/mcp/docs/tools.md) and [http-api.md](../../packages/service/docs/http-api.md), and the changelog from [CHANGELOG.md](../../CHANGELOG.md). Edit those sources, never the generated pages ([docs/structure.md](docs/structure.md#reference-and-changelog)).

### Write the docs

The user docs are Markdown or MDX pages in `src/content/docs/docs/`, one per sidebar entry. Before you change one, read [docs/writing.md](docs/writing.md): how to mark what no release has yet, and how screenshots, code blocks and tables work.

### Deploy: Cloudflare Workers Builds

Cloudflare deploys a merge to `main` only when it changes one of the site's watch paths: its own files, the images in `docs/assets/`, its install inputs, or the version a release sets. Other merges deploy nothing. The settings, the watch paths and why: [docs/deploy.md](docs/deploy.md).

## Develop and test

From the repo root:

```bash
pnpm build:site && pnpm exec vitest run --project site  # unit and browser tests, against dist
pnpm --filter @shipfr/site typecheck
pnpm --filter @shipfr/site deploy:check                 # wrangler deploy --dry-run, after a build
```

The browser tests (`test/*.e2e.test.ts`) drive the installed Google Chrome against `dist`. How the build, its cache and the typecheck work: [docs/structure.md](docs/structure.md#the-build-and-the-checks).

## Links

- [docs/structure.md](docs/structure.md): where things are, the build, and the generated pages.
- [docs/writing.md](docs/writing.md): how to write a docs page.
- [docs/deploy.md](docs/deploy.md): Cloudflare's settings, and connecting the repo.
