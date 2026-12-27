import { networkInterfaces } from "node:os";
import {
	API_ROUTES,
	EVENTS_ROUTE,
	IMAGE_ROUTE,
	type ImageFile,
	type ImageReader,
	type Outcome,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ShipfrApi,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import { createServiceApp, isLocalPeer, isLoopbackPeer, isOwnAddress } from "../src/index.ts";

// ADR 0022: with the network setting on, the service also answers for this machine's own addresses on its port, from
// peers on this machine or a private network, and every other host, origin and peer is refused as before. A browser
// there needs no sign-in (ADR 0023): the same checks keep other pages and other networks out.

const TOKEN = "s3cret-token";
const PORT = 4321;
const LOOPBACK = `http://127.0.0.1:${PORT}`;
const HERE = "192.168.1.20";
const NETWORK = `http://${HERE}:${PORT}`;
const PEER = "192.168.1.30";

const status = (requests: number): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/data",
	pid: 42,
	address: LOOPBACK,
	version: "0.2.0-pre.1",
	api_version: "1.6",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [NETWORK],
	settings: { port: PORT, network: true },
	owner_check: "enforced",
});

/**
 * `owner`: the service has an owner check, here one that finds every connection the owner's (ADR 0033), as on Linux
 * and macOS; without it, as on Windows.
 */
function setup(
	options: {
		network?: boolean;
		addresses?: string[];
		owner?: boolean;
		/** What a method answers, by name; otherwise its own name. */
		values?: Record<string, unknown>;
	} = {},
) {
	const calls: [string, unknown][] = [];
	const api = Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [
			name,
			async (input: unknown): Promise<Outcome<unknown>> => {
				calls.push([name, input]);
				return { ok: true, value: options.values?.[name] ?? name, warnings: [] };
			},
		]),
	) as unknown as ShipfrApi;
	const addresses = options.addresses ?? [HERE];
	const onStop = vi.fn();
	const app = createServiceApp({
		api,
		token: TOKEN,
		port: () => PORT,
		status,
		onStop,
		user: "dana",
		...(options.network === false ? {} : { network: { addresses: () => addresses } }),
		...(options.owner === true ? { ownerCheck: async () => ({ kind: "owner" }) as const } : {}),
	});
	/** A request as the Node adapter hands it over: from `peer`'s socket (none: no socket at all). */
	const send = (
		url: string,
		{
			peer = PEER,
			method = "POST",
			headers = {},
			body = method === "GET" ? undefined : "{}",
		}: {
			peer?: string | null;
			method?: string;
			headers?: Record<string, string>;
			body?: string;
		} = {},
	) =>
		app.request(
			url,
			{
				method,
				headers: { "content-type": "application/json", ...headers },
				...(body === undefined ? {} : { body }),
			},
			peer === null ? {} : { incoming: { socket: { remoteAddress: peer } } },
		);
	const withToken = { authorization: `Bearer ${TOKEN}` };
	/** What the app's page at `base` sends with every call: no token, no cookie (ADR 0023). */
	const fromPage = (base: string): Record<string, string> => ({
		origin: base,
		"sec-fetch-site": "same-origin",
	});
	return { app, send, calls, withToken, addresses, onStop, fromPage };
}

const refusal = async (response: Response) => ({
	status: response.status,
	reason: ((await response.json()) as { error?: { details?: { reason?: string } } }).error?.details
		?.reason,
});

describe("isLocalPeer", () => {
	it.each([
		["127.0.0.1", true],
		["127.8.9.10", true],
		["10.0.0.5", true],
		["172.16.0.1", true],
		["172.31.255.255", true],
		["192.168.1.30", true],
		["169.254.10.1", true],
		["100.64.0.1", true],
		["100.127.255.254", true],
		["::ffff:192.168.1.30", true],
		["172.15.0.1", false],
		["172.32.0.1", false],
		["100.63.255.255", false],
		["100.128.0.1", false],
		["8.8.8.8", false],
		["192.169.1.1", false],
		["::1", true],
		["fe80::1", false],
		["2001:db8::1", false],
		["999.168.1.1", false],
		["", false],
		[undefined, false],
	])("%s is %s", (address, local) => {
		expect(isLocalPeer(address)).toBe(local);
	});
});

describe("isOwnAddress", () => {
	// 203.0.113.0/24 is kept for documentation (RFC 5737), so no machine has an address in it.
	const ELSEWHERE = "203.0.113.9";
	const listed = Object.values(networkInterfaces())
		.flat()
		.filter((i) => i !== undefined && i.family === "IPv4")
		.map((i) => i?.address ?? "");

	it("knows this machine's addresses from another's by asking the system", async () => {
		for (const address of ["127.0.0.1", ...listed]) {
			expect(await isOwnAddress(address, "127.0.0.1"), address).toBe(true);
		}
		expect(await isOwnAddress(ELSEWHERE, "127.0.0.1")).toBe(false);
	});

	it("counts an address the system can't answer for as this machine's, so its owner is checked", async () => {
		// An IPv6 address, which an IPv4 socket can't be asked about.
		expect(await isOwnAddress("::1", "127.0.0.1")).toBe(true);
	});

	it("where a program may bind any address, asks whether it could call from it", async () => {
		// `ip_nonlocal_bind`, a Linux setting: a bind says nothing, a connect from the address does.
		const asked: string[][] = [];
		const anyBind = {
			bind: async () => true,
			reaches: async (address: string, service: string) => {
				asked.push([address, service]);
				return address === HERE;
			},
			bindsAny: async () => true,
		};
		expect(await isOwnAddress(HERE, "192.168.1.21", anyBind)).toBe(true);
		expect(await isOwnAddress(PEER, "192.168.1.21", anyBind)).toBe(false);
		expect(asked).toStrictEqual([
			[HERE, "192.168.1.21"],
			[PEER, "192.168.1.21"],
		]);
		// Everywhere else the bind is the answer.
		expect(
			await isOwnAddress(PEER, "192.168.1.21", { ...anyBind, bindsAny: async () => false }),
		).toBe(true);
		expect(asked).toHaveLength(2);
	});
});

describe("isLoopbackPeer", () => {
	it.each([
		["127.0.0.1", true],
		["127.8.9.10", true],
		["::1", true],
		["::ffff:127.0.0.1", true],
		["192.168.1.30", false],
		["10.0.0.5", false],
		["8.8.8.8", false],
		["::ffff:192.168.1.30", false],
		["fe80::1", false],
		["", false],
		[undefined, false],
	])("%s is %s", (address, loopback) => {
		expect(isLoopbackPeer(address)).toBe(loopback);
	});
});

describe("the network setting off (the default)", () => {
	it("checks no peer, as before: listening on 127.0.0.1 only, every peer is this machine", async () => {
		const { send, withToken } = setup({ network: false });
		for (const peer of ["127.0.0.1", null]) {
			const response = await send(`${LOOPBACK}${API_ROUTES.listProjects}`, {
				peer,
				headers: withToken,
			});
			expect(response.status).toBe(200);
		}
	});

	it("refuses a request for this machine's network address as a foreign host, as before", async () => {
		const { send, calls, withToken } = setup({ network: false });
		const response = await send(`${NETWORK}${API_ROUTES.listProjects}`, { headers: withToken });
		expect(await refusal(response)).toStrictEqual({ status: 403, reason: "host" });
		expect(calls).toStrictEqual([]);
	});

	it("refuses every browser request for the network address: the page, an old link and the API", async () => {
		const { send, calls, fromPage } = setup({ network: false });
		for (const [path, method] of [
			["/", "GET"],
			["/projects/ATL", "GET"],
			["/signin?to=%2Fprojects%2FATL", "GET"],
			[API_ROUTES.listIssues, "POST"],
			[API_ROUTES.editIssue, "POST"],
		] as const) {
			const response = await send(`${NETWORK}${path}`, { method, headers: fromPage(NETWORK) });
			expect(await refusal(response)).toStrictEqual({ status: 403, reason: "host" });
		}
		expect(calls).toStrictEqual([]);
	});
});

describe("the network setting on", () => {
	it("answers this machine's address on its port, from a private peer, with the token", async () => {
		const { send, withToken } = setup();
		const response = await send(`${NETWORK}${API_ROUTES.listProjects}`, { headers: withToken });
		expect(response.status).toBe(200);
		expect(await response.json()).toStrictEqual({ ok: true, value: "listProjects", warnings: [] });
	});

	it.each([
		["a public peer", "8.8.8.8", "peer"],
		["a public peer, IPv4-mapped", "::ffff:8.8.8.8", "peer"],
		["no socket", null, "peer"],
		["a private peer that isn't this machine", PEER, "host"],
		["a private peer, IPv4-mapped", `::ffff:${PEER}`, "host"],
	])(
		"refuses a request for 127.0.0.1 or localhost from %s, before the API, an old sign-in link or the web app",
		async (_what, peer, reason) => {
			const { send, calls, withToken } = setup();
			for (const base of [LOOPBACK, `http://localhost:${PORT}`]) {
				for (const [path, method, headers] of [
					[API_ROUTES.listProjects, "POST", withToken],
					["/signin?code=y&to=%2Fprojects%2FATL", "GET", {}],
					[API_ROUTES.listProjects, "POST", { origin: base, "sec-fetch-site": "same-origin" }],
					["/", "GET", {}],
					["/projects/ATL", "GET", {}],
				] as const) {
					const response = await send(`${base}${path}`, { peer, method, headers });
					expect(await refusal(response)).toStrictEqual({ status: 403, reason });
					expect(response.headers.get("set-cookie")).toBeNull();
				}
			}
			expect(calls).toStrictEqual([]);
		},
	);

	it("checks the peer first on a network address too: a public peer is refused whatever it sends", async () => {
		const { send, withToken } = setup();
		const response = await send(`${NETWORK}/`, {
			peer: "203.0.113.9",
			method: "GET",
			headers: withToken,
		});
		expect(await refusal(response)).toStrictEqual({ status: 403, reason: "peer" });
	});

	it("still answers 127.0.0.1 and localhost, with their own origins", async () => {
		const { send, withToken } = setup();
		for (const base of [LOOPBACK, `http://localhost:${PORT}`]) {
			const response = await send(`${base}${API_ROUTES.listProjects}`, {
				peer: "127.0.0.1",
				headers: { ...withToken, origin: base },
			});
			expect(response.status).toBe(200);
		}
	});

	it.each([
		`http://evil.example:${PORT}`,
		`http://shipfr.lan:${PORT}`,
		`http://localhost.evil.example:${PORT}`,
		`http://192.168.1.99:${PORT}`,
		`http://${HERE}:4322`,
		`http://${HERE}`,
		`http://0.0.0.0:${PORT}`,
		`http://[::1]:${PORT}`,
	])(
		"refuses a request for the host of %s (DNS rebinding, another address or port)",
		async (base) => {
			const { send, calls, withToken } = setup();
			const response = await send(`${base}${API_ROUTES.listProjects}`, { headers: withToken });
			expect(await refusal(response)).toStrictEqual({ status: 403, reason: "host" });
			expect(calls).toStrictEqual([]);
		},
	);

	it.each([
		["a public address", "8.8.8.8"],
		["an IPv6 address", "2001:db8::1"],
		["no socket", null],
	])("refuses a peer with %s, even with the token", async (_what, peer) => {
		const { send, calls, withToken } = setup();
		const response = await send(`${NETWORK}${API_ROUTES.listProjects}`, {
			peer,
			headers: withToken,
		});
		expect(await refusal(response)).toStrictEqual({ status: 403, reason: "peer" });
		expect(calls).toStrictEqual([]);
	});

	it.each([
		"http://evil.example",
		LOOPBACK,
		`http://localhost:${PORT}`,
		`http://192.168.1.21:${PORT}`,
		`https://${HERE}:${PORT}`,
		"null",
	])("refuses the Origin %s on the network address, even with the token", async (origin) => {
		const { send, calls, withToken } = setup();
		const response = await send(`${NETWORK}${API_ROUTES.listProjects}`, {
			headers: { ...withToken, origin },
		});
		expect(await refusal(response)).toStrictEqual({ status: 403, reason: "origin" });
		expect(calls).toStrictEqual([]);
	});

	it("refuses the network address's Origin on 127.0.0.1", async () => {
		const { send, withToken } = setup();
		const response = await send(`${LOOPBACK}${API_ROUTES.listProjects}`, {
			peer: "127.0.0.1",
			headers: { ...withToken, origin: NETWORK },
		});
		expect(await refusal(response)).toStrictEqual({ status: 403, reason: "origin" });
	});

	it("follows the machine's addresses as they change, without a restart", async () => {
		const { send, withToken, addresses } = setup();
		const later = `http://10.0.0.7:${PORT}${API_ROUTES.listProjects}`;
		expect((await send(later, { headers: withToken })).status).toBe(403);
		addresses.push("10.0.0.7");
		expect((await send(later, { headers: withToken })).status).toBe(200);
	});

	it("lets a browser on another machine read and edit issues with no sign-in, as the local user (ADR 0023)", async () => {
		const { send, calls, fromPage } = setup();
		const page = await send(`${NETWORK}/projects/ATL`, { method: "GET" });
		expect(page.status).toBe(200);
		expect(page.headers.get("set-cookie")).toBeNull();
		const old = await send(`${NETWORK}/signin?code=${"y".repeat(43)}&to=%2Fprojects%2FATL`, {
			method: "GET",
		});
		expect([old.status, old.headers.get("location")]).toStrictEqual([303, "/projects/ATL"]);
		expect(old.headers.get("set-cookie")).toBeNull();

		const read = await send(`${NETWORK}${API_ROUTES.listIssues}`, {
			headers: fromPage(NETWORK),
			body: JSON.stringify({ scope: { cwd: "/", project: "ATL" } }),
		});
		expect(read.status).toBe(200);
		const edit = await send(`${NETWORK}${API_ROUTES.editIssue}`, {
			headers: fromPage(NETWORK),
			body: JSON.stringify({
				scope: { cwd: "/", project: "ATL" },
				ref: "ATL-1",
				title: "From the laptop",
				expected_revision: "sha256:abc",
				actor: "someone-else",
			}),
		});
		expect(edit.status).toBe(200);
		expect(calls.map(([name]) => name)).toStrictEqual(["listIssues", "editIssue"]);
		expect(calls.at(-1)).toMatchObject([
			"editIssue",
			{ title: "From the laptop", actor: "dana", via: "web" },
		]);
		const events = await send(`${NETWORK}${EVENTS_ROUTE}`, {
			method: "GET",
			headers: { "sec-fetch-site": "same-origin" },
		});
		expect(events.status).toBe(200);
		await events.body?.cancel().catch(() => undefined);
	});

	it.each([
		["a foreign Origin", { origin: "http://evil.example" }, 403, "origin"],
		["another machine's page", { origin: `http://${PEER}:${PORT}` }, 403, "origin"],
		["a cross-site Sec-Fetch-Site", { "sec-fetch-site": "cross-site" }, 403, "origin"],
		["a same-site Sec-Fetch-Site", { "sec-fetch-site": "same-site" }, 403, "origin"],
		["no Origin on a POST", { origin: "" }, 403, "origin"],
		["a form body", { "content-type": "application/x-www-form-urlencoded" }, 403, "origin"],
		["a wrong token", { authorization: "Bearer nope" }, 401, "token"],
	] as const)(
		"refuses a browser's call on the network address with %s",
		async (_what, extra, status, reason) => {
			const { send, calls, fromPage } = setup();
			const headers: Record<string, string> = { ...fromPage(NETWORK), ...extra };
			for (const [name, value] of Object.entries(headers)) if (value === "") delete headers[name];
			const response = await send(`${NETWORK}${API_ROUTES.editIssue}`, { headers });
			expect(await refusal(response)).toStrictEqual({ status, reason });
			expect(calls).toStrictEqual([]);
		},
	);

	it("refuses routes outside ADR 0020's list without the token, on the network address too", async () => {
		const { send, calls, fromPage, onStop, withToken } = setup();
		for (const path of [SERVICE_STOP_ROUTE, API_ROUTES.claimIssue, API_ROUTES.setHome]) {
			const response = await send(`${NETWORK}${path}`, { headers: fromPage(NETWORK) });
			expect(await refusal(response)).toStrictEqual({ status: 401, reason: "token" });
		}
		expect(calls).toStrictEqual([]);
		expect(onStop).not.toHaveBeenCalled();
		// The token still stops it, from this machine.
		const stop = await send(`${LOOPBACK}${SERVICE_STOP_ROUTE}`, {
			peer: "127.0.0.1",
			headers: withToken,
		});
		expect(stop.status).toBe(200);
		expect(onStop).toHaveBeenCalledOnce();
	});

	it("answers checkHealth to a page on this machine only; another peer's page is refused local_only (ADR 0034)", async () => {
		const { send, calls, fromPage, withToken } = setup();
		const body = JSON.stringify({ scope: { cwd: "/" } });
		const elsewhere = await send(`${NETWORK}${API_ROUTES.checkHealth}`, {
			headers: fromPage(NETWORK),
			body,
		});
		expect(await refusal(elsewhere)).toStrictEqual({ status: 403, reason: "local_only" });
		expect(calls).toStrictEqual([]);
		// The token reads it from anywhere the service answers, and a page on loopback without one.
		const token = await send(`${NETWORK}${API_ROUTES.checkHealth}`, { headers: withToken, body });
		expect(token.status).toBe(200);
		const here = await send(`${LOOPBACK}${API_ROUTES.checkHealth}`, {
			peer: "127.0.0.1",
			headers: fromPage(LOOPBACK),
			body,
		});
		expect(here.status).toBe(200);
		expect(calls.map(([name]) => name)).toStrictEqual(["checkHealth", "checkHealth"]);
	});

	it("answers home and workspace to a page on this machine only, and showSettings to any page (ADR 0034)", async () => {
		const shown = { settings: {}, entries: [], path: "/home/dana/.local/share/shipfr/config.json" };
		const { send, calls, fromPage, withToken } = setup({ values: { showSettings: shown } });
		for (const path of [API_ROUTES.home, API_ROUTES.workspace]) {
			const elsewhere = await send(`${NETWORK}${path}`, { headers: fromPage(NETWORK), body: "{}" });
			expect(await refusal(elsewhere), path).toStrictEqual({ status: 403, reason: "local_only" });
		}
		expect(calls).toStrictEqual([]);
		for (const path of [API_ROUTES.home, API_ROUTES.workspace]) {
			const here = await send(`${LOOPBACK}${path}`, {
				peer: "127.0.0.1",
				headers: fromPage(LOOPBACK),
				body: "{}",
			});
			expect(here.status, path).toBe(200);
		}
		// The limits and retention name no path: a page on the network reads them too, and never sets one.
		const settings = await send(`${NETWORK}${API_ROUTES.showSettings}`, {
			headers: fromPage(NETWORK),
			body: "{}",
		});
		expect(settings.status).toBe(200);
		// ...but not where they are kept: a page is told no path on this machine. A token call is.
		const read = (await settings.json()) as { value: Record<string, unknown> };
		expect(read.value).toStrictEqual({ settings: {}, entries: [] });
		const here = await send(`${LOOPBACK}${API_ROUTES.showSettings}`, {
			peer: "127.0.0.1",
			headers: fromPage(LOOPBACK),
			body: "{}",
		});
		expect(((await here.json()) as { value: Record<string, unknown> }).value).toStrictEqual({
			settings: {},
			entries: [],
		});
		const token = await send(`${NETWORK}${API_ROUTES.showSettings}`, {
			headers: withToken,
			body: "{}",
		});
		expect(((await token.json()) as { value: unknown }).value).toStrictEqual(shown);
		const set = await send(`${NETWORK}${API_ROUTES.setSettings}`, {
			headers: fromPage(NETWORK),
			body: JSON.stringify({ name: "limits.bulk_items", value: 5000 }),
		});
		expect(await refusal(set)).toStrictEqual({ status: 401, reason: "token" });
		expect(calls.map(([name]) => name)).toStrictEqual([
			"home",
			"workspace",
			"showSettings",
			"showSettings",
			"showSettings",
		]);
	});

	it("refuses a browser on a public peer, whatever it sends", async () => {
		const { send, calls, fromPage } = setup();
		for (const [url, method] of [
			[`${NETWORK}/`, "GET"],
			[`${NETWORK}${API_ROUTES.listIssues}`, "POST"],
			[`${NETWORK}${API_ROUTES.editIssue}`, "POST"],
		] as const) {
			const response = await send(url, { peer: "203.0.113.9", method, headers: fromPage(NETWORK) });
			expect(await refusal(response)).toStrictEqual({ status: 403, reason: "peer" });
		}
		expect(calls).toStrictEqual([]);
	});
});

// ADR 0034: a page adds a folder that holds a project, and mounts and unmounts docs, only from this machine's loopback,
// as the local user. A page anywhere else, this machine's own network address included, is refused with `local_only`.
describe("this machine's own browser routes (ADR 0034)", () => {
	const writes = [
		["addProject", { cwd: "/", path: "/home/dana/atlas", actor: "mallory" }],
		[
			"mountDocs",
			{
				scope: { cwd: "/", project: "ATL" },
				path: "docs",
				expected_revision: "sha256:abcdef012345",
				actor: "mallory",
			},
		],
		[
			"unmountDocs",
			{
				scope: { cwd: "/", project: "ATL" },
				key: "docs",
				expected_revision: "sha256:abcdef012345",
				actor: "mallory",
			},
		],
	] as const;

	it.each(writes)("runs %s from a page on loopback as the local user", async (method, body) => {
		const { send, calls, fromPage } = setup({ owner: true });
		const response = await send(`${LOOPBACK}${API_ROUTES[method]}`, {
			peer: "127.0.0.1",
			headers: fromPage(LOOPBACK),
			body: JSON.stringify(body),
		});
		expect(response.status).toBe(200);
		expect(calls).toStrictEqual([[method, { ...body, actor: "dana" }]]);
	});

	it.each(writes)(
		"refuses %s from a page on another machine, and on this machine's network address, with local_only",
		async (method, body) => {
			for (const peer of [PEER, HERE]) {
				const { send, calls, fromPage } = setup({ owner: true });
				const response = await send(`${NETWORK}${API_ROUTES[method]}`, {
					peer,
					headers: fromPage(NETWORK),
					body: JSON.stringify(body),
				});
				expect(response.status).toBe(403);
				const { error } = (await response.json()) as {
					error: { code: string; details: { reason: string }; hint: string };
				};
				expect(error.code).toBe("service.refused");
				expect(error.details.reason).toBe("local_only");
				expect(error.hint).toContain("shipfr ");
				expect(calls).toStrictEqual([]);
			}
		},
	);

	it("lets the token change mounts from anywhere the service answers, and add a folder from here only", async () => {
		const { send, calls, withToken } = setup();
		for (const [method, body] of writes) {
			const response = await send(`${NETWORK}${API_ROUTES[method]}`, {
				headers: withToken,
				body: JSON.stringify(body),
			});
			// A folder a program on another machine names isn't on this one (SHIP-515).
			if (method === "addProject") {
				expect(await refusal(response)).toEqual({ status: 403, reason: "local_only" });
			} else expect(response.status, method).toBe(200);
		}
		// A token call names its own actor.
		expect(calls.map(([method, input]) => [method, (input as { actor: string }).actor])).toEqual([
			["mountDocs", "mallory"],
			["unmountDocs", "mallory"],
		]);
	});

	it("never initialises a folder from a page", async () => {
		const { send, calls, fromPage } = setup({ owner: true });
		const response = await send(`${LOOPBACK}${API_ROUTES.addProject}`, {
			peer: "127.0.0.1",
			headers: fromPage(LOOPBACK),
			body: JSON.stringify({ cwd: "/", path: "/home/dana/new", init: { key: "NEW" } }),
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: {
				code: "invalid_input",
				details: { field: "init" },
				hint: "Initialise a folder with `shipfr project add --init`.",
			},
		});
		expect(calls).toStrictEqual([]);
	});

	it("tells a page whether it is on this machine's loopback in GET /v1/service", async () => {
		const { send, fromPage } = setup({ owner: true });
		const local = async (base: string, peer: string): Promise<unknown> => {
			const response = await send(`${base}${SERVICE_STATUS_ROUTE}`, {
				peer,
				method: "GET",
				headers: fromPage(base),
			});
			return ((await response.json()) as { value: ServiceStatus }).value.local;
		};
		expect(await local(LOOPBACK, "127.0.0.1")).toBe(true);
		expect(await local(NETWORK, PEER)).toBe(false);
		expect(await local(NETWORK, HERE)).toBe(false);
		// Off the network every peer is this machine's loopback.
		const off = setup({ network: false, owner: true });
		const response = await off.send(`${LOOPBACK}${SERVICE_STATUS_ROUTE}`, {
			peer: "127.0.0.1",
			method: "GET",
		});
		expect(((await response.json()) as { value: ServiceStatus }).value.local).toBe(true);
		// Without an owner check (a UID or account it can't tell) no page may, loopback or not.
		const windows = setup({ owner: false });
		expect(
			await (async () => {
				const answer = await windows.send(`${LOOPBACK}${SERVICE_STATUS_ROUTE}`, {
					peer: "127.0.0.1",
					method: "GET",
					headers: windows.fromPage(LOOPBACK),
				});
				return ((await answer.json()) as { value: ServiceStatus }).value.local;
			})(),
		).toBe(false);
	});

	it.each(writes)(
		"refuses %s from a loopback page with local_only where the owner check is unavailable",
		async (method, body) => {
			for (const network of [true, false]) {
				const { send, calls, fromPage } = setup({ network, owner: false });
				const response = await send(`${LOOPBACK}${API_ROUTES[method]}`, {
					peer: "127.0.0.1",
					headers: fromPage(LOOPBACK),
					body: JSON.stringify(body),
				});
				expect(response.status).toBe(403);
				expect(await response.json()).toMatchObject({
					error: { code: "service.refused", details: { reason: "local_only" } },
				});
				expect(calls).toStrictEqual([]);
			}
		},
	);

	it.each(writes)(
		"refuses %s from a page on another machine with local_only before reading a body that isn't JSON",
		async (method) => {
			const { send, calls, fromPage } = setup({ owner: true });
			const response = await send(`${NETWORK}${API_ROUTES[method]}`, {
				peer: PEER,
				headers: fromPage(NETWORK),
				body: "{not json",
			});
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({
				error: { code: "service.refused", details: { reason: "local_only" } },
			});
			expect(calls).toStrictEqual([]);
		},
	);

	it.each(["mountDocs", "unmountDocs"] as const)(
		"refuses a page's %s without the descriptor revision it read, and lets the token leave it out",
		async (method) => {
			const { send, calls, fromPage, withToken } = setup({ owner: true });
			const body = {
				scope: { cwd: "/", project: "ATL" },
				...(method === "mountDocs" ? { path: "docs" } : { key: "docs" }),
			};
			const page = await send(`${LOOPBACK}${API_ROUTES[method]}`, {
				peer: "127.0.0.1",
				headers: fromPage(LOOPBACK),
				body: JSON.stringify(body),
			});
			expect(page.status).toBe(400);
			expect(await page.json()).toMatchObject({
				error: { code: "invalid_input", details: { field: "expected_revision" } },
			});
			expect(calls).toStrictEqual([]);
			const token = await send(`${LOOPBACK}${API_ROUTES[method]}`, {
				peer: "127.0.0.1",
				headers: withToken,
				body: JSON.stringify(body),
			});
			expect(token.status).toBe(200);
		},
	);
});

describe("a page off loopback is told no place on this machine (ADR 0034, 2026-12-09)", () => {
	const projects = {
		projects: [
			{
				uid: "u1",
				key: "ATL",
				name: "Atlas",
				path: "/home/dana/dev/atlas",
				git: { common_dir: "/home/dana/dev/atlas/.git", home_branch: "refs/heads/main" },
				state: "missing",
				diagnostics: [
					{
						code: "project.missing",
						severity: "error",
						message: "No folder at /home/dana/dev/atlas.",
					},
				],
			},
		],
		home: { path: "/home/dana/ShipFR", source: "default" },
	};
	const blanked = {
		projects: [
			{
				uid: "u1",
				key: "ATL",
				name: "Atlas",
				path: "",
				git: { common_dir: "", home_branch: "refs/heads/main" },
				state: "missing",
				diagnostics: [
					{
						code: "project.missing",
						severity: "error",
						message: "No folder at a folder on the machine ShipFR runs on.",
					},
				],
			},
		],
		home: { path: "", source: "default" },
	};

	it("blanks a page's answer from another machine and from this machine's network address", async () => {
		const { send, fromPage } = setup({ values: { listProjects: projects } });
		for (const peer of [PEER, HERE]) {
			const response = await send(`${NETWORK}${API_ROUTES.listProjects}`, {
				peer,
				headers: fromPage(NETWORK),
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toStrictEqual({ ok: true, value: blanked, warnings: [] });
		}
	});

	it("answers a page on loopback, and a token call from anywhere, as before", async () => {
		const { send, fromPage, withToken } = setup({ values: { listProjects: projects } });
		const loopback = await send(`${LOOPBACK}${API_ROUTES.listProjects}`, {
			peer: "127.0.0.1",
			headers: fromPage(LOOPBACK),
		});
		expect(await loopback.json()).toStrictEqual({ ok: true, value: projects, warnings: [] });
		const token = await send(`${NETWORK}${API_ROUTES.listProjects}`, { headers: withToken });
		expect(await token.json()).toStrictEqual({ ok: true, value: projects, warnings: [] });
		// Off the network every peer is loopback: nothing is blanked.
		const off = setup({ network: false, values: { listProjects: projects } });
		const page = await off.send(`${LOOPBACK}${API_ROUTES.listProjects}`, {
			peer: "127.0.0.1",
			headers: off.fromPage(LOOPBACK),
		});
		expect(await page.json()).toStrictEqual({ ok: true, value: projects, warnings: [] });
	});

	it("tells a page off loopback no data folder in the status", async () => {
		const { send, fromPage, withToken } = setup();
		const page = await send(`${NETWORK}${SERVICE_STATUS_ROUTE}`, {
			method: "GET",
			headers: fromPage(NETWORK),
		});
		expect(await page.json()).toMatchObject({ ok: true, value: { data_folder: "", local: false } });
		const token = await send(`${NETWORK}${SERVICE_STATUS_ROUTE}`, {
			method: "GET",
			headers: withToken,
		});
		expect(await token.json()).toMatchObject({ ok: true, value: { data_folder: "/data" } });
		const loopback = await send(`${LOOPBACK}${SERVICE_STATUS_ROUTE}`, {
			peer: "127.0.0.1",
			method: "GET",
			headers: fromPage(LOOPBACK),
		});
		expect(await loopback.json()).toMatchObject({ ok: true, value: { data_folder: "/data" } });
	});

	it("blanks a page's failure off loopback", async () => {
		const { fromPage } = setup();
		const calls: string[] = [];
		const api = Object.fromEntries(
			Object.keys(API_ROUTES).map((name) => [
				name,
				async (): Promise<Outcome<unknown>> => {
					calls.push(name);
					return {
						ok: false,
						error: {
							code: "project.unavailable",
							message: "There is no .shipfr/project.md at /home/dana/dev/gone.",
							details: { path: "/home/dana/dev/gone" },
						},
					};
				},
			]),
		) as unknown as ShipfrApi;
		const served = createServiceApp({
			api,
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => undefined,
			network: { addresses: () => [HERE] },
		});
		const response = await served.request(
			`${NETWORK}${API_ROUTES.showProject}`,
			{
				method: "POST",
				headers: { "content-type": "application/json", ...fromPage(NETWORK) },
				body: JSON.stringify({ cwd: "/", project: "GON" }),
			},
			{ incoming: { socket: { remoteAddress: PEER } } },
		);
		const outcome = (await response.json()) as Outcome<unknown>;
		// Its words name only the place its details name, so the service asks for no other.
		expect(calls).toStrictEqual(["showProject"]);
		expect(outcome).toMatchObject({
			ok: false,
			error: {
				message: "There is no .shipfr/project.md at a folder on the machine ShipFR runs on.",
				details: { path: "" },
			},
		});
		expect(JSON.stringify(outcome)).not.toContain("/home/dana");
	});
	/** A service whose reads each warn in `said[method]`, and whose `listProjects` names `projects`. */
	const warning = (
		places: { dataFolder: string; home: string },
		said: Record<string, string>,
		projects: string[],
	) => {
		const { fromPage } = setup();
		const calls: string[] = [];
		const api = Object.fromEntries(
			Object.keys(API_ROUTES).map((name) => [
				name,
				async (): Promise<Outcome<unknown>> => {
					calls.push(name);
					if (name === "listProjects") {
						const listed = projects.map((path) => ({ path }));
						return { ok: true, value: { projects: listed }, warnings: [] };
					}
					const message = said[name] ?? "";
					return {
						ok: true,
						value: {},
						warnings: [{ code: "project.branch_switched", severity: "warning", message }],
					};
				},
			]),
		) as unknown as ShipfrApi;
		const served = createServiceApp({
			api,
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => undefined,
			network: { addresses: () => [HERE] },
			places,
		});
		const ask = async (method: "search" | "listIssues"): Promise<string | undefined> => {
			const response = await served.request(
				`${NETWORK}${API_ROUTES[method]}`,
				{
					method: "POST",
					headers: { "content-type": "application/json", ...fromPage(NETWORK) },
					body: JSON.stringify({
						scope: { cwd: "/" },
						...(method === "search" ? { query: "x" } : {}),
					}),
				},
				{ incoming: { socket: { remoteAddress: PEER } } },
			);
			const outcome = (await response.json()) as { warnings: { message: string }[] };
			return outcome.warnings[0]?.message;
		};
		return { ask, calls };
	};

	it.each([
		["POSIX", "/home/dana", "/home/dana/.local/share/shipfr", "/home/dana/My Projects/side atlas"],
		[
			"Windows",
			"C:\\Users\\Dana Smith",
			"C:\\Users\\Dana Smith\\AppData\\Local\\shipfr",
			"C:\\Users\\Dana Smith\\My Projects\\atlas",
		],
	])(
		"replaces a project's folder with spaces under the home whole, though the answer names it nowhere (%s)",
		async (_system, home, dataFolder, project) => {
			const { ask, calls } = warning(
				{ dataFolder, home },
				{ listIssues: `${project} is on spike, not its home branch main.` },
				[project],
			);
			// The home is a parent of the folder, never a name for it: the projects' places are asked for.
			expect(await ask("listIssues")).toBe(
				"a folder on the machine ShipFR runs on is on spike, not its home branch main.",
			);
			expect(calls).toStrictEqual(["listIssues", "listProjects"]);
		},
	);

	it("knows the data folder as a place, spaces and all, and asks for the projects' places only for another", async () => {
		const home = "C:\\Users\\Dana Smith";
		const dataFolder = `${home}\\AppData\\Local\\shipfr`;
		const { ask, calls } = warning(
			{ dataFolder, home },
			{
				listIssues: `The data folder ${dataFolder} can't be written.`,
				search: `The search index ${dataFolder}\\index.sqlite is damaged; ShipFR rebuilds it.`,
			},
			[],
		);
		expect(await ask("listIssues")).toBe(
			"The data folder a folder on the machine ShipFR runs on can't be written.",
		);
		expect(calls).toStrictEqual(["listIssues"]);
		expect(await ask("search")).toBe(
			"The search index a folder on the machine ShipFR runs on is damaged; ShipFR rebuilds it.",
		);
	});

	it("blanks an image's refusal and a thrown error off loopback, and not on loopback", async () => {
		const { fromPage } = setup();
		const api = Object.fromEntries(
			Object.keys(API_ROUTES).map((name) => [
				name,
				async (): Promise<never> => {
					throw new Error("EACCES: permission denied, open '/home/dana/My Projects/atlas/x.md'");
				},
			]),
		) as unknown as ShipfrApi;
		const images: ImageReader = {
			async readImage(): Promise<Outcome<ImageFile>> {
				return {
					ok: false,
					error: {
						code: "not_found.image",
						message: "There is no image at /home/dana/dev/atlas/docs/flow.png.",
						details: { path: "/home/dana/dev/atlas/docs/flow.png", reason: "missing" },
					},
				};
			},
		};
		const served = createServiceApp({
			api,
			images,
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => undefined,
			network: { addresses: () => [HERE] },
		});
		const ask = async (
			origin: string,
			peer: string,
			path: string,
			post: boolean,
		): Promise<string> => {
			const response = await served.request(
				`${origin}${path}`,
				post
					? {
							method: "POST",
							headers: { "content-type": "application/json", ...fromPage(origin) },
							body: "{}",
						}
					: { headers: fromPage(origin) },
				{ incoming: { socket: { remoteAddress: peer } } },
			);
			return await response.text();
		};
		const image = `${IMAGE_ROUTE}?project=ATL&src=docs%2Fflow.png`;
		const refused = await ask(NETWORK, PEER, image, false);
		expect(JSON.parse(refused)).toMatchObject({
			ok: false,
			error: {
				message: "There is no image at a folder on the machine ShipFR runs on.",
				details: { path: "" },
			},
		});
		const thrown = await ask(NETWORK, PEER, API_ROUTES.listProjects, true);
		expect(JSON.parse(thrown)).toMatchObject({ ok: false, error: { code: "internal" } });
		for (const text of [refused, thrown]) {
			expect(text).not.toContain("/home/dana");
			expect(text).not.toContain("Projects/atlas");
		}
		expect(await ask(LOOPBACK, "127.0.0.1", image, false)).toContain(
			"/home/dana/dev/atlas/docs/flow.png",
		);
	});
});
