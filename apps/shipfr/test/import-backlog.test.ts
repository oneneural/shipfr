import { cpSync } from "node:fs";
import { join } from "node:path";
import type { BacklogImportReport } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";

// SHIP-282.9: `shipfr import backlog-md <folder> --dry-run` (alias `backlog`, ADR 0017) reads a Backlog.md folder and the project, reports
// what it would write and what doesn't map, and writes nothing to either.

type M = ReturnType<typeof machine>;

/** A project made with `project create` in the machine's home, and a copy of a Backlog.md fixture beside it. */
async function setUp(
	fixture = "backlog-project",
): Promise<{ m: M; source: string; atlas: string }> {
	const m = machine();
	expect((await m.run(["project", "create", "ATL", "--name", "Atlas"])).code).toBe(0);
	const source = join(m.home, "backlog");
	cpSync(join(import.meta.dirname, "fixtures", fixture), source, { recursive: true });
	return { m, source, atlas: join(m.home, "ShipFR", "atlas") };
}

const DRY_RUN = ["import", "backlog", "backlog", "--project", "ATL", "--dry-run"];

describe("shipfr import backlog --dry-run", () => {
	it("reports every planned file and what doesn't map, and touches neither the source nor the project (AC1, AC2)", async () => {
		const { m, source, atlas } = await setUp();
		const before = { source: snapshot(source), atlas: snapshot(atlas), data: snapshot(m.data) };

		const json = await m.run([...DRY_RUN, "--json"]);
		expect(json.code).toBe(0);
		const report = success<BacklogImportReport>(json).data;
		const text = await m.run(DRY_RUN);
		expect(text.code).toBe(0);

		// The source, the project and the data folder are byte for byte, mode and mtime as they were.
		expect(snapshot(source)).toStrictEqual(before.source);
		expect(snapshot(atlas)).toStrictEqual(before.atlas);
		expect(snapshot(m.data)).toStrictEqual(before.data);

		expect(report.mode).toBe("dry_run");
		expect(report.valid).toBe(true);
		expect(report.empty_target).toBe(true);
		expect(report.source.files).toBe(17);
		expect(report.source.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(report.counts.map((c) => [c.kind, c.total, c.statuses])).toStrictEqual([
			["task", 6, { "In Progress": 1, Done: 2, "To Do": 1, Review: 1, Backlog: 1 }],
			["archived_task", 1, { "To Do": 1 }],
			["draft", 1, { Draft: 1 }],
			["milestone", 2, { "(none)": 2 }],
			["archived_milestone", 0, {}],
			["document", 2, { "(none)": 2 }],
			["decision", 4, { accepted: 1, superseded: 1, proposed: 1, rejected: 1 }],
		]);
		expect(report.statuses).toStrictEqual([
			{ from: "Backlog", to: "backlog" },
			{ from: "To Do", to: "todo" },
			{ from: "In Progress", to: "in_progress" },
			{ from: "Review", to: "review" },
			{ from: "Done", to: "done" },
		]);
		expect(report.workflow).toBe(".shipfr/workflows/atl.md");
		expect(report.files.map((f) => [f.path, f.status])).toStrictEqual([
			[".shipfr/workflows/atl.md", null],
			[".shipfr/milestones/m-0-groundwork.md", "open"],
			[".shipfr/milestones/m-1-email-sign-in.md", "open"],
			["docs/doc-1-product-roadmap.md", null],
			["docs/guides/doc-2-writing-guide.md", null],
			["decisions/decision-1-use-one-email-provider.md", "accepted"],
			["decisions/decision-2-store-codes-in-memory.md", "superseded"],
			["decisions/decision-3-store-codes-in-the-database.md", "proposed"],
			["decisions/decision-4-send-codes-by-text-message.md", "rejected"],
			[".shipfr/issues/ATL-1-sign-in-by-email.md", "in_progress"],
			[".shipfr/issues/ATL-1.1-send-the-code.md", "done"],
			[".shipfr/issues/ATL-1.2-check-the-code.md", "todo"],
			[".shipfr/issues/ATL-2-pick-an-email-provider.md", "done"],
			[".shipfr/issues/ATL-3-review-the-sign-in-page-with-the-design-notes-the.md", "review"],
			[".shipfr/issues/ATL-4-write-the-sign-in-guide.md", "backlog"],
			[".shipfr/issues/ATL-5-sign-in-with-a-password.md", "canceled"],
			[".shipfr/issues/ATL-6-sign-in-with-a-passkey.md", "backlog"],
		]);
		// Name-based UIDs (ADR 0017): UUIDv5 of `task:ATL-1` in the project's UID, so a second run gives the same.
		expect(report.files.find((f) => f.id === "ATL-1")?.uid).toBe(
			"16bfc145-0c6c-5200-a916-f7b5db84dc60",
		);
		expect(report.lossy.map((l) => l.item)).toEqual(
			expect.arrayContaining([
				"section_markers",
				"criteria_ids",
				"headings_demoted",
				"assignee",
				"archived",
				"draft",
				"config_settings",
			]),
		);
		expect(report.fields).toEqual(
			expect.arrayContaining([
				{ kind: "task", from: "parent_task_id", to: "parent_uid", records: 2, kept: "changed" },
				{ kind: "task", from: "dependencies", to: "blocked_by", records: 4, kept: "changed" },
				{ kind: "task", from: "milestone", to: "milestone_uid", records: 6, kept: "changed" },
			]),
		);
		expect(report.collisions).toStrictEqual([]);
		expect(report.unresolved).toStrictEqual([]);
		expect(report.references).toStrictEqual([
			{
				record: "ATL-1",
				field: "references",
				value: "docs/research/notes.md",
				resolves: false,
				document: null,
			},
			{
				record: "ATL-1",
				field: "references",
				value: "docs/design/flow.svg",
				resolves: false,
				document: null,
			},
		]);
		expect(report.finished_milestones).toStrictEqual(["m-0"]);
		expect(report.invalid).toStrictEqual([]);

		expect(text.stderr).toBe("");
		expect(text.stdout).toContain("Dry run: import from Backlog.md into ATL. Nothing was written.");
		expect(text.stdout).toContain("Workflow    writes .shipfr/workflows/atl.md");
		expect(text.stdout).toMatch(
			/task {11}6 {6}In Progress 1, Done 2, To Do 1, Review 1, Backlog 1/,
		);
		expect(text.stdout).toContain("ATL-1   references  docs/research/notes.md  not a document");
		expect(text.stdout).toContain(".shipfr/issues/ATL-5-sign-in-with-a-password.md");
		expect(text.stdout).toContain("Every planned record passes ShipFR's checks.");
	});

	it("lists a record it would refuse with its diagnostics and exits 5, still writing nothing (AC3)", async () => {
		const { m, source, atlas } = await setUp("backlog-unmovable");
		const before = { source: snapshot(source), atlas: snapshot(atlas) };

		const json = await m.run([...DRY_RUN, "--json"]);
		expect(json.code).toBe(5);
		const error = failed(json).error;
		expect(error.code).toBe("import.records_invalid");
		const report = error.details.report as BacklogImportReport;
		expect(report.valid).toBe(false);
		expect(report.invalid).toStrictEqual([
			{
				record: "ATL-1",
				kind: "task",
				source: "tasks/atl-1 - Plan-the-launch.md",
				path: ".shipfr/issues/ATL-1-plan-the-launch.md",
				// The level-1 heading moves its section down two levels (SHIP-290), which the level-6 one can't.
				diagnostics: [
					expect.objectContaining({
						code: "import.heading_unmovable",
						severity: "error",
						line: 24,
						message: expect.stringContaining("two levels"),
					}),
				],
			},
		]);
		// The other task still plans.
		expect(report.files.map((f) => f.id)).toContain("ATL-2");

		// The text run prints the whole report, then the error, and exits 5 too.
		const text = await m.run(DRY_RUN);
		expect(text.code).toBe(5);
		expect(text.stdout).toContain("Refused or invalid records");
		expect(text.stdout).toContain("ATL-1  task  tasks/atl-1 - Plan-the-launch.md");
		expect(text.stdout).toContain("(import.heading_unmovable)");
		expect(text.stderr).toContain("(import.records_invalid)");

		expect(snapshot(source)).toStrictEqual(before.source);
		expect(snapshot(atlas)).toStrictEqual(before.atlas);
	});

	it("runs as backlog-md, and as backlog, the alias v0.10 released, with the same report (SHIP-293.1)", async () => {
		const { m } = await setUp();
		const named = await m.run(["import", "backlog-md", ...DRY_RUN.slice(2), "--json"]);
		const alias = await m.run([...DRY_RUN, "--json"]);
		expect(named.code).toBe(0);
		expect(alias.code).toBe(0);
		expect(success<BacklogImportReport>(named).command).toBe("import.backlog-md");
		expect(success<BacklogImportReport>(alias).command).toBe("import.backlog-md");
		expect(success<BacklogImportReport>(named).data).toStrictEqual(
			success<BacklogImportReport>(alias).data,
		);
		const text = await m.run(["import", "backlog-md", ...DRY_RUN.slice(2)]);
		expect(text.stdout).toBe((await m.run(DRY_RUN)).stdout);
	});

	it("refuses without --dry-run, and a folder that isn't Backlog.md's", async () => {
		const { m } = await setUp();
		const without = await m.run(["import", "backlog", "backlog", "--project", "ATL", "--json"]);
		expect(without.code).toBe(2);
		expect(failed(without).error.code).toBe("invalid_input");
		expect(failed(without).command).toBe("import.backlog-md");

		const notBacklog = await m.run([
			"import",
			"backlog",
			"backlog/tasks",
			"--project",
			"ATL",
			"--dry-run",
			"--json",
		]);
		expect(notBacklog.code).toBe(5);
		expect(failed(notBacklog).error).toMatchObject({
			code: "import.source_invalid",
			details: { reason: "not_backlog" },
		});
	});

	it("gives the same report through the service as in-process", async () => {
		const { m } = await setUp();
		const inProcess = success<BacklogImportReport>(await m.run([...DRY_RUN, "--json"])).data;
		await startService(m);
		const run = shipfr([...DRY_RUN, "--json"], m.home, m);
		expect(run.code).toBe(0);
		expect(success<BacklogImportReport>({ ...run, code: run.code ?? -1 }).data).toStrictEqual(
			inProcess,
		);
	});
});
