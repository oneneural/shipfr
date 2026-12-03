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
		expect(!outcome.ok && outcome.error.details).toStrictEqual({ sent: true });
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
