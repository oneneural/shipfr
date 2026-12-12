# @shipfr/site

`shipfr.dev`: ShipFR's landing page and docs. A static [Astro](https://astro.build/) site with [Starlight](https://starlight.astro.build/) for `/docs/`, Tailwind CSS v4 and shadcn/ui on the product's tokens, served by Cloudflare Workers as static assets, free plan, deployed from `main`. It follows the product's design system ([DESIGN.md](../../DESIGN.md)): the same tokens, fonts and logo, in System, Light and Dark.

## Run and test

```bash
pnpm install
pnpm build:site                                   # writes apps/site/dist
pnpm --filter @shipfr/site dev                    # http://localhost:4321, live reload
pnpm build:site && pnpm vitest run --project site # unit and browser tests, against dist
pnpm --filter @shipfr/site typecheck              # astro sync && tsc
pnpm --filter @shipfr/site deploy:check           # wrangler deploy --dry-run, after a build
```

The build generates the reference and changelog first, then runs `astro build --force`, which clears Astro's content cache (`node_modules/.astro`) first. That cache keeps the `.md` pages as they were rendered, and Astro clears it only when the config outside the integrations changes: a change to Starlight's or Expressive Code's settings would leave those pages linking a code-block stylesheet the build no longer writes. `astro dev` keeps the cache, so restart it with `--force` after such a change.

`pnpm check` at the root builds, typechecks, lints and tests the site with everything else. The typecheck is `astro sync && tsc`, because `astro check` refuses TypeScript 7: `tsc` checks the `.ts` and `.tsx` files and the tests, and the TypeScript inside `.astro` files is only compiled, by the build. The browser tests (`test/*.e2e.test.ts`) drive the installed Google Chrome against `dist`, served compressed as Cloudflare serves it (`test/harness.ts`), and share axe with the web app's (`test/axe.ts` at the root).

## Where things are

| Path | What |
| --- | --- |
| `src/styles/tokens.css` | The tokens, on `[data-theme]`, with a `prefers-color-scheme` fallback for a page without JavaScript |
| `src/styles/global.css` | Tailwind, `@astrojs/starlight-tailwind`, the fonts, and Starlight's colours from the tokens |
| `src/styles/fonts.css` | Inter and Geist Mono, self-hosted, and their fallbacks: system fonts sized to their metrics, so a font that arrives late moves the text much less. Inter's Latin file is inside the stylesheet (a data URI), and `InterFace` makes a loaded face from it before any text, so it is there by the first paint however slowly or compressed the page arrives |
| `src/styles/docs.css` | The docs' look: Starlight's sidebar, page, callouts, table of contents and pager restyled with the tokens |
| `src/lib/theme.ts` | The System, Light and Dark choice, stored under Starlight's key `starlight-theme`; the theme menu's labels and keys |
| `src/components/` | `ThemeScript` (Starlight's ThemeProvider too), `ThemeSwitch` (the theme: one icon button with a native popover menu of System, Light and Dark, at every width, hidden without JavaScript or native popovers; Starlight's ThemeSelect too), `ThemeIcon`, `Nav`, `Footer` (its "Send feedback" opens GitHub's issue chooser), `DocsFooter` (Starlight's Footer), `InterFace` (first in the body: Inter's Latin face, loaded from the stylesheet's bytes before any text) |
| `src/components/docs/` | `EditLink` (Starlight's, with "Send feedback" beside it: the Docs feedback form, prefilled at build time with the page's address), `Header`, `PageTitle` and `MobileMenuFooter` (Starlight's, with the site's lockup, the breadcrumb, the theme button in the header at every width, and GitHub in the phone's menu), `SkipLink` (Starlight's, after `InterFace`), `ComingSoon` and `Screenshot` for the pages, `GitHubMark` |
| `src/lib/docs-regions.ts` | The docs' HTML step, a hast plugin on Astro's Markdown processor (Sätteri): each table in a focusable region named after the heading above it, and each `<ComingSoon />` named after its section. `src/lib/regions.ts` keeps a page's region names apart |
| `src/components/landing/` | The landing page's sections, the copy box, and `MobileMenu.tsx`, the phone's menu and the site's only React island |
| `src/components/ui/` | shadcn/ui on Base UI: `button.tsx`, `sheet.tsx` (with `cn` in `src/lib/utils.ts`) |
| `src/scripts/` | `code-regions.ts`, which names a docs code block while Expressive Code makes it a scrolling region; and the landing page's scripts: `copy.ts` (the copy buttons) and `hero.ts` (the hero video, its play button and the terminal that types in step with it, from `src/lib/terminal.ts`; the hero paints in the typing state from the start, so the page doesn't move when the script runs late, and keeps it at the turn's start, Play waiting, when the browser won't play the video unasked). A video that fails, or shows no frame in 20 s (`src/lib/first-frame.ts`), gets `data-failed`: the poster stays, the window turns flat and the terminal stops at the turn's last lines, without moving the page |
| `src/layouts/Site.astro` | The pages outside `/docs/`: `src/pages/`. A page gives its `path` (its canonical URL and sharing card) or says `noindex`, as the 404 page does, and may name an element its first paint waits for (`paintAfter`: the landing page waits for its hero, so a paint of half a hero can't move it) |
| `src/content/docs/docs/` | The docs, served at `/docs/`; the sidebar and the code blocks' settings are in `astro.config.mjs`. The build generates the pages in `docs/reference/` |
| `src/content/i18n/en.json` | Starlight's labels the site changes, such as "Search the docs" |
| `src/data/site.ts` | The addresses and the copy every page shares, and the docs pages' feedback link (`docsFeedback`) |
| `src/data/hero.ts` | The hero video: its two cuts, its chapters and the loop's length. A new cut changes this file and `public/video/` |
| `src/data/terminal.ts` | The hero's terminal: an agent's turn, a step for each chapter, as the released CLI printed it, and how it was made |
| `src/data/issue-file.ts` | The issue file the landing page shows, as the released CLI wrote it, and how it was made |
| `public/video/` | The hero video's two cuts and their posters, the only video files in Git; `public/og.png` is the sharing image |
| `vitest.config.ts` | The site's Vitest project, on Astro's Vite settings so a test can render a component |

## Write the docs

The user docs are the pages in `src/content/docs/docs/`, Markdown or MDX, one per sidebar entry.

- **Commands run on the released CLI.** Check each against `shipfr <group> help <command>`.
- **A section for a feature on `main` that no release has yet** starts with `<ComingSoon />` (`src/components/docs/ComingSoon.astro`); the release that ships it removes it ([releasing](../../docs/releasing.md)).
- **A released section that changes at the next release** says so inline, in a sentence that reads as the new behaviour once the words "from the next release" are deleted. What the current release does instead goes in an aside that starts "until the next release", which the release deletes whole. The release step finds both with `git grep -nE "<ComingSoon|next release" apps/site/src/content`.
- **Screenshots** come from `docs/assets/` through `<Screenshot name="board" alt="..." />`, never a copy; `pnpm docs:images` makes them again.
- **Code blocks:** `sh` for commands, one per line, shown with a `$` prompt and a copy button; `console` or `text` for output.
- **Tables** need nothing extra: each becomes a focusable region named after the heading above it, so put a table under a heading that says what it holds.

## Reference and changelog

`pnpm build:site` compiles the CLI and generates the reference and changelog before Astro runs.
The dev command does the same at startup. Restart it to pick up changes to the sources below.

- [CLI](https://shipfr.dev/docs/reference/cli/) reads the help printed by the commands in `packages/cli`, including nested commands. Change a command's help at its definition.
- [MCP tools](https://shipfr.dev/docs/reference/mcp-tools/) and [HTTP API](https://shipfr.dev/docs/reference/http-api/) come from [tools.md](../../packages/mcp/docs/tools.md) and [http-api.md](../../packages/service/docs/http-api.md).
- [Changelog](https://shipfr.dev/changelog/) shows the release sections of [CHANGELOG.md](../../CHANGELOG.md) and omits Unreleased.

Links to rendered sources point to their pages. Other relative links point to their source files on GitHub. Edit the sources and leave the generated Markdown to the build.

The live site rebuilds only on a change to its [watch paths](#deploy-cloudflare-workers-builds): a change to CLI help, `tools.md`, `http-api.md` or `CHANGELOG.md` alone shows at the next release or the next site change.
Because the reference follows `main`, each reference page opens with a note that what no release has yet is under Unreleased in `CHANGELOG.md` (`/changelog/` shows released entries only).

## Deploy: Cloudflare Workers Builds

Cloudflare builds the site from GitHub and deploys every merge to `main`; other branches and pull requests get preview links. `wrangler.jsonc` names the Worker (`shipfr-site`) and serves `dist` with `404.html` for a miss. Nothing is deployed from a laptop.

| Setting | Value |
| --- | --- |
| Git repository | `oneneural/shipfr` |
| Production branch (Git branch) | `main` |
| Root directory | `apps/site` |
| Build command | `pnpm install --frozen-lockfile --filter "@shipfr/site..." && pnpm build` |
| Deploy command | `npx wrangler deploy` (the default) |
| Preview command | `npx wrangler preview` (the default; it runs only with a `previews` block in `wrangler.jsonc`, empty for the defaults) |
| Branch control | Enable Preview Builds: on |
| Build variables | `NODE_VERSION` = `26.13.1`, `PNPM_VERSION` = `12.23.0`, `SKIP_DEPENDENCY_INSTALL` = `1` |
| Build watch paths, include | `apps/site/*`, `docs/assets/*`, `apps/shipfr/package.json`, `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json` |
| Build watch paths, exclude | none |
| API token | the one Cloudflare generates |

Why these:

- **Node and pnpm:** Cloudflare's [build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/) (page updated 2026-10-29, read 2026-12-09) defaults to Node 24.22.1 and pnpm 9.10.0 and says "All versions are available for override": Node through `NODE_VERSION` (or a `.node-version` or `.nvmrc` file in the root directory), pnpm through Corepack from `packageManager` or `PNPM_VERSION`. It names no version list or limit, and preinstalls only Node 22 and 24, so Node 26 is fetched at build time; the first build after connecting the repo shows both versions in its log. The root directory has neither `.node-version` nor `packageManager` (they are at the repo root), so the variables pin the repo's versions.
- **The install:** Cloudflare's automatic install doesn't document where it runs or which lockfile it reads, so it is off (`SKIP_DEPENDENCY_INSTALL`) and the build command runs pnpm itself. In the workspace, pnpm installs the site and the packages it uses, from the root lockfile, with the repo's `minimumReleaseAge`.
- **Watch paths:** the site builds only when its own files, the brand files and screenshots it shows (`docs/assets/`, where its lockups and the docs' screenshots come from) or its install inputs change, or at a release. A release always sets the version in `apps/shipfr/package.json` ([releasing](../../docs/releasing.md)), and that rebuild refreshes the changelog page and the reference. `CHANGELOG.md` and the CLI's source change in most pull requests (66 and 105 of the 238 commits on `main` from 2026-12-01 to 2026-12-09), so watching them would build the site on nearly every merge. The root `package.json`, `pnpm-workspace.yaml` and `tsconfig.base.json` are the install's inputs (the site's `tsconfig.json` extends the last). A change to the site's own dependencies also changes `apps/site/package.json`, so the lockfile isn't watched. Cloudflare's page on build watch paths (updated 2026-05-29) documents only `*`, which "will match zero or more characters", so `apps/site/*` covers the whole folder.
- **Wrangler** is a dev dependency of the site, so `npx wrangler` runs the locked version.

## Connect the repo (the maintainers, once)

1. In the Cloudflare dashboard, go to **Workers & Pages** and select **Create application**.
2. Choose to import an existing Git repository, and select **GitHub**.
3. When GitHub asks, install Cloudflare's GitHub app on `oneneural` with **Only select repositories**, and pick `oneneural/shipfr` alone.
4. Select `oneneural/shipfr`. Name the Worker `shipfr-site` (it must match `name` in `wrangler.jsonc`, or the build fails).
5. Enter the settings in the table above, then select **Save and Deploy**.
6. Check: the first build passes, a pull request gets a preview link, and a merge to `main` deploys.

`shipfr.dev` is the Worker's custom domain (`wrangler.jsonc`). The redirect from `www.shipfr.dev` is still to be added: a proxied `www` record and a redirect rule in the `shipfr.dev` zone.
