# Releasing

How a `shipfr` release goes from a pull request to npm, and what each step runs.
A release is a GitHub Release with one tarball, `shipfr-<version>.tgz`, and its SHA-256, and the same bytes on npm as `@oneneural/shipfr` under `latest`.

## The release flow

| Step | Who | What happens |
| --- | --- | --- |
| 1. [Version](#1-prepare-the-pull-request) | A maintainer | A pull request sets the version, moves the changelog's entries under it and updates the docs. `pnpm check`, `pnpm release:pack` and `pnpm release:smoke` pass locally, CI passes, and it merges |
| 2. [Cut](#2-tag-the-merge-commit) | A maintainer | Tags the merge commit on `main` as `v<version>` and pushes the tag |
| 3. [CI](#3-the-release-workflow-runs) | The Release workflow | Checks the tag, runs every check and test, packs the tarball once, smoke-tests it on Ubuntu, Windows and macOS, then makes the GitHub Release |
| 4. [npm](#how-the-publish-job-works) | The Release workflow | Publishes the Release's own tarball under `latest` and checks npm serves its bytes. Nobody approves it |
| 5. [Checks after](#5-check-the-release) | A maintainer | The Release's checksum and a smoke test, npm's bytes against the Release's, an install from npm, and the site |

- **When:** each week that has something to ship, and when a feature is done end to end. Every check below must pass first.
- **Who can start one:** pushing the tag is the release, with no approval after it, so only the repository's admins may create a `v*` tag ([the rules](#who-can-release)). The maintainers are in [MAINTAINERS.md](../MAINTAINERS.md).
- **The owner** is the maintainer who owns `@oneneural/shipfr` on npm.
- **A bad release** reaches people at once: [stop it](#stop-a-bad-release).
- **If a step fails,** nothing after it runs: [when it fails](#when-it-fails) says what to do.
- **Why it works this way** is in [ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#2026-12-25-a-release-publishes-to-npm-directly-ship-409).

## Versions

- **Pre-releases,** `0.<minor>.0-pre.<n>`: the first pre-release of 0.1 is `0.1.0-pre.1`, its next `0.1.0-pre.2`, and 0.2 starts again at `0.2.0-pre.1`. Their GitHub Release is marked pre-release.
- **The beta,** `0.<next minor>.0-beta.<n>`, the first `0.13.0-beta.1` ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#the-version-form-and-the-release-ship-198-call-6)). It sorts after every `0.12.0-pre.<n>` and pins exactly. Its GitHub Release is marked latest, not pre-release, so `/releases/latest` finds it.
- `release-tag.ts` decides the mark: `-pre.<n>` or any other pre-release form is a pre-release; `-beta.<n>` and a version without a pre-release part are latest.

The version lives only in `apps/shipfr/package.json`.
A version without a pre-release part (`1.0.0`) needs the maintainers' agreement before it is tagged.

## Cut a release

### 1. Prepare the pull request

- **The version.** Set `version` in `apps/shipfr/package.json` (for example `0.13.0-beta.10`, [versions](#versions)) and run `pnpm install` so the lockfile agrees.
  Update the release's own case in `apps/shipfr/test/release-tag.test.ts` (it accepts this tag and refuses the previous one).
  `git grep -nF '<previous version>'` lists the other places that name it, such as the README's install steps, the issue templates and the site's install page: update those that mean the current release.
- **The changelog.** In [CHANGELOG.md](../CHANGELOG.md), move the entries this version ships from Unreleased under its new heading, `## <version> (<date>)`. The site publishes only the release sections.
- **Thanks.** Thank the people who reported what this version fixes: add a `### Thanks` section under the version heading.
  The maintainers' community loop prints it from the issues it filed (`shipped.py credits`), with GitHub handles and issue links only, never an issue's title.
- **The API reference.** If the HTTP API's version (`API_VERSION`) has no released reference yet, copy `packages/service/docs/openapi.json` to `packages/service/test/fixtures/api/v<major>.<minor>.json` and run `pnpm api:reference`, which pins the copy's SHA-256 in `versions.json`.
  The compatibility test then holds every later build to it, and the fixture to its bytes ([the reference](../packages/service/docs/http-api.md#how-the-reference-is-checked)).
- **The screenshots.** Run `pnpm docs:images` after the version change and commit the new `docs/assets/*.webp`, so they show the release's web app and version ([docs/assets](assets/README.md)).
  Run it in any pull request that changes how a captured screen looks, too. It is never part of `pnpm check` or the smoke test.
- **The site's docs.** Update the pages for what this release ships, so the site shows it as released ([apps/site](../apps/site/README.md#write-the-docs)). `git grep -nE "<ComingSoon|next release" apps/site/src/content` lists each place.
  Remove `<ComingSoon />` from its section, delete the words "from the next release" (with the comma or brackets around them) from a sentence, and delete each aside that starts "until the next release" whole: it describes the release before this one.
- **The upgrade.** Run the last release and this one against each other, once this one is packed: `pnpm release:upgrade <the last release's .tgz>`.
  It takes a real agent session of each across the other's service, in throwaway homes, and says what it saw. `pnpm check` can't run it, since it needs the released tarball.
  Then try it as a person would, in a throwaway `HOME`, `SHIPFR_HOME` and npm prefix: install the last release's tarball, make a project with a claim and a backup, leave its service running, install the packed version over it and run `shipfr service start`.
  With the claim live it says the service is older and leaves it. After `shipfr issue release` it replaces it (one from 0.13.0-beta.4 or earlier it always leaves: `shipfr service stop` first).
  The project's files keep their bytes, and the backup restores in a second home (`shipfr backup restore <file> --into <folder>`).
- **The recorded session.** Record the last release's agent session if `apps/shipfr/test/fixtures/sessions/` has none for it: `pnpm release:upgrade <the last release's .tgz> --record`. Every later build must answer it.
- **The checks.** Merge it once CI passes and `pnpm check`, `pnpm release:pack` and `pnpm release:smoke` pass locally on its last commit, one at a time, and record the commands and their results with the release.
  The Release workflow runs them again on the tag, the smoke test on Ubuntu, Windows and macOS; running them first spares a failed tag.
  On a machine others share, run them as [below](#run-the-release-checks-on-a-busy-machine).

### 2. Tag the merge commit

From a clone of the repository, on any branch and with nothing uncommitted. `<number>` is the release's pull request:

```bash
git fetch origin main &&
commit="$(gh pr view <number> --repo oneneural/shipfr --json mergeCommit --jq .mergeCommit.oid)" &&
git switch --detach "$commit" &&
node apps/shipfr/scripts/release-tag.ts v<version> &&
git tag v<version> "$commit" &&
git push origin v<version>
```

Each command runs only if the one before it worked, so a failure pushes no tag.
`release-tag.ts` checks that the tag matches the version and that the commit is on `origin/main`.
It tags the commit the pull request merged as, by its ID, so it needs no local `main`: that one may be checked out in another worktree or hold a commit that was never pushed.
A pull request that isn't merged has no such commit, and `git switch` stops with `invalid reference`.

Then watch the run:

```bash
gh run list --repo oneneural/shipfr --workflow release.yml --limit 1
gh run watch <run-id> --repo oneneural/shipfr --exit-status
```

### 3. The Release workflow runs

`.github/workflows/release.yml` runs on the tag:

1. **The tag.** It checks the tag is exactly `v` plus the version, and that its commit is on `main` (`release-tag.ts`, as before the tag). `main` may have moved on since. Nothing is installed before this passes.
2. **The checks.** It runs CI's `check.yml` on the toolchain Node: it builds (the web app and the site too), packs, typechecks, lints, runs every test in 10 shards, checks the Info-ZIP test passed, and smoke-tests the tarball on Ubuntu on the toolchain Node and the [oldest supported Node](#smoke-test-on-the-oldest-supported-node).
3. **The other systems.** Then it smoke-tests that tarball on Windows on both Nodes, and on macOS on the toolchain Node.
4. **The GitHub Release.** Only once every job has passed, it creates the release `v<version>` with `shipfr-<version>.tgz` and `shipfr-<version>.tgz.sha256`, with notes from the merged pull requests: a pre-release for `-pre.<n>`, marked latest for `-beta.<n>`.
5. **npm.** Its `publish` job publishes that tarball to npm and checks npm serves it ([how](#how-the-publish-job-works)).

### 4. Finish the notes

Add the changelog's Thanks section at the end of the GitHub Release's notes (Edit release on GitHub, or `gh release edit v<version> --notes-file <file>` with the notes and the section).
Once the release is out, the community loop tells each reporter on their GitHub issue, closes it as completed, and checks that both the changelog and the notes credit them.

### 5. Check the release

1. The Release's tarball, by its checksum and the smoke test:

   ```bash
   cd "$(mktemp -d)"
   gh release download v<version> --repo oneneural/shipfr --pattern 'shipfr-*'
   shasum -a 256 -c shipfr-<version>.tgz.sha256
   node <checkout>/apps/shipfr/scripts/smoke.ts shipfr-<version>.tgz
   ```

2. npm, in the same folder. The `publish` job compared the bytes already; this installs them as a person does:

   ```bash
   npm view @oneneural/shipfr dist-tags          # latest: <version>
   npm view @oneneural/shipfr@<version> dist.shasum dist.integrity
   npm pack @oneneural/shipfr@<version> && cmp oneneural-shipfr-<version>.tgz shipfr-<version>.tgz   # npm's bytes are the Release's
   npm install -g @oneneural/shipfr@<version> --prefix "$PWD/p" && p/bin/shipfr --version            # as a person installs it, in a throwaway prefix
   ```

3. The site, which the version change rebuilt from `main` ([apps/site](../apps/site/README.md#deploy-cloudflare-workers-builds)):

   ```bash
   curl -fsS https://shipfr.dev/changelog/ | grep -c '<version>'
   ```

## Publish to npm

The package is `@oneneural/shipfr`, published under `latest` through npm's trusted publishing ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#2026-12-25-a-release-publishes-to-npm-directly-ship-409)).
No npm token is stored anywhere: GitHub Actions proves the workflow to npm (OIDC). Nobody signs in to npm or approves a version.

### How the publish job works

The Release workflow's `publish` job runs after the `release` job, on `ubuntu-latest`, with `id-token: write`:

1. It downloads `shipfr-<version>.tgz` and its `.sha256` from the GitHub Release the `release` job made. So npm gets the very bytes the Release holds, not a fresh pack.
2. It runs `apps/shipfr/scripts/npm-publish.ts` on them, which checks the SHA-256 and reads the version on npm:
   - **not there:** it runs `npm publish ./shipfr-<version>.tgz --tag latest --access public`. Every publish names `latest`, whatever the version's form;
   - **there with the same bytes:** it publishes nothing and succeeds, so the job can be run again. It leaves `latest` where it is;
   - **there with other bytes:** it fails, saying so. npm never takes a version twice, so the fix is the next version;
   - **older than npm's `latest`:** it fails, since publishing it would move `latest` back.
3. It waits up to 10 minutes for npm to serve the version under `latest`, since npm's CDN keeps a package's metadata for 5. It downloads npm's tarball and compares it with the Release's.

- **What it needs:** npm 11.5.1 and Node 22.14.0 or later, which the toolchain's Node (`.node-version`) and its own npm are.
- **Provenance** comes by itself, with no flag, because the repository and the package are public. npm signs a statement that names the tarball's SHA-512, this workflow and the tag.
  It says which workflow run published those bytes, not that the run built them. `npm audit signatures` checks it, and npmjs.com shows it on the version's page.

### What publishing depends on

- **The switch.** The job runs only while the repository variable `NPM_PUBLISH` is `true`, and is skipped otherwise, so a tag then makes its GitHub Release and nothing else.

  ```bash
  gh variable list --repo oneneural/shipfr                            # NPM_PUBLISH  true
  gh variable delete NPM_PUBLISH --repo oneneural/shipfr              # turns publishing off
  gh variable set NPM_PUBLISH --repo oneneural/shipfr --body true     # and on again
  ```

- **The trusted publisher.** npm takes a publish only from the workflow the package trusts: GitHub Actions, organization `oneneural`, repository `shipfr`, workflow `release.yml`, environment `npm`, allowed to publish. It needs the repository to be public.
- **Who can release:** two tag rules and the `npm` environment ([below](#who-can-release)).
- **No tokens.** The package's publishing access on npmjs.com is "Require two-factor authentication and disallow tokens". Trusted publishing works with it.

### Allow direct publishing, once

The trusted publisher made for the beta may only stage a version, which then waits for an approval. npm can't change one, so the owner replaces it, signed in to npm with 2FA and npm 11.15.0 or later.
Set up [who can release](#who-can-release) first, since this removes the last stop.
Then do it right before a release: a new trusted publisher that hasn't published within 2 days expires, and must be deleted and added again.

```bash
npm trust list @oneneural/shipfr                  # the current one's id
npm trust revoke @oneneural/shipfr --id <id>
npm trust github @oneneural/shipfr --repo oneneural/shipfr --file release.yml --env npm --allow-publish
```

The package's settings page on npmjs.com (Trusted publishing) does the same. npm doesn't check the names when it saves them: a wrong one shows as a failed `publish` job.
The same steps replace it later, when the workflow file is renamed, say.

**A tag pushed before this change** makes its GitHub Release, then the `publish` job fails because npm refuses the publish. Nothing reaches npm and `latest` stays.
Make the change, then run the job again: `gh run rerun <run-id> --failed`.

### Who can release

Pushing a `v*` tag publishes to npm, so three settings decide who can. An admin of the repository applies each once.

**Only admins create a `v*` tag, and nobody moves or deletes one.** These are two rulesets, because a bypass covers every rule of its ruleset. `5` is GitHub's ID for the repository admin role.

```bash
gh api --method POST repos/oneneural/shipfr/rulesets --input - <<'JSON'
{
  "name": "Release tags: only admins create",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }],
  "rules": [{ "type": "creation" }]
}
JSON
gh api --method POST repos/oneneural/shipfr/rulesets --input - <<'JSON'
{
  "name": "Release tags: nobody moves or deletes",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "bypass_actors": [],
  "rules": [
    { "type": "update", "parameters": { "update_allows_fetch_and_merge": false } },
    { "type": "deletion" }
  ]
}
JSON
```

**Only a `v*` tag publishes.** npm trusts the workflow by its file name, and anyone who can push a branch can change that file there.
So the `publish` job runs in the environment `npm`, which only `v*` tags may use, and the trusted publisher names it: npm refuses a run without it.

```bash
gh api --method PUT repos/oneneural/shipfr/environments/npm --input - <<'JSON'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
gh api --method POST repos/oneneural/shipfr/environments/npm/deployment-branch-policies -f name='v*' -f type=tag
```

Read them back:

```bash
gh api repos/oneneural/shipfr/rulesets --jq '.[] | [.id, .name, .enforcement] | @tsv'
gh api repos/oneneural/shipfr/rulesets/<id>       # one rule's settings, with its bypass
gh api repos/oneneural/shipfr/environments/npm/deployment-branch-policies --jq '.branch_policies[] | [.type, .name] | @tsv'
```

### Stop a bad release

**Before npm has it,** while the Release workflow runs (about 20 minutes): `gh run cancel <run-id> --repo oneneural/shipfr`. If the GitHub Release is already there, also turn [the switch](#what-publishing-depends-on) off, so a rerun can't publish it.

**Once npm has it,** the owner, signed in to npm with 2FA, does the first two; a maintainer does the rest:

1. Move `latest` back, so new installs get the version before:

   ```bash
   npm dist-tag add @oneneural/shipfr@<previous version> latest
   ```

2. Deprecate it, so whoever installs that version by name is told:

   ```bash
   npm deprecate @oneneural/shipfr@<version> "<what is wrong>. Use <previous version>, or the next version"
   ```

3. Do the same on GitHub: `gh release edit v<version> --repo oneneural/shipfr --prerelease`, then `gh release edit v<previous version> --repo oneneural/shipfr --latest`, and say why at the top of the bad one's notes.
4. Fix it and release the next `-beta.<n>`, which takes `latest` again.

**`npm unpublish` is not the way back.** npm allows it only within 72 hours of the publish and while no package depends on it (later only for a package with one owner and under 300 downloads a week).
It can't be undone, it frees no version number, and it doesn't reach a machine that already has the version. Keep it for something that must not stay public, such as a leaked secret, and change that secret first.

### Moving from a tarball install

Pre-releases installed from their tarball as the package `shipfr`; from the beta the package is `@oneneural/shipfr`.
Both own the `shipfr` command, so npm refuses the new one (`EEXIST`) until the old one is removed. The README and the site's install page give the steps, and the smoke test checks them ([item 22](#what-the-smoke-test-runs)):

```bash
npm uninstall -g shipfr
npm install -g @oneneural/shipfr
```

Projects and ShipFR's data folder are untouched by either. A machine that installs each release, such as a home server, needs this once.

## When it fails

A pushed `v*` tag can't be moved or deleted ([the rules](#who-can-release)), so a version whose tag can't become a release is skipped: its fix ships as the next one.

- **The tag doesn't match the version:** the first step fails and no release is made. Tag the merge commit with its own version. The number tagged by mistake is spent: when the versions reach it, skip it.
- **The tag's commit isn't on `main`:** the first step fails, naming the commit, and no release is made. The version is spent: get the change into `main` through a pull request that sets the next version, and tag that one's merge commit.
  The same line before the tag is made costs nothing: check the pull request's number, and that it merged into `main`.
- **It can't tell whether the commit is on `main`:** the history is missing. On your machine, run `git fetch origin main`, with `--unshallow` in a shallow clone, and try again.
  In the workflow, `gh run rerun <run-id> --failed` if the checkout went wrong; otherwise its checkout no longer fetches the whole history (`fetch-depth: 0`), so fix that in a pull request and release the next version.
- **A local check or the smoke test fails:** don't tag. Fix it in a pull request and run the checks again.
- **A step of the Release workflow fails:** no release is made. `gh run view <run-id> --log-failed` shows why, and the test report and smoke logs are the run's artifacts ([what runs where](#what-runs-where)).
  If nothing in the code is wrong (a runner that died, say), `gh run rerun <run-id> --failed`. Otherwise fix it in a pull request and release the next version.
- **The `publish` job fails:** the GitHub Release stands. `gh run view <run-id> --log-failed` shows why, and what to do depends on it:
  - **npm refused the publish:** check the trusted publisher's organization, repository, workflow file name and environment, that it may publish and hasn't expired ([allow direct publishing](#allow-direct-publishing-once)), and that the repository is public. Then `gh run rerun <run-id> --failed` runs the job again on the same Release.
  - **npm doesn't show the version yet:** it is published, but npm took longer than 10 minutes. Run the job again: it publishes nothing and checks it.
  - **A checksum mismatch, or other bytes on npm:** don't publish it. Pull the GitHub Release and find out who changed what.
- **A GitHub Release needs pulling:** `gh release delete <tag> --repo oneneural/shipfr` removes the release; its tag stays. If npm has the version too, [stop it there](#stop-a-bad-release) first.

## What runs where

| Where | When | What |
| --- | --- | --- |
| Your machine | Before every pull request and every tag | `pnpm check`, `pnpm release:pack` and `pnpm release:smoke`, one at a time |
| CI (`.github/workflows/ci.yml`) | On every pull request and push to `main`, and by hand | Linux: `check.yml` (`pnpm check`'s steps, the tests in 10 shards, the Info-ZIP check, the pack, and the smoke test on Ubuntu beside the tests). Windows and macOS: the platform suite (`test/platform.ts`) in 3 and 2 shards, on a push to `main`, and on a pull request only with its label ([below](#windows-and-macos-on-a-pull-request)) |
| Release (`.github/workflows/release.yml`) | On a `v*` tag | The check of the tag and its commit, then the same `check.yml` as CI, with its Ubuntu smoke test on the toolchain and the minimum Node. Windows: the smoke test of that tarball on both Nodes; macOS: on the toolchain Node. Then the GitHub Release, and the publish of that tarball to npm ([publish to npm](#publish-to-npm)) |

A public repo's standard runners cost nothing. To run CI by hand on a branch, a maintainer picks the platforms (Linux alone by default), and for Windows and macOS the suite: `platform`, `full` (every test) or test files ([run the tests on Windows](#run-the-tests-on-windows)):

```bash
gh workflow run ci.yml --ref <branch>                                     # Linux: about 5 min
gh workflow run ci.yml --ref <branch> -f linux=false -f windows=platform  # the platform suite on Windows: about 10 min
gh workflow run ci.yml --ref <branch> -f macos=platform                   # Linux and the platform suite on macOS
```

### Windows and macOS on a pull request

A pull request runs CI on Linux only.
A maintainer adds the label `ci: windows` or `ci: macos` to run that platform suite on it as well: adding the label runs that job alone, without stopping the Linux run, and each later push runs it beside Linux while the label stays.
A push to the pull request cancels its runs on older heads, label runs included (`ci.yml`'s `cancel` job, which can't on a fork, whose token is read-only), so each head has at most one Linux run and one run per platform label.
Any other label runs nothing, and nothing runs Windows or macOS by the paths a pull request changes: a platform break that slips through shows on `main` after the merge and is fixed there.
CI runs on `pull_request`, so a fork's code gets a read-only token and no secrets; adding a label needs triage access, so only a maintainer starts the platform jobs on an outside pull request.
On `main`, a push cancels the run of the push before it, so merges in a row don't queue: the newest commit's run proves the ones before it too.

### How a run stays within minutes

A pull request's run reports in about 5 minutes, a push to `main` in about 10 (15 to 18 before the shards were split by time).

- **Shards split by time.** Every test is about 90 minutes of file time on a 4-core runner, which runs 3 files at once, so `check.yml` runs them in 10 shards (`pnpm test --shard=<i>/10`) of about 4 minutes each with the install and build.
  `test/shards.ts`, Vitest's sequencer, fills the shards from `test/durations.json`, the time each file took in CI per platform, and starts the longest files first; a file the table doesn't know counts its median.
- **The pack first.** The `checks` job builds and packs in its first minute, then typechecks and lints, so the Ubuntu smoke test (`smoke.yml`, each Node in a job of its own) runs beside the test shards.
- **Windows and macOS in shards.** The platform suite runs in 3 shards on Windows and 2 on macOS. Windows sets `main`'s time: `apps/shipfr/test/mcp.test.ts` alone takes about 6 minutes there.
- **Jobs at once:** at most 12 on a pull request and 17 on `main`, under the free plan's 20.

Refresh the table when the shards drift apart (one shard's test step much longer than the rest), from a recent run of each platform:

```bash
gh run download <run-id> -p 'test-report-*' -D <folder>
pnpm test:durations <folder> [<folder> ...]
```

A stale table only unbalances the shards: every shard splits the same files the same way, so each file still runs once.
A Release run is the same `check.yml` plus the Windows and macOS smoke tests.
Because both run `check.yml`, a CI run on a branch proves what its tag's Release run will check.
Each job has a `timeout-minutes`, and the test and smoke steps a shorter one, so a run that hangs still leaves its log.
The tests run with CI set, so a browser test without Chrome and the zip reader's Info-ZIP test without `zip` fail rather than skip on Linux; each test shard installs `zip` if the runner lacks it, and `check.yml`'s `report` job reads every shard's `vitest.json` and fails unless that test passed.
`gh run download <run-id> -p 'test-report-Linux-*'` gets a CI or Release run's test reports, one folder per shard (`test-report-Windows-*` or `-macOS-*` for CI's platform suite), and `-p 'smoke-logs-*'` its smoke tests' output, one folder per system and Node (`smoke-logs-Linux-toolchain`, `smoke-logs-Windows-minimum`).

## Try the package locally

```bash
pnpm release:pack     # builds the code and the web app, bundles and packs apps/shipfr/release/shipfr-<version>.tgz (+ .sha256)
pnpm release:smoke    # installs it in a temporary prefix with outbound network denied and runs it end to end (the list is below)
```

Run both locally before every pull request; CI runs the same on the pull request, on Linux ([what runs where](#what-runs-where)).
The Release workflow runs `pnpm check`'s steps, the pack and the smoke test again on each tag, before it makes the release ([cut a release](#cut-a-release)).

### The network is denied

The whole smoke test runs with outbound network denied but loopback:

- **On macOS** it runs itself again under `sandbox-exec` with a profile that denies every outbound connection except to localhost (DNS included, since that is a socket to `mDNSResponder`).
- **On Linux** it runs in network and mount namespaces of its own (`unshare --user --map-root-user --net --mount`, with only loopback up).
  Inside, it mounts an empty tmpfs over the socket folders of local resolvers that exist (`/run/systemd/resolve` for systemd-resolved, `/run/nscd`).
  A network namespace doesn't cut Unix sockets, so without this a lookup reaches systemd-resolved in the host's namespace, which goes out for it (most systemd distributions resolve this way).
  The host needs unprivileged user namespaces, `ip` and `mount`.
- **On Windows,** run as an administrator with Windows Firewall on, it adds outbound block rules for the programs the run starts (the Node running it, Chrome, and Git's programs), runs itself again, and removes them.
  Loopback is exempt from the firewall.
  Windows resolves names in its DNS Client service, which the rules don't cover, so there the check is that Node can't send a DNS query itself, and the last line says name lookups aren't blocked ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#2026-12-11-the-smoke-test-on-windows-as-built-ship-3648)).
- **Its first checks show the denial:** a connection to 192.0.2.1 (TEST-NET-1, an address no host has) fails at once with `EPERM` or `ENETUNREACH` (`EACCES` on Windows), and a DNS lookup of `example.com` fails.
- **Where none works** (Linux without unprivileged user namespaces, Windows without an administrator or with the firewall off), it says `outbound network NOT denied` on one line and runs without. The workflows allow user namespaces first, which Ubuntu 24.04 blocks by default, and turn Windows Firewall on (`smoke.yml`).
- **Its last line** says how the network was denied.

`SHIPFR_SMOKE_PORT` moves its service off 4390, so two checkouts can run it at once.
The test that no code path even tries to reach out is `apps/shipfr/test/no-network.test.ts`.

### What `release:pack` checks

- It stages the package npm gets, `@oneneural/shipfr` (`apps/shipfr/scripts/npm-package.ts`): no `private`, `publishConfig.access` public, the one `shipfr` command, the source's `engines.node`, no dependencies, and `repository.url` exactly `git+https://github.com/oneneural/shipfr.git`, which npm's trusted publishing checks (the pack fails on any other). The workspace package stays `shipfr`.
- npm names a scoped package's tarball `oneneural-shipfr-<version>.tgz`; the pack renames it `shipfr-<version>.tgz`, so the Release's asset keeps its name, and writes its `.sha256`.
- It prints the tarball's files, sizes (the web app's JS, CSS and fonts on their own) and the bundled libraries with their licenses, the web app's and the renderer's included.
- It copies the web build (`apps/shipfr/web/`) into `web/` and the static site's renderer (`apps/shipfr/static/render.js`) into `static/`, both from `pnpm build:web`, and checks the license of every package each took in ([ADR 0007](adr/0007-the-web-app-packaging-and-sign-in.md)). OFL-1.1 passes only for a package that contributed nothing but `.woff2` font files.
- It fails if the bundle loads anything but Node's own modules or bundles a license outside the allowlist. An SPDX `OR` passes when one alternative is on the allowlist, and the notices name the one taken (dompurify: Apache-2.0); a package whose manifest has no `license` field passes only as listed, at its version, in `apps/shipfr/scripts/third-party.ts` (khroma 2.1.0: MIT, from its license file).
- It fails if a bundled package carries code inside its own files (the MCP SDK carries ajv, mermaid's parser carries langium) that `apps/shipfr/scripts/vendored.ts` doesn't list at that version with its license text in `apps/shipfr/licenses/`.
- It fails on a non-ASCII character in `dist/bin.js` or `dist/compose.js`, naming the first one and its line and column: one is enough to double the memory the bundle's source takes ([ADR 0002](adr/0002-ship-shipfr-as-one-bundled-file.md#2026-12-25-the-bundle-is-ascii-ship-1485)). rolldown escapes them, but not in a tagged template or a license comment: write a tagged template's as an escape its tag understands, or take the text out of it.
- A package's NOTICE file, if it has one, ships beside its license.

After an upgrade of the MCP SDK or mermaid, copy the new versions' license texts from their npm tarballs and update the table. The web app's lazy chunks (mermaid) go through the same checks; elkjs, whose license is outside the allowlist, is kept out of the build by a stub (`apps/web/vite.config.ts`), and `apps/shipfr/test/third-party.test.ts` checks the pack would refuse it.
The CI and Release workflows run `pnpm build:web` before the pack, and `pnpm build:web` and `pnpm build:site` before the tests (the browser tests need both).

### Check a downloaded tarball

`release:smoke` takes an optional path, so it also checks a downloaded tarball: `node apps/shipfr/scripts/smoke.ts ~/Downloads/shipfr-0.13.0-beta.10.tgz`.
It needs only Node and npm, and this checkout, for its fixtures and `playwright-core` (`pnpm install`).
It uses a temporary HOME, npm prefix, npm cache and `SHIPFR_HOME`, a dead registry address and npm's offline mode, and removes them when it passes.

### Smoke test on the oldest supported Node

The installed package runs on Node 24 (24.16.0 or later) or Node 26.1.0 or later (`engines.node`, `^24.16.0 || >=26.1.0`, in `apps/shipfr/package.json`, [ADR 0002](adr/0002-ship-shipfr-as-one-bundled-file.md)); contributors build on 26.13.1 (`.node-version`).
The smoke test installs and runs the tarball with the Node that runs it (it puts that Node first on PATH, so npm comes from it too), so run it with an official build of the minimum.
Pack on the toolchain Node first, then, on macOS on Apple silicon (pick another file from the same folder elsewhere):

```bash
NODE=v24.16.0 FILE=node-v24.16.0-darwin-arm64
DIR="$(mktemp -d)" && cd "$DIR"
curl -fsSLO "https://nodejs.org/dist/$NODE/SHASUMS256.txt" -O "https://nodejs.org/dist/$NODE/$FILE.tar.xz"
grep " $FILE.tar.xz\$" SHASUMS256.txt | shasum -a 256 -c -   # must say OK
tar -xJf "$FILE.tar.xz"
cd - && "$DIR/$FILE/bin/node" apps/shipfr/scripts/smoke.ts   # or pass a tarball's path
```

Its first line names the tarball; it must end with `Smoke test passed`. The machine's own Node and global npm are untouched.
The Release workflow does the same: it packs once on the toolchain Node, then smoke-tests that tarball on Ubuntu and on Windows, on the toolchain Node and on the minimum, each in a job of its own, and on macOS on the toolchain Node, both read from those files (`.github/workflows/smoke.yml`).
When the range changes, change `engines.node` (the bundle's build target, `apps/shipfr/scripts/node-target.ts`, and the line any other Node gets follow it), core's `NODE_RANGE` (`shipfr doctor`'s) and this section's example. `node-target.test.ts` then fails on every page that still says the old one. Smoke on the oldest Node of each part of the range, and run `shipfr --version` on a real one from each gap.

### What the smoke test runs

First it installs the tarball, offline: the prefix holds only `@oneneural/shipfr`, with no dependencies, its manifest is public with the `shipfr` command, and `npm publish --dry-run --tag latest --access public` passes on it (to the dead registry, so nothing leaves the machine).
On a Node it doesn't run on, `--version`, `project list --json` and `mcp start` each print the one line that names the ones it runs on, on stderr, nothing on stdout, exit 1 and write nothing. The Node running the smoke test reports itself as 22.0.0, 25.9.0 and 26.0.0 for this, so nothing is downloaded; each real one in a GitHub runner's tool cache (`RUNNER_TOOL_CACHE`) runs it too, and without one the test says so.
Then, in this order, against the installed package:

1. **Reads and ready work.** The read commands and `export site`, then Atlas's ready work (`issue ready`: `ATL-43` alone, with 3 left out by state and 1 blocked, and its `--json` row without a body).
   Then the next one: `next --json` gives `ATL-43` and claims nothing; `issue next --claim` by one actor takes it, a second actor's gets `ready.none` (exit 3), and the first releases it.
2. **Edits.** Status, several fields at once, clears, labels added and removed, an estimate, a body from standard input, and the refusals (exit 2, 4 and 5) with the file untouched.
3. **Dependencies.**
   - `issue dep add`: only a `blocked_by` line added, and the other issue's `issue show` lists it under `Blocks`.
   - A dependency that would close a cycle, refused with its path (`dependency.cycle`, exit 4, nothing written).
   - `issue dep remove`.
4. **Blocks.** `issue block` and `issue unblock` write only the blocked keys with the status kept, and `issue list --blocked`.
5. **Workflows.**
   - `workflow show` (the simple preset's five states), and `workflow use software` refused with `workflow.unmapped_status` (exit 4), the descriptor untouched.
   - A new `MOV` project on the software preset: `issue move` from Triage to In Progress is `workflow.transition_refused` with both reasons (`transition`, `claim`; exit 5, the file untouched), and `--check` gives the same refusal.
   - A move to Ready writes only the status line, and a person's `--override --reason` moves it to Done with the reason in the output and not the file.
6. **Acceptance criteria.** Criteria added to `ATL-43` (only the new section appended), `AC-2` checked (one character, `1/2 checked (self-reported)`), `AC-1` removed (struck through), and checking it refused with `not_found.criterion` (exit 3).
7. **Claims.**
   - A claim by one actor, a second actor's claim (exit 4 naming the owner), the owner in `issue show`, and a release.
   - The owner in `issue list`: the row's `claimed by` marker, the `Claimed` section and `claim` on the `--json` row.
   - A status change by another actor on a claimed issue (exit 4), while its title change works.
   - `project reset-claims`, and the old holder's renewal refused (`conflict.claim_lost`, reason `reset`).
   - A person's revoke and a new owner, after which the first holder's status change is `conflict.claim_lost` (`superseded`, its values given back) with the file untouched.
   - A claim race between two processes, 10 rounds in-process, each with one owner and one `conflict.claim_held` naming it.
8. **A project folder move.** Atlas moves to another folder; commands there point at `project relocate`; it relocates the project and checks that no project file changed.
9. **Mounted docs and search.**
   - It mounts a `docs` folder with an exclusion (one item added to `documentation`, nothing else), lists its one document with its title, shows it, and refuses `../secret.md` (`not_found.document`, exit 3).
   - It links the document to `ATL-42`: `issue show` lists it with its title, `doc show` lists `ATL-42`, and linking the excluded draft is `not_found.document` (exit 3).
   - It searches while smoke-one holds a claim on `ATL-42`: the document by its words, `ATL-42` first as the exact ID, the document first by its exact path, the excluded draft never.
   - The index: `index.sqlite` made 0600, `index status --project` with FTS5 and the project fresh, the same hits with `index.sqlite` deleted, `index rebuild`, and no project byte changed.
   - `doc show` still lists `ATL-42` and the claim is the same; then `--remove-doc` unlinks it.
   - It unmounts the folder (the descriptor as it was before the mount, no file under `docs/` changed).
10. **Git worktrees.**
    - A second worktree reads and writes the registered checkout's queue, claims included, and names itself in `meta.worktree`.
    - A branch switch on the registered checkout pauses writes from both worktrees (`conflict.branch_switched`, exit 4, the file untouched), while both read the same queue with a warning. Switching back resumes them.
    - A switch in the second worktree changes nothing.
11. **A closed pipe and a quoted `no`.** `issue list` piped into a reader that closes at once (exit 0, nothing on stderr), and an assignee of `no` (written `"no"`).
12. **Issue creation.**
    - One with every field and a body from standard input, beside a malformed file (the next ID counts it), read back with `issue show`.
    - One with only a title, and one with an invalid `--due` (exit 2, nothing created).
    - A keyed create run twice (one issue).
13. **Killed writes.** Seven keyed writes, each killed with SIGKILL the moment its temporary file appears, and run again: one consistent file, no temporary file left, and a third run replays it (one receipt).
    It prints how many kills landed before the rename. The exact kill points are covered by `apps/shipfr/test/crash.test.ts`, through a test-only entry the tarball lacks.
14. **The local service.**
    - It starts the service from the installed binary on port 4390, and checks a second start, the status, and the folder and file modes.
    - It runs `issue list` and an `issue edit` through it (counted by the service) and the claim race (5 rounds).
    - It opens the event stream (403 from another site's page, 401 with a wrong token) and sees `ready`, then one `issue.edited` event for an edit (from `shipfr`) and one for a line appended to the file outside ShipFR (`external`).
    - With Node told to use the environment's proxy, three ways, `issue list` still reaches the service, and a stand-in proxy sees no connection.
    - It mounts `docs` through the service (one `project.edited`) and sees one `document.changed` for a line appended to a document outside ShipFR.
    - `diagnostics` writes one file only its owner can read (0600), never over another, and `doctor` runs beside the service and finds it.
    - It stops the service: the pid is gone when the command returns, and the stream ends with `stopped`. No record or lock is left, and commands run in-process again.
15. **MCP.** `shipfr mcp start`, driven with hand-written JSON-RPC lines:
    - `initialize` (2025-11-25), `tools/list` (78 tools), `health_check`, `issue_list` with revisions, and `issue_ready` answering the `issue.ready` envelope.
    - `issue_edit` with the revision it read (the file changes), the same edit again (`conflict.stale_revision`, nothing written), and `issue_criteria` adding an acceptance criterion.
    - `issue_ask` to a client that takes MCP elicitation shows the person the form, and records their answer as theirs.
    - Stdout held only the answers; it started the service and said so on stderr; closing its stdin exits 0 with the service still running; and `service stop` leaves no record or lock.
16. **The web app.** `shipfr open --no-browser --json` starts the service.
    - It answers the project's page (`/projects/ATL`) with no code. An old sign-in link answers `303` to its page and sets no cookie.
    - The app's page (with its CSP) and its script load from the installed `web/`.
    - With no token or cookie, the page's API call lists the project, and `listIssues` and `showIssue` give its issues (each with `updated_at`) and one with its body. A link to that issue's page loads the app.
    - With the docs mounted and linked to `ATL-42`, a document page (`/projects/ATL/docs/docs/guide.md`) loads under the same CSP, which allows nothing from elsewhere, and the installed app has the docs view, in the chunk its script names.
    - `showDoc` answers the document with `ATL-42` linked, and a path outside the mount with `not_found.document`. Another site's page is refused (403), and the page can't stop the service without the token (401). Then the service stops.
17. **The journey helper** (`apps/shipfr/scripts/journey.ts`) against the installed binary, with scripted agents and no model:
    - Two MCP agents racing for a claim, a stale edit, the service killed mid-write and recovered, and the search index deleted and rebuilt.
    - With the project on the software preset, an agent refused moving its issue to Review with each unchecked acceptance criterion as a reason until it checks them. A check-only move gives the same, and another agent's tick under its claim is refused.
    - In a second project, in a Git repository: a third agent's move to In Progress without a claim refused for the claim, and two launchers running the [launch recipe](../packages/mcp/docs/launch-recipe.md) at once, the loser making no worktree.
    - In a third project, whose workflow file has a Definition of Done, the agent loop: `mcp doctor` (the project, MCP 2025-11-25, and a tool count and names that match what the server lists over `tools/list`), then two agents under profiles calling `issue_next` with claim and start at once.
      The loser is refused before any work: no issue, no execution, its move to In Progress refused and unwritten.
    - The winner's context pack (`issue_context`), progress, a handoff, a clean close that keeps the claim, and a resume by the handle in a new session after the other profile's is refused.
    - A submit refused with each unchecked criterion and Definition of Done item as a reason until it checks them, then the submit for review. Every write is attributed to the profile and session.
18. **The journey helper again** with `--without-git` and a PATH of only the installed `shipfr` and `node`, so the agent loop runs in a project outside any Git repository with no `git` to run. It prints both results.
19. **The ShipFR home and a repository binding.**
    - `project create HOM` makes a project in the temporary HOME's `~/ShipFR` with its `docs` and `decisions` mounts; `home` lists it and `project list` places it in the home.
    - A new Git repository with an `origin` is bound to it (`project bind --project HOM`, the remote normalized in the descriptor).
    - `issue list` in a second worktree of that repository reaches HOM with `meta.binding` naming the repository and the worktree, and `project show` there lists it bound here.
    - `issue create --parent HOM-1` makes `HOM-1.1`, and `issue list --parent` keeps it alone. A milestone `m-1` takes both issues and shows `1/2 done`. `issue note` appends a dated entry under a new `## Notes`.
20. **A Backlog.md import.** A second home project, IMP, imports the synthetic Backlog.md fixture (`apps/shipfr/test/fixtures/backlog-project`):
    - The dry run plans every file, with every record valid; `--apply` with its source revision writes exactly those files.
    - The project lists its 8 issues (`IMP-1.1` among them), `--verify` compares 16 records with zero differences, and the source is byte for byte as it was.
21. **A backup restored on a second machine.** IMP, with a live claim, is backed up and restored into a second HOME and SHIPFR_HOME in the same sandbox:
    - `backup create --project IMP` writes the backup into `backups/` (0600), and `backup list` lists it.
    - On the second machine, `backup restore --dry-run` would register IMP, loses no link and writes nothing; the restore gives IMP's files byte for byte, the claim carried and none live, and the index built.
    - The restored IMP has the same issue IDs and UIDs with IMP-1 unclaimed, `--verify` finds nothing lost, and `project upgrade --dry-run` finds it at the newest format.
22. **The move from a tarball install** ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#the-npm-package-ship-198-decision-71)), on a prefix, HOME and SHIPFR_HOME of its own:
    - It makes the old package from the installed one, with the name every pre-release tarball had (`shipfr`, private), and packs it with npm, offline: no registry, and no old tarball kept in Git.
    - The old package installs, its `shipfr` command runs from it, and it registers a project.
    - Installing `@oneneural/shipfr` beside it is refused (`EEXIST` on the `shipfr` command, its `.cmd` and `.ps1` shims on Windows), and the old one still runs.
    - After `npm uninstall -g shipfr`, `@oneneural/shipfr` installs, the prefix holds only it, its `shipfr` prints the version and lists the project the old one registered.
23. **A stranger's first run** (`apps/shipfr/scripts/first-run.ts`), on a machine of its own: the tarball installed again into a new prefix, HOME and SHIPFR_HOME, on the smoke test's port.
    - Bare `shipfr` gives the happy path and "No projects yet"; `completion bash|zsh|fish` each parse in their shell, where installed, `completion powershell` prints its script, and bash completes a command, a verb and the shells.
    - `shipfr doctor` with the prefix not on PATH fails with `mcp.not_on_path` and its fix, makes no data folder, and passes once the prefix is on PATH.
    - In Chrome: the board says "No projects yet" with its three ways in and the import command for a `TODO.md`; **Add a folder you have** registers a repository that already holds a project, and **Mount a folder** mounts its `docs/`.
    - The `TODO.md` imports (`--init`, dry run, apply, verify, the file unchanged) and the board shows its issues. A copy of the folder asks attach or fork (`project.copy_found`), and `--fork` makes a new project, the original byte for byte as it was.
    - `export site` writes every issue and document, and the site opens from `file://`: search finds an imported issue, its page opens, a link between documents works, and no page asks for anything outside its folder or the service.
    - Without Chrome the browser parts go through the CLI and are named as skipped; in CI they fail. It also runs alone: `node apps/shipfr/scripts/first-run.ts [tarball] [--port <n>]`.

## Run the release checks on a busy machine

`pnpm check` passes while another checkout on the machine runs its own tests.
To keep it that way:

- **Give each checkout its own ports.** `SHIPFR_TEST_PORTS` moves the test listeners' shared block off 4300 to 4389, and `SHIPFR_SMOKE_PORT` moves the smoke test's service off 4390:

  ```bash
  SHIPFR_TEST_PORTS=4520-4539 pnpm check
  SHIPFR_SMOKE_PORT=4595 pnpm release:smoke
  ```

  Two runs on the same ports still pass: every listener binds its port itself and moves to the next one it finds taken. Their own blocks only spare them the retries.
- **Cap the workers when memory is short.** By default the run takes a worker per core, many of them with a Chrome; `SHIPFR_TEST_WORKERS` caps them, as a number or a share of the cores (`SHIPFR_TEST_WORKERS=8 pnpm check`), so two runs fit in the machine's memory side by side. Check `free -m` first, and wait while the available memory is low.
- **One heavy run per checkout:** `pnpm check`, the full test run and `release:smoke` one after another, never two at once in one checkout.
- **Look at the load first.** Run `uptime` and wait while the 1-minute load is above about 1.5 per core. A run started in that state is slower but still passes: the wall-clock speed budgets of the end-to-end tests stretch with the load per core, up to three times, and every other wait is an arrival check with time to spare ([how the app is tested](../apps/shipfr/docs/testing.md#speed-budgets-and-waits)).
- **Record the load** (`uptime`) at the start and end of each run with its results.

A failure is still a failure: a test that fails on a busy machine and passes alone is a bug in the test to fix, not a reason to tag anyway.

## Run the tests on Windows

Windows runs on GitHub's `windows-latest` only. CI runs the platform suite there on every push to `main` and on a pull request with the `ci: windows` label; anything else is a dispatch of `.github/workflows/ci.yml` ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md)). The `macos` input takes the same values on `macos-latest`.

```bash
gh workflow run ci.yml --ref <branch> -f linux=false -f windows=platform   # the platform suite (test/platform.ts), on .node-version's Node
gh workflow run ci.yml --ref <branch> -f linux=false -f windows=full       # every test
gh workflow run ci.yml --ref <branch> -f linux=false -f windows="packages/store/test/watch.test.ts apps/shipfr/test/crash.test.ts"
gh workflow run ci.yml --ref <branch> -f linux=false -f windows=platform -f node=24.16.0
```

- **Shards per system.** `platform` and `full` run in 3 shards on Windows and 2 on macOS, a list of files in one job. Each installs, builds (the site too, unless the suite is `platform`), and runs its tests in PowerShell, so on Windows they meet a Windows PATH: no `sh`, no `zip`. It stops after its `timeout-minutes`; a second dispatch on the same branch waits for the first.
- **The smoke test on Windows** runs on every tag, on the minimum and the toolchain Node (the Release workflow's `smoke.yml`); there is no separate run of it by hand.
- **Read a run without running it again.** `gh run view <run-id> --log-failed` shows the failures, and `gh run download <run-id> -p 'test-report-Windows-*'` (or `-macOS-*`) gets each shard's `vitest.json` (Vitest's JSON report) and `skips.json` (every skipped test with its reason).
- **The same report locally:** `SHIPFR_TEST_REPORT=reports SHIPFR_TEST_SUITE=platform pnpm test`.
