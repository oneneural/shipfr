# Layout

A ShipFR project is a folder, the project root, with a `.shipfr/` folder in it.
Everything under `.shipfr/` is meant to be committed with the project, and holds nothing specific to one machine.

## The project root

- **`.shipfr/project.md`, the descriptor, must exist.** A folder without it is not a ShipFR project. Its keys are on [the descriptor](project.md) page.
- **Mounted documents** live where the descriptor's `documentation` key says, in folders of the project root, outside `.shipfr/`. Only their record and lifecycle keys are part of the format.
- **Every path a file holds** is relative to the project root, with `/` between segments. No file holds an absolute path.

## The folders

Each folder under `.shipfr/` holds one kind of file, one file per record, directly in the folder.
A missing folder means the project has none of that kind.

| Folder | Holds | File name | Keys |
| --- | --- | --- | --- |
| `issues/` | Issues | `<issue ID>-<slug>.md` | [Issues](issues.md) |
| `workflows/` | Workflows | `<name>.md` | [Workflows](workflows.md) |
| `milestones/` | Milestones | `m-<n>-<slug>.md` | [ADR 0017](../adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md) |
| `epics/` | Epics | `epic-<n>-<slug>.md` | [ADR 0031](../adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md) |
| `cycles/` | Cycles | `cycle-<n>[-<slug>].md` | [ADR 0031](../adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md) |
| `releases/` | Releases | `release-<n>-<version slug>.md` | [ADR 0031](../adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md) |
| `views/` | Saved views | `view-<n>-<slug>.md` | [ADR 0031](../adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md) |
| `comments/` | Comments on issues | `<issue ID>-c<n>.md` | [ADR 0021](../adr/0021-comments-are-one-markdown-file-each.md) |
| `reviews/` | Reviews: approvals, change requests, overrides, reopens | `<issue ID>-r<n>.md` | [ADR 0026](../adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md) |
| `evidence/` | Evidence records | `<issue ID>-ev<n>.md` | [ADR 0026](../adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md) |
| `git-links/` | Git link records | `<issue ID>-g<n>.md` | [ADR 0028](../adr/0028-git-links-are-one-markdown-file-each.md) |
| `requests/` | Requests to people, and their resolutions | `<issue ID>-q<n>.md`, `<request ID>-resolution.md` | [ADR 0029](../adr/0029-requests-to-people-and-the-agent-delegate.md) |
| `controls/` | Controls on an attempt, and their acknowledgements | `<execution ID>-c<n>.md`, `<control ID>-ack.md` | [ADR 0030](../adr/0030-runs-runners-workspaces-dispatch-and-controls.md) |
| `executions/` | Executions: an agent's attempts at an issue | `<issue ID>-e<n>.md` | [ADR 0014](../adr/0014-agent-profiles-executions-handoffs-and-reconnects.md) |
| `imports/` | Import config files | `<name>.md` | [ADR 0019](../adr/0019-importing-from-any-source.md) |

The IDs in file names are on the [identity](identity.md) page.
The planning and record kinds get their own pages in the rest of the spec; until then, the ADRs in the last column hold their keys.

## Reserved names

- **Every other name directly under `.shipfr/`** is reserved for a later version, `activity/` among them. A reader must ignore what it finds there, and a writer must not create it.
- **A subfolder of any folder above** is reserved, whatever its name, including one whose name ends in `.md`. A reader must skip it.
- **`issues/` holds no subfolders.** An archive of issues, if one is added, will be a later version's.

## What a reader skips

In every folder above, a reader:

- **must read** each entry whose name ends in `.md` (lowercase) and doesn't start with `.`;
- **must skip,** without a diagnostic, a name that starts with `.` (editor lock and temporary files), a name with another extension, and a subfolder;
- **must report `file.unreadable`,** an error, for a listed entry that is a symbolic link or isn't a regular file, and may report it for a file over a size limit it sets ([files](files.md#reading-a-file)).

A name starting with `.` also holds no number when IDs are allocated ([identity](identity.md#allocation)).

`workflows/` and `imports/` are read by name: the descriptor names the workflow file, and an import names its config file.
A reader that checks every file of a project judges them all, by the same rules.

## What never lives in project files

These are a machine's or a ShipFR install's, and stay out of the project folder:

- claims and their leases, and who holds them;
- the write journal and idempotency receipts;
- activity;
- the search index and anything derived from the files, such as an issue's `updated_at`, the reverse of `blocked_by`, or a plan's revision;
- the registry: which projects a machine knows, and where each checkout and repository is on it;
- secrets and the keys that seal reviews and resolutions.

ShipFR keeps them in its data folder, which is not part of the format.
