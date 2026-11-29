import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IssueShow } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine, snapshot, success } from "./harness.ts";

// Through the CLI: new values that YAML 1.1 reads as booleans are written double-quoted, values already in the
// file keep their style, and an estimate of 1 reads in the singular while the file keeps the plural slug.

const ISSUES = ".shipfr/issues";

async function registered() {
	const m = machine();
	const fields = m.project("fields");
	const lists = m.project("lists");
	const atlas = m.project("atlas");
	for (const project of [fields, lists, atlas]) await m.run(["project", "add"], project);
	return { m, fields, lists, atlas };
}

/** Runs an edit and checks the file against the original with only the given replacements made. */
async function expectEdit(
	m: ReturnType<typeof machine>,
	root: string,
	file: string,
	args: readonly string[],
	replace: readonly (readonly [string, string])[],
): Promise<void> {
	const path = join(root, ISSUES, file);
	const before = readFileSync(path, "utf8");
	const untouched = (): [string, string][] =>
		Object.entries(snapshot(root)).filter(
			([name]) => !name.endsWith(file) && !name.endsWith(".shipfr/issues"),
		);
	const others = untouched();
	const run = await m.run(args, root);
	expect(run).toMatchObject({ code: 0, stderr: "" });
	let expected = before;
	for (const [from, to] of replace) {
		expect(expected.split(from)).toHaveLength(2);
		expected = expected.replace(from, to);
	}
	expect(readFileSync(path, "utf8")).toBe(expected);
	expect(untouched()).toStrictEqual(others);
}

describe("issue edit quotes YAML 1.1 booleans it writes", () => {
	it("replaces plain values with double-quoted ones", async () => {
		const { m, fields } = await registered();
		await expectEdit(
			m,
			fields,
			"FLD-1-plain.md",
			["issue", "edit", "FLD-1", "--title", "Yes", "--assignee", "no"],
			[
				["title: Plain values\n", 'title: "Yes"\n'],
				["assignee: dana\n", 'assignee: "no"\n'],
			],
		);
		const shown = success<IssueShow>(await m.run(["issue", "show", "FLD-1", "--json"], fields));
		expect(shown.data.issue).toMatchObject({ title: "Yes", assignee: "no" });
	});

	it("adds a block list item and a flow list item double-quoted, and inserts a quoted value", async () => {
		const { m, lists, atlas } = await registered();
		await expectEdit(
			m,
			lists,
			"LST-1-block-list.md",
			["issue", "edit", "LST-1", "--add-label", "on"],
			[["  - 'security'\n", "  - 'security'\n  - \"on\"\n"]],
		);
		await expectEdit(
			m,
			atlas,
			"ATL-9-write-the-readme.md",
			["issue", "edit", "ATL-9", "--add-label", "Y", "--assignee", "OFF"],
			[["labels: [docs]\n---\n", 'labels: [docs, "Y"]\nassignee: "OFF"\n---\n']],
		);
	});

	it("keeps a plain boolean word already in the file", async () => {
		const { m, fields } = await registered();
		const path = join(fields, ISSUES, "FLD-1-plain.md");
		const original = readFileSync(path, "utf8").replace("assignee: dana\n", "assignee: yes\n");
		writeFileSync(path, original);
		await expectEdit(
			m,
			fields,
			"FLD-1-plain.md",
			["issue", "edit", "FLD-1", "--title", "Renamed"],
			[["title: Plain values\n", "title: Renamed\n"]],
		);
		const same = await m.run(["issue", "edit", "FLD-1", "--assignee", "yes"], fields);
		expect(same).toMatchObject({ code: 0, stderr: "" });
		expect(same.stdout).toContain("already has these values; nothing written.");
		expect(readFileSync(path, "utf8")).toContain("assignee: yes\n");
	});
});

describe("an estimate of 1 reads in the singular", () => {
	it("in issue edit and issue show, while --json and the file keep the plural", async () => {
		const { m, atlas } = await registered();
		const file = join(atlas, ISSUES, "ATL-41-plan-the-trip-page.md");
		const day = await m.run(["issue", "edit", "ATL-41", "--estimate", "1 day"], atlas);
		expect(day.stdout).toContain("Estimate  1.5 days -> 1 day\n");
		expect(readFileSync(file, "utf8")).toContain("  value: 1\n  unit: days\n");
		expect((await m.run(["issue", "show", "ATL-41"], atlas)).stdout).toMatch(/Estimate +1 day\n/);
		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-41", "--json"], atlas));
		expect(shown.data.issue.estimate).toStrictEqual({ value: 1, unit: "days" });

		const two = await m.run(["issue", "edit", "ATL-41", "--estimate", "2 days"], atlas);
		expect(two.stdout).toContain("Estimate  1 day -> 2 days\n");
		const point = await m.run(["issue", "edit", "ATL-41", "--estimate", "1 point"], atlas);
		expect(point.stdout).toContain("Estimate  2 days -> 1 point\n");
		const hour = await m.run(["issue", "edit", "ATL-41", "--estimate", "1 hour"], atlas);
		expect(hour.stdout).toContain("Estimate  1 point -> 1 hour\n");
		expect(readFileSync(file, "utf8")).toContain("  value: 1\n  unit: hours\n");
	});
});
