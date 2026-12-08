import type { Outcome, ShipfrApi } from "@shipfr/contracts";
import { API_ROUTES } from "@shipfr/contracts";
import type { ServiceFiles, ServiceFilesState, ServiceRecord } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { routedApi } from "../src/routed-api.ts";

// SHIP-326: after a cut-off call, the CLI runs it in-process only when the service's files show a clean stop, which
// never cuts a call it ran; after a crash the call may have run, so the error stands.

const VERSION = "0.0.0-test";

const old: ServiceRecord = {
	schema_version: 1,
	session: "old",
	pid: process.pid,
	host: "test",
	started_at: "2026-12-06T10:00:00.000Z",
	address: "http://127.0.0.1:4390",
	port: 4390,
	token: "token-old",
	version: VERSION,
};

const closed = (): Error =>
	Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });

function inProcess(ran: string[]): ShipfrApi {
	return Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [
			name,
			async () => {
				ran.push(name);
				return { ok: true, value: `${name} in-process`, warnings: [] };
			},
		]),
	) as unknown as ShipfrApi;
}

/** Service files that read the old service until the request is sent, then with `after` applied. */
function files(after: Partial<ServiceFilesState>): { files: ServiceFiles; sent: () => void } {
	let state: ServiceFilesState = {
		record: old,
		lock: old,
		lockDead: false,
		lockBroken: false,
		lockStarting: false,
	};
	return {
		files: { read: async () => state } as unknown as ServiceFiles,
		sent: () => {
			state = { ...state, ...after };
		},
	};
}

const edit = { scope: { cwd: "/dev/atlas" }, ref: "ATL-1", title: "x" } as const;

describe("the CLI's call cut off with no answer", () => {
	it("runs in-process when the service stopped cleanly: its record gone, its lock held or released", async () => {
		for (const after of [{ record: null }, { record: null, lock: null }]) {
			const f = files(after);
			const fetch = (async () => {
				f.sent();
				throw closed();
			}) as typeof globalThis.fetch;
			const ran: string[] = [];
			const outcome = await routedApi(inProcess(ran), f.files, VERSION, { fetch }).editIssue(edit);
			expect(outcome).toStrictEqual({ ok: true, value: "editIssue in-process", warnings: [] });
			expect(ran).toStrictEqual(["editIssue"]);
		}
	});

	it("reports the error when the service may have run it: still there, or gone without a clean stop", async () => {
		for (const after of [
			{},
			{ lockDead: true },
			{ record: null, lockDead: true },
			{ record: null, lock: { ...old, session: "new" } },
		]) {
			const f = files(after);
			const fetch = (async () => {
				f.sent();
				throw closed();
			}) as typeof globalThis.fetch;
			const ran: string[] = [];
			const outcome = await routedApi(inProcess(ran), f.files, VERSION, { fetch }).editIssue(edit);
			expect(outcome).toMatchObject({
				ok: false,
				error: { code: "service.unavailable", details: { sent: true, closed: true } },
			});
			expect(ran).toStrictEqual([]);
		}
	});

	it("runs in-process after a stopping service's refusal, which ran nothing", async () => {
		const f = files({});
		const refusal: Outcome<never> = {
			ok: false,
			error: {
				code: "service.unavailable",
				message: "The service is stopping, so it didn't run this call. Nothing was written.",
				details: { sent: false, reason: "stopping" },
			},
		};
		const fetch = (async () =>
			new Response(JSON.stringify(refusal), { status: 503 })) as typeof globalThis.fetch;
		const ran: string[] = [];
		const outcome = await routedApi(inProcess(ran), f.files, VERSION, { fetch }).editIssue(edit);
		expect(outcome).toStrictEqual({ ok: true, value: "editIssue in-process", warnings: [] });
		expect(ran).toStrictEqual(["editIssue"]);
	});
});

describe("a call an older service doesn't have", () => {
	it("collectDiagnostics runs in-process, with a warning, when the running service is another version", async () => {
		// A service from before diagnostics has no /v1/collectDiagnostics; another version is never asked anything.
		const older = { ...old, version: "0.11.0" };
		const state = {
			record: older,
			lock: older,
			lockDead: false,
			lockBroken: false,
			lockStarting: false,
		};
		const fetch = (async () => {
			throw new Error("an older service is never asked");
		}) as typeof globalThis.fetch;
		const ran: string[] = [];
		const outcome = await routedApi(
			inProcess(ran),
			{ read: async () => state } as unknown as ServiceFiles,
			VERSION,
			{ fetch },
		).collectDiagnostics();
		expect(outcome).toMatchObject({
			ok: true,
			value: "collectDiagnostics in-process",
			warnings: [expect.objectContaining({ code: "service.version_mismatch" })],
		});
		expect(ran).toStrictEqual(["collectDiagnostics"]);
	});
});
