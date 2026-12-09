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

`pnpm check` at the root builds, typechecks, lints and tests the site with everything else. The typecheck is `astro sync && tsc`, because `astro check` refuses TypeScript 7: `tsc` checks the `.ts` and `.tsx` files and the tests, and the TypeScript inside `.astro` files is only compiled, by the build. The browser tests (`test/*.e2e.test.ts`) drive the installed Google Chrome against `dist` (`test/harness.ts`), and share axe with the web app's (`test/axe.ts` at the root).

## Where things are

| Path | What |
| --- | --- |
| `src/styles/tokens.css` | The tokens, on `[data-theme]`, with a `prefers-color-scheme` fallback for a page without JavaScript |
| `src/styles/global.css` | Tailwind, `@astrojs/starlight-tailwind`, the fonts, and Starlight's colours from the tokens |
| `src/lib/theme.ts` | The System, Light and Dark choice, stored under Starlight's key `starlight-theme` |
| `src/components/` | `ThemeScript` (Starlight's ThemeProvider too), `ThemeSwitch` (Starlight's ThemeSelect too, and the phone's theme button), `ThemeIcon`, `Nav`, `Footer`, `DocsFooter` (Starlight's Footer) |
| `src/components/landing/` | The landing page's sections, the copy box, and `MobileMenu.tsx`, the phone's menu and the site's only React island |
| `src/components/ui/` | shadcn/ui on Base UI: `button.tsx`, `sheet.tsx` (with `cn` in `src/lib/utils.ts`) |
| `src/scripts/` | The landing page's scripts: `copy.ts` (the copy buttons) and `timeline.ts` (the hero video's timeline and play button, with `src/lib/chapters.ts`). A video that fails, or shows no frame in 8 s (`src/lib/first-frame.ts`), gets `data-failed`: the poster and the static timeline stay |
| `src/layouts/Site.astro` | The pages outside `/docs/`: `src/pages/`. A page gives its `path` (its canonical URL and sharing card) or says `noindex`, as the 404 page does |
| `src/content/docs/docs/` | The docs, served at `/docs/` |
| `src/data/site.ts` | The addresses and the copy every page shares |
| `src/data/hero.ts` | The hero video: its two cuts, its chapters and the loop's length. A new cut changes this file and `public/video/` |
| `src/data/issue-file.ts` | The issue file the landing page shows, as the released CLI wrote it, and how it was made |
| `public/video/` | The hero video's two cuts and their posters, the only video files in Git; `public/og.png` is the sharing image |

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
| Build watch paths, include | `apps/site/*`, `docs/assets/brand/*`, `apps/shipfr/package.json`, `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json` |
| Build watch paths, exclude | none |
| API token | the one Cloudflare generates |

Why these:

- **Node and pnpm:** Cloudflare's [build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/) (page updated 2026-10-29, read 2026-12-09) defaults to Node 24.22.1 and pnpm 9.10.0 and says "All versions are available for override": Node through `NODE_VERSION` (or a `.node-version` or `.nvmrc` file in the root directory), pnpm through Corepack from `packageManager` or `PNPM_VERSION`. It names no version list or limit, and preinstalls only Node 22 and 24, so Node 26 is fetched at build time; the first build after connecting the repo shows both versions in its log. The root directory has neither `.node-version` nor `packageManager` (they are at the repo root), so the variables pin the repo's versions.
- **The install:** Cloudflare's automatic install doesn't document where it runs or which lockfile it reads, so it is off (`SKIP_DEPENDENCY_INSTALL`) and the build command runs pnpm itself. In the workspace, pnpm installs the site and the packages it uses, from the root lockfile, with the repo's `minimumReleaseAge`.
- **Watch paths:** the site builds only when its own files, its brand files (where its lockups come from) or its install inputs change, or at a release. A release always sets the version in `apps/shipfr/package.json` ([releasing](../../docs/releasing.md)), and that rebuild refreshes the changelog page and the reference. `CHANGELOG.md` and the CLI's source change in most pull requests (66 and 105 of the 238 commits on `main` from 2026-12-01 to 2026-12-09), so watching them would build the site on nearly every merge. The root `package.json`, `pnpm-workspace.yaml` and `tsconfig.base.json` are the install's inputs (the site's `tsconfig.json` extends the last). A change to the site's own dependencies also changes `apps/site/package.json`, so the lockfile isn't watched. Cloudflare's page on build watch paths (updated 2026-05-29) documents only `*`, which "will match zero or more characters", so `apps/site/*` covers the whole folder.
- **Wrangler** is a dev dependency of the site, so `npx wrangler` runs the locked version.

## Connect the repo (the maintainers, once)

1. In the Cloudflare dashboard, go to **Workers & Pages** and select **Create application**.
2. Choose to import an existing Git repository, and select **GitHub**.
3. When GitHub asks, install Cloudflare's GitHub app on `oneneural` with **Only select repositories**, and pick `oneneural/shipfr` alone.
4. Select `oneneural/shipfr`. Name the Worker `shipfr-site` (it must match `name` in `wrangler.jsonc`, or the build fails).
5. Enter the settings in the table above, then select **Save and Deploy**.
6. Check: the first build passes, a pull request gets a preview link, and a merge to `main` deploys.

`shipfr.dev` is the Worker's custom domain (`wrangler.jsonc`). The redirect from `www.shipfr.dev` is still to be added: a proxied `www` record and a redirect rule in the `shipfr.dev` zone.
