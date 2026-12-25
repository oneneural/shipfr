import {
	BULK_MAX_ITEMS,
	type BulkEditIssuesInput,
	type ClaimHolder,
	type IssueBulkEdit,
	type Outcome,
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

// ADR 0031, "Bulk edits" (SHIP-151): one change to many issues, each item its own revision-checked issue edit in its
// own project, a result per item and a count per project, no rollback, and per-item keys so a resend applies once.

const ATL = "/dev/atlas";
const WEB = "/dev/web";
const GONE = "/dev/gone";
const OLD = "/dev/old";
const WEB_UID = "019b3fa1-2ce8-7000-8000-000000000200";
const GONE_UID = "019b3fa1-2ce8-7000-8000-000000000300";
const OLD_UID = "019b3fa1-2ce8-7000-8000-000000000500";
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
/** A revision of the right shape that no file has. */
const REV = "sha256:000000000000";
const decoder = new TextDecoder();
const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "cli" };

function webIssue(n: number): string {
	return issueText(200 + n, {
		id: `"WEB-${n}"`,
		project_uid: `"${WEB_UID}"`,
		title: `"Web ${n}"`,
	});
}
function oldIssue(n: number): string {
	return issueText(500 + n, { id: `"OLD-${n}"`, project_uid: `"${OLD_UID}"`, title: `"Old ${n}"` });
}

function workspace() {
	const content = new MemoryContent()
		.descriptor(ATL, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.descriptor(WEB, descriptorText(WEB_UID, "WEB", "Atlas web"))
		.descriptor(OLD, descriptorText(OLD_UID, "OLD", "Old"));
	for (const n of [1, 2, 3]) content.issue(ATL, `ATL-${n}-issue.md`, issueText(n));
	for (const n of [7, 8]) content.issue(WEB, `WEB-${n}-web.md`, webIssue(n));
	content.issue(OLD, "OLD-1-old.md", oldIssue(1));
	const registry = new MemoryRegistry().with(
		{ uid: ATLAS_UID, path: ATL, added_at: "2026-11-01T09:00:00Z" },
		{ uid: WEB_UID, path: WEB, added_at: "2026-11-01T09:00:00Z" },
		// Registered, but its folder holds no project: unavailable.
		{ uid: GONE_UID, path: GONE, added_at: "2026-11-01T09:00:00Z" },
		{
			uid: OLD_UID,
			path: OLD,
			added_at: "2026-11-01T09:00:00Z",
			archived_at: "2026-12-01T09:00:00Z",
		},
	);
	const ports = memoryPorts(content, registry);
	const api = createShipfr(ports);
	const text = (root: string, name: string): string =>
		decoder.decode(content.issueBytes(root, name));
	const bulk = (input: Omit<BulkEditIssuesInput, "scope">): Promise<Outcome<IssueBulkEdit>> =>
		api.bulkEditIssues({ scope: { cwd: ATL }, ...input });
	/**
	 * Each item with the revision a dry run shows, as the CLI and the web send them back (the issue's, for one the dry
	 * run already refuses).
	 */
	const scoped = async (
		refs: readonly string[],
		change: BulkEditIssuesInput["change"],
	): Promise<{ ref: string; project: string; expected_revision: string }[]> => {
		const dry = value(await bulk({ items: refs.map((ref) => ({ ref })), change, dry_run: true }));
		return dry.items.map((item) => ({
			ref: item.ref,
			project: item.project?.uid ?? "",
			expected_revision: item.revision ?? item.issue?.revision ?? "",
		}));
	};
	/** What a write leaves: issue file writes, keys and change events. */
	const traces = () => ({
		writes: content.issueWrites.length,
		keys: ports.runtime.keys.size,
		events: ports.events.changes.length,
	});
	return { api, content, ports, text, bulk, scoped, traces };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

describe("bulk edits", () => {
	it("applies the change to each item in its own project, with a line per item and a count per project", async () => {
		const { bulk, scoped, text } = workspace();
		const items = await scoped(["ATL-1", "WEB-7", "ATL-2"], { priority: "high" });
		expect(items.map((item) => item.project)).toEqual([ATLAS_UID, WEB_UID, ATLAS_UID]);
		const result = value(await bulk({ items, change: { priority: "high" } }));
		expect(result.items.map((item) => [item.ref, item.result, item.project?.key])).toEqual([
			["ATL-1", "changed", "ATL"],
			["WEB-7", "changed", "WEB"],
			["ATL-2", "changed", "ATL"],
		]);
		expect(result.projects).toEqual([
			expect.objectContaining({ project: expect.objectContaining({ key: "ATL" }), changed: 2 }),
			expect.objectContaining({ project: expect.objectContaining({ key: "WEB" }), changed: 1 }),
		]);
		expect(result.counts).toEqual({ changed: 3, unchanged: 0, failed: 0, not_reached: 0 });
		expect(text(ATL, "ATL-1-issue.md")).toContain("priority: high");
		expect(text(WEB, "WEB-7-web.md")).toContain("priority: high");
		expect(text(ATL, "ATL-3-issue.md")).not.toContain("priority");
		// An issue that already has the change is unchanged.
		const again = value(
			await bulk({
				items: await scoped(["ATL-1"], { priority: "high" }),
				change: { priority: "high" },
			}),
		);
		expect(again.items[0]?.result).toBe("unchanged");
	});

	it("fails a stale item alone and applies the others", async () => {
		const { api, bulk, scoped, text } = workspace();
		const items = await scoped(["ATL-1", "ATL-2", "ATL-3"], { add_labels: ["web"] });
		// ATL-2 changes between the scope and the apply.
		value(await api.editIssue({ scope: { cwd: ATL }, ref: "ATL-2", title: "Changed meanwhile" }));
		const before = text(ATL, "ATL-2-issue.md");
		const result = value(await bulk({ items, change: { add_labels: ["web"] } }));
		expect(result.items.map((item) => item.result)).toEqual(["changed", "failed", "changed"]);
		expect(result.items[1]?.error?.code).toBe("conflict.stale_revision");
		expect(result.items[1]?.issue?.id).toBe("ATL-2");
		expect(text(ATL, "ATL-2-issue.md")).toBe(before);
		expect(result.counts).toEqual({ changed: 2, unchanged: 0, failed: 1, not_reached: 0 });
	});

	it("fails an unavailable or archived project's items with its code; the other projects apply", async () => {
		const { bulk, scoped } = workspace();
		const items = [
			...(await scoped(["ATL-1", "WEB-8"], { assignee: "dana" })),
			{ ref: "GONE-4", project: GONE_UID, expected_revision: `sha256:${"0".repeat(64)}` },
			{ ref: "OLD-1", project: OLD_UID, expected_revision: `sha256:${"0".repeat(64)}` },
		];
		const result = value(await bulk({ items, change: { assignee: "dana" } }));
		expect(result.items.map((item) => [item.ref, item.result, item.error?.code ?? null])).toEqual([
			["ATL-1", "changed", null],
			["WEB-8", "changed", null],
			["GONE-4", "failed", "project.unavailable"],
			["OLD-1", "failed", "project.archived"],
		]);
		expect(
			result.projects.map((entry) => [entry.project?.uid, entry.changed, entry.failed]),
		).toEqual([
			[ATLAS_UID, 1, 0],
			[WEB_UID, 1, 0],
			[GONE_UID, 0, 1],
			[OLD_UID, 0, 1],
		]);
	});

	it("refuses a claimed item's status change for that item only", async () => {
		const { api, bulk, scoped, text } = workspace();
		value(await api.claimIssue({ scope: { cwd: ATL }, ref: "ATL-2", holder: A }));
		const items = await scoped(["ATL-1", "ATL-2"], { status: "canceled" });
		const before = text(ATL, "ATL-2-issue.md");
		const result = value(await bulk({ items, change: { status: "canceled" } }));
		expect(result.items.map((item) => [item.result, item.error?.code ?? null])).toEqual([
			["changed", null],
			["failed", "conflict.claim_held"],
		]);
		expect(text(ATL, "ATL-1-issue.md")).toContain("status: canceled");
		expect(text(ATL, "ATL-2-issue.md")).toBe(before);
		// The holder may change its own issue in a bulk.
		const held = value(
			await bulk({ items: [items[1] ?? { ref: "" }], change: { status: "canceled" }, holder: A }),
		);
		expect(held.items[0]?.result).toBe("changed");
	});

	it("writes nothing in a dry run, and answers each item's project and revision", async () => {
		const { bulk, traces } = workspace();
		const before = traces();
		const result = value(
			await bulk({
				items: [{ ref: "ATL-1" }, { ref: "WEB-7" }, { ref: "ATL-9" }],
				change: { priority: "low" },
				dry_run: true,
			}),
		);
		expect(result.dry_run).toBe(true);
		expect(result.items.map((item) => [item.result, item.error?.code ?? null])).toEqual([
			["changed", null],
			["changed", null],
			["failed", "not_found.issue"],
		]);
		expect(result.items[0]?.revision).toMatch(/^sha256:/);
		expect(traces()).toEqual(before);
	});

	it(`refuses more than ${BULK_MAX_ITEMS} items with limit.exceeded, writing nothing`, async () => {
		const { bulk, traces } = workspace();
		const before = traces();
		const items = Array.from({ length: BULK_MAX_ITEMS + 1 }, () => ({
			ref: "ATL-1",
			expected_revision: `sha256:${"0".repeat(64)}`,
		}));
		const refused = await bulk({ items, change: { priority: "low" } });
		expect(refused.ok).toBe(false);
		if (refused.ok) return;
		expect(refused.error.code).toBe("limit.exceeded");
		expect(refused.error.details).toEqual({
			limit: "bulk_items",
			max: BULK_MAX_ITEMS,
			size: BULK_MAX_ITEMS + 1,
		});
		expect(refused.error.message).toBe(
			`The bulk edit would change ${BULK_MAX_ITEMS + 1} issues, more than bulk_items (${BULK_MAX_ITEMS}), so nothing was written.`,
		);
		expect(traces()).toEqual(before);
	});

	it("refuses a bad input before any write: no items, no change, an unknown field, a missing or malformed revision", async () => {
		const { bulk, traces } = workspace();
		const before = traces();
		const asks: [Omit<BulkEditIssuesInput, "scope">, string][] = [
			[{ items: [], change: { priority: "low" } }, "items"],
			[{ items: [{ ref: "ATL-1", expected_revision: REV }], change: {} }, "change"],
			[
				{
					items: [{ ref: "ATL-1", expected_revision: REV }],
					change: { title: "x" } as unknown as BulkEditIssuesInput["change"],
				},
				"change",
			],
			[{ items: [{ ref: "ATL-1" }], change: { priority: "low" } }, "items.expected_revision"],
			// A revision that can't be one, on a later item, refuses the whole bulk before the first is written.
			[
				{
					items: [
						{ ref: "ATL-1", expected_revision: REV },
						{ ref: "ATL-2", expected_revision: "nope" },
					],
					change: { priority: "low" },
				},
				"items.expected_revision",
			],
			[
				{
					items: [{ ref: "ATL-1", expected_revision: REV }],
					change: { priority: "low" },
					reopen: { via: "web" },
				},
				"reopen",
			],
		];
		for (const [input, field] of asks) {
			const refused = await bulk(input);
			if (refused.ok) throw new Error(`accepted ${JSON.stringify(input)}`);
			expect(refused.error.code).toBe("invalid_input");
			expect(refused.error.details?.field).toBe(field);
		}
		expect(traces()).toEqual(before);
	});

	it("applies each item once when the same bulk is sent again, after a lost answer or a stop midway", async () => {
		const { bulk, scoped, text, ports } = workspace();
		const items = await scoped(["ATL-1", "ATL-2", "WEB-7"], { add_labels: ["urgent-fix"] });
		// Stopped midway: only the first item was applied under the key.
		const first = value(
			await bulk({
				items: items.slice(0, 1),
				change: { add_labels: ["urgent-fix"] },
				idempotency_key: KEY,
			}),
		);
		expect(first.counts.changed).toBe(1);
		const afterFirst = text(ATL, "ATL-1-issue.md");
		const written = ports.events.changes.length;
		// The resend of the whole bulk with the same key: the first item answers its first result and isn't written
		// again; the others apply.
		const resent = await bulk({
			items,
			change: { add_labels: ["urgent-fix"] },
			idempotency_key: KEY,
		});
		const result = value(resent);
		expect(result.items.map((item) => item.result)).toEqual(["changed", "changed", "changed"]);
		expect(text(ATL, "ATL-1-issue.md")).toBe(afterFirst);
		expect(ports.events.changes.length).toBe(written + 2);
		// And once more, after a lost answer: nothing is written.
		const last = value(
			await bulk({ items, change: { add_labels: ["urgent-fix"] }, idempotency_key: KEY }),
		);
		expect(last.items.map((item) => item.result)).toEqual(["changed", "changed", "changed"]);
		// Each item says it was answered from its receipt, so a replay never reads as a fresh write.
		expect(last.items.map((item) => item.warnings.map((warning) => warning.code))).toEqual([
			["idempotency.replayed"],
			["idempotency.replayed"],
			["idempotency.replayed"],
		]);
		expect(ports.events.changes.length).toBe(written + 2);
		expect(text(WEB, "WEB-7-web.md")).toContain("urgent-fix");
	});

	it("edits an issue named twice once", async () => {
		const { bulk, scoped } = workspace();
		const items = await scoped(["ATL-1", "atl-1"], { priority: "low" });
		const result = value(await bulk({ items, change: { priority: "low" } }));
		expect(result.items.map((item) => [item.result, item.error?.details?.reason ?? null])).toEqual([
			["changed", null],
			["failed", "duplicate_item"],
		]);
	});

	// SHIP-342: each try at a held lock waits its full time (about 2 s), so a locked project is tried once.
	describe("in a project whose lock another process holds", () => {
		const HELD = {
			code: "store.locked",
			message: "Another ShipFR process holds Atlas's lock.",
			details: { path: "/data/locks/atlas.lock", pid: 4242, host: "desk" },
		} as const;

		/**
		 * The workspace with Atlas's lock held by another process while `held` is true; `tries` counts the waits for it.
		 * `takenNext`: the other process takes it as soon as the next write to Atlas lets go.
		 */
		function lockedAtlas() {
			const made = workspace();
			const lock = { held: true, takenNext: false, tries: 0 };
			const api = createShipfr({
				...made.ports,
				locks: {
					withProjectLock: async (uid, work) => {
						if (uid === ATLAS_UID && lock.held) {
							lock.tries += 1;
							throw new PortFailure(HELD);
						}
						const done = await made.ports.locks.withProjectLock(uid, work);
						if (uid === ATLAS_UID && lock.takenNext) lock.held = true;
						return done;
					},
				},
			});
			const bulk = async (input: Omit<BulkEditIssuesInput, "scope">): Promise<IssueBulkEdit> =>
				value(await api.bulkEditIssues({ scope: { cwd: ATL }, ...input }));
			return { ...made, lock, bulk };
		}

		it("waits for the lock once, fails that project's items alike and applies the other project's", async () => {
			const { bulk, lock, scoped, text } = lockedAtlas();
			const items = await scoped(["ATL-1", "WEB-7", "ATL-2", "ATL-3", "WEB-8"], {
				priority: "low",
			});
			const result = await bulk({ items, change: { priority: "low" } });
			expect(lock.tries).toBe(1);
			expect(result.items.map((item) => [item.ref, item.result])).toEqual([
				["ATL-1", "failed"],
				["WEB-7", "changed"],
				["ATL-2", "failed"],
				["ATL-3", "failed"],
				["WEB-8", "changed"],
			]);
			// Each failed item names its own issue and carries the whole error, as the one that waited does.
			for (const at of [0, 2, 3]) {
				expect(result.items[at]).toMatchObject({
					project: { uid: ATLAS_UID },
					issue: { id: items[at]?.ref },
					revision: null,
					error: HELD,
					warnings: [],
				});
			}
			expect(result.counts).toEqual({ changed: 2, unchanged: 0, failed: 3, not_reached: 0 });
			expect(text(WEB, "WEB-7-web.md")).toContain("priority: low");
			expect(text(WEB, "WEB-8-web.md")).toContain("priority: low");
			for (const n of [1, 2, 3])
				expect(text(ATL, `ATL-${n}-issue.md`)).not.toContain("priority: low");
		});

		it("still says what is wrong with an item the lock has no part in", async () => {
			const { bulk, lock, scoped } = lockedAtlas();
			const [one] = await scoped(["ATL-1"], { priority: "low" });
			if (one === undefined) throw new Error("no item");
			const result = await bulk({
				items: [one, one, { ...one, ref: "not a ref" }, { ...one, ref: "ATL-99" }],
				change: { priority: "low" },
			});
			expect(
				result.items.map((item) => [item.error?.code, item.error?.details?.reason ?? null]),
			).toEqual([
				["store.locked", null],
				["invalid_input", "duplicate_item"],
				["invalid_input", null],
				// Whether an issue is there is read under the lock.
				["store.locked", null],
			]);
			expect(lock.tries).toBe(1);
		});

		it("applies what failed, and nothing twice, when the same bulk is sent again with its key", async () => {
			const { bulk, lock, ports, scoped, text } = lockedAtlas();
			const change = { add_labels: ["urgent-fix"] };
			const items = await scoped(["ATL-1", "ATL-2", "ATL-3", "WEB-7"], change);
			const input = { items, change, idempotency_key: KEY };
			// Another process takes the lock once the first item is written.
			lock.held = false;
			lock.takenNext = true;
			const first = await bulk(input);
			expect(first.items.map((item) => [item.result, item.error?.code ?? null])).toEqual([
				["changed", null],
				["failed", "store.locked"],
				["failed", "store.locked"],
				["changed", null],
			]);
			expect(lock.tries).toBe(1);
			const written = {
				atlas: text(ATL, "ATL-1-issue.md"),
				web: text(WEB, "WEB-7-web.md"),
				events: ports.events.changes.length,
			};

			lock.held = false;
			lock.takenNext = false;
			const again = await bulk(input);
			expect(
				again.items.map((item) => [item.result, item.warnings.map((warning) => warning.code)]),
			).toEqual([
				["changed", ["idempotency.replayed"]],
				["changed", []],
				["changed", []],
				["changed", ["idempotency.replayed"]],
			]);
			expect(text(ATL, "ATL-1-issue.md")).toBe(written.atlas);
			expect(text(WEB, "WEB-7-web.md")).toBe(written.web);
			expect(ports.events.changes.length).toBe(written.events + 2);
			for (const n of [2, 3]) expect(text(ATL, `ATL-${n}-issue.md`)).toContain("urgent-fix");
		});

		it("answers a dry run without the lock", async () => {
			const { bulk, lock } = lockedAtlas();
			const result = await bulk({
				items: [{ ref: "ATL-1" }, { ref: "ATL-2" }],
				change: { priority: "low" },
				dry_run: true,
			});
			expect(result.counts.changed).toBe(2);
			expect(lock.tries).toBe(0);
		});
	});

	it("stops at an unexpected error: that item fails with internal and the rest are not reached", async () => {
		const { ports, scoped, text } = workspace();
		const items = await scoped(["ATL-1", "ATL-2", "WEB-7"], { priority: "low" });
		const broken = createShipfr({
			...ports,
			locks: {
				withProjectLock: (uid, work) => {
					if (uid !== ATLAS_UID) return ports.locks.withProjectLock(uid, work);
					throw new Error("disk on fire");
				},
			},
		});
		const result = value(
			await broken.bulkEditIssues({ scope: { cwd: ATL }, items, change: { priority: "low" } }),
		);
		expect(result.items.map((item) => [item.ref, item.result, item.error?.code ?? null])).toEqual([
			["ATL-1", "failed", "internal"],
			["ATL-2", "not_reached", null],
			["WEB-7", "not_reached", null],
		]);
		expect(result.counts).toEqual({ changed: 0, unchanged: 0, failed: 1, not_reached: 2 });
		expect(result.projects.map((entry) => [entry.project?.uid, entry.not_reached])).toEqual([
			[ATLAS_UID, 1],
			[WEB_UID, 1],
		]);
		expect(text(WEB, "WEB-7-web.md")).not.toContain("priority: low");
	});
});
