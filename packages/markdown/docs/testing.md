# How the package is tested

`pnpm exec vitest run --project markdown` from the repo root.
Fixtures in `test/fixtures/` are byte-exact; each editable one has a hand-checked `.expected.md`.
To add one, add the fixture and its case in `test/cases.ts`, run once with `SHIPFR_UPDATE_GOLDEN=1` to write the missing golden file, and read its diff against the fixture before committing.

`test/fixtures/format-v1/` holds the complete examples of [file format v1](../../../docs/adr/0001-file-format-v1.md).
`test/format-v1.test.ts` keeps them byte-equal to the examples shown in the ADR, so change both together.
`test/fixtures/format-v1-workflows/` and `test/format-v1-workflows.test.ts` do the same for the workflow file, criteria and blocked issue of [ADR 0012](../../../docs/adr/0012-workflows-acceptance-criteria-and-blocks.md).
`test/fixtures/format-v1-ready-work/` and `test/format-v1-ready-work.test.ts` do the same for the cross-project dependency examples of [ADR 0013](../../../docs/adr/0013-ready-work-next-cross-project-dependencies-and-archived-projects.md).
`test/fixtures/format-v1-executions/` and `test/format-v1-executions.test.ts` do the same for the execution file of [ADR 0014](../../../docs/adr/0014-agent-profiles-executions-handoffs-and-reconnects.md), and read its entries by the ADR's rules;
`test/execution-entries.test.ts` writes that file from its frontmatter and six appends and checks the bytes are the fixture's.
`test/fixtures/format-v1-context/` and `test/format-v1-context.test.ts` do the same for ADR 0015's context pack example (the issue, its prerequisite, the execution, the document and both packs);
core's `test/context.test.ts` builds the packs from them byte for byte, and `test/context-pack.test.ts` checks the renderer's text rules.
`test/fixtures/format-v1-records/` and `test/format-v1-records.test.ts` do the same for [ADR 0017](../../../docs/adr/0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md)'s dotted child, milestones, decisions, a workflow file and Backlog.md import examples,
and check that the imported issue is what the ADR's mapping makes of its Backlog.md source.
`test/fixtures/format-v1-reviews/` and `test/format-v1-reviews.test.ts` do the same for [ADR 0026](../../../docs/adr/0026-completion-contracts-plan-revisions-reviews-and-evidence.md)'s issue with a plan, reviews, evidence and workflow with the new gates,
and read them by the ADR's rules independently of the code: the plan's revision, the seals (made with a test key), the criteria digests and staleness.
`test/conformance-edits.test.ts` runs the format corpus's edit cases ([`docs/format/conformance/edits/`](../../../docs/format/conformance.md#editjson)): each `edit.json` applied to its `before.md` must give its `after.md`, byte for byte.
