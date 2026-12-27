import {
	API_ACCESS,
	API_ACCESS_WRITE_WHEN,
	API_ROUTES,
	ERROR_CATEGORY,
	type ErrorCode,
	MAX_REQUEST_BYTES,
	NEXT_STEPS,
	type Outcome,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ShipfrApi,
	WEB_KEY_ROUTE,
} from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import { createServiceApp, type ServiceAppOptions } from "../src/index.ts";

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
	api_version: "1.5",
	started_at: "2026-11-30T10:00:00Z",
	uptime_seconds: 5,
	requests,
	network: [],
	settings: { port: null, network: false },
	owner_check: "enforced",
});

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

function recordingApi(answer: Outcome<unknown> = ok("done")) {
	const calls: [string, unknown[]][] = [];
	const method =
		(name: string) =>
		async (...args: unknown[]) => {
			calls.push([name, args]);
			return answer as never;
		};
	const api = Object.fromEntries(
		Object.keys(API_ROUTES).map((name) => [name, method(name)]),
	) as unknown as ShipfrApi;
	return { api, calls };
}

function setup(api: ShipfrApi = recordingApi().api, more: Partial<ServiceAppOptions> = {}) {
	const onStop = vi.fn();
	const activity = { begin: vi.fn(), end: vi.fn() };
	const app = createServiceApp({
		api,
		token: TOKEN,
		readToken: READ_TOKEN,
		port: () => PORT,
		status,
		onStop,
		activity,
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
	return { app, send, onStop, activity };
}

const scope = { cwd: "/home/dana/dev/atlas" };

const HOLDER = {
	token: "t".repeat(43),
	actor: "ship-cl",
	via: "mcp claude-code",
	agent: "ship-cl",
	session: "019b3fa1-2ce8-7000-8000-0000000000ab",
};

const validInputs: Record<keyof ShipfrApi, unknown> = {
	addProject: { cwd: "/a", path: "b", init: { key: "ATL", name: "Atlas" } },
	relocateProject: { cwd: "/a" },
	detachCheckout: { cwd: "/a" },
	archiveProject: { cwd: "/a", ref: "ATL" },
	unarchiveProject: { cwd: "/a", ref: "ATL" },
	unregisterProject: { cwd: "/a", ref: "ATL" },
	createProject: { key: "ATL", name: "Atlas", folder: "atlas", description: "d" },
	home: {},
	setHome: { cwd: "/a", path: "home" },
	listProjects: {},
	showProject: { cwd: "/a", project: "ATL" },
	workspace: {},
	listIssues: { scope, status: ["todo", "review"] },
	readyIssues: { scope, limit: 5, cursor: "c" },
	projectHome: { scope },
	nextIssue: { scope, claim: true, holder: HOLDER, lease_minutes: 30, idempotency_key: "k-1" },
	showIssue: { scope, ref: "ATL-42" },
	issueContext: { scope, ref: "ATL-42", budget_bytes: 2048, format: "json", holder: HOLDER },
	editIssue: {
		scope,
		ref: "ATL-42",
		title: "T",
		priority: null,
		labels: ["a"],
		estimate: { value: 2, unit: "days" },
		body: "x\n",
		status: "review",
		override: { reason: "Reviewed in the meeting" },
		expected_revision: "sha256:abc",
		idempotency_key: "k-1",
		holder: HOLDER,
		actor: "ship-cl",
	},
	createIssue: {
		scope: { cwd: "/a", project: "ATL" },
		title: "T",
		labels: [],
		due: "2026-12-01",
		idempotency_key: "k-2",
	},
	addComment: {
		scope,
		ref: "ATL-1",
		body: "Looks good.",
		author: { actor: "ship-cl", via: "mcp claude-code", agent: "ship-cl", session: "s-1" },
		idempotency_key: "k-c",
	},
	listComments: { scope, ref: "ATL-1", limit: 10, offset: 0 },
	addGitLink: {
		scope,
		ref: "ATL-1",
		kind: "pull_request",
		url: "https://github.com/acme/atlas/pull/9",
		author: { actor: "dana", via: "cli" },
	},
	listGitLinks: { scope, ref: "ATL-1" },
	reviewPlan: {
		scope,
		ref: "ATL-1",
		decision: "changes_requested",
		plan_revision: `sha256:${"a".repeat(64)}`,
		reason: "Say what a revoked link shows.",
		author: { actor: "dana", via: "terminal" },
		idempotency_key: "k-r",
	},
	listReviews: { scope, ref: "ATL-1" },
	addEvidence: {
		scope,
		ref: "ATL-1",
		criteria: ["AC-1", "4"],
		outcome: "failed",
		source: "ci: run 812",
		observed: true,
		artifact: "https://ci.example.com/runs/812",
		commit: "4f1e2ab",
		body: "Revoked link still shows the title.\n",
		author: {
			actor: "ci",
			via: "cli",
			agent: "ship-cl",
			session: "019b3fa1-2ce8-7000-8000-000000000a01",
		},
		idempotency_key: "k-e",
	},
	listEvidence: { scope, ref: "ATL-1" },
	askRequest: {
		scope,
		ref: "ATL-1",
		kind: "decision",
		title: "Which port?",
		body: "The service needs one.\n",
		options: [
			{ key: "a", label: "4660" },
			{ key: "b", label: "4670", description: "Further from the others." },
		],
		answer_by: "person",
		to: "dana",
		author: { actor: "ship-cl", via: "mcp claude-code", agent: "ship-cl", session: "s-1" },
		idempotency_key: "k-q",
	},
	showRequest: { scope, id: "ATL-1-q1" },
	listRequests: { scope, issue: "ATL-1", state: ["pending", "answered"] },
	answerRequest: {
		scope,
		id: "ATL-1-q1",
		request_revision: `sha256:${"b".repeat(64)}`,
		option: "a",
		body: "4660, it is free.\n",
		author: { actor: "dana", via: "terminal" },
		idempotency_key: "k-qa",
	},
	withdrawRequest: {
		scope,
		id: "ATL-1-q1",
		request_revision: `sha256:${"b".repeat(64)}`,
		reason: "Found it in the docs.",
		author: { actor: "ship-cl", via: "cli" },
		idempotency_key: "k-qw",
	},
	cancelExecution: {
		scope,
		ref: "ATL-1-e1",
		reason: "The tests hang.\n",
		author: { actor: "dana", via: "cli" },
		idempotency_key: "k-cc",
	},
	retryExecution: {
		scope,
		ref: "ATL-1",
		author: { actor: "dana", via: "cli" },
		idempotency_key: "k-cr",
	},
	showControl: { scope, id: "ATL-1-e1-c1" },
	listControls: { scope, issue: "ATL-1", execution: "ATL-1-e1", state: ["pending", "accepted"] },
	ackControl: {
		scope,
		id: "ATL-1-e1-c1",
		outcome: "refused",
		reason: "Busy.",
		runner: "herdr",
		author: { actor: "herdr", via: "cli" },
		idempotency_key: "k-ca",
	},
	listMilestones: { scope },
	showMilestone: { scope, ref: "m-1" },
	createMilestone: { scope, title: "Launch", status: "open", due: "2026-12-20", body: "x\n" },
	editMilestone: {
		scope,
		ref: "m-1",
		title: "Launch",
		status: "done",
		due: null,
		body: "y\n",
		expected_revision: "sha256:abc",
		idempotency_key: "k-3",
	},
	rankMilestone: {
		scope,
		ref: "m-11",
		to: "after",
		anchor: "m-7",
		expected_revision: "sha256:abc",
		idempotency_key: "k-mr",
	},
	listEpics: { scope },
	showEpic: { scope, ref: "epic-1" },
	createEpic: { scope, title: "Sign in", status: "open", due: "2027-01-15", body: "x\n" },
	editEpic: {
		scope,
		ref: "epic-1",
		title: "Sign in",
		status: "canceled",
		due: null,
		body: "y\n",
		expected_revision: "sha256:abc",
		idempotency_key: "k-4",
	},
	listCycles: { scope },
	showCycle: { scope, ref: "current" },
	createCycle: { scope, starts: "2026-12-01", ends: "2026-12-14", title: "Launch", body: "x\n" },
	editCycle: {
		scope,
		ref: "cycle-1",
		title: null,
		starts: "2026-12-02",
		ends: "2026-12-15",
		body: "y\n",
		expected_revision: "sha256:abc",
		idempotency_key: "k-5",
	},
	moveUnfinished: { scope, ref: "cycle-1", to: "next", dry_run: true, idempotency_key: "k-6" },
	bulkEditIssues: {
		scope,
		items: [{ ref: "ATL-1", project: "ATL", expected_revision: "sha256:abc" }, { ref: "ATL-2" }],
		change: { status: "done", priority: null, labels: ["a"], cycle: "current" },
		dry_run: false,
		idempotency_key: "k-bulk",
		actor: "dana",
	},
	listReleases: { scope },
	showRelease: { scope, ref: "0.12.0" },
	createRelease: { scope, version: "0.12.0", title: "Trips", due: "2026-12-20", body: "x\n" },
	editRelease: {
		scope,
		ref: "0.12.0",
		status: "released",
		commit: "9f2c4e1d0a7b3c5e8f6a1b2c3d4e5f6a7b8c9d0e",
		repository: "app",
		move_open_to: "0.13.0",
		expected_revision: "sha256:abc",
		idempotency_key: "k-5",
	},
	releaseNotes: { scope, ref: "0.12.0" },
	releaseChangelog: { scope },
	listViews: { scope },
	showView: { scope, ref: "view-1" },
	saveView: {
		scope,
		name: "Open bugs",
		query: { status: ["todo"], type: ["bug"], blocked: true, parent: "none" },
		sort: "priority",
		direction: "asc",
		layout: "board",
		body: "x\n",
		idempotency_key: "k-v",
		actor: "dana",
	},
	editView: {
		scope,
		ref: "view-1",
		name: "Bugs",
		query: null,
		sort: null,
		direction: null,
		layout: null,
		expected_revision: "sha256:abc",
	},
	removeView: { scope, ref: "view-1", expected_revision: "sha256:abc", idempotency_key: "k-r" },
	claimIssue: { scope, ref: "ATL-42", holder: HOLDER, lease_minutes: 30, start: true },
	renewClaim: { scope, ref: "ATL-42", holder: HOLDER },
	releaseClaim: { scope, ref: "ATL-42", holder: HOLDER, control: "ATL-42-e1-c1" },
	revokeClaim: { scope, ref: "ATL-42", actor: "dana" },
	resetClaims: { scope, actor: "dana" },
	listLiveClaims: {},
	listDocs: { scope, mount: "docs" },
	showDoc: { scope, path: "docs/guide.md" },
	listDocLinks: { scope, problems: true },
	showImage: { scope, src: "img/flow.png", document: "docs/guide.md" },
	createDoc: {
		scope,
		path: "decisions",
		series: "decision",
		title: "T",
		status: "proposed",
		body: "",
		idempotency_key: "k-5",
	},
	updateDoc: {
		scope,
		path: "decision-3",
		expected_revision: "sha256:abc",
		body: "B\n",
		title: null,
		superseded_by: "decision-4",
		idempotency_key: "k-6",
	},
	appendDoc: {
		scope,
		path: "docs/guide.md",
		expected_revision: "sha256:abc",
		heading: "Notes",
		heading_line: 9,
		text: "More.\n",
		idempotency_key: "k-6a",
	},
	renameDoc: {
		scope,
		from: "docs/a.md",
		to: "docs/b.md",
		plan: `sha256:${"a".repeat(64)}`,
		allow_broken: true,
	},
	mountDocs: {
		scope,
		path: "docs",
		key: "docs",
		exclude: ["drafts"],
		landing: "index.md",
		expected_revision: "sha256:abc",
		idempotency_key: "k-3",
	},
	unmountDocs: { scope, key: "docs", expected_revision: "sha256:abc", idempotency_key: "k-4" },
	search: { scope, query: "import recovery", all: false, limit: 5, offset: 10 },
	indexStatus: { scope },
	rebuildIndex: { scope: { cwd: "/a", project: "ATL" } },
	showWorkflow: { scope },
	validateWorkflow: { scope, workflow: "delivery.md" },
	useWorkflow: {
		scope,
		workflow: "software",
		map: { todo: "ready" },
		expected_revision: "sha256:abc",
		idempotency_key: "k-5",
		holder: HOLDER,
		actor: "ship-cl",
	},
	listAgents: {},
	addAgent: { name: "ship-cl", client: "claude-code", notes: "Executor" },
	showAgent: { name: "ship-cl" },
	removeAgent: { name: "ship-cl" },
	startExecution: {
		scope,
		ref: "ATL-42",
		holder: HOLDER,
		lease_minutes: 30,
		idempotency_key: "k-3",
	},
	listExecutions: { scope, issue: "ATL-42", agent: "ship-cl", live: true, limit: 5, cursor: "c" },
	listActivity: {
		scope,
		all: true,
		actor: "dana",
		kind: ["issue.moved", "comment.added"],
		limit: 5,
		cursor: "9",
	},
	showExecution: { scope, ref: "ATL-42-e1", limit: 5, cursor: "c" },
	resumeExecution: { scope, ref: "ATL-42-e1", holder: HOLDER },
	postProgress: {
		scope,
		ref: "ATL-42",
		holder: HOLDER,
		phase: "build",
		summary: "S",
		links: ["ATL-46"],
		blocker: "B?",
		idempotency_key: "k-4",
	},
	postHandoff: {
		scope,
		ref: "ATL-42-e1",
		holder: HOLDER,
		branch: "b",
		revision: "r",
		body: "S\n\n### Done\nD\n\n### Remaining\nR\n\n### Next step\nN",
		idempotency_key: "k-5",
	},
	submitIssue: {
		scope,
		ref: "ATL-42",
		holder: HOLDER,
		summary: "S",
		revision: "4f2a9c1",
		branch: "b",
		to: "review",
		keep_claim: true,
		expected_revision: "sha256:0123456789ab",
		idempotency_key: "k-6",
	},
	importBacklog: { scope, folder: "backlog", mode: "dry_run" },
	checkImportBundle: { scope, bundle: "bundle.jsonl" },
	importBundle: { scope, bundle: "bundle.jsonl", mode: "dry_run" },
	exportBundle: { scope },
	createBackup: { scope, review_key: true, dry_run: false },
	listBackups: {},
	collectDiagnostics: {},
	checkHealth: { scope, all: false, links: true },
	restoreBackup: { scope, backup: "b.zip", folder: "atlas", mode: "dry_run" },
	upgradeProject: { scope, mode: "dry_run" },
	importFile: { scope, reader: "csv", file: "tickets.csv", mode: "dry_run" },
	showSettings: {},
	setSettings: { name: "limits.document_bytes", value: "2MiB" },
	pruneProject: { scope, dry_run: true },
	rankIssue: {
		scope,
		ref: "ATL-42",
		to: "before",
		anchor: "ATL-7",
		expected_revision: "sha256:0123456789ab",
		idempotency_key: "k-7",
		holder: HOLDER,
		actor: "dana",
	},
	bindRepository: {
		cwd: "/home/dana/dev/atlas-code",
		path: "apps/web",
		project: "ATL",
		key: "atlas-code",
		path_base: "apps/web",
		remote: "github.com/example/atlas-code",
	},
	unbindRepository: {
		cwd: "/home/dana/dev/atlas-code",
		project: "ATL",
		key: "atlas-code",
		local: true,
	},
};

describe("the service's API routes", () => {
	it.each(Object.keys(API_ROUTES) as (keyof ShipfrApi)[])(
		"POST /v1/%s calls the method with its input and answers its outcome",
		async (method) => {
			const { api, calls } = recordingApi(ok({ method }));
			const { send } = setup(api);
			const response = await send(API_ROUTES[method], { body: validInputs[method] });
			expect(response.status).toBe(200);
			expect(await response.json()).toStrictEqual(ok({ method }));
			const noInput =
				method === "listProjects" ||
				method === "workspace" ||
				method === "home" ||
				method === "listAgents" ||
				method === "listBackups" ||
				method === "collectDiagnostics";
			expect(calls).toStrictEqual([[method, noInput ? [] : [validInputs[method]]]]);
		},
	);

	it.each([
		["invalid_input", 400],
		["not_found.issue", 404],
		["scope.ambiguous", 409],
		["conflict.stale_revision", 409],
		["conflict.idempotency_reused", 409],
		["conflict.idempotency_pending", 409],
		["conflict.write_interrupted", 409],
		["conflict.claim_held", 409],
		["conflict.claim_lost", 409],
		["store.runtime_invalid", 503],
		["conflict.project_moved", 409],
		["validation.failed", 422],
		["content.secret", 422],
		["schema.unsupported", 422],
		["store.locked", 503],
		["io.failure", 500],
		["internal", 500],
	])("answers a %s failure with HTTP %i and the outcome as it is", async (code, httpStatus) => {
		const failure = { ok: false, error: { code, message: "m", hint: "h", details: { a: 1 } } };
		const { send } = setup(recordingApi(failure as Outcome<unknown>).api);
		const response = await send(API_ROUTES.showIssue, { body: validInputs.showIssue });
		expect(response.status).toBe(httpStatus);
		// Core's hint stands; an internal error says it is a bug in ShipFR (ADR 0034).
		const message = code === "internal" ? "m. This is a bug in ShipFR." : "m";
		expect(await response.json()).toStrictEqual({
			...failure,
			error: { ...failure.error, message, category: ERROR_CATEGORY[code as ErrorCode] },
		});
	});

	it("passes warnings through", async () => {
		const outcome: Outcome<unknown> = {
			ok: true,
			value: 1,
			warnings: [{ code: "registry.duplicate_key", severity: "warning", message: "w" }],
		};
		const { send } = setup(recordingApi(outcome).api);
		expect(await (await send(API_ROUTES.listProjects, { body: {} })).json()).toStrictEqual(outcome);
	});

	it.each([
		["not JSON", "{", "The request body is not JSON."],
		["a list", [], "The request body doesn't fit editIssue."],
		["a missing ref", { scope }, "The request body doesn't fit editIssue."],
		[
			"an unknown key",
			{ scope, ref: "A-1", colour: "red" },
			"The request body doesn't fit editIssue.",
		],
		[
			"a wrong type",
			{ scope, ref: "A-1", labels: "a,b" },
			"The request body doesn't fit editIssue.",
		],
		["a scope without cwd", { scope: {}, ref: "A-1" }, "The request body doesn't fit editIssue."],
		[
			"an idempotency key that isn't text",
			{ scope, ref: "A-1", idempotency_key: 7 },
			"The request body doesn't fit editIssue.",
		],
		[
			"a check that isn't a boolean",
			{ scope, ref: "A-1", status: "review", check: "yes" },
			"The request body doesn't fit editIssue.",
		],
		[
			"an override without a reason",
			{ scope, ref: "A-1", status: "review", override: {} },
			"The request body doesn't fit editIssue.",
		],
		[
			"an undefined title spelled null",
			{ scope, ref: "A-1", title: null },
			"The request body doesn't fit editIssue.",
		],
	])("refuses %s as invalid_input without calling the api", async (_name, body, message) => {
		const { api, calls } = recordingApi();
		const { send } = setup(api);
		const response = await send(API_ROUTES.editIssue, { body });
		expect(response.status).toBe(400);
		const answer = (await response.json()) as {
			ok: false;
			error: { code: string; message: string };
		};
		expect(answer.ok).toBe(false);
		expect(answer.error).toMatchObject({ code: "invalid_input", message });
		expect(calls).toStrictEqual([]);
	});

	it.each([
		["no holder", { scope, ref: "A-1" }],
		["a holder without a token", { scope, ref: "A-1", holder: { actor: "a", via: "cli" } }],
		["a holder with more", { scope, ref: "A-1", holder: { ...HOLDER, admin: true } }],
		["a lease as text", { scope, ref: "A-1", holder: HOLDER, lease_minutes: "30" }],
	])("refuses a claim with %s, never echoing the token", async (_name, body) => {
		const { api, calls } = recordingApi();
		const { send } = setup(api);
		const response = await send(API_ROUTES.claimIssue, { body });
		expect(response.status).toBe(400);
		const answer = await response.text();
		expect(JSON.parse(answer).error.code).toBe("invalid_input");
		expect(answer).not.toContain(HOLDER.token);
		expect(calls).toStrictEqual([]);
	});

	it("refuses an edit whose holder has more than a token, an actor and a via, never echoing the token", async () => {
		const { api, calls } = recordingApi();
		const { send } = setup(api);
		const body = { scope, ref: "A-1", status: "done", holder: { ...HOLDER, admin: true } };
		const response = await send(API_ROUTES.editIssue, { body });
		expect(response.status).toBe(400);
		const answer = await response.text();
		expect(answer).not.toContain(HOLDER.token);
		expect(calls).toStrictEqual([]);
	});

	it.each([
		"askRequest",
		"answerRequest",
		"withdrawRequest",
		"cancelExecution",
		"retryExecution",
		"ackControl",
		"addComment",
	] as const)(
		"refuses a token call to %s that claims to be the web page (ADR 0029, ADR 0030, SHIP-428)",
		async (method) => {
			const { api, calls } = recordingApi();
			const { send } = setup(api);
			const input = validInputs[method] as { author: object };
			const response = await send(API_ROUTES[method], {
				body: { ...input, author: { ...input.author, via: "web" } },
			});
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: { code: "invalid_input", details: { field: "author.via" } },
			});
			expect(calls).toStrictEqual([]);
		},
	);

	it.each([
		["askRequest", "elicitation claude-code"],
		["withdrawRequest", "elicitation"],
	] as const)(
		"refuses a token call to %s that claims elicitation: only an answer is elicited (ADR 0029)",
		async (method, via) => {
			const { api, calls } = recordingApi();
			const { send } = setup(api);
			const input = validInputs[method] as { author: object };
			const response = await send(API_ROUTES[method], {
				body: { ...input, author: { ...input.author, via } },
			});
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: { code: "invalid_input", details: { field: "author.via" } },
			});
			expect(calls).toStrictEqual([]);
		},
	);

	it.each([
		["not_found.request", 404],
		["request.resolved", 409],
		["request.person_required", 422],
		["request.own_request", 422],
	])("answers a request's %s failure with HTTP %i", async (code, httpStatus) => {
		const failure = { ok: false, error: { code, message: "m" } };
		const { send } = setup(recordingApi(failure as Outcome<unknown>).api);
		const response = await send(API_ROUTES.answerRequest, { body: validInputs.answerRequest });
		expect(response.status).toBe(httpStatus);
		// Without core's hint, the code's next step (ADR 0034).
		expect(await response.json()).toStrictEqual({
			...failure,
			error: {
				...failure.error,
				hint: NEXT_STEPS[code as keyof typeof NEXT_STEPS],
				category: ERROR_CATEGORY[code as ErrorCode],
			},
		});
	});

	it("names the fields a body gets wrong", async () => {
		const { send } = setup();
		const answer = (await (
			await send(API_ROUTES.editIssue, { body: { scope, ref: 7 } })
		).json()) as { error: { details: { issues: { path: string }[] } } };
		expect(answer.error.details.issues.map((i) => i.path)).toStrictEqual(["ref"]);
	});

	it("refuses a body over the limit with 413 limit.exceeded, calling nothing", async () => {
		const { api, calls } = recordingApi();
		const { send } = setup(api);
		const body = JSON.stringify({ scope, ref: "A-1", body: "x".repeat(MAX_REQUEST_BYTES) });
		// The size is the one the request declares; one sent without a length is known only to be past the limit.
		const response = await send(API_ROUTES.editIssue, {
			body,
			headers: { "content-length": String(Buffer.byteLength(body)) },
		});
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: {
				code: "limit.exceeded",
				details: { limit: "request_bytes", max: MAX_REQUEST_BYTES, size: Buffer.byteLength(body) },
				hint: "Raise it with shipfr settings set limits.request_bytes <size>, then restart the service.",
			},
		});
		expect(calls).toStrictEqual([]);
	});

	it("refuses one byte over limits.request_bytes set low, and takes a body at it (ADR 0033)", async () => {
		const { api, calls } = recordingApi();
		const requestBytes = 65_536;
		const app = createServiceApp({
			api,
			token: TOKEN,
			port: () => PORT,
			status,
			onStop: vi.fn(),
			requestBytes,
		});
		const post = (size: number) => {
			const prefix = JSON.stringify({ scope, ref: "A-1", body: "" });
			const body = `${prefix.slice(0, -2)}${"x".repeat(size - prefix.length)}"}`;
			expect(Buffer.byteLength(body)).toBe(size);
			return app.request(`${BASE}${API_ROUTES.editIssue}`, {
				method: "POST",
				headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
				body,
			});
		};
		const over = await post(requestBytes + 1);
		expect(over.status).toBe(413);
		expect(await over.json()).toMatchObject({
			error: {
				code: "limit.exceeded",
				message:
					"The request body would be 65,537 bytes, more than request_bytes (65,536), so nothing was written.",
				details: { limit: "request_bytes", max: requestBytes, size: requestBytes + 1 },
			},
		});
		expect(calls).toStrictEqual([]);
		expect((await post(requestBytes)).status).toBe(200);
		expect(calls.map(([name]) => name)).toStrictEqual(["editIssue"]);
	});

	it("lets a page read the settings but never change them (ADR 0033, ADR 0034)", async () => {
		const { api, calls } = recordingApi();
		const { app } = setup(api);
		const read = await app.request(`${BASE}${API_ROUTES.showSettings}`, {
			method: "POST",
			headers: { origin: BASE, "content-type": "application/json" },
			body: "{}",
		});
		expect(read.status).toBe(200);
		expect(calls.map(([name]) => name)).toStrictEqual(["showSettings"]);
		calls.length = 0;
		for (const path of [API_ROUTES.setSettings, API_ROUTES.pruneProject]) {
			const fromPage = await app.request(`${BASE}${path}`, {
				method: "POST",
				headers: { origin: BASE, "content-type": "application/json" },
				body: JSON.stringify({ name: "limits.bulk_items", value: 5000 }),
			});
			expect(fromPage.status).toBe(401);
			expect(await fromPage.json()).toMatchObject({
				error: { code: "service.refused", details: { reason: "token" } },
			});
		}
		expect(calls).toStrictEqual([]);
	});

	it("answers a method that throws as internal, 500", async () => {
		const api = recordingApi().api;
		const throwing = {
			...api,
			listIssues: async () => {
				throw new Error("boom");
			},
		};
		const response = await setup(throwing).send(API_ROUTES.listIssues, {
			body: validInputs.listIssues,
		});
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: {
				code: "internal",
				message: "Unexpected error: boom. This is a bug in ShipFR.",
				hint: NEXT_STEPS.internal,
			},
		});
	});

	it("gives a failure without a hint its code's next step, as the CLI and MCP do (ADR 0034)", async () => {
		const api = recordingApi().api;
		const failing = {
			...api,
			listIssues: async () => ({
				ok: false as const,
				error: { code: "scope.no_project" as const, message: "No project here." },
			}),
		};
		const response = await setup(failing).send(API_ROUTES.listIssues, {
			body: validInputs.listIssues,
		});
		expect(response.status).toBe(404);
		expect(await response.json()).toStrictEqual({
			ok: false,
			error: {
				code: "scope.no_project",
				message: "No project here.",
				hint: NEXT_STEPS["scope.no_project"],
				category: "not_found",
			},
		});
	});

	it("answers an unknown route or method with 404", async () => {
		const { send } = setup();
		expect((await send("/v1/deleteEverything", { body: {} })).status).toBe(404);
		expect((await send(API_ROUTES.listIssues, { method: "GET" })).status).toBe(404);
	});
});

describe("the service's checks", () => {
	it.each([
		["a wrong token", { authorization: "Bearer nope" }],
		["a token in another scheme", { authorization: `Basic ${TOKEN}` }],
	])("refuse %s with 401 service.refused", async (_name, headers) => {
		const { api, calls } = recordingApi();
		const { app } = setup(api);
		const response = await app.request(`${BASE}${API_ROUTES.listProjects}`, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: "{}",
		});
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: "service.refused", message: "The request has no valid service token." },
		});
		expect(calls).toStrictEqual([]);
	});

	it("judge a request with no token by the browser's rules: a POST must name the service's own page (ADR 0023)", async () => {
		const { api, calls } = recordingApi();
		const { app } = setup(api);
		const response = await app.request(`${BASE}${API_ROUTES.listProjects}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: "service.refused", details: { reason: "origin" } },
		});
		expect(calls).toStrictEqual([]);
	});

	it.each([
		"https://evil.example",
		"http://127.0.0.1:4322",
		"http://localhost",
		"null",
		`https://127.0.0.1:${PORT}`,
	])("refuse the browser Origin %s with 403, even with the token", async (origin) => {
		const { api, calls } = recordingApi();
		const response = await setup(api).send(API_ROUTES.listProjects, {
			body: {},
			headers: { origin },
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: { code: "service.refused" } });
		expect(calls).toStrictEqual([]);
	});

	it.each([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`])(
		"accept the service's own Origin %s",
		async (origin) => {
			const response = await setup().send(API_ROUTES.listProjects, {
				body: {},
				headers: { origin },
			});
			expect(response.status).toBe(200);
			expect(response.headers.get("access-control-allow-origin")).toBeNull();
		},
	);

	it.each([
		"http://evil.example",
		`http://evil.example:${PORT}`,
		"http://127.0.0.1:4322",
		`http://0.0.0.0:${PORT}`,
	])("refuse a request for the host of %s with 403 (DNS rebinding)", async (url) => {
		const response = await setup().send(API_ROUTES.listProjects, { body: {}, url });
		expect(response.status).toBe(403);
	});

	it("accept localhost on the service's port", async () => {
		const response = await setup().send(API_ROUTES.listProjects, {
			body: {},
			url: `http://localhost:${PORT}`,
		});
		expect(response.status).toBe(200);
	});
});

describe("a credential in a URL (ADR 0033)", () => {
	it.each([
		`?token=${TOKEN}`,
		"?access_token=x",
		"?key=x",
		"?Token=x",
		"?a=1&TOKEN=x",
		"?token%20=x",
		"?%20key=x",
	])(
		"is refused with 401 on any route, the API's and the page's, even with the header: %s",
		async (query) => {
			const { api, calls } = recordingApi();
			const { send, onStop } = setup(api);
			for (const path of [API_ROUTES.listProjects, SERVICE_STOP_ROUTE, "/", "/projects/ATL"]) {
				const response = await send(`${path}${query}`, {
					...(path.startsWith("/v1/") || path === SERVICE_STOP_ROUTE
						? { body: {} }
						: { method: "GET" }),
				});
				expect(response.status).toBe(401);
				const body = await response.json();
				expect(body).toMatchObject({
					ok: false,
					error: { code: "service.refused", details: { reason: "token" } },
				});
				expect(JSON.stringify(body)).not.toContain(TOKEN);
			}
			expect(calls).toStrictEqual([]);
			expect(onStop).not.toHaveBeenCalled();
		},
	);

	it("passes other query names on", async () => {
		const response = await setup().send(`${API_ROUTES.listProjects}?tokens=1&monkey=2`, {
			body: {},
		});
		expect(response.status).toBe(200);
	});
});

describe("allow_secret (ADR 0033)", () => {
	it("passes a write's allow_secret to the method, and refuses one that isn't true or false", async () => {
		const { api, calls } = recordingApi();
		const { send } = setup(api);
		const input = { ...(validInputs.addComment as object), allow_secret: true };
		expect((await send(API_ROUTES.addComment, { body: input })).status).toBe(200);
		expect(calls).toStrictEqual([["addComment", [input]]]);
		const bad = await send(API_ROUTES.addComment, {
			body: { ...(validInputs.addComment as object), allow_secret: "yes" },
		});
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ error: { code: "invalid_input" } });
	});

	it("refuses allow_secret on a read", async () => {
		const response = await setup().send(API_ROUTES.showIssue, {
			body: { ...(validInputs.showIssue as object), allow_secret: true },
		});
		expect(response.status).toBe(400);
	});
});

describe("the service's own routes", () => {
	it("answer the status with the requests answered before this one", async () => {
		const { send } = setup();
		await send(API_ROUTES.listProjects, { body: {} });
		await send(API_ROUTES.workspace, { body: {} });
		await send(API_ROUTES.workspace, { body: { bad: 1 } });
		await send(API_ROUTES.workspace, { body: {}, headers: { authorization: "Bearer no" } });
		const response = await send(SERVICE_STATUS_ROUTE, { method: "GET" });
		expect(response.status).toBe(200);
		// `local` is false: this service has no owner check, so no page adds a folder or mounts (ADR 0034).
		expect(await response.json()).toStrictEqual(ok({ ...status(3), local: false }));
	});

	it("stop on request, answering what stopped", async () => {
		const { send, onStop } = setup();
		const response = await send(SERVICE_STOP_ROUTE, { body: {} });
		expect(await response.json()).toStrictEqual(
			ok({ outcome: "stopped", pid: 42, address: BASE, removed_stale: false }),
		);
		expect(onStop).toHaveBeenCalledOnce();
	});

	it("refuse to stop without the token, from a page or not (ADR 0023)", async () => {
		const { app, onStop } = setup();
		const bare = await app.request(`${BASE}${SERVICE_STOP_ROUTE}`, { method: "POST" });
		expect(bare.status).toBe(403);
		const fromPage = await app.request(`${BASE}${SERVICE_STOP_ROUTE}`, {
			method: "POST",
			headers: { origin: BASE, "content-type": "application/json" },
			body: "{}",
		});
		expect(fromPage.status).toBe(401);
		expect(await fromPage.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "token" } },
		});
		expect(onStop).not.toHaveBeenCalled();
	});

	it("tell the idle timer when each request starts and ends, refused ones too", async () => {
		const { send, activity } = setup();
		await send(API_ROUTES.listProjects, { body: {} });
		await send(API_ROUTES.listProjects, { body: {}, headers: { authorization: "x" } });
		expect(activity.begin).toHaveBeenCalledTimes(2);
		expect(activity.end).toHaveBeenCalledTimes(2);
	});
});

describe("the read token (ADR 0035)", () => {
	const methods = Object.keys(API_ROUTES) as (keyof ShipfrApi)[];
	const reads = methods.filter((method) => API_ACCESS[method] === "read");
	const writes = methods.filter((method) => API_ACCESS[method] === "write");
	const asReader = { authorization: `Bearer ${READ_TOKEN}` };

	/** A service whose every call and every `calls.begin` is recorded, with a web key to refuse. */
	function readSetup() {
		const { api, calls } = recordingApi(ok("done"));
		const begun = vi.fn(() => true);
		const ended = vi.fn();
		const read = vi.fn(async () => ok({ key: "k".repeat(43) }));
		const service = setup(api, {
			calls: { begin: begun, end: ended },
			browserKey: { read } as unknown as NonNullable<ServiceAppOptions["browserKey"]>,
		});
		return { ...service, calls, begun, read };
	}

	it("classes every method, 49 reads and 66 writes, with two reads that write by one key", () => {
		expect(Object.keys(API_ACCESS).sort()).toStrictEqual([...methods].sort());
		expect([reads.length, writes.length]).toStrictEqual([49, 66]);
		expect(API_ACCESS.checkImportBundle).toBe("write");
		expect(API_ACCESS_WRITE_WHEN).toStrictEqual({ nextIssue: "claim", listControls: "runner" });
		for (const method of Object.keys(API_ACCESS_WRITE_WHEN) as (keyof ShipfrApi)[]) {
			expect(API_ACCESS[method]).toBe("read");
		}
	});

	it.each(writes)(
		"refuses %s with 403 access.read_only before it is checked, begun or run",
		async (method) => {
			const { send, calls, begun } = readSetup();
			for (const body of [validInputs[method], {}, { not: "a key it takes" }]) {
				const response = await send(API_ROUTES[method], { body, headers: asReader });
				expect(response.status).toBe(403);
				expect(await response.json()).toStrictEqual({
					ok: false,
					error: {
						code: "access.read_only",
						message: `This connection is read-only, and ${method} isn't open to it, so the service refused it. Nothing was written.`,
						hint: "Ask the person you work with to make this change.",
						details: { method, access: "read" },
						category: "validation_failed",
					},
				});
			}
			expect(calls).toStrictEqual([]);
			expect(begun).not.toHaveBeenCalled();
		},
	);

	it.each(reads)("answers %s as the token does", async (method) => {
		const { send, calls, begun } = readSetup();
		const {
			claim: _claim,
			runner: _runner,
			...input
		} = validInputs[method] as Record<string, unknown>;
		const response = await send(API_ROUTES[method], { body: input, headers: asReader });
		expect(response.status).toBe(200);
		expect(await response.json()).toStrictEqual(ok("done"));
		expect(calls.map(([name]) => name)).toStrictEqual([method]);
		expect(begun).toHaveBeenCalledOnce();
	});

	it.each([
		["nextIssue", "claim", true],
		["nextIssue", "claim", "yes"],
		["nextIssue", "claim", 0],
		["listControls", "runner", { name: "codex", controls: ["cancel"] }],
		["listControls", "runner", ""],
	] as const)("refuses %s given %s (%j): its writing form", async (method, key, value) => {
		const { send, calls, begun } = readSetup();
		const response = await send(API_ROUTES[method], {
			body: { scope, [key]: value },
			headers: asReader,
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			error: { code: "access.read_only", details: { method, access: "read" } },
		});
		expect(calls).toStrictEqual([]);
		expect(begun).not.toHaveBeenCalled();
	});

	it.each([
		["nextIssue", "claim", false],
		["nextIssue", "claim", null],
		["listControls", "runner", null],
	] as const)("answers %s with %s %j: its reading form", async (method, key, value) => {
		const { send, calls } = readSetup();
		const response = await send(API_ROUTES[method], {
			body: { scope, [key]: value },
			headers: asReader,
		});
		// The read token adds no check of its own: the schema judges the rest, as for the token.
		expect(response.status).not.toBe(403);
		const outcome = (await response.json()) as Outcome<unknown>;
		expect(outcome.ok || outcome.error.code !== "access.read_only").toBe(true);
		if (response.status === 200) expect(calls.map(([name]) => name)).toStrictEqual([method]);
	});

	it("refuses a write before the body's other checks: a review without the terminal mark, a page's via", async () => {
		const { send, calls } = readSetup();
		for (const [method, body] of [
			["reviewPlan", { scope, ref: "ATL-1", decision: "approved" }],
			["answerRequest", { scope, ref: "ATL-1", author: { actor: "dana", via: "web" } }],
			["createIssue", { allow_secret: "not a boolean", dry_run: true }],
		] as const) {
			const response = await send(API_ROUTES[method], { body, headers: asReader });
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: { code: "access.read_only" } });
		}
		expect(calls).toStrictEqual([]);
	});

	it("refuses the stop and the web key, and answers the status", async () => {
		const { send, onStop, read } = readSetup();
		const stop = await send(SERVICE_STOP_ROUTE, { body: {}, headers: asReader });
		expect(stop.status).toBe(403);
		expect(await stop.json()).toStrictEqual({
			ok: false,
			error: {
				code: "access.read_only",
				message: `This connection is read-only, and POST ${SERVICE_STOP_ROUTE} isn't open to it, so the service refused it. Nothing was written.`,
				hint: "Ask the person you work with to make this change.",
				details: { route: `POST ${SERVICE_STOP_ROUTE}`, access: "read" },
				category: "validation_failed",
			},
		});
		expect(onStop).not.toHaveBeenCalled();
		const key = await send(WEB_KEY_ROUTE, { method: "GET", headers: asReader });
		expect(key.status).toBe(403);
		expect(await key.json()).toMatchObject({
			error: { code: "access.read_only", details: { route: `GET ${WEB_KEY_ROUTE}` } },
		});
		expect(key.headers.get("cache-control")).toBe("no-store");
		expect(read).not.toHaveBeenCalled();
		// HEAD runs the GET handler: refused the same, with no body and the key never read (its file never made).
		for (const path of [WEB_KEY_ROUTE, "/v1/web/key/", "/v1/web//key"]) {
			const head = await send(path, { method: "HEAD", headers: asReader });
			expect([403, 404]).toContain(head.status);
		}
		const head = await send(WEB_KEY_ROUTE, { method: "HEAD", headers: asReader });
		expect(head.status).toBe(403);
		expect(await head.text()).toBe("");
		expect(read).not.toHaveBeenCalled();
		const headStop = await send(SERVICE_STOP_ROUTE, { method: "HEAD", headers: asReader });
		expect(headStop.status).not.toBe(200);
		expect(onStop).not.toHaveBeenCalled();
		const shown = await send(SERVICE_STATUS_ROUTE, { method: "GET", headers: asReader });
		expect(shown.status).toBe(200);
		// The full token still does both.
		expect((await send(WEB_KEY_ROUTE, { method: "GET" })).status).toBe(200);
		expect((await send(SERVICE_STOP_ROUTE, { body: {} })).status).toBe(200);
		expect(onStop).toHaveBeenCalledOnce();
	});

	it("is refused with 401 in a URL, as the token is, and never echoed", async () => {
		const { send, calls } = readSetup();
		for (const query of [`?read_token=${READ_TOKEN}`, "?READ_TOKEN=x", "?a=1&%20read_token=x"]) {
			const response = await send(`${API_ROUTES.listProjects}${query}`, {
				body: {},
				headers: asReader,
			});
			expect(response.status).toBe(401);
			const body = await response.json();
			expect(body).toMatchObject({
				error: { code: "service.refused", details: { reason: "token" } },
			});
			expect(JSON.stringify(body)).not.toContain(READ_TOKEN);
		}
		expect(calls).toStrictEqual([]);
	});

	it("is a token only where one was given: a service without one refuses it as a wrong token", async () => {
		const { api, calls } = recordingApi();
		const app = createServiceApp({ api, token: TOKEN, port: () => PORT, status, onStop: vi.fn() });
		const response = await app.request(`${BASE}${API_ROUTES.listProjects}`, {
			method: "POST",
			headers: { ...asReader, "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			error: { code: "service.refused", details: { reason: "token" } },
		});
		expect(calls).toStrictEqual([]);
	});

	it("never stands in for a page: a read token from a page is still the read token", async () => {
		const { send, calls } = readSetup();
		const response = await send(API_ROUTES.editIssue, {
			body: validInputs.editIssue,
			headers: { ...asReader, origin: BASE, "sec-fetch-site": "same-origin" },
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: { code: "access.read_only" } });
		expect(calls).toStrictEqual([]);
	});
});
