import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	API_ROUTES,
	EVENTS_ROUTE,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ShipfrApi,
} from "@shipfr/contracts";
import { afterAll, describe, expect, it, vi } from "vitest";
import { removeFolder } from "../../../test/temp.ts";
import { createEventLog, createServiceApp, createWebApp, loadWebApp } from "../src/index.ts";

const TOKEN = "s3cret-token";
const PORT = 4321;
const BASE = `http://127.0.0.1:${PORT}`;
/** The cookie ADR 0007's sign-in set; a browser may still send it, and it changes nothing now. */
const OLD_COOKIE = `shipfr_session_${PORT}=${"x".repeat(43)}`;

const status = (requests: number): ServiceStatus => ({
	running: true,
	stale: false,
	data_folder: "/data",
	pid: 42,
	address: BASE,
	version: "0.2.0-pre.1",
	api_version: "1.1",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [],
	settings: { port: null, network: false },
	owner_check: "enforced",
});

const root = mkdtempSync(join(tmpdir(), "shipfr-web-"));
mkdirSync(join(root, "assets"));
writeFileSync(join(root, "index.html"), '<!doctype html><div id="root"></div>');
writeFileSync(join(root, "assets", "index-1a2b.js"), "console.log(1)");
writeFileSync(join(root, "favicon-32.png"), "png");
writeFileSync(join(root, ".secret.html"), "no");
afterAll(() => removeFolder(root));

describe("the app of an installed package (SHIP-421)", () => {
	it("is held from the start: an upgrade that replaces or removes its files changes nothing it serves", async () => {
		const folder = mkdtempSync(join(tmpdir(), "shipfr-web-held-"));
		try {
			mkdirSync(join(folder, "assets"));
			writeFileSync(join(folder, "index.html"), "old");
			writeFileSync(join(folder, "assets", "index-old.js"), "old");
			writeFileSync(join(folder, ".secret.html"), "no");
			const held = await loadWebApp(folder);
			const live = createWebApp(folder);
			rmSync(join(folder, "assets", "index-old.js"));
			writeFileSync(join(folder, "assets", "index-new.js"), "new");
			writeFileSync(join(folder, "index.html"), "new");
			const text = async (file: ReturnType<typeof held.page>) => {
				const found = await file;
				return found === undefined ? undefined : Buffer.from(found.body).toString();
			};
			expect(await text(held.page())).toBe("old");
			expect(await text(live.page())).toBe("new");
			expect(await held.file("/assets/index-old.js")).toMatchObject({ immutable: true });
			expect(await text(held.file("/assets/index-new.js"))).toBeUndefined();
			expect(await text(held.file("/.secret.html"))).toBeUndefined();
			expect(await (await loadWebApp(join(folder, "none"))).page()).toBeUndefined();
		} finally {
			await removeFolder(folder);
		}
	});
});

function setup(user?: string) {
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
	const app = createServiceApp({
		api,
		token: TOKEN,
		port: () => PORT,
		status,
		onStop,
		events: createEventLog(),
		heartbeatMs: 60_000,
		web: createWebApp(root),
		...(user === undefined ? {} : { user }),
	});
	const request = (path: string, init: RequestInit = {}) => app.request(`${BASE}${path}`, init);
	/** A call from the app's own page: same origin, JSON, with no token and no cookie (ADR 0023). */
	const fromPage = (path: string, headers: Record<string, string> = {}) =>
		request(path, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
				...headers,
			},
			body: "{}",
		});
	return { app, request, fromPage, calls, inputs, onStop };
}

describe("old sign-in links (ADR 0023)", () => {
	it.each([
		["with a code", `?code=${"c".repeat(43)}&to=%2Fprojects%2FATL`, "/projects/ATL"],
		["with a made-up code", "?code=guess&to=%2Fprojects%2FATL", "/projects/ATL"],
		["without a code", "?to=%2Fprojects%2FATL", "/projects/ATL"],
		["bare", "", "/"],
	])("redirect to their page %s, setting no cookie", async (_name, query, location) => {
		const { request, calls } = setup();
		const response = await request(`/signin${query}`);
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(location);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(await response.text()).toBe("");
		expect(calls).toEqual([]);
	});

	it.each(["//evil.example/", "/\\evil.example", "https://evil.example/", "projects", "/ x"])(
		"redirect only to a path on the service, not %s",
		async (to) => {
			const response = await setup().request(`/signin?code=c&to=${encodeURIComponent(to)}`);
			expect(response.headers.get("location")).toBe("/");
		},
	);

	it("mint no code: the code route is gone, even for the token", async () => {
		const { request } = setup();
		const response = await request("/v1/web/code", {
			method: "POST",
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(404);
	});
});

describe("a browser's calls, with no token and no cookie (ADR 0023)", () => {
	it("reads with no cookie and no token from the app's own page, and an old cookie changes nothing", async () => {
		const { fromPage, calls } = setup();
		const response = await fromPage(API_ROUTES.listProjects);
		expect(response.status).toBe(200);
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(response.headers.get("access-control-allow-origin")).toBeNull();
		expect((await fromPage(API_ROUTES.listProjects, { cookie: OLD_COOKIE })).status).toBe(200);
		expect(calls).toEqual(["listProjects", "listProjects"]);
	});

	it.each([
		["a foreign Origin", { origin: "http://127.0.0.1:3000" }, "origin"],
		["another site's page", { origin: "https://evil.example" }, "origin"],
		["an opaque Origin", { origin: "null" }, "origin"],
		["a cross-site Sec-Fetch-Site", { "sec-fetch-site": "cross-site" }, "origin"],
		["another port on this host", { "sec-fetch-site": "same-site" }, "origin"],
		["a typed-in address", { "sec-fetch-site": "none" }, "origin"],
	])("refuses a call from %s with 403", async (_name, headers, reason) => {
		const { fromPage, calls } = setup();
		const response = await fromPage(API_ROUTES.listProjects, headers);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			error: { code: "service.refused", details: { reason } },
		});
		expect(calls).toEqual([]);
	});

	it("refuses a cross-site GET of the event stream, the status or an image", async () => {
		const { request } = setup();
		for (const path of [EVENTS_ROUTE, SERVICE_STATUS_ROUTE, "/v1/image?project=ATL&src=a.png"]) {
			const response = await request(path, { headers: { "sec-fetch-site": "cross-site" } });
			expect(response.status, path).toBe(403);
		}
	});

	it("refuses a POST with no Origin", async () => {
		const { request, calls } = setup();
		const response = await request(API_ROUTES.listProjects, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: { details: { reason: "origin" } } });
		expect(calls).toEqual([]);
	});

	it.each([
		`http://rebound.example:${PORT}`,
		`http://localhost.evil.example:${PORT}`,
		`http://127.0.0.1.nip.io:${PORT}`,
		`http://127.0.0.1:${PORT + 1}`,
	])("refuses a request for the host of %s (DNS rebinding), page and API", async (base) => {
		const { app, calls } = setup();
		const call = await app.request(`${base}${API_ROUTES.listProjects}`, {
			method: "POST",
			headers: { origin: base, "content-type": "application/json" },
			body: "{}",
		});
		expect(call.status).toBe(403);
		expect(await call.json()).toMatchObject({ error: { details: { reason: "host" } } });
		expect((await app.request(`${base}/`)).status).toBe(403);
		expect(calls).toEqual([]);
	});

	it("follows the event stream and reads the status with no cookie", async () => {
		const { request } = setup();
		const controller = new AbortController();
		const stream = await request(EVENTS_ROUTE, {
			headers: { "sec-fetch-site": "same-origin" },
			signal: controller.signal,
		});
		expect(stream.status).toBe(200);
		expect(stream.headers.get("content-type")).toContain("text/event-stream");
		controller.abort();
		await stream.body?.cancel().catch(() => undefined);
		const service = await request(SERVICE_STATUS_ROUTE);
		expect(service.status).toBe(200);
	});

	it("can't stop the service: that needs the token, which still can", async () => {
		const { fromPage, request, onStop } = setup();
		const refused = await fromPage(SERVICE_STOP_ROUTE);
		expect(refused.status).toBe(401);
		expect(await refused.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "token" } },
		});
		expect(onStop).not.toHaveBeenCalled();
		const stopped = await request(SERVICE_STOP_ROUTE, {
			method: "POST",
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		expect(stopped.status).toBe(200);
		expect(onStop).toHaveBeenCalledOnce();
	});

	it("searches and reads the index status, but can't rebuild the index (SHIP-13.3)", async () => {
		const { fromPage, calls } = setup();
		expect((await fromPage(API_ROUTES.search)).status).not.toBe(401);
		expect((await fromPage(API_ROUTES.indexStatus)).status).not.toBe(401);
		const rebuild = await fromPage(API_ROUTES.rebuildIndex);
		expect(rebuild.status).toBe(401);
		expect(calls).not.toContain("rebuildIndex");
	});

	it("reads ready work and executions for Home, but makes no write beyond ADR 0020's list (SHIP-299.4, SHIP-305.5, SHIP-301, ADR 0026, SHIP-330.7, ADR 0028, ADR 0029, ADR 0030)", async () => {
		const { request, fromPage, calls } = setup("dana");
		const read = (path: string) =>
			request(path, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: BASE,
					"sec-fetch-site": "same-origin",
				},
				body: JSON.stringify({ scope: { cwd: "/", project: "ATL" } }),
			});
		expect((await read(API_ROUTES.readyIssues)).status).toBe(200);
		expect((await read(API_ROUTES.listExecutions)).status).toBe(200);
		expect((await read(API_ROUTES.projectHome)).status).toBe(200);
		expect(calls).toEqual(["readyIssues", "listExecutions", "projectHome"]);
		const writes = [
			"createIssue",
			"editIssue",
			"bulkEditIssues",
			"rankIssue",
			"rankMilestone",
			"resetClaims",
			"createProject",
			"updateDoc",
			"appendDoc",
			"renameDoc",
			"archiveProject",
			"unarchiveProject",
			"reviewPlan",
			"addEvidence",
			"addGitLink",
			"answerRequest",
			"withdrawRequest",
			"createEpic",
			"editEpic",
			"createCycle",
			"editCycle",
			"moveUnfinished",
			"createRelease",
			"editRelease",
			"saveView",
			"editView",
			"removeView",
			"cancelExecution",
			"retryExecution",
			"ackControl",
			// ADR 0021: a comment, as the local user (SHIP-428).
			"addComment",
			// ADR 0034: from this machine's loopback, as the local user.
			"addProject",
			"mountDocs",
			"unmountDocs",
		];
		const refused = (Object.keys(API_ROUTES) as (keyof typeof API_ROUTES)[]).filter(
			(method) =>
				!/^(list|show|search|index|ready|home|workspace|issueContext|releaseNotes|releaseChangelog|checkHealth|projectHome)/.test(
					method,
				) && !writes.includes(method),
		);
		expect(refused).toEqual(
			expect.arrayContaining([
				"nextIssue",
				"startExecution",
				"claimIssue",
				"submitIssue",
				"unregisterProject",
				// A page answers or withdraws a request, but never asks one (ADR 0029).
				"askRequest",
			]),
		);
		for (const method of refused) {
			expect((await fromPage(API_ROUTES[method])).status, method).toBe(401);
		}
		expect(calls).toEqual(["readyIssues", "listExecutions", "projectHome"]);
	});

	it("reads an issue's context pack: always one to share, and never as a claim's holder (SHIP-419)", async () => {
		const { fromPage, request, inputs } = setup("dana");
		const ask = { scope: { cwd: "/", project: "ATL" }, ref: "ATL-42", budget_bytes: 4096 };
		const post = (body: unknown, headers: Record<string, string>) =>
			request(API_ROUTES.issueContext, {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body: JSON.stringify(body),
			});
		const page = { origin: BASE, "sec-fetch-site": "same-origin" };
		const holder = { token: "a".repeat(43), actor: "mallory", via: "web" };
		expect((await fromPage(API_ROUTES.issueContext)).status).not.toBe(401);
		expect((await post({ ...ask, holder }, page)).status).toBe(200);
		expect(inputs.at(-1)).toStrictEqual({ ...ask, share: "here" });
		// Whether it is one to share isn't the page's to say, nor a token call's, which gets the pack it always got.
		const token = { authorization: `Bearer ${TOKEN}` };
		for (const headers of [page, token]) {
			expect((await post({ ...ask, share: "here" }, headers)).status).toBe(400);
		}
		expect((await post({ ...ask, holder }, token)).status).toBe(200);
		expect(inputs.at(-1)).toStrictEqual({ ...ask, holder });
	});

	it("creates and edits a cycle, and moves its unfinished issues, as the local user, whatever actor the page sent (ADR 0031)", async () => {
		const page = { origin: BASE, "sec-fetch-site": "same-origin" };
		const named = setup("dana");
		for (const [route, input] of [
			[
				API_ROUTES.createCycle,
				{ scope: { cwd: "/" }, starts: "2026-12-01", ends: "2026-12-14", actor: "mallory" },
			],
			[
				API_ROUTES.editCycle,
				{ scope: { cwd: "/" }, ref: "cycle-1", title: "Launch", actor: "mallory" },
			],
			[API_ROUTES.moveUnfinished, { scope: { cwd: "/" }, ref: "cycle-1", actor: "mallory" }],
		] as const) {
			const sent = await named.request(route, {
				method: "POST",
				headers: { "content-type": "application/json", ...page },
				body: JSON.stringify(input),
			});
			expect(sent.status, route).toBe(200);
			expect(named.inputs.at(-1)).toStrictEqual({ ...input, actor: "dana" });
		}
		const unnamed = setup();
		const refused = await unnamed.request(API_ROUTES.moveUnfinished, {
			method: "POST",
			headers: { "content-type": "application/json", ...page },
			body: JSON.stringify({ scope: { cwd: "/" }, ref: "cycle-1" }),
		});
		expect(refused.status).not.toBe(200);
	});

	it("bulk-edits as the local user, whatever actor or holder the page sent (SHIP-337.9, ADR 0031)", async () => {
		const page = { origin: BASE, "sec-fetch-site": "same-origin" };
		const named = setup("dana");
		const input = {
			scope: { cwd: "/" },
			items: [{ ref: "ATL-1", expected_revision: "sha256:abc" }],
			change: { priority: "high" },
			actor: "mallory",
			holder: { token: "t".repeat(43), actor: "agent-x", via: "cli" },
		};
		const sent = await named.request(API_ROUTES.bulkEditIssues, {
			method: "POST",
			headers: { "content-type": "application/json", ...page },
			body: JSON.stringify(input),
		});
		expect(sent.status).toBe(200);
		const { holder: _holder, ...rest } = input;
		expect(named.inputs).toStrictEqual([{ ...rest, actor: "dana" }]);

		// A status change from a page is each reopen's `via: web`, whatever the page sent (ADR 0026).
		const moved = {
			scope: { cwd: "/" },
			items: [{ ref: "ATL-1", expected_revision: "sha256:abc" }],
			change: { status: "todo" },
			reopen: { via: "cli" },
		};
		const sentMove = await named.request(API_ROUTES.bulkEditIssues, {
			method: "POST",
			headers: { "content-type": "application/json", ...page },
			body: JSON.stringify(moved),
		});
		expect(sentMove.status).toBe(200);
		expect(named.inputs.at(-1)).toStrictEqual({ ...moved, reopen: { via: "web" }, actor: "dana" });

		// A service that can't name its user refuses a page's bulk edit, naming the terminal command.
		const unnamed = setup();
		const refused = await unnamed.request(API_ROUTES.bulkEditIssues, {
			method: "POST",
			headers: { "content-type": "application/json", ...page },
			body: JSON.stringify(input),
		});
		expect(refused.status).not.toBe(200);
		expect(JSON.stringify(await refused.json())).toContain("shipfr issue bulk");
		expect(unnamed.inputs).toStrictEqual([]);
	});

	it("creates and edits an epic as the local user, whatever actor the page sent, and refuses it with no user (ADR 0031)", async () => {
		const create = { scope: { cwd: "/" }, title: "Sign in", actor: "mallory" };
		const page = { origin: BASE, "sec-fetch-site": "same-origin" };
		const named = setup("dana");
		const sent = await named.request(API_ROUTES.createEpic, {
			method: "POST",
			headers: { "content-type": "application/json", ...page },
			body: JSON.stringify(create),
		});
		expect(sent.status).toBe(200);
		expect(named.inputs).toStrictEqual([{ ...create, actor: "dana" }]);
		const unnamed = setup();
		const refused = await unnamed.request(API_ROUTES.editEpic, {
			method: "POST",
			headers: { "content-type": "application/json", ...page },
			body: JSON.stringify({ scope: { cwd: "/" }, ref: "epic-1", status: "done" }),
		});
		expect(refused.status).not.toBe(200);
		expect(JSON.stringify(await refused.json())).toContain("shipfr epic edit");
		expect(unnamed.inputs).toStrictEqual([]);
	});

	it("edits as the local user the service runs as, whatever actor the page sent (SHIP-271.8)", async () => {
		const edit = {
			scope: { cwd: "/" },
			ref: "ATL-1",
			task_item: { line: 12, checked: true },
			actor: "mallory",
		};
		const send = (headers: Record<string, string>) =>
			context.request(API_ROUTES.editIssue, {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body: JSON.stringify(edit),
			});
		const context = setup("dana");
		expect((await send({ origin: BASE, "sec-fetch-site": "same-origin" })).status).toBe(200);
		// The token's callers name themselves: the CLI and MCP send their own actor.
		expect((await send({ authorization: `Bearer ${TOKEN}` })).status).toBe(200);
		// And a page's edit says it came from the web, for the activity log (SHIP-427).
		expect(context.inputs).toStrictEqual([{ ...edit, via: "web", actor: "dana" }, edit]);
		// With no local user known, the page's actor is dropped rather than believed.
		const unnamed = setup();
		await unnamed.request(API_ROUTES.editIssue, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: BASE,
			},
			body: JSON.stringify(edit),
		});
		const { actor: _actor, ...withoutActor } = edit;
		expect(unnamed.inputs).toStrictEqual([{ ...withoutActor, via: "web" }]);
	});

	it("takes a page's description, and no word from anyone on where an edit was made (SHIP-427)", async () => {
		const edit = {
			scope: { cwd: "/" },
			ref: "ATL-1",
			description: "Why.",
			expected_revision: "sha256:abc",
		};
		const context = setup("dana");
		const send = (headers: Record<string, string>, body: unknown) =>
			context.request(API_ROUTES.editIssue, {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body: JSON.stringify(body),
			});
		const page = { origin: BASE, "sec-fetch-site": "same-origin" };
		expect((await send(page, edit)).status).toBe(200);
		expect(context.inputs).toStrictEqual([{ ...edit, via: "web", actor: "dana" }]);
		expect((await send(page, { ...edit, via: "cli" })).status).toBe(400);
		expect((await send({ authorization: `Bearer ${TOKEN}` }, { ...edit, via: "web" })).status).toBe(
			400,
		);
		expect(context.inputs).toHaveLength(1);
	});

	it("calls only ADR 0020's list: the app's reads, issueContext, listComments, listReviews, listEvidence, listDocLinks, readyIssues, projectHome, listExecutions, showExecution and listActivity among them, createIssue, editIssue, rankIssue, rankMilestone, resetClaims, createProject, updateDoc, appendDoc, renameDoc, archiveProject, unarchiveProject, reviewPlan, addEvidence, listGitLinks, addGitLink, showRequest, listRequests, answerRequest, withdrawRequest, the epics' four, the cycles' five, the releases' four, the release notes and changelog and a person's cancel, retry and withdrawal of a control (SHIP-289.2, SHIP-289.3, SHIP-289.9, SHIP-299.3, SHIP-299.4, SHIP-300.5, SHIP-305.3, SHIP-305.5, SHIP-314.1, SHIP-301, SHIP-314.3, ADR 0026, SHIP-330.7, ADR 0028, SHIP-330.3, SHIP-330.6, SHIP-333.3, ADR 0031, ADR 0030, SHIP-347.1, SHIP-419)", async () => {
		const { fromPage, calls } = setup("dana");
		const allowed = [
			"listProjects",
			"showProject",
			"listIssues",
			"showIssue",
			// One to share, whatever the page asks (SHIP-419).
			"issueContext",
			"listComments",
			"listReviews",
			"listEvidence",
			"listMilestones",
			"showMilestone",
			"listDocs",
			"showDoc",
			"listDocLinks",
			"showImage",
			"search",
			"indexStatus",
			"showWorkflow",
			"listAgents",
			"listLiveClaims",
			"listEpics",
			"showEpic",
			"createEpic",
			"editEpic",
			"listCycles",
			"showCycle",
			"createCycle",
			"editCycle",
			"moveUnfinished",
			"listReleases",
			"showRelease",
			"createRelease",
			"editRelease",
			"releaseNotes",
			"releaseChangelog",
			"listViews",
			"showView",
			"saveView",
			"editView",
			"removeView",
			"readyIssues",
			"projectHome",
			"listExecutions",
			"showExecution",
			"listActivity",
			"createIssue",
			"editIssue",
			"bulkEditIssues",
			"rankIssue",
			"rankMilestone",
			"resetClaims",
			"createProject",
			"updateDoc",
			"appendDoc",
			"renameDoc",
			"archiveProject",
			"unarchiveProject",
			"reviewPlan",
			"addEvidence",
			"listGitLinks",
			"addGitLink",
			// A person comments on an issue, as the local user (SHIP-428).
			"addComment",
			"showRequest",
			"listRequests",
			"answerRequest",
			"withdrawRequest",
			"cancelExecution",
			"retryExecution",
			"ackControl",
			// ADR 0034: from this machine's loopback only, as the local user.
			"addProject",
			"mountDocs",
			"unmountDocs",
			// The board's health is read from this machine only (ADR 0034): another peer is refused, local_only.
			"checkHealth",
			// The settings screen's home and data folder, from this machine only, and its limits from any page (ADR 0034).
			"home",
			"workspace",
			"showSettings",
		] as const;
		// The writes to the user's folders and registry need the owner check too (ADR 0034): this service has none, as
		// on Windows, so a page is told the command instead.
		const ownersOnly: readonly string[] = ["addProject", "mountDocs", "unmountDocs"];
		for (const method of allowed) {
			const response = await fromPage(API_ROUTES[method]);
			if (ownersOnly.includes(method)) {
				expect(response.status, method).toBe(403);
				expect(await response.json(), method).toMatchObject({
					error: { code: "service.refused", details: { reason: "local_only" } },
				});
			} else {
				expect([401, 403], method).not.toContain(response.status);
			}
		}
		const others = (Object.keys(API_ROUTES) as (keyof typeof API_ROUTES)[]).filter(
			(method) => !(allowed as readonly string[]).includes(method),
		);
		expect(others).toEqual(
			expect.arrayContaining([
				// It archives and unarchives a project (SHIP-301), but never forgets one.
				"unregisterProject",
				"setHome",
				// It saves a document's source (SHIP-305.5), but never creates one.
				"createDoc",
				// Import stays on the CLI (ADR 0034, call 4-C left out).
				"importBacklog",
				"importFile",
				"detachCheckout",
				"checkImportBundle",
				"importBundle",
				"exportBundle",
				// Backups need the token: a page never makes or lists one (ADR 0032).
				"createBackup",
				"listBackups",
				"restoreBackup",
				// Diagnostics need the token: a page never collects them (ADR 0033).
				"collectDiagnostics",
				// Upgrading a project's format needs the token too (ADR 0032).
				"upgradeProject",
				"claimIssue",
				"releaseClaim",
				"revokeClaim",
				"renewClaim",
				// It reads ready work and executions for Home (SHIP-299.4), but never takes or works one.
				"nextIssue",
				"startExecution",
				"resumeExecution",
				"postProgress",
				"postHandoff",
				"submitIssue",
				// The inbox answers and withdraws requests (ADR 0029, SHIP-333.3), but only a token call asks one.
				"askRequest",
				// A page cancels, retries and withdraws controls (ADR 0030) and reads them on the attempt (showExecution);
				// a runner's list and one control's read stay token calls.
				"showControl",
				"listControls",
			]),
		);
		for (const method of others) {
			const response = await fromPage(API_ROUTES[method]);
			expect(response.status, method).toBe(401);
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
	])(
		"refuses a POST sent as %s with 403: another page could send it without a preflight",
		async (_name, headers) => {
			const { request, calls } = setup();
			const response = await request(API_ROUTES.listProjects, {
				method: "POST",
				headers: { origin: BASE, "sec-fetch-site": "same-origin", ...headers },
				body: "{}",
			});
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({
				error: { code: "service.refused", details: { reason: "origin" } },
			});
			expect(calls).toEqual([]);
		},
	);

	it("creates as the local user the service runs as, whatever actor the page sent (ADR 0020)", async () => {
		const { request, inputs } = setup("dana");
		const create = { scope: { cwd: "/" }, title: "Plan the trip", idempotency_key: "web-1" };
		await request(API_ROUTES.createIssue, {
			method: "POST",
			headers: { "content-type": "application/json", origin: BASE },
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
		const { request, inputs } = setup("dana");
		const edit = { scope: { cwd: "/" }, ref: "ATL-1", status: "done" };
		await request(API_ROUTES.editIssue, {
			method: "POST",
			headers: { "content-type": "application/json", origin: BASE },
			body: JSON.stringify({
				...edit,
				holder: { token: "x".repeat(43), actor: "ship-cl1", via: "cli" },
				override: { reason: "because" },
				reopen: { reason: "It broke again.", via: "terminal" },
			}),
		});
		// A move says it was made from the web, should it reopen the issue (ADR 0026), keeping the page's reason.
		expect(inputs).toStrictEqual([
			{ ...edit, actor: "dana", via: "web", reopen: { reason: "It broke again.", via: "web" } },
		]);
	});

	it("moves an issue in the order as the local user, dropping a claim holder the page sends (SHIP-289.3)", async () => {
		const { request, inputs } = setup("dana");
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
			headers: { "content-type": "application/json", origin: BASE },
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

	it("moves a milestone in the order as the local user, whatever actor the page sent (SHIP-347.1)", async () => {
		const { request, inputs } = setup("dana");
		const move = { scope: { cwd: "/", project: "ATL" }, ref: "m-11", to: "after", anchor: "m-7" };
		await request(API_ROUTES.rankMilestone, {
			method: "POST",
			headers: { "content-type": "application/json", origin: BASE },
			body: JSON.stringify({ ...move, actor: "mallory" }),
		});
		await request(API_ROUTES.rankMilestone, {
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
		const { request, inputs } = setup("dana");
		const reset = { scope: { cwd: "/", project: "ATL" } };
		const page = await request(API_ROUTES.resetClaims, {
			method: "POST",
			headers: { "content-type": "application/json", origin: BASE },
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
		const { request, calls } = setup();
		const response = await request(API_ROUTES.resetClaims, {
			method: "POST",
			headers: { "content-type": "application/json", origin: BASE },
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

	it("saves a document's source from the page as sent, named as the local user (SHIP-305.5, SHIP-314.3)", async () => {
		const { request, inputs } = setup("dana");
		const page = await request(API_ROUTES.updateDoc, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
			},
			body: JSON.stringify(save),
		});
		expect(page.status).toBe(200);
		expect(inputs).toStrictEqual([{ ...save, actor: "dana" }]);
	});

	it.each([
		["a wrong token", { authorization: "Bearer nope" }, 401],
		["a foreign Origin", { origin: "http://127.0.0.1:3000" }, 403],
		["another site's page", { "sec-fetch-site": "cross-site" }, 403],
		["no Origin", { origin: "" }, 403],
		["a form", { "content-type": "application/x-www-form-urlencoded" }, 403],
		["text/plain", { "content-type": "text/plain" }, 403],
	] as const)(
		"refuses a browser's updateDoc with %s, writing nothing (SHIP-305.5)",
		async (_name, headers, code) => {
			const { request, calls } = setup("dana");
			const sent: Record<string, string> = {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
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
		const { request, inputs } = setup("dana");
		const page = await request(API_ROUTES.createProject, {
			method: "POST",
			headers: {
				"content-type": "application/json",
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
		["a wrong token", { authorization: "Bearer nope" }, 401],
		["a foreign Origin", { origin: "http://127.0.0.1:3000" }, 403],
		["another site's page", { "sec-fetch-site": "cross-site" }, 403],
		["no Origin", { origin: "" }, 403],
		["a form", { "content-type": "application/x-www-form-urlencoded" }, 403],
		["text/plain", { "content-type": "text/plain" }, 403],
	] as const)(
		"refuses a browser's createProject with %s, creating nothing (SHIP-299.3)",
		async (_name, headers, code) => {
			const { request, calls } = setup("dana");
			const sent: Record<string, string> = {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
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
		const { request, calls } = setup();
		const response = await request(API_ROUTES.createProject, {
			method: "POST",
			headers: { "content-type": "application/json", origin: BASE },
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

	it("saves a document as the local user, whatever actor the page sent, for the activity log (SHIP-314.3)", async () => {
		const { request, inputs } = setup("dana");
		const save = {
			scope: { cwd: "/", project: "ATL" },
			path: "docs/a.md",
			expected_revision: "sha256:0123456789ab",
			body: "B\n",
		};
		const page = await request(API_ROUTES.updateDoc, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
			},
			body: JSON.stringify({ ...save, actor: "mallory" }),
		});
		expect(page.status).toBe(200);
		await request(API_ROUTES.updateDoc, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
			body: JSON.stringify({ ...save, actor: "ship-cl" }),
		});
		expect(inputs).toStrictEqual([
			{ ...save, actor: "dana" },
			{ ...save, actor: "ship-cl" },
		]);
	});

	it("appends under a heading as the local user, whatever actor the page sent (SHIP-330.7)", async () => {
		const { request, inputs } = setup("dana");
		const append = {
			scope: { cwd: "/", project: "ATL" },
			path: "docs/a.md",
			expected_revision: "sha256:0123456789ab",
			heading: "Notes",
			text: "More.\n",
		};
		const page = await request(API_ROUTES.appendDoc, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
			},
			body: JSON.stringify({ ...append, actor: "mallory" }),
		});
		expect(page.status).toBe(200);
		await request(API_ROUTES.appendDoc, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
			body: JSON.stringify({ ...append, actor: "ship-cl" }),
		});
		expect(inputs).toStrictEqual([
			{ ...append, actor: "dana" },
			{ ...append, actor: "ship-cl" },
		]);
	});

	it.each(["archiveProject", "unarchiveProject"] as const)(
		"calls %s as the local user, whatever actor the page sent (SHIP-301)",
		async (method) => {
			const { request, inputs } = setup("dana");
			const named = { cwd: "/", ref: "01a24420-a53e-7000-8000-000000000001" };
			const page = await request(API_ROUTES[method], {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: BASE,
					"sec-fetch-site": "same-origin",
				},
				body: JSON.stringify({ ...named, actor: "mallory" }),
			});
			expect(page.status).toBe(200);
			await request(API_ROUTES[method], {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
				body: JSON.stringify(named),
			});
			expect(inputs).toStrictEqual([{ ...named, actor: "dana" }, named]);
		},
	);

	it.each([
		["archiveProject", "who archived the project", "shipfr project archive"],
		["unarchiveProject", "who unarchived the project", "shipfr project unarchive"],
	] as const)(
		"refuses a browser's %s when the service can't name the local user, changing nothing (SHIP-301)",
		async (method, who, command) => {
			const { request, calls } = setup();
			const response = await request(API_ROUTES[method], {
				method: "POST",
				headers: { "content-type": "application/json", origin: BASE },
				body: JSON.stringify({ cwd: "/", ref: "ATL" }),
			});
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: {
					code: "invalid_input",
					message: expect.stringContaining(who),
					hint: expect.stringContaining(command),
				},
			});
			expect(calls).toEqual([]);
		},
	);

	it("never unregisters a project from a page: that needs the token (SHIP-301)", async () => {
		const { request, calls } = setup("dana");
		const response = await request(API_ROUTES.unregisterProject, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				origin: BASE,
				"sec-fetch-site": "same-origin",
			},
			body: JSON.stringify({ cwd: "/", ref: "ATL" }),
		});
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "token" } },
		});
		expect(calls).toEqual([]);
	});

	it("never judges a wrong token by the browser's rules: it is refused, from the page too", async () => {
		const { fromPage, calls } = setup();
		for (const authorization of ["Bearer nope", "Bearer", "Basic czNjcmV0LXRva2Vu", ""]) {
			const response = await fromPage(API_ROUTES.listProjects, { authorization });
			expect(response.status, authorization).toBe(401);
		}
		expect(calls).toEqual([]);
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

	it("serves its page to anyone on the host, with no sign-in, never cached", async () => {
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

describe("a review of the plan through the service (ADR 0026)", () => {
	const review = {
		scope: { cwd: "/", project: "ATL" },
		ref: "ATL-1",
		decision: "approved",
		plan_revision: `sha256:${"c".repeat(64)}`,
	};
	const post = (
		context: ReturnType<typeof setup>,
		body: unknown,
		headers: Record<string, string>,
	) =>
		context.request(API_ROUTES.reviewPlan, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	const page = { origin: BASE, "sec-fetch-site": "same-origin" };
	const token = { authorization: `Bearer ${TOKEN}` };

	it("makes a page's review the local user's, from the web, whatever author the page sent", async () => {
		const context = setup("dana");
		const sent = { ...review, author: { actor: "mallory", via: "terminal" } };
		expect((await post(context, sent, page)).status).toBe(200);
		expect((await post(context, review, page)).status).toBe(200);
		expect(context.inputs).toStrictEqual([
			{ ...review, author: { actor: "dana", via: "web" } },
			{ ...review, author: { actor: "dana", via: "web" } },
		]);
	});

	it("takes a token call only with the CLI's terminal mark: anything else is review.person_required, never run", async () => {
		const context = setup("dana");
		const marked = { ...review, author: { actor: "dana", via: "terminal" } };
		expect((await post(context, marked, token)).status).toBe(200);
		for (const body of [
			review,
			{ ...review, author: { actor: "ship-cl", via: "mcp claude-code" } },
			{ ...review, author: { actor: "dana", via: "cli" } },
			{ ...review, author: { actor: "dana", via: "web" } },
		]) {
			const response = await post(context, body, token);
			expect(response.status).toBe(422);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: { code: "review.person_required" },
			});
		}
		expect(context.calls).toStrictEqual(["reviewPlan"]);
		expect(context.inputs).toStrictEqual([marked]);
	});

	it("refuses a page's review when the service can't name the local user", async () => {
		const context = setup();
		const response = await post(context, review, page);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: { code: "invalid_input", hint: expect.stringContaining("shipfr issue approve") },
		});
		expect(context.calls).toStrictEqual([]);
	});
});

describe("a comment through the service (ADR 0021, SHIP-428)", () => {
	const comment = {
		scope: { cwd: "/", project: "ATL" },
		ref: "ATL-1",
		body: "Works on my phone.",
		idempotency_key: "web-1",
	};
	const post = (
		context: ReturnType<typeof setup>,
		body: unknown,
		headers: Record<string, string>,
	) =>
		context.request(API_ROUTES.addComment, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	const page = { origin: BASE, "sec-fetch-site": "same-origin" };
	const token = { authorization: `Bearer ${TOKEN}` };

	it("is the local user's, from the web, with no agent and no session, when a page writes it", async () => {
		const context = setup("dana");
		expect((await post(context, comment, page)).status).toBe(200);
		// A secret the person confirmed goes with it, as in every write of the page (ADR 0033).
		expect((await post(context, { ...comment, allow_secret: true }, page)).status).toBe(200);
		const author = { actor: "dana", via: "web" };
		expect(context.inputs).toStrictEqual([
			{ ...comment, author },
			{ ...comment, allow_secret: true, author },
		]);
	});

	it.each([
		["another person", { actor: "mallory", via: "web" }],
		["an agent", { actor: "claude-1", via: "mcp claude-code", agent: "claude-1" }],
		["the local user", { actor: "dana", via: "web" }],
		["nobody", null],
	])("refuses a page that names %s as the author, with nothing written", async (_who, author) => {
		const context = setup("dana");
		const response = await post(context, { ...comment, author }, page);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: "invalid_input", details: { field: "author" } },
		});
		expect(context.calls).toStrictEqual([]);
	});

	it("refuses a page's comment when the service can't name the local user", async () => {
		const context = setup();
		const response = await post(context, comment, page);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: { code: "invalid_input", hint: expect.stringContaining("shipfr issue comment") },
		});
		expect(context.calls).toStrictEqual([]);
	});

	it("takes a token call's author as sent, and refuses one that claims the web", async () => {
		const context = setup("dana");
		const sent = { ...comment, author: { actor: "ship-cl", via: "cli" } };
		expect((await post(context, sent, token)).status).toBe(200);
		const claimed = await post(
			context,
			{ ...comment, author: { actor: "dana", via: "web" } },
			token,
		);
		expect(claimed.status).toBe(400);
		expect(await claimed.json()).toMatchObject({
			error: { code: "invalid_input", details: { field: "author.via" } },
		});
		expect(context.inputs).toStrictEqual([sent]);
	});

	it.each([
		["another site's page", { origin: "https://evil.example", "sec-fetch-site": "cross-site" }],
		["another port's page", { origin: `http://127.0.0.1:${PORT + 1}` }],
		["a request without an origin", {}],
		["a form", { ...page, "content-type": "application/x-www-form-urlencoded" }],
	])("refuses %s before anything is read", async (_who, headers) => {
		const context = setup("dana");
		const response = await post(context, comment, headers as Record<string, string>);
		expect([401, 403]).toContain(response.status);
		expect(await response.json()).toMatchObject({ error: { code: "service.refused" } });
		expect(context.calls).toStrictEqual([]);
	});
});

describe("evidence through the service (ADR 0026)", () => {
	const evidence = {
		scope: { cwd: "/", project: "ATL" },
		ref: "ATL-1",
		criteria: ["AC-1"],
		outcome: "passed",
		source: "Opened the link signed out in Firefox",
	};
	const post = (
		context: ReturnType<typeof setup>,
		body: unknown,
		headers: Record<string, string>,
	) =>
		context.request(API_ROUTES.addEvidence, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	const page = { origin: BASE, "sec-fetch-site": "same-origin" };
	const token = { authorization: `Bearer ${TOKEN}` };

	it("makes a page's evidence the local user's observation, from the web, whatever author the page sent", async () => {
		const context = setup("dana");
		const sent = { ...evidence, author: { actor: "ci", via: "cli", agent: "ship-cl" } };
		expect((await post(context, sent, page)).status).toBe(200);
		expect((await post(context, evidence, page)).status).toBe(200);
		expect(context.inputs).toStrictEqual([
			{ ...evidence, author: { actor: "dana", via: "web" } },
			{ ...evidence, author: { actor: "dana", via: "web" } },
		]);
	});

	it("takes a token call with its own author, and never a provenance", async () => {
		const context = setup("dana");
		const ci = { ...evidence, author: { actor: "ci", via: "cli" } };
		expect((await post(context, ci, token)).status).toBe(200);
		const response = await post(context, { ...ci, provenance: "observed" }, token);
		expect(response.status).toBe(400);
		expect(context.inputs).toStrictEqual([ci]);
	});
});

describe("a Git link through the service (ADR 0028)", () => {
	const link = {
		scope: { cwd: "/", project: "ATL" },
		ref: "ATL-1",
		kind: "branch",
		branch: "atl-1-work",
		author: { actor: "web", via: "web" },
	};
	const post = (
		context: ReturnType<typeof setup>,
		body: unknown,
		headers: Record<string, string>,
	) =>
		context.request(API_ROUTES.addGitLink, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	const page = { origin: BASE, "sec-fetch-site": "same-origin" };
	const token = { authorization: `Bearer ${TOKEN}` };

	it("makes a page's link the local user's, from the web, and only as told, whatever the page sent", async () => {
		const context = setup("dana");
		const sent = {
			...link,
			checkout: true,
			base: "main",
			author: { actor: "mallory", via: "mcp", agent: "claude-1" },
		};
		expect((await post(context, sent, page)).status).toBe(200);
		expect(context.inputs).toStrictEqual([{ ...link, author: { actor: "dana", via: "web" } }]);
	});

	it("takes a token call's author as sent", async () => {
		const context = setup("dana");
		const sent = { ...link, author: { actor: "ship-cl", via: "cli" } };
		expect((await post(context, sent, token)).status).toBe(200);
		expect(context.inputs).toStrictEqual([sent]);
	});

	it("refuses a page's link when the service can't name the local user", async () => {
		const context = setup();
		const response = await post(context, link, page);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: { code: "invalid_input", hint: expect.stringContaining("shipfr issue link") },
		});
		expect(context.calls).toStrictEqual([]);
	});
});

describe("a request answered or withdrawn from a page (ADR 0029, SHIP-333.3)", () => {
	const answer = {
		scope: { cwd: "/", project: "ATL" },
		id: "ATL-1-q1",
		request_revision: `sha256:${"d".repeat(64)}`,
		option: "a",
	};
	const withdraw = {
		scope: { cwd: "/", project: "ATL" },
		id: "ATL-1-q1",
		request_revision: `sha256:${"d".repeat(64)}`,
		reason: "Settled in chat",
	};
	const post = (
		context: ReturnType<typeof setup>,
		route: string,
		body: unknown,
		headers: Record<string, string>,
	) =>
		context.request(route, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	const page = { origin: BASE, "sec-fetch-site": "same-origin" };
	const token = { authorization: `Bearer ${TOKEN}` };

	it("makes a page's answer and withdrawal the local user's, from the web, whatever author the page sent", async () => {
		const context = setup("dana");
		const sent = { ...answer, author: { actor: "mallory", via: "terminal", agent: "claude-1" } };
		expect((await post(context, API_ROUTES.answerRequest, sent, page)).status).toBe(200);
		expect((await post(context, API_ROUTES.answerRequest, answer, page)).status).toBe(200);
		expect((await post(context, API_ROUTES.withdrawRequest, withdraw, page)).status).toBe(200);
		expect(context.inputs).toStrictEqual([
			{ ...answer, author: { actor: "dana", via: "web" } },
			{ ...answer, author: { actor: "dana", via: "web" } },
			{ ...withdraw, author: { actor: "dana", via: "web" } },
		]);
	});

	it("refuses a page's answer that claims elicitation, and takes a token call's as the local user's from the form", async () => {
		const context = setup("dana");
		const elicited = {
			...answer,
			author: {
				actor: "claude-1",
				via: "elicitation claude-code",
				agent: "claude-1",
				session: "s-1",
			},
		};
		// A page's author is replaced by the service anyway; one that claims elicitation is refused outright.
		expect((await post(context, API_ROUTES.answerRequest, elicited, page)).status).toBe(400);
		expect(context.calls).toStrictEqual([]);
		// ShipFR's MCP server reports the person's form: the service's user, from that client, no agent or session.
		expect((await post(context, API_ROUTES.answerRequest, elicited, token)).status).toBe(200);
		expect(context.inputs).toStrictEqual([
			{ ...answer, author: { actor: "dana", via: "elicitation claude-code" } },
		]);
	});

	it("still refuses a token call that claims the web", async () => {
		const context = setup("dana");
		const response = await post(
			context,
			API_ROUTES.answerRequest,
			{ ...answer, author: { actor: "dana", via: "web" } },
			token,
		);
		expect(response.status).toBe(400);
		expect(context.calls).toStrictEqual([]);
	});

	it.each([
		["answerRequest", "shipfr request answer"],
		["withdrawRequest", "shipfr request withdraw"],
	] as const)(
		"refuses a page's %s when the service can't name the local user",
		async (method, command) => {
			const context = setup();
			const response = await post(
				context,
				API_ROUTES[method],
				method === "answerRequest" ? answer : withdraw,
				page,
			);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				error: { code: "invalid_input", hint: expect.stringContaining(command) },
			});
			expect(context.calls).toStrictEqual([]);
		},
	);
});

describe("a control asked or withdrawn from a page (ADR 0030, SHIP-335.6)", () => {
	const scope = { cwd: "/", project: "ATL" };
	const cancel = { scope, ref: "ATL-1-e1", reason: "Wrong branch" };
	const retry = { scope, ref: "ATL-1-e1" };
	const withdraw = { scope, id: "ATL-1-e1-c1", outcome: "withdrawn" };
	const post = (
		context: ReturnType<typeof setup>,
		route: string,
		body: unknown,
		headers: Record<string, string>,
	) =>
		context.request(route, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	const page = { origin: BASE, "sec-fetch-site": "same-origin" };
	const token = { authorization: `Bearer ${TOKEN}` };

	it("makes a page's cancel, retry and withdrawal the local user's, from the web, whatever author or runner it sent", async () => {
		const context = setup("dana");
		const sent = { ...cancel, author: { actor: "mallory", via: "mcp x", agent: "claude-1" } };
		expect((await post(context, API_ROUTES.cancelExecution, sent, page)).status).toBe(200);
		expect((await post(context, API_ROUTES.retryExecution, retry, page)).status).toBe(200);
		expect(
			(await post(context, API_ROUTES.ackControl, { ...withdraw, runner: "herdr" }, page)).status,
		).toBe(200);
		expect(context.inputs).toStrictEqual([
			{ ...cancel, author: { actor: "dana", via: "web" } },
			{ ...retry, author: { actor: "dana", via: "web" } },
			{ ...withdraw, author: { actor: "dana", via: "web" } },
		]);
	});

	it.each(["accepted", "refused"] as const)(
		"refuses a page's acknowledgement %s: only the runner answers",
		async (outcome) => {
			const context = setup("dana");
			const response = await post(
				context,
				API_ROUTES.ackControl,
				{ scope, id: "ATL-1-e1-c1", outcome, reason: "Busy" },
				page,
			);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				error: { code: "invalid_input", details: { field: "outcome" } },
			});
			expect(context.calls).toStrictEqual([]);
		},
	);

	it.each([
		["cancelExecution", cancel, "shipfr execution cancel"],
		["retryExecution", retry, "shipfr execution retry"],
		["ackControl", withdraw, "shipfr control ack --withdraw"],
	] as const)(
		"refuses a page's %s when the service can't name the local user",
		async (method, body, command) => {
			const context = setup();
			const response = await post(context, API_ROUTES[method], body, page);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				error: { code: "invalid_input", hint: expect.stringContaining(command) },
			});
			expect(context.calls).toStrictEqual([]);
		},
	);

	it("passes a token call's author as sent, and its accept", async () => {
		const context = setup("dana");
		const author = { actor: "claude-2", via: "mcp claude-code" };
		const accept = { scope, id: "ATL-1-e1-c1", outcome: "accepted", runner: "herdr", author };
		expect((await post(context, API_ROUTES.ackControl, accept, token)).status).toBe(200);
		expect(context.inputs).toStrictEqual([accept]);
	});
});

describe("the web app's files", () => {
	it("serves no file whose extension is a name every object inherits", async () => {
		const web = createWebApp(root);
		for (const name of ["x.constructor", "x.__proto__", "x.toString", "toString", "constructor"]) {
			writeFileSync(join(root, name), "no");
			writeFileSync(join(root, "assets", name), "no");
			expect(await web.file(`/${name}`), name).toBeUndefined();
			expect(await web.file(`/assets/${name}`), name).toBeUndefined();
		}
		expect((await web.file("/assets/index-1a2b.js"))?.type).toBe("text/javascript; charset=utf-8");
	});
});
