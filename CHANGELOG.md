# Changelog

User-visible changes, newest first: one line each, grouped by version. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

- `shipfr issue link --checkout [--base <ref>]` and MCP's `issue_link` with `checkout` record the branch you're on from your checkout: its head commit, `origin`, and the paths changed since the base (at most 500), or the commit on a detached HEAD. It warns of uncommitted changes and runs only local, read-only Git. A short `--commit` your repository has is stored in full with its subject and paths ([ADR 0028](docs/adr/0028-git-links-are-one-markdown-file-each.md#2026-12-06-the-checkout-capture-ship-3312)).
- `shipfr issue link` and MCP's `issue_link` record a Git branch, commit or pull request on an issue, as you tell it, in its own file in `.shipfr/git-links/`; `issue show`, `issue links` and MCP's `issue_show` and `issue_links` list them, and activity records each. The issue file never changes, and it works outside Git ([ADR 0028](docs/adr/0028-git-links-are-one-markdown-file-each.md)).
- A person approves an issue's plan, or asks for changes to it, from the issue page or with `shipfr issue approve` and `shipfr issue request-changes` in a terminal; each review names the exact plan revision and is its own sealed file in `.shipfr/reviews/`. A coding agent can't: MCP has no tool for it, and the CLI refuses without a terminal or with `--json`. A review written or edited by hand shows as unverified and never counts. `shipfr issue plan --diff` and the issue page show what changed since the last approval ([ADR 0026](docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)).
- The activity log moves to schema 3 with the first change this version records; an older ShipFR then shows activity as unavailable, so upgrade every copy that shares the data folder.
- Every issue shows its plan's revision: `issue show`, `issue note --section plan`, MCP's `issue_show` and `issue_section`, the context pack and the issue page. It changes with any edit of the plan, so a later approval can name exactly the plan it approved ([ADR 0026](docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)).
- ShipFR is open source under AGPL-3.0-or-later.
- ShipFR installs and runs on Node 24.16.0 or later, not only on Node 26.
- A command or MCP call sent just as the service stops for being idle runs (in-process, or on a new service) instead of failing with `UND_ERR_SOCKET`, and still runs once.
- `shipfr service set` saves the port or network setting while a service from 0.11.0-pre.5 or earlier still runs, and says it needs a restart, instead of failing with an internal error.
- The board opens without signing in, at `http://127.0.0.1:<port>/` and, with network listening on, from another machine on your network. Anyone who can reach the service can read and edit its projects ([ADR 0023](docs/adr/0023-the-board-opens-without-signing-in.md)).
- The web app is easier to use by keyboard and screen reader: Enter on a focused button presses it instead of opening the selected issue, focus comes back after editing a title or closing the create row, status colours and the document editor's Save shortcut are readable in the light theme, controls are named by what they show, and reduced motion turns animations off.

## 0.1.0-pre.1 to 0.11.0-pre.8 (2026-11-30 to 2026-12-06)

- Pre-releases: issues and docs as Markdown files in your project, the `shipfr` CLI with `--json` output, an MCP server for coding agents, a local service and a web app, with claims, workflows, acceptance criteria, dependencies, search and imports.
