# ShipFR

ShipFR is a local-first work-management tool for developers and coding agents. The first milestone brings two projects, Markdown issues and linked documentation into one offline workflow across the CLI, MCP and web UI.

Product domain: shipfr.sh. Maintainer: OneNeural. This checkout is early: the `shipfr` command registers projects, keeps them when their folders move, lists and shows them and their issues, creates issues with the next readable ID, and changes an issue's title, status, priority, assignee, labels, estimate, due date and body, rewriting only those values in the file. Issues are Markdown files in file format v1 ([ADR 0001](docs/adr/0001-file-format-v1.md)), so they can also be written by hand.

**License:** not chosen yet. The repo has no LICENSE file until the founder decides; the decision is tracked in the workspace (doc-2).

## Install

Pre-releases are tarballs on [GitHub releases](https://github.com/oneneural/shipfr/releases); nothing is on npm yet. You need Node 26.13.1 or later, npm and the GitHub CLI with access to this repo.

```bash
cd "$(mktemp -d)"
gh release download v0.1.0-pre.2 --repo oneneural/shipfr --pattern 'shipfr-*'
shasum -a 256 -c shipfr-0.1.0-pre.2.tgz.sha256
npm install -g ./shipfr-0.1.0-pre.2.tgz
shipfr --version
```

The tarball has no dependencies, so the install needs no network. Upgrade by installing a newer tarball the same way; remove it with `npm uninstall -g shipfr`. Cutting a release: [docs/releasing.md](docs/releasing.md).

## Develop, check and test

From a checkout you need Node 26.13.1 (`.node-version`) and pnpm 12.23.0 (`packageManager`; pnpm switches itself to it).

```bash
pnpm install
pnpm check     # build, types, Biome, sherif, knip, then every test
pnpm test      # every test
pnpm format    # fix formatting and import order
pnpm release:pack && pnpm release:smoke   # pack the installable tarball and smoke-test it
```

`pnpm check` must pass before a pull request. CI runs the same steps, then packs and smoke-tests the tarball, on every pull request and on `main`.

## Try it from a checkout

```bash
pnpm install && pnpm build
alias shipfr="node $PWD/apps/shipfr/dist/bin.js"

cd ~/dev/my-project
shipfr project add --init --key MYP   # start a project here (writes .shipfr/project.md)
shipfr project list
shipfr project show --json
shipfr issue create --title "Add email sign-in"   # writes .shipfr/issues/MYP-1-add-email-sign-in.md
shipfr issue create --title "Plan the launch" --priority high --labels ops,launch --due 2026-12-15 --body-file notes.md
shipfr issue list                     # the project's issues, by number
shipfr issue list --status in_progress,review
shipfr issue show MYP-1               # one issue: fields, body, revision and problems
shipfr issue edit MYP-1 --status in_progress   # changes only the status value in the file
shipfr issue edit MYP-1 --title "Sign in with a passkey" --priority high --assignee dana --due 2026-12-15
shipfr issue edit MYP-1 --clear assignee,due    # writes null in place of each value
shipfr issue edit MYP-1 --add-label ux --remove-label backend --estimate "2 days"
shipfr issue edit MYP-1 --body-file notes.md    # or --body-file - < notes.md; the frontmatter stays as it is
shipfr workspace                      # where ShipFR keeps its registry

mv ~/dev/my-project ~/work/my-project
cd ~/work/my-project
shipfr project relocate               # point the registration here; the project's files are not touched
```

`shipfr --help` lists every command. Set `SHIPFR_HOME` to keep the registry somewhere other than the platform's user data folder, for example a temporary folder while trying it.

## Layout

```text
shipfr/
├── apps/
│   └── shipfr/     the `shipfr` binary: wires the packages together
├── packages/
│   ├── contracts/  shared types: records, diagnostic and error codes, the API, the JSON envelope
│   ├── markdown/   source-preserving frontmatter parsing, field edits and new files
│   ├── core/       every rule: validation, project scope, issue queries, creating issues, field edits
│   ├── store/      the data folder, the registry, project locks and project files on disk
│   └── cli/        commands, human output, --json and exit codes
├── docs/
│   ├── adr/        architecture decision records: file format v1, the bundled package
│   └── releasing.md  how to cut a pre-release
├── .github/        CI and the release workflow
└── AGENTS.md       rules for agents and people working in this repo
```
