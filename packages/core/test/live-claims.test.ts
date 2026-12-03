import type { ClaimHolder, Outcome, ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { liveClaims } from "../src/claims.ts";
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

// SHIP-273.2: every live claim of a project in one read, by the lease rule `issue show` uses.

const ROOT = "/dev/atlas";
const START = Date.parse("2026-12-02T10:00:00.000Z");
const MINUTE = 60_000;
const A: ClaimHolder = { token: "a".repeat(43), actor: "ship-cl", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "ship-cx", via: "cli" };

function atlas() {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const n of [41, 42, 43]) content.issue(ROOT, `ATL-${n}-i.md`, issueText(n));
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
		tick: (ms: number) => {
			now += ms;
		},
		claim: (holder: ClaimHolder, ref: string, lease_minutes = 60) =>
			api.claimIssue({ scope, ref, holder, lease_minutes }),
		release: (holder: ClaimHolder, ref: string) => api.releaseClaim({ scope, ref, holder }),
		reset: () => api.resetClaims({ scope, actor: "dana" }),
		live: () => liveClaims(ports.runtime, clock, ATLAS_UID),
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

const at = (ms: number): string => new Date(START + ms).toISOString();

describe("a project's live claims", () => {
	it("gives each live claim by issue UID from one read of the runtime store, leaving released ones out", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42"));
		value(await t.claim(B, "ATL-43", 30));
		value(await t.claim(B, "ATL-41"));
		value(await t.release(B, "ATL-41"));
		t.ports.runtime.calls.splice(0);
		const live = await t.live();
		expect(live.warnings).toStrictEqual([]);
		expect(live.claims).toStrictEqual(
			new Map([
				[
					uid(42),
					{
						actor: "ship-cl",
						via: "mcp claude-code",
						agent: null,
						session: null,
						generation: 1,
						epoch: 1,
						claimed_at: at(0),
						renewed_at: at(0),
						expires_at: at(60 * MINUTE),
					},
				],
				[
					uid(43),
					{
						actor: "ship-cx",
						via: "cli",
						agent: null,
						session: null,
						generation: 1,
						epoch: 1,
						claimed_at: at(0),
						renewed_at: at(0),
						expires_at: at(30 * MINUTE),
					},
				],
			]),
		);
		expect(t.ports.runtime.calls).toStrictEqual([`read claims ${ATLAS_UID}`]);
	});

	it("leaves out a lease that has ended", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42"));
		value(await t.claim(B, "ATL-43", 30));
		t.tick(30 * MINUTE);
		expect([...(await t.live()).claims.keys()]).toStrictEqual([uid(42)]);
	});

	it("leaves out claims from before the project's claims were reset", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42"));
		value(await t.reset());
		expect((await t.live()).claims.size).toBe(0);
		value(await t.claim(B, "ATL-43"));
		expect([...(await t.live()).claims.keys()]).toStrictEqual([uid(43)]);
	});

	it("counts every lease as over when the clock stepped back, as issue show does", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42"));
		t.tick(-5_000);
		expect((await t.live()).claims.size).toBe(0);
	});

	it("gives none with a claims.unavailable warning when the store can't be read", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42"));
		t.ports.runtime.unreadable = "runtime.sqlite is locked";
		const live = await t.live();
		expect(live.claims.size).toBe(0);
		expect(live.warnings).toStrictEqual([
			{
				code: "claims.unavailable",
				severity: "warning",
				message:
					"Claims can't be read, so who holds each issue is not shown: runtime.sqlite is locked",
			},
		]);
	});
});
