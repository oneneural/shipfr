import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IssueCreate, IssueEdit, IssueShow } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";

// SHIP-300.6: an issue created or edited from one JSON object, from a file or standard input, in one write; and a dry
// run that makes every check and writes nothing, in the project or the data folder.

const ISSUES = ".shipfr/issues";
const README = "ATL-9-write-the-readme.md";

async function atlas() {
	const m = machine();
	const root = m.project("atlas");
	expect((await m.run(["project", "add"], root)).code).toBe(0);
	/**
	 * The project's and the data folder's every path, type, size, mtime and content, but SQLite's side files: a read-only
	 * connection to a WAL database touches its -shm and -wal files (as for issue show, claims.test).
	 */
	const everything = () => ({
		project: snapshot(root),
		data: Object.fromEntries(
			Object.entries(snapshot(m.data)).filter(
				([path]) => !path.endsWith("-shm") && !path.endsWith("-wal"),
			),
		),
	});
	return { m, root, everything };
}

const CHANGE = {
	title: "Write the README for contributors",
	priority: "high",
	assignee: null,
	add_labels: ["onboarding"],
	estimate: { value: 2, unit: "hours" },
	criteria: { section: "acceptance_criteria", action: "add", texts: ["Says how to run the tests"] },
};

describe("shipfr issue edit --input", () => {
	it("applies several fields and a criterion from standard input in one write, changing only that file", async () => {
		const { m, root } = await atlas();
		const before = snapshot(root);
		const run = await m.run(
			["issue", "edit", "ATL-9", "--input", "-", "--json"],
			root,
			undefined,
			JSON.stringify(CHANGE),
		);
		const edit = success<IssueEdit>(run).data;
		expect(edit.changes.map((change) => change.field)).toStrictEqual([
			"title",
			"priority",
			"labels",
			"estimate",
			"body",
		]);
		const after = snapshot(root);
		const changed = Object.keys(after).filter((path) => after[path] !== before[path]);
		expect(changed.sort()).toStrictEqual([`./${ISSUES}`, `./${ISSUES}/${README}`].sort());

		const shown = success<IssueShow>(await m.run(["issue", "show", "ATL-9", "--json"], root)).data
			.issue;
		expect(shown).toMatchObject({
			title: CHANGE.title,
			priority: "high",
			assignee: null,
			labels: ["docs", "onboarding"],
			estimate: { value: 2, unit: "hours" },
			valid: true,
		});
		expect(shown.criteria?.acceptance_criteria.items).toMatchObject([
			{ id: "AC-1", text: "Says how to run the tests", checked: false },
		]);
	});

	it("reads a file, and refuses a key given by a flag too, writing nothing", async () => {
		const { m, root, everything } = await atlas();
		const file = join(m.home, "change.json");
		writeFileSync(file, JSON.stringify({ priority: "low" }));
		const before = everything();
		const both = failed(
			await m.run(
				["issue", "edit", "ATL-9", "--input", file, "--priority", "high", "--json"],
				root,
			),
		);
		expect(both.error.message).toContain('"priority" (--priority or --clear priority)');
		const unknown = failed(
			await m.run(
				["issue", "edit", "ATL-9", "--input", "-", "--json"],
				root,
				undefined,
				'{"statu": "done"}',
			),
		);
		expect(unknown.error.message).toContain('Unknown key "statu".');
		expect(everything()).toStrictEqual(before);
		const ok = await m.run(["issue", "edit", "ATL-9", "--input", file], root);
		expect(ok).toMatchObject({ code: 0, stderr: "" });
		expect(readFileSync(join(root, ISSUES, README), "utf8")).toContain("priority: low");
	});
});

describe("shipfr issue edit --dry-run", () => {
	it("shows what the input would change and writes nothing, before and after a first write", async () => {
		const { m, root, everything } = await atlas();
		for (const round of [1, 2]) {
			const before = everything();
			const dry = success<IssueEdit>(
				await m.run(
					["issue", "edit", "ATL-9", "--input", "-", "--dry-run", "--json"],
					root,
					undefined,
					JSON.stringify({ ...CHANGE, title: `Round ${round}` }),
				),
			).data;
			expect(dry).toMatchObject({
				dry_run: true,
				change: "replaced",
				issue: { title: `Round ${round}` },
			});
			expect(dry.revision).toBe(dry.previous_revision);
			expect(everything()).toStrictEqual(before);
			// A refused input writes nothing either: a document that isn't one.
			const refused = failed(
				await m.run(
					["issue", "edit", "ATL-9", "--input", "-", "--dry-run", "--json"],
					root,
					undefined,
					'{"add_documents": ["docs/none.md"]}',
				),
			);
			expect(refused.error.code).toBe("not_found.document");
			expect(everything()).toStrictEqual(before);
			// The human form says so.
			const human = await m.run(["issue", "edit", "ATL-9", "--status", "done", "--dry-run"], root);
			expect(human.stdout).toContain("Would change these values. Nothing was written (--dry-run).");
			expect(everything()).toStrictEqual(before);
			// Then a write, so the second round runs with a runtime store and an index in place.
			expect(
				(await m.run(["issue", "edit", "ATL-9", "--title", `Written ${round}`], root)).code,
			).toBe(0);
			expect((await m.run(["issue", "show", "ATL-9"], root)).code).toBe(0);
		}
	});
});

describe("shipfr issue create --input --dry-run", () => {
	it("shows the issue it would create, writes nothing, then creates the same one", async () => {
		const { m, root, everything } = await atlas();
		const input = JSON.stringify({
			title: "Add a changelog",
			type: "docs",
			labels: ["docs"],
			acceptance_criteria: ["Lists every release"],
		});
		const before = everything();
		const dry = success<IssueCreate>(
			await m.run(
				["issue", "create", "--input", "-", "--dry-run", "--json"],
				root,
				undefined,
				input,
			),
		).data;
		expect(dry).toMatchObject({
			dry_run: true,
			issue: {
				id: "ATL-44",
				title: "Add a changelog",
				type: "docs",
				labels: ["docs"],
				valid: true,
			},
		});
		expect(everything()).toStrictEqual(before);
		const created = success<IssueCreate>(
			await m.run(["issue", "create", "--input", "-", "--json"], root, undefined, input),
		).data;
		expect(created.dry_run).toBeUndefined();
		expect(created.issue).toMatchObject({
			id: dry.issue.id,
			file: dry.issue.file,
			title: dry.issue.title,
			body: dry.issue.body,
			criteria: dry.issue.criteria,
		});
	});
});
