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
	RESEARCH_UID,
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

// ADR 0031 (SHIP-337.3): the live claims of every registered project in one read of the runtime store, for the status
// bar outside a project and `claim list --all`. No issue file is read.
describe("live claims across projects", () => {
	const WEB = "/dev/web";
	const issueOfWeb = (n: number) =>
		issueText(n, { id: `"WEB-${n}"`, project_uid: `"${RESEARCH_UID}"` });

	function two() {
		const content = new MemoryContent()
			.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
			.descriptor(WEB, descriptorText(RESEARCH_UID, "WEB", "Web"));
		for (const n of [41, 42]) content.issue(ROOT, `ATL-${n}-i.md`, issueText(n));
		content.issue(WEB, "WEB-51-i.md", issueOfWeb(51));
		const ports = memoryPorts(
			content,
			new MemoryRegistry()
				.with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" })
				.with({ uid: RESEARCH_UID, path: WEB, added_at: "2026-11-02T09:00:00Z" }),
		);
		let now = START;
		const clock = { now: () => new Date(now) };
		const api: ShipfrApi = createShipfr({ ...ports, clock });
		return {
			api,
			content,
			ports,
			tick: (ms: number) => {
				now += ms;
			},
			claim: (holder: ClaimHolder, cwd: string, ref: string, lease_minutes = 60) =>
				api.claimIssue({ scope: { cwd }, ref, holder, lease_minutes }),
		};
	}

	it("lists each project's live claims, the distinct holders and the total, from one runtime read", async () => {
		const t = two();
		value(await t.claim(A, ROOT, "ATL-42"));
		value(await t.claim(B, ROOT, "ATL-41", 30));
		value(await t.claim(A, WEB, "WEB-51"));
		t.ports.runtime.calls.splice(0);
		const list = value(await t.api.listLiveClaims({}));
		expect(list.holders).toStrictEqual(["ship-cl", "ship-cx"]);
		expect(list.total).toBe(3);
		expect(
			list.projects.map(({ project, claims }) => [
				project.key,
				claims.map(({ issue_uid, claim }) => [issue_uid, claim.actor]),
			]),
		).toStrictEqual([
			[
				"ATL",
				[
					[uid(42), "ship-cl"],
					[uid(41), "ship-cx"],
				],
			],
			["WEB", [[uid(51), "ship-cl"]]],
		]);
		expect(t.ports.runtime.calls).toStrictEqual([`read all claims ${ATLAS_UID},${RESEARCH_UID}`]);
	});

	it("reads no issue file and lists no issues folder across the projects", async () => {
		const t = two();
		value(await t.claim(A, ROOT, "ATL-42"));
		value(await t.claim(B, WEB, "WEB-51"));
		t.content.readIssueFile = () => {
			throw new Error("an issue file was read");
		};
		for (const method of ["listIssueFiles", "stampIssueFiles"] as const) {
			t.content[method] = () => {
				throw new Error(`an issues folder was listed (${method})`);
			};
		}
		const list = value(await t.api.listLiveClaims({}));
		expect(list.total).toBe(2);
		expect(list.holders).toStrictEqual(["ship-cl", "ship-cx"]);
	});

	it("leaves out ended leases, claims from before a reset and projects with none", async () => {
		const t = two();
		value(await t.claim(A, ROOT, "ATL-42"));
		value(await t.claim(B, WEB, "WEB-51", 30));
		t.tick(30 * MINUTE);
		let list = value(await t.api.listLiveClaims({}));
		expect(list.projects.map(({ project }) => project.key)).toStrictEqual(["ATL"]);
		expect(list.holders).toStrictEqual(["ship-cl"]);
		value(await t.api.resetClaims({ scope: { cwd: ROOT }, actor: "dana" }));
		list = value(await t.api.listLiveClaims({}));
		expect(list).toStrictEqual({ projects: [], holders: [], total: 0 });
	});

	it("gives one project's with a scope", async () => {
		const t = two();
		value(await t.claim(A, ROOT, "ATL-42"));
		value(await t.claim(B, WEB, "WEB-51"));
		const list = value(await t.api.listLiveClaims({ scope: { cwd: WEB } }));
		expect(list.holders).toStrictEqual(["ship-cx"]);
		expect(list.projects.map(({ project }) => project.key)).toStrictEqual(["WEB"]);
	});

	it("says so when the runtime store can't be read, and lists none", async () => {
		const t = two();
		t.ports.runtime.unreadable = "runtime.sqlite is not ShipFR's";
		const outcome = await t.api.listLiveClaims({});
		if (!outcome.ok) throw new Error(outcome.error.message);
		expect(outcome.value).toStrictEqual({ projects: [], holders: [], total: 0 });
		expect(outcome.warnings.map(({ code }) => code)).toStrictEqual(["claims.unavailable"]);
	});
});
