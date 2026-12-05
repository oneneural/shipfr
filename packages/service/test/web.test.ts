import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	API_ROUTES,
	EVENTS_ROUTE,
	type Outcome,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ShipfrApi,
	WEB_CODE_ROUTE,
	WEB_SIGN_IN_ROUTE,
	type WebCode,
} from "@shipfr/contracts";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
	createEventLog,
	createServiceApp,
	createWebApp,
	createWebSessions,
	sessionCookieName,
} from "../src/index.ts";

const TOKEN = "s3cret-token";
const PORT = 4321;
const BASE = `http://127.0.0.1:${PORT}`;
const COOKIE = sessionCookieName(PORT);

const status = (requests: number): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/data",
	pid: 42,
	address: BASE,
	version: "0.2.0-pre.1",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [],
	settings: { port: null, network: false },
});

const root = mkdtempSync(join(tmpdir(), "shipfr-web-"));
mkdirSync(join(root, "assets"));
writeFileSync(join(root, "index.html"), '<!doctype html><div id="root"></div>');
writeFileSync(join(root, "assets", "index-1a2b.js"), "console.log(1)");
writeFileSync(join(root, "favicon-32.png"), "png");
writeFileSync(join(root, ".secret.html"), "no");
afterAll(() => rmSync(root, { recursive: true, force: true }));

function setup(user?: string) {
	let clock = new Date("2026-11-30T10:00:00Z");
	const calls: string[] = [];
	const inputs: unknown[] = [];
	const api = Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [
			name,
			async (input: unknown) => {
				calls.push(name);
				inputs.push(input);
				return { ok: true, value: name, warnings: [] };
			},
		]),
	) as unknown as ShipfrApi;
	const onStop = vi.fn();
	const now = (): Date => clock;
	const app = createServiceApp({
		api,
		token: TOKEN,
		port: () => PORT,
		status,
		onStop,
		events: createEventLog(),
		heartbeatMs: 60_000,
		sessions: createWebSessions({ now }),
		web: createWebApp(root),
		...(user === undefined ? {} : { user }),
	});
	const request = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init);
	const mint = async (): Promise<WebCode> => {
		const response = await request(WEB_CODE_ROUTE, {
			method: "POST",
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
			body: "{}",
		});
		const outcome = (await response.json()) as Outcome<WebCode>;
		if (!outcome.ok) throw new Error(outcome.error.message);
		return outcome.value;
	};
	/** The cookie a sign-in answer sets, as a browser would send it back; undefined when it set none. */
	const signIn = async (url: string) => {
		const response = await app.request(url);
		const set = response.headers.get("set-cookie");
		return { response, set, cookie: set?.split(";")[0] };
	};
	/** A call from the app's own page: same origin, with the browser's cookie. */
	const fromPage = (
		path: string,
		cookie: string | undefined,
		headers: Record<string, string> = {},
	) =>
		request(path, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
				...(cookie === undefined ? {} : { cookie }),
				...headers,
			},
			body: "{}",
		});
	return {
		app,
		request,
		mint,
		signIn,
		fromPage,
		calls,
		inputs,
		onStop,
		advance: (ms: number) => {
			clock = new Date(clock.getTime() + ms);
		},
	};
}

describe("the browser's sign-in", () => {
	it("swaps a code once for an HttpOnly, SameSite=Strict cookie and redirects to a URL without it", async () => {
		const { mint, signIn, fromPage, calls } = setup();
		const { code, expires_at } = await mint();
		expect(expires_at).toBe("2026-11-30T10:01:00Z");
		const { response, set, cookie } = await signIn(
			`${BASE}${WEB_SIGN_IN_ROUTE}?code=${code}&to=%2Fprojects%2FATL`,
		);
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe("/projects/ATL");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(set).toMatch(
			new RegExp(`^${COOKIE}=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Strict$`),
		);
		expect(set).not.toContain(code);
		expect(set).not.toMatch(/Domain|Max-Age|Expires/i);
		expect(await response.text()).toBe("");

		const listed = await fromPage(API_ROUTES.listProjects, cookie);
		expect(listed.status).toBe(200);
		expect(calls).toEqual(["listProjects"]);
	});

	it("refuses the exact same URL replayed, as from the browser's history: no cookie, and the API stays shut", async () => {
		const { mint, signIn, fromPage } = setup();
		const { code } = await mint();
		const url = `${BASE}${WEB_SIGN_IN_ROUTE}?code=${code}&to=%2Fprojects%2FATL`;
		expect((await signIn(url)).cookie).toBeDefined();
		const replay = await signIn(url);
		expect(replay.response.status).toBe(303);
		expect(replay.response.headers.get("location")).toBe("/projects/ATL");
		expect(replay.set).toBeNull();
		expect((await fromPage(API_ROUTES.listProjects, undefined)).status).toBe(401);
	});

	it("refuses a code 60 s after it was minted, and takes one a moment before", async () => {
		const { mint, signIn, advance } = setup();
		const late = await mint();
		const early = await mint();
		advance(59_999);
		expect((await signIn(`${BASE}${WEB_SIGN_IN_ROUTE}?code=${early.code}`)).set).not.toBeNull();
		advance(1);
		const expired = await signIn(`${BASE}${WEB_SIGN_IN_ROUTE}?code=${late.code}`);
		expect(expired.response.status).toBe(303);
		expect(expired.response.headers.get("location")).toBe("/");
		expect(expired.set).toBeNull();
	});

	it("refuses an unknown or missing code", async () => {
		const { signIn } = setup();
		expect((await signIn(`${BASE}${WEB_SIGN_IN_ROUTE}?code=guess`)).set).toBeNull();
		expect((await signIn(`${BASE}${WEB_SIGN_IN_ROUTE}`)).set).toBeNull();
	});

	it.each(["//evil.example/", "/\\evil.example", "https://evil.example/", "projects", "/ x"])(
		"redirects only to a path on the service, not %s",
		async (to) => {
			const { mint, signIn } = setup();
			const { code } = await mint();
			const { response } = await signIn(
				`${BASE}${WEB_SIGN_IN_ROUTE}?code=${code}&to=${encodeURIComponent(to)}`,
			);
			expect(response.headers.get("location")).toBe("/");
		},
	);

	it("mints codes only for the token, never for a browser's cookie", async () => {
		const { mint, signIn, fromPage } = setup();
		const { cookie } = await signIn(`${BASE}${WEB_SIGN_IN_ROUTE}?code=${(await mint()).code}`);
		const response = await fromPage(WEB_CODE_ROUTE, cookie);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "token" } },
		});
	});
});

describe("a signed-in browser's calls", () => {
	async function signedIn(user?: string) {
		const context = setup(user);
		const { code } = await context.mint();
		const { cookie } = await context.signIn(`${BASE}${WEB_SIGN_IN_ROUTE}?code=${code}`);
		if (cookie === undefined) throw new Error("no cookie");
		return { ...context, cookie };
	}

	it("refuses an API call without the cookie with 401, telling the app it is signed out", async () => {
		const { fromPage, calls } = await signedIn();
		const response = await fromPage(API_ROUTES.listProjects, undefined);
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "token" } },
		});
		expect(calls).toEqual([]);
	});

	it("refuses a cookie this service didn't give", async () => {
		const { fromPage } = await signedIn();
		expect((await fromPage(API_ROUTES.listProjects, `${COOKIE}=forged`)).status).toBe(401);
		expect((await fromPage(API_ROUTES.listProjects, `shipfr_session_4322=x`)).status).toBe(401);
	});

	it.each([
		["a foreign Origin", { origin: "http://127.0.0.1:3000" }, "origin"],
		["another site's page", { "sec-fetch-site": "cross-site" }, "origin"],
		["another port on this host", { "sec-fetch-site": "same-site" }, "origin"],
	])("refuses the cookie from %s with 403", async (_name, headers, reason) => {
		const { fromPage, cookie, calls } = await signedIn();
		const response = await fromPage(API_ROUTES.listProjects, cookie, headers);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			error: { code: "service.refused", details: { reason } },
		});
		expect(calls).toEqual([]);
	});

	it("refuses a cookie POST with no Origin", async () => {
		const { request, cookie } = await signedIn();
		const response = await request(API_ROUTES.listProjects, {
			method: "POST",
			headers: { cookie, "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(403);
	});

	it("refuses a foreign Host even with the cookie", async () => {
		const { app, cookie } = await signedIn();
		const response = await app.request(`http://rebound.example:${PORT}${API_ROUTES.listProjects}`, {
			method: "POST",
			headers: { cookie, origin: BASE, "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: { details: { reason: "host" } } });
	});

	it("follows the event stream and reads the status with the cookie", async () => {
		const { request, cookie } = await signedIn();
		const controller = new AbortController();
		const stream = await request(EVENTS_ROUTE, {
			headers: { cookie, "sec-fetch-site": "same-origin" },
			signal: controller.signal,
		});
		expect(stream.status).toBe(200);
		expect(stream.headers.get("content-type")).toContain("text/event-stream");
		controller.abort();
		await stream.body?.cancel().catch(() => undefined);
		const service = await request(SERVICE_STATUS_ROUTE, { headers: { cookie } });
		expect(service.status).toBe(200);
	});

	it("can't stop the service", async () => {
		const { fromPage, cookie, onStop } = await signedIn();
		expect((await fromPage(SERVICE_STOP_ROUTE, cookie)).status).toBe(403);
		expect(onStop).not.toHaveBeenCalled();
	});

	it("searches and reads the index status, but can't rebuild the index (SHIP-13.3)", async () => {
		const { fromPage, cookie, calls } = await signedIn();
		expect((await fromPage(API_ROUTES.search, cookie)).status).not.toBe(403);
		expect((await fromPage(API_ROUTES.indexStatus, cookie)).status).not.toBe(403);
		const rebuild = await fromPage(API_ROUTES.rebuildIndex, cookie);
		expect(rebuild.status).toBe(403);
		expect(calls).not.toContain("rebuildIndex");
	});

	it("reads ready work and executions for Home, but makes no write beyond ADR 0020's six (SHIP-299.4, SHIP-305.5)", async () => {
		const { request, fromPage, cookie, calls } = await signedIn("dana");
		const read = (path: string) =>
			request(path, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: BASE,
					"sec-fetch-site": "same-origin",
					cookie: cookie ?? "",
				},
				body: JSON.stringify({ scope: { cwd: "/", project: "ATL" } }),
			});
		expect((await read(API_ROUTES.readyIssues)).status).toBe(200);
		expect((await read(API_ROUTES.listExecutions)).status).toBe(200);
		expect(calls).toEqual(["readyIssues", "listExecutions"]);
		const writes = [
			"createIssue",
			"editIssue",
			"rankIssue",
			"resetClaims",
			"createProject",
			"updateDoc",
		];
		const refused = (Object.keys(API_ROUTES) as (keyof typeof API_ROUTES)[]).filter(
			(method) =>
				!/^(list|show|search|index|ready|home|workspace|issueContext)/.test(method) &&
				!writes.includes(method),
		);
		expect(refused).toEqual(
			expect.arrayContaining(["nextIssue", "startExecution", "claimIssue", "submitIssue"]),
		);
		for (const method of refused) {
			expect((await fromPage(API_ROUTES[method], cookie)).status, method).toBe(403);
		}
		expect(calls).toEqual(["readyIssues", "listExecutions"]);
	});

	it("edits as the local user the service runs as, whatever actor the page sent (SHIP-271.8)", async () => {
		const edit = {
			scope: { cwd: "/" },
			ref: "ATL-1",
			task_item: { line: 12, checked: true },
			actor: "mallory",
		};
		const send = (cookie: string | undefined, headers: Record<string, string>) =>
			context.request(API_ROUTES.editIssue, {
				method: "POST",
				headers: { "content-type": "application/json", ...headers, ...(cookie ? { cookie } : {}) },
				body: JSON.stringify(edit),
			});
		const context = await signedIn("dana");
		expect(
			(await send(context.cookie, { origin: BASE, "sec-fetch-site": "same-origin" })).status,
		).toBe(200);
		// The token's callers name themselves: the CLI and MCP send their own actor.
		expect((await send(undefined, { authorization: `Bearer ${TOKEN}` })).status).toBe(200);
		expect(context.inputs).toStrictEqual([{ ...edit, actor: "dana" }, edit]);
		// With no local user known, the page's actor is dropped rather than believed.
		const unnamed = await signedIn();
		await unnamed.request(API_ROUTES.editIssue, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: unnamed.cookie,
				origin: BASE,
			},
			body: JSON.stringify(edit),
		});
		const { actor: _actor, ...withoutActor } = edit;
		expect(unnamed.inputs).toStrictEqual([withoutActor]);
	});

	it("calls only ADR 0020's list: the app's reads, listComments, readyIssues, listExecutions and showExecution among them, createIssue, editIssue, rankIssue, resetClaims, createProject and updateDoc (SHIP-289.2, SHIP-289.3, SHIP-289.9, SHIP-299.3, SHIP-299.4, SHIP-300.5, SHIP-305.3, SHIP-305.5, SHIP-314.1)", async () => {
		const { fromPage, cookie, calls } = await signedIn("dana");
		const allowed = [
			"listProjects",
			"showProject",
			"listIssues",
			"showIssue",
			"listComments",
			"listMilestones",
			"showMilestone",
			"listDocs",
			"showDoc",
			"showImage",
			"search",
			"indexStatus",
			"showWorkflow",
			"listAgents",
			"readyIssues",
			"listExecutions",
			"showExecution",
			"createIssue",
			"editIssue",
			"rankIssue",
			"resetClaims",
			"createProject",
			"updateDoc",
		] as const;
		for (const method of allowed) {
			expect((await fromPage(API_ROUTES[method], cookie)).status, method).not.toBe(403);
		}
		const others = (Object.keys(API_ROUTES) as (keyof typeof API_ROUTES)[]).filter(
			(method) => !(allowed as readonly string[]).includes(method),
		);
		expect(others).toEqual(
			expect.arrayContaining([
				"addProject",
				"setHome",
				"mountDocs",
				// It saves a document's source (SHIP-305.5), but never creates one.
				"createDoc",
				"unmountDocs",
				"importBacklog",
				"checkImportBundle",
				"importBundle",
				"exportBundle",
				"claimIssue",
				"releaseClaim",
				"revokeClaim",
				"renewClaim",
				// The browser reads comments but never writes one (ADR 0021, SHIP-300.5).
				"addComment",
				// It reads ready work and executions for Home (SHIP-299.4), but never takes or works one.
				"nextIssue",
				"startExecution",
				"resumeExecution",
				"postProgress",
				"postHandoff",
				"submitIssue",
			]),
		);
		for (const method of others) {
			const response = await fromPage(API_ROUTES[method], cookie);
			expect(response.status, method).toBe(403);
			expect(await response.json()).toMatchObject({
				error: { code: "service.refused", details: { reason: "token" } },
			});
		}
		expect(calls.filter((name) => !(allowed as readonly string[]).includes(name))).toEqual([]);
	});

	it("still lets the token call every method", async () => {
		const { request } = setup();
		for (const path of [API_ROUTES.addProject, API_ROUTES.claimIssue, API_ROUTES.mountDocs]) {
			const response = await request(path, {
				method: "POST",
				headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
				body: "{}",
			});
			// Past the checks: the body is judged by the method's schema.
			expect(await response.json()).toMatchObject({ error: { code: "invalid_input" } });
		}
	});

	it.each([
		["text/plain", { "content-type": "text/plain" }],
		["a form", { "content-type": "application/x-www-form-urlencoded" }],
		["no content type", { "content-type": "" }],
	])("refuses a cookie POST sent as %s with 403", async (_name, headers) => {
		const { request, cookie, calls } = await signedIn();
		const response = await request(API_ROUTES.listProjects, {
			method: "POST",
			headers: { origin: BASE, "sec-fetch-site": "same-origin", cookie, ...headers },
			body: "{}",
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "origin" } },
		});
		expect(calls).toEqual([]);
	});

	it("creates as the local user the service runs as, whatever actor the page sent (ADR 0020)", async () => {
		const { request, cookie, inputs } = await signedIn("dana");
		const create = { scope: { cwd: "/" }, title: "Plan the trip", idempotency_key: "web-1" };
		await request(API_ROUTES.createIssue, {
			method: "POST",
			headers: { "content-type": "application/json", cookie, origin: BASE },
			body: JSON.stringify({ ...create, actor: "mallory" }),
		});
		await request(API_ROUTES.createIssue, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
			body: JSON.stringify({ ...create, actor: "ship-cl" }),
		});
		expect(inputs).toStrictEqual([
			{ ...create, actor: "dana" },
			{ ...create, actor: "ship-cl" },
		]);
	});

	it("drops a claim holder and an override a page sends with an edit", async () => {
		const { request, cookie, inputs } = await signedIn("dana");
		const edit = { scope: { cwd: "/" }, ref: "ATL-1", status: "done" };
		await request(API_ROUTES.editIssue, {
			method: "POST",
			headers: { "content-type": "application/json", cookie, origin: BASE },
			body: JSON.stringify({
				...edit,
				holder: { token: "x".repeat(43), actor: "ship-cl1", via: "cli" },
				override: { reason: "because" },
			}),
		});
		expect(inputs).toStrictEqual([{ ...edit, actor: "dana" }]);
	});

	it("moves an issue in the order as the local user, dropping a claim holder the page sends (SHIP-289.3)", async () => {
		const { request, cookie, inputs } = await signedIn("dana");
		const move = {
			scope: { cwd: "/" },
			ref: "ATL-1",
			to: "before",
			anchor: "ATL-2",
			expected_revision: `sha256:${"a".repeat(64)}`,
			idempotency_key: "web-1",
		};
		await request(API_ROUTES.rankIssue, {
			method: "POST",
			headers: { "content-type": "application/json", cookie, origin: BASE },
			body: JSON.stringify({
				...move,
				holder: { token: "x".repeat(43), actor: "ship-cl1", via: "cli" },
				actor: "mallory",
			}),
		});
		await request(API_ROUTES.rankIssue, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
			body: JSON.stringify({ ...move, actor: "ship-cl" }),
		});
		expect(inputs).toStrictEqual([
			{ ...move, actor: "dana" },
			{ ...move, actor: "ship-cl" },
		]);
	});

	it("resets a project's claims as the local user, whatever actor the page sent (SHIP-289.9)", async () => {
		const { request, cookie, inputs } = await signedIn("dana");
		const reset = { scope: { cwd: "/", project: "ATL" } };
		const page = await request(API_ROUTES.resetClaims, {
			method: "POST",
			headers: { "content-type": "application/json", cookie, origin: BASE },
			body: JSON.stringify({ ...reset, actor: "mallory" }),
		});
		expect(page.status).toBe(200);
		await request(API_ROUTES.resetClaims, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
			body: JSON.stringify({ ...reset, actor: "ship-cl" }),
		});
		expect(inputs).toStrictEqual([
			{ ...reset, actor: "dana" },
			{ ...reset, actor: "ship-cl" },
		]);
	});

	it("refuses a browser's reset when the service can't name the local user, changing nothing (SHIP-289.9)", async () => {
		const { request, cookie, calls } = await signedIn();
		const response = await request(API_ROUTES.resetClaims, {
			method: "POST",
			headers: { "content-type": "application/json", cookie, origin: BASE },
			body: JSON.stringify({ scope: { cwd: "/", project: "ATL" }, actor: "mallory" }),
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: {
				code: "invalid_input",
				message: expect.stringContaining("who reset the claims"),
				hint: expect.stringContaining("shipfr project reset-claims"),
			},
		});
		expect(calls).toEqual([]);
	});

	const project = { key: "ATL", name: "Atlas", folder: "atlas" };

	const save = {
		scope: { cwd: "/", project: "ATL" },
		path: "docs/guide.md",
		expected_revision: `sha256:${"a".repeat(64)}`,
		source: "# Guide\n",
		idempotency_key: "web-1",
	};

	it("saves a document's source from the page as sent: updateDoc has no actor to replace (SHIP-305.5)", async () => {
		const { request, cookie, inputs } = await signedIn("dana");
		const page = await request(API_ROUTES.updateDoc, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie,
				origin: BASE,
				"sec-fetch-site": "same-origin",
			},
			body: JSON.stringify(save),
		});
		expect(page.status).toBe(200);
		expect(inputs).toStrictEqual([save]);
	});

	it.each([
		["no session", {}, 401],
		["a forged cookie", { cookie: `${COOKIE}=forged` }, 401],
		["a foreign Origin", { origin: "http://127.0.0.1:3000" }, 403],
		["another site's page", { "sec-fetch-site": "cross-site" }, 403],
		["no Origin", { origin: "" }, 403],
		["a form", { "content-type": "application/x-www-form-urlencoded" }, 403],
		["text/plain", { "content-type": "text/plain" }, 403],
	] as const)(
		"refuses a browser's updateDoc with %s, writing nothing (SHIP-305.5)",
		async (_name, headers, code) => {
			const { request, cookie, calls } = await signedIn("dana");
			const sent: Record<string, string> = {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
				...(code === 401 && !("cookie" in headers) ? {} : { cookie }),
				...headers,
			};
			for (const [name, value] of Object.entries(sent)) if (value === "") delete sent[name];
			const response = await request(API_ROUTES.updateDoc, {
				method: "POST",
				headers: sent,
				body: JSON.stringify(save),
			});
			expect(response.status).toBe(code);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: { code: "service.refused" },
			});
			expect(calls).toEqual([]);
		},
	);

	it("creates a project in the home as the local user, whatever actor the page sent (SHIP-299.3)", async () => {
		const { request, cookie, inputs } = await signedIn("dana");
		const page = await request(API_ROUTES.createProject, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie,
				origin: BASE,
				"sec-fetch-site": "same-origin",
			},
			body: JSON.stringify({ ...project, actor: "mallory" }),
		});
		expect(page.status).toBe(200);
		await request(API_ROUTES.createProject, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
			body: JSON.stringify({ ...project, actor: "ship-cl" }),
		});
		expect(inputs).toStrictEqual([
			{ ...project, actor: "dana" },
			{ ...project, actor: "ship-cl" },
		]);
	});

	it.each([
		["no session", {}, 401],
		["a forged cookie", { cookie: `${COOKIE}=forged` }, 401],
		["a foreign Origin", { origin: "http://127.0.0.1:3000" }, 403],
		["another site's page", { "sec-fetch-site": "cross-site" }, 403],
		["no Origin", { origin: "" }, 403],
		["a form", { "content-type": "application/x-www-form-urlencoded" }, 403],
		["text/plain", { "content-type": "text/plain" }, 403],
	] as const)(
		"refuses a browser's createProject with %s, creating nothing (SHIP-299.3)",
		async (_name, headers, code) => {
			const { request, cookie, calls } = await signedIn("dana");
			const sent: Record<string, string> = {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
				...(code === 401 && !("cookie" in headers) ? {} : { cookie }),
				...headers,
			};
			for (const [name, value] of Object.entries(sent)) if (value === "") delete sent[name];
			const response = await request(API_ROUTES.createProject, {
				method: "POST",
				headers: sent,
				body: JSON.stringify(project),
			});
			expect(response.status).toBe(code);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: { code: "service.refused" },
			});
			expect(calls).toEqual([]);
		},
	);

	it("refuses a browser's createProject when the service can't name the local user, creating nothing (SHIP-299.3)", async () => {
		const { request, cookie, calls } = await signedIn();
		const response = await request(API_ROUTES.createProject, {
			method: "POST",
			headers: { "content-type": "application/json", cookie, origin: BASE },
			body: JSON.stringify({ ...project, actor: "mallory" }),
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: {
				code: "invalid_input",
				message: expect.stringContaining("who created the project"),
				hint: expect.stringContaining("shipfr project create"),
			},
		});
		expect(calls).toEqual([]);
	});

	it("never lets the cookie stand in for a wrong token", async () => {
		const { fromPage, cookie } = await signedIn();
		const response = await fromPage(API_ROUTES.listProjects, cookie, {
			authorization: "Bearer nope",
		});
		expect(response.status).toBe(401);
	});
});

describe("the web app the service serves", () => {
	const security = (response: Response): void => {
		expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
		expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(response.headers.get("access-control-allow-origin")).toBeNull();
	};

	it("lets the page style inline, for diagrams, and keeps script, images, fonts and calls to its own origin", async () => {
		const { request } = setup();
		const policy = (await request("/")).headers.get("content-security-policy") ?? "";
		const directives = new Map(
			policy.split(";").map((part) => {
				const [name = "", ...sources] = part.trim().split(/\s+/);
				return [name, sources.join(" ")] as const;
			}),
		);
		expect(Object.fromEntries(directives)).toEqual({
			"default-src": "'self'",
			"script-src": "'self'",
			"style-src": "'self' 'unsafe-inline'",
			"img-src": "'self' data:",
			"font-src": "'self'",
			"connect-src": "'self'",
			"frame-ancestors": "'none'",
			"base-uri": "'none'",
			"form-action": "'none'",
		});
	});

	it("serves its page to anyone on the host, signed in or not, never cached", async () => {
		const { request } = setup();
		const response = await request("/");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.text()).toContain('<div id="root">');
		security(response);
	});

	it("serves the page for an app route, so a reload stays where it was", async () => {
		const response = await setup().request("/projects/ATL");
		expect(await response.text()).toContain('<div id="root">');
	});

	it("serves hashed assets as immutable, and files beside the page", async () => {
		const { request } = setup();
		const script = await request("/assets/index-1a2b.js");
		expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
		expect(script.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
		expect(await script.text()).toBe("console.log(1)");
		security(script);
		expect((await request("/favicon-32.png")).headers.get("content-type")).toBe("image/png");
	});

	it.each(["/.secret.html", "/assets/../index.html", "/%2e%2e/etc/passwd", "/assets/nope.js"])(
		"answers %s with the page, never a file outside the app",
		async (path) => {
			const response = await setup().request(path);
			expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
			expect(await response.text()).toBe('<!doctype html><div id="root"></div>');
		},
	);

	it("refuses a foreign Host for the page too", async () => {
		const { app } = setup();
		expect((await app.request(`http://rebound.example:${PORT}/`)).status).toBe(403);
	});

	it("says so when this shipfr has no web app built", async () => {
		const app = createServiceApp({
			api: {} as ShipfrApi,
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: () => undefined,
		});
		const response = await app.request(`${BASE}/`);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("no web app built");
	});

	it("keeps /v1/ for the API: an unknown route there is still a refused or 404 call", async () => {
		const { request } = setup();
		expect((await request("/v1/nope")).status).toBe(401);
		expect(
			(await request("/v1/nope", { headers: { authorization: `Bearer ${TOKEN}` } })).status,
		).toBe(404);
	});
});
