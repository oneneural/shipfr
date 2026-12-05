# ShipFR

ShipFR is a local-first work-management tool for developers and coding agents. The first milestone brings two projects, Markdown issues and linked documentation into one offline workflow across the CLI, MCP and web UI.

Product domain: shipfr.sh. Maintainer: OneNeural. This checkout is early: the `shipfr` command registers projects, keeps them when their folders move, lists and shows them and their issues, creates issues with the next readable ID, and changes an issue's title, status, priority, assignee, labels, estimate, due date and body, rewriting only those values in the file. `shipfr service start` runs one local service that every command then goes through, `shipfr mcp start` gives coding agents the same projects and issues over MCP, through that service, and `shipfr open` opens the web app, which opens on a Home of what needs attention, what is ready and what changed across every project and a My work view of your issues across them, shows your projects and their issues, creates issues, edits their fields in place, puts them in order by drag, moves them on a board by workflow state, and follows changes live. Agents list the ready work (what can be started now: unblocked, unclaimed, its prerequisites done), take the next ready issue and claim it in one step so two never take the same one, see who holds each claim in issue lists, retry a write safely (a write killed mid-way is recovered), and work from any Git worktree of a project on one shared queue. Each agent works under a named profile, so every claim and write names it; its work on an issue is an execution, a Markdown record of progress reports and handoffs that a new session resumes by its ID after a restart, and it ends by submitting the issue for review. `shipfr mcp setup` connects Claude Code or Codex in one step, `shipfr mcp doctor` checks the connection, and `shipfr context` (MCP's `issue_context`) gives an agent everything for an issue in one bounded read: its criteria, what completing it needs, its last handoff, its prerequisites and its linked docs. A project's docs are mounted where they are, never copied or written, linked from its issues, and searched with its issues offline through an index ShipFR can delete and rebuild. Each project follows a workflow (the simple or software preset, or its own file): an issue moves only along it, and a refused move says every reason, such as an acceptance criterion not yet checked. Issues carry acceptance criteria and the project's Definition of Done as checklists, ticked from the CLI, MCP or the browser, wait on other issues, and can be blocked with a reason while keeping their state. None of it needs Git: a project outside any repository, on a machine without `git`, works the same. Projects can live together in one home folder (`~/ShipFR`, made with `shipfr project create`) and bind the code repositories they are about, so a command or agent in any worktree of a bound repository reaches its project. Issues are listed in one manual order per project that `shipfr issue rank` sets, or a drag in the browser (ready work keeps priority first). Issues have sub-issues with dotted IDs (`ATL-42.1`), are grouped into milestones with their progress, and keep their plan, notes and summary as body sections; a project writes its own documents and numbered decision records (`decision-42`); and `shipfr import backlog` brings a Backlog.md folder in with a dry run first, all or nothing, then checks every record against its source. Issues are Markdown files in file format v1 ([ADR 0001](docs/adr/0001-file-format-v1.md)), so they can also be written by hand.

**License:** not chosen yet. The repo has no LICENSE file until the founder decides; the decision is tracked in ShipFR's own tracker, the project SHIP (doc-2).

## Install

Pre-releases are tarballs on [GitHub releases](https://github.com/oneneural/shipfr/releases); nothing is on npm yet. You need Node 26.13.1 or later, npm and the GitHub CLI with access to this repo.

```bash
cd "$(mktemp -d)"
gh release download v0.11.0-pre.4 --repo oneneural/shipfr --pattern 'shipfr-*'
shasum -a 256 -c shipfr-0.11.0-pre.4.tgz.sha256
npm install -g ./shipfr-0.11.0-pre.4.tgz
shipfr --version
```

The tarball has no dependencies, so the install needs no network, and nothing ShipFR does afterwards reaches beyond your machine: the CLI, the service, MCP and the web app work with the network off and make no outside request, not even for an image or a link in your docs ([the M1 journey](docs/m1-journey.md) and [the M2 journey](docs/m2-journey.md) run it all offline). Upgrade by installing a newer tarball the same way; remove it with `npm uninstall -g shipfr`. Cutting a release: [docs/releasing.md](docs/releasing.md).

## Develop, check and test

From a checkout you need Node 26.13.1 (`.node-version`) and pnpm 12.23.0 (`packageManager`; pnpm switches itself to it).

```bash
pnpm install
pnpm check     # build, the web app, types, Biome, sherif, knip, then every test (the browser tests need Google Chrome)
pnpm test      # every test
pnpm format    # fix formatting and import order
pnpm release:pack && pnpm release:smoke   # pack the installable tarball and smoke-test it
```

`pnpm check`, `pnpm release:pack` and `pnpm release:smoke` must pass locally before a pull request. The CI workflow that runs them on GitHub is disabled while the repo is private; the Release workflow runs them on every tag.

How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md). The rules for agents and people changing the code: [AGENTS.md](AGENTS.md). How it is built: [ARCHITECTURE.md](ARCHITECTURE.md).

## Try it from a checkout

```bash
pnpm install && pnpm build && pnpm build:web
alias shipfr="node $PWD/apps/shipfr/dist/bin.js"

cd ~/dev/my-project
shipfr project add --init --key MYP   # start a project here (writes .shipfr/project.md)
shipfr project list
shipfr project show --json
shipfr issue create --title "Add email sign-in"   # writes .shipfr/issues/MYP-1-add-email-sign-in.md
shipfr issue create --title "Plan the launch" --priority high --labels ops,launch --due 2026-12-15 --body-file notes.md
shipfr issue list                     # the project's issues, by number
shipfr issue list --status in_progress,review
shipfr issue ready                    # what you can start: unclaimed, unblocked To Do issues by priority, and what was left out
shipfr next --claim --actor ship-cl   # take the first of them and claim it in one step (exit 3, ready.none, when nothing is ready)
shipfr issue show MYP-1               # one issue: fields, body, revision and problems
shipfr issue create --title "Send the code" --parent MYP-1   # a child: MYP-1.1, the next number under MYP-1
shipfr issue list --parent MYP-1      # its children; issue edit MYP-1.1 --parent MYP-2 (or --no-parent) keeps the ID
shipfr milestone create --title "Email sign-in" --due 2026-12-20   # m-1: .shipfr/milestones/m-1-email-sign-in.md
shipfr issue edit MYP-1 --milestone m-1   # file it under m-1 (--no-milestone takes it out); issue list --milestone m-1 filters
shipfr milestone list                 # each milestone's status and done out of total
shipfr milestone show m-1             # one milestone and its issues by state
shipfr milestone edit m-1 --status done   # done is your call, even with open issues: progress still counts them
shipfr issue edit MYP-1 --status in_progress   # changes only the status value in the file
shipfr issue edit MYP-1 --title "Sign in with a passkey" --priority high --assignee dana --due 2026-12-15
shipfr issue edit MYP-1 --clear assignee,due    # writes null in place of each value
shipfr issue edit MYP-1 --add-label ux --remove-label backend --estimate "2 days"
shipfr issue edit MYP-1 --body-file notes.md    # or --body-file - < notes.md; the frontmatter stays as it is
shipfr issue edit MYP-1 --input change.json --dry-run   # several fields, criteria and links from one JSON object (or - for stdin): what would change, writing nothing; drop --dry-run to apply it in one write
shipfr issue create --title "Fix login" --idempotency-key "$(uuidgen)"   # safe to run again: applied at most once, even if the first run was killed
shipfr issue claim MYP-1 --actor dana  # a 60-minute lease: anyone else claiming it is told who holds it and until when
shipfr issue edit MYP-1 --status done --actor dana   # on a claimed issue only the holder changes the status
shipfr issue block MYP-1 --type decision --reason "Which provider?" --next "Dana picks one"   # keeps its status
shipfr issue unblock MYP-1 && shipfr issue list --blocked
shipfr workflow show                  # the project's states (simple without a workflow key): slug, label, category, next, gates
shipfr workflow use software --map todo=ready   # switch presets (or <name>.md in .shipfr/workflows/); writes only the workflow line and moved statuses
shipfr workflow validate delivery.md  # check a workflow file; nothing in it is ever run
shipfr issue move MYP-1 --to in_progress    # only along the workflow; a refused move lists every reason (--check, --override --reason)
shipfr issue rank MYP-2 --top         # the manual order issue list follows (--bottom, --before/--after REF, --clear); writes only its rank
shipfr issue dep add MYP-2 MYP-1      # MYP-2 waits on MYP-1; a cycle or another project's issue is refused
shipfr issue dep remove MYP-2 MYP-1
shipfr issue ac add MYP-2 "A revoked link says so"   # acceptance criteria AC-1 up; issue dod for Definition of Done
shipfr issue ac check MYP-2 AC-1     # one box character; issue show lists the items and progress
shipfr issue note MYP-2 --body-file - < note.md   # "2026-12-03 you: ..." appended to ## Notes; --section plan --set replaces ## Plan
shipfr issue comment MYP-2 "Tried it on Safari: works"   # an attributed comment, its own file .shipfr/comments/MYP-2-c1.md (or --body-file, - for stdin)
shipfr issue comments MYP-2          # every comment, oldest first; issue show lists the latest 20
shipfr execution start MYP-2 --actor dana   # claim it and open an execution, .shipfr/executions/MYP-2-e1.md: the record of this claim's work
shipfr context MYP-2                  # everything an agent needs for MYP-2 in one bounded read, each part with its source
shipfr execution list                 # each execution's state (running, released, expired...), newest first; execution show MYP-2-e1 reads one
shipfr issue submit MYP-2 --summary "Shared trips open by link" --revision 4f2a9c1 --actor dana   # to review under the claim: ends the execution as submitted, releases the claim
shipfr issue release MYP-1 --actor dana   # a release ends the claim's execution as released
shipfr project reset-claims --actor dana   # ends every live claim in the project, when the agents that held them are gone
shipfr doc mount docs --exclude drafts   # mount your docs folder where it is: one item in .shipfr/project.md
shipfr doc mount README.md            # a single Markdown file works too, and so does the project root (.)
shipfr doc list                       # every mounted document by path, with its title
shipfr doc show docs/guide.md         # one document, read in place, with the issues that link to it
shipfr import backlog backlog --dry-run   # what importing a Backlog.md folder (or a 1.57 project's root) would write and what doesn't map; writes nothing
shipfr import backlog backlog --apply --source-revision sha256:…   # import it, once, all or nothing
shipfr import backlog backlog --verify    # compare every imported record with the source
shipfr doc create docs/setup.md --body-file setup.md   # a new document inside a mount, never over a file
shipfr doc create decisions --series decision --title "Keep notes in Markdown"   # the next decision-<n>, with id, title, date and status
shipfr doc show decision-1            # a record by its ID; doc list --series decision --status proposed filters them
shipfr doc update decision-1 --status accepted   # a key spliced, or --body-file for the body; refused if the file changed since it was read
shipfr issue edit MYP-1 --add-doc docs/guide.md   # link a document to an issue; issue show lists it, --remove-doc unlinks
shipfr search import recovery         # issues, documents and comments with those words, always current (or MYP-1, or a path)
shipfr search login --all             # in every registered project
shipfr index status                   # the search index is a copy ShipFR can delete and rebuild: index rebuild
shipfr workspace                      # where ShipFR keeps its registry

mv ~/dev/my-project ~/work/my-project
cd ~/work/my-project
shipfr project relocate               # point the registration here; the project's files are not touched
```

## Keep projects in the ShipFR home

```bash
shipfr project create ATL --name Atlas   # makes ~/ShipFR/atlas/: .shipfr/project.md, docs/ and decisions/, registered
cd ~/ShipFR/atlas && shipfr issue create --title "Plan the launch"
shipfr home                              # the home, its Git state and its projects, with the project add command for any not registered here
shipfr home set ~/Projects/shipfr-home   # make new projects there; projects already registered stay where they are
shipfr project list                      # home projects and folder projects together: IN says home or folder
```

The home is one folder of project folders, each a normal project with its knowledge beside it (`docs/` and `decisions/`, mounted as `docs` and `decisions`), and no code repository needed. It is `~/ShipFR` unless `shipfr home set` chose another; `SHIPFR_PROJECTS_HOME` (an absolute path) overrides both for the command it is set for. It holds nothing local to this machine, so it can be a Git repository you clone elsewhere: ShipFR reads its Git state and never commits, and on a fresh clone `shipfr home` gives each project's `shipfr project add` command. A project in a repository of its own (`project add`) works as before, beside them. Why: [ADR 0016](docs/adr/0016-the-shipfr-home-and-repository-bindings.md).

## Work from Git worktrees

```bash
cd ~/dev/my-project && git switch main       # register the checkout that stays on the main branch
shipfr project add
git worktree add ../my-project-feat -b feat  # agents work in worktrees of their own
cd ../my-project-feat
shipfr issue list                            # the same queue: "MYP  My project  ~/dev/my-project  (from worktree ~/dev/my-project-feat)"
shipfr issue edit MYP-1 --status in_progress # written in ~/dev/my-project/.shipfr/issues/, ready to commit there
```

Every Git worktree of a registered project's repository works on the registered checkout's `.shipfr/`, never its own copy, so agents in separate worktrees share one queue, one set of claims and one event stream; `--json` names the worktree as `meta.worktree`. **Keep the registered checkout on its home branch** (the branch it was on at `project add`) and do feature work in other worktrees: while the registered checkout is on another branch or a detached HEAD, reads still work with a warning, but writes and claims fail with `conflict.branch_switched` (exit 4), whose hint gives the command to switch back. Switching back resumes at once; `shipfr project relocate` in the registered checkout makes its current branch the home branch instead, and run in another worktree moves the queue there. A project outside Git works as before. Each command in a repository runs `git` once or twice (about 10 ms each). Why: [ADR 0008](docs/adr/0008-worktrees-share-the-registered-checkouts-queue.md).

## Bind a project to its code repositories

A project can live outside the code it is about (in its own folder or the ShipFR home) and bind that code's Git repositories, so commands and agents started in a bound repository, any of its worktrees or a folder inside its `path_base` reach the project with no `--project`:

```bash
cd ~/dev/my-code
shipfr project bind --project MYP          # the descriptor gains a `repositories` item; this machine records where it is
cd ../my-code-feat && shipfr issue list    # "MYP  My project  ~/ShipFR/my-project  (bound repository my-code, ~/dev/my-code-feat)"
shipfr project show                        # each repository: bound here, or not bound on this machine
shipfr project unbind my-code              # both halves; --local only this machine's
```

`--path-base apps/web` binds one folder of a monorepo (the longest `path_base` wins), `--key` names the repository, and `--remote` or `--no-remote` choose what the descriptor records (`origin`'s URL by default, normalized to `github.com/owner/name`, never with a credential). A project's own `.shipfr/` nearer the folder always decides; a repository and `path_base` reach one project only. `--json` names the route as `meta.binding`, MCP's `server_info` as `route`, `mcp setup claude-code --write` writes `.mcp.json` in the bound checkout, and the context pack lists the repositories. A clone that isn't bound yet is told the exact `project bind` command. Why: [ADR 0016](docs/adr/0016-the-shipfr-home-and-repository-bindings.md).

## Run the service

```bash
shipfr service start     # one background service for you, on 127.0.0.1; prints its address and pid
shipfr service status    # running or not, pid, address, version, uptime, requests answered
shipfr issue list        # now goes through the service: same output, exit code and file bytes
shipfr service stop
```

While the service runs, every command goes through it; when it doesn't, commands run in-process as before, under the same lock files, so the two never write at once. It listens on 127.0.0.1 only, needs a per-session token kept in a file only you can read, and stops by itself after 30 minutes with no request. A service killed or crashed leaves nothing that blocks the next start, and a write any ShipFR process was making when it was killed is finished or undone when the service next starts, or by the next write to that project ([the write journal](packages/store/docs/data-folder.md#the-write-journal)). `shipfr service stop` returns once the service has exited. Every write made through the service, from the CLI or an agent, is also streamed to connected clients as a change event (`GET /v1/events`, with the same token), which is what the web app uses to update live; an open stream keeps the service running. Edits made outside ShipFR while it runs (your editor, `mv`, `rm`, a `git checkout`) are streamed too, marked `external`, about half a second later (within 5 s while macOS drops file events, then about a second), and so are changes to mounted documents (`document.changed`). How it works: [ADR 0003](docs/adr/0003-one-local-service-per-user.md), [ADR 0005](docs/adr/0005-live-changes-from-the-local-service.md), [ADR 0006](docs/adr/0006-watching-project-files.md) and [the HTTP API](packages/service/docs/http-api.md).

## Open the web app

```bash
shipfr open                 # starts the service if needed and opens your browser, signed in, on this project
shipfr open --no-browser    # prints the sign-in link instead; it works once, within 60 s
```

The web app lists every registered project and its issues, grouped by status, and the issue you pick as a full page with its properties beside it (its body rendered as Markdown, with no HTML, images or unsafe links; issue IDs link to their issues with their live status, and GitHub's callouts and `<details>` sections render as on GitHub), and updates live as you, an agent or your editor change things. ↑ ↓ move, Enter opens, Esc goes back to the list where you left it, and the URL names the issue, so a link opens the same view. Docs (G then D) shows a project's mounted documents as a tree and opens one with its text rendered safely (code highlighted, no HTML or images), its frontmatter and the issues that link to it; an issue lists its linked docs. An issue shows its parent, its sub-issues with their states and its milestone; Milestones (G then M) lists each milestone with its progress and opens one with its issues by state; decisions are grouped with their status in Docs, and `decision-42` or `doc-1` in any text links to its document; Overview (G then O) shows where a project lives (the home or its own folder, also marked in the sidebar) and the code repositories it binds. `/` (or Search in the sidebar) searches issues and documents as you type, in the project you are in or in all of them; an exact ID or path comes first and Enter opens it, and the status bar shows whether the search index is up to date. Projects (G then P, or Projects in the sidebar) lists every registered project with its key, health, where it lives, its open issues and its last change, and says how to fix one that is missing or invalid; New project there (or the sidebar's +, or the palette) creates a project in the ShipFR home from the browser, as `shipfr project create` does, and opens it; with no project yet, the first screen offers the same. ⌘K (Ctrl+K elsewhere) opens a command palette from any screen: type to go to a project, one of its views, an issue by ID or title, or a document, or to change the selected or open issue's status, priority or assignee, create an issue, or switch the theme or how issues open; each command shows its shortcut. The whole app works from the keyboard with one shortcut map: `?` lists every shortcut, G then P goes to Projects, G then O, I, B, X, M, D or S to a project's Overview, Issues, Backlog, Blocked, Milestones, Docs or search, ⌘⇧P switches project, S, P and A change the selected or open issue's status, priority and assignee, and B goes back to the issue and view you came from; no single key acts while you type or while a menu or dialog is open. The status bar also says whether your edits saved (or why not), which conflicts wait for you, whether the page is connected, and which agents hold claims in the project, with who holds what until when; Reset claims… there ends them all, as `shipfr project reset-claims` does, after a confirmation that names how many and whose. `C` creates an issue from the list with a title and a status; an issue's title, status, priority, assignee and labels edit in place, the status offering only the workflow's moves and saying why a gate refuses one, and a field someone else changed since you opened it shows both values for you to keep yours or take theirs, never overwritten silently ([ADR 0020](docs/adr/0020-browser-writes.md)). Drag an issue within its status group, or press ⌥ ↑ ↓ (with Shift for the group's top or bottom), to put it in order, the same move as `shipfr issue rank`; a move that can't land says why and the list goes back to the stored order. Board (beside List, remembered) shows a column per workflow state: drag a card to another column, or press ⌥ ← →, to change its status where the workflow allows, and within its column to put it in order; a refused move puts the card back and says why under it. Backlog (G then B) and Blocked (G then X) sit beside Issues with their counts: the backlog is the workflow's backlog states in order (the software preset's Triage and Specification; the simple preset has none), and Blocked is every blocked issue by status with why, the next action and who takes it, each filtered and sorted like Issues. The service serves it on 127.0.0.1; the browser signs in with a one-time code swapped for a cookie, so the service's token never reaches the page. A browser stays signed in until the service stops; then `shipfr open` again. It follows your system's light or dark theme, or the one you pick. How it works: [ADR 0007](docs/adr/0007-the-web-app-packaging-and-sign-in.md) and [apps/web](apps/web/README.md).

## Use ShipFR from a coding agent

`shipfr mcp start` is an MCP server on stdio. Set up Claude Code or Codex in one step from the project's folder, then check it:

```bash
shipfr mcp setup claude-code --write   # adds ShipFR to the project's .mcp.json (without --write it only prints)
shipfr mcp setup codex --write         # adds ShipFR to Codex's config.toml
shipfr mcp doctor --client claude-code # shipfr on PATH, the project, the service, mcp start and its tools
```

Setup adds one entry and keeps every other byte of the client's file; a second run changes nothing. The agent starts the server in its own folder, so calls use the project that folder is in unless they name another, also from another Git worktree of it ([above](#work-from-git-worktrees)). The guide, the tested clients and versions, and every error with its fix: [docs/mcp-setup.md](docs/mcp-setup.md). Other clients take the same entry by hand:

```json
{ "mcpServers": { "shipfr": { "command": "shipfr", "args": ["mcp", "start"] } } }
```

The agent gets thirty-nine tools: `project_list`, `project_show`, `issue_list`, `issue_ready` (what it can start now: ready issues in order, with what was left out), `issue_next` (the first of them, and with `claim: true` claimed for it in the same step, so two agents never start the same issue), `issue_show`, `issue_context` (everything for one issue in one bounded read, each part with its source), `doc_list` and `doc_show` (the project's mounted documentation, by path or record ID such as `decision-42`), `doc_create` and `doc_update` (write a document inside a mount, or number a new decision; an update needs the revision read), `search` (issues, documents and comments by words, ID or path), `workflow_show` (the project's workflow: its states and Definition of Done), `issue_create`, `issue_edit`, `issue_move` (along the workflow: a refused move lists every reason), `issue_rank` (the project's manual order: top, bottom, before or after another issue), `issue_block` and `issue_unblock` (blocked with a reason, keeping its status), `issue_dep_add` and `issue_dep_remove` (which issues it waits on), `issue_criteria` (add, check, uncheck or remove acceptance criteria and Definition of Done items), `issue_section` (append a dated note to an issue, or set its plan or summary), `issue_comment` and `issue_comments` (comment on an issue, attributed to the session, and read every comment; no claim needed, and two agents commenting at once both keep theirs), `milestone_list`, `milestone_show`, `milestone_create` and `milestone_edit` (milestones and their progress; `issue_edit` with `milestone` files an issue under one), `issue_claim`, `issue_renew` and `issue_release`, so two agents never work on one issue: a claim by another session is told who holds it and until when; `server_info` (this connection: the project its calls use, or why there is none, the protocol and the tools); and `execution_list` and `execution_show`, the record of each claim's work that `issue_claim` with `start: true` opens in `.shipfr/executions/`, with `execution_progress` and `execution_handoff` to report as it goes and hand off to the next session, and `issue_submit` to finish: it moves the issue to review by the workflow's rules, records the summary and commit on the execution and releases the claim. Pass `--actor <name>` in `args` to name who the agent claims as. Each answers with the envelope `shipfr --json` prints, so it can branch on `error.code`. An edit needs the `revision` the agent read, so it never overwrites a change it hasn't seen. Every call goes through the local service, which `mcp start` starts when none runs, so several agents share one writer. Starting agents on ready work: claim first (`issue_next` with `claim: true`, or `shipfr issue next --claim`), then make the worktree and start the agent only if the claim is yours ([the launch recipe](packages/mcp/docs/launch-recipe.md)). The tools: [packages/mcp/docs/tools.md](packages/mcp/docs/tools.md); why: [ADR 0004](docs/adr/0004-mcp-through-the-local-service.md).

Name each agent with a profile, so everything it does is attributed to it ([ADR 0014](docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md)): `shipfr agent add ship-cl --client claude-code` once, then `shipfr mcp start --agent ship-cl` in its configuration. Its claims, every write's result (`meta.attribution`) and the service's change events then name the profile, the actor and the session. A profile is a label, not proof.

`shipfr --help` lists every command. Set `SHIPFR_HOME` to keep the registry somewhere other than the platform's user data folder, for example a temporary folder while trying it; it is the data folder, not the home where projects live (`SHIPFR_PROJECTS_HOME`).

## Layout

```text
shipfr/
├── apps/
│   ├── shipfr/     the `shipfr` binary: wires the packages together and routes commands to the service
│   └── web/        the web app the service serves: React, TanStack Router and Query, Tailwind CSS, shadcn/ui
├── packages/
│   ├── contracts/  shared types: records, diagnostic and error codes, the API, the JSON envelope
│   ├── markdown/   source-preserving frontmatter parsing, field and list edits, new files, document titles
│   ├── core/       every rule: validation, project scope, issue queries, creating issues, field edits, documents
│   ├── store/      the data folder, the registry, project locks, the runtime store, the search index, the service's files and project files on disk
│   ├── service/    the local service: the HTTP API over ShipfrApi, its checks, the browser sign-in and its lifecycle
│   ├── client/     the typed client for the service
│   ├── mcp/        the MCP server: thirty-nine tools for coding agents over ShipfrApi
│   └── cli/        commands, human output, --json and exit codes
├── docs/
│   ├── adr/        architecture decision records: file format v1, the bundled package, the local service, MCP, live changes, watching, the web app, worktrees, claims, documents, search, browser writes
│   ├── design/     the design language: principles, tokens, layout, motion, voice
│   ├── m1-journey.md  the M1 journey, run offline on a packaged build
│   ├── m2-journey.md  the M2 journey (an agent's whole loop, and without Git), run offline on a packaged build
│   ├── mcp-setup.md  connecting Claude Code or Codex: mcp setup, mcp doctor and the tested clients
│   └── releasing.md  how to cut a pre-release
├── .github/        CI and the release workflow
├── .mcp.json       ShipFR's MCP server for coding agents working on this repo (`shipfr mcp start`)
├── AGENTS.md       rules for agents and people changing the code (CLAUDE.md points to it)
├── ARCHITECTURE.md how ShipFR is built: the shape, the packages, data and the write path
└── CONTRIBUTING.md how to report, propose and contribute a change
```
