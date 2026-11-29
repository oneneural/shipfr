# ShipFR

ShipFR is a local-first work-management tool for developers and coding agents. The first milestone brings two projects, Markdown issues and linked documentation into one offline workflow across the CLI, MCP and web UI.

Product domain: shipfr.sh. Maintainer: OneNeural. This checkout is early: the `shipfr` command registers projects, lists and shows them and their issues, and changes an issue's status, rewriting only that value in the file. Issues are written by hand for now (file format v1, [ADR 0001](docs/adr/0001-file-format-v1.md)); creating them and editing other fields from ShipFR comes next.

**License:** not chosen yet. The repo has no LICENSE file until the founder decides; the decision is tracked in the workspace (doc-2).

## Requirements

- Node 26.13.1 (`.node-version`)
- pnpm 12.23.0 (`packageManager`; pnpm switches itself to it)

## Install, check and test

```bash
pnpm install
pnpm check     # build, types, Biome, sherif, knip, then every test
pnpm test      # every test
pnpm format    # fix formatting and import order
```

`pnpm check` must pass before a pull request. CI runs the same steps on every pull request and on `main`.

## Try it

```bash
pnpm install && pnpm build
alias shipfr="node $PWD/apps/shipfr/dist/bin.js"

cd ~/dev/my-project
shipfr project add --init --key MYP   # start a project here (writes .shipfr/project.md)
shipfr project list
shipfr project show --json
shipfr issue list                     # the project's issues, by number
shipfr issue list --status in_progress,review
shipfr issue show MYP-1               # one issue: fields, body, revision and problems
shipfr issue edit MYP-1 --status in_progress   # changes only the status value in the file
shipfr workspace                      # where ShipFR keeps its registry
```

`shipfr --help` lists every command. Set `SHIPFR_HOME` to keep the registry somewhere other than the platform's user data folder, for example a temporary folder while trying it.

## Layout

```text
shipfr/
├── apps/
│   └── shipfr/     the `shipfr` binary: wires the packages together
├── packages/
│   ├── contracts/  shared types: records, diagnostic and error codes, the API, the JSON envelope
│   ├── markdown/   source-preserving frontmatter parsing, status edits and new files
│   ├── core/       every rule: validation, project scope, issue queries, the status edit
│   ├── store/      the data folder, the registry, project locks and project files on disk
│   └── cli/        commands, human output, --json and exit codes
├── docs/
│   └── adr/        architecture decision records, starting with file format v1
├── .github/        CI
└── AGENTS.md       rules for agents and people working in this repo
```
