# Contributing to ShipFR

Thanks for helping. This page is the short version for people; [AGENTS.md](AGENTS.md) holds every rule in full, for you and for any coding agent you work with. How ShipFR is built, and where each behaviour lives: [ARCHITECTURE.md](ARCHITECTURE.md). Who maintains it: [MAINTAINERS.md](MAINTAINERS.md).

- [Ask, report or propose](#ask-report-or-propose)
- [Security](#security)
- [Set up](#set-up)
- [Your first change](#your-first-change)
- [Make a change](#make-a-change)
- [Documentation changes](#documentation-changes)
- [Changing the file format](#changing-the-file-format)
- [Commits and sign-off](#commits-and-sign-off)
- [Pull requests](#pull-requests)
- [License](#license)

## Ask, report or propose

- **Questions and ideas:** ask in [Discussions](https://github.com/oneneural/shipfr/discussions), under Q&A or Ideas.
- **Bugs and feature requests:** run `shipfr feedback` (or `shipfr feedback --idea`), which opens the form with your versions filled in, or [open an issue](https://github.com/oneneural/shipfr/issues/new/choose) with its form. A bug report asks for the ShipFR version (`shipfr --version`), your OS and Node version, the steps, what you expected and what happened, and, if it runs, the output of `shipfr doctor --json`.
- **The docs and shipfr.dev:** "Send feedback" at the end of each docs page opens the Docs feedback form with the page filled in.
- **A small fix** (a real typo, a wrong command in the docs, a clear bug with a test): open a pull request directly. [Documentation changes](#documentation-changes) says which docs pull requests are welcome.
- **A larger change** (a new command, a change to the file format, a new dependency): open an issue first and describe the problem, so the maintainers can agree on the direction before you build it.

## Security

Don't report a vulnerability in a public issue. Use GitHub's [private vulnerability reporting](https://github.com/oneneural/shipfr/security/advisories/new) instead, or email [security@oneneural.ai](mailto:security@oneneural.ai) if you can't use GitHub. In scope: the local service, its token and what a browser may call without it, and any write to a user's files. [SECURITY.md](SECURITY.md) has the supported versions and the full scope.

## Set up

You need Node 26.13.1 or later, pnpm 12 and, for the browser tests, Google Chrome. The package you build runs on Node 24 (24.16.0 or later) or Node 26.1.0 or later; [releasing](docs/releasing.md#smoke-test-on-the-oldest-supported-node) says how to check that.

```bash
git clone https://github.com/oneneural/shipfr.git && cd shipfr
pnpm install
pnpm check
```

`pnpm check` builds everything, checks types, lint, formatting and unused code, then runs every test. [AGENTS.md](AGENTS.md#setup-and-commands) lists the other commands and how to run your build of `shipfr`.

## Your first change

1. Pick an issue labelled [good first issue](https://github.com/oneneural/shipfr/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22), and say in a comment that you're taking it.
2. Branch from `main`:

   ```bash
   git switch -c fix/short-summary
   ```

3. Write a test that fails without your change, in the `test/` folder of the package you change, then make it pass. Run that package's tests on their own, for example core's:

   ```bash
   pnpm vitest run --project core
   ```

4. Run everything again:

   ```bash
   pnpm check
   ```

5. Commit with a sign-off. Git signs with your name and email, so set them once if you haven't:

   ```bash
   git config --global user.name "Your Name"
   git config --global user.email you@example.com
   git commit -s -am "fix(core): say what changed"
   ```

   `-a` commits the files Git already tracks; `git add` a new test file first.
6. Run `pnpm release:pack` and `pnpm release:smoke`, which every pull request needs too ([Make a change](#make-a-change)). Then fork the repository on GitHub, push the branch to your fork and open a pull request, as [below](#pull-requests).

## Make a change

1. Branch from `main`: `type/short-summary`, for example `fix/stale-claim-message`. The prefix gives your pull request its `type:` label, and the paths you change its `area:` labels.
2. Write the test first, then the code. Tests use a temporary folder as HOME and never touch your own projects.
3. Try the change the way a user would: run the command from a project folder, or use the web app in a browser.
4. Update the docs your change affects: the README and `docs/` at the root, app and package levels.
5. Run `pnpm check`, `pnpm release:pack` and `pnpm release:smoke`. All three must pass.

Where things live and why: [ARCHITECTURE.md](ARCHITECTURE.md) and the [architecture decision records](docs/adr/README.md).

## Documentation changes

Docs pull requests are welcome when they fix something a reader would get wrong:

- a real typo or a broken link;
- a command, flag, option, path or code sample that doesn't match how ShipFR works today;
- a statement that is no longer true;
- anything an open issue asks for.

Say in the pull request what was wrong and how you checked it, for example the command you ran and what it printed.

A pull request that only changes documentation, links no open issue, and is cosmetic is closed with a short comment and the `not planned` label:

- whitespace, formatting or rewording, including British and American spellings;
- adding your name, a badge or a link;
- a translation nobody asked for;
- a "typo" that wasn't one.

A coding agent checks each docs-only pull request, and closes it only when it confirms one of these. If yours was closed and it does fix a real error, open an issue or a new pull request that says what is wrong. To propose a bigger docs change, such as a new guide, a restructure or a translation, open an issue first.

## Changing the file format

The file format is what a person edits by hand and what other tools read and write, so a change to it is a decision first:

- **Open an issue first** and agree on the change with the maintainers before you build it.
- **An ADR records it:** what changes, why, and what happens to files written before it ([how to write one](docs/adr/README.md)). The format today is [the specification](docs/format/README.md), with a dated entry in its [changes](docs/format/changes.md) for each change other tools must follow; what an edit may change is the [editing profile](packages/markdown/docs/editing-profile.md).
- **The specification, its JSON Schemas and its conformance corpus change together,** in the same pull request as the code, so a tool checked against any one of them agrees with ShipFR.
- **Files written before keep working.** A change they don't meet raises `schema_version` and adds an upgrade step, which `shipfr project upgrade` applies when the person asks; a read never rewrites a file ([ADR 0032](docs/adr/0032-backup-restore-and-format-upgrades.md#format-upgrades-calls-8-9)).

## Commits and sign-off

Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`, lowercase and imperative, for example `feat(cli): add issue search`.

Sign off every commit with `git commit -s`. The `Signed-off-by` line certifies the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change or have the right to submit it under the project's license.

## Pull requests

Say what changed and why, how you tested it (the commands and what you saw), which checks you ran and which docs you updated. Keep one change per pull request. The maintainers review it, may ask for changes, and squash-merge it; [MAINTAINERS.md](MAINTAINERS.md) says who they are and how they review.

No test runs on GitHub for a pull request, so don't wait for a check there. The three commands under [Make a change](#make-a-change) are the check: run them on your last commit and say what they printed. Before the merge, a maintainer runs them again on Linux. When your change touches Windows or macOS, say which of them you tried it on ([what runs where](docs/releasing.md#what-runs-where)).

## License

ShipFR is licensed under AGPL-3.0-or-later. By contributing, you agree that your contribution is licensed the same way.
