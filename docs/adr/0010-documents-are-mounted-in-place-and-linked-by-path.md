# ADR 0010: Documents are mounted in place and linked by path

- **Status:** Accepted, 2026-12-03. Amended 2026-12-03 by SHIP-282.2 ([writable documents](#2026-12-03-writable-documents-record-ids-and-the-decisions-mount-ship-2822)) 2026-12-05 by SHIP-305.1 ([the last unmount removes the key](#2026-12-05-the-last-unmount-removes-the-key-and-issues-link-at-creation-ship-3051)), 2026-12-05 by SHIP-305.3 ([local images](#2026-12-05-local-images-in-documents-and-issue-bodies-ship-3053)) and 2026-12-06 by SHIP-330.1 ([documents link each other](#2026-12-06-documents-link-each-other-and-issue-bodies-link-documents-ship-3301)). Amended 2026-12-09 by ADR 0036 ([names Windows can't hold are refused](#2026-12-09-names-windows-cant-hold-are-refused-adr-0036)). Amended 2026-12-28 by SHIP-586 ([a mount's exclusions hold for every picture that leaves the project](#2026-12-28-a-mounts-exclusions-hold-for-every-picture-that-leaves-the-project-ship-586)).
- **Date:** 2026-12-02
- **Task:** SHIP-13.1 (the format for SHIP-28 and SHIP-30, the rules for SHIP-60), the Know slice (SHIP-13); SHIP-13.2 builds on it
- **Deciders:** the maintainers

## Summary

A project keeps its documentation where it already is. The project descriptor lists **mounts** under the `documentation` key that [ADR 0001](0001-file-format-v1.md) reserved: each names a folder or one Markdown file inside the project root. A **document** is a `.md` or `.markdown` file inside a mount; its identity is its path relative to the project root. An issue links to documents with the reserved `documents` key: a list of those paths, edited like labels. ShipFR never writes a document in M1, never copies or converts one, and never mounts anything on its own.

- **Mounts** are declared in `.shipfr/project.md` (decision-29), stay inside the project root (decision-30) and are read-only in M1.
- **Links** are stored on the issue only, as paths relative to the project root (decision-31). The reverse side, "linked issues" on a document, is derived in the index.
- **One set of path rules** serves the CLI, MCP, the HTTP API and the web app: relative, `/`-separated, NFC paths, refused before any file is touched when their form is unsafe, then resolved on disk and refused when they leave their mount.
- **Images** are not shown in M1: an image in a document renders as a chip with its alt text and path, as in issue bodies (decision-32). Since SHIP-305.3 a local image in a document or an issue body shows, by [these rules](#2026-12-05-local-images-in-documents-and-issue-bodies-ship-3053).
- **`schema_version` stays 1.**
- **Editing:** `documents` is written with today's editing profile. `doc mount` and `doc unmount` need one extension, whole-item edits of a list of mappings, which SHIP-13.2 builds ([editing](#editing-the-two-keys)).

## Context

Most projects already have documentation: a `docs/` folder, ADRs, specifications, a README. The Know slice (SHIP-13) links issues to it where it lives instead of copying it, so a person or an agent on an issue can read the spec it implements. ADR 0001 reserved two keys for this, `documentation` on the descriptor and `documents` on the issue, preserved and not interpreted in v1. Before any code reads a person's documents, this record fixes those keys, what counts as a document, and the path rules every client shares, so the CLI, MCP and the web never disagree about what a path means or what it may reach.

The maintainers settled the substance on 2026-12-02 (decision-29 to decision-32): the mount is declared in the project file, it stays inside the project root, issues link through a list of paths, and documents show no images in M1. The product brief describes a mount as a stable key, an allowed root, a read and write policy, patterns and exclusions, and an optional landing page (brief section 11.2), and its descriptor example lists mounts as mappings (section 10.3). The design guide's document page (wireframe 04) shows a mounted-files tree holding a `docs` folder and a root `README.md`, the stored path, a preview and the linked issues.

ADR 0008 makes the registered checkout's `.shipfr/` the one live queue for every Git worktree of a project. Documents follow the same checkout.

## Decision

### Terms

| Term | Meaning |
| --- | --- |
| Project root | The folder that holds `.shipfr/`. With Git, the registered checkout's ([ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)), from whichever worktree a command runs |
| Mount | One entry of the descriptor's `documentation` list: a folder, the project root itself (`.`) or one Markdown file inside the project root |
| Document | A Markdown file inside a mount that no exclusion matches |
| Document path | A document's path relative to the project root, with `/` separators, in Unicode NFC: `docs/import/recovery.md`. It is the document's identity |

### The descriptor's `documentation` key

A list of mounts. Each mount is a mapping:

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `key` | yes | 2 to 32 characters: a lowercase letter, then lowercase letters, digits and hyphens (`docs`, `adr`, `specs-v2`). Unique within the project. It names the mount in commands (`shipfr doc unmount docs`) and never changes |
| `path` | yes | A path relative to the project root that follows the [path rules](#path-rules): a folder, `.` for the project root itself, or one `.md` or `.markdown` file |
| `exclude` | no | A list of [exclusion patterns](#exclusions), relative to the mount |
| `landing` | no | A document path relative to the mount (`README.md`, `guide/index.md`): the page the web app opens first for this mount. For a file mount it is not used |

```yaml
documentation:
  - key: docs
    path: docs
    exclude:
      - drafts
      - "**/*.tmp.md"
    landing: README.md
  - key: readme
    path: README.md
```

- **Read-only in M1.** ShipFR never writes a file inside a mount. The brief's read and write policy (`editable`, section 10.3) stays reserved inside a mount for document editing (SHIP-117, M3). Until then every mount is read-only, whatever it says.
- **Unknown keys inside a mount**, `editable` included, are preserved byte for byte and reported as a note, `metadata.unknown_key`, as at the top level.
- **Overlapping mounts**, where one mount's path is inside another's, are refused by `doc mount`. In a hand-written descriptor they are a warning, and a document under both is listed once, under the first mount that holds it; its identity is its path either way.
- **No mount, no documents.** A project without `documentation`, or with an empty list, has no documents. ShipFR never mounts `docs/` or anything else by convention (decision-29).

### The issue's `documents` key

A list of document paths, each relative to the project root, never to the issue file:

```yaml
documents:
  - docs/import/recovery.md
  - README.md
```

- **Stored on the issue only.** Linking never touches the document. A document's linked issues are derived from every issue's `documents` in the index (SHIP-13.3 and SHIP-13.4), so deleting and rebuilding the index restores them.
- **Edited like labels:** `shipfr issue edit --add-doc <path> --remove-doc <path>` and MCP `issue_edit` replace the list as one source-preserving, revision-checked write (SHIP-13.4). ShipFR stores the [listed spelling](#case-and-unicode) of each path, and refuses to add a path that is not a document (`not_found.document`).
- **A link may outlive its document.** A hand-written entry, or one whose document was renamed, deleted or unmounted later, is a warning on the issue, `link.document_unresolved`; the issue stays readable and writable. Renaming a document with its links updated is SHIP-163 (M4).
- **Same project only.** A link reaches documents of the issue's own project. A separate documentation repository is registered as its own project (decision-30); links across projects wait for M4.

### What a document is

- **A `.md` or `.markdown` file**, extension compared without case, inside a mount, matched by no exclusion and no larger than the size limit SHIP-13.2 sets. Every other file in a mount is ignored. Folders are listed only for the documents they hold.
- **Frontmatter is optional.** A file without it is an ordinary document with no diagnostics. A file whose frontmatter can't be read (unterminated, invalid YAML, a duplicate key) is still a document: its text is shown, its frontmatter is not used, and it carries the warning `document.malformed_frontmatter`. ShipFR never requires, adds or "fixes" a document's frontmatter.
- **Its title** is the first of: the frontmatter `title`, when it is a non-empty single-line string; the first level-one heading (ATX `# ` or setext `===`) outside code blocks and frontmatter, as plain text; the file name without its extension.
- **Its identity is its document path.** Moving or renaming the file makes it another document. No UID is added to a person's files.
- **Never written in M1.** Reading a document, listing a mount or following a link changes no byte, modification time or folder entry (checked in SHIP-13.2's tests, as for issues).
- **Rendering** follows the issue-body rules: no raw HTML, links only to `http`, `https`, `mailto` and other mounted documents, and images as chips (decision-32). SHIP-13.5 owns the details.

### Path rules

Every path ShipFR reads from a file (a mount's `path` and `landing`, an issue's `documents`) or from a client (a CLI argument, an MCP tool argument, an HTTP route, a web URL) goes through the same two steps in core. Nothing is read before both pass.

**1. Its form, checked without touching the disk.** The path must be a non-empty string of `/`-separated segments. ShipFR refuses:

| Refused | Examples |
| --- | --- |
| An absolute path | `/etc/passwd`, `/Users/dana/notes.md` |
| A drive letter or UNC prefix | `C:notes.md`, `C:/docs/a.md`, `//server/share/a.md` |
| A backslash anywhere | `docs\a.md`, `docs\..\x.md` |
| A `..` or `.` segment (except a mount's `path` that is exactly `.`) | `../x.md`, `docs/../../x.md`, `./docs/a.md` |
| An empty segment, or a leading or trailing `/` | `docs//a.md`, `docs/` |
| A `%` character | `docs/%2e%2e/x.md`, `%2Fetc` |
| A NUL, control character or line break | `docs/a\u0000.md` |

The path is normalized to NFC first and never refused for its normalization: `docs/cafe\u0301.md` (NFD) is `docs/café.md`. A percent sign is refused outright rather than decoded: a file whose name contains `%` can't be mounted or linked in M1. Web URLs carry a document path as a URL-encoded value; the web app and the HTTP API decode it exactly once and pass the decoded path to these rules, so `%252e%252e` arrives as `%2e%2e` and is refused.

**2. Its place on disk.** The project root is taken as a real path. The path is joined to it (to the mount, for `landing` and exclusions) and resolved with `realpath`, following every symbolic link:

- **A mount must stay inside the project root.** A mount whose real path leaves the root through a symbolic link is skipped with the warning `documentation.outside_root`, and `doc mount` refuses it.
- **A mount can't sit where the default exclusions point:** a mount path inside `.shipfr/`, a hidden folder or `node_modules` is `documentation.invalid_mount`, and `doc mount` refuses it.
- **A document must stay inside its mount.** A link inside a mount that points outside it, to another mount, to `.shipfr/` or anywhere else, is not followed: the file is not a document, it is not listed, and a read or link of it is `not_found.document`. A link that stays inside the mount is followed, and the document's path is the path it was reached by.
- **A missing mount path** is the warning `documentation.missing`; the mount lists nothing and comes back when the path does.
- **Reads go through the resolved path only,** and refuse anything that is not a regular file. ShipFR never serves a file by a path it hasn't passed through both steps: there is no general file route in the service (SHIP-60).

### Exclusions

A file is excluded, and so not a document, when any of these matches its path relative to its mount:

- **The defaults:** `.shipfr/` and everything under it, any segment starting with `.` (hidden files and folders, `.git/` included), and any `node_modules` segment. They apply to every mount and can't be turned off in M1.
- **The mount's `exclude` patterns.** A pattern is a `/`-separated path relative to the mount, following the form rules above, in which `*` matches any characters within one segment, `?` one character within a segment, and `**` as a whole segment any number of segments. A pattern without a wildcard excludes that file or folder and everything under it (`drafts` excludes `drafts/a.md`). Matching is case-sensitive, on NFC paths. There is no negation (`!`).
- **`.gitignore` is not read.** ShipFR works without Git (SHIP-109), and what a repository ignores is not always what its documentation leaves out. A mount's own exclusions say it.

Core matches patterns itself, in plain TypeScript, because it imports nothing from `node:*`.

### Case and Unicode

macOS volumes are usually case-insensitive and normalization-insensitive (APFS), while Linux volumes are neither. One project, committed from a Mac and checked out on Linux, must mean the same thing on both.

- **Listed paths:** a document's path is built from the names the directory listing returns, normalized to NFC. That is the **listed spelling**: the one ShipFR shows, stores and indexes.
- **Stored links match exactly.** An entry in `documents` resolves only when its NFC form equals a listed path, character for character, case included. A hand-written link that differs only in case is `link.document_unresolved`, with a hint naming the listed path, on every platform. So a link that works on a Mac works on Linux.
- **Given paths are found, then answered in the listed spelling.** A path a person types (`shipfr doc show docs/Readme.md`, `--add-doc`) is normalized to NFC and resolved on disk; where the volume finds it under another case or normalization, ShipFR answers with, and stores, the listed spelling. On a case-sensitive volume the same path is simply not found.
- **Two names that differ only in case** on a case-sensitive volume are two documents.
- Windows is not tested in M1 (doc-3). [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) claims Windows from 0.13.0-beta.2.

### Diagnostics and errors

Proposed names, in the style of ADR 0001; SHIP-13.2 adds them to `@shipfr/contracts`, where they become final.

**Diagnostics on files** (shown by `project show`, `issue show` and `doc show`, never blocking a read):

| Code | Severity | On | When |
| --- | --- | --- | --- |
| `link.document_unresolved` | warning | issue | A `documents` entry is not a document: its form is refused, it matches no listed path (missing, case differs, unmounted), it is excluded, not Markdown, or outside its mount. The message says which, and names the listed path when only the case differs |
| `documentation.invalid_mount` | warning | descriptor | A mount that is not a mapping, has a missing or malformed `key` or `path`, a refused path form, a key or path used by an earlier mount, or a path inside an earlier mount; or `exclude` that is not a list of patterns. The mount is skipped (or, for an overlap, lists only what the earlier mount doesn't) |
| `documentation.outside_root` | warning | descriptor | A mount's real path leaves the project root. The mount is skipped |
| `documentation.missing` | warning | descriptor | A mount's path doesn't exist, or is a file that isn't Markdown. The mount lists nothing |
| `documentation.landing_unresolved` | warning | descriptor | A mount's `landing` is not a document of that mount. It is ignored |
| `document.malformed_frontmatter` | warning | document | The frontmatter can't be read; the text is still shown |
| `metadata.unknown_key` | note | descriptor | A key inside a mount that this record doesn't define (`editable` included). As in ADR 0001 |
| `validation.wrong_type` | error | issue | `documents` is not a list of strings. As for `labels` in ADR 0001: that issue is invalid until fixed by hand |

**Errors from operations:**

| Code | Category | When |
| --- | --- | --- |
| `not_found.document` | `not_found` | A document read (`doc show`, MCP `doc_show`, the HTTP route, a web URL) or a link target (`--add-doc`) is not a document, whatever the reason. `details.path` is the path as given and `details.reason` one of `path_form`, `outside_root`, `outside_mount`, `excluded`, `not_markdown`, `missing`, `too_large`. One code, so every client refuses alike and a client never branches on why |
| `not_found.mount` | `not_found` | `doc unmount` names no mount |
| `conflict.mount_exists` | `conflict` | `doc mount` with a key or path already mounted, or a path inside or around an existing mount. `details`: the existing mount's `key` and `path` |
| `invalid_input` | `invalid_argument` | `doc mount` with a malformed key or exclusion pattern, a refused path form, a path that leaves the project root, a path that doesn't exist, or a file that isn't Markdown. `details.reason` says which |
| `edit.refused` | `validation_failed` | `doc mount` or `doc unmount` on a descriptor whose `documentation` ShipFR can't splice ([editing](#editing-the-two-keys)), as for any other refused edit |

### Why mount and link problems are warnings

ADR 0001's default is that a value breaking a rule makes its file invalid: an error, and ShipFR then refuses to write that file. For these two keys, rule breaks inside the value are warnings instead, and only an issue's `documents` that is not a list of strings stays an error.

- **An invalid descriptor freezes the whole project.** Every write in a project checks the descriptor, and an invalid one refuses them all (`validation.failed`, [validation](../../packages/core/docs/validation.md)). A typo in one mount path would then stop every agent from claiming or editing any issue. Documentation is optional context; it shouldn't be able to stop the issue queue. So every problem in `documentation`, its shape included, is a warning: a bad mount is skipped, a `documentation` that is not a list mounts nothing, and the project works on.
- **A link is a pointer to a file ShipFR doesn't own.** Its target can disappear without anyone editing the issue (a rename, a deleted file, an unmounted folder, another branch), so an unresolved link has to be a warning anyway, as `link.unresolved` is for `blocked_by`. A link whose form is refused (`../x.md`) can never resolve either; treating it the same way keeps one rule, and the issue stays editable so the link can be fixed with ShipFR itself.
- **A wrong shape of `documents` stays an error,** as for `labels`: it is a typing mistake in the issue's own data, it blocks only that issue, and ShipFR can't splice a list edit into it.

### `schema_version` stays 1

ADR 0001 lets a later version give meaning to a reserved key without a new `schema_version` when a v1 reader that ignores the key can't misread or damage the file. Both keys meet it: every ShipFR so far reserves `documentation` and `documents`, preserves them byte for byte through every edit, and reports nothing about them. An older ShipFR on a project with mounts and links shows no documents and never touches them, and a newer one reads files an older one wrote unchanged. No file needs a migration.

### Editing the two keys

Both keys are written only by splicing the original bytes, under the project lock with the revision checked, as every edit is ([editing profile](../../packages/markdown/docs/editing-profile.md)).

**`documents` needs nothing new.** It is a list of strings, edited exactly as `labels` ([prototype](#prototype), cases 1 to 5): inserted as one flow line when missing, kept items untouched, a new item one line after the last, a removed item's line deleted, `null` when the last one goes, and `refused.value_comment` for a comment inside the list. Core passes paths in NFC; the splice writes them as given.

**`documentation` needs one extension, which SHIP-13.2 builds and golden-tests.** Today a list of mappings can't be written (`invalid_input`), and any edit of an existing one, even a clear, is `refused.value_shape` (cases 6, 9 and 10); an edit of another key keeps it byte for byte (case 7). The extension is **whole-item edits of a block list of block mappings**:

- **Append an item.** A new mount is written as a block mapping after the last item's last line, with the first item's dash indentation and its entries' indentation, and the newline of the last line. Its entries are in the order `key`, `path`, `exclude`, `landing`; `exclude` is a nested block list (`exclude:` then one `- pattern` line per pattern). Scalars follow today's quoting rule: plain when they read back as the same string and are not a YAML 1.1 boolean, otherwise double-quoted (a pattern starting with `*` is quoted).
- **Insert the list.** When `documentation` is missing, the block (`documentation:` and the item's lines) goes just before the closing `---`; when it reads as null (`null`, `~`, no value), the item's lines go after the key's line, in place of the null, and a trailing comment on the key's line stays.
- **Delete an item.** A mount is removed by deleting its item's lines, from its `- ` line to the line before the next item (or the end of the list). Removing the last mount writes `null` in place of the whole value, as clearing a list does today. Other items stay byte for byte.
- **Never edit inside an item** in M1. Changing a mount's exclusions or landing page is an unmount and a mount, or a hand edit.
- **Refused as today:** a flow list or flow-mapping item (`refused.value_shape`), a comment anywhere inside the value (`refused.value_comment`), an anchor, alias or tag (`refused.value_anchor`, `refused.value_alias`, `refused.value_tag`), a block scalar (`refused.value_multiline`). Each is `edit.refused` with the diagnostic and a hint to edit the descriptor by hand.
- **Read back** as every edit is: the result must parse, every other key must keep its data, and `documentation` must equal the old list plus the new item, or minus the removed one; otherwise `refused.unsafe_edit` and nothing is written.

### Examples

A descriptor with two mounts:

```markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000001"
key: "ATL"
name: "Atlas"
documentation:
  - key: docs
    path: docs
    exclude:
      - drafts
    landing: README.md
  - key: readme
    path: README.md
---

Atlas plans trips for small groups.
```

An issue linking two documents:

```markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000012"
id: "ATL-12"
project_uid: "019b3fa1-2ce8-7000-8000-000000000001"
title: "Recover interrupted imports"
status: in_progress
created_at: "2026-12-02T10:00:00Z"
documents:
  - docs/import/recovery.md
  - README.md
---
```

`docs/import/recovery.md`, a document without frontmatter, titled "Import recovery" by its first heading, with document path `docs/import/recovery.md`:

```markdown
# Import recovery

An interrupted Backlog.md import can leave a project partly populated.
```

## Prototype

Run on 2026-12-02 on Node 26.13.1, from a new `mktemp -d` folder with `HOME` set to it, then removed. A scratch script imported `editSource`, `parseSource` and `revisionOf` from `packages/markdown/src` at main `df08514` (no product code changed) and edited files held in memory.

| Case | Input | Result |
| --- | --- | --- |
| 1 | An issue without `documents`; set `[docs/adr/0003-service.md]` | `inserted`: one line, `documents: [docs/adr/0003-service.md]`, before the closing `---` |
| 2 | A CRLF issue with a block list (`docs/a.md`, `"docs/b.md"`); add `docs/café.md` (given in NFD) | `replaced`: one new `  - docs/café.md` line with CRLF; the two old lines, the quotes on `"docs/b.md"` included, unchanged |
| 3 | The same; keep only `docs/b.md` | The `docs/a.md` line deleted; `  - "docs/b.md"` unchanged |
| 4 | The same; clear | `documents: null` |
| 5 | `documents` with `- docs/a.md # the spec`; add one | `refused.value_comment` |
| 6 | A descriptor without `documentation`; set a list of one mapping | `invalid_input`: a list must hold strings |
| 7 | A descriptor with a block `documentation` (one mount with `exclude` and `landing`) and a comment after it; edit `name` | `replaced` `name` only; `documentation` and the comment byte for byte |
| 8 | `parseSource` on the same | `[{"key":"docs","path":"docs","exclude":["drafts"],"landing":"README.md"}]` |
| 9 | The same; set `documentation` to a string list | `refused.value_shape` |
| 10 | The same; clear `documentation` | `refused.value_shape` |

Case 2 also shows that the splice writes a path as given, so core normalizes to NFC before it edits.

## Alternatives considered

| Topic | Option | Trade-off | Outcome |
| --- | --- | --- | --- |
| Where mounts are declared | **The descriptor's `documentation` key** | Travels with the repository; mounting changes a tracked file | **Chosen** (decision-29) |
| | The machine-local registry | No project file changes, but every machine and checkout mounts again | Rejected (decision-29) |
| | `docs/` by convention | No setup, but auto-ingests, against the brief | Rejected (decision-29) |
| Where a mount may point | **Inside the project root** | One boundary, portable relative paths | **Chosen** (decision-30) |
| | Relative paths leaving the root (`../knowledge`) | Works only where checkouts sit side by side; harder to prove | Rejected (decision-30) |
| | Any absolute path | Machine-specific; the largest boundary | Rejected (decision-30) |
| How an issue links | **A `documents` list of paths on the issue** | Plain and one-sided; a rename breaks the link until M4 | **Chosen** (decision-31) |
| | Markdown links in the body | No new key, but a mention and an attachment look alike, and editing means rewriting the body | Rejected (decision-31) |
| | Links only in the data folder | A hidden source of truth (doc-3's anti-goal) | Rejected (decision-31) |
| Images | **A chip with alt text and path** | No file-serving route; docs with diagrams look incomplete until M3 | **Chosen** (decision-32) |
| | Local images through a bounded route | Docs look right; one more route to defend | Rejected for M1 (decision-32); **chosen** 2026-12-05 (SHIP-305.3, [below](#2026-12-05-local-images-in-documents-and-issue-bodies-ship-3053)) |
| Shape of `documentation` | **A list of mount mappings** | One place per mount, the brief's shape; needs whole-item edits | **Chosen** (SHIP-13.1 review, 1-A) |
| | A mapping keyed by mount key | YAML rejects duplicate keys for free; the same edit extension, a less familiar shape | Rejected |
| | A list of path strings | Editable today, but exclusions and landing need another key later | Rejected |
| What a mount is | **A folder, `.` or one Markdown file** | Wireframe 04's `docs` and `README.md` are two mounts | **Chosen** (2-A) |
| | Folders only | A root README means mounting `.`, every Markdown file of the repository | Rejected |
| Rule breaks in the two keys | **Warnings; only a wrong `documents` shape is an error** | Docs can't freeze the issue queue | **Chosen** (3-A, [why](#why-mount-and-link-problems-are-warnings)) |
| | Errors, ADR 0001's default | One typo in a mount stops every write in the project | Rejected |
| Case and Unicode | **NFC listed spelling, exact matching** | Same meaning on macOS and Linux; a wrong-case link warns | **Chosen** (4-A) |
| | Case-insensitive where the volume is | Works on a Mac, breaks on Linux and in CI | Rejected |
| Refused document paths | **One `not_found.document` with a reason** | Every client refuses alike | **Chosen** (5-A) |
| | One code per reason | Seven codes for one outcome, in every client | Rejected |
| Exclusions | **Defaults plus simple patterns, no `.gitignore`** | Small, testable, works without Git; no re-includes | **Chosen** (6-A) |
| | `.gitignore` syntax and files | A parser to own, and Git's ignore rules aren't documentation's | Rejected |
| Worktrees | **Documents from the registered checkout** | One answer for every client; feature-branch docs appear after merge | **Chosen** (7-A, [ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)) |
| | Documents from the calling worktree | Clients disagree on a path's text; one index per worktree | Rejected |
| Document identity | **The path** | No change to people's files; a rename is a new document | **Chosen** |
| | A UID in each document's frontmatter | Survives renames, but ShipFR would write every document | Rejected |

## Consequences

What a user will notice:

- **Renaming or moving a document breaks the issues' links to it** until rename with link updates arrives (SHIP-163, M4). ShipFR shows each broken link as a warning on the issue, and the issue keeps working.
- **Documents show the home branch's version.** Every client reads documents from the registered checkout (ADR 0008), so a document changed in a feature worktree appears in ShipFR once it is merged and the registered checkout has it. An agent can't preview its own branch's document edit through ShipFR in M1.
- **A link's case must match the file's.** `docs/Readme.md` does not link `docs/README.md`, even on a Mac where the file opens either way; the warning names the right spelling. Links made with `--add-doc` always get it right.
- **Mounting changes `.shipfr/project.md`,** a tracked file: one splice, committed like any other edit.
- **Nothing is mounted until someone mounts it,** and images in documents show as chips until M3.

For the next tasks:

- **SHIP-13.2** adds the codes to `contracts`, the path rules and exclusion matching to core, the whole-item extension to `@shipfr/markdown` with golden tests, `doc mount`, `doc unmount`, `doc list` and `doc show` with MCP and HTTP, the boundary test suite, and the document size limit.
- **SHIP-13.3** indexes documents by document path; watching mount folders, with the default exclusions kept out of the watcher, moved to **SHIP-13.12** (ADR 0006's section of 2026-12-03).
- **SHIP-13.4** writes `documents` with today's profile and derives linked issues in the index. Built 2026-12-03: `issue edit --add-doc`, `--remove-doc` and `--clear documents` (MCP `add_documents`, `remove_documents`, `documents`) resolve each new path with `doc show`'s rules under the project lock and store the listed spelling; `issue show` lists each link with its title or why it doesn't resolve (`link.document_unresolved`, only there, not in `issue list`); `doc show` lists `linked_issues` from the index's `links` table (schema 2, ADR 0011), trusted only where an issue file's stamp still matches and read from the files otherwise, so it is always current, needs no watcher, survives deleting the index, and writes nothing.
- **SHIP-13.5** renders documents with the issue-body rules, routes web URLs through the same path rules, and shows the mounts' tree and landing pages. Built 2026-12-03: the web app's Docs view (`/projects/<ref>/docs/<stored path>`) shows the mounted-files tree and a document with its path, its text rendered with the issue-body rules plus fenced code highlighted from a pinned set of languages, its frontmatter, and its linked issues; the issue page lists its linked docs. A URL's path goes to `showDoc` as it is, so the same rules refuse it and nothing is read; a relative link in a document opens another document in the app only when it resolves to a listed one. With no document named, the first mount's landing page opens, else its README or index ([apps/web](../../apps/web/docs/structure.md#docs)).
- **Limits accepted for M1:** documents are read-only; a file name containing `%` can't be mounted or linked; links stay within one project; Windows paths are refused, not supported, and Windows is untested. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) claims Windows from 0.13.0-beta.2.

## 2026-12-03: Writable documents, record IDs and the decisions mount (SHIP-282.2)

[ADR 0017](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md) (M2.1) changes two rules of this record and keeps the rest:

- **Documents are writable.** "Read-only in M1" and "never written in M1" end with M2.1. ShipFR creates documents and updates their body or one frontmatter key at a time: `doc create` and `doc update`, from the CLI, MCP and HTTP. It writes inside a mount, under these path rules, the project lock and the write journal, through a temporary file and a rename, guarded by the revision read before (`conflict.stale_revision`). There is no delete or move. A mount is writable unless it says `editable: false`, the key this record reserved. ShipFR still never adds or fixes frontmatter on a document it did not create.
- **Documents may have a record ID.** A well-formed frontmatter `id` (`decision-42`, `doc-1`) gives a lookup (`doc show decision-42`), filters by series and status, and numbering by `doc create --series`. Decisions are such documents in a `decisions` mount, with `date`, `status` and `superseded_by`. A document's identity is still its path; a duplicate record ID is the warning `document.duplicate_id`.
- Mounts stay inside the project root (decision-30): the product repository's ADRs are referenced by repository and path, not mounted (decision-43, 2-A).

## 2026-12-05: The last unmount removes the key, and issues link at creation (SHIP-305.1)

Two changes keep this record's decision and its file format: no key or value changes meaning, and a v1 reader reads every file the same.

- **Removing the last mount removes `documentation`.** [Editing](#editing-the-two-keys) said the last unmount writes `null` in place of the whole value. Now its key's lines go with it: the key's own line and every item's line, nothing else, so a project that never had the key gets back the descriptor it had before the mount, byte for byte. A comment inside the value is still refused (`refused.value_comment`), so none is lost; a comment line above the key or after the list stays. The read back checks that the key is gone and every other key and the body are unchanged. A `documentation: null` an earlier ShipFR wrote stays as it is, read as no mounts. The goldens are `test/fixtures/documentation/*-remove-key.expected.md` in `@shipfr/markdown` ([editing profile](../../packages/markdown/docs/editing-profile.md#lists-of-mappings)). ADR 0016's `repositories` keeps `null` when its last binding goes.
- **An issue links documents when it is created.** `issue create --add-doc` and `documents` in `issue create --input`, MCP `issue_create` and the HTTP API resolve each path under the project lock as `issue edit --add-doc` does, before the file is created: a path that is not a document is `not_found.document` with the reason, and no file is written. The new file holds `documents` as a block list after the other keys, as this record's example shows.
- **MCP mounts and unmounts.** `doc_mount` and `doc_unmount` take `doc mount`'s and `doc unmount`'s arguments and answer their envelopes.

## 2026-12-05: Local images in documents and issue bodies (SHIP-305.3)

A local image in a mounted document or an issue body shows in the web app (SHIP-120), replacing decision-32's M1 rule that every image is a chip. It follows this record's path rules and adds a read, never a write. Answers 1-A, 2-A, 3-A and 4-A on SHIP-305.3 (2026-12-05): no SVG, 10 MiB, issue images in the project root outside the default exclusions, and other bodies keep their chips.

- **Resolved as a link is.** The address as written (`./img/flow.png`) is resolved against the document's folder, or for an issue body against the project root, as the web resolves a document's links: an address with a scheme, `/` or `\` first, or a backslash is refused (`path_form`; `http` and `https` are `remote`, never fetched); the `?` and `#` part is dropped; each segment is decoded once (a malformed escape, or an escaped `/` or `\`, is `path_form`); `.` is skipped and `..` climbs, never above the root (`outside_root`). The result then passes [step 1](#path-rules) (no `%`, control character or empty segment left).
- **Bounded by the mount.** A document's image must be inside the document's own mount (the one that holds the document), not matched by its exclusions or the defaults; a file mount holds no image (`outside_mount`). An issue body's image must be inside the project root, outside the default exclusions (`.shipfr/`, hidden folders, `node_modules`: `excluded`). [Step 2](#path-rules) then finds and reads it with the same store reads as a document (`locateDocument`, `readDocument`): every segment matched in its folder's listing, `realpath` checked against the mount (a symbolic link out of it is `outside_mount`, or `outside_root` for an issue body), a link to an excluded file refused, a regular file only, opened without following a link that appeared since.
- **Images only, by their bytes.** Only a file named `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp` (any case) is opened at all; an `.svg` is `svg` and any other name `not_image`, without opening the file. Its type is read from its bytes: PNG (signature and IHDR), JPEG (the first frame header), GIF (87a or 89a) or WebP (VP8, VP8L or VP8X), with its width and height; anything else, such as HTML named `.png`, is `not_image`. SVG text is `svg` and a Git LFS pointer file is `lfs_pointer`, its hint `git lfs pull`. The answer's type is the bytes', never the name's.
- **SVG is not shown.** Inside an `<img>` it can't run script, but served from the app's origin it could if opened as a page, and its size needs an XML read. It may come later, served with a sandboxing policy.
- **Limits.** At most `MAX_IMAGE_BYTES`, 10 MiB, checked from the size on disk before reading and again on the bytes; at most `MAX_IMAGE_SIDE`, 16384 px a side, so a small file can't make the browser decode a huge picture. Both are `too_large`. Larger media belongs in Git LFS ([the guide](https://shipfr.dev/docs/docs-and-decisions/#images-in-docs-and-issues)).
- **One error.** `not_found.image` (404), with `details.path` (the address as given), `details.resolved` (the project path, once there is one) and `details.reason`: `path_form`, `remote`, `outside_root`, `outside_mount`, `excluded`, `missing`, `not_image`, `svg`, `lfs_pointer` or `too_large`. A `document` that is not one is `not_found.document`, as for `doc show`.
- **Two reads in the service.** `showImage` (`POST /v1/showImage`, `ShowImageInput { scope, src, document? }`) answers `ImageShow`: the listed path, mount, type, size and pixel size, so the web reserves the image's box before its bytes load. `GET /v1/image?project=&src=[&document=]` answers the bytes from core's `readImage` (an `ImageReader` beside `ShipfrApi`, whose answers are JSON), typed as core read them, with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer` and `Cache-Control: no-store`; a refusal is its `Outcome` as JSON. Both pass the Host, Origin and token or session checks, and a signed-in browser may call both ([ADR 0020](0020-browser-writes.md)). Nothing is written and nothing reaches the network.
- **In the web app.** The document page and the issue's page and pane show local images, fitting the text column at their aspect ratio, with their alt text; a refusal, a remote or `data:` address, or bytes that then fail to load show a chip that says why, with the path. Comments, milestone bodies and the project overview keep the chip for every image. An image changed on disk shows the next time its page reads the document or issue: image files are not watched.

## 2026-12-06: Documents link each other, and issue bodies link documents (SHIP-330.1)

[ADR 0027](0027-connected-documents.md) adds links written in bodies to this record's `documents` list. A relative Markdown link to a `.md` or `.markdown` file in a document (resolved against its folder) or in an issue body (against the project root, as images are) links that path. `doc show` gives `linked_documents`, the other documents whose body links it, beside `linked_issues`, which now also lists the issues whose body links it. Both are derived from the files as `linked_issues` always was: nothing is written to a document, and `documents` stays the issue's only stored link.

## 2026-12-09: Names Windows can't hold are refused (ADR 0036)

The [path rules](#path-rules) hold on every system: a path in a project file keeps `/` and refuses `\`, drive letters and UNC prefixes, Windows included. Making a file or folder whose name Windows can't hold (`CON`, `NUL`, `COM1` and the other device names, a trailing dot or space, `<>:"|?*`) is refused on every system, so a project stays usable on Windows. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#names-windows-refuses-ship-197) records the rule.

## 2026-12-28: A mount's exclusions hold for every picture that leaves the project (SHIP-586)

The [amendment on local images](#2026-12-05-local-images-in-documents-and-issue-bodies-ship-3053) bounds an issue body's picture by the project root and the default exclusions alone. That stays the rule for showing it. For a file that leaves the project it is not enough: a person who mounts `docs` with `--exclude private` was told that `private` stays out of exports and backups.

- **The rule:** `export site`, `export archive` and `backup create` leave out a picture that at least one mount holds and every mount that holds it excludes, whatever shows it: an issue, a comment or any other record. That is how `doc show` judges a document.
- **Every way to the file:** the path as written, the path as listed and the place where the file really is are each asked, so a link to an excluded file, or a mount whose own folder is a link, is no way around it. One function gives the rule to all three commands (`keptOutOf`, `docs.ts`).
- **A path that no mount holds** has the default exclusions alone, as before.
- **Named, never dropped in silence:** the archive and the backup list it under `skipped` as `excluded` ([ADR 0025](0025-a-project-exports-as-a-zip-of-its-files-with-a-manifest.md#2026-12-28-a-picture-a-mount-excludes-is-skipped-ship-586)), and a site's answer lists it under `left_out` with the reason ([ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#2026-12-28-every-secret-named-and-excluded-pictures-left-out-of-a-site-ship-585-ship-586)).
- **The web app is unchanged:** an issue still shows its picture from an excluded folder. `export bundle` carries no pictures.
