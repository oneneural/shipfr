import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	API_ROUTES,
	API_VERSION_HEADER,
	OPENAPI_ROUTE,
	type Outcome,
	type ServiceStatus,
	type ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import { createServiceApp, type ServiceAppOptions } from "../src/index.ts";

// ADR 0035: GET /v1/openapi.json answers the reference this service was built with, the committed file's bytes, to
// the token, the read token and the app's own page, with the API version as every answer under /v1/ has it. Every
// check before a route still holds, and no method runs.

const TOKEN = "s3cret-token";
const READ_TOKEN = "r3ad-only-token";
const PORT = 4321;
const LOOPBACK = `http://127.0.0.1:${PORT}`;
const HERE = "192.168.1.20";
const NETWORK = `http://${HERE}:${PORT}`;
const PEER = "192.168.1.30";

const committed = readFileSync(join(import.meta.dirname, "..", "docs", "openapi.json"), "utf8");

const status = (requests: number): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/home/dana/.shipfr",
	pid: 42,
	address: LOOPBACK,
	version: "0.2.0-pre.1",
	api_version: "1.0",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [],
	settings: { port: null, network: false },
	owner_check: "enforced",
});

function setup(more: Partial<ServiceAppOptions> = {}) {
	const calls: string[] = [];
	const api = Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [
			name,
			async (): Promise<Outcome<unknown>> => {
				calls.push(name);
				return { ok: true, value: { projects: [] }, warnings: [] };
			},
		]),
	) as unknown as ShipfrApi;
	const begin = vi.fn(() => true);
	const app = createServiceApp({
		api,
		token: TOKEN,
		readToken: READ_TOKEN,
		port: () => PORT,
		status,
		onStop: () => undefined,
		calls: { begin, end: () => undefined },
		places: { dataFolder: "/home/dana/.shipfr", home: "/home/dana" },
		...more,
	});
	const get = (
		headers: Record<string, string>,
		{ url = LOOPBACK, peer = "127.0.0.1" }: { url?: string; peer?: string } = {},
	) =>
		app.request(
			`${url}${OPENAPI_ROUTE}`,
			{ method: "GET", headers },
			{ incoming: { socket: { remoteAddress: peer } } },
		);
	return { get, calls, begin };
}

const page = (base: string): Record<string, string> => ({
	"sec-fetch-site": "same-origin",
	origin: base,
});

describe("GET /v1/openapi.json (ADR 0035)", () => {
	it("answers the committed reference, byte for byte, to the token, the read token and a page", async () => {
		const { get, calls, begin } = setup();
		const answers = [
			await get({ authorization: `Bearer ${TOKEN}` }),
			await get({ authorization: `Bearer ${READ_TOKEN}` }),
			await get(page(LOOPBACK)),
			await get({}),
		];
		for (const answer of answers) {
			expect(answer.status).toBe(200);
			expect(answer.headers.get("content-type")).toBe("application/json; charset=utf-8");
			expect(answer.headers.get("cache-control")).toBe("no-cache");
			expect(answer.headers.get(API_VERSION_HEADER)).toBe("1.0");
			expect(await answer.text()).toBe(committed);
		}
		// It runs no method, and isn't a call a stopping service holds back.
		expect(calls).toStrictEqual([]);
		expect(begin).not.toHaveBeenCalled();
	});

	it("keeps every check before the route: a wrong token, another page, a credential in the URL, a newer version", async () => {
		const { get, calls } = setup();
		const answers = [
			await get({ authorization: "Bearer nope" }),
			await get({ "sec-fetch-site": "cross-site" }),
			await get({ authorization: `Bearer ${TOKEN}`, origin: "http://evil.example" }),
			await get({ authorization: `Bearer ${TOKEN}`, [API_VERSION_HEADER]: "1.1" }),
			await get({ authorization: `Bearer ${READ_TOKEN}`, [API_VERSION_HEADER]: "2.0" }),
		];
		const said = await Promise.all(
			answers.map(async (answer) => {
				const outcome = (await answer.json()) as Outcome<unknown>;
				return {
					status: answer.status,
					code: outcome.ok ? null : outcome.error.code,
					version: answer.headers.get(API_VERSION_HEADER),
				};
			}),
		);
		expect(said).toStrictEqual([
			{ status: 401, code: "service.refused", version: "1.0" },
			{ status: 403, code: "service.refused", version: "1.0" },
			{ status: 403, code: "service.refused", version: "1.0" },
			{ status: 422, code: "api.version_unsupported", version: "1.0" },
			{ status: 422, code: "api.version_unsupported", version: "1.0" },
		]);
		const url = await setup().get(
			{ authorization: `Bearer ${TOKEN}` },
			{ url: `${LOOPBACK}?read_token=x` },
		);
		expect(url.status).toBe(401);
		expect(calls).toStrictEqual([]);
	});

	it("answers a page on the local network the same document: it names no place on this machine", async () => {
		const { get } = setup({ network: { addresses: () => [HERE] } });
		const answer = await get(page(NETWORK), { url: NETWORK, peer: PEER });
		expect(answer.status).toBe(200);
		expect(answer.headers.get(API_VERSION_HEADER)).toBe("1.0");
		const text = await answer.text();
		expect(text).toBe(committed);
		expect(text).not.toContain("/home/dana");
		// A peer outside the private networks is still refused.
		const outside = await get(page(NETWORK), { url: NETWORK, peer: "8.8.8.8" });
		expect(outside.status).toBe(403);
	});
});
