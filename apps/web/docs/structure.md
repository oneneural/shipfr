# How the web app is built

## Stack

Vite (Rolldown) with the React plugin, React 19, TanStack Router (routes in code, no generator) and TanStack Query, Tailwind CSS 4 configured in CSS (`@theme`), shadcn/ui components on Base UI primitives, `tw-animate-css`, Lucide icons, and Inter and Geist Mono self-hosted from `@fontsource-variable` (Latin and Latin Extended only). Versions are in `package.json`; every package that reaches the build has its license checked by the pack ([ADR 0007](../../../docs/adr/0007-the-web-app-packaging-and-sign-in.md)).

## Files

| File | Holds |
| --- | --- |
| `index.html` | The page: the favicons and the root element |
| `src/main.tsx` | The providers: Base UI's CSP mode (no inline styles), the query client, tooltips and the router |
| `src/router.tsx` | The routes: the shell, `/` (the first project, or the first-run screen) and `/projects/$ref` (a key in any case, or a UID); unknown paths go to `/` |
| `src/api.ts` | The one `@shipfr/client` client (`address: ""`, the page's own origin, no token) and the queries |
| `src/live.ts` | Follows the event stream: refreshes the project list on a project change and a project on any change in it, everything after `resync`, and says when the connection drops, stops or is refused |
| `src/state.ts` | Pure helpers: errors as values, signed out or unreachable, project names, references and labels |
| `src/styles.css` | The design tokens for both themes, from the [design guide](../../../docs/design/README.md) |
| `src/fonts.css` | The font faces |
| `src/components/` | The sidebar (projects, the `⌘⇧P` switcher), the view header, the status bar, the brand, copyable commands |
| `src/components/ui/` | shadcn components (Button, Kbd, Menu, Tooltip) |
| `src/screens/` | The project page, the first-run screen and the signed-out page |
| `vite.config.ts` | Builds into `apps/shipfr/web/`, assets never inlined (the CSP allows only files from the service), and writes `.vite/bundled.json` for the pack's license check |

## Signed in, signed out

The app never sees the token. `shipfr open` signs the browser in with a one-time link; the browser then holds an HttpOnly session cookie that the client's same-origin requests carry. A request refused for want of a session (`service.refused` with `details.reason: "token"`), or an event stream that ends refused, shows the signed-out page with `shipfr open` to copy. A stream that ends because the service stopped shows "ShipFR stopped"; one that finds nothing listening shows the service as not running.

## Live

The status bar shows the connection: Live, Reconnecting (the stream dropped and the client is opening it again with its last cursor) or stopped. Queries never refetch on a timer or on focus; the event stream is what makes the app current.

## Themes, motion and size

The theme follows the system (`prefers-color-scheme`). `prefers-reduced-motion` shortens every animation and leaves only colour and opacity transitions. Below 768 px the sidebar becomes an icon rail with the mark only.
