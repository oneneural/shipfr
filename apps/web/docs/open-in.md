# Open an issue in a coding tool

The Open in menu opens an issue in a coding tool, in the folder where its code is, with a prompt waiting.
It gives links and text to copy: ShipFR starts no program, and nothing is sent before the person sends it in the tool.
The rule for the folder is in [ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-26-the-folder-an-issue-opens-in-ship-418).

## Where the code is

| File | What it holds |
| --- | --- |
| `src/open-folder.ts` | Pure: which folder, from what the page knows (`folderPlan`), and the choice kept for a project |
| `src/open-links.ts` | Pure: each tool's link, the link by repository, and the command that opens a folder |
| `src/open-tools.ts` | Which tools show and the default, as the cookie keeps them, and pure: what the shortcut does (`defaultStep`) |
| `src/issue-prompt.ts` | The prompt ([prompts](prompts.md)) |
| `src/wording.ts` | The person's own wording of it, as this browser keeps it |
| `src/components/open-in.tsx` | The menu, its dialogs and what it says after a click, loaded when first asked for |
| `src/components/open-in-button.tsx` | The buttons: in the issue's bar (page and pane), and on a row or card; and the shortcut's request (`openInDefault`) |
| `src/components/open-in-settings.tsx` | The choices, on the Settings screen |

There is one menu for the whole page, opened through the `openIn` store in `src/shortcuts.ts` beside the button that asked.
A row's button is a plain button, so a long list draws no menu of its own.
The palette's "Open in…" opens the same menu for the issue in focus.

## The folder

The menu reads the project and the issue's live attempt each time it opens, and again on every change in the project while it is open.
A later read replaces what the items say in place: none goes away under the pointer, focus stays, and the folder chosen as it opened stays chosen for as long as it is there.

Two fields say what is on the disk now, each null when the folder isn't: `repositories[].local.folder` of `showProject`, and `work_folder` of a live row of `listExecutions` for one issue.
The check never waits for a disk that doesn't answer ([the folder check](../../../packages/store/docs/data-folder.md#whether-a-folder-is-there)), so a folder on a network mount that is slow or gone isn't offered either.

| What is known | What the menu offers |
| --- | --- |
| The records are in the code's repository | That project's folder |
| The records are in the ShipFR home, one repository bound | The bound checkout, at the binding's `path_base` |
| A live attempt's work tree of a repository the project doesn't list | Not offered |
| Several repositories bound | Each, with its full path; the tools wait until one is picked, and the pick is kept for the project |
| A live attempt with a recorded work tree | That work tree first, already chosen, then the rest |
| A work tree or checkout that isn't on the disk any more | Not offered; its path is listed as not found on this machine now |
| One folder left, because another of the project's isn't found now | That one to pick, not chosen: the issue's code may be in the missing one. Already chosen when it is the one kept |
| Nothing bound here | No tool: why, and the `shipfr project bind` command to copy |
| A page on another machine | No path: Claude Code by repository, for one on GitHub, and the prompt to copy |

- A folder of the ShipFR home is never offered: it holds records and no code.
- A live attempt's work tree is never kept as the project's choice, since the next issue's is another.
- The kept choice names a repository by its key, never a path, in the sealed cookie `shipfr_open_in_sealed` ([private preferences](structure.md#private-preferences-sealed)).

## The links

Each form is from the tool's own documentation, read 2026-12-26.

| Tool | Link | Is the prompt sent? |
| --- | --- | --- |
| Claude Code | `claude-cli://open?cwd=&q=` ([deep links](https://code.claude.com/docs/en/deep-links)) | "The prompt is populated but not sent until you press Enter" |
| Claude Desktop (Code) | `claude://code/new?folder=&q=` ([links](https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link)) | It fills the composer, and asks to confirm the folder |
| Claude Cowork | `claude://cowork/new?folder=&q=` (the same page) | It fills the composer |
| Codex | `codex://threads/new?path=&prompt=` ([commands](https://learn.chatgpt.com/docs/reference/commands)) | **Not offered yet:** "Sets the initial composer text", but the page doesn't say outright that it isn't sent |
| VS Code | `vscode://agents/new?workspace=&prompt=`, the folder as a `file:` URI ([command line](https://code.visualstudio.com/docs/configure/command-line)) | "Opening the URL doesn't submit the prompt" |
| Cursor | **Not a link:** its [prompt link](https://cursor.com/docs/reference/deeplinks) takes no folder | `cursor <folder>` to copy, then the prompt to paste |

- **Codex gets a command** until someone has seen its link send nothing: `codex --cd <folder>` ([developer commands](https://learn.chatgpt.com/docs/developer-commands), read 2026-12-26), then the prompt to paste. Its link and the link's tests stay: taking `unproven` off its entry in `FORMS` (`src/open-links.ts`) offers it.
- **No command carries the prompt.** Neither `claude "…"` nor `codex "…"` is documented as waiting for Enter, so a command only opens a folder.
- **Cowork can't reach ShipFR,** so its prompt holds the issue's text. A dialog says what leaves the machine and what was left out, and only its button is the link. "Copy prompt with the issue's text" does the same.
- **By repository,** Claude Code opens a clone it has seen on the person's machine, or the home folder when it has none. The menu says so.

## The tools a person shows

The Open in section of the workspace's settings has a checkbox for each tool and the default as radios. The menu's last item, "Choose tools and prompt…", goes there.

- **A hidden tool is gone** from the menu wherever it opens. With every tool hidden, the copy items and the way back to the choices stay.
- **The default** is one of the tools that show. Hiding it leaves none.
- **The cookie,** `shipfr_tools`, is plain: `<default>.<hidden>.<hidden>…`, ShipFR's own words only. It works on a network address too.
- **It names what is hidden, never what shows,** so a tool a later ShipFR adds shows. A name this ShipFR doesn't know, an old one or a newer ShipFR's, is ignored: it hides nothing, and as the default it is none.

## The shortcut

O opens the issue in focus, the open one or else the selected row or card, in the default tool. It never fires while typing, with a menu or dialog open, or with issues picked. The palette has the same command once there is a default.

Each press reads the folder and the prompt afresh, with what another tab saved meanwhile, and then:

| What is found | What O does |
| --- | --- |
| The menu would have the folder chosen, and the tool has a link | Follows the link, and says what it asked for |
| The same, for Cowork | Its notice; only the notice's button is the link |
| The same, for Codex or Cursor | Their steps: the command, then the prompt |
| No default | The menu, which says so |
| A folder to pick, or none known | The menu |
| The work tree of the issue's live attempt isn't found | The menu, which names it. The menu itself would choose the checkout, but there the person sees what is missing |
| The tool's link can't hold the folder or the prompt, a read failed, or the kept wording can't be used | The menu, which says why |
| A page on another machine | The menu: a link by repository opens the home folder when there is no clone |
| The person has gone to another page meanwhile | Nothing |

**A browser follows a link to another program only soon after a key press or a click.** Tried in Chrome 158 on Linux: a link followed after 0.3 s and 0.6 s of reading is let through, and one with no press at all is refused ("a user gesture is required"). When the press no longer counts (`navigator.userActivation`, about 5 s in Chrome), the menu opens instead.

## What an issue or a folder can't do

- The scheme, host and path of a link are constants. Every value is percent-encoded, and the finished link is parsed back: a link with another scheme, place or parameter is never given (`linkOf`).
- A folder on a network share, one with `..` or characters that don't show, and one from another system than the browser's (WSL and Windows) has no link, and the menu says why.
- The command quotes the folder for the person's shell. A Windows path that cmd and PowerShell would read differently is quoted for PowerShell, and the dialog names it.

## After a click

A page can't tell whether a tool opened. It says what it asked the browser for, names the folder to check, and offers the prompt to copy if nothing opened.
On a plain `http://` network address there is no clipboard API, so `src/lib/copy.ts` uses the browser's older copy command.

## Tests

- `test/open-folder.test.ts`: every row of the folder table, and the kept choice.
- `test/open-links.test.ts`: each link read back, hostile titles and folder names, and the command given to a real shell.
- `test/open-tools.test.ts`: the cookie, with unknown and hostile names, and every row of the shortcut's table that a page can know.
- `apps/shipfr/test/web-open-in-tools.test.ts`: the choices, the shortcut and the wording in a browser, by keyboard, in two tabs, from another machine and with every cookie at its most.
- `apps/shipfr/test/web-open-in.test.ts`: the menu in a browser, over real repositories and work trees, light and dark, at 390 px, by keyboard and from another machine.
- Whether each tool really opens in that folder is tried by hand on macOS.
