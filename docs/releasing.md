# Releasing

How to cut a `shipfr` release.
A release is a GitHub Release with one tarball, `shipfr-<version>.tgz`, and its SHA-256.
Once a maintainer switches publishing on, the Release workflow also stages that very tarball on npm as `@oneneural/shipfr` under `latest`, and a maintainer who owns the package approves it with 2FA ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#the-publishing-method-ship-198-call-2), [publish to npm](#publish-to-npm)).
Only maintainers tag releases.

## Versions

- **Pre-releases,** `0.<minor>.0-pre.<n>`: the first pre-release of 0.1 is `0.1.0-pre.1`, its next `0.1.0-pre.2`, and 0.2 starts again at `0.2.0-pre.1`. Their GitHub Release is marked pre-release.
- **The beta,** `0.<next minor>.0-beta.<n>`, the first `0.13.0-beta.1` ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#the-version-form-and-the-release-ship-198-call-6)). It sorts after every `0.12.0-pre.<n>` and pins exactly. Its GitHub Release is marked latest, not pre-release, so `/releases/latest` finds it.
- `release-tag.ts` decides the mark: `-pre.<n>` or any other pre-release form is a pre-release; `-beta.<n>` and a version without a pre-release part are latest.

The version lives only in `apps/shipfr/package.json`.
A version without a pre-release part (`1.0.0`) needs the maintainers' agreement before it is tagged.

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
- It prints the tarball's files, sizes (the web app's JS, CSS and fonts on their own) and the bundled libraries with their licenses, the web app's included.
- It copies the web build (`apps/shipfr/web/`, from `pnpm build:web`) into `web/`, and checks the license of every package the build took in ([ADR 0007](adr/0007-the-web-app-packaging-and-sign-in.md)). OFL-1.1 passes only for a package that contributed nothing but `.woff2` font files.
- It fails if the bundle loads anything but Node's own modules or bundles a license outside the allowlist. An SPDX `OR` passes when one alternative is on the allowlist, and the notices name the one taken (dompurify: Apache-2.0); a package whose manifest has no `license` field passes only as listed, at its version, in `apps/shipfr/scripts/third-party.ts` (khroma 2.1.0: MIT, from its license file).
- It fails if a bundled package carries code inside its own files (the MCP SDK carries ajv, mermaid's parser carries langium) that `apps/shipfr/scripts/vendored.ts` doesn't list at that version with its license text in `apps/shipfr/licenses/`.
- A package's NOTICE file, if it has one, ships beside its license.

After an upgrade of the MCP SDK or mermaid, copy the new versions' license texts from their npm tarballs and update the table. The web app's lazy chunks (mermaid) go through the same checks; elkjs, whose license is outside the allowlist, is kept out of the build by a stub (`apps/web/vite.config.ts`), and `apps/shipfr/test/third-party.test.ts` checks the pack would refuse it.
The CI and Release workflows run `pnpm build:web` and `pnpm build:site` before the tests (the browser tests need both) and the pack.

### Check a downloaded tarball

`release:smoke` takes an optional path, so it also checks a downloaded tarball: `node apps/shipfr/scripts/smoke.ts ~/Downloads/shipfr-0.2.0-pre.1.tgz`.
It needs only Node and npm, and the `atlas` and `backlog-project` fixtures from this repo.
It uses a temporary HOME, npm prefix, npm cache and `SHIPFR_HOME`, a dead registry address and npm's offline mode, and removes them when it passes.

### Smoke test on the oldest supported Node

The installed package supports Node 24.16.0 or later (`engines.node` in `apps/shipfr/package.json`, [ADR 0002](adr/0002-ship-shipfr-as-one-bundled-file.md)); contributors build on 26.13.1 (`.node-version`).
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
The Release workflow does the same: it packs once on the toolchain Node, then smoke-tests that tarball on Ubuntu and on Windows, each on the toolchain Node and then on the minimum, and on macOS on the toolchain Node, both read from those files (`.github/workflows/smoke.yml`).
When the minimum changes, change `engines.node` (the bundle's build target follows it, `apps/shipfr/scripts/node-target.ts`), this section's example and the docs that name it, and smoke on the new minimum.

### What the smoke test runs

First it installs the tarball, offline: the prefix holds only `@oneneural/shipfr`, with no dependencies, its manifest is public with the `shipfr` command, and `npm publish --dry-run --tag latest --access public` passes on it (to the dead registry, so nothing leaves the machine).
Then, in this order, against the installed package:

1. **Reads and ready work.** The read commands, then Atlas's ready work (`issue ready`: `ATL-43` alone, with 3 left out by state and 1 blocked, and its `--json` row without a body).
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
    - It mounts `docs` through the service (one `project.edited`) and sees one `document.changed` for a line appended to a document outside ShipFR.
    - It stops the service: the pid is gone when the command returns, and the stream ends with `stopped`. No record or lock is left, and commands run in-process again.
15. **MCP.** `shipfr mcp start`, driven with hand-written JSON-RPC lines:
    - `initialize` (2025-11-25), `tools/list` (77 tools), `issue_list` with revisions, and `issue_ready` answering the `issue.ready` envelope.
    - `issue_edit` with the revision it read (the file changes), the same edit again (`conflict.stale_revision`, nothing written), and `issue_criteria` adding an acceptance criterion.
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

## What runs where

| Where | When | What |
| --- | --- | --- |
| Your machine | Before every pull request and every tag | `pnpm check`, `pnpm release:pack` and `pnpm release:smoke`, one at a time |
| CI (`.github/workflows/ci.yml`) | On every pull request and push to `main`, and by hand | Linux: `check.yml` (`pnpm check`'s steps, the tests in 10 shards, the Info-ZIP check, the pack, and the smoke test on Ubuntu beside the tests). Windows and macOS: the platform suite (`test/platform.ts`) in 3 and 2 shards, on a push to `main`, and on a pull request only with its label ([below](#windows-and-macos-on-a-pull-request)) |
| Release (`.github/workflows/release.yml`) | On a `v*` tag | The tag check, then the same `check.yml` as CI, with its Ubuntu smoke test on the toolchain and the minimum Node. Windows: the smoke test of that tarball on both Nodes; macOS: on the toolchain Node. Then the GitHub Release, and, once `NPM_PUBLISH` is on, the staged publish of that tarball to npm ([publish to npm](#publish-to-npm)) |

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
- **Windows and macOS in shards.** The platform suite runs in 3 shards on Windows and 2 on macOS. Windows sets `main`'s time: `apps/shipfr/test/mcp.test.ts` alone takes about 8 minutes there.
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

## Cut a release

1. In a pull request, set `version` in `apps/shipfr/package.json` (for example `0.2.0-pre.1`, or `0.13.0-beta.1` for the beta, [versions](#versions)) and run `pnpm install` so the lockfile agrees.
   Update the release's own case in `apps/shipfr/test/release-tag.test.ts` (it accepts this tag and refuses the previous one) and the version in the README's install steps.
   In [CHANGELOG.md](../CHANGELOG.md), move the entries this version ships from Unreleased under its new version heading. The site publishes only the release sections.
   If the HTTP API's version (`API_VERSION`) has no released reference yet, copy `packages/service/docs/openapi.json` to `packages/service/test/fixtures/api/v<major>.<minor>.json` and run `pnpm api:reference`, which pins the copy's SHA-256 in `versions.json`: the compatibility test then holds every later build to it, and the fixture to its bytes ([the reference](../packages/service/docs/http-api.md#how-the-reference-is-checked)).
   Thank the people who reported what this version fixes: add a `### Thanks` section under the version heading. The maintainers' community loop prints it from the issues it filed (`shipped.py credits`), with GitHub handles and issue links only, never an issue's title.
   Run `pnpm docs:images` after the version change and commit the new `docs/assets/*.webp`, so the screenshots show the release's web app and version ([docs/assets](assets/README.md)).
   Run it in any pull request that changes how a captured screen looks, too. It is never part of `pnpm check` or the smoke test.
   Update the docs' pages for what this release ships, so the site shows it as released ([apps/site](../apps/site/README.md#write-the-docs)). `git grep -nE "<ComingSoon|next release" apps/site/src/content` lists each place.
   Remove `<ComingSoon />` from its section, delete the words "from the next release" (with the comma or brackets around them) from a sentence, and delete each aside that starts "until the next release" whole: it describes the release before this one.
   Merge it once `pnpm check`, `pnpm release:pack` and `pnpm release:smoke` pass locally on its last commit, one at a time, and record the commands and their results with the release.
   The Release workflow runs them again on the tag, the smoke test on Ubuntu, Windows and macOS; running them first spares a failed tag.
   On a machine others share, run them as [below](#run-the-release-checks-on-a-busy-machine).
2. Tag the merge commit on `main` and push the tag:

   ```bash
   git switch main && git pull --ff-only
   node apps/shipfr/scripts/release-tag.ts v0.2.0-pre.1   # checks the tag against the version
   git tag v0.2.0-pre.1
   git push origin v0.2.0-pre.1
   ```

3. The Release workflow (`.github/workflows/release.yml`) runs on the tag. It checks the tag is exactly `v` plus the version, then runs CI's `check.yml` on the toolchain Node: it builds (the web app and the site too), typechecks, lints, packs, runs every test in 10 shards, and checks the Info-ZIP test passed.
   It smoke-tests that tarball on Ubuntu and on Windows, each on the toolchain Node and the oldest supported Node ([above](#smoke-test-on-the-oldest-supported-node)), and on macOS on the toolchain Node.
   Only once every job has passed, it creates the release `v0.2.0-pre.1` with `shipfr-0.2.0-pre.1.tgz` and `shipfr-0.2.0-pre.1.tgz.sha256`, with notes from the merged pull requests: a pre-release for `-pre.<n>`, marked latest for `-beta.<n>`.
   Then, if `NPM_PUBLISH` is on, its `publish` job stages that tarball on npm: approve it as [below](#publish-to-npm).
   Then add the same Thanks section at the end of those notes (Edit release on GitHub, or `gh release edit v0.2.0-pre.1 --notes-file <file>` with the notes and the section).
   Once the release is out, the community loop tells each reporter on their GitHub issue, closes it as completed, and checks that both the changelog and the notes credit them.
4. Check it from the release:

   ```bash
   cd "$(mktemp -d)"
   gh release download v0.2.0-pre.1 --repo oneneural/shipfr --pattern 'shipfr-*'
   shasum -a 256 -c shipfr-0.2.0-pre.1.tgz.sha256
   node <checkout>/apps/shipfr/scripts/smoke.ts shipfr-0.2.0-pre.1.tgz
   ```

## Publish to npm

The package is `@oneneural/shipfr`, published under `latest` through npm's trusted publishing with a staged publish ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#the-publishing-method-ship-198-call-2)).
No npm token is stored anywhere: GitHub Actions proves the workflow to npm (OIDC), and a person approves each version with 2FA.

### How the publish job works

The Release workflow's `publish` job runs after the `release` job, on `ubuntu-latest`, with `id-token: write`:

1. It downloads `shipfr-<version>.tgz` and its `.sha256` from the GitHub Release the `release` job made, and checks the checksum. So npm gets the very bytes the Release holds, not a fresh pack.
2. It checks `npm --version` is 11.15.0 or later, which `npm stage publish` needs, and installs a pinned npm if not.
3. It runs `npm stage publish shipfr-<version>.tgz --tag latest --access public`. Every publish names `latest`, so the 0.0.2 placeholder leaves it whatever the version's form.

A staged version stays private until it is approved: until then nothing reaches `latest`.

### Switch it on

The job runs only when the repository variable `NPM_PUBLISH` is `true`, and is skipped otherwise, so a tag cut before then makes its GitHub Release and nothing else.
npm's OIDC publish works only once the repo is public, and only for a workflow npm trusts, so switch it on on publication day, after the repo is public, in this order (the npm steps by a maintainer who owns the package, on npmjs.com with 2FA; they are steps 7 to 13 of [publication day](#publication-day)):

1. On `@oneneural/shipfr`'s settings page, add the trusted publisher: GitHub Actions, organization `oneneural`, repository `shipfr`, workflow `release.yml`, allowed to stage a publish. Do it right before the tag: a trusted publisher not used within 2 days expires.
2. Turn the job on:

   ```bash
   gh variable set NPM_PUBLISH --repo oneneural/shipfr --body true
   ```

3. Tag the release ([cut a release](#cut-a-release)).
4. Once the first version is published, set the package's publishing access to "Require two-factor authentication and disallow tokens". Trusted publishing keeps working.

To turn it off again: `gh variable delete NPM_PUBLISH --repo oneneural/shipfr`.

### Approve the staged version

The `publish` job's log ends with `+ @oneneural/shipfr@<version> (staged)`.
A maintainer who owns the package approves it on npmjs.com (the package's staged versions) with 2FA, or from a terminal signed in to npm:

```bash
npm stage list @oneneural/shipfr      # the staged versions and their ids
npm stage approve <stage-id>          # asks for 2FA, then publishes it under latest
```

A version staged by mistake is removed with `npm stage reject <stage-id>` (2FA too); its version number can't be staged again, so the fix is the next `-beta.<n>`.

### Check it on npm

```bash
npm view @oneneural/shipfr dist-tags          # latest: <version>
npm view @oneneural/shipfr@<version> dist.shasum dist.integrity
cd "$(mktemp -d)" && gh release download v<version> --repo oneneural/shipfr --pattern 'shipfr-*'
npm pack @oneneural/shipfr@<version> && cmp oneneural-shipfr-<version>.tgz shipfr-<version>.tgz   # npm's bytes are the Release's
```

Then install it as a person would, in a throwaway prefix, and run it: `npm install -g @oneneural/shipfr --prefix "$PWD/p" && p/bin/shipfr --version`.
After the beta is published, a maintainer who owns the package deprecates the placeholders (2FA): `npm deprecate "@oneneural/shipfr@<=0.0.2" "A placeholder: install the latest version"`.

### Moving from a tarball install

Pre-releases installed from their tarball as the package `shipfr`; from the beta the package is `@oneneural/shipfr`.
Both own the `shipfr` command, so npm refuses the new one (`EEXIST`) until the old one is removed. The README and the site's install page give the steps, and the smoke test checks them ([item 22](#what-the-smoke-test-runs)):

```bash
npm uninstall -g shipfr
npm install -g @oneneural/shipfr
```

Projects and ShipFR's data folder are untouched by either. A machine that installs each release, such as a home server, needs this once.

## Publication day

The day the repository goes public and the beta, `0.13.0-beta.1`, is published to npm ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#when-the-repo-goes-public-call-5)). It happens once, in this order, and each step waits for the one before it.
Until then CI runs only by hand, macOS is checked on a Mac, a tag publishes nothing to npm, and the docs say Windows hasn't been tested yet.

Two people act:

- **The owner:** the maintainer who holds the repository's admin rights and owns `@oneneural/shipfr` on npm, signed in with 2FA.
- **A maintainer:** whoever cuts the release, with `gh` signed in to the repository.

Before the day, two pull requests wait, open:

- **The support claim:** the pages that say ShipFR supports Windows. It merges at step 6, only once every test has passed on Windows.
- **The beta:** a maintainer's release pull request ([cut a release](#cut-a-release), step 1, with `0.13.0-beta.1`), its local checks run. It merges at step 8.

1. **The license** (the owner). Confirm the license the repository goes public under. `LICENSE`, the `license` field of `apps/shipfr/package.json`, the README and CONTRIBUTING.md say AGPL-3.0-or-later; another choice changes all four in a pull request first.

   ```bash
   head -2 LICENSE && node -p "require('./apps/shipfr/package.json').license"
   ```

2. **The repository public** (the owner). From here GitHub's standard runners cost nothing.

   ```bash
   gh repo edit oneneural/shipfr --visibility public --accept-visibility-change-consequences
   gh repo view oneneural/shipfr --json visibility   # "PUBLIC"
   ```

3. **CI on every push and pull request** (a maintainer). Enable CI if it is off, since a disabled workflow runs on no event:

   ```bash
   gh workflow list --repo oneneural/shipfr --all   # CI must say active
   gh workflow enable ci.yml --repo oneneural/shipfr
   ```

   Then open a pull request that uncomments `pull_request` and `push` in the `on:` of `.github/workflows/ci.yml`, and adds `macos-latest` to `release.yml`'s smoke matrix, with `smoke.yml` expecting `sandbox-exec` in the last line on macOS. Merge it once the pull request's own CI run passes.

4. **The first CI run on `main`** (a maintainer). The merge runs CI on `main`: its Linux, Windows and macOS jobs must all pass. The macOS job runs here for the first time.

   ```bash
   gh run list --repo oneneural/shipfr --workflow ci.yml --branch main --event push --limit 1
   gh run watch <run-id> --repo oneneural/shipfr --exit-status
   ```

5. **Every test on Windows, once** (a maintainer). Before ShipFR says it supports Windows, the whole suite runs once on Windows, not only the platform suite ([ADR 0036](adr/0036-windows-support-release-channels-and-publishing.md#the-platform-suite-and-where-it-runs-ship-197-call-1)). macOS's platform suite ran in step 4's CI run; run it again alone if that job was cancelled.

   ```bash
   gh workflow run ci.yml --repo oneneural/shipfr --ref main -f linux=false -f windows=full
   gh run list --repo oneneural/shipfr --workflow ci.yml --event workflow_dispatch --limit 1
   gh run watch <run-id> --repo oneneural/shipfr --exit-status
   gh workflow run ci.yml --repo oneneural/shipfr --ref main -f linux=false -f macos=platform   # macOS again, only if needed
   ```

   A failure in step 4 or 5 stops the day: file each failing test as an issue, fix it in a pull request, and run that step again.

6. **The support claim merged** (a maintainer), only once step 5 has passed. The merge deploys the site with the claim.

   ```bash
   gh pr merge <claim-pr> --repo oneneural/shipfr --squash
   ```

7. **The trusted publisher** (the owner), right before the tag: one unused for 2 days expires. On the package's settings page on npmjs.com, or from a terminal signed in to npm (npm 11.15.0 or later):

   ```bash
   npm trust github @oneneural/shipfr --repo oneneural/shipfr --file release.yml --allow-stage-publish
   npm trust list @oneneural/shipfr
   ```

8. **Publishing on, and the beta merged** (a maintainer). Turn the publish job on, then rebase the beta's pull request on `main`, moving the claim's CHANGELOG lines from Unreleased under the beta's heading, and merge it once its CI run passes.

   ```bash
   gh variable set NPM_PUBLISH --repo oneneural/shipfr --body true
   gh variable list --repo oneneural/shipfr   # NPM_PUBLISH  true
   ```

9. **The beta tag** (a maintainer). Tag the merge commit ([cut a release](#cut-a-release), step 2) and watch the Release run: its `publish` job ends with `+ @oneneural/shipfr@0.13.0-beta.1 (staged)`.

   ```bash
   git switch main && git pull --ff-only
   node apps/shipfr/scripts/release-tag.ts v0.13.0-beta.1
   git tag v0.13.0-beta.1 && git push origin v0.13.0-beta.1
   gh run list --repo oneneural/shipfr --workflow release.yml --limit 1
   gh run watch <run-id> --repo oneneural/shipfr --exit-status
   ```

10. **The approval** (the owner, with 2FA), as [above](#approve-the-staged-version):

    ```bash
    npm stage list @oneneural/shipfr
    npm stage approve <stage-id>
    ```

11. **The beta under `latest`** (a maintainer):

    ```bash
    npm view @oneneural/shipfr dist-tags   # latest: '0.13.0-beta.1'
    ```

12. **npm's bytes are the Release's** (a maintainer). Download the Release's tarball, check its SHA-256, compare npm's tarball with it, then install from npm in a throwaway prefix:

    ```bash
    cd "$(mktemp -d)"
    gh release download v0.13.0-beta.1 --repo oneneural/shipfr --pattern 'shipfr-*'
    shasum -a 256 -c shipfr-0.13.0-beta.1.tgz.sha256
    npm pack @oneneural/shipfr@0.13.0-beta.1 && cmp oneneural-shipfr-0.13.0-beta.1.tgz shipfr-0.13.0-beta.1.tgz
    npm install -g @oneneural/shipfr@0.13.0-beta.1 --prefix "$PWD/p" && p/bin/shipfr --version   # 0.13.0-beta.1
    ```

13. **Tokens off** (the owner). On npmjs.com, set the package's publishing access to "Require two-factor authentication and disallow tokens". Trusted publishing keeps working.
14. **The placeholders deprecated** (the owner, with 2FA):

    ```bash
    npm deprecate "@oneneural/shipfr@<=0.0.2" "A placeholder: install the latest version"
    npm view @oneneural/shipfr@0.0.2 deprecated
    ```

15. **The site** (a maintainer). The beta's version change rebuilt [shipfr.dev](https://shipfr.dev/) from `main` ([apps/site](../apps/site/README.md#deploy-cloudflare-workers-builds)). Check that the changelog shows the beta, the install page gives `npm install -g @oneneural/shipfr` and the support claim, and a link from the docs into this repository opens without signing in:

    ```bash
    curl -fsS https://shipfr.dev/changelog/ | grep -c '0.13.0-beta.1'
    curl -fsS https://shipfr.dev/docs/install/ | grep -c 'Windows 10 and 11'
    curl -fsSI https://github.com/oneneural/shipfr/blob/main/docs/releasing.md | head -1   # HTTP/2 200
    ```

## When it fails

- **The tag doesn't match the version:** the first step fails and no release is made. Delete the tag (`git push origin :refs/tags/<tag>` and `git tag -d <tag>`), fix the version or the tag, and push again.
- **A local check or the smoke test fails:** don't tag. Fix it in a pull request and run the checks again.
- **A step of the Release workflow fails:** no release is made. `gh run view <run-id> --log-failed` shows why, and the test report and smoke logs are the run's artifacts ([what runs where](#what-runs-where)). Fix it in a pull request, then move the tag to the new commit (delete and push it again), or tag the next `-pre.<n>`.
- **The `publish` job fails:** the GitHub Release stands. `gh run view <run-id> --log-failed` shows why: a checksum mismatch (don't publish; pull the release), an npm too old to install, or npm refusing the OIDC exchange (check the trusted publisher's organization, repository and workflow file name, and that the repo is public). Once fixed, `gh run rerun <run-id> --failed` runs the job again on the same Release.
- **A release needs pulling:** `gh release delete <tag> --repo oneneural/shipfr` removes the release; the tag stays until you delete it.
