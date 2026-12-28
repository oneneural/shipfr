import type { ClaimHolder, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryGit,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-751, ADR 0014's and ADR 0030's amendments: what each attempt was started with here is on record. These are the
// rules a real pull (apps/shipfr/test/pulled-lost-attempts.test.ts, pulled-dispatch-keys.test.ts) doesn't reach.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const A: ClaimHolder = { token: "a".repeat(43), actor: "dana", agent: "claude-1", via: "mcp" };
const B: ClaimHolder = { token: "b".repeat(43), actor: "lee", agent: "claude-2", via: "mcp" };
const HERDR = { name: "herdr", controls: ["cancel", "retry"] } as const;
const DANA = { actor: "dana", via: "web" };
const E1 = "ATL-42-e1";
const C1 = "ATL-42-e1-c1";
const DAY = 24 * 60 * 60 * 1000;

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

async function atlas(key?: string) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"))
		.issue(ROOT, "ATL-42-login.md", issueText(42))
		.issue(ROOT, "ATL-43-trips.md", issueText(43));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	ports.locks.queue = true;
	const tree = ports.git.add(ROOT, `${ROOT}/.git`);
	let now = Date.parse("2026-12-07T10:40:00.000Z");
	let next = 0x901;
	const api = createShipfr({
		...ports,
		clock: { now: () => new Date(now) },
		ids: { uuid: () => uid(next++) },
	});
	const files = (): Map<string, Uint8Array | string> => content.executions.get(ROOT) ?? new Map();
	const t = {
		tree,
		ports,
		api,
		tick: (ms: number) => {
			now += ms;
		},
		start: (holder: ClaimHolder, dispatch_key?: string, ref = "ATL-42") =>
			api.startExecution({
				scope,
				ref,
				holder,
				runner: HERDR,
				...(dispatch_key === undefined ? {} : { dispatch_key }),
			}),
		release: async (holder: ClaimHolder) =>
			value(await api.releaseClaim({ scope, ref: "ATL-42", holder })),
		retry: async () =>
			value(await api.retryExecution({ scope, ref: E1, reason: "Again", author: DANA })).control.id,
		control: async (id = C1) => value(await api.showControl({ scope, id })).control,
		listed: async () =>
			value(await api.listExecutions({ scope })).executions.map((one) => `${one.id} ${one.state}`),
		show: async (ref = E1) => value(await api.showExecution({ scope, ref })).execution,
		stops: async () => {
			const { runner } = value(await api.listControls({ scope, runner: "herdr" }));
			return runner?.to_stop.map((one) => `${one.execution.id} ${one.reason}`);
		},
		lose: (id = E1) => expect(files().delete(`${id}.md`)).toBe(true),
		names: () => [...files().keys()].sort(),
	};
	value(await t.start(A, key));
	return t;
}

describe("the attempt that makes a retry done", () => {
	it("is none from before the retry, whose key only happens to be its ID", async () => {
		const t = await atlas(C1);
		// A control's ID passes over a key used here.
		t.tick(1000);
		expect(await t.retry()).toBe("ATL-42-e1-c2");
		expect(await t.control("ATL-42-e1-c2")).toMatchObject({ state: "pending", retried_by: null });
	});

	it("is the one that used its key up, even on another issue, so a runner isn't told to start it for ever", async () => {
		const t = await atlas();
		t.tick(1000);
		expect(await t.retry()).toBe(C1);
		expect(value(await t.start(B, C1, "ATL-43"))).toMatchObject({ change: "started" });
		expect(await t.control()).toMatchObject({ state: "done", retried_by: "ATL-43-e1" });
	});
});

describe("an attempt without a record of its start, from before the upgrade", () => {
	it("goes by its file alone, as before", async () => {
		const t = await atlas("job-1");
		t.ports.runtime.starts.clear();
		expect(await t.show()).toMatchObject({ runner: { name: "herdr" }, dispatch_key: "job-1" });
		expect(value(await t.start(B, "job-1"))).toMatchObject({ dispatched: true, claim: null });
		t.lose();
		expect(await t.listed()).toStrictEqual([]);
		expect(error(await t.api.showExecution({ scope, ref: E1 })).code).toBe("not_found.execution");
		const shown = await t.api.showIssue({ scope, ref: "ATL-42" });
		expect(shown.ok && shown.warnings).toStrictEqual([]);
	});
});

describe("when the runtime store can't be read", () => {
	it("a start with a key is refused, never answered from the files alone", async () => {
		const t = await atlas("job-1");
		await t.release(A);
		t.lose();
		t.ports.runtime.unreadable = "it is damaged";
		for (const key of ["job-1", "job-2"]) {
			expect(error(await t.start(B, key))).toMatchObject({
				code: "store.runtime_invalid",
				details: { dispatch_key: key },
			});
			const next = { scope, claim: true, start: true, holder: B, dispatch_key: key } as const;
			expect(error(await t.api.nextIssue(next)).code).toBe("store.runtime_invalid");
		}
		expect(t.names()).toStrictEqual([]);
	});
});

describe("a runner's stops", () => {
	it("has an ended attempt without a file on a first check-in for a day, then no more", async () => {
		for (const [ms, stops] of [
			[10_000, [`${E1} revoked`]],
			[2 * DAY, []],
		] as const) {
			const t = await atlas();
			value(await t.api.revokeClaim({ scope, ref: "ATL-42", actor: "dana" }));
			t.lose();
			t.tick(ms);
			expect(await t.stops()).toStrictEqual(stops);
			expect(await t.stops()).toStrictEqual([]);
			expect(await t.listed()).toStrictEqual([]);
			expect(await t.show()).toMatchObject({ state: "revoked", diagnostics: [] });
		}
	});
});

describe("off the home branch", () => {
	it("an attempt that runs here is shown without a warning about its file", async () => {
		const t = await atlas();
		t.lose();
		expect((await t.show()).diagnostics.map(({ code }) => code)).toStrictEqual([
			"execution.missing",
		]);
		MemoryGit.switch(t.tree, "feature");
		expect(await t.listed()).toStrictEqual([`${E1} running`]);
		expect(await t.show()).toMatchObject({ missing: "missing", diagnostics: [] });
	});
});
