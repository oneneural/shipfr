import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { IssueCreate, IssueList, IssueShow, ReadyList, SearchResult } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";

// SHIP-282.5, ADR 0017: child issues with dotted IDs and a parent, from the command line.

async function atlas() {
	const m = machine();
	const project = m.project("atlas");
	expect((await m.run(["project", "add"], project)).code).toBe(0);
	const create = async (...args: string[]): Promise<IssueCreate["issue"]> =>
		success<IssueCreate>(await m.run(["issue", "create", ...args, "--json"], project)).data.issue;
	const show = async (ref: string): Promise<IssueShow> =>
		success<IssueShow>(await m.run(["issue", "show", ref, "--json"], project)).data;
	return { m, project, create, show };
}

describe("shipfr issue create --parent", () => {
	it("numbers children under the parent, and top-level issues after the highest first number", async () => {
		const { project, create } = await atlas();
		const first = await create(
			"--title",
			"Send the code by email",
			"--parent",
			"atl-42",
			"--type",
			"task",
		);
		expect(first).toMatchObject({ id: "ATL-42.1", type: "task", valid: true });
		expect((await create("--title", "Check the code", "--parent", "ATL-42")).id).toBe("ATL-42.2");
		expect((await create("--title", "Next top-level")).id).toBe("ATL-44");
		expect(
			readdirSync(join(project, ".shipfr", "issues")).filter((n) => n.startsWith("ATL-42")),
		).toStrictEqual([
			"ATL-42-add-email-sign-in.md",
			"ATL-42.1-send-the-code-by-email.md",
			"ATL-42.2-check-the-code.md",
		]);
		expect(
			readFileSync(join(project, ".shipfr/issues/ATL-42.1-send-the-code-by-email.md"), "utf8"),
		).toContain(`type: task\nparent_uid: "${first.parent_uid}"\n---\n`);
	});
});

describe("shipfr issue show and list with parents and children", () => {
	it("shows the parent and the children with their status, and lists a parent's children", async () => {
		const { m, project, create, show } = await atlas();
		await create("--title", "Send the code by email", "--parent", "ATL-42", "--type", "task");
		await create("--title", "Check the code", "--parent", "ATL-42", "--status", "done");

		const parent = await show("ATL-42");
		expect(parent.children?.map((c) => [c.id, c.status])).toStrictEqual([
			["ATL-42.1", "todo"],
			["ATL-42.2", "done"],
		]);
		expect(parent.children_progress).toStrictEqual({ done: 1, total: 2 });
		const human = (await m.run(["issue", "show", "ATL-42"], project)).stdout;
		expect(human).toContain(
			[
				"Children  1/2 done",
				"          ATL-42.1  Send the code by email  (To Do)",
				"          ATL-42.2  Check the code  (Done)",
			].join("\n"),
		);

		const child = await show("atl-42.1");
		expect(child.parent).toMatchObject({
			id: "ATL-42",
			title: "Add email sign-in",
			status: "todo",
		});
		const childText = (await m.run(["issue", "show", "atl-42.1"], project)).stdout;
		expect(childText).toContain(
			"Status   To Do\nType     task\nParent   ATL-42  Add email sign-in  (To Do)\n",
		);

		const listed = success<IssueList>(
			await m.run(["issue", "list", "--parent", "ATL-42", "--json"], project),
		);
		expect(listed.data.parent_filter).toMatchObject({ id: "ATL-42" });
		expect(listed.data.issues.map((i) => i.id)).toStrictEqual(["ATL-42.1", "ATL-42.2"]);
		expect((await m.run(["issue", "list", "--parent", "ATL-42"], project)).stdout).toContain(
			"2 of 7 issues (children of ATL-42)",
		);
	});
});

describe("shipfr issue edit --parent and --no-parent", () => {
	it("changes only the parent, keeps the ID and the file, and refuses a cycle", async () => {
		const { m, project, create, show } = await atlas();
		const child = await create("--title", "Send the code by email", "--parent", "ATL-42");
		const file = join(project, child.file);
		const before = readFileSync(file, "utf8");

		expect((await m.run(["issue", "edit", "ATL-42.1", "--parent", "ATL-43"], project)).code).toBe(
			0,
		);
		const moved = await show("ATL-42.1");
		expect(moved.issue.file).toBe(child.file);
		expect(moved.parent?.id).toBe("ATL-43");
		expect((await show("ATL-43")).children?.map((c) => c.id)).toStrictEqual(["ATL-42.1"]);
		// Only the parent_uid value's bytes changed.
		const after = readFileSync(file, "utf8");
		expect(after.replace(/parent_uid: "[^"]+"/, "")).toBe(
			before.replace(/parent_uid: "[^"]+"/, ""),
		);

		const cycle = failed(
			await m.run(["issue", "edit", "ATL-43", "--parent", "ATL-42.1", "--json"], project),
		);
		expect(cycle.error.code).toBe("invalid_input");
		expect(cycle.error.details).toMatchObject({ reason: "cycle" });

		expect((await m.run(["issue", "edit", "ATL-42.1", "--no-parent"], project)).code).toBe(0);
		const top = await show("ATL-42.1");
		expect(top.parent).toBeNull();
		expect(top.issue.id).toBe("ATL-42.1");
		expect(readFileSync(file, "utf8")).toContain("parent_uid: null\n");
	});
});

describe("search and ready work with dotted IDs", () => {
	it("finds a child by its ID first, and orders ready work by the numbers left to right", async () => {
		const { m, project, create } = await atlas();
		for (const title of [
			"One",
			"Two",
			"Three",
			"Four",
			"Five",
			"Six",
			"Seven",
			"Eight",
			"Nine",
			"Ten",
		]) {
			await create("--title", `Step ${title}`, "--parent", "ATL-43");
		}
		const found = success<SearchResult>(
			await m.run(["search", "atl-43.1", "--json"], project),
		).data;
		expect(found.hits[0]).toMatchObject({ kind: "issue", id: "ATL-43.1", match: "id" });

		const ready = success<ReadyList>(
			await m.run(["issue", "ready", "--limit", "50", "--json"], project),
		).data;
		const ids = ready.issues.map((i) => i.id).filter((id) => id.startsWith("ATL-43"));
		// ATL-43 waits for its open sub-issues (SHIP-286).
		expect(ready.excluded.sub_issues).toBe(1);
		expect(ids).toStrictEqual([
			"ATL-43.1",
			"ATL-43.2",
			"ATL-43.3",
			"ATL-43.4",
			"ATL-43.5",
			"ATL-43.6",
			"ATL-43.7",
			"ATL-43.8",
			"ATL-43.9",
			"ATL-43.10",
		]);
	});
});
