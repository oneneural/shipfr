# The descriptor

`.shipfr/project.md` names the project and holds its settings. Every project has exactly one.
Its body is the project's overview: free Markdown, shown and never parsed.

## Keys

The value rules (single line, UID, timestamp) are on the [files](files.md#values) page.
A missing required key is `validation.missing_key`, and every error on this page makes the descriptor invalid.

<!-- keys: descriptor -->
| Key | Required | Type | Allowed values | A bad value gives |
| --- | --- | --- | --- | --- |
| `schema_version` | yes | integer | `1` ([versioning](versioning.md)) | As [versioning](versioning.md#schema_version) says |
| `uid` | yes | string | A UID: the project's identity | `validation.wrong_type`, `validation.bad_value` |
| `key` | yes | string | 2 to 10 characters: an uppercase letter, then uppercase letters or digits (`ATL`). The prefix of every issue's ID | `validation.wrong_type`, `validation.bad_value` |
| `name` | yes | string | Single line | `validation.wrong_type`, `validation.bad_value` |
| `description` | no | string | Any | `validation.wrong_type` |
| `created_at` | no | string | A timestamp | `validation.wrong_type`, `validation.bad_value` |
| `workflow` | no | string | `simple`, `software` or `<name>.md` ([workflows](workflows.md#the-projects-workflow)). Omitted or null is `simple` | `workflow.invalid` on the project, an error that leaves the descriptor valid |
| `documentation` | no | list | Mounts: where the project's documents are, each a mapping of `key`, `path`, and optionally `exclude`, `landing` and `editable` ([ADR 0010](../adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)) | `documentation.invalid_mount`, a warning (below) |
| `repositories` | no | list | The code repositories the project binds ([below](#repositories)) | `repositories.invalid`, a warning; the item is skipped |
| `forked_from` | no | list | The UIDs the project was forked from, newest first, each a mapping of `uid` (a UID) and `at` (a timestamp), never the descriptor's own `uid` ([forks](identity.md#forks)) | `validation.wrong_type` (not a list, or an item not a mapping), `validation.bad_value` |
| `extensions` | no | mapping | Namespaces ([files](files.md#unknown-keys-and-extensions)) | `validation.wrong_type`, `validation.bad_value` |

Reserved: kept, given no meaning and no diagnostic.

<!-- reserved: descriptor -->
| Key | Reserved for |
| --- | --- |
| `path_base` | A base folder for the descriptor's paths. Every path is already relative to the project root, and a repository's base is in `repositories` |
| `aliases` | Redirects, once a project's key can change |

Any other top-level key is `metadata.unknown_key`, a note. Other keys in a `forked_from` item are kept and get no diagnostic.

- **`key` never changes** after the project is created: every issue's ID starts with it. `aliases` is reserved for when it can.
- **`workflow` is checked as the project's workflow,** not as a key of this file.
  A bad value, a missing file or a workflow file with errors is `workflow.invalid`, given on the descriptor's `workflow` line.
  The descriptor stays valid and writable, so a person or ShipFR can fix the value. While it holds, issue files are not written.
- **Every problem in `documentation` and `repositories` is a warning,** so a broken mount or binding never stops writes to the project. An unknown key inside a mount or a repository item is `metadata.unknown_key`, a note.
- **A mount with a problem:** one that isn't a mapping, breaks a rule, or repeats an earlier mount's `key` or `path` is skipped.
  One that overlaps an earlier mount is kept, and a document under both is listed under the earlier one. One whose `editable` is neither `true` nor `false` is kept, read-only.

## Repositories

Each item of `repositories` is the part of a repository binding every checkout shares. Where the repository is on a machine stays out of the project ([layout](layout.md#what-never-lives-in-project-files)).

| Key | Required | Allowed values |
| --- | --- | --- |
| `key` | yes | 2 to 32 characters: a lowercase letter, then lowercase letters, digits and `-`. Unique in the list |
| `remote` | no | The remote's normalized form: host in lowercase, then the path, without scheme, user, port, trailing `/` or `.git` (`github.com/example/atlas`) |
| `path_base` | no | A folder inside the repository, relative, with `/` between segments |

An item that breaks a rule, or repeats an earlier item's `key`, is `repositories.invalid`, a warning, and is skipped.

## What it means for the other files

- **Every other record's `project_uid`** must be the descriptor's `uid`, or one in `forked_from` ([identity](identity.md#the-project-a-record-belongs-to)).
- **Every issue's ID** starts with the descriptor's `key`.
- **An invalid descriptor** stops every write to the project until it is fixed. **A newer one** makes the project read-only ([versioning](versioning.md#a-newer-file)).

## Examples

The smallest valid descriptor:

<!-- fixture: cases/valid/minimal/project/.shipfr/project.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000001"
key: "ATL"
name: "Atlas"
---
````

A descriptor with a workflow file, a mount, a repository and an extension:

<!-- fixture: cases/valid/full/project/.shipfr/project.md -->
````markdown
---
schema_version: 1
uid: "019b3fa1-2ce8-7000-8000-000000000001"
key: "ATL"
name: "Atlas"
description: "A trip planner, used as the ShipFR example project."
created_at: "2026-11-29T10:00:00Z"
workflow: delivery.md
documentation:
  - key: docs
    path: docs
repositories:
  - key: atlas
    remote: github.com/example/atlas
extensions:
  acme:
    team: "platform"
---

Atlas plans trips for small groups. The body is the project's overview: free Markdown, shown and never parsed.
````

A fork's descriptor, with `forked_from`, is on the [identity](identity.md#forks) page.
