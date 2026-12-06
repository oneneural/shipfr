import type {
	ClaimHolder,
	IssueClaim,
	IssueShow,
	Outcome,
	ShipfrApi,
	ShipfrError,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { CLOCK_STEP_MS, claimTime } from "../src/claims.ts";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-37, SHIP-38: a claim is a lease with one holder; the rule is core's, the transaction the runtime store's.

const ROOT = "/dev/atlas";
const START = Date.parse("2026-12-02T10:00:00.000Z");
const MINUTE = 60_000;

const A: ClaimHolder = { token: "a".repeat(43), actor: "ship-cl", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "ship-cx", via: "cli" };

function atlas() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42))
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
	return {
		ports,
		api,
		/** Moves the clock by `ms` (negative: back). */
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
		renew: (holder: ClaimHolder, ref = "ATL-42", lease_minutes?: number) =>
			api.renewClaim({
				scope,
				ref,
				holder,
				...(lease_minutes === undefined ? {} : { lease_minutes }),
			}),
		release: (holder: ClaimHolder, ref = "ATL-42") => api.releaseClaim({ scope, ref, holder }),
		revoke: (actor: string, ref = "ATL-42") => api.revokeClaim({ scope, ref, actor }),
		show: async (ref = "ATL-42") => value(await api.showIssue({ scope, ref })),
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

const at = (ms: number): string => new Date(START + ms).toISOString();

describe("claiming an issue", () => {
	it("grants a lease of 60 minutes to the first holder, with generation 1, and shows it", async () => {
		const t = atlas();
		const claimed: IssueClaim = value(await t.claim(A));
		expect(claimed.change).toBe("claimed");
		expect(claimed.issue).toStrictEqual({
			uid: uid(42),
			id: "ATL-42",
			title: "Issue 42",
			file: ".shipfr/issues/ATL-42-login.md",
		});
		expect(claimed.claim).toStrictEqual({
			actor: "ship-cl",
			via: "mcp claude-code",
			agent: null,
			session: null,
			generation: 1,
			epoch: 1,
			claimed_at: at(0),
			renewed_at: at(0),
			expires_at: at(60 * MINUTE),
		});
		const shown: IssueShow = await t.show();
		expect(shown.claim).toStrictEqual(claimed.claim);
	});

	it("gives a second holder one conflict naming the owner and when the lease ends", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 30));
		const conflict = error(await t.claim(B));
		expect(conflict.code).toBe("conflict.claim_held");
		expect(conflict.message).toContain("ship-cl (mcp claude-code)");
		expect(conflict.message).toContain(at(30 * MINUTE));
		expect(conflict.hint).toContain("shipfr issue revoke ATL-42");
		expect(conflict.hint).toContain("--actor");
		expect(conflict.details).toStrictEqual({
			actor: "ship-cl",
			via: "mcp claude-code",
			agent: null,
			session: null,
			generation: 1,
			epoch: 1,
			claimed_at: at(0),
			expires_at: at(30 * MINUTE),
		});
		expect((await t.show()).claim?.actor).toBe("ship-cl");
	});

	it("renews a claim the holder already has when it claims again, keeping the generation", async () => {
		const t = atlas();
		value(await t.claim(A));
		t.tick(10 * MINUTE);
		const again = value(await t.claim(A));
		expect(again.change).toBe("renewed");
		expect(again.claim?.generation).toBe(1);
		expect(again.claim?.claimed_at).toBe(at(0));
		expect(again.claim?.renewed_at).toBe(at(10 * MINUTE));
		expect(again.claim?.expires_at).toBe(at(70 * MINUTE));
	});

	it("keys claims by the issue: another issue is free", async () => {
		const t = atlas();
		value(await t.claim(A));
		expect(value(await t.claim(B, "ATL-43")).change).toBe("claimed");
		expect(value(await t.claim(B, uid(43))).change).toBe("renewed");
	});

	it("refuses an issue without a readable uid, and checks every value given", async () => {
		const t = atlas();
		expect(error(await t.claim(A, "ATL-44")).code).toBe("validation.failed");
		expect(error(await t.claim(A, "ATL-99")).code).toBe("not_found.issue");
		for (const lease of [0, 1441, 1.5, Number.NaN]) {
			expect(error(await t.claim(A, "ATL-42", lease)).code).toBe("invalid_input");
		}
		const short = error(await t.claim({ ...A, token: "short" }));
		expect(short.code).toBe("invalid_input");
		expect(JSON.stringify(short)).not.toContain("short");
		expect(error(await t.claim({ ...A, actor: " ship-cl" })).code).toBe("invalid_input");
		expect(error(await t.claim({ ...A, actor: "a\nb" })).code).toBe("invalid_input");
		expect(error(await t.claim({ ...A, via: "" })).code).toBe("invalid_input");
		expect(error(await t.claim({ ...A, actor: "x".repeat(101) })).code).toBe("invalid_input");
		expect(error(await t.revoke("")).code).toBe("invalid_input");
		expect(t.ports.runtime.claims.size).toBe(0);
	});

	it("never stores or returns the token", async () => {
		const t = atlas();
		const outcomes = [await t.claim(A), await t.claim(B), await t.renew(A), await t.release(A)];
		const shown = await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-42" });
		const all = JSON.stringify([outcomes, shown, t.ports.events.changes]);
		expect(all).not.toContain(A.token);
		expect(all).not.toContain(B.token);
	});
});

describe("leases", () => {
	it("expire lazily at their end, and another holder can then claim with the next generation", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 5));
		t.tick(5 * MINUTE - 1);
		expect(error(await t.claim(B)).code).toBe("conflict.claim_held");
		expect((await t.show()).claim).not.toBeNull();
		t.tick(1);
		expect((await t.show()).claim).toBeNull();
		const taken = value(await t.claim(B));
		expect(taken.change).toBe("claimed");
		expect(taken.claim?.generation).toBe(2);
		expect(taken.claim?.actor).toBe("ship-cx");
	});

	it("renew extends from now by the claim's own length, or the one given", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 20));
		t.tick(5 * MINUTE);
		expect(value(await t.renew(A)).claim?.expires_at).toBe(at(25 * MINUTE));
		t.tick(5 * MINUTE);
		expect(value(await t.renew(A, "ATL-42", 90)).claim?.expires_at).toBe(at(100 * MINUTE));
		t.tick(5 * MINUTE);
		expect(value(await t.renew(A)).claim?.expires_at).toBe(at(105 * MINUTE));
	});

	it("a renewal after the lease ended is claim_lost, even when no one else claimed", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 1));
		t.tick(MINUTE);
		const lost = error(await t.renew(A));
		expect(lost.code).toBe("conflict.claim_lost");
		expect(lost.details?.reason).toBe("expired");
		// A's `via` is MCP, so the hint names the tool.
		expect(lost.hint).toContain('issue_claim with ref "ATL-42"');
		// Claiming again is a new claim.
		expect(value(await t.claim(A)).claim?.generation).toBe(2);
	});

	it("claim_lost says why: released, revoked, or never held", async () => {
		const t = atlas();
		expect(error(await t.renew(A)).details?.reason).toBe("never");
		value(await t.claim(A));
		value(await t.release(A));
		expect(error(await t.renew(A)).details?.reason).toBe("released");
		value(await t.claim(A));
		value(await t.revoke("dana"));
		const revoked = error(await t.renew(A));
		expect(revoked.details?.reason).toBe("revoked");
		expect(revoked.message).toContain("dana revoked it");
		expect(error(await t.renew(B)).details?.reason).toBe("never");
	});
});

describe("a clock that moves backwards", () => {
	it("never gives a lease time back: a step back ends every running lease", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 10));
		value(await t.claim(B, "ATL-43", 10));
		t.tick(-5 * MINUTE);
		// Seen by a read only: the lease counts as over, and nothing is written.
		expect((await t.show()).claim).toBeNull();
		const lost = error(await t.renew(A));
		expect(lost.code).toBe("conflict.claim_lost");
		expect(lost.message).toContain("clock moved back");
		// Time goes by the clock again; the other lease ended too, and nothing comes back later.
		expect((await t.show("ATL-43")).claim).toBeNull();
		t.tick(1 * MINUTE);
		expect((await t.show("ATL-43")).claim).toBeNull();
		expect(value(await t.claim(A)).claim?.generation).toBe(2);
	});

	it("an expired lease stays expired when the clock is set back afterwards", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 1));
		t.tick(2 * MINUTE);
		expect(value(await t.claim(B, "ATL-43")).change).toBe("claimed");
		t.tick(-90_000);
		expect((await t.show()).claim).toBeNull();
		expect(error(await t.renew(A)).details?.reason).toBe("expired");
	});

	it("treats a step back of up to a second as jitter: the latest time seen stands", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42", 1));
		t.tick(-CLOCK_STEP_MS);
		const renewed = value(await t.renew(A));
		expect(renewed.claim?.renewed_at).toBe(at(0));
		expect(renewed.claim?.expires_at).toBe(at(MINUTE));
		expect(claimTime(new Date(START - 500), at(0))).toStrictEqual({
			now: START,
			stepped: false,
		});
		expect(claimTime(new Date(START - 1001), at(0))).toStrictEqual({
			now: START - 1001,
			stepped: true,
		});
		expect(claimTime(new Date(START), null)).toStrictEqual({ now: START, stepped: false });
	});
});

describe("release and revoke", () => {
	it("release ends the holder's claim; another holder can't release it; a free issue is nothing to do", async () => {
		const t = atlas();
		value(await t.claim(A));
		expect(error(await t.release(B)).code).toBe("conflict.claim_held");
		const released = value(await t.release(A));
		expect(released.change).toBe("released");
		expect(released.claim).toBeNull();
		expect((await t.show()).claim).toBeNull();
		expect(value(await t.release(A)).change).toBe("none");
		expect(value(await t.release(B)).change).toBe("none");
		expect(value(await t.claim(B)).claim?.generation).toBe(2);
	});

	it("revoke ends anyone's live claim and records who; with none it does nothing", async () => {
		const t = atlas();
		expect(value(await t.revoke("dana")).change).toBe("none");
		value(await t.claim(A));
		const revoked = value(await t.revoke("dana"));
		expect(revoked.change).toBe("revoked");
		const row = t.ports.runtime.claims.get(`${ATLAS_UID} ${uid(42)}`);
		expect(row?.record).toMatchObject({ state: "revoked", endedBy: "dana", endedAt: at(0) });
		expect(value(await t.claim(B)).change).toBe("claimed");
	});
});

describe("events", () => {
	it("publishes one change per claim change, none for nothing or a conflict", async () => {
		const t = atlas();
		await t.claim(A);
		await t.claim(B);
		await t.claim(A);
		await t.renew(A);
		await t.release(A);
		await t.release(A);
		await t.claim(B);
		await t.revoke("dana");
		await t.revoke("dana");
		expect(t.ports.events.changes.map((change) => change.kind)).toStrictEqual([
			"issue.claimed",
			"issue.claim_renewed",
			"issue.claim_renewed",
			"issue.claim_released",
			"issue.claimed",
			"issue.claim_revoked",
		]);
		expect(t.ports.events.changes[0]).toStrictEqual({
			kind: "issue.claimed",
			origin: "shipfr",
			project: { uid: ATLAS_UID, key: "ATL", path: ROOT },
			issue: { uid: uid(42), id: "ATL-42", file: "ATL-42-login.md", previous_file: null },
			revision: null,
			fields: null,
			actor: "ship-cl",
		});
		// Claims and revokes, which can change the owner, take the project lock (SHIP-39), and so do releases, which
		// write the end of the execution they end (ADR 0014); renewals don't.
		expect(t.ports.locks.taken).toStrictEqual(Array(8).fill(ATLAS_UID));
	});
});

describe("issue show", () => {
	it("shows no claim, with a warning, when the runtime store can't be read", async () => {
		const t = atlas();
		value(await t.claim(A));
		t.ports.runtime.unreadable = "runtime.sqlite is damaged";
		const shown = await t.api.showIssue({ scope: { cwd: ROOT }, ref: "ATL-42" });
		expect(shown.ok && shown.value.claim).toBeNull();
		expect(shown.ok && shown.warnings.map((w) => w.code)).toStrictEqual(["claims.unavailable"]);
	});

	it("a claim call on a store that can't be used fails with its error", async () => {
		const t = atlas();
		t.ports.runtime.failure = new PortFailure({
			code: "store.runtime_invalid",
			message: "damaged",
		});
		expect(error(await t.claim(A)).code).toBe("store.runtime_invalid");
	});
});

describe("attribution (ADR 0014)", () => {
	const SESSION = "019b3fa1-2ce8-7000-8000-0000000000ab";
	const PROFILED: ClaimHolder = { ...A, agent: "ship-cl", session: SESSION };

	it("records the holder's agent profile and session on the claim, in its view, conflicts and events", async () => {
		const t = atlas();
		const claimed = value(await t.claim(PROFILED));
		expect(claimed.claim).toMatchObject({ actor: "ship-cl", agent: "ship-cl", session: SESSION });
		expect((await t.show()).claim).toMatchObject({ agent: "ship-cl", session: SESSION });
		// A renewal keeps them.
		t.tick(MINUTE);
		expect(value(await t.renew(PROFILED)).claim).toMatchObject({
			agent: "ship-cl",
			session: SESSION,
		});
		const held = error(await t.claim(B));
		expect(held.details).toMatchObject({ actor: "ship-cl", agent: "ship-cl", session: SESSION });
		value(await t.release(PROFILED));
		expect(
			t.ports.events.changes.map((c) =>
				c.kind !== "document.changed" && "actor" in c
					? { kind: c.kind, actor: c.actor, agent: c.agent, session: c.session }
					: { kind: c.kind },
			),
		).toStrictEqual([
			{ kind: "issue.claimed", actor: "ship-cl", agent: "ship-cl", session: SESSION },
			{ kind: "issue.claim_renewed", actor: "ship-cl", agent: "ship-cl", session: SESSION },
			{ kind: "issue.claim_released", actor: "ship-cl", agent: "ship-cl", session: SESSION },
		]);
		// The CLI's holder names neither: its claim and events say so with null and nothing.
		const cli = value(await t.claim(B));
		expect(cli.claim).toMatchObject({ actor: "ship-cx", agent: null, session: null });
		const last = t.ports.events.changes.at(-1);
		expect(last).not.toHaveProperty("agent");
		expect(last).not.toHaveProperty("session");
	});

	it("names the profile and session in the event of an edit and a move made under the claim", async () => {
		const t = atlas();
		value(await t.claim(PROFILED));
		const scope = { cwd: ROOT };
		const edited = await t.api.editIssue({
			scope,
			ref: "ATL-42",
			priority: "high",
			holder: PROFILED,
		});
		value(edited);
		const moved = await t.api.editIssue({
			scope,
			ref: "ATL-42",
			status: "in_progress",
			holder: PROFILED,
		});
		value(moved);
		const edits = t.ports.events.changes.filter((change) => change.kind === "issue.edited");
		expect(edits.map((change) => "fields" in change && change.fields)).toStrictEqual([
			["priority"],
			["status"],
		]);
		for (const change of edits) {
			expect(change).toMatchObject({ actor: "ship-cl", agent: "ship-cl", session: SESSION });
		}
	});

	it.each([
		[{ agent: "Ship CL" }, "holder.agent"],
		[{ agent: "" }, "holder.agent"],
		[{ session: "not-a-uuid" }, "holder.session"],
		[{ session: SESSION.toUpperCase() }, "holder.session"],
	])("refuses a holder with %j", async (extra, field) => {
		const t = atlas();
		const refused = error(await t.claim({ ...A, ...extra }));
		expect(refused).toMatchObject({ code: "invalid_input", details: { field } });
		expect(t.ports.events.changes).toStrictEqual([]);
	});
});
