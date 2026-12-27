# Files

Every file under `.shipfr/` is a Markdown file: YAML frontmatter, then a body.
This page gives the rules every file kind shares: how a file is read, what its values may be, what an editor keeps, and which parts of a body have a meaning.

## Reading a file

- **Encoding:** a file must be UTF-8. A byte order mark (BOM) may start it; a reader ignores it and an editor keeps it.
  A NUL byte anywhere is `malformed.binary`, and invalid UTF-8 is `malformed.encoding`. Both are errors.
- **Line breaks:** LF, CRLF, or a mix of both. A lone CR is not a line break: it is a character of its line.
- **Not a file:** a listed entry that is a symbolic link, or not a regular file, is `file.unreadable`, an error. A reader must not follow the link.
- **A folder that is a link:** `.shipfr`, or a folder in it, may be a symbolic link to a folder inside the project. A reader must read nothing through one that leads out of the project, and should name the link.
  It judges the link by its text, before it looks at what the link leads to: a relative text that climbs out of the project, another computer, a device, or an absolute path that isn't under the project's root leads out.
- **Size:** a reader may refuse a file over a size it sets, with `file.unreadable`.
  ShipFR's limit is the setting `limits.document_bytes`: 1 MiB by default, 4096 bytes at the least. The limit is informative, so every corpus file is under 4096 bytes.

## Frontmatter

- **It starts on the first line,** after the BOM if there is one, with a line that is `---`, and ends at the next line that is `---`.
  Spaces and tabs may follow `---` on either line.
  The closing line may end with LF, CRLF or the end of the file.
- **No closing line** is `malformed.unterminated_frontmatter`, an error.
- **No frontmatter:** a file under `.shipfr/` that doesn't start with `---` is `refused.no_frontmatter`, an error. (A mounted document may have no frontmatter.)
- **The body** is everything after the closing line.

## YAML

The frontmatter is YAML 1.2, read with the core schema, as plain data: strings, numbers, booleans, null, lists and mappings.

- **Tags:** a writer must not write YAML tags. A reader must read a tagged value as [tags](#tags) says.
- **No duplicate keys:** a mapping with the same key twice is `malformed.duplicate_key`, an error, naming the key.
- **Aliases are limited:** a reader may refuse frontmatter that expands many aliases. ShipFR allows 100 expansions and gives `malformed.yaml` beyond them.
- **A value can't contain itself:** an alias inside the value its own anchor names isn't plain data, so it is `malformed.yaml`, at the alias.
- **Nesting is limited:** a reader may refuse frontmatter whose mappings and lists are inside each other deeper than a limit it sets. ShipFR reads 100 levels, the frontmatter's own mapping included, and gives `malformed.yaml` beyond them, at the first value too deep.
- **Any other YAML error** is `malformed.yaml`, an error.
- **The frontmatter must be a mapping.** Anything else is `malformed.not_a_mapping`, an error. Empty frontmatter, or frontmatter of comments only, is an empty mapping.
- **Only top-level keys are the file's keys.** A `status` nested under `extensions` is not the issue's status.

A file with a `malformed.*` or `refused.no_frontmatter` error has no keys to check: those are its only diagnostics.

### Tags

A tag never runs code. What it gives depends on the tag:

- **The core schema's tags** (`!!str`, `!!int`, `!!float`, `!!bool`, `!!null`, `!!seq`, `!!map`) read as their type. A scalar whose text doesn't fit its tag, such as `!!float 3`, stays a string.
- **A tag the reader doesn't know,** such as `!js/function`, builds nothing. A scalar with one stays a string, even `!foo 2026` or `!foo true`. A list or mapping with one stays a list or mapping.
- **Five YAML 1.1 tags build values that are not plain data:** `!!timestamp` a date and time, `!!binary` bytes, `!!set` a set, `!!omap` an ordered mapping, and `!!pairs` a list of one-key mappings.
- **A tag on a kind of node it doesn't fit is ignored,** and the value reads as it would untagged: `!!set [a]` is a list, `!!omap {x: 1}` a mapping, `!!seq x` a string.
- **A tagged value that can't be built makes the whole file `malformed.yaml`,** an error, like any other YAML error. That is:
  `!!timestamp` on text that isn't, as a whole, a [YAML 1.1 timestamp](https://yaml.org/type/timestamp.html) (`!!timestamp nope`, `!!timestamp 2026-11-29xyz`; `!!timestamp 2026-1-1` is one);
  a `!!set` with a value that isn't null (`!!set {x: 1}`);
  an `!!omap` with the same key twice (`!!omap [x: 1, x: 2]`);
  and an `!!omap` or `!!pairs` item with more than one key (`!!pairs [{x: 1, y: 2}]`).

How the rules judge the values those five build, as ShipFR reads them:

| Where the value is | `!!timestamp`, `!!binary`, `!!set`, `!!omap` | `!!pairs` |
| --- | --- | --- |
| A key or list item that must be a string, boolean, number or list | What a value of another type gives for that key: `validation.wrong_type` for most, the key's own code for `documentation`, `repositories`, `workflow` and `rank` | The list it builds |
| A key or list item that must be a mapping | A mapping with no keys (`!!binary`: with the keys `0`, `1`, `2` and on), which that mapping's rule judges | The list it builds |
| An unknown key, or inside an extension namespace | Kept, not checked | Kept, not checked |

So `created_at: !!timestamp 2026-11-29T10:00:00Z` is `validation.wrong_type`, `estimate: !!omap [value: 3, unit: points]` is `validation.bad_value`, and `extensions: !!set {acme}` is valid, with no namespaces.

## Values

These rules, and the ones for [unknown keys](#unknown-keys-and-extensions), hold for every kind but import config files.
An import config is read only to run an import, which writes.
So any key it doesn't define, a required key that is missing, and any value of the wrong type or form, is the error `import.config_invalid`, naming the key, never a `validation.*` code or a note.
Its keys are on the [import config files](imports.md#keys) page.

- **A required key** must be present and not null. Otherwise it is `validation.missing_key`.
- **Omitted and null mean the same:** no value. `key: null`, `key: ~` and `key:` with nothing after it are null.
- **An empty list means the same as an omitted one,** for every optional list key.
- **A value of the wrong type** is `validation.wrong_type`, such as `title: 2026`, which YAML reads as a number.
  **A value of the right type outside its allowed values or form** is `validation.bad_value`.
  Both are errors, and both name the key.
- **Strings** may use any YAML style that reads as a string: plain, single-quoted, double-quoted, literal or folded.

| Type | Rule |
| --- | --- |
| Single line | A string with something other than whitespace in it, and no CR, LF, NEL, U+2028 or U+2029 |
| UID | A lowercase UUID in canonical form: 8, 4, 4, 4 and 12 hexadecimal digits (`0-9`, `a-f`) joined by `-`. Any version and variant is read; ShipFR writes UUIDv7 |
| Timestamp | `YYYY-MM-DDTHH:MM:SS`, then an optional `.` and digits, then `Z`: RFC 3339 in UTC, with an uppercase `T` and `Z`. The date is a real calendar day, the hour at most 23, the minutes and seconds at most 59. ShipFR writes whole seconds |
| Date | `YYYY-MM-DD`, a real calendar day |
| Boolean | YAML's `true` or `false` |
| Number | A YAML number. A key that needs an integer takes any number equal to one: `1.0` is `1` |

YAML 1.2's core schema reads `2026-12-15` as a string, so dates and timestamps may be plain. ShipFR writes them double-quoted, so tools that read YAML 1.1 see a string too.

## Unknown keys and extensions

- **ShipFR owns the top-level namespace.** A top-level key a kind neither defines nor reserves is unknown (in an import config file, `import.config_invalid`, as [values](#values) says).
  A reader must give it the note `metadata.unknown_key`, so a typo like `stauts` stays visible, and the file stays valid.
  A file with a newer `schema_version` gets no such note ([versioning](versioning.md)).
- **A reserved key** is kept for a later version: a reader gives it no meaning and no diagnostic.
- **Other tools' data goes under `extensions`:** a mapping of namespaces, each a lowercase letter, then lowercase letters, digits, `-` and `.` (`acme`, `com.example.sync`).
  A key that isn't one is `validation.bad_value`. `shipfr` is reserved: using it is `validation.bad_value`. A value that isn't a mapping is `validation.wrong_type`.
  A reader must not check or interpret what is inside a namespace.
- **The `backlog` namespace** is written by ShipFR's Backlog.md import and read back only by it. Everywhere else it is a namespace like any other.

## Writing a new file

A writer must write a new file as UTF-8 without a BOM, with LF line breaks: `---`, the keys, `---`, then the body, ending with a line break.

A new string value is plain when YAML reads it back as the same string and it is not one of YAML 1.1's booleans (`y`, `yes`, `n`, `no`, `on`, `off`, `true` and `false`, in any case); otherwise it is double-quoted.
ShipFR also double-quotes the UIDs, IDs, keys, names, titles, timestamps and dates it writes.

## Editing a file

An editor changes only the bytes of what it was asked to change. Every other byte must stay as it was: key order, comments, quoting, unknown keys, `extensions`, line breaks, the BOM and the body.
An editor never deletes or changes a line outside the value it edits.

A key's value is the text after `key:` on the key's line, or, for a block list or block mapping, its item lines.
Setting or clearing a key replaces that value and nothing else, and the key's own line stays.

- **Replacing a value** splices the new value in place of the old one, in the old one's quote style, keeping a comment after it. A plain value becomes double-quoted only when it wouldn't read back as written (the rule above).
- **Changing a block list** edits its item lines only: a kept item's line stays byte for byte, a removed item's line is deleted, and a new item is one line after the last item. A reorder moves an item's line to the end.
- **Clearing a value** writes `null` in place of it. For a block list or block mapping, `null` goes on the key's line and the item lines, which are the value, go.
  A comment line after the last item stays: it isn't part of the value.
- **Adding a key** the file lacks inserts one line, `key: value`, just before the closing `---`, with the file's line break.
- **Replacing the body** keeps every frontmatter byte; the new body's line breaks follow the file's.
- **When a change can't be made that way** (the value is an alias, has an anchor or a tag, is a single value over several lines, or is a list or mapping with a comment inside), an editor must not make it.
  A comment inside a list or mapping is one after `key:` on the key's line, on an item, or on a line between items: setting or clearing the key would drop or move it, so the edit is refused and the file is left as it is.

The corpus's edit cases give the exact bytes. The full rules, for lists, mappings and body lines, are ShipFR's [editing profile](../../packages/markdown/docs/editing-profile.md).

## The Markdown profile

A body is CommonMark with GitHub Flavored Markdown.
It is the person's text: a reader gives meaning only to the parts below, and an editor keeps everything else byte for byte.
A heading in the body of a file under `.shipfr/` is never its title.

### Fenced code

The rules below skip fenced code.
A fence opens at a line that starts with up to three spaces, then three or more backticks or tildes.
It closes at a line with up to three spaces, then at least as many of the same character, and nothing after them but spaces and tabs.
A fence never closed runs to the end of the body.

### Sections

A section starts at a line outside fenced code that starts with `## ` (two `#` and a space, at the start of the line).
It runs to the next level-1 or level-2 heading outside fenced code (a line with up to three spaces, then `#` or `##`, then a space, a tab or the end of the line), or to the end of the body.

Its name is the heading's text with closing `#`s and the spaces and tabs before them removed, then trimmed. Names compare ignoring case.
Only these names have a meaning; any other heading, `## Constructor` or `## __proto__` included, has none:

| Name | Holds |
| --- | --- |
| `Acceptance criteria` | The issue's acceptance criteria (below) |
| `Definition of Done` | The issue's Definition of Done items (below) |
| `Plan`, or `Implementation Plan` | The plan. When both are there, `Plan` is the plan |
| `Notes`, or `Implementation Notes` | Notes |
| `Summary`, or `Final Summary` | The final summary |

The second name of each pair is Backlog.md's, so imported issues keep their sections.
When a name appears twice, the first section is the one with meaning, except the criteria sections: items under every heading of the name count.

### Acceptance criteria and Definition of Done

An item is a line in one of those two sections, outside fenced code, that starts at the first column with `-`, `*` or `+`, a space, a box (`[ ]`, `[x]` or `[X]`), a space, then the text.

- **Its ID:** text starting with `AC-<n>` in Acceptance criteria, or `DOD-<n>` in Definition of Done (`<n>` a positive integer without leading zeros), then a space or `: `.
  The rest is the item's text. An item without one has no ID and still counts. The other section's prefix is text, not an ID.
- **Checked:** the box is `[x]` or `[X]`. Unchecked: `[ ]`.
- **Removed:** text wrapped in `~~`. A removed item keeps its ID and doesn't count.
- **Indented lines** under an item belong to it. Any other line ends it.
- **The text may be empty.**
- **Diagnostics:** an item without an ID is the note `criteria.missing_id`. An ID held by two items of one section is the warning `criteria.duplicate_id`, on the second.

A section's progress is its checked items out of its items, removed ones left out.
A task list anywhere else in the body is an ordinary list.

### The plan's revision

A plan has a revision, derived and never stored, that a review of the plan names ([ADR 0026](../adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)).
It is `sha256:` and the lowercase hexadecimal SHA-256 of the plan's text in UTF-8, where the text is:

1. the lines of the plan section after its heading, each without its line break (a CRLF is a line break);
2. without the lines at its start and end that are empty after removing whitespace (JavaScript's `String.prototype.trim`);
3. joined by LF, with no final line break.

A plan with no line left has no revision.

### Executions, links and images

- **Execution files** have entries in their bodies ([records of work](records.md#entries)).
- **Relative links and wiki links** to documents are on the [links](links.md#documents-and-body-links) page.
- **Image references** are resolved as relative links are, from the project root for an issue body.
