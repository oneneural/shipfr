# Launch recipe: claim before starting work

A claim stops two agents from doing the same work only if whoever starts the work waits for it.
The rule: **claim first, and create nothing until the claim is yours.** The claim comes with the issue, in one call, so two launchers asking at once get two different issues,
or one gets nothing ([ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md#next-and-next---claim)).

1. Ask for the next ready issue and claim it in the same step: `issue_next` with `claim: true` over MCP, or `shipfr issue next --claim --json`.
2. **Got it** (`ok: true`): create the worktree, then start the runner (the agent session that does the work). Move the issue to In Progress with the `revision` the answer gave.
3. **Didn't get it:** `ready.none` (nothing is ready; exit 3) or `conflict.claim_held` (someone else holds it; exit 4). Exit without creating a worktree or starting a runner. Any other error: stop and report it, also creating nothing.

`journey.ts` proves it:
two scripted launchers race for one Ready issue, the winner makes a worktree and moves the issue to In Progress, and the loser exits with no second worktree in `git worktree list` (the journey helper, `apps/shipfr/scripts/journey.ts`, run by `pnpm release:smoke` with the network denied).

## Who holds the claim

The claim belongs to whoever asked: each MCP session is its own holder, and CLI commands by one actor (`--actor`, else `SHIPFR_ACTOR`) share one ([claims](tools.md#claims)).
Under the software preset, moving to In Progress needs the mover's own live claim, so **the holder that claimed is the one that moves the issue.** Pick one of these:

- **The agent launches itself (MCP).** Start the agent in the project's checkout.
  Its first call is `issue_next` with `claim: true`; if it gets an issue, it runs `git worktree add` and works there in the same session, starting with `issue_move` to `in_progress`; if not, it ends.
  Every Git worktree of the project uses the same queue and claims ([worktrees](https://shipfr.dev/docs/projects-and-repositories/#work-from-git-worktrees)).
- **A launcher script (CLI).** The script claims for a named actor, and the runner it starts changes the status as that same actor. A runner that speaks MCP is a different holder and can't use the script's claim: give it the first option instead.

```bash
#!/bin/sh
# Claims the next ready issue as one actor; makes a worktree and starts a runner only when it got one.
export SHIPFR_ACTOR="runner-$$"
answer=$(shipfr issue next --claim --json) || exit 0   # ready.none (3) or conflict.claim_held (4): nothing made
id=$(printf '%s' "$answer" | jq -r '.data.issue.id')
git worktree add "../work-$id" -b "work/$id"
cd "../work-$id" || exit 1
shipfr issue move "$id" --to in_progress          # the same actor: its claim passes the gate
exec my-runner "$id"                              # inherits SHIPFR_ACTOR for its own status changes
```

`exit 0` on any failed claim keeps the sketch short: a real launcher checks `.error.code` and reports what isn't `ready.none` or `conflict.claim_held`.
A claim is a lease (60 minutes unless `--for` or `lease_minutes` says otherwise), so a long run renews it (`issue_renew`, `shipfr issue renew`) and releases it when done; an MCP session releases its claims when it ends.

## What happens without it

An agent that skips step 1 and moves a Ready issue to In Progress is refused with `workflow.transition_refused` and the reason `claim`, and nothing is written.
If another session already holds the issue, the move is `conflict.claim_held` naming the owner.
Under the simple preset nothing gates the status of an unclaimed issue, so the recipe is the only guard there.
