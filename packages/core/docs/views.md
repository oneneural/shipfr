# Saved views

A saved view is a named [issue query](bulk.md#the-query) kept in the project, one file each in `.shipfr/views/`, named `view-<n>-<slug>.md` ([ADR 0031](../../../docs/adr/0031-planning-epics-cycles-releases-links-bulk-edits-and-views.md#2026-12-08-saved-views-as-built-ship-33711)).
A view holds a query, never issues. Core owns the rules: `views.ts` (the file and its checks), `view-reads.ts` (`listViews`, `showView`) and `view-writes.ts` (`saveView`, `editView`, `removeView`); `issues.ts` runs a view in `listIssues`.

## The file

| Key | Required | Rule |
| --- | --- | --- |
| `schema_version`, `uid`, `id`, `project_uid` | yes | As for every planning record ([epics](epics.md)), with IDs `view-<n>` |
| `name` | yes | A single line; the file's slug comes from it |
| `query` | no | A mapping (`{}` is none) of the query's fields: `status`, `label`, `assignee`, `delegate`, `type`, `priority`, `parent`, `milestone`, `epic`, `cycle` and `release`, each a value or a list of values as written (`none` allowed); `blocked` and `claimed` true or false |
| `sort`, `direction` | no | As in the query |
| `layout` | no | `list` or `board`, for the web app |
| `created_at` | no | Set on save |
| `extensions` | no | Kept as written |

- **An unknown query key** is the warning `view.unknown_query_key` on the `query` line. The view still runs without it, and an edit keeps it with its value.
- **A broken value** (a known key of the wrong type, a bad `sort`, `direction` or `layout`) makes the view invalid: it is listed and shown with its problems, never written, and never run.
- **A folder that can't be read** gives `views.unreadable`.

## Running a view

`listIssues` with `view` (an ID, any case, or a UID) reads the view, then:

1. A view with a newer `schema_version` is `schema.unsupported`; an invalid one is `validation.failed` with its diagnostics.
2. Its query applies leniently: a reference the project lacks filters to nothing, never an error, and a status the workflow lacks keeps no issue.
3. The other fields given apply on top, each as its own filter, so they only narrow it. `sort` given replaces the view's order; `direction` alone turns the view's sort.
4. The answer's `view` names it (`uid`, `id`, `name`, `query` as it ran, `revision`), the `*_filter(s)` fields name only the fields given, and the view's warnings are the answer's. The cursor binds the view and its query.

## Writes

Each runs under the project lock and the write journal, takes an `idempotency_key`, and publishes `project.edited` with `fields: ["views"]`.

- **`saveView`** checks the values as `issue list` checks them (a priority, a sort, a reference's form) before reading any file, then creates the next `view-<n>` file exclusively. The query is written as a block mapping, each list on one line; a manual sort and an empty query are left out.
- **`editView`** changes `name`, `query`, `sort`, `direction`, `layout` or `body` at the revision read. A new `body` needs `expected_revision` (ADR 0035). `query` is replaced whole ([editing profile](../../markdown/docs/editing-profile.md)), keeping keys ShipFR doesn't know; null or empty is every issue. `sort: "manual"` clears the sort and its direction. A query holding a comment, an anchor or a deeper value is `edit.refused`, and so is one with an unknown key ShipFR can't write back as it is (a key that isn't plain, such as `x.y`, or a value that isn't a single line, number, boolean or list of lines, such as `" a"` or `""`), naming it in `details.key`, before anything is written. A hand-written `query: {}` reads as no query and is filled where it stands. An invalid view is `validation.failed`.
  The key's input leaves out `expected_revision`, as `editRelease`'s does: a resend after a lost answer, which the CLI makes after reading the view again at its new revision, replays the first answer.
- **`removeView`** deletes only the view's file, after checking `expected_revision`, which it needs ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9); without it, `invalid_input` with `details.reason: "revision_required"`), and once more just before the unlink, so an edit made in the meantime is `conflict.stale_revision` and the file stays. The journal entry lands when the file is gone, so a remove killed after the unlink is settled as done. As for an edit, the key's input leaves out `expected_revision`.
