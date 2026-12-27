# ADR 0038: The Markdown editor shows the file's own text, with its marks out of the way

- **Status:** Accepted, 2026-12-26. Chosen by the founder after trying the spike (decision-97, answers 1-A, 2-A, 3-A and 4-A).
- **Date:** 2026-12-26
- **Task:** SHIP-224.1, the first part of SHIP-224; tried first in SHIP-426
- **Deciders:** the maintainers

## Summary

The web app's Markdown editor is a live preview: CodeMirror 6 holds the file's own text, and hides its marks until the cursor touches them. Nothing is ever written back from a parsed form, so a file can change only where a person typed. It edits documents first; descriptions and comments follow.

## Context

A document was edited as plain source, with line numbers and every mark in view ([ADR 0020](0020-browser-writes.md#2026-12-05-the-browser-edits-a-documents-source-ship-3055)). People expect an editor to look like the document. ShipFR also promises that it changes only the bytes it means to change, and most rich-text editors break that: they parse Markdown into their own tree and write all of it, or each touched block, in their own style.

## Decision

1. **The document is the text.** The editor's document is the Markdown its host gives it, and its content is what the page saves. A document's page gives LF text, and core restores the file's own endings and BOM. The editor keeps CRLF too, for a host that passes it through. Decorations hide marks and draw bullets, checkboxes, images and rules over it. They never change it.
2. **Only the mark the cursor touches shows.** Bold's `**` shows while the cursor is in the bold words. A list's, a quote's and a heading's mark at the start of a line stays hidden, and Backspace there takes it away.
3. **Enter writes a blank line** between paragraphs, and Shift+Enter a `\` line break, so other Markdown readers show the same.
4. **A key writes only to the item it edits.** Numbers are drawn as Markdown counts them, so adding or moving an item never renumbers its neighbours in the file. Where a neighbour's number would stop it being a list, a blank line goes in instead.
5. **What has no formatted view shows as source:** tables (until SHIP-224.3), frontmatter, raw HTML, indented code and link definitions.
6. **One component, `apps/web/src/editor/`,** knows nothing of documents. Its host gives it the text, the keys it wants and what to look up (issue IDs, wiki links, images, code colours), and hears each change. Saving, conflicts and unsaved text stay with the host.
7. **It has its own find** (Mod+F). A page holds only the lines near the view, so the browser's find misses the rest, and it can't find hidden marks. A second Mod+F still opens the browser's.

## Consequences

- Text moves sideways a little when the cursor meets a mark.
- Line numbers are gone. Typing `:12` in find goes to line 12, where a broken link or a problem names one.
- In a file that mixes line endings, an added line takes the ending core gives it: the file's first ([the editing profile](../../packages/markdown/docs/editing-profile.md)).
- A seeded test edits every conformance file and a set of hard cases, works out the bytes each key may give and undoes it all. It also runs against editors broken on purpose, which must fail.
- We own the drawing and the keys. The editor's chunk loads when a document is first edited; the app's first load doesn't change.

## Alternatives

- **A rich-text editor that rewrites the blocks a person touches.** It never shows a mark, and gives block dragging and real list elements. Rejected: a touched block comes back in the writer's style. With remark, 527 of the 6,163 blocks in this repo's docs came back changed with nothing edited, among them all 399 tables (SHIP-426, 2026-12-26).
- **Keep the source editor and add a toolbar.** The least work and risk. Rejected: writing still looks like Markdown source.
- **Show every mark on the cursor's line.** You always see what you edit. Rejected: the whole line moves each time the cursor enters it.

## 2026-12-27: formatting commands (SHIP-224.2)

The toolbar, the menu of blocks and the shortcuts write Markdown marks into the text, by the same promise:

- **A command checks itself before it writes.** It reads the text it would give, and writes only when the words are the same and nothing but what was asked changed. Otherwise it does nothing and says why.
- **Tested by a second parser.** A seeded test runs every command on the conformance files and the hard cases, and reads the result with micromark, which the reading view uses, not with the editor's own parser.
- **`⌘K` (Ctrl+K) has two meanings while editing:** a link when text is selected or the cursor is in one, else the palette. The shortcuts help and the palette both say so.

## 2026-12-27: tables (SHIP-224.3)

A well-formed table no longer shows as source (point 5). It is edited where it stands, a grid drawn over its own lines:

- **A key changes only the cell it is typed in.** ShipFR never lines a table up. A row without outer pipes gets the one it needs when its first or last cell would otherwise make it something else.
- **A change near a table is read again before it is made.** Unless the table is still there, with the rows and cells it should have, nothing is written and a line says why.
- **A row is one line of the file,** so Enter goes to the cell below, and Shift+Enter says why it does nothing.
- **Tested by the same second parser,** with selections that start or end in a table, and with editors broken on purpose.
