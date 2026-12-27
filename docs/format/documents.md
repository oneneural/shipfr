# Documents

A project's documents are Markdown files in the project's own folders, where they already are: the descriptor's `documentation` key mounts them.
A document's body and most of its frontmatter are the person's. The format gives rules only to its record and lifecycle keys, and every problem with one is a warning: **a document is always valid.**

## Mounts

Each item of the descriptor's `documentation` list is a mount: a mapping of `key`, `path`, and optionally `exclude`, `landing` and `editable` ([the descriptor](project.md#keys)).

| Key | Allowed values |
| --- | --- |
| `key` | 2 to 32 characters: a lowercase letter, then lowercase letters, digits and `-`. Unique among the mounts |
| `path` | A folder or one Markdown file, relative to the project root with `/` between segments, or `.` for the root itself. No absolute path, drive letter, `\`, `%`, control character, empty segment, `.` or `..` segment, and not under a [default exclusion](#what-a-mount-holds). Unique among the mounts |
| `exclude` | A list of patterns, relative to the mount, that leave paths out: `*` matches characters within one segment, `?` one character, and `**`, a whole segment, any number of segments. Case-sensitive, on NFC paths, with no negation |
| `landing` | A Markdown file of the mount, relative to the project root: the page a reader opens first |
| `editable` | `true` (the default) or `false`: whether ShipFR may write the mount's documents |

A mount that breaks a rule is `documentation.invalid_mount`, a warning on the descriptor, as [the descriptor](project.md#keys) page says: it is skipped, or kept read-only for a bad `editable`.

### What a mount holds

- **A document** is a file in a mount whose name ends in `.md` or `.markdown`, in any case, and that the mount's exclusions leave in.
- **Default exclusions,** for every mount: `.shipfr/`, any segment starting with `.` (`.git/` among them), and any `node_modules` segment.
- **A file under two mounts** belongs to the first.
- **A symbolic link** is followed only while it stays inside its mount, and never to a path the mount's exclusions leave out. One that leads out of the project is told by its text ([files](files.md#reading-a-file)), and what it leads to is never looked at.
- **Paths** are compared exactly, after Unicode NFC normalization; the path of a document is from the project root.

### What a reader skips

A listed Markdown name that isn't a document has no kind, and a reader that checks every file of a project leaves it out, with no diagnostic:

- **a file that isn't text:** not UTF-8, or holding a NUL byte;
- **a file over the reader's size limit** ([files](files.md#reading-a-file); ShipFR's is `limits.document_bytes`).

ShipFR's `doc list` names such a file as skipped, with its reason, so a person sees why it is missing. That is a listing's, not a file's.

### Warnings about the listing

These are about a mount, not a file, and no file gets them. ShipFR gives them when it lists documents (`doc list`, and some on `doc show` and `project show`); `shipfr project check` and the corpus don't:

| Code | Severity | Given when |
| --- | --- | --- |
| `documentation.missing` | warning | A mount's `path` is not a folder or a Markdown file of the project |
| `documentation.outside_root` | warning | A mount's `path` leads out of the project root through a symbolic link |
| `documentation.landing_unresolved` | warning | A mount's `landing` is not one of its documents |

## Frontmatter

A document may have no frontmatter. When it starts with a `---` line, the frontmatter is read as a `.shipfr/` file's is ([files](files.md#frontmatter)), with one difference:

- **Frontmatter that can't be read** (unterminated, not YAML, duplicate keys, nested too deep, not a mapping) is `document.malformed_frontmatter`, a warning with no key. The whole file is then the document's body, and it has no record or lifecycle keys.

The title a reader shows is the frontmatter's `title` when it is a single line, else the first level-1 heading outside code as plain text, else the file name without its extension. A `title` of another form is ignored, with no diagnostic.

## Record and lifecycle keys

Every key here is optional. A value of the wrong type or form is `document.bad_value`, a warning on that key, and the key is read as absent.
Any other key of a document's frontmatter is the person's, and gets no diagnostic.

<!-- keys: document -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `id` | no | string | A record ID: a series (a lowercase letter, then lowercase letters and digits), `-` and a positive number without leading zeros (`doc-1`, `decision-42`) | `document.bad_value` |
| `title` | no | string | Single line | Ignored, with no diagnostic |
| `date` | no | string | A date (`2026-12-03`) or an RFC 3339 timestamp, of a real calendar day | `document.bad_value` |
| `status` | no | string | Single line; a decision's is one of [four](#decisions) | `document.bad_value` |
| `superseded_by` | no | string | What replaces it: a record ID, or a document's path from the project root ending in `.md` or `.markdown`, with no empty, `.` or `..` segment | `document.bad_value`; one that names no document is `link.document_unresolved` |
| `type` | no | string | A lowercase slug of at most 40 characters: lowercase letters and digits, starting with a letter, in parts joined by `-` (`spec`, `runbook`) | `document.bad_value` |
| `owner` | no | string | Single line: who keeps it current | `document.bad_value` |
| `reviewed_at` | no | string | A date or an RFC 3339 timestamp, of a real calendar day | `document.bad_value` |
| `reviewed_revision` | no | string | `sha256:` and the 64 lowercase hexadecimal digits of the body's UTF-8 bytes when it was reviewed | `document.bad_value` |
| `archived_at` | no | string | A date or an RFC 3339 timestamp, of a real calendar day: when it was archived | `document.bad_value` |

- **A record:** a document whose `id` is a record ID can be named by it, in a wiki link (`[[decision-42]]`) or a `superseded_by`. Two or more documents of the project with one record ID are each `document.duplicate_id`, a warning on `id`; a lookup by that ID is then ambiguous.
- **Review state** is derived: current while `reviewed_revision` is the body's revision now, changed after. It is never a diagnostic.
- **Links in the body** follow the [links](links.md#documents-and-body-links) page, resolved from the document's folder: `link.document_unresolved` and `link.document_ambiguous` are warnings with no key.
- **Never stored:** a document has no `uid` and no `project_uid`. Its path is its identity.

A guide with a record ID and lifecycle keys:

<!-- fixture: cases/valid/planning/project/docs/guide.md -->
````markdown
---
id: doc-1
type: guide
owner: dana
reviewed_at: 2026-12-01
---

# Guide

How sign-in works. See [the decision](decisions/decision-1-use-email-codes.md).
````

## Decisions

A decision is a document whose `id` is in the series `decision` (`decision-<n>`).
It has a document's keys, and one rule more:

<!-- keys: decision -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `id` | no | string | `decision-` and a positive number without leading zeros | `document.bad_value` |
| `title` | no | string | Single line | Ignored, with no diagnostic |
| `date` | no | string | A date or an RFC 3339 timestamp, of a real calendar day: when it was decided | `document.bad_value` |
| `status` | no | string | `proposed`, `accepted`, `rejected` or `superseded` | `document.bad_value` |
| `superseded_by` | no | string | A record ID or a document path, as for any document | `document.bad_value`; one that names no document is `link.document_unresolved` |
| `type` | no | string | As for any document | `document.bad_value` |
| `owner` | no | string | As for any document | `document.bad_value` |
| `reviewed_at` | no | string | As for any document | `document.bad_value` |
| `reviewed_revision` | no | string | As for any document | `document.bad_value` |
| `archived_at` | no | string | As for any document | `document.bad_value` |

<!-- fixture: cases/valid/planning/project/docs/decisions/decision-1-use-email-codes.md -->
````markdown
---
id: decision-1
status: accepted
date: 2026-11-30
---

# Use email codes

Atlas signs people in with a code sent by email.
````

## Writing documents

A writer may create and edit documents as the person's files. An editor that changes a record or lifecycle key splices that value into the bytes and keeps every other byte ([files](files.md#editing-a-file)).
A document with no frontmatter may get a new block at its start, after any byte order mark, in the file's line break.
