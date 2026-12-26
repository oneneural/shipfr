import type { BundleIssue, ProjectDetail } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import type { BacklogBundle } from "../src/backlog-md-reader.ts";
import { finishedTasks } from "../src/import-left-out.ts";
import type { ImportTarget } from "../src/import-plan.ts";
import { nameUid } from "../src/name-uid.ts";

// The IDs the finished tasks get when an import that left them out is completed (SHIP-582): never one an issue has, a
// subtask under its parent, and the same after a run stopped at any file.

const PROJECT = "0192f0c1-2d3e-7f40-8a5b-6c7d8e9f0a1b";
const uid = (number: string): string => nameUid(PROJECT, `task:TASK-${number}`);

type Issue = ImportTarget["issues"][number];

const file = (id: string, of: string | null, more: Partial<Issue> = {}): Issue => ({
	id,
	path: `.shipfr/issues/${id}.md`,
	uid: of === null ? `other-${id}` : uid(of),
	...more,
});

const target = (issues: readonly Issue[]): ImportTarget =>
	({
		project: { uid: PROJECT, key: "SHOP" } as ProjectDetail,
		issues,
		milestones: [],
		comments: [],
	}) as unknown as ImportTarget;

function bundle(
	open: readonly string[],
	completed: readonly string[],
	more: Record<string, Partial<BundleIssue>> = {},
): BacklogBundle["bundle"] {
	const entry = (number: string, folder: string, copy = "") => ({
		record: { kind: "issue", id: `TASK-${number}`, title: number, status: "Done", ...more[number] },
		facts: { kind: "task", from: `${folder}/task-${number}${copy}.md` },
	});
	return {
		mapping: {
			uidName: (_kind: string, id: string) => `task:${id}`,
			names: { parent: "parent_task_id" },
			relations: { dependencies: "blocked_by" },
		},
		entries: [
			...open.map((number) => entry(number, "tasks")),
			...completed.map((number, i) =>
				entry(number, "completed", completed.indexOf(number) === i ? "" : " (copy)"),
			),
		],
	} as unknown as BacklogBundle["bundle"];
}

const idsOf = (
	open: readonly string[],
	completed: readonly string[],
	issues: readonly Issue[],
): string[] => [...finishedTasks(bundle(open, completed), target(issues)).ids.values()];

describe("the ID a finished task gets", () => {
	it("is its own number when that is free", () => {
		expect(idsOf(["1"], ["2", "2.1", "3"], [file("SHOP-1", "1")])).toStrictEqual([
			"SHOP-2",
			"SHOP-2.1",
			"SHOP-3",
		]);
	});

	it("is under the parent an earlier import gave another number", () => {
		expect(idsOf(["2"], ["2.1"], [file("SHOP-8", "2"), file("SHOP-2", null)])).toStrictEqual([
			"SHOP-8.1",
		]);
	});

	it("is the next free one when an imported issue took the number", () => {
		// TASK-5 went to SHOP-12 in a project in use, and TASK-12 comes now.
		expect(idsOf(["5"], ["12"], [file("SHOP-12", "5"), file("SHOP-5", null)])).toStrictEqual([
			"SHOP-13",
		]);
	});

	it("is the next free one under its parent when somebody made a subtask since", () => {
		expect(
			idsOf(["2"], ["2.1", "2.2"], [file("SHOP-2", "2"), file("SHOP-2.1", null)]),
		).toStrictEqual(["SHOP-2.3", "SHOP-2.2"]);
	});

	it("follows a subtask of its family when the parent is gone", () => {
		expect(
			idsOf(["7", "7.1"], ["7.2"], [file("SHOP-12.1", "7.1"), file("SHOP-7", null)]),
		).toStrictEqual(["SHOP-12.2"]);
	});

	it("never takes the number of a file without a readable ID", () => {
		const broken = { id: null, path: ".shipfr/issues/SHOP-3-broken.md", uid: null };
		expect(idsOf([], ["3"], [broken])).toStrictEqual(["SHOP-4"]);
	});

	it("is unique, leaves every issue's ID alone, and stays the same after a stop at any file", () => {
		// A small generator, so a failure names its seed and runs again.
		const random = (seed: number) => () => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed / 2147483648;
		};
		for (let seed = 1; seed <= 60; seed++) {
			const next = random(seed);
			const open: string[] = [];
			const completed: string[] = [];
			for (let top = 1; top <= 6; top++) {
				for (const number of [`${top}`, `${top}.1`, `${top}.2`, `${top}.2.1`]) {
					const roll = next();
					if (roll < 0.3) open.push(number);
					else if (roll < 0.7) completed.push(number);
				}
			}
			const taken = new Set<string>();
			const issues: Issue[] = [];
			// Issues of the project's own, then the imported ones: some at their number, some moved, some removed since.
			for (let i = 0; i < 6; i++) {
				const number = `${1 + Math.floor(next() * 9)}${next() < 0.4 ? `.${1 + Math.floor(next() * 3)}` : ""}`;
				if (!taken.has(number)) issues.push(file(`SHOP-${number}`, null));
				taken.add(number);
			}
			for (const number of open) {
				if (next() < 0.2) continue;
				const at = taken.has(number) ? `${20 + issues.length}` : number;
				issues.push(file(`SHOP-${at}`, number));
				taken.add(at);
			}
			const source = bundle(open, completed);
			const ids = [...finishedTasks(source, target(issues)).ids.values()];
			const clash = ids.find((id, i) => taken.has(id.slice(5)) || ids.indexOf(id) !== i);
			if (ids.length !== completed.length || clash !== undefined)
				expect.fail(`seed ${seed}: ${clash} of ${ids.join(", ")}`);
			for (let stop = 1; stop <= completed.length; stop++) {
				const partial = completed.slice(0, stop).map((number, i) => file(ids[i] as string, number));
				const again = [...finishedTasks(source, target([...issues, ...partial])).ids.values()];
				if (again.join() !== ids.join())
					expect.fail(`seed ${seed}, stopped after ${stop}: ${again.join()} for ${ids.join()}`);
			}
		}
	});
});

describe("the links left to a person", () => {
	it("lists each link once, only from issues that are there and lack it", () => {
		const source = bundle(["3", "4", "5", "6"], ["1", "2"], {
			"3": {
				relations: ["TASK-1", "TASK-1", "TASK-2"].map((id) => ({
					type: "dependencies",
					target: id,
				})),
			},
			"4": { parent: "TASK-1" },
			"5": { parent: "TASK-1" },
			"6": { parent: "TASK-1" },
		});
		const found = finishedTasks(
			source,
			target([
				file("SHOP-3", "3", { blocked_by: [uid("2")] }),
				file("SHOP-4", "4"),
				// Filed under another issue since: the person's choice stays.
				file("SHOP-5", "5", { parent_uid: "somewhere-else" }),
			]),
		);
		expect(found.links.map((l) => [l.issue, l.field, l.target_issue])).toStrictEqual([
			["SHOP-3", "blocked_by", "SHOP-1"],
			["SHOP-4", "parent", "SHOP-1"],
		]);
	});

	it("keeps an ID two files have out, each file named", () => {
		const found = finishedTasks(bundle(["1"], ["1", "2", "2"]), target([file("SHOP-1", "1")]));
		expect([...found.shared.values()]).toStrictEqual([
			{ record: "TASK-1", source: "completed/task-1.md", others: ["tasks/task-1.md"] },
			{
				record: "TASK-2",
				source: "completed/task-2.md",
				others: ["completed/task-2 (copy).md"],
			},
			{
				record: "TASK-2",
				source: "completed/task-2 (copy).md",
				others: ["completed/task-2.md"],
			},
		]);
		expect(found.missing).toStrictEqual([]);
	});
});
