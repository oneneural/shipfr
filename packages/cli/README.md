# @shipfr/cli

The `shipfr` command line: parses commands with Commander, calls `ShipfrApi`, and prints readable text or one `--json` envelope, with an exit code from the error's category.

## Interface

- `runCli({ argv, cwd, env, stdin, readFile, stdout, stderr, api, service, mcp, browser, holders, user?, version })`: runs one command and returns the exit code. `api` is in-process or the service client (`apps/shipfr` decides per command); `service` is the `ServiceControl` the `service` commands call; `mcp` is the `McpControl` whose `serve()` `mcp start` runs; `browser` (`{ open(url) }`, answering whether a browser started) is what `open` opens the link with. `holders` (`HolderTokens`: `tokenFor(actor)`, and `existingToken(actor)`, which `issue edit --status` uses and which never creates one) gives the claim commands the actor's token, and `user` is the OS user name, the actor when neither `--actor` nor `SHIPFR_ACTOR` names one. It reads nothing from `process` or the filesystem; `apps/shipfr` passes the real values and tests pass their own. `stdin` (`{ isTTY, readAll() }`) and `readFile(path)` are read only for `--body-file` (`issue create` and `issue edit`). On a TTY, `stdout.columns` sets the width long issue titles are cut to.

## Commands

| Command | Does |
| --- | --- |
| `shipfr project add [path]` | Registers the project at or above the folder (default: here). Writes only the registry |
| `shipfr project add --init --key KEY [--name NAME]` | Writes a new `.shipfr/project.md` at exactly the folder, only where none exists, then registers it |
| `shipfr project relocate [path]` | After moving or renaming a project's folder: points its registration at the folder (default: here), found upward like `add`. Prints the old and new path and what the old path holds now. Writes only the registry; refused when the old path still holds the project (a copy) or its descriptor can't be read |
| `shipfr project list` | Every registered project: key, name, issue count, path, and any problems |
| `shipfr project show [ref]` | One project: the one you are in, or a key, UID or path |
| `shipfr issue list [--status S]...` | The project's issues by readable number: ID, status, priority, title and markers (blocked, invalid, read-only), then every file's problems. `--status` takes slugs or labels, repeated or comma-separated |
| `shipfr issue create --title T [--status S] [--priority P] [--assignee A] [--labels L[,L]] [--add-doc PATH] [--remove-doc PATH] [--estimate "N UNIT"] [--due YYYY-MM-DD] [--body-file PATH]` | Creates `.shipfr/issues/<id>-<slug>.md` with the next readable ID, a new UUIDv7, `created_at` now and status `todo` unless given, and prints the ID, title, the fields given, the revision and the file. Takes the same values as `issue edit` (labels comma-separated; `--body-file -` reads standard input); a bad value exits 2 and creates nothing. Creates `.shipfr/issues/` when it is missing. `--clear` and `--expected-revision` don't apply |
| `shipfr issue show <ref>` | One issue by readable ID (`ATL-42`, any case) or UID: its fields, blockers, revision, problems and body |
| `shipfr issue edit <ref> [--title T] [--status S] [--priority P] [--assignee A] [--add-label L[,L]] [--remove-label L[,L]] [--labels L[,L]] [--estimate "N UNIT"] [--due YYYY-MM-DD] [--body-file PATH] [--clear F[,F]] [--expected-revision R] [--actor NAME]` | Changes any of these in one write, changing only their values' bytes (a missing key gets one line before the closing `---`; see [the editing profile](../markdown/docs/editing-profile.md)). Status takes a slug or label and priority any case; the file gets the slug and the lowercase priority. Labels: `--add-label` appends, `--remove-label` removes (both repeated or comma-separated), `--labels` replaces the whole list; names match exactly. `--estimate` takes a number above 0 and `points`, `hours` or `days` in any case, singular or plural (`3 points`, `3points`, `2.5 hours`, `1 day`; abbreviations such as `2.5h` are refused); the file gets the plural. `--body-file` replaces the body with a file's UTF-8 text, or standard input's with `-` (refused when standard input is a terminal); its line breaks become the file's newline. `--clear` takes `priority`, `assignee`, `labels`, `estimate` or `due`, repeated or comma-separated, and writes `null` in place of the value; the title, status and body can't be cleared, and setting and clearing one field is a usage error. With `--expected-revision` (as `issue show` prints it, or the full one from `--json`), only if the file still has it. Prints each changed field's old and new value (the body as line counts) and the new revision; when nothing differs, writes nothing. On a claimed issue only the holder changes `--status`: the actor's claim is sent (`--actor`, else `SHIPFR_ACTOR`, else the OS user), and someone else's or a lapsed one exits 4 with `conflict.claim_held` or `conflict.claim_lost` ([fencing](docs/output.md#changing-the-status-of-a-claimed-issue)) |
| `shipfr issue claim <ref> [--for 30m\|2h] [--actor NAME]` | Claims the issue for the actor (`--actor`, else `SHIPFR_ACTOR`, else the OS user) with a lease (default 60 minutes, 1 minute to 24 hours); claiming one you hold renews it. Someone else's live claim exits 4 naming them and when it ends. CLI commands by one actor share its claims, so give each agent its own actor ([claims](docs/output.md#claiming-an-issue)) |
| `shipfr issue renew <ref> [--for 30m\|2h] [--actor NAME]` | Extends the actor's live claim from now (default: its own length); a lease that already ended exits 4 with `conflict.claim_lost` |
| `shipfr issue release <ref> [--actor NAME]` | Ends the actor's claim; nothing to release is exit 0 |
| `shipfr issue revoke <ref> [--actor NAME]` | Takes back an issue someone else holds, recording who did |
| `shipfr project reset-claims [--actor NAME]` | Ends every live claim in the project at once by moving its claim epoch on, and prints how many ended; earlier holders must claim again ([reset](docs/output.md#resetting-a-projects-claims)) |
| `shipfr search <words...> [--all] [--limit N] [--offset N]` | Issues and mounted documents with those words (all must match; `"a phrase"`; the last word also as a prefix), an ID (`ATL-42`) or a path: in the project you are in, or every project with `--all` or outside any. The exact ID or path first, then text matches, each with a snippet. Always current; writes only the search index ([search](docs/output.md#search)) |
| `shipfr index status` | How current the search index is for each project (or `--project`'s), and its file's state. Writes nothing |
| `shipfr index rebuild` | Empties the search index (or `--project`'s part) and builds it again from the files |
| `shipfr workspace` | The data folder, the registry path and the project count |
| `shipfr service start [--port N] [--foreground]` | Starts one background service for the user on 127.0.0.1 and prints its address and pid; when one runs, reports it and changes nothing. The OS picks the port unless `--port` or `SHIPFR_SERVICE_PORT` sets it. `--foreground` runs the service in this process until it stops (what the background start runs). The three `service` commands take no `--project` |
| `shipfr service status` | Whether the service runs: status, address, pid, version, start time and uptime, requests answered and the data folder; not running exits 0 and says whether a stopped service left files behind |
| `shipfr service stop` | Asks the service to stop and waits until it has; not running is exit 0, and files a stopped service left are removed |
| `shipfr open [--no-browser]` | Opens ShipFR in your browser, signed in, on the project you are in (or `--project`; the workspace outside one): starts the service if none runs, asks it for a one-time sign-in link and opens it. The link works once, within 60 s, and the browser keeps a session until the service stops. `--no-browser` prints the link instead. When no browser starts, it prints the link with a `browser.open_failed` warning and exits 0 |
| `shipfr mcp start [--actor NAME]` | Serves MCP on stdio for a coding agent, claiming as the actor (else `SHIPFR_ACTOR`, else the OS user) with a token of its own, which runs it from its MCP configuration, until the agent closes the connection (exit 0). Stdout carries only protocol messages; logs go to stderr. Takes no `--json` or `--project` (exit 2). The tools: [the MCP tools](../mcp/docs/tools.md) |

While a service runs, every other command goes through it and prints exactly what it prints in-process; when it can't be reached before a request is sent, the command runs in-process. A service of another version is not used: the command runs in-process with a `service.version_mismatch` warning. `SHIPFR_SERVICE_IDLE_MS` sets the service's idle exit (default 30 minutes).

Label names are split at commas and trimmed, so a label containing a comma can't be named from the CLI; a client of `ShipfrApi` (such as MCP) passes real lists.

Global options: `--json`, `--project <ref>` (a key, a UID or a path), `--version`, `--help`. The envelope, every error code and the exit codes are in [docs/output.md](docs/output.md).

## Owns, and never

- **Owns:** argument parsing, human output (decision-2: the project first, the important facts in aligned columns, problems grouped by project or file, colour and title cutting only on a TTY, colour only without `NO_COLOR`), the envelope and exit codes.
- **Never:** reads `process`, decides a rule, or calls core or the store directly; it only knows `ShipfrApi`, so the service client replaces the in-process engine without the CLI knowing.

## Test

`pnpm exec vitest run --project cli` from the repo root, with a fake `ShipfrApi`. End-to-end runs against real folders are in `apps/shipfr`.
