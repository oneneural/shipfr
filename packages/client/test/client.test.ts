import { createServer, type Server } from "node:net";
import { API_ROUTES, type Outcome, type ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { bindTestPort, DEAD_PORT } from "../../../test/ports.ts";
import { answerLost, closedUnanswered, createServiceClient, neverSent } from "../src/index.ts";

const ADDRESS = "http://127.0.0.1:4321";

interface Sent {
	readonly url: string;
	readonly method: string;
	readonly headers: Record<string, string>;
	readonly body: unknown;
}

function fakeFetch(respond: (sent: Sent) => Response | Promise<Response>) {
	const sent: Sent[] = [];
	const fetch = (async (url: string, init: RequestInit) => {
		const request: Sent = {
			url,
			method: init.method ?? "GET",
			headers: init.headers as Record<string, string>,
			body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
		};
		sent.push(request);
		return respond(request);
	}) as unknown as typeof globalThis.fetch;
	return { fetch, sent };
}

const json = (value: unknown, status = 200): Response =>
	new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const ok: Outcome<string> = { ok: true, value: "v", warnings: [] };

const HOLDER = { token: "t".repeat(43), actor: "ship-cl", via: "cli" };

const inputs: { [K in keyof ShipfrApi]: Parameters<ShipfrApi[K]> } = {
	addProject: [{ cwd: "/a", init: { key: "ATL" } }],
	relocateProject: [{ cwd: "/a" }],
	detachCheckout: [{ cwd: "/a" }],
	archiveProject: [{ cwd: "/a", ref: "ATL" }],
	unarchiveProject: [{ cwd: "/a", ref: "ATL" }],
	unregisterProject: [{ cwd: "/a", ref: "ATL" }],
	createProject: [{ key: "ATL", name: "Atlas", folder: "atlas", description: "d" }],
	home: [],
	setHome: [{ cwd: "/a", path: "home" }],
	listProjects: [],
	showProject: [{ cwd: "/a" }],
	workspace: [],
	listIssues: [{ scope: { cwd: "/a" } }],
	readyIssues: [{ scope: { cwd: "/a" }, limit: 5, cursor: "c" }],
	projectHome: [{ scope: { cwd: "/a" } }],
	nextIssue: [{ scope: { cwd: "/a" }, claim: true, holder: HOLDER, idempotency_key: "k-1" }],
	showIssue: [{ scope: { cwd: "/a" }, ref: "ATL-1" }],
	issueContext: [{ scope: { cwd: "/a" }, ref: "ATL-1", budget_bytes: 2048, format: "json" }],
	editIssue: [{ scope: { cwd: "/a" }, ref: "ATL-1", priority: null }],
	createIssue: [{ scope: { cwd: "/a" }, title: "T" }],
	addComment: [
		{
			scope: { cwd: "/a" },
			ref: "ATL-1",
			body: "Looks good.",
			author: { actor: "dana", via: "cli" },
		},
	],
	listComments: [{ scope: { cwd: "/a" }, ref: "ATL-1" }],
	addGitLink: [
		{
			scope: { cwd: "/a" },
			ref: "ATL-1",
			kind: "branch",
			branch: "atl-1",
			author: { actor: "dana", via: "cli" },
		},
	],
	listGitLinks: [{ scope: { cwd: "/a" }, ref: "ATL-1" }],
	reviewPlan: [
		{
			scope: { cwd: "/a" },
			ref: "ATL-1",
			decision: "approved",
			plan_revision: `sha256:${"b".repeat(64)}`,
			author: { actor: "dana", via: "terminal" },
		},
	],
	listReviews: [{ scope: { cwd: "/a" }, ref: "ATL-1" }],
	addEvidence: [
		{
			scope: { cwd: "/a" },
			ref: "ATL-1",
			criteria: ["AC-1"],
			outcome: "passed",
			source: "pnpm test",
			author: { actor: "ci", via: "cli" },
		},
	],
	listEvidence: [{ scope: { cwd: "/a" }, ref: "ATL-1" }],
	askRequest: [
		{
			scope: { cwd: "/a" },
			ref: "ATL-1",
			kind: "question",
			title: "Which port?",
			author: { actor: "ship-cl", via: "cli" },
		},
	],
	showRequest: [{ scope: { cwd: "/a" }, id: "ATL-1-q1" }],
	listRequests: [{ scope: { cwd: "/a" }, state: ["pending"] }],
	answerRequest: [
		{
			scope: { cwd: "/a" },
			id: "ATL-1-q1",
			request_revision: `sha256:${"b".repeat(64)}`,
			body: "4660.",
			author: { actor: "dana", via: "terminal" },
		},
	],
	withdrawRequest: [
		{ scope: { cwd: "/a" }, id: "ATL-1-q1", request_revision: `sha256:${"b".repeat(64)}` },
	],
	cancelExecution: [
		{
			scope: { cwd: "/a" },
			ref: "ATL-1-e1",
			reason: "Stop.",
			author: { actor: "dana", via: "cli" },
		},
	],
	retryExecution: [{ scope: { cwd: "/a" }, ref: "ATL-1", author: { actor: "dana", via: "cli" } }],
	showControl: [{ scope: { cwd: "/a" }, id: "ATL-1-e1-c1" }],
	listControls: [{ scope: { cwd: "/a" }, issue: "ATL-1", state: ["pending"] }],
	ackControl: [
		{
			scope: { cwd: "/a" },
			id: "ATL-1-e1-c1",
			outcome: "accepted",
			runner: "herdr",
			author: { actor: "herdr", via: "cli" },
		},
	],
	listMilestones: [{ scope: { cwd: "/a" } }],
	showMilestone: [{ scope: { cwd: "/a" }, ref: "m-1" }],
	createMilestone: [{ scope: { cwd: "/a" }, title: "Launch", due: "2026-12-20" }],
	editMilestone: [{ scope: { cwd: "/a" }, ref: "m-1", status: "done", due: null }],
	rankMilestone: [{ scope: { cwd: "/a" }, ref: "m-2", to: "before", anchor: "m-1" }],
	listEpics: [{ scope: { cwd: "/a" } }],
	showEpic: [{ scope: { cwd: "/a" }, ref: "epic-1" }],
	createEpic: [{ scope: { cwd: "/a" }, title: "Sign in", due: "2027-01-15" }],
	editEpic: [{ scope: { cwd: "/a" }, ref: "epic-1", status: "canceled", due: null }],
	listCycles: [{ scope: { cwd: "/a" } }],
	showCycle: [{ scope: { cwd: "/a" }, ref: "current" }],
	createCycle: [
		{ scope: { cwd: "/a" }, starts: "2026-12-07", ends: "2026-12-20", title: "Sprint 1" },
	],
	editCycle: [{ scope: { cwd: "/a" }, ref: "cycle-1", title: null, ends: "2026-12-21" }],
	moveUnfinished: [{ scope: { cwd: "/a" }, ref: "cycle-1", to: "next", dry_run: true }],
	bulkEditIssues: [
		{
			scope: { cwd: "/a" },
			items: [{ ref: "ATL-1", project: "ATL", expected_revision: "sha256:abc" }],
			change: { priority: "high", add_labels: ["web"] },
			idempotency_key: "k-bulk",
		},
	],
	listReleases: [{ scope: { cwd: "/a" } }],
	showRelease: [{ scope: { cwd: "/a" }, ref: "0.12.0" }],
	createRelease: [{ scope: { cwd: "/a" }, version: "0.12.0", due: "2026-12-20" }],
	editRelease: [{ scope: { cwd: "/a" }, ref: "0.12.0", status: "released", leave_out: true }],
	releaseNotes: [{ scope: { cwd: "/a" }, ref: "0.12.0" }],
	releaseChangelog: [{ scope: { cwd: "/a" } }],
	listViews: [{ scope: { cwd: "/a" } }],
	showView: [{ scope: { cwd: "/a" }, ref: "view-1" }],
	saveView: [{ scope: { cwd: "/a" }, name: "Bugs", query: { type: ["bug"] }, layout: "list" }],
	editView: [{ scope: { cwd: "/a" }, ref: "view-1", query: { status: ["todo"] } }],
	removeView: [{ scope: { cwd: "/a" }, ref: "view-1", expected_revision: "sha256:abc" }],
	claimIssue: [{ scope: { cwd: "/a" }, ref: "ATL-1", holder: HOLDER, lease_minutes: 30 }],
	renewClaim: [{ scope: { cwd: "/a" }, ref: "ATL-1", holder: HOLDER }],
	releaseClaim: [{ scope: { cwd: "/a" }, ref: "ATL-1", holder: HOLDER }],
	revokeClaim: [{ scope: { cwd: "/a" }, ref: "ATL-1", actor: "dana" }],
	resetClaims: [{ scope: { cwd: "/a" }, actor: "dana" }],
	listDocs: [{ scope: { cwd: "/a" }, mount: "docs" }],
	showDoc: [{ scope: { cwd: "/a" }, path: "docs/a.md" }],
	listDocLinks: [{ scope: { cwd: "/a" }, problems: true }],
	showImage: [{ scope: { cwd: "/a" }, src: "img/a.png", document: "docs/a.md" }],
	createDoc: [{ scope: { cwd: "/a" }, path: "docs/new.md", body: "# New\n" }],
	updateDoc: [
		{ scope: { cwd: "/a" }, path: "decision-1", expected_revision: "sha256:abc", status: null },
	],
	appendDoc: [
		{
			scope: { cwd: "/a" },
			path: "docs/guide.md",
			expected_revision: "sha256:abc",
			heading: "## Notes",
			heading_line: 9,
			text: "More.\n",
		},
	],
	renameDoc: [
		{ scope: { cwd: "/a" }, from: "docs/a.md", to: "docs/b.md", plan: `sha256:${"a".repeat(64)}` },
	],
	mountDocs: [{ scope: { cwd: "/a" }, path: "docs", exclude: ["drafts"] }],
	unmountDocs: [{ scope: { cwd: "/a" }, key: "docs" }],
	search: [{ scope: { cwd: "/a" }, query: "import", all: true, limit: 5, offset: 10 }],
	indexStatus: [{ scope: { cwd: "/a" } }],
	rebuildIndex: [{ scope: { cwd: "/a", project: "ATL" } }],
	showWorkflow: [{ scope: { cwd: "/a" } }],
	useWorkflow: [{ scope: { cwd: "/a" }, workflow: "software", map: { todo: "ready" } }],
	validateWorkflow: [{ scope: { cwd: "/a" }, workflow: "delivery.md" }],
	listAgents: [],
	listLiveClaims: [{}],
	addAgent: [{ name: "ship-cl", client: "claude-code" }],
	showAgent: [{ name: "ship-cl" }],
	removeAgent: [{ name: "ship-cl" }],
	startExecution: [{ scope: { cwd: "/a" }, ref: "ATL-1", holder: HOLDER }],
	listExecutions: [{ scope: { cwd: "/a" }, live: true }],
	listActivity: [{ scope: { cwd: "/a" }, all: true, kind: ["issue.moved"] }],
	showExecution: [{ scope: { cwd: "/a" }, ref: "ATL-1-e1" }],
	resumeExecution: [{ scope: { cwd: "/a" }, ref: "ATL-1-e1", holder: HOLDER }],
	postProgress: [{ scope: { cwd: "/a" }, ref: "ATL-1", holder: HOLDER, summary: "S" }],
	postHandoff: [
		{
			scope: { cwd: "/a" },
			ref: "ATL-1",
			holder: HOLDER,
			done: "D",
			remaining: "R",
			next_step: "N",
		},
	],
	submitIssue: [
		{
			scope: { cwd: "/a" },
			ref: "ATL-1",
			holder: HOLDER,
			summary: "S",
			revision: "abc",
			check: true,
		},
	],
	importBacklog: [{ scope: { cwd: "/a" }, folder: "backlog", mode: "dry_run" }],
	checkImportBundle: [{ scope: { cwd: "/a" }, bundle: "bundle.jsonl" }],
	exportBundle: [{ scope: { cwd: "/a" } }],
	createBackup: [{ scope: { cwd: "/a" }, review_key: false, dry_run: true }],
	listBackups: [],
	collectDiagnostics: [],
	checkHealth: [{ scope: { cwd: "/a" }, all: true, links: false }],
	restoreBackup: [{ scope: { cwd: "/a" }, backup: "b.zip", folder: "atlas", mode: "dry_run" }],
	upgradeProject: [{ scope: { cwd: "/a" }, mode: "dry_run" }],
	importBundle: [{ scope: { cwd: "/a" }, bundle: "bundle.jsonl", mode: "dry_run" }],
	importFile: [{ scope: { cwd: "/a" }, reader: "csv", file: "tickets.csv", mode: "dry_run" }],
	showSettings: [],
	setSettings: [{ name: "limits.document_bytes", value: "2MiB" }],
	pruneProject: [{ scope: { cwd: "/a" }, dry_run: true }],
	rankIssue: [{ scope: { cwd: "/a" }, ref: "ATL-1", to: "after", anchor: "ATL-2" }],
	bindRepository: [{ cwd: "/a", project: "ATL", key: "atlas-code", path_base: "apps/web" }],
	unbindRepository: [{ cwd: "/a", key: "atlas-code", local: true }],
};

describe("the service client", () => {
	it.each(Object.keys(inputs) as (keyof ShipfrApi)[])(
		"sends %s to its route with the token, its input and the API version, and returns the outcome",
		async (method) => {
			const { fetch, sent } = fakeFetch(() => json(ok));
			const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
			const call = client[method] as (...args: unknown[]) => Promise<Outcome<unknown>>;
			expect(await call(...inputs[method])).toStrictEqual(ok);
			expect(sent).toStrictEqual([
				{
					url: `${ADDRESS}${API_ROUTES[method]}`,
					method: "POST",
					headers: {
						authorization: "Bearer tk",
						"content-type": "application/json",
						"ShipFR-API-Version": "1.6",
					},
					body: inputs[method][0] ?? {},
				},
			]);
		},
	);

	it("returns a failed outcome unchanged, whatever its HTTP status", async () => {
		const failure = {
			ok: false,
			error: { code: "conflict.stale_revision", message: "m", details: { x: 1 } },
		};
		const { fetch } = fakeFetch(() => json(failure, 409));
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		expect(await client.showIssue({ scope: { cwd: "/a" }, ref: "A-1" })).toStrictEqual(failure);
	});

	it("asks for the status with GET and stops with POST", async () => {
		const { fetch, sent } = fakeFetch(() => json(ok));
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		await client.status();
		await client.stop();
		expect(sent.map((s) => [s.method, s.url, s.body])).toStrictEqual([
			["GET", `${ADDRESS}/v1/service`, undefined],
			["POST", `${ADDRESS}/v1/service/stop`, {}],
		]);
	});

	it("asks for no API version on the status and the stop, so an older service answers both", async () => {
		// A service of an earlier minor refuses a request that names a later one, and after an upgrade the new shipfr
		// must still see the old service and stop it (SHIP-415).
		const { fetch, sent } = fakeFetch((request) =>
			"ShipFR-API-Version" in request.headers
				? json({ ok: false, error: { code: "api.version_unsupported", message: "m" } }, 422)
				: json(ok),
		);
		const client = createServiceClient({ address: ADDRESS, token: "tk", fetch });
		expect(await client.status()).toStrictEqual(ok);
		expect(await client.stop()).toStrictEqual(ok);
		expect(sent.map((s) => s.headers.authorization)).toStrictEqual(["Bearer tk", "Bearer tk"]);
	});

	it("reports nothing listening as unavailable and never sent", async () => {
		const refused = Object.assign(new TypeError("fetch failed"), {
			cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:4321"), {
				code: "ECONNREFUSED",
			}),
		});
		const { fetch } = fakeFetch(() => Promise.reject(refused));
		const outcome = await createServiceClient({
			address: ADDRESS,
			token: "tk",
			fetch,
		}).listProjects();
		expect(outcome).toMatchObject({
			ok: false,
			error: {
				code: "service.unavailable",
				message: `Nothing is listening at ${ADDRESS}.`,
				details: { sent: false },
			},
		});
		expect(neverSent(outcome)).toBe(true);
	});

	it("reports a reset connection as unavailable and possibly applied", async () => {
		const reset = Object.assign(new TypeError("fetch failed"), {
			cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
		});
		const { fetch } = fakeFetch(() => Promise.reject(reset));
		const outcome = await createServiceClient({ address: ADDRESS, token: "tk", fetch }).editIssue({
			scope: { cwd: "/a" },
			ref: "A-1",
			title: "x",
		});
		expect(outcome).toMatchObject({
			ok: false,
			error: {
				code: "service.unavailable",
				message: `The connection to the service at ${ADDRESS} failed (ECONNRESET). The request may have been applied.`,
				details: { sent: true, closed: true },
			},
		});
		expect(neverSent(outcome)).toBe(false);
		expect(answerLost(outcome)).toBe(true);
		expect(closedUnanswered(outcome)).toBe(true);
	});

	it("gives up after the timeout, as possibly applied", async () => {
		const { fetch } = fakeFetch(
			(_sent) =>
				new Promise<Response>((_resolve, reject) => {
					setTimeout(() => reject(new DOMException("timed out", "TimeoutError")), 5);
				}),
		);
		const outcome = await createServiceClient({
			address: ADDRESS,
			token: "tk",
			fetch,
			timeoutMs: 1,
		}).workspace();
		expect(outcome).toMatchObject({
			error: { code: "service.unavailable", details: { sent: true } },
		});
		expect(neverSent(outcome)).toBe(false);
		// The service may still be running the call: no answer yet isn't a closed connection.
		expect(closedUnanswered(outcome)).toBe(false);
	});

	it("says what this machine knows of why no answer came in time, and only then", async () => {
		const why = {
			message: "It has been working on docs/a.md of the project in /home/dana/atlas since 10:00.",
			hint: "End its process.",
			details: { busy: { file: "docs/a.md" } },
		};
		const slow = fakeFetch(
			() => new Promise<Response>((_, reject) => reject(new DOMException("late", "TimeoutError"))),
		);
		const options = { address: ADDRESS, token: "tk", fetch: slow.fetch, timeoutMs: 30_000 };
		const ask = (whyNoAnswer: () => Promise<typeof why | null>) =>
			createServiceClient({ ...options, whyNoAnswer }).workspace();
		const said = await ask(async () => why);
		expect(said).toMatchObject({
			error: {
				code: "service.unavailable",
				message: `The service at ${ADDRESS} gave no answer within 30 s. ${why.message} The request may have been applied.`,
				details: { sent: true, busy: { file: "docs/a.md" } },
			},
		});
		expect(said.ok ? "" : said.error.hint).toMatch(/^End its process\. Check the result/);
		// Nothing known, or not told: the failure as it always was.
		const plain = await createServiceClient(options).workspace();
		expect(await ask(async () => null)).toStrictEqual(plain);
		expect(await ask(() => Promise.reject(new Error("no")))).toStrictEqual(plain);
		const refused = fakeFetch(() => Promise.reject(new Error("closed")));
		let asked = 0;
		await createServiceClient({
			...options,
			fetch: refused.fetch,
			whyNoAnswer: async () => {
				asked += 1;
				return why;
			},
		}).workspace();
		expect(asked).toBe(0);
	});

	it.each([
		["not JSON", new Response("<html>", { status: 502 })],
		["JSON that isn't an outcome", json({ hello: 1 })],
		["an outcome without warnings", json({ ok: true, value: 1 })],
	])("reports an answer that is %s as unavailable", async (_name, response) => {
		const { fetch } = fakeFetch(() => response);
		const outcome = await createServiceClient({ address: ADDRESS, token: "tk", fetch }).workspace();
		expect(outcome).toMatchObject({
			ok: false,
			error: { code: "service.unavailable", details: { sent: true } },
		});
		expect(closedUnanswered(outcome)).toBe(false);
	});

	it("returns the service's refusal as it is", async () => {
		const refusal = {
			ok: false,
			error: { code: "service.refused", message: "The request has no valid service token." },
		};
		const { fetch } = fakeFetch(() => json(refusal, 401));
		expect(
			await createServiceClient({ address: ADDRESS, token: "bad", fetch }).workspace(),
		).toStrictEqual(refusal);
	});
});

describe("the service client over a real socket", () => {
	it("reports a port nothing listens on as never sent", async () => {
		const outcome = await createServiceClient({
			address: `http://127.0.0.1:${DEAD_PORT}`,
			token: "x",
		}).workspace();
		expect(neverSent(outcome)).toBe(true);
	});

	// SHIP-326: what a client meets when a stopping service closes a connection it accepted before reading the request.
	it("reports a connection closed after it was accepted, with no answer, as closed and possibly applied", async () => {
		const server = await bindTestPort(
			(port) =>
				new Promise<Server | undefined>((resolve, reject) => {
					const listener = createServer((socket) => socket.destroy());
					listener.once("error", (error: NodeJS.ErrnoException) =>
						error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
					);
					listener.listen(port, "127.0.0.1", () => resolve(listener));
				}),
		);
		try {
			const { port } = server.address() as { port: number };
			const outcome = await createServiceClient({
				address: `http://127.0.0.1:${port}`,
				token: "x",
			}).editIssue({ scope: { cwd: "/a" }, ref: "A-1", title: "x" });
			expect(outcome).toMatchObject({
				ok: false,
				error: { code: "service.unavailable", details: { sent: true, closed: true } },
			});
			expect(neverSent(outcome)).toBe(false);
			expect(closedUnanswered(outcome)).toBe(true);
		} finally {
			await new Promise((resolve) => server.close(resolve));
		}
	});
});

describe("a client of an older service", () => {
	it("says that service's API version on its calls and its event stream", async () => {
		const versions: (string | undefined)[] = [];
		const fetch = (async (_url: string, init: RequestInit) => {
			versions.push((init.headers as Record<string, string>)["ShipFR-API-Version"]);
			return json(ok, 503);
		}) as unknown as typeof globalThis.fetch;
		const client = createServiceClient({ address: ADDRESS, apiVersion: "1.0", fetch });
		await client.listProjects();
		await client.subscribe({ onEvent: () => undefined });
		await client.status();
		expect(versions).toStrictEqual(["1.0", "1.0", undefined]);
	});
});

describe("a failure whose code this client doesn't know, from a newer service", () => {
	const failed = (more: object = {}) => ({
		ok: false,
		error: { code: "later.code", message: "M", ...more },
	});
	const answered = async (body: unknown, status: number) =>
		createServiceClient({
			address: ADDRESS,
			fetch: fakeFetch(() => json(body, status)).fetch,
		}).listProjects();

	it("keeps the category the service sent", async () => {
		const sent = failed({ category: "schema_unsupported" });
		expect(await answered(sent, 422)).toStrictEqual(sent);
	});

	it("gets one from the HTTP status when the service sent none, or one it doesn't know either", async () => {
		for (const [status, category] of [
			[400, "invalid_argument"],
			[404, "not_found"],
			[409, "conflict"],
			[422, "validation_failed"],
			[503, "store_unavailable"],
			[500, "internal"],
			[418, "internal"],
		] as const) {
			expect(await answered(failed(), status)).toStrictEqual(failed({ category }));
			expect(await answered(failed({ category: "later" }), status)).toStrictEqual(
				failed({ category }),
			);
		}
	});
});

describe("the client in the web app, with no token", () => {
	it("calls the same origin with no Authorization header, sending the browser's cookie", async () => {
		const credentials: RequestInit["credentials"][] = [];
		const { fetch: inner, sent } = fakeFetch(() => json(ok));
		const fetch = ((url: string, init: RequestInit) => {
			credentials.push(init.credentials);
			return inner(url, init);
		}) as typeof globalThis.fetch;
		const client = createServiceClient({ address: "", fetch });
		expect(await client.listProjects()).toStrictEqual(ok);
		expect(sent).toStrictEqual([
			{
				url: API_ROUTES.listProjects,
				method: "POST",
				headers: { "content-type": "application/json", "ShipFR-API-Version": "1.6" },
				body: {},
			},
		]);
		expect(credentials).toStrictEqual(["same-origin"]);
	});

	it("passes a refusal through as service.refused", async () => {
		const refused = {
			ok: false,
			error: { code: "service.refused", message: "No token.", details: { reason: "token" } },
		};
		const { fetch } = fakeFetch(() => json(refused, 401));
		expect(await createServiceClient({ address: "", fetch }).listProjects()).toStrictEqual(refused);
	});
});
