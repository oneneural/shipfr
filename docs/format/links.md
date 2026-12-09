# Links

Files link to each other by UID, and bodies link to documents by path or by wiki link.
A link that leads nowhere is a warning, never an error, so the file stays usable and the problem stays visible.
The errors on this page are about a link's form, or an issue that links to itself where that has no meaning.

## Link entries

`blocked_by`, `related` and `duplicate_of` hold link entries. An entry is one of:

- **a UID:** an issue of this project;
- **a mapping of exactly `project_uid` and `issue_uid`,** each a UID: an issue of the project `project_uid` names. Block or flow style, keys in any order.

A value of another type is `validation.wrong_type`; a string that is not a UID, or a mapping with a missing, extra or malformed key, is `validation.bad_value`.

### Entries for another project

- **A mapping whose `project_uid` is the descriptor's `uid`** means the same as the plain `issue_uid`.
- **Any other `project_uid` names another project,** a UID in the descriptor's `forked_from` included: that is the project the fork was made from.
- **The same issue twice,** in either form, counts once.
- **Whether an entry for another project resolves** depends on which projects a reader can read, so a reader of one project gives it no diagnostic.
  (Informative: ShipFR's `issue show` may warn `link.related_unresolved` or `link.duplicate_unresolved` when it can't reach the other project through the machine's registry. That is the tool's behaviour, not part of the format.)

## blocked_by

An issue's prerequisites: the issues it waits on. It is stored on the waiting issue only; the reverse ("blocks") is derived.

- **An entry naming the issue itself,** in either form or both, makes the file invalid: one `validation.bad_value` on `blocked_by`, however many entries do.
- **An entry of this project that names no issue file's `uid`** is `link.unresolved`, a warning. Invalid issue files count as issues.
- **Entries that lead back to an issue** (A waits on B, B waits on A) are `link.cycle`, a warning on every issue in the cycle.

Being blocked by a prerequisite is derived; it is not copied into `blocked`.

## parent_uid

The issue's parent: an issue of the same project, as a plain UID. Children are derived.

- **A `parent_uid` that names no issue** is `link.parent_unresolved`, a warning.
- **A chain of parents that comes back to an issue,** or a `parent_uid` naming the issue itself, is `link.parent_cycle`, a warning on every issue in the cycle.

A child of the full example's ATL-42:

<!-- fixture: cases/valid/full/project/.shipfr/issues/ATL-42.1-send-the-sign-in-code-by-email.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000421"
id: "ATL-42.1"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Send the sign-in code by email"
status: ready
created_at: "2026-12-03T16:00:00Z"
type: task
parent_uid: "019b3fa1-2ce8-7000-8000-000000000042"
---
````

## Planning links

Each is the UID of one record of this project, in its folder.

| Key | Names a file in | Names none |
| --- | --- | --- |
| `milestone_uid` | `milestones/` | `link.milestone_unresolved`, a warning |
| `epic_uid` | `epics/` | `link.epic_unresolved`, a warning |
| `cycle_uid` | `cycles/` | `link.cycle_unresolved`, a warning |
| `release_uid` | `releases/` | `link.release_unresolved`, a warning |

## related and duplicate_of

- **`related`** is a list of link entries: issues related to this one, in either direction. It is stored on one issue and shown on both. Order means nothing.
  An entry naming the issue itself is `validation.bad_value`, an error, as for `blocked_by`.
  An entry of this project that names no issue is `link.related_unresolved`, a warning.
- **`duplicate_of`** is one link entry: the issue this one duplicates.
  One of this project that names no issue is `link.duplicate_unresolved`, a warning.
  Entries that lead back to the issue, or one naming the issue itself, are `link.duplicate_cycle`, a warning.

An issue closed as a duplicate of ATL-42:

<!-- fixture: cases/valid/full/project/.shipfr/issues/ATL-43-sign-in-with-a-magic-link.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000043"
id: "ATL-43"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Sign in with a magic link"
status: canceled
created_at: "2026-11-29T10:06:00Z"
duplicate_of: "019b3fa1-2ce8-7000-8000-000000000042"
---
````

## Documents and body links

A document is a Markdown file (`.md` or `.markdown`) in one of the descriptor's mounts, not left out by the mount's exclusions, and readable as text.
Mounts and documents get their own page in the rest of the spec; until then, [ADR 0010](../adr/0010-documents-are-mounted-in-place-and-linked-by-path.md) and [ADR 0027](../adr/0027-connected-documents.md) hold their rules.

- **An issue's `documents`** is a list of paths from the project root, such as `docs/sign-in.md`.
  An entry resolves when it equals a document's path exactly, case included, after Unicode NFC normalization.
  Otherwise it is `link.document_unresolved`, a warning.
- **A relative link in a body** to a document is an inline link or a link reference definition (never one in code, in HTML, or an image) whose address, before any `?` or `#`, ends in `.md` or `.markdown` in any case.
  - It is resolved against the project root for an issue body, and against the document's folder for a document.
  - It is not a link to a document when the address has a scheme, starts with `/` or `\`, holds a `\` or a bad `%` escape, or climbs above the project root. Each segment is percent-decoded once, and the path is NFC.
  - A link to a section of the same page (`#install`) is none.
  - It resolves when the path is a document's. Otherwise it is `link.document_unresolved`, a warning, unless the path is a file of the project outside every mount, such as `../README.md`, which is no problem.

## Wiki links

A wiki link is `[[target]]`, `[[target#section]]` or `[[target|label]]`, wherever CommonMark reads text: never in a code span, fenced or indented code, HTML, an image (`![[x]]`) or a link's text. `\[[` is not one.
The target is trimmed and NFC. `[[#install]]`, a link to a section of the same page, is none.

A target resolves, in this order, to:

1. a document whose record ID it is; when several documents have that ID, it is ambiguous, and nothing later is tried;
2. a document whose path from the project root it is, exactly;
3. for a target without `/`, a document whose file name it is, with or without `.md` or `.markdown`, ignoring case and Unicode form; when several documents have that name, it is ambiguous.

A target that resolves to nothing is `link.document_unresolved`, and an ambiguous one is `link.document_ambiguous`. Both are warnings.

## Images

An image in a body, `![alt](path)`, names a file by a relative address, resolved as a relative link is.
Its rules are ShipFR's ([ADR 0010](../adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)), and no image problem is a diagnostic of the file.
