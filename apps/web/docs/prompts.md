# The prompt an issue opens another tool with

`src/issue-prompt.ts` makes the text a coding tool, a chat or a cloud tool is opened with for one issue.
It holds pure functions, and the [Open in menu](open-in.md) calls them ([ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-26-the-browser-reads-an-issues-context-pack-ship-419)).

## Two forms

- **`mcp`,** for a tool that has ShipFR's MCP server: a short prompt that names the issue by ID and link, says to read it with `issue_context` and claim it with `issue_claim`, and to stop when the folder doesn't lead to the issue's project.
  It holds no text of the issue but its title. A person can [word it themselves](#the-persons-own-wording).
- **`text`,** for a chat or cloud tool, which can't reach ShipFR: the issue's [context pack](../../../packages/core/docs/context.md), between two lines that mark it as data.
  It names the issue by ID only, since an address on this machine opens nothing there.

`issuePrompt(target, place, read, wording)` makes either. `read` is `issueContext` with a budget, as a page calls it, and `wording` the person's own or null.
The answer is `text`, `left_out` (what isn't in it, in words) and `notice` (what to tell the person first; null when no issue text leaves the machine).

## The person's own wording

The Open in section of the workspace's settings holds the wording of the `mcp` form. `DEFAULT_WORDING` is ShipFR's own, and Reset puts it back.

- **Placeholders:** `{id}`, `{title}` and `{link}`. They are filled in one pass, so nothing the issue says is read as one.
- **An unknown one** (`{branch}`, `{ID}`) is named, and the wording can't be saved. Braces around anything but words, such as code or JSON, are plain text.
- **Empty** means ShipFR's own.
- **What an agent loses** is said while the wording lacks it, and never forbidden: the issue's ID or link, `issue_context`, `issue_claim`, the line that stops an agent in the wrong folder, and the line that calls the title data (`wordingLosses`).
- **The `text` form ignores it.** Its markers, and what it says about them, are what make the issue's text data, so that form and its notice are ShipFR's alone.
- **Too long for a tool's link:** the menu leaves that tool out and says why (`promptProblem`). A person's words are never cut.

It can name a client or a project, so it is kept in the sealed cookie `shipfr_prompt_sealed` ([private preferences](structure.md#private-preferences-sealed)), as typed.

- **At most 1,500 bytes** (`WORDING_MAX_BYTES`), about 2,050 sealed. One cookie could take more, but the browser sends every cookie with every request, and Node refuses more than 16 KiB of headers with a 431: the board would stop answering.
  With all four sealed cookies at their most and the plain ones, a request's headers take about 14,300 bytes in Chrome 158, which leaves about 2,000 for the cookies of other programs on the host. A prompt of 2,800 bytes would leave about 300.
- **Where nothing can be sealed** (a plain `http://` network address, or no browser key) it lasts until the page is closed or reloaded, and the settings say so.
- **A plain `shipfr_prompt` cookie is never read.** Any program on this host can set one, and it would become a prompt.
- **Saved in another tab,** it is used at the next press or opening of the menu: each reads the cookie again first.
- **One this ShipFR can't use** (a newer one's placeholder) is left as it is; ShipFR's own is used and the menu says why.

## What the issue says is data

- **The title** is one JSON string on one line, at most 200 characters, and in ShipFR's own wording the last thing in the prompt.
  Line breaks, quotes, invisible characters and `@` (with which some tools attach a file) are escapes in it, so no title changes a byte of what the prompt asks.
- **The pack** is between two lines that hold its revision, a hash of what is between them (the title through the issue file's own revision), so no text in the pack can hold the line that ends it.
  An `@path` in the pack's text stays as written, since an escape would falsify code: a tool that attaches files by `@` does so only for a folder it has open.
- **The link** is made from the page's origin, the project and the issue: `http://127.0.0.1:<port>/projects/ATL/issues/ATL-42`. The page's own query, sign-in code or credentials never reach it.

## Secrets

The service masks them, not the page: a page only ever gets a pack to share, with every secret ShipFR recognizes as `[redacted:<pattern>]` ([a pack to share](../../../packages/core/docs/context.md#a-pack-to-share)).
`issuePrompt` refuses any other pack. Masking finds the secrets ShipFR knows the form of, not every secret, so the notice asks the person to read the prompt.

## Limits

Each target in `PROMPT_TARGETS` has the most its tool takes, whether the tool documents it, and the day that was read.
A limit counts the prompt as typed (`prompt`), or the whole link once URL-encoded (`url`), of which 1,000 characters are kept for the rest of the link.

| Target | Limit used | What the tool's documentation says (read 2026-12-26) |
| --- | --- | --- |
| `claude-code` | 5,000, prompt | At most 5,000 characters ([deep links](https://code.claude.com/docs/en/deep-links)) |
| `claude-desktop`, `claude-cowork`, `claude-chat` | 13,000, prompt | Cut at "roughly 14,000 characters" ([links to Claude Desktop](https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link)) |
| `cursor` | 8,000, url | 10,000 characters of link ([deeplinks](https://cursor.com/docs/reference/deeplinks)); people report shorter links failing, so the default is used |
| `codex` | 8,000, url | **None documented** ([commands](https://learn.chatgpt.com/docs/reference/commands)) |
| `vscode` | 8,000, url | **None documented** ([command line](https://code.visualstudio.com/docs/configure/command-line)) |
| `claude-web` | 8,000, url | **None documented** ([web quickstart](https://code.claude.com/docs/en/web-quickstart)) |
| `copy`, `copy-text` | none | The clipboard: the pack's own budget (48 KiB) bounds it |

The default of 8,000 is the length RFC 9110 (section 4.1) recommends every program supports for an address.
The operating system or the browser may cut a link sooner. That, and each tool with none documented, has to be tried by hand with a long prompt.

A prompt over its limit is made again from a smaller pack, up to 8 reads, so ShipFR's own order decides what goes first and every cut is at a line.
What went is named in the prompt and in `left_out`. When not even the issue's criteria fit, the prompt has the ID and the title, and says the rest is left out.

## Tests

`test/issue-prompt.test.ts`, and for how the wording is kept `test/private-cookies.test.ts`. What the pack masks and leaves out is tested in `packages/core/test/context-share.test.ts`, the page's route in `packages/service/test/web.test.ts` and `apps/shipfr/test/lan-paths.test.ts`,
and that `issue_context` finds the project from the folder a tool opened in, in `apps/shipfr/test/issue-context-folders.test.ts`.
