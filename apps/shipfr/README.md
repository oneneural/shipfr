# shipfr

## What it is

Plan, document and ship with your coding agents. Issues, docs and decisions in one place. A powerful agent harness for solo developers building complex software.

The `shipfr` command is one install: the CLI, a web app and an MCP server over your projects' Markdown issues and linked docs. Agents can claim a ready issue and submit their work for your review.

This beta needs Node 24 (24.16.0 or later) or Node 26.1.0 or later, on macOS, Linux or Windows 10 and 11 on x64. On any other Node, `shipfr` says which one it needs.
Windows is supported from version `0.13.0-beta.2`. Windows on ARM is untested, and a project on a network drive, a FAT32 or exFAT volume or in a OneDrive folder is not supported ([install](https://shipfr.dev/docs/install/)).
Once installed, ShipFR works offline without a ShipFR account.

## How it fits

- **Your files stay yours.** Issues and docs are Markdown in your project's folder, and ShipFR changes only the bytes it means to change.
- **One engine, three clients.** The CLI, the web app and your agents read the same records under the same rules. A small service on your machine lets them share live changes.
- **One package, no dependencies.** It holds the command, the web app, `LICENSE` (AGPL-3.0-or-later), `THIRD-PARTY-NOTICES.md` and this README ([what it holds](https://github.com/oneneural/shipfr/blob/main/apps/shipfr/docs/wiring.md#the-installable-package)).

## Use

```bash
npm install -g @oneneural/shipfr      # the command it installs is shipfr
shipfr --version
```

```bash
cd my-project
shipfr project add --init --key MYP   # start a project here (writes .shipfr/project.md)
shipfr issue create --title "Add email sign-in" --priority high
shipfr issue list                     # MYP-1, by number
shipfr open                           # the web app in your browser, on this project
shipfr mcp setup claude-code --write  # let a coding agent use the same issues
```

`shipfr --help` lists every command, and `shipfr doctor` says what is wrong and how to fix it. Upgrade by installing again; remove it with `npm uninstall -g @oneneural/shipfr`.

If you installed a release from before the beta, run `npm uninstall -g shipfr` first: the old package owns the same command. Your projects stay as they are.

## Develop and test

In the repo, this app wires every ShipFR package into the `shipfr` binary and holds no logic of its own. From a clone:

```bash
pnpm install && pnpm build && pnpm build:web
node apps/shipfr/dist/bin.js --help
pnpm exec vitest run --project shipfr --project shipfr-watch   # the end-to-end tests
pnpm release:pack && pnpm release:smoke                        # pack the installable tarball and smoke-test it
```

Use a temporary `HOME` and `SHIPFR_HOME` to try your build with throwaway projects.

## Links

- [The docs](https://shipfr.dev/docs/): a quickstart, every command, the web app and connecting an agent.
- [ShipFR on GitHub](https://github.com/oneneural/shipfr#readme), and [its releases](https://github.com/oneneural/shipfr/releases) as tarballs with their SHA-256.
- [docs/wiring.md](https://github.com/oneneural/shipfr/blob/main/apps/shipfr/docs/wiring.md): what each source file wires, the release scripts and the tarball's contents.
- [docs/testing.md](https://github.com/oneneural/shipfr/blob/main/apps/shipfr/docs/testing.md): the test suites, fixtures, ports and services.
- [AGENTS.md](https://github.com/oneneural/shipfr/blob/main/AGENTS.md) for the repo's rules, and [releasing](https://github.com/oneneural/shipfr/blob/main/docs/releasing.md) for cutting a release.

**Ship. For real.**
