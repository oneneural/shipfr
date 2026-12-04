# The M2 journey, offline

doc-1's M2 done-when as one run on a packaged build with the network off: from a fresh install, a project whose workflow has acceptance criteria and a Definition of Done, an agent client set up and checked in one step (the preflight shows the project, the protocol and the tools), and agents under named profiles that ask for ready work, claim one issue, get its context pack, move it through the workflow, post progress, hand off, reconnect, check every criterion and submit it for review, while a second agent racing for the same issue is refused before it starts any work. Then the same loop in a project without Git, on a machine path with no `git`. It takes about 35 minutes. The agents are scripted in the journey helper, `apps/shipfr/scripts/journey.ts`, so no model and no network are needed (decision-33); the run with the real Claude Code and Codex is M2.1's (decision-36).

`pnpm release:smoke` runs the helper both ways on every release, with outbound network denied ([releasing](releasing.md)); this page is the run a person does and watches. [The M1 journey](m1-journey.md) covers the rest of the product the same way.

## What you need

- A Mac with Node 26.13.1 or later and Google Chrome.
- The release tarball and its `.sha256`, and a checkout of this repo at the release's tag (for the helper).

## Steps

Each step lists what to do, what you should see, and about how long it takes. Commands run in one terminal, in the order given.

### 1. Before going offline (5 min)

```bash
cd "$(mktemp -d)" && export DL=$PWD
gh release download v0.11.0-pre.4 --repo oneneural/shipfr --pattern 'shipfr-*'
shasum -a 256 -c shipfr-0.11.0-pre.4.tgz.sha256
git -C <checkout> switch --detach v0.11.0-pre.4
```

Expect `shipfr-0.11.0-pre.4.tgz: OK`.

### 2. Turn the network off and show it is off (2 min)

Turn Wi-Fi off and unplug any Ethernet cable or dock. Then:

```bash
route -n get default                 # route: writing to routing socket: not in table
curl -sS -m 5 https://example.com    # curl: (6) Could not resolve host: example.com
```

Expect both errors. For a stricter run, start the shell inside the smoke test's sandbox, as [the M1 journey's step 2](m1-journey.md#2-turn-the-network-off-and-show-it-is-off-2-min) shows.

### 3. A fresh temporary HOME and an offline install (3 min)

```bash
export J="$(mktemp -d)"
export HOME="$J/home" SHIPFR_HOME="$J/data" PATH="$J/prefix/bin:$PATH"
mkdir -p "$HOME"
npm install --global --prefix "$J/prefix" --cache "$J/npm-cache" --offline --no-audit --no-fund "$DL/shipfr-0.11.0-pre.4.tgz"
shipfr --version
```

Expect `added 1 package` and `0.11.0-pre.4`. Nothing outside `$J` is written from here on.

### 4. A project ready for an agent (5 min)

A project with its own workflow file: the software preset's states with a Definition of Done ([ADR 0012](adr/0012-workflows-acceptance-criteria-and-blocks.md#workflow-files)), one Ready issue with two acceptance criteria, and an agent profile.

```bash
mkdir -p ~/dev/shop && cd ~/dev/shop && shipfr project add --init --key SHP --name Shop
mkdir -p .shipfr/workflows && cat > .shipfr/workflows/delivery.md <<'EOF'
---
schema_version: 1
name: "Shop delivery"
states:
  - { slug: triage, label: "Triage", category: backlog, next: [ready, canceled] }
  - { slug: ready, label: "Ready", category: unstarted, next: [in_progress, triage, canceled] }
  - { slug: in_progress, label: "In Progress", category: started, next: [review, ready, canceled], requires: [claim, prerequisites] }
  - { slug: review, label: "Review", category: review, next: [done, in_progress, canceled], requires: [acceptance_criteria, definition_of_done] }
  - { slug: done, label: "Done", category: done, next: [ready] }
  - { slug: canceled, label: "Canceled", category: canceled, next: [triage] }
definition_of_done:
  - "The checks pass"
  - "The docs the change affects are updated"
---
EOF
shipfr workflow use delivery.md
shipfr issue create --title "Add a coupon field" --status ready
shipfr issue ac add SHP-1 "A valid coupon lowers the total"
shipfr issue ac add SHP-1 "An expired coupon says so"
shipfr agent add builder
```

Expect `The project now uses delivery.md (Shop delivery)`, `Created SHP-1  Add a coupon field` with `Status  Ready` and `Body  5 lines` (the Definition of Done copied in as `DOD-1` and `DOD-2`), `Acceptance criteria  0/2 checked (self-reported)` after the second criterion, and `Added the agent profile builder`.

### 5. Connect a client and check it (5 min)

```bash
shipfr mcp setup claude-code
shipfr mcp setup claude-code --write
shipfr mcp doctor --client claude-code
```

Expect the first to print Claude Code's own command (`claude mcp add --scope project shipfr -- shipfr mcp start`), the file (`~/dev/shop/.mcp.json`, `no file yet`) and the entry it would add, writing nothing. The second adds it and prints the file. The doctor ends with `Ready: a client started here gets ShipFR's 39 tools for SHP over MCP 2025-11-25.`, every line `ok`: `shipfr` on PATH, the project `SHP (Shop)`, the service, `mcp start answered over protocol 2025-11-25 with 39 tools, for SHP` and the client's entry. Run it from another folder (`cd ~ && shipfr mcp doctor`) to see the actionable error: `scope.no_project` with the fix. [Connect a coding agent](mcp-setup.md) has every check.

### 6. The context pack (3 min)

```bash
cd ~/dev/shop && shipfr context SHP-1
```

Expect one Markdown pack: the size against its 49152-byte budget with an estimate of tokens labelled as one, the pack revision, `Left out: 0`; the issue with its source path, UID and revision; `Acceptance criteria: 0 of 2 checked` and `Definition of Done: 0 of 2 checked`; Completion with the workflow file's revision, `Submit: refused now` and the route to done (In Progress needing a claim, Review needing every criterion and Definition of Done item). Run it again: the same pack revision.

### 7. Scripted agents: the M2 loop (5 min)

In the same terminal (it has `HOME`, `SHIPFR_HOME` and `PATH` from step 3):

```bash
cd ~ && node <checkout>/apps/shipfr/scripts/journey.ts
```

The helper runs the M1 journey's six steps ([the M1 journey, step 8](m1-journey.md#8-scripted-agents-claims-a-stale-edit-a-crash-an-index-rebuild-a-workflow-gate-a-launch-race-and-an-agents-loop-5-min)) and then the M2 loop, in a project of its own (AGT) set up as in step 4, with two profiles:

| Part | What happens | Expect |
| --- | --- | --- |
| Preflight | `shipfr mcp doctor --json` in the project | the project AGT, MCP 2025-11-25, 39 tools with `issue_context`, no warning |
| Race | agent-d and agent-e, under two profiles, call `issue_next` with `claim` and `start` at the same moment | one gets AGT-1 and opens `AGT-1-e1`; the other gets `ready.none` (or `conflict.claim_held`), its move to In Progress is refused, the file is unchanged and no second execution exists |
| Start and context | the winner moves AGT-1 to In Progress and calls `issue_context` | the pack lists AC-1, AC-2, DOD-1 and DOD-2, 0 of 2 checked each, submit to Review not allowed; the same pack revision twice |
| Progress and handoff | `execution_progress`, `execution_handoff`, then a clean close | each write names the profile and session in `meta.attribution`; the claim stays, its execution live |
| Reconnect | the loser's profile calls `execution_resume AGT-1-e1`; a new session under the winner's profile finds the handle with `execution_list` and resumes it | `execution.wrong_agent`, nothing written; then the claim at generation 2 and the handoff in its context pack |
| Criteria and submit | `issue_submit`, then `issue_criteria` checking AC-1 and AC-2, then DOD-1 and DOD-2, then `issue_submit` again | the first submit is `workflow.transition_refused` with the four items as reasons, the file unchanged; the second moves AGT-1 to Review, ends `AGT-1-e1` as `submitted` and releases the claim; `shipfr execution show AGT-1-e1` lists Progress, Handoff, Resumed and Submitted |

It prints a Markdown block ending in `PASS: 7 of 7 steps` (about 15 s). Paste it to the coordinator as it is.

### 8. The same loop without Git (3 min)

A PATH with `node` and `shipfr` and no `git`, and a project outside any Git repository (the helper checks both first):

```bash
mkdir -p "$J/no-git" && ln -s "$(command -v node)" "$J/no-git/node"
cd ~ && PATH="$J/prefix/bin:$J/no-git" "$J/no-git/node" <checkout>/apps/shipfr/scripts/journey.ts --without-git
```

Expect the M2 loop's row to say `outside any Git repository, with no git on PATH` and the block to end in `PASS: 1 of 1 steps`. With `git` on PATH it fails at once, saying so.

### 9. The results in the browser (3 min)

```bash
shipfr open
```

Open Loop (AGT): AGT-1 is in Review, its acceptance criteria 2/2 and Definition of Done 2/2, with no claim; the second Loop project from step 8 (AGT2) is the same. Shop (SHP) has SHP-1 Ready with both lists 0/2. Every request in DevTools' Network panel goes to `127.0.0.1:<port>`.

### 10. Clean up (2 min)

```bash
shipfr service stop
rm -rf "$J" "$DL"
```

Turn Wi-Fi back on. Nothing was written outside `$J`.

## Recording the run

The coordinator records on SHIP-278: the date, the version, how the network was off, each step passed or not with anything that differed, both helper blocks, and the time taken.
