# shipfr

Plan, document and ship with your coding agents. Issues, docs and decisions in one place. A powerful agent harness for solo developers building complex software.

The `shipfr` command is one install: the CLI, a web app and an MCP server over your projects' Markdown issues and linked docs. Agents can claim a ready issue and submit their work for your review.

It needs Node 24.16.0 or later, on macOS, Linux or Windows 10 and 11 on x64. Windows on ARM is untested, and a project on a network drive, a FAT32 or exFAT volume or in a OneDrive folder is not supported ([install](https://shipfr.dev/docs/install/)). Once installed, ShipFR works offline without a ShipFR account.

```bash
cd my-project
shipfr project add --init --key MYP   # start a project here (writes .shipfr/project.md)
shipfr issue create --title "Add email sign-in" --priority high
shipfr issue list                     # MYP-1, by number
shipfr open                           # the web app in your browser, on this project
shipfr mcp setup claude-code --write  # let a coding agent use the same issues
```

`shipfr --help` lists every command.

- Install, upgrade and a two-minute start: [the ShipFR README](https://github.com/oneneural/shipfr#readme).
- Every command, the web app and agents: [the docs](https://shipfr.dev/docs/).
- The package is one bundle (an entry and the code it loads) with no dependencies, the web app, `LICENSE` (AGPL-3.0-or-later), `THIRD-PARTY-NOTICES.md` and this README ([what it holds](https://github.com/oneneural/shipfr/blob/main/apps/shipfr/docs/wiring.md#the-installable-package)).

## For contributors

This app wires every ShipFR package into the `shipfr` binary and holds no logic of its own. From a clone of the repo:

```bash
pnpm install && pnpm build && pnpm build:web
node apps/shipfr/dist/bin.js --help
node apps/shipfr/dist/bin.js open                          # the web app, served from apps/shipfr/web/
pnpm exec vitest run --project shipfr --project shipfr-watch   # after pnpm build
pnpm release:pack && pnpm release:smoke                    # the installable tarball, packed and smoke-tested
```

Use a temporary `HOME` and `SHIPFR_HOME` to try it with throwaway projects.

- [docs/wiring.md](https://github.com/oneneural/shipfr/blob/main/apps/shipfr/docs/wiring.md): what each source file wires, the release scripts and the tarball's contents.
- [docs/testing.md](https://github.com/oneneural/shipfr/blob/main/apps/shipfr/docs/testing.md): the test suites, fixtures, ports and services.
- [AGENTS.md](https://github.com/oneneural/shipfr/blob/main/AGENTS.md) for the repo's rules, and [releasing](https://github.com/oneneural/shipfr/blob/main/docs/releasing.md) for cutting a release.

**Ship. For real.**
