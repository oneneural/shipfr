# Releasing a pre-release

How to cut a `shipfr` pre-release. While the repo is private, a release is a GitHub pre-release with one tarball and its SHA-256; nothing goes to npm ([ADR 0002](adr/0002-ship-shipfr-as-one-bundled-file.md)). The coordinator tags releases; executors never do.

## Versions

`0.<slice>.0-pre.<n>`: the Read slice's first pre-release is `0.1.0-pre.1`, its next `0.1.0-pre.2`, and the Agents slice starts at `0.2.0-pre.1`. The version lives only in `apps/shipfr/package.json`. A version without a pre-release part (`1.0.0`) needs the founder before it is tagged.

## Try the package locally

```bash
pnpm release:pack     # builds the code and the web app, bundles and packs apps/shipfr/release/shipfr-<version>.tgz (+ .sha256)
pnpm release:smoke    # installs it offline in a temporary prefix and runs the Read journey, every kind of edit, claims, a move, Git worktrees, killed writes, the service, MCP and the web app's sign-in
```

`release:pack` prints the tarball's files, sizes (the web app's JS, CSS and fonts on their own) and the bundled libraries with their licenses, the web app's included. It copies the web build (`apps/shipfr/web/`, from `pnpm build:web`) into `web/`, and checks the license of every package the build took in ([ADR 0007](adr/0007-the-web-app-packaging-and-sign-in.md)); OFL-1.1 passes only for a package that contributed nothing but `.woff2` font files. The CI and Release workflows run `pnpm build:web` before the tests (the browser tests need it) and the pack. It fails if the bundle loads anything but Node's own modules or bundles a license outside the allowlist, or if a bundled package carries code inside its own files (the MCP SDK carries ajv, for one) that `apps/shipfr/scripts/vendored.ts` doesn't list at that version with its license text in `apps/shipfr/licenses/`. A package's NOTICE file, if it has one, ships beside its license. After an SDK upgrade, copy the new versions' license texts from their npm tarballs and update the table. `release:smoke` takes an optional path, so it also checks a downloaded tarball: `node apps/shipfr/scripts/smoke.ts ~/Downloads/shipfr-0.2.0-pre.1.tgz` (it needs only Node and npm, and the `atlas` fixture from this repo). It uses a temporary HOME, npm prefix, npm cache and `SHIPFR_HOME`, a dead registry address and npm's offline mode, and removes them when it passes. The edits it runs: status, several fields at once, clears, labels added and removed, an estimate, a body from standard input, and the refusals (exit 2, 4 and 5) with the file untouched; a claim by one actor, a second actor's claim (exit 4 naming the owner), the owner in `issue show`, and a release; a status change by another actor on a claimed issue (exit 4) while its title change works, `project reset-claims` and the old holder's renewal refused (`conflict.claim_lost`, reason `reset`); a person's revoke and a new owner, after which the first holder's status change is `conflict.claim_lost` (`superseded`, its values given back) with the file untouched; a claim race between two processes, 10 rounds in-process, each with one owner and one `conflict.claim_held` naming it; then it moves Atlas to another folder, checks that commands there point at `project relocate`, relocates it and checks that no project file changed; then it mounts a `docs` folder with an exclusion (one item added to `documentation`, nothing else), lists its one document with its title, shows it, refuses `../secret.md` (`not_found.document`, exit 3), searches it (the document by its words, `ATL-42` first as the exact ID, the excluded draft never; `index.sqlite` made 0600, `index status --project` with FTS5 and the project fresh, the same hits with `index.sqlite` deleted, `index rebuild`, and no project byte changed), and unmounts it (`documentation: null`, no file under `docs/` changed); then the Git worktree journey: a second worktree reads and writes the registered checkout's queue, claims included, and names itself in `meta.worktree`, a branch switch on the registered checkout pauses writes from both worktrees (`conflict.branch_switched`, exit 4, the file untouched) while both read the same queue with a warning, switching back resumes them, and a switch in the second worktree changes nothing; then it pipes `issue list` into a reader that closes at once (exit 0, nothing on stderr) and sets an assignee of `no` (written `"no"`); last, it creates issues: one with every field and a body from standard input beside a malformed file (the next ID counts it), read back with `issue show`, one with only a title, and one with an invalid `--due` (exit 2, nothing created); a keyed create run twice (one issue); seven keyed writes, each killed with SIGKILL the moment its temporary file appears and run again: one consistent file, no temporary file left, and a third run replays it (one receipt; it prints how many kills landed before the rename, and the exact kill points are covered by `apps/shipfr/test/crash.test.ts` through a test-only entry the tarball lacks); then it starts the local service from the installed binary on port 4390, checks a second start, the status, the folder and file modes, runs `issue list` and an `issue edit` through it (counted by the service) and the claim race (5 rounds), opens its event stream (401 without the token), sees `ready` and then one `issue.edited` event for an edit (from `shipfr`) and one for a line appended to the file outside ShipFR (`external`), stops it (the pid is gone when the command returns, and the stream ends with `stopped`), and checks that no record or lock is left and commands run in-process again; last, it runs `shipfr mcp start` and drives it with hand-written JSON-RPC lines: `initialize` (2025-11-25), `tools/list` (twelve tools), `issue_list` with revisions, `issue_edit` with the revision it read (the file changes), the same edit again (`conflict.stale_revision`, nothing written), that stdout held only the answers, that it started the service and said so on stderr, that closing its stdin exits 0 with the service still running, and that `service stop` leaves no record or lock; last, `shipfr open --no-browser --json` starts the service, the sign-in link answers `303` with an HttpOnly, SameSite=Strict cookie and no code in the redirect, the app's page (with its CSP) and its script load from the installed `web/`, an API call with the cookie lists the project, `listIssues` and `showIssue` with the cookie give its issues (each with `updated_at`) and one with its body, a link to that issue's page loads the app, the same link again gives no cookie (401 without one), and the service stops. Run both locally before every pull request (the CI workflow that would run them is disabled while the repo is private); the Release workflow runs both on every tag.

## Cut a pre-release

1. In a pull request, set `version` in `apps/shipfr/package.json` (for example `0.2.0-pre.1`) and run `pnpm install` so the lockfile agrees. Update the release's own case in `apps/shipfr/test/release-tag.test.ts` (it accepts this tag and refuses the previous one) and the version in the README's install steps. Merge it once `pnpm check`, `pnpm release:pack` and `pnpm release:smoke` pass locally (the CI workflow is disabled while the repo is private).
2. Tag the merge commit on `main` and push the tag:

   ```bash
   git switch main && git pull --ff-only
   node apps/shipfr/scripts/release-tag.ts v0.2.0-pre.1   # checks the tag against the version
   git tag v0.2.0-pre.1
   git push origin v0.2.0-pre.1
   ```

3. The Release workflow (`.github/workflows/release.yml`) runs on the tag: it checks the tag is exactly `v` plus the version, then installs, builds (the web app too), typechecks, lints, tests, packs, smoke-tests the installed tarball, and creates the pre-release `v0.2.0-pre.1` with `shipfr-0.2.0-pre.1.tgz` and `shipfr-0.2.0-pre.1.tgz.sha256`, with notes from the merged pull requests.
4. Check it from the release, on macOS:

   ```bash
   cd "$(mktemp -d)"
   gh release download v0.2.0-pre.1 --repo oneneural/shipfr --pattern 'shipfr-*'
   shasum -a 256 -c shipfr-0.2.0-pre.1.tgz.sha256
   node <checkout>/apps/shipfr/scripts/smoke.ts shipfr-0.2.0-pre.1.tgz
   ```

## When it fails

- **The tag doesn't match the version:** the first step fails and no release is made. Delete the tag (`git push origin :refs/tags/<tag>` and `git tag -d <tag>`), fix the version or the tag, and push again.
- **A check or the smoke test fails:** no release is made. Fix it in a pull request, then move the tag to the new commit (delete and push it again), or tag the next `-pre.<n>`.
- **A release needs pulling:** `gh release delete <tag> --repo oneneural/shipfr` removes the release; the tag stays until you delete it.
