import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReadyList } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";

// SHIP-273.3: `shipfr issue ready` from a project folder, in-process (ADR 0013): only what is free to take, in order,
// with what was left out; pages with a keyset cursor; reads only.

type M = ReturnType<typeof machine>;

async function registered(): Promise<{ m: M; atlas: string }> {
	const m = machine();
	const atlas = m.project("atlas");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	return { m, atlas };
}

async function ready(m: M, cwd: string, ...args: string[]): Promise<ReadyList> {
	return success<ReadyList>(await m.run(["issue", "ready", ...args, "--json"], cwd)).data;
}

describe("shipfr issue ready", () => {
	it("lists Atlas's one ready issue and counts the rest, writing nothing, not even runtime.sqlite", async () => {
		const { m, atlas } = await registered();
		const before = snapshot(m.home);
		const list = await ready(m, atlas);
		// ATL-9 is in Review, ATL-31 In Progress, ATL-41 Done, ATL-42 To Do but blocked; ATL-43 is ready.
		expect(list.issues.map((issue) => issue.id)).toStrictEqual(["ATL-43"]);
		expect(list.ready).toBe(1);
		expect(list.excluded).toStrictEqual({
			invalid: 0,
			state: 3,
			blocked: 1,
			waiting: 0,
			sub_issues: 0,
			claimed: 0,
		});
		expect(Object.keys(list.issues[0] ?? {}).sort()).toStrictEqual([
			"criteria_progress",
			"id",
			"labels",
			"prerequisites",
			"priority",
			"rank",
			"revision",
			"status",
			"status_label",
			"title",
			"uid",
		]);
		const text = await m.run(["issue", "ready"], join(atlas, "src"));
		expect(text.code).toBe(0);
		expect(text.stdout).toContain("ATL-43  To Do");
		expect(text.stdout).toContain("1 ready. Left out: 3 not in a ready state, 1 blocked\n");
		expect(snapshot(m.home)).toStrictEqual(before);
		// The registry and the activity log `project add` started (ADR 0024), both as they were.
		expect(readdirSync(m.data)).toStrictEqual(["activity.sqlite", "config.json"]);
	});

	it("leaves out a claimed issue, and works the same after a switch to the software workflow", async () => {
		const { m, atlas } = await registered();
		expect((await m.run(["issue", "claim", "ATL-43", "--actor", "ship-cl"], atlas)).code).toBe(0);
		const claimed = await ready(m, atlas);
		expect(claimed.issues).toStrictEqual([]);
		expect(claimed.excluded.claimed).toBe(1);
		const nothing = await m.run(["issue", "ready"], atlas);
		expect(nothing.stdout).toContain(
			"Nothing is ready to start. Left out: 3 not in a ready state, 1 blocked, 1 claimed.\n",
		);
		expect((await m.run(["issue", "release", "ATL-43", "--actor", "ship-cl"], atlas)).code).toBe(0);
		const use = await m.run(["workflow", "use", "software", "--map", "todo=ready"], atlas);
		expect(use.code).toBe(0);
		const software = await ready(m, atlas);
		expect(
			software.issues.map((issue) => [issue.id, issue.status, issue.status_label]),
		).toStrictEqual([["ATL-43", "ready", "Ready"]]);
		expect(software.excluded).toStrictEqual({
			invalid: 0,
			state: 3,
			blocked: 1,
			waiting: 0,
			sub_issues: 0,
			claimed: 0,
		});
	});

	it("pages by priority and number; an issue claimed between pages shifts nothing", async () => {
		const m = machine();
		const queue = m.folder("dev/queue");
		expect((await m.run(["project", "add", "--init", "--key", "QUE"], queue)).code).toBe(0);
		for (const [title, priority] of [
			["One", "low"],
			["Two", null],
			["Three", "high"],
			["Four", "low"],
			["Five", "high"],
			["Six", null],
		] as const) {
			const args = ["issue", "create", "--title", title];
			expect(
				(await m.run(priority === null ? args : [...args, "--priority", priority], queue)).code,
			).toBe(0);
		}
		const first = await ready(m, queue, "--limit", "2");
		expect(first.issues.map((issue) => issue.id)).toStrictEqual(["QUE-3", "QUE-5"]);
		expect(first.ready).toBe(6);
		const cursor = first.next_cursor;
		if (cursor === null) throw new Error("expected a cursor");
		const hint = await m.run(["issue", "ready", "--limit", "2"], queue);
		expect(hint.stdout).toContain(
			`2 shown. For the next page, run the same command with --cursor ${cursor}`,
		);
		// Another agent takes QUE-5 (on the first page) and QUE-1 (the next one) before the second page is asked.
		for (const ref of ["QUE-5", "QUE-1"]) {
			expect((await m.run(["issue", "claim", ref, "--actor", "ship-cx"], queue)).code).toBe(0);
		}
		const second = await ready(m, queue, "--limit", "2", "--cursor", cursor);
		expect(second.issues.map((issue) => issue.id)).toStrictEqual(["QUE-4", "QUE-2"]);
		expect(second.excluded.claimed).toBe(2);
		const third = await ready(m, queue, "--limit", "2", "--cursor", second.next_cursor ?? "");
		expect(third.issues.map((issue) => issue.id)).toStrictEqual(["QUE-6"]);
		expect(third.next_cursor).toBeNull();
	});

	it("leaves out a parent while a sub-issue is open, and says so; next takes it once they are done (SHIP-286)", async () => {
		const m = machine();
		const queue = m.folder("dev/queue");
		expect((await m.run(["project", "add", "--init", "--key", "QUE"], queue)).code).toBe(0);
		const create = async (...args: string[]) =>
			expect((await m.run(["issue", "create", ...args], queue)).code).toBe(0);
		await create("--title", "Parent", "--priority", "urgent");
		await create("--title", "Other");
		await create("--title", "Done part", "--parent", "QUE-1");
		await create("--title", "Open part", "--parent", "QUE-1");
		expect((await m.run(["issue", "move", "QUE-1.1", "--to", "done"], queue)).code).toBe(0);
		expect((await m.run(["issue", "move", "QUE-1.2", "--to", "in_progress"], queue)).code).toBe(0);
		const list = await ready(m, queue);
		expect(list.issues.map((issue) => issue.id)).toStrictEqual(["QUE-2"]);
		expect(list.excluded).toMatchObject({ state: 2, sub_issues: 1 });
		expect((await m.run(["issue", "ready"], queue)).stdout).toContain(
			"1 ready. Left out: 2 not in a ready state, 1 waiting on sub-issues\n",
		);
		const next = success<{ issue: { id: string } }>(
			await m.run(["issue", "next", "--json"], queue),
		);
		expect(next.data.issue.id).toBe("QUE-2");
		expect((await m.run(["issue", "move", "QUE-1.2", "--to", "done"], queue)).code).toBe(0);
		const after = success<{ issue: { id: string } }>(
			await m.run(["issue", "next", "--json"], queue),
		);
		expect(after.data.issue.id).toBe("QUE-1");
	});

	it("refuses another project's cursor, a bad limit, and an invalid workflow", async () => {
		const { m, atlas } = await registered();
		const other = m.folder("dev/other");
		expect((await m.run(["project", "add", "--init", "--key", "OTH"], other)).code).toBe(0);
		for (const title of ["A", "B"]) {
			expect((await m.run(["issue", "create", "--title", title], other)).code).toBe(0);
		}
		const cursor = (await ready(m, other, "--limit", "1")).next_cursor ?? "";
		const refused = await m.run(["issue", "ready", "--cursor", cursor, "--json"], atlas);
		expect(refused.code).toBe(2);
		expect(failed(refused).error).toMatchObject({
			code: "invalid_input",
			details: { field: "cursor" },
		});
		const limit = await m.run(["issue", "ready", "--limit", "101", "--json"], atlas);
		expect(limit.code).toBe(2);
		expect(failed(limit).error.details).toMatchObject({ field: "limit" });
		const descriptor = join(other, ".shipfr", "project.md");
		writeFileSync(
			descriptor,
			readFileSync(descriptor, "utf8").replace(/\n---\n/, "\nworkflow: missing.md\n---\n"),
		);
		const invalid = await m.run(["issue", "ready", "--json"], other);
		expect(invalid.code).toBe(5);
		expect(failed(invalid).error.code).toBe("workflow.invalid");
	});
});
