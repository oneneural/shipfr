<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/lockup-on-dark.svg">
    <img src="docs/assets/brand/lockup.svg" alt="shipfr" width="280">
  </picture>
</p>

<p align="center">Plan, document and ship with your coding agents.</p>
<p align="center">Issues, docs and decisions in one place. A powerful agent harness for solo developers building complex software.</p>
<p align="center"><sub>Plans are cheap. This ship is for real.</sub></p>

Plan your work in the web app or CLI. Connect your coding agent over MCP and it can pick up a ready issue, claim it and submit its work for your review. The issue itself is a Markdown file you can open in your editor.

[Install the beta](#install)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.webp">
  <img src="docs/assets/hero-light.webp" alt="Atlas issue list with ATL-2 open, showing its claim holder and acceptance criteria.">
</picture>

*In the Atlas demo, ATL-2 is assigned to dana and claimed by claude-1. Its acceptance criteria are open beside the list.*

Project management grew up for teams of fifty. You are one person with three agents and a deadline.<br>
ShipFR skips the ceremony: issues in Markdown, agents that claim work, and you reviewing what comes back.

## Why ShipFR

- **See who has the issue.** Agents in separate Git worktrees share the project's queue. If another agent holds a live claim, ShipFR tells the next agent who holds it and when it expires.
- **Pick up where a session stopped.** An agent can leave a handoff on the issue. The next session can read what changed and what still needs doing.
- **Keep the brief next to the work.** Link an issue to a Markdown doc where it already lives. Search across issues and docs, or open either in your editor.
- **Keep independent projects together.** Switch projects in the web app. Each project has its own issues and docs, whether it lives in a code repository or in your ShipFR home.
- **Work offline.** Once installed, ShipFR works on your machine without an internet connection or a ShipFR account. ShipFR is free to use locally and open source under AGPL-3.0-or-later.

## Install

ShipFR runs on macOS, Linux (WSL included) and Windows 10 and 11 on x64, with Node 24 (24.16.0 or later) or Node 26.1.0 or later. CI tests `main` on all three, and every release is installed and run end to end on each before it is published.
On any other Node (25 and 26.0 included) npm still installs it, with an `EBADENGINE` warning, and `shipfr` says which Node it needs.
Windows is supported from version `0.13.0-beta.2`: an earlier one installs there, but isn't supported.
Windows on ARM is untested, and a project on a network drive, a FAT32 or exFAT volume or in a OneDrive folder is not supported ([install](https://shipfr.dev/docs/install/)).

From the beta, `0.13.0-beta.1`, ShipFR is on npm as `@oneneural/shipfr`, and the command it installs is `shipfr`:

```bash
npm install -g @oneneural/shipfr          # the release tagged latest
npm install -g @oneneural/shipfr@<version> # or an exact version
shipfr --version
```

Each release is also on the [releases page](https://github.com/oneneural/shipfr/releases) as a tarball with its SHA-256, the same bytes npm holds, for an install you check yourself or one without the registry:

```bash
VERSION=0.13.0-beta.10
URL=https://github.com/oneneural/shipfr/releases/download/v$VERSION
curl -fLO "$URL/shipfr-$VERSION.tgz" -O "$URL/shipfr-$VERSION.tgz.sha256"
shasum -a 256 -c "shipfr-$VERSION.tgz.sha256"   # optional: check the download
npm install -g "./shipfr-$VERSION.tgz"
shipfr --version
```

The package has no dependencies. Upgrade by installing a newer one the same way; remove it with `npm uninstall -g @oneneural/shipfr`.

**Moving from a tarball install of a pre-release.** Releases before the beta installed as the package `shipfr`. It and `@oneneural/shipfr` both own the `shipfr` command, so npm refuses the new one (`EEXIST`) until the old one is gone. Remove it first; your projects and ShipFR's data folder stay as they are:

```bash
npm uninstall -g shipfr
npm install -g @oneneural/shipfr
```

For Tab completion in bash, zsh, fish or PowerShell, see `shipfr completion --help`.

## Start in two minutes

```bash
mkdir atlas && cd atlas
shipfr project add --init --key ATL --name Atlas   # writes .shipfr/project.md
shipfr issue create --title "Sign in with a magic link" --priority high
shipfr issue create --title "Share a trip by link" --labels sharing
shipfr issue list                                  # ATL-1 and ATL-2, by number
shipfr issue ac add ATL-2 "A shared link opens without signing in"
shipfr issue move ATL-2 --to in_progress
shipfr issue show ATL-2                            # fields, criteria, body
shipfr open                                        # the web app, on this project (no sign-in)
```

Each issue is a file such as `.shipfr/issues/ATL-1-sign-in-with-a-magic-link.md`: open it in your editor, change it, and every client sees the change. `shipfr --help` lists every command.

## Use it from a coding agent

From the project's folder, connect Claude Code or Codex, then check the connection:

```bash
shipfr mcp setup claude-code --write     # adds ShipFR to the project's .mcp.json
shipfr mcp setup codex --write           # or to Codex's config.toml
shipfr mcp doctor --client claude-code   # shipfr on PATH, the project, the service and the tools
```

The agent then lists ready work, claims an issue, reads its context, reports progress and submits it for review, all through the same files you see. Any other MCP client takes the same entry by hand:

```json
{ "mcpServers": { "shipfr": { "command": "shipfr", "args": ["mcp", "start"] } } }
```

The setup guide: [Connect an agent](https://shipfr.dev/docs/connect-an-agent/). Every tool: [packages/mcp/docs/tools.md](packages/mcp/docs/tools.md).

## Learn more

- [The docs](https://shipfr.dev/docs/): installing, a quickstart, connecting an agent, every command, backing up, restoring and upgrading a project, the ShipFR home, worktrees, repository bindings, the local service and the web app.
- [Importing from any tracker](https://shipfr.dev/docs/importing/): the import bundle a converter writes, its schema, `shipfr import check`, `shipfr import bundle` with its mapping file, `shipfr import csv` and `shipfr import json` for a spreadsheet or a JSON export, `shipfr import markdown` for a folder of notes or a TODO file, recipes for Linear's and Jira's CSV exports, `shipfr export bundle`, which writes a project as one, `shipfr export archive`, a zip of the project's files with a manifest, and `shipfr export site`, read-only pages to share ([the docs](https://shipfr.dev/docs/importing/#share-a-read-only-site)).
- [The file format](docs/format/README.md): the specification of every file ShipFR keeps in a project, with a JSON Schema per kind of file and a conformance corpus, for a tool that reads or writes them.
- [ARCHITECTURE.md](ARCHITECTURE.md): one engine, three clients, and how a write reaches a file.
- [DESIGN.md](DESIGN.md): how the web app looks, moves and speaks.
- [Architecture decision records](docs/adr/README.md), starting with [the file format](docs/adr/0001-file-format-v1.md).
- [The CLI's output and `--json` contract](packages/cli/docs/output.md), for scripts.

## Develop

From a clone you need Node 26.13.1 (`.node-version`) and pnpm 12.23.0 (`packageManager`). The installed package needs only Node 24 (24.16.0 or later) or Node 26.1.0 or later (ADR 0002).

```bash
pnpm install
pnpm check                                # build, types, lint, then every test (browser tests need Google Chrome)
pnpm release:pack && pnpm release:smoke   # pack the installable tarball and smoke-test it
```

How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md). How we treat each other: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Reporting a vulnerability, privately: [SECURITY.md](SECURITY.md). Who maintains ShipFR and how a pull request is merged: [MAINTAINERS.md](MAINTAINERS.md). The rules for agents and people changing the code: [AGENTS.md](AGENTS.md), with [each app's and package's own guide](AGENTS.md#packages-and-boundaries). How it is built: [ARCHITECTURE.md](ARCHITECTURE.md). Cutting a release: [docs/releasing.md](docs/releasing.md). The performance budgets and their benchmark: [docs/performance.md](docs/performance.md).

## License

AGPL-3.0-or-later: see [LICENSE](LICENSE).

<p align="center"><b>Ship. For real.</b></p>
