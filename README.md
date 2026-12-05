<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/lockup-on-dark.svg">
    <img src="docs/assets/brand/lockup.svg" alt="shipfr" width="280">
  </picture>
</p>

<p align="center">Local-first issues and docs for developers and their coding agents.</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.webp">
  <img src="docs/assets/hero-light.webp" alt="ShipFR's web app: a project's issues grouped by status, with one issue open beside the list">
</picture>

## What it is

ShipFR keeps a project's issues as Markdown files in your repository, next to the code and docs they are about. One CLI, one MCP server and one web app work over the same files, on your machine, with no account and no network. Coding agents take work from the same queue as you: they claim an issue before they start, so two agents never build the same thing.

## Why ShipFR

- **Your files stay yours.** Issues are plain Markdown with YAML frontmatter. ShipFR changes only the values you edit and keeps every other byte, so hand edits and Git diffs stay clean.
- **Built for agents.** Ready work in order, claims that expire, one bounded read with everything an issue needs, and handoffs a new session resumes from.
- **One queue across Git worktrees.** Agents in separate worktrees share one set of issues and claims.
- **Docs linked where they are.** Mount a docs folder in place; issues link to documents and search covers both.
- **Offline, always.** No account, no telemetry, no outside request, not even for an image in your docs.

## Install

You need Node 26.13.1 or later. Pick the newest version on the [releases page](https://github.com/oneneural/shipfr/releases), then download, check and install it:

```bash
VERSION=0.11.0-pre.4
URL=https://github.com/oneneural/shipfr/releases/download/v$VERSION
curl -fLO "$URL/shipfr-$VERSION.tgz" -O "$URL/shipfr-$VERSION.tgz.sha256"
shasum -a 256 -c "shipfr-$VERSION.tgz.sha256"   # optional: check the download
npm install -g "./shipfr-$VERSION.tgz"
shipfr --version
```

The tarball has no dependencies. Upgrade by installing a newer one the same way; remove it with `npm uninstall -g shipfr`.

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
shipfr open                                        # the web app, signed in, on this project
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

The setup guide: [docs/mcp-setup.md](docs/mcp-setup.md). Every tool: [packages/mcp/docs/tools.md](packages/mcp/docs/tools.md).

## Learn more

- [The guide](docs/guide.md): every command, the ShipFR home, worktrees, repository bindings, the local service, the web app and agents.
- [ARCHITECTURE.md](ARCHITECTURE.md): one engine, three clients, and how a write reaches a file.
- [DESIGN.md](DESIGN.md): how the web app looks, moves and speaks.
- [Architecture decision records](docs/adr/README.md), starting with [the file format](docs/adr/0001-file-format-v1.md).
- [The CLI's output and `--json` contract](packages/cli/docs/output.md), for scripts.

## Develop

From a clone you need Node 26.13.1 (`.node-version`) and pnpm 12.23.0 (`packageManager`).

```bash
pnpm install
pnpm check                                # build, types, lint, then every test (browser tests need Google Chrome)
pnpm release:pack && pnpm release:smoke   # pack the installable tarball and smoke-test it
```

How to contribute: [CONTRIBUTING.md](CONTRIBUTING.md). The rules for agents and people changing the code: [AGENTS.md](AGENTS.md). How it is built: [ARCHITECTURE.md](ARCHITECTURE.md). Cutting a release: [docs/releasing.md](docs/releasing.md).

## License

AGPL-3.0-or-later: see [LICENSE](LICENSE).
