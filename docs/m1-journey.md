# The M1 journey, offline

The doc-1 M1 journey as one run on a packaged build with the network off: two projects, an issue created and edited from the CLI and read and updated over MCP, both projects in one browser, an existing doc mounted, rendered and linked, two agents racing for a claim, a stale update, a write cut short and recovered, an index rebuild that keeps content and ownership, an agent held at Review until it checks its acceptance criteria, two launchers racing for one issue where the loser makes no worktree, and an agent under a profile that starts, reports, hands off, reconnects and submits for review. It takes about 45 minutes. The MCP parts are scripted agents in the journey helper, `apps/shipfr/scripts/journey.ts`, so no model and no network are needed (decision-33).

`pnpm release:smoke` runs the same CLI, service, MCP and sign-in checks and the helper on every release, with outbound network denied ([releasing](releasing.md)); this page is the run a person does and watches.

## What you need

- A Mac with Node 26.13.1 or later and Google Chrome.
- The release tarball and its `.sha256`, and a checkout of this repo at the release's tag (for the helper and the Atlas fixture).

## Steps

Each step lists what to do, what you should see, and about how long it takes. Commands run in one terminal, in the order given.

### 1. Before going offline (5 min)

```bash
cd "$(mktemp -d)" && export DL=$PWD
gh release download v0.8.0-pre.1 --repo oneneural/shipfr --pattern 'shipfr-*'
shasum -a 256 -c shipfr-0.8.0-pre.1.tgz.sha256
git -C <checkout> switch --detach v0.8.0-pre.1
```

Expect `shipfr-0.8.0-pre.1.tgz: OK`. Quit apps you don't need, so nothing else reaches for the network during the run.

### 2. Turn the network off and show it is off (2 min)

Turn Wi-Fi off and unplug any Ethernet cable or dock. Then:

```bash
route -n get default                 # route: writing to routing socket: not in table
curl -sS -m 5 https://example.com    # curl: (6) Could not resolve host: example.com
```

Expect both errors: no default route, no name resolution. The helper repeats the check in step 8 (a connection to 192.0.2.1 fails at once with `ENETUNREACH`). For a stricter run, start the terminal's shell inside the same sandbox as the smoke test, which denies every outbound connection but loopback (the browser stays outside it, covered by Wi-Fi off and step 7's Network panel):

```bash
sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' zsh -i
```

The helper then reports `EPERM` instead.

### 3. A fresh temporary HOME and an offline install (3 min)

```bash
export J="$(mktemp -d)"
export HOME="$J/home" SHIPFR_HOME="$J/data" PATH="$J/prefix/bin:$PATH"
mkdir -p "$HOME"
npm install --global --prefix "$J/prefix" --cache "$J/npm-cache" --offline --no-audit --no-fund "$DL/shipfr-0.8.0-pre.1.tgz"
shipfr --version
```

Expect `added 1 package` and `0.8.0-pre.1`. Nothing outside `$J` is written from here on.

### 4. Two projects (3 min)

```bash
mkdir -p ~/dev && cp -R <checkout>/apps/shipfr/test/fixtures/atlas ~/dev/atlas
cd ~/dev/atlas && shipfr project add
mkdir -p ~/dev/studio && cd ~/dev/studio && shipfr project add --init --key STU --name Studio
shipfr project list
```

Expect `Registered ATL  Atlas`, then `Created .../studio/.shipfr/project.md and registered STU  Studio`, and the list showing ATL with 5 issues and STU with 0.

### 5. An issue created and edited from the CLI (5 min)

```bash
cd ~/dev/atlas
shipfr issue create --title "Pack the bags" --priority high --labels trip
shipfr issue edit ATL-44 --status in_progress --assignee dana
shipfr issue show ATL-44
cat .shipfr/issues/ATL-44-pack-the-bags.md
```

Expect `Created ATL-44  Pack the bags`, then `Status  To Do -> In Progress` and `Assignee  (none) -> dana`, and `issue show` with both. The file is plain Markdown with YAML frontmatter.

### 6. An existing doc mounted, linked and searched (5 min)

```bash
mkdir -p docs && printf '# Trip guide\n\nHow we plan a trip: the sign-in, the dates and the packing list.\n\n![map](https://example.com/map.png) More at [the site](https://example.com/trips).\n' > docs/guide.md
shipfr doc mount docs
shipfr doc list
shipfr issue edit ATL-44 --add-doc docs/guide.md
shipfr doc show docs/guide.md
shipfr search packing
shipfr index status
```

Expect `Mounted docs as docs`, `docs/guide.md  Trip guide`, `Documents  (none) -> docs/guide.md`, `doc show` with `Linked issues  ATL-44  Pack the bags  (In Progress)` and the body as written, `search` finding `docs/guide.md`, and `index status` with ATL `fresh`. `docs/guide.md` is unchanged: ShipFR reads docs where they are.

### 7. Both projects in one browser (8 min)

```bash
shipfr open
```

Expect the service to start (`Started the ShipFR service at http://127.0.0.1:<port>`) and Chrome to open on Atlas, signed in. Open DevTools on the Network panel before going further. Then:

- Atlas lists its issues by status, ATL-44 under In Progress. Open it: its properties, the linked doc, and the body.
- Switch to Studio in the sidebar, then back to Atlas: each shows its own issues.
- In the terminal, `shipfr issue edit ATL-44 --priority low`: the page shows Low within 2 s, without a reload.
- Press `/` and type `packing`: `docs/guide.md` comes first; type `ATL-44` and press Enter: the issue opens (`/search?q=...`).
- Open the docs (Docs under Atlas, `/projects/ATL/docs`), then `docs/guide.md` (`/projects/ATL/docs/docs/guide.md`): the rendered guide, its path, the image as a chip (not loaded) and ATL-44 under linked issues (SHIP-13.5).

Expect every request in the Network panel to go to `127.0.0.1:<port>`, and nothing for `example.com`.

### 8. Scripted agents: claims, a stale edit, a crash, an index rebuild, a workflow gate, a launch race and an agent's loop (5 min)

In the same terminal (it has `HOME`, `SHIPFR_HOME` and `PATH` from step 3):

```bash
node <checkout>/apps/shipfr/scripts/journey.ts
```

The helper makes its own project, JRN, with a mounted doc and three issues, starts two scripted MCP agents (`shipfr mcp start --actor agent-a` and `agent-b`), and runs seven steps (the last two in projects of their own):

| Step | What happens | Expect |
| --- | --- | --- |
| Claim race | Both agents claim JRN-1 at the same moment, 10 rounds; the winner releases it each time | `10 of 10 rounds: one owner and one conflict.claim_held naming it` |
| Stale edit | Both read JRN-2; agent-b changes it; agent-a's edit with the revision it read | agent-a gets `conflict.stale_revision` and the file is unchanged |
| Crash recovery | agent-a makes 12 keyed edits to JRN-3; the service is killed (SIGKILL) the moment its temporary file appears, in the middle of a write | agent-a's MCP server starts the service again and resends the call with its key; all 12 applied once, the file valid, no temporary file; agent-b's claim ended with reason `reset`, since ShipFR recovered the write |
| Index rebuild | With JRN-1 claimed by agent-b, `index.sqlite` is deleted and `shipfr index rebuild` run | the same search hits, the doc still linked from JRN-1, JRN-1 still claimed by agent-b, no project file changed |
| Workflow gates | agent-b releases JRN-1; `shipfr workflow use software --map todo=ready`; agent-a adds two acceptance criteria to JRN-3 (`issue_criteria`), claims it and moves it to In Progress, then asks to move it to Review | the move, and the same move with `check: true`, are `workflow.transition_refused` with AC-1 and AC-2 as the reasons; agent-b's tick under agent-a's claim is `conflict.claim_held`; the file is unchanged; after agent-a checks both, the move writes only `status: review` |
| Launch race | A second project, LCH, in a new Git repository under `HOME`, on the software preset with one Ready issue, LCH-1. A third agent, agent-c, moves LCH-1 to In Progress without a claim; then `launcher-1` and `launcher-2` run the [launch recipe](../packages/mcp/docs/launch-recipe.md) at once: `issue_next` with `claim: true`, and a worktree and the move to In Progress only for the one that got the issue | agent-c's move is `workflow.transition_refused` with the one reason `claim`, the file unchanged; one launcher gets LCH-1, makes its worktree and moves it to In Progress; the other gets `ready.none` and exits; `git worktree list` shows the repository and the winner's worktree only |
| Agent loop | A third project, AGT, on the software preset with one Ready issue, AGT-1, and two agent profiles made with `shipfr agent add`. Session 1 (`shipfr mcp start --agent <profile>`) calls `issue_next` with `claim` and `start`, moves AGT-1 to In Progress, posts a progress report (`execution_progress`) and a handoff (`execution_handoff`), and closes; a session under the other profile calls `execution_resume AGT-1-e1`; session 2, under the first profile, finds the handle with `execution_list`, resumes it and calls `issue_submit` | session 1 opens `AGT-1-e1` and each write names the profile and session in `meta.attribution`; after the close the claim stays, its execution live, and stderr says so; the other profile gets `execution.wrong_agent` and nothing is written; the resume gives the claim at generation 2 and the handoff's next step; the submit moves AGT-1 to Review, ends `AGT-1-e1` as `submitted` and releases the claim; `shipfr execution show AGT-1-e1` lists Progress, Handoff, Resumed and Submitted. The profiles are removed at the end |

It prints a Markdown block ending in `PASS: 7 of 7 steps` (about 15 s; this page at an earlier tag describes that tag's helper and its steps). Paste it to the coordinator as it is.

### 9. The helper's results in the browser (3 min)

`shipfr open` again (the helper's crash step restarted the service, so the browser's session ended). Open Journey (JRN): the list shows the software preset's states, JRN-3 is titled `Loop write 12 of 12` and is in Review with its acceptance criteria 2/2, JRN-2 is In Progress, and JRN-1 is Ready with the linked doc. Launch (LCH) has LCH-1 In Progress, moved by the winning launcher, whose claim ended with its session. Loop (AGT) has AGT-1 in Review, with no claim.

### 10. Clean up (2 min)

```bash
shipfr service stop
exit                       # the sandboxed shell, if you used one
rm -rf "$J" "$DL"
```

Turn Wi-Fi back on. Nothing was written outside `$J`.

## Recording the run

The coordinator records on SHIP-13: the date, the version, how the network was off (step 2's two errors, and `ENETUNREACH` or `EPERM` from the helper), each step passed or not with anything that differed, the helper's block, and the time taken.
