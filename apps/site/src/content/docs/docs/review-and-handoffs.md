---
title: Review and handoffs
description: How an agent reports progress, hands off to the next session and submits work for review, and how you review it, approve plans and answer questions.
---

Work under a claim ends one of two ways: a handoff, when the session stops before the work is done, or a submit, when it is ready for your review.
Either way, the record stays on the issue, so nothing is lost between sessions.

The examples use a project with the key `MYP`.

## Report progress

```sh
shipfr execution progress MYP-2 --phase build --summary "The route works"
```

A progress report goes on the live execution and renews the claim. Over MCP it is `execution_progress`: a summary, a phase, links, and a blocker when the agent waits on an answer.
The web app's Agents view shows each agent's phase and latest report.

## Hand off to the next session

Before its context fills or it stops, an agent hands off:

```sh
shipfr execution handoff MYP-2 --body-file handoff.md
```

The handoff is text, then `### Done`, `### Remaining` and `### Next step` (required), and optionally `### Files`, `### Decisions`, `### Checks run`, `### Problems` and `### Open input`.
`--branch` and `--revision` record where the work is; `--checkout` reads it from Git. Over MCP it is `execution_handoff`.

A new session picks up where the last one stopped:

```sh
shipfr execution show MYP-2
shipfr execution resume MYP-2-e1
```

- `execution show` shows the issue's execution: its state, the last handoff and its newest 10 entries (`--limit` up to 50, `--cursor` for older ones).
- `execution resume` takes over a live execution and its claim, as the agent profile that started it (or the same actor, when it had no profile); anyone else is refused (`execution.wrong_agent`). Over MCP, an agent finds its live executions with `execution_list` (`live: true`) and takes one over with `execution_resume`.
- Who runs it is what your computer recorded. If a `git pull` brings another agent or actor into the execution's file, nobody else gets the claim, and `execution show` and `issue show` warn that the file differs.
- Whether it ended is your computer's record too. If a `git pull` brings an end into the file of an execution that runs on your computer, it goes on: the agent reports and submits as before, and the same commands and the web app warn about it.

When a session ends, a claim with a live execution is kept until its lease ends, so the next session can resume it. One whose lease ended can't be resumed: claim the issue again.

## Submit for review

When every criterion is met, the agent submits the issue:

```sh
shipfr issue submit MYP-2 --summary "Shared trips open by link" --revision 4f2a9c1 --actor dana
```

Submit moves the issue to review, records the summary and the source revision on its execution, ends the execution and releases the claim, in one step.
A refused submit lists every reason and writes nothing. `--check` asks first. `--keep-claim` keeps the claim for review fixes. Over MCP it is `issue_submit`.

## Review the work

Read what came back:

```sh
shipfr issue show MYP-2
shipfr execution show MYP-2
```

`issue show` lists the issue's acceptance criteria and Definition of Done with progress, and its Git links. The web app's issue page shows the same, with the agent's work.

Accept it by moving the issue to Done, or send it back:

```sh
shipfr issue move MYP-2 --to done
shipfr issue move MYP-2 --to in_progress
```

Moving an issue out of Done reopens it, on the record: `--reason` says why. Its earlier evidence is stale and no longer counts, and no record is edited or deleted.

## Approve a plan

An issue's `## Plan` section has a revision that changes with any edit, so an approval names exactly the plan it approved.

```sh
shipfr issue plan MYP-2
shipfr issue plan MYP-2 --diff
shipfr issue approve MYP-2
shipfr issue request-changes MYP-2 --reason "Split the migration out"
shipfr issue reviews MYP-2
```

- `issue plan` shows the plan, its revision and its review state. `--diff` shows what changed since the last approved revision.
- `issue approve` and `issue request-changes` show the plan and ask you to type yes. They work only at a terminal, without `--json`.
- `issue reviews` lists the issue's plan reviews, oldest first, each verified, unverified (with why) or stale.

Only a person reviews a plan: MCP has no such tool, and a coding agent's call is refused (`review.person_required`).
Each review is a new file in `.shipfr/reviews/`, sealed with a key in ShipFR's data folder, so a review written or edited by hand shows as unverified and never counts.

ShipFR also remembers, on your computer, which decisions you gave there. If a `git pull` removes or alters the file of your last decision, the plan doesn't go back to an older approval:
`issue show`, `issue plan`, your agents and the issue's page say which review is missing, and a move that needs an approved plan is refused. Approve the plan or ask for changes again, and that decision counts. If the file comes back as it was, it counts again by itself.
The same holds for a reopened issue: evidence from before it stays stale until there is new evidence.

The web app's issue page approves plans and asks for changes too, and its Inbox lists the plans waiting for your approval.
If the plan has lines the page doesn't draw, such as a link definition, they are listed above **Approve**, so you see all you approve.

At a terminal and on the page, a character that can't be seen or that would act on your terminal shows as `\uXXXX`, such as `\u200b` for a zero width space.

A workflow can make a state require an approved plan and evidence; `workflow show` lists the gates ([ADR 0026](https://github.com/oneneural/shipfr/blob/main/docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)).

## Evidence on criteria

Evidence says what showed a criterion passed or failed, and who recorded it:

```sh
shipfr issue evidence MYP-2 --ac AC-1 --passed --source "pnpm test"
shipfr issue evidence MYP-2
```

With `--ac` it records evidence, one new file in `.shipfr/evidence/`; without, it lists the issue's evidence by criterion. ShipFR never runs what `--source` names.
Evidence recorded by the claim holder is self-reported; anyone else's is observed. It goes stale when the plan or the criterion changes.

## Answer an agent's question

An agent asks you instead of waiting in its terminal:

```sh
shipfr issue ask MYP-2 "Which provider?" --option a='Provider A' --option b='Provider B'
```

The request is a new file in `.shipfr/requests/`, linked to the issue. With `--option` it is a decision; without, a question answered in text.

Answer it where you are:

- **In the web app:** the Inbox lists every project's questions and decisions. Answer a decision with its option and Enter, a question in its text box, or withdraw one with a reason. The sidebar counts what waits (G then N).
- **In a terminal:** `shipfr inbox` lists the same across projects (`--for` and `--resolved` narrow it), and `shipfr request answer` answers one after you type yes, without `--json`.
- **From a script or another agent,** for a request asked with `--answer-by anyone`: `shipfr request answer MYP-2-q1 --option a --expected-revision sha256:…`, with the revision `shipfr request show` prints. A request changed since then is refused, so an answer always counts for the text that was read. `request withdraw` takes it too.
- **In the agent's client,** when it supports MCP elicitation: it shows you a form with the options or a text box.

If the request's file changes after you answered, your answer stays, and everywhere it shows says that the request changed since.

The first answer wins. The agent reads it with `request_show`; how it waits: [Connect an agent](/docs/connect-an-agent/#waiting-for-an-answer).
