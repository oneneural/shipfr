# Where the code goes

## The entry

- `runCli({ argv, cwd, env, stdin, readFile, stdout, stderr, api, readOnlyApi?, service, readOnlyService?, mcp, browser, holders, user?, version, host? })`: runs one command and returns the exit code.
  `api` is in-process or the service client (`apps/shipfr` decides per command); `readOnlyApi` is what a [read-only](output.md#read-only) run calls instead (none: its every call is refused); `service` is the `ServiceControl` the `service` commands call, and `readOnlyService` a read-only run's, which sends only the read token (none: refused); `mcp` is the `McpControl` whose `serve()` `mcp start` runs, and whose `setup()` and `doctor()` `mcp setup` and `mcp doctor` run;
  `browser` (`{ open(url) }`, answering whether a browser started) is what `open` and `feedback` open the link with; `host` (`{ platform, node }`) is the machine `feedback` names in its link.
  `holders` (`HolderTokens`: `tokenFor(actor)`, and `existingToken(actor)`, which `issue edit --status` uses and which never creates one) gives the claim commands the actor's token, and `user` is the OS user name, the actor when neither `--actor` nor `SHIPFR_ACTOR` names one.
  It reads nothing from `process` or the filesystem; `apps/shipfr` passes the real values and tests pass their own.
  `stdin` (`{ isTTY, readAll() }`) and `readFile(path)` are read only for `--body-file` and `--input` (`issue create` and `issue edit`).
  On a TTY, `stdout.columns` sets the width long issue titles are cut to.

## Command groups

`src/run.ts` only builds the program, adds each command group and reads the command table; the table sorts the top level into help's groups. Each group has a module in `src/commands/` and its human output in `src/human/`:

| Group | Command module | Human output |
| --- | --- | --- |
| `project`, `workspace` | `project.ts` | `project.ts`, `binding.ts` (bind, unbind), `project-check.ts`, `upgrade.ts` |
| `home` | `home.ts` | `home.ts` |
| `issue` list, ready, show, create, edit, move | `issue.ts` (options parsed in `issue-input.ts`) | `issue.ts` (show, list), `edit.ts` (writes) |
| `issue block`, `unblock`, `dep` | `issue-block.ts` | `edit.ts` |
| `issue bulk` | `issue-bulk.ts` | `bulk.ts` |
| `issue relate`, `unrelate`, `duplicate` | `issue-relate.ts` | `edit.ts` |
| `issue ac`, `issue dod` | `issue-criteria.ts` | `edit.ts` |
| `issue note` | `issue-note.ts` | `edit.ts` |
| `issue comment`, `issue comments` | `issue-comment.ts` | `comment.ts` |
| `issue link`, `issue unlink`, `issue links` | `issue-link.ts` | `git-link.ts` |
| `issue approve`, `request-changes`, `plan`, `reviews` | `issue-review.ts` | `review.ts` |
| `issue evidence` | `issue-evidence.ts` | `evidence.ts` |
| `issue ask`, `request` | `request.ts` | `request.ts` |
| `inbox` | `inbox.ts` | `request.ts` |
| `issue context`, `context` | `context.ts` | `context.ts` |
| `issue claim`, `renew`, `release`, `revoke`, `next`, `project reset-claims`, `claim list` | `claim.ts` (`reset-claims` is in `project.ts`) | `claim.ts` |
| `execution`, `issue submit` | `execution.ts` | `execution.ts` |
| `control` | `control.ts` | `control.ts` |
| `activity` | `activity.ts` | `activity.ts` |
| `agent` | `agent.ts` | `agent.ts` |
| `doc` | `doc.ts` | `doc.ts` |
| `workflow` | `workflow.ts` | `workflow.ts` |
| `milestone` | `milestone.ts` | `milestone.ts` |
| `epic` | `epic.ts` | `epic.ts` |
| `cycle` | `cycle.ts` | `cycle.ts` |
| `release` | `release.ts` | `release.ts` |
| `view` | `view.ts` | `view.ts` |
| `import`, `export` | `import.ts`, `export.ts` | `import.ts`, `export.ts` |
| `backup` | `backup.ts` | `backup.ts` (create, list), `restore.ts` |
| `search`, `index` | `search.ts` | `search.ts` |
| `open`, `service`, `mcp start` | `service.ts` | `service.ts` |
| bare `shipfr` | `start.ts` | `start.ts` |
| `completion` | `completion.ts` (the scripts are made in `src/completion.ts`, the part each shell runs at Tab is `src/completion-engines.ts`) | none |
| `mcp setup`, `mcp doctor` | `mcp.ts` | `mcp.ts` |
| `doctor` | `doctor.ts` | `doctor.ts` |
| `diagnostics`, `feedback` | `diagnostics.ts`, `feedback.ts` | `diagnostics.ts`, `feedback.ts` |
| `settings`, `prune` | `settings.ts`, `prune.ts` | `settings.ts`, `prune.ts` |

A new command goes in its group's module and its renderer in the matching `src/human/` module (re-exported by `src/human.ts`, so commands call `human.<renderer>`).
Its `CommandName` is its path joined with dots (`issue.dep.add`), added to `COMMAND_NAMES` in `@shipfr/contracts`; a command named otherwise has a line in `NAMES` in `src/commands/table.ts`.
A new group gets its own pair of modules, one `register...` call in `run.ts`'s `buildProgram`, its word in `GROUPS` (`src/commands/table.ts`) and its examples in `src/help/<noun>.ts`; `test/grammar.test.ts` fails until each is there.

The command table (`src/commands/table.ts`) reads Commander's tree once, after registration: each command's path, `CommandName`, group, arguments, options (with their fixed values) and whether it is hidden.
Help, completion, usage errors and the command a failed parse names all read it, so the grammar is written once, in the `register...` functions.
A flag's fixed values come from Commander's `.choices()`, or from `VALUES` in the table for a flag that checks its values itself; `test/completion.test.ts` fails for a `VALUES` key that names no flag.
What every command shares is in `src/runner.ts` (reporting an outcome, usage errors, `--limit` and `--cursor`, the actor, claim and lease options, `--idempotency-key`) and `src/human/format.ts` (columns, labels, diagnostics, failures, values).
Every failure is rendered by `failure` in `format.ts`, which escapes the whole error first.
An error, warning or hint printed anywhere else goes through `plain` (one text) or `printable` (a whole report) from `src/human/plain.ts`, so text ShipFR repeats never acts on the terminal ([output](output.md#text-and-json)).
Keep each file near 600 lines at most: split a module that grows past it.
