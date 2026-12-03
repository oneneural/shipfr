import type { ClaimHolder, IssueList, Outcome, ShipfrApi } from "@shipfr/contracts";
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

// SHIP-260: each row of `issue list` says who holds the issue's live claim and until when.

const ROOT = "/dev/atlas";
const START = Date.parse("2026-12-02T10:00:00.000Z");
const MINUTE = 60_000;
const A: ClaimHolder = { token: "a".repeat(43), actor: "ship-cl", via: "mcp claude-code" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "ship-cx", via: "cli" };

function atlas() {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const n of [41, 42, 43, 44]) content.issue(ROOT, `ATL-${n}-i.md`, issueText(n));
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
		list: (ask: { limit?: number; cursor?: string; status?: string[] } = {}) =>
			api.listIssues({ scope, ...ask }),
	};
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

const at = (ms: number): string => new Date(START + ms).toISOString();

function holders(list: IssueList): Record<string, string | null> {
	return Object.fromEntries(
		list.issues.map((issue) => [
			issue.id ?? issue.file,
			issue.claim === null ? null : `${issue.claim.actor} until ${issue.claim.expires_at}`,
		]),
	);
}

describe("who holds each issue in a list", () => {
	it("gives each row its live claim, and null where no one holds one", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42"));
		value(await t.claim(B, "ATL-44", 30));
		const listed = await t.list();
		const list = value(listed);
		expect(listed.ok && listed.warnings).toStrictEqual([]);
		expect(holders(list)).toStrictEqual({
			"ATL-41": null,
			"ATL-42": `ship-cl until ${at(60 * MINUTE)}`,
			"ATL-43": null,
			"ATL-44": `ship-cx until ${at(30 * MINUTE)}`,
		});
		expect(list.issues[1]?.claim).toStrictEqual({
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
	});

	it("leaves out a released claim and a lease that has ended", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-41"));
		value(await t.claim(A, "ATL-42"));
		value(await t.claim(B, "ATL-43", 30));
		value(await t.release(A, "ATL-41"));
		t.tick(30 * MINUTE);
		expect(holders(value(await t.list()))).toStrictEqual({
			"ATL-41": null,
			"ATL-42": `ship-cl until ${at(60 * MINUTE)}`,
			"ATL-43": null,
			"ATL-44": null,
		});
	});

	it("reads the runtime store once a list, a page or a filter alike, and only to read claims", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-43"));
		t.ports.runtime.calls.splice(0);
		const first = value(await t.list({ limit: 2 }));
		expect(t.ports.runtime.calls).toStrictEqual([`read claims ${ATLAS_UID}`]);
		t.ports.runtime.calls.splice(0);
		const second = value(await t.list({ limit: 2, cursor: first.next_cursor ?? "" }));
		expect(t.ports.runtime.calls).toStrictEqual([`read claims ${ATLAS_UID}`]);
		expect(holders(second)).toStrictEqual({
			"ATL-43": "ship-cl until 2026-12-02T11:00:00.000Z",
			"ATL-44": null,
		});
	});

	it("doesn't read the runtime store when no row is listed", async () => {
		const t = atlas();
		t.ports.runtime.calls.splice(0);
		const list = value(await t.list({ status: ["done"] }));
		expect(list.issues).toStrictEqual([]);
		expect(t.ports.runtime.calls).toStrictEqual([]);
	});

	it("lists every issue unclaimed with a claims.unavailable warning when the store can't be read", async () => {
		const t = atlas();
		value(await t.claim(A, "ATL-42"));
		t.ports.runtime.unreadable = "runtime.sqlite is locked";
		const listed = await t.list();
		expect(Object.values(holders(value(listed)))).toStrictEqual([null, null, null, null]);
		expect(listed.ok && listed.warnings).toStrictEqual([
			{
				code: "claims.unavailable",
				severity: "warning",
				message:
					"Claims can't be read, so who holds each issue is not shown: runtime.sqlite is locked",
			},
		]);
	});
});
