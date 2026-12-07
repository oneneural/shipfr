import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	CycleCreate,
	CycleEdit,
	CycleList,
	CycleMoveUnfinished,
	CycleShow,
	IssueCreate,
	IssueEdit,
	IssueList,
	IssueShow,
} from "@shipfr/contracts";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// ADR 0031, "Cycles": optional cycles from the command line, their phase from today's local date, overlaps refused,
// and a cycle's unfinished issues moved on one by one.

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const json = async <T>(...args: string[]): Promise<T> =>
		success<T>(await m.run([...args, "--json"], project)).data;
	const text = async (...args: string[]): Promise<string> => {
		const run = await m.run(args, project);
		expect(run.code, run.stderr).toBe(0);
		return run.stdout;
	};
	return { m, project, json, text };
}

// Each test runs in UTC: the harness's fixed clock reads 2026-11-29T12:00Z, which is the 30th at UTC+12 or later.
const MACHINE_ZONE = process.env.TZ;
beforeEach(() => {
	process.env.TZ = "UTC";
});
afterAll(() => {
	if (MACHINE_ZONE === undefined) delete process.env.TZ;
	else process.env.TZ = MACHINE_ZONE;
});

/** The date `days` from the harness's today, 2026-11-29 (in UTC, as each test runs). */
function localDate(days: number): string {
	return new Date(Date.parse("2026-11-29T00:00:00Z") + days * 86_400_000)
		.toISOString()
		.slice(0, 10);
}

describe("shipfr cycle create, list, show and edit", () => {
	it("makes no folder and lists none until the first cycle, which needs both dates", async () => {
		const { m, project, json, text } = await atlas();
		expect(readdirSync(join(project, ".shipfr"))).not.toContain("cycles");
		expect(await text("cycle", "list")).toContain("No cycles: they are optional.");
		expect(await json<CycleList>("cycle", "list")).toMatchObject({ cycles: [], total: 0 });
		const first = failed(
			await m.run(["cycle", "create", "--starts", localDate(0), "--json"], project),
		);
		expect(first.error.code).toBe("invalid_input");
		expect(readdirSync(join(project, ".shipfr"))).not.toContain("cycles");
	});

	it("gives past, current and upcoming by today's date, with days left, and follows the latest cycle's length", async () => {
		const { project, json, text } = await atlas();
		const past = (
			await json<CycleCreate>(
				"cycle",
				"create",
				"--starts",
				localDate(-14),
				"--ends",
				localDate(-1),
			)
		).cycle;
		expect(past).toMatchObject({ id: "cycle-1", phase: "past", days: 14, name: "Cycle 1" });
		const current = (await json<CycleCreate>("cycle", "create", "--title", "Launch")).cycle;
		expect(current).toMatchObject({
			id: "cycle-2",
			name: "Launch",
			starts: localDate(0),
			ends: localDate(13),
			phase: "current",
			days_left: 14,
		});
		expect(await text("cycle", "create")).toContain("Created cycle-3  Cycle 3");
		expect(readdirSync(join(project, ".shipfr", "cycles")).sort()).toStrictEqual([
			"cycle-1.md",
			"cycle-2-launch.md",
			"cycle-3.md",
		]);
		expect(readFileSync(join(project, ".shipfr/cycles/cycle-2-launch.md"), "utf8")).toMatch(
			new RegExp(
				`^---\\nschema_version: 1\\nuid: "[0-9a-f-]+"\\nid: "cycle-2"\\nproject_uid: "[0-9a-f-]+"\\ntitle: "Launch"\\nstarts: "${localDate(0)}"\\nends: "${localDate(13)}"\\ncreated_at: "[^"]+"\\n---\\n$`,
			),
		);
		const listed = await json<CycleList>("cycle", "list");
		expect(listed.today).toBe(localDate(0));
		expect(listed.cycles.map((c) => [c.id, c.phase, c.days_left, c.starts_in])).toStrictEqual([
			["cycle-1", "past", null, null],
			["cycle-2", "current", 14, null],
			["cycle-3", "upcoming", null, 14],
		]);
		const table = await text("cycle", "list");
		expect(table).toContain("current, 14 days left");
		expect(table).toContain("upcoming, starts in 14 days");
	});

	it("refuses an overlapping cycle on create and edit, and warns of one made by hand", async () => {
		const { m, project, json, text } = await atlas();
		const one = (
			await json<CycleCreate>("cycle", "create", "--starts", localDate(0), "--ends", localDate(13))
		).cycle;
		const clash = failed(
			await m.run(
				["cycle", "create", "--starts", localDate(13), "--ends", localDate(20), "--json"],
				project,
			),
		);
		expect(clash.error.code).toBe("cycle.overlap");
		expect(clash.error.details).toMatchObject({ cycle: { id: "cycle-1" } });
		await json<CycleCreate>("cycle", "create");
		const edit = failed(
			await m.run(["cycle", "edit", "cycle-2", "--starts", localDate(5), "--json"], project),
		);
		expect(edit.error.code).toBe("cycle.overlap");
		// By hand: cycle-3 shares cycle-1's last day.
		writeFileSync(
			join(project, ".shipfr/cycles/cycle-3.md"),
			`---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000c3"\nid: "cycle-3"\nproject_uid: "${one.project_uid}"\nstarts: "${localDate(13)}"\nends: "${localDate(13)}"\n---\n`,
		);
		const listed = await json<CycleList>("cycle", "list");
		expect(
			listed.cycles.map((c) => [c.id, c.valid, c.diagnostics.map((d) => d.code)]),
		).toStrictEqual([
			["cycle-1", true, ["cycle.overlap"]],
			["cycle-3", true, ["cycle.overlap"]],
			["cycle-2", true, []],
		]);
		expect(await text("cycle", "list")).toContain("(overlaps)");
	});

	it("edits the title and dates under the revision read, and needs a change", async () => {
		const { m, project, json } = await atlas();
		const created = (
			await json<CycleCreate>("cycle", "create", "--starts", localDate(0), "--ends", localDate(13))
		).cycle;
		const edited = await json<CycleEdit>(
			"cycle",
			"edit",
			"cycle-1",
			"--title",
			"Launch",
			"--ends",
			localDate(6),
			"--expected-revision",
			created.revision ?? "",
		);
		expect(edited.changes).toStrictEqual([
			{ field: "title", previous: null, value: "Launch" },
			{ field: "ends", previous: localDate(13), value: localDate(6) },
		]);
		expect(edited.cycle).toMatchObject({ name: "Launch", days: 7, days_left: 7 });
		const stale = failed(
			await m.run(
				[
					"cycle",
					"edit",
					"cycle-1",
					"--title",
					"X",
					"--expected-revision",
					created.revision ?? "",
					"--json",
				],
				project,
			),
		);
		expect(stale.error.code).toBe("conflict.stale_revision");
		const cleared = await json<CycleEdit>("cycle", "edit", "cycle-1", "--no-title");
		expect(cleared.cycle).toMatchObject({ title: null, name: "Cycle 1" });
		const none = await m.run(["cycle", "edit", "cycle-1"], project);
		expect(none.code).toBe(2);
	});
});

describe("issues in cycles", () => {
	it("puts issues in the current and next cycle, filters the list and shows the cycle", async () => {
		const { project, json, text } = await atlas();
		const current = (
			await json<CycleCreate>("cycle", "create", "--starts", localDate(-3), "--ends", localDate(10))
		).cycle;
		const next = (await json<CycleCreate>("cycle", "create")).cycle;
		const put = await json<IssueEdit>("issue", "edit", "ATL-42", "--cycle", "current");
		expect(put.changes).toStrictEqual([{ field: "cycle_uid", previous: null, value: current.uid }]);
		expect(
			readFileSync(join(project, ".shipfr/issues/ATL-42-add-email-sign-in.md"), "utf8"),
		).toContain(`cycle_uid: "${current.uid}"`);
		const created = await json<IssueCreate>(
			"issue",
			"create",
			"--title",
			"Polish",
			"--cycle",
			"next",
		);
		expect(created.issue.cycle_uid).toBe(next.uid);
		const child = await json<IssueCreate>(
			"issue",
			"create",
			"--title",
			"Part",
			"--parent",
			"ATL-42",
		);
		expect(child.issue).not.toHaveProperty("cycle_uid");
		const listed = await json<IssueList>("issue", "list", "--cycle", "current");
		expect(listed.issues.map((i) => i.id)).toStrictEqual(["ATL-42"]);
		expect(listed.cycle_filter).toStrictEqual({ uid: current.uid, id: "cycle-1" });
		expect(await text("issue", "list", "--cycle", "current")).toContain("(cycle cycle-1)");
		const shown = await json<IssueShow>("issue", "show", "ATL-42");
		expect(shown.cycle).toMatchObject({ id: "cycle-1", phase: "current", resolved: true });
		expect(await text("issue", "show", "ATL-42")).toMatch(/Cycle\s+cycle-1\s+Cycle 1/);
		const out = await json<IssueEdit>("issue", "edit", "ATL-42", "--no-cycle");
		expect(out.changes).toStrictEqual([{ field: "cycle_uid", previous: current.uid, value: null }]);
		expect(await json<IssueShow>("issue", "show", "ATL-42")).not.toHaveProperty("cycle");
		const cycle = await json<CycleShow>("cycle", "show", "next");
		expect(cycle.issues.map((i) => i.title)).toStrictEqual(["Polish"]);
	});

	it("moves the unfinished issues to the next cycle, each reported, leaving done ones", async () => {
		const { project, json, text } = await atlas();
		await json<CycleCreate>("cycle", "create", "--starts", localDate(-13), "--ends", localDate(0));
		const next = (await json<CycleCreate>("cycle", "create")).cycle;
		const listed = await json<IssueList>("issue", "list");
		const ids = listed.issues.map((i) => i.id ?? "");
		for (const id of ids) await json<IssueEdit>("issue", "edit", id, "--cycle", "current");
		const [doneId] = ids;
		await json<IssueEdit>("issue", "edit", doneId ?? "", "--status", "done");
		// The fixture has issues done and canceled of its own: they stay too.
		const open = (await json<IssueList>("issue", "list", "--cycle", "current")).issues
			.filter((i) => i.status !== "done" && i.status !== "canceled")
			.map((i) => i.id);
		expect(open.length).toBeGreaterThan(1);
		const dry = await json<CycleMoveUnfinished>("cycle", "move-unfinished", "current", "--dry-run");
		expect(dry.dry_run).toBe(true);
		expect(dry.counts.changed).toBe(open.length);
		const moved = await json<CycleMoveUnfinished>(
			"cycle",
			"move-unfinished",
			"current",
			"--idempotency-key",
			"0b5c2f4e-7a1d-4c3b-9e8f-112233445566",
		);
		expect(moved.to).toMatchObject({ uid: next.uid, id: "cycle-2" });
		expect(moved.issues.map((i) => [i.issue.id, i.result])).toStrictEqual(
			open.map((id) => [id, "changed"]),
		);
		expect(moved.counts).toStrictEqual({ changed: open.length, unchanged: 0, failed: 0 });
		const after = await json<IssueList>("issue", "list", "--cycle", "cycle-2");
		expect(after.issues.map((i) => i.id)).toStrictEqual(open);
		const done = await json<IssueShow>("issue", "show", doneId ?? "");
		expect(done.cycle).toMatchObject({ id: "cycle-1" });
		expect(await text("cycle", "move-unfinished", "cycle-1")).toContain("has no unfinished issues");
		expect(readdirSync(join(project, ".shipfr", "cycles")).sort()).toStrictEqual([
			"cycle-1.md",
			"cycle-2.md",
		]);
	});

	it("exits 1 when an issue couldn't move, printing every issue's result", async () => {
		const { m, project, json } = await atlas();
		await json<CycleCreate>("cycle", "create", "--starts", localDate(-13), "--ends", localDate(0));
		await json<CycleCreate>("cycle", "create");
		await json<IssueEdit>("issue", "edit", "ATL-42", "--cycle", "current");
		await json<IssueEdit>("issue", "edit", "ATL-43", "--cycle", "current");
		// ATL-43 broken by hand: an invalid issue is never written, so its move fails.
		const folder = join(project, ".shipfr", "issues");
		const name = readdirSync(folder).find((f) => f.startsWith("ATL-43-"));
		if (name === undefined) throw new Error("no ATL-43");
		const file = join(folder, name);
		writeFileSync(
			file,
			readFileSync(file, "utf8").replace(/^status: todo$/m, "status: todo\npriority: huge"),
		);
		const run = await m.run(["cycle", "move-unfinished", "cycle-1", "--json"], project);
		expect(run.code, run.stderr).toBe(1);
		const moved = success<CycleMoveUnfinished>(run).data;
		expect(moved.issues.map((i) => [i.issue.id, i.result, i.error?.code ?? null])).toStrictEqual([
			["ATL-42", "changed", null],
			["ATL-43", "failed", "validation.failed"],
		]);
		expect(moved.counts).toStrictEqual({ changed: 1, unchanged: 0, failed: 1 });
		const text = await m.run(["cycle", "move-unfinished", "cycle-1"], project);
		expect(text.code).toBe(1);
		expect(text.stdout).toContain("ATL-43");
		expect(text.stdout).toContain("1 failed.");
	});
});
