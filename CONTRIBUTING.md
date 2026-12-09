# Contributing to ShipFR

Thanks for helping. This page is the short version for people; [AGENTS.md](AGENTS.md) holds every rule in full, for you and for any coding agent you work with.

## Ask, report or propose

- **Questions and ideas:** ask in [Discussions](https://github.com/oneneural/shipfr/discussions), under Q&A or Ideas.
- **Bugs and feature requests:** run `shipfr feedback` (or `shipfr feedback --idea`), which opens the form with your versions filled in, or [open an issue](https://github.com/oneneural/shipfr/issues/new/choose) with its form. A bug report asks for the ShipFR version (`shipfr --version`), your OS and Node version, the steps, what you expected and what happened, and, if it runs, the output of `shipfr doctor --json`.
- **The docs and shipfr.dev:** "Send feedback" at the end of each docs page opens the Docs feedback form with the page filled in.
- **A small fix** (a typo, a clear bug with a test): open a pull request directly.
- **A larger change** (a new command, a change to the file format, a new dependency): open an issue first and describe the problem, so the maintainers can agree on the direction before you build it.

## Security

Don't report a vulnerability in a public issue. Use GitHub's [private vulnerability reporting](https://github.com/oneneural/shipfr/security/advisories/new) instead. In scope: the local service, its token and what a browser may call without it, and any write to a user's files.

## Set up

You need Node 26.13.1 or later, pnpm 12 and, for the browser tests, Google Chrome. The package you build installs on Node 24.16.0 or later; [releasing](docs/releasing.md#smoke-test-on-the-oldest-supported-node) says how to check that.

```bash
git clone https://github.com/oneneural/shipfr.git && cd shipfr
pnpm install
pnpm check
```

`pnpm check` builds everything, checks types, lint, formatting and unused code, then runs every test. [AGENTS.md](AGENTS.md#setup-and-commands) lists the other commands and how to run your build of `shipfr`.

## Make a change

1. Branch from `main`: `type/short-summary`, for example `fix/stale-claim-message`. The prefix gives your pull request its `type:` label, and the paths you change its `area:` labels.
2. Write the test first, then the code. Tests use a temporary folder as HOME and never touch your own projects.
3. Try the change the way a user would: run the command from a project folder, or use the web app in a browser.
4. Update the docs your change affects: the README and `docs/` at the root, app and package levels.
5. Run `pnpm check`, `pnpm release:pack` and `pnpm release:smoke`. All three must pass.

Where things live and why: [ARCHITECTURE.md](ARCHITECTURE.md) and the [architecture decision records](docs/adr/README.md).

## Commits and sign-off

Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`, lowercase and imperative, for example `feat(cli): add issue search`.

Sign off every commit with `git commit -s`. The `Signed-off-by` line certifies the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change or have the right to submit it under the project's license.

## Pull requests

Say what changed and why, how you tested it (the commands and what you saw), which checks you ran and which docs you updated. Keep one change per pull request. The maintainers review it, may ask for changes, and squash-merge it.

## License

ShipFR is licensed under AGPL-3.0-or-later. By contributing, you agree that your contribution is licensed the same way.
