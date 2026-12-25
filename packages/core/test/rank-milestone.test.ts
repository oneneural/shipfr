import type {
	MilestoneRank,
	Outcome,
	RankMilestoneInput,
	ShipfrApi,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-347.1 (ADR 0018): moving milestones in a project's order of them, by the same rules as issues.

const ROOT = "/dev/atlas";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
const scope = { cwd: ROOT };
const uidOf = (n: number): string =>
	`019b3fa1-2ce8-7000-8000-0000000001${String(n).padStart(2, "0")}`;

function milestoneText(
	n: number,
	changes: Record<string, string | null> = {},
	lines: readonly string[] = [],
): string {
	const keys: Record<string, string | null> = {
		schema_version: "1",
		uid: `"${uidOf(n)}"`,
		id: `"m-${n}"`,
		project_uid: `"${ATLAS_UID}"`,
		title: `"Milestone ${n}"`,
		status: "open",
		...changes,
	};
	const written = Object.entries(keys)
		.filter(([, value]) => value !== null)
		.map(([key, value]) => `${key}: ${value}`);
	return `---\n${[...written, ...lines].join("\n")}\n---\n\nWhat it delivers.\n`;
}

/** A project with milestones `m-<first>` to `m-<last>`, each in `m-<n>-x.md`. */
function atlas(first = 1, last = 5) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api: ShipfrApi = createShipfr(ports);
	const t = {
		content,
		ports,
		api,
		put: (n: number, changes: Record<string, string | null> = {}, lines: string[] = []) => {
			content.milestone(ROOT, `m-${n}-x.md`, milestoneText(n, changes, lines));
			return t;
		},
		text: (n: number): string => content.milestoneText(ROOT, `m-${n}-x.md`),
		rank: (
			ref: string,
			to: RankMilestoneInput["to"],
			extra: Omit<Partial<RankMilestoneInput>, "scope"> = {},
		) => api.rankMilestone({ scope, ref, to, ...extra }),
		order: async (): Promise<string[]> => {
			const list = value(await api.listMilestones({ scope }));
			return list.milestones.map((milestone) => milestone.id ?? milestone.file);
		},
		written: () => content.milestoneWrites.map((write) => write.name),
	};
	for (let n = first; n <= last; n += 1) t.put(n);
	return t;
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("the order of milestones", () => {
	it("is by ID in a project nobody ordered, m-0 first and m-10 after m-9, a file with no ID last", async () => {
		const t = atlas(0, 11);
		t.content.milestone(ROOT, "zebra.md", milestoneText(99, { id: null }));
		t.content.milestone(ROOT, "apple.md", milestoneText(98, { id: null }));
		expect(await t.order()).toEqual([
			...Array.from({ length: 12 }, (_, n) => `m-${n}`),
			".shipfr/milestones/apple.md",
			".shipfr/milestones/zebra.md",
		]);
	});

	it("puts M10 and M6.1 where they are worked in two moves, done milestones keeping their places", async () => {
		const t = atlas(0, 11);
		for (const n of [0, 1, 2, 3, 6]) t.put(n, { status: "done" });
		value(await t.rank("m-5", "bottom"));
		value(await t.rank("m-11", "after", { anchor: "m-7" }));
		expect(await t.order()).toEqual([
			"m-0",
			"m-1",
			"m-2",
			"m-3",
			"m-4",
			"m-6",
			"m-7",
			"m-11",
			"m-8",
			"m-9",
			"m-10",
			"m-5",
		]);
		expect(t.written()).toEqual(["m-5-x.md", "m-11-x.md"]);
		// Marking one done moves nothing.
		const before = await t.order();
		value(await t.api.editMilestone({ scope, ref: "m-11", status: "done" }));
		expect(await t.order()).toEqual(before);
	});

	it("settles ties by the number in the ID, then file name, the same whatever the folder lists first", async () => {
		const t = atlas(1, 3);
		for (const n of [3, 2]) t.put(n, {}, ['rank: "9"']);
		t.content.milestone(ROOT, "m-2-a.md", milestoneText(20, { id: '"m-2"' }, ['rank: "9"']));
		const files = value(await t.api.listMilestones({ scope })).milestones.map((m) => m.file);
		expect(files.map((file) => file.split("/").pop())).toEqual([
			"m-2-a.md",
			"m-2-x.md",
			"m-3-x.md",
			"m-1-x.md",
		]);
	});

	it("doesn't change the order of issues or ready work", async () => {
		const t = atlas(1, 2);
		t.content.issue(ROOT, "ATL-1-a.md", issueText(1, { milestone_uid: `"${uidOf(1)}"` }));
		t.content.issue(ROOT, "ATL-2-b.md", issueText(2, { milestone_uid: `"${uidOf(2)}"` }));
		value(await t.rank("m-2", "top"));
		const listed = value(await t.api.listIssues({ scope })).issues.map((issue) => issue.id);
		expect(listed).toEqual(["ATL-1", "ATL-2"]);
		const ready = value(await t.api.readyIssues({ scope })).issues.map((issue) => issue.id);
		expect(ready).toEqual(["ATL-1", "ATL-2"]);
	});
});

describe("milestone rank", () => {
	it("moves a milestone to the top, the bottom, before and after another, writing only its file", async () => {
		const t = atlas(1, 5);
		const before = new Map([1, 2, 3, 4, 5].map((n) => [n, t.text(n)]));

		const top: MilestoneRank = value(await t.rank("M-04", "top"));
		expect(top).toMatchObject({
			change: "replaced",
			to: "top",
			previous_rank: null,
			position: 1,
			previous: null,
			next: { id: "m-1", rank: null },
			rebalanced: [],
			milestone: { id: "m-4", rank: top.rank, revision: top.revision },
		});
		expect(top.milestone).not.toHaveProperty("body");
		for (const n of [1, 2, 3, 5]) expect(t.text(n)).toBe(before.get(n));
		// One line inserted before the closing ---; nothing else.
		expect(t.text(4)).toBe(
			(before.get(4) as string).replace("status: open\n", `status: open\nrank: "${top.rank}"\n`),
		);

		value(await t.rank("m-1", "bottom"));
		expect(await t.order()).toEqual(["m-4", "m-2", "m-3", "m-5", "m-1"]);
		value(await t.rank("m-5", "before", { anchor: "m-2" }));
		expect(await t.order()).toEqual(["m-4", "m-5", "m-2", "m-3", "m-1"]);
		const after = value(await t.rank("m-2", "after", { anchor: uidOf(3) }));
		expect(after).toMatchObject({ position: 4, previous: { id: "m-3" }, next: { id: "m-1" } });
		expect(await t.order()).toEqual(["m-4", "m-5", "m-3", "m-2", "m-1"]);
		// Each write says the project's milestones changed, as an edit of one does.
		expect(t.ports.events.changes.map((c) => [c.kind, c.fields])).toEqual(
			Array.from({ length: 4 }, () => ["project.edited", ["milestones"]]),
		);
	});

	it("gives a new milestone the end of the order after a move to the bottom", async () => {
		const t = atlas(1, 3);
		value(await t.rank("m-1", "bottom"));
		const created = value(await t.api.createMilestone({ scope, title: "Four" }));
		expect(created.milestone).toMatchObject({ id: "m-4", rank: null });
		expect(await t.order()).toEqual(["m-2", "m-3", "m-1", "m-4"]);
	});

	it("writes nothing when the milestone is already in place", async () => {
		const t = atlas(1, 3);
		expect(value(await t.rank("m-1", "top")).change).toBe("unchanged");
		expect(value(await t.rank("m-3", "bottom")).change).toBe("unchanged");
		expect(value(await t.rank("m-2", "after", { anchor: "m-1" })).change).toBe("unchanged");
		expect(value(await t.rank("m-2", "none")).change).toBe("unchanged");
		expect(t.written()).toEqual([]);
	});

	it("replaces a rank with one value splice, clears it with null, and leaves it alone on an edit", async () => {
		const t = atlas(1, 3);
		t.put(2, {}, ['rank: "V"  # chosen by hand']);
		const moved = value(await t.rank("m-2", "top"));
		expect(t.text(2)).toContain(`rank: "${moved.rank}"  # chosen by hand\n`);
		value(await t.api.editMilestone({ scope, ref: "m-2", title: "Renamed" }));
		expect(t.text(2)).toContain(`rank: "${moved.rank}"  # chosen by hand\n`);
		const cleared = value(await t.rank("m-2", "none"));
		expect(cleared).toMatchObject({ rank: null, previous_rank: moved.rank, change: "replaced" });
		expect(t.text(2)).toContain("rank: null  # chosen by hand\n");
		expect(await t.order()).toEqual(["m-1", "m-2", "m-3"]);
	});

	it("sorts a bad rank at the milestone's number, with a warning, until a move replaces it", async () => {
		const t = atlas(1, 3);
		t.put(2, {}, ["rank: 1e5"]);
		const shown = value(await t.api.showMilestone({ scope, ref: "m-2" })).milestone;
		expect(shown).toMatchObject({ valid: true, rank: null });
		expect(shown.diagnostics).toMatchObject([
			{ code: "rank.invalid", severity: "warning", key: "rank" },
		]);
		expect(shown.diagnostics[0]?.message).toContain("`shipfr milestone rank` moves it");
		expect(await t.order()).toEqual(["m-1", "m-2", "m-3"]);
		// To where it already sorts: the value is still replaced.
		const moved = value(await t.rank("m-2", "after", { anchor: "m-1" }));
		expect(moved).toMatchObject({ change: "replaced", milestone: { diagnostics: [] } });
		// In the plain style it was written in.
		expect(t.text(2)).toContain(`rank: ${moved.rank}\n`);
	});

	it("checks what it is asked, naming milestones", async () => {
		const t = atlas(1, 3);
		const refused = async (asked: Promise<Outcome<unknown>>) => {
			const { code, message, details } = error(await asked);
			return { code, message, field: details?.field };
		};
		expect(await refused(t.rank("m-1", "up" as never))).toMatchObject({
			code: "invalid_input",
			field: "to",
			message: expect.stringContaining("Say where the milestone goes"),
		});
		expect(await refused(t.rank("m-1", "before"))).toMatchObject({
			code: "invalid_input",
			field: "anchor",
			message: "A move before another milestone names that milestone.",
		});
		expect(await refused(t.rank("m-1", "top", { anchor: "m-2" }))).toMatchObject({
			code: "invalid_input",
			field: "anchor",
		});
		expect(await refused(t.rank("m-1", "after", { anchor: "ATL-2" }))).toMatchObject({
			code: "invalid_input",
			field: "anchor",
		});
		expect(await refused(t.rank("m-1", "after", { anchor: "M-1" }))).toMatchObject({
			code: "invalid_input",
			field: "anchor",
			message: "m-1 can't go after itself. Nothing was written.",
		});
		expect((await refused(t.rank("m-9", "top"))).code).toBe("not_found.milestone");
		expect((await refused(t.rank("m-1", "after", { anchor: "m-9" }))).code).toBe(
			"not_found.milestone",
		);
		expect(t.written()).toEqual([]);
	});

	it("refuses a stale revision, a newer file and an invalid one, writing nothing", async () => {
		const t = atlas(1, 4);
		const read = value(await t.api.showMilestone({ scope, ref: "m-2" })).milestone.revision ?? "";
		t.put(2, { title: '"Changed outside"' });
		const stale = error(await t.rank("m-2", "top", { expected_revision: read }));
		expect(stale.code).toBe("conflict.stale_revision");
		expect(stale.hint).toBe(
			"Run `shipfr milestone show m-2` to see the change, then rank it again.",
		);
		t.put(3, { schema_version: "2" });
		expect(error(await t.rank("m-3", "top")).code).toBe("schema.unsupported");
		t.put(4, { status: "later" });
		const invalid = error(await t.rank("m-4", "top"));
		expect(invalid.code).toBe("validation.failed");
		expect(invalid.hint).toContain("shipfr milestone show m-4");
		expect(t.written()).toEqual([]);
		// Another milestone still moves beside a file ShipFR won't write.
		value(await t.rank("m-1", "after", { anchor: "m-4" }));
		expect(await t.order()).toEqual(["m-2", "m-3", "m-4", "m-1"]);
	});

	it("refuses to write over a file changed between its read and its write", async () => {
		const t = atlas(1, 2);
		const edit = t.content.editMilestoneFields.bind(t.content);
		t.content.editMilestoneFields = async (...args) => {
			t.put(2, { title: '"Changed outside"' });
			return edit(...args);
		};
		expect(error(await t.rank("m-2", "top")).code).toBe("conflict.stale_revision");
		expect(t.text(2)).toBe(milestoneText(2, { title: '"Changed outside"' }));
	});
});

describe("two writers at once", () => {
	it("each land where they asked, found where the anchor is now", async () => {
		const t = atlas(1, 5);
		t.ports.locks.queue = true;
		await Promise.all([
			t.rank("m-5", "before", { anchor: "m-2" }),
			t.rank("m-4", "before", { anchor: "m-5" }),
		]);
		expect(await t.order()).toEqual(["m-1", "m-4", "m-5", "m-2", "m-3"]);
	});

	it("moving one milestone with one revision: the second is stale", async () => {
		const t = atlas(1, 3);
		t.ports.locks.queue = true;
		const revision =
			value(await t.api.showMilestone({ scope, ref: "m-3" })).milestone.revision ?? "";
		const [first, second] = await Promise.all([
			t.rank("m-3", "top", { expected_revision: revision }),
			t.rank("m-3", "after", { anchor: "m-1", expected_revision: revision }),
		]);
		expect(value(first).position).toBe(1);
		expect(error(second).code).toBe("conflict.stale_revision");
	});
});

describe("a rebalance", () => {
	/** Ranks m-2 to m-5 by hand so that no room is left between m-3 and m-4. */
	function crowded() {
		const t = atlas(1, 7);
		const deep = "V".repeat(32);
		["", "1", "11", "2"].forEach((end, i) => {
			t.put(i + 2, {}, [`rank: "A1${deep}${end}"`]);
		});
		return t;
	}
	const moved = ["m-1", "m-2", "m-3", "m-7", "m-4", "m-5", "m-6"];

	it("re-ranks the ranked milestones around the place, keeping their order, and says which", async () => {
		const t = crowded();
		const done = value(await t.rank("m-7", "after", { anchor: "m-3" }));
		expect(done.rebalanced.map(({ id }) => id).sort()).toEqual(["m-2", "m-3", "m-4", "m-5"]);
		expect(await t.order()).toEqual(moved);
		expect(t.written()).not.toContain("m-1-x.md");
		expect(t.written()).not.toContain("m-6-x.md");
	});

	it("leaves a correct order when it stops part-way, and finishes when run again", async () => {
		const t = crowded();
		let calls = 0;
		const edit = t.content.editMilestoneFields.bind(t.content);
		t.content.editMilestoneFields = async (...args) => {
			calls += 1;
			if (calls === 3) throw new Error("disk full");
			return edit(...args);
		};
		expect(error(await t.rank("m-7", "after", { anchor: "m-3" })).message).toContain("disk full");
		expect((await t.order()).filter((id) => id !== "m-7")).toEqual(
			moved.filter((id) => id !== "m-7"),
		);
		t.content.editMilestoneFields = edit;
		value(await t.rank("m-7", "after", { anchor: "m-3" }));
		expect(await t.order()).toEqual(moved);
	});

	it("is refused whole when it would write a file ShipFR won't write", async () => {
		const t = crowded();
		t.put(4, { schema_version: "2" }, [`rank: "A1${"V".repeat(32)}11"`]);
		const refused = error(await t.rank("m-7", "after", { anchor: "m-3" }));
		expect(refused.code).toBe("schema.unsupported");
		expect(refused.message).toContain("re-ranking m-4");
		expect(t.written()).toEqual([]);
	});
});

describe("a keyed move", () => {
	it("is applied once, journaled under the lock", async () => {
		const t = atlas(1, 3);
		const first = value(await t.rank("m-3", "top", { idempotency_key: KEY }));
		value(await t.rank("m-2", "top"));
		expect(value(await t.rank("m-3", "top", { idempotency_key: KEY }))).toEqual(first);
		expect(await t.order()).toEqual(["m-2", "m-3", "m-1"]);
		expect(t.ports.runtime.calls).toContain("begin milestone.rank m-3-x.md");
		expect(t.content.milestoneWrites.every((write) => write.locked)).toBe(true);
	});

	it("whose process stopped after its write is settled, and runs again from the order as it is", async () => {
		const t = atlas(1, 3);
		t.ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(error(await t.rank("m-3", "top", { idempotency_key: KEY })).code).toBe("store.locked");
		t.ports.runtime.endFailure = undefined;
		expect([...t.ports.runtime.writes.values()]).toMatchObject([
			{ operation: "milestone.rank", file: "m-3-x.md", state: "open" },
		]);
		const again = value(await t.rank("m-3", "top", { idempotency_key: KEY }));
		expect(again).toMatchObject({ change: "unchanged", position: 1 });
		expect(t.content.settled).toMatchObject([{ file: "m-3-x.md", direction: "forward" }]);
		expect([...t.ports.runtime.writes.values()]).toStrictEqual([]);
		expect(t.written()).toEqual(["m-3-x.md"]);
	});
});
