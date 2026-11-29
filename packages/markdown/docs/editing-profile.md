# Editing profile

What `@shipfr/markdown` preserves, edits and refuses when it sets or clears top-level frontmatter values, such as an issue's title, status, priority, assignee and due date. This is the proof behind ShipFR's promise that it changes only the fields it was asked to change and leaves every other byte of a person's file alone (SHIP-1, SHIP-9.6). The issue format itself is [file format v1](../../../docs/adr/0001-file-format-v1.md) (ADR 0001, accepted), which stays within this profile.

## Libraries

| Library | Version | Why |
| --- | --- | --- |
| [`yaml`](https://eemeli.org/yaml/) | 2.9.1, pinned exactly | Its document model gives each node's exact source range, keeps comments, anchors and scalar styles, and reports duplicate keys with positions. Pinned because edits rely on its ranges; a version change is reviewed against the golden tests. |
| Node `node:crypto` | Node 26.13.1 | SHA-256 for revisions. |

No Markdown body parser yet. Field edits never touch the body, so the body is opaque bytes. The unified/remark parser (doc-3) arrives with the first task that needs body positions, such as links or headings.

## How an edit works

`setFields(bytes, { fields: [{ key, value, quote? }], expectedRevision })` edits several keys in one call: all of them or none.

1. Check the input: distinct keys of letters, digits, `_` and `-`; each value `null` (clear) or a non-empty single line, without control characters, line separators or surrounding spaces. Otherwise `invalid_input`.
2. Compare the file's revision with the expected revision. A mismatch returns `conflict.stale_revision` with both revisions, before the file is even parsed.
3. Decode and parse (below). A problem returns `malformed` or `refused` with diagnostics.
4. Plan each key (below). One refusal refuses the whole edit. A key that already holds the value is left alone; when every key does, the result is `unchanged` with the original bytes.
5. Splice: copy the original bytes between the changes and encode only the new text. Each change is one value's range or the one place before the closing `---`, so they never overlap.
6. Read the result back. It must parse, hold each new value (`null` for a clear), and keep every other key's data equal; otherwise `refused.unsafe_edit` and nothing is returned to write.

The functions are pure: they take bytes and return bytes. The caller writes, and only when the result is `ok`: in ShipFR, `@shipfr/store` under the project lock, after core has checked the file against file format v1 ([data folder](../../store/docs/data-folder.md#replacing-an-issue-file)).

## Revisions

A revision is `sha256:` followed by the hex SHA-256 of the file's exact bytes. Any byte change, including whitespace or line endings, is a new revision. An edit that changes nothing (each key already has its value, however it is written) returns `change: "unchanged"` and the same revision. Otherwise `change` is `edited` and `edited` lists each changed key and whether it was `replaced` or `inserted`.

## Reading a file

- **Encoding:** UTF-8. A byte order mark is kept. A NUL byte is `malformed.binary`; invalid UTF-8 is `malformed.encoding`. Both name the line of the first bad byte.
- **Frontmatter:** the first line (after a BOM) is `---`, and the block ends at the next line that is exactly `---`. Trailing spaces or tabs on either delimiter line are allowed. The closing line may end in LF, CRLF or the end of the file. No closing line is `malformed.unterminated_frontmatter` (line 1). A file that doesn't start with `---` is `refused.no_frontmatter`: it is a plain document, not an issue.
- **YAML:** 1.2 core schema, strict, no custom tags, so nothing but plain data (strings, numbers, booleans, null, lists, mappings) is ever built. An unknown tag such as `!js/function` stays a string. At most 100 alias expansions, so an alias bomb is `malformed.yaml`. Duplicate keys are `malformed.duplicate_key`, naming the key. Any other YAML error is `malformed.yaml` with yaml's message, at the line where the parser detects it (an unclosed `[` is reported on the line after it). Frontmatter that is not a mapping is `malformed.not_a_mapping`. Empty or comment-only frontmatter is an empty mapping.
- **Keys:** only top-level keys are edited. A `status` or `title` nested deeper, for example under `extensions`, is not the issue's.

## What is preserved

Every byte outside the edited values (and outside the inserted lines). The golden tests check this on every editable fixture, both against a checked-in expected file and against an independent byte replacement of the edited lines: the status goldens here, and one golden per field, quote style and newline variant through the CLI (`apps/shipfr/test/fixtures/fields-expected/`). That covers:

- LF, CRLF and mixed line endings; a BOM; emoji, CJK, right-to-left text and combining marks; a missing final newline; a closing delimiter at the end of the file; an empty body.
- YAML comments (head, inline after the status, between keys, before the closing delimiter), key order, unknown keys, quoted and unquoted scalars, block and flow lists, literal and folded block scalars, multi-line plain and quoted scalars, explicit keys, anchors and aliases on other keys.
- Every body: tables, nested lists, task lists, fenced code containing `---` or `status:` lines, HTML, comments, footnotes, math, wiki links, directives and syntax ShipFR doesn't know.

## What is edited

For any key (`status` in the examples):

| The file has | ShipFR writes |
| --- | --- |
| `status: ready` (plain) | `status: done`, plain when the new value reads back as the same string; otherwise double-quoted, for example `status: "true"` or `title: "Fix: the #1 bug"` (the only style change) |
| `status: "ready"` | `status: "In Progress"`, still double-quoted (JSON escaping) |
| `status: 'ready'` | `status: 'won''t fix'`, still single-quoted |
| `status: null`, `status: ~` or `status:` (no value) | the value, plain when it reads back the same, or double-quoted when the caller asks (`quote`, as ShipFR does for dates); `status:   # note` becomes `status:   ready # note` |
| `status: ready # note` (a trailing comment) | the value only; the comment stays |
| no top-level `status` | one line, `status: <value>` with the file's newline, just before the closing `---`, double-quoted when the caller asks; several missing keys give one line each, in the order asked |

**Clearing** (a `null` value) writes plain `null` in place of the value, whatever its quotes were (a quoted `"null"` would be a string), and keeps a trailing comment. A key that already reads as null (`null`, `~`, no value) or is missing is left as it is: omitted and null mean the same (ADR 0001), so a clear never adds or removes a line.

## What is refused

These files are well-formed but are not edited, because the change can't be made by replacing one value. Each returns `refused` with a diagnostic naming the line and, for a key, the key (`key`).

| Code | When |
| --- | --- |
| `refused.no_frontmatter` | The file has no frontmatter |
| `refused.flow_mapping` | The frontmatter is one flow mapping, `{ ... }` |
| `refused.value_alias` | `priority: *name`: changing it would change what it points to |
| `refused.value_anchor` | `priority: &name value`: other keys may share it |
| `refused.value_tag` | `due: !!str 2026-12-15` or another explicit tag |
| `refused.value_multiline` | A block scalar (`\|`, `>`) or a value over several lines |
| `refused.value_not_scalar` | A list or a mapping |
| `refused.unsafe_edit` | The edited file would not read back with only the asked values changed (a safety net; no fixture reaches it) |

Until v0.1.0-pre.1 these codes named the status (`refused.status_alias` and the rest); they cover every key now.

## Not covered yet

- Lines ending in a lone CR (classic Mac) are not recognised as line breaks.
- Only single values are edited. Lists (labels), mappings (estimate) and the body need their own edits when their tasks need them.
- The diagnostic codes are types in `@shipfr/contracts`, where each client maps them once (doc-3). Every diagnostic this package reports has severity `error`.

## Writing a new file

`formatNewFile` writes a file nobody has edited yet, such as the descriptor `project add --init` creates: `---`, one `key: value` line per entry in the given order, `---`, then the body, as UTF-8 without a byte order mark, with LF newlines and a final newline. Strings are plain when they read back as the same string and double-quoted otherwise (JSON escaping); an entry can ask for quotes, as ShipFR does for UIDs, keys, names and timestamps. The function parses its own output and throws if it doesn't read back as the entries. It is never used on an existing file: edits splice.
