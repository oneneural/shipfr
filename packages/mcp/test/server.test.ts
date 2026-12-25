import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type {
	DocList,
	DocumentSummary,
	IssueList,
	IssueListItem,
	Outcome,
	ProjectDetail,
	ProjectList,
	ProjectListItem,
	ServerInfo,
	ShipfrApi,
} from "@shipfr/contracts";
import { NEXT_STEPS, REQUEST_WAIT_SECONDS_MAX } from "@shipfr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { MCP_PROTOCOL_VERSIONS, runMcpServer, TOOLS } from "../src/index.ts";

const CWD = "/home/dana/dev/atlas";
type Calls = [string, unknown][];

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

/** A doc list with `n` documents under one mount. */
function docs(n: number): DocList {
	const documents: DocumentSummary[] = Array.from({ length: n }, (_, i) => ({
		path: `docs/${i + 1}.md`,
		mount: "docs",
		title: `Doc ${i + 1}`,
		title_from: "heading",
		revision: `sha256:${String(i).padStart(64, "0")}`,
		size: 10,
		modified_at: "2026-12-01T00:00:00.000Z",
		id: null,
		status: null,
		type: null,
		owner: null,
		reviewed_at: null,
		review_state: null,
		superseded_by: null,
		archived_at: null,
	}));
	return {
		project: { uid: "u", key: "ATL", name: "Atlas", path: CWD, state: "ok" },
		mounts: [
			{ key: "docs", path: "docs", exclude: [], landing: null, state: "ok", document_count: n },
		],
		documents,
		total: n,
		archived_left_out: 0,
		next_cursor: null,
		skipped: [{ path: "docs/big.md", mount: "docs", reason: "too_large" }],
	};
}

function fakeApi(
	answers: Partial<Record<keyof ShipfrApi, Outcome<unknown> | (() => never)>> = {},
	calls: Calls = [],
): ShipfrApi {
	const answer =
		(name: keyof ShipfrApi) =>
		async (input?: unknown): Promise<never> => {
			calls.push([name, input]);
			const a = answers[name];
			if (typeof a === "function") return a();
			return (a ?? ok({ called: name })) as never;
		};
	return {
		addProject: answer("addProject"),
		relocateProject: answer("relocateProject"),
		detachCheckout: answer("detachCheckout"),
		archiveProject: answer("archiveProject"),
		reviewPlan: answer("reviewPlan"),
		listReviews: answer("listReviews"),
		addEvidence: answer("addEvidence"),
		listEvidence: answer("listEvidence"),
		askRequest: answer("askRequest"),
		showRequest: answer("showRequest"),
		listRequests: answer("listRequests"),
		answerRequest: answer("answerRequest"),
		withdrawRequest: answer("withdrawRequest"),
		cancelExecution: answer("cancelExecution"),
		retryExecution: answer("retryExecution"),
		showControl: answer("showControl"),
		listControls: answer("listControls"),
		ackControl: answer("ackControl"),
		unarchiveProject: answer("unarchiveProject"),
		unregisterProject: answer("unregisterProject"),
		createProject: answer("createProject"),
		home: answer("home"),
		setHome: answer("setHome"),
		listProjects: answer("listProjects"),
		showProject: answer("showProject"),
		workspace: answer("workspace"),
		listIssues: answer("listIssues"),
		readyIssues: answer("readyIssues"),
		projectHome: answer("projectHome"),
		nextIssue: answer("nextIssue"),
		showIssue: answer("showIssue"),
		issueContext: answer("issueContext"),
		editIssue: answer("editIssue"),
		createIssue: answer("createIssue"),
		addComment: answer("addComment"),
		listComments: answer("listComments"),
		addGitLink: answer("addGitLink"),
		listGitLinks: answer("listGitLinks"),
		listMilestones: answer("listMilestones"),
		showMilestone: answer("showMilestone"),
		createMilestone: answer("createMilestone"),
		editMilestone: answer("editMilestone"),
		rankMilestone: answer("rankMilestone"),
		listEpics: answer("listEpics"),
		showEpic: answer("showEpic"),
		createEpic: answer("createEpic"),
		editEpic: answer("editEpic"),
		listCycles: answer("listCycles"),
		showCycle: answer("showCycle"),
		createCycle: answer("createCycle"),
		editCycle: answer("editCycle"),
		moveUnfinished: answer("moveUnfinished"),
		bulkEditIssues: answer("bulkEditIssues"),
		listReleases: answer("listReleases"),
		showRelease: answer("showRelease"),
		createRelease: answer("createRelease"),
		editRelease: answer("editRelease"),
		releaseNotes: answer("releaseNotes"),
		releaseChangelog: answer("releaseChangelog"),
		listViews: answer("listViews"),
		showView: answer("showView"),
		saveView: answer("saveView"),
		editView: answer("editView"),
		removeView: answer("removeView"),
		claimIssue: answer("claimIssue"),
		renewClaim: answer("renewClaim"),
		releaseClaim: answer("releaseClaim"),
		revokeClaim: answer("revokeClaim"),
		resetClaims: answer("resetClaims"),
		listDocs: answer("listDocs"),
		createDoc: answer("createDoc"),
		updateDoc: answer("updateDoc"),
		appendDoc: answer("appendDoc"),
		renameDoc: answer("renameDoc"),
		showDoc: answer("showDoc"),
		listDocLinks: answer("listDocLinks"),
		showImage: answer("showImage"),
		mountDocs: answer("mountDocs"),
		unmountDocs: answer("unmountDocs"),
		search: answer("search"),
		indexStatus: answer("indexStatus"),
		rebuildIndex: answer("rebuildIndex"),
		showWorkflow: answer("showWorkflow"),
		useWorkflow: answer("useWorkflow"),
		validateWorkflow: answer("validateWorkflow"),
		listAgents: answer("listAgents"),
		listLiveClaims: answer("listLiveClaims"),
		addAgent: answer("addAgent"),
		showAgent: answer("showAgent"),
		removeAgent: answer("removeAgent"),
		startExecution: answer("startExecution"),
		listExecutions: answer("listExecutions"),
		listActivity: answer("listActivity"),
		showExecution: answer("showExecution"),
		resumeExecution: answer("resumeExecution"),
		postProgress: answer("postProgress"),
		postHandoff: answer("postHandoff"),
		submitIssue: answer("submitIssue"),
		rankIssue: answer("rankIssue"),
		importBacklog: answer("importBacklog"),
		checkImportBundle: answer("checkImportBundle"),
		exportBundle: answer("exportBundle"),
		createBackup: answer("createBackup"),
		listBackups: answer("listBackups"),
		collectDiagnostics: answer("collectDiagnostics"),
		checkHealth: answer("checkHealth"),
		restoreBackup: answer("restoreBackup"),
		upgradeProject: answer("upgradeProject"),
		importBundle: answer("importBundle"),
		importFile: answer("importFile"),
		showSettings: answer("showSettings"),
		setSettings: answer("setSettings"),
		pruneProject: answer("pruneProject"),
		bindRepository: answer("bindRepository"),
		unbindRepository: answer("unbindRepository"),
	};
}

/** The session's token: made by the app for each `mcp start`; no tool takes or returns it. */
const TOKEN = "s".repeat(43);

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
	for (const item of open.splice(0)) await item.close();
});

async function connect(
	api: ShipfrApi,
	clientOptions: ConstructorParameters<typeof Client>[1] = {},
	serviceVersion?: () => Promise<string | null>,
): Promise<Client> {
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	const server = runMcpServer({
		api,
		cwd: CWD,
		version: "1.2.3",
		transport: serverSide,
		holder: { token: TOKEN, actor: "ship-cl" },
		...(serviceVersion === undefined ? {} : { serviceVersion }),
	});
	open.push(server);
	const client = new Client({ name: "test", version: "0" }, clientOptions);
	await client.connect(clientSide);
	open.push(client);
	return client;
}

/** Calls a tool and returns its envelope, checking the text block holds the same JSON. */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
	const result = await client.callTool({ name, arguments: args });
	const content = result.content as { type: string; text: string }[];
	expect(content).toHaveLength(1);
	expect(content[0]?.type).toBe("text");
	expect(JSON.parse(content[0]?.text ?? "")).toStrictEqual(result.structuredContent);
	return { envelope: result.structuredContent as Record<string, unknown>, isError: result.isError };
}

describe("tools/list", () => {
	it("lists the seventy-eight tools with titles, annotations and object input schemas", async () => {
		const client = await connect(fakeApi());
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name)).toStrictEqual([
			"project_list",
			"project_show",
			"workflow_show",
			"issue_list",
			"issue_ready",
			"issue_next",
			"issue_show",
			"issue_context",
			"doc_list",
			"doc_show",
			"doc_links",
			"search",
			"issue_create",
			"issue_comment",
			"issue_comments",
			"issue_link",
			"issue_links",
			"issue_evidence",
			"issue_ask",
			"request_show",
			"request_list",
			"request_answer",
			"request_withdraw",
			"execution_cancel",
			"execution_retry",
			"control_list",
			"control_ack",
			"issue_edit",
			"issue_bulk_edit",
			"issue_move",
			"issue_rank",
			"issue_block",
			"issue_unblock",
			"issue_dep_add",
			"issue_dep_remove",
			"issue_criteria",
			"issue_section",
			"issue_claim",
			"issue_renew",
			"issue_release",
			"execution_list",
			"activity_list",
			"execution_show",
			"execution_resume",
			"execution_progress",
			"execution_handoff",
			"issue_submit",
			"doc_create",
			"doc_update",
			"doc_append",
			"doc_rename",
			"doc_mount",
			"doc_unmount",
			"milestone_list",
			"milestone_show",
			"milestone_create",
			"milestone_edit",
			"milestone_rank",
			"epic_list",
			"epic_show",
			"epic_create",
			"epic_edit",
			"cycle_list",
			"cycle_show",
			"cycle_create",
			"cycle_edit",
			"release_list",
			"release_show",
			"release_create",
			"release_edit",
			"view_list",
			"backup_create",
			"backup_list",
			"backup_restore",
			"project_upgrade",
			"settings_show",
			"health_check",
			"server_info",
		]);
		for (const t of tools) {
			expect(t.title).toBeTruthy();
			expect(t.description).toBeTruthy();
			expect(t.inputSchema.type).toBe("object");
			expect(t.annotations?.openWorldHint).toBe(false);
		}
		const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
		expect(byName.issue_list?.annotations?.readOnlyHint).toBe(true);
		expect(byName.issue_ready?.annotations?.readOnlyHint).toBe(true);
		expect(Object.keys(byName.issue_ready?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"limit",
			"cursor",
		]);
		expect(byName.issue_next?.annotations?.readOnlyHint).toBe(false);
		expect(Object.keys(byName.issue_next?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"claim",
			"lease_minutes",
			"start",
			"runner",
			"workspace",
			"folder",
			"dispatch_key",
			"retry_of",
			"idempotency_key",
		]);
		expect(byName.workflow_show?.annotations?.readOnlyHint).toBe(true);
		expect(byName.server_info?.annotations?.readOnlyHint).toBe(true);
		expect(byName.health_check?.annotations?.readOnlyHint).toBe(true);
		expect(Object.keys(byName.health_check?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"links",
		]);
		// A backup writes only into the data folder's backups/, never a path the caller names (ADR 0032).
		expect(byName.backup_create?.annotations?.readOnlyHint).toBe(false);
		expect(Object.keys(byName.backup_create?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"review_key",
			"dry_run",
		]);
		expect(byName.backup_list?.annotations?.readOnlyHint).toBe(true);
		// A restore writes a new folder in the home and never trusts the backup's review key (ADR 0032).
		expect(byName.backup_restore?.annotations?.readOnlyHint).toBe(false);
		expect(Object.keys(byName.backup_restore?.inputSchema.properties ?? {})).toStrictEqual([
			"backup",
			"folder",
			"mode",
		]);
		expect(Object.keys(byName.backup_list?.inputSchema.properties ?? {})).toStrictEqual([]);
		expect(Object.keys(byName.server_info?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
		]);
		expect(byName.doc_list?.annotations?.readOnlyHint).toBe(true);
		expect(byName.doc_show?.annotations?.readOnlyHint).toBe(true);
		expect(byName.doc_show?.inputSchema.required).toStrictEqual(["path"]);
		expect(byName.search?.annotations?.readOnlyHint).toBe(true);
		// The query is optional since filters alone can list (SHIP-311.2).
		expect(byName.search?.inputSchema.required).toBeUndefined();
		expect(Object.keys(byName.search?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"query",
			"kind",
			"type",
			"status",
			"label",
			"assignee",
			"claimed_by",
			"all",
			"archived",
			"limit",
			"cursor",
		]);
		expect(byName.issue_edit?.annotations).toMatchObject({
			readOnlyHint: false,
			destructiveHint: false,
		});
		expect(byName.issue_edit?.inputSchema.required).toStrictEqual(["ref", "expected_revision"]);
		expect(byName.issue_create?.inputSchema.required).toStrictEqual(["title"]);
		expect(byName.issue_show?.inputSchema.required).toStrictEqual(["ref"]);
		expect(Object.keys(byName.issue_edit?.inputSchema.properties ?? {})).toStrictEqual([
			"allow_secret",
			"project",
			"ref",
			"expected_revision",
			"title",
			"type",
			"parent",
			"milestone",
			"epic",
			"cycle",
			"release",
			"status",
			"priority",
			"assignee",
			"delegate",
			"due",
			"labels",
			"add_labels",
			"remove_labels",
			"documents",
			"add_documents",
			"remove_documents",
			"add_related",
			"remove_related",
			"duplicate_of",
			"keep_status",
			"estimate",
			"body",
			"idempotency_key",
		]);
		expect(Object.keys(byName.issue_create?.inputSchema.properties ?? {})).toContain(
			"idempotency_key",
		);
		expect(Object.keys(byName.issue_create?.inputSchema.properties ?? {})).toContain("documents");
		// SHIP-305.1: the CLI's arguments, `doc mount <path>` and `doc unmount <key>`.
		expect(Object.keys(byName.doc_mount?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"path",
			"key",
			"exclude",
			"landing",
			"expected_revision",
			"idempotency_key",
		]);
		expect(byName.doc_mount?.inputSchema.required).toStrictEqual(["path"]);
		expect(Object.keys(byName.doc_unmount?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"key",
			"expected_revision",
			"idempotency_key",
		]);
		expect(byName.doc_unmount?.inputSchema.required).toStrictEqual(["key"]);
		for (const name of ["doc_mount", "doc_unmount"]) {
			expect(byName[name]?.annotations?.readOnlyHint).toBe(false);
		}
		expect(byName.issue_list?.inputSchema.additionalProperties).toBe(false);
		// The token and the actor come from the server, never from the agent.
		expect(Object.keys(byName.issue_claim?.inputSchema.properties ?? {})).toStrictEqual([
			"allow_secret",
			"project",
			"ref",
			"lease_minutes",
			"start",
			"runner",
			"workspace",
			"folder",
			"dispatch_key",
			"retry_of",
		]);
		expect(Object.keys(byName.issue_renew?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"ref",
			"lease_minutes",
		]);
		for (const name of ["execution_list", "execution_show"]) {
			expect(byName[name]?.annotations?.readOnlyHint).toBe(true);
		}
		expect(byName.execution_show?.inputSchema.required).toStrictEqual(["ref"]);
		for (const name of ["execution_progress", "execution_handoff"]) {
			expect(byName[name]?.annotations?.readOnlyHint).toBe(false);
		}
		expect(byName.execution_progress?.inputSchema.required).toStrictEqual(["ref", "summary"]);
		expect(Object.keys(byName.execution_progress?.inputSchema.properties ?? {})).toStrictEqual([
			"allow_secret",
			"project",
			"ref",
			"phase",
			"summary",
			"links",
			"blocker",
			"checkout",
			"workspace",
			"folder",
			"idempotency_key",
		]);
		expect(byName.execution_handoff?.inputSchema.required).toStrictEqual([
			"ref",
			"done",
			"remaining",
			"next_step",
		]);
		expect(Object.keys(byName.execution_handoff?.inputSchema.properties ?? {})).toStrictEqual([
			"allow_secret",
			"project",
			"ref",
			"branch",
			"revision",
			"summary",
			"done",
			"remaining",
			"files",
			"decisions",
			"checks_run",
			"problems",
			"next_step",
			"open_input",
			"checkout",
			"workspace",
			"folder",
			"idempotency_key",
		]);
		expect(Object.keys(byName.execution_list?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"issue",
			"agent",
			"live",
			"limit",
			"cursor",
		]);
		expect(Object.keys(byName.issue_release?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"ref",
			"control",
		]);
		// ADR 0030: the control tools; a runner's control_list records its check-in, so none is read-only.
		expect(Object.keys(byName.control_list?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"issue",
			"execution",
			"state",
			"runner",
			"instance",
			"since",
		]);
		expect(byName.control_ack?.inputSchema.required).toStrictEqual(["id", "outcome"]);
		expect(byName.execution_cancel?.inputSchema.required).toStrictEqual(["ref"]);
		for (const name of ["execution_cancel", "execution_retry", "control_list", "control_ack"]) {
			expect(byName[name]?.annotations?.readOnlyHint, name).toBe(false);
		}
		expect(byName.issue_block?.inputSchema.required).toStrictEqual([
			"ref",
			"expected_revision",
			"type",
			"reason",
			"next_action",
		]);
		expect(byName.issue_unblock?.inputSchema.required).toStrictEqual(["ref", "expected_revision"]);
		expect(byName.issue_block?.annotations).toMatchObject({ readOnlyHint: false });
		for (const name of ["issue_dep_add", "issue_dep_remove"]) {
			expect(byName[name]?.inputSchema.required).toStrictEqual(["ref", "on", "expected_revision"]);
			expect(byName[name]?.annotations).toMatchObject({ readOnlyHint: false });
		}
		expect(byName.issue_criteria?.inputSchema.required).toStrictEqual([
			"ref",
			"section",
			"action",
			"expected_revision",
		]);
		expect(byName.issue_criteria?.annotations).toMatchObject({ readOnlyHint: false });
		// issue_submit: the summary and the revision the agent read; the holder is the session's (ADR 0014).
		expect(byName.issue_submit?.annotations).toMatchObject({ readOnlyHint: false });
		expect(byName.issue_submit?.inputSchema.required).toStrictEqual([
			"ref",
			"summary",
			"expected_revision",
		]);
		expect(Object.keys(byName.issue_submit?.inputSchema.properties ?? {})).toStrictEqual([
			"allow_secret",
			"project",
			"ref",
			"summary",
			"revision",
			"branch",
			"to",
			"keep_claim",
			"check",
			"folder",
			"expected_revision",
			"idempotency_key",
		]);
		// issue_move checks or moves; nothing over MCP overrides the workflow (ADR 0012).
		expect(byName.issue_move?.inputSchema.required).toStrictEqual([
			"ref",
			"to",
			"expected_revision",
		]);
		expect(Object.keys(byName.issue_move?.inputSchema.properties ?? {})).toStrictEqual([
			"allow_secret",
			"project",
			"ref",
			"to",
			"check",
			"reopen_reason",
			"expected_revision",
			"idempotency_key",
		]);
		for (const t of tools) expect(JSON.stringify(t.inputSchema)).not.toContain("override");
		expect(Object.keys(byName.issue_create?.inputSchema.properties ?? {})).toContain(
			"acceptance_criteria",
		);
		expect(JSON.stringify(tools)).not.toContain(TOKEN);
	});

	it("gives instructions that point agents at revisions and codes", async () => {
		const client = await connect(fakeApi());
		expect(client.getInstructions()).toContain("expected_revision");
		expect(client.getInstructions()).toContain("conflict.stale_revision");
		expect(client.getInstructions()).toContain("idempotency_key");
		expect(client.getInstructions()).toContain("issue_claim");
		expect(client.getInstructions()).toContain("issue_ready");
		expect(client.getInstructions()).toContain("issue_next");
		expect(client.getInstructions()).toContain("issue_block");
		expect(client.getInstructions()).toContain("search");
		expect(client.getServerVersion()).toMatchObject({ name: "shipfr", version: "1.2.3" });
	});
});

describe("issue_context", () => {
	it("is a read that sends the session's holder, and gives the Markdown pack as its text block", async () => {
		const calls: Calls = [];
		const pack = {
			pack_revision: "sha256:00",
			markdown: "# Context for ATL-1: Sign in\n\n## Issue\n",
		};
		const client = await connect(fakeApi({ issueContext: ok(pack) }, calls));
		const { tools } = await client.listTools();
		const listed = tools.find((t) => t.name === "issue_context");
		expect(listed?.annotations?.readOnlyHint).toBe(true);
		expect(Object.keys(listed?.inputSchema.properties ?? {})).toStrictEqual([
			"project",
			"ref",
			"budget_bytes",
			"format",
		]);
		const result = await client.callTool({
			name: "issue_context",
			arguments: { ref: "ATL-1", budget_bytes: 2048 },
		});
		expect(calls).toStrictEqual([
			[
				"issueContext",
				{
					scope: { cwd: CWD },
					ref: "ATL-1",
					budget_bytes: 2048,
					holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
				},
			],
		]);
		expect(result.content).toStrictEqual([{ type: "text", text: pack.markdown }]);
		expect(result.structuredContent).toMatchObject({
			ok: true,
			command: "issue.context",
			data: pack,
		});
		expect(result.structuredContent).not.toHaveProperty("meta.attribution");
	});

	it("gives the envelope as its text block for the json format and for an error", async () => {
		const sections = ok({ pack_revision: "sha256:00", sections: {} });
		const client = await connect(fakeApi({ issueContext: sections }));
		const json = await call(client, "issue_context", { ref: "ATL-1", format: "json" });
		expect(json.envelope).toMatchObject({ ok: true, data: { sections: {} } });
		const refused = await connect(
			fakeApi({
				issueContext: {
					ok: false,
					error: { code: "context.budget_too_small", message: "Too small." },
				},
			}),
		);
		const failed = await call(refused, "issue_context", { ref: "ATL-1", budget_bytes: 1024 });
		expect(failed.isError).toBe(true);
		expect(failed.envelope).toMatchObject({ error: { code: "context.budget_too_small" } });
	});

	it("refuses a format other than markdown or json", async () => {
		const client = await connect(fakeApi());
		const { envelope } = await call(client, "issue_context", { ref: "ATL-1", format: "yaml" });
		expect(envelope).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});
});

describe("each tool calls ShipfrApi with the scope and its fields", () => {
	it.each([
		["project_list", {}, "listProjects", undefined],
		["project_show", {}, "showProject", { cwd: CWD }],
		["project_show", { project: "ATL" }, "showProject", { cwd: CWD, project: "ATL" }],
		["workflow_show", {}, "showWorkflow", { scope: { cwd: CWD } }],
		["workflow_show", { project: "ATL" }, "showWorkflow", { scope: { cwd: CWD, project: "ATL" } }],
		["issue_show", { ref: "atl-1" }, "showIssue", { scope: { cwd: CWD }, ref: "atl-1" }],
		["issue_ready", {}, "readyIssues", { scope: { cwd: CWD } }],
		[
			"issue_ready",
			{ project: "ATL", limit: 5, cursor: "c1" },
			"readyIssues",
			{ scope: { cwd: CWD, project: "ATL" }, limit: 5, cursor: "c1" },
		],
		["issue_next", {}, "nextIssue", { scope: { cwd: CWD } }],
		["execution_list", {}, "listExecutions", { scope: { cwd: CWD } }],
		[
			"execution_list",
			{ project: "ATL", issue: "ATL-1", agent: "ship-cl", live: true, limit: 5, cursor: "c1" },
			"listExecutions",
			{
				scope: { cwd: CWD, project: "ATL" },
				issue: "ATL-1",
				agent: "ship-cl",
				live: true,
				limit: 5,
				cursor: "c1",
			},
		],
		[
			"execution_show",
			{ ref: "atl-1-e1", limit: 3 },
			"showExecution",
			{ scope: { cwd: CWD }, ref: "atl-1-e1", limit: 3 },
		],
		[
			"execution_progress",
			{ ref: "ATL-1", phase: "build", summary: "S", links: ["ATL-2"], idempotency_key: "k-p" },
			"postProgress",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				phase: "build",
				summary: "S",
				links: ["ATL-2"],
				idempotency_key: "k-p",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"execution_handoff",
			{
				project: "ATL",
				ref: "ATL-1-e1",
				branch: "b",
				done: "D",
				remaining: "R",
				next_step: "N",
				checks_run: ["pnpm test: ok"],
				open_input: "Q?",
			},
			"postHandoff",
			{
				scope: { cwd: CWD, project: "ATL" },
				ref: "ATL-1-e1",
				branch: "b",
				done: "D",
				remaining: "R",
				next_step: "N",
				checks_run: ["pnpm test: ok"],
				open_input: "Q?",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_submit",
			{
				ref: "ATL-1",
				summary: "S",
				revision: "4f2a9c1",
				branch: "b",
				keep_claim: true,
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-s",
			},
			"submitIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				summary: "S",
				revision: "4f2a9c1",
				branch: "b",
				keep_claim: true,
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-s",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_next",
			{ project: "ATL", lease_minutes: 30 },
			"nextIssue",
			{ scope: { cwd: CWD, project: "ATL" }, lease_minutes: 30 },
		],
		["doc_show", { path: "docs/a.md" }, "showDoc", { scope: { cwd: CWD }, path: "docs/a.md" }],
		["doc_links", {}, "listDocLinks", { scope: { cwd: CWD }, problems: true, limit: 50 }],
		[
			"doc_links",
			{ project: "ATL", problems: false, limit: 10, cursor: "c-1" },
			"listDocLinks",
			{ scope: { cwd: CWD, project: "ATL" }, problems: false, limit: 10, cursor: "c-1" },
		],
		[
			"doc_create",
			{ project: "ATL", path: "decisions", series: "decision", title: "T", body: "B\n" },
			"createDoc",
			{
				scope: { cwd: CWD, project: "ATL" },
				path: "decisions",
				series: "decision",
				title: "T",
				body: "B\n",
				// Who saves it, for the activity log (ADR 0024): the session's actor, never an argument.
				actor: "ship-cl",
			},
		],
		[
			"doc_mount",
			{
				project: "ATL",
				path: "docs",
				key: "guides",
				exclude: ["drafts"],
				landing: "README.md",
				expected_revision: "sha256:abc",
				idempotency_key: "k-m",
			},
			"mountDocs",
			{
				scope: { cwd: CWD, project: "ATL" },
				path: "docs",
				key: "guides",
				exclude: ["drafts"],
				landing: "README.md",
				expected_revision: "sha256:abc",
				idempotency_key: "k-m",
				// Who mounts it, for the activity log (SHIP-314.4): the session's actor, never an argument.
				actor: "ship-cl",
			},
		],
		["doc_mount", { path: "." }, "mountDocs", { scope: { cwd: CWD }, path: ".", actor: "ship-cl" }],
		[
			"doc_unmount",
			{ key: "docs", expected_revision: "sha256:abc", idempotency_key: "k-u" },
			"unmountDocs",
			{
				scope: { cwd: CWD },
				key: "docs",
				expected_revision: "sha256:abc",
				idempotency_key: "k-u",
				actor: "ship-cl",
			},
		],
		[
			"issue_create",
			{ title: "T", documents: ["docs/spec.md", "README.md"] },
			"createIssue",
			{
				scope: { cwd: CWD },
				title: "T",
				documents: ["docs/spec.md", "README.md"],
				actor: "ship-cl",
			},
		],
		[
			"doc_append",
			{
				path: "docs/guide.md",
				expected_revision: "sha256:abc",
				heading: "Notes",
				heading_line: 9,
				text: "More.",
			},
			"appendDoc",
			{
				scope: { cwd: CWD },
				path: "docs/guide.md",
				expected_revision: "sha256:abc",
				heading: "Notes",
				heading_line: 9,
				text: "More.",
				actor: "ship-cl",
			},
		],
		[
			"doc_rename",
			{ from: "docs/a.md", to: "docs/b.md" },
			"renameDoc",
			{ scope: { cwd: CWD }, from: "docs/a.md", to: "docs/b.md", dry_run: true, actor: "ship-cl" },
		],
		[
			"doc_rename",
			{ from: "docs/a.md", to: "docs/b.md", plan: "sha256:abc", allow_broken: true },
			"renameDoc",
			{
				scope: { cwd: CWD },
				from: "docs/a.md",
				to: "docs/b.md",
				plan: "sha256:abc",
				allow_broken: true,
				actor: "ship-cl",
			},
		],
		[
			"doc_update",
			{ path: "decision-3", expected_revision: "sha256:abc", status: "accepted", date: null },
			"updateDoc",
			{
				scope: { cwd: CWD },
				path: "decision-3",
				expected_revision: "sha256:abc",
				status: "accepted",
				date: null,
				actor: "ship-cl",
			},
		],
		[
			"doc_update",
			{
				path: "docs/spec.md",
				expected_revision: "sha256:abc",
				type: "spec",
				owner: null,
				superseded_by: "docs/spec-v2.md",
				review: true,
			},
			"updateDoc",
			{
				scope: { cwd: CWD },
				path: "docs/spec.md",
				expected_revision: "sha256:abc",
				type: "spec",
				owner: null,
				superseded_by: "docs/spec-v2.md",
				review: true,
				actor: "ship-cl",
			},
		],
		[
			"activity_list",
			{ all: true, actor: "dana", kind: ["issue.moved"], limit: 5, cursor: "9" },
			"listActivity",
			{
				scope: { cwd: CWD },
				all: true,
				actor: "dana",
				kind: ["issue.moved"],
				limit: 5,
				cursor: "9",
			},
		],
		[
			"doc_list",
			{ series: "decision", status: "proposed" },
			"listDocs",
			{ scope: { cwd: CWD }, series: "decision", status: "proposed", limit: 50 },
		],
		[
			"issue_list",
			{ milestone: "m-1" },
			"listIssues",
			{ scope: { cwd: CWD }, milestone: "m-1", limit: 50 },
		],
		[
			"issue_list",
			{ epic: "none" },
			"listIssues",
			{ scope: { cwd: CWD }, epic: "none", limit: 50 },
		],
		[
			"issue_list",
			{ view: "view-1", label: ["web"] },
			"listIssues",
			{ scope: { cwd: CWD }, view: "view-1", label: ["web"], limit: 50 },
		],
		["epic_show", { ref: "epic-1" }, "showEpic", { scope: { cwd: CWD }, ref: "epic-1" }],
		[
			"epic_create",
			{ project: "ATL", title: "Sign in", due: "2027-01-15", idempotency_key: "k-e" },
			"createEpic",
			{
				scope: { cwd: CWD, project: "ATL" },
				title: "Sign in",
				due: "2027-01-15",
				idempotency_key: "k-e",
				actor: "ship-cl",
			},
		],
		[
			"epic_edit",
			{ ref: "epic-1", status: "canceled", due: null, expected_revision: "sha256:abcdefabcdef" },
			"editEpic",
			{
				scope: { cwd: CWD },
				ref: "epic-1",
				status: "canceled",
				due: null,
				expected_revision: "sha256:abcdefabcdef",
				actor: "ship-cl",
			},
		],
		[
			"release_edit",
			{
				ref: "0.12.0",
				status: "released",
				leave_out: true,
				expected_revision: "sha256:abcdefabcdef",
			},
			"editRelease",
			{
				scope: { cwd: CWD },
				ref: "0.12.0",
				status: "released",
				leave_out: true,
				expected_revision: "sha256:abcdefabcdef",
				actor: "ship-cl",
			},
		],
		[
			"release_edit",
			{ ref: "0.12.0", regenerate_notes: true, expected_revision: "sha256:abcdefabcdef" },
			"editRelease",
			{
				scope: { cwd: CWD },
				ref: "0.12.0",
				regenerate_notes: true,
				expected_revision: "sha256:abcdefabcdef",
				actor: "ship-cl",
			},
		],
		[
			"release_list",
			{ project: "ATL", format: "changelog" },
			"releaseChangelog",
			{ scope: { cwd: CWD, project: "ATL" } },
		],
		[
			"issue_edit",
			{ ref: "ATL-1", epic: "epic-1", expected_revision: "sha256:abcdefabcdef" },
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				epic: "epic-1",
				expected_revision: "sha256:abcdefabcdef",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		["milestone_show", { ref: "m-1" }, "showMilestone", { scope: { cwd: CWD }, ref: "m-1" }],
		[
			"milestone_create",
			{ project: "ATL", title: "Launch", due: "2026-12-20", idempotency_key: "k-m" },
			"createMilestone",
			{
				scope: { cwd: CWD, project: "ATL" },
				title: "Launch",
				due: "2026-12-20",
				idempotency_key: "k-m",
				actor: "ship-cl",
			},
		],
		[
			"milestone_edit",
			{ ref: "m-1", status: "done", due: null, expected_revision: "sha256:abcdefabcdef" },
			"editMilestone",
			{
				scope: { cwd: CWD },
				ref: "m-1",
				status: "done",
				due: null,
				expected_revision: "sha256:abcdefabcdef",
				actor: "ship-cl",
			},
		],
		[
			"milestone_rank",
			{ ref: "m-11", to: "after", anchor: "m-7", idempotency_key: "k-mr" },
			"rankMilestone",
			{
				scope: { cwd: CWD },
				ref: "m-11",
				to: "after",
				anchor: "m-7",
				idempotency_key: "k-mr",
				actor: "ship-cl",
			},
		],
		[
			"doc_list",
			{ project: "ATL", mount: "docs" },
			"listDocs",
			{ scope: { cwd: CWD, project: "ATL" }, mount: "docs", limit: 50 },
		],
		[
			"issue_list",
			{ project: "/x", status: ["todo", "In Progress"] },
			"listIssues",
			{ scope: { cwd: CWD, project: "/x" }, status: ["todo", "In Progress"], limit: 50 },
		],
		[
			"issue_list",
			{ blocked: true, limit: 3, cursor: "c1" },
			"listIssues",
			{ scope: { cwd: CWD }, blocked: true, limit: 3, cursor: "c1" },
		],
		[
			"issue_block",
			{
				ref: "ATL-1",
				expected_revision: "sha256:abcdefabcdef",
				type: "decision",
				reason: "Which provider?",
				next_action: "Dana picks one",
				owner: "dana",
				idempotency_key: "k-2",
			},
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				expected_revision: "sha256:abcdefabcdef",
				blocked: true,
				blocked_type: "decision",
				blocked_reason: "Which provider?",
				blocked_next_action: "Dana picks one",
				blocked_owner: "dana",
				idempotency_key: "k-2",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_move",
			{
				ref: "ATL-1",
				to: "review",
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-4",
			},
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				status: "review",
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-4",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_move",
			{ ref: "ATL-1", to: "In Progress", check: true, expected_revision: "sha256:abcdefabcdef" },
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				status: "In Progress",
				expected_revision: "sha256:abcdefabcdef",
				check: true,
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_rank",
			{ ref: "ATL-1", to: "after", anchor: "ATL-2", idempotency_key: "k-r" },
			"rankIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				to: "after",
				anchor: "ATL-2",
				idempotency_key: "k-r",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_unblock",
			{ ref: "ATL-1", expected_revision: "sha256:abcdefabcdef" },
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				expected_revision: "sha256:abcdefabcdef",
				blocked: false,
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_dep_add",
			{
				ref: "ATL-2",
				on: ["ATL-1"],
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-3",
			},
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-2",
				expected_revision: "sha256:abcdefabcdef",
				add_blocked_by: ["ATL-1"],
				idempotency_key: "k-3",
			},
		],
		[
			"issue_dep_remove",
			{ ref: "ATL-2", on: ["ATL-1", "atl-3"], expected_revision: "sha256:abcdefabcdef" },
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-2",
				expected_revision: "sha256:abcdefabcdef",
				remove_blocked_by: ["ATL-1", "atl-3"],
			},
		],
		[
			"issue_criteria",
			{
				ref: "ATL-2",
				section: "definition_of_done",
				action: "add",
				texts: ["Docs updated"],
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-9",
			},
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-2",
				expected_revision: "sha256:abcdefabcdef",
				criteria: { section: "definition_of_done", action: "add", texts: ["Docs updated"] },
				idempotency_key: "k-9",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_create",
			{
				title: "T",
				status: "review",
				priority: "high",
				assignee: "dana",
				labels: ["a", "b"],
				estimate: { value: 2, unit: "days" },
				due: "2026-12-15",
				body: "Hi\n",
			},
			"createIssue",
			{
				scope: { cwd: CWD },
				title: "T",
				status: "review",
				priority: "high",
				assignee: "dana",
				labels: ["a", "b"],
				estimate: { value: 2, unit: "days" },
				due: "2026-12-15",
				body: "Hi\n",
				actor: "ship-cl",
			},
		],
		[
			"issue_edit",
			{
				ref: "ATL-1",
				expected_revision: "sha256:abcdefabcdef",
				priority: null,
				assignee: null,
				due: null,
				labels: null,
				estimate: null,
				add_labels: [],
				title: "New",
				idempotency_key: "k-1",
			},
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				expected_revision: "sha256:abcdefabcdef",
				priority: null,
				assignee: null,
				due: null,
				labels: null,
				estimate: null,
				add_labels: [],
				title: "New",
				idempotency_key: "k-1",
				// The session's holder, never an argument (SHIP-39).
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			// Related issues and a duplicate (ADR 0031) go through issue_edit, with the session's holder for the move.
			"issue_edit",
			{
				ref: "ATL-1",
				expected_revision: "sha256:abcdefabcdef",
				add_related: ["WEB-7"],
				remove_related: ["ATL-3"],
				duplicate_of: "ATL-2",
				keep_status: true,
			},
			"editIssue",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				expected_revision: "sha256:abcdefabcdef",
				add_related: ["WEB-7"],
				remove_related: ["ATL-3"],
				duplicate_of: "ATL-2",
				keep_status: true,
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_comment",
			{ ref: "ATL-1", body: "Looks good.\n", idempotency_key: "k-c" },
			"addComment",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				body: "Looks good.\n",
				// The session's attribution without its token (ADR 0021): never an argument.
				author: { actor: "ship-cl", via: "mcp test" },
				idempotency_key: "k-c",
			},
		],
		[
			"issue_ask",
			{
				ref: "ATL-1",
				kind: "decision",
				title: "Which threshold?",
				options: [
					{ key: "1m", label: "After 1 minute" },
					{ key: "5m", label: "After 5 minutes", description: "Fewer false alarms" },
				],
				body: "Context.",
				answer_by: "person",
				to: "jo",
				idempotency_key: "k-q",
			},
			"askRequest",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				kind: "decision",
				title: "Which threshold?",
				options: [
					{ key: "1m", label: "After 1 minute" },
					{ key: "5m", label: "After 5 minutes", description: "Fewer false alarms" },
				],
				body: "Context.",
				answer_by: "person",
				to: "jo",
				idempotency_key: "k-q",
				// The session's attribution without its token (ADR 0029): never an argument.
				author: { actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"request_list",
			{ issue: "ATL-1", state: ["pending", "answered"] },
			"listRequests",
			{ scope: { cwd: CWD }, issue: "ATL-1", state: ["pending", "answered"] },
		],
		[
			"request_answer",
			{ id: "ATL-1-q1", request_revision: "sha256:abc", option: "5m", body: "Note." },
			"answerRequest",
			{
				scope: { cwd: CWD },
				id: "ATL-1-q1",
				request_revision: "sha256:abc",
				option: "5m",
				body: "Note.",
				author: { actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"request_withdraw",
			{ id: "ATL-1-q1", request_revision: "sha256:abc", reason: "Not needed." },
			"withdrawRequest",
			{
				scope: { cwd: CWD },
				id: "ATL-1-q1",
				request_revision: "sha256:abc",
				reason: "Not needed.",
				author: { actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"execution_cancel",
			{ ref: "ATL-1-e1", reason: "Wrong branch.", idempotency_key: "k-1" },
			"cancelExecution",
			{
				scope: { cwd: CWD },
				ref: "ATL-1-e1",
				reason: "Wrong branch.",
				idempotency_key: "k-1",
				author: { actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"execution_retry",
			{ ref: "ATL-1" },
			"retryExecution",
			{ scope: { cwd: CWD }, ref: "ATL-1", author: { actor: "ship-cl", via: "mcp test" } },
		],
		[
			"control_list",
			{ runner: "herdr", instance: "pane-2", state: ["pending", "blocked"] },
			"listControls",
			{ scope: { cwd: CWD }, runner: "herdr", instance: "pane-2", state: ["pending", "blocked"] },
		],
		[
			"control_ack",
			{ id: "ATL-1-e1-c1", outcome: "refused", reason: "Nearly done.", runner: "herdr" },
			"ackControl",
			{
				scope: { cwd: CWD },
				id: "ATL-1-e1-c1",
				outcome: "refused",
				reason: "Nearly done.",
				runner: "herdr",
				author: { actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_link",
			{
				ref: "ATL-1",
				kind: "pull_request",
				url: "https://github.com/acme/atlas/pull/812",
				branch: "atl-1",
				paths: ["src/a.ts"],
				idempotency_key: "k-g",
			},
			"addGitLink",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				kind: "pull_request",
				url: "https://github.com/acme/atlas/pull/812",
				branch: "atl-1",
				paths: ["src/a.ts"],
				idempotency_key: "k-g",
				// The session's attribution without its token (ADR 0028): never an argument.
				author: { actor: "ship-cl", via: "mcp test" },
			},
		],
		[
			"issue_link",
			{ ref: "ATL-1", checkout: true, base: "main" },
			"addGitLink",
			{
				// The session's folder: the checkout core reads.
				scope: { cwd: CWD },
				ref: "ATL-1",
				checkout: true,
				base: "main",
				author: { actor: "ship-cl", via: "mcp test" },
			},
		],
		["issue_links", { ref: "ATL-1" }, "listGitLinks", { scope: { cwd: CWD }, ref: "ATL-1" }],
		[
			"issue_evidence",
			{
				ref: "ATL-1",
				criteria: ["AC-1", "AC-4"],
				outcome: "passed",
				source: "pnpm test",
				artifact: "test-output.log",
				idempotency_key: "k-e",
			},
			"addEvidence",
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				criteria: ["AC-1", "AC-4"],
				outcome: "passed",
				source: "pnpm test",
				artifact: "test-output.log",
				idempotency_key: "k-e",
				// The session's attribution without its token (ADR 0026): provenance is derived from it, never an argument.
				author: { actor: "ship-cl", via: "mcp test" },
			},
		],
	])("%s %j", async (name, args, method, input) => {
		const calls: Calls = [];
		const lists = {
			listProjects: ok({
				projects: [],
				home: { path: "/home/dana/ShipFR", source: "default" },
			}),
			listIssues: ok(issues(0)),
			listDocs: ok(docs(0)),
		};
		const client = await connect(fakeApi(lists, calls), {});
		const { envelope, isError } = await call(client, name, args);
		expect(isError).toBeUndefined();
		if (name === "project_list") {
			expect(calls[0]?.[0]).toBe(method);
		} else if (name === "issue_list" || name === "doc_list") {
			expect(calls[0]).toStrictEqual([method, input]);
		} else {
			expect(envelope).toStrictEqual({
				schema_version: 1,
				ok: true,
				command:
					name === "issue_criteria" ? "issue.dod.add" : TOOLS.find((t) => t.name === name)?.command,
				data: { called: method },
				// A write names who made it (ADR 0014); a read names no one.
				meta: TOOLS.find((t) => t.name === name)?.readOnly
					? { warnings: [] }
					: {
							warnings: [],
							attribution: { agent: null, actor: "ship-cl", via: "mcp test", session: null },
						},
			});
		}
		expect(calls).toStrictEqual([[method, input]]);
	});
});

describe("attribution (ADR 0014)", () => {
	const SESSION = "019b3fa1-2ce8-7000-8000-0000000000ab";
	const claimed = ok({
		project: { uid: "p1", key: "ATL", name: "Atlas", path: CWD, state: "ok" },
		issue: { uid: "u1", id: "ATL-1", title: "T", file: ".shipfr/issues/ATL-1-t.md" },
		change: "claimed",
		claim: { actor: "dana", via: "mcp claude-code", agent: "ship-cl", session: SESSION },
	});

	async function withProfile(api: ShipfrApi): Promise<Client> {
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		const server = runMcpServer({
			api,
			cwd: CWD,
			version: "1.2.3",
			transport: serverSide,
			holder: { token: TOKEN, actor: "dana", agent: "ship-cl", session: SESSION },
		});
		open.push(server);
		const client = new Client({ name: "claude-code", version: "0" }, {});
		await client.connect(clientSide);
		open.push(client);
		return client;
	}

	it("names the profile and session in server_info, and never the token", async () => {
		const client = await withProfile(
			fakeApi({
				showProject: { ok: false, error: { code: "scope.no_project", message: "No project." } },
			}),
		);
		const { envelope } = await call(client, "server_info");
		expect((envelope.data as ServerInfo).session).toStrictEqual({
			id: SESSION,
			agent: "ship-cl",
			actor: "dana",
			via: "mcp claude-code",
		});
		expect(JSON.stringify(envelope)).not.toContain(TOKEN);
	});

	it("sends the profile and session with the holder, and names them in every write's result", async () => {
		const calls: Calls = [];
		const client = await withProfile(fakeApi({ claimIssue: claimed }, calls));
		const holder = {
			token: TOKEN,
			actor: "dana",
			agent: "ship-cl",
			session: SESSION,
			via: "mcp claude-code",
		};
		const claim = await call(client, "issue_claim", { ref: "ATL-1" });
		expect(calls[0]).toStrictEqual(["claimIssue", { scope: { cwd: CWD }, ref: "ATL-1", holder }]);
		expect(claim.envelope.meta).toStrictEqual({
			warnings: [],
			attribution: { agent: "ship-cl", actor: "dana", via: "mcp claude-code", session: SESSION },
		});
		const moved = await call(client, "issue_move", {
			ref: "ATL-1",
			to: "in_progress",
			expected_revision: "sha256:abcdefabcdef",
		});
		expect(calls[1]).toMatchObject(["editIssue", { holder }]);
		expect(moved.envelope.meta).toStrictEqual(claim.envelope.meta);
		const shown = await call(client, "issue_show", { ref: "ATL-1" });
		expect(shown.envelope.meta).toStrictEqual({ warnings: [] });
	});

	it("names no one on a failed write: the envelope has no meta", async () => {
		const refused = {
			ok: false,
			error: { code: "conflict.claim_held", message: "Held." },
		} as Outcome<never>;
		const client = await withProfile(fakeApi({ claimIssue: refused }));
		const { envelope, isError } = await call(client, "issue_claim", { ref: "ATL-1" });
		expect(isError).toBe(true);
		expect(envelope).not.toHaveProperty("meta");
	});

	it("releases the session's claims with its profile and session when the connection ends", async () => {
		const calls: Calls = [];
		const api = fakeApi({ claimIssue: claimed }, calls);
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		const server = runMcpServer({
			api,
			cwd: CWD,
			version: "1.2.3",
			transport: serverSide,
			holder: { token: TOKEN, actor: "dana", agent: "ship-cl", session: SESSION },
		});
		const client = new Client({ name: "claude-code", version: "0" }, {});
		await client.connect(clientSide);
		await call(client, "issue_claim", { ref: "ATL-1" });
		await client.close();
		await server.close();
		await server.closed;
		expect(calls.at(-1)).toStrictEqual([
			"releaseClaim",
			{
				scope: { cwd: CWD, project: "p1" },
				ref: "u1",
				holder: { token: TOKEN, actor: "dana", agent: "ship-cl", session: SESSION, via: "mcp" },
			},
		]);
	});
});

describe("resume and the close rule (ADR 0014, SHIP-277.6)", () => {
	const SESSION = "019b3fa1-2ce8-7000-8000-0000000000ab";
	const OTHER = "019b3fa1-2ce8-7000-8000-0000000000cd";
	const project = { uid: "p1", key: "ATL", name: "Atlas", path: CWD, state: "ok" };
	const issue = { uid: "u1", id: "ATL-1", title: "T", file: ".shipfr/issues/ATL-1-t.md" };
	const claimView = {
		actor: "dana",
		via: "mcp claude-code",
		agent: "ship-cl",
		session: SESSION,
		generation: 2,
		epoch: 1,
		claimed_at: "2026-12-03T10:00:00.000Z",
		renewed_at: "2026-12-03T10:00:00.000Z",
		expires_at: "2026-12-03T11:00:00.000Z",
	};
	const live = {
		uid: "e1",
		id: "ATL-1-e1",
		state: "running",
		agent: "ship-cl",
		actor: "dana",
		session: SESSION,
		last_update: "2026-12-03T10:00:00Z",
	};
	const claimed = ok({ project, issue, change: "claimed", claim: claimView });
	const shownWith = (claim: unknown, execution: unknown) =>
		ok({ project, issue: { ...issue, revision: "sha256:0" }, claim, execution });

	/** Serves one session with a profile; `closed` resolves once its close has settled its claims. */
	function serve(api: ShipfrApi, log: string[]) {
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		const server = runMcpServer({
			api,
			cwd: CWD,
			version: "1.2.3",
			transport: serverSide,
			holder: { token: TOKEN, actor: "dana", agent: "ship-cl", session: SESSION },
			log: (code, message) => log.push(`${code}: ${message}`),
		});
		const client = new Client({ name: "claude-code", version: "0" }, {});
		return {
			client,
			connected: client.connect(clientSide),
			async close() {
				await client.close();
				await server.close();
				await server.closed;
			},
		};
	}

	it("keeps a claim with a live execution when the connection closes, and says until when", async () => {
		const calls: Calls = [];
		const log: string[] = [];
		const session = serve(
			fakeApi({ claimIssue: claimed, showIssue: shownWith(claimView, live) }, calls),
			log,
		);
		await session.connected;
		await call(session.client, "issue_claim", { ref: "ATL-1", start: true });
		await session.close();
		expect(calls.map(([name]) => name)).toStrictEqual(["claimIssue", "showIssue"]);
		expect(calls[1]?.[1]).toStrictEqual({ scope: { cwd: CWD, project: "p1" }, ref: "u1" });
		expect(log).toStrictEqual([
			"mcp: kept the claim on ATL-1 until 2026-12-03T11:00:00.000Z: its execution ATL-1-e1 is live. A new session resumes it with execution_resume ATL-1-e1.",
		]);
		expect(log.join("\n")).not.toContain(TOKEN);
	});

	it("releases a claim without a live execution, or one another session took over", async () => {
		for (const [claim, execution] of [
			[claimView, null],
			[
				{ ...claimView, session: OTHER },
				{ ...live, session: OTHER },
			],
			[null, null],
		] as const) {
			const calls: Calls = [];
			const log: string[] = [];
			const session = serve(
				fakeApi({ claimIssue: claimed, showIssue: shownWith(claim, execution) }, calls),
				log,
			);
			await session.connected;
			await call(session.client, "issue_claim", { ref: "ATL-1" });
			await session.close();
			expect(calls.map(([name]) => name)).toStrictEqual([
				"claimIssue",
				"showIssue",
				"releaseClaim",
			]);
			expect(calls[2]?.[1]).toStrictEqual({
				scope: { cwd: CWD, project: "p1" },
				ref: "u1",
				holder: { token: TOKEN, actor: "dana", agent: "ship-cl", session: SESSION, via: "mcp" },
			});
			expect(log).toStrictEqual([]);
		}
	});

	it("execution_resume sends the handle with this session's holder, never shows the token, and holds the issue", async () => {
		const calls: Calls = [];
		const log: string[] = [];
		const resumed = ok({
			project,
			execution: { id: "ATL-1-e1", state: "running", session: SESSION },
			preamble: "",
			last_handoff: null,
			entries: [],
			next_cursor: null,
			change: "resumed",
			issue,
			claim: claimView,
		});
		const session = serve(
			fakeApi({ resumeExecution: resumed, showIssue: shownWith(claimView, live) }, calls),
			log,
		);
		await session.connected;
		const { envelope, isError } = await call(session.client, "execution_resume", {
			ref: "atl-1-E1",
		});
		expect(isError).toBeFalsy();
		expect(envelope).toMatchObject({
			ok: true,
			command: "execution.resume",
			data: { change: "resumed", claim: { session: SESSION } },
			meta: { attribution: { agent: "ship-cl", actor: "dana", session: SESSION } },
		});
		expect(JSON.stringify(envelope)).not.toContain(TOKEN);
		expect(calls[0]).toStrictEqual([
			"resumeExecution",
			{
				scope: { cwd: CWD },
				ref: "atl-1-E1",
				holder: {
					token: TOKEN,
					actor: "dana",
					agent: "ship-cl",
					session: SESSION,
					via: "mcp claude-code",
				},
			},
		]);
		// The resumed issue is this session's now: its close keeps it, as its execution is live.
		await session.close();
		expect(calls.map(([name]) => name)).toStrictEqual(["resumeExecution", "showIssue"]);
		expect(log).toHaveLength(1);
	});

	it("passes a refusal on as the envelope's error", async () => {
		const refused = {
			ok: false,
			error: {
				code: "execution.wrong_agent",
				message: "ATL-1-e1 runs under the agent profile ship-cx.",
				details: { agent: "ship-cx", actor: "dana" },
			},
		} as Outcome<never>;
		const calls: Calls = [];
		const session = serve(fakeApi({ resumeExecution: refused }, calls), []);
		await session.connected;
		const { envelope, isError } = await call(session.client, "execution_resume", {
			ref: "ATL-1-e1",
		});
		expect(isError).toBe(true);
		expect(envelope).toMatchObject({ ok: false, error: { code: "execution.wrong_agent" } });
		await session.close();
		// Nothing held, so nothing to settle.
		expect(calls.map(([name]) => name)).toStrictEqual(["resumeExecution"]);
	});
});

describe("results are the --json envelopes", () => {
	it("carries warnings in meta", async () => {
		const warning = { code: "service.version_mismatch", severity: "warning", message: "W" };
		const client = await connect(
			fakeApi({
				showIssue: { ok: true, value: { x: 1 }, warnings: [warning] } as unknown as Outcome<never>,
			}),
		);
		const { envelope } = await call(client, "issue_show", { ref: "ATL-1" });
		expect(envelope.meta).toStrictEqual({ warnings: [warning] });
	});

	it("names the category of a code from a newer service", async () => {
		const client = await connect(
			fakeApi({
				showIssue: {
					ok: false,
					error: { code: "later.code", message: "M", category: "conflict" },
				} as unknown as Outcome<never>,
			}),
		);
		const { envelope, isError } = await call(client, "issue_show", { ref: "ATL-1" });
		expect(isError).toBe(true);
		expect(envelope.error).toMatchObject({ code: "later.code", category: "conflict", hint: null });
	});

	it("answers a failed outcome with its code, category, hint, retryable and details, as an error", async () => {
		const client = await connect(
			fakeApi({
				editIssue: {
					ok: false,
					error: {
						code: "conflict.stale_revision",
						message: "Changed.",
						details: { current_revision: "sha256:b" },
					},
				},
				showIssue: { ok: false, error: { code: "store.locked", message: "Held.", hint: "Wait." } },
			}),
		);
		const stale = await call(client, "issue_edit", {
			ref: "ATL-1",
			expected_revision: "sha256:aaaaaaaaaaaa",
			status: "done",
		});
		expect(stale.isError).toBe(true);
		expect(stale.envelope).toStrictEqual({
			schema_version: 1,
			ok: false,
			command: "issue.edit",
			error: {
				code: "conflict.stale_revision",
				category: "conflict",
				message: "Changed.",
				// The code's next step, as the CLI prints it, since the API gave none (ADR 0034).
				hint: NEXT_STEPS["conflict.stale_revision"],
				retryable: false,
				details: { current_revision: "sha256:b" },
			},
		});
		const locked = await call(client, "issue_show", { ref: "ATL-1" });
		expect(locked.envelope.error).toMatchObject({
			code: "store.locked",
			category: "store_unavailable",
			hint: "Wait.",
			retryable: true,
			details: {},
		});
	});

	it("answers an API that throws as internal", async () => {
		const client = await connect(
			fakeApi({
				showProject: () => {
					throw new Error("boom");
				},
			}),
		);
		const { envelope, isError } = await call(client, "project_show");
		expect(isError).toBe(true);
		expect(envelope.error).toMatchObject({
			code: "internal",
			message: "Unexpected error: boom. This is a bug in ShipFR.",
		});
	});
});

describe("a wrong shape is invalid_input with its paths, and the API isn't called", () => {
	it.each([
		["issue_show", {}, "ref"],
		["issue_show", { ref: 42 }, "ref"],
		["issue_create", { title: 1 }, "title"],
		["issue_create", { title: "T", colour: "red" }, ""],
		["issue_edit", { ref: "ATL-1", status: "done" }, "expected_revision"],
		[
			"issue_edit",
			{ ref: "ATL-1", expected_revision: "x", estimate: { value: "3" } },
			"estimate.value",
		],
		["issue_edit", { ref: "ATL-1", expected_revision: "x", title: null }, "title"],
		// Blocks go through issue_block and issue_unblock only.
		["issue_edit", { ref: "ATL-1", expected_revision: "x", blocked: true }, ""],
		["issue_block", { ref: "ATL-1", expected_revision: "x", type: "decision" }, "reason"],
		["issue_unblock", { ref: "ATL-1" }, "expected_revision"],
		["release_list", { format: "markdown" }, "format"],
		[
			"release_edit",
			{ ref: "0.12.0", expected_revision: "x", regenerate_notes: "yes" },
			"regenerate_notes",
		],
		// Dependencies go through issue_dep_add and issue_dep_remove only.
		["issue_edit", { ref: "ATL-1", expected_revision: "x", add_blocked_by: ["ATL-2"] }, ""],
		["issue_dep_add", { ref: "ATL-1", on: [], expected_revision: "x" }, "on"],
		["issue_dep_add", { ref: "ATL-1", on: ["ATL-2"] }, "expected_revision"],
		["issue_dep_remove", { ref: "ATL-1", expected_revision: "x" }, "on"],
		// Criteria go through issue_criteria only.
		[
			"issue_edit",
			{
				ref: "ATL-1",
				expected_revision: "x",
				criteria: { section: "acceptance_criteria", action: "check", ids: ["AC-1"] },
			},
			"",
		],
		[
			"issue_criteria",
			{ ref: "ATL-1", expected_revision: "x", section: "ac", action: "check", ids: ["AC-1"] },
			"section",
		],
		[
			"issue_criteria",
			{ ref: "ATL-1", expected_revision: "x", section: "acceptance_criteria", action: "tick" },
			"action",
		],
		[
			"issue_criteria",
			{
				ref: "ATL-1",
				expected_revision: "x",
				section: "acceptance_criteria",
				action: "check",
				ids: [],
			},
			"ids",
		],
		["issue_claim", { ref: "ATL-1", lease_minutes: 0 }, "lease_minutes"],
		["issue_claim", { ref: "ATL-1", lease_minutes: 1441 }, "lease_minutes"],
		["issue_claim", { ref: "ATL-1", token: "x" }, ""],
		["issue_release", { ref: "ATL-1", lease_minutes: 5 }, ""],
		["issue_list", { limit: 0 }, "limit"],
		["issue_list", { limit: 201 }, "limit"],
		["issue_list", { limit: 2.5 }, "limit"],
		["project_list", { project: "ATL" }, ""],
	])("%s %j", async (name, args, path) => {
		const calls: Calls = [];
		const client = await connect(fakeApi({}, calls));
		const { envelope, isError } = await call(client, name, args);
		expect(isError).toBe(true);
		const error = envelope.error as { code: string; details: { issues: { path: string }[] } };
		expect(error.code).toBe("invalid_input");
		expect(error.details.issues.map((i) => i.path)).toContain(path);
		expect(calls).toStrictEqual([]);
	});
});

function issue(n: number): IssueListItem {
	return {
		uid: `uid-${n}`,
		id: `ATL-${n}`,
		title: `Issue ${n}`,
		status: "todo",
		priority: null,
		blocked: false,
		blocked_type: null,
		blocked_reason: null,
		blocked_owner: null,
		blocked_next_action: null,
		assignee: null,
		delegate: null,
		labels: [],
		criteria_progress: null,
		file: `.shipfr/issues/ATL-${n}.md`,
		state: "ok",
		valid: true,
		diagnostics: [],
		revision: `sha256:${String(n).padStart(64, "0")}`,
		updated_at: "2026-11-30T08:00:00.000Z",
		claim: null,
	};
}

function issues(count: number): IssueList {
	return {
		project: { uid: "p", key: "ATL", name: "Atlas", path: CWD, state: "ok" },
		status_filter: null,
		blocked_filter: null,
		issues: Array.from({ length: count }, (_, i) => issue(i + 1)),
		total: count + 2,
		next_cursor: null,
		states: [],
	};
}

describe("pagination", () => {
	it("asks the API for issue_list's page and returns it as it is, with next_cursor (SHIP-273.2)", async () => {
		const calls: Calls = [];
		const page = { ...issues(2), next_cursor: "c2" };
		const client = await connect(fakeApi({ listIssues: ok(page) }, calls));
		const { envelope } = await call(client, "issue_list", { limit: 2, cursor: "c1" });
		expect(calls).toStrictEqual([["listIssues", { scope: { cwd: CWD }, limit: 2, cursor: "c1" }]]);
		expect(envelope.data).toStrictEqual(page);
	});

	it("pages view_list over the whole list the API gives, keeping total (ADR 0031)", async () => {
		const calls: Calls = [];
		const view = (n: number) => ({
			uid: `v${n}`,
			id: `view-${n}`,
			name: `View ${n}`,
			query: null,
			sort: null,
			direction: null,
			layout: null,
			file: `.shipfr/views/view-${n}-v.md`,
			state: "ok",
			valid: true,
			diagnostics: [],
			revision: "sha256:abcdefabcdef",
			updated_at: null,
		});
		const list = {
			project: { uid: "p", key: "ATL", name: "Atlas", path: CWD, state: "ok" },
			views: [view(1), view(2), view(3)],
			total: 3,
		};
		const client = await connect(fakeApi({ listViews: ok(list) }, calls));
		const first = await call(client, "view_list", { project: "ATL", limit: 2 });
		expect(first.envelope.command).toBe("view.list");
		expect(calls).toStrictEqual([["listViews", { scope: { cwd: CWD, project: "ATL" } }]]);
		const data = first.envelope.data as {
			views: { id: string }[];
			total: number;
			next_cursor: string;
		};
		expect(data.views.map((v) => v.id)).toStrictEqual(["view-1", "view-2"]);
		expect(data.total).toBe(3);
		const second = await call(client, "view_list", {
			project: "ATL",
			limit: 2,
			cursor: data.next_cursor,
		});
		expect(second.envelope.data).toMatchObject({ views: [{ id: "view-3" }], next_cursor: null });
	});

	it("asks the API for doc_list's page the same way, keeping mounts, skipped and total (SHIP-13.2)", async () => {
		const calls: Calls = [];
		const page = { ...docs(2), total: 5, next_cursor: "c2" };
		const client = await connect(fakeApi({ listDocs: ok(page) }, calls));
		const { envelope } = await call(client, "doc_list", { limit: 2, cursor: "c1" });
		expect(envelope.command).toBe("doc.list");
		expect(calls).toStrictEqual([["listDocs", { scope: { cwd: CWD }, limit: 2, cursor: "c1" }]]);
		expect(envelope.data).toStrictEqual(page);
	});

	it("pages search through the service's offset, keeping total, and refuses another search's cursor (SHIP-13.3)", async () => {
		const calls: Calls = [];
		const hits = Array.from({ length: 5 }, (_, i) => ({
			kind: "document",
			project: { uid: "u", key: "ATL", name: "Atlas", path: CWD, state: "ok" },
			match: "text",
			title: `Doc ${i + 1}`,
			snippet: "an import",
			highlights: [[3, 9]],
			heading: null,
			archived: false,
			path: `docs/${i + 1}.md`,
			mount: "docs",
		}));
		const api = fakeApi({}, calls);
		api.search = async (input) => {
			calls.push(["search", input]);
			const offset = input.offset ?? 0;
			const limit = input.limit ?? 20;
			return ok({
				query: input.query,
				scope: "project",
				projects: [],
				hits: hits.slice(offset, offset + limit),
				total: hits.length,
				offset,
				index: "file",
			}) as never;
		};
		const client = await connect(api);
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const { envelope } = await call(client, "search", {
				query: "import",
				limit: 2,
				...(cursor === undefined ? {} : { cursor }),
			});
			const data = envelope.data as {
				hits: { path: string }[];
				total: number;
				next_cursor: string | null;
			};
			expect(envelope.command).toBe("search");
			expect(data.total).toBe(5);
			seen.push(...data.hits.map((h) => h.path));
			cursor = data.next_cursor ?? undefined;
		} while (cursor !== undefined);
		expect(seen).toStrictEqual(["docs/1.md", "docs/2.md", "docs/3.md", "docs/4.md", "docs/5.md"]);
		expect(calls.map(([, input]) => (input as { offset: number }).offset)).toStrictEqual([0, 2, 4]);
		expect(calls[0]).toStrictEqual([
			"search",
			{ scope: { cwd: CWD }, query: "import", limit: 2, offset: 0 },
		]);
		const first = (await call(client, "search", { query: "import", limit: 2 })).envelope.data as {
			next_cursor: string;
		};
		const other = await call(client, "search", { query: "login", cursor: first.next_cursor });
		expect(other.isError).toBe(true);
		expect(other.envelope).toMatchObject({
			ok: false,
			command: "search",
			error: { code: "invalid_input", details: { field: "cursor" } },
		});
	});

	it("passes archived to a workspace search, and a cursor from a search without it is another search's (SHIP-300.7)", async () => {
		const calls: Calls = [];
		const api = fakeApi({}, calls);
		api.search = async (input) => {
			calls.push(["search", input]);
			return ok({
				query: input.query,
				filters: {},
				kinds: { issue: 0, document: 0, comment: 0 },
				kinds_left_out: [],
				scope: "workspace",
				projects: [],
				hits: [],
				total: 3,
				offset: input.offset ?? 0,
				index: "file",
				unavailable: [{ uid: "u2", path: "/gone" }],
				archived_left_out: input.archived === true ? 0 : 1,
			}) as never;
		};
		const client = await connect(api);
		const { envelope } = await call(client, "search", {
			query: "x",
			all: true,
			archived: true,
			limit: 1,
		});
		expect(calls[0]).toStrictEqual([
			"search",
			{ scope: { cwd: CWD }, query: "x", all: true, archived: true, limit: 1, offset: 0 },
		]);
		const data = envelope.data as {
			unavailable: unknown;
			archived_left_out: number;
			next_cursor: string;
		};
		expect(data).toMatchObject({
			unavailable: [{ uid: "u2", path: "/gone" }],
			archived_left_out: 0,
		});
		const other = await call(client, "search", { query: "x", all: true, cursor: data.next_cursor });
		expect(other.envelope).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});

	it("passes the filters to search, with no query too, and binds the cursor to them (SHIP-311.2)", async () => {
		const calls: Calls = [];
		const api = fakeApi({}, calls);
		api.search = async (input) => {
			calls.push(["search", input]);
			return ok({
				query: input.query,
				filters: {},
				kinds: { issue: 2, document: 0, comment: 0 },
				kinds_left_out: ["document", "comment"],
				scope: "project",
				projects: [],
				hits: [],
				total: 3,
				offset: input.offset ?? 0,
				index: "file",
				unavailable: [],
				archived_left_out: 0,
			}) as never;
		};
		const client = await connect(api);
		const filters = {
			kind: ["issue"],
			type: "bug",
			status: "done",
			label: ["a", "b"],
			assignee: "ada",
			claimed_by: "ship-cl9",
		};
		const { envelope } = await call(client, "search", { ...filters, limit: 1 });
		expect(calls[0]).toStrictEqual([
			"search",
			{ scope: { cwd: CWD }, query: "", ...filters, limit: 1, offset: 0 },
		]);
		const data = envelope.data as { kinds_left_out: unknown; next_cursor: string };
		expect(data.kinds_left_out).toStrictEqual(["document", "comment"]);
		const other = await call(client, "search", {
			...filters,
			type: "feature",
			cursor: data.next_cursor,
		});
		expect(other.envelope).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});

	it("asks for 50 rows by default", async () => {
		const calls: Calls = [];
		const client = await connect(
			fakeApi({ listIssues: ok(issues(0)), listDocs: ok(docs(0)) }, calls),
		);
		await call(client, "issue_list");
		await call(client, "doc_list");
		expect(calls).toStrictEqual([
			["listIssues", { scope: { cwd: CWD }, limit: 50 }],
			["listDocs", { scope: { cwd: CWD }, limit: 50 }],
		]);
	});

	it("refuses a broken project_list cursor, one from search, and one past the end", async () => {
		const project: ProjectListItem = {
			location: "folder",
			uid: "p1",
			key: "P1",
			name: null,
			path: "/p1",
			added_at: "2026-11-30T00:00:00Z",
			git: null,
			archived_at: null,
			state: "ok",
			diagnostics: [],
			issue_count: 0,
		};
		const client = await connect(
			fakeApi({
				listProjects: ok({
					projects: [project],
					home: { path: "/home/dana/ShipFR", source: "default" },
				} satisfies ProjectList),
				search: ok({
					query: "x",
					scope: "project",
					projects: [],
					hits: [],
					total: 9,
					offset: 0,
					index: "file",
				}),
			}),
		);
		const bad = async (name: string, args: Record<string, unknown>) => {
			const { envelope, isError } = await call(client, name, args);
			expect(isError).toBe(true);
			expect((envelope.error as { code: string }).code).toBe("invalid_input");
		};
		const searched = (await call(client, "search", { query: "x", limit: 1 })).envelope.data as {
			next_cursor: string;
		};
		await bad("project_list", { cursor: "not a cursor" });
		await bad("project_list", { cursor: searched.next_cursor });
		const far = Buffer.from(JSON.stringify({ o: 9, l: "project_list" })).toString("base64url");
		await bad("project_list", { cursor: far });
	});

	it("pages project_list with its own total", async () => {
		const project = (n: number): ProjectListItem => ({
			location: "home",
			uid: `p${n}`,
			key: `P${n}`,
			name: null,
			path: `/p${n}`,
			added_at: "2026-11-30T00:00:00Z",
			git: null,
			archived_at: null,
			state: "ok",
			diagnostics: [],
			issue_count: 0,
		});
		const client = await connect(
			fakeApi({
				listProjects: ok({
					projects: [project(1), project(2), project(3)],
					home: { path: "/home/dana/ShipFR", source: "default" },
				}),
			}),
		);
		const page = (await call(client, "project_list", { limit: 2 })).envelope.data as {
			projects: ProjectListItem[];
			total: number;
			next_cursor: string;
		};
		expect(page.projects.map((p) => p.key)).toStrictEqual(["P1", "P2"]);
		expect(page.total).toBe(3);
		const rest = (await call(client, "project_list", { cursor: page.next_cursor })).envelope.data;
		expect(rest).toStrictEqual({
			projects: [project(3)],
			home: { path: "/home/dana/ShipFR", source: "default" },
			total: 3,
			next_cursor: null,
		});
	});

	it("passes a failed list through", async () => {
		const client = await connect(
			fakeApi({ listIssues: { ok: false, error: { code: "scope.no_project", message: "None." } } }),
		);
		const { envelope } = await call(client, "issue_list", { limit: 1 });
		expect((envelope.error as { code: string }).code).toBe("scope.no_project");
	});
});

describe("protocol versions", () => {
	it("are pinned", () => {
		expect(MCP_PROTOCOL_VERSIONS).toStrictEqual(["2026-07-28", "2025-11-25", "2025-06-18"]);
	});

	it.each(["2025-11-25", "2025-06-18"])("negotiates %s through initialize", async (version) => {
		const client = await connect(fakeApi(), { supportedProtocolVersions: [version] });
		expect(client.getNegotiatedProtocolVersion()).toBe(version);
		expect((await call(client, "project_show")).isError).toBeUndefined();
	});

	it("negotiates 2026-07-28 through server/discover", async () => {
		const client = await connect(fakeApi(), {
			versionNegotiation: { mode: { pin: "2026-07-28" } },
		});
		expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
		expect((await call(client, "project_show")).isError).toBeUndefined();
	});

	it("counter-offers 2025-11-25 to a client that offers only 2024-11-05", async () => {
		const attempt = connect(fakeApi(), { supportedProtocolVersions: ["2024-11-05"] });
		await expect(attempt).rejects.toThrow(/2025-11-25|protocol version/i);
	});
});

describe("claims", () => {
	const held = (uid: string, change: string, claim: unknown) =>
		ok({
			project: {
				uid: "019b3fa1-2ce8-7000-8000-000000000001",
				key: "ATL",
				name: "Atlas",
				path: CWD,
				state: "ok",
			},
			issue: { uid, id: "ATL-1", title: "T", file: ".shipfr/issues/ATL-1-t.md" },
			change,
			claim,
		});
	const view = {
		actor: "ship-cl",
		via: "mcp test",
		generation: 1,
		claimed_at: "2026-12-02T10:00:00.000Z",
		renewed_at: "2026-12-02T10:00:00.000Z",
		expires_at: "2026-12-02T11:00:00.000Z",
	};

	it("claims with the session's holder, its via naming the client, and never shows the token", async () => {
		const calls: Calls = [];
		const client = await connect(fakeApi({ claimIssue: held("u1", "claimed", view) }, calls));
		const { envelope, isError } = await call(client, "issue_claim", {
			ref: "ATL-1",
			lease_minutes: 30,
		});
		expect(isError).toBeFalsy();
		expect(envelope.command).toBe("issue.claim");
		expect(calls).toStrictEqual([
			[
				"claimIssue",
				{
					scope: { cwd: CWD },
					ref: "ATL-1",
					holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
					lease_minutes: 30,
				},
			],
		]);
		expect(JSON.stringify(envelope)).not.toContain(TOKEN);
	});

	it("opens an execution with start, under the session's holder, and tracks the claim", async () => {
		const calls: Calls = [];
		const client = await connect(fakeApi({ claimIssue: held("u1", "claimed", view) }, calls));
		const { isError } = await call(client, "issue_claim", { ref: "ATL-1", start: true });
		expect(isError).toBeFalsy();
		expect(calls).toStrictEqual([
			[
				"claimIssue",
				{
					scope: { cwd: CWD },
					ref: "ATL-1",
					holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
					start: true,
					// No runner given and none in the environment: the client's name, which can cancel (ADR 0030).
					runner: { name: "test", controls: ["cancel"] },
				},
			],
		]);
		const renewed = await call(client, "issue_renew", { ref: "ATL-1", start: true });
		expect(renewed.isError).toBe(true);
	});

	it("passes a given runner, the told workspace and the folder through, and no runner without start", async () => {
		const calls: Calls = [];
		const client = await connect(fakeApi({ claimIssue: held("u1", "claimed", view) }, calls));
		const runner = { name: "ci-runner", instance: "job 7", controls: ["cancel", "retry"] };
		const workspace = { isolation: "container", branch: "feat/x" };
		const started = await call(client, "issue_claim", {
			ref: "ATL-1",
			start: true,
			runner,
			workspace,
			folder: "/srv/work/atlas",
		});
		expect(started.isError).toBeFalsy();
		const plain = await call(client, "issue_claim", { ref: "ATL-2" });
		expect(plain.isError).toBeFalsy();
		expect(calls.map(([, input]) => input)).toStrictEqual([
			{
				scope: { cwd: CWD },
				ref: "ATL-1",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
				start: true,
				runner,
				workspace,
				folder: "/srv/work/atlas",
			},
			{
				scope: { cwd: CWD },
				ref: "ATL-2",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
			},
		]);
		const bad = await call(client, "issue_claim", {
			ref: "ATL-1",
			start: true,
			runner: { name: "x", controls: ["pause"] },
		});
		expect(bad.isError).toBe(true);
	});

	it("submits from the folder a start named, unless the submit names one, and forgets it after", async () => {
		const calls: Calls = [];
		const submitted = ok({
			project: { uid: "019b3fa1-2ce8-7000-8000-000000000001", key: "ATL" },
			issue: { uid: "u1", id: "ATL-1", title: "T", file: ".shipfr/issues/ATL-1-t.md" },
			check: false,
			claim: view,
		});
		const client = await connect(
			fakeApi({ claimIssue: held("u1", "claimed", view), submitIssue: submitted }, calls),
		);
		const submit = { summary: "S", expected_revision: "sha256:abcdefabcdef" };
		await call(client, "issue_claim", { ref: "ATL-1", start: true, folder: "/srv/wt17" });
		await call(client, "issue_submit", { ref: "ATL-1", ...submit, keep_claim: true });
		// The attempt ended: a later submit reads the server's folder again.
		await call(client, "issue_submit", { ref: "ATL-1", ...submit, keep_claim: true });
		await call(client, "issue_claim", { ref: "u1", start: true, folder: "/srv/wt18" });
		await call(client, "issue_submit", { ref: "ATL-1", ...submit, folder: "/srv/other" });
		const folders = calls
			.filter(([name]) => name === "submitIssue")
			.map(([, input]) => (input as { folder?: string }).folder ?? null);
		expect(folders).toStrictEqual(["/srv/wt17", null, "/srv/other"]);
	});

	it("issue_next with claim takes it with the session's holder, and the session releases it at the end", async () => {
		const calls: Calls = [];
		const project = {
			uid: "019b3fa1-2ce8-7000-8000-000000000001",
			key: "ATL",
			name: "Atlas",
			path: CWD,
			state: "ok",
		};
		const row = {
			uid: "u7",
			id: "ATL-7",
			title: "T",
			status: "todo",
			status_label: "To Do",
			priority: null,
			labels: [],
			criteria_progress: null,
			revision: `sha256:${"0".repeat(64)}`,
			prerequisites: 0,
		};
		const client = await connect(
			fakeApi(
				{
					nextIssue: ok({ project, issue: row, claim: view }),
					releaseClaim: held("u7", "released", null),
				},
				calls,
			),
		);
		const { envelope, isError } = await call(client, "issue_next", {
			claim: true,
			lease_minutes: 30,
			idempotency_key: "pick-1",
		});
		expect(isError).toBeFalsy();
		expect(envelope.command).toBe("issue.next");
		expect(calls).toStrictEqual([
			[
				"nextIssue",
				{
					scope: { cwd: CWD },
					claim: true,
					holder: { token: TOKEN, actor: "ship-cl", via: "mcp test" },
					lease_minutes: 30,
					idempotency_key: "pick-1",
				},
			],
		]);
		expect(JSON.stringify(envelope)).not.toContain(TOKEN);
		calls.length = 0;
		const server = open[0];
		await client.close();
		await server?.close();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(
			calls.filter(([name]) => name === "releaseClaim").map(([, input]) => input),
		).toStrictEqual([
			{
				scope: { cwd: CWD, project: project.uid },
				ref: "u7",
				holder: { token: TOKEN, actor: "ship-cl", via: "mcp" },
			},
		]);
	});

	it("renews and releases with the same holder", async () => {
		const calls: Calls = [];
		const client = await connect(
			fakeApi(
				{ renewClaim: held("u1", "renewed", view), releaseClaim: held("u1", "released", null) },
				calls,
			),
		);
		await call(client, "issue_renew", { ref: "ATL-1", project: "ATL" });
		await call(client, "issue_release", { ref: "ATL-1" });
		expect(
			calls.map(([name, input]) => [name, (input as { holder: unknown }).holder]),
		).toStrictEqual([
			["renewClaim", { token: TOKEN, actor: "ship-cl", via: "mcp test" }],
			["releaseClaim", { token: TOKEN, actor: "ship-cl", via: "mcp test" }],
		]);
	});

	it("releases what the session still holds when the connection ends, and nothing it let go", async () => {
		const calls: Calls = [];
		let answer = held("u1", "claimed", view);
		const api = fakeApi({ releaseClaim: held("u3", "released", null) }, calls);
		const claimIssue = api.claimIssue;
		const client = await connect({
			...api,
			claimIssue: async (input) => {
				await claimIssue(input);
				return answer as never;
			},
		});
		await call(client, "issue_claim", { ref: "ATL-1" });
		answer = held("u2", "claimed", view);
		await call(client, "issue_claim", { ref: "ATL-2", project: "ATL" });
		answer = held("u3", "claimed", view);
		await call(client, "issue_claim", { ref: "ATL-3" });
		await call(client, "issue_release", { ref: "ATL-3" });
		calls.length = 0;
		const server = open[0];
		await client.close();
		await server?.close();
		// Give the close a turn to release.
		await new Promise((resolve) => setTimeout(resolve, 20));
		const released = calls.filter(([name]) => name === "releaseClaim").map(([, input]) => input);
		expect(released).toHaveLength(2);
		expect(released).toContainEqual({
			scope: { cwd: CWD, project: "019b3fa1-2ce8-7000-8000-000000000001" },
			ref: "u1",
			holder: { token: TOKEN, actor: "ship-cl", via: "mcp" },
		});
	});
});

describe("request_show (ADR 0029)", () => {
	const shown = (state: string) =>
		ok({ project: { key: "ATL" }, request: { id: "ATL-1-q1", state, resolution: null } });

	it("answers at once without wait_seconds", async () => {
		const calls: Calls = [];
		const client = await connect(fakeApi({ showRequest: shown("pending") }, calls));
		const { envelope } = await call(client, "request_show", { id: "ATL-1-q1" });
		expect(envelope).toMatchObject({ ok: true, command: "request.show" });
		expect(calls).toStrictEqual([["showRequest", { scope: { cwd: CWD }, id: "ATL-1-q1" }]]);
	});

	it("reads again each second until the request is resolved, on the same connection", async () => {
		const calls: Calls = [];
		let reads = 0;
		const api = fakeApi({}, calls);
		const client = await connect({
			...api,
			showRequest: async (input) => {
				calls.push(["showRequest", input]);
				reads += 1;
				return (reads < 3 ? shown("pending") : shown("answered")) as never;
			},
		});
		const started = Date.now();
		const { envelope } = await call(client, "request_show", { id: "ATL-1-q1", wait_seconds: 30 });
		expect((envelope.data as { request: { state: string } }).request.state).toBe("answered");
		expect(reads).toBe(3);
		expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
		expect(Date.now() - started).toBeLessThan(10_000);
	});

	it("answers with the request still pending when the time runs out", async () => {
		const calls: Calls = [];
		const client = await connect(fakeApi({ showRequest: shown("pending") }, calls));
		const { envelope } = await call(client, "request_show", { id: "ATL-1-q1", wait_seconds: 1 });
		expect(envelope).toMatchObject({ ok: true, data: { request: { state: "pending" } } });
		expect(calls.length).toBeGreaterThanOrEqual(2);
	});

	it("stops reading when the client cancels the call", async () => {
		let reads = 0;
		const client = await connect({
			...fakeApi(),
			showRequest: async () => {
				reads += 1;
				return shown("pending") as never;
			},
		});
		const controller = new AbortController();
		const waited = client
			.callTool(
				{ name: "request_show", arguments: { id: "ATL-1-q1", wait_seconds: 30 } },
				{ signal: controller.signal },
			)
			.catch((error: unknown) => error);
		await new Promise((resolve) => setTimeout(resolve, 1500));
		controller.abort();
		expect(await waited).toBeInstanceOf(Error);
		const atCancel = reads;
		expect(atCancel).toBeGreaterThanOrEqual(2);
		await new Promise((resolve) => setTimeout(resolve, 2500));
		expect(reads).toBe(atCancel);
	});

	it("stops reading when the connection closes during a wait", async () => {
		let reads = 0;
		const client = await connect({
			...fakeApi(),
			showRequest: async () => {
				reads += 1;
				return shown("pending") as never;
			},
		});
		const waited = client
			.callTool({ name: "request_show", arguments: { id: "ATL-1-q1", wait_seconds: 30 } })
			.catch((error: unknown) => error);
		await new Promise((resolve) => setTimeout(resolve, 1500));
		await client.close();
		await waited;
		const atClose = reads;
		await new Promise((resolve) => setTimeout(resolve, 2500));
		expect(reads).toBe(atClose);
	});

	it("refuses a wait over the limit, under common client timeouts", async () => {
		expect(REQUEST_WAIT_SECONDS_MAX).toBeLessThan(60);
		const client = await connect(fakeApi());
		const { envelope, isError } = await call(client, "request_show", {
			id: "ATL-1-q1",
			wait_seconds: REQUEST_WAIT_SECONDS_MAX + 1,
		});
		expect(isError).toBe(true);
		expect(envelope).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});
});

describe("settings_show (ADR 0033)", () => {
	it("reads the settings, and no tool changes one, so an agent can't raise its own limits", async () => {
		const calls: Calls = [];
		const client = await connect(fakeApi({}, calls));
		const { tools } = await client.listTools();
		const shown = tools.find((t) => t.name === "settings_show");
		expect(shown?.annotations?.readOnlyHint).toBe(true);
		expect(Object.keys(shown?.inputSchema.properties ?? {})).toStrictEqual([]);
		await call(client, "settings_show");
		expect(calls).toStrictEqual([["showSettings", undefined]]);
		expect(tools.filter((t) => /settings/.test(t.name)).map((t) => t.name)).toStrictEqual([
			"settings_show",
		]);
		// No tool's call reaches setSettings, nor pruneProject (ADR 0033: only a person prunes).
		expect(TOOLS.filter((t) => String(t.call).includes("setSettings"))).toStrictEqual([]);
		expect(TOOLS.filter((t) => String(t.call).includes("pruneProject"))).toStrictEqual([]);
	});
});

describe("server_info", () => {
	const project: ProjectDetail = {
		uid: "019b3fa1-2ce8-7000-8000-000000000001",
		key: "ATL",
		name: "Atlas",
		path: CWD,
		added_at: "2026-12-01T00:00:00.000Z",
		state: "ok",
		diagnostics: [],
		issue_count: 3,
		git: null,
		archived_at: null,
		description: null,
		created_at: null,
		overview: null,
		documentation: [],
		descriptor: { file: ".shipfr/project.md", revision: null },
	};

	it("reports ShipFR, the protocol, the client, the session, the project and the tools", async () => {
		const calls: Calls = [];
		const client = await connect(
			fakeApi(
				{
					showProject: {
						ok: true,
						value: project,
						warnings: [],
						worktree: "/home/dana/dev/atlas-wt",
					},
					showWorkflow: ok({ workflow: "software" }),
				},
				calls,
			),
			{},
			async () => "1.2.3",
		);
		const { envelope, isError } = await call(client, "server_info");
		expect(isError).toBeUndefined();
		expect(envelope).toMatchObject({ ok: true, command: "server.info", meta: { warnings: [] } });
		const data = envelope.data as ServerInfo;
		expect(data).toStrictEqual({
			shipfr_version: "1.2.3",
			protocol_version: MCP_PROTOCOL_VERSIONS[1],
			protocol_versions: [...MCP_PROTOCOL_VERSIONS],
			client: { name: "test", version: "0" },
			session: { id: null, agent: null, actor: "ship-cl", via: "mcp test" },
			cwd: CWD,
			project: {
				uid: project.uid,
				key: "ATL",
				name: "Atlas",
				path: CWD,
				state: "ok",
				workflow: "software",
				worktree: "/home/dana/dev/atlas-wt",
				route: "worktree",
				binding: null,
			},
			project_problem: null,
			access: "write",
			service: { version: "1.2.3", current: true },
			tools: { count: TOOLS.length, names: TOOLS.map((t) => t.name) },
		});
		expect(data.tools.count).toBe(78);
		expect(JSON.stringify(envelope)).not.toContain(TOKEN);
		expect(calls).toContainEqual(["showProject", { cwd: CWD }]);
	});

	it("says access read, and the instructions say so, on a read-only server (ADR 0035)", async () => {
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		const server = runMcpServer({
			api: fakeApi({ showProject: ok(project) }),
			cwd: CWD,
			version: "1.2.3",
			transport: serverSide,
			holder: { token: "", actor: "ship-cl" },
			access: "read",
		});
		open.push(server);
		const client = new Client({ name: "test", version: "0" });
		await client.connect(clientSide);
		open.push(client);
		const { envelope } = await call(client, "server_info");
		expect((envelope.data as ServerInfo).access).toBe("read");
		expect(client.getInstructions()?.split("\n").at(-1)).toBe(
			"- This session is read-only: every tool that changes ShipFR is refused with access.read_only. Read, then tell the person what to change.",
		);
		const { tools } = await client.listTools();
		expect(tools).toHaveLength(TOOLS.length);
	});

	it("never fails for a missing project: it says why, and warns", async () => {
		const client = await connect(
			fakeApi({
				showProject: {
					ok: false,
					error: {
						code: "scope.no_project",
						message: "No ShipFR project here.",
						hint: "Run shipfr project add.",
					},
				},
			}),
			{},
			async () => "1.0.0",
		);
		const { envelope, isError } = await call(client, "server_info");
		expect(isError).toBeUndefined();
		const data = envelope.data as ServerInfo;
		expect(data.project).toBeNull();
		expect(data.project_problem).toStrictEqual({
			code: "scope.no_project",
			message: "No ShipFR project here.",
			hint: "Run shipfr project add.",
			details: {},
		});
		expect(data.service).toStrictEqual({ version: "1.0.0", current: false });
		expect(envelope.meta).toMatchObject({
			warnings: [{ code: "scope.unresolved", severity: "warning" }],
		});
	});

	it("passes project through, and reports no service when none answers and simple for no workflow", async () => {
		const calls: Calls = [];
		const client = await connect(fakeApi({ showProject: ok(project) }, calls));
		const { envelope } = await call(client, "server_info", { project: "ATL" });
		expect(calls).toContainEqual(["showProject", { cwd: CWD, project: "ATL" }]);
		expect((envelope.data as ServerInfo).service).toStrictEqual({ version: null, current: false });
		expect((envelope.data as ServerInfo).project?.workflow).toBe("simple");
	});
});

describe("issue_comments (SHIP-300.4, ADR 0021)", () => {
	const comment = (n: number) => ({
		id: `ATL-1-c${n}`,
		uid: null,
		file: `.shipfr/comments/ATL-1-c${n}.md`,
		actor: "dana",
		agent: null,
		via: "cli",
		session: null,
		created_at: `2026-12-05T03:0${n}:00Z`,
		reply_to: null,
		body: `Comment ${n}.`,
		revision: null,
		diagnostics: [],
	});

	it("pages oldest first through the service's offset, and refuses another issue's cursor", async () => {
		const calls: Calls = [];
		const all = [1, 2, 3].map(comment);
		const api = fakeApi({}, calls);
		api.listComments = async (input) => {
			calls.push(["listComments", input]);
			const offset = input.offset ?? 0;
			const limit = input.limit ?? 50;
			return ok({
				project: { uid: "u", key: "ATL", name: "Atlas", path: CWD, state: "ok" },
				issue: { uid: "u-1", id: "ATL-1" },
				comments: all.slice(offset, offset + limit),
				total: all.length,
				offset,
				limit,
			}) as never;
		};
		const client = await connect(api);
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const { envelope } = await call(client, "issue_comments", {
				ref: "ATL-1",
				limit: 2,
				...(cursor === undefined ? {} : { cursor }),
			});
			expect(envelope).toMatchObject({
				ok: true,
				command: "issue.comments",
				meta: { warnings: [] },
			});
			const data = envelope.data as {
				comments: { id: string }[];
				total: number;
				next_cursor: string | null;
			};
			expect(data.total).toBe(3);
			seen.push(...data.comments.map((c) => c.id));
			cursor = data.next_cursor ?? undefined;
		} while (cursor !== undefined);
		expect(seen).toStrictEqual(["ATL-1-c1", "ATL-1-c2", "ATL-1-c3"]);
		expect(calls.map(([, input]) => input)).toStrictEqual([
			{ scope: { cwd: CWD }, ref: "ATL-1", limit: 2, offset: 0 },
			{ scope: { cwd: CWD }, ref: "ATL-1", limit: 2, offset: 2 },
		]);
		const first = (await call(client, "issue_comments", { ref: "ATL-1", limit: 2 })).envelope
			.data as {
			next_cursor: string;
		};
		const other = await call(client, "issue_comments", { ref: "ATL-2", cursor: first.next_cursor });
		expect(other.isError).toBe(true);
		expect(other.envelope).toMatchObject({
			error: { code: "invalid_input", details: { field: "cursor" } },
		});
	});

	it("refuses issue_link with an unknown kind, a checkout that is not a boolean, or an author argument", async () => {
		const client = await connect(fakeApi());
		for (const args of [
			{ ref: "ATL-1", kind: "tag", branch: "x" },
			{ ref: "ATL-1", checkout: "yes" },
			{ ref: "ATL-1", checkout: true, base: 3 },
			{ ref: "ATL-1", kind: "branch", branch: "x", author: { actor: "someone" } },
		]) {
			const { envelope, isError } = await call(client, "issue_link", args);
			expect(isError).toBe(true);
			expect(envelope).toMatchObject({ command: "issue.link", error: { code: "invalid_input" } });
		}
	});

	it("refuses issue_evidence without an outcome or source, or with an author or provenance argument", async () => {
		const client = await connect(fakeApi());
		const valid = { ref: "ATL-1", criteria: ["AC-1"], outcome: "passed", source: "pnpm test" };
		for (const args of [
			{ ref: "ATL-1", criteria: ["AC-1"], source: "pnpm test" },
			{ ref: "ATL-1", criteria: ["AC-1"], outcome: "passed" },
			{ ...valid, author: { actor: "someone" } },
			{ ...valid, provenance: "observed" },
		]) {
			const { envelope, isError } = await call(client, "issue_evidence", args);
			expect(isError).toBe(true);
			expect(envelope).toMatchObject({
				command: "issue.evidence",
				error: { code: "invalid_input" },
			});
		}
	});

	it("refuses issue_comment without a body or with an author argument", async () => {
		const client = await connect(fakeApi());
		for (const args of [
			{ ref: "ATL-1" },
			{ ref: "ATL-1", body: "x", author: { actor: "someone" } },
		]) {
			const { envelope, isError } = await call(client, "issue_comment", args);
			expect(isError).toBe(true);
			expect(envelope).toMatchObject({
				command: "issue.comment",
				error: { code: "invalid_input" },
			});
		}
	});
});

describe("release_list's changelog (ADR 0031, call 7)", () => {
	it("is not paged: limit or cursor with format changelog is invalid_input, and the API isn't called", async () => {
		const calls: Calls = [];
		const client = await connect(fakeApi({}, calls));
		for (const extra of [{ limit: 5 }, { cursor: "c1" }]) {
			const { envelope, isError } = await call(client, "release_list", {
				format: "changelog",
				...extra,
			});
			expect(isError).toBe(true);
			expect(envelope.error).toMatchObject({
				code: "invalid_input",
				details: { field: Object.keys(extra)[0] },
			});
		}
		expect(calls).toStrictEqual([]);
	});
});
