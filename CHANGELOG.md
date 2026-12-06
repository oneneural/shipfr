# Changelog

User-visible changes, newest first: one line each, grouped by version. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

- `shipfr issue link` and MCP's `issue_link` record a Git branch, commit or pull request on an issue, as you tell it, in its own file in `.shipfr/git-links/`; `issue show`, `issue links` and MCP's `issue_show` and `issue_links` list them, and activity records each. The issue file never changes, and it works outside Git ([ADR 0028](docs/adr/0028-git-links-are-one-markdown-file-each.md)).
- Every issue shows its plan's revision: `issue show`, `issue note --section plan`, MCP's `issue_show` and `issue_section`, the context pack and the issue page. It changes with any edit of the plan, so a later approval can name exactly the plan it approved ([ADR 0026](docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)).
- ShipFR is open source under AGPL-3.0-or-later.
- ShipFR installs and runs on Node 24.16.0 or later, not only on Node 26.
- A command or MCP call sent just as the service stops for being idle runs (in-process, or on a new service) instead of failing with `UND_ERR_SOCKET`, and still runs once.
- `shipfr service set` saves the port or network setting while a service from 0.11.0-pre.5 or earlier still runs, and says it needs a restart, instead of failing with an internal error.
- The board opens without signing in, at `http://127.0.0.1:<port>/` and, with network listening on, from another machine on your network. Anyone who can reach the service can read and edit its projects ([ADR 0023](docs/adr/0023-the-board-opens-without-signing-in.md)).
- The web app is easier to use by keyboard and screen reader: Enter on a focused button presses it instead of opening the selected issue, focus comes back after editing a title or closing the create row, status colours and the document editor's Save shortcut are readable in the light theme, controls are named by what they show, and reduced motion turns animations off.

## 0.1.0-pre.1 to 0.11.0-pre.8 (2026-11-30 to 2026-12-06)

- Pre-releases: issues and docs as Markdown files in your project, the `shipfr` CLI with `--json` output, an MCP server for coding agents, a local service and a web app, with claims, workflows, acceptance criteria, dependencies, search and imports.
