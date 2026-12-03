# How issue bodies and documents are rendered

An issue's body and a mounted document are text from files anyone can write, so the app renders them as GitHub-flavoured Markdown without letting anything in it run or reach the network. This is how the app applies doc-3's "remark with a sanitiser" ([ADR 0007](../../../docs/adr/0007-the-web-app-packaging-and-sign-in.md) points here). The code is `src/components/markdown.tsx`; its tests are `test/markdown.test.ts` and the browser tests in `apps/shipfr/test/web-issues.test.ts` and `web-docs.test.ts` (a hostile document, with every request the page makes checked against the service's origin).

## What is rendered

react-markdown with remark-gfm turns the text into React elements: headings, paragraphs, emphasis, lists, task lists (boxes that tick on an issue page, [below](#ticking-a-box); read-only in documents), block quotes, code (Geist Mono, fenced code highlighted, below), tables, strikethrough, and links written as `[text](url)`, `<url>` or a bare `https://` address. Each element is styled with the app's tokens; there is no typography plugin.

## What never is

- **No HTML from the file.** Raw HTML (`<script>`, `<img onerror>`, `<iframe>`, `<style>`, attributes) is shown as text. There is no rehype-raw and no `dangerouslySetInnerHTML` anywhere in the app.
- **No images.** An image is a small chip with its alt text and its address as text. Nothing is fetched, whether the address is remote, relative or `data:`.
- **Links only to `http`, `https` and `mailto`.** A link's address is read as the browser reads it (`new URL`), so tabs, newlines, percent-encoding and HTML entities can't hide another scheme. A safe link opens in a new tab with `rel="noopener noreferrer"`. Anything else (`javascript:`, `data:`, `vbscript:`, `file:`, a relative path, `//host`) is plain text with the address in its tooltip.
- **No change to addresses.** react-markdown's own URL rewriting is turned off (`urlTransform` keeps the address as written) so the components above judge the real address.

The content security policy (`default-src 'self'; img-src 'self' data:`, no `unsafe-eval` or inline script) is the second line behind these rules, not the first.

## Highlighted code

A fenced block whose info string names one of a pinned set of languages is highlighted offline by lowlight (highlight.js's grammars as data, `src/components/highlight.ts`): bash (`sh`, `shell`, `console`, `zsh`), css, diff, go, ini (`toml`), javascript (`js`, `jsx`), json, markdown (`md`), python (`py`), rust (`rs`), sql, typescript (`ts`, `tsx`), xml (`html`, `svg`) and yaml (`yml`). Any other language, or none, stays plain text: nothing guesses. The grammars only split the text into `span`s with `hljs-*` classes, which `styles.css` colours from the theme's tokens, so there is no inline style, no WASM and no script, inside the CSP as it is. The set adds about 73 kB to the bundle (24 kB gzipped); a language joins it by importing its grammar there.

## Documents

A document renders with the same components at the document size (15 / 26, at most 72ch). One rule more: a relative link (`b.md`, `./b.md`, `../guides/b.md`, percent-encoded or not, with any `?` or `#` part dropped) is resolved against the document's folder (`resolveDocLink`), and when it lands on one of the project's listed documents it is a link to that document's page, opened inside the app. Anything else relative (a missing file, a code file, an image, a climb past the project root, `/` or `\` first) stays plain text with its address in the tooltip, so the page never asks the service for a path that isn't a document. Links to other projects' documents and anchors inside a page are not links yet.

## Acceptance criteria and Definition of Done

An issue's criteria render in place, where the body has them (ADR 0012), not as a second list. Core decides which lines are items: `IssueDetail.criteria` gives each item's file line, and `body_line` the file line the body starts on, so `bodyCriteria` (`src/criteria.ts`) places each on its body line, and the renderer swaps that task item for a criterion: its box (a real `<input type="checkbox">`, drawn by hand; it ticks, [below](#ticking-a-box), unless the item was removed), its ID in Geist Mono apart from the text, then the text as rendered; a removed item is struck through with a Removed tag. Each `li` carries `data-criterion` (the ID, empty for an item without one), `data-section`, `data-line`, `data-checked` and `data-removed`. The level-2 heading above a section's items shows the section's progress (`1/3`). Other task lists, such as one under `## Notes`, render as ordinary task lists.

## Later

Diagrams (Mermaid) and local images (SHIP-120, M3).

## Ticking a box

On an issue (the full page and the pane), every task-list box ticks, as in Linear (SHIP-271.8): a click or Space on the focused box. `Markdown` takes `ticking` (`BoxTicking`: the body's first file line and a `tick(line, checked, id)` callback); without it the boxes stay read-only, as in documents. A criterion's box gives its `Criterion.line`; any other task item's `li` gets `data-task-line` (its file line) and `data-checked`. The components read the criteria and ticking from a context, so their identity holds as the issue changes and a box ticked from the keyboard keeps its focus.

`useTicking` (`src/ticking.ts`) shows the tick at once: `tickedShow` (`src/checklist.ts`, pure) flips the one character in the cached issue, its criterion and the progress. Then it sends `editIssue` with `task_item` and the revision the page shows, one box at a time, each under the revision the last one left. A refusal puts the box back and says why above the body (`data-tick-notice`): the file changed since the page read it (`stale`: the issue is read again), another agent holds the claim and so its criteria (`claimed`: who, by core's `details.actor` and `via`), or the error's message. A read of the issue that lands while ticks are on their way (the live change of an earlier tick, or a claim) gets them laid over it again, so a box never flicks back before its write is answered (SHIP-272). The notice goes by itself after 6 s, or when dismissed or another box is ticked (SHIP-272). The service writes as the signed-in local user. A refusal is answered with its HTTP status (409 for a stale page or a held claim), which the browser's console logs as a failed request; that line is expected. Core decides what a line is and the fence ([criteria](../../../packages/core/docs/criteria.md#one-box-by-its-line)).

