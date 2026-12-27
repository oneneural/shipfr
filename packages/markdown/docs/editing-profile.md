# Editing profile

What `@shipfr/markdown` preserves, edits and refuses when it sets or clears top-level frontmatter values (an issue's title, status, priority, assignee and due date; its labels, a list; its estimate, a mapping) and when it replaces the body.
This is the proof behind ShipFR's promise that it changes only the fields it was asked to change and leaves every other byte of a person's file alone.
The issue format itself is [file format v1](../../../docs/adr/0001-file-format-v1.md) (ADR 0001, accepted), which stays within this profile.

## Libraries

| Library | Version | Why |
| --- | --- | --- |
| [`yaml`][yaml] | 2.9.1, pinned exactly | Its document model gives each node's exact source range, and keeps comments, anchors and scalar styles. Its own check for duplicate keys is off, since its time grows with the square of the keys: `read-yaml.ts` finds them. Pinned because edits rely on its ranges; a version change is reviewed against the golden tests. |
| [`mdast-util-from-markdown`][from-markdown], [`mdast-util-to-string`][to-string] | 2.1.0, 4.0.0, pinned exactly | CommonMark parsing of a heading's own text, for a title, an import or an append, and of the named character references in a link's address. The remark parser, without its plugin pipeline. |
| Node `node:crypto` | Node 24 (24.16.0 or later) or Node 26.1.0 or later (what the installed package runs on) | SHA-256 for revisions. |

[yaml]: https://eemeli.org/yaml/
[from-markdown]: https://github.com/syntax-tree/mdast-util-from-markdown
[to-string]: https://github.com/syntax-tree/mdast-util-to-string

Edits never parse the body: field edits don't touch it, and a body edit replaces it whole, so the body is opaque text.
A body is read line by line (`blocks.ts`), in time in proportion to its size: the library's tree of a whole body takes seconds for a few hundred KB, and minutes for some.

- **Titles and headings** (`heading-text.ts`): only a heading's own text goes to the library, up to 1,000 characters of it.
- **Links and wiki links** (`inline.ts`): each heading's and paragraph's text is read once, by the library's rules.
- **Task items, and a fence or comment never closed:** the line scanner knows them.

The tests compare all of these with the library's tree, over the fixtures and made-up texts (`test/whole-parse.ts`).

## How an edit works

`editSource(bytes, { fields: [{ key, value, quote? }], body?, expectedRevision })` edits several keys and the body in one call: all of them or none.

1. Check the input: distinct keys of letters, digits, `_` and `-`;
   each value `null` (clear), a string (a non-empty single line, without control characters, line separators or surrounding spaces), a finite number, a boolean, a list of at least one such string (or, for a list such as `blocked_by`, a mix of such strings and flat mappings of such keys to such strings), or a mapping of such keys to strings or finite numbers; a body without NUL.
   Otherwise `invalid_input`.
2. Compare the file's revision with the expected revision. A mismatch returns `conflict.stale_revision` with both revisions, before the file is even parsed.
3. Decode and parse (below). A problem returns `malformed` or `refused` with diagnostics.
4. Plan each key and the body (below). One refusal refuses the whole edit. A key that already holds the value is left alone; when every key and the body do, the result is `unchanged` with the original bytes.
5. Splice: copy the original bytes between the changes and encode only the new text. Each change lies inside one key's value, its item lines, the one place before the closing `---`, or the body, so they never overlap.
6. Read the result back. It must parse, hold each new value (`null` for a clear), keep every other key's data equal, and hold the new body (or the old one, when none was asked); otherwise `refused.unsafe_edit` and nothing is returned to write.

The functions are pure: they take bytes and return bytes. The caller writes, and only when the result is `ok`: in ShipFR, `@shipfr/store` under the project lock, after core has checked the file against file format v1 ([data folder](../../store/docs/data-folder.md#replacing-an-issue-file)).

## Revisions

A revision is `sha256:` followed by the hex SHA-256 of the file's exact bytes.
Any byte change, including whitespace or line endings, is a new revision.
An edit that changes nothing (each key already has its value, however it is written) returns `change: "unchanged"` and the same revision.
Otherwise `change` is `edited`, `edited` lists each changed key and whether it was `replaced` or `inserted`, and `body` is the body as written when it changed (null otherwise).

## Reading a file

- **Encoding:** UTF-8. A byte order mark is kept. A NUL byte is `malformed.binary`; invalid UTF-8 is `malformed.encoding`. Both name the line of the first bad byte.
- **Frontmatter:** the first line (after a BOM) is `---`, and the block ends at the next line that is exactly `---`.
  Trailing spaces or tabs on either delimiter line are allowed.
  The closing line may end in LF, CRLF or the end of the file.
  No closing line is `malformed.unterminated_frontmatter` (line 1).
  A file that doesn't start with `---` is `refused.no_frontmatter`: it is a plain document, not an issue.
- **YAML:** 1.2 core schema, strict, no custom tags, so nothing but plain data (strings, numbers, booleans, null, lists, mappings) is ever built.
  An unknown tag such as `!js/function` stays a string.
  At most 100 alias expansions, so an alias bomb is `malformed.yaml`.
  An alias inside the value its own anchor names is `malformed.yaml` at the alias, so no value contains itself and a walk over the data always ends (`plain-data.ts`, for frontmatter and whole YAML files alike).
  Duplicate keys are `malformed.duplicate_key`, naming the key.
  Mappings and lists more than 100 levels deep are `malformed.yaml`, found from the parser's stack before any node is built (`read-yaml.ts`).
  Any other YAML error is `malformed.yaml` with yaml's message, at the line where the parser detects it (an unclosed `[` is reported on the line after it).
  Frontmatter that is not a mapping is `malformed.not_a_mapping`.
  Empty or comment-only frontmatter is an empty mapping.
- **Keys:** only top-level keys are edited. A `status` or `title` nested deeper, for example under `extensions`, is not the issue's.

## What is preserved

Every byte outside the edited values (and outside the inserted lines).
The golden tests check this on every editable fixture, both against a checked-in expected file and against an independent byte replacement of the edited lines:
the status goldens here, one golden per field, quote style and newline variant through the CLI (`apps/shipfr/test/fixtures/fields-expected/`), and one per list, estimate and body form (`apps/shipfr/test/fixtures/lists-expected/`).
The format's conformance corpus pins a set of them for other editors: `test/conformance-edits.test.ts` applies each case in [`docs/format/conformance/edits/`](../../../docs/format/conformance.md#editjson) and compares the result byte for byte.
That covers:

- LF, CRLF and mixed line endings; a BOM; emoji, CJK, right-to-left text and combining marks; a missing final newline; a closing delimiter at the end of the file; an empty body.
- YAML comments (head, inline after the status, between keys, before the closing delimiter), key order, unknown keys, quoted and unquoted scalars, block and flow lists, literal and folded block scalars, multi-line plain and quoted scalars, explicit keys, anchors and aliases on other keys.
- Every body: tables, nested lists, task lists, fenced code containing `---` or `status:` lines, HTML, comments, footnotes, math, wiki links, directives and syntax ShipFR doesn't know.

## What is edited

For any key (`status` in the examples):

| The file has | ShipFR writes |
| --- | --- |
| `status: ready` (plain) | `status: done`, plain when the new value reads back as the same string and is not a YAML 1.1 boolean (below); otherwise double-quoted, for example `status: "true"`, `assignee: "no"` or `title: "Fix: the #1 bug"` (the only style change) |
| `status: "ready"` | `status: "In Progress"`, still double-quoted (JSON escaping) |
| `status: 'ready'` | `status: 'won''t fix'`, still single-quoted |
| `status: null`, `status: ~` or `status:` (no value) | the value, plain when it reads back the same and is not a YAML 1.1 boolean, or double-quoted when the caller asks (`quote`, as ShipFR does for dates); `status:   # note` becomes `status:   ready # note` |
| `status: ready # note` (a trailing comment) | the value only; the comment stays |
| no top-level `status` | one line, `status: <value>` with the file's newline, just before the closing `---`, double-quoted when the caller asks; several missing keys give one line each, in the order asked |

**YAML 1.1 booleans.** `y`, `yes`, `n`, `no`, `on`, `off`, `true` and `false`, in any case, are written double-quoted wherever ShipFR writes a new plain string:
a replaced or inserted value, a value in place of a null, a new list item (block or flow), a new `labels: [...]` or `estimate: {...}` line, and a new file.
YAML 1.2, which ShipFR reads, takes most of them as strings, but YAML 1.1 tools read them as true or false; ShipFR quotes the dates it writes for the same reason (ADR 0001).
A value already in the file keeps its style: a plain `assignee: yes` stays plain when another key changes, setting it to `yes` again changes nothing, and a kept or reordered list item keeps its own text.
A single- or double-quoted value keeps its quotes.

**Clearing** (a `null` value) writes plain `null` in place of the value, whatever its quotes were (a quoted `"null"` would be a string), and keeps a trailing comment.
A key that already reads as null (`null`, `~`, no value) or is missing is left as it is: omitted and null mean the same (ADR 0001), so clearing it never adds or removes a line.

## Lists, mappings and the body

What ShipFR writes, by what the file has:

- **A block list (`labels:` then `  - a` lines, indented or not):** item lines only: a kept item's line stays byte for byte, a removed item's line is deleted, a new item is one line after the last item, with the first item's indent and dash and the newline of the last item's line.
  A new item reuses the text of an old item with the same value, else it is plain when it reads back as the same string after `- ` and is not a YAML 1.1 boolean, otherwise double-quoted.
  A reorder moves an item by deleting its line and adding it after the last item, in its old text.
- **A flow list (`labels: [a, b]`, on one line):** only the `[...]` text: kept items in their own text, new ones at the end, with the list's first separator (`, ` when it had none) and its inner padding;
  a new item is plain when it reads back inside a flow list (no `,`, brackets, `#` and the like) and is not a YAML 1.1 boolean, otherwise double-quoted.
  A comment after `]` stays.
- **No list (missing, `null`, `~`, no value, `[]`):** one flow line, `labels: [a, b]`, inserted before the closing `---` or in place of the null.
- **A list with mappings (`blocked_by` naming another project's issue, ADR 0013):** the same item rules, an item matched by its value (a mapping by its keys and values, in any key order).
  In a block list a new mapping is a block mapping: its first key after the first item's dash and indent, the next keys under it two columns in (`  - project_uid: …` then `    issue_uid: …`); a removed one loses all its lines.
  In a flow list a new mapping is `{ project_uid: …, issue_uid: … }`, and a removed one loses its text.
  With no key at all, a list holding a mapping starts as a block list (`blocked_by:` then its item lines); a key that is there with no list (`null`, `~`, no value, `[]`) gets one flow line in place of its value, `blocked_by: [{ project_uid: …, issue_uid: … }]`, which reads the same.
  A mapping item with a comment, a nested value or an anchor is refused (`edit.refused`), as for strings.
- **A mapping (`estimate:` with `  value:` and `  unit:` lines, or `{value: 3, unit: points}`) with exactly the asked keys:** each entry's value spliced as a single value, keeping its style, so the form stays.
  Other keys, or keys missing, are `refused.value_shape`.
- **No mapping (missing, `null`, no value):** one flow line, `estimate: { value: 3, unit: points }`, inserted or in place of the null.
- **A mapping where the file has a single value, with `replaceScalar` (only `duplicate_of`, ADR 0031, when it changes from a UID to another project's issue):** the flow mapping in place of the value's text, on its line; a comment after it stays.
  Without `replaceScalar` it is `refused.value_shape`. The other way, a UID in place of a mapping, is `replaceCollection`'s.
- **A clear of a list or mapping:** `null` in place of the whole value: for a block value that means in place of its entry lines, which are the value; the key's line stays and nothing else moves.
  A comment inside the value (after `key:` on the key's line, on an item, or on a line between items) refuses the clear (`refused.value_comment`), so no comment is dropped; a comment line after the last item isn't part of the value and stays.
  An empty or missing one is left as it is.
  Callers clear rather than write an empty list.
- **A single value where the file has a list or mapping, with `replaceCollection` (`workflow use`, for a `workflow` written that way, and `duplicate_of` changing from a mapping to a UID):** the value in place of the whole list or mapping, as a clear puts `null`:
  a flow one where it stands, a block one in place of its entry lines, the key's line kept.
  Without `replaceCollection` it is `refused.value_not_scalar`, and either way a list or mapping with a comment inside, an anchor, a tag or a nested value is refused as for any edit of it.
- **A whole mapping, with `whole` (only a saved view's `query`, ADR 0031):** the mapping given replaces the old one, whatever keys either has.
  A block mapping's entry lines become the new entries at the first entry's indent, with the file's newline, each value a plain or double-quoted scalar or a one-line flow list (`status: [todo, review]`); a flow mapping is replaced where it stands, on its line.
  A missing key is inserted as block lines (`query:`, then each entry two columns in) before the closing `---`; a null one, or an empty `{}` on one line, gets a flow mapping in its place; `null` clears it as for any mapping; a mapping that already holds the values, in any order or style, is unchanged.
  An old value with a comment inside, an anchor, a tag, an alias or anything deeper than a list of values is refused, as is a new value that isn't a mapping of such values. Every byte outside the mapping stays.
- **A body:** the text after the closing `---` line is replaced; every frontmatter byte stays.
  The new body's line breaks (LF or CRLF) become the newline that ends the closing line, so a CRLF file stays CRLF; a lone CR is left as it is.
  Nothing is added: no final newline the caller didn't give.
  When the closing `---` ends the file with no newline, a non-empty body goes after one newline (the file's), the only byte outside the body this adds.
  A body that differs from the file's only in its line breaks is unchanged.
  A heading in the body is never the title (ADR 0001).
- **A whole source** (`editDocument` with `source`, documents only, [ADR 0020](../../../docs/adr/0020-browser-writes.md#2026-12-05-the-browser-edits-a-documents-source-ship-3055)): the file's whole text is replaced with the text given, frontmatter included and never parsed, so what was typed is what is written, alone (not with keys or a body).
  The file's BOM stays.
  The lines the edit left alone, the common leading and trailing lines, keep their own line endings; the new and changed lines between them take the file's first newline, so a CRLF file stays CRLF and a file with mixed endings changes only where it was edited.
  A file with no line ending at all (emptied, or a single line) has none to take: the source's own line endings are written as given.
  A lone CR is text. A source that differs from the file only in its line endings is unchanged.

**Line edits of the body** (acceptance criteria and Definition of Done):
instead of a new body, `editSource` takes `lines`, a list of `splice` edits (replace characters `start` to `end` within one body line, never its line break) and `insert` edits (whole new lines before a body line, or at the end).
They apply to the body as it is, in order, and must not overlap; one out of range, crossing a line break or holding one is refused as `invalid_input`.
A new line takes the newline of the line above it, else the line below, else the closing `---` line's; at the end of a body with no final newline, the new lines go after one such newline and the body still ends without one.
Nothing else moves: no line break is normalized, so a mixed or CRLF file keeps every byte outside the edit.
`bodyLines(body)` gives each line's range and newline (a CR before the LF belongs to the break), and `applyBodyLines` does the same on a body alone.
A body and line edits in one call are refused.
A `replace` edit (several lines of a section or a description) swaps whole lines `from` to `to` for new ones: they end in the last replaced line's break, or, at the end of a body with no final newline, are joined by the break before them and the body still ends without one.

**Sections** (ADR 0017): `readSections(body)` lists the `##` sections by ADR 0012's rule (a `## ` line outside fenced code, to the next level-1 or level-2 heading outside fenced code), `planSection(body, write)` turns an append or a set into those line edits (a set through `lineEdits`, which touches only the lines that differ),
and `sectionTextProblem(lines)` finds a heading or an open fence in new text that would end the section early ([the rules](../../core/docs/sections.md)).
`openFenceIn(body)` gives the fence a body never closes, by the same rule, and `startsWithBlock(lines)` whether a text's first line starts a block that words in front of it would take away.
`readPlan(body)` finds the plan as a `plan` write does and gives its revision, and `planTextRevision(text)` the revision of a plan's text ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#the-plans-revision)); both only read.

Numbers are written as the shortest decimal that reads back as the same number (`3`, `2.5`). Booleans are written plain, `true` or `false` (ShipFR's `blocked`, ADR 0012); a value that already reads as the same boolean (`True`) is left alone.

### An issue's description

`readDescription` gives the text before the first section read apart, with the lines it covers and what of the body stands after it that no section holds.

- **A section starts** at a line that begins with `## ` and names, in any case, `Acceptance criteria`, `Definition of done`, `Plan`, `Notes` or `Summary` (or Backlog.md's `Implementation Plan`, `Implementation Notes` or `Final Summary`, when the body has no section of the short name).
  Spaces around the name and closing `#`s don't count, so `## plan ##` starts one.
  `##Plan`, `Plan` over a line of dashes, a heading of another level, an indented one, and one inside a quote, a list or a code block start none.
- **An edit replaces only the lines that differ.** The blank lines around the description stay, also when it is emptied, and new lines take the file's newline.

## What is refused

These files are well-formed but are not edited, because the change can't be made without touching bytes that are not the value. Each returns `refused` with a diagnostic naming the line and, for a key, the key (`key`).

| Code | When |
| --- | --- |
| `refused.no_frontmatter` | The file has no frontmatter |
| `refused.flow_mapping` | The frontmatter is one flow mapping, `{ ... }` |
| `refused.value_alias` | `priority: *name`, `labels: *name` or an alias item: changing it would change what it points to |
| `refused.value_anchor` | `priority: &name value`, `labels: &name [a]` or an anchored item: other keys may share it |
| `refused.value_tag` | `due: !!str 2026-12-15`, `labels: !!seq [a]`, a tagged item or another explicit tag |
| `refused.value_multiline` | A block scalar (`\|`, `>`) or a value over several lines, as a value or an item; a flow list or mapping over several lines |
| `refused.value_comment` | A comment anywhere inside a list or mapping value: after `labels:` on the key's line, on an item, or between items or entries. ShipFR would have to drop or move it. A comment after the last item belongs to the next key and stays |
| `refused.value_not_scalar` | A list or a mapping where a single value is asked (unless the edit allows it, `replaceCollection`) |
| `refused.value_shape` | A list asked where the file has a single value or a mapping (or the other way round), a mapping without exactly the asked keys, or a nested list or mapping as an item |
| `refused.unsafe_edit` | The edited file would not read back with only the asked values changed (a safety net; no fixture reaches it) |

Until v0.1.0-pre.1 these codes named the status (`refused.status_alias` and the rest); they cover every key now.

## Lists of mappings

`editListItems(bytes, { key, append?, removeAt?, removeKeyWhenEmpty?, expectedRevision })` adds or removes one whole item of a top-level block list of block mappings, such as the descriptor's `documentation` ([ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md#editing-the-two-keys)).
An item's values are strings or lists of strings.
The goldens are in `test/fixtures/documentation/`.

| The file has | ShipFR writes |
| --- | --- |
| No key | The list, inserted before the closing `---`: `documentation:`, then `  - key: docs` and one line per other entry at four spaces, a list value as `    exclude:` with `      - item` lines |
| `null`, `~` or no value | The items after the key's line; the null text and the spaces after the colon go, a comment on the line stays (`documentation: null # none yet` becomes `documentation: # none yet`) |
| A block list of block mappings, indented or not | Append: the item's lines after the last item, with the first item's dash and indent and the file's newline. Remove: the item's lines, from its dash to the next item's dash (or the end of the list). Every other byte stays |
| One item, removed | `null` in place of the list, as a clear does |
| One item, removed with `removeKeyWhenEmpty` | The key's lines: its own line and every item's line go, and nothing else, so the file reads as if the key was never there. A comment line above the key or after the list stays (`doc unmount` of the last mount, [ADR 0010](../../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-05-the-last-unmount-removes-the-key-and-issues-link-at-creation-ship-3051)) |

Refused, with the codes above: a flow list or a flow item (`refused.value_shape`), an item that is not a mapping or holds a nested mapping or a list of non-strings (`refused.value_shape`), a comment anywhere inside the list (`refused.value_comment`), an anchor, alias or tag on the list,
an item or an entry, and a multi-line scalar.
Each new value is plain when it reads back the same and is not a YAML 1.1 boolean, otherwise double-quoted.
The result is read back as for any edit (`refused.unsafe_edit`); after a key removal it must not hold the key at all.

## Reading a document

`parseDocument(bytes, fileName)` reads any Markdown file for `doc list` and `doc show`.
NUL or invalid UTF-8 is `not_markdown`.
Frontmatter is optional; when it doesn't parse, the warning `document.malformed_frontmatter` is given and the whole text (without a BOM) is the body.
`frontmatterSource` is the frontmatter as it is in the file, from the opening `---` to the end of the closing line (null when there is none to use), so it and the body are the whole text without a BOM.
The title is the frontmatter's `title` (a non-empty single line), else the first top-level `#` heading (ATX or Setext) as plain text with whitespace collapsed, else the file name without `.md` or `.markdown`.
The revision is that of the exact bytes.

## Execution files

An execution file (ADR 0014) is a frontmatter written once by `formatNewFile` and entries appended after it; nothing above the last byte is ever changed, except `ended_at` and `outcome`, inserted once before the closing `---` with the last entry.

- **Reading** (`readExecutionBody`): level-2 ATX headings outside code fences start entries: `Progress <n>`, `Handoff <n>`, `Resumed <n>`, `Submitted`, `Ended`.
  Each entry's leading `- Label: value` lines are its facts, then its text up to the first level-3 heading, then one field per level-3 heading.
  Text before the first entry is the preamble.
  Any other level-1 or level-2 heading ends the entry and is listed as unknown (core reports it as `execution.unknown_entry`); its text belongs to no entry.
- **Agent text** (`readEntryText`): the text of a progress report or handoff before it is written, split at level-3 ATX headings outside code fences (CommonMark's fence rule, as for reading) into the text and fields.
  It reports every ATX heading outside fences with its level and line, each setext underline (a line of `=` or `-` under a paragraph line, not under a list item, a quote or an indented line), and the line of a fence never closed.
  Core refuses what would break the entries around it.
- **Formatting** (`formatExecutionEntry`): `## Heading`, a blank line, the facts as `- Label: value`, a blank line, the text, then each field as `### Name`, a blank line and its value; every part ends with one newline.
- **Appending** (`appendExecutionEntry`): a newline first when the file doesn't end with one, then a blank line, then the entry, in the file's own newline (the one ending its first line).
  With `end`, `ended_at` (quoted) and `outcome` are inserted before the closing `---` by the same splice as an edit, before the append.
  The result's revision is the new bytes'; the store checks the old one.

## Not covered yet

- Lines ending in a lone CR (classic Mac) are not recognised as line breaks.
- Lists of strings and mappings of single values are edited; nested lists and mappings are not.
- YAML 1.1's other readings of plain text, such as `1:30` (a base-60 number) or `1_000` (a number), are written plain when YAML 1.2 reads them as the same string. Only the YAML 1.1 booleans are quoted.
- The diagnostic codes are types in `@shipfr/contracts`, where each client maps them once. Every diagnostic this package reports has severity `error`.

## Writing a new file

`formatNewFile` writes a file nobody has edited yet, such as the descriptor `project add --init` creates and the issue `issue create` creates: `---`, the entries in the given order, `---`, then the body, as UTF-8 without a byte order mark, with LF newlines and a final newline.

- **Scalars** are one `key: value` line.
  Strings are plain when they read back as the same string and are not a YAML 1.1 boolean, and double-quoted otherwise (JSON escaping); an entry can ask for quotes, as ShipFR does for UIDs, IDs, keys, names, titles, assignees, timestamps and dates (ADR 0001's example).
- **A list** (labels) is a block list: `labels:`, then one `  - item` line per item, each plain when it reads back after `- ` and is not a YAML 1.1 boolean, otherwise double-quoted (`  - "no"`, `  - "#x"`). An empty list is not written; callers leave the key out.
- **A mapping** (the estimate) is a block mapping: `estimate:`, then `  value: 3` and `  unit: points`, in the given key order.
- **The body** follows the closing `---` line exactly as given, with CRLF line breaks written as LF, and a final newline added when a non-empty body lacks one. Nothing else is added: no blank line, no H1.

The function parses its own output and throws if it doesn't read back as the entries and the body. It is never used on an existing file: edits splice.
