import type { Outcome, ShipfrApi } from "@shipfr/contracts";
import { API_ROUTES, API_VERSION_HEADER, SERVICE_STATUS_ROUTE } from "@shipfr/contracts";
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

describe("a service of another release", () => {
	const beside = async (
		record: Partial<ServiceRecord>,
		call: (api: ShipfrApi) => Promise<unknown>,
		status: object = {},
	) => {
		const running = { ...old, ...record };
		const state = { record: running, lock: running, lockDead: false };
		const sent: string[] = [];
		const ran: string[] = [];
		const fetch = (async (url: string, init?: RequestInit) => {
			const path = new URL(url).pathname;
			sent.push(`${path} ${new Headers(init?.headers).get(API_VERSION_HEADER)}`);
			const value = path === SERVICE_STATUS_ROUTE ? status : "service";
			return new Response(JSON.stringify({ ok: true, value, warnings: [] }));
		}) as typeof globalThis.fetch;
		const service = { read: async () => state } as unknown as ServiceFiles;
		const outcome = await call(routedApi(inProcess(ran), service, VERSION, { fetch }));
		return { outcome, sent, ran };
	};
	const warned = [expect.objectContaining({ code: "service.version_mismatch" })];

	it("runs in-process, with a warning, what the older one lacks", async () => {
		const found = await beside({ version: "0.0.0-a", api_version: "1.0" }, (api) =>
			api.rankMilestone({} as never),
		);
		expect(found.outcome).toMatchObject({ value: "rankMilestone in-process", warnings: warned });
		expect([found.sent, found.ran]).toStrictEqual([[], ["rankMilestone"]]);
	});

	it("sends an import from Backlog.md only to one of API 1.4, in every mode (SHIP-582)", async () => {
		for (const mode of ["dry_run", "apply", "verify"]) {
			const call = (api: ShipfrApi) => api.importBacklog({ mode, folder: "/b" } as never);
			const before = await beside({ version: "0.0.0-a", api_version: "1.3" }, call);
			expect([before.sent, before.ran]).toStrictEqual([[], ["importBacklog"]]);
			expect(before.outcome).toMatchObject({ warnings: warned });
			const now = await beside({ api_version: "1.4" }, call);
			expect([now.sent, now.ran]).toStrictEqual([[`${API_ROUTES.importBacklog} 1.4`], []]);
		}
	});

	it("asks one whose record doesn't say its API, and never calls one that has none", async () => {
		const call = (api: ShipfrApi) => api.collectDiagnostics();
		const some = await beside({ version: "0.0.0-a" }, call, { api_version: "1.1" });
		expect(some.outcome).toMatchObject({ value: "service", warnings: warned });
		expect(some.sent).toStrictEqual([
			`${SERVICE_STATUS_ROUTE} null`,
			`${API_ROUTES.collectDiagnostics} 1.1`,
		]);
		const none = await beside({ version: "0.0.0-a" }, call);
		expect(none.outcome).toMatchObject({
			value: "collectDiagnostics in-process",
			warnings: warned,
		});
		expect(none.sent).toStrictEqual([`${SERVICE_STATUS_ROUTE} null`]);
	});
});
