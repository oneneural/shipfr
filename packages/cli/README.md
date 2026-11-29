# @shipfr/cli

The `shipfr` command line: parses commands with Commander, calls `ShipfrApi`, and prints readable text or one `--json` envelope, with an exit code from the error's category.

## Interface

- `runCli({ argv, cwd, env, stdout, stderr, api, version })`: runs one command and returns the exit code. It reads nothing from `process`; `apps/shipfr` passes the real values and tests pass their own. On a TTY, `stdout.columns` sets the width long issue titles are cut to.

## Commands

| Command | Does |
| --- | --- |
| `shipfr project add [path]` | Registers the project at or above the folder (default: here). Writes only the registry |
| `shipfr project add --init --key KEY [--name NAME]` | Writes a new `.shipfr/project.md` at exactly the folder, only where none exists, then registers it |
| `shipfr project list` | Every registered project: key, name, issue count, path, and any problems |
| `shipfr project show [ref]` | One project: the one you are in, or a key, UID or path |
| `shipfr issue list [--status S]...` | The project's issues by readable number: ID, status, priority, title and markers (blocked, invalid, read-only), then every file's problems. `--status` takes slugs or labels, repeated or comma-separated |
| `shipfr issue show <ref>` | One issue by readable ID (`ATL-42`, any case) or UID: its fields, blockers, revision, problems and body |
| `shipfr issue edit <ref> [--title T] [--status S] [--priority P] [--assignee A] [--due YYYY-MM-DD] [--clear F[,F]] [--expected-revision R]` | Changes any of these fields in one write, changing only their values' bytes (a missing key gets one line before the closing `---`). Status takes a slug or label and priority any case; the file gets the slug and the lowercase priority. `--clear` takes `priority`, `assignee` or `due`, repeated or comma-separated, and writes `null` in place of the value; the title and status can't be cleared, and setting and clearing one field is a usage error. With `--expected-revision` (as `issue show` prints it, or the full one from `--json`), only if the file still has it. Prints each changed field's old and new value and the new revision; when nothing differs, writes nothing |
| `shipfr workspace` | The data folder, the registry path and the project count |

Global options: `--json`, `--project <ref>` (a key, a UID or a path), `--version`, `--help`. The envelope, every error code and the exit codes are in [docs/output.md](docs/output.md).

## Owns, and never

- **Owns:** argument parsing, human output (decision-2: the project first, the important facts in aligned columns, problems grouped by project or file, colour and title cutting only on a TTY, colour only without `NO_COLOR`), the envelope and exit codes.
- **Never:** reads `process`, decides a rule, or calls core or the store directly; it only knows `ShipfrApi`, so the service client (SHIP-10) can replace the in-process engine.

## Test

`pnpm exec vitest run --project cli` from the repo root, with a fake `ShipfrApi`. End-to-end runs against real folders are in `apps/shipfr`.
