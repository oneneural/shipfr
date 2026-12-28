# Body sections

Plans, notes and final summaries live in an issue's body as `##` sections ([ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#issue-body-sections)).
`editIssue` takes `section: { name, mode, text }` and writes one section, changing no other byte of the file.
`sections.ts` checks the ask and plans the write; `@shipfr/markdown`'s `readSections` and `planSection` find the section and make the line edits.

## Finding a section

- **A section** starts at a line, outside fenced code, that starts with `## `, and runs to the next level-1 or level-2 heading outside fenced code, or to the end of the body: ADR 0012's rule for criteria sections, for any name.
  Headings compare trimmed, closing `#`s left out, ignoring case.
  When a heading appears twice, the first is used.
- **Short names:** `plan`, `notes` and `summary` (any case) try ShipFR's heading first, then Backlog.md's: `Plan` or `Implementation Plan`, `Notes` or `Implementation Notes`, `Summary` or `Final Summary` (`SECTION_SHORT_NAMES` in contracts). Only the table's own names match: `constructor` or `__proto__` is a heading like any other.
  So `--section notes` appends to an imported task's notes.
  A missing one is written as `## Plan`, `## Notes` or `## Summary`.
  Any other name is matched and written as given, trimmed.

## Writing it

- **`append`:** After the section's last line that is not blank (the heading when there is none): one blank line, then `<date> <who>: <text>`.
  When a heading follows right after, one blank line before it.
  `<date>` is today in UTC (`YYYY-MM-DD`, from the clock); `<who>` is the holder's agent profile, else the holder's actor, else `actor`.
  With none of them the append is `invalid_input` (`details.field` `actor`).
  A text that starts with a block keeps it: `<date> <who>:` goes on a line of its own, then one blank line, then the text as given.
  Such a block is a code fence, a heading, a list, a quote, a table, a rule, indented code, an HTML block, or a link or footnote definition (`startsWithBlock` in `@shipfr/markdown`). Any other text follows the name on the same line.
- **`set`:** Only the lines of the text that differ are written (`lineEdits`, as for a description): every other line keeps its bytes and its ending, and the blank lines around the text stay as they are.
  A section with no text yet gets one blank line, the text, and one blank line when a heading follows.
  The heading line is kept byte for byte.
  Setting the text the section already has writes nothing (`change: "unchanged"`).
- **Either, on a missing section:** After the body's last line that is not blank: one blank line, `## <heading>`, one blank line and the entry or text.
  Trailing blank lines stay after it.
  An empty or blank body starts with the heading.

New lines take the line break of their neighbours (a CRLF file stays CRLF), and a body that ends without a line break still does. The writer gets line edits (`insert`, and `splice` and `replace` for a set), so it splices only those bytes into the file it read under the revision check.

## Checks

- **The name:** a non-empty single line without `#` or control characters (`invalid_input`, `details.field` `section.name`). Acceptance criteria and Definition of Done are refused (`details.reason` `criteria_section`), with a hint to `issue ac` or `issue dod`, which keep the IDs and the claim fence.
- **The text:** no NUL; the file it makes is at most `limits.document_bytes`, which the store checks at the write (`limit.exceeded`, [limits](limits.md)).
  Blank lines before it and line breaks after it are trimmed, and blank text is refused (`details.reason` `empty`).
  Text that would move a section's end is refused, with `details.line` in the text: a level-1 or level-2 heading outside fenced code (`heading_in_text`; use `###`, as the import's heading demotion does) or a fence left open (`unclosed_fence`).
  An append's text is checked as its entry will be written, the date and name in front.
- **The section:** a code block in the body that is never closed runs to the end of the file, over every heading after it.
  When it runs through the section, or the section isn't found outside it, an append and a set are refused: `invalid_input` with `details` `field: "section"`, `reason: "unclosed_fence"`, `where: "issue"`, `file` and the fence's `line` in the file (`openFenceIn`, by the rule that bounds sections).
  A section that ends before the block is written as usual.
- **Alone:** not with `body`, `criteria` or `task_item` in the same edit (`details.field` `section`). Frontmatter fields may go with it.
- **Revision:** an append is made on the file as read under the project lock, so it needs no `expected_revision`, and checks one when given. A set replaces the section's text, so it needs one on every surface ([ADR 0035](../../../docs/adr/0035-read-only-agents-and-a-versioned-http-api.md#a-guard-on-every-write-ship-194-call-9)): without it, `invalid_input` with `details: { field: "expected_revision", reason: "revision_required" }` and a hint naming `shipfr issue show <id>`, nothing written.
- **No fence:** sections are open on a claimed issue, as the rest of the body is.
- **Repeats:** with an `idempotency_key`, a repeat returns the first result and appends nothing more.

## The result

`IssueEdit.section`: `section` (the heading's text as the file has it now), `mode`, `created` (the section was missing), `entry` (an append's entry as written; null for a set) and `line` (the heading's line in the file, 1-based). `changes` has the `body`.

## The plan's revision

The plan is the section a `plan` write finds: `## Plan`, else `## Implementation Plan`, the first of each ([ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md#the-plans-revision)).
`@shipfr/markdown`'s `readPlan(body)` gives its heading, its line and its revision: `sha256:` and the SHA-256 of its text, CRLF read as LF, blank lines at both ends left out, joined by LF.
`planTextRevision(text)` gives the same for a text alone, so a kept copy of a plan can be compared with the section.

- **Derived, never stored:** `issue-view.ts`'s `planOf` puts it on every issue detail (`IssueDetail.plan`: `revision`, `section`, `line` in the file), null with no plan or only blank lines under it.
- **After a write:** `IssueEdit.section.plan_revision` is the plan's revision in the body the write leaves, whichever section it wrote, so a plan write answers its new revision and any other leaves it as it was.
- **The context pack** names it in the issue's facts (`- Plan:`, `plan_revision` in the JSON).
