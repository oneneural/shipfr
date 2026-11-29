# @shipfr/cli

The `shipfr` command line: parses commands with Commander, calls `ShipfrApi`, and prints readable text or one `--json` envelope, with an exit code from the error's category.

## Interface

- `runCli({ argv, cwd, env, stdout, stderr, api, version })`: runs one command and returns the exit code. It reads nothing from `process`; `apps/shipfr` passes the real values and tests pass their own.

## Commands

| Command | Does |
| --- | --- |
| `shipfr project add [path]` | Registers the project at or above the folder (default: here). Writes only the registry |
| `shipfr project add --init --key KEY [--name NAME]` | Writes a new `.shipfr/project.md` at exactly the folder, only where none exists, then registers it |
| `shipfr project list` | Every registered project: key, name, path, and any problems |
| `shipfr project show [ref]` | One project: the one you are in, or a key, UID or path |
| `shipfr workspace` | The data folder, the registry path and the project count |

Global options: `--json`, `--project <ref>` (a key, a UID or a path), `--version`, `--help`. The envelope, every error code and the exit codes are in [docs/output.md](docs/output.md).

## Owns, and never

- **Owns:** argument parsing, human output (decision-2: the important facts first, aligned columns, problems grouped by project, colour only on a TTY without `NO_COLOR`), the envelope and exit codes.
- **Never:** reads `process`, decides a rule, or calls core or the store directly; it only knows `ShipfrApi`, so the service client (SHIP-10) can replace the in-process engine.

## Test

`pnpm exec vitest run --project cli` from the repo root, with a fake `ShipfrApi`. End-to-end runs against real folders are in `apps/shipfr`.
