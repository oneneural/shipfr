# Where things are

| Path | What |
| --- | --- |
| `src/styles/tokens.css` | The tokens, on `[data-theme]`, with a `prefers-color-scheme` fallback for a page without JavaScript |
| `src/styles/global.css` | Tailwind, `@astrojs/starlight-tailwind`, the fonts, and Starlight's colours from the tokens |
| `src/styles/fonts.css` | Inter and Geist Mono, self-hosted, and their fallbacks: system fonts sized to their metrics, so a font that arrives late moves the text much less. Inter's Latin file is inside the stylesheet (a data URI), and `InterFace` makes a loaded face from it before any text, so it is there by the first paint however slowly or compressed the page arrives |
| `src/styles/docs.css` | The docs' look: Starlight's sidebar, page, callouts, table of contents and pager restyled with the tokens |
| `src/lib/theme.ts` | The System, Light and Dark choice, stored under Starlight's key `starlight-theme`; the theme menu's labels and keys |
| `src/components/` | `ThemeScript` (Starlight's ThemeProvider too), `ThemeSwitch` (the theme: one icon button with a native popover menu of System, Light and Dark, at every width, hidden without JavaScript or native popovers; Starlight's ThemeSelect too), `ThemeIcon`, `Nav`, `Footer` (its "Send feedback" opens GitHub's issue chooser), `DocsFooter` (Starlight's Footer), `InterFace` (first in the body: Inter's Latin face, loaded from the stylesheet's bytes before any text) |
| `src/components/docs/` | `EditLink` (Starlight's, with "Send feedback" beside it: the Docs feedback form, prefilled at build time with the page's address), `Header`, `PageTitle` and `MobileMenuFooter` (Starlight's, with the site's lockup, the breadcrumb, the theme button in the header at every width, and GitHub in the phone's menu), `SkipLink` (Starlight's, after `InterFace`), `SearchBox` (Starlight's Search, in `Header`: its box is built within a second on a busy machine too, it says when it is loading, and it offers a reload when its script fails), `ComingSoon` and `Screenshot` for the pages, `GitHubMark` |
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

## The build and the checks

The build generates the reference and changelog first, then runs `astro build --force`, which clears Astro's content cache (`node_modules/.astro`) first. That cache keeps the `.md` pages as they were rendered, and Astro clears it only when the config outside the integrations changes: a change to Starlight's or Expressive Code's settings would leave those pages linking a code-block stylesheet the build no longer writes. `astro dev` keeps the cache, so restart it with `--force` after such a change.

`pnpm check` at the root builds, typechecks, lints and tests the site with everything else. The typecheck is `astro sync && tsc`, because `astro check` refuses TypeScript 7: `tsc` checks the `.ts` and `.tsx` files and the tests, and the TypeScript inside `.astro` files is only compiled, by the build. The browser tests (`test/*.e2e.test.ts`) drive the installed Google Chrome against `dist`, served compressed as Cloudflare serves it (`test/harness.ts`), and share Chrome's start and axe with the web app's (`test/chrome.ts` and `test/axe.ts` at the root).

## Reference and changelog

`pnpm build:site` compiles the CLI and generates the reference and changelog before Astro runs.
The dev command does the same at startup. Restart it to pick up changes to the sources below.

- [CLI](https://shipfr.dev/docs/reference/cli/) reads the help printed by the commands in `packages/cli`, including nested commands. Change a command's help at its definition.
- [MCP tools](https://shipfr.dev/docs/reference/mcp-tools/) and [HTTP API](https://shipfr.dev/docs/reference/http-api/) come from [tools.md](../../../packages/mcp/docs/tools.md) and [http-api.md](../../../packages/service/docs/http-api.md).
- [Changelog](https://shipfr.dev/changelog/) shows the release sections of [CHANGELOG.md](../../../CHANGELOG.md) and omits Unreleased.

Links to rendered sources point to their pages. Other relative links point to their source files on GitHub. Edit the sources and leave the generated Markdown to the build.

The live site rebuilds only on a change to its [watch paths](deploy.md): a change to CLI help, `tools.md`, `http-api.md` or `CHANGELOG.md` alone shows at the next release or the next site change.
Because the reference follows `main`, each reference page opens with a note that what no release has yet is under Unreleased in `CHANGELOG.md` (`/changelog/` shows released entries only).
