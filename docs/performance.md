# Performance

ShipFR's speed budgets, the workspace they are measured on, and how to measure them again.
The budgets come from the product brief's section 19.7: they are targets to check on a declared machine and dataset, never a claim for every machine.
The benchmark is `pnpm bench`. It is not part of `pnpm check`: it takes minutes, and its numbers belong to the machine it ran on.

## The budgets

| What | Budget | Measured as |
| --- | --- | --- |
| A warm search, in a project or across the workspace | 200 ms | p95 at the service (HTTP), and through the CLI with the service running |
| A common issue operation: show, list, create, edit, move | 200 ms | The same |
| A useful board | A few seconds (3 s) | From a stopped service to the first project's issue rows in the browser, cold (no search index) and warm |
| Requests just after a start | About 100 ms, every request | The worst wait of `GET /v1/service`, sent every 5 ms for 3 s from the moment the service writes its record, over three starts |
| Service memory | 400 MB idle, 600 MB loaded | Resident memory (RSS) of the service process: idle after a cold start and the board; loaded, its peak while the operations run, at the service and through the CLI |
| `shipfr doctor`, every project, without `--links` | 3 s of CPU | The CPU time (user and system) of its own process, read by the process at its exit, from the fixture's home with the service running; the same in a fork of the first project, whose `project/fork` check reads every record |
| The web app's first load | 900 kB of JavaScript, minified | The entry chunk and every chunk it imports statically; the build fails past it |

Budgets for a long project's list and board, and for [Home](#home-and-the-first-page), in the browser are [proposed](#proposed-budgets), not agreed yet.

Correctness and the user's bytes come first: no budget is met by skipping a check, a revision or a write's journal.

## The fixture

`pnpm bench:fixture` writes the brief's workspace into a new temporary HOME and prints the `HOME` and `SHIPFR_HOME` to export:

- 10 projects (`ATL`, `BOR`, `CED` and on), 1,000 issues and 100 documents each: 10,000 issues and 1,000 documents, 11,010 files, about 16 MB;
- issues with statuses, priorities, assignees, labels, `blocked_by` and linked documents in realistic shares, and bodies of one to four paragraphs, some with a task list;
- documents in folders under a `docs` mount, some naming an issue.

Everything comes from a seed (148 by default; `--seed`), with fixed timestamps, so the same seed and sizes give the same bytes. The fixture prints a SHA-256 over every file to show it: seed 148 at full size is `23e2e1c0ab84bd52…`.
`--projects`, `--issues` and `--docs` scale it down for a quick run. The words come from a vocabulary of about 250, so a word is in about two fifths of the files: searches here match more than most real ones do.

## Running the benchmark

```bash
pnpm build && pnpm build:web
pnpm release:pack     # optional: stages the bundle a person installs, which the benchmark then measures
pnpm bench            # node apps/shipfr/scripts/bench.ts [--runs 50] [--cli-runs 20] [--after-start-runs 3] [--long-list-runs 15] [--home-runs 15] [--port 4500] [--json] [--keep]
node apps/shipfr/scripts/bench-long-list.ts   # the long lists alone [--runs 15] [--layout list|board] [--port 4500] [--bin <bin.js>] [--json]
node apps/shipfr/scripts/bench-home.ts        # Home alone [--runs 15] [--start-runs 5] [--port 4500] [--bin <bin.js>] [--json] [--mbps <n> --latency <ms>] [--network]
```

The browser parts take the longest. `--long-list-runs 0` and `--home-runs 0` leave them out of `pnpm bench`, and the two scripts above run each by itself.

It writes the fixture, then, with its own service on `--port` (or the next free port):

1. **Cold start:** with no search index, starts the service, gets the board's address from `shipfr open`, and opens it in the installed Google Chrome (playwright-core, a new profile each time) until the first issue rows show; then the first search in a project and across the workspace, which bring the index up to date.
2. **At the service:** each search and operation `--runs` times over HTTP with the token, after a warm-up, in the first project: p50, p95 and max.
3. **Through the CLI:** the same, `--cli-runs` times each, as `shipfr ... --json` processes reaching the running service; and `shipfr --version`, the cost of starting the process with no work.
4. **Memory:** the service's resident memory idle (after the cold start and the board), at its peak during the operations at the service and through the CLI, and after them. On Linux the peak is exact, the kernel's high-water mark (`VmHWM`, reset through `/proc/<pid>/clear_refs` before the operations); elsewhere it is sampled every 200 ms and after each CLI command.
5. **Warm start:** the same as the cold start, keeping the index.
6. **Just after a start:** starts the service `--after-start-runs` times and, from the moment each writes its record, sends `GET /v1/service` every 5 ms and `listIssues` (the first page) every 100 ms for 3 s without waiting for the answers, while the watcher's first looks and checks run; each wait is from the request to its whole answer.
7. **Doctor:** `shipfr doctor --json` over every project, `--cli-runs` times after a warm-up, `shipfr doctor --links` three times for reading (no budget), and `shipfr doctor` `--cli-runs` times in a fork of the first project (copied, then `project add --fork`), each the CPU time its own process reports at exit (`process.cpuUsage()`, loaded with `--import`). A run that finds a problem (exit 5) counts like one that doesn't.
8. **Long lists:** a project of 800 issues, 720 of them Done, and the same project with its 80 open issues alone, added only now so the other measures are of the fixture. In Chrome (1440 by 900), `--long-list-runs` times each after a warm-up, the two projects in turn, on the list and the board: loading the page, opening an issue in the pane, applying a milestone filter from its menu and clearing it. *Shown* is from the click (or the navigation's start) to the first frame painted with the result; *busy* is the main thread's work until the page is still, so work put off until after that frame counts too.
9. **Home:** five projects of the size people have, two of them of 800 issues, 720 Done, with 270 and 750 executions and with requests, beside the same five with their open issues alone, the open files byte for byte the same.
   Each is a home and a service of its own, and they take turns. In Chrome, `--home-runs` times each after a warm-up, and 5 times as the first page after the service starts: Home, until its three counts and rows show, and a project of ten issues, which shows what every page pays.
   *Asks the service* is when the first call leaves, *has every answer* when the last one the page needs arrives, and the size is what the answers weigh on the wire.
   `--mbps` and `--latency` slow Chrome's network, and `--network` opens the pages at this machine's own network address, as another machine would.

It prints a Markdown report with the binary, CPU, memory, OS, Node, the load average before and after, and the fixture's digest; `--json` prints the samples instead.
It measures the release bundle `pnpm release:pack` staged (`apps/shipfr/release/package/dist/bin.js`) when there is one, else the tsc build, which starts slower; `--bin` names another.
Run it on a quiet machine: a load average above the number of cores makes every number worse, and the report shows the load so a reader can tell.

## Results

Measured 2026-12-06 on the maintainers' home server: Intel Core i7-12700H (20 threads), 15 GiB, Linux 7.3, Node 26.13.1, the release bundle of 0.11.0-pre.7 with the issue reads [below](#issue-reads), the compile cache [below](#the-process-start) and the start's turns [below](#just-after-a-start), load average 1.2 at the start and 1.1 at the end (the 5-minute average 4.7 to 3.9, from other work on the machine); the full fixture, 50 runs at the service and 20 through the CLI, in a project of 1,000 issues.

| Measure | At the service, p50 / p95 | Through the CLI, p50 / p95 | Budget |
| --- | ---: | ---: | --- |
| Search: one word, in a project | 20 / 27 ms | 120 / 126 ms | Met |
| Search: two words, a phrase, word start, an ID, a word and a filter | 9 to 21 / 10 to 29 ms | 111 to 122 / 115 to 128 ms | Met |
| Search: one word, across the workspace | 64 / 71 ms | 166 / 176 ms | Met |
| issue show | 11 / 18 ms | 108 / 114 ms | Met |
| issue list, first page of 50 | 14 / 17 ms | 114 / 123 ms | Met |
| issue list, whole project | 18 / 22 ms | 123 / 129 ms | Met |
| issue create | 40 / 49 ms | 142 / 150 ms | Met |
| issue edit (title) | 27 / 40 ms | 131 / 137 ms | Met |
| issue move (status) | 27 / 35 ms | 134 / 145 ms | Met |
| `shipfr --version`, the process start alone | | 86 / 89 ms | |

| Start | Cold (no index) | Warm | Budget |
| --- | ---: | ---: | --- |
| `shipfr service start` | 1,230 ms | 1,183 ms | |
| `shipfr open --no-browser`, the first after the start | 118 ms | 123 ms | |
| The page: the board's address to issue rows | 695 ms | 684 ms | |
| A useful board from a stopped service | 2,136 ms | 2,058 ms | Met |
| The board again, service running | 674 ms | 646 ms | |
| The first search in a project, then across the workspace | 186 ms, 1,418 ms (builds the index) | 191 ms, 69 ms | |

| Just after a start (3 starts, 3 s each from the record) | p50 | p95 | Worst | Budget |
| --- | ---: | ---: | ---: | --- |
| `GET /v1/service`, every 5 ms | 1.5 ms | 12 ms | 35 ms | Met (100 ms) |
| `listIssues`, the first page, every 100 ms | 24 ms | 30 ms | 57 ms | |

| Service memory (RSS) | | Budget |
| --- | ---: | --- |
| Idle, after a cold start and the board (2026-12-25, 0.13.0-beta.2 with [the ASCII bundle](#the-bundles-source), the median of 6 starts, load 0.5 to 1.1) | 333 MB | Met (400 MB) |
| Loaded: the peak during the operations, at the service and through the CLI (2026-12-07, 0.11.0-pre.8, load 0.2 to 2.3) | 400 MB | Met (600 MB) |
| After every operation (the same run) | 400 MB | |

The memory figures come from later runs than the others: the run above measured the peak during the operations at the service only (338 MB), lower than what was left after the CLI's (401 MB). [Memory](#memory) has what holds it.

### Fixed with the benchmark

A search ranked its matches by how linked each is, and two of those counts made SQLite walk every entry of the project for each match.
A `CROSS JOIN` in `packages/store/src/index-store.ts` now starts them at the link's own index: the ranking query of a one-word workspace search went from 398 ms to 6 ms, and in one project from 42 ms to 3 ms, with the same answer.
At the service a workspace search went from about 480 ms to 64 ms.

### Issue reads

Every issue list, create, edit, move and milestone list reads every issue file of the project, and used to parse each one again: on 1,000 issues the parse took about 60 ms, and the read, five promise calls a file, about 18 ms.
The store now reads `.shipfr/` files synchronously (5 ms for the same 1,000) and gives an issue file's earlier parse again while the bytes just read have the same revision, and core gives the view it checked of that parse again, so only the checks across files run each time ([ADR 0006](adr/0006-watching-project-files.md#2026-12-06-issue-files-are-read-synchronously-and-their-parses-reused-ship-1481)).
Before, with the parse reused, and with the checks reused too, on the same machine (2026-12-06, load 2.5, 3.4 and 2.4), at the service, p50 / p95:

| Measure | Before | Parse reused | Checks reused too |
| --- | ---: | ---: | ---: |
| issue list, first page of 50 | 111 / 163 ms | 21 / 23 ms | 15 / 22 ms |
| issue list, whole project | 107 / 139 ms | 28 / 31 ms | 19 / 27 ms |
| issue create | 221 / 262 ms | 54 / 78 ms | 38 / 49 ms |
| issue edit (title) | 115 / 173 ms | 31 / 37 ms | 24 / 35 ms |
| issue move (status) | 120 / 156 ms | 29 / 37 ms | 27 / 47 ms |
| listMilestones (in a 1,000-issue project with none; 50 runs) | 108 / 130 ms | 20 / 23 ms | |

The service's first pass over every file got faster too, so `shipfr open` just after a start went from about 1.2 s to 0.2 to 0.4 s, and with it the useful board from a stopped service.

### The process start

Every command through the CLI is a new Node process, and starting it was most of each command's time: V8 compiled the 4.1 MB bundle on every start.
The entry now turns on Node's compile cache before it loads the rest of shipfr, so later starts read the compiled code from the cache folder instead ([ADR 0002](adr/0002-ship-shipfr-as-one-bundled-file.md#2026-12-06-the-bundle-is-an-entry-and-the-code-it-loads-ship-1484); where the cache lives and how it is kept: [the data folder](../packages/store/docs/data-folder.md#the-compile-cache)).
Three rounds of `pnpm bench` on the same machine (2026-12-06), the release bundle of 0.11.0-pre.7 before and after, run one after the other; through the CLI, p50 / p95:

| Round (load at the start and end) | `shipfr --version`, before | After | issue create, before | After |
| --- | ---: | ---: | ---: | ---: |
| 1 (4.0 to 3.3, then 3.3 to 2.0) | 126 / 134 ms | 89 / 92 ms | 190 / 228 ms | 142 / 154 ms |
| 2 (2.0 to 1.5, then 1.5 to 6.3) | 123 / 125 ms | 86 / 96 ms | 181 / 189 ms | 166 / 185 ms |
| 3 (2.8 to 2.0, then 4.5 to 2.8) | 128 / 133 ms | 93 / 97 ms | 191 / 208 ms | 149 / 164 ms |

The start is 29 to 42 ms faster at p95, and every operation through the CLI gains about as much; at the service nothing changes.
In round 2 other work raised the load to 6.3 during the "after" run, which widened its tails.

### Just after a start

Right after the service wrote its record, a request waited up to 0.8 s: every project's full look 300 ms after its watcher started read every issue file again (about 140 ms) and every document with the full parse (about 400 ms, mostly finding a title the watcher never uses), back to back, with nothing giving the loop a turn.
Now the watcher reads documents by revision only, and a reconcile pauses before every 100 files it reads, each pause a turn of the event loop shared with the requests and the other projects' looks ([ADR 0006](adr/0006-watching-project-files.md#2026-12-06-the-looks-take-turns-with-requests-and-a-start-takes-the-documents-ship-1482)).
The start also takes the documents as seen before it writes its record, so a document edited the moment it answers is reported: about 50 to 100 ms more for the start on this fixture.
`pnpm bench` on the release bundles of main and this change, one after the other on the same machine (2026-12-06, load 1.1 and 1.2):

| Measure | Before | After |
| --- | ---: | ---: |
| `GET /v1/service` every 5 ms, 3 s from the record: p95 / worst | 284 / 467 ms | 12 / 35 ms |
| `listIssues` every 100 ms, the same: p95 / worst | 290 / 451 ms | 30 / 57 ms |
| `shipfr service start`, cold / warm | 1,133 / 1,134 ms | 1,230 / 1,183 ms |
| `shipfr open --no-browser`, the first after the start, cold / warm | 494 / 496 ms | 118 / 123 ms |
| A useful board from a stopped service, cold / warm | 2,360 / 2,341 ms | 2,136 / 2,058 ms |

### Dependencies across projects

An issue that waits on another project's issue (ADR 0013) costs reads of that project. Measured on the fixture, each command its own process, no service (2026-12-07, p50):

- `issue ready` and `issue next` read each project an entry names once, whole: 335 ms on the fixture as written (main 324 ms), 544 ms with 100 Atlas issues waiting on Boreal and Cedar issues (two more project reads).
- `issue show` scans the other projects' issue bytes once for the issue's UID, for what it blocks there, and parses only the files that hold it: 255 to 266 ms against main's 209 ms. A prerequisite in another project is read from its named files only.

The numbers and the method are in [ADR 0013](adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#measured-cross-project-reads-2026-12-07).

### Dispatch keys

A start with a dispatch key first asks this machine's record, then looks through every execution file of the project for the key, under the project lock, with no cache ([ADR 0030](adr/0030-runs-runners-workspaces-dispatch-and-controls.md#2026-12-28-a-dispatch-key-used-here-names-one-attempt-for-good-ship-751)).
Parsing them all cost about 150 ms at 2,000 files, so the look reads their bytes (a few milliseconds) and parses only the files whose frontmatter has a `dispatch_key` line that could be the key.
The first version searched each whole file for the key's text, so a short or common key, which every file contains somewhere, parsed nearly all of them; reading only the frontmatter's `dispatch_key` line makes a short key as fast as a long one.
A keyed `issue next --claim --start` looks once, for the pick and the start together.
`execution start` through the CLI with the service running, the tsc build, in a project of 2,000 execution files, four runs each:

| Start | 2026-12-07, load 1.4 to 2.3 | 2026-12-07, frontmatter only, load 1.2 |
| --- | ---: | ---: |
| Without a key | 233 to 257 ms | 232 to 268 ms |
| With a key, parsing every file | 376 to 427 ms | |
| With a long key, parsing only the files that could name it | 240 to 279 ms | 250 to 266 ms |
| With a short key (`a1`, `e`) | | 241 to 267 ms |

The record of the attempts started here is read whole with their rows. With 10,000 ended attempts and no files, on 2026-12-28, a CLI command's CPU time (median of five, no service) grew over the release before by up to 150 ms for a keyed start and a runner's check-in, and not measurably for `execution list` and `issue show`.

The fixture has no executions, so `pnpm bench` doesn't measure this.

### Memory

The budget is 400 MB idle and 600 MB loaded on this fixture, set by the maintainers on 2026-12-07 with headroom over the measurements then.
The first measurement, 514 MB idle on 2026-12-05, came before the issue reads and the start's turns above; on 0.11.0-pre.8 the service was under both budgets (297 and 400 MB), and on 2026-12-25 it idled at 333 MB ([above](#results)).

A heap snapshot of the idle service on the full fixture (2026-12-07, the release bundle of 0.11.0-pre.8, started with the inspector, after the cold start, the board and the first searches; load 1.0) shows where it goes:

| When | RSS | V8 heap, total / used |
| --- | ---: | ---: |
| Idle, where `pnpm bench` measures it (3 s after the first searches) | 302 MB | 192 / 134 MB |
| 30 s later, nothing done | 186 MB | 76 / 66 MB |
| After a full garbage collection | 186 MB | 73 / 63 MB |

- About 115 MB of the idle figure is garbage from the start (the watcher's first looks and the first index build), and V8 freed it on its own within 30 seconds here; a forced collection freed nothing more. On 2026-12-25, with no inspector attached until the end, most of it was [still held 30 seconds later](#the-bundles-source).
- The live heap, about 64 MB: about 16 MB of parsed issues and their views (10,000 issues, kept so a read checks only what changed, [Issue reads](#issue-reads)); 11.5 MB of issue file texts, which those parses keep alive because each field is a slice of its file's text; 8.6 MB of the bundle's own source, which V8 held in two bytes a character because the bundle had non-ASCII characters (one byte [since](#the-bundles-source)); 10 MB of compiled code; the rest Node's own.
- The other 110 MB of the settled RSS is outside the V8 heap: Node and V8 themselves, native memory such as SQLite's, and 60 MB of mapped files (the Node binary and its libraries).

Nothing is over the budget. Since that snapshot the bundle's source takes less, and so do the issues, below.

#### The bundle's source

The bundle is all ASCII since 2026-12-25, so V8 holds its source in one byte a character ([ADR 0002](adr/0002-ship-shipfr-as-one-bundled-file.md#2026-12-25-the-bundle-is-ascii-ship-1485)).
In heap snapshots of the idle service that string went from 11.7 MB to 4.9 MB: about 5 MB is the byte a character, the other 2 MB the JSDoc the bundle no longer carries.

What the process gives back, measured 2026-12-25 on the same machine with 0.13.0-beta.2 (load 0.5 to 1.1): six rounds after a warm-up, each starting one service of each bundle side by side, cold, on its own copy of the full fixture, then the board and the first searches.
Medians (lowest to highest):

| Service memory | Before | JSDoc dropped only | ASCII, no JSDoc |
| --- | ---: | ---: | ---: |
| RSS where `pnpm bench` measures idle (3 s after the first searches) | 344 MB (342 to 346) | 343 MB (340 to 351) | 333 MB (329 to 338) |
| RSS 30 s later | 331 MB (327 to 333) | 329 MB (309 to 330) | 320 MB (317 to 326) |
| PSS 30 s later | 281 MB (278 to 284) | 279 MB (259 to 281) | 270 MB (268 to 276) |
| RSS after a forced garbage collection | 210 MB (205 to 213) | 208 MB (205 to 209) | 203 MB (202 to 207) |
| `heapUsed` after it | 78 MB | 78 MB | 78 MB |

The ASCII bundle's service was the smaller one in every round, by 11 MB of RSS at the median.
`heapUsed` doesn't move, so it can't show the bundle's source: read RSS or a snapshot.
PSS counts a page several processes share in parts, so it depends on what else runs: three services did here.

Every process start pays about 1 ms for it.
In paired runs of `shipfr --version` (2026-12-25, load 1.2 to 1.5) the ASCII bundle took 0.9 to 1.4 ms longer with the compile cache, about 107 ms in all, and 1.6 ms longer without it, about 159 ms.
Dropping JSDoc alone saves 1.2 ms, and the escapes alone, the source still in two bytes, change nothing measurable: the one-byte source is what costs, more than the smaller file gives back.

#### The issues' parses and views

Until 2026-12-25 each kept parse held its file's whole text, and core kept two checked views of every issue: one for the lists, which know the workflow, and one for the watcher, the search index and backlinks, which don't.
Now a kept parse has its own strings, and one view serves both ([ADR 0006](adr/0006-watching-project-files.md#2026-12-25-a-kept-parse-has-its-own-strings-and-one-view-ship-1486)).
Measured that day on the same machine, release bundles of main before and after this change, neither ASCII yet, their services side by side on the full fixture, with a third that had the parses' change alone: five rounds, load 1.8 to 2.8, medians in MB of 2^20 bytes.
The idle figure in the [results](#results) is from before this change.

| Idle, after a cold start, the board and the first searches | Before | After |
| --- | ---: | ---: |
| RSS / PSS, where `pnpm bench` measures idle (3 s after the first searches) | 342 / 291 MB | 310 / 261 MB |
| RSS / PSS, 20 s after that | 332 / 283 MB | 302 / 251 MB |
| RSS / PSS, after a full garbage collection | 212 / 163 MB | 187 / 137 MB |
| `heapUsed` after it | 78.4 MB | 62.5 MB |

- Of the 16 MB less heap, 4 MB is the text: 9.0 MB of the fixture's 11.9 MB of issue text is bodies, which are kept anyway. The other 12 MB is the second view.
- No read got slower: at the service, issue show, the lists, a document with its backlinks, edit and create are the same within noise, and so are the first searches after a start. The first list of 1,000 issues after a start went from 72 to 46 ms, since it uses the view the watcher made.
- What holds the heap now: about 37 MB is the 10,000 issues' parses (23 MB, 9 MB of it their bodies) and views (14 MB). About 12 MB is compiled code, and the rest what Node and the libraries set up. `heapUsed` leaves out the bundle's own source.

### Doctor

Measured 2026-12-09 on the same machine, the release bundle of 0.12.0-pre.1, the full fixture, from its home with the service running, 20 runs after a warm-up; load average 1.0 at the start and 6.1 at the end (other work on the machine).

| Measure | p50 | p95 | max | Budget |
| --- | ---: | ---: | ---: | --- |
| `shipfr doctor`, every project, without `--links` (CPU) | 562 ms | 1,032 ms | 1,102 ms | 3 s: met |
| `shipfr doctor` in a fork of the first project (1,000 issues), without `--links` (CPU) | 703 ms | 816 ms | 915 ms | 3 s: met |
| `shipfr doctor --links`, every project (CPU, 3 runs) | 5.1 s | 5.2 s | 5.2 s | None |

In a fork, `project/fork` reads every record under `.shipfr/`, and parses only those whose top-level `project_uid` and `created_at` lines don't show them older than the fork.

`--links` reads every document of the ten projects for the record link audit, which is why it is opt-in.
The other rows of that run aren't recorded here: other work shared the machine during it, and its CLI rows ran slower than in the results above.

### A document's links

Measured 2026-12-27 on the same machine: `readLinks` of a changelog of 400 KB (short items, a link in every second one) in a new process takes 0.34 s of CPU.
The Markdown library's tree of the whole body, which gave the links before, takes 28 s for the same text; each change of the file costs this once.
At the largest size, 1 MiB, no shape we tried takes over about 1 s for its links and wiki links together.

### Long texts

Every project is served on one thread, so a text that takes long to read holds up the others.
Measured 2026-12-29 on a shared Linux server (load 13 to 17, one run each), the development builds of main at a3e49216 and of this change: the CPU time of the service from the request to its answer, and how long another project's `issue list`, asked 60 ms later, took.

| Text | Before | The other's list | After | The other's list |
| --- | ---: | ---: | ---: | ---: |
| Search `a` in a document of `a a a`, 16 KB | 240 ms | 60 ms | 90 ms | 14 ms |
| The same, 32 KB | 260 ms | 175 ms | 60 ms | 5 ms |
| The same, 64 KB | 1,160 ms | 1,091 ms | 110 ms | 4 ms |
| The same, 256 KB | not measured | not measured | 290 ms | 133 ms |
| The same, 1,000 KB | not measured | not measured | 1,230 ms | 742 ms |
| Search `error` in a document of 1,000 headings | 80 ms | 6 ms | 30 ms | 4 ms |
| The same, 2,000 headings | 110 ms | 50 ms | 20 ms | 4 ms |
| The same, 4,000 headings | 380 ms | 311 ms | 20 ms | 4 ms |
| A note with 22 Windows line ends between two words | 260 ms | 183 ms | 30 ms | 4 ms |
| The same, 24 | 940 ms | 860 ms | 30 ms | 4 ms |
| The same, 26 | 3,620 ms | 3,545 ms | 20 ms | 5 ms |
| The same, 10,000 | not measured | not measured | 20 ms | 3 ms |

The system counts CPU time in steps of 10 ms, and the first search after a start costs some more.

- **A snippet's place** is found in one walk over the matches and the headings.
- **A long text's matches** are marked in pieces of 4 KB, in a table in memory ([how](../packages/store/docs/data-folder.md#the-search-index-indexsqlite)): SQLite's `highlight()` copies the whole text again for every match.
- **A pattern reads each character in one way only.** One that can read a line end or a blank in two ways tries every mix of them.

### Long lists

A project keeps its Done issues, so its page used to get slower with every issue finished: it drew every row, and drew them all again when an issue opened, the selection moved or a filter changed.
Measured 2026-12-25 and 2026-12-26 on the same machine (load 0.3 to 1.3), the release bundles of main at 450a462a and of this change, 15 runs each: the time shown, p50 / p95, with every issue kept (800, 720 Done) and, after the change, with the 80 open ones alone.

| Shown | Before | After | After, open ones alone |
| --- | ---: | ---: | ---: |
| Load the page, list | 600 / 694 ms | 247 / 268 ms | 197 / 204 ms |
| Open an issue, list | 322 / 351 ms | 50 / 55 ms | 38 / 46 ms |
| Filter by a milestone, list | 129 / 148 ms | 64 / 69 ms | 27 / 32 ms |
| Clear the filter, list | 280 / 356 ms | 36 / 40 ms | 32 / 39 ms |
| Load the page, board | 544 / 567 ms | 245 / 281 ms | 196 / 212 ms |
| Open an issue, board | 156 / 164 ms | 58 / 68 ms | 35 / 47 ms |
| Filter by a milestone, board | 91 / 97 ms | 64 / 69 ms | 25 / 33 ms |
| Clear the filter, board | 223 / 271 ms | 39 / 44 ms | 33 / 38 ms |

The main thread's busy time until the page is still, p50, with every issue: on the list 762 to 339 ms (load), 470 to 175 (open), 226 to 105 (filter) and 518 to 187 (clear); on the board 643 to 520, 330 to 264, 161 to 120 and 438 to 319.

What changed ([how it works](../apps/web/docs/structure.md#long-lists)):

- **One date formatter.** Each row made its own for the time in its tooltip: 30 to 90 ms of every render of 800 rows.
- **Only the rows that change render.**
- **The rows in view come first,** the rest in steps after that frame. All 800 are in the page 0.2 s (list) to 0.3 s (board) after the first ones show, and 0.6 to 1 s with the processor slowed four times: until then the browser's find in page doesn't find the last of them.
- **The browser skips the list's rows out of view** (`content-visibility`). On the board, whose cards vary in height, this put the card the End key goes to partly out of view, so the board doesn't use it.
- **Rows added out of view don't fade in.** Fading them kept the main thread busy for 1.4 s on the board, against 0.4 s without.

What still grows with the Done issues:

- **The load,** by about 50 ms. About 30 ms is the service answering with 651 kB where the open issues are 66 kB; from the answer to the first rows both take 58 ms. A smaller answer needs a change to the API.
- **The filter,** by about 40 ms: most of it is the browser and React taking some 630 rows out of the page. Drawing the filter's result in steps didn't make it sooner.
- **Opening an issue,** by 12 ms on the list and 23 ms on the board.

### Home and the first page

Home reads every project, so it slowed with each issue finished anywhere, and every other page paid part of it: the sidebar's inbox count read every issue of every project before the page's own reads got their turn.
Measured 2026-12-26 on the same machine (load 0.1 to 1.7), the release bundles of main at 2e51b834 and of this change, one after the other: the time shown, p50 / p95, 15 runs warm and 5 after a start.

| Shown | Before | After | After, open ones alone |
| --- | ---: | ---: | ---: |
| Home | 408 / 436 ms | 225 / 239 ms | 183 / 202 ms |
| Home, the first page after a start | 480 / 486 ms | 283 / 287 ms | 216 / 232 ms |
| A project of ten issues | 221 / 231 ms | 184 / 198 ms | 180 / 188 ms |
| The same, the first page after a start | 258 / 270 ms | 218 / 227 ms | 201 / 209 ms |

Home's answers went from 1,533 to 249 kB. In the same runs, on the full fixture of 10,000 issues, a long project's list went from 418 to 275 ms and its board from 430 to 286 ms, by the inbox count alone.

What changed:

- **Home asks one read a project** (`projectHome`), of the open work and the last changes, where it asked three and got every Done issue ([how it works](../apps/web/docs/structure.md#home)).
- **The inbox count reads the requests' own issues,** not all of them.
- **An execution file is parsed and checked once** while its bytes are the same, as an issue file is ([ADR 0006](adr/0006-watching-project-files.md#2026-12-26-an-execution-files-parse-and-view-are-kept-too-ship-4102)).

**What still grows with the Done issues:** Home, by about 40 ms (67 ms just after a start), more than the runs vary.
About 30 ms of it is the service, which still reads every issue file to know which are open, and compares them with each other. An index of what is open could save it, but a read answers from the files, never from the index.

**Opening a project from Home.** Home no longer has the project's list, so the list is read when its link is hovered or focused. From the click on an issue of a project of 800 to its list and the issue shown, 15 runs, p50 / p95:

| The pointer was over the link | Before | After |
| --- | ---: | ---: |
| Not before the click, as with a finger | 68 / 72 ms | 120 / 132 ms |
| 100 ms before it | 70 / 74 ms | 68 / 78 ms |
| 250 ms before it | 67 / 79 ms | 70 / 77 ms |

#### Over the network

With the network setting on, another machine's answers are compressed ([how](../packages/service/docs/http-api.md#on-the-local-network)). Chrome with its network slowed, 7 runs each, p50, before and after everything above:

| Shown, over the network | Home, before | After | A project of ten issues, before | After |
| --- | ---: | ---: | ---: | ---: |
| 50 Mbit/s, 5 ms away | 665 ms | 282 ms | 390 ms | 250 ms |
| 10 Mbit/s, 40 ms away | 3,080 ms | 1,171 ms | 1,263 ms | 714 ms |

Home's answers are 57 kB on the wire, from 1,531.
Over loopback nothing is compressed: it would only cost time.

#### Memory with executions

The fixture above has no executions, so its memory shows none of their cache: 310 MB idle and 474 MB at the peak before, 294 and 373 MB after, both within the budgets (one run each, and such runs differ by tens of MB).
The kept executions of Home's two long projects, 1,020 files of 4.2 MB, take 13.6 MB of heap with their views. The cache counts 16 MB for them, a little over, and holds 32 MiB at most.

#### Proposed budgets

A proposal of 2026-12-26 for the maintainers to agree: nothing fails on them, and the benchmark doesn't judge them. For the project of 800 issues on this machine, p95 of the time shown, on the list and the board:

| What | Measured, the slower of the two | Proposed budget |
| --- | ---: | ---: |
| Load the page | 281 ms | 400 ms |
| Open an issue | 68 ms | 100 ms |
| Apply a milestone filter | 69 ms | 100 ms |
| Clear it | 44 ms | 100 ms |

About 100 ms is where an answer still feels immediate.

And for Home over the benchmark's five projects, with every Done issue, warm: 239 ms measured at p95, 400 ms proposed.

None of them has been measured on a Mac.

### What misses

Each is a task of its own, with these measurements.

- **A workspace search through the CLI:** met in this run at 166 / 176 ms, but 187 / 203 ms in the run before (211 / 225 ms before the compile cache): close to the budget at p95. 64 / 71 ms of it is at the service, the rest the process start.
- **The board:** met by about 0.9 s since the start's turns; the page still reads all 1,000 issues, a 739 KB list, though it draws the rows in view first ([long lists](#long-lists)).

## The web app's first load

The entry chunk holds the frame: React, the router, the query cache, Base UI, the sidebar, the command palette and the status bar.
Every screen, and the open issue with the Markdown renderer it draws the body with, is a chunk of its own (`apps/web/src/lazy.ts`).
Each route's loader fetches its view's chunk, so the router shows the frame and the view together, and hovering a link fetches it ahead.
Once the first view is up and the browser is idle, the app fetches every screen's chunk, so moving to another view later doesn't wait for one.
The document editor (CodeMirror) and the diagram renderer (mermaid) load only when a page needs them.

| | Before (0.11.0-pre.6) | After |
| --- | ---: | ---: |
| First load (the entry chunk) | 1,158.5 kB | 679.5 kB |
| A project's board (the entry, the issues screen and the chunks it imports) | 1,158.5 kB | 751.5 kB |

`apps/web/vite.config.ts` fails `vite build`, so `pnpm check`, when the entry and the chunks it imports statically are over 900 kB, naming each chunk and its size.
When it fails, load what the first view doesn't need on demand with `lazyScreen`, or with `import()` as the editor and the diagram renderer do.
