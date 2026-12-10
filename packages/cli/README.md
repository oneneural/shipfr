# @shipfr/cli

The `shipfr` command line: parses commands with Commander, calls `ShipfrApi`, and prints readable text or one `--json` envelope, with an exit code from the error's category.

## Interface

- `runCli({ argv, cwd, env, stdin, readFile, stdout, stderr, api, readOnlyApi?, service, readOnlyService?, mcp, browser, holders, user?, version, host? })`: runs one command and returns the exit code.
  `api` is in-process or the service client (`apps/shipfr` decides per command); `readOnlyApi` is what a [read-only](docs/output.md#read-only) run calls instead (none: its every call is refused); `service` is the `ServiceControl` the `service` commands call, and `readOnlyService` a read-only run's, which sends only the read token (none: refused); `mcp` is the `McpControl` whose `serve()` `mcp start` runs, and whose `setup()` and `doctor()` `mcp setup` and `mcp doctor` run;
  `browser` (`{ open(url) }`, answering whether a browser started) is what `open` and `feedback` open the link with; `host` (`{ platform, node }`) is the machine `feedback` names in its link.
  `holders` (`HolderTokens`: `tokenFor(actor)`, and `existingToken(actor)`, which `issue edit --status` uses and which never creates one) gives the claim commands the actor's token, and `user` is the OS user name, the actor when neither `--actor` nor `SHIPFR_ACTOR` names one.
  It reads nothing from `process` or the filesystem; `apps/shipfr` passes the real values and tests pass their own.
  `stdin` (`{ isTTY, readAll() }`) and `readFile(path)` are read only for `--body-file` and `--input` (`issue create` and `issue edit`).
  On a TTY, `stdout.columns` sets the width long issue titles are cut to.

## Commands

The grammar is `shipfr <noun> <verb> [ref] [flags]` ([ADR 0034](../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md#one-grammar-and-help-ship-99-call-1)).
A noun with one action is its word alone (`open`, `search`, `inbox`, `activity`, `workspace`, `home`, `doctor`, `diagnostics`, `feedback`, `prune`).
`next` and `context` are shortcuts of `issue next` and `issue context`, listed last in help.
The aliases `doc edit` and `import backlog`, and `mcp start`, which MCP clients run, are left out of help and still run.

- `shipfr`, with no command: where to start (three commands), how many projects are registered and which one this folder is in, and where help is; exit 0. Reads only.
  `--json` gives `shipfr.start` with `data: { projects, current }` ([output](docs/output.md#the-grammar-and-usage-errors)).
- `shipfr --help` lists the commands by group: Projects, Issues, Planning, Docs, Agents and runs, Import and export, This machine, then Shortcuts.
  `shipfr <noun> --help` ends with examples: the noun's happy path and one `--json` line read with `jq`.
- `shipfr <noun>` without its verb prints the noun's help on stdout and exits 2; with `--json`, only the failure envelope.
- Every error ends with a hint naming the next step: core's when it gives one, otherwise the code's own from `NEXT_STEPS` in `@shipfr/contracts`, as MCP and the HTTP API give it; a usage error names the command's help, and an internal error points to `shipfr diagnostics` ([output](docs/output.md#every-error-names-the-next-step)).
- `shipfr completion bash|zsh|fish|powershell`: prints a script that completes commands, subcommands, flags and fixed values, made from the command table; `shipfr completion --help` says how to load it in each shell.
  Nothing runs at Tab: project keys, issue IDs and workflow states aren't completed. `--json` gives `completion` with `data: { shell, version, script }` ([output](docs/output.md#completion)).

- `shipfr project add [path]`: registers the project at or above the folder (default: here).
  Writes only the registry.
- `shipfr project add --init --key KEY [--name NAME]`: writes a new `.shipfr/project.md` at exactly the folder, only where none exists, then registers it.
- `shipfr project create KEY [--name NAME] [--folder F] [--description TEXT]`: makes a project in the home (`~/ShipFR/<folder>`, folder from the name or key) with `docs/` and `decisions/` mounted, and registers it.
  Refuses a key a registered project has and an existing folder, writing nothing ([ADR 0016](../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)).
- `shipfr home`: the home: its path and where it came from, its Git state, and its projects, registered or not, with the `project add` command for each not registered here.
  Writes nothing.
- `shipfr home set PATH`: records the home in the registry; projects already registered stay where they are.
  `SHIPFR_PROJECTS_HOME` overrides it.
- `shipfr project add --attach` or `--fork [--name NAME]`, in a copy of a registered project: attaches the folder as another checkout, sharing the project's issues and writing no file, or makes it a new project by one edit to its `.shipfr/project.md` (`uid` and `forked_from`). At a terminal, `project add` asks which ([ADR 0034](../../docs/adr/0034-first-run-help-doctor-settings-copied-projects-markdown-import-and-static-sites.md)).
- `shipfr project detach [path]`: stops an attached checkout reaching its project's issues; writes no file.
- `shipfr project relocate [path]`: after moving or renaming a project's folder: points its registration at the folder (default: here), found upward like `add`.
  Prints the old and new path and what the old path holds now.
  Writes only the registry; refused when the old path still holds the project (a copy) or its descriptor can't be read.
- `shipfr project bind [path] [--key K] [--path-base DIR] [--remote URL | --no-remote] [--project P]`: binds the Git repository holding the folder (default: here) to the project ([ADR 0016](../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md)):
  an item in the descriptor's `repositories` (key, normalized remote, `path_base`), then this machine's half in the registry.
  Commands in the repository, its worktrees or inside `path_base` then reach the project.
  `bound`, `bound_here` (the descriptor already listed it) or `unchanged`.
  Refused with `conflict.binding_taken` (exit 4) for a repository and `path_base` another binding has, a key the descriptor lists differently, or a folder inside a registered project; outside Git `binding.not_a_repository` (exit 2).
- `shipfr project unbind <key> [--local] [--project P]`: removes the descriptor's item and this machine's half; `--local` only this machine's (also a stale one).
  An unknown key is `not_found.binding` (exit 3).
- `shipfr project list`: every registered project: key, name, issue count, path, and any problems; archived and unavailable projects are marked.
- `shipfr project archive [ref]`, `project unarchive [ref]`: archives a project on this machine, or brings it back ([ADR 0013](../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md)):
  an archived project is read as ever but never written or claimed, offers no ready work and is left out of `search --all` unless `--archived`.
  Writes only the registry; archiving is refused while a claim is live.
  Prints the undo.
- `shipfr project unregister [ref]`: forgets a project on this machine: deletes its registry entry, never a file.
  `project add` in its folder brings it back with the same UID.
  Works on an unavailable project; refused while a claim is live otherwise.
  Prints the undo.
- `shipfr project show [ref]`: one project: the one you are in, or a key, UID or path; its repositories, each bound here (with the path) or not bound on this machine, and a stale binding as a warning.
- `shipfr workflow show`: the project's workflow ([ADR 0012](../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md)):
  where it comes from (no `workflow` key is the simple preset; `simple`, `software` or `<name>.md` in `.shipfr/workflows/`, with its revision), its states in workflow order (slug, label, category, next, the gates entering it requires), the Definition of Done, and why it is invalid.
  Writes nothing.
- `shipfr workflow validate [workflow]`: checks the project's workflow, or the one named (`simple`, `software`, `<name>.md`), with ADR 0012's diagnostics.
  Invalid exits 5 with `workflow.invalid` and the problems.
  A key like a hook or command is kept and reported as `metadata.unknown_key`; nothing in a workflow file is ever run.
- `shipfr workflow use <workflow> [--map OLD=NEW]... [--expected-revision R] [--idempotency-key K]
  [--actor NAME]`:
  chooses the workflow: writes only the `workflow` value in `.shipfr/project.md` (inserted before the closing `---` when missing), journaled and safe to repeat; the same value writes nothing.
  While any issue's status isn't a state of the new workflow it exits 4 with `workflow.unmapped_status`, listing those issues, and writes nothing.
  `--map todo=ready` (slug or label, repeated) first moves those issues' status lines, each its own write, claim-fenced like `issue edit --status`.
  A target that is itself invalid exits 5 with `workflow.invalid` ([workflows](docs/output.md#workflows)).
- `shipfr issue list [--status S]... [--blocked] [--claimed|--no-claimed] [--parent REF]... [--milestone REF|none]... [--epic REF|none]... [--cycle REF|none]... [--release REF|none]... [--label L]...
  [--assignee A]... [--delegate D]... [--type T]... [--priority P|none]... [--sort KEY] [--direction asc|desc] [--limit N] [--cursor C]`:
  the project's issues in its manual order (`issue rank`), an issue never ranked at its readable ID (`ATL-42`, `ATL-42.1`, `ATL-42.2`, `ATL-42.10`, `ATL-43`):
  ID, status, priority, title and markers (blocked with its type, claimed by its holder, not the delegate, invalid, read-only), with ASSIGNEE and DELEGATE columns before the title when a listed issue has a delegate, then each claimed issue's holder and lease end, each blocked issue's type, note, next action and owner, then every file's problems.
  `--status` takes slugs or labels, repeated or comma-separated; `--blocked` keeps only blocked issues; `--parent` keeps only that issue's children; `--milestone` (`m-1` or a UID) keeps only the issues filed under it; `--epic` (`epic-1` or a UID) only the issues in that epic, and `--epic none` those in none; `--cycle` (`cycle-1`, a UID, `current` or `next`) only the issues in that cycle, and `--cycle none` those in none; `--release` (`release-1`, a UID or the version) only the issues filed in that release, and `--release none` those in none;
  `--label`, `--assignee`, `--delegate`, `--type` and `--priority` keep issues with any of their values, ignoring case, repeated or comma-separated, and every filter combines; each reference flag may be repeated too, any of its values matching; `--claimed` keeps issues with a live claim and `--no-claimed` the others;
  `--sort` (`manual`, the default, `priority`, `created`, `updated`, `title` or `id`) and `--direction` order the list as the web app does; `--limit` and `--cursor` page it ([paging](docs/output.md#paging-a-list)).
- `shipfr issue bulk <ref>... | --where <field=values>... [change flags] [--dry-run] [--yes] [--idempotency-key K] [--actor NAME]`:
  one change to many issues ([ADR 0031](../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#bulk-edits-ship-151-call-10)), named by readable ID (of any registered project) or found with `--where`, which takes `issue list`'s filters as `field=values` (`--where status=todo --where label=web,api`; `none` for none; `blocked=yes|no`, `claimed=yes|no`).
  The change flags are `issue edit`'s for status, priority, assignee, delegate, labels (`--labels`, `--add-label`, `--remove-label`), type, milestone, epic, cycle and release, with their `--no-` and `--clear` forms.
  It previews every issue under its project first; on a terminal it asks `Apply to N issues? [y/N]`, without one (or with `--json`) it needs `--yes`, and `--dry-run` only shows. Each issue is then its own revision-checked edit, at the revision the preview read, with no rollback.
  It prints a line per issue (changed, already so, failed with its code and reason, or not reached), a count per project and in all, and exits 1 when any issue failed. More than `limits.bulk_items` issues (500 by default) exits 5 with `limit.exceeded`. With `--idempotency-key` a resend changes each issue at most once ([output](docs/output.md#bulk-edits)).
- `shipfr issue next [--claim [--start]] [--for 30m|2h] [--actor NAME] [--idempotency-key K]`, or `shipfr next`: the issue to start: the first of `issue ready`.
  With `--claim`, picks and claims it for the actor in one step, so two agents never get the same one; the status is unchanged.
  `--start` also opens an execution under the claim, with the runner, place and dispatch flags of `execution start`.
  Nothing ready exits 3 with `ready.none` and what was left out ([next](docs/output.md#next)).
  It skips nothing for an agent's delegate: MCP's `issue_next` from a session started with `--agent` skips issues delegated to another profile.
- `shipfr issue ready [--limit N] [--cursor C]`: what can be started now (ADR 0013): the project's valid, unblocked, unclaimed issues in an unstarted state whose prerequisites are done, by priority then number; then how many are ready and how many were left out by reason. 20 a page by default.
- `shipfr issue create --title T [--parent REF] [--epic REF|--no-epic] [--cycle REF] [--release REF] [--type TYPE] [--status S] [--priority P] [--assignee A] [--delegate D]
  [--labels L[,L]] [--estimate "N UNIT"] [--due YYYY-MM-DD] [--add-doc PATH]... [--body-file PATH] [--ac TEXT]...
  [--input PATH] [--dry-run]`:
  creates `.shipfr/issues/<id>-<slug>.md` with the next readable ID (with `--parent`, the parent's ID, a dot and the next number under it: `ATL-42.3`, and the parent's UID in `parent_uid`; ADR 0017), a new UUIDv7,
  `created_at` now and the workflow's first state (`todo` without a workflow) unless given, and prints the ID, title, the fields given, the revision and the file.
  Takes the same values as `issue edit` (labels comma-separated; `--body-file -` reads standard input); a bad value exits 2 and creates nothing.
  Creates `.shipfr/issues/` when it is missing.
  `--epic` puts it in an epic and `--no-epic` in none; with neither, a child is in its parent's epic (ADR 0031). `--cycle` puts it in a cycle; a child isn't in its parent's. `--release` files it in a planned release; a child doesn't copy its parent's.
  Each `--add-doc` links a document by its path from `doc list`, checked as `issue edit --add-doc` checks it: a path that isn't a mounted document is `not_found.document`, exit 3, and creates nothing.
  Each `--ac` is an acceptance criterion, written under `## Acceptance criteria` as `AC-1` up, and the workflow's Definition of Done follows as `DOD-1` up ([criteria](docs/output.md#acceptance-criteria-and-definition-of-done)).
  `--input` takes the issue as one JSON object (a file, or `-` for standard input) and `--dry-run` shows the issue it would create, writing nothing ([JSON input and dry runs](docs/output.md#changes-from-a-json-file)).
  `--clear` and `--expected-revision` don't apply.
- `shipfr issue show <ref>`: one issue by readable ID (`ATL-42` or `ATL-42.1`, any case) or UID:
  its fields, its type, its parent, what it waits on and what it blocks (in other registered projects too, with why any can't be read), and its children with how many are done (`Children  1/2 done`; each with ID, title and status), revision, its acceptance criteria and Definition of Done with progress (`1/3 checked (self-reported)`), problems and body.
- `shipfr issue deps <ref>`: what one issue waits on and what it blocks, here and in the other registered projects, each with its project and disclosure, and the projects that couldn't be read ([across projects](docs/output.md#dependencies-across-projects)).
- `shipfr issue edit <ref> [--title T] [--type TYPE|--no-type] [--parent REF|--no-parent]
  [--milestone REF|--no-milestone] [--epic REF|--no-epic] [--cycle REF|--no-cycle] [--release REF|--no-release] [--status S] [--priority P] [--assignee A] [--delegate D|--no-delegate] [--add-label L[,L]]
  [--remove-label L[,L]] [--labels L[,L]] [--add-doc PATH] [--remove-doc PATH] [--estimate "N UNIT"]
  [--due YYYY-MM-DD] [--body-file PATH] [--clear F[,F]] [--input PATH] [--dry-run] [--expected-revision R]
  [--actor NAME] [--check] [--override --reason TEXT]`:
  changes any of these in one write, changing only their values' bytes.
  `--parent` moves the issue under another of the project and `--no-parent` makes it top-level:
  only `parent_uid` changes, the ID and file name stay, and a parent that is the issue or one of its descendants exits 2 with `invalid_input` (`details.reason` `cycle`) (a missing key gets one line before the closing `---`; see [the editing profile](../markdown/docs/editing-profile.md)).
  `--milestone` (`m-1` or a UID, open or done) files it under a milestone, writing its UID in `milestone_uid`, and `--no-milestone` writes `null`; an unknown milestone exits 3 with `not_found.milestone`.
  `--epic` (`epic-1` or a UID, in any status) puts it in an epic, writing its UID in `epic_uid`, and `--no-epic` writes `null`; an unknown epic exits 3 with `not_found.epic`.
  `--cycle` (`cycle-1`, a UID, `current` or `next` by today's local date) puts it in a cycle, writing its UID in `cycle_uid`, and `--no-cycle` writes `null`; an unknown cycle, or no current or next one, exits 3 with `not_found.cycle`.
  `--release` (`release-1`, a UID or the version) files it in a planned release, writing its UID in `release_uid`, and `--no-release` writes `null`; an unknown release exits 3 with `not_found.release`, and one that shipped or rolled back exits 4 with `release.wrong_status`. Filing a shipped issue in a later release leaves the earlier release's file as it is.
  Status takes a slug or label of the project's workflow and priority any case; the file gets the slug and the lowercase priority.
  `--delegate` hands the work to an agent profile (a lowercase letter, then up to 31 lowercase letters, digits and `-`; `shipfr agent list`) while the assignee stays accountable, and `--no-delegate` (or `--clear delegate`) writes `null` ([ADR 0029](../../docs/adr/0029-requests-to-people-and-the-agent-delegate.md#the-agent-delegate-call-7)).
  Labels: `--add-label` appends, `--remove-label` removes (both repeated or comma-separated), `--labels` replaces the whole list; names match exactly.
  `--estimate` takes a number above 0 and `points`, `hours` or `days` in any case, singular or plural (`3 points`, `3points`, `2.5 hours`, `1 day`; abbreviations such as `2.5h` are refused); the file gets the plural.
  `--body-file` replaces the body with a file's UTF-8 text, or standard input's with `-` (refused when standard input is a terminal); its line breaks become the file's newline.
  `--add-doc` and `--remove-doc` link and unlink a document by its path from `doc list` (repeated; a path that isn't a mounted document is `not_found.document`, exit 3, and `--remove-doc` also removes a link that no longer resolves).
  `--input` takes the change as one JSON object (a file, or `-` for standard input): several fields, criteria and links in one write; a key it gives that a flag gives too is refused.
  `--dry-run` makes every check and shows what would change, writing nothing ([JSON input and dry runs](docs/output.md#changes-from-a-json-file)).
  `--clear` takes `priority`, `assignee`, `delegate`, `labels`, `documents`, `estimate` or `due`, repeated or comma-separated, and writes `null` in place of the value; the title, status and body can't be cleared, and setting and clearing one field is a usage error.
  With `--expected-revision` (as `issue show` prints it, or the full one from `--json`), only if the file still has it.
  Prints each changed field's old and new value (the body as line counts) and the new revision; when nothing differs, writes nothing.
  On a claimed issue only the holder changes `--status`: the actor's claim is sent (`--actor`, else `SHIPFR_ACTOR`, else the OS user), and someone else's or a lapsed one exits 4 with `conflict.claim_held` or `conflict.claim_lost` ([fencing](docs/output.md#changing-the-status-of-a-claimed-issue)).
  A status change is a move, checked against the workflow as `issue move` checks it; `--check` and `--override --reason` work as there.
- `shipfr milestone create --title T [--status open|done] [--due YYYY-MM-DD] [--body-file PATH]
  [--idempotency-key K]`:
  creates `.shipfr/milestones/m-<n>-<slug>.md` with the next ID (`m-1` in a project without one), a new UUIDv7, `created_at` now and status `open` unless given (ADR 0017, [milestones](../core/docs/milestones.md)).
- `shipfr milestone list`: the project's milestones by number: ID, status, progress (`1/3 done`, the issues in a done state out of those not canceled; a done milestone with open issues adds `, 2 open issues`), due date and title.
- `shipfr milestone show <ref>`: one milestone by ID (`m-1`, any case) or UID: status, progress, due date, revision, body, then its issues grouped by state in workflow order.
- `shipfr milestone edit <ref> [--title T] [--status open|done] [--due YYYY-MM-DD|--no-due] [--body-file PATH]
  [--expected-revision R] [--idempotency-key K]`:
  changes the values given in one write, splicing only them into the file.
  Done is a person's call: a milestone may be done with open issues.
  Without a change it exits 2; with only `--expected-revision` it checks the revision.
- `shipfr epic create --title T [--status open|done|canceled] [--due YYYY-MM-DD] [--body-file PATH] [--idempotency-key K]`,
  `epic list`, `epic show <ref>` and `epic edit <ref> [--title T] [--status S] [--due YYYY-MM-DD|--no-due] [--body-file PATH] [--expected-revision R] [--idempotency-key K]`:
  epics in `.shipfr/epics/epic-<n>-<slug>.md`, as milestones are, with progress over the issues not canceled; done and canceled are a person's call
  ([ADR 0031](../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#epics-ship-156-calls-1-to-3), [epics](../core/docs/epics.md), [output](docs/output.md#epics)).
- `shipfr cycle create [--starts YYYY-MM-DD] [--ends YYYY-MM-DD] [--title T] [--body-file PATH] [--idempotency-key K]`,
  `cycle list`, `cycle show <ref>`, `cycle edit <ref> [--title T|--no-title] [--starts D] [--ends D] [--body-file PATH] [--expected-revision R] [--idempotency-key K]`
  and `cycle move-unfinished <ref> [--to REF] [--dry-run] [--idempotency-key K]`:
  optional cycles in `.shipfr/cycles/cycle-<n>[-<slug>].md`, upcoming, current or past by today's local date, with progress and days left.
  A date left out follows the latest cycle; dates that overlap another cycle exit 4 with `cycle.overlap` and write nothing.
  `move-unfinished` moves the cycle's issues not done or canceled to the next cycle (or `--to`), each its own issue edit, and reports each one; it exits 1 when any issue failed
  ([ADR 0031](../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#cycles-ship-157-call-4), [cycles](../core/docs/cycles.md), [output](docs/output.md#cycles)).
- `shipfr release create <version> [--title T] [--due YYYY-MM-DD] [--tag NAME] [--url URL] [--body-file PATH] [--idempotency-key K]`, `release list`, `release show <ref>`,
  `release edit <ref> [--new-version V] [--title T|--no-title] [--due D|--no-due] [--tag NAME|--no-tag] [--url URL|--no-url] [--body-file PATH] [--expected-revision R] [--idempotency-key K]`,
  `release ship <ref> [--commit HASH] [--repository KEY] [--leave-out|--move-open-to REF] [--expected-revision R] [--idempotency-key K]`, `release rollback <ref> --reason TEXT`,
  `release notes <ref> [--regenerate [--yes|--dry-run] [--expected-revision R] [--idempotency-key K]]` and `release changelog [--output FILE]`:
  releases in `.shipfr/releases/release-<n>-<version slug>.md`, found by ID, UID or version. A ship freezes the done issues, the time and the commit (the bound checkout's HEAD unless given; none without a binding) in one write, with notes grouped Added, Fixed and Changed when the body is empty, and open issues refuse it unless left out or moved; a roll back records its reason and changes no issue.
  Notes are rewritten only by `--regenerate`, after the diff and a question (`--yes` off a terminal); the changelog lists released and rolled-back releases newest first, and `--output` replaces only a file ShipFR wrote
  ([ADR 0031](../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-07-releases-as-built-ship-3377), [releases](../core/docs/releases.md), [output](docs/output.md#releases)).
- `shipfr view save --name N [issue list's filters] [--sort KEY] [--direction asc|desc] [--layout list|board] [--body-file PATH] [--idempotency-key K]`, `view list`, `view show <ref>`,
  `view edit <ref> [--name N] [filters] [--drop FIELD|all] [--sort KEY|manual] [--direction D|--no-direction] [--layout L|--no-layout] [--body-file PATH] [--expected-revision R] [--idempotency-key K]` and `view remove <ref> [--expected-revision R] [--idempotency-key K]`:
  saved views in `.shipfr/views/view-<n>-<slug>.md`, each a named issue query. `issue list --view <ref>` runs one; filter flags given with it narrow it further. An edit's filters replace those fields of the view's query and keep the rest, unknown keys too
  ([ADR 0031](../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-saved-views-as-built-ship-33711), [views](../core/docs/views.md), [output](docs/output.md#saved-views)).
- `shipfr issue move <ref> --to STATE [--check] [--override --reason TEXT | --reason TEXT] [--expected-revision R]
  [--idempotency-key K] [--actor NAME]`:
  moves the issue to another state of its workflow, writing only its status line:
  only along a transition (`next`), and only when the gates of the state entered hold (the actor's live claim, done prerequisites, every acceptance criterion and Definition of Done item checked; the simple preset has none).
  A refused move exits 5 with `workflow.transition_refused`, prints every reason on its own line and writes nothing.
  `--check` answers the same without writing.
  `--override --reason` is a person's override: it skips the transition and the gates (never the claim fence or the revision), and records an `override` review with the reasons it skipped, which `issue show`, `issue reviews` and `activity` list ([moving](docs/output.md#moving-an-issue)).
  A move out of Done reopens the issue: it records a `reopened` review with the move and prints what that does; `--reason` without `--override` gives the reopen's reason.
  Overriding a missing plan approval needs a person: a terminal on standard input and output, without `--json`; otherwise `review.person_required`.
- `shipfr issue rank <ref> (--top|--bottom|--before REF|--after REF|--clear) [--expected-revision R]
  [--idempotency-key K] [--actor NAME]`:
  puts the issue in the project's one manual order, which `issue list` follows and `issue ready` follows after priority, writing only its `rank` (a rebalance re-ranks the ranked issues around the place when it has no room).
  `--bottom` stays above new issues; `--clear` takes it out of the order, back to its readable number.
  Already in place writes nothing ([putting issues in order](docs/output.md#putting-issues-in-order)).
- `shipfr issue block <ref> --type T --reason NOTE --next ACTION [--owner NAME] [--expected-revision R]
  [--idempotency-key K] [--actor NAME]`:
  marks the issue blocked, keeping its status: `--type` is `prerequisite`, `decision`, `environment`, `external` or `conflict`; writes only the blocked keys, inserting missing ones before the closing `---` ([blocks](docs/output.md#blocking-an-issue)).
  On a claimed issue only the holder may.
- `shipfr issue unblock <ref> [--expected-revision R] [--idempotency-key K] [--actor NAME]`: clears the block, keeping the status: `blocked: false` and `null` in place of the type, note, owner and next action; no line is deleted.
  On a claimed issue only the holder may.
- `shipfr issue dep add <ref> <on>... [--expected-revision R] [--idempotency-key K]`: records that the issue waits on each issue named (readable IDs or UIDs of the same project, or another registered project's readable ID such as `WEB-7`): adds their UIDs to `blocked_by`, another project's as a mapping of `project_uid` and `issue_uid`, and changes nothing else.
  One already listed changes nothing and says so.
  Waiting on itself, or closing a cycle (across projects too), exits 4 with `dependency.cycle` and the path; an archived target project exits 4 with `project.archived`; a key no registered project has exits 2 with `dependency.cross_project`.
  No claim is needed ([dependencies](docs/output.md#dependencies)).
- `shipfr issue dep remove <ref> <on>... [--expected-revision R] [--idempotency-key K]`: removes those issues from `blocked_by` (a UID is matched as stored, so an entry that names no issue, or one in a project that can't be read, can go); the last one leaves `blocked_by: null`.
- `shipfr issue relate <ref> <to>... [--expected-revision R] [--idempotency-key K]`: relates the issue to each issue named (readable IDs or UIDs, another project's by its ID such as `WEB-7`), written on this issue only and shown on both; one already related, on either side, changes nothing.
  `shipfr issue unrelate <ref> <from>...` removes the link on whichever side holds it, the other issue in its own write ([related issues and duplicates](docs/output.md#related-issues-and-duplicates)).
- `shipfr issue duplicate <ref> --of <issue> [--keep-status] [--actor NAME]`: marks the issue a duplicate, moving an open one to the workflow's first canceled state in the same write (on a claimed issue only the holder may), unless `--keep-status`; `--clear` unmarks it and keeps the status.
  A loop exits 4 with `dependency.cycle` and `details.reason` `duplicate`.
- `shipfr issue ac add <ref> <text>... [--expected-revision R] [--idempotency-key K]`: adds acceptance criteria to the body, one per argument, numbered after the highest `AC` ID (removed ones included), after the section's last item; the section is created when missing.
  `issue dod add` does the same for Definition of Done items (`DOD-1` up) ([criteria](docs/output.md#acceptance-criteria-and-definition-of-done)).
- `shipfr issue ac check|uncheck <ref> <id>... [--expected-revision R] [--idempotency-key K] [--actor NAME]`: checks or unchecks items by ID (`AC-2`, or `2`), changing one character each; `issue dod` for `DOD` items.
  Checked is self-reported, not evidence.
  A missing, removed or duplicate ID exits 3 with `not_found.criterion` and the reason.
  On a claimed issue only the holder may.
- `shipfr issue ac remove <ref> <id>... [--expected-revision R] [--idempotency-key K]`: strikes the items' text through (`~~text~~`), keeping the line and the ID, which is never given again; `issue dod remove` for `DOD` items.
- `shipfr issue note <ref> [--section NAME] --body-file PATH|- [--set] [--expected-revision R]
  [--idempotency-key K] [--actor NAME]`:
  appends `<date> <actor>: <text>` to a `##` section of the body (`notes` by default; `plan` and `summary` also match Backlog.md's headings), or with `--set` replaces the section's text; a missing section is added at the end, and no other byte changes.
  The text comes only from a file or standard input ([plans, notes and summaries](docs/output.md#plans-notes-and-summaries)).
- `shipfr issue comment <ref> [TEXT] [--body-file PATH|-] [--idempotency-key K] [--actor NAME]`: adds an attributed comment, its own file `.shipfr/comments/<ID>-c<n>.md`: no claim, no revision, the issue file untouched.
  The text is the argument or a file or standard input, never both ([comments](docs/output.md#comments)).
- `shipfr issue comments <ref> [--limit N] [--offset N]`: lists the issue's comments, oldest first, with author and time; `issue show` lists the latest 20.
- `shipfr issue link <ref> (--branch NAME | --commit SHA | --pr URL) [--repo KEY] [--remote URL] [--path P]... [--note TEXT | --body-file PATH|-] [--idempotency-key K] [--actor NAME]`: records a Git link as told, its own file `.shipfr/git-links/<ID>-g<n>.md`: no claim, no revision, no Git or network.
  `shipfr issue link <ref> --checkout [--base REF]` reads it from the checkout here instead: the branch, its head, `origin` and the paths changed since the base, with local read-only Git.
  With `--pr`, `--state open|merged|closed` and `--merge-commit SHA` (which implies merged) tell its state: a new record that wins, carrying the rest forward; the same facts again write nothing.
  A branch is never proof of a merge ([Git links](docs/output.md#git-links)).
- `shipfr issue unlink <ref> <link> [--note TEXT | --body-file PATH|-] [--idempotency-key K] [--actor NAME]`: removes a Git link by its ID (`ATL-42-g2`), as a new record with `removed: true`; removing it again writes nothing, and a link the issue never had is `not_found.git_link`.
- `shipfr issue links <ref> [--history]`: the issue's current Git links, each worded with local Git's answer, the links its executions name, or every record; `issue show` lists the current ones.
- `shipfr issue approve <ref>` and `shipfr issue request-changes <ref> --reason TEXT` (`[--idempotency-key K] [--actor NAME]`): a person's review of the plan as it stands, after seeing it and typing yes, as its own sealed file `.shipfr/reviews/<ID>-r<n>.md`.
  Only with a terminal on standard input and output and without `--json`; otherwise `review.person_required` ([plan reviews](docs/output.md#plan-reviews)).
- `shipfr issue plan <ref> [--diff]`: the plan, its revision and review state; `--diff` shows what changed since the last approval. `shipfr issue reviews <ref>`: every review, each verified, unverified (with why), stale or invalid.
- `shipfr issue evidence <ref> --ac AC-1,AC-4 (--passed | --failed) --source TEXT [--observed] [--artifact PATH|URL] [--commit SHA] [--body-file PATH|-] [--idempotency-key K] [--actor NAME]`: records evidence on acceptance criteria, its own file `.shipfr/evidence/<ID>-ev<n>.md`, with provenance ShipFR derives: `self_reported` when you hold the issue's claim, `observed` otherwise; `--observed` as the claim holder is refused.
  `shipfr issue evidence <ref>` (no `--ac`): each criterion's current evidence, the stale records with why, and every record ([evidence](docs/output.md#evidence)).
- `shipfr issue ask <ref> <title> [--option KEY=LABEL]... [--describe KEY=TEXT]... [--body-file PATH|-] [--answer-by person|anyone] [--to NAME] [--idempotency-key K] [--actor NAME] [--wait SECONDS]`: asks a person through ShipFR, its own file `.shipfr/requests/<ID>-q<n>.md`: a decision with two or more options, else a question ([requests](docs/output.md#requests)). With `--wait` it waits up to that long (at most 3600) for the answer, and exits 7 if none came.
- `shipfr request show <id> [--wait SECONDS]`, `shipfr request list [--issue REF] [--state pending|answered|withdrawn|all]`: a request with its answer, and the project's requests, newest first (pending by default).
- `shipfr request answer <id> [--option KEY] [--text TEXT | --body-file PATH|-] [--actor NAME]` and `shipfr request withdraw <id> [--reason TEXT] [--actor NAME]` (`[--idempotency-key K]`): the request's one answer or withdrawal, sealed; the first wins.
- `shipfr inbox [--for NAME] [--resolved] [--project KEY]`: the requests waiting for a person across every registered project, newest first, with who asked, about what, since when, who it is for and whether the asker's execution is still live; `--resolved` shows the last 14 days' answers and withdrawals.
  A request a person must answer takes it only in a terminal, after showing it and a typed yes (`via: terminal`); elsewhere `request.person_required`. The asker can't answer its own, and can withdraw it from anywhere.
- `shipfr issue claim <ref> [--start] [--for 30m|2h] [--actor NAME]`: with `--start`, also opens an execution under the claim, as `execution start` does, with its runner, place and dispatch flags.
  Claims the issue for the actor (`--actor`, else `SHIPFR_ACTOR`, else the OS user) with a lease (default 60 minutes, 1 minute to 24 hours); claiming one you hold renews it.
  Someone else's live claim exits 4 naming them and when it ends.
  CLI commands by one actor share its claims, so give each agent its own actor ([claims](docs/output.md#claiming-an-issue)).
- `shipfr issue renew <ref> [--for 30m|2h] [--actor NAME]`: extends the actor's live claim from now (default: its own length); a lease that already ended exits 4 with `conflict.claim_lost`.
- `shipfr issue release <ref> [--control ID] [--actor NAME]`: ends the actor's claim, and the execution under it as `released`; nothing to release is exit 0. `--control` names the cancel or retry it answers, in the attempt's `## Ended` entry.
- `shipfr issue revoke <ref> [--actor NAME]`: takes back an issue someone else holds, recording who did; its execution ends as `revoked`.
- `shipfr claim list [--all]`: who holds what: the project's live claims, or with `--all` every registered project's, with how many agents are active, from `runtime.sqlite` alone ([who holds what](docs/output.md#who-holds-what)).
- `shipfr execution start <issue> [--for 30m|2h] [--actor NAME] [--runner NAME [--runner-instance ID] [--controls cancel,retry|none]]
  [--folder PATH] [--isolation KIND] [--worktree-name NAME] [--repository KEY] [--branch B] [--path P]... [--dispatch-key K] [--retry-of ID] [--idempotency-key K]`:
  claims the issue (or renews the actor's claim) and opens an execution under it ([ADR 0014](../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md)):
  `.shipfr/executions/<issue>-e<n>.md`, its frontmatter, and a `Workspace 1` entry when the folder is a Git work tree.
  The actor's live one is returned as it is; someone else's claim exits 4 ([executions](docs/output.md#executions)).
  What runs it and where it works ([ADR 0030](../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)):
  `--runner`, `--runner-instance` and `--controls` name the runner (else `SHIPFR_RUNNER`, `SHIPFR_RUNNER_INSTANCE` and `SHIPFR_RUNNER_CONTROLS`, else none), written in the frontmatter. A bad environment value is a usage error naming the variable, as at `shipfr mcp start`.
  The place is read from local Git in the current folder, or `--folder` (absolute): repository, branch, head, the worktree's name (never its path), isolation (`shared` in the registered checkout, `worktree`, `clone`) and changed paths; outside a work tree nothing is recorded.
  `--isolation` (`container`, `vm`, `remote`, or a read one), `--worktree-name`, `--repository`, `--branch` and `--path` tell it instead, for a sandbox ShipFR can't read.
  `--dispatch-key` names the attempt for good: a start sent again with the same key, from any actor, returns that attempt in any state and starts nothing (`Already dispatched`). `--retry-of` names the attempt this one retries, an execution of the same issue.
- `shipfr execution list [--issue REF] [--agent NAME] [--live|--ended] [--limit N] [--cursor C]`: the project's executions, newest first: ID, state (`running`, `waiting`, `submitted`, `released`, `revoked`, `expired`, `reset`, `orphaned`), who, where (only when one recorded it), overlaps (only when a live one shares a path or worktree with another), start, last update, entry count. 20 a page by default.
  Writes nothing.
- `shipfr execution show <ref> [--limit N] [--cursor C]`: one execution by ID (`ATL-44-e1`, any case) or UID, or an issue's live one (else its latest): its state, runner, where it works (with the worktree's absolute path on this machine), overlaps with other live attempts (warning `execution.overlap` or `execution.shared_worktree`, [output](docs/output.md#executions)), the attempts chained to it by `--retry-of`, last handoff and entries, newest first, 10 a page.
  Writes nothing.
- `shipfr execution cancel <ref> [--reason TEXT]` and `shipfr execution retry <ref> [--reason TEXT]` (`[--idempotency-key K] [--actor NAME]`): ask the attempt's runner to stop it, or to start it again, as a control file `.shipfr/controls/<execution ID>-c<n>.md` ([controls](docs/output.md#controls), [ADR 0030](../../docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)).
  ShipFR never touches a process: the runner acknowledges it, and a runner that doesn't list the kind shows it `unsupported` at once.
- `shipfr control list [--issue REF] [--execution REF] [--pending | --state STATES]`, `shipfr control show <id>`: the project's controls, newest first, and one with its acknowledgement and state.
- `shipfr control ack <id> (--accept | --refuse --reason TEXT | --withdraw) [--runner NAME] [--idempotency-key K] [--actor NAME]`: the control's one acknowledgement; the first wins. A withdrawal is the asker's, or a person's in a terminal.
- `shipfr activity [--all] [--actor NAME] [--kind KIND]... [--limit N] [--cursor C]`: who changed what, newest first, from this machine's activity log ([ADR 0024](../../docs/adr/0024-activity-is-a-machine-local-log.md)): when, who (and their agent profile), what and which item. This project's, or every project's with `--all`; 50 a page by default; kept 90 days, or as `retention.activity_days` says (0: off).
  Writes nothing ([activity](docs/output.md#activity)).
- `shipfr context <ref> [--budget BYTES] [--format markdown|json] [--actor NAME]` (also `shipfr issue context`): the context pack (ADR 0015):
  the issue's facts and body, the project's `AGENTS.md` (labelled project configuration; reported as absent when there is none), its criteria, its completion policy, its last handoff, its prerequisites and its linked documents in one bounded read, each part with its source path or UID and revision.
  `--budget` is 1,024 to 1,048,576 bytes (default 49,152); what doesn't fit is listed with its reason and how to read it.
  Prints the Markdown pack; with `--json`, `--format json` gives the structured sections instead.
  Writes nothing ([the context pack](docs/output.md#the-context-pack)).
- `shipfr execution progress <ref> [--phase P] [--summary TEXT | --body-file PATH|-] [--link L]...
  [--blocker TEXT] [--checkout] [--folder PATH] [--isolation KIND] [--worktree-name NAME] [--repository KEY] [--branch B] [--path P]...
  [--actor NAME] [--idempotency-key K]`:
  appends a progress report to the actor's live execution (its ID, or the issue), under the live claim, which it renews; opens an execution when none is live.
  `--checkout` first records where the work is now, read from Git as `execution start` does, in a `Workspace` entry of the same write (outside a work tree it warns `execution.no_checkout`); the place flags tell it instead.
  Without the live claim exits 4 with the claim's reason, writing nothing ([executions](docs/output.md#executions)).
- `shipfr execution handoff <ref> --body-file PATH|- [--branch B] [--revision R] [--checkout] [--folder PATH] [--isolation KIND]
  [--worktree-name NAME] [--repository KEY] [--path P]... [--actor NAME] [--idempotency-key K]`:
  appends a handoff for the next session from a Markdown body: the summary, then `### Done`, `### Remaining`, `### Next step` and the optional sections.
  Same claim rules and place flags as progress; `--branch` is the handoff's own, and joins a told place only beside another place flag. `execution show` prints it as the last handoff.
- `shipfr issue submit <ref> (--summary TEXT | --body-file PATH|-) [--revision R] [--branch B] [--to STATE]
  [--keep-claim] [--check] [--expected-revision REV] [--folder PATH] [--actor NAME] [--idempotency-key K]`:
  submits the issue for review under the actor's live claim: moves it to a review state by the workflow's rules, records the summary and source revision on its execution as `## Submitted`, ends the execution as `submitted` and releases the claim (`--keep-claim` keeps it).
  When the folder (or `--folder`) is a Git work tree, a `Workspace` entry goes just before `Submitted`.
  A refusal lists every reason, including `review_state`, and writes nothing (exit 5) ([ADR 0014](../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md#submit-for-review)).
- `shipfr execution resume <handle> [--actor NAME]`: takes over a live execution and its claim by its ID (`ATL-44-e1`) or UID after a restart: the claim moves to you at the next generation and the file gets a `Resumed` entry.
  Needs the execution's profile, or, without one, its actor ([output](docs/output.md#executions)).
- `shipfr project reset-claims [--actor NAME]`: ends every live claim in the project at once by moving its claim epoch on, and prints how many ended; earlier holders must claim again ([reset](docs/output.md#resetting-a-projects-claims)).
- `shipfr doc mount <path> [--key K] [--exclude PATTERN]... [--landing PATH] [--expected-revision R]`: mounts a folder, the project root (`.`) or one Markdown file, relative to the project root, where it is:
  adds one item to `documentation` in `.shipfr/project.md` and touches nothing else ([ADR 0010](../../docs/adr/0010-documents-are-mounted-in-place-and-linked-by-path.md)).
  `--exclude` leaves out matching paths (`*`, `?`, `**`; repeat for more).
- `shipfr doc unmount <key> [--expected-revision R]`: removes that mount's item from `documentation`, and the key itself with the last mount; its files are not touched.
- `shipfr doc list [--mount KEY] [--series S] [--status S] [--archived] [--limit N] [--cursor C]`: the project's mounts and every document under them by path, with its title (frontmatter `title`, the first H1, or the file name), its record ID and status when it has them, and any mount problems; archived documents only with `--archived`.
  `--series decision` keeps the records of that series, `--status proposed` those with that status; `--limit` and `--cursor` page it.
  A record ID two documents share is a `document.duplicate_id` warning naming both paths.
  Writes nothing.
- `shipfr doc show <path|id>`: one document by its path from the project root, or by its record ID (`decision-1`, `doc-1`): title, frontmatter, body and the issues that link to it, read in place.
  A path outside a mount, excluded, not Markdown or over `limits.document_bytes`, an ID no document has, or one two documents share (both paths in `details.paths`), is `not_found.document` with its reason (exit 3).
  A body link that names no document, or several, is a warning with its line and reason or candidates.
  Writes nothing.
- `shipfr doc links [--problems] [--limit <n>] [--cursor <c>]`: every relative and wiki link to a document in the project's documents and issue bodies, by file and line, with the document it names or why it names none ([broken links](docs/output.md#broken-and-ambiguous-links)); `--problems` keeps the broken and ambiguous ones.
  Always current, from the files where the index is behind. Writes nothing.
- `shipfr doc create <path> [--body-file PATH|-] [--series S --title T [--status S]] [--actor NAME] [--idempotency-key K]`: writes a new Markdown document inside a writable mount ([ADR 0017](../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#writable-documents)),
  making its missing folders, the mount's own included, and never over an existing file (`conflict.document_exists`, exit 4).
  With `--series`, `<path>` is a folder: ShipFR takes the next number in the project (`decision-2`), names the file `<id>-<slug>.md` and writes `id`, `title`, `date` and `status` (a decision starts `proposed`).
  An unsafe path, a path outside every mount or in an `editable: false` one is `invalid_input` with its reason (exit 2).
- `shipfr doc update <path|id> [--body-file PATH|-] [--title T] [--type T] [--status S] [--owner NAME] [--date D] [--superseded-by ID|PATH]
  [--clear KEY]... [--expected-revision R] [--actor NAME] [--idempotency-key K]` (also `doc edit`):
  replaces a document's body, keeping its frontmatter, and sets or clears its record and lifecycle keys by splicing those lines ([ADR 0027](../../docs/adr/0027-connected-documents.md#2026-12-06-lifecycle-as-built-ship-3304)).
  A document without frontmatter gets a new block, every other byte kept, only for lifecycle keys (`--type`, `--status`, `--owner`, `--superseded-by`).
  Without `--expected-revision` it reads the document first and uses that revision.
  A document changed since that read is `conflict.stale_revision` (exit 4), nothing written.
- `shipfr doc review <path|id> [--expected-revision R] [--actor NAME] [--idempotency-key K]`: records a review, `reviewed_at` (today) and the body's revision, in one write;
  `doc show` and `doc list` then say "changed since review" after the body changes. `doc update --clear review` removes it.
- `shipfr doc archive <path|id>` and `shipfr doc unarchive <path|id>`, with the same options: write `archived_at` (today) or clear it, the file staying where it is ([ADR 0027](../../docs/adr/0027-connected-documents.md#2026-12-07-archive-as-built-ship-3305));
  `doc list` then leaves the document out unless `--archived`, and `search` marks it and ranks it after active hits.
- `shipfr doc append <path|id> --heading TEXT [--heading-line N] --body-file PATH|- [--expected-revision R] [--actor NAME] [--idempotency-key K]`:
  appends text at the end of a heading's section, after its last non-blank line, keeping every other byte ([ADR 0027](../../docs/adr/0027-connected-documents.md#append-under-a-heading)).
  Several headings with that text is `invalid_input` listing them with their lines (exit 2): repeat with `--heading-line`; none is `not_found.heading` listing the document's headings (exit 3).
  Without `--expected-revision` it reads the document first, as `doc update` does.
- `shipfr doc rename <from> <to> [--dry-run] [--plan DIGEST] [--allow-broken] [--actor NAME]`:
  moves a document (by path or record ID) to a new path in a writable mount and rewrites every link to it: relative and wiki links, issue `documents` entries and `superseded_by` paths, keeping every other byte ([ADR 0027](../../docs/adr/0027-connected-documents.md#2026-12-07-rename-as-built-ship-3306)).
  `--dry-run` prints the plan, every file with its revision and each changed line, and its digest; `--plan` applies only that plan, and a file changed since is `conflict.stale_revision` (exit 4), nothing written.
  Links it can't update (in a read-only mount) are listed and need `--allow-broken` (else exit 2). Without `--dry-run` or `--plan` it plans and applies at once.
- `shipfr import backlog-md <folder> --dry-run` (alias `import backlog`): reports what importing a Backlog.md folder into the project would write, by [ADR 0017](../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#the-backlogmd-import):
  counts per kind and status, every mapped and lossy field, collisions, unresolved links, workspace paths and every invalid record, then the command that imports it ([output](docs/output.md#importing-from-backlogmd)).
  Writes nothing; a record it would refuse exits 5 with `import.records_invalid`.
- `shipfr import backlog-md <folder> --apply --source-revision <revision>`: imports what the dry run reported for that revision, once, all or nothing, adding records only: a failure part-way is undone, a killed run resumes.
  A project in use also needs the `--plan-revision` the dry run prints. A changed source, a changed project, a collision or a second import exits 4 and writes nothing.
- `shipfr import schema`: prints the import bundle's JSON Schema ([ADR 0019](../../docs/adr/0019-importing-from-any-source.md#2-the-interchange-form-the-import-bundle)), alone on stdout so it can be saved to a file; `--json` wraps it.
- `shipfr import check <bundle>`: checks a bundle (a `.jsonl` file, or a folder holding `bundle.jsonl`) against the schema and lists each problem by line ([output](docs/output.md#checking-an-import-bundle)).
  Writes nothing and needs no project; any error exits 5 with `import.bundle_invalid`.
- `shipfr import bundle <bundle> --init|--dry-run|--apply|--verify [--name N]`: imports a bundle into a project (as additions only when it is in use, with `--plan-revision`) through `.shipfr/imports/<name>.md` (`--name`, else the header's `source.name`) ([output](docs/output.md#importing-a-bundle)).
- `shipfr import csv <file>` and `shipfr import json <file>`, with the same modes: import a spreadsheet saved as CSV or a JSON export through the config file's `columns` or `paths` (`--name`, else `csv` or `json`); `--init` lists each column with samples ([output](docs/output.md#importing-a-csv-or-json-file)).
- `shipfr import markdown <path>`, with the same modes: import a folder of Markdown files (an issue per file) or one file (an issue per heading or task item) through the config file's `keys` and `split` (`--name`, else `markdown`) ([output](docs/output.md#importing-markdown)).
  `--init` writes that file pre-filled and never overwrites it; the dry run refuses while a value is `"?"` or a status, priority or type is placed nowhere (`import.config_incomplete`, exit 5);
  `--apply --source-revision R --config-revision R` writes what the dry run reported, once, all or nothing; `--verify` lists each difference and exits 5 on any.
- `shipfr export bundle [--output FILE]`: writes the project as an import bundle that `shipfr import check` accepts and another ShipFR imports with no differences ([output](docs/output.md#exporting-a-bundle)): the bundle alone on stdout, or to the file with a summary of what it can't hold.
  Writes nothing in the project; the same project gives the same bytes.
- `shipfr export archive [--output FILE]`: writes the project's files as they are (everything under `.shipfr/`, the mounts' documents and their images) to one zip with the manifest `shipfr-export.json` ([output](docs/output.md#exporting-an-archive)), `<project folder>.zip` here by default.
  Runs in this process, never the service; never replaces a file; a file changed while exporting is `export.changed` (exit 4).
- `shipfr export site [--issues REF...] [--status S] ... [--all-issues] [--docs MOUNT-OR-PATH...] [--decisions] [--comments] [--output FOLDER]`: writes the selected issues, documents and decisions as read-only HTML pages that open from `file://` with no server, with working links, local search and the manifest `shipfr-site.json` ([output](docs/output.md#exporting-a-static-site)), `<project folder>-site` here by default.
  Runs in this process; never replaces a folder; no selection is `invalid_input` (exit 2), a secret in a page `content.secret` (exit 5) unless `--allow-secret`.
- `shipfr import backlog-md <folder> --verify`: checks the import in two levels: the project against what the import makes of the source, and the source as read against the Backlog.md files, every value and body byte; lists each difference and exits 5 on any (`import.differences`).
  Writes nothing.
- `shipfr search [words...] [--kind K] [--type T] [--status S] [--label L] [--assignee A] [--claimed-by C] [--all] [--limit N] [--offset N]`: issues and mounted documents with those words (all must match; `"a phrase"`; the last word also as a prefix), an ID (`ATL-42`) or a path: in the project you are in, or every project with `--all` or outside any.
  The filters narrow it, alone or with words; with filters alone it lists what they keep. An unknown status or type is refused with the known ones listed.
  The exact ID or path first, then text matches, each with a snippet.
  Always current; writes only the search index ([search](docs/output.md#search)).
- `shipfr index status`: how current the search index is for each project (or `--project`'s), and its file's state.
  Writes nothing.
- `shipfr index rebuild`: empties the search index (or `--project`'s part) and builds it again from the files.
- `shipfr workspace`: the data folder, the registry path, the project count and the home.
- `shipfr settings show`, `shipfr settings set NAME VALUE`, `shipfr settings unset NAME`: the size limits (`limits.*`) and what ShipFR keeps (`retention.*`) in the data folder's `config.json`, every other key kept ([output](docs/output.md#settings)).
- `shipfr prune [--evidence] [--executions] [--older-than DAYS] [--dry-run] [--yes] [--actor NAME]`: lists old evidence and finished executions of done or canceled issues, asks (or `--yes`), then removes each only if it is still the file listed; one activity entry each, exit 1 when any was kept ([output](docs/output.md#pruning-old-records)).
- `shipfr doctor [--project REF | --all] [--links]`: what is wrong with this machine's ShipFR and how to fix it: Node, PATH, MCP client entries, the data folder, the registry, the stores, the service, each project (state, format, Git, copies, the write journal, bindings), document links (and with `--links`, record links) and the index ([output](docs/output.md#doctor)).
  Each finding has a code and a fix; it changes nothing, starts no service, and exits 5 (`doctor.problems_found`) when one fails.
- `shipfr diagnostics [--output FILE | --output -]`: writes one JSON file about this machine's ShipFR to read before sharing it, `shipfr-diagnostics-<UTC time>.json` here by default, readable only by you: versions, settings, the data folder's files and modes, the service, each project by key with counts and codes, the service log's last 200 lines ([output](docs/output.md#diagnostics)).
  Secrets masked, no content, names or absolute paths; never replaces a file (`diagnostics.exists`, exit 4); nothing is sent.
- `shipfr feedback [--bug | --idea] [--no-browser]`: opens GitHub's bug report form (the default) or feature request form in the browser, filled in with the ShipFR version, the OS name (the form asks you to add its version) and, for a bug, the Node version, and prints the link (`--json`: `{ form, url, opened }`).
  The link holds nothing else: no path, project or doctor output. It takes no `--project`, starts no service and makes no request; a browser that won't start is warning `browser.open_failed`.
- `shipfr service start [--port N] [--foreground]`: starts one background service for the user on 127.0.0.1 and prints its address and pid; when one runs, reports it and changes nothing.
  The port is `--port`, else `SHIPFR_SERVICE_PORT`, else the port setting, else one the OS picks; a taken port is `service.start_failed` with `details.reason: "port_in_use"`, and one the system refuses (an excluded range on Windows, below 1024 elsewhere) `details.reason: "port_reserved"`, never another port.
  `--foreground` runs the service in this process until it stops (what the background start runs).
  The `service` commands take no `--project`.
- `shipfr service set [--port N | --port auto] [--network | --no-network]`: keeps the service's port, and whether it also listens on the local network, in the data folder's `config.json` ([ADR 0022](../../docs/adr/0022-the-service-can-listen-on-the-local-network.md)).
  A running service uses them once it restarts (warning `service.restart_needed`); `--network` with no port warns `service.port_not_set` ([service records](docs/output.md#service-records)).
- `shipfr service status`: whether the service runs: status, address, its network addresses, the saved settings (when any is set), pid, version, start time and uptime, requests answered and the data folder; not running exits 0, shows the saved settings and says whether a stopped service left files behind.
- `shipfr service stop`: asks the service to stop and waits until it has; not running is exit 0, and files a stopped service left are removed.
- `shipfr open [--no-browser]`: opens ShipFR in your browser on the project you are in (or `--project`; the workspace outside one): starts the service if none runs and opens its address. There is no sign-in ([ADR 0023](../../docs/adr/0023-the-board-opens-without-signing-in.md)).
  `--no-browser` prints the address instead. When the service listens on the network, it also prints the same page at each network address, for a browser on another machine.
  When no browser starts, it prints the link with a `browser.open_failed` warning and exits 0.
- `shipfr agent add <name> [--client C] [--notes TEXT]`: adds an agent profile (ADR 0014) to `agents.json` in the data folder: a unique lowercase name (`claude-1`), what it runs in, and notes.
  A name in use exits 4 with `conflict.agent_exists` ([agent profiles](docs/output.md#agent-profiles)).
- `shipfr agent list`, `shipfr agent show <name>`, `shipfr agent remove <name>`: lists the profiles in the order they were added, shows one, or removes one (claims keep its name as text).
  An unknown name exits 3 with `not_found.agent` and the known names.
- `shipfr mcp start [--read-only] [--actor NAME] [--agent NAME]`: serves MCP on stdio for a coding agent, claiming as the actor (else `SHIPFR_ACTOR`, else the OS user) under the agent profile `--agent` (else `SHIPFR_AGENT`) names (looked up first: an unknown one exits 2 naming the known ones),
  with a token and a session ID of its own, every write's result naming them in `meta.attribution`; which runs it from its MCP configuration, until the agent closes the connection (exit 0).
  Stdout carries only protocol messages; logs go to stderr.
  Takes no `--json` or `--project` (exit 2).
  With `--read-only` (or `SHIPFR_READ_ONLY`) every call carries the service's read token, so each write tool answers `access.read_only`.
  The tools: [the MCP tools](../mcp/docs/tools.md).
- `shipfr mcp setup claude-code|codex [--read-only] [--write] [--replace] [--name NAME] [--agent NAME]`: prints the client's own command and the entry for its file (Claude Code's project `.mcp.json`, Codex's `config.toml`); `--write` adds the entry and keeps every other byte, and a second run changes nothing.
  `--read-only` puts `--read-only` in the entry's `args`; under `SHIPFR_READ_ONLY` alone `--write` is refused.
  An entry of that name running something else is exit 4 unless `--replace`; a file it can't parse is exit 5 and never written ([setting up a client](docs/output.md#setting-up-an-mcp-client), [the docs](https://shipfr.dev/docs/connect-an-agent/)).
- `shipfr mcp doctor [--read-only] [--client claude-code|codex] [--agent NAME]`: in the folder a client starts the server in: `shipfr` on `PATH`, the project, the service, `shipfr mcp start` from `PATH` with its handshake, tools and `server_info`, with `--read-only` that the server says `access: "read"`, and with `--client` that client's entry (read only; with `--read-only`, that it starts the server with `--read-only`).
  One line per check; the first failed check is the error, with its fix and exit code.

While a service runs, every other command goes through it and prints exactly what it prints in-process; when it can't be reached before a request is sent, the command runs in-process.
A service of another version is not used: the command runs in-process with a `service.version_mismatch` warning.
`SHIPFR_SERVICE_IDLE_MS` sets the service's idle exit (default 30 minutes).

Label names are split at commas and trimmed, so a label containing a comma can't be named from the CLI; a client of `ShipfrApi` (such as MCP) passes real lists.

Global options: `--json`, `--project <ref>` (a key, a UID or a path), `--read-only` (or `SHIPFR_READ_ONLY`: every call through the service with its read token, every write refused with `access.read_only`; [read-only](docs/output.md#read-only)), `--version`, `--help`. The envelope, every error code and the exit codes are in [docs/output.md](docs/output.md).

## Where code goes

`src/run.ts` only builds the program, adds each command group and reads the command table; the table sorts the top level into help's groups. Each group has a module in `src/commands/` and its human output in `src/human/`:

| Group | Command module | Human output |
| --- | --- | --- |
| `project`, `workspace` | `project.ts` | `project.ts` |
| `issue` list, ready, show, create, edit, move | `issue.ts` (options parsed in `issue-input.ts`) | `issue.ts` (show, list), `edit.ts` (writes) |
| `issue block`, `unblock`, `dep` | `issue-block.ts` | `edit.ts` |
| `issue ac`, `issue dod` | `issue-criteria.ts` | `edit.ts` |
| `issue note` | `issue-note.ts` | `edit.ts` |
| `issue comment`, `issue comments` | `issue-comment.ts` | `comment.ts` |
| `issue link`, `issue unlink`, `issue links` | `issue-link.ts` | `git-link.ts` |
| `issue approve`, `request-changes`, `plan`, `reviews` | `issue-review.ts` | `review.ts` |
| `issue evidence` | `issue-evidence.ts` | `evidence.ts` |
| `issue ask`, `request` | `request.ts` | `request.ts` |
| `issue claim`, `renew`, `release`, `revoke`, `next`, `project reset-claims`, `claim list` | `claim.ts` (`reset-claims` is in `project.ts`) | `claim.ts` |
| `doc` | `doc.ts` | `doc.ts` |
| `workflow` | `workflow.ts` | `workflow.ts` |
| `milestone` | `milestone.ts` | `milestone.ts` |
| `epic` | `epic.ts` | `epic.ts` |
| `cycle` | `cycle.ts` | `cycle.ts` |
| `release` | `release.ts` | `release.ts` |
| `search`, `index` | `search.ts` | `search.ts` |
| `open`, `service`, `mcp start` | `service.ts` | `service.ts` |
| bare `shipfr` | `start.ts` | `start.ts` |
| `completion` | `completion.ts` (the scripts are made in `src/completion.ts`, the part each shell runs at Tab is `src/completion-engines.ts`) | none |
| `mcp setup`, `mcp doctor` | `mcp.ts` | `mcp.ts` |
| `doctor` | `doctor.ts` | `doctor.ts` |

A new command goes in its group's module and its renderer in the matching `src/human/` module (re-exported by `src/human.ts`, so commands call `human.<renderer>`).
Its `CommandName` is its path joined with dots (`issue.dep.add`), added to `COMMAND_NAMES` in `@shipfr/contracts`; a command named otherwise has a line in `NAMES` in `src/commands/table.ts`.
A new group gets its own pair of modules, one `register...` call in `run.ts`'s `buildProgram`, its word in `GROUPS` (`src/commands/table.ts`) and its examples in `src/help/<noun>.ts`; `test/grammar.test.ts` fails until each is there.

The command table (`src/commands/table.ts`) reads Commander's tree once, after registration: each command's path, `CommandName`, group, arguments, options (with their fixed values) and whether it is hidden.
Help, completion, usage errors and the command a failed parse names all read it, so the grammar is written once, in the `register...` functions.
A flag's fixed values come from Commander's `.choices()`, or from `VALUES` in the table for a flag that checks its values itself; `test/completion.test.ts` fails for a `VALUES` key that names no flag.
What every command shares is in `src/runner.ts` (reporting an outcome, usage errors, `--limit` and `--cursor`, the actor, claim and lease options, `--idempotency-key`) and `src/human/format.ts` (columns, labels, diagnostics, failures, values).
Keep each file under 600 lines.

## Owns, and never

- **Owns:** argument parsing, human output (the project first, the important facts in aligned columns, problems grouped by project or file, colour and title cutting only on a TTY, colour only without `NO_COLOR`), the envelope and exit codes.
- **Never:** reads `process`, decides a rule, or calls core or the store directly; it only knows `ShipfrApi`, so the service client replaces the in-process engine without the CLI knowing.

## Test

`pnpm exec vitest run --project cli` from the repo root, with a fake `ShipfrApi`. End-to-end runs against real folders are in `apps/shipfr`.
