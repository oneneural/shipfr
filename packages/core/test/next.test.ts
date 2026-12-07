import type { ClaimHolder, NextIssue, Outcome, ShipfrApi, ShipfrError } from "@shipfr/contracts";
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

// SHIP-273.4: the next ready issue, and taking it with a claim in one step (ADR 0013).

const ROOT = "/dev/atlas";
const A: ClaimHolder = { token: "a".repeat(43), actor: "ship-cl", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "ship-cx", via: "cli" };

function atlas() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", []),
	);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api: ShipfrApi = createShipfr(ports);
	const scope = { cwd: ROOT };
	const t = {
		content,
		ports,
		api,
		put: (n: number, changes: Record<string, string | null> = {}, lines: string[] = []) => {
			content.issue(ROOT, `ATL-${n}-i.md`, issueText(n, changes, lines));
			return t;
		},
		next: (ask: Omit<Parameters<ShipfrApi["nextIssue"]>[0], "scope"> = {}) =>
			api.nextIssue({ scope, ...ask }),
		take: (holder: ClaimHolder, ask: { lease_minutes?: number; idempotency_key?: string } = {}) =>
			api.nextIssue({ scope, claim: true, holder, ...ask }),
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

/** Three ready issues (ATL-3 high first, then ATL-1 and ATL-2 by number), one in progress and one blocked. */
function queue() {
	return atlas()
		.put(1)
		.put(2)
		.put(3, { priority: "high" })
		.put(4, { status: "in_progress" })
		.put(5, {}, ["blocked: true"]);
}

describe("issue next", () => {
	it("gives the first row of the ready work, claims nothing and takes no lock", async () => {
		const t = queue();
		const ready = value(await t.api.readyIssues({ scope: { cwd: ROOT } }));
		const next = value(await t.next());
		expect(next.issue).toStrictEqual(ready.issues[0]);
		expect(next.issue?.id).toBe("ATL-3");
		expect(next.claim).toBeNull();
		expect(next.project.uid).toBe(ATLAS_UID);
		expect(t.ports.locks.taken).toStrictEqual([]);
		expect(t.ports.runtime.calls.filter((call) => !call.startsWith("read"))).toStrictEqual([]);
		// Looking twice gives the same issue.
		expect(value(await t.next()).issue?.id).toBe("ATL-3");
	});

	it("with claim, takes the issues in order, one per caller, and then answers ready.none", async () => {
		const t = queue();
		const before = t.content.issues.get(ROOT)?.get("ATL-3-i.md");
		expect(before).toBeDefined();
		const first = value(await t.take(A));
		expect(first.issue?.id).toBe("ATL-3");
		expect(first.claim).toMatchObject({ actor: "ship-cl", via: "mcp claude-code", generation: 1 });
		expect(first.issue?.revision).toMatch(/^sha256:[0-9a-f]{64}$/);
		// The claim is the one issue show gives, and the status is unchanged: no file was written.
		const shown = value(await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-3" }));
		expect(shown.claim).toStrictEqual(first.claim);
		expect(shown.issue.status).toBe("todo");
		expect(t.content.issues.get(ROOT)?.get("ATL-3-i.md")).toBe(before);
		expect(t.ports.locks.taken).toStrictEqual([ATLAS_UID]);
		expect(t.ports.events.changes.map((c) => [c.kind, c.issue?.id])).toStrictEqual([
			["issue.claimed", "ATL-3"],
		]);

		expect(value(await t.take(B)).issue?.id).toBe("ATL-1");
		// A caller that already holds one gets another: ready leaves out the caller's own claims too.
		expect(value(await t.take(A)).issue?.id).toBe("ATL-2");
		const none = error(await t.take(B));
		expect(none).toMatchObject({
			code: "ready.none",
			details: {
				ready: 0,
				excluded: { invalid: 0, state: 1, blocked: 1, waiting: 0, sub_issues: 0, claimed: 3 },
			},
		});
		expect(none.message).toBe(
			"Nothing in ATL is ready to start: left out 1 not in a ready state, 1 blocked, 3 claimed.",
		);
		expect(none.hint).toContain("ask again later");
		// Without claim, the same answer.
		expect(error(await t.next()).code).toBe("ready.none");
	});

	it("never gives or claims a parent while one of its sub-issues is open (SHIP-286)", async () => {
		const t = atlas().put(1, { priority: "urgent" }).put(2);
		const child = (n: number, id: string, status: string) =>
			t.content.issue(
				ROOT,
				`ATL-${id}-i.md`,
				issueText(n, { id: `"ATL-${id}"`, status, parent_uid: `"${uid(1)}"` }),
			);
		child(11, "1.1", "done");
		child(12, "1.2", "in_progress");
		expect(value(await t.next()).issue?.id).toBe("ATL-2");
		expect(value(await t.take(A)).issue?.id).toBe("ATL-2");
		const none = error(await t.take(B));
		expect(none.details).toMatchObject({ excluded: { sub_issues: 1, claimed: 1 } });
		expect(none.message).toBe(
			"Nothing in ATL is ready to start: left out 2 not in a ready state, 1 waiting on sub-issues, 1 claimed.",
		);
		child(12, "1.2", "done");
		expect(value(await t.take(B)).issue?.id).toBe("ATL-1");
	});

	it("takes the lease asked for, and checks it, the holder and the key", async () => {
		const t = queue();
		const taken = value(await t.take(A, { lease_minutes: 30 }));
		expect(
			Date.parse(taken.claim?.expires_at ?? "") - Date.parse(taken.claim?.claimed_at ?? ""),
		).toBe(30 * 60_000);
		expect(error(await t.take(B, { lease_minutes: 0 }))).toMatchObject({
			code: "invalid_input",
			details: { field: "lease_minutes" },
		});
		expect(error(await t.next({ claim: true }))).toMatchObject({
			code: "invalid_input",
			details: { field: "holder.token" },
		});
		expect(error(await t.take(B, { idempotency_key: "has space" })).code).toBe("invalid_input");
		for (const field of ["lease_minutes", "idempotency_key"] as const) {
			const refused = error(await t.next({ [field]: field === "lease_minutes" ? 30 : "k-1" }));
			expect(refused).toMatchObject({ code: "invalid_input", details: { field } });
		}
		// Nothing was claimed by the refusals.
		expect(value(await t.api.readyIssues({ scope: { cwd: ROOT } })).excluded.claimed).toBe(1);
	});

	it("with a key, a retry returns the same issue and claim and claims nothing more", async () => {
		const t = queue();
		const first = await t.take(A, { idempotency_key: "pick-1" });
		const again = await t.take(A, { idempotency_key: "pick-1" });
		expect(value(again)).toStrictEqual(value(first));
		expect(again.ok ? again.warnings.map((w) => w.code) : []).toContain("idempotency.replayed");
		// Another holder's retry with the key gets the first answer too, as for edits.
		expect(value(await t.take(B, { idempotency_key: "pick-1" })).issue?.id).toBe("ATL-3");
		const ready = value(await t.api.readyIssues({ scope: { cwd: ROOT } }));
		expect(ready.excluded.claimed).toBe(1);
		expect(ready.issues.map((issue) => issue.id)).toStrictEqual(["ATL-1", "ATL-2"]);

		const reused = error(await t.take(A, { idempotency_key: "pick-1", lease_minutes: 30 }));
		expect(reused).toMatchObject({
			code: "conflict.idempotency_reused",
			details: { idempotency_key: "pick-1", operation: "issue.next" },
		});
		expect(value(await t.api.readyIssues({ scope: { cwd: ROOT } })).excluded.claimed).toBe(1);
	});

	it("frees the key when nothing was ready, so a retry looks again", async () => {
		const t = atlas().put(1, { status: "in_progress" });
		expect(error(await t.take(A, { idempotency_key: "pick-2" })).code).toBe("ready.none");
		t.put(2);
		const taken: NextIssue = value(await t.take(A, { idempotency_key: "pick-2" }));
		expect(taken.issue?.id).toBe("ATL-2");
	});

	it("skips an issue waiting on an open prerequisite and takes one whose prerequisite is done", async () => {
		const t = atlas()
			.put(1, { priority: "urgent" }, ["blocked_by:", `  - "${uid(2)}"`])
			.put(2, { status: "in_progress" })
			.put(3, { priority: "low" }, ["blocked_by:", `  - "${uid(4)}"`])
			.put(4, { status: "done" });
		expect(value(await t.take(A)).issue?.id).toBe("ATL-3");
	});
});
