import type { Outcome, ServiceControl, ServiceStart } from "@shipfr/contracts";
import { API_ROUTES, SERVICE_STATUS_ROUTE } from "@shipfr/contracts";
import type { ServiceFiles, ServiceFilesState, ServiceRecord } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { mcpApi } from "../src/mcp-api.ts";

const VERSION = "0.0.0-test";

function record(session: string, port: number): ServiceRecord {
	return {
		schema_version: 1,
		session,
		pid: port,
		host: "test",
		started_at: "2026-12-03T10:00:00.000Z",
		address: `http://127.0.0.1:${port}`,
		port,
		token: `token-${session}`,
		version: VERSION,
	};
}

const reset = (): Error => new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
const answer = (outcome: Outcome<unknown>): Response =>
	new Response(JSON.stringify(outcome), { headers: { "content-type": "application/json" } });

/**
 * A service killed during a keyed edit (SHIP-277.3 review): its answer is lost, and for a moment it still looks alive
 * (its lock's process is not gone yet) while every connection to it is reset. Then it is gone and a new one starts.
 */
function dyingService(dyingProbes: number): {
	files: ServiceFiles;
	control: ServiceControl;
	fetch: typeof fetch;
	sent: string[];
} {
	const old = record("old", 4390);
	const fresh = record("new", 4391);
	let current: ServiceRecord = old;
	let probes = 0;
	let started = false;
	const sent: string[] = [];
	const state = (): ServiceFilesState => ({
		record: current,
		lock: current,
		lockDead: current === old && probes >= dyingProbes,
		lockBroken: false,
		lockStarting: false,
	});
	const files = { read: async () => state() } as unknown as ServiceFiles;
	const control = {
		start: async (): Promise<Outcome<ServiceStart>> => {
			started = true;
			current = fresh;
			return {
				ok: true,
				value: { outcome: "started", status: { address: fresh.address, pid: fresh.pid } },
				warnings: [],
			} as unknown as Outcome<ServiceStart>;
		},
	} as unknown as ServiceControl;
	const fake = (async (input: string | URL | Request) => {
		const url = String(input);
		const port = new URL(url).port;
		const path = new URL(url).pathname;
		sent.push(`${port} ${path}`);
		if (port === String(old.port)) {
			if (path === SERVICE_STATUS_ROUTE) probes += 1;
			throw reset();
		}
		if (!started) throw reset();
		return answer({ ok: true, value: { applied: true }, warnings: [] });
	}) as typeof fetch;
	return { files, control, fetch: fake, sent };
}

describe("mcpApi after a lost answer", () => {
	it("resends a keyed write only once the service that lost it is gone, so the resend isn't lost too", async () => {
		const service = dyingService(3);
		const api = mcpApi({
			files: service.files,
			version: VERSION,
			control: service.control,
			log: () => undefined,
			fetch: service.fetch,
			settleMs: 5_000,
		});
		const outcome = await api.api.editIssue({
			scope: { cwd: "/dev/atlas" },
			ref: "ATL-1",
			expected_revision: "sha256:1",
			title: "Loop write 5",
			idempotency_key: "journey-5",
		});
		expect(outcome).toStrictEqual({ ok: true, value: { applied: true }, warnings: [] });
		const edit = API_ROUTES.editIssue;
		// The edit to the dying service, its status asked until its lock is dead, then the one resend to the new one.
		expect(service.sent).toStrictEqual([
			`4390 ${edit}`,
			`4390 ${SERVICE_STATUS_ROUTE}`,
			`4390 ${SERVICE_STATUS_ROUTE}`,
			`4390 ${SERVICE_STATUS_ROUTE}`,
			`4391 ${edit}`,
		]);
	});

	it("never resends a write without a key", async () => {
		const service = dyingService(3);
		const api = mcpApi({
			files: service.files,
			version: VERSION,
			control: service.control,
			log: () => undefined,
			fetch: service.fetch,
		});
		const outcome = await api.api.editIssue({
			scope: { cwd: "/dev/atlas" },
			ref: "ATL-1",
			expected_revision: "sha256:1",
			title: "Unkeyed",
		});
		expect(outcome.ok).toBe(false);
		expect(!outcome.ok && outcome.error.details).toStrictEqual({ sent: true, closed: true });
		expect(service.sent).toStrictEqual([`4390 ${API_ROUTES.editIssue}`]);
	});

	it("gives up waiting after its limit and sends the resend as it would", async () => {
		const service = dyingService(Number.POSITIVE_INFINITY);
		const api = mcpApi({
			files: service.files,
			version: VERSION,
			control: service.control,
			log: () => undefined,
			fetch: service.fetch,
			settleMs: 60,
		});
		const outcome = await api.api.editIssue({
			scope: { cwd: "/dev/atlas" },
			ref: "ATL-1",
			expected_revision: "sha256:1",
			title: "Loop write 5",
			idempotency_key: "journey-5",
		});
		expect(outcome.ok).toBe(false);
		expect(service.sent.at(-1)).toBe(`4390 ${API_ROUTES.editIssue}`);
	});
});

// SHIP-326: a service refuses calls unrun once it starts to stop, and removes its record a moment later.
describe("mcpApi and a stopping service", () => {
	it("waits for the stopping service's record to go, starts a new one, and sends the call there once", async () => {
		const old = record("old", 4390);
		const fresh = record("new", 4391);
		let current: ServiceRecord | null = old;
		let readsWhileStopping = 0;
		let refused = false;
		const sent: string[] = [];
		const files = {
			read: async (): Promise<ServiceFilesState> => {
				// The record stays for two more reads after the refusal, as when the stop is just beginning.
				if (refused && current === old && ++readsWhileStopping > 2) current = null;
				return {
					record: current,
					lock: current ?? old,
					lockDead: false,
					lockBroken: false,
					lockStarting: false,
				};
			},
		} as unknown as ServiceFiles;
		const control = {
			start: async (): Promise<Outcome<ServiceStart>> => {
				current = fresh;
				return {
					ok: true,
					value: { outcome: "started", status: { address: fresh.address, pid: fresh.pid } },
					warnings: [],
				} as unknown as Outcome<ServiceStart>;
			},
		} as unknown as ServiceControl;
		const fetch = (async (input: string | URL | Request) => {
			const url = new URL(String(input));
			sent.push(`${url.port} ${url.pathname}`);
			if (url.port === String(old.port)) {
				refused = true;
				return new Response(
					JSON.stringify({
						ok: false,
						error: {
							code: "service.unavailable",
							message: "The service is stopping, so it didn't run this call. Nothing was written.",
							details: { sent: false, reason: "stopping" },
						},
					}),
					{ status: 503 },
				);
			}
			return answer({ ok: true, value: { applied: true }, warnings: [] });
		}) as typeof globalThis.fetch;
		const api = mcpApi({ files, version: VERSION, control, log: () => undefined, fetch });
		const outcome = await api.api.editIssue({
			scope: { cwd: "/dev/atlas" },
			ref: "ATL-1",
			expected_revision: "sha256:1",
			title: "Unkeyed",
		});
		expect(outcome).toStrictEqual({ ok: true, value: { applied: true }, warnings: [] });
		expect(sent).toStrictEqual([`4390 ${API_ROUTES.editIssue}`, `4391 ${API_ROUTES.editIssue}`]);
		expect(readsWhileStopping).toBeGreaterThan(2);
	});
});

describe("mcpApi's health_check (ADR 0034)", () => {
	const report = (ran_in: string) => ({ ok: true, value: { ran_in }, warnings: [] }) as never;
	const input = { scope: { cwd: "/dev/atlas" } };

	function setup(current: ServiceRecord | null) {
		const sent: string[] = [];
		let starts = 0;
		const state = (): ServiceFilesState => ({
			record: current,
			lock: current,
			lockDead: false,
			lockBroken: false,
			lockStarting: false,
		});
		const api = mcpApi({
			files: { read: async () => state() } as unknown as ServiceFiles,
			version: VERSION,
			control: {
				start: async () => {
					starts += 1;
					throw new Error("health_check never starts the service");
				},
			} as unknown as ServiceControl,
			log: () => undefined,
			local: { checkHealth: async () => report("mcp") },
			fetch: (async (url: string | URL | Request) => {
				sent.push(new URL(String(url)).pathname);
				return answer(report("service"));
			}) as typeof fetch,
		});
		return { api, sent, starts: () => starts };
	}

	it("runs in this process when no service runs, and starts none", async () => {
		const { api, sent, starts } = setup(null);
		expect(await api.api.checkHealth(input)).toMatchObject({ ok: true, value: { ran_in: "mcp" } });
		expect(sent).toStrictEqual([]);
		expect(starts()).toBe(0);
	});

	it("goes through a running service of this version", async () => {
		const { api, sent, starts } = setup(record("live", 4392));
		expect(await api.api.checkHealth(input)).toMatchObject({
			ok: true,
			value: { ran_in: "service" },
		});
		expect(sent).toStrictEqual([API_ROUTES.checkHealth]);
		expect(starts()).toBe(0);
	});

	it("runs in this process beside a service of another version, which it can't call", async () => {
		const { api, sent } = setup({ ...record("old", 4393), version: "0.0.1-other" });
		expect(await api.api.checkHealth(input)).toMatchObject({ ok: true, value: { ran_in: "mcp" } });
		expect(sent).toStrictEqual([]);
	});
});
