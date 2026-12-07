import { readFileSync } from "node:fs";
import type {
	ClaimHolder,
	EditIssueInput,
	IssueEdit,
	Outcome,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-76, SHIP-77, ADR 0001 (Dependencies): `blocked_by` holds UIDs on the dependent issue only; ShipFR's own
// commands refuse cycles and other projects' issues; the reverse is derived.

const ROOT = "/dev/atlas";
const decoder = new TextDecoder();
/** ADR 0001's example issue, ATL-42, which waits on ATL-31. */
const ATL_42 = readFileSync(
	new URL("../../markdown/test/fixtures/format-v1/ATL-42-add-email-sign-in.md", import.meta.url),
	"utf8",
);
const B: ClaimHolder = { token: "b".repeat(43), actor: "agent-b", via: "cli" };

function atlas(files: Record<string, string> = {}) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	const all: Record<string, string> = {
		"ATL-1-one.md": issueText(1),
		"ATL-2-two.md": issueText(2),
		"ATL-3-three.md": issueText(3),
		...files,
	};
	for (const [name, text] of Object.entries(all)) content.issue(ROOT, name, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const scope = { cwd: ROOT };
	return {
		ports,
		api,
		text: (name: string): string => decoder.decode(content.issueBytes(ROOT, name)),
		edit: (
			ref: string,
			input: Omit<EditIssueInput, "scope" | "ref">,
		): Promise<Outcome<IssueEdit>> => api.editIssue({ scope, ref, ...input }),
		show: async (ref: string) => value(await api.showIssue({ scope, ref })),
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("adding a dependency", () => {
	it("inserts blocked_by with the UID before the closing ---, changing nothing else", async () => {
		const t = atlas();
		const before = t.text("ATL-2-two.md");
		const edited = value(await t.edit("ATL-2", { add_blocked_by: ["atl-1"] }));
		expect(t.text("ATL-2-two.md")).toBe(
			before.replace("\n---\n\nBody", `\nblocked_by: [${uid(1)}]\n---\n\nBody`),
		);
		expect(edited.change).toBe("replaced");
		expect(edited.changes).toStrictEqual([{ field: "blocked_by", previous: [], value: [uid(1)] }]);
		expect(edited.dependencies).toStrictEqual({
			changed: [{ uid: uid(1), resolved: true, id: "ATL-1", title: "Issue 1", status: "todo" }],
			already: [],
			blockers: [{ uid: uid(1), resolved: true, id: "ATL-1", title: "Issue 1", status: "todo" }],
		});
		expect(t.ports.events.changes).toMatchObject([
			{ kind: "issue.edited", fields: ["blocked_by"] },
		]);
	});

	it("appends to ADR 0001's example byte for byte, by readable ID or UID", async () => {
		const t = atlas({
			"ATL-42-add-email-sign-in.md": ATL_42,
			"ATL-31-session-design.md": issueText(31),
		});
		value(await t.edit("ATL-42", { add_blocked_by: ["ATL-1", uid(2).toUpperCase()] }));
		expect(t.text("ATL-42-add-email-sign-in.md")).toBe(
			ATL_42.replace(
				'  - "019b3fa1-2ce8-7000-8000-000000000031"\n',
				`  - "019b3fa1-2ce8-7000-8000-000000000031"\n  - ${uid(1)}\n  - ${uid(2)}\n`,
			),
		);
		const shown = await t.show("ATL-42");
		expect(shown.blockers.map((b) => b.id)).toStrictEqual(["ATL-31", "ATL-1", "ATL-2"]);
		// Its ID-less acceptance criteria are notes (ADR 0012).
		expect(shown.issue.diagnostics.map((d) => d.code)).toStrictEqual([
			"metadata.unknown_key",
			"criteria.missing_id",
			"criteria.missing_id",
		]);
	});

	it("changes nothing and says so for an issue already listed", async () => {
		const t = atlas({ "ATL-2-two.md": issueText(2, {}, ["blocked_by:", `  - "${uid(1)}"`]) });
		const before = t.text("ATL-2-two.md");
		const same = value(await t.edit("ATL-2", { add_blocked_by: ["ATL-1"] }));
		expect(same.change).toBe("unchanged");
		expect(same.changes).toStrictEqual([]);
		expect(same.dependencies?.already.map((b) => b.id)).toStrictEqual(["ATL-1"]);
		expect(t.text("ATL-2-two.md")).toBe(before);
		// One new and one already there: only the new one is written.
		const mixed = value(await t.edit("ATL-2", { add_blocked_by: ["ATL-1", "ATL-3"] }));
		expect(mixed.dependencies?.changed.map((b) => b.id)).toStrictEqual(["ATL-3"]);
		expect(mixed.dependencies?.already.map((b) => b.id)).toStrictEqual(["ATL-1"]);
		expect(t.text("ATL-2-two.md")).toBe(
			before.replace(`  - "${uid(1)}"\n`, `  - "${uid(1)}"\n  - ${uid(3)}\n`),
		);
	});

	it("refuses an issue waiting on itself, writing nothing", async () => {
		const t = atlas();
		const before = t.text("ATL-1-one.md");
		const refused = error(await t.edit("ATL-1", { add_blocked_by: ["ATL-1"] }));
		expect(refused).toMatchObject({
			code: "dependency.cycle",
			details: {
				cycle: [
					{ uid: uid(1), id: "ATL-1" },
					{ uid: uid(1), id: "ATL-1" },
				],
			},
		});
		expect(refused.message).toContain("ATL-1 → ATL-1");
		expect(t.text("ATL-1-one.md")).toBe(before);
	});

	it("refuses a cycle through other issues with its path in readable IDs, writing nothing", async () => {
		// ATL-2 waits on ATL-3, which waits on ATL-1: ATL-1 waiting on ATL-2 closes the loop.
		const t = atlas({
			"ATL-2-two.md": issueText(2, {}, ["blocked_by:", `  - "${uid(3)}"`]),
			"ATL-3-three.md": issueText(3, {}, [`blocked_by: ["${uid(1)}"]`]),
		});
		const before = t.text("ATL-1-one.md");
		const refused = error(await t.edit("ATL-1", { add_blocked_by: ["ATL-2"] }));
		expect(refused.code).toBe("dependency.cycle");
		expect(refused.message).toBe(
			"ATL-1 can't wait on ATL-2: that would make a cycle, ATL-1 → ATL-2 → ATL-3 → ATL-1. Nothing was written.",
		);
		expect(refused.details?.cycle).toStrictEqual(
			[1, 2, 3, 1].map((n) => ({ uid: uid(n), id: `ATL-${n}` })),
		);
		expect(t.text("ATL-1-one.md")).toBe(before);
		expect(t.ports.runtime.calls.some((call) => call.startsWith("begin"))).toBe(false);
		expect([...t.ports.runtime.writes.values()]).toStrictEqual([]);
	});

	it("allows a dependency beside a hand-made cycle it doesn't join", async () => {
		const t = atlas({
			"ATL-1-one.md": issueText(1, {}, [`blocked_by: ["${uid(2)}"]`]),
			"ATL-2-two.md": issueText(2, {}, [`blocked_by: ["${uid(1)}"]`]),
		});
		const edited = value(await t.edit("ATL-3", { add_blocked_by: ["ATL-1"] }));
		expect(edited.change).toBe("replaced");
		// ATL-1 waiting on ATL-3 would now close a second loop.
		expect(error(await t.edit("ATL-1", { add_blocked_by: ["ATL-3"] })).code).toBe(
			"dependency.cycle",
		);
	});

	it("refuses a key no registered project has, and a UID no issue here has", async () => {
		const t = atlas();
		const other = error(await t.edit("ATL-1", { add_blocked_by: ["WEB-4"] }));
		expect(other).toMatchObject({
			code: "dependency.cross_project",
			details: { ref: "WEB-4", project_key: "ATL" },
		});
		expect(other.message).toBe("ATL-1 can't wait on WEB-4: no registered project has the key WEB.");
		expect(other.hint).toContain("shipfr project add");
		const unknown = error(await t.edit("ATL-1", { add_blocked_by: [uid(77)] }));
		expect(unknown.code).toBe("not_found.issue");
		expect(error(await t.edit("ATL-1", { add_blocked_by: ["ATL-9"] })).code).toBe(
			"not_found.issue",
		);
	});

	it("checks the form of what it is given", async () => {
		const t = atlas();
		expect(error(await t.edit("ATL-1", { add_blocked_by: [] })).code).toBe("invalid_input");
		expect(error(await t.edit("ATL-1", { add_blocked_by: ["not an id"] })).code).toBe(
			"invalid_input",
		);
		expect(
			error(await t.edit("ATL-1", { add_blocked_by: ["ATL-2"], remove_blocked_by: ["ATL-3"] })),
		).toMatchObject({ code: "invalid_input", details: { field: "blocked_by" } });
	});

	it("checks the revision, is idempotent and journaled, and needs no claim", async () => {
		const t = atlas();
		const stale = error(
			await t.edit("ATL-2", {
				add_blocked_by: ["ATL-1"],
				expected_revision: `sha256:${"0".repeat(64)}`,
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		value(
			await t.api.claimIssue({
				scope: { cwd: ROOT },
				ref: "ATL-2",
				holder: { token: "a".repeat(43), actor: "agent-a", via: "cli" },
			}),
		);
		t.ports.runtime.calls.length = 0;
		const first = value(
			await t.edit("ATL-2", { add_blocked_by: ["ATL-1"], idempotency_key: "dep-1", holder: B }),
		);
		expect(t.ports.runtime.calls).toStrictEqual([
			`interrupted ${ATLAS_UID}`,
			"reserve dep-1",
			"begin issue.edit ATL-2-two.md",
			"end 1 with receipt",
		]);
		const text = t.text("ATL-2-two.md");
		const again = await t.edit("ATL-2", { add_blocked_by: ["ATL-1"], idempotency_key: "dep-1" });
		expect(again.ok && again.value).toStrictEqual(first);
		expect(again.ok && again.warnings.map((w) => w.code)).toContain("idempotency.replayed");
		expect(t.text("ATL-2-two.md")).toBe(text);
		expect(
			error(await t.edit("ATL-2", { remove_blocked_by: ["ATL-1"], idempotency_key: "dep-1" })).code,
		).toBe("conflict.idempotency_reused");
	});
});

describe("removing a dependency", () => {
	it("deletes the entry's line, by readable ID, and null when it was the last", async () => {
		const t = atlas({
			"ATL-42-add-email-sign-in.md": ATL_42,
			"ATL-31-session-design.md": issueText(31),
		});
		value(await t.edit("ATL-42", { add_blocked_by: ["ATL-1"] }));
		const removed = value(await t.edit("ATL-42", { remove_blocked_by: ["ATL-31"] }));
		expect(removed.dependencies?.changed.map((b) => b.id)).toStrictEqual(["ATL-31"]);
		expect(t.text("ATL-42-add-email-sign-in.md")).toBe(
			ATL_42.replace('  - "019b3fa1-2ce8-7000-8000-000000000031"\n', `  - ${uid(1)}\n`),
		);
		value(await t.edit("ATL-42", { remove_blocked_by: ["ATL-1"] }));
		expect(t.text("ATL-42-add-email-sign-in.md")).toBe(
			ATL_42.replace(
				'blocked_by:\n  - "019b3fa1-2ce8-7000-8000-000000000031"\n',
				"blocked_by: null\n",
			),
		);
	});

	it("changes nothing and says so for an issue not listed", async () => {
		const t = atlas();
		const before = t.text("ATL-1-one.md");
		const same = value(await t.edit("ATL-1", { remove_blocked_by: ["ATL-2"] }));
		expect(same.change).toBe("unchanged");
		expect(same.dependencies?.already.map((b) => b.id)).toStrictEqual(["ATL-2"]);
		expect(t.text("ATL-1-one.md")).toBe(before);
	});

	it("removes an entry that matches no issue by its UID", async () => {
		const t = atlas({
			"ATL-1-one.md": issueText(1, {}, ["blocked_by:", `  - "${uid(77)}"`, `  - "${uid(2)}"`]),
		});
		expect((await t.show("ATL-1")).issue.diagnostics.map((d) => d.code)).toStrictEqual([
			"link.unresolved",
		]);
		const removed = value(await t.edit("ATL-1", { remove_blocked_by: [uid(77)] }));
		expect(removed.dependencies?.changed).toStrictEqual([
			{ uid: uid(77), resolved: false, id: null, title: null, status: null },
		]);
		expect(t.text("ATL-1-one.md")).toBe(issueText(1, {}, ["blocked_by:", `  - "${uid(2)}"`]));
	});
});

describe("issue show", () => {
	it("lists what the issue waits on and what it blocks, and flags hand-made cycles", async () => {
		const t = atlas({
			"ATL-1-one.md": issueText(1, {}, [`blocked_by: ["${uid(2)}"]`]),
			"ATL-2-two.md": issueText(2, { status: "review" }, [`blocked_by: ["${uid(1)}"]`]),
			"ATL-3-three.md": issueText(3, {}, [`blocked_by: ["${uid(1)}", "${uid(77)}"]`]),
		});
		const one = await t.show("ATL-1");
		expect(one.blockers).toStrictEqual([
			{ uid: uid(2), resolved: true, id: "ATL-2", title: "Issue 2", status: "review" },
		]);
		expect(one.blocks.map((b) => b.id)).toStrictEqual(["ATL-2", "ATL-3"]);
		expect(one.issue.diagnostics.map((d) => d.code)).toStrictEqual(["link.cycle"]);
		const three = await t.show("ATL-3");
		expect(three.blocks).toStrictEqual([]);
		expect(three.blockers[1]).toStrictEqual({
			uid: uid(77),
			resolved: false,
			id: null,
			title: null,
			status: null,
		});
		expect(three.issue.diagnostics.map((d) => d.code)).toStrictEqual(["link.unresolved"]);
	});
});
