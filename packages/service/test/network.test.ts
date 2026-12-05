import {
	API_ROUTES,
	type Outcome,
	type ServiceStatus,
	type ShipfrApi,
	WEB_CODE_ROUTE,
	WEB_SIGN_IN_ROUTE,
	type WebCode,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import {
	createServiceApp,
	createWebSessions,
	isLocalPeer,
	isLoopbackPeer,
	sessionCookieName,
} from "../src/index.ts";

// ADR 0022: with the network setting on, the service also answers for this machine's own addresses on its port, from
// peers on this machine or a private network, and every other host, origin and peer is refused as before.

const TOKEN = "s3cret-token";
const PORT = 4321;
const LOOPBACK = `http://127.0.0.1:${PORT}`;
const HERE = "192.168.1.20";
const NETWORK = `http://${HERE}:${PORT}`;
const PEER = "192.168.1.30";
const COOKIE = sessionCookieName(PORT);

const status = (requests: number): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/data",
	pid: 42,
	address: LOOPBACK,
	version: "0.2.0-pre.1",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [NETWORK],
	settings: { port: PORT, network: true },
});

function setup(options: { network?: boolean; addresses?: string[] } = {}) {
	const calls: [string, unknown][] = [];
	const api = Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [
			name,
			async (input: unknown): Promise<Outcome<string>> => {
				calls.push([name, input]);
				return { ok: true, value: name, warnings: [] };
			},
		]),
	) as unknown as ShipfrApi;
	const addresses = options.addresses ?? [HERE];
	const app = createServiceApp({
		api,
		token: TOKEN,
		port: () => PORT,
		status,
		onStop: vi.fn(),
		sessions: createWebSessions({ now: () => new Date() }),
		user: "dana",
		...(options.network === false ? {} : { network: { addresses: () => addresses } }),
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
	return { app, send, calls, withToken, addresses };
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
		"refuses a request for 127.0.0.1 or localhost from %s, before sign-in or the web app",
		async (_what, peer, reason) => {
			const { send, calls, withToken } = setup();
			for (const base of [LOOPBACK, `http://localhost:${PORT}`]) {
				for (const [path, method, headers] of [
					[API_ROUTES.listProjects, "POST", withToken],
					[`${WEB_SIGN_IN_ROUTE}?code=${"y".repeat(43)}`, "GET", {}],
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

	it("signs a browser on another machine in with a one-time link, and shuts out anyone without it", async () => {
		const { send, calls, withToken } = setup();
		const fromPage = (cookie?: string) => ({
			origin: NETWORK,
			"sec-fetch-site": "same-origin",
			...(cookie === undefined ? {} : { cookie }),
		});

		// No cookie, a made-up cookie, a made-up code: refused, nothing called.
		expect((await send(`${NETWORK}${API_ROUTES.listIssues}`, { headers: fromPage() })).status).toBe(
			401,
		);
		expect(
			(
				await send(`${NETWORK}${API_ROUTES.listIssues}`, {
					headers: fromPage(`${COOKIE}=${"x".repeat(43)}`),
				})
			).status,
		).toBe(401);
		const guessed = await send(`${NETWORK}${WEB_SIGN_IN_ROUTE}?code=${"y".repeat(43)}`, {
			method: "GET",
		});
		expect(guessed.status).toBe(303);
		expect(guessed.headers.get("set-cookie")).toBeNull();
		// Only a token holder mints a code; a browser's cookie can't.
		expect((await send(`${NETWORK}${WEB_CODE_ROUTE}`, { headers: fromPage() })).status).toBe(401);

		// On the machine, `shipfr open` mints a code with the token.
		const minted = await send(`${LOOPBACK}${WEB_CODE_ROUTE}`, {
			peer: "127.0.0.1",
			headers: withToken,
		});
		const { code } = ((await minted.json()) as Outcome<WebCode> & { ok: true }).value;

		// The other machine opens the link at the network address.
		const signIn = await send(`${NETWORK}${WEB_SIGN_IN_ROUTE}?code=${code}&to=%2Fprojects%2FATL`, {
			method: "GET",
		});
		expect(signIn.status).toBe(303);
		expect(signIn.headers.get("location")).toBe("/projects/ATL");
		const set = signIn.headers.get("set-cookie") ?? "";
		expect(set).toMatch(
			new RegExp(`^${COOKIE}=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Strict$`),
		);
		const cookie = set.split(";")[0] as string;

		// It reads and edits issues with the cookie, as the local user.
		const read = await send(`${NETWORK}${API_ROUTES.listIssues}`, {
			headers: fromPage(cookie),
			body: JSON.stringify({ scope: { cwd: "/", project: "ATL" } }),
		});
		expect(read.status).toBe(200);
		const edit = await send(`${NETWORK}${API_ROUTES.editIssue}`, {
			headers: fromPage(cookie),
			body: JSON.stringify({
				scope: { cwd: "/", project: "ATL" },
				ref: "ATL-1",
				title: "From the laptop",
				expected_revision: "sha256:abc",
				actor: "someone-else",
			}),
		});
		expect(edit.status).toBe(200);
		expect(calls.at(-1)).toMatchObject(["editIssue", { title: "From the laptop", actor: "dana" }]);

		// The cookie still works only from the network address's own pages, and only for the browser's routes.
		const foreign = await send(`${NETWORK}${API_ROUTES.listIssues}`, {
			headers: { ...fromPage(cookie), origin: "http://evil.example" },
		});
		expect(await refusal(foreign)).toStrictEqual({ status: 403, reason: "origin" });
		const crossSite = await send(`${NETWORK}${API_ROUTES.listIssues}`, {
			headers: { ...fromPage(cookie), "sec-fetch-site": "cross-site" },
		});
		expect(crossSite.status).toBe(403);
		const tokenOnly = await send(`${NETWORK}${API_ROUTES.claimIssue}`, {
			headers: fromPage(cookie),
		});
		expect(tokenOnly.status).toBe(403);

		// The code worked once.
		const again = await send(`${NETWORK}${WEB_SIGN_IN_ROUTE}?code=${code}`, { method: "GET" });
		expect(again.headers.get("set-cookie")).toBeNull();
	});
});
