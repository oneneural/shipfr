# Architecture decision records

Lasting product and architecture choices for ShipFR, one record each (decision-6). The tracker, the ShipFR project SHIP ([AGENTS.md](../../AGENTS.md#the-tracker)), keeps the founder's decisions and links to these records. Older records name decisions "in the workspace tracker": the same IDs, moved into SHIP with their history.

## Writing one

- **Name:** `NNNN-short-title.md`, numbered in order, lowercase kebab-case.
- **Sections:** status, date and task; context; decision; alternatives considered; consequences.
- **Status:** `proposed` while under review, `accepted` once the founder approves it, `superseded by NNNN` when a later record replaces it. An accepted record is not rewritten. A change that keeps its decision is a dated section in that record (`## YYYY-MM-DD: what changed (SHIP-n)`), noted beside its status in the index; a change that reverses it is a new record that supersedes it (founder, 2026-12-03, decision-37).

## Index

| Record | Status |
| --- | --- |
| [0001: File format v1 for projects and issues](0001-file-format-v1.md) | accepted; amended 2026-12-03 ([repositories and the home](0001-file-format-v1.md#2026-12-03-repositories-and-projects-in-the-shipfr-home-ship-2821), SHIP-282.1; [dotted IDs, parents, milestones and imported records](0001-file-format-v1.md#2026-12-03-dotted-ids-parents-milestones-and-imported-records-ship-2822), SHIP-282.2) |
| [0002: Ship shipfr as one bundled file](0002-ship-shipfr-as-one-bundled-file.md) | accepted |
| [0003: One local service per user](0003-one-local-service-per-user.md) | accepted |
| [0004: MCP through the local service](0004-mcp-through-the-local-service.md) | accepted |
| [0005: Live changes from the local service](0005-live-changes-from-the-local-service.md) | accepted |
| [0006: Watching project files](0006-watching-project-files.md) | accepted; amended 2026-12-02 ([dropped events](0006-watching-project-files.md#2026-12-02-dropped-events-ship-1311), SHIP-13.11), 2026-12-03 ([mounted documents](0006-watching-project-files.md#2026-12-03-mounted-documents-ship-1312), SHIP-13.12; [workflow files](0006-watching-project-files.md#2026-12-03-workflow-files-ship-272), SHIP-272; [the stop's wait](0006-watching-project-files.md#2026-12-03-the-stop-waits-for-the-watchers-closes-ship-275), SHIP-275; [synchronous document reads](0006-watching-project-files.md#2026-12-03-documents-are-read-synchronously-ship-279), SHIP-279) |
| [0007: The web app: packaging and sign-in](0007-the-web-app-packaging-and-sign-in.md) | accepted |
| [0008: Worktrees share the registered checkout's issue queue](0008-worktrees-share-the-registered-checkouts-queue.md) | accepted; amended 2026-12-03 ([the home and bindings](0008-worktrees-share-the-registered-checkouts-queue.md#2026-12-03-the-shipfr-home-and-repository-bindings-ship-2821), SHIP-282.1) |
| [0009: Claims are leases in the runtime store](0009-claims-are-leases-in-the-runtime-store.md) | accepted; amended 2026-12-03 ([executions](0009-claims-are-leases-in-the-runtime-store.md#2026-12-03-executions-ship-2771), SHIP-277.1) |
| [0010: Documents are mounted in place and linked by path](0010-documents-are-mounted-in-place-and-linked-by-path.md) | accepted; amended 2026-12-03 ([writable documents, record IDs and the decisions mount](0010-documents-are-mounted-in-place-and-linked-by-path.md#2026-12-03-writable-documents-record-ids-and-the-decisions-mount-ship-2822), SHIP-282.2) |
| [0011: Search through an index ShipFR can always rebuild](0011-search-through-a-rebuildable-index.md) | accepted |
| [0012: Workflows, acceptance criteria and blocks in file format v1](0012-workflows-acceptance-criteria-and-blocks.md) | accepted; amended 2026-12-03 ([body sections, the imported workflow and SHIP's workflow file](0012-workflows-acceptance-criteria-and-blocks.md#2026-12-03-body-sections-the-imported-workflow-and-ships-workflow-file-ship-2822), SHIP-282.2) |
| [0013: Ready work, next, cross-project dependencies and archived projects](0013-ready-work-next-cross-project-dependencies-and-archived-projects.md) | accepted |
| [0014: Agent profiles, executions, handoffs and reconnects](0014-agent-profiles-executions-handoffs-and-reconnects.md) | accepted by the coordinator (decision-40, 3-A); for the founder's later review |
| [0015: The context pack, and MCP setup and preflight](0015-the-context-pack-and-mcp-setup-and-preflight.md) | accepted by the coordinator (decision-40, 3-A); for the founder's later review; amended 2026-12-03 ([setup as built](0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-03-setup-the-doctor-and-server_info-as-built-ship-2782), SHIP-278.2; [the context pack as built](0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-03-the-context-pack-as-built-ship-2783), SHIP-278.3; [a wrapper on PATH](0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-03-a-wrapper-on-path-is-this-shipfr-ship-2784), SHIP-278.4; [bound repositories](0015-the-context-pack-and-mcp-setup-and-preflight.md#2026-12-03-bound-repositories-and-the-home-ship-2821), SHIP-282.1) |
| [0016: The ShipFR home and repository bindings](0016-the-shipfr-home-and-repository-bindings.md) | accepted, 2026-12-03, by the coordinator under founder answer 3-A (decision-40); listed for the founder's review |
| [0017: Subtasks, milestones, decisions, writable documents and the Backlog.md import](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md) | accepted, 2026-12-03, by the coordinator under founder answer 3-A (decision-40); listed for the founder's review; amended 2026-12-03 ([body sections and list filters as built](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#2026-12-03-body-sections-and-list-filters-as-built-ship-2828), SHIP-282.8) and 2026-12-04 ([Backlog.md 1.57 folders](0017-subtasks-milestones-decisions-writable-documents-and-the-backlog-import.md#2026-12-04-backlogmd-157-folders-ship-290), SHIP-290) |
