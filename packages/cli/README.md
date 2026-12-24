# @shipfr/cli

## What it is

The `shipfr` command line: it parses commands with Commander, calls `ShipfrApi`, and prints readable text or one `--json` envelope, with an exit code from the error's category.

## How it fits

- **Uses** `@shipfr/contracts`, Commander and Zod. **Used by** `apps/shipfr`, which gives it the real environment, and by `apps/site`, which builds its CLI reference from the help.
- **Owns** parsing arguments, human output, the envelope and the exit codes. Colour and title cutting are for a terminal only, and there is no colour with `NO_COLOR`.
- **Never** reads `process`, decides a rule, or calls core or the store directly. It only knows `ShipfrApi`, so the service's client replaces the in-process engine without the CLI knowing.

## Use

```bash
shipfr                              # where to start, and the project this folder is in
shipfr --help                       # every command, by group
shipfr issue --help                 # one group, with examples
shipfr issue list --json | jq .data # one envelope on stdout, for a script
```

The grammar is `shipfr <noun> <verb> [ref] [flags]`. What each command does: [docs/commands.md](docs/commands.md). What it prints: [docs/output.md](docs/output.md).

In code, `runCli(io)` runs one command over the `CliIo` it is given and returns the exit code ([docs/code.md](docs/code.md#the-entry)).

## Develop and test

From the repo root:

```bash
pnpm install && pnpm build                     # a package's tests read the others' built code
pnpm exec vitest run --project cli
pnpm --filter @shipfr/cli typecheck
```

The tests use a fake `ShipfrApi`; end-to-end runs against real folders are in `apps/shipfr`. Where a new command goes: [docs/code.md](docs/code.md).

## Links

- [docs/commands.md](docs/commands.md): every command.
- [docs/output.md](docs/output.md): text and JSON output, every error code and the exit codes.
- [docs/code.md](docs/code.md): the modules, the command table, and how to add a command.
- [The CLI reference](https://shipfr.dev/docs/reference/cli/) on shipfr.dev, made from the commands' help.
