import {
	API_ROUTES,
	type Outcome,
	type ServiceStatus,
	type ShipfrApi,
	type WebKey,
} from "@shipfr/contracts";
import type { BrowserKey } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { createServiceApp, type OwnerAnswer } from "../src/index.ts";

// ADR 0033: GET /v1/web/key gives the page the key it seals its private cookies with: to the owner's page or a token
// call, never cached, and a damaged browser.key is store.browser_key_invalid (503).

const TOKEN = "s3cret-token";
const PORT = 4321;
const BASE = `http://127.0.0.1:${PORT}`;
const KEY: WebKey = { key: Buffer.alloc(32, 5).toString("base64url") };

const status = (): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/data",
	pid: 42,
	address: BASE,
	version: "0.2.0-pre.1",
	api_version: "1.1",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests: 0,
	network: [],
	settings: { port: null, network: false },
	owner_check: "enforced",
});

const api = Object.fromEntries(
	Object.keys(API_ROUTES).map((name) => [
		name,
		async (): Promise<Outcome<string>> => ({ ok: true, value: name, warnings: [] }),
	]),
) as unknown as ShipfrApi;

const LAN = "192.168.1.20";

function setup(
	read: BrowserKey["read"] | null,
	owner: OwnerAnswer = { kind: "owner" },
	{ network = false, peer = "127.0.0.1" }: { network?: boolean; peer?: string } = {},
) {
	let reads = 0;
	const app = createServiceApp({
		api,
		token: TOKEN,
		port: () => PORT,
		status,
		onStop: () => undefined,
		ownerCheck: async () => owner,
		...(network ? { network: { addresses: () => [LAN] } } : {}),
		...(read === null
			? {}
			: {
					browserKey: {
						read: () => {
							reads += 1;
							return read();
						},
					},
				}),
	});
	const loopback = peer === "127.0.0.1";
	const socket = {
		remoteAddress: peer,
		remotePort: 51234,
		localAddress: loopback ? "127.0.0.1" : LAN,
		localPort: PORT,
	};
	const base = loopback ? BASE : `http://${LAN}:${PORT}`;
	const get = (headers: Record<string, string> = {}) =>
		app.request(`${base}/v1/web/key`, { headers }, { incoming: { socket } });
	return { get, reads: () => reads };
}

const page = { "sec-fetch-site": "same-origin" };

describe("GET /v1/web/key", () => {
	it("gives the owner's page and a token call the key, never to be cached", async () => {
		const { get, reads } = setup(async () => ({ ok: true, value: KEY, warnings: [] }));
		for (const headers of [page, {}, { authorization: `Bearer ${TOKEN}` }]) {
			const response = await get(headers);
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect(await response.json()).toStrictEqual({ ok: true, value: KEY, warnings: [] });
		}
		expect(reads()).toBe(3);
	});

	it("answers a damaged browser.key with store.browser_key_invalid and its reason", async () => {
		const { get } = setup(async () => ({
			ok: false,
			error: {
				code: "store.browser_key_invalid",
				message: "/data/browser.key doesn't hold a 32-byte key.",
				hint: "Remove /data/browser.key.",
				details: { path: "/data/browser.key", reason: "wrong_size" },
			},
		}));
		const response = await get(page);
		expect(response.status).toBe(503);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: "store.browser_key_invalid", details: { reason: "wrong_size" } },
		});
	});

	it("keeps the key from another user on this machine, another page and a wrong token", async () => {
		const other = setup(async () => ({ ok: true, value: KEY, warnings: [] }), { kind: "other" });
		const refused = await other.get(page);
		expect(refused.status).toBe(403);
		expect(refused.headers.get("cache-control")).toBe("no-store");
		expect(await refused.json()).toMatchObject({ error: { details: { reason: "owner" } } });
		expect(other.reads()).toBe(0);

		const { get, reads } = setup(async () => ({ ok: true, value: KEY, warnings: [] }));
		for (const [headers, code] of [
			[{ "sec-fetch-site": "cross-site" }, 403],
			[{ authorization: "Bearer wrong" }, 401],
		] as const) {
			const response = await get(headers);
			expect(response.status).toBe(code);
			// A refusal is never cached either.
			expect(response.headers.get("cache-control")).toBe("no-store");
		}
		expect(reads()).toBe(0);
	});

	it("on the network, gives a browser the key on loopback only, and a token call anywhere", async () => {
		const key = async (): Promise<Outcome<WebKey>> => ({ ok: true, value: KEY, warnings: [] });
		const elsewhere = setup(key, { kind: "owner" }, { network: true, peer: "192.168.1.30" });
		const refused = await elsewhere.get(page);
		expect(refused.status).toBe(401);
		expect(refused.headers.get("cache-control")).toBe("no-store");
		expect(await refused.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "token" } },
		});
		expect(elsewhere.reads()).toBe(0);
		const token = await elsewhere.get({ authorization: `Bearer ${TOKEN}` });
		expect(token.status).toBe(200);
		expect(elsewhere.reads()).toBe(1);

		const here = setup(key, { kind: "owner" }, { network: true });
		expect((await here.get(page)).status).toBe(200);
	});

	it("is no route when the service has no key to give", async () => {
		const response = await setup(null).get(page);
		expect(response.status).toBe(404);
		expect(response.headers.get("cache-control")).toBe("no-store");
	});
});
