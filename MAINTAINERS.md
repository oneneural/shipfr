# Maintainers

Who maintains ShipFR, and how a pull request gets reviewed and merged.
How to make one is in [CONTRIBUTING.md](CONTRIBUTING.md).

## Who

| Name | GitHub | Role |
| --- | --- | --- |
| Subodh Jena | [@subodhjena](https://github.com/subodhjena) | Owner and lead maintainer |

The owner and lead maintainer sets the direction, accepts the architecture decisions in [docs/adr/](docs/adr/README.md), reviews and merges pull requests, and tags the releases.
A release waits for the owner's approval before its tag. The tag publishes to npm with no approval after it, so only the repository's admins may create one ([who can release](docs/releasing.md#who-can-release)).
[.github/CODEOWNERS](.github/CODEOWNERS) makes them the owner of every path, so GitHub asks for their review on every pull request.

## How a pull request is reviewed

1. **Labels come first.** A pull request gets a `type:` label from its branch prefix and `area:` labels from the paths it changes ([labels.yml](.github/labels.yml), [labeler.yml](.github/labeler.yml)).
2. **A maintainer runs the checks.** No test runs on GitHub for a pull request ([what runs where](docs/releasing.md#what-runs-where)). A maintainer runs `pnpm check` on Linux on its last commit, and `pnpm release:pack` and `pnpm release:smoke` when the package changes.
3. **A first look.** A maintainer's coding agent reads the pull request and may ask questions. A docs-only pull request that is only cosmetic is closed with the `not planned` label, as [CONTRIBUTING.md](CONTRIBUTING.md#documentation-changes) says.
4. **A maintainer reviews it** against [AGENTS.md](AGENTS.md): a test first, the checks passing, the docs moving with the code and the change tried the way a user would. A change that waits on a decision gets `needs: maintainer`.
5. **A maintainer squash-merges it** once those checks pass and the review is done, with a [Conventional Commits](https://www.conventionalcommits.org/) title. Every commit is signed off ([sign-off](CONTRIBUTING.md#commits-and-sign-off)).

Nobody pushes to `main` directly: every change, a maintainer's included, goes through a pull request.

## Reach the maintainers

- **Questions and ideas:** [Discussions](https://github.com/oneneural/shipfr/discussions).
- **Bugs and feature requests:** [an issue](https://github.com/oneneural/shipfr/issues/new/choose).
- **A vulnerability:** privately, as [SECURITY.md](SECURITY.md) says. Never in a public issue.
