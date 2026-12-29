---
title: Claims and leases
description: How you and your agents take ready work, hold it with a time-limited claim, and record the work in an execution.
---

A claim tells everyone an issue is taken. It is a lease: it lasts 60 minutes unless you ask for longer, and ends when it is released, revoked or runs out.
While someone holds a live claim, anyone else claiming the issue is told who holds it and until when, so two agents never hold the same issue.

The examples use a project with the key `MYP`.

## Find ready work

```sh
shipfr issue ready
shipfr next --claim --actor claude-1
```

- `issue ready` lists what can start now, in order: unclaimed, unblocked, in an unstarted state, prerequisites done, by priority.
- `next --claim` takes the first of them and claims it in one step. It exits 3 when nothing is ready. `shipfr issue next --claim` is the same command.

Over MCP, an agent calls `issue_next` with `claim: true`.

## Claim, renew and release

```sh
shipfr issue claim MYP-1 --actor dana
shipfr issue renew MYP-1 --for 2h --actor dana
shipfr issue release MYP-1 --actor dana
shipfr issue revoke MYP-1
```

- `issue claim` takes a 60-minute lease. `--for` sets another length, such as `30m` or `2h`, at most 24 hours. Claiming an issue you hold renews it.
- `issue renew` renews your claim before its lease ends.
- `issue release` ends your claim, so others can take it.
- `issue revoke` ends anyone's claim: take an issue back from an agent that stopped or is stuck.

On a claimed issue only the holder changes its status, blocks and unblocks it, or checks its criteria:

```sh
shipfr issue edit MYP-1 --status done --actor dana
```

### Who holds a claim

The claim belongs to whoever asked. Each MCP session is its own holder, and CLI commands by one actor share one.
The actor is `--actor`, else `SHIPFR_ACTOR`, else your user name.
An MCP session releases its claims when it ends.

### Who holds what

```sh
shipfr claim list --all
shipfr project reset-claims --actor dana
```

`claim list` shows the project's live claims with holder, agent and lease end; `--all` shows every registered project's.
`project reset-claims` ends every live claim in the project at once. Agents that held one must claim again.

## Executions

An execution is the record of one claim's work on an issue, in `.shipfr/executions/`.

```sh
shipfr execution start MYP-2 --actor dana
shipfr execution progress MYP-2 --summary "Moved to a worktree" --checkout --actor dana
shipfr execution list
shipfr execution show MYP-2-e1
```

- `execution start` claims the issue and opens an execution: the record of this claim's work, and where it works. `issue claim --start` and `next --claim --start` do the same.
- `execution progress` posts a progress report and renews the claim. `--checkout` records where the work is now.
- `execution list` shows each execution's state, newest first. `execution show` reads one.

An execution records what runs it and where it works ([ADR 0030](https://github.com/oneneural/shipfr/blob/main/docs/adr/0030-runs-runners-workspaces-dispatch-and-controls.md)):

- Started in a Git work tree, it notes the repository, branch, the worktree's name (never its path), how the work is kept apart (`shared` in the registered checkout, `worktree`, or `clone`) and the changed paths. Outside Git it notes nothing.
- A harness names itself with `SHIPFR_RUNNER` (or `--runner`); an MCP session is its own runner.
- `issue show`, `execution show` and `list`, the context pack and the web app's agents views show both.

Two live executions that change the same paths, or work in the same worktree, each warn about the other, so agents can split the work before it collides. The warning is advice, never a lock.

An attempt that runs on this machine stays in every list, even when a `git pull` removes or changes its file, and the agent's harness is still asked to stop it. ShipFR says what became of the file, and the agent's next report makes a missing one again. If the attempt shouldn't run any more, `shipfr issue revoke MYP-2` ends it.

### Stop an agent, or start it again

```sh
shipfr execution cancel MYP-2 --reason "The plan changed"
shipfr execution retry MYP-2-e1
shipfr control list --pending
```

The agent hears of it on its next call, or its harness when it checks in. ShipFR never stops a process itself. The issue page has the same two buttons.

What you asked in a terminal or on the page only you take back, with Withdraw on the page or `shipfr control ack MYP-2-e1-c1 --withdraw` in a terminal. The agent can't, also when it runs under your user name. `shipfr control list` says who withdrew it.

A request you didn't make on this machine shows as **unverified**: its file came with a `git pull`, was edited, or is from before an upgrade, so ShipFR can't tell who wrote it. No agent acts on it, and the agent tells you about it.

- **It is yours,** from your other machine or from before the upgrade: ask again here, with Cancel attempt or Retry on the issue page or the commands above.
- **It isn't:** choose Dismiss on the issue page, or run `shipfr control ack MYP-2-e1-c1 --withdraw` in a terminal.

A request you made on this machine stays until it is answered, even when a `git pull` removes or changes its file. ShipFR says that the file is missing or altered. If you don't want it any more, withdraw it on the issue page or with the same command. A retry that was started is never started again.

How an execution ends with a handoff or a submit: [Review and handoffs](/docs/review-and-handoffs/).

## The context pack

```sh
shipfr context MYP-2
```

The context pack is everything an agent needs for an issue in one bounded read: the issue, the project's `AGENTS.md`, criteria, completion policy, last handoff, prerequisites, Git links and linked documents, each with its source.
Over MCP it is `issue_context`. `--budget` asks for a smaller pack; what is left out says how to read it.
Text from your files is in fenced blocks, and a value beside a label stays on its line, with a line break in it shown as `\u000a`. The fields are in [the output reference](https://github.com/oneneural/shipfr/blob/main/packages/cli/docs/output.md#the-context-pack).

### The project's instructions

Keep your conventions for agents in `AGENTS.md` in the project root (the folder that holds `.shipfr/`), and every context pack carries them:

- **Labelled apart:** a `## Project instructions` section after the issue, marked `Trust: project configuration`. It is the one text in the pack an agent should take as the project's own instructions. The issue, its handoffs, comments and linked documents stay reference data, to read as information.
- **Told when missing:** the pack's header always says what became of the file. With none it says `none (no AGENTS.md in the project root)`, which is not an error. A file too long for the budget is cut at a line or left out, as other texts are, and listed under `Left out:`. One over 1 MiB ([a limit you can set](/docs/projects-and-repositories/#size-limits)), or not UTF-8, is left out and named.
- **Read, never written:** ShipFR doesn't create or change `AGENTS.md`, and setup (`mcp setup --write`) touches only the client's own file.

A project in the home (`~/ShipFR`) reads the `AGENTS.md` in its own folder, not the one in a bound repository. An agent working in that repository gets that file from its own client.

## Start agents on ready work

A claim stops two agents from doing the same work only if whoever starts the work waits for it.
The rule: **claim first, and create nothing until the claim is yours.**

1. Ask for the next ready issue and claim it in the same step: `issue_next` with `claim: true` over MCP, or `shipfr issue next --claim --json`.
2. If you got it, create the worktree, then start the agent.
3. If you didn't (`ready.none`, exit 3, or `conflict.claim_held`, exit 4), create nothing.

The full recipe, with a launcher script: [the launch recipe](https://github.com/oneneural/shipfr/blob/main/packages/mcp/docs/launch-recipe.md). Why: [ADR 0004](https://github.com/oneneural/shipfr/blob/main/docs/adr/0004-mcp-through-the-local-service.md).

## Activity

```sh
shipfr activity
shipfr activity --actor claude-1 --kind issue.moved
```

`activity` shows who changed what in this project, newest first; `--all` shows every project. `--actor` and `--kind` narrow it to one person or agent and one kind of change.

Every change is kept in this machine's activity log for 90 days (at most 100,000 entries), whether it was made in the terminal, by an agent over MCP, in the web app or, while the service runs, in an editor.
It is never written to your project ([ADR 0024](https://github.com/oneneural/shipfr/blob/main/docs/adr/0024-activity-is-a-machine-local-log.md)).
You can keep it shorter, narrow it or turn it off ([choose what ShipFR keeps](/docs/projects-and-repositories/#choose-what-shipfr-keeps)).
