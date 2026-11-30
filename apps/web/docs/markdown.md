# How issue bodies are rendered

An issue's body is text from a file anyone can write, so the app renders it as GitHub-flavoured Markdown without letting anything in it run or reach the network. This is how the app applies doc-3's "remark with a sanitiser" ([ADR 0007](../../../docs/adr/0007-the-web-app-packaging-and-sign-in.md) points here). The code is `src/components/markdown.tsx`; its tests are `test/markdown.test.ts` and the browser test in `apps/shipfr/test/web-issues.test.ts`.

## What is rendered

react-markdown with remark-gfm turns the text into React elements: headings, paragraphs, emphasis, lists, task lists (as disabled checkboxes), block quotes, code (Geist Mono, no highlighting yet), tables, strikethrough, and links written as `[text](url)`, `<url>` or a bare `https://` address. Each element is styled with the app's tokens; there is no typography plugin.

## What never is

- **No HTML from the file.** Raw HTML (`<script>`, `<img onerror>`, `<iframe>`, `<style>`, attributes) is shown as text. There is no rehype-raw and no `dangerouslySetInnerHTML` anywhere in the app.
- **No images.** An image is a small chip with its alt text and its address as text. Nothing is fetched, whether the address is remote, relative or `data:`.
- **Links only to `http`, `https` and `mailto`.** A link's address is read as the browser reads it (`new URL`), so tabs, newlines, percent-encoding and HTML entities can't hide another scheme. A safe link opens in a new tab with `rel="noopener noreferrer"`. Anything else (`javascript:`, `data:`, `vbscript:`, `file:`, a relative path, `//host`) is plain text with the address in its tooltip.
- **No change to addresses.** react-markdown's own URL rewriting is turned off (`urlTransform` keeps the address as written) so the components above judge the real address.

The content security policy (`default-src 'self'; img-src 'self' data:`, no `unsafe-eval` or inline script) is the second line behind these rules, not the first.

## Later

Syntax highlighting (Shiki) and diagrams (Mermaid) come with the Know slice's documents. Links between issues and documents get their own rules then.
