# The context pack

How core builds an issue's context pack ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#the-context-pack)).
The output and its fields are in [the CLI's output reference](../../cli/docs/output.md#the-context-pack); the MCP tool is `issue_context` ([tools](../../mcp/docs/tools.md)).

## Files

- `context.ts`: `issueContext`, which gathers the parts through the reading ports and returns `IssueContext`.
  `createShipfr` runs it as a project read (`inProject(scope, "read")`), so it never takes the project lock and never writes a project file; its only write is the lookup's repair of the search index's issue rows ([finding issues by UID](search.md#finding-issues-by-uid)).
- `@shipfr/markdown`'s `context-pack.ts`: `renderContextPack`, which fills the budget by the ADR's order and renders the Markdown, and the text rules (`contextText`, `fenceFor`, `capText`). Core decides what goes in; the renderer decides only bytes, and writes a value outside a fence on one line (`oneLine`), so core passes values as the files have them.

## What it reads

1. **The input:** `budget_bytes` an integer from `CONTEXT_BUDGET_MIN` to `CONTEXT_BUDGET_MAX` (default `CONTEXT_BUDGET_DEFAULT`), `format` `markdown` or `json`, and a well-formed `holder` if one is given; otherwise `invalid_input`.
2. **The workflow** (`readWorkflow`), as `workflow show` reads it.
3. **The issue:** by readable ID, only the files whose name starts with that ID (`fileNameId`); through the lookup when none of them is the issue, or for a UID ([finding issues by UID](search.md#finding-issues-by-uid)), which reads only that issue's file once the index holds the others.
   The same `findIssue` rules as `issue show`, so a duplicate ID or UID is `identity.ambiguous_id`.
4. **The claim:** one `readClaim` with the caller's holder token, which answers `holds` from a digest comparison and never returns the token. A missing runtime store gives `unknown`; `shownClaim` makes the same claim view `issue show` gives.
5. **Prerequisites:** through the lookup, once, when `blocked_by` is not empty (a UID isn't in a file name): the files of the entries up to `CONTEXT_ROW_LIMIT` are read, every other issue stands in by its index row, then `resolvePrerequisite` for each entry in list order.
   One that names no issue is left out as `unreadable`.
   Then the entries that name another project's issue (ADR 0013), within the same limit: only the files they name there are read (`loadNamed`), each row with `project_uid`, `project_key` and `disclosure`, its last handoff from that project; one that can't be read is left out as `unreadable` with its disclosure.
   The answer is the one reading every issue file gives (`packages/core/test/issue-lookup.test.ts`).
6. **Executions:** `loadExecutions` for the issue and for each prerequisite, newest first; the last `## Handoff` entry of the newest execution that has one, as written (`entrySource`). A prerequisite's summary is capped at `CONTEXT_PREREQUISITE_HANDOFF_BYTES` at a line.
7. **Comments** ([comments](comments.md)): the issue's comments, oldest first; the latest `CONTEXT_COMMENT_LIMIT` (20) readable ones are candidates, the rest one `limit` omission ("N more", read with `issue_comments <ref>`), and each unreadable file an `unreadable` omission.
   `## Comments` comes after the last handoff; the comments are filled after the body and before document texts, newest first, each whole or left out (`budget`), and shown oldest first.
   Each comment in is a source of kind `comment`, and `sections.comments` holds them in the JSON form.
7b. **Requests** ([requests](requests.md#what-agents-read)): the issue's requests to people, newest first: every pending one, and those resolved since the issue's execution before the live one started, so an answer given between two sessions reaches the next (all of them when none runs or none came before it).
   The newest `CONTEXT_REQUEST_LIMIT` (10) readable ones are candidates, the rest one `limit` omission ("N more", read with `request_list <ref>`), and each invalid file an `unreadable` omission (read with `request_show <id>`); a folder that can't be read is a `requests.unreadable` warning and no section.
   `## Requests` comes after the last handoff and before the comments; each request (`### ATL-44-q1: <title>`, its source, revision, kind, options, asker, execution and state, then its context and the answer or why it was withdrawn, fenced) is filled right after the handoff, newest first, whole or left out (`budget`, read with `request_show <id>`).
   Each request in is a source of kind `request`, and `sections.requests` holds them in the JSON form (`ContextRequest`, the resolution only when it counts).
   One whose file changed since it was answered or withdrawn says so first, calls its options today's and shows only the key that was chosen; its `resolution.request_changed` is true, and the pack has the warning `request.changed_since_answer`. None, no section and the pack keeps its bytes.
8. **Documents:** each linked path through `findDocument`, as `doc show` resolves it; its text is the body after the frontmatter. One that is not a document is left out as `too_large`, `unreadable` or `unresolved` with the reason.
9. **Repositories** ([ADR 0016](../../../docs/adr/0016-the-shipfr-home-and-repository-bindings.md#mcp-setup-and-the-context-pack)): the project's valid `repositories` items, already read with the project, each with this machine's binding from the registry.
   None, no section and the pack keeps its bytes;
   else `## Repositories` after the documents, with the descriptor as its source (`kind: "descriptor"`), filled whole or left out after the documents' rows and before the body, at most `CONTEXT_ROW_LIMIT` rows (the rest one `limit` omission, read with `project_show`).
10. **The project's instructions file** ([ADR 0015, 2026-12-05](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-05-the-projects-instructions-file-in-the-pack-ship-3142)): `readInstructions` reads `AGENTS.md` (`CONTEXT_INSTRUCTIONS_FILE`) in the project root through the document ports, as a one-file mount: `inspectMount`, `locateDocument`, then `readDocument` with `MAX_DOCUMENT_BYTES`, so a link out of the root is refused and a file over the limit is never opened.
    None is `absent`, never an error; one that is a folder, leads out of the root or isn't UTF-8 is `unreadable` (`not_a_file`, `outside_root`, `not_utf8`); one over the limit is `too_large`.
    The renderer shows it as `## Project instructions` after the issue, labelled `Trust: project configuration`, fills it after the body and before comments, and reports what became of it in the header and in `instructions` (`ContextInstructionsState`); a file read is a source of kind `instructions`, and `sections.instructions` in the JSON form. Nothing writes it.
11. **Evidence** ([evidence](evidence.md)): `loadEvidenceOf` reads the issue's evidence files and review files once, and each acceptance criterion gets its `evidence`: the current record (`id`, `outcome`, `provenance`, `source`, `actor`, and `commit_check` when its commit differs from the issue's newest linked head or merge commit) and the stale ones with their reasons.
    The Markdown puts it under the criterion's line, `  - Evidence: ATL-44-ev1 passed, observed by ci (ci: run 812)` or `  - Evidence: none current` then `  - Stale: ATL-44-ev2 (criterion changed)`, and `  - Commit: made at 4f1e2ab; branch atl-44 was linked at 9d81b07 (informational)` when the commits differ; a criterion with no evidence gets no line, so a pack without evidence keeps its bytes. Nothing writes them.
12. **Git links** ([Git links](git-links.md)): `issueGitLinksOf` reads the issue's link files and checks them in local Git, as `issue show` does, but with the project folder in place of the caller's, so only the bound checkouts and the project folder are asked; the same current links are what evidence is compared with. Links that can't be read are the warning `git_links.unreadable`, never a failure.
    None, no section; else `## Git links` after Repositories, a line that a branch is not proof of merge, then one line per current link, newest first (`- ATL-44-g2 PR #812 (github.com/acme/atlas): merged (told by dana); merge commit 3310adc9e1f0 is in local main`), at most `CONTEXT_ROW_LIMIT` offered (the rest one `limit` omission).
    The pack checks the links in the project folder and the bound checkouts, never the caller's folder, so it can say "not found locally" where `issue show` run from an unbound code checkout finds the commit.
    Each line is filled whole or left out (`budget`) after the comments (step 5c), so links never push out the body, the instructions or a comment; both omissions are read with `issue_links <ref>`. Each offered link's newest record is a source of kind `git_link`, and `sections.git_links` holds those in the JSON form. Derived execution links are not in it.

## What it decides

- **Completion:** each state in the current state's `next` (every other state, in workflow order, for `any`) with its gates and whether the move is allowed now, judged by `moveReasons` with the caller's claim; the submit target, the first `review`-category state reachable now;
  the route to done, the shortest path by `next` to a `done`-category state, ties broken by workflow order;
  and `done`: the state at the end of that route, its gates, and the reasons they give now, the transition aside (null with no route). The issue's review and evidence files are read only when a state requires a completion gate ([moves](moves.md)); a folder that can't be read is the warning `reviews.unreadable` and the gates are judged without its files.
  The Markdown says `- Done: done (Done) still needs: the plan has no approval; AC-1 has no evidence`, or that it has what it needs, only when that state has gates of its own.
  When the issue's review or evidence folder can't be read, the plan and evidence gates are left unjudged rather than judged on no files: their reasons are left out, the move, submit or `done` lists them in `unjudged` and isn't allowed, the Markdown says `plan_approval and observed_evidence can't be judged now` (`evidence unknown` in the moves table), and the warning is the folder's (`reviews.unreadable` or `evidence.unreadable`).
  A reason mid-sentence lowers only ShipFR's own first words (`The`, `A`, `An`, `Moving`, `Someone`, `Submitting`, `No`): an ID, a state's label or a person's name stays as written. Earlier packs lowered any first letter (`sHIP-12 is To Do`), so packs with such reasons change.
- **Left out by limit:** rows past `CONTEXT_ROW_LIMIT` are one `limit` omission per section.
- **The answer:** `renderContextPack` returns the Markdown, its size, the pack revision and what it left out or cut; `context.budget_too_small` (with `details.required_bytes`) when the required parts alone don't fit.
  `sources` lists every file read in the pack's order with `included` (`whole`, `cut` or `omitted`), and the `context.omitted` warning is added when anything was left out or cut.
  The JSON form carries the same content as `sections`, with the same `pack_revision`.

## Same inputs, same bytes

Nothing in the pack depends on time beyond the claim's liveness, on the session, or on a path outside the project other than the bound checkouts this machine's registry records (as it holds `runtime.sqlite`'s claims), never on the folder the call came from:
the same files, claims, caller and arguments give the same bytes. The Git links' proof is the one exception to "files only": what local Git answers in the bound checkouts and the project folder, never the caller's folder.
`packages/core/test/context.test.ts` checks the ADR's two examples byte for byte, the cut and omission rules, and that a run writes nothing; `apps/shipfr/test/context.test.ts` checks the same bytes in-process, through the service and over MCP.

## A pack to share

`share` asks for a pack that may leave this machine ([ADR 0015](../../../docs/adr/0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-26-a-pack-to-share-ship-419)). The service sets it for a page's call, `here` on loopback and `network` off it; no other caller can.

- Every part is masked (`redactValue`, [secrets](secrets.md)) before `renderContextPack` fills the budget, and so are the answer and its warnings.
- ShipFR adds no path of this machine to the pack's text: a bound repository's `local_path` is `""`, shown as `bound on this machine`.
- The answer's `project.path` is still the project's folder. The service blanks it for a page on another machine.
- With `network`, `AGENTS.md` is left out as `not_shared`.
- The answer has `shared`, with the masked title.

`packages/core/test/context-share.test.ts` plants a secret in every part, cuts a private key at many budgets, and checks that a pack with nothing to mask is the plain one.
