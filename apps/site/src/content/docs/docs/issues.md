---
title: Issues
description: Create, edit and organize a project's issues from the CLI, with milestones, epics, cycles, releases, views, workflows, criteria, dependencies, notes and Git links.
---

An issue is a Markdown file in `.shipfr/issues/`, named from its ID and title.
Write it from the CLI, the web app, your agent over MCP or your editor: every client reads the same file.
`shipfr issue help <command>` explains each command.

The examples use a project with the key `MYP`.

## Create and read issues

```sh
shipfr issue create --title "Add email sign-in"
shipfr issue create --title "Plan the launch" --priority high --labels ops,launch --due 2026-12-15 --body-file notes.md
shipfr issue create --title "Share a trip" --ac "The link opens it" --ac "Revoking works"
```

The first writes `.shipfr/issues/MYP-1-add-email-sign-in.md`, in the workflow's first state (To Do).
`--ac` adds acceptance criteria, written as AC-1, AC-2 and so on. `--dry-run` shows the issue it would create, with the ID it would take now, and writes nothing.

```sh
shipfr issue list
shipfr issue list --status in_progress,review
shipfr issue show MYP-1
```

`issue list` shows the project's issues in its manual order. `issue show` shows one issue: its fields, body, revision and problems.

`issue list` filters by `--status`, `--priority`, `--label`, `--assignee`, `--delegate`, `--type`, `--parent`, `--milestone`, `--epic`, `--cycle`, `--release`, `--blocked` and `--claimed` (or `--no-claimed`).
Filters take several values, repeated or separated with commas. `--sort` sorts by priority, created, updated, title or id, as the web app sorts:

```sh
shipfr issue list --milestone m-1 --milestone m-2 --sort priority
shipfr issue list --priority urgent,high --no-claimed --sort priority
```

## Edit an issue

`issue edit` changes several fields in one write, and writes only the changed values' bytes.

```sh
shipfr issue edit MYP-1 --status in_progress
shipfr issue edit MYP-1 --title "Sign in with a passkey" --priority high --assignee dana --due 2026-12-15
shipfr issue edit MYP-1 --clear assignee,due
shipfr issue edit MYP-1 --delegate codex
shipfr issue edit MYP-1 --add-label ux --remove-label backend --estimate "2 days"
shipfr issue edit MYP-1 --body-file notes.md --expected-revision sha256:…
shipfr issue edit MYP-1 --input change.json --dry-run
```

- `--status` changes only the status value in the file.
- `--clear` writes null in place of each value.
- `--delegate` hands the work to an agent profile; the assignee stays accountable.
- `--body-file` replaces the body (or `--body-file - < notes.md`); the frontmatter stays as it is. It replaces text you must have read, so it needs `--expected-revision`, the revision `issue show` prints. The same holds for a milestone's, epic's, cycle's, release's or view's body.
- `--input` takes several changes from one JSON object. Drop `--dry-run` to apply them in one write.

## Order the list

`issue rank` sets the manual order `issue list` follows, and writes only the issue's rank:

```sh
shipfr issue rank MYP-2 --top
```

It also takes `--bottom`, `--before <ref>`, `--after <ref>` and `--clear`.

## Sub-issues

Sub-issues get dotted IDs:

```sh
shipfr issue create --title "Send the code" --parent MYP-1
shipfr issue list --parent MYP-1
```

The first makes `MYP-1.1`; the second lists MYP-1's children. `issue edit MYP-1.1 --parent MYP-2` moves it and keeps its ID.

## Milestones

Milestones group issues and show their progress:

```sh
shipfr milestone create --title "Email sign-in" --due 2026-12-20
shipfr issue edit MYP-1 --milestone m-1
shipfr milestone list
shipfr milestone show m-1
shipfr milestone edit m-1 --status done
```

The first milestone is `m-1`. `--no-milestone` takes an issue out, and `issue list --milestone m-1` filters. `milestone list` shows each milestone's status and done out of total; `milestone show` shows one with its issues by state. Done is your call, even with open issues.

Put milestones in the order you'll work them, whatever their numbers:

```sh
shipfr milestone rank m-2 --before m-1
```

It takes `--top`, `--bottom`, `--before <ref>`, `--after <ref>` and `--clear`, like `issue rank`, and writes only that milestone's rank. `milestone list` and your agents follow the order. A milestone you never ranked sorts at its number, and a done one keeps its place.
In the web app, [drag milestones into order](/docs/web-app/#order-your-milestones).

## Epics

Epics group the issues of one larger piece of work, with the same progress. A new sub-issue is in its parent's epic.

```sh
shipfr epic create --title "Sign in"
shipfr issue edit MYP-1 --epic epic-1
shipfr epic list
shipfr epic show epic-1
shipfr epic edit epic-1 --status done
```

`--no-epic` takes an issue out, and `issue list --epic epic-1` (or `none`) filters. `epic list` shows each epic's status and done out of the issues not canceled. Done and canceled are your call.

## Cycles

Cycles are optional spans of dates to plan issues into.
Each is upcoming, current or past by today's date, with progress and days left. Two cycles never share a day.

```sh
shipfr cycle create --starts 2026-12-07 --ends 2026-12-20
shipfr cycle create --title "Polish"
shipfr issue edit MYP-1 --cycle current
shipfr cycle list
shipfr cycle move-unfinished cycle-1
```

- The first cycle, `cycle-1`, needs both dates. The next follows the latest, with the same length.
- `--cycle` takes `current`, `next` or an ID such as `cycle-2`; `--no-cycle` takes an issue out, and `issue list --cycle current` filters.
- `cycle move-unfinished` moves a cycle's issues not done to the next cycle, reporting each.

A project without cycles shows no Cycles view in the web app.

## Change many issues at once

`issue bulk` shows each issue and what changes, asks to confirm (`--yes` in a script, `--dry-run` to only look), then edits each on its own.
One that fails, say because someone changed it meanwhile, fails alone and the command exits 1.

```sh
shipfr issue bulk MYP-1 MYP-2 WEB-7 --priority high
shipfr issue bulk --where status=todo --where label=web --cycle current
```

It takes issues of several projects, or `issue list`'s filters as `--where field=values`.

## Saved views

A saved view keeps a query you run often, as a file in `.shipfr/views/`. It holds a query, never issues.
The web app lists views in the sidebar and the palette, and its Save view button saves the filter on screen.

```sh
shipfr view save --name "Todo work" --status todo --sort priority
shipfr issue list --view view-1
shipfr view edit view-1 --label web --sort manual
shipfr view remove view-1 --expected-revision sha256:…
```

The first view is `view-1`. More filter flags on `issue list --view` narrow it further. `view edit` replaces each filter given and keeps the rest; `--drop status` takes one out. `view remove` deletes only the view's file, at the revision `view show` gave.

## Releases

Releases record what shipped. Shipping one freezes its done issues, the time and, with a bound repository, the commit in one write, and writes notes from those issues when it has none.

```sh
shipfr release create 0.12.0 --due 2026-12-20
shipfr issue edit MYP-1 --release 0.12.0
shipfr release ship 0.12.0
shipfr release rollback 0.12.0 --reason "Broke sign in"
shipfr release notes 0.12.0
shipfr release changelog --output CHANGELOG.md
```

- `release create` makes `release-1`, planned. `--no-release` takes an issue out, and `issue list --release release-1` filters.
- `release ship` is refused while issues are open: leave them out with `--leave-out MYP-2`, or move them with `--move-open-to 0.13.0`.
- `release rollback` records why and changes no issue.
- `release notes` prints the notes the ship wrote, under Added, Fixed and Changed. Edit them with `release edit --body-file`, or rewrite them from what shipped with `--regenerate`.
- `release changelog` lists every shipped release, newest first. `--output` replaces only a file ShipFR wrote.

## Workflows

Each project follows a workflow: the simple preset (To Do, In Progress, Review, Done, Canceled), the software preset, or its own file.
An issue moves only along it, and a refused move gives every reason.

```sh
shipfr workflow show
shipfr workflow use software --map todo=ready
shipfr workflow validate delivery.md
shipfr issue move MYP-1 --to in_progress
```

- `workflow show` lists the states: slug, label, category, next and gates.
- `workflow use` switches presets, or to a `<name>.md` file in `.shipfr/workflows/`. `--map` moves issues in states the new workflow lacks.
- `workflow validate` checks a workflow file; nothing in it is ever run.
- `issue move --check` asks first and writes nothing. `--override --reason` forces a move, and is recorded with who, when and why.

## Acceptance criteria and Definition of Done

```sh
shipfr issue ac add MYP-2 "A revoked link says so"
shipfr issue ac check MYP-2 AC-1
```

Acceptance criteria are numbered AC-1 up; `issue ac` also unchecks and removes them. `issue dod` does the same for Definition of Done items (DOD-1 up). `issue show` lists both with progress.

## Dependencies and related issues

```sh
shipfr issue dep add MYP-2 MYP-1
shipfr issue dep add MYP-2 WEB-7
shipfr issue deps MYP-2
shipfr issue dep remove MYP-2 MYP-1
```

- `dep add` makes MYP-2 wait on MYP-1. A cycle is refused.
- An issue can wait on an issue of another registered project, such as `WEB-7`.
- `issue deps` shows what it waits on and what it blocks, across projects.

```sh
shipfr issue relate MYP-2 WEB-7
shipfr issue duplicate MYP-3 --of MYP-2
```

`relate` links two issues as related, shown on both; `unrelate` removes it from either side.
`duplicate` closes MYP-3 as Canceled. `--keep-status` keeps its status, and `--clear` unmarks it.

## Blocks

Block an issue when it waits on something outside the workflow. It keeps its status.

```sh
shipfr issue block MYP-1 --type decision --reason "Which provider?" --next "Dana picks one"
shipfr issue unblock MYP-1
shipfr issue list --blocked
```

## Notes and comments

```sh
shipfr issue note MYP-2 --body-file - < note.md
shipfr issue comment MYP-2 "Tried it on Safari: works"
shipfr issue comments MYP-2
```

- `issue note` adds a dated entry to the body's `## Notes`. `--section plan --set` replaces `## Plan` instead, and needs `--expected-revision` from `issue show`.
- A note can start with anything, such as a command's output in a code block: the date and your name then go on a line of their own above it. A code block in the issue that is never closed is refused with its line, since it would hide what follows.
- `issue comment` writes a comment to its own file, `.shipfr/comments/MYP-2-c1.md`.
- In the [web app](/docs/web-app/), press `M` on an open issue, or use the field under its comments.
- `issue comments` lists every comment, oldest first. `issue show` lists the latest 20.

## Git links

Record the branch, commit or pull request an issue's work is on. Each link is its own file, `.shipfr/git-links/MYP-2-g1.md`; the issue file never changes.

```sh
shipfr issue link MYP-2 --pr https://github.com/me/app/pull/12
shipfr issue link MYP-2 --branch myp-2-login --path src/login.ts
shipfr issue link MYP-2 --checkout --base main
shipfr issue link MYP-2 --pr https://github.com/me/app/pull/12 --merge-commit 3310adc
shipfr issue unlink MYP-2 MYP-2-g2
shipfr issue links MYP-2
```

- `--pr`, `--branch` and `--path` record what you tell it: no Git or network needed.
- `--checkout --base main` reads your checkout: the branch, its head, `origin` and the paths changed since `main`.
- In a clone made with `--depth` or `--filter`, ShipFR links what the clone knows and fetches nothing. When it can't tell the changed paths, or whether a commit is in `main`, it says so and names the command that brings the rest, such as `git fetch --unshallow`. Run it, then link again.
- `--merge-commit` records that the pull request merged, as you tell it.
- `issue unlink` removes a link; the history keeps it. `issue links --history` lists every record.

Each change is a new record, and the same facts again write nothing.
A branch name is never shown as proof of a merge: a pull request is merged only as someone told it, and `issue show` names who.
It also asks your local Git, without fetching, whether the merge commit, a branch's head or a commit is in the base branch, and lists the branches and revisions the issue's executions handed over.

An agent's context pack (`shipfr context MYP-2`) lists the same links.
Evidence recorded with `--commit` says when its commit differs from the one the branch was linked at ("made at 4f1e2ab; branch myp-2-login was linked at 9d81b07"), without making it stale.
A linked head is where the branch was when linked: link it again to record where it is now.

## In scripts

Every command takes `--json` and prints one envelope on stdout ([the output contract](https://github.com/oneneural/shipfr/blob/main/packages/cli/docs/output.md)).
Pass the revision you read, so an edit never overwrites a change you haven't seen, and an idempotency key, so a write runs at most once:

```sh
rev=$(shipfr issue show MYP-1 --json | jq -r .data.issue.revision)
shipfr issue edit MYP-1 --status done --expected-revision "$rev"
shipfr issue create --title "Fix login" --idempotency-key "$(uuidgen)"
```

Run again with the same key, the create returns the first result instead of writing a second issue.
