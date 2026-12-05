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

Measured 2026-12-05 on the maintainers' home server: Intel Core i7-12700H (20 threads), 15 GiB, Linux 7.3, Node 26.13.1, the release bundle of 0.11.0-pre.6 with the changes below, load average 0.1 at the start and 1.9 at the end; the full fixture, 50 runs at the service and 20 through the CLI, in a project of 1,000 issues.

| Measure | At the service, p50 / p95 | Through the CLI, p50 / p95 | Budget |
| --- | ---: | ---: | --- |
| Search: one word, in a project | 19 / 22 ms | 152 / 155 ms | Met |
| Search: two words, a phrase, word start, an ID, a word and a filter | 8 to 19 / 10 to 27 ms | 140 to 152 / 145 to 164 ms | Met |
| Search: one word, across the workspace | 65 / 73 ms | 196 / 209 ms | Met at the service; p50 only through the CLI |
| issue show | 11 / 13 ms | 143 / 146 ms | Met |
| issue list, first page of 50 | 98 / 121 ms | 233 / 248 ms | Met at the service; missed through the CLI ([below](#what-misses)) |
| issue list, whole project | 105 / 125 ms | 241 / 261 ms | The same |
| issue create | 212 / 240 ms | 346 / 369 ms | Missed ([below](#what-misses)) |
| issue edit (title) | 117 / 151 ms | 246 / 269 ms | Met at the service; missed through the CLI |
| issue move (status) | 114 / 149 ms | 245 / 268 ms | The same |
| `shipfr --version`, the process start alone | | 121 / 134 ms | |

| Start | Cold (no index) | Warm | Budget |
| --- | ---: | ---: | --- |
| `shipfr service start` | 1,499 ms | 1,464 ms | |
| `shipfr open --no-browser`, the first after the start | 1,186 ms | 1,268 ms | |
| The page: sign-in link to issue rows | 837 ms | 926 ms | |
| A useful board from a stopped service | 3,622 ms | 3,713 ms | Missed ([below](#what-misses)) |
| The board again, service running | 862 ms | 886 ms | |
| The first search in a project, then across the workspace | 292 ms, 2,158 ms (builds the index) | 162 ms, 69 ms | |

| Service memory (RSS) | |
| --- | ---: |
| Idle, after a cold start and the board | 413 MB |
| Peak during the operations | 413 MB |
| After every operation | 366 MB |

### Fixed with the benchmark

A search ranked its matches by how linked each is, and two of those counts made SQLite walk every entry of the project for each match.
A `CROSS JOIN` in `packages/store/src/index-store.ts` now starts them at the link's own index: the ranking query of a one-word workspace search went from 398 ms to 6 ms, and in one project from 42 ms to 3 ms, with the same answer.
At the service a workspace search went from about 480 ms to 64 ms.

### What misses

Each is a task of its own, with these measurements.

- **Issue reads:** every list, create, edit, move and milestone list reads and parses every issue file of the project, so a page of 50 costs as much as the whole list, and create misses at the service. Through the CLI the process start adds about 130 ms, which leaves too little for the rest.
- **The board:** the service writes its record only after the watcher has read and parsed every file, a request just after the start waits about 0.8 s behind the watcher's first check, and the page renders all 1,000 rows from a 739 KB list.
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
