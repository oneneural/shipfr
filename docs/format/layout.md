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
| `milestones/` | Milestones | `m-<n>-<slug>.md` | [Planning records](planning.md#milestones) |
| `epics/` | Epics | `epic-<n>-<slug>.md` | [Planning records](planning.md#epics) |
| `cycles/` | Cycles | `cycle-<n>[-<slug>].md` | [Planning records](planning.md#cycles) |
| `releases/` | Releases | `release-<n>-<version slug>.md` | [Planning records](planning.md#releases) |
| `views/` | Saved views | `view-<n>-<slug>.md` | [Planning records](planning.md#saved-views) |
| `comments/` | Comments on issues | `<issue ID>-c<n>.md` | [Records of work](records.md#comments) |
| `reviews/` | Reviews: approvals, change requests, overrides, reopens | `<issue ID>-r<n>.md` | [Records of work](records.md#reviews) |
| `evidence/` | Evidence records | `<issue ID>-ev<n>.md` | [Records of work](records.md#evidence) |
| `git-links/` | Git link records | `<issue ID>-g<n>.md` | [Records of work](records.md#git-links) |
| `requests/` | Requests to people, and their resolutions | `<issue ID>-q<n>.md`, `<request ID>-resolution.md` | [Records of work](records.md#requests-and-resolutions) |
| `controls/` | Controls on an attempt, and their acknowledgements | `<execution ID>-c<n>.md`, `<control ID>-ack.md` | [Records of work](records.md#controls-and-acknowledgements) |
| `executions/` | Executions: an agent's attempts at an issue | `<issue ID>-e<n>.md` | [Records of work](records.md#executions) |
| `imports/` | Import config files | `<name>.md` | [Import config files](imports.md) |

The IDs in file names are on the [identity](identity.md) page. Mounted documents, outside `.shipfr/`, are on the [documents](documents.md) page.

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
- secrets and the keys that seal reviews, resolutions and controls.

ShipFR keeps them in its data folder, which is not part of the format.
