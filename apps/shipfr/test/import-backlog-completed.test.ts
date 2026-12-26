import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	BacklogImportApplied,
	BacklogImportCheck,
	BacklogImportReport,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, type Run, snapshot, success } from "./harness.ts";

// SHIP-582: Backlog.md moves a finished task to `completed/`. The import brings it in as the finished issue it is, and
// names whatever else of the folder it doesn't read, so that a check never says nothing was lost while something was.

type M = ReturnType<typeof machine>;

const CONFIG =
	'project_name: "Shop"\nstatuses: ["To Do", "In Progress", "Done"]\ndefault_status: "To Do"\ntask_prefix: "task"\n';

/** A task file as Backlog.md writes it; `extra` lines go into the frontmatter. */
function task(id: string, title: string, status: string, extra: readonly string[] = []): string {
	return [
		"---",
		`id: ${id}`,
		`title: ${title}`,
		`status: ${status}`,
		"assignee: []",
		"created_date: '2025-09-20 12:00'",
		"updated_date: '2025-09-28 08:30'",
		"labels: [shop]",
		...(extra.some((line) => line.startsWith("dependencies:")) ? [] : ["dependencies: []"]),
		...extra,
		"---",
		"",
		"## Description",
		"",
		"<!-- SECTION:DESCRIPTION:BEGIN -->",
		`Text of ${id}.`,
		"<!-- SECTION:DESCRIPTION:END -->",
		"",
	].join("\n");
}

async function setUp(files: Readonly<Record<string, string>>): Promise<{
	m: M;
	source: string;
	shop: string;
	put: (path: string, text: string) => void;
}> {
	const m = machine();
	expect((await m.run(["project", "create", "SHOP", "--name", "Shop"])).code).toBe(0);
	const source = join(m.home, "backlog");
	const put = (path: string, text: string): void => {
		mkdirSync(join(source, path, ".."), { recursive: true });
		writeFileSync(join(source, path), text);
	};
	put("config.yml", CONFIG);
	for (const [path, text] of Object.entries(files)) put(path, text);
	return { m, source, shop: join(m.home, "ShipFR", "shop"), put };
}

const IMPORT = ["import", "backlog-md", "backlog", "--project", "SHOP"];

async function dryRun(m: M): Promise<BacklogImportReport> {
	return success<BacklogImportReport>(await m.run([...IMPORT, "--dry-run", "--json"])).data;
}

async function apply(m: M): Promise<Run> {
	const report = await dryRun(m);
	return m.run([...IMPORT, "--apply", "--source-revision", report.source.revision, "--json"]);
}

/** The project's issues by their readable ID, each frontmatter key with its text (a list's items joined). */
function issues(shop: string): Map<string, Record<string, string>> {
	const folder = join(shop, ".shipfr", "issues");
	return new Map(
		readdirSync(folder).map((name) => {
			const [, block = ""] = readFileSync(join(folder, name), "utf8").split("---\n");
			const data: Record<string, string> = {};
			for (const [, key = "", rest = ""] of block.matchAll(
				/^([a-z_]+):((?: .*)?(?:\n {2}- .*)*)$/gm,
			)) {
				data[key] = rest
					.split("\n")
					.map((line) => line.replace(/^ {2}- | /, "").replaceAll('"', ""))
					.filter((line) => line !== "")
					.join(",");
			}
			return [data.id ?? "", data] as const;
		}),
	);
}

const SHOP = {
	"tasks/task-3 - Ship-checkout.md": task("TASK-3", "Ship checkout", "To Do", [
		"dependencies: [TASK-1]",
	]),
	"tasks/task-2.1 - Compare-fees.md": task("TASK-2.1", "Compare fees", "In Progress", [
		"parent_task_id: TASK-2",
	]),
	"completed/task-1 - Set-up-payments.md": task("TASK-1", "Set up payments", "Done"),
	"completed/task-2 - Choose-a-provider.md": task("TASK-2", "Choose a provider", "Done"),
	"completed/task-2.2 - Ask-for-prices.md": task("TASK-2.2", "Ask for prices", "Done", [
		"parent_task_id: TASK-2",
		"dependencies: [TASK-2.1]",
	]),
	"archive/tasks/task-4 - Old-idea.md": task("TASK-4", "Old idea", "To Do"),
};

describe("shipfr import backlog-md with a completed/ folder", () => {
	it("imports each finished task as the issue it is, with its links both ways", async () => {
		const { m, source, shop } = await setUp(SHOP);
		const before = snapshot(source);
		const report = await dryRun(m);
		expect(report.counts.find((c) => c.kind === "task")).toStrictEqual({
			kind: "task",
			total: 5,
			statuses: { Done: 3, "In Progress": 1, "To Do": 1 },
		});
		expect(report.unresolved).toStrictEqual([]);
		expect(report.lossy.find((l) => l.item === "completed")?.records).toBe(3);
		expect(report.source.skipped).toStrictEqual([]);

		expect((await apply(m)).code).toBe(0);
		const byId = issues(shop);
		const uid = (id: string): string | undefined => byId.get(id)?.uid;
		expect([...byId].map(([id, data]) => [id, data.status]).sort()).toStrictEqual([
			["SHOP-1", "done"],
			["SHOP-2", "done"],
			["SHOP-2.1", "in_progress"],
			["SHOP-2.2", "done"],
			["SHOP-3", "todo"],
			["SHOP-4", "canceled"],
		]);
		expect(byId.get("SHOP-1")).toMatchObject({
			title: "Set up payments",
			created_at: "2025-09-20T12:00:00Z",
			labels: expect.stringContaining("shop"),
		});
		expect(byId.get("SHOP-3")?.blocked_by).toBe(uid("SHOP-1"));
		expect(byId.get("SHOP-2.1")?.parent_uid).toBe(uid("SHOP-2"));
		expect(byId.get("SHOP-2.2")?.parent_uid).toBe(uid("SHOP-2"));
		expect(byId.get("SHOP-2.2")?.blocked_by).toBe(uid("SHOP-2.1"));

		const check = success<BacklogImportCheck>(await m.run([...IMPORT, "--verify", "--json"])).data;
		expect(check.equal).toBe(true);
		expect(check.counts[0]).toStrictEqual({ kind: "task", compared: 5, differing: 0 });
		expect(snapshot(source)).toStrictEqual(before);
	});

	it("keeps the status of a completed task that isn't finished, and names it", async () => {
		const { m, shop } = await setUp({
			"completed/task-1 - Half-done.md": task("TASK-1", "Half done", "In Progress"),
			"completed/task-2 - All-done.md": task("TASK-2", "All done", "Done"),
		});
		const text = await m.run([...IMPORT, "--dry-run"]);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("TASK-1 (In Progress)");
		expect(text.stdout).not.toContain("TASK-2 (Done)");
		expect((await apply(m)).code).toBe(0);
		expect(issues(shop).get("SHOP-1")?.status).toBe("in_progress");
	});

	it("refuses an ID that is in tasks/ and in completed/, naming both files, and writes nothing", async () => {
		const { m, shop } = await setUp({
			"tasks/task-1 - Pay.md": task("TASK-1", "Pay", "To Do"),
			"completed/task-1 - Pay.md": task("task-1", "Pay", "Done"),
		});
		const run = failed(await m.run([...IMPORT, "--dry-run", "--json"]));
		expect(run.error.code).toBe("import.records_invalid");
		const invalid = (run.error.details?.report as BacklogImportReport | undefined)?.invalid ?? [];
		expect(invalid.map((r) => r.source).sort()).toStrictEqual([
			"completed/task-1 - Pay.md",
			"tasks/task-1 - Pay.md",
		]);
		const said = invalid.map((r) => r.diagnostics.map((d) => d.message).join(" ")).join("\n");
		expect(said).toContain("(completed/task-1 - Pay.md)");
		expect(said).toContain("(tasks/task-1 - Pay.md)");
		expect(readdirSync(join(shop, ".shipfr"))).not.toContain("issues");
	});

	it("imports a record whose name ends in .MD", async () => {
		const { m, shop } = await setUp({
			"tasks/task-1 - One.MD": task("TASK-1", "One", "To Do"),
			"completed/task-2 - Zwei-Überprüfung.MD": task("TASK-2", "Zwei Überprüfung", "Done"),
		});
		expect((await apply(m)).code).toBe(0);
		expect([...issues(shop).keys()].sort()).toStrictEqual(["SHOP-1", "SHOP-2"]);
	});

	it("names what it doesn't read in the dry run, the import and the check, which then finds a difference", async () => {
		const { m } = await setUp({
			...SHOP,
			"archive/docs/doc-1 - Old-guide.md": "---\nid: doc-1\ntitle: Old guide\n---\n\nOld.\n",
			"tasks/later/task-9 - Nested.md": task("TASK-9", "Nested", "To Do"),
			"docs/plan.png": "png\n",
		});
		const names = ["archive/docs/", "docs/plan.png", "tasks/later/"];
		const report = await dryRun(m);
		expect(report.source.skipped?.map((e) => e.path)).toStrictEqual(names);
		const dry = (await m.run([...IMPORT, "--dry-run"])).stdout;
		expect(dry).toContain("Not read (3 entries)");
		for (const name of names) expect(dry).toContain(name);

		const applied = await m.run([
			...IMPORT,
			"--apply",
			"--source-revision",
			report.source.revision,
		]);
		expect(applied.code).toBe(0);
		for (const name of names) expect(applied.stdout).toContain(name);

		const json = await m.run([...IMPORT, "--verify", "--json"]);
		const verify = failed(json);
		expect(json.code).toBe(5);
		expect(verify.error.code).toBe("import.differences");
		const check = verify.error.details?.report as BacklogImportCheck | undefined;
		expect(check?.source.skipped?.map((e) => e.path)).toStrictEqual(names);
		expect(check?.differences.map((d) => [d.level, d.kind, d.source, d.field])).toStrictEqual([
			["source", "file", "archive/docs/", "record"],
			["source", "file", "tasks/later/", "record"],
		]);
		const text = (await m.run([...IMPORT, "--verify"])).stdout;
		expect(text).not.toContain("No differences");
		for (const name of names) expect(text).toContain(name);
	});

	it("says that other files were not imported when only those were left out", async () => {
		const { m } = await setUp({ ...SHOP, "docs/plan.png": "png\n" });
		const applied = success<BacklogImportApplied>(await apply(m)).data;
		expect(applied.source.skipped?.map((e) => e.path)).toStrictEqual(["docs/plan.png"]);
		const text = await m.run([...IMPORT, "--verify"]);
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("docs/plan.png");
		expect(text.stdout).toContain("1 entry of the source was not imported");
	});
});
