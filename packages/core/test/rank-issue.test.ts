import type { IssueRank, Outcome, RankIssueInput, ShipfrApi, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-289.1 (ADR 0018): moving issues in a project's manual order from the API the CLI and MCP share.

const ROOT = "/dev/atlas";
const decoder = new TextDecoder();

function atlas(count = 5) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api: ShipfrApi = createShipfr(ports);
	const scope = { cwd: ROOT };
	for (let n = 1; n <= count; n += 1) content.issue(ROOT, `ATL-${n}-i.md`, issueText(n));
	const t = {
		content,
		ports,
		api,
		put: (n: number, changes: Record<string, string | null> = {}, lines: string[] = []) => {
			content.issue(ROOT, `ATL-${n}-i.md`, issueText(n, changes, lines));
			return t;
		},
		text: (n: number): string => decoder.decode(content.issueBytes(ROOT, `ATL-${n}-i.md`)),
		rank: (
			ref: string,
			to: RankIssueInput["to"],
			extra: Omit<Partial<RankIssueInput>, "scope"> = {},
		) => api.rankIssue({ scope, ref, to, ...extra }),
		order: async (): Promise<string[]> => {
			const list = value(await api.listIssues({ scope }));
			return list.issues.map((issue) => issue.id ?? issue.file);
		},
		ready: async (): Promise<string[]> => {
			const list = value(await api.readyIssues({ scope, limit: 100 }));
			return list.issues.map((issue) => issue.id);
		},
	};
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

describe("issue rank", () => {
	it("leaves a project nobody ordered in number order", async () => {
		const t = atlas(3);
		expect(await t.order()).toEqual(["ATL-1", "ATL-2", "ATL-3"]);
	});

	it("moves an issue to the top, the bottom, before and after another, writing only its file", async () => {
		const t = atlas(5);
		const before = new Map([1, 2, 3, 4, 5].map((n) => [n, t.text(n)]));

		const top = value(await t.rank("atl-4", "top"));
		expect(top).toMatchObject({ change: "replaced", to: "top", previous_rank: null, position: 1 });
		expect(top.next?.id).toBe("ATL-1");
		expect(top.previous).toBeNull();
		expect(await t.order()).toEqual(["ATL-4", "ATL-1", "ATL-2", "ATL-3", "ATL-5"]);
		// Only ATL-4 changed, by one inserted line before the closing ---.
		for (const n of [1, 2, 3, 5]) expect(t.text(n)).toBe(before.get(n));
		expect(t.text(4)).toBe(
			(before.get(4) as string).replace(
				'created_at: "2026-11-29T10:00:00Z"\n',
				`created_at: "2026-11-29T10:00:00Z"\nrank: "${top.rank}"\n`,
			),
		);

		value(await t.rank("ATL-1", "bottom"));
		expect(await t.order()).toEqual(["ATL-4", "ATL-2", "ATL-3", "ATL-5", "ATL-1"]);
		value(await t.rank("ATL-5", "before", { anchor: "ATL-2" }));
		expect(await t.order()).toEqual(["ATL-4", "ATL-5", "ATL-2", "ATL-3", "ATL-1"]);
		const after = value(await t.rank("ATL-2", "after", { anchor: "ATL-3" }));
		expect(after.previous?.id).toBe("ATL-3");
		expect(after.next?.id).toBe("ATL-1");
		expect(await t.order()).toEqual(["ATL-4", "ATL-5", "ATL-3", "ATL-2", "ATL-1"]);
		expect(
			t.ports.events.changes.filter((c) => c.kind === "issue.edited").map((c) => c.fields),
		).toEqual([["rank"], ["rank"], ["rank"], ["rank"]]);
	});

	it("replaces a rank with one value splice, and clears it with null", async () => {
		const t = atlas(3);
		t.put(2, {}, ['rank: "V"  # chosen by hand']);
		const moved = value(await t.rank("ATL-2", "top"));
		expect(t.text(2)).toContain(`rank: "${moved.rank}"  # chosen by hand\n`);
		const cleared = value(await t.rank("ATL-2", "none"));
		expect(cleared).toMatchObject({ rank: null, previous_rank: moved.rank, change: "replaced" });
		expect(t.text(2)).toContain("rank: null  # chosen by hand\n");
		expect(await t.order()).toEqual(["ATL-1", "ATL-2", "ATL-3"]);
	});

	it("writes nothing when the issue is already in place", async () => {
		const t = atlas(3);
		const writes = t.content.issueWrites.length;
		expect(value(await t.rank("ATL-1", "top")).change).toBe("unchanged");
		expect(value(await t.rank("ATL-3", "bottom")).change).toBe("unchanged");
		expect(value(await t.rank("ATL-2", "after", { anchor: "ATL-1" })).change).toBe("unchanged");
		expect(value(await t.rank("ATL-2", "none")).change).toBe("unchanged");
		expect(t.content.issueWrites.length).toBe(writes);
	});

	it("puts an issue among unranked ones by writing only the moved issue", async () => {
		const t = atlas(10);
		value(await t.rank("ATL-9", "after", { anchor: "ATL-2" }));
		expect(await t.order()).toEqual([
			"ATL-1",
			"ATL-2",
			"ATL-9",
			"ATL-3",
			"ATL-4",
			"ATL-5",
			"ATL-6",
			"ATL-7",
			"ATL-8",
			"ATL-10",
		]);
		expect(t.content.issueWrites.map((w) => w.name)).toEqual(["ATL-9-i.md"]);
	});

	it("keeps new issues arriving after a move to the bottom", async () => {
		const t = atlas(3);
		value(await t.rank("ATL-1", "bottom"));
		value(await t.api.createIssue({ scope: { cwd: ROOT }, title: "Later" }));
		expect(await t.order()).toEqual(["ATL-2", "ATL-3", "ATL-1", "ATL-4"]);
	});

	it("sorts an issue with a bad rank at its number, with a warning, and ranks it on a move", async () => {
		const t = atlas(3);
		t.put(3, {}, ["rank: 5"]);
		const shown = value(await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-3" }));
		expect(shown.issue.valid).toBe(true);
		expect(shown.issue.rank).toBeNull();
		expect(shown.issue.diagnostics).toEqual([
			expect.objectContaining({ code: "rank.invalid", severity: "warning", key: "rank" }),
		]);
		expect(await t.order()).toEqual(["ATL-1", "ATL-2", "ATL-3"]);
		expect(await t.ready()).toEqual(["ATL-1", "ATL-2", "ATL-3"]);
		value(await t.rank("ATL-3", "top"));
		expect(await t.order()).toEqual(["ATL-3", "ATL-1", "ATL-2"]);
	});

	it("clears a bad rank with null, and replaces it on a move to where the issue already sorts (SHIP-292)", async () => {
		const t = atlas(3);
		t.put(3, {}, ['rank: "not-a-rank"']);
		const cleared = value(await t.rank("ATL-3", "none"));
		expect(cleared).toMatchObject({ change: "replaced", previous_rank: null, rank: null });
		expect(t.text(3)).toContain("rank: null\n");
		expect(
			value(await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-3" })).issue.diagnostics,
		).toEqual([]);
		expect(value(await t.rank("ATL-3", "none")).change).toBe("unchanged");
		// ATL-2 sorts between ATL-1 and ATL-3 at its number: a move there writes a rank in place of the bad value.
		t.put(2, {}, ["rank: 5"]);
		const moved = value(await t.rank("ATL-2", "after", { anchor: "ATL-1" }));
		expect(moved.change).toBe("replaced");
		// The value keeps the old one's plain style, and reads as a rank.
		expect(t.text(2)).toContain(`rank: ${moved.rank}\n`);
		const shown = value(await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-2" })).issue;
		expect(shown.rank).toBe(moved.rank);
		expect(shown.diagnostics).toEqual([]);
		expect(await t.order()).toEqual(["ATL-1", "ATL-2", "ATL-3"]);
	});

	it("refuses a place between issues whose IDs are too long for a rank to fit, writing nothing (SHIP-292)", async () => {
		const t = atlas(2);
		const big = 10n ** 40n;
		for (const [n, last] of [
			[11, 1n],
			[12, 2n],
		] as const) {
			const id = `ATL-${big}.${big}.${big + last}`;
			t.content.issue(ROOT, `${id}-i.md`, issueText(n, { id: `"${id}"` }));
		}
		const writes = t.content.issueWrites.length;
		const refused = error(
			await t.rank("ATL-1", "after", { anchor: `ATL-${big}.${big}.${big + 1n}` }),
		);
		expect(refused).toMatchObject({
			code: "invalid_input",
			details: { field: "anchor", reason: "no_room" },
		});
		expect(refused.message).toContain("Nothing was written.");
		expect(t.content.issueWrites.length).toBe(writes);
		// Elsewhere it moves as ever.
		expect(value(await t.rank("ATL-1", "bottom")).change).toBe("replaced");
	});

	it("orders ready work by priority, then the manual order", async () => {
		const t = atlas(4);
		t.put(4, { priority: "high" });
		value(await t.rank("ATL-3", "top"));
		value(await t.rank("ATL-1", "bottom"));
		expect(await t.order()).toEqual(["ATL-3", "ATL-2", "ATL-4", "ATL-1"]);
		expect(await t.ready()).toEqual(["ATL-4", "ATL-3", "ATL-2", "ATL-1"]);
	});

	it("pages ready work across ranked and unranked issues with its cursor", async () => {
		const t = atlas(5);
		value(await t.rank("ATL-5", "top"));
		value(await t.rank("ATL-2", "bottom"));
		const scope = { cwd: ROOT };
		const first = value(await t.api.readyIssues({ scope, limit: 2 }));
		const second = value(
			await t.api.readyIssues({ scope, limit: 10, cursor: first.next_cursor as string }),
		);
		expect([...first.issues, ...second.issues].map((issue) => issue.id)).toEqual([
			"ATL-5",
			"ATL-1",
			"ATL-3",
			"ATL-4",
			"ATL-2",
		]);
		expect(first.issues[0]?.rank).not.toBeNull();
		expect(first.issues[1]?.rank).toBeNull();
	});

	it("refuses a stale revision, and accepts the current one", async () => {
		const t = atlas(3);
		const shown = value(await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-3" }));
		value(await t.rank("ATL-3", "top"));
		const stale = error(
			await t.rank("ATL-3", "bottom", { expected_revision: shown.issue.revision as string }),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(await t.order()).toEqual(["ATL-3", "ATL-1", "ATL-2"]);
		const now = value(await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-3" }));
		value(await t.rank("ATL-3", "bottom", { expected_revision: now.issue.revision as string }));
		expect(await t.order()).toEqual(["ATL-1", "ATL-2", "ATL-3"]);
	});

	it("checks what it is asked", async () => {
		const t = atlas(2);
		expect(error(await t.rank("ATL-1", "before")).details).toMatchObject({ field: "anchor" });
		expect(error(await t.rank("ATL-1", "top", { anchor: "ATL-2" })).code).toBe("invalid_input");
		expect(error(await t.rank("ATL-1", "after", { anchor: "ATL-1" })).code).toBe("invalid_input");
		expect(error(await t.rank("ATL-1", "after", { anchor: "ATL-9" })).code).toBe("not_found.issue");
		expect(error(await t.rank("ATL-1", "sideways" as "top")).details).toMatchObject({
			field: "to",
		});
	});

	it("repeats a keyed move once", async () => {
		const t = atlas(3);
		const first = value(await t.rank("ATL-3", "top", { idempotency_key: "k-1" }));
		const again = value(await t.rank("ATL-3", "top", { idempotency_key: "k-1" }));
		expect(again).toEqual(first);
		expect(t.content.issueWrites).toHaveLength(1);
		expect(error(await t.rank("ATL-2", "top", { idempotency_key: "k-1" })).code).toBe(
			"conflict.idempotency_reused",
		);
	});
});

describe("two writers at once", () => {
	it("settle the same way every time for the same order of arrival", async () => {
		const outcomes = new Set<string>();
		for (let round = 0; round < 20; round += 1) {
			const t = atlas(4);
			t.ports.locks.queue = true;
			const [a, b] = await Promise.all([
				t.rank("ATL-3", "after", { anchor: "ATL-1" }),
				t.rank("ATL-4", "after", { anchor: "ATL-1" }),
			]);
			value(a);
			value(b);
			// The second, arriving after the first, lands just after ATL-1 as asked, above the first.
			const order = await t.order();
			expect(order).toEqual(["ATL-1", "ATL-4", "ATL-3", "ATL-2"]);
			outcomes.add(JSON.stringify([order, t.text(3), t.text(4)]));
		}
		expect(outcomes.size).toBe(1);
	});

	it("settle ties from a merge by readable number, then UID", async () => {
		const t = atlas(4);
		// Two branches each moved an issue and chose the same rank.
		t.put(4, {}, ['rank: "A1V"']);
		t.put(3, {}, ['rank: "A1V"']);
		expect(await t.order()).toEqual(["ATL-1", "ATL-3", "ATL-4", "ATL-2"]);
		// A move between the two tied issues re-ranks only them.
		value(await t.rank("ATL-2", "after", { anchor: "ATL-3" }));
		expect(await t.order()).toEqual(["ATL-1", "ATL-3", "ATL-2", "ATL-4"]);
		const written = new Set(t.content.issueWrites.map((w) => w.name));
		expect(written.has("ATL-2-i.md")).toBe(true);
		expect(written.has("ATL-1-i.md")).toBe(false);
	});

	it("the same issue moved by two callers with one revision: the second is stale", async () => {
		const t = atlas(3);
		t.ports.locks.queue = true;
		const revision = value(await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-2" })).issue
			.revision as string;
		const [a, b] = await Promise.all([
			t.rank("ATL-2", "top", { expected_revision: revision }),
			t.rank("ATL-2", "bottom", { expected_revision: revision }),
		]);
		expect(a.ok).toBe(true);
		expect(error(b).code).toBe("conflict.stale_revision");
		expect(await t.order()).toEqual(["ATL-2", "ATL-1", "ATL-3"]);
	});
});

describe("rebalance", () => {
	/** Ranks ATL-2 to ATL-6 by hand so that the gap between ATL-3 and ATL-4 is used up. */
	function crowded() {
		const t = atlas(7);
		const deep = "V".repeat(32);
		t.put(2, {}, [`rank: "A1${deep}"`]);
		t.put(3, {}, [`rank: "A1${deep}1"`]);
		t.put(4, {}, [`rank: "A1${deep}11"`]);
		t.put(5, {}, [`rank: "A1${deep}2"`]);
		return t;
	}

	it("re-ranks the run around the place, keeping its order, and writes nothing else", async () => {
		const t = crowded();
		expect(await t.order()).toEqual([
			"ATL-1",
			"ATL-2",
			"ATL-3",
			"ATL-4",
			"ATL-5",
			"ATL-6",
			"ATL-7",
		]);
		const moved = value(await t.rank("ATL-7", "after", { anchor: "ATL-3" }));
		expect(moved.rebalanced.map((issue) => issue.id).sort()).toEqual([
			"ATL-2",
			"ATL-3",
			"ATL-4",
			"ATL-5",
		]);
		expect(await t.order()).toEqual([
			"ATL-1",
			"ATL-2",
			"ATL-3",
			"ATL-7",
			"ATL-4",
			"ATL-5",
			"ATL-6",
		]);
		// ATL-1 and ATL-6 have no rank and bound the run: never written.
		const written = t.content.issueWrites.map((w) => w.name);
		expect(written).not.toContain("ATL-1-i.md");
		expect(written).not.toContain("ATL-6-i.md");
		for (const n of [2, 3, 4, 5, 7]) {
			const rank = /rank: "([0-9A-Za-z]+)"/.exec(t.text(n))?.[1] ?? "";
			expect(rank.length).toBeLessThanOrEqual(6);
		}
	});

	it("leaves a correct order when it stops part-way", async () => {
		const t = crowded();
		const order = ["ATL-1", "ATL-2", "ATL-3", "ATL-4", "ATL-5", "ATL-6"];
		// The writer fails on the third file it is asked to write.
		let calls = 0;
		const edit = t.content.editIssueFields.bind(t.content);
		t.content.editIssueFields = async (...args) => {
			calls += 1;
			if (calls === 3) throw new Error("disk full");
			return edit(...args);
		};
		expect(error(await t.rank("ATL-7", "after", { anchor: "ATL-3" })).message).toContain(
			"disk full",
		);
		const now = await t.order();
		expect(now.filter((id) => id !== "ATL-7")).toEqual(order);
		t.content.editIssueFields = edit;
		value(await t.rank("ATL-7", "after", { anchor: "ATL-3" }));
		expect(await t.order()).toEqual([
			"ATL-1",
			"ATL-2",
			"ATL-3",
			"ATL-7",
			"ATL-4",
			"ATL-5",
			"ATL-6",
		]);
	});
});

describe("results", () => {
	it("name the issue, its rank, place and neighbours", async () => {
		const t = atlas(3);
		const moved: IssueRank = value(await t.rank("ATL-2", "after", { anchor: "ATL-3" }));
		expect(moved).toMatchObject({
			to: "after",
			position: 3,
			previous: { id: "ATL-3", rank: null },
			next: null,
			rebalanced: [],
			change: "replaced",
		});
		expect(moved.issue.rank).toBe(moved.rank);
		expect(moved.revision).not.toBe(moved.previous_revision);
		expect(moved.issue.revision).toBe(moved.revision);
	});
});
