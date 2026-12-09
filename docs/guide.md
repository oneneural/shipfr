# ShipFR guide

Everything the [README](../README.md) leaves out: the commands, where projects live, Git worktrees, repository bindings, the local service, the web app and coding agents. `shipfr --help` and `shipfr <command> --help` are always current.

## Commands

The examples use a project with the key `MYP` in `~/dev/my-project`. Every command takes `--json` for one JSON envelope on stdout ([the output contract](../packages/cli/docs/output.md)) and `--project <ref>` to work on a project other than the one you are in.

Every command is `shipfr <noun> <verb>`, such as `shipfr issue list`. Run `shipfr` alone first: it says where to start, how many projects are registered and which one you are in.
`shipfr --help` lists the commands by group, and `shipfr <noun> --help` ends with examples: the noun's usual steps and one line for a script.
`next` and `context` are shortcuts of `issue next` and `issue context`.

Turn on Tab completion for commands, flags and fixed values once, in the shell you use:

```bash
echo 'eval "$(shipfr completion bash)"' >> ~/.bashrc   # bash
echo 'eval "$(shipfr completion zsh)"' >> ~/.zshrc     # zsh, after compinit in that file
mkdir -p ~/.config/fish/completions && shipfr completion fish > ~/.config/fish/completions/shipfr.fish   # fish
```

The script never runs ShipFR when you press Tab, so it doesn't complete project keys or issue IDs. Make it again after an upgrade; `shipfr completion --help` has the other ways to load it.

### Projects

```bash
cd ~/dev/my-project
shipfr project add --init --key MYP   # start a project here (writes .shipfr/project.md)
shipfr project add                    # or register one that already exists here
shipfr project list
shipfr project show --json
shipfr workspace                      # where ShipFR keeps its registry

mv ~/dev/my-project ~/work/my-project
cd ~/work/my-project
shipfr project relocate               # point the registration here; the project's files are not touched

cd ~/work/my-project-clone             # a second copy, while ~/dev/my-project still holds it
shipfr project add --attach           # another checkout of the same issues (detach: shipfr project detach)
shipfr project add --fork             # or a new project with its own issues from here on

shipfr project archive MYP            # hide it from the sidebar, ready work and search, and stop its writes
shipfr project unarchive MYP          # bring it back
shipfr project unregister MYP         # forget it on this machine; `shipfr project add` in its folder brings it back
```

None of the three touches a project file: they change only this machine's registry, and each prints its undo. The web app's projects page archives and unarchives a project too, from the row's actions menu (Tab from the selected row, or click `…`); unregistering stays in the terminal. A project whose folder is missing or unmounted shows as unavailable, never as empty: name it by its UID or path (`shipfr project list` shows both), since its key is in the folder.

When a later ShipFR changes the file format, `shipfr project upgrade` moves a project's files to it ([Upgrade a project's format](#upgrade-a-projects-format)).

### Issues

```bash
shipfr issue create --title "Add email sign-in"   # writes .shipfr/issues/MYP-1-add-email-sign-in.md
shipfr issue create --title "Plan the launch" --priority high --labels ops,launch --due 2026-12-15 --body-file notes.md
shipfr issue list                     # the project's issues
shipfr issue list --status in_progress,review
shipfr issue show MYP-1               # one issue: fields, body, revision and problems
shipfr issue edit MYP-1 --status in_progress   # changes only the status value in the file
shipfr issue edit MYP-1 --title "Sign in with a passkey" --priority high --assignee dana --due 2026-12-15
shipfr issue edit MYP-1 --clear assignee,due   # writes null in place of each value
shipfr issue edit MYP-1 --delegate codex        # hands the work to an agent profile; the assignee stays accountable
shipfr issue edit MYP-1 --add-label ux --remove-label backend --estimate "2 days"
shipfr issue edit MYP-1 --body-file notes.md   # or --body-file - < notes.md; the frontmatter stays as it is
shipfr issue edit MYP-1 --input change.json --dry-run   # several changes from one JSON object; drop --dry-run to apply them in one write
shipfr issue create --title "Fix login" --idempotency-key "$(uuidgen)"   # applied at most once, even if run again
shipfr issue rank MYP-2 --top         # the manual order issue list follows (--bottom, --before/--after REF, --clear)
```

Sub-issues get dotted IDs and milestones group issues with their progress:

```bash
shipfr issue create --title "Send the code" --parent MYP-1   # MYP-1.1
shipfr issue list --parent MYP-1      # its children; issue edit MYP-1.1 --parent MYP-2 keeps the ID
shipfr milestone create --title "Email sign-in" --due 2026-12-20   # m-1
shipfr issue edit MYP-1 --milestone m-1   # --no-milestone takes it out; issue list --milestone m-1 filters
shipfr milestone list                 # each milestone's status and done out of total
shipfr milestone show m-1             # one milestone and its issues by state
shipfr milestone edit m-1 --status done
```

Epics group the issues of one larger piece of work, with the same progress; a new sub-issue is in its parent's epic:

```bash
shipfr epic create --title "Sign in"  # epic-1
shipfr issue edit MYP-1 --epic epic-1    # --no-epic takes it out; issue list --epic epic-1 (or none) filters
shipfr epic list                      # each epic's status and done out of the issues not canceled
shipfr epic show epic-1               # one epic and its issues by state
shipfr epic edit epic-1 --status done # done and canceled are your call
```

Cycles are optional spans of dates to plan issues into. Each is upcoming, current or past by today's date, with progress and days left; two cycles never share a day:

```bash
shipfr cycle create --starts 2026-12-07 --ends 2026-12-20  # cycle-1; the first needs both dates
shipfr cycle create --title "Polish"     # cycle-2 follows the latest, with the same length
shipfr issue edit MYP-1 --cycle current  # or next, cycle-2, --no-cycle; issue list --cycle current filters
shipfr cycle list                        # each cycle's dates, where it is in time and its progress
shipfr cycle move-unfinished cycle-1     # its issues not done move to the next cycle, each reported
```

Change many issues at once with `issue bulk`. It shows each issue and what changes, asks to confirm (`--yes` in a script, `--dry-run` to only look), then edits each on its own; one that fails, say because someone changed it meanwhile, fails alone and the command exits 1:

```bash
shipfr issue bulk MYP-1 MYP-2 WEB-7 --priority high        # issues of several projects
shipfr issue bulk --where status=todo --where label=web --cycle current   # issue list's filters as field=values
shipfr issue list --milestone m-1 --milestone m-2 --sort priority   # several values; sorted as the web sorts
```

Saved views keep a query you run often, as a file in `.shipfr/views/`; the web app lists them in the sidebar and the palette, and its Save view button saves the filter on screen:

```bash
shipfr view save --name "Todo work" --status todo --sort priority   # view-1
shipfr issue list --view view-1                 # its issues; more filter flags narrow it further
shipfr view edit view-1 --label web --drop sort # replace one filter, keep the rest
shipfr view remove view-1                       # deletes only its file
```

Releases record what shipped: shipping one freezes its done issues, the time and the commit in one write, and writes notes from those issues when it has none.

```bash
shipfr release create 0.12.0 --due 2026-12-20   # release-1, planned
shipfr issue edit MYP-1 --release 0.12.0        # --no-release takes it out; issue list --release release-1 filters
shipfr release ship 0.12.0                      # refused while issues are open: --leave-out MYP-2 or --move-open-to 0.13.0
shipfr release rollback 0.12.0 --reason "Broke sign in"   # records why; no issue changes
shipfr release notes 0.12.0                     # the notes the ship wrote: Added, Fixed, Changed; edit them with release edit --body-file
shipfr release changelog --output CHANGELOG.md  # every shipped release, newest first; replaces only a file ShipFR wrote
```

### Workflows, criteria and blocks

Each project follows a workflow: the simple preset (To Do, In Progress, Review, Done, Canceled), the software preset, or its own file. An issue moves only along it, and a refused move gives every reason.

```bash
shipfr workflow show                  # the states: slug, label, category, next, gates
shipfr workflow use software --map todo=ready   # switch presets (or <name>.md in .shipfr/workflows/)
shipfr workflow validate delivery.md  # check a workflow file; nothing in it is ever run
shipfr issue move MYP-1 --to in_progress   # --check to ask first, --override --reason to force
shipfr issue ac add MYP-2 "A revoked link says so"   # acceptance criteria AC-1 up; issue dod for Definition of Done
shipfr issue ac check MYP-2 AC-1
shipfr issue dep add MYP-2 MYP-1      # MYP-2 waits on MYP-1; a cycle is refused
shipfr issue dep add MYP-2 WEB-7      # or on an issue of another registered project
shipfr issue deps MYP-2               # what it waits on and blocks, across projects
shipfr issue dep remove MYP-2 MYP-1
shipfr issue relate MYP-2 WEB-7       # related, shown on both issues; unrelate removes it from either side
shipfr issue duplicate MYP-3 --of MYP-2   # closes MYP-3 as Canceled; --keep-status keeps it, --clear unmarks
shipfr issue block MYP-1 --type decision --reason "Which provider?" --next "Dana picks one"   # keeps its status
shipfr issue unblock MYP-1 && shipfr issue list --blocked
```

### Notes and comments

```bash
shipfr issue note MYP-2 --body-file - < note.md   # a dated entry in ## Notes; --section plan --set replaces ## Plan
shipfr issue comment MYP-2 "Tried it on Safari: works"   # its own file, .shipfr/comments/MYP-2-c1.md
shipfr issue comments MYP-2           # every comment, oldest first; issue show lists the latest 20
```

### Git links

```bash
shipfr issue link MYP-2 --pr https://github.com/me/app/pull/12   # its own file, .shipfr/git-links/MYP-2-g1.md
shipfr issue link MYP-2 --branch myp-2-login --path src/login.ts # as told: no Git or network needed
shipfr issue link MYP-2 --checkout --base main # from your checkout: branch, head, origin, the paths changed since main
shipfr issue link MYP-2 --pr https://github.com/me/app/pull/12 --merge-commit 3310adc  # it merged, as you tell it
shipfr issue unlink MYP-2 MYP-2-g2    # removes that link; the history keeps it
shipfr issue links MYP-2              # the current links; --history lists every record
```

Each change is a new record, and the same facts again write nothing.
A branch name is never shown as proof of a merge: a pull request is merged only as someone told it, and `issue show` names who.
It also asks your local Git, without fetching, whether the merge commit, a branch's head or a commit is in the base branch, and lists the branches and revisions the issue's executions handed over.
An agent's context pack (`shipfr context MYP-2`) lists the same links, and evidence recorded with `--commit` says when its commit differs from the one the branch was linked at ("made at 4f1e2ab; branch myp-2-login was linked at 9d81b07"), without making it stale. A linked head is where the branch was when linked: link it again to record where it is now.

### Claims and agent work

```bash
shipfr issue ready                    # what can start now: unclaimed, unblocked, prerequisites done, by priority
shipfr next --claim --actor claude-1  # take the first of them and claim it in one step (exit 3 when nothing is ready)
shipfr issue claim MYP-1 --actor dana # a 60-minute lease: anyone else claiming it is told who holds it and until when
shipfr issue edit MYP-1 --status done --actor dana   # on a claimed issue only the holder changes the status
shipfr execution start MYP-2 --actor dana   # claim it and open an execution: the record of this claim's work, and where it works
shipfr execution progress MYP-2 --summary "Moved to a worktree" --checkout --actor dana   # record where the work is now
shipfr context MYP-2                  # everything an agent needs for MYP-2 in one bounded read
shipfr execution list                 # each execution's state, newest first; execution show MYP-2-e1 reads one
shipfr issue submit MYP-2 --summary "Shared trips open by link" --revision 4f2a9c1 --actor dana   # to review; releases the claim
shipfr issue release MYP-1 --actor dana
shipfr project reset-claims --actor dana   # ends every live claim in the project
shipfr activity                       # who changed what in this project, newest first; --all for every project
shipfr activity --actor claude-1 --kind issue.moved   # one person or agent, one kind of change
```

An execution records what runs it and where it works ([ADR 0030](adr/0030-runs-runners-workspaces-dispatch-and-controls.md)). Started in a Git work tree, it notes the repository, branch, the worktree's name (never its path), how the work is kept apart (`shared` in the registered checkout, `worktree`, or `clone`) and the changed paths; outside Git it notes nothing. A harness names itself with `SHIPFR_RUNNER` (or `--runner`); an MCP session is its own runner. `issue show`, `execution show` and `list`, the context pack and the web app's agents views show both. Two live executions that change the same paths, or work in the same worktree, each warn about the other, so agents can split the work before it collides; the warning is advice, never a lock.

Every change is kept in this machine's activity log for 90 days (at most 100,000 entries), whether it was made in the terminal, by an agent over MCP, in the web app or, while the service runs, in an editor. It is never written to your project ([ADR 0024](adr/0024-activity-is-a-machine-local-log.md)). You can keep it shorter, narrow it or turn it off ([retention](#choose-what-shipfr-keeps)).

### Documents, decisions and search

A project's docs are mounted where they are, never copied, and linked from its issues. In the web app a long document has a table of contents beside it, and a link to `other.md#section` or `#section` lands on that heading.
A wiki link names a document by record ID, path or file name: `[[decision-3]]`, `[[docs/releasing.md]]`, `[[releasing#tags|the tags]]`. ShipFR opens it in the web app and counts it under the document's Linked from; one that names no document, or more than one, is marked. Outside ShipFR it shows as written.
A link that names no document, or more than one, is a warning on the document or issue, with its line and why; `shipfr doc links --problems` and the Broken links entry in the web app's docs view list every one in the project.
Edit (or E) opens a document's Markdown source, frontmatter included; ⌘S saves exactly what you typed, keeping the file's line endings. If the file changes on disk while you edit, your text is kept and the editor offers theirs. A mount with `editable: false` stays read-only and says so.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/doc-dark.webp">
  <img src="assets/doc-light.webp" alt="A mounted document in the web app, with the issues that link to it and its table of contents">
</picture>

```bash
shipfr doc mount docs --exclude drafts   # one item in .shipfr/project.md
shipfr doc mount README.md            # a single file works too, and so does the project root (.)
shipfr doc list                       # every mounted document by path, with its title
shipfr doc show docs/guide.md         # one document, read in place, with the issues that link to it
shipfr doc links --problems           # every broken or ambiguous link to a document, by file and line
shipfr doc create docs/setup.md --body-file setup.md   # a new document inside a mount, never over a file
shipfr doc create decisions --series decision --title "Keep notes in Markdown"   # the next decision-<n>
shipfr doc show decision-1            # a record by its ID; doc list --series decision --status proposed filters
shipfr doc update decision-1 --status accepted   # refused if the file changed since it was read
echo "Ran it on Linux." | shipfr doc append docs/setup.md --heading Notes --body-file -   # at the end of that section
shipfr doc rename docs/setup.md docs/install.md --dry-run   # every link it would rewrite; --plan <digest> applies it
shipfr doc update docs/spec.md --type spec --owner dana   # a lifecycle; --clear owner removes it
shipfr doc review docs/spec.md        # reviewed today; doc show says "changed since review" after a body edit
shipfr doc archive docs/old-spec.md   # archived_at today, the file stays put; doc list --archived shows it, search ranks it last
shipfr issue edit MYP-1 --add-doc docs/guide.md   # link a document; --remove-doc unlinks
shipfr issue create --title "Write the setup" --add-doc docs/setup.md   # link a document at creation
shipfr search import recovery         # issues, documents and comments with those words (or an ID, or a path)
shipfr search login --all             # in every registered project
shipfr index status                   # the index is a copy ShipFR can delete and rebuild: index rebuild
```

### Importing from Backlog.md

```bash
shipfr import backlog-md backlog --dry-run   # what it would write and what doesn't map; writes nothing
shipfr import backlog-md backlog --apply --source-revision sha256:…   # import once, all or nothing
shipfr import backlog-md backlog --verify    # check both levels: the project against the plan, the source as read
```

`import backlog` still works as an alias. Into a project you already use, the import adds records only: a taken ID gets the project's next number, nothing is written over, and `--apply` also takes the `--plan-revision` the dry run prints ([importing into a project in use](importing.md#importing-into-a-project-in-use)). The import runs on [ADR 0019](adr/0019-importing-from-any-source.md)'s pipeline: a reader turns the folder into bundle records, then one shared planner, apply and check take them ([core's import notes](../packages/core/docs/import.md)).

### Importing from any tracker

A tracker ShipFR doesn't know comes in through an import bundle, a JSON Lines file that a converter you write produces ([importing from any tracker](importing.md)):

```bash
shipfr import schema > bundle-schema.json   # the JSON Schema every line of a bundle matches
shipfr import check bundle.jsonl            # each problem by line; writes nothing
shipfr import bundle bundle.jsonl --init    # write .shipfr/imports/<name>.md, the mapping, pre-filled
shipfr import bundle bundle.jsonl --dry-run # what it would write; refuses while a value is "?"
shipfr import bundle bundle.jsonl --apply --source-revision sha256:… --config-revision sha256:…
shipfr import bundle bundle.jsonl --verify  # the project against what the import makes of the bundle
```

The mapping file is yours to edit and commit; it also records the import's origin.
A spreadsheet or a JSON export needs no converter (`shipfr import csv`, `shipfr import json`, with recipes for Linear's and Jira's CSV), and neither does Markdown: a folder of notes imports an issue per file, and one file an issue per heading or per task item, with the same steps ([importing Markdown](importing.md#importing-markdown)):

```bash
shipfr import markdown TODO.md --init      # split: task for a TODO list; maps unchecked and checked for you
shipfr import markdown TODO.md --dry-run   # each issue with its source, TODO.md#1, TODO.md#2, ...
```

### Exporting a project

`shipfr export bundle` writes the project as an import bundle, for another tool to read or another ShipFR to import ([exporting](importing.md#exporting-a-project)):

```bash
shipfr export bundle > bundle.jsonl               # the bundle on stdout, a summary on stderr
shipfr export bundle --output bundle.jsonl --json # the summary as data, with what the bundle can't hold
```

It writes nothing in the project, and the same project gives the same bytes, so two exports can be diffed.

`shipfr export archive` writes the project's files as they are into one zip, with a manifest, to move the project or keep a copy ([the archive](importing.md#exporting-an-archive)):

```bash
shipfr export archive                             # <project folder>.zip here; never replaces a file
shipfr export archive --output ~/out/atlas.zip --json
unzip atlas.zip && cd atlas && shipfr project add # on another machine: the same project
```

It holds everything under `.shipfr/`, the mounts' documents, the images in them and the images issues show; claims, activity, the index and this machine's paths stay out, and `shipfr-export.json` lists every file with its SHA-256 and says what is left out.

### Sharing a read-only site

`shipfr export site` writes the issues, documents and decisions you pick as a folder of HTML pages, to share with someone who has no ShipFR: zip it, put it on a drive or a static host, or open `index.html` straight from the disk ([the command](../packages/cli/docs/output.md#exporting-a-static-site), [ADR 0034](adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#a-read-only-static-site-ship-202-calls-10-11-12)):

```bash
shipfr export site --status done --decisions          # finished work and decisions, in <project folder>-site here
shipfr export site --issues ATL-1,ATL-4 --docs docs   # two issues and every document of the docs mount
shipfr export site --view view-1 --comments --output ~/out/launch-site --title "Launch"
```

- **You choose what is in it.** With no selection it refuses, naming the flags; nothing is shared by accident. Comments are in only with `--comments`.
- **It works with no server and makes no request.** Links between pages work from `file://`, `index.html` searches every page by ID, title and text, and light and dark follow the reader's system.
- **A link to something left out** is plain text titled "Not in this snapshot", never a broken link; `shipfr-site.json` lists each one, and every page and file with its SHA-256.
- **A secret stops it.** A page holding an API key, a token or a private key is refused with `content.secret`, naming the file and line; `--allow-secret` writes it anyway and says so.
- **It never replaces a folder** and writes nothing in the project. The same selection gives the same bytes, so two sites can be diffed.

To keep a recovery copy with the project's claims, executions and review key, and restore it on another machine, see [Back up, restore and upgrade](#back-up-restore-and-upgrade).

## Back up, restore and upgrade

Three commands keep a project safe across machines and ShipFR versions ([ADR 0032](adr/0032-backup-restore-and-format-upgrades.md)):

- `shipfr backup create` makes one zip of a project with its working state on this machine.
- `shipfr backup restore` brings it back on another machine (or this one), and `--verify` checks it at any time later.
- `shipfr project upgrade` moves a project's files to a newer format, with a dry run first and a backup before it writes.

### Back up a project

A backup is the project's [archive](#exporting-a-project) plus the project's claims and executions from this machine and the review key, so approvals still verify after a restore:

```bash
shipfr backup create --dry-run           # what it would hold, every link that leaves it and what it leaves out; writes nothing
shipfr backup create                     # into the data folder's backups/, as ATL-20261208T101500Z.zip
shipfr backup create --output ~/safe/atlas.zip --no-review-key
shipfr backup list                       # the backups in backups/, newest first
```

A backup file is readable only by you (0600) and holds the review key unless `--no-review-key`: keep it as you keep the data folder. It never replaces a file, and a project file that changes while it runs stops it with `export.changed`. MCP's `backup_create` and `backup_list` and the HTTP API write only into `backups/`.

### Restore it on another machine

On the other machine, `shipfr backup restore` brings it back with the same UID, IDs and files, registered, with no claim live:

```bash
shipfr backup restore ATL-20261208T101500Z.zip --dry-run   # checks every entry, says what it would do and which links it would lose; writes nothing
shipfr backup restore ATL-20261208T101500Z.zip             # into ~/ShipFR/atlas, a new folder; --into <folder> for another
shipfr backup restore ATL-20261208T101500Z.zip --verify    # any time later: is anything the source had lost here? writes nothing
shipfr backup trust ATL-20261208T101500Z.zip               # later, at a terminal: trust its key for the approvals it carried
```

Each answers the restore report: the identity of every record, the files, the links, the attachments, the approvals, the runtime state restored and left out, the work to pick up and the index. A link that resolved on the source and won't here is listed with why (another project not registered here, a repository not bound here, a file the backup doesn't hold); one already broken on the source is listed apart, never as a loss. `--verify` exits 5 (`restore.differences`) when it finds a loss, such as a file edited by hand since the restore.

It never writes into a folder that holds anything, and run again after an interruption, it finishes. At a terminal it shows the backup's review key and the approvals it would verify, and asks before trusting it; through MCP's `backup_restore`, the HTTP API or `--json` it never does, and the approvals show unverified until you run `backup trust`.

Moving a project to a new laptop, from its folder on the old one:

```bash
shipfr backup create                              # prints the backup's path; copy that file to the new laptop
shipfr backup restore ATL-20261208T101500Z.zip    # there: ~/ShipFR/atlas, registered, its index built
cd ~/ShipFR/atlas && shipfr issue list            # the same issues, with no claim live
shipfr issue claim ATL-43 --start                 # pick up the work; execution show ATL-43-e1 has the last handoff
```

A link to another project's issue, such as a dependency on `BAG-1`, is listed as lost until that project is restored or registered here too; `--verify` then finds nothing lost.

### Upgrade a project's format

When a later ShipFR changes the file format, it upgrades a project only when you ask, never on a read:

```bash
shipfr project upgrade --dry-run                          # each file's diff, the files it leaves and a plan revision; writes nothing
shipfr project upgrade --apply --plan-revision sha256:…   # a backup first, then each file
```

`--apply` backs the project up into `backups/` as `<KEY>-<stamp>-pre-upgrade.zip` (without the review key), then upgrades each file by its own write, keeping unknown keys, comments and bodies byte for byte. A plan that changed since the dry run (`upgrade.stale_plan`) or a file that did (`conflict.stale_revision`) stops it with nothing lost; run it again after an interruption to finish. This ShipFR has no format change yet, so it answers that there is nothing to upgrade.

## Keep projects in the ShipFR home

```bash
shipfr project create ATL --name Atlas   # makes ~/ShipFR/atlas/: .shipfr/project.md, docs/ and decisions/, registered
cd ~/ShipFR/atlas && shipfr issue create --title "Plan the launch"
shipfr home                              # the home, its Git state and its projects
shipfr home set ~/work/projects          # make new projects there; registered projects stay where they are
shipfr project list                      # home and folder projects together: IN says which
```

The home is one folder of project folders, each a normal project with its knowledge beside it (`docs/` and `decisions/`, mounted as `docs` and `decisions`) and no code repository needed.

- It is `~/ShipFR` unless `shipfr home set` chose another; `SHIPFR_PROJECTS_HOME` (an absolute path) overrides both for one command.
- It holds nothing local to this machine, so it can be a Git repository you clone elsewhere. ShipFR reads its Git state and never commits. On a fresh clone, `shipfr home` gives each project's `shipfr project add` command.

Why: [ADR 0016](adr/0016-the-shipfr-home-and-repository-bindings.md).

## Work from Git worktrees

```bash
cd ~/dev/my-project && git switch main       # register the checkout that stays on the main branch
shipfr project add
git worktree add ../my-project-feat -b feat  # agents work in worktrees of their own
cd ../my-project-feat
shipfr issue list                            # the same queue, "(from worktree ~/dev/my-project-feat)"
shipfr issue edit MYP-1 --status in_progress # written in ~/dev/my-project/.shipfr/issues/
```

Every worktree of a registered project's repository works on the registered checkout's `.shipfr/`, never its own copy, so agents in separate worktrees share one queue, one set of claims and one event stream. `--json` names the worktree as `meta.worktree`.

**Keep the registered checkout on its home branch** (the branch it was on at `project add`) and do feature work in other worktrees. While it is on another branch, reads still work with a warning, but writes and claims fail with `conflict.branch_switched` (exit 4), whose hint gives the command to switch back. `shipfr project relocate` makes the current branch the home branch instead, or, run in another worktree, moves the queue there.

A project outside Git works the same, and so does a machine without `git`. Why: [ADR 0008](adr/0008-worktrees-share-the-registered-checkouts-queue.md).

## A second copy of a project

A second clone, a copied folder or a synced folder holds the same project, with the same UID. While the registered folder still holds it, ShipFR asks what the copy is ([ADR 0034](adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)):

```bash
cd ~/work/my-project-clone
shipfr project add
# MYP (uid 019b…) is registered at ~/dev/my-project, which still holds it.
# Is ~/work/my-project-clone
#   1) another checkout of MYP, sharing its issues, or
#   2) a fork: a new project with its own issues from here on?
# Answer 1 or 2:
```

- **Another checkout** (`shipfr project add --attach`): commands in the copy read and write the registered folder's `.shipfr/`, as a Git worktree's do, with or without Git, and say `(from checkout ~/work/my-project-clone)`. Nothing in either folder changes; the copy's own `.shipfr/` is ignored while it is attached, and ShipFR says how many of its files differ. `shipfr project detach` undoes it.
- **A fork** (`shipfr project add --fork [--name "My fork"]`): the copy becomes a new project with its own issues from here on. Only its `.shipfr/project.md` changes: a new `uid`, and the old one under `forked_from`. Every issue, comment, link, document and approved plan it carried stays as it is and is its own. It keeps the key, so name it by its path or UID with `--project`.

Without a terminal, `project add` needs `--attach` or `--fork` (`project.copy_found`, exit 4), and every other command in the copy says to run it. `shipfr project relocate` in an attached checkout moves the queue there and attaches the old folder in its place; when the two `.shipfr/` differ it asks first (`--accept-differences` without a terminal).

## Bind a project to its code repositories

A project can live outside the code it is about (in its own folder or the home) and bind that code's repositories. Commands and agents started in a bound repository, any of its worktrees or a folder inside its `path_base` then reach the project without `--project`.

```bash
cd ~/dev/my-code
shipfr project bind --project MYP          # the descriptor gains a repositories item
cd ../my-code-feat && shipfr issue list    # "(bound repository my-code, ~/dev/my-code-feat)"
shipfr project show                        # each repository: bound here, or not on this machine
shipfr project unbind my-code              # --local unbinds only this machine
```

- `--path-base apps/web` binds one folder of a monorepo (the longest `path_base` wins); `--key` names the repository.
- `--remote` or `--no-remote` choose what the descriptor records: `origin`'s URL by default, normalized to `github.com/owner/name`, never with a credential.
- A project's own `.shipfr/` nearer the folder always decides. A clone that isn't bound yet is told the exact `project bind` command.

Why: [ADR 0016](adr/0016-the-shipfr-home-and-repository-bindings.md).

## Check your setup

When something doesn't work, or after you install ShipFR, run the doctor first, in a project's folder or anywhere:

```bash
shipfr doctor            # this project, or every project outside one
shipfr doctor --all      # every registered project
shipfr doctor --links    # also every record link (blocked_by, related, parents), which reads every document
```

```text
ok      install/node      Node 26.13.1.
warn    install/mcp       No MCP client has an entry that starts shipfr mcp start (claude-code and codex looked at), so your agents don't reach ShipFR. (mcp.client_not_configured)
                          fix: Run `shipfr mcp setup claude-code --write` or `shipfr mcp setup codex --write`; then `shipfr mcp doctor` to test a live connection.
ok      data/folder       The data folder ~/.local/share/shipfr is yours alone.
…
No problems found, 1 warning, 14 ok; nothing was changed.
```

- It checks Node, `shipfr` on `PATH`, your MCP clients' entries, the data folder and its stores, the service, each project (its files, format, Git branch, copies in the home, attached checkouts, unfinished writes and forks, repository bindings, and in a fork its carried reviews and records), its document links and the search index.
- Each problem has a code and a fix: a command to run, or one step. Run each, then `shipfr doctor` again.
- It changes nothing: no file, no service started or stopped, no index rebuilt. It exits 5 when something fails, and 0 when there are only warnings.
- `shipfr mcp doctor` is the next step for agents: it starts the MCP server as a client would and tests a live connection.
- An agent can run the same checks with MCP's `health_check`; through the running service it skips the checks of your terminal's Node, `PATH` and client files, which only `shipfr doctor` sees.

Why: [ADR 0034](adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#shipfr-doctor-ship-147-call-3-go-note-2).

## Run the service

```bash
shipfr service start     # one background service for you, on 127.0.0.1
shipfr service status    # pid, address, version, uptime, requests answered, owner check
shipfr issue list        # now goes through the service: same output, exit code and file bytes
shipfr service stop
```

While the service runs, every command goes through it; when it doesn't, commands run in-process under the same lock files, so the two never write at once.

- It listens on 127.0.0.1 only (unless you [open it to your network](#open-the-board-from-another-machine)), needs a per-session token kept in a file only you can read, and stops by itself after 30 minutes with no request.
- `shipfr service set --port 50445` keeps one port for every start; without it the OS picks a free one each time. `service start --port` still sets one for a single start. A port another program holds is an error, never a silent other port.
- A crash leaves nothing that blocks the next start. A write that was interrupted is finished or undone at the next start or the next write to that project ([the write journal](../packages/store/docs/data-folder.md#the-write-journal)).
- Every write, from the CLI, an agent or the browser, is streamed to connected clients as a change event. Edits made outside ShipFR (your editor, `mv`, a `git checkout`) are streamed too, marked `external`, within about a second.

How it works: [ADR 0003](adr/0003-one-local-service-per-user.md), [ADR 0005](adr/0005-live-changes-from-the-local-service.md), [ADR 0006](adr/0006-watching-project-files.md) and [the HTTP API](../packages/service/docs/http-api.md).

## Open the web app

```bash
shipfr open                 # starts the service if needed and opens your browser on this project
shipfr open --no-browser    # prints the address instead
```

There is no sign-in: the board opens at `http://127.0.0.1:<port>/` in any browser on this machine. Other web pages you visit can't use it, since the service answers only its own pages at its own addresses. Another user account on this machine can't: on Linux and macOS the service answers only you, and refuses another user's connections, token or not ([below](#a-shared-machine)). With the network setting on, anyone on your network can read and edit every project ([below](#open-the-board-from-another-machine)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/board-dark.webp">
  <img src="assets/board-light.webp" alt="The web app's board: a project's issues in columns by status">
</picture>

- **Home and My work:** what needs attention, what is ready and what changed across every project, and your issues across them.
- **Inbox:** the questions and decisions agents asked you, across every project, answered in place (an option and Enter, or your text), withdrawn with a reason, or read once resolved; with the plans in review that wait for your approval. The sidebar counts what waits (G then N). `shipfr inbox` lists the same in a terminal.
- **Issues:** a project's issues grouped by workflow state, filtered and sorted, as a list or a board. Drag (or ⌥ ↑ ↓) to put issues in order; drag a card to another column to change its status where the workflow allows. Pick several with `X`, Shift-click or ⌘A and change their status, priority, assignee, labels, milestone, epic, cycle or release at once from the bar (or `S`, `P`, `A`); an issue someone changed meanwhile fails alone, with Retry failed.
- **An issue** opens as a full page or in a pane beside the list: its body rendered as Markdown (safely: no HTML, remote images or unsafe links; local images show, [below](#images-in-docs-and-issues)), criteria you can tick, sub-issues, milestone, links, claims and comments.
- **Edit in place:** title, status, priority, assignee, delegate and labels. A field someone else changed since you opened it shows both values; nothing is overwritten silently ([ADR 0020](adr/0020-browser-writes.md)).
- **Backlog, Blocked, Milestones, Epics, Cycles (once a project has one), Docs, Overview and Projects** views, and search across issues, documents and comments (`/`). The Projects view creates a project, and archives or unarchives one from its row's actions menu.
- **Agents:** each agent holding a claim, what it works on, when it was last heard from (`12 s ago`), whether it waits for you and its question, its phase and latest progress report; then recent handoffs and submits, each with its full record. An issue shows its agent's work the same way. Every project's agents, or one project's (G then A).
- **Activity:** who changed what and when, newest first, each change linked to its issue or document, live as changes happen, filtered by project, person or agent and kind. Every project's, or one project's (G then V).
- **Keyboard first:** ⌘K (Ctrl+K) opens the command palette; `?` lists every shortcut; `C` creates an issue; G then a letter goes to a view.
- **The status bar** says whether your edits saved, which conflicts wait, whether the page is live, the index's state and how many agents hold claims in the project (outside one, how many agent profiles you have), a link to the agents view, where Reset claims… is.

It follows your system's light or dark theme, or the one you pick, and updates live. How it works: [ADR 0007](adr/0007-the-web-app-packaging-and-sign-in.md), [ADR 0023](adr/0023-the-board-opens-without-signing-in.md) and [apps/web](../apps/web/README.md).

### Open the board from another machine

On a home server or a desktop you reach from a laptop, open your board at `http://<machine address>:<port>`:

```bash
shipfr service set --port 50445 --network   # kept in the data folder; off by default
shipfr service stop                          # a running service uses new settings once it restarts
shipfr open --no-browser                     # starts it, and prints its address here and at each network address
```

```text
Open ShipFR (Atlas, ATL) in a browser at:
On this machine:
http://127.0.0.1:50445/projects/ATL
From another machine on your network:
http://192.168.1.20:50445/projects/ATL
```

Open the network address on the other machine; there is no sign-in. `shipfr service status` lists the addresses.

- **Anyone on your network can read and edit every project.** There is no sign-in until teams and sync (M6, [ADR 0023](adr/0023-the-board-opens-without-signing-in.md)): guests on your Wi-Fi, other devices and Tailscale peers that can reach the port can open the board and change issues, as you. They can't stop the service, claim work or change mounts, imports or the home: those need the CLI on this machine. Turn the setting on only on a network whose people and devices you trust.
- **Only this machine's addresses, from private networks.** Use the IP address: a name such as `server.lan` is refused, since a rebound DNS name is how other web pages would reach the service. Requests from public addresses are refused too; private ranges (`192.168.x.x`, `10.x.x.x`, `172.16` to `172.31`, and `100.64/10`, which Tailscale uses) are answered.
- **Plain HTTP.** The connection isn't encrypted: anyone on the same network can read what passes. Limit the port with your firewall.
- **It doesn't stop when idle** while it listens on the network, so the board is there when you come back. `shipfr service set --no-network` and a restart go back to 127.0.0.1 only.

Limit the port to your local network with the firewall. On Linux with ufw:

```bash
sudo ufw allow from 192.168.1.0/24 to any port 50445 proto tcp
```

On macOS, the application firewall asks once whether `node` may accept incoming connections; allow it, or the other machine can't connect.

To start it at boot on Linux, run it as a systemd user service, `~/.config/systemd/user/shipfr.service`:

```ini
[Unit]
Description=ShipFR service

[Service]
ExecStart=/usr/bin/env shipfr service start --foreground
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now shipfr
loginctl enable-linger "$USER"   # keep it running while you are logged out
```

The unit must find `shipfr` on its `PATH` (`systemctl --user show-environment` lists it); otherwise write `shipfr`'s full path in `ExecStart`. A board left open reconnects after a restart, on the saved port.

Why and how: [ADR 0022](adr/0022-the-service-can-listen-on-the-local-network.md).

### A shared machine

On a machine other people log in to, each person runs their own service, with their own data folder and port. Yours answers only you:

- **Another user is refused.** On Linux and macOS, every connection from this machine (`127.0.0.1`, or with the network setting on, this machine's own address) is checked for the user at its other end; another user's is refused with `This ShipFR belongs to another user on this machine.`, even holding your token. They can't read the token either: `service.json` is readable only by you.
- **If the check can't tell** (it can't read `/proc/net/tcp`, or `lsof` is missing or too slow on macOS), the connection is refused too, and `service.log` says why once.
- **Your browser's preferences stay private.** Every server on `127.0.0.1` receives the browser's cookies, another user's too, so the names you go by and where you were in each project are sealed with a key only your service gives your page (`browser.key` in your data folder). If that file is damaged, the status bar says `Preferences kept for this page only`; remove it and reload, and a new one is made (you pick your names again).
- **One browser, one ShipFR.** Opening a ShipFR that uses another data folder (another `SHIPFR_HOME`) in the same browser clears your main one's recent lists and names: that ShipFR can't open them, so it reads them as absent and clears them.
- **Windows isn't checked yet.** `shipfr service status` says `Owner check  unavailable: another user on this machine can reach this service`; on Linux and macOS it says `Owner check  enforced`.

Why and how: [ADR 0033](adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#only-the-owner-reaches-the-service-ship-61-calls-2-3) and [its sealed preferences](adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#the-browsers-private-preferences-are-sealed-call-3).

### Images in docs and issues

An image saved in your project shows where a document or an issue body links it, by a path relative to the file:

```markdown
![Import flow](./img/flow.png)       <!-- in docs/guides/import.md: docs/guides/img/flow.png -->
![Sign-in screen](docs/img/signin.png)  <!-- in an issue body: relative to the project root -->
```

- **Where an image may be.** A document's image must be inside the same mounted folder as the document, and not in a folder its mount excludes. An issue's image can be anywhere in the project, except `.shipfr/`, hidden folders (`.git/`) and `node_modules`.
- **What shows.** PNG, JPEG, GIF and WebP, up to 10 MiB ([a limit you can set](#size-limits)) and 16384 px a side. SVG images don't show yet.
- **What doesn't.** Remote images (`https://…`) stay a chip with their address, because ShipFR never reaches the network. A missing file, one in the wrong place, one too large or one that isn't really an image shows a chip that says why, with its path.
- **Large media belongs in [Git LFS](https://git-lfs.com).** Keep screenshots and diagrams small, and track larger files with LFS so the repository stays light (`git lfs track "docs/media/**"`, then commit `.gitattributes`). A checkout that hasn't fetched them holds small pointer files instead, and their chips say "Git LFS file not fetched": run `git lfs pull` in the project, then reload the page.

An image you change on disk shows the next time its page reads the document or issue again. The rules: [ADR 0010](adr/0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-05-local-images-in-documents-and-issue-bodies-ship-3053).

## Use ShipFR from a coding agent

`shipfr mcp start` is an MCP server on stdio. Set up a client from the project's folder:

```bash
shipfr mcp setup claude-code --write   # adds ShipFR to the project's .mcp.json (without --write it only prints)
shipfr mcp setup codex --write         # adds ShipFR to Codex's config.toml
shipfr mcp doctor --client claude-code # shipfr on PATH, the project, the service, mcp start and its tools
```

Setup adds one entry and keeps every other byte of the client's file; a second run changes nothing. The agent starts the server in its own folder, so its calls use the project that folder is in, from any worktree of it. The full guide and every error with its fix: [mcp-setup.md](mcp-setup.md).

What the agent gets ([every tool](../packages/mcp/docs/tools.md)):

- **Find work:** the ready issues in order, and the next one claimed in the same step, so two agents never start the same issue.
- **Read:** issues, the context pack (everything for one issue in one bounded read, each part with its source, the project's `AGENTS.md` included), documents, workflows, milestones, epics, cycles and search.
- **Write:** create and edit issues, move them along the workflow, criteria, notes, comments, dependencies, blocks, documents and decisions. An edit needs the revision the agent read, so it never overwrites a change it hasn't seen.
- **Claims and executions:** claim, renew and release; report progress and hand off to the next session; submit for review, which records the summary and commit and releases the claim.

Each tool answers with the envelope `shipfr --json` prints, so an agent can branch on `error.code`. Every call goes through the local service, which `mcp start` starts when none runs, so several agents share one writer.

Starting agents on ready work: claim first (`shipfr next --claim`), then make the worktree and start the agent only if the claim is yours ([the launch recipe](../packages/mcp/docs/launch-recipe.md)). Why: [ADR 0004](adr/0004-mcp-through-the-local-service.md).

### The project's instructions in the context pack

Keep your conventions for agents in `AGENTS.md` in the project root (the folder that holds `.shipfr/`), and every context pack carries them:

- **Labelled apart:** a `## Project instructions` section after the issue, marked `Trust: project configuration`. It is the one text in the pack an agent should take as the project's own instructions. The issue, its handoffs, comments and linked documents stay reference data, to read as information.
- **Told when missing:** the pack's header always says what became of the file. With none it says `none (no AGENTS.md in the project root)`, which is not an error. A file too long for the budget is cut at a line or left out, as other texts are, and listed under `Left out:`. One larger than `limits.document_bytes` ([size limits](#size-limits)), or not UTF-8, is left out and named.
- **Read, never written:** ShipFR doesn't create or change `AGENTS.md`, and setup (`mcp setup --write`) touches only the client's own file.

A project in the home (`~/ShipFR`) reads the `AGENTS.md` in its own folder, not the one in a bound repository; an agent working in that repository gets that file from its own client. The fields are in [the output reference](../packages/cli/docs/output.md#the-context-pack).

### Agent profiles

Name each agent with a profile, so everything it does is attributed to it:

```bash
shipfr agent add claude-1 --client claude-code
shipfr mcp start --agent claude-1     # in the client's configuration
```

Its claims, every write's result (`meta.attribution`) and the change events then name the profile, the actor and the session. A profile is a label, not proof ([ADR 0014](adr/0014-agent-profiles-executions-handoffs-and-reconnects.md)).

## Keep secrets out of your files

Project files are meant to be committed and shared, so ShipFR refuses to write a secret into one:

```bash
shipfr issue note ATL-42 --body-file notes.md
# error: ATL-42's body would hold a secret (github_token, line 14), so nothing was written. (content.secret)
# hint: Remove it, or run the command again with --allow-secret if it is meant to be there.
```

- It looks for well-known formats only: private key blocks, AWS, GitHub, GitLab, Slack, Stripe, Anthropic, OpenAI, npm and Google keys, JSON Web Tokens, and the running service's own token. It names the pattern, the file and the line, never the value.
- Nothing is written on a refusal. `--allow-secret` (MCP's `allow_secret`; the web app asks `This looks like a secret (GitHub token). Save it anyway?`) writes it, warns `content.secret_allowed`, and the activity log marks the entry `(secret allowed)`.
- Only a new secret is refused: a file that already holds one (written by hand, say) still takes other edits, and `issue show` and `project show` warn `content.secret_suspected` where it is.
- Search never finds or shows a secret: the index stores it masked.
- Write examples as placeholders, such as `ghp_<token>` or `sk-ant-<your key>`, which never match.
- ShipFR never puts its token in a URL, and the service refuses a request with `token`, `access_token` or `key` in its query.

Why: [ADR 0033](adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#secrets-stay-out-ship-104-calls-4-5).

### Logs stay private

The service's log (`service/service.log` in the data folder, readable only by you, emptied at each start) and MCP's lines in your client's log never hold a request, an issue's or document's text, a search or a secret:

```text
2026-12-08T10:15:00.000Z service: started at http://127.0.0.1:4801 (pid 4242, shipfr 0.12.0)
2026-12-08T10:16:02.114Z watch: /home/dana/dev/atlas: EMFILE: too many open files; watching again in 500 ms
shipfr mcp: (ZodError)
```

- Every line is one line, with at most 500 characters of message; a secret or ShipFR's token is shown as `[redacted:github_token]` or `[redacted:shipfr_credential]`.
- A file that doesn't parse is logged by its error's class, never by the parser's message, which can quote the file.
- A crash is one `crash:` line with the error's class, where it happened and its masked message.
- Nothing is ever sent anywhere: there is no telemetry, analytics or license check.

Why: [ADR 0033](adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#private-logs-ship-105-call-6).

### Diagnostics, made only when you ask

When something breaks and someone asks what your ShipFR looks like, run this in any folder:

```bash
shipfr diagnostics
# Wrote the diagnostics to ~/dev/atlas/shipfr-diagnostics-20261208T104500Z.json (readable only by you):
#   shipfr       0.12.0, Node v26.13.1, linux x64, installed package
#   …
# Nothing was sent. Read it before you share it: ~/dev/atlas/shipfr-diagnostics-20261208T104500Z.json
```

- It writes one JSON file, readable only by you, and nothing else ever makes one. It never replaces a file (`diagnostics.exists`); `--output <file>` names another, and `--output -` prints it instead.
- It holds versions, your settings, the data folder's files and their modes (never a key's content), the service's state, each project by key with counts and diagnostic codes, and the service log's last 200 lines.
- It leaves out titles, bodies, labels, comments, documents, names, tokens and keys. A path reads `<ATL>/…` in a project (a record's file by its ID, `ATL-42-….md`, and any folder or file name you chose as `<folder>` or `<file>.md`), `~/<path>` elsewhere in your home and `<path>` anywhere else, and any secret still found is shown as `[redacted:github_token]` and counted under `redactions`, with those your project files hold.
- Nothing is sent: you read it and decide whether to share it. An agent asked for diagnostics asks you to run the command; MCP has no tool for it.

Why: [ADR 0033](adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#diagnostics-on-request-ship-105-ship-201-call-7).

## Size limits

ShipFR keeps files and requests to sizes you can change:

```bash
shipfr settings show                                  # each limit, its value and its bounds
shipfr settings set limits.document_bytes 2MiB        # sizes take B, KiB, MiB or GiB
shipfr settings unset limits.document_bytes           # back to the default
```

| Limit | Default | What it bounds |
| --- | --- | --- |
| `limits.document_bytes` | 1 MiB | any Markdown file ShipFR writes or reads: issues, documents, comments, execution and planning files |
| `limits.image_bytes` | 10 MiB | an image shown or archived |
| `limits.asset_bytes` | 64 MiB | any other file archived |
| `limits.request_bytes` | 8 MiB | one request to the service; a running service needs a restart to use a new value |
| `limits.bulk_items` | 500 | issues in one bulk edit |
| `limits.import_bytes` | 64 MiB | an import bundle |

- A write or an operation over a limit is refused with `limit.exceeded`, names the limit, and writes nothing.
- A file over `document_bytes` is still yours: ShipFR lists it as unreadable, or skips a document as too large, and never changes it. Raise the limit to read and edit it.
- The settings live in the data folder's `config.json`. Agents can read them (MCP's `settings_show`) but not change them.

Why: [ADR 0033](adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#size-limits-ship-107-calls-1-8).

## Choose what ShipFR keeps

Retention settings sit beside the limits in `config.json`, set with the same commands:

```bash
shipfr settings set retention.activity_days 30              # keep activity 30 days; 0 turns recording off
shipfr settings set retention.activity_kinds issue.moved,issue.created   # record only these kinds
shipfr settings set retention.evidence_days 365             # the age `shipfr prune` uses for evidence
shipfr settings set retention.transcripts refuse            # keep paths outside the project out of records
shipfr settings unset retention.activity_days               # back to the default
```

| Setting | Default | Values | What it chooses |
| --- | --- | --- | --- |
| `retention.activity_days` | 90 | 0 to 3,650 | how long the activity log keeps a change; 0 records nothing |
| `retention.activity_entries` | 100,000 | 1,000 to 1,000,000 | the most entries it keeps |
| `retention.activity_kinds` | every kind | kinds, separated by commas | which kinds of change it records |
| `retention.evidence_days` | none: kept | 1 to 36,500 | how old evidence must be for `shipfr prune` |
| `retention.executions_days` | none: kept | 1 to 36,500 | how long ago an execution must have ended for `shipfr prune` |
| `retention.transcripts` | `keep` | `keep` or `refuse` | whether a record may name a file outside the project |

- A change to the activity settings applies at the next write, with no restart, and a lower value prunes the log then. `shipfr activity` and the web app's Activity page say when recording is off and which kinds are left out.
- Nothing in your project is ever removed on its own. `shipfr prune` removes old records only when you run it.
- With `transcripts` set to `refuse`, an evidence artifact, an execution's link or a handoff's file that names a place outside the project (an absolute path, a home path such as `~/`, a Windows drive, a `file:` URL, or a path whose `..` leaves the project, such as an agent's session transcript) is refused with `retention.transcript_refused`, and nothing is written. Web links are always fine.

### Prune old evidence and executions

```bash
shipfr prune --dry-run --older-than 180     # list what would go; removes nothing
shipfr prune --older-than 180               # list, ask, then remove (--yes without a terminal)
shipfr prune --evidence                     # only evidence, by retention.evidence_days
```

- **What goes:** evidence older than the age on a done or canceled issue, or stale for every criterion it covers (a plan or criterion changed since); and executions that ended more than the age ago on a done or canceled issue, with no live claim.
- **What stays:** reviews, comments, requests, Git links, controls, issues and documents, always. A reopened issue's evidence stays until the issue is done again, and removing evidence never changes an issue's state.
- **Safe to run:** each file goes only if it is still the one listed, byte for byte. One edited since is kept, marked `changed since the list`, and the run exits 1 after the rest. A run killed partway is settled at the next write, as any write is.
- Each removal is an `evidence.removed` or `execution.removed` entry in the activity log. If your project is in Git, a commit made before keeps the files.
- Agents can't prune: MCP has no tool for it.

Why: [ADR 0033](adr/0033-trust-and-limits-owner-only-service-secrets-logs-diagnostics-limits-and-retention.md#retention-ship-201-call-9).

## Files and folders

- Issues are Markdown files in file format v1 ([ADR 0001](adr/0001-file-format-v1.md)), so they can also be written by hand.
- `SHIPFR_HOME` keeps the registry and runtime files somewhere other than the platform's user data folder, for example a temporary folder while trying ShipFR. It is the data folder, not the home where projects live (`SHIPFR_PROJECTS_HOME`). Every file ShipFR writes: [the data folder](../packages/store/docs/data-folder.md).
- Nothing ShipFR does reaches beyond your machine: the CLI, the service, MCP and the web app work with the network off.
