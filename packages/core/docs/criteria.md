# Acceptance criteria and Definition of Done

How core reads and edits an issue's acceptance criteria and Definition of Done.
The format is [ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md#acceptance-criteria-and-definition-of-done); this page is how the code follows it.
Code: `src/criteria.ts` and the criteria step of `src/edit-issue.ts`.

## Reading

`readCriteria(body)` reads the body once, line by line.

- **A section** is a `## ` heading at column 0, outside fenced code (```` ``` ```` or `~~~`, three or more), whose text is `Acceptance criteria` or `Definition of Done` in any case, closing `#`s allowed.
  It ends at the next level-1 or level-2 heading.
  Two headings of one kind both count; new items go to the first.
- **An item** is a task-list line at column 0 inside a section: `-`, `*` or `+`, a space, `[ ]`, `[x]` or `[X]`, a space, then the text.
  `AC-<n>` (in Acceptance criteria) or `DOD-<n>` (in Definition of Done), followed by a space or `: `, is its ID; the rest is its text.
  Indented lines below belong to the item.
- **Removed:** text wrapped in `~~`. A removed item keeps its ID and box, and doesn't count.
- **Progress** per section: `checked` of `total`, counting items that aren't removed.
  ID-less items count by their box.
  Every issue in a list carries both sections' progress (`criteria_progress`), and a detail carries `body_line`, the file line its body starts on, so a client can place each item's `line` in the body.
  An edit's answer (`IssueEdit.issue`) gives the progress as its new body reads, so after `issue ac`, `issue_criteria`, a ticked box or a new body it agrees with `criteria.list`.
- **Diagnostics:** an item without an ID is a `criteria.missing_id` note; an ID on two items a `criteria.duplicate_id` warning on the second. Both are appended to the issue's diagnostics and never block a write.

`issue show` returns `criteria` (each item's `id`, `text`, `checked`, `removed` and `line` in the file, and `checked_is_self_reported: true`), or null when the file couldn't be read or parsed.

## Writing

An edit takes `criteria: { section, action, ids | texts }` (never with `body`). Under the project lock, after the fence and the revision check, `planCriteria` turns it into line edits against the body just read:

- **check / uncheck:** the one character between the brackets. An item already in that state is `already`; when nothing changes, nothing is written.
- **remove:** `~~` before and after the text; the line and ID stay.
- **add:** one line per text, `- [ ] <PREFIX>-<n> <text>`, numbered from one more than the section's highest ID (removed ones included), after its last item and that item's indented lines; in a section without items, after the heading and one blank line.
  With no section, a blank line, the heading, a blank line and the items go at the end of the body; Acceptance criteria goes before an existing Definition of Done.
- **Refusals:** an ID no item has, a removed item or a duplicate ID is `not_found.criterion` with `details.reason` (`missing`, `removed`, `duplicate`). An ID of the other section, a text over one line or wrapped in `~~` is `invalid_input`, before the lock.

The markdown package applies the line edits (`applyBodyLines`): a new line takes the newline of the line beside it, nothing else moves, and the result is read back.
If the read-back doesn't show exactly the planned change (an unclosed code fence above the section, say), the edit is `edit.refused` and nothing is written.
The rest is an ordinary edit: revision, journal, idempotency key, event, `changes` with `body`.

## One box by its line

The web page ticks any task-list box in the body, criterion or not, with `task_item: { line, checked }` (never with `body` or `criteria`).
`line` is the file line, as `Criterion.line` counts.
Under the lock, `planTaskItem` (`src/task-items.ts`) finds that body line: it must be a GFM task item outside fenced code (a `-`, `*` or `+` bullet or `1.`/`1)`, any indent, inside a block quote too, then `[ ]`, `[x]` or `[X]` and a space), else `invalid_input` (`details.field: "task_item.line"`);
a removed criterion is `not_found.criterion` (`removed`).
The edit is the one character between the brackets, written through the same line edits as a criteria check; a box already in that state writes nothing.
The plan is made before the fence but a refusal waits for the revision check, so a stale page hears `conflict.stale_revision`, not that its line moved.

## The fence

Checking and unchecking are claim-protected (ADR 0012): on a claimed issue only the live holder may, as for the status.
`details.fields` names the section (`acceptance_criteria`, `definition_of_done`).
A `body` edit is fenced the same way when `flipsABox(before, after)` finds an item whose box changed (items matched by section and ID, ID-less ones by text; a new item that arrives checked counts).
Adding and removing stay open.
A `task_item` goes through the same `flipsABox` check on its planned body, so a box under Acceptance criteria or Definition of Done is fenced exactly like a criteria check, and any other task item never is:
the rule for every box is this one place in `editIssue` (whether a person in the browser may override it is still an open question).

## A new issue

`createIssue` writes `acceptance_criteria` as `AC-1` up and the project's Definition of Done as `DOD-1` up, after the body given: the `definition_of_done` of the workflow it reads under the lock (`workflow.ts`; the presets have none).
A body that would hide them, since a code block it opens is never closed, is `invalid_input` with `details` `field: "body"`, `reason: "unclosed_fence"` and the fence's `line` in the body; without items to add, the body is written as given.
While the workflow is invalid no issue is created (`workflow.invalid`), as for every issue write.
