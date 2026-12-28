import { spawn } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	BacklogImportApplied,
	BacklogImportCheck,
	BacklogImportReport,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { bindTestPort } from "../../../test/ports.ts";
import { diedAt } from "./crash-point.ts";
import { failed, machine, type Run, snapshot, success } from "./harness.ts";
import { serviceFiles, startService } from "./service-harness.ts";

// SHIP-582: a project imported before `completed/` was read. `--completed` brings in the finished tasks that import left
// out, and only those: no file that was there is written, and a task somebody removed since never comes back.

type M = ReturnType<typeof machine>;

const CONFIG =
	'project_name: "Shop"\nstatuses: ["To Do", "In Progress", "Done"]\ntask_prefix: "task"\n';

function task(id: string, status: string, extra: readonly string[] = []): string {
	const deps = extra.some((line) => line.startsWith("dependencies:")) ? [] : ["dependencies: []"];
	return [
		"---",
		`id: ${id}`,
		`title: Task ${id}`,
		`status: ${status}`,
		"assignee: []",
		"created_date: '2025-09-20 12:00'",
		"updated_date: '2025-09-28 08:30'",
		"labels: []",
		...deps,
		...extra,
		"---",
		"",
		"## Description",
		"",
		`Text of ${id}.`,
		"",
	].join("\n");
}

const OPEN = {
	"tasks/task-3 - A.md": task("TASK-3", "To Do", ["dependencies: [TASK-1, TASK-4]"]),
	"tasks/task-4 - B.md": task("TASK-4", "To Do"),
	"tasks/task-2.1 - C.md": task("TASK-2.1", "In Progress", ["parent_task_id: TASK-2"]),
	"milestones/m-0 - Launch.md": "---\nid: m-0\ntitle: Launch\n---\n\nLaunch.\n",
	"docs/doc-1 - Guide.md": "---\nid: doc-1\ntitle: Guide\n---\n\nGuide.\n",
};
const FINISHED = {
	"completed/task-1 - D.md": task("TASK-1", "Done", ["milestone: m-0", "documentation: [doc-1]"]),
	"completed/task-2 - E.md": task("TASK-2", "Done"),
	"completed/task-2.2 - F.md": task("TASK-2.2", "Done", [
		"parent_task_id: TASK-2",
		"dependencies: [TASK-4]",
	]),
	"completed/task-9 - G.md": task("TASK-9", "Done"),
};

interface Setup {
	readonly m: M;
	readonly source: string;
	readonly shop: string;
	readonly put: (path: string, text: string) => void;
}

const IMPORT = ["import", "backlog-md", "backlog", "--project", "SHOP"];
const ADD = [...IMPORT, "--completed"];

async function create(m: M, title: string): Promise<void> {
	const made = await m.run(["issue", "create", "--title", title, "--project", "SHOP"]);
	expect(made.code, made.stderr).toBe(0);
}

/** A project imported as a version that didn't read `completed/` did: from a folder without it, which it gets after. */
async function importedBefore(
	finished: Readonly<Record<string, string>> = FINISHED,
	/** How many issues the project had before the import. */
	mine = 0,
): Promise<Setup> {
	const m = machine();
	expect((await m.run(["project", "create", "SHOP", "--name", "Shop"])).code).toBe(0);
	for (let n = 1; n <= mine; n++) await create(m, `Before ${n}`);
	const source = join(m.home, "backlog");
	const put = (path: string, text: string): void => {
		mkdirSync(join(source, path, ".."), { recursive: true });
		writeFileSync(join(source, path), text);
	};
	for (const [path, text] of Object.entries({ "config.yml": CONFIG, ...OPEN })) put(path, text);
	const planned = await m.run([...IMPORT, "--dry-run", "--json"]);
	const { source: read, plan_revision } = success<BacklogImportReport>(planned).data;
	const revisions = ["--source-revision", read.revision, "--plan-revision", plan_revision];
	const imported = await m.run([...IMPORT, "--apply", ...revisions]);
	expect(imported.code, imported.stderr).toBe(0);
	for (const [path, text] of Object.entries(finished)) put(path, text);
	return { m, source, shop: join(m.home, "ShipFR", "shop"), put };
}

async function dryRun(m: M): Promise<BacklogImportReport> {
	return success<BacklogImportReport>(await m.run([...ADD, "--dry-run", "--json"])).data;
}

const applyArgs = (report: BacklogImportReport): string[] => [
	...ADD,
	"--apply",
	"--source-revision",
	report.source.revision,
	"--plan-revision",
	report.plan_revision,
];

const files = (shop: string): string[] => readdirSync(join(shop, ".shipfr", "issues")).sort();
const issue = (shop: string, id: string): string => {
	const name = files(shop).find((file) => file.startsWith(`${id}-`)) ?? "";
	return readFileSync(join(shop, ".shipfr", "issues", name), "utf8");
};
const uidOf = (shop: string, id: string): string =>
	/^uid: "(.+)"$/m.exec(issue(shop, id))?.[1] ?? "";
async function check(m: M): Promise<{ run: Run; report: BacklogImportCheck }> {
	const run = await m.run([...IMPORT, "--verify", "--json"]);
	const body = JSON.parse(run.code === 0 ? run.stdout : JSON.stringify(failed(run))) as {
		data?: BacklogImportCheck;
		error?: { details: { report: BacklogImportCheck } };
	};
	return { run, report: (body.data ?? body.error?.details.report) as BacklogImportCheck };
}

/** Every path that was there: the same bytes, mode and time; a folder's own time moves when a file is added to it. */
function expectUntouched(before: Record<string, string>, after: Record<string, string>): void {
	for (const [path, line] of Object.entries(before)) {
		if (line.endsWith(" ")) continue;
		expect([path, after[path]]).toStrictEqual([path, line]);
	}
}

describe("shipfr import backlog-md --completed", () => {
	it("adds the finished tasks an earlier import left out, and writes no file that was there", async () => {
		const { m, shop, source } = await importedBefore();
		// Later edits: a changed issue, a new one, and a claim.
		expect(
			(await m.run(["issue", "edit", "SHOP-4", "--priority", "high", "--project", "SHOP"])).code,
		).toBe(0);
		await create(m, "New");
		const claimed = await m.run([
			"issue",
			"claim",
			"SHOP-4",
			"--actor",
			"agent-1",
			"--project",
			"SHOP",
		]);
		expect(claimed.code, claimed.stderr).toBe(0);
		const claim = async (): Promise<unknown> =>
			success<{ claim: unknown }>(
				await m.run(["issue", "show", "SHOP-4", "--project", "SHOP", "--json"]),
			).data.claim;
		const held = await claim();
		expect(held).toMatchObject({ actor: "agent-1" });

		const second = failed(await m.run([...IMPORT, "--dry-run", "--json"]));
		expect(second.error.code).toBe("conflict.already_imported");
		expect(second.error.hint).toContain("--completed --dry-run");
		const verified = failed(await m.run([...IMPORT, "--verify", "--json"]));
		expect(verified.error.hint).toContain("--completed --dry-run");

		const before = { shop: snapshot(shop), source: snapshot(source) };
		const report = await dryRun(m);
		expect(snapshot(shop)).toStrictEqual(before.shop);
		expect(report.files.map((f) => f.source)).toStrictEqual(Object.keys(FINISHED));
		expect(report.counts.filter((c) => c.total > 0)).toStrictEqual([
			{ kind: "task", total: 4, statuses: { Done: 4 } },
		]);
		expect(report.completed).toMatchObject({ source_changed: false, present: 0, left_out: [] });
		expect(report.completed?.links).toStrictEqual([
			{
				record: "TASK-2.1",
				issue: "SHOP-2.1",
				field: "parent",
				target: "TASK-2",
				target_issue: "SHOP-2",
			},
			{
				record: "TASK-3",
				issue: "SHOP-3",
				field: "blocked_by",
				target: "TASK-1",
				target_issue: "SHOP-1",
			},
		]);

		const applied = success<BacklogImportApplied>(
			await m.run([...applyArgs(report), "--json"]),
		).data;
		expect(applied.written).toBe(4);
		expectUntouched(before.shop, snapshot(shop));
		expect(snapshot(source)).toStrictEqual(before.source);
		// The issue made since took SHOP-5, so every number of the source is free.
		expect(files(shop).map((f) => f.split("-").slice(0, 2).join("-"))).toStrictEqual([
			"SHOP-1",
			"SHOP-2",
			"SHOP-2.1",
			"SHOP-2.2",
			"SHOP-3",
			"SHOP-4",
			"SHOP-5",
			"SHOP-9",
		]);
		expect(issue(shop, "SHOP-1")).toMatch(/^status: done$/m);
		expect(issue(shop, "SHOP-1")).toMatch(/^milestone_uid: "/m);
		expect(issue(shop, "SHOP-1")).toContain("docs/doc-1-guide.md");
		expect(issue(shop, "SHOP-2.2")).toContain(`parent_uid: "${uidOf(shop, "SHOP-2")}"`);
		expect(issue(shop, "SHOP-2.2")).toContain(uidOf(shop, "SHOP-4"));
		expect(await claim()).toStrictEqual(held);

		// The links the report lists, made with the commands it prints; then only the person's own edit differs.
		const left = await check(m);
		expect(left.report.differences.map((d) => [d.record, d.field])).toStrictEqual([
			["TASK-2.1", "parent_uid"],
			["TASK-3", "blocked_by"],
			["TASK-4", "priority"],
		]);
		const text = (await m.run([...ADD, "--dry-run"])).stdout;
		expect(text).toContain("nothing to add");
		const commands = [...text.matchAll(/shipfr (issue (?:dep add|edit) .*)$/gm)].map(
			(c) => c[1] ?? "",
		);
		expect(commands).toHaveLength(2);
		for (const command of commands) expect((await m.run(command.split(" "))).code).toBe(0);
		expect((await check(m)).report.differences.map((d) => [d.record, d.field])).toStrictEqual([
			["TASK-4", "priority"],
		]);
		expect((await dryRun(m)).completed?.links).toStrictEqual([]);
	});

	it("gives a taken number's task and its subtasks the next free one, and renumbers no issue", async () => {
		const { m, shop } = await importedBefore({
			"completed/task-5 - H.md": task("TASK-5", "Done"),
			"completed/task-5.1 - I.md": task("TASK-5.1", "Done", ["parent_task_id: TASK-5"]),
			"completed/task-6 - J.md": task("TASK-6", "Done"),
		});
		await create(m, "Mine");
		const before = snapshot(shop);
		const report = await dryRun(m);
		expect(report.ids.map((i) => [i.from, i.to, i.kept])).toStrictEqual([
			["TASK-5", "SHOP-7", false],
			["TASK-5.1", "SHOP-7.1", false],
			["TASK-6", "SHOP-6", false],
		]);
		expect((await m.run(applyArgs(report))).code).toBe(0);
		expectUntouched(before, snapshot(shop));
		expect((await check(m)).report.differences).toStrictEqual([]);
	});

	it("refuses when the import read completed/ already, so a removed task doesn't come back", async () => {
		const { m, shop } = await importedBefore();
		// A project of its own, imported whole by this version.
		expect((await m.run(["project", "create", "WHOLE", "--name", "Whole"])).code).toBe(0);
		const whole = ["import", "backlog-md", "backlog", "--project", "WHOLE"];
		const { revision } = success<BacklogImportReport>(
			await m.run([...whole, "--dry-run", "--json"]),
		).data.source;
		expect((await m.run([...whole, "--apply", "--source-revision", revision])).code).toBe(0);
		const issues = join(shop, "..", "whole", ".shipfr", "issues");
		rmSync(join(issues, readdirSync(issues).find((f) => f.startsWith("WHOLE-9-")) ?? ""));
		const count = readdirSync(issues).length;
		for (const mode of [
			["--dry-run"],
			["--apply", "--source-revision", revision, "--plan-revision", revision],
		]) {
			const run = failed(await m.run([...whole, "--completed", ...mode, "--json"]));
			expect(run.error.code).toBe("conflict.already_imported");
			expect(run.error.message).toContain("completed/");
		}
		// The plain second run doesn't offer it either.
		const plain = failed(await m.run([...whole, "--dry-run", "--json"]));
		expect(plain.error.hint).not.toContain("--completed");
		expect(readdirSync(issues)).toHaveLength(count);
	});

	it("says first that the source changed since the import, when its revision fits neither", async () => {
		const { m, put } = await importedBefore();
		put("tasks/task-4 - B.md", task("TASK-4", "In Progress"));
		const report = await dryRun(m);
		expect(report.completed?.source_changed).toBe(true);
		const text = (await m.run([...ADD, "--dry-run"])).stdout;
		const said = text.indexOf("The source changed since the import");
		expect(said).toBeGreaterThan(-1);
		expect(said).toBeLessThan(text.indexOf("SHOP-1-task-task-1.md"));
	});

	it("names a completed task whose ID is another task's too, brings in the rest, and the check doesn't count it as there", async () => {
		const twin = task("TASK-4", "To Do");
		const { m, shop } = await importedBefore({ ...FINISHED, "completed/task-4 - B.md": twin });
		const before = { plain: await m.run([...IMPORT, "--dry-run", "--json"]) };
		const report = await dryRun(m);
		expect(report.completed?.left_out).toStrictEqual([
			{ record: "TASK-4", source: "completed/task-4 - B.md", others: ["tasks/task-4 - B.md"] },
		]);
		const text = (await m.run([...ADD, "--dry-run"])).stdout;
		expect(text).toContain("completed/task-4 - B.md");
		expect(text).toContain("tasks/task-4 - B.md");
		expect((await m.run(applyArgs(report))).code).toBe(0);
		expect(files(shop).filter((f) => f.startsWith("SHOP-4"))).toHaveLength(1);
		// The import itself is done, whatever the source's IDs say now, and it says how to add the rest.
		const plain = failed(before.plain);
		expect(plain.error.code).toBe("conflict.already_imported");
		expect(plain.error.hint).toContain("--completed --dry-run");
		// The same bytes as the task that was imported, and still not counted as imported.
		const { run, report: checked } = await check(m);
		expect(run.code).toBe(5);
		expect(
			checked.differences.filter((d) => d.record === "TASK-4").map((d) => [d.source, d.field]),
		).toStrictEqual([["completed/task-4 - B.md", "record"]]);
	});

	it("names a status the workflow no longer has, and writes nothing", async () => {
		const { m, shop } = await importedBefore();
		const workflow = join(shop, ".shipfr", "workflows", "shop.md");
		writeFileSync(
			workflow,
			readFileSync(workflow, "utf8").replace('label: "Done"', 'label: "Shipped"'),
		);
		const before = snapshot(shop);
		const run = failed(await m.run([...ADD, "--dry-run", "--json"]));
		expect(run.error.code).toBe("import.unmapped_status");
		expect(run.error.message).toContain('"Done"');
		const { source, plan_revision } = (run.error.details as { report: BacklogImportReport }).report;
		const apply = [
			...ADD,
			"--apply",
			"--source-revision",
			source.revision,
			"--plan-revision",
			plan_revision,
		];
		expect(failed(await m.run([...apply, "--json"])).error.code).toBe("import.unmapped_status");
		expect(snapshot(shop)).toStrictEqual(before);
	});

	it("follows a renamed milestone, and drops no link silently when what it names is gone", async () => {
		const { m, shop } = await importedBefore();
		expect(
			(await m.run(["milestone", "edit", "m-0", "--title", "Go live", "--project", "SHOP"])).code,
		).toBe(0);
		const issues = join(shop, ".shipfr", "issues");
		rmSync(join(issues, files(shop).find((f) => f.startsWith("SHOP-4-")) ?? ""));
		const report = await dryRun(m);
		expect(report.unresolved).toStrictEqual([
			{ record: "TASK-2.2", field: "dependencies", value: "TASK-4" },
		]);
		expect((await m.run(applyArgs(report))).code).toBe(0);
		expect(issue(shop, "SHOP-1")).toMatch(/^milestone_uid: "/m);
		// Not brought back: it was imported once, and somebody removed it.
		expect(files(shop).some((f) => f.startsWith("SHOP-4-"))).toBe(false);
		expect(issue(shop, "SHOP-2.2")).toContain("TASK-4");
	});

	it("refuses an archived project, one with no import, a changed source, a changed project and a missing revision", async () => {
		const { m, shop, put } = await importedBefore();
		const report = await dryRun(m);
		expect(
			(await m.run([...ADD, "--apply", "--source-revision", report.source.revision])).code,
		).toBe(2);
		expect((await m.run([...ADD, "--verify"])).code).toBe(2);
		const before = files(shop);

		put("completed/task-10 - K.md", task("TASK-10", "Done"));
		expect(failed(await m.run([...applyArgs(report), "--json"])).error.code).toBe(
			"conflict.source_changed",
		);
		const now = await dryRun(m);
		// Somebody's new issue takes the number a planned task has.
		for (let n = 5; n <= 9; n++) await create(m, `Mine ${n}`);
		expect(failed(await m.run([...applyArgs(now), "--json"])).error.code).toBe(
			"conflict.target_changed",
		);
		expect(files(shop)).toHaveLength(before.length + 5);

		expect((await m.run(["project", "create", "BARE", "--name", "Bare"])).code).toBe(0);
		const bare = await m.run([
			"import",
			"backlog-md",
			"backlog",
			"--project",
			"BARE",
			"--completed",
			"--dry-run",
			"--json",
		]);
		expect(failed(bare).error.details?.reason).toBe("no_import");

		expect((await m.run(["project", "archive", "SHOP"])).code).toBe(0);
		for (const args of [[...ADD, "--dry-run"], applyArgs(now)]) {
			expect(failed(await m.run([...args, "--json"])).error.code).toBe("project.archived");
		}
	});

	it("numbers them around an import that went into a project in use, and the check agrees", async () => {
		// SHOP-1 to SHOP-8 were there, so the open tasks went to other numbers.
		const { m, shop } = await importedBefore(
			{ ...FINISHED, "completed/task-10 - K.md": task("TASK-10", "Done") },
			8,
		);
		const before = snapshot(shop);
		const report = await dryRun(m);
		const taken = files(shop).map((f) => /^SHOP-[\d.]+/.exec(f)?.[0]);
		const ids = report.ids.map((i) => i.to);
		expect(new Set([...taken, ...ids]).size).toBe(taken.length + ids.length);
		// TASK-2.2 goes beside TASK-2.1, which the import put under another number.
		const sibling = files(shop).find((f) => f.endsWith("-task-task-2-1.md")) ?? "";
		const beside = `${/^SHOP-\d+/.exec(sibling)?.[0]}.2`;
		expect(beside).not.toBe("SHOP-2.2");
		expect(report.ids.find((i) => i.from === "TASK-2.2")?.to).toBe(beside);
		const applied = await m.run(applyArgs(report));
		expect(applied.code, applied.stderr).toBe(0);
		expectUntouched(before, snapshot(shop));
		expect((await check(m)).report.differences.map((d) => [d.record, d.field])).toStrictEqual([
			["TASK-2.1", "parent_uid"],
			["TASK-3", "blocked_by"],
		]);
	});

	it("warns that a task removed after it was added would come back", async () => {
		const { m, shop } = await importedBefore();
		expect((await m.run(applyArgs(await dryRun(m)))).code).toBe(0);
		rmSync(join(shop, ".shipfr", "issues", files(shop).find((f) => f.startsWith("SHOP-9-")) ?? ""));
		const text = (await m.run([...ADD, "--dry-run"])).stdout;
		expect(text).toContain("3 tasks of completed/ are in the project already");
		expect(text).toContain("brings it back");
	});

	it("gives a task of completed/ that isn't finished the status it says", async () => {
		const { m, shop } = await importedBefore({
			"completed/task-1 - D.md": task("TASK-1", "In Progress"),
		});
		expect((await m.run(applyArgs(await dryRun(m)))).code).toBe(0);
		expect(issue(shop, "SHOP-1")).toMatch(/^status: in_progress$/m);
	});

	it("refuses a secret and a task that can't be read, and adds nothing", async () => {
		const key = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;
		const { m, shop, put } = await importedBefore({
			...FINISHED,
			"completed/task-1 - D.md": task("TASK-1", "Done").replace("Text of", `Token ${key} of`),
		});
		const before = snapshot(shop);
		const said = failed(await m.run([...ADD, "--dry-run", "--json"]));
		const allowed = success<BacklogImportReport>(
			await m.run([...ADD, "--dry-run", "--allow-secret", "--json"]),
		).data;
		const refused = failed(await m.run([...applyArgs(allowed), "--json"]));
		expect(refused.error.code).toBe("content.secret");
		expect(refused.error).toStrictEqual(said.error);
		expect(JSON.stringify(refused)).not.toContain(key);
		put("completed/task-1 - D.md", "---\nid: [\n---\n");
		const run = failed(await m.run([...ADD, "--dry-run", "--json"]));
		expect(run.error.code).toBe("import.records_invalid");
		expect(snapshot(shop)).toStrictEqual(before);
	});

	it("goes through a running service, which reports the added issues", async () => {
		const { m, shop } = await importedBefore();
		await startService(m);
		const report = await dryRun(m);
		expect((await m.run(applyArgs(report))).code).toBe(0);
		expect(files(shop)).toHaveLength(7);
		const list = success<{ total: number }>(
			await m.run(["issue", "list", "--project", "SHOP", "--json"]),
		);
		expect(list.data.total).toBe(7);
	});
});

/**
 * What 0.13.0-beta.6's service answered to the check of a project whose `completed/` it had left out, recorded from the
 * released package on 2026-12-27 (the project, the source and the kinds with no record cut).
 */
const BETA_6_CHECK = {
	ok: true,
	value: {
		mode: "verify",
		levels: ["bundle", "source"],
		counts: [{ kind: "task", compared: 1, differing: 0 }],
		differences: [],
		equal: true,
	},
	warnings: [],
};

/** Runs `use` while the machine's service is one of 0.13.0-beta.6: `asked` has the path of each call it got. */
async function besideBeta6(m: M, use: (asked: readonly string[]) => Promise<void>): Promise<void> {
	await startService(m);
	const asked: string[] = [];
	const server = createServer((request, response) => {
		asked.push(request.url ?? "");
		request.resume();
		response.setHeader("content-type", "application/json");
		response.end(JSON.stringify(BETA_6_CHECK));
	});
	const port = await bindTestPort(
		(at) =>
			new Promise<number | undefined>((resolve) => {
				server.once("error", () => resolve(undefined));
				server.listen(at, "127.0.0.1", () => {
					const bound = server.address();
					resolve(typeof bound === "object" && bound !== null ? bound.port : at);
				});
			}),
	);
	const { record } = serviceFiles(m);
	const ours = readFileSync(record, "utf8");
	const older = { version: "0.13.0-beta.6", api_version: "1.3" };
	const address = `http://127.0.0.1:${port}`;
	writeFileSync(record, JSON.stringify({ ...JSON.parse(ours), ...older, address, port }));
	try {
		await use(asked);
	} finally {
		// The real service is there again for the end of the test to stop.
		writeFileSync(record, ours);
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
}

describe("an import from Backlog.md while a service from before the fix still runs", () => {
	const ranHere = expect.objectContaining({
		code: "service.version_mismatch",
		message: expect.stringContaining("so it ran in-process"),
	});

	it("checks the project itself, and never repeats that service's answer that nothing is missing", async () => {
		const { m } = await importedBefore();
		const alone = await check(m);
		expect(alone.run.code).toBe(5);
		await besideBeta6(m, async (asked) => {
			const beside = await check(m);
			expect(beside.run.code).toBe(5);
			expect(beside.report).toStrictEqual(alone.report);
			expect(asked).toStrictEqual([]);
			// The stand-in is what other commands reach.
			await m.run(["issue", "list", "--project", "SHOP"]);
			expect(asked).toStrictEqual(["/v1/listIssues"]);
		});
	});

	it("lists and imports the finished tasks of a first import, and finds them there", async () => {
		const m = machine();
		expect((await m.run(["project", "create", "SHOP", "--name", "Shop"])).code).toBe(0);
		for (const [path, text] of Object.entries({ "config.yml": CONFIG, ...OPEN, ...FINISHED })) {
			mkdirSync(join(m.home, "backlog", path, ".."), { recursive: true });
			writeFileSync(join(m.home, "backlog", path), text);
		}
		await besideBeta6(m, async (asked) => {
			const planned = success<BacklogImportReport>(await m.run([...IMPORT, "--dry-run", "--json"]));
			const from = planned.data.files.map((file) => file.source);
			expect(from).toEqual(expect.arrayContaining(Object.keys(FINISHED)));
			expect(planned.meta.warnings).toContainEqual(ranHere);
			const revision = planned.data.source.revision;
			const applied = success<BacklogImportApplied>(
				await m.run([...IMPORT, "--apply", "--source-revision", revision, "--json"]),
			);
			expect(applied.meta.warnings).toContainEqual(ranHere);
			expect(files(join(m.home, "ShipFR", "shop"))).toHaveLength(7);
			const { run, report } = await check(m);
			expect([run.code, report.equal]).toStrictEqual([0, true]);
			expect(asked).toStrictEqual([]);
		});
	});
});

const entry = fileURLToPath(new URL("./crash-entry.ts", import.meta.url));

/** Runs the real app, which kills itself just after its `n`th new file is in place. */
function killedAfter(m: M, args: readonly string[], n: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [entry, ...args], {
			cwd: m.home,
			env: childEnv({
				PATH: process.env.PATH,
				HOME: m.home,
				SHIPFR_HOME: m.data,
				NO_COLOR: "1",
				SHIPFR_TEST_CRASH: "renamed",
				SHIPFR_TEST_CRASH_FILE: String(n),
			}),
		});
		let stderr = "";
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("error", reject);
		child.once("close", (code, signal) => {
			expect(diedAt({ code, signal, stderr }, "renamed", process.platform), stderr).toBe(true);
			resolve();
		});
	});
}

describe("shipfr import backlog-md --completed, killed between two files", () => {
	/** The same project and source in two places: one is killed, the other runs through. */
	async function twins(): Promise<{ a: Setup; through: string; report: BacklogImportReport }> {
		const a = await importedBefore({
			...FINISHED,
			"completed/task-5 - H.md": task("TASK-5", "Done"),
			"completed/task-5.1 - I.md": task("TASK-5.1", "Done", ["parent_task_id: TASK-5"]),
		});
		// SHOP-5 is taken, so a killed run leaves renumbered tasks behind too.
		await create(a.m, "Mine");
		const report = await dryRun(a.m);
		// Both runs start from a copy made the same way, so their files' times are the same to the nanosecond.
		const start = join(a.m.home, "start");
		const through = join(a.m.home, "through");
		const copy = (): void => cpSync(start, a.shop, { recursive: true, preserveTimestamps: true });
		renameSync(a.shop, start);
		copy();
		expect((await a.m.run(applyArgs(report))).code).toBe(0);
		renameSync(a.shop, through);
		copy();
		return { a, through, report };
	}

	/** What a project holds: every file's mode, size, time and bytes, without the folders' own times. */
	const held = (root: string): [string, string][] =>
		Object.entries(snapshot(root))
			.filter(([, line]) => !line.endsWith(" "))
			.map(([path, line]): [string, string] => [path, line])
			.sort();

	it.each([1, 3, 5])("leaves what a run that wasn't killed leaves, after file %i", async (n) => {
		const { a, through, report } = await twins();
		await killedAfter(a.m, applyArgs(report), n);
		const partial = files(a.shop).filter((f) => f.endsWith(".md")).length;
		expect(partial).toBeGreaterThan(4);
		expect(partial).toBeLessThan(files(through).length);
		const again = await a.m.run([...applyArgs(report), "--json"]);
		expect(again.code, again.stdout + again.stderr).toBe(0);
		expect(held(a.shop)).toStrictEqual(held(through));
	});

	it("refuses the old plan when somebody's issue took a number in between, and writes over nothing", async () => {
		const { a, report } = await twins();
		await killedAfter(a.m, applyArgs(report), 1);
		// SHOP-9 is planned for TASK-9; new issues take the numbers up to it.
		for (let n = 6; n <= 9; n++) await create(a.m, `Theirs ${n}`);
		const before = snapshot(a.shop);
		expect(failed(await a.m.run([...applyArgs(report), "--json"])).error.code).toBe(
			"conflict.target_changed",
		);
		expect(snapshot(a.shop)).toStrictEqual(before);
		const now = await dryRun(a.m);
		expect((await a.m.run(applyArgs(now))).code).toBe(0);
		expectUntouched(before, snapshot(a.shop));
		const { report: checked } = await check(a.m);
		expect(checked.differences.filter((d) => d.field === "record")).toStrictEqual([]);
	});
});
