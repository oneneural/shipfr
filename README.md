# ShipFR

ShipFR is a local-first work-management tool for developers and coding agents. The first milestone brings two projects, Markdown issues and linked documentation into one offline workflow across the CLI, MCP and web UI.

Product domain: shipfr.sh. Maintainer: OneNeural. This checkout is at the planning and feasibility stage.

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

## Layout

```text
shipfr/
├── packages/
│   └── markdown/  source-preserving frontmatter parsing and status edits
├── docs/
│   └── adr/       architecture decision records, starting with file format v1
├── .github/       CI
└── AGENTS.md      rules for agents and people working in this repo
```
