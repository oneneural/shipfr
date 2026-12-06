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
| Service memory | No budget yet: recorded idle and loaded | Resident memory of the service process |
| The web app's first load | 900 kB of JavaScript, minified | The entry chunk and every chunk it imports statically; the build fails past it |

Correctness and the user's bytes come first: no budget is met by skipping a check, a revision or a write's journal.

## The fixture

`pnpm bench:fixture` writes the brief's workspace into a new temporary HOME and prints the `HOME` and `SHIPFR_HOME` to export:

- 10 projects (`ATL`, `BOR`, `CED` and on), 1,000 issues and 100 documents each: 10,000 issues and 1,000 documents, 11,010 files, about 16 MB;
- issues with statuses, priorities, assignees, labels, `blocked_by` and linked documents in realistic shares, and bodies of one to four paragraphs, some with a task list;
- documents in folders under a `docs` mount, some naming an issue.

Everything comes from a seed (148 by default; `--seed`), with fixed timestamps, so the same seed and sizes give the same bytes. The fixture prints a SHA-256 over every file to show it: seed 148 at full size is `23e2e1c0ab84bd52…`.
`--projects`, `--issues` and `--docs` scale it down for a quick run. The words come from a vocabulary of about 400, so every word matches a fifth of the workspace: searches here match more than most real ones do.

## Running the benchmark

```bash
pnpm build && pnpm build:web
pnpm release:pack     # optional: stages the bundle a person installs, which the benchmark then measures
pnpm bench            # node apps/shipfr/scripts/bench.ts [--runs 50] [--cli-runs 20] [--port 4500] [--json] [--keep]
```

It writes the fixture, then, with its own service on `--port` (or the next free port):

1. **Cold start:** with no search index, starts the service, makes a sign-in link with `shipfr open`, and opens the board in the installed Google Chrome (playwright-core, a new profile each time) until the first issue rows show; then the first search in a project and across the workspace, which bring the index up to date.
2. **At the service:** each search and operation `--runs` times over HTTP with the token, after a warm-up, in the first project: p50, p95 and max.
3. **Through the CLI:** the same, `--cli-runs` times each, as `shipfr ... --json` processes reaching the running service; and `shipfr --version`, the cost of starting the process with no work.
4. **Memory:** the service's resident memory idle (after the cold start and the board), at its peak during the operations, and after them.
5. **Warm start:** the same as the cold start, keeping the index.

It prints a Markdown report with the binary, CPU, memory, OS, Node, the load average before and after, and the fixture's digest; `--json` prints the samples instead.
It measures the release bundle `pnpm release:pack` staged (`apps/shipfr/release/package/dist/bin.js`) when there is one, else the tsc build, which starts slower; `--bin` names another.
Run it on a quiet machine: a load average above the number of cores makes every number worse, and the report shows the load so a reader can tell.

## Results

Measured 2026-12-06 on the maintainers' home server: Intel Core i7-12700H (20 threads), 15 GiB, Linux 7.3, Node 26.13.1, the release bundle of 0.11.0-pre.7 with the issue reads [below](#issue-reads), load average 3.1 at the start and 2.2 at the end (2.2 to 3.0 while it ran; the 5-minute average 20 to 16, from other work on the machine); the full fixture, 50 runs at the service and 20 through the CLI, in a project of 1,000 issues.

| Measure | At the service, p50 / p95 | Through the CLI, p50 / p95 | Budget |
| --- | ---: | ---: | --- |
| Search: one word, in a project | 18 / 21 ms | 158 / 167 ms | Met |
| Search: two words, a phrase, word start, an ID, a word and a filter | 8 to 19 / 10 to 25 ms | 142 to 165 / 151 to 195 ms | Met |
| Search: one word, across the workspace | 63 / 71 ms | 211 / 225 ms | Met at the service; missed through the CLI |
| issue show | 11 / 15 ms | 154 / 173 ms | Met |
| issue list, first page of 50 | 15 / 22 ms | 151 / 154 ms | Met |
| issue list, whole project | 19 / 27 ms | 159 / 167 ms | Met |
| issue create | 38 / 49 ms | 174 / 207 ms | Met at the service; p50 only through the CLI ([below](#what-misses)) |
| issue edit (title) | 24 / 35 ms | 161 / 177 ms | Met |
| issue move (status) | 27 / 47 ms | 164 / 173 ms | Met |
| `shipfr --version`, the process start alone | | 131 / 154 ms | |

| Start | Cold (no index) | Warm | Budget |
| --- | ---: | ---: | --- |
| `shipfr service start` | 1,214 ms | 1,599 ms | |
| `shipfr open --no-browser`, the first after the start | 491 ms | 164 ms | |
| The page: sign-in link to issue rows | 669 ms | 739 ms | |
| A useful board from a stopped service | 2,451 ms | 2,558 ms | Met |
| The board again, service running | 602 ms | 640 ms | |
| The first search in a project, then across the workspace | 165 ms, 1,404 ms (builds the index) | 158 ms, 68 ms | |

| Service memory (RSS) | |
| --- | ---: |
| Idle, after a cold start and the board | 298 MB |
| Peak during the operations | 426 MB |
| After every operation | 267 MB |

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

### What misses

Each is a task of its own, with these measurements.

- **issue create through the CLI:** p50 174 ms, p95 207 ms (203 ms in another run at load 2.5 to 4.7). The process start alone is 131 / 154 ms of it, and create reads the project twice at the service (for the next ID, then to check the new file against the rest), 38 / 49 ms. What is left of each read is reading and hashing every file (about 7 ms for 1,300 files) and the checks across files. Node's compile cache (`module.enableCompileCache()`) took the bundle's start from 121 to 86 ms (p95 125 to 92 ms) on the same machine, which would bring create well under 200 ms.
- **A workspace search through the CLI:** 211 / 225 ms; 63 / 71 ms of it at the service, the rest the process start.
- **The board:** met in these runs, by less than 0.5 s; the page still renders all 1,000 rows from a 739 KB list.
- **Memory:** no budget yet; the maintainers set one from these numbers.

## The web app's first load

The entry chunk holds the frame: React, the router, the query cache, Base UI, the sidebar, the command palette and the status bar.
Every screen, and the open issue with the Markdown renderer it draws the body with, is a chunk of its own (`apps/web/src/lazy.ts`).
Each route's loader fetches its view's chunk, so the router shows the frame and the view together, and hovering a link fetches it ahead.
Once the first view is up and the browser is idle, the app fetches every screen's chunk, so moving to another view later doesn't wait for one.
The source editor (CodeMirror) and the diagram renderer (mermaid) load only when a page needs them.

| | Before (0.11.0-pre.6) | After |
| --- | ---: | ---: |
| First load (the entry chunk) | 1,158.5 kB | 679.5 kB |
| A project's board (the entry, the issues screen and the chunks it imports) | 1,158.5 kB | 751.5 kB |

`apps/web/vite.config.ts` fails `vite build`, so `pnpm check`, when the entry and the chunks it imports statically are over 900 kB, naming each chunk and its size.
When it fails, load what the first view doesn't need on demand with `lazyScreen`, or with `import()` as the editor and the diagram renderer do.
