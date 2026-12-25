# ADR 0016: The ShipFR home and repository bindings

- **Status:** Accepted, 2026-12-25. Proposed 2026-12-03. It follows decisions 42 and 43. Amended 2026-12-09 by ADR 0034 ([A copy has a command](#2026-12-09-a-copy-has-a-command-adr-0034)). Amended 2026-12-09 by ADR 0036 ([machine paths on Windows](#2026-12-09-machine-paths-on-windows-adr-0036)).
- **Date:** 2026-12-03
- **Task:** SHIP-282.1, in M2.1's slice A (SHIP-282); the rules for SHIP-282.3 (the home) and SHIP-282.4 (bindings)
- **Deciders:** the maintainers

## Summary

Projects can live in one folder for project content, **the ShipFR home** (`~/ShipFR` by default), instead of inside a code repository, and a project **binds** the code repositories it is about, so a command or an agent started in one of those repositories, or any of its Git worktrees, reaches the project with no `--project`.

- **The home** is a folder of project folders, `<home>/<folder>/`, each a normal project (`.shipfr/`) with its knowledge beside it (`docs/`, `decisions/`). It holds nothing machine-local. `shipfr home` shows it; `shipfr home set <path>` moves the setting, kept as `home` in the data folder's `config.json`; `SHIPFR_PROJECTS_HOME` overrides both. `SHIPFR_HOME` keeps meaning the data folder (decision-43, 1-A).
- **`shipfr project create <KEY>`** makes a project in the home and registers it. `shipfr project add` still registers a folder that already has `.shipfr/` (decision-42, 2-A).
- **A binding has two halves.** The shared half is an item of the descriptor's `repositories` list (reserved by [ADR 0001](0001-file-format-v1.md)): a key, the remote, and an optional `path_base` inside the repository. The machine-local half is in this machine's registry entry: where that repository is on this machine. `shipfr project bind` writes both; `project unbind` removes them.
- **Resolution order:** `--project`; the nearest `.shipfr/project.md`, as today; [ADR 0008](0008-worktrees-share-the-registered-checkouts-queue.md)'s worktree rules; then a binding whose repository is the folder's (any worktree of it) and whose `path_base` holds the folder, the longest winning. Output names the route.
- **The home's Git repository is the person's.** ShipFR reads Git and never writes it: no `init`, `commit` or `push`. A home project records the home repository as its `git` (ADR 0008).
- **`mcp setup claude-code --write`** in a bound repository writes `.mcp.json` in that repository's bound checkout, and the context pack fills its reserved place with the project's repositories ([ADR 0015](0015-the-context-pack-and-mcp-setup-and-preflight.md)).
- **Documents outside the home** (a code repository's ADRs) are referenced by repository and path, not mounted, in M2.1 (decision-43, 2-A; decision-30 stands).
- **`schema_version` stays 1** for project files and the registry. v0.9 keeps `repositories`, `bindings` and `home` untouched and ignores them.

### Calls made in this draft

The design points in SHIP-282.1's notes are followed, except where a call below says otherwise. Each is open to review.

1. **Repository items are named by `key`, not `name`,** and the CLI takes `--key`, as mounts are (`documentation` items, `doc mount --key`, `doc unmount <key>`, [ADR 0010](0010-documents-are-mounted-in-place-and-linked-by-path.md)). Two lists of the same descriptor should not name their items two ways.
2. **The local half's `path` is the checkout `project bind` ran in,** not always the main worktree, and `mcp setup` writes `.mcp.json` there. It is the binding's equivalent of ADR 0008's registered checkout: the one the person chose, found without parsing `git worktree list`, and the bind's output names it. In the usual case it is the main checkout.
3. **A nearer `.shipfr/`, registered or not, always decides,** as today. An unregistered one stops the resolution with `scope.no_project` naming it, instead of falling through to a binding. Otherwise running `project add` there later would silently move every command in that folder to another project.
4. **`project create` makes the empty `docs/` and `decisions/` folders.** A declared mount whose folder is missing is the warning `documentation.missing` (ADR 0010), so a new project would otherwise warn twice on every read until its first document. On a fresh clone of the home (Git keeps no empty folder) the warning appears until the first document; ADR 0017's writable documents create a missing mount folder on the first write.
5. **`remote` is stored normalized** (`github.com/oneneural/shipfr`): host and path, no scheme, user, password or `.git`. A shared file never carries a credential from a URL, and two spellings of one remote compare equal.
6. **No new MCP tools.** Creating projects, choosing the home and binding repositories are a person's setup steps on one machine. Agents see the result: `project_show` lists the bindings, `server_info` and every envelope name the route.
7. **The top-level `path_base` key stays reserved and unused.** The product brief's `path_base: "project_root"` meant where descriptor paths resolve, and every descriptor path is already relative to the project root (ADR 0001, ADR 0010). `path_base` inside a repository item is a different thing: which part of the repository the binding covers.

## Context

Today a project is a `.shipfr/` folder, usually inside a code repository, registered in the data folder's `config.json`, and one instance (one service, one registry) serves every registered project. The nearest `.shipfr/project.md` at or above a folder decides its project; ADR 0008 adds every other Git worktree of a registered checkout's repository.

The maintainers decided that projects live in one home instead, so one instance holds many projects and their knowledge, with no code repository needed (decision-42): "we should initialize a global store like ~/ShipFR / this way we can add many proejcts in one instance", and "Imagine one harness for docs and pm". The maintainers' reading, which the later answers build on: `shipfr project create` makes a project in the home; a project binds its code repositories so commands and agents in a bound repository or its worktrees reach it; projects already in a repository keep working; the home holds content only, machine-local state stays in the data folder. Decision-42 1-A makes `~/ShipFR` one Git repository holding every project, pushed to a private remote (decision-43, 4-A); 2-A keeps `project add` beside `project create`. Decision-43 keeps `SHIPFR_HOME` for the data folder (1-A) and leaves the product repository's ADRs referenced, not mounted (2-A).

ADR 0001 reserved the descriptor keys `repositories` and `path_base` for repository bindings, then planned for M2 (SHIP-74); decision-40 moved them to M4 and decision-42 pulled them into M2.1. ADR 0015 reserved a place in the context pack for repository bindings, and left `mcp setup` in a bound repository to M2.1.

ADR 0017 (SHIP-282.2), written beside this one, decides what a home project's `docs/` and `decisions/` hold: the mount keys `docs` and `decisions` are agreed with it.

## Decision

### Where the home is

The home is the first of:

| Source | Value |
| --- | --- |
| `SHIPFR_PROJECTS_HOME`, when set and not empty | Its value, which must be an absolute path; a relative one is `invalid_input` for every command that uses the home |
| `home` in the data folder's `config.json` | An absolute path, written by `shipfr home set` |
| The default | `~/ShipFR` (on Windows, a later target, `%USERPROFILE%\ShipFR`; [claimed](0036-windows-support-release-channels-and-publishing.md#the-support-claim-ship-197) from 0.13.0-beta.2) |

- **One name each.** Docs and output always say "the home" for this folder and "the data folder" for `SHIPFR_HOME`'s (decision-43, 1-A). The variable's name says what it holds: where projects live.
- **Reads never create the home.** Only `project create` does, with the person's umask (it is the person's content, like any folder in `~`, not a private one like the data folder).
- **`home` in `config.json`** is a top-level key beside `projects`. A value that is not an absolute path string makes the registry `store.registry_invalid`, as a malformed `git` does. The registry's `schema_version` stays 1: v0.9 already keeps top-level keys it doesn't know ([the registry](../../packages/store/docs/data-folder.md#the-registry-configjson)).

#### `shipfr home`

Prints the home and what is in it, and writes nothing:

- **The path and where it came from** (`env`, `config` or `default`), and whether it exists.
- **Its Git state:** `not a Git repository`, `Git can't be run`, or the branch and the number of uncommitted paths, as `git status` lists them (one `git --no-optional-locks status --porcelain -z`, with every `GIT_*` variable removed, as ADR 0008 runs Git). Information only: nothing is refused because of it.
- **Its projects:** each folder directly in the home holding `.shipfr/project.md`, with its key, name and folder, and one of: `registered`; `not registered`, with the `shipfr project add <path>` command; `registered at <path>` (its UID is registered elsewhere: a copy or a move, with the `project relocate` hint ADR 0008 gives). Then each registered project whose path is in the home but whose folder is gone. Folders deeper than one level are not looked at.
- `--json`: `data` is `path`, `source`, `exists`, `git` (`state`: `none`, `unavailable` or `repository`, then `branch` and `uncommitted`) and `projects` (each `folder`, `path`, `uid`, `key`, `name`, `state`: `registered`, `unregistered`, `registered_elsewhere` or `missing`, and `hint`). The command is `home.show`.
- `shipfr workspace` gains the home's path and source beside the data folder.

#### `shipfr home set <path>`

- Records `home` in `config.json` under the registry lock. A relative path is taken from the folder the command runs in; the stored value is absolute, with its parent's real path (the folder itself may not exist yet). The command is `home.set`; `data` has `previous` and `path`.
- **Refused** (`invalid_input`, `details.reason`): a path inside the data folder (`inside_data_folder`), or one that exists and is not a folder (`not_a_folder`).
- **Nothing moves.** Projects registered in the old home stay registered where they are and keep working; `shipfr home` no longer lists them. To move one, move its folder and run `shipfr project relocate` there, as today.
- With `SHIPFR_PROJECTS_HOME` set, the value is still written, with the warning `home.overridden`: the variable wins while it is set.
- Going back to the default is `shipfr home set ~/ShipFR`. No `unset` in M2.1.

### What the home holds

```text
~/ShipFR/                     the home: the Git root, holding only project folders
├── .git/                     the person's repository
├── shipfr/                   one project folder; its name is not its identity
│   ├── .shipfr/
│   │   ├── project.md        the descriptor: uid, key SHIP, mounts, repositories
│   │   ├── issues/
│   │   ├── milestones/       ADR 0017
│   │   ├── workflows/
│   │   └── executions/
│   ├── docs/                 mounted as `docs`
│   └── decisions/            mounted as `decisions`
└── atlas/
    └── ...
```

- **One folder per project,** `<home>/<folder>/`. The folder comes from `--folder`, else the slug of the name (ADR 0001's slug rule: lowercase ASCII letters, digits and single hyphens, at most 50 characters), else the key in lowercase. ShipFR gives `shipfr`. The folder is a place, never an identity: the UID is (ADR 0001), so a renamed folder is `project relocate`, as for any project.
- **Inside it,** a project is exactly a project of ADR 0001: `.shipfr/` and whatever ADR 0010's mounts declare. `project create` declares two mounts, `docs` (path `docs`) and `decisions` (path `decisions`), the names ADR 0017 uses. `.shipfr/`'s own subfolders appear on their first write, as today.
- **Nothing machine-local, ever.** The registry, `agents.json`, `runtime.sqlite`, `index.sqlite`, locks, holder tokens and the service's files stay in the data folder (ADR 0001, decision-42). Nothing in the home names a path on one machine, so the home can be cloned on another.
- **Anything else at the top of the home** (a README, a `.gitignore`) is the person's: ShipFR writes none and ignores it.
- **Projects outside the home** (a repository with its own `.shipfr/`, registered with `project add`) work as before, in the same instance (decision-42, 2-A).

### Creating and registering

`shipfr project create <KEY> [--name <name>] [--folder <folder>] [--description <text>]`:

1. **Check:** `<KEY>` follows ADR 0001's key rule; `--name` one line, the key when left out; `--folder` one path segment of 1 to 64 characters, not starting with `.`, without `/` or `\`.
2. **Refuse** before writing anything: a registered project already has the key (`conflict.key_taken`, `details.project`), or `<home>/<folder>` exists, whatever it is (`conflict.folder_exists`, `details.path`). `project add` still allows a key used by another project (it is then `scope.ambiguous` for `--project <KEY>`); `create` is the home's own way and keeps keys unique there.
3. **Write:** make the home if it is missing, the folder, `docs/` and `decisions/` (call 4) and `.shipfr/`, then the descriptor as `project add --init` writes one (a hard link from a temporary file, so it never overwrites), with `schema_version`, `uid` (UUIDv7), `key`, `name`, `description` when given, `created_at` and the two mounts.
4. **Register** under the registry lock, as `project add` does: `uid`, `path`, `added_at` and, when the home is in a Git repository, `git` with the home repository and its branch (ADR 0008).
5. **Answer** `change: "created"`, the project, its path, and the home's Git state, with the hint to commit the new folder in the home when the home is a Git repository (ShipFR doesn't). The command is `project.create`.

A crash between steps 3 and 4 leaves a project folder that is not registered: `shipfr home` lists it with its `project add` command, and `create` again refuses the folder. Nothing is half-written: the descriptor is created whole or not at all.

**On a fresh clone of the home** (another machine, or after a disk change), every folder is `not registered`, and `shipfr home` prints the `project add` command for each. ShipFR registers nothing on its own: registering decides what every command and agent on the machine works on.

### Finding a folder's project

A command, an MCP call or the service resolves a folder's project in this order. The first that gives an answer decides it:

1. **`--project`** (MCP `project`): a UID, a key or a path, as today.
2. **The nearest `.shipfr/project.md`** at or above the folder, as today: registered there, the project; registered at another path, `conflict.project_moved`; not registered, `scope.no_project` naming it (call 3). Every folder of a home project resolves here, and so does a repository with its own project.
3. **ADR 0008's worktree rules,** as today, for a folder in another worktree of a registered checkout's repository. This covers worktrees of the home repository too.
4. **A repository binding.** The folder is in a Git work tree whose common Git directory equals a binding's `common_dir` in this machine's registry, and the folder is inside `<that work tree's root>/<path_base>`, `path_base` read from the project's descriptor item of that key. So every worktree of a bound repository matches, wherever it is. When several bindings match, the longest `path_base` wins. Only bindings whose key the project's descriptor still lists count; the rest are stale ([below](#the-binding-format)).
5. **Otherwise `scope.no_project`.** Its hint names `shipfr project bind --project <KEY>` when the folder is in a Git repository. When the folder's repository is bound by no project here but its `origin` matches a descriptor's `remote`, the hint is that exact command (`shipfr project bind --project SHIP --key shipfr`), and `details.bind` holds it: a clone of a bound repository on a new machine, or a second clone. ShipFR never binds on its own.

- **Git is asked once per folder per command:** the same `git rev-parse` ADR 0008 runs, now also when any registry entry has bindings. Rule 5's `origin` lookup (`git config --get remote.origin.url`) runs only on the way to `scope.no_project`, and only when some descriptor lists a repository with a `remote` that this machine hasn't bound.
- **Two bindings with the same repository and the same `path_base`** can't be made (`project bind` refuses them). One found anyway, in a hand-edited registry, is `scope.ambiguous` with both projects in `details.candidates`.
- **Without Git,** rule 4 can't match anything, and the folder resolves as today.

**The output names the route.** Through a binding, the human project line adds `(bound repository <key>, <work tree root>)`, as ADR 0008 adds `(from worktree <root>)`. In `--json`, `meta.binding` is `{ "key", "path_base", "root" }`, `root` being the work tree the command ran in; it is present only for this route, and `meta.worktree` keeps ADR 0008's meaning only. MCP `server_info`'s `project` gains `route` (`option`, `descriptor`, `worktree` or `binding`) and `binding` (the same object, or null), and `mcp doctor`'s `project` check reports both.

### The binding format

**The shared half,** in the descriptor: `repositories`, a list of mappings, one per repository.

| Key | Required | Type and allowed values |
| --- | --- | --- |
| `key` | yes | 2 to 32 characters: a lowercase letter, then lowercase letters, digits and hyphens (`shipfr`, `web-app`), as a mount's key. Unique within the project. It names the repository in commands and never changes |
| `remote` | no | The normalized remote (call 5): host, then the path, lowercase host, no scheme, user, password, port or `.git` (`github.com/oneneural/shipfr`). `git@github.com:oneneural/shipfr.git` and `https://github.com/oneneural/shipfr` give the same value |
| `path_base` | no | A folder inside the repository, relative to its root with `/` separators, following ADR 0010's path rules (no `..`, no absolute path, no `.` segment). Left out: the whole repository |

- **Every problem in `repositories` is a warning,** `repositories.invalid`, as ADR 0010 made every problem in `documentation` one: a bad item is skipped, and the project works on. A broken binding must not stop the issue queue. Unknown keys inside an item are kept and reported as `metadata.unknown_key`.
- **ShipFR edits it** with ADR 0010's whole-item list edits (`editListItems`): an item appended, or one removed, every other byte kept, `null` in place of the list when the last one goes; journaled as a descriptor write.

**The machine-local half,** in the project's registry entry: `bindings`, a list of objects.

| Key | Holds |
| --- | --- |
| `key` | The descriptor item's key |
| `common_dir` | The real absolute path of the repository's common Git directory, as ADR 0008 records `git.common_dir` |
| `path` | The real absolute path of the work tree root `project bind` ran in (call 2) |

A `bindings` value that is not a list of objects with these three strings (absolute paths) makes the registry `store.registry_invalid`, as `git` does. Keys the version doesn't know are kept, in the list and in each object.

**A binding is complete** when both halves name the same key. `project show` lists every repository: `bound here` with the path; `not bound on this machine` (the descriptor lists it, the registry doesn't), with the `project bind` command; or `stale` (the registry names a key the descriptor no longer lists, or a `common_dir` that no longer exists), with the warning `project.binding_stale` and the `project unbind --local <key>` command. A stale binding is never used to resolve a folder.

#### `shipfr project bind [path]`

`shipfr project bind [path] [--key <key>] [--path-base <folder>] [--remote <url> | --no-remote] [--project <ref>]`, where `path` (default `.`) is a folder in the repository's work tree and `--project` names the project (needed unless the folder already resolves to it).

1. **Read the folder with Git:** its work tree root and common Git directory, and `origin`'s URL. Outside a work tree is `binding.not_a_repository` (exit 2); Git that can't run is `store.git_unavailable`.
2. **Decide the item:** `--key` or the last segment of the remote's path or of the root's folder name, made a valid key (lowercase, other characters as hyphens); `--remote`, or `origin`'s, normalized, or none with `--no-remote`; `--path-base` relative to the work tree root.
3. **Refuse** with `conflict.binding_taken` (`details.reason`): the same repository and `path_base` are bound here by this or another project (`repository`); the key names another repository of this project (`key`); the folder at `path_base` is inside a registered project's folder, whose own descriptor would always win (`inside_project`).
4. **Write the shared half,** under the project lock: append the item, unless the descriptor already has that key with the same `remote` and `path_base` (a new machine binding what another already declared; another `remote` or `path_base` under that key is `conflict.binding_taken`, reason `key`).
5. **Write the local half,** under the registry lock taken inside the project lock (the order `project relocate` uses): add or replace the entry's binding of that key.
6. **Answer** `change`: `bound` (both halves written), `bound_here` (only the local half) or `unchanged`, with the item, the local path, and the descriptor's `previous_revision` and `revision`. The command is `project.bind`.

A crash between steps 4 and 5 leaves a repository `not bound on this machine`; the same command again completes it. Running it twice changes nothing.

`shipfr project unbind <key> [--local] [--project <ref>]` removes the descriptor's item (under the project lock) and then this machine's half (under the registry lock); with `--local`, only this machine's half. An unknown key is `not_found.binding`. Other machines keep their local half, which becomes `stale` there when they pull the descriptor.

### MCP setup and the context pack

**`shipfr mcp setup claude-code`** in a folder resolved through a binding prints, and with `--write` writes, `.mcp.json` at the binding's `path` (the bound checkout's root), instead of the project root. Run in another worktree of that repository, it says so, as ADR 0015 says for the registered checkout: the other worktrees get the file once it is committed there. The entry is unchanged (`shipfr mcp start`, no path), and one entry serves every project bound in that repository, since each server resolves from the folder Claude Code starts it in. Whether to commit `.mcp.json` to the code repository is the person's call. Codex's entry is the user's own and doesn't change.

**`shipfr mcp doctor`** reports the route in its `project` check (`binding`, with the key, `path_base` and the bound checkout), and its `mcp` check compares the server's `server_info` project as before.

**The context pack** fills its reserved place (ADR 0015): after the documents, a `## Repositories` section, present only when the descriptor lists at least one valid repository, so every pack of a project without one keeps its bytes.

- **Its source** is the descriptor: `kind: "descriptor"`, path `.shipfr/project.md`, the project's UID and the descriptor's revision.
- **One line per repository,** in list order: its key, `remote` (or `no remote`), `path_base` (or `whole repository`), and `bound here at <path>` or `not bound on this machine`. So an agent working on a home project's issue knows where the code is.
- **Filling:** after the documents' rows and before the issue body (ADR 0015's step 4, then this), whole or not at all; at most 50 repositories, the rest one `limit` entry. Left out, it is an `omitted` entry with `section: "repositories"`, read with `project_show`.
- **Determinism:** the pack's inputs gain this machine's bindings of the project, as they already hold `runtime.sqlite`'s claims. The pack still doesn't depend on the folder the call came from; `meta.binding` does, as `meta.worktree` does.
- **The JSON form** adds `sections.repositories`: each `key`, `remote`, `path_base` and `local_path` (or null).

### The home's Git repository

- **ShipFR never writes Git.** No `git init`, `add`, `commit` or `push`, in the home or anywhere. ADR 0008 only reads Git and leaves committing to people ("Committing issue changes on the user's behalf" is out of its scope), and ShipFR runs no command on its own (SHIP-106). Making the home a repository, committing and pushing it are the person's.
- **`shipfr home` shows the state** (not a repository, or the branch and the number of uncommitted paths) so a person sees what is waiting to be committed.
- **A home project's `git` is the home repository** (ADR 0008). So **keep the home on its home branch**: a branch switch in `~/ShipFR` pauses writes and claims in every home project at once, with ADR 0008's `conflict.branch_switched` and its hint. A worktree of the home repository works on the home's queue, by ADR 0008's rules.
- **A home that becomes a repository later** (`git init` after `project create`): each project's first write records the home branch, with ADR 0008's warning `project.home_branch_recorded`. Nothing else changes.
- **Rejected:** committing on every write (an MCP call would make history as a side effect, would race with the person's own commits and fill the log); a `shipfr home commit` helper (later, if it earns its place).

### Documents outside the home

A code repository's own documents (the product repository's ADRs, contributor docs) stay in it and are **referenced, not mounted**, in M2.1 (decision-43, 2-A). Mounts stay inside the project root (decision-30).

- **Write the reference in text:** the repository, by its binding key or its remote's path, then the path in it: "`oneneural/shipfr` `docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md`", or a link to the file on its host. Decisions already link ADRs this way (decision-6). Nothing new in the format, and nothing parses it.
- **An issue's `documents`** takes only paths in its own project's mounts (ADR 0010); a path in a bound repository there is unresolved.
- **An agent finds the file** from the pack's Repositories section, which says where that repository is on this machine.
- Read-only mounts reached through a binding, which would change decision-30, are M4's connected documents.

### What v0.9 does

v0.9 is the release before this record is built. Everything here is additive:

| Thing | v0.9 |
| --- | --- |
| `repositories` in a descriptor | A reserved key: kept byte for byte through every edit, never validated, interpreted or written (`validate-descriptor.ts` lists it as reserved) |
| `bindings` in a registry entry | An unknown key in an entry: kept when v0.9 adds, moves or records a home branch on the entry, never read |
| `home` in `config.json` | An unknown top-level key: kept when v0.9 writes the registry, never read |
| A folder in a bound repository | Not resolved through the binding: `scope.no_project` (or the repository's own project, as before) |
| A home project | A registered project like any other: every command works on it |
| `project create`, `project bind`, `home` | Unknown commands |
| `meta.binding`, `route` in `server_info` | Not sent; the envelope stays version 1, and clients ignore members they don't know |

So a data folder and a home written by this record's version still work with v0.9, which just doesn't resolve through bindings, and v0.9 writes nothing that would break them. Nothing needs a migration, and `schema_version` stays 1 everywhere.

### Codes

Proposed names; the tasks that build them add them to `@shipfr/contracts`, where they become final.

| Code | Kind | Category | When |
| --- | --- | --- | --- |
| `conflict.key_taken` | error | `conflict` (exit 4) | `project create` with a key a registered project uses. `details.project` |
| `conflict.folder_exists` | error | `conflict` (exit 4) | `project create` where `<home>/<folder>` exists. `details.path` |
| `conflict.binding_taken` | error | `conflict` (exit 4) | `project bind`: `details.reason` `repository`, `key` or `inside_project`, and the project that has it |
| `binding.not_a_repository` | error | `invalid_argument` (exit 2) | `project bind` on a folder outside a Git work tree |
| `not_found.binding` | error | `not_found` (exit 3) | `project unbind` with a key the project doesn't have |
| `invalid_input` | error | `invalid_argument` (exit 2) | `home set` inside the data folder or onto a file; a relative `SHIPFR_PROJECTS_HOME` |
| `repositories.invalid` | warning | | A descriptor item that is not a mapping, has a missing or malformed `key`, `remote` or `path_base`, or repeats a key; the item is skipped |
| `project.binding_stale` | warning | | A local binding whose key the descriptor no longer lists, or whose repository is gone |
| `home.overridden` | warning | | `home set` while `SHIPFR_PROJECTS_HOME` is set |

Store and Git failures keep their codes (`store.registry_invalid`, `store.locked`, `store.git_unavailable`, `io.failure`).

### Surfaces

| Surface | Adds |
| --- | --- |
| CLI | `home`, `home set`, `project create`, `project bind`, `project unbind`; `project show` lists repositories and bindings; `workspace` shows the home; the route on the project line |
| HTTP | One `ShipfrApi` method each (`home`, `setHome`, `createProject`, `bindRepository`, `unbindRepository`), as every method is; the tasks may rename them |
| MCP | No new tools (call 6). `project_show` lists the repositories, `server_info` the route, `issue_context` the Repositories section |
| Web | The home and the bindings, read-only (SHIP-282.11) |

### Where the code goes

A proposal for SHIP-282.3 and SHIP-282.4, which may refine it within the repo's `AGENTS.md` boundaries:

| Package | Gets |
| --- | --- |
| `contracts` | The home and binding records, the codes, `meta.binding`, the commands |
| `core` | The home's resolution from its inputs, `project create`'s and `bind`'s decisions, the `repositories` rules, rule 4 of the resolution over the `GitReader` port, the pack's Repositories section |
| `store` | `home` and `bindings` in the registry, reading the home's folders, the remote lookup and `git status` count in `createGitReader`'s style (read-only, `GIT_*` removed) |
| `markdown` | Nothing new: `editListItems` already edits `repositories` like `documentation`; the pack renderer gains the section |
| `cli`, `mcp`, `service`, `client`, `apps/web` | The surfaces above |
| `apps/shipfr` | `SHIPFR_PROJECTS_HOME` read in `src/bin.ts`, beside `SHIPFR_HOME` |

### Speed budgets

Relative, on the installed binary on macOS, measured by the task that builds each and recorded in a dated section here:

| Operation | Budget |
| --- | --- |
| A command resolved through a binding | At most the same command with `--project` plus one `git rev-parse` plus 10 ms |
| A command outside any project, with bindings registered | At most today's plus one `git rev-parse` |
| `shipfr home` with 20 projects | At most `project list` plus one `git status` plus 50 ms |
| `project create` | At most `project add --init` plus 50 ms |
| `project bind` | At most `doc mount` plus one `git rev-parse` and one `git config` plus 50 ms |

#### Measured, 2026-12-03 (SHIP-282.4)

The built binary (`apps/shipfr/dist/bin.js`, the code the tarball bundles) run in-process with no service, on macOS with a load average near 30, so the CPU time (user and system, Git's included) of each run is compared, as the repo's speed budgets do, averaged over 10 to 20 runs. One `git rev-parse` started from Node took 21 to 24 ms of wall time.

| Operation | Measured | Budget |
| --- | --- | --- |
| `issue list` resolved through a binding, against the same with `--project` | 307.5 ms against 284.5 ms: 23 ms more, the one `git rev-parse` | Met |
| `issue list` outside any project and outside Git, with a binding registered and without | 292 ms and 302 ms: no difference beyond the noise | Met |
| `project bind` against `doc mount` | 382 ms against 343 ms: 39 ms more, with one `git rev-parse` and one `git config` | Met |

Wall time on this machine varied as much as these differences between identical runs (the same `issue list` took 329 and 508 ms), so it was not used. The home's two budgets are SHIP-282.3's (below).
#### Measured, 2026-12-03 (SHIP-282.3)

The built binary on macOS, CPU time (user and system, Git's child processes included), the median of 15 runs, in a home of 20 projects that is a Git repository, twice, on a machine at load average 42:

| Operation | Run 1 | Run 2 | Budget |
| --- | --- | --- | --- |
| `shipfr home` | 481 ms | 384 ms | `project list` (442 ms, 408 ms) plus `git status` (25 ms, 24 ms) plus 50 ms: met |
| `project create` | 553 ms | 522 ms | `project add --init` in a Git repository (499 ms, 467 ms) plus 50 ms: over by 4 and 5 ms |

`project create` costs about 55 ms more than `project add --init`: the one `git status` its answer needs (about 24 ms) and reading each registered descriptor for the key check. The 4 to 5 ms over is well inside the spread between identical runs (about 100 ms here), so it is not counted as a miss; it is worth measuring again on an idle machine.

### Examples

Illustrative; SHIP-282.3 and SHIP-282.4 turn the descriptor and the registry below into test fixtures and keep these copies byte-equal to them.

**The descriptor** of the ShipFR project in the home, `~/ShipFR/shipfr/.shipfr/project.md`:

```markdown
---
schema_version: 1
uid: "019b4a10-0000-7000-8000-000000000001"
key: "SHIP"
name: "ShipFR"
description: "The ShipFR product: tracker, roadmap, decisions and knowledge."
created_at: "2026-12-03T16:00:00Z"
documentation:
  - key: docs
    path: docs
  - key: decisions
    path: decisions
repositories:
  - key: shipfr
    remote: github.com/oneneural/shipfr
---

ShipFR's own work, run on ShipFR.
```

A monorepo bound by two projects, `~/ShipFR/atlas/.shipfr/project.md` (`ATL`) and `~/ShipFR/atlas-web/.shipfr/project.md` (`WEB`), each with one item:

```yaml
repositories:
  - key: atlas
    remote: github.com/example/atlas
```

```yaml
repositories:
  - key: atlas
    remote: github.com/example/atlas
    path_base: apps/web
```

**The registry,** `config.json` in the data folder, with the home set and the bindings of this machine (Dana's: the product repository at `~/dev/shipfr`, Atlas at `~/dev/atlas`):

```json
{
  "schema_version": 1,
  "home": "/Users/dana/ShipFR",
  "projects": [
    {
      "uid": "019b4a10-0000-7000-8000-000000000001",
      "path": "/Users/dana/ShipFR/shipfr",
      "added_at": "2026-12-03T16:00:00.000Z",
      "git": { "common_dir": "/Users/dana/ShipFR/.git", "branch": "refs/heads/main" },
      "bindings": [
        { "key": "shipfr", "common_dir": "/Users/dana/dev/shipfr/.git", "path": "/Users/dana/dev/shipfr" }
      ]
    },
    {
      "uid": "019b4a10-0000-7000-8000-000000000002",
      "path": "/Users/dana/ShipFR/atlas",
      "added_at": "2026-12-03T16:05:00.000Z",
      "git": { "common_dir": "/Users/dana/ShipFR/.git", "branch": "refs/heads/main" },
      "bindings": [
        { "key": "atlas", "common_dir": "/Users/dana/dev/atlas/.git", "path": "/Users/dana/dev/atlas" }
      ]
    },
    {
      "uid": "019b4a10-0000-7000-8000-000000000003",
      "path": "/Users/dana/ShipFR/atlas-web",
      "added_at": "2026-12-03T16:06:00.000Z",
      "git": { "common_dir": "/Users/dana/ShipFR/.git", "branch": "refs/heads/main" },
      "bindings": [
        { "key": "atlas", "common_dir": "/Users/dana/dev/atlas/.git", "path": "/Users/dana/dev/atlas" }
      ]
    },
    {
      "uid": "019b4a10-0000-7000-8000-000000000004",
      "path": "/Users/dana/dev/shipfr/examples/demo",
      "added_at": "2026-12-03T16:10:00.000Z",
      "git": { "common_dir": "/Users/dana/dev/shipfr/.git", "branch": "refs/heads/main" }
    }
  ]
}
```

The last entry is a project inside the product repository with its own `.shipfr/` (`DEMO`), registered with `project add`.

**Resolving folders,** with that registry, the product repository's worktree `~/dev/shipfr-wt/feat-x` (`git worktree add`), a second clone `~/tmp/shipfr` and no `--project`:

| Folder | Route | Project | Why |
| --- | --- | --- | --- |
| `~/ShipFR/shipfr/docs` | descriptor | SHIP | The nearest `.shipfr/project.md` is `~/ShipFR/shipfr`'s, registered there |
| `~/ShipFR` | none | `scope.no_project` | No descriptor at or above it, and the home repository is bound by no project; `shipfr home` lists its projects |
| `~/dev/shipfr/packages/core` | binding | SHIP | No descriptor above; its common Git directory is SHIP's binding's, whole repository. The project line says `(bound repository shipfr, ~/dev/shipfr)` |
| `~/dev/shipfr-wt/feat-x/apps/web` | binding | SHIP | The same common Git directory, from another worktree; `meta.binding.root` is `~/dev/shipfr-wt/feat-x`. `meta.worktree` is absent |
| `~/dev/shipfr/examples/demo/src` | descriptor | DEMO | Its own registered `.shipfr/` is nearer, and wins over the binding |
| `~/dev/shipfr/examples/draft` holding an unregistered `.shipfr/` | none | `scope.no_project` | The unregistered descriptor decides (call 3); the hint says `project add` there, or `--project SHIP` |
| `~/dev/atlas/apps/web/src` | binding | WEB | Both Atlas bindings match; `apps/web` is longer than the whole repository |
| `~/dev/atlas/apps/api` | binding | ATL | Only the whole-repository binding holds it |
| `~/tmp/shipfr` (a second clone) | none | `scope.no_project` | Another common Git directory; its `origin` is `github.com/oneneural/shipfr`, so the hint is `shipfr project bind --project SHIP --key shipfr` |
| `~/Downloads` | none | `scope.no_project` | Not in Git, no descriptor; today's hint |
| `~/Downloads`, with `--project SHIP` | option | SHIP | `--project` comes first |

**The commands, briefly:**

```text
$ shipfr project create SHIP --name ShipFR
Created SHIP (ShipFR) in ~/ShipFR/shipfr
  Mounts   docs, decisions
  Home     ~/ShipFR, branch main, 1 uncommitted path: commit it there when ready (ShipFR doesn't)

$ cd ~/dev/shipfr && shipfr project bind --project SHIP
Bound repository shipfr (github.com/oneneural/shipfr, whole repository) to SHIP
  Here     ~/dev/shipfr
  Shared   ~/ShipFR/shipfr/.shipfr/project.md gained the item: commit it in ~/ShipFR

$ cd ~/dev/shipfr-wt/feat-x && shipfr issue list
SHIP  ShipFR  ~/ShipFR/shipfr  (bound repository shipfr, ~/dev/shipfr-wt/feat-x)
...
```

The pack's section for a SHIP issue, on Dana's machine:

```markdown
## Repositories

- Source: `.shipfr/project.md` (019b4a10-0000-7000-8000-000000000001, sha256:…)
- shipfr: github.com/oneneural/shipfr, whole repository, bound here at /Users/dana/dev/shipfr
```

## Alternatives considered

| Topic | Option | Trade-off | Outcome |
| --- | --- | --- | --- |
| The home's setting | **`home` in `config.json`, `SHIPFR_PROJECTS_HOME` over it, default `~/ShipFR`** | One config file, a variable for tests and scripts | **Chosen** |
| | A dotfile in `~` | A second place for settings | Rejected |
| | Derived from the data folder | Content would hide in Application Support | Rejected |
| | `SHIPFR_HOME` for the home, a new variable for the data folder | Clearer later; every harness and guide changes now | Rejected (decision-43, 1-B) |
| Where bindings live | **Shared half in the descriptor, local half in the registry** | Project files hold no machine path (ADR 0001); a new machine sees what to bind | **Chosen** |
| | Only in the registry | Simple, but another machine can't tell which repositories belong to the project | Rejected |
| | Paths in the descriptor | Breaks ADR 0001: the home would hold one machine's paths | Rejected |
| | A marker file in the code repository (`.shipfr-link`) | Found without the registry, but writes into the code repository and needs committing there | Rejected |
| Matching a folder | **By the common Git directory, so every worktree matches** | One Git call ADR 0008 already makes; worktrees anywhere | **Chosen** |
| | By path prefix of the bound checkout | No Git, but misses every worktree outside it | Rejected |
| | By `origin` | Works across clones, but two clones are two queues' worth of uncommitted work, and a fork shares the remote | Rejected; offered as a hint only |
| Order against a repository's own project | **The nearest descriptor wins, registered or not** | Existing projects keep working; a later `project add` changes nothing silently | **Chosen** (call 3) |
| | A binding wins over an unregistered descriptor | One less refusal, but the route would flip when someone registers it | Rejected |
| Item names | **`key`, as mounts** | One way to name items in one descriptor | **Chosen** (call 1) |
| | `name` | Reads well alone, differs from `documentation` | Rejected |
| `.mcp.json` in a bound repository | **At the bound checkout** | The checkout the person chose; the agent starts in the code | **Chosen** (call 2) |
| | In the home project's folder | Claude Code is rarely started there | Rejected |
| | At the main worktree, found with `git worktree list` | Usually the same folder, one more Git call and parser | Rejected |
| The home's Git | **Read only; the person commits** | No surprise history; matches ADR 0008 and SHIP-106 | **Chosen** |
| | Commit on every write | History as a side effect, races with the person | Rejected |
| Documents in a code repository | **Referenced by repository and path** | Nothing new; decision-30 stands | **Chosen** (decision-43, 2-A) |
| | Read-only mounts through a binding | Linkable in `documents`, but changes decision-30 and needs a task | Rejected for M2.1 (2-B); M4 |
| New MCP tools for setup | **None** | Setup is a person's, on one machine | **Chosen** (call 6) |
| | `project_create`, `project_bind` | An agent could set up a project, and bind a repository on a machine it doesn't own | Rejected for M2.1 |

## Consequences

What a user will notice:

- **`shipfr project create SHIP`** makes a project in `~/ShipFR` with its docs and decisions folders, and `shipfr home` shows every project there and what is uncommitted.
- **`shipfr project bind`** in a code repository, once per machine, and from then on every command and agent in that repository or any of its worktrees works on the home project, and says so.
- **`~/ShipFR` is one Git repository you commit and push yourself;** switching its branch pauses every home project until you switch back.
- **Projects inside repositories keep working** as before, and win inside their own folders.

For the next tasks:

- **SHIP-282.3** (the home): the home's resolution and `SHIPFR_PROJECTS_HOME`, `home`, `home set`, `project create`, `workspace`'s home, the codes; tests with a temporary `HOME`, `SHIPFR_HOME` and `SHIPFR_PROJECTS_HOME`, in and out of Git, a crash between files and registration, a fresh clone listed by `shipfr home`.
- **SHIP-282.4** (bindings): `repositories` validation, `project bind` and `unbind`, `bindings` in the registry, rule 4 with worktrees (a linked worktree elsewhere, a bare repository), the longest `path_base`, the nearest descriptor winning, the `origin` hint, stale bindings, `meta.binding`, `server_info`'s route, doctor, `mcp setup` at the bound checkout, the pack's section (and every existing pack golden unchanged); tests on temporary repositories only.
- **SHIP-282.11** shows the home and bindings in the browser; **SHIP-282.12** puts them in the smoke (a home project, a temporary repository bound, resolved from a worktree).

Limits accepted for M2.1:

- Two clones of one repository on one machine are two repositories to ShipFR: only the bound one resolves, and the other gets the bind hint.
- A binding is per machine: a new machine binds each repository once, guided by the hint.
- A branch switch in the home pauses every home project at once, not one.
- `project create` refuses a key any registered project uses, but `project add` doesn't: a key can still be ambiguous across projects added from repositories.
- A home on a network share is untested; the data folder's local-disk rule applies only to the data folder.

## 2026-12-09: A copy has a command (ADR 0034)

[ADR 0034](0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#where-the-question-is-asked): the `registered_elsewhere` state's hint names `shipfr project add` in the copy, which asks whether to attach it as another checkout or fork it as a new project. The accepted limit "Two clones of one repository on one machine are two repositories to ShipFR" still holds for bindings: a clone attached as a checkout shares the project's queue, not its binding.

## 2026-12-09: Machine paths on Windows (ADR 0036)

On Windows, the home, checkouts and registered paths are native (`D:\work\atlas`, or a UNC path), as `fs.realpath.native` gives them, and compared case-insensitively with the drive letter upper-cased. Core gets the path rules through a port from `bin.ts`. Project files keep `/`. The registry's `schema_version` stays 1. [ADR 0036](0036-windows-support-release-channels-and-publishing.md#machine-paths-on-windows-ship-197-call-7) records it.
