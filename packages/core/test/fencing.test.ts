import type {
	ClaimHolder,
	EditIssueInput,
	IssueEdit,
	Outcome,
	ShipfrApi,
	ShipfrError,
} from "@shipfr/contracts";
import { CLAIM_PROTECTED_FIELDS } from "@shipfr/contracts";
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

// SHIP-39, SHIP-40, decision-28: a live claim fences the issue's execution state; the epoch ends claims at once.

const ROOT = "/dev/atlas";
const START = Date.parse("2026-12-02T10:00:00.000Z");
const MINUTE = 60_000;
const FILE = "ATL-42-login.md";

const A: ClaimHolder = { token: "a".repeat(43), actor: "agent-a", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "agent-b", via: "cli" };
const C: ClaimHolder = { token: "c".repeat(43), actor: "dana", via: "cli" };

function atlas() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, FILE, issueText(42))
		.issue(ROOT, "ATL-43-other.md", issueText(43))
		.issue(ROOT, "ATL-44-no-uid.md", issueText(44, { uid: null }));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	let now = START;
	const clock = { now: () => new Date(now) };
	const api: ShipfrApi = createShipfr({ ...ports, clock });
	const scope = { cwd: ROOT };
	const bytes = (name = FILE): string => new TextDecoder().decode(content.issueBytes(ROOT, name));
	return {
		ports,
		content,
		api,
		bytes,
		tick: (ms: number) => {
			now += ms;
		},
		claim: (holder: ClaimHolder, ref = "ATL-42", lease_minutes?: number) =>
			api.claimIssue({
				scope,
				ref,
				holder,
				...(lease_minutes === undefined ? {} : { lease_minutes }),
			}),
		renew: (holder: ClaimHolder, ref = "ATL-42") => api.renewClaim({ scope, ref, holder }),
		release: (holder: ClaimHolder, ref = "ATL-42") => api.releaseClaim({ scope, ref, holder }),
		revoke: (actor: string, ref = "ATL-42") => api.revokeClaim({ scope, ref, actor }),
		reset: (actor = "dana") => api.resetClaims({ scope, actor }),
		edit: (
			holder: ClaimHolder | null,
			input: Omit<EditIssueInput, "scope" | "holder" | "ref"> & { ref?: string },
		): Promise<Outcome<IssueEdit>> =>
			api.editIssue({
				scope,
				ref: "ATL-42",
				...input,
				...(holder === null ? {} : { holder }),
			}),
		show: async (ref = "ATL-42") => value(await api.showIssue({ scope, ref })),
		revision: async (name = FILE): Promise<string> => {
			const read = await content.readIssueFile(ROOT, name);
			if (read.kind !== "read") throw new Error(`${name} is not readable`);
			return read.source.revision;
		},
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

describe("the fence on an issue with a live claim", () => {
	it("lets the holder change the status", async () => {
		const t = atlas();
		value(await t.claim(A));
		const edited = value(await t.edit(A, { status: "in_progress" }));
		expect(edited.changes.map((change) => change.field)).toStrictEqual(["status"]);
		expect(t.bytes()).toContain("status: in_progress");
	});

	it("refuses anyone else with claim_held, giving back what they sent; nothing is written", async () => {
		const t = atlas();
		value(await t.claim(A));
		const before = t.bytes();
		for (const holder of [B, null]) {
			const held = error(
				await t.edit(holder, { status: "done", title: "Done it", idempotency_key: "k-1" }),
			);
			expect(held.code).toBe("conflict.claim_held");
			expect(held.message).toContain("agent-a (mcp claude-code)");
			expect(held.message).toContain("Nothing was written.");
			expect(held.details).toMatchObject({
				actor: "agent-a",
				generation: 1,
				epoch: 1,
				fields: ["status"],
				submitted: { ref: "ATL-42", status: "done", title: "Done it" },
			});
			// The holder's token is never echoed; the key isn't part of what was submitted.
			expect(JSON.stringify(held)).not.toContain(B.token);
			expect(held.details?.submitted).not.toHaveProperty("idempotency_key");
			expect(held.details?.submitted).not.toHaveProperty("holder");
		}
		// The hint ends with the exact command to claim it once it is free.
		expect(
			error(await t.edit(B, { status: "done" })).hint?.endsWith(
				"claim it with `shipfr issue claim ATL-42 --actor agent-b`.",
			),
		).toBe(true);
		// An actor that never claimed is named by `actor`, and the command names it too.
		const named = error(await t.edit(null, { status: "done", actor: "agent c" }));
		expect(
			named.hint?.endsWith("claim it with `shipfr issue claim ATL-42 --actor 'agent c'`."),
		).toBe(true);
		expect(named.details?.submitted).not.toHaveProperty("actor");
		expect(t.bytes()).toBe(before);
		// The key was freed, so the same call can be sent again once the claim allows it.
		expect(t.ports.runtime.keys.has("k-1")).toBe(false);
	});

	it("leaves every other field open to anyone under revision checks", async () => {
		const t = atlas();
		value(await t.claim(A));
		const edited = value(
			await t.edit(B, {
				title: "Sign in with email",
				priority: "high",
				add_labels: ["auth"],
				body: "New body\n",
				expected_revision: await t.revision(),
			}),
		);
		expect(edited.change).toBe("replaced");
		expect(t.ports.runtime.calls.some((call) => call.startsWith("fence"))).toBe(false);
	});

	it("checks the fence before the revision, even for a status it already has", async () => {
		const t = atlas();
		value(await t.claim(A));
		expect(
			error(await t.edit(B, { status: "done", expected_revision: `sha256:${"0".repeat(64)}` }))
				.code,
		).toBe("conflict.claim_held");
		// The same status as now is still a protected field asked for.
		expect(error(await t.edit(B, { status: "todo" })).code).toBe("conflict.claim_held");
	});

	it("tells a holder that someone else's claim superseded its own, with both generations", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 1));
		t.tick(2 * MINUTE);
		value(await t.claim(B));
		const lost = error(await t.edit(A, { status: "done", title: "Mine" }));
		expect(lost.code).toBe("conflict.claim_lost");
		expect(lost.message).toContain("agent-b (cli) was granted it after you, as generation 2");
		expect(lost.details).toMatchObject({
			reason: "superseded",
			generation: 2,
			your_generation: 1,
			epoch: 1,
			actor: "agent-b",
			fields: ["status"],
			submitted: { ref: "ATL-42", status: "done", title: "Mine" },
		});
		expect(lost.hint?.endsWith('claim it again with issue_claim with ref "ATL-42".')).toBe(true);
		// B's own change goes through.
		value(await t.edit(B, { status: "in_progress" }));
		// A renewal says the same.
		expect(error(await t.renew(A)).details?.reason).toBe("superseded");
	});
});

describe("the fence on an issue no one holds now", () => {
	it("lets anyone change the status of an issue never claimed, or released by its holder", async () => {
		const t = atlas();
		value(await t.edit(null, { status: "in_progress" }));
		value(await t.edit(C, { status: "review" }));
		value(await t.claim(A));
		value(await t.release(A));
		value(await t.edit(A, { status: "done" }));
		value(await t.edit(C, { status: "todo" }));
	});

	it("refuses a caller whose own claim expired, was revoked or was superseded, until it claims again", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 1));
		t.tick(MINUTE);
		const expired = error(await t.edit(A, { status: "done" }));
		expect(expired.code).toBe("conflict.claim_lost");
		expect(expired.details?.reason).toBe("expired");
		// Others may: the issue is free.
		value(await t.edit(C, { status: "review" }));
		value(await t.claim(A));
		value(await t.edit(A, { status: "in_progress" }));

		value(await t.revoke("dana"));
		const revoked = error(await t.edit(A, { status: "done" }));
		expect(revoked.details?.reason).toBe("revoked");
		expect(revoked.message).toContain("dana revoked it");

		value(await t.claim(B, "ATL-42", 1));
		t.tick(MINUTE);
		// B's claim superseded A's and then ended too: A still claims again first.
		expect(error(await t.edit(A, { status: "done" })).details?.reason).toBe("superseded");
		expect(error(await t.edit(B, { status: "done" })).details?.reason).toBe("expired");
	});

	it("has no fence on an issue without a UID, which can't be claimed", async () => {
		const t = atlas();
		value(await t.claim(A));
		// Refused for its missing UID, as before; no claim is read for it.
		expect(error(await t.edit(B, { ref: "ATL-44", status: "done" })).code).toBe(
			"validation.failed",
		);
		expect(t.ports.runtime.calls.some((call) => call.startsWith("fence"))).toBe(false);
	});
});

describe("the claim epoch", () => {
	it("is stamped on each claim and shown with it", async () => {
		const t = atlas();
		expect(value(await t.claim(A)).claim?.epoch).toBe(1);
		expect((await t.show()).claim?.epoch).toBe(1);
	});

	it("a reset ends every live claim in the project; holders hear reset and claim again", async () => {
		const t = atlas();
		value(await t.claim(A));
		value(await t.claim(B, "ATL-43"));
		const reset = value(await t.reset("dana"));
		expect(reset).toMatchObject({
			project: { uid: ATLAS_UID, key: "ATL", name: "Atlas", path: ROOT },
			epoch: 2,
			ended: 2,
			reset_at: new Date(START).toISOString(),
		});
		expect((await t.show()).claim).toBeNull();
		const renew = error(await t.renew(A));
		expect(renew.code).toBe("conflict.claim_lost");
		expect(renew.details).toMatchObject({ reason: "reset", epoch: 2, generation: 1 });
		expect(renew.message).toContain("dana reset the project's claims");
		expect(error(await t.edit(A, { status: "done" })).details?.reason).toBe("reset");
		// Another holder may claim it now; the old holder too, as a new generation in the new epoch.
		const again = value(await t.claim(A));
		expect(again.claim).toMatchObject({ generation: 2, epoch: 2 });
		value(await t.edit(A, { status: "done" }));
		// The reset ran under the project lock, and published one change.
		expect(t.ports.locks.taken.length).toBeGreaterThan(0);
		expect(
			t.ports.events.changes.filter((change) => change.kind === "project.claims_reset"),
		).toStrictEqual([
			{
				kind: "project.claims_reset",
				origin: "shipfr",
				project: { uid: ATLAS_UID, key: "ATL", path: ROOT },
				issue: null,
				revision: null,
				fields: null,
				actor: "dana",
			},
		]);
	});

	it("a reset with no live claim publishes nothing, and a second one moves on again", async () => {
		const t = atlas();
		expect(value(await t.reset()).ended).toBe(0);
		expect(value(await t.reset()).epoch).toBe(3);
		expect(t.ports.events.changes).toStrictEqual([]);
		expect(error(await t.reset("")).code).toBe("invalid_input");
	});

	it("moves on when a write finds an interrupted one to settle, not otherwise", async () => {
		const t = atlas();
		value(await t.claim(A));
		value(await t.edit(null, { ref: "ATL-43", title: "Plain write" }));
		expect(t.ports.runtime.epochs.size).toBe(0);
		// A writer that died before its rename left an open entry.
		const revision = await t.revision();
		t.ports.runtime.interrupted({
			projectUid: ATLAS_UID,
			operation: "issue.edit",
			key: null,
			issueUid: uid(42),
			issueId: "ATL-42",
			file: FILE,
			expectedRevision: revision,
			newRevision: `sha256:${"1".repeat(64)}`,
			temps: [],
			planned: null,
			startedAt: new Date(START).toISOString(),
		});
		value(await t.edit(null, { ref: "ATL-43", title: "After the crash" }));
		expect(t.ports.runtime.epochs.get(ATLAS_UID)).toMatchObject({ epoch: 2, reason: "recovery" });
		expect(t.ports.runtime.calls).toContain(`rotate ${ATLAS_UID} recovery`);
		const lost = error(await t.edit(A, { status: "done" }));
		expect(lost.details?.reason).toBe("reset");
		expect(lost.message).toContain("recovered an interrupted write");
		// No one asked for it, so its event names no one.
		const resets = t.ports.events.changes.filter(
			(change) => change.kind === "project.claims_reset",
		);
		expect(resets).toHaveLength(1);
		expect(resets[0]).not.toHaveProperty("actor");
		// A blocked entry alone was settled before: it moves nothing on.
		value(await t.edit(null, { ref: "ATL-43", title: "Once more" }));
		expect(t.ports.runtime.epochs.get(ATLAS_UID)?.epoch).toBe(2);
	});

	it("a recovery's reset doesn't name whoever's write met it, who reset nothing (SHIP-403)", async () => {
		const t = atlas();
		value(await t.claim(A));
		t.ports.runtime.interrupted({
			projectUid: ATLAS_UID,
			operation: "issue.edit",
			key: null,
			issueUid: uid(42),
			issueId: "ATL-42",
			file: FILE,
			expectedRevision: await t.revision(),
			newRevision: `sha256:${"1".repeat(64)}`,
			temps: [],
			planned: null,
			startedAt: new Date(START).toISOString(),
		});
		const api = createShipfr(t.ports);
		value(await api.createMilestone({ scope: { cwd: ROOT }, title: "Beta", actor: "lee" }));
		expect(
			t.ports.events.changes
				.filter((change) => change.kind.startsWith("project."))
				.map((change) => [change.kind, change.actor]),
		).toStrictEqual([
			["project.claims_reset", undefined],
			["project.edited", "lee"],
		]);
	});

	it("a clock that steps back ends leases but leaves the epoch as it is", async () => {
		const t = atlas();
		value(await t.claim(A));
		t.tick(-10 * MINUTE);
		value(await t.claim(B, "ATL-43"));
		expect(t.ports.runtime.epochs.size).toBe(0);
		expect(error(await t.edit(A, { status: "done" })).details?.reason).toBe("expired");
	});
});

describe("an edit's holder", () => {
	it("is checked like a claim's, never echoed", async () => {
		const t = atlas();
		const bad = error(
			await t.api.editIssue({
				scope: { cwd: ROOT },
				ref: "ATL-42",
				status: "done",
				holder: { token: "short", actor: "x", via: "cli" },
			}),
		);
		expect(bad.code).toBe("invalid_input");
		expect(JSON.stringify(bad)).not.toContain("short");
		const actor = error(
			await t.api.editIssue({ scope: { cwd: ROOT }, ref: "ATL-42", status: "done", actor: "" }),
		);
		expect(actor).toMatchObject({ code: "invalid_input", details: { field: "actor" } });
	});

	it("is not part of the idempotency comparison", async () => {
		const t = atlas();
		value(await t.claim(A));
		const first = value(await t.edit(A, { status: "done", idempotency_key: "k-2" }));
		// The same change, sent again by a restarted session (another token), replays the first result.
		const other = { ...A, token: "d".repeat(43) };
		const again = await t.edit(other, { status: "done", idempotency_key: "k-2", actor: "other" });
		if (!again.ok) throw new Error(again.error.code);
		expect(again.value).toStrictEqual(first);
		expect(again.warnings.map((warning) => warning.code)).toContain("idempotency.replayed");
	});

	it("protects every field in CLAIM_PROTECTED_FIELDS", () => {
		expect(CLAIM_PROTECTED_FIELDS).toStrictEqual([
			"status",
			"blocked",
			"blocked_type",
			"blocked_reason",
			"blocked_owner",
			"blocked_next_action",
		]);
	});
});
