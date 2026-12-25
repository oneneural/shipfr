# Docs images

The pictures in the README and the docs on shipfr.dev. Each comes in a light and a dark variant: in the README a `<picture>` element picks the one that matches the reader's GitHub theme, and on the site the docs' `Screenshot` component ([apps/site](../../apps/site/README.md)) picks the page's theme. The logo files are in [brand/](brand/README.md).

| Files | What it shows | Used in |
| --- | --- | --- |
| `hero-light.webp`, `hero-dark.webp` | The issues of a demo project, Atlas, by status, with one issue open beside the list | [README](../../README.md) |
| `board-light.webp`, `board-dark.webp` | The same issues as a board | [The web app](https://shipfr.dev/docs/web-app/#whats-in-it) |
| `milestones-light.webp`, `milestones-dark.webp` | The milestones page: the open ones in the order of work, the current one marked, and a done one below | [The web app](https://shipfr.dev/docs/web-app/#order-your-milestones) |
| `doc-light.webp`, `doc-dark.webp` | A mounted document with the issues that link to it and its table of contents | [Docs and decisions](https://shipfr.dev/docs/docs-and-decisions/#docs-in-the-web-app) |
| `mcp-doctor-light.webp`, `mcp-doctor-dark.webp` | The output of `shipfr mcp doctor` in a terminal | [Connect an agent](https://shipfr.dev/docs/connect-an-agent/#set-up-and-check) |
| `architecture-light.svg`, `architecture-dark.svg` | How the clients, the service, core and the files fit together | [ARCHITECTURE.md](../../ARCHITECTURE.md#shape) |

## How they look

- **Real captures, never mockups.** The screenshots are the built web app and CLI on a demo project.
- **One frame:** a window with a title bar showing the app's local address (or the terminal's folder), 12 px corners, a soft shadow, on a backdrop drawn from the logo's two panels. Colours come from the brand (lime `#C9F663`, charcoal `#141810`, green `#3D650F`, ink `#20271A`) and the theme tokens in [DESIGN.md](../../DESIGN.md).
- **Transparent corners,** so each variant sits cleanly on GitHub's light or dark page.
- **Small:** WebP encoded by Chrome, each screenshot under 200 KB.
- **Alt text on every image,** saying what it shows.

## Make them again

```bash
pnpm build && pnpm build:web
pnpm docs:images        # writes docs/assets/*.webp in about 10 seconds
```

[`apps/shipfr/scripts/screenshots.ts`](../../apps/shipfr/scripts/screenshots.ts) makes a temporary HOME, seeds the Atlas project with the built `shipfr`, starts its own service (`--port`, 4680 by default), and captures each screen with the installed Google Chrome through playwright-core. It frames each capture in the same Chrome, encodes it as WebP, then stops the service and removes its folders. It needs no network and never touches your data. `SHIPFR_SCREENSHOT_CHROME` names another Chrome.

It fails, and writes nothing, if a capture shows the list's shortcut bar wrapped or cut off. The pictures show port 7300 and `~` for the temporary HOME.
On any host, the browser reports a Mac and US English, so the pictures show the Mac's key labels (`⌘⇧P`, `⌥↑`) and US dates.

Run it in a pull request that changes how a captured screen looks, and at each release (see [releasing](../releasing.md#cut-a-release)). It is not part of `pnpm check`. Look at every image in both themes before you commit them.

The architecture SVGs are hand-written: edit both variants together and keep their colours to the brand and DESIGN.md.
