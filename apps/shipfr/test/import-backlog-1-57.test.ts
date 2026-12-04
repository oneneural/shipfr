import { cpSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
	BacklogImportApplied,
	BacklogImportCheck,
	BacklogImportReport,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine, snapshot, success } from "./harness.ts";

// SHIP-290: a Backlog.md 1.57 project (settings in backlog.config.yml beside backlog/, MoSCoW priorities, a level-1
// heading inside a plan, a project-wide Definition of Done) imports without a refusal, and the check finds no
// difference. The fixture is synthetic (decision-47).

type M = ReturnType<typeof machine>;

async function setUp(): Promise<{ m: M; source: string; atlas: string }> {
	const m = machine();
	expect((await m.run(["project", "create", "ATL", "--name", "Atlas"])).code).toBe(0);
	const source = join(m.home, "atlas-work");
	cpSync(join(import.meta.dirname, "fixtures", "backlog-1-57"), source, { recursive: true });
	return { m, source, atlas: join(m.home, "ShipFR", "atlas") };
}

const importOf = (folder: string): string[] => ["import", "backlog", folder, "--project", "ATL"];

describe("shipfr import backlog with a Backlog.md 1.57 project", () => {
	it("plans the same from the backlog folder and from the project's root, refusing nothing", async () => {
		const { m, source } = await setUp();
		const before = snapshot(source);
		const fromBacklog = success<BacklogImportReport>(
			await m.run([...importOf("atlas-work/backlog"), "--dry-run", "--json"]),
		).data;
		const fromRoot = success<BacklogImportReport>(
			await m.run([...importOf("atlas-work"), "--dry-run", "--json"]),
		).data;
		expect(fromRoot).toStrictEqual(fromBacklog);
		expect(fromBacklog.valid).toBe(true);
		expect(fromBacklog.invalid).toStrictEqual([]);
		expect(fromBacklog.source).toMatchObject({
			config: "../backlog.config.yml",
			files: 6,
			project_name: "Atlas",
			task_prefix: "atl",
		});
		expect(fromBacklog.fields).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ kind: "task", from: "priority", kept: "changed", records: 4 }),
				expect.objectContaining({
					kind: "config",
					from: "definition_of_done",
					to: "extensions.backlog.config.definition_of_done",
				}),
				expect.objectContaining({
					kind: "config",
					from: "definition_of_done",
					to: ".shipfr/workflows/atl.md definition_of_done",
				}),
			]),
		);
		const text = await m.run([...importOf("atlas-work/backlog"), "--dry-run"]);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("task prefix atl, settings in ../backlog.config.yml");
		expect(text.stdout).toMatch(/config +definition_of_done +\.shipfr\/workflows\/atl\.md/);
		expect(snapshot(source)).toStrictEqual(before);
	});

	it("imports it, and the check finds no difference", async () => {
		const { m, source, atlas } = await setUp();
		const before = snapshot(source);
		const folder = "atlas-work/backlog";
		const report = success<BacklogImportReport>(
			await m.run([...importOf(folder), "--dry-run", "--json"]),
		).data;
		const run = await m.run([
			...importOf(folder),
			"--apply",
			"--source-revision",
			report.source.revision,
			"--json",
		]);
		expect(run.code).toBe(0);
		expect(success<BacklogImportApplied>(run).data.written).toBe(report.files.length);

		const issues = join(atlas, ".shipfr", "issues");
		const read = (id: string): string =>
			readFileSync(
				join(issues, readdirSync(issues).find((n) => n.startsWith(`${id}-`)) ?? ""),
				"utf8",
			);
		expect(read("ATL-1")).toContain("\npriority: high\n");
		expect(read("ATL-2")).toContain("\npriority: medium\n");
		expect(read("ATL-3")).toContain("\npriority: low\n");
		expect(read("ATL-4")).not.toMatch(/\npriority:/);
		expect(read("ATL-4")).toMatch(/\n {4}priority: "?later"?\n/);
		expect(read("ATL-1")).toContain("### Sign-up plan\n\n#### Form\n\n##### Fields\n");
		expect(readFileSync(join(atlas, ".shipfr", "workflows", "atl.md"), "utf8")).toContain(
			'definition_of_done:\n  - "Tests pass"\n  - "Docs updated"\n',
		);

		// ShipFR reads them: the plan's level-1 heading no longer ends the section.
		const show = await m.run(["issue", "show", "ATL-1", "--project", "ATL", "--json"]);
		expect(show.code).toBe(0);
		const list = success<{ issues: { id: string; priority: string | null }[] }>(
			await m.run(["issue", "list", "--project", "ATL", "--json"]),
		).data.issues;
		expect(Object.fromEntries(list.map((i) => [i.id, i.priority]))).toStrictEqual({
			"ATL-1": "high",
			"ATL-2": "medium",
			"ATL-3": "low",
			"ATL-4": null,
		});

		for (const from of [folder, "atlas-work"]) {
			const verify = await m.run([...importOf(from), "--verify", "--json"]);
			expect(verify.code).toBe(0);
			const check = success<BacklogImportCheck>(verify).data;
			expect(check.differences).toStrictEqual([]);
			expect(check.counts.find((c) => c.kind === "task")).toMatchObject({
				compared: 4,
				differing: 0,
			});
		}
		expect(snapshot(source)).toStrictEqual(before);
	});
});
