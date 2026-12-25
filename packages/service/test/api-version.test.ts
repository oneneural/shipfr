import {
	API_ROUTES,
	API_VERSION,
	API_VERSION_HEADER,
	EVENTS_ROUTE,
	IMAGE_ROUTE,
	type Outcome,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ShipfrApi,
	WEB_KEY_ROUTE,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import { createServiceApp, type ServiceAppOptions } from "../src/index.ts";

// ADR 0035: every answer under /v1/ says the API version it was made by, and a program may ask for the version it was
// written for. One the service doesn't have is refused before the route runs; without the header nothing is checked.

const TOKEN = "s3cret-token";
const READ_TOKEN = "r3ad-only-token";
const PORT = 4321;
const BASE = `http://127.0.0.1:${PORT}`;

const status = (requests: number): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/data",
	pid: 42,
	address: BASE,
	version: "0.2.0-pre.1",
	// What the caller's status says is not what the route answers: the app says the API it serves.
	api_version: "0.0",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [],
	settings: { port: null, network: false },
	owner_check: "enforced",
});

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

function setup(more: Partial<ServiceAppOptions> = {}) {
	const calls: string[] = [];
	const api = Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [
			name,
			async () => {
				calls.push(name);
				return ok("done");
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
		...more,
	});
	const send = (
		path: string,
		{
			body,
			method = "POST",
			headers = {},
			url = BASE,
		}: { body?: unknown; method?: string; headers?: Record<string, string>; url?: string } = {},
	) =>
		app.request(`${url}${path}`, {
			method,
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers },
			...(body === undefined
				? {}
				: { body: typeof body === "string" ? body : JSON.stringify(body) }),
		});
	return { app, send, calls, begin };
}

const scope = { cwd: "/home/dana/dev/atlas" };

describe("the API version's constants", () => {
	it("are 1.3, a major and a minor, the major the path's, told in ShipFR-API-Version", () => {
		expect(API_VERSION).toBe("1.3");
		expect(API_VERSION).toMatch(/^\d+\.\d+$/);
		expect(API_VERSION_HEADER).toBe("ShipFR-API-Version");
		const major = API_VERSION.split(".")[0];
		for (const path of Object.values(API_ROUTES)) expect(path.startsWith(`/v${major}/`)).toBe(true);
	});
});

describe("every answer under /v1/ says the API version (AC-1)", () => {
	it("on a success, a method's refusal, a body not JSON and one that doesn't fit", async () => {
		const failing = setup();
		const answers = [
			await failing.send(API_ROUTES.listProjects, { body: {} }),
			await failing.send(API_ROUTES.showIssue, { body: { scope, ref: "ATL-1" } }),
			await failing.send(API_ROUTES.showIssue, { body: "{not json" }),
			await failing.send(API_ROUTES.showIssue, { body: { scope, ref: "ATL-1", nope: 1 } }),
		];
		expect(answers.map((a) => a.status)).toStrictEqual([200, 200, 400, 400]);
		for (const a of answers) expect(a.headers.get(API_VERSION_HEADER)).toBe("1.3");
	});

	it("on every refusal before the route: token, host, origin, a credential in the URL, the read token, the body's size", async () => {
		const { send, app } = setup({ requestBytes: 64 });
		const answers = [
			await send(API_ROUTES.listProjects, { body: {}, headers: { authorization: "Bearer no" } }),
			await send(API_ROUTES.listProjects, { body: {}, url: "http://evil.example:4321" }),
			await send(API_ROUTES.listProjects, {
				body: {},
				headers: { origin: "http://evil.example" },
			}),
			await send(`${API_ROUTES.listProjects}?token=x`, { body: {} }),
			await send(API_ROUTES.createIssue, {
				body: { scope, title: "T" },
				headers: { authorization: `Bearer ${READ_TOKEN}` },
			}),
			await send(SERVICE_STOP_ROUTE, {
				body: {},
				headers: { authorization: `Bearer ${READ_TOKEN}` },
			}),
			await send(API_ROUTES.createIssue, { body: { scope, title: "x".repeat(200) } }),
			// A page without the token, on a route that needs it.
			await app.request(`${BASE}${API_ROUTES.setHome}`, {
				method: "POST",
				headers: { origin: BASE, "content-type": "application/json" },
				body: "{}",
			}),
		];
		expect(answers.map((a) => a.status)).toStrictEqual([401, 403, 403, 401, 403, 403, 413, 401]);
		for (const a of answers) expect(a.headers.get(API_VERSION_HEADER)).toBe("1.3");
	});

	it("on a route not found, a thrown error, the status, the stop, the images, the web key and the event stream", async () => {
		const { send } = setup();
		const thrower = setup({
			api: new Proxy({} as ShipfrApi, {
				get: () => async () => {
					throw new Error("boom");
				},
			}),
		});
		const stream = await send(EVENTS_ROUTE, { method: "GET" });
		expect(stream.headers.get("content-type")).toMatch(/^text\/event-stream/);
		expect(stream.headers.get(API_VERSION_HEADER)).toBe("1.3");
		await stream.body?.cancel();
		const answers = [
			await send("/v1/deleteEverything", { body: {} }),
			await send("/v1", { method: "GET" }),
			await thrower.send(API_ROUTES.listProjects, { body: {} }),
			await send(SERVICE_STATUS_ROUTE, { method: "GET" }),
			await send(`${IMAGE_ROUTE}?project=ATL&src=a.png`, { method: "GET" }),
			await send(WEB_KEY_ROUTE, { method: "GET" }),
			await send(SERVICE_STOP_ROUTE, { body: {} }),
		];
		expect(answers.map((a) => a.status)).toStrictEqual([404, 404, 500, 200, 404, 404, 200]);
		for (const a of answers) expect(a.headers.get(API_VERSION_HEADER)).toBe("1.3");
	});

	it("but not on the web app's pages and files", async () => {
		const { app } = setup();
		for (const path of ["/", "/projects/ATL", "/signin?to=/projects"]) {
			const page = await app.request(`${BASE}${path}`);
			expect(page.status).toBeLessThan(400);
			expect(page.headers.get(API_VERSION_HEADER)).toBeNull();
		}
	});

	it("and GET /v1/service has api_version, whatever the status it was given says", async () => {
		const { send } = setup();
		const response = await send(SERVICE_STATUS_ROUTE, { method: "GET" });
		expect(await response.json()).toStrictEqual(
			ok({ ...status(0), api_version: "1.3", local: false }),
		);
	});
});

describe("a version asked for (AC-2)", () => {
	it.each([
		["the same version", "1.3"],
		["an older minor", "1.0"],
		["it with spaces round it", " 1.0 "],
		["a leading zero", "01.00"],
	])("answers %s as without the header", async (_name, asked) => {
		const { send, calls } = setup();
		const response = await send(API_ROUTES.listProjects, {
			body: {},
			headers: { [API_VERSION_HEADER]: asked },
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toStrictEqual(ok("done"));
		expect(calls).toStrictEqual(["listProjects"]);
	});

	it.each([
		["a newer minor", "1.4"],
		["a much newer minor", "1.99999999999999999999"],
		["a newer major", "2.0"],
		["an older major", "0.9"],
	])(
		"refuses %s with api.version_unsupported, 422, before the route runs",
		async (_name, asked) => {
			const { send, calls, begin } = setup();
			const response = await send(API_ROUTES.editIssue, {
				body: { scope, ref: "ATL-1", title: "T" },
				headers: { [API_VERSION_HEADER]: asked },
			});
			expect(response.status).toBe(422);
			expect(response.headers.get(API_VERSION_HEADER)).toBe("1.3");
			expect(await response.json()).toStrictEqual({
				ok: false,
				error: {
					code: "api.version_unsupported",
					message: `This program was written for ShipFR's API ${asked}, and this ShipFR serves API 1.3, so the service didn't run the request. Nothing was written.`,
					hint: "This program needs a newer ShipFR: upgrade it, or use the program's version for API 1.3.",
					details: { requested: asked, supported: "1.3" },
					category: "schema_unsupported",
				},
			});
			expect(calls).toStrictEqual([]);
			expect(begin).not.toHaveBeenCalled();
		},
	);

	it.each([
		["a major alone", "1"],
		["a patch too", "1.0.0"],
		["a v prefix", "v1.0"],
		["a word", "latest"],
		["a negative", "-1.0"],
		["a fraction", "1.0e1"],
		["two values", "1.0, 1.0"],
		["nothing", ""],
	])("refuses %s as invalid_input naming the header", async (_name, asked) => {
		const { send, calls, begin } = setup();
		const response = await send(API_ROUTES.listProjects, {
			body: {},
			headers: { [API_VERSION_HEADER]: asked },
		});
		expect(response.status).toBe(400);
		expect(response.headers.get(API_VERSION_HEADER)).toBe("1.3");
		expect(await response.json()).toMatchObject({
			ok: false,
			error: {
				code: "invalid_input",
				hint: "Send ShipFR-API-Version: 1.3, or leave the header out.",
				details: { field: "ShipFR-API-Version" },
			},
		});
		expect(calls).toStrictEqual([]);
		expect(begin).not.toHaveBeenCalled();
	});

	it("is read in any letter case", async () => {
		const { send } = setup();
		const response = await send(API_ROUTES.listProjects, {
			body: {},
			headers: { "shipfr-api-version": "1.7" },
		});
		expect(response.status).toBe(422);
	});

	it("is checked on the service's own routes and the event stream too", async () => {
		const { send } = setup();
		const asked = { [API_VERSION_HEADER]: "1.4" };
		const answers = [
			await send(SERVICE_STATUS_ROUTE, { method: "GET", headers: asked }),
			await send(EVENTS_ROUTE, { method: "GET", headers: asked }),
			await send(SERVICE_STOP_ROUTE, { body: {}, headers: asked }),
			await send(WEB_KEY_ROUTE, { method: "GET", headers: asked }),
		];
		expect(answers.map((a) => a.status)).toStrictEqual([422, 422, 422, 422]);
	});

	it("comes after the token, Host, Origin and URL checks: they refuse first", async () => {
		const { send, app } = setup();
		const asked = { [API_VERSION_HEADER]: "2.0" };
		const refusals = [
			await send(API_ROUTES.listProjects, {
				body: {},
				headers: { ...asked, authorization: "Bearer no" },
			}),
			await send(API_ROUTES.listProjects, {
				body: {},
				headers: asked,
				url: "http://evil.example:4321",
			}),
			await send(API_ROUTES.listProjects, {
				body: {},
				headers: { ...asked, origin: "http://evil.example" },
			}),
			await send(`${API_ROUTES.listProjects}?access_token=x`, { body: {}, headers: asked }),
			// A page asking for a route it may not call is told so, not about the version.
			await app.request(`${BASE}${API_ROUTES.setHome}`, {
				method: "POST",
				headers: { ...asked, origin: BASE, "content-type": "application/json" },
				body: "{}",
			}),
		];
		const codes = await Promise.all(
			refusals.map(async (r) => ((await r.json()) as { error: { code: string } }).error.code),
		);
		expect(codes).toStrictEqual(Array(refusals.length).fill("service.refused"));
	});

	it("comes before the read-only check, the body and its size", async () => {
		const { send, calls } = setup({ requestBytes: 64 });
		const asked = { [API_VERSION_HEADER]: "1.4" };
		const answers = [
			await send(API_ROUTES.createIssue, {
				body: { scope, title: "T" },
				headers: { ...asked, authorization: `Bearer ${READ_TOKEN}` },
			}),
			await send(SERVICE_STOP_ROUTE, {
				body: {},
				headers: { ...asked, authorization: `Bearer ${READ_TOKEN}` },
			}),
			await send(API_ROUTES.showIssue, { body: "{not json", headers: asked }),
			await send(API_ROUTES.showIssue, { body: { nope: 1 }, headers: asked }),
			await send(API_ROUTES.createIssue, {
				body: { scope, title: "x".repeat(200) },
				headers: asked,
			}),
		];
		const codes = await Promise.all(
			answers.map(async (r) => ((await r.json()) as { error: { code: string } }).error.code),
		);
		expect(codes).toStrictEqual(Array(answers.length).fill("api.version_unsupported"));
		expect(calls).toStrictEqual([]);
	});

	it("is answered for a page that sends it from the service's own origin", async () => {
		const { app, calls } = setup();
		const page = (asked: string) =>
			app.request(`${BASE}${API_ROUTES.listProjects}`, {
				method: "POST",
				headers: {
					origin: BASE,
					"content-type": "application/json",
					[API_VERSION_HEADER]: asked,
				},
				body: "{}",
			});
		expect((await page("1.3")).status).toBe(200);
		expect((await page("1.4")).status).toBe(422);
		expect(calls).toStrictEqual(["listProjects"]);
	});
});
