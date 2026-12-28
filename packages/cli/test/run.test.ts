import {
	type AddEvidenceInput,
	type AddProjectInput,
	type ArchiveExport,
	type BulkEditIssuesInput,
	type BulkItem,
	type BundleExport,
	type CommentAdd,
	type CommentList,
	type CommentView,
	type CriterionEvidence,
	type DocList,
	type EditReleaseInput,
	ERROR_CATEGORY,
	type ErrorCode,
	type EvidenceAdd,
	type EvidenceList,
	type EvidenceView,
	type ExportArchiveInput,
	type GitLinkAdd,
	type GitLinkList,
	type GitLinkView,
	type IssueBulkEdit,
	type IssueClaim,
	type IssueCreate,
	type IssueEdit,
	type IssueList,
	type IssueListItem,
	type IssueMove,
	type IssueShow,
	type McpCheck,
	type McpControl,
	type McpDoctor,
	type McpSetup,
	NEXT_STEPS,
	type Outcome,
	type ProjectDetail,
	type ReadyList,
	type ReleaseEdit,
	type ReleaseNotes,
	type RelocateProjectInput,
	type RequestView,
	type ResolutionView,
	type ReviewAdd,
	type ReviewList,
	type ReviewPlanInput,
	type ReviewView,
	type ServiceControl,
	type ServiceStatus,
	type ShipfrApi,
	SIMPLE_WORKFLOW,
	type WebOpen,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { shownIn } from "../src/human/format.ts";
import { commandPath, tilde } from "../src/human.ts";
import { type Browser, type CliIo, type HolderTokens, runCli } from "../src/index.ts";

/** A token as the holder files would give it, made from the actor so a test can find it in output. */
const tokenOf = (actor: string): string =>
	`tok_${actor.replace(/[^A-Za-z0-9]/g, "_")}`.padEnd(43, "x");

const detail: ProjectDetail = {
	uid: "019b3fa1-2ce8-7000-8000-000000000001",
	key: "ATL",
	name: "Atlas",
	path: "/home/dana/dev/atlas",
	added_at: "2026-11-29T10:00:00Z",
	git: null,
	archived_at: null,
	state: "ok",
	diagnostics: [],
	description: null,
	created_at: null,
	overview: null,
	descriptor: { file: ".shipfr/project.md", revision: null },
	issue_count: 2,
	documentation: [],
};

function fakeApi(outcome: Outcome<unknown>): ShipfrApi {
	const answer = async () => outcome as never;
	return {
		addProject: answer,
		relocateProject: answer,
		detachCheckout: answer,
		archiveProject: answer,
		unarchiveProject: answer,
		unregisterProject: answer,
		reviewPlan: answer,
		listReviews: answer,
		addEvidence: answer,
		listEvidence: answer,
		askRequest: answer,
		showRequest: answer,
		listRequests: answer,
		answerRequest: answer,
		withdrawRequest: answer,
		cancelExecution: answer,
		retryExecution: answer,
		showControl: answer,
		listControls: answer,
		ackControl: answer,
		createProject: answer,
		home: answer,
		setHome: answer,
		listProjects: answer,
		showProject: answer,
		workspace: answer,
		listIssues: answer,
		readyIssues: answer,
		projectHome: answer,
		nextIssue: answer,
		showIssue: answer,
		issueContext: answer,
		editIssue: answer,
		createIssue: answer,
		addComment: answer,
		listComments: answer,
		addGitLink: answer,
		listGitLinks: answer,
		listMilestones: answer,
		showMilestone: answer,
		createMilestone: answer,
		editMilestone: answer,
		rankMilestone: answer,
		listEpics: answer,
		showEpic: answer,
		createEpic: answer,
		editEpic: answer,
		listCycles: answer,
		showCycle: answer,
		createCycle: answer,
		editCycle: answer,
		moveUnfinished: answer,
		bulkEditIssues: answer,
		listReleases: answer,
		showRelease: answer,
		createRelease: answer,
		editRelease: answer,
		releaseNotes: answer,
		releaseChangelog: answer,
		listViews: answer,
		showView: answer,
		saveView: answer,
		editView: answer,
		removeView: answer,
		claimIssue: answer,
		renewClaim: answer,
		releaseClaim: answer,
		revokeClaim: answer,
		resetClaims: answer,
		listDocs: answer,
		showDoc: answer,
		listDocLinks: answer,
		showImage: answer,
		createDoc: answer,
		updateDoc: answer,
		appendDoc: answer,
		renameDoc: answer,
		mountDocs: answer,
		unmountDocs: answer,
		search: answer,
		indexStatus: answer,
		rebuildIndex: answer,
		showWorkflow: answer,
		useWorkflow: answer,
		validateWorkflow: answer,
		listAgents: answer,
		listLiveClaims: answer,
		addAgent: answer,
		showAgent: answer,
		removeAgent: answer,
		startExecution: answer,
		listExecutions: answer,
		listActivity: answer,
		showExecution: answer,
		resumeExecution: answer,
		postProgress: answer,
		postHandoff: answer,
		submitIssue: answer,
		rankIssue: answer,
		importBacklog: answer,
		checkImportBundle: answer,
		exportBundle: answer,
		createBackup: answer,
		listBackups: answer,
		collectDiagnostics: answer,
		checkHealth: answer,
		restoreBackup: answer,
		upgradeProject: answer,
		importBundle: answer,
		importFile: answer,
		showSettings: answer,
		pruneProject: answer,
		setSettings: answer,
		bindRepository: answer,
		unbindRepository: answer,
	};
}

const unused = async (): Promise<Outcome<never>> => ({
	ok: false,
	error: { code: "internal", message: "unused" },
});
const unusedMcp: McpControl = { serve: unused, setup: unused, doctor: unused };

async function run(
	argv: string[],
	api: ShipfrApi,
	{
		tty = false,
		env = {},
		columns,
		stdin = new Uint8Array(),
		stdinTTY = false,
		readLine,
		files = {},
		service = fakeService(),
		mcp = unusedMcp,
		browser = { open: async () => true },
		holders = {
			tokenFor: async (actor: string) => ({ ok: true, value: tokenOf(actor), warnings: [] }),
			existingToken: async (actor: string) => ({
				ok: true,
				value: tokenOf(actor),
				warnings: [],
			}),
		},
		user,
		written = new Map<string, Uint8Array>(),
		archive = async () => ({
			ok: false,
			error: { code: "internal", message: "export archive is not used here." },
		}),
		site = async () => ({
			ok: false,
			error: { code: "internal", message: "export site is not used here." },
		}),
		backup = async () => ({
			ok: false,
			error: { code: "internal", message: "backup --output is not used here." },
		}),
		restore = async () => ({
			ok: false,
			error: { code: "internal", message: "restore is not used here." },
		}),
		trust = async () => ({
			ok: false,
			error: { code: "internal", message: "trust is not used here." },
		}),
	}: {
		tty?: boolean;
		env?: object;
		columns?: number;
		stdin?: Uint8Array;
		stdinTTY?: boolean;
		readLine?: () => Promise<string | null>;
		files?: Record<string, Uint8Array>;
		service?: ServiceControl;
		mcp?: McpControl;
		browser?: Browser;
		holders?: HolderTokens;
		user?: string;
		written?: Map<string, Uint8Array>;
		archive?: CliIo["exportArchive"];
		site?: CliIo["exportSite"];
		backup?: CliIo["writeBackup"];
		restore?: CliIo["restoreBackupInto"];
		trust?: CliIo["trustBackupKey"];
	} = {},
) {
	let stdout = "";
	let stderr = "";
	const code = await runCli({
		argv,
		cwd: "/home/dana/dev/atlas",
		// Lease ends read in local time (SHIP-261): one zone for every machine the tests run on.
		env: { HOME: "/home/dana", TZ: "UTC", ...env },
		stdin: {
			isTTY: stdinTTY,
			readAll: async () => stdin,
			...(readLine === undefined ? {} : { readLine }),
		},
		writeFile: async (path: string, bytes: Uint8Array) => {
			if (path.startsWith("nope/"))
				throw new Error(`ENOENT: no such file or directory, open '${path}'`);
			written.set(path, bytes);
			return `/home/dana/dev/atlas/${path}`;
		},
		writeNewFile: async (path: string, bytes: Uint8Array) => {
			if (path.startsWith("nope/"))
				throw new Error(`ENOENT: no such file or directory, open '${path}'`);
			if (written.has(path)) return null;
			written.set(path, bytes);
			return `/home/dana/dev/atlas/${path}`;
		},
		readFile: async (path: string) => {
			const bytes = files[path];
			if (bytes === undefined) {
				throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
					code: "ENOENT",
				});
			}
			return bytes;
		},
		stdout: {
			write: (t: string) => (stdout += t),
			isTTY: tty,
			...(columns === undefined ? {} : { columns }),
		},
		stderr: { write: (t: string) => (stderr += t), isTTY: tty },
		api,
		exportArchive: archive,
		exportSite: site,
		writeBackup: backup,
		restoreBackupInto: restore,
		trustBackupKey: trust,
		checkProject: async () => ({
			ok: false,
			error: { code: "internal", message: "project check is not used here." },
		}),
		service,
		mcp,
		browser,
		holders,
		...(user === undefined ? {} : { user }),
		version: "1.2.3",
	});
	return { code, stdout, stderr };
}

function fakeService(
	answers: Partial<Record<keyof ServiceControl, Outcome<unknown>>> = {},
	seen: [string, unknown][] = [],
): ServiceControl {
	const answer = (name: keyof ServiceControl) => async (input?: unknown) => {
		seen.push([name, input]);
		return (answers[name] ?? {
			ok: false,
			error: { code: "internal", message: "unused" },
		}) as never;
	};
	return {
		start: answer("start"),
		serve: answer("serve"),
		status: answer("status"),
		stop: answer("stop"),
		open: answer("open"),
		set: answer("set"),
	};
}

describe("exit codes follow the error's category", () => {
	const expected: Record<string, number> = {
		internal: 1,
		invalid_argument: 2,
		not_found: 3,
		ambiguous_project: 4,
		ambiguous_issue: 4,
		recovery_required: 4,
		conflict: 4,
		validation_failed: 5,
		schema_unsupported: 5,
		store_unavailable: 6,
		io_failure: 6,
	};
	it.each(Object.keys(ERROR_CATEGORY) as ErrorCode[])("%s", async (code) => {
		const result = await run(
			["project", "list", "--json"],
			fakeApi({ ok: false, error: { code, message: "m" } }),
		);
		expect(result.code).toBe(expected[ERROR_CATEGORY[code]]);
		expect(JSON.parse(result.stdout).error).toStrictEqual({
			code,
			category: ERROR_CATEGORY[code],
			// Each code's next step, when core gave none (ADR 0034); an internal error says it is a bug.
			message: code === "internal" ? "m. This is a bug in ShipFR." : "m",
			hint: NEXT_STEPS[code],
			retryable: [
				"store.locked",
				"store.git_busy",
				"service.unavailable",
				"export.changed",
			].includes(code),
			details: {},
		});
	});
});

describe("output", () => {
	it("uses colour only on a TTY without NO_COLOR and without --json", async () => {
		const api = fakeApi({
			ok: true,
			value: {
				projects: [{ ...detail, location: "folder" }],
				home: { path: "/home/dana/ShipFR", source: "default" },
			},
			warnings: [],
		});
		expect((await run(["project", "list"], api, { tty: true })).stdout).toContain("\u001b[");
		expect(
			(await run(["project", "list"], api, { tty: true, env: { NO_COLOR: "1" } })).stdout,
		).not.toContain("\u001b[");
		expect((await run(["project", "list"], api)).stdout).not.toContain("\u001b[");
		expect((await run(["project", "list", "--json"], api, { tty: true })).stdout).not.toContain(
			"\u001b[",
		);
	});

	it("sends warnings to stderr as text and into meta.warnings as JSON", async () => {
		const warning = {
			code: "registry.duplicate_key",
			severity: "warning",
			message: "Shared key.",
		} as const;
		const api = fakeApi({
			ok: true,
			value: { outcome: "registered", project: detail },
			warnings: [warning],
		});
		const text = await run(["project", "add"], api);
		expect(text.stderr).toBe("warning: Shared key. (registry.duplicate_key)\n");
		const json = await run(["project", "add", "--json"], api);
		expect(json.stderr).toBe("");
		expect(JSON.parse(json.stdout).meta.warnings).toStrictEqual([warning]);
	});

	it("passes --project and the cwd to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: detail, warnings: [] });
		api.showProject = async (scope) => {
			seen = scope;
			return { ok: true, value: detail, warnings: [] };
		};
		await run(["--project", "ATL", "project", "show"], api);
		expect(seen).toStrictEqual({ cwd: "/home/dana/dev/atlas", project: "ATL" });
		await run(["project", "show"], api);
		expect(seen).toStrictEqual({ cwd: "/home/dana/dev/atlas" });
	});

	it("ignores a --json after --", async () => {
		const api = fakeApi({ ok: true, value: detail, warnings: [] });
		const result = await run(["project", "show", "--", "--json"], api);
		expect(result.stdout.startsWith("ATL  Atlas")).toBe(true);
	});

	it("prints its version", async () => {
		expect((await run(["-V"], fakeApi({ ok: true, value: null, warnings: [] }))).stdout).toBe(
			"1.2.3\n",
		);
	});
});

describe("issue commands", () => {
	const issue: IssueListItem = {
		uid: "019b3fa1-2ce8-7000-8000-000000000042",
		id: "ATL-42",
		title: "Add email sign-in with a one-time code sent to the address",
		status: "in_progress",
		priority: "high",
		blocked: true,
		blocked_type: null,
		blocked_reason: null,
		blocked_owner: null,
		blocked_next_action: null,
		assignee: null,
		delegate: null,
		labels: [],
		criteria_progress: null,
		file: ".shipfr/issues/ATL-42-add-email-sign-in.md",
		state: "ok",
		valid: true,
		diagnostics: [],
		revision: `sha256:${"a".repeat(64)}`,
		updated_at: "2026-11-30T08:00:00.000Z",
		claim: null,
	};
	const list: IssueList = {
		project: { uid: detail.uid, key: "ATL", name: "Atlas", path: detail.path, state: "ok" },
		status_filter: null,
		blocked_filter: null,
		issues: [issue],
		total: 1,
		next_cursor: null,
		states: SIMPLE_WORKFLOW.states,
	};

	it("passes the scope and every --status to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		api.listIssues = async (input) => {
			seen = input;
			return { ok: true, value: list, warnings: [] };
		};
		await run(["issue", "list", "--status", "todo,review", "--status", "In Progress"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			status: ["todo,review", "In Progress"],
		});
		await run(["--project", "ATL", "issue", "list"], api);
		expect(seen).toStrictEqual({ scope: { cwd: "/home/dana/dev/atlas", project: "ATL" } });
	});

	it("passes --limit and --cursor to the API, and says how to get the next page (SHIP-273.2)", async () => {
		let seen: unknown;
		const page: IssueList = { ...list, total: 3, next_cursor: "eyJvIjoxfQ" };
		const api = fakeApi({ ok: true, value: page, warnings: [] });
		api.listIssues = async (input) => {
			seen = input;
			return { ok: true, value: page, warnings: [] };
		};
		const shown = await run(["issue", "list", "--limit", "1", "--cursor", "eyJvIjowfQ"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			limit: 1,
			cursor: "eyJvIjowfQ",
		});
		expect(shown.stdout).toContain(
			"3 issues\n1 shown. For the next page, run the same command with --cursor eyJvIjoxfQ\n",
		);
		const json = await run(["issue", "list", "--limit", "1", "--json"], api);
		expect(JSON.parse(json.stdout).data.next_cursor).toBe("eyJvIjoxfQ");
		const last = await run(["issue", "list"], fakeApi({ ok: true, value: list, warnings: [] }));
		expect(last.stdout).not.toContain("--cursor");
	});

	it("refuses a --limit that isn't a whole number before calling the API", async () => {
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		let called = false;
		api.listIssues = async () => {
			called = true;
			return { ok: true, value: list, warnings: [] };
		};
		const result = await run(["issue", "list", "--limit", "ten", "--json"], api);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "issue.list",
			error: {
				code: "invalid_input",
				message: "--limit takes a whole number, such as --limit 20.",
			},
		});
		expect(called).toBe(false);
	});

	it("passes the ref to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.showIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "not_found.issue", message: "No." } };
		};
		const result = await run(["issue", "show", "atl-42", "--project", "/x"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas", project: "/x" },
			ref: "atl-42",
		});
		expect(result.code).toBe(3);
	});

	it("names the issue command in a usage error", async () => {
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		const missing = await run(["issue", "show", "--json"], api);
		expect(missing.code).toBe(2);
		expect(JSON.parse(missing.stdout)).toMatchObject({
			command: "issue.show",
			error: { code: "invalid_input" },
		});
		const unknown = await run(["issue", "list", "--status", "x", "--sort", "id", "--json"], api);
		expect(JSON.parse(unknown.stdout)).toMatchObject({ command: "issue.list" });
	});

	it("cuts long titles to the terminal width only on a TTY", async () => {
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		const wide = await run(["issue", "list"], api, { columns: 60 });
		expect(wide.stdout).toContain(issue.title);
		const narrow = await run(["issue", "list"], api, {
			tty: true,
			columns: 60,
			env: { NO_COLOR: "1" },
		});
		const row = narrow.stdout.split("\n").find((line) => line.startsWith("ATL-42"));
		expect(row).toBe("ATL-42  In Progress  High      Add email sign-in w\u2026  blocked");
		expect(row?.length).toBe(60);
	});

	it("marks each claimed issue with its holder, and lists who holds it until when (SHIP-260)", async () => {
		const claim = {
			actor: "ship-cl",
			via: "mcp claude-code",
			agent: null,
			session: null,
			generation: 2,
			epoch: 1,
			claimed_at: "2026-12-02T10:00:00.000Z",
			renewed_at: "2026-12-02T10:00:00.000Z",
			expires_at: "2026-12-02T11:00:00.000Z",
		};
		const free = { ...issue, uid: "u-43", id: "ATL-43", title: "Free", blocked: false };
		const claimed = { ...issue, title: "Taken", blocked: false, claim };
		const api = fakeApi({
			ok: true,
			value: { ...list, issues: [claimed, free], total: 2 },
			warnings: [],
		});
		const listed = await run(["issue", "list"], api, { env: { NO_COLOR: "1" } });
		expect(listed.stdout).toContain("ATL-42  In Progress  High      Taken  claimed by ship-cl\n");
		expect(listed.stdout).toContain("ATL-43  In Progress  High      Free\n");
		expect(listed.stdout).toContain(
			"\nClaimed\nATL-42  ship-cl (mcp claude-code) until 2026-12-02 11:00 UTC (2026-12-02T11:00:00.000Z)\n",
		);
		const json = JSON.parse((await run(["issue", "list", "--json"], api)).stdout);
		expect(json.data.issues.map((i: IssueListItem) => i.claim)).toStrictEqual([claim, null]);

		const unclaimed = await run(
			["issue", "list"],
			fakeApi({ ok: true, value: list, warnings: [] }),
		);
		expect(unclaimed.stdout).not.toContain("Claimed");
	});

	it.each([
		["urgent", "Urgent"],
		["high", "High"],
		["medium", "Medium"],
		["low", "Low"],
	] as const)(
		"prints the priority %s as %s in issue list and issue show, and --json as stored",
		async (priority, label) => {
			const summary = { ...issue, title: "Add email sign-in", priority };
			const listApi = fakeApi({ ok: true, value: { ...list, issues: [summary] }, warnings: [] });
			const listed = await run(["issue", "list"], listApi);
			expect(listed.stdout).toContain(`ATL-42  In Progress  ${label.padEnd(8)}  Add email sign-in`);
			const listJson = await run(["issue", "list", "--json"], listApi);
			expect(JSON.parse(listJson.stdout).data.issues[0].priority).toBe(priority);

			const showValue: IssueShow = {
				project: list.project,
				issue: {
					...summary,
					project_uid: null,
					created_at: null,
					blocked_reason: null,
					estimate: null,
					due: null,
					blocked_by: [],
					documents: [],
					body: null,
					body_line: null,
					criteria: null,
				},
				blockers: [],
				blocks: [],
				documents: [],
				claim: null,
				execution: null,
				states: SIMPLE_WORKFLOW.states,
			};
			const showApi = fakeApi({ ok: true, value: showValue, warnings: [] });
			const shown = await run(["issue", "show", "ATL-42"], showApi);
			expect(shown.stdout).toContain(`\nPriority  ${label}\n`);
			const showJson = await run(["issue", "show", "ATL-42", "--json"], showApi);
			expect(JSON.parse(showJson.stdout).data.issue.priority).toBe(priority);
		},
	);

	it("prints the latest comments last on issue show, and how to read the earlier ones (ADR 0021)", async () => {
		const note = (n: number): CommentView => ({
			id: `ATL-42-c${n}`,
			uid: null,
			file: `.shipfr/comments/ATL-42-c${n}.md`,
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
		const showValue: IssueShow = {
			project: list.project,
			issue: {
				...issue,
				project_uid: null,
				created_at: null,
				blocked_reason: null,
				estimate: null,
				due: null,
				blocked_by: [],
				documents: [],
				body: null,
				body_line: null,
				criteria: null,
			},
			blockers: [],
			blocks: [],
			documents: [],
			claim: null,
			execution: null,
			states: SIMPLE_WORKFLOW.states,
			comments: { total: 23, latest: [note(4), note(5)] },
		};
		const shown = await run(
			["issue", "show", "ATL-42"],
			fakeApi({ ok: true, value: showValue, warnings: [] }),
		);
		expect(shown.stdout).toMatch(
			/\nComments {2}23\n21 earlier comments: shipfr issue comments ATL-42\n\nATL-42-c4 {2}dana \(cli\) {2}2026-12-05T03:04:00Z\n {2}Comment 4\.\n\nATL-42-c5 .*\n {2}Comment 5\.\n$/,
		);
	});

	it("lists the issue's requests on issue show, pending and answered, with the answer's first line (ADR 0029)", async () => {
		const request = (n: number, answered: boolean): RequestView => ({
			id: `ATL-42-q${n}`,
			uid: null,
			file: `.shipfr/requests/ATL-42-q${n}.md`,
			issue: { uid: null, id: "ATL-42" },
			kind: answered ? "decision" : "question",
			title: answered ? "Which length?" : "Ship on Friday?",
			options: answered
				? [
						{ key: "six", label: "6 digits", description: null },
						{ key: "eight", label: "8 digits", description: null },
					]
				: [],
			answer_by: "person",
			to: null,
			execution: "ATL-42-e1",
			actor: "dana",
			agent: "ship-cl",
			via: "mcp claude-code",
			session: null,
			created_at: "2026-12-07T10:00:00Z",
			body: "",
			state: answered ? "answered" : "pending",
			resolution: answered
				? {
						id: `ATL-42-q${n}-resolution`,
						uid: null,
						file: `.shipfr/requests/ATL-42-q${n}-resolution.md`,
						outcome: "answered",
						option: "eight",
						option_label: "8 digits",
						request_revision: null,
						request_changed: false,
						actor: "jo",
						agent: null,
						via: "terminal",
						session: null,
						created_at: "2026-12-07T11:00:00Z",
						body: "Harder to guess.\nMore below.",
						counts: true,
						fault: null,
						revision: null,
						diagnostics: [],
					}
				: null,
			valid: true,
			revision: null,
			diagnostics: [],
		});
		const showValue: IssueShow = {
			project: list.project,
			issue: {
				...issue,
				project_uid: null,
				created_at: null,
				blocked_reason: null,
				estimate: null,
				due: null,
				blocked_by: [],
				documents: [],
				body: null,
				body_line: null,
				criteria: null,
			},
			blockers: [],
			blocks: [],
			documents: [],
			claim: null,
			execution: null,
			states: SIMPLE_WORKFLOW.states,
			requests: [request(2, false), request(1, true)],
		};
		const shown = await run(
			["issue", "show", "ATL-42"],
			fakeApi({ ok: true, value: showValue, warnings: [] }),
		);
		expect(shown.stdout).toContain(
			[
				"Requests  1 pending",
				"  ATL-42-q2  pending  Ship on Friday?  asked by ship-cl",
				"  ATL-42-q1  answered  Which length?  asked by ship-cl",
				"      eight (8 digits): Harder to guess.  by jo (terminal)",
				"  Read one: shipfr request show ATL-42-q2",
			].join("\n"),
		);

		// The request's file changed since: the summary says so, and names no label.
		const base = request(1, true);
		const changed = {
			...base,
			options: [{ key: "eight", label: "No code at all", description: null }],
			resolution: {
				...(base.resolution as ResolutionView),
				option_label: null,
				request_changed: true,
			},
		};
		const issueChanged = await run(
			["issue", "show", "ATL-42"],
			fakeApi({ ok: true, value: { ...showValue, requests: [changed] }, warnings: [] }),
		);
		expect(issueChanged.stdout).toContain(
			[
				"  ATL-42-q1  answered, changed since  Which length?  asked by ship-cl",
				"      eight, as it read then: Harder to guess.  by jo (terminal)",
				"      Its title, options and text are what the file says today, not what the answer was given to.",
				"  Read one: shipfr request show ATL-42-q1",
			].join("\n"),
		);
		const { project } = list;
		const listed = await run(
			["request", "list", "--state", "all"],
			fakeApi({ ok: true, value: { project, requests: [changed] }, warnings: [] }),
		);
		expect(listed.stdout).toContain("ATL-42-q1  answered, changed since  decision");
		const one = await run(
			["request", "show", "ATL-42-q1"],
			fakeApi({ ok: true, value: { project, request: changed }, warnings: [] }),
		);
		expect(one.stdout).toContain("ATL-42-q1  answered, changed since  Which length?\n");
		expect(one.stdout).toContain(
			"\nIts title, options and text are what the file says today, not what the answer was given to.\n",
		);
		expect(one.stdout).toContain("\nOptions today\n    eight  No code at all\n");
		expect(one.stdout).toContain("\nAnswered: eight, as it read then\n");

		// An agent that asked under the person's own name: the answer says that it is the person's.
		const own = { ...request(1, true), actor: "jo", agent: null };
		const issueOwn = await run(
			["issue", "show", "ATL-42"],
			fakeApi({ ok: true, value: { ...showValue, requests: [own] }, warnings: [] }),
		);
		expect(issueOwn.stdout).toContain("by jo (terminal), a person's answer\n");
	});

	it("names the request it asked when issue ask --wait can't read it back, so a retry doesn't ask twice", async () => {
		const asked = {
			project: { key: "ATL" },
			request: {
				id: "ATL-42-q3",
				uid: "019b3fa1-2ce8-7000-8000-0000000000c3",
				file: ".shipfr/requests/ATL-42-q3.md",
				state: "pending",
			},
		};
		const api: ShipfrApi = {
			...fakeApi({ ok: true, value: asked, warnings: [] }),
			showRequest: async () =>
				({
					ok: false,
					error: { code: "io.failure", message: "The requests folder can't be read." },
				}) as never,
		};
		const text = await run(
			["issue", "ask", "ATL-42", "Ship on Friday?", "--wait", "5", "--actor", "ship-cl"],
			api,
		);
		expect(text.code).not.toBe(0);
		expect(text.stderr).toContain("Asked ATL-42-q3 (.shipfr/requests/ATL-42-q3.md)");
		expect(text.stderr).toContain("shipfr request show ATL-42-q3 --wait 5");
		const json = await run(
			["issue", "ask", "ATL-42", "Ship on Friday?", "--wait", "5", "--actor", "ship-cl", "--json"],
			api,
		);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: false,
			error: {
				code: "io.failure",
				details: { request: { id: "ATL-42-q3", file: ".shipfr/requests/ATL-42-q3.md" } },
			},
		});
	});

	it("lists an override on issue show: who, when, the move, the reason and what it skipped (SHIP-329.5)", async () => {
		const showValue: IssueShow = {
			project: list.project,
			issue: {
				...issue,
				project_uid: null,
				created_at: null,
				blocked_reason: null,
				estimate: null,
				due: null,
				blocked_by: [],
				documents: [],
				body: null,
				body_line: null,
				criteria: null,
			},
			blockers: [],
			blocks: [],
			documents: [],
			claim: null,
			execution: null,
			states: SIMPLE_WORKFLOW.states,
			reviews: {
				state: "no_plan",
				reviews: [
					{
						id: "ATL-42-r1",
						uid: "019b3fa1-2ce8-7000-8000-0000000b0001",
						file: ".shipfr/reviews/ATL-42-r1.md",
						decision: "override",
						plan_revision: null,
						reason: "Checked by hand.",
						move: { from: "in_progress", to: "done" },
						refused: [{ code: "acceptance_criteria", message: "AC-1 is not checked" }],
						actor: "dana",
						agent: null,
						via: "terminal",
						session: null,
						created_at: "2026-12-06T10:15:00Z",
						standing: "verified",
						unverified: null,
						body: "",
						revision: null,
						diagnostics: [],
					},
				],
			},
		};
		const shown = await run(
			["issue", "show", "ATL-42"],
			fakeApi({ ok: true, value: showValue, warnings: [] }),
		);
		expect(shown.stdout).toContain(
			"\nReviews  1\nATL-42-r1  override In Progress to Done  verified  dana (terminal)  2026-12-06T10:15:00Z\n  Reason   Checked by hand.\n  Skipped  AC-1 is not checked\nThe plan and its reviews: shipfr issue reviews ATL-42\n",
		);
	});

	it("passes the ref, the status and the expected revision of issue edit to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "conflict.stale_revision", message: "Changed." } };
		};
		const result = await run(
			["issue", "edit", "ATL-42", "--status", "In Progress", "--expected-revision", "sha256:abc"],
			api,
		);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			ref: "ATL-42",
			status: "In Progress",
			expected_revision: "sha256:abc",
			// Every move says how it was made, should it reopen the issue (ADR 0026).
			reopen: { via: "cli" },
		});
		expect(result.code).toBe(4);
		await run(["issue", "edit", "ATL-42", "--status", "done", "--project", "ATL"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas", project: "ATL" },
			ref: "ATL-42",
			status: "done",
			reopen: { via: "cli" },
		});
	});

	it("needs a change for issue edit, and names the command in usage errors", async () => {
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		const none = await run(["issue", "edit", "ATL-42", "--json"], api);
		expect(none.code).toBe(2);
		expect(JSON.parse(none.stdout)).toMatchObject({
			command: "issue.edit",
			error: {
				code: "invalid_input",
				message:
					"issue edit needs a change: --title, --milestone, --no-milestone, --epic, --no-epic, --cycle, --no-cycle, --release, --no-release, --status, --priority, --assignee, --delegate, --no-delegate, --add-label, --remove-label, --labels, --add-doc, --remove-doc, --estimate, --due, --body-file, --clear or --input, such as --status in_progress; or only --expected-revision to check it.",
			},
		});
		const unknown = await run(
			["issue", "edit", "ATL-42", "--expected-revision", "x", "--colour", "y", "--json"],
			api,
		);
		expect(JSON.parse(unknown.stdout)).toMatchObject({
			command: "issue.edit",
			error: { code: "invalid_input" },
		});
	});

	it("prints the status change in colour on a TTY", async () => {
		const api = fakeApi({
			ok: true,
			value: {
				project: list.project,
				issue: { ...issue, status: "done" },
				change: "replaced",
				changes: [{ field: "status", previous: "in_progress", value: "done" }],
				previous_status: "in_progress",
				previous_revision: `sha256:${"a".repeat(64)}`,
				revision: `sha256:${"b".repeat(64)}`,
			},
			warnings: [],
		});
		const plain = await run(["issue", "edit", "ATL-42", "--status", "done"], api);
		expect(plain.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42  Add email sign-in with a one-time code sent to the address",
				"Status    In Progress -> Done",
				`Revision  sha256:${"b".repeat(12)} (was sha256:${"a".repeat(12)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
		const coloured = await run(["issue", "edit", "ATL-42", "--status", "done"], api, { tty: true });
		expect(coloured.stdout).toContain("\u001b[");
	});

	it("passes issue move's state, --check, --override with --reason, a revision, a key and the actor's claim", async () => {
		const seen: unknown[] = [];
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async (input) => {
			seen.push(input);
			return { ok: false, error: { code: "invalid_input", message: "Stop." } };
		};
		const env = { SHIPFR_ACTOR: "dana" };
		await run(
			[
				"issue",
				"move",
				"ATL-42",
				"--to",
				"review",
				"--expected-revision",
				"sha256:abcdefabcdef",
				"--idempotency-key",
				"k-1",
			],
			api,
			{ env },
		);
		await run(["issue", "move", "ATL-42", "--to", "In Progress", "--check"], api, { env });
		await run(
			["issue", "move", "ATL-42", "--to", "done", "--override", "--reason", "Shipped by hand"],
			api,
			{ env },
		);
		await run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--status",
				"done",
				"--override",
				"--reason",
				"Shipped",
				"--check",
			],
			api,
			{ env },
		);
		const holder = { token: tokenOf("dana"), actor: "dana", via: "cli" };
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(seen).toStrictEqual([
			{
				scope,
				ref: "ATL-42",
				holder,
				status: "review",
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-1",
				reopen: { via: "cli" },
			},
			{ scope, ref: "ATL-42", holder, status: "In Progress", check: true, reopen: { via: "cli" } },
			{
				scope,
				ref: "ATL-42",
				holder,
				status: "done",
				// No terminal on standard input and output here: the CLI says so, as ADR 0026's review records it.
				reopen: { via: "cli" },
				override: { reason: "Shipped by hand", via: "cli" },
			},
			{
				scope,
				ref: "ATL-42",
				holder,
				status: "done",
				check: true,
				reopen: { via: "cli" },
				override: { reason: "Shipped", via: "cli" },
			},
		]);
	});

	it("asks for --to, and for --override and --reason together, before issue move calls the API", async () => {
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		let called = false;
		api.editIssue = async () => {
			called = true;
			return { ok: false, error: { code: "invalid_input", message: "Stop." } };
		};
		for (const [args, text] of [
			[["issue", "move", "ATL-42"], "issue move needs --to"],
			[["issue", "move", "ATL-42", "--to", "done", "--override"], "--override needs --reason"],
			[
				["issue", "edit", "ATL-42", "--title", "Renamed", "--reason", "x"],
				"--reason goes with --override, or with a move out of Done",
			],
			[["issue", "edit", "ATL-42", "--status", "done", "--override"], "--override needs --reason"],
		] as const) {
			const result = await run([...args, "--json"], api);
			expect(result.code, args.join(" ")).toBe(2);
			const envelope = JSON.parse(result.stdout);
			expect(envelope.command).toBe(args[1] === "move" ? "issue.move" : "issue.edit");
			expect(envelope.error.message).toContain(text);
		}
		expect(called).toBe(false);
	});

	it("prints a move, a check and an override, and every reason of a refused move on its own line", async () => {
		const moved = (move: IssueMove, changed: boolean): ShipfrApi =>
			fakeApi({
				ok: true,
				value: {
					project: list.project,
					issue: { ...issue, status: changed ? "review" : "in_progress" },
					change: changed ? "replaced" : "unchanged",
					changes: changed ? [{ field: "status", previous: "in_progress", value: "review" }] : [],
					move,
					previous_status: "in_progress",
					previous_revision: `sha256:${"a".repeat(64)}`,
					revision: `sha256:${"b".repeat(64)}`,
				} satisfies IssueEdit,
				warnings: [],
			});
		const move = { from: "in_progress", to: "review", check: false, override: null };
		const plain = await run(["issue", "move", "ATL-42", "--to", "review"], moved(move, true));
		expect(plain.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42  Add email sign-in with a one-time code sent to the address",
				"Moved from In Progress to Review.",
				`Revision  sha256:${"b".repeat(12)} (was sha256:${"a".repeat(12)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
		const checked = await run(
			["issue", "move", "ATL-42", "--to", "review", "--check"],
			moved({ ...move, check: true }, false),
		);
		expect(checked.stdout).toContain(
			"ATL-42 can move from In Progress to Review. Nothing was written (--check).\n",
		);
		const overridden = await run(
			["issue", "move", "ATL-42", "--to", "review", "--override", "--reason", "Reviewed live"],
			moved(
				{
					...move,
					override: {
						reason: "Reviewed live",
						actor: "dana",
						refused: [
							{ code: "acceptance_criteria", message: "AC-1 is not checked" },
							{ code: "acceptance_criteria", message: "AC-2 is not checked" },
						],
						review: "ATL-42-r3",
					},
				},
				true,
			),
		);
		expect(overridden.stdout).toContain(
			"Moved from In Progress to Review, skipping the workflow's rules.\nOverride  Reviewed live (by dana)\nSkipped   AC-1 is not checked\n          AC-2 is not checked\nRecorded  ATL-42-r3  .shipfr/reviews/ATL-42-r3.md\n",
		);

		const refusal = {
			code: "workflow.transition_refused",
			message:
				"ATL-44 can't move from In Progress to Review: AC-2 is not checked; DOD-2 is not checked. Nothing was written.",
			hint: "Fix each reason, then move it again; --check (check: true over MCP) answers without writing.",
			details: {
				issue: "ATL-44",
				file: ".shipfr/issues/ATL-44-share-a-trip-by-link.md",
				from: "in_progress",
				to: "review",
				labels: { from: "In Progress", to: "Review" },
				reasons: [
					{ code: "acceptance_criteria", message: "AC-2 is not checked", id: "AC-2", text: "x" },
					{ code: "definition_of_done", message: "DOD-2 is not checked", id: "DOD-2", text: "y" },
				],
			},
		} as const;
		const refused = await run(
			["issue", "move", "ATL-44", "--to", "review"],
			fakeApi({ ok: false, error: refusal }),
		);
		expect(refused.code).toBe(5);
		expect(refused.stderr).toBe(
			[
				"error: ATL-44 can't move from In Progress to Review (workflow.transition_refused)",
				"  - AC-2 is not checked",
				"  - DOD-2 is not checked",
				"Nothing was written.",
				`hint: ${refusal.hint}`,
				"",
			].join("\n"),
		);
		const json = await run(
			["issue", "move", "ATL-44", "--to", "review", "--json"],
			fakeApi({ ok: false, error: refusal }),
		);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: false,
			command: "issue.move",
			error: {
				code: "workflow.transition_refused",
				category: "validation_failed",
				details: refusal.details,
			},
		});
	});

	it("passes issue block's and unblock's keys, a revision, a key and the actor's claim to the API", async () => {
		const seen: unknown[] = [];
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async (input) => {
			seen.push(input);
			return { ok: false, error: { code: "invalid_input", message: "Stop." } };
		};
		await run(
			[
				"issue",
				"block",
				"ATL-42",
				"--type",
				"decision",
				"--reason",
				"Which provider?",
				"--next",
				"Dana picks one",
				"--expected-revision",
				"sha256:abcdefabcdef",
				"--idempotency-key",
				"k-1",
			],
			api,
		);
		await run(["issue", "unblock", "ATL-42", "--owner", "x"], api);
		await run(["issue", "unblock", "ATL-42", "--actor", "agent-a"], api);
		api.listIssues = async (input) => {
			seen.push(input);
			return { ok: false, error: { code: "invalid_input", message: "Stop." } };
		};
		await run(["issue", "list", "--blocked"], api);
		expect(seen).toStrictEqual([
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-42",
				blocked: true,
				blocked_type: "decision",
				blocked_reason: "Which provider?",
				blocked_next_action: "Dana picks one",
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-1",
			},
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-42",
				holder: { token: tokenOf("agent-a"), actor: "agent-a", via: "cli" },
				blocked: false,
			},
			{ scope: { cwd: "/home/dana/dev/atlas" }, blocked: true },
		]);
	});

	it("passes issue dep add's and remove's issues, a revision and a key to the API, without a claim", async () => {
		const seen: unknown[] = [];
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async (input) => {
			seen.push(input);
			return { ok: false, error: { code: "dependency.cycle", message: "A cycle." } };
		};
		const add = await run(
			[
				"issue",
				"dep",
				"add",
				"ATL-42",
				"ATL-31",
				"atl-7",
				"--expected-revision",
				"sha256:abcdefabcdef",
				"--idempotency-key",
				"k-1",
			],
			api,
		);
		expect(add.code).toBe(4);
		await run(["issue", "dep", "remove", "ATL-42", "ATL-31", "--project", "ATL"], api);
		const missing = await run(["issue", "dep", "add", "ATL-42", "--json"], api);
		expect(missing.code).toBe(2);
		expect(JSON.parse(missing.stdout)).toMatchObject({ command: "issue.dep.add" });
		api.editIssue = async () => ({
			ok: false,
			error: { code: "dependency.cross_project", message: "Later." },
		});
		const other = await run(["issue", "dep", "add", "ATL-42", "WEB-1", "--json"], api);
		expect(other.code).toBe(2);
		expect(JSON.parse(other.stdout)).toMatchObject({
			command: "issue.dep.add",
			error: { code: "dependency.cross_project" },
		});
		expect(seen).toStrictEqual([
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-42",
				add_blocked_by: ["ATL-31", "atl-7"],
				expected_revision: "sha256:abcdefabcdef",
				idempotency_key: "k-1",
			},
			{
				scope: { cwd: "/home/dana/dev/atlas", project: "ATL" },
				ref: "ATL-42",
				remove_blocked_by: ["ATL-31"],
			},
		]);
	});

	it("prints what issue dep changed, what was already so, and what the issue waits on", async () => {
		const blocker = (n: number, title: string) => ({
			uid: `uid-${n}`,
			resolved: true,
			id: `ATL-${n}`,
			title,
			status: "todo" as const,
		});
		const edit = (change: "replaced" | "unchanged", dependencies: IssueEdit["dependencies"]) =>
			fakeApi({
				ok: true,
				value: {
					project: list.project,
					issue,
					change,
					changes: [],
					dependencies,
					previous_status: "in_progress",
					previous_revision: `sha256:${"a".repeat(64)}`,
					revision: `sha256:${(change === "replaced" ? "b" : "a").repeat(64)}`,
				},
				warnings: [],
			});
		const added = await run(
			["issue", "dep", "add", "ATL-42", "ATL-31", "ATL-7"],
			edit("replaced", {
				changed: [blocker(31, "Session design")],
				already: [blocker(7, "Login page")],
				blockers: [blocker(7, "Login page"), blocker(31, "Session design")],
			}),
		);
		expect(added.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42 now waits on ATL-31.",
				"ATL-42 already waits on ATL-7; nothing to change.",
				"Waits on  ATL-7  Login page  (To Do)",
				"          ATL-31  Session design  (To Do)",
				`Revision  sha256:${"b".repeat(12)} (was sha256:${"a".repeat(12)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
		const none = await run(
			["issue", "dep", "remove", "ATL-42", "ATL-9"],
			edit("unchanged", { changed: [], already: [blocker(9, "Other")], blockers: [] }),
		);
		expect(none.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42 doesn't wait on ATL-9; nothing to change.",
				"Nothing written.",
				"Waits on  (nothing)",
				`Revision  sha256:${"a".repeat(12)}`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
	});

	it("passes issue relate's, unrelate's and duplicate's issues to the API, a claim only for a duplicate that moves", async () => {
		const seen: unknown[] = [];
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async (input) => {
			seen.push(input);
			return { ok: false, error: { code: "dependency.cycle", message: "A loop." } };
		};
		await run(["issue", "relate", "ATL-42", "ATL-31", "WEB-7", "--idempotency-key", "k-1"], api);
		await run(["issue", "unrelate", "ATL-42", "WEB-7", "--project", "ATL"], api);
		await run(["issue", "duplicate", "ATL-42", "--of", "ATL-31", "--actor", "agent-a"], api);
		await run(["issue", "duplicate", "ATL-42", "--of", "WEB-7", "--keep-status"], api);
		await run(["issue", "duplicate", "ATL-42", "--clear"], api);
		expect(seen).toStrictEqual([
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-42",
				add_related: ["ATL-31", "WEB-7"],
				idempotency_key: "k-1",
			},
			{
				scope: { cwd: "/home/dana/dev/atlas", project: "ATL" },
				ref: "ATL-42",
				remove_related: ["WEB-7"],
			},
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-42",
				holder: { token: tokenOf("agent-a"), actor: "agent-a", via: "cli" },
				duplicate_of: "ATL-31",
			},
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-42",
				duplicate_of: "WEB-7",
				keep_status: true,
			},
			{ scope: { cwd: "/home/dana/dev/atlas" }, ref: "ATL-42", duplicate_of: null },
		]);
		for (const argv of [
			["issue", "duplicate", "ATL-42", "--json"],
			["issue", "duplicate", "ATL-42", "--of", "ATL-31", "--clear", "--json"],
			["issue", "duplicate", "ATL-42", "--clear", "--keep-status", "--json"],
		]) {
			const refused = await run(argv, api);
			expect(refused.code).toBe(2);
			expect(JSON.parse(refused.stdout)).toMatchObject({ command: "issue.duplicate" });
		}
		expect(seen).toHaveLength(5);
	});

	it("prints what issue relate and duplicate changed, and the other sides written", async () => {
		const linked = (n: number, title: string) => ({
			uid: `uid-${n}`,
			resolved: true,
			id: `ATL-${n}`,
			title,
			status: "todo" as const,
		});
		const edit = (value: Partial<IssueEdit>) =>
			fakeApi({
				ok: true,
				value: {
					project: list.project,
					issue,
					change: "replaced",
					changes: [],
					previous_status: "in_progress",
					previous_revision: `sha256:${"a".repeat(64)}`,
					revision: `sha256:${"b".repeat(64)}`,
					...value,
				},
				warnings: [],
			});
		const related = await run(
			["issue", "relate", "ATL-42", "ATL-31", "ATL-7"],
			edit({
				related: {
					changed: [linked(31, "Session design")],
					already: [linked(7, "Login page")],
					related: [linked(31, "Session design")],
				},
			}),
		);
		expect(related.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42 is now related to ATL-31.",
				"ATL-42 is already related to ATL-7; nothing to change.",
				"Related   ATL-31  Session design  (To Do)",
				`Revision  sha256:${"b".repeat(12)} (was sha256:${"a".repeat(12)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
		const other = { ...issue, id: "ATL-7", file: ".shipfr/issues/ATL-7-login-page.md" };
		const removed = await run(
			["issue", "unrelate", "ATL-42", "ATL-7"],
			edit({
				change: "unchanged",
				revision: `sha256:${"a".repeat(64)}`,
				related: { changed: [linked(7, "Login page")], already: [], related: [] },
				other_sides: [
					{
						project: list.project,
						issue: other,
						change: "replaced",
						changes: [],
						previous_status: "todo",
						previous_revision: `sha256:${"c".repeat(64)}`,
						revision: `sha256:${"d".repeat(64)}`,
					},
				],
			}),
		);
		expect(removed.stdout).toContain("ATL-42 is no longer related to ATL-7.\n");
		expect(removed.stdout).toContain(
			"Removed from ATL-7, which held the link (.shipfr/issues/ATL-7-login-page.md).\n",
		);
		expect(removed.stdout).not.toContain("Nothing written.");
		const duplicate = await run(
			["issue", "duplicate", "ATL-42", "--of", "ATL-31"],
			edit({
				issue: { ...issue, status: "canceled" },
				duplicate: linked(31, "Session design"),
				changes: [{ field: "status", previous: "in_progress", value: "canceled" }],
			}),
		);
		expect(duplicate.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42 duplicates ATL-31.",
				"Moved to Canceled.",
				"Duplicate of  ATL-31  Session design  (To Do)",
				"Status        Canceled",
				`Revision      sha256:${"b".repeat(12)} (was sha256:${"a".repeat(12)})`,
				"File          .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
	});

	it("asks for --type, --reason and --next before issue block calls the API", async () => {
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		let called = false;
		api.editIssue = async () => {
			called = true;
			return { ok: false, error: { code: "invalid_input", message: "Stop." } };
		};
		const result = await run(["issue", "block", "ATL-42", "--owner", "dana", "--json"], api);
		expect(result.code).toBe(2);
		const envelope = JSON.parse(result.stdout);
		expect(envelope).toMatchObject({
			ok: false,
			command: "issue.block",
			error: { code: "invalid_input" },
		});
		expect(envelope.error.message).toContain("--type, --reason, --next");
		expect(called).toBe(false);
	});

	it("passes every field and each --clear of issue edit to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "invalid_input", message: "Stop." } };
		};
		await run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--title",
				"New: title",
				"--priority",
				"High",
				"--assignee",
				"dana",
				"--due",
				"2026-12-15",
				"--status",
				"done",
			],
			api,
		);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			ref: "ATL-42",
			title: "New: title",
			status: "done",
			priority: "High",
			assignee: "dana",
			due: "2026-12-15",
			reopen: { via: "cli" },
		});
		await run(["issue", "edit", "ATL-42", "--clear", "Assignee, due", "--clear", "priority"], api);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			ref: "ATL-42",
			priority: null,
			assignee: null,
			due: null,
		});
		// An empty title reaches core, which refuses it; the CLI doesn't turn it into a clear.
		await run(["issue", "edit", "ATL-42", "--title", ""], api);
		expect(seen).toMatchObject({ title: "" });
	});

	it.each([
		[["--clear", "title"], "An issue's title can't be cleared; give a new one with --title."],
		[["--clear", "status"], "An issue's status can't be cleared; give a new one with --status."],
		[
			["--clear", "body"],
			"The body can't be cleared with --clear; give an empty file with --body-file.",
		],
		[
			["--clear", "blocked"],
			'"blocked" can\'t be cleared: use priority, assignee, delegate, labels, documents, estimate, due.',
		],
		[["--clear", "due", "--due", "2026-12-15"], "Set --due or clear it, not both."],
		[["--clear", "estimate", "--estimate", "3 points"], "Set --estimate or clear it, not both."],
		[["--clear", "labels", "--add-label", "a"], "Set the labels or clear them, not both."],
		[["--clear", "labels", "--labels", "a"], "Set the labels or clear them, not both."],
		[["--labels", ""], "Give at least one label with --labels, or clear them with --clear labels."],
		[["--labels", " , "], "--labels needs label names, separated with commas, none of them empty."],
		[
			["--add-label", "a,,b"],
			"--add-label needs label names, separated with commas, none of them empty.",
		],
		[
			["--estimate", "abc"],
			'"abc" is not an estimate: give a number and a unit, such as "3 points", "2.5 hours" or "1 day".',
		],
		[
			["--estimate", "-1 points"],
			'"-1 points" is not an estimate: give a number and a unit, such as "3 points", "2.5 hours" or "1 day".',
		],
		[
			["--estimate", "1e3 points"],
			'"1e3 points" is not an estimate: give a number and a unit, such as "3 points", "2.5 hours" or "1 day".',
		],
		[
			["--estimate", "3"],
			'"3" is not an estimate: give a number and a unit, such as "3 points", "2.5 hours" or "1 day".',
		],
		[
			["--body-file", "missing.md"],
			"Can't read the body from missing.md: ENOENT: no such file or directory, open 'missing.md'",
		],
	])("refuses issue edit %j as a usage error without calling the API", async (args, message) => {
		let called = false;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.editIssue = async () => {
			called = true;
			return { ok: false, error: { code: "internal", message: "no" } };
		};
		const result = await run(["issue", "edit", "ATL-42", ...args, "--json"], api);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "issue.edit",
			error: { code: "invalid_input", message },
		});
		expect(called).toBe(false);
	});

	it("passes labels, the estimate and the body to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: false, error: { code: "internal", message: "stop" } });
		api.editIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "internal", message: "stop" } };
		};
		const encoder = new TextEncoder();
		await run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--add-label",
				"ux, needs: review",
				"--add-label",
				"docs",
				"--remove-label",
				"backend",
				"--estimate",
				" 2.5Hours ",
				"--body-file",
				"notes.md",
			],
			api,
			{ files: { "notes.md": encoder.encode("\uFEFF# Notes\n") } },
		);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			ref: "ATL-42",
			add_labels: ["ux", "needs: review", "docs"],
			remove_labels: ["backend"],
			estimate: { value: 2.5, unit: "Hours" },
			body: "# Notes\n",
		});
		await run(["issue", "edit", "ATL-42", "--labels", "a,b", "--body-file", "-"], api, {
			stdin: encoder.encode("From stdin\n"),
		});
		expect(seen).toMatchObject({ labels: ["a", "b"], body: "From stdin\n" });
		await run(["issue", "edit", "ATL-42", "--clear", "labels,estimate"], api);
		expect(seen).toMatchObject({ labels: null, estimate: null });
		await run(["issue", "edit", "ATL-42", "--body-file", "-"], api);
		expect(seen).toMatchObject({ body: "" });
	});

	it("passes issue create's --add-doc as given, as documents, in order (SHIP-305.1)", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: false, error: { code: "internal", message: "stop" } });
		api.createIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "internal", message: "stop" } };
		};
		await run(
			["issue", "create", "--title", "T", "--add-doc", "docs/a, b.md", "--add-doc", "README.md"],
			api,
		);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			title: "T",
			documents: ["docs/a, b.md", "README.md"],
		});
		await run(["issue", "create", "--title", "T"], api);
		expect(seen).not.toHaveProperty("documents");
	});

	it("passes --add-doc and --remove-doc as given, and --clear documents as null (SHIP-13.4)", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: false, error: { code: "internal", message: "stop" } });
		api.editIssue = async (input) => {
			seen = input;
			return { ok: false, error: { code: "internal", message: "stop" } };
		};
		await run(
			[
				"issue",
				"edit",
				"ATL-42",
				"--add-doc",
				"docs/a, b.md",
				"--add-doc",
				"README.md",
				"--remove-doc",
				"docs/old.md",
			],
			api,
		);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			ref: "ATL-42",
			add_documents: ["docs/a, b.md", "README.md"],
			remove_documents: ["docs/old.md"],
		});
		await run(["issue", "edit", "ATL-42", "--clear", "documents"], api);
		expect(seen).toMatchObject({ documents: null });
		const both = await run(
			["issue", "edit", "ATL-42", "--add-doc", "a.md", "--clear", "documents", "--json"],
			api,
		);
		expect(both.code).toBe(2);
		expect(JSON.parse(both.stdout).error.message).toBe(
			"Link or unlink documents, or clear them, not both.",
		);
	});

	it.each([
		[
			"standard input is a terminal",
			{ stdinTTY: true },
			"--body-file - reads the body from standard input, which is a terminal here.",
			"Pipe or redirect the body: shipfr issue edit atl-7 --body-file - < notes.md",
		],
		[
			"the input is not UTF-8",
			{ stdin: new Uint8Array([0x61, 0xff, 0x62]) },
			"The body in standard input is not valid UTF-8 text.",
			undefined,
		],
		[
			"the input is too large",
			// Past the highest limits.document_bytes; within it, the write itself is refused (ADR 0033).
			{ stdin: new Uint8Array(16 * 1024 * 1024 + 1) },
			"The body in standard input is larger than 16777216 bytes",
			undefined,
		],
	])(
		"refuses --body-file - when %s, exit 2, without calling the API",
		async (_what, options, message, hint) => {
			let called = false;
			const api = fakeApi({ ok: true, value: null, warnings: [] });
			api.editIssue = async () => {
				called = true;
				return { ok: false, error: { code: "internal", message: "no" } };
			};
			const result = await run(
				["issue", "edit", "atl-7", "--body-file", "-", "--json"],
				api,
				options,
			);
			expect(result.code).toBe(2);
			const envelope = JSON.parse(result.stdout) as {
				error: { code: string; message: string; hint: string | null };
			};
			expect(envelope.error.code).toBe("invalid_input");
			expect(envelope.error.message).toContain(message);
			if (hint !== undefined) expect(envelope.error.hint).toBe(hint);
			expect(called).toBe(false);
		},
	);

	it("prints labels, the estimate and the body's line counts", async () => {
		const api = fakeApi({
			ok: true,
			value: {
				project: list.project,
				issue: { ...issue, labels: ["security", "ux"] },
				change: "replaced",
				changes: [
					{ field: "labels", previous: ["backend", "security"], value: ["security", "ux"] },
					{ field: "estimate", previous: null, value: { value: 2.5, unit: "days" } },
					{ field: "body", previous: "One\nTwo\n", value: "Only" },
				],
				previous_status: "in_progress",
				previous_revision: `sha256:${"a".repeat(64)}`,
				revision: `sha256:${"b".repeat(64)}`,
			},
			warnings: [],
		});
		const plain = await run(["issue", "edit", "ATL-42", "--add-label", "ux"], api);
		expect(plain.stdout).toContain(
			[
				"Labels    backend, security -> security, ux",
				"Estimate  (none) -> 2.5 days",
				"Body      2 lines -> 1 line",
			].join("\n"),
		);
	});

	it.each([
		[1, "points", "1 point"],
		[1, "hours", "1 hour"],
		[1, "days", "1 day"],
		[0.5, "days", "0.5 days"],
		[1.5, "hours", "1.5 hours"],
		[2, "points", "2 points"],
		[1, "weeks", "1 weeks"],
	])("prints an estimate of %s %s as %s, and --json as stored", async (value, unit, text) => {
		const estimate = { value, unit };
		const api = fakeApi({
			ok: true,
			value: {
				project: list.project,
				issue,
				change: "replaced",
				changes: [{ field: "estimate", previous: estimate, value: estimate }],
				previous_status: "in_progress",
				previous_revision: `sha256:${"a".repeat(64)}`,
				revision: `sha256:${"b".repeat(64)}`,
			},
			warnings: [],
		});
		const plain = await run(["issue", "edit", "ATL-42", "--estimate", "1 day"], api);
		expect(plain.stdout).toContain(`Estimate  ${text} -> ${text}\n`);
		const json = await run(["issue", "edit", "ATL-42", "--estimate", "1 day", "--json"], api);
		expect(JSON.parse(json.stdout).data.changes).toStrictEqual([
			{ field: "estimate", previous: estimate, value: estimate },
		]);
	});

	it.each([
		["p1", "p1"],
		["HIGH", "HIGH"],
		["constructor", "constructor"],
	])("prints a priority that is not one of the four (%s) as written", async (previous, text) => {
		const api = fakeApi({
			ok: true,
			value: {
				project: list.project,
				issue,
				change: "replaced",
				changes: [{ field: "priority", previous, value: "high" }],
				previous_status: "in_progress",
				previous_revision: `sha256:${"a".repeat(64)}`,
				revision: `sha256:${"b".repeat(64)}`,
			},
			warnings: [],
		});
		const plain = await run(["issue", "edit", "ATL-42", "--priority", "high"], api);
		expect(plain.stdout).toContain(`Priority  ${text} -> High\n`);
	});

	it("prints each changed field's old and new value", async () => {
		const api = fakeApi({
			ok: true,
			value: {
				project: list.project,
				issue: { ...issue, title: "Add passkey sign-in", priority: "urgent", assignee: null },
				change: "replaced",
				changes: [
					{ field: "title", previous: "Add email sign-in", value: "Add passkey sign-in" },
					{ field: "priority", previous: "high", value: "urgent" },
					{ field: "assignee", previous: "dana", value: null },
					{ field: "due", previous: null, value: "2026-12-31" },
				],
				previous_status: "in_progress",
				previous_revision: `sha256:${"a".repeat(64)}`,
				revision: `sha256:${"b".repeat(64)}`,
			},
			warnings: [],
		});
		const plain = await run(["issue", "edit", "ATL-42", "--priority", "urgent"], api);
		expect(plain.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ATL-42  Add passkey sign-in",
				'Title     "Add email sign-in" -> "Add passkey sign-in"',
				"Priority  High -> Urgent",
				"Assignee  dana -> (none)",
				"Due       (none) -> 2026-12-31",
				`Revision  sha256:${"b".repeat(12)} (was sha256:${"a".repeat(12)})`,
				"File      .shipfr/issues/ATL-42-add-email-sign-in.md",
				"",
			].join("\n"),
		);
	});

	it("lists the files sharing an ID when a lookup is ambiguous", async () => {
		const api = fakeApi({
			ok: false,
			error: {
				code: "identity.ambiguous_id",
				message: "2 files have the id ATL-3.",
				details: {
					candidates: [
						{ uid: "u1", id: "ATL-3", title: "A", file: ".shipfr/issues/ATL-3-a.md" },
						{ uid: "u2", id: "ATL-3", title: "B", file: ".shipfr/issues/ATL-3-b.md" },
					],
				},
			},
		});
		const result = await run(["issue", "show", "ATL-3"], api);
		expect(result).toStrictEqual({
			code: 4,
			stdout: "",
			stderr: [
				"error: 2 files have the id ATL-3. (identity.ambiguous_id)",
				"  ATL-3  .shipfr/issues/ATL-3-a.md  u1",
				"  ATL-3  .shipfr/issues/ATL-3-b.md  u2",
				`hint: ${NEXT_STEPS["identity.ambiguous_id"]}`,
				"",
			].join("\n"),
		});
	});
});

describe("tilde", () => {
	it.each([
		["/home/dana/dev/atlas", "/home/dana", "~/dev/atlas"],
		["/home/dana", "/home/dana", "~"],
		["/home/danaX/atlas", "/home/dana", "/home/danaX/atlas"],
		["/srv/atlas", "/home/dana", "/srv/atlas"],
		["/home/dana/x", undefined, "/home/dana/x"],
		["/x", "/", "/x"],
		// Windows (SHIP-364.3): either separator, any case, the drive's root no home.
		["C:\\Users\\dana\\dev\\atlas", "C:\\Users\\dana", "~\\dev\\atlas"],
		["c:\\users\\DANA\\dev", "C:\\Users\\dana\\", "~\\dev"],
		["C:\\Users\\dana", "C:\\Users\\dana", "~"],
		["C:/Users/dana/dev", "C:\\Users\\dana", "~/dev"],
		["C:\\Users\\danaX\\atlas", "C:\\Users\\dana", "C:\\Users\\danaX\\atlas"],
		["D:\\atlas", "C:\\Users\\dana", "D:\\atlas"],
		["C:\\atlas", "C:\\", "C:\\atlas"],
		["\\\\server\\share\\dana\\atlas", "\\\\server\\share\\dana", "~\\atlas"],
	])("%s with home %s is %s", (path, home, expected) => {
		expect(tilde(path, home)).toBe(expected);
	});

	it("shortens under the home as given or its real path, the first that holds it", () => {
		const homes = ["C:\\Users\\RUNNER~1", "C:\\Users\\runneradmin"];
		expect(tilde("C:\\Users\\runneradmin\\dev\\atlas", homes)).toBe("~\\dev\\atlas");
		expect(tilde("C:\\Users\\RUNNER~1\\dev", homes)).toBe("~\\dev");
		expect(tilde("/home/dana/dev", ["/home/link", "/home/dana"])).toBe("~/dev");
		expect(tilde("/srv/atlas", [])).toBe("/srv/atlas");
	});
});

// SHIP-364.8 (ADR 0036): a path in a command a person pastes. PowerShell expands no `~` in quotes and cmd none at all,
// so a Windows path is whole; sh expands only a bare `~`, so `~/…` only when it needs no quotes.
describe("commandPath", () => {
	it.each([
		["/home/dana/dev/atlas/TODO.md", "/home/dana", "~/dev/atlas/TODO.md"],
		["/home/dana", "/home/dana", "~"],
		["/home/dana/my notes/TODO.md", "/home/dana", "'/home/dana/my notes/TODO.md'"],
		["/srv/it's/TODO.md", "/home/dana", "'/srv/it'\\''s/TODO.md'"],
		["/srv/atlas", "/home/dana", "/srv/atlas"],
		[
			"C:\\Users\\dana\\code\\atlas\\TODO.md",
			"C:\\Users\\dana",
			"C:\\Users\\dana\\code\\atlas\\TODO.md",
		],
		[
			"C:\\Users\\dana\\my notes\\TODO.md",
			"C:\\Users\\dana",
			'"C:\\Users\\dana\\my notes\\TODO.md"',
		],
		["C:\\Users\\dana\\$work\\TODO.md", "C:\\Users\\dana", "'C:\\Users\\dana\\$work\\TODO.md'"],
		["C:\\Users\\dana\\it's $x", undefined, "'C:\\Users\\dana\\it''s $x'"],
		["\\\\server\\share\\TODO.md", "\\\\server\\share", "\\\\server\\share\\TODO.md"],
	])("%s with home %s is %s", (path, home, expected) => {
		expect(commandPath(path, home)).toBe(expected);
	});
});

describe("shownIn", () => {
	it("joins a project file to a folder with the folder's own separator", () => {
		expect(shownIn("~/dev/atlas", ".shipfr/project.md")).toBe("~/dev/atlas/.shipfr/project.md");
		expect(shownIn("~\\dev\\atlas", ".shipfr/project.md")).toBe(
			"~\\dev\\atlas\\.shipfr\\project.md",
		);
		expect(shownIn("~", ".shipfr/project.md")).toBe("~/.shipfr/project.md");
	});
});

describe("project archive, unarchive and unregister (SHIP-300.7)", () => {
	const archived = {
		changed: true,
		project: { ...detail, archived_at: "2026-12-05T08:00:00Z" },
		undo: "shipfr project unarchive ATL",
	};

	it("archives the named project, says no file was written, and prints the undo", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: archived, warnings: [] });
		api.archiveProject = async (input) => {
			seen = input;
			return { ok: true, value: archived, warnings: [] };
		};
		const result = await run(["project", "archive", "ATL"], api);
		expect(seen).toStrictEqual({ cwd: "/home/dana/dev/atlas", ref: "ATL" });
		expect(result).toStrictEqual({
			code: 0,
			stdout: [
				"Archived ATL  ~/dev/atlas. Its issues stay readable; writes and claims are refused until it is unarchived.",
				"No project file was written: only this machine's registry.",
				"Undo: shipfr project unarchive ATL",
				"",
			].join("\n"),
			stderr: "",
		});
	});

	it("says when nothing changed, and unarchive prints its own undo", async () => {
		const again = await run(
			["project", "archive", "ATL"],
			fakeApi({ ok: true, value: { ...archived, changed: false }, warnings: [] }),
		);
		expect(again.stdout).toContain(
			"ATL  ~/dev/atlas was already archived (since 2026-12-05T08:00:00Z). Nothing changed.",
		);
		const back = await run(
			["project", "unarchive", "--project", "ATL"],
			fakeApi({
				ok: true,
				value: { changed: true, project: detail, undo: "shipfr project archive ATL" },
				warnings: [],
			}),
		);
		expect(back.stdout).toContain("Unarchived ATL  ~/dev/atlas.");
		expect(back.stdout).toContain("Undo: shipfr project archive ATL\n");
	});

	it("unregisters and prints how to bring it back; --json has the undo too", async () => {
		const value = { project: detail, undo: "shipfr project add /home/dana/dev/atlas" };
		const result = await run(
			["project", "unregister", "ATL"],
			fakeApi({ ok: true, value, warnings: [] }),
		);
		expect(result.stdout).toBe(
			"Unregistered ATL  ~/dev/atlas. Its files are untouched; ShipFR no longer lists or searches it on this machine.\nUndo: shipfr project add /home/dana/dev/atlas\n",
		);
		const json = await run(
			["project", "unregister", "ATL", "--json"],
			fakeApi({ ok: true, value, warnings: [] }),
		);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: true,
			command: "project.unregister",
			data: value,
		});
	});

	it("needs the project, named once", async () => {
		const api = fakeApi({ ok: true, value: archived, warnings: [] });
		const none = await run(["project", "archive"], api);
		expect(none.code).toBe(2);
		expect(none.stderr).toContain("project archive needs the project");
		const twice = await run(["project", "unregister", "ATL", "--project", "RES"], api);
		expect(twice.code).toBe(2);
	});

	it("exits 4 for project.archived and 6 for project.unavailable", async () => {
		const archivedError = await run(
			["issue", "create", "--title", "x", "--json"],
			fakeApi({ ok: false, error: { code: "project.archived", message: "ATL is archived." } }),
		);
		expect(archivedError.code).toBe(4);
		expect(JSON.parse(archivedError.stdout)).toMatchObject({
			ok: false,
			error: { code: "project.archived", category: "conflict" },
		});
		const unavailable = await run(
			["issue", "list"],
			fakeApi({
				ok: false,
				error: { code: "project.unavailable", message: "The project at /x is unavailable." },
			}),
		);
		expect(unavailable.code).toBe(6);
	});

	it("marks archived and unavailable projects in project list", async () => {
		const result = await run(
			["project", "list"],
			fakeApi({
				ok: true,
				value: {
					projects: [
						{ ...detail, location: "folder", archived_at: "2026-12-05T08:00:00Z" },
						{
							...detail,
							uid: "019b3fa1-2ce8-7000-8000-000000000002",
							key: null,
							name: null,
							path: "/home/dana/dev/gone",
							state: "missing",
							issue_count: null,
							location: "folder",
						},
					],
					home: { path: "/home/dana/ShipFR", source: "default" },
				},
				warnings: [],
			}),
		);
		expect(result.stdout).toContain("~/dev/atlas  archived");
		expect(result.stdout).toContain("~/dev/gone   unavailable");
		expect(result.stdout).toContain("2 projects, 0 in the home (~/ShipFR), 1 archived");
	});

	it("passes --archived to search, and says what a workspace search left out", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.search = async (input) => {
			seen = input;
			return {
				ok: true,
				value: {
					query: "x",
					filters: {},
					kinds: { issue: 0, document: 0, comment: 0 },
					kinds_left_out: [],
					scope: "workspace",
					projects: [],
					hits: [],
					total: 0,
					offset: 0,
					index: "file",
					unavailable: [],
					archived_left_out: 2,
				},
				warnings: [],
			};
		};
		const result = await run(["search", "x", "--all", "--archived"], api);
		expect(seen).toMatchObject({ all: true, archived: true });
		expect(result.stdout).toBe(
			'No matches for "x" in 0 projects.\n2 archived projects left out (--archived to search them).\n',
		);
	});

	it("passes the filters to search, with no words too, and says what they kept and left out (SHIP-311.2)", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		const filters = {
			kind: ["issue", "document"],
			type: "bug",
			status: "done",
			label: ["a", "b", "c"],
			assignee: "ada",
			claimed_by: "ship-cl9",
		} as const;
		api.search = async (input) => {
			seen = input;
			return {
				ok: true,
				value: {
					query: input.query,
					filters,
					kinds: { issue: 1, document: 0, comment: 0 },
					kinds_left_out: ["document"],
					scope: "project",
					projects: [
						{ uid: "u1", key: "ATL", name: "Atlas", path: "/home/dana/dev/atlas", state: "ok" },
					],
					hits: [],
					total: 0,
					offset: 0,
					index: "file",
					unavailable: [],
					archived_left_out: 0,
				},
				warnings: [],
			};
		};
		const result = await run(
			[
				"search",
				"--kind",
				"issue,document",
				"--type",
				"bug",
				"--status",
				"done",
				"--label",
				"a",
				"--label",
				"b,c",
				"--assignee",
				"ada",
				"--claimed-by",
				"ship-cl9",
			],
			api,
		);
		expect(seen).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			query: "",
			kind: ["issue", "document"],
			type: "bug",
			status: "done",
			label: ["a", "b,c"],
			assignee: "ada",
			claimed_by: "ship-cl9",
		});
		expect(result.stdout).toBe(
			"Nothing in ATL has kind issue or document, type bug, status done, label a, b and c, assignee ada, claimed by ship-cl9.\nDocuments left out: these filters are about issues.\n",
		);
	});
});

describe("a copy of a registered project (ADR 0034)", () => {
	const copyFound: Outcome<unknown> = {
		ok: false,
		error: {
			code: "project.copy_found",
			message:
				"ATL (uid 019b3fa1-2ce8-7000-8000-000000000001) is registered at /home/dana/dev/atlas, which still holds it. Is /home/dana/copy/atlas another checkout of ATL, sharing its issues, or a fork: a new project with its own issues from here on? Nothing was changed.",
			hint: "Run `shipfr project add --attach` to share ATL's issues, or `--fork` to make a new project.",
			details: {
				uid: detail.uid,
				key: "ATL",
				registered_path: "/home/dana/dev/atlas",
				path: "/home/dana/copy/atlas",
				revision: "sha256:aaaa",
				differs: { paths: [".shipfr/issues/ATL-1-a.md"], more: 2 },
			},
		},
	};
	const attached = {
		outcome: "attached",
		project: {
			...detail,
			checkouts: [{ path: "/home/dana/copy/atlas", added_at: "2026-11-29T12:00:00Z" }],
		},
		checkout: "/home/dana/copy/atlas",
		differs: { paths: [".shipfr/issues/ATL-1-a.md"], more: 2 },
	};
	const forked = {
		outcome: "forked",
		project: {
			...detail,
			uid: "019b3fa1-2ce8-7000-8000-0000000000aa",
			path: "/home/dana/copy/atlas",
			forked_from: [{ uid: detail.uid, at: "2026-11-29T12:00:00Z" }],
		},
		forked_from: { uid: detail.uid, at: "2026-11-29T12:00:00Z" },
	};
	/** An api whose addProject answers copy_found until a copy is chosen. */
	function copyApi() {
		const calls: AddProjectInput[] = [];
		const api = fakeApi(copyFound);
		api.addProject = async (input) => {
			calls.push(input);
			if (input.copy === "attach")
				return {
					ok: true,
					value: attached,
					warnings: [],
					checkout: "/home/dana/copy/atlas",
				} as never;
			if (input.copy === "fork" && input.expected_revision !== undefined) {
				return { ok: true, value: forked, warnings: [] } as never;
			}
			return copyFound as never;
		};
		return { api, calls };
	}
	const terminal = (answer: string | null) => ({
		tty: true,
		env: { NO_COLOR: "1" },
		stdinTTY: true,
		readLine: async () => answer,
	});

	it("asks at a terminal, and attaches on 1", async () => {
		const { api, calls } = copyApi();
		const result = await run(["project", "add"], api, terminal("1"));
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(
			"Is ~/copy/atlas\n  1) another checkout of ATL, sharing its issues, or\n   (3 files in its .shipfr/ differ and would be ignored)\n  2) a fork: a new project with its own issues from here on?\nAnswer 1 or 2: ",
		);
		expect(result.stdout).toContain("Attached ~/copy/atlas as another checkout of ATL  Atlas");
		expect(result.stdout).toContain("Ignored  3 files in its .shipfr/ that differ");
		expect(calls).toStrictEqual([
			{ cwd: "/home/dana/dev/atlas" },
			{ cwd: "/home/dana/dev/atlas", copy: "attach" },
		]);
	});

	it("forks on 2, at the revision it asked about", async () => {
		const { api, calls } = copyApi();
		const result = await run(["project", "add"], api, terminal("fork"));
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(
			"Forked ATL  Atlas: a new project with its own issues from here on",
		);
		expect(calls.at(-1)).toStrictEqual({
			cwd: "/home/dana/dev/atlas",
			copy: "fork",
			expected_revision: "sha256:aaaa",
		});
	});

	it("changes nothing on another answer, and without a terminal or with --json needs a flag", async () => {
		for (const options of [terminal(""), terminal(null), {}]) {
			const { api, calls } = copyApi();
			const result = await run(["project", "add"], api, options);
			expect(result.code).toBe(4);
			expect(result.stderr).toContain("--attach");
			expect(calls).toHaveLength(1);
		}
		const { api, calls } = copyApi();
		const json = await run(["project", "add", "--json"], api, terminal("1"));
		expect(json.code).toBe(4);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: false,
			error: { code: "project.copy_found" },
		});
		expect(calls).toHaveLength(1);
	});

	it("--fork reads the revision first, then forks with the name given", async () => {
		const { api, calls } = copyApi();
		const result = await run(["project", "add", "--fork", "--name", "Atlas fork", "--json"], api);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "project.add",
			data: { outcome: "forked" },
		});
		expect(calls).toStrictEqual([
			{ cwd: "/home/dana/dev/atlas", copy: "fork", name: "Atlas fork" },
			{
				cwd: "/home/dana/dev/atlas",
				copy: "fork",
				expected_revision: "sha256:aaaa",
				name: "Atlas fork",
			},
		]);
	});

	it("--attach puts the checkout in meta", async () => {
		const { api } = copyApi();
		const result = await run(["project", "add", "--attach", "--json"], api);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: true,
			data: { outcome: "attached" },
			meta: { checkout: "/home/dana/copy/atlas" },
		});
	});

	it("--name before the question names the fork answered at a terminal (review r1)", async () => {
		const forkWith = copyApi();
		const forked = await run(
			["project", "add", "--name", "Atlas fork"],
			forkWith.api,
			terminal("2"),
		);
		expect(forked.code, forked.stderr).toBe(0);
		expect(forkWith.calls).toStrictEqual([
			{ cwd: "/home/dana/dev/atlas", copy: "fork", name: "Atlas fork" },
			{
				cwd: "/home/dana/dev/atlas",
				copy: "fork",
				expected_revision: "sha256:aaaa",
				name: "Atlas fork",
			},
		]);
		const attachWith = copyApi();
		const attached = await run(["project", "add", "--name", "X"], attachWith.api, terminal("1"));
		expect(attached.code).toBe(2);
		expect(attached.stderr).toContain("--name is a fork's new name");
		expect(attachWith.calls).toHaveLength(1);
		const piped = copyApi();
		expect((await run(["project", "add", "--name", "X"], piped.api)).code).toBe(2);
		expect(piped.calls).toStrictEqual([]);
	});

	it("--name keeps core's refusal and next step, except for a folder that isn't a copy (review r2)", async () => {
		const refusing = (details: Record<string, unknown>, message: string, hint?: string) => {
			const api = fakeApi(copyFound);
			api.addProject = async () =>
				({
					ok: false,
					error: {
						code: "invalid_input",
						message,
						...(hint === undefined ? {} : { hint }),
						details,
					},
				}) as never;
			return api;
		};
		const moved = await run(
			["project", "add", "--name", "X"],
			refusing(
				{ field: "copy", path: "/home/dana/dev/atlas", reason: "moved" },
				"/home/dana/dev/atlas holds a project registered at another path that no longer holds it, so this is a move, not a copy. Nothing was changed.",
				"Run `shipfr project relocate` in this folder.",
			),
			terminal("2"),
		);
		expect(moved.code).toBe(2);
		expect(moved.stderr).toContain("so this is a move, not a copy");
		expect(moved.stderr).toContain("Run `shipfr project relocate` in this folder.");
		expect(moved.stderr).not.toContain("--name goes with --init");
		const attachedHere = await run(
			["project", "add", "--name", "X"],
			refusing(
				{ field: "copy", path: "/home/dana/dev/atlas", reason: "attached" },
				"/home/dana/dev/atlas is attached as another checkout of its project: detach it first (`shipfr project detach`), then fork it. Nothing was changed.",
			),
			terminal("2"),
		);
		expect(attachedHere.stderr).toContain("detach it first");
		const badName = await run(
			["project", "add", "--name", "two\nlines"],
			refusing({ field: "name" }, "The project name must be a non-empty single line."),
			terminal("2"),
		);
		expect(badName.stderr).toContain("The project name must be a non-empty single line.");
		const none = await run(
			["project", "add", "--name", "X"],
			refusing(
				{ field: "copy", path: "/home/dana/dev/atlas", reason: "none" },
				"/home/dana/dev/atlas is not a copy of a project registered at another path, so there is nothing to attach or fork. Nothing was changed.",
			),
			terminal("2"),
		);
		expect(none.code).toBe(2);
		expect(none.stderr).toContain(
			"--name goes with --init, or with a fork in a copy of a registered project.",
		);
	});

	it("says when the copy's .shipfr/ couldn't be compared", async () => {
		const api = fakeApi({
			ok: true,
			value: { ...attached, differs: undefined },
			warnings: [],
		});
		const result = await run(["project", "add", "--attach"], api);
		expect(result.stdout).toContain("Ignored  its .shipfr/, which couldn't be compared");
	});

	it("refuses flags that don't go together", async () => {
		const { api, calls } = copyApi();
		for (const argv of [
			["--attach", "--fork"],
			["--attach", "--init", "--key", "ATL"],
			["--name", "X"],
			["--attach", "--name", "X"],
		]) {
			const result = await run(["project", "add", ...argv], api);
			expect(result.code, argv.join(" ")).toBe(2);
		}
		expect(calls).toStrictEqual([]);
	});

	it("names the attached checkout on the project line", async () => {
		const api = fakeApi({
			ok: true,
			value: detail,
			warnings: [],
			checkout: "/home/dana/copy/atlas",
		});
		const result = await run(["project", "show"], api);
		expect(result.stdout).toContain(
			"Checkout    ~/copy/atlas (attached: reaches the queue at Path)",
		);
	});

	it("project detach prints what it did", async () => {
		const calls: unknown[] = [];
		const api = fakeApi({ ok: false, error: { code: "internal", message: "unused" } });
		api.detachCheckout = async (input) => {
			calls.push(input);
			return { ok: true, value: { project: detail, path: "/home/dana/copy/atlas" }, warnings: [] };
		};
		const result = await run(["project", "detach", "../../copy/atlas"], api);
		expect(result).toStrictEqual({
			code: 0,
			stdout:
				"Detached ~/copy/atlas from ATL  Atlas\nCommands there no longer reach the issues at ~/dev/atlas. Nothing was written in either folder.\n",
			stderr: "",
		});
		expect(calls).toStrictEqual([{ cwd: "/home/dana/dev/atlas", path: "../../copy/atlas" }]);
		const json = await run(["project", "detach", "--json"], api);
		expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, command: "project.detach" });
	});

	it("relocate asks before making a differing checkout the queue", async () => {
		const differs: Outcome<unknown> = {
			ok: false,
			error: {
				code: "conflict.checkout_differs",
				message: "1 file in this checkout's .shipfr/ differs from the registered checkout's.",
				details: { differs: { paths: [".shipfr/issues/ATL-1-a.md"], more: 0 } },
			},
		};
		const relocated = {
			outcome: "relocated",
			previous_path: "/home/dana/dev/atlas",
			previous_state: "attached_checkout",
			previous_home_branch: null,
			project: { ...detail, path: "/home/dana/copy/atlas" },
		};
		const calls: RelocateProjectInput[] = [];
		const api = fakeApi(differs);
		api.relocateProject = async (input) => {
			calls.push(input);
			return (
				input.accept_differences === true ? { ok: true, value: relocated, warnings: [] } : differs
			) as never;
		};
		const no = await run(["project", "relocate"], api, terminal("n"));
		expect(no.code).toBe(4);
		expect(no.stdout).toContain(
			"  .shipfr/issues/ATL-1-a.md\nMake this checkout's files the queue? [y/N] ",
		);
		const yes = await run(["project", "relocate"], api, terminal("y"));
		expect(yes.code).toBe(0);
		expect(yes.stdout).toContain(
			"This was an attached checkout: the queue now lives here, and ~/dev/atlas is attached in its place.",
		);
		const flag = await run(["project", "relocate", "--accept-differences"], api);
		expect(flag.code).toBe(0);
		expect(calls.map((call) => call.accept_differences ?? false)).toStrictEqual([
			false,
			false,
			true,
			true,
		]);
	});
});

describe("project relocate", () => {
	const moved = { ...detail, path: "/home/dana/work/atlas" };
	const relocated = {
		outcome: "relocated",
		previous_path: "/home/dana/dev/atlas",
		previous_state: "missing",
		previous_home_branch: null,
		project: moved,
	} as const;

	it("prints the old and new path and what it found at the old one", async () => {
		const result = await run(
			["project", "relocate"],
			fakeApi({ ok: true, value: relocated, warnings: [] }),
		);
		expect(result).toStrictEqual({
			code: 0,
			stdout: [
				"Relocated ATL  Atlas",
				"From  ~/dev/atlas",
				"To    ~/work/atlas",
				`UID   ${detail.uid}`,
				"The old folder ~/dev/atlas no longer holds this project.",
				"",
			].join("\n"),
			stderr: "",
		});
	});

	it("says when the old path now leads to the folder", async () => {
		const result = await run(
			["project", "relocate"],
			fakeApi({ ok: true, value: { ...relocated, previous_state: "same_folder" }, warnings: [] }),
		);
		expect(result.stdout).toContain("The old path ~/dev/atlas now leads to this folder.\n");
	});

	it("prints the no-op", async () => {
		const result = await run(
			["project", "relocate"],
			fakeApi({
				ok: true,
				value: {
					outcome: "already_registered",
					previous_path: moved.path,
					previous_state: null,
					project: moved,
				},
				warnings: [],
			}),
		);
		expect(result.stdout).toBe(
			"ATL  Atlas is already registered at ~/work/atlas. Nothing changed.\n",
		);
	});

	it("prints one envelope with --json", async () => {
		const result = await run(
			["project", "relocate", "--json"],
			fakeApi({ ok: true, value: relocated, warnings: [] }),
		);
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "project.relocate",
			data: relocated,
			meta: { warnings: [] },
		});
	});

	it("passes the cwd and a path to the API", async () => {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: relocated, warnings: [] });
		api.relocateProject = async (input) => {
			seen = input;
			return { ok: true, value: relocated, warnings: [] };
		};
		await run(["project", "relocate", "../work/atlas"], api);
		expect(seen).toStrictEqual({ cwd: "/home/dana/dev/atlas", path: "../work/atlas" });
		await run(["project", "relocate"], api);
		expect(seen).toStrictEqual({ cwd: "/home/dana/dev/atlas" });
	});

	it("refuses --project as a usage error", async () => {
		const result = await run(
			["project", "relocate", "--project", "ATL", "--json"],
			fakeApi({ ok: true, value: relocated, warnings: [] }),
		);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: false,
			command: "project.relocate",
			error: { code: "invalid_input", message: "project relocate takes a path, not --project." },
		});
	});

	it("names the command in an error envelope from the API", async () => {
		const result = await run(
			["project", "relocate", "--json"],
			fakeApi({
				ok: false,
				error: { code: "conflict.project_present", message: "A copy." },
			}),
		);
		expect(result.code).toBe(4);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "project.relocate",
			error: { code: "conflict.project_present", category: "recovery_required" },
		});
	});
});

describe("issue create", () => {
	const created: IssueCreate = {
		project: { uid: detail.uid, key: "ATL", name: "Atlas", path: detail.path, state: "ok" },
		issue: {
			uid: "019b3fa1-2ce8-7000-8000-000000000043",
			id: "ATL-43",
			title: "Add email sign-in",
			status: "todo",
			priority: "high",
			blocked: false,
			blocked_type: null,
			blocked_reason: null,
			blocked_owner: null,
			blocked_next_action: null,
			assignee: "dana",
			delegate: null,
			labels: ["backend", "ux"],
			criteria_progress: null,
			file: ".shipfr/issues/ATL-43-add-email-sign-in.md",
			state: "ok",
			valid: true,
			diagnostics: [],
			project_uid: detail.uid,
			created_at: "2026-11-30T09:00:00Z",
			estimate: { value: 1, unit: "days" },
			due: "2026-12-15",
			blocked_by: [],
			documents: [],
			body: "## Goal\n\nPasskeys.\n",
			body_line: 13,
			criteria: null,
			revision: `sha256:${"c".repeat(64)}`,
			updated_at: "2026-11-30T09:00:00.000Z",
		},
	};

	function recording(): { api: ShipfrApi; seen: () => unknown } {
		let seen: unknown;
		const api = fakeApi({ ok: true, value: created, warnings: [] });
		api.createIssue = async (input) => {
			seen = input;
			return { ok: true, value: created, warnings: [] };
		};
		return { api, seen: () => seen };
	}

	it("passes the title alone, with the scope", async () => {
		const { api, seen } = recording();
		const result = await run(["issue", "create", "--title", "Add email sign-in"], api);
		expect(result.code).toBe(0);
		expect(seen()).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			title: "Add email sign-in",
		});
		await run(["issue", "create", "--title", "T", "--project", "ATL"], api);
		expect(seen()).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas", project: "ATL" },
			title: "T",
		});
	});

	it("passes every field, and the body from a file or standard input", async () => {
		const { api, seen } = recording();
		const args = [
			"issue",
			"create",
			"--title",
			"Add email sign-in",
			"--status",
			"In Progress",
			"--priority",
			"High",
			"--assignee",
			"dana",
			"--labels",
			"backend, ux",
			"--estimate",
			"2.5 days",
			"--due",
			"2026-12-15",
		];
		const fromFile = await run([...args, "--body-file", "notes.md"], api, {
			files: { "notes.md": new TextEncoder().encode("## Goal\n") },
		});
		expect(fromFile.code).toBe(0);
		expect(seen()).toStrictEqual({
			scope: { cwd: "/home/dana/dev/atlas" },
			title: "Add email sign-in",
			status: "In Progress",
			priority: "High",
			assignee: "dana",
			labels: ["backend", "ux"],
			estimate: { value: 2.5, unit: "days" },
			due: "2026-12-15",
			body: "## Goal\n",
		});
		await run(["issue", "create", "--title", "T", "--body-file", "-"], api, {
			stdin: new TextEncoder().encode("From a pipe.\n"),
		});
		expect(seen()).toMatchObject({ body: "From a pipe.\n" });
	});

	it.each([
		[["issue", "create"], "issue create needs --title"],
		[["issue", "create", "--title", "T", "--labels", " "], "at least one label"],
		[["issue", "create", "--title", "T", "--labels", "a,,b"], "none of them empty"],
		[["issue", "create", "--title", "T", "--estimate", "soon"], "is not an estimate"],
		[["issue", "create", "--title", "T", "--clear", "due"], "Unknown option '--clear'"],
		[["issue", "create", "--title", "T", "--expected-revision", "x"], "Unknown option"],
		[["issue", "create", "--title", "T", "--body-file", "missing.md"], "Can't read the body"],
	])("refuses %j as a usage error, exit 2, without calling the API", async (argv, message) => {
		let called = false;
		const api = fakeApi({ ok: true, value: created, warnings: [] });
		api.createIssue = async () => {
			called = true;
			return { ok: true, value: created, warnings: [] };
		};
		const result = await run([...argv, "--json"], api);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "issue.create",
			error: { code: "invalid_input" },
		});
		expect(JSON.parse(result.stdout).error.message).toContain(message);
		expect(called).toBe(false);
	});

	it("refuses --body-file - from a terminal", async () => {
		const { api } = recording();
		const result = await run(["issue", "create", "--title", "T", "--body-file", "-"], api, {
			stdinTTY: true,
		});
		expect(result.code).toBe(2);
		expect(result.stderr).toContain("shipfr issue create --title T --body-file - < notes.md");
	});

	it("prints the ID, title, fields, revision and file", async () => {
		const { api } = recording();
		const result = await run(["issue", "create", "--title", "Add email sign-in"], api);
		expect(result.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"Created ATL-43  Add email sign-in",
				"Status    To Do",
				"Priority  High",
				"Assignee  dana",
				"Labels    backend, ux",
				"Estimate  1 day",
				"Due       2026-12-15",
				"Body      3 lines",
				"Revision  sha256:cccccccccccc",
				"File      .shipfr/issues/ATL-43-add-email-sign-in.md",
				"",
			].join("\n"),
		);
		expect(result.stderr).toBe("");
	});

	it("prints the IssueCreate envelope with --json", async () => {
		const { api } = recording();
		const result = await run(["issue", "create", "--title", "Add email sign-in", "--json"], api);
		expect(JSON.parse(result.stdout)).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "issue.create",
			data: created,
			meta: { warnings: [] },
		});
	});

	it("maps a refusal from the API to its exit code", async () => {
		const api = fakeApi({
			ok: false,
			error: { code: "conflict.issue_exists", message: "It appeared." },
		});
		const result = await run(["issue", "create", "--title", "T", "--json"], api);
		expect(result.code).toBe(4);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "issue.create",
			error: { code: "conflict.issue_exists", category: "conflict" },
		});
	});
});

describe("open", () => {
	const unused: Outcome<unknown> = { ok: false, error: { code: "internal", message: "unused" } };
	const prepared: WebOpen = {
		url: "http://127.0.0.1:4310/projects/ATL",
		address: "http://127.0.0.1:4310",
		network_urls: [],
		project: { uid: "0193", key: "ATL", name: "Atlas" },
		started: true,
		opened: false,
	};
	const ok = { ok: true, value: prepared, warnings: [] } as const;

	it("opens the board's address for the project you are in in the browser, with no sign-in (ADR 0023)", async () => {
		const seen: [string, unknown][] = [];
		const opened: string[] = [];
		const { code, stdout } = await run(["open"], fakeApi(unused), {
			service: fakeService({ open: ok }, seen),
			browser: {
				open: async (url) => {
					opened.push(url);
					return true;
				},
			},
		});
		expect(code).toBe(0);
		expect(seen).toEqual([["open", { scope: { cwd: "/home/dana/dev/atlas" } }]]);
		expect(opened).toEqual([prepared.url]);
		expect(stdout).toBe(
			"Started the ShipFR service at http://127.0.0.1:4310.\nOpened ShipFR (Atlas, ATL) in your browser at http://127.0.0.1:4310/.\n",
		);
	});

	it("names the network addresses after opening the browser when the service listens on the network", async () => {
		const network = "http://192.168.1.20:50445/projects/ATL";
		const { stdout } = await run(["open"], fakeApi(unused), {
			service: fakeService({
				open: { ...ok, value: { ...prepared, started: false, network_urls: [network] } },
			}),
			browser: { open: async () => true },
		});
		expect(stdout).toBe(
			`Opened ShipFR (Atlas, ATL) in your browser at http://127.0.0.1:4310/.\nFrom another machine on your network:\n${network}\n`,
		);
	});

	it("prints the address instead with --no-browser, and opens nothing", async () => {
		const opened: string[] = [];
		const { code, stdout } = await run(
			["open", "--no-browser", "--project", "ATL"],
			fakeApi(unused),
			{
				service: fakeService({ open: { ...ok, value: { ...prepared, started: false } } }),
				browser: {
					open: async (url) => {
						opened.push(url);
						return true;
					},
				},
			},
		);
		expect(code).toBe(0);
		expect(opened).toEqual([]);
		expect(stdout).toBe(`Open ShipFR (Atlas, ATL) in your browser at:\n${prepared.url}\n`);
	});

	it("prints the network addresses too with --no-browser when the service listens on the network (ADR 0022)", async () => {
		const network = "http://192.168.1.20:50445/projects/ATL";
		const { code, stdout } = await run(["open", "--no-browser"], fakeApi(unused), {
			service: fakeService({
				open: { ...ok, value: { ...prepared, started: false, network_urls: [network] } },
			}),
		});
		expect(code).toBe(0);
		expect(stdout).toBe(
			[
				"Open ShipFR (Atlas, ATL) in a browser at:",
				"On this machine:",
				prepared.url,
				"From another machine on your network:",
				network,
				"",
			].join("\n"),
		);
	});

	it("prints the address with a warning when no browser starts", async () => {
		const { code, stdout, stderr } = await run(["open"], fakeApi(unused), {
			service: fakeService({ open: ok }),
			browser: { open: async () => false },
		});
		expect(code).toBe(0);
		expect(stdout).toContain(prepared.url);
		expect(stderr).toContain("No browser could be started");
	});

	it("answers one envelope with --json", async () => {
		const { code, stdout } = await run(["open", "--json"], fakeApi(unused), {
			service: fakeService({ open: ok }),
		});
		expect(code).toBe(0);
		expect(JSON.parse(stdout)).toEqual({
			schema_version: 1,
			ok: true,
			command: "open",
			data: { ...prepared, opened: true },
			meta: { warnings: [] },
		});
	});

	it("reports a failure to prepare the link with its exit code", async () => {
		const { code, stdout } = await run(["open", "--json", "--no-browser"], fakeApi(unused), {
			service: fakeService({
				open: { ok: false, error: { code: "service.start_failed", message: "no" } },
			}),
		});
		expect(code).toBe(6);
		expect(JSON.parse(stdout)).toMatchObject({ ok: false, command: "open" });
	});
});

describe("service commands", () => {
	const running: ServiceStatus = {
		running: true,
		stale: false,
		data_folder: "/home/dana/Library/Application Support/shipfr",
		pid: 4242,
		address: "http://127.0.0.1:4310",
		version: "1.2.3",
		api_version: "1.1",
		started_at: "2026-11-30T10:00:00Z",
		uptime_seconds: 3725,
		requests: 12,
		network: [],
		settings: { port: null, network: false },
		owner_check: "enforced",
	};
	const stopped: ServiceStatus = {
		...running,
		running: false,
		pid: null,
		address: null,
		version: null,
		api_version: null,
		started_at: null,
		uptime_seconds: null,
		requests: null,
		network: null,
		owner_check: null,
	};
	const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

	it("start runs the service in the background with the port given", async () => {
		const seen: [string, unknown][] = [];
		const service = fakeService({ start: ok({ outcome: "started", status: running }) }, seen);
		const result = await run(["service", "start", "--port", "4310"], fakeApi(ok(null)), {
			service,
		});
		expect(result).toStrictEqual({
			code: 0,
			stdout:
				"Started the ShipFR service at http://127.0.0.1:4310 (pid 4242).\nCommands now go through it; `shipfr service stop` stops it.\n",
			stderr: "",
		});
		expect(seen).toStrictEqual([["start", { port: 4310 }]]);
	});

	it("start reports the service already running", async () => {
		const service = fakeService({ start: ok({ outcome: "already_running", status: running }) });
		const result = await run(["service", "start"], fakeApi(ok(null)), { service });
		expect(result.stdout).toBe(
			"The ShipFR service is already running at http://127.0.0.1:4310 (pid 4242), version 1.2.3. Nothing changed.\n",
		);
	});

	it("start and status name both versions when the service is another (SHIP-417)", async () => {
		const status = { ...running, shipfr: { version: "1.3.0", api_version: "1.2" } };
		const service = fakeService({
			start: ok({ outcome: "already_running", status }),
			status: ok(status),
		});
		const started = await run(["service", "start"], fakeApi(ok(null)), { service });
		expect(started.stdout).toContain("version 1.2.3 (this shipfr is 1.3.0). Nothing changed.");
		const shown = await run(["service", "status"], fakeApi(ok(null)), { service });
		expect(shown.stdout).toContain("Version      1.2.3 (this shipfr is 1.3.0)\n");
	});

	it("start names what it replaced", async () => {
		const service = fakeService({
			start: ok({
				outcome: "restarted",
				status: running,
				replaced: { version: "1.2.2", pid: 4141 },
			}),
		});
		const result = await run(["service", "start"], fakeApi(ok(null)), { service });
		expect(result.stdout).toBe(
			"Restarted the ShipFR service at http://127.0.0.1:4310 (pid 4242): version 1.2.3 replaced 1.2.2.\n",
		);
	});

	it("start --foreground serves in this process", async () => {
		const seen: [string, unknown][] = [];
		const service = fakeService({ serve: ok({ outcome: "started", status: running }) }, seen);
		const result = await run(["service", "start", "--foreground", "--json"], fakeApi(ok(null)), {
			service,
		});
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "service.start",
			data: { outcome: "started", status: running },
			meta: { warnings: [] },
		});
		expect(seen).toStrictEqual([["serve", {}]]);
	});

	it.each(["0", "65536", "43a", "-1", "4310.5", ""])("start refuses --port %j", async (port) => {
		const seen: [string, unknown][] = [];
		const result = await run(["service", "start", "--port", port, "--json"], fakeApi(ok(null)), {
			service: fakeService({}, seen),
		});
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: false,
			command: "service.start",
			error: { code: "invalid_input" },
		});
		expect(seen).toStrictEqual([]);
	});

	it.each(["start", "status", "stop"])("%s refuses --project", async (name) => {
		const service = fakeService({});
		const result = await run(["service", name, "--project", "ATL"], fakeApi(ok(null)), { service });
		expect(result.code).toBe(2);
		expect(result.stderr).toContain(`service ${name} takes no --project.`);
	});

	it("status shows a running service", async () => {
		const service = fakeService({ status: ok(running) });
		const result = await run(["service", "status"], fakeApi(ok(null)), { service });
		expect(result).toStrictEqual({
			code: 0,
			stdout: [
				"Status       running",
				"Address      http://127.0.0.1:4310",
				"Owner check  enforced",
				"PID          4242",
				"Version      1.2.3",
				"API          1.1",
				"Started      2026-11-30T10:00:00Z (up 1h 2m)",
				"Requests     12",
				"Data folder  ~/Library/Application Support/shipfr",
				"",
			].join("\n"),
			stderr: "",
		});
	});

	it("status shows the network addresses and the settings when they are set (ADR 0022)", async () => {
		const onNetwork: ServiceStatus = {
			...running,
			address: "http://127.0.0.1:50445",
			network: ["http://192.168.1.20:50445", "http://10.0.0.7:50445"],
			settings: { port: 50445, network: true },
		};
		const result = await run(["service", "status"], fakeApi(ok(null)), {
			service: fakeService({ status: ok(onNetwork) }),
		});
		expect(result.stdout).toBe(
			[
				"Status       running",
				"Address      http://127.0.0.1:50445",
				"Network      http://192.168.1.20:50445",
				"Network      http://10.0.0.7:50445",
				"Settings     port 50445, network on",
				"Owner check  enforced",
				"PID          4242",
				"Version      1.2.3",
				"API          1.1",
				"Started      2026-11-30T10:00:00Z (up 1h 2m)",
				"Requests     12",
				"Data folder  ~/Library/Application Support/shipfr",
				"",
			].join("\n"),
		);
		const off = await run(["service", "status"], fakeApi(ok(null)), {
			service: fakeService({
				status: ok({ ...stopped, settings: { port: 50445, network: false } }),
			}),
		});
		expect(off.stdout).toBe(
			"The ShipFR service is not running. Commands run in-process.\nSettings  port 50445, network off\n",
		);
	});

	it("status says when another user on this machine can reach the service (ADR 0033)", async () => {
		const result = await run(["service", "status"], fakeApi(ok(null)), {
			service: fakeService({ status: ok({ ...running, owner_check: "unavailable" }) }),
		});
		expect(result.stdout).toContain(
			"Owner check  unavailable: another user on this machine can reach this service\n",
		);
	});

	it("status says when it isn't running, exit 0, and mentions files left behind", async () => {
		const plain = await run(["service", "status"], fakeApi(ok(null)), {
			service: fakeService({ status: ok(stopped) }),
		});
		expect(plain).toStrictEqual({
			code: 0,
			stdout: "The ShipFR service is not running. Commands run in-process.\n",
			stderr: "",
		});
		const stale = await run(["service", "status", "--json"], fakeApi(ok(null)), {
			service: fakeService({ status: ok({ ...stopped, stale: true }) }),
		});
		expect(JSON.parse(stale.stdout)).toMatchObject({
			ok: true,
			command: "service.status",
			data: { running: false, stale: true },
		});
		const text = await run(["service", "status"], fakeApi(ok(null)), {
			service: fakeService({ status: ok({ ...stopped, stale: true }) }),
		});
		expect(text.stdout).toContain("the next `shipfr service start` or `stop` removes them.");
	});

	it.each([
		[0, "0s"],
		[59, "59s"],
		[61, "1m 1s"],
		[3600, "1h 0m"],
		[90061, "1d 1h"],
	])("status shows an uptime of %i seconds as %s", async (seconds, shown) => {
		const result = await run(["service", "status"], fakeApi(ok(null)), {
			service: fakeService({ status: ok({ ...running, uptime_seconds: seconds }) }),
		});
		expect(result.stdout).toContain(`(up ${shown})`);
	});

	it("stop stops it, or says nothing was running", async () => {
		const stoppedNow = await run(["service", "stop"], fakeApi(ok(null)), {
			service: fakeService({
				stop: ok({ outcome: "stopped", pid: 4242, address: running.address, removed_stale: false }),
			}),
		});
		expect(stoppedNow.stdout).toBe("Stopped the ShipFR service (pid 4242).\n");
		const none = await run(["service", "stop"], fakeApi(ok(null)), {
			service: fakeService({
				stop: ok({ outcome: "not_running", pid: null, address: null, removed_stale: true }),
			}),
		});
		expect(none).toStrictEqual({
			code: 0,
			stdout:
				"The ShipFR service is not running. Nothing to stop.\nRemoved the files a stopped service left behind.\n",
			stderr: "",
		});
	});

	it("exits 6 when the service can't be reached, as text and JSON", async () => {
		const service = fakeService({
			stop: {
				ok: false,
				error: { code: "service.unavailable", message: "Gone.", details: { sent: true } },
			},
		});
		const text = await run(["service", "stop"], fakeApi(ok(null)), { service });
		expect(text).toStrictEqual({
			code: 6,
			stdout: "",
			stderr: `error: Gone. (service.unavailable)\nhint: ${NEXT_STEPS["service.unavailable"]}\n`,
		});
		const json = await run(["service", "stop", "--json"], fakeApi(ok(null)), { service });
		expect(JSON.parse(json.stdout)).toMatchObject({
			command: "service.stop",
			error: { code: "service.unavailable", category: "store_unavailable", retryable: true },
		});
	});

	it("set saves the port and the network setting, and says when a running service needs a restart (ADR 0022)", async () => {
		const seen: [string, unknown][] = [];
		const saved = {
			previous: { port: null, network: false },
			settings: { port: 50445, network: true },
			restart_needed: true,
		};
		const warning = {
			code: "service.restart_needed",
			severity: "warning",
			message: "The running service keeps its port and network until it restarts.",
		} as const;
		const service = fakeService({ set: { ok: true, value: saved, warnings: [warning] } }, seen);
		const text = await run(["service", "set", "--port", "50445", "--network"], fakeApi(ok(null)), {
			service,
		});
		expect(text).toStrictEqual({
			code: 0,
			stdout:
				"Saved the service's settings: port 50445, network on.\nThe running service uses them once it restarts.\n",
			stderr:
				"warning: The running service keeps its port and network until it restarts. (service.restart_needed)\n",
		});
		const json = await run(
			["service", "set", "--port", "auto", "--no-network", "--json"],
			fakeApi(ok(null)),
			{
				service,
			},
		);
		expect(JSON.parse(json.stdout)).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "service.set",
			data: saved,
			meta: { warnings: [warning] },
		});
		expect(seen).toStrictEqual([
			["set", { port: 50445, network: true }],
			["set", { port: null, network: false }],
		]);
		const same = await run(["service", "set", "--no-network"], fakeApi(ok(null)), {
			service: fakeService({
				set: ok({
					previous: { port: null, network: false },
					settings: { port: null, network: false },
					restart_needed: false,
				}),
			}),
		});
		expect(same.stdout).toBe(
			"The service's settings stay: port auto, network off.\nThe next start uses them.\n",
		);
	});

	it.each([
		[["service", "set"], "service set needs --port, --network or --no-network."],
		[["service", "set", "--port", "0"], "--port needs a whole number from 1 to 65535"],
		[["service", "set", "--port", "65536"], "--port needs a whole number from 1 to 65535"],
		[["service", "set", "--port", "4.5"], "--port needs a whole number from 1 to 65535"],
		[["service", "set", "--network", "--project", "ATL"], "service set takes no --project."],
	])("set refuses %j as a usage error, changing nothing", async (args, message) => {
		const seen: [string, unknown][] = [];
		const result = await run(args, fakeApi(ok(null)), { service: fakeService({}, seen) });
		expect(result.code).toBe(2);
		expect(result.stderr).toContain(message);
		expect(seen).toStrictEqual([]);
	});

	it("names the service command in a usage error's envelope", async () => {
		const result = await run(["service", "status", "--bogus", "--json"], fakeApi(ok(null)));
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout).command).toBe("service.status");
	});
});

describe("agent profiles (ADR 0014)", () => {
	const profile = {
		name: "ship-cl",
		client: "claude-code",
		notes: "Executor for ShipFR.\nWorks one task at a time.",
		added_at: "2026-12-03T09:00:00.000Z",
	};
	const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });

	function recording(outcome: Outcome<unknown>): { api: ShipfrApi; calls: unknown[][] } {
		const calls: unknown[][] = [];
		const answer =
			(name: string) =>
			async (...args: unknown[]) => {
				calls.push([name, ...args]);
				return outcome as never;
			};
		return {
			api: {
				...fakeApi(outcome),
				listAgents: answer("listAgents"),
				addAgent: answer("addAgent"),
				showAgent: answer("showAgent"),
				removeAgent: answer("removeAgent"),
			},
			calls,
		};
	}

	it("adds a profile with its client and notes, and says how to use it", async () => {
		const { api, calls } = recording(ok({ change: "added", agent: profile }));
		const result = await run(
			["agent", "add", "ship-cl", "--client", "claude-code", "--notes", profile.notes],
			api,
		);
		expect(calls).toStrictEqual([
			["addAgent", { name: "ship-cl", client: "claude-code", notes: profile.notes }],
		]);
		expect(result).toStrictEqual({
			code: 0,
			stdout: [
				"Added the agent profile ship-cl",
				"Client  claude-code",
				"Added   2026-12-03T09:00:00.000Z",
				"",
				"  Executor for ShipFR.",
				"  Works one task at a time.",
				"",
				"Start an MCP server under it with `shipfr mcp start --agent ship-cl`.",
				"",
			].join("\n"),
			stderr: "",
		});
	});

	it("lists, shows and removes profiles, as text and as envelopes", async () => {
		const list = {
			agents: [profile, { ...profile, name: "ship-cx", client: null }],
			path: "/d/agents.json",
		};
		const listed = await run(["agent", "list"], recording(ok(list)).api);
		expect(listed.stdout).toBe(
			[
				"2 agent profiles",
				"NAME     CLIENT       ADDED",
				"ship-cl  claude-code  2026-12-03T09:00:00.000Z",
				"ship-cx  -            2026-12-03T09:00:00.000Z",
				"",
			].join("\n"),
		);
		const empty = await run(
			["agent", "list"],
			recording(ok({ agents: [], path: "/home/dana/.shipfr/agents.json" })).api,
		);
		expect(empty.stdout).toContain("No agent profiles yet (~/.shipfr/agents.json)");
		const json = await run(["agent", "list", "--json"], recording(ok(list)).api);
		expect(JSON.parse(json.stdout)).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "agent.list",
			data: list,
			meta: { warnings: [] },
		});
		const shown = recording(ok(profile));
		const show = await run(["agent", "show", "ship-cl"], shown.api);
		expect(shown.calls).toStrictEqual([["showAgent", { name: "ship-cl" }]]);
		expect(show.stdout.split("\n")[0]).toBe("Agent  ship-cl");
		const removed = recording(ok({ change: "removed", agent: profile }));
		const remove = await run(["agent", "remove", "ship-cl", "--json"], removed.api);
		expect(removed.calls).toStrictEqual([["removeAgent", { name: "ship-cl" }]]);
		expect(JSON.parse(remove.stdout).command).toBe("agent.remove");
	});

	it("reports a name in use and an unknown name with their codes and exit codes", async () => {
		const exists = await run(
			["agent", "add", "ship-cl", "--json"],
			recording({
				ok: false,
				error: { code: "conflict.agent_exists", message: "In use.", details: { name: "ship-cl" } },
			}).api,
		);
		expect(exists.code).toBe(4);
		expect(JSON.parse(exists.stdout).error.code).toBe("conflict.agent_exists");
		const missing = await run(
			["agent", "show", "ship-xx"],
			recording({ ok: false, error: { code: "not_found.agent", message: "None." } }).api,
		);
		expect(missing.code).toBe(3);
		expect(missing.stderr).toBe(
			`error: None. (not_found.agent)\nhint: ${NEXT_STEPS["not_found.agent"]}\n`,
		);
	});

	it.each([
		[["agent", "list", "--project", "ATL"], "agent.list"],
		[["agent", "add", "ship-cl", "--bogus", "--json"], "agent.add"],
		[["agent", "remove", "--json"], "agent.remove"],
	])("refuses %j as a usage error under its command", async (argv, command) => {
		const { api, calls } = recording(ok(null));
		const result = await run([...argv, "--json"], api);
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout).command).toBe(command);
		expect(calls).toStrictEqual([]);
	});
});

describe("mcp start", () => {
	const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });
	const serving = (outcome: Outcome<null>, calls: { n: number; actor?: string }): McpControl => ({
		...unusedMcp,
		serve: async ({ actor }) => {
			calls.n += 1;
			calls.actor = actor;
			return outcome;
		},
	});

	it("serves MCP and writes nothing itself", async () => {
		const calls: { n: number; actor?: string } = { n: 0 };
		const result = await run(["mcp", "start"], fakeApi(ok(null)), {
			mcp: serving(ok(null), calls),
			user: "dana",
		});
		expect(result).toStrictEqual({ code: 0, stdout: "", stderr: "" });
		expect(calls).toStrictEqual({ n: 1, actor: "dana" });
		await run(["mcp", "start", "--actor", "ship-cl"], fakeApi(ok(null)), {
			mcp: serving(ok(null), calls),
			env: { SHIPFR_ACTOR: "ship-cx" },
		});
		expect(calls.actor).toBe("ship-cl");
	});

	it("needs an actor for the session's claims", async () => {
		const calls = { n: 0 };
		const result = await run(["mcp", "start"], fakeApi(ok(null)), {
			mcp: serving(ok(null), calls),
		});
		expect(result.code).toBe(2);
		expect(result.stderr).toContain("--actor");
		expect(calls.n).toBe(0);
	});

	it("reports a failure to serve on stderr only, with its exit code", async () => {
		const calls = { n: 0 };
		const result = await run(["mcp", "start"], fakeApi(ok(null)), {
			mcp: serving(
				{ ok: false, error: { code: "service.start_failed", message: "No service." } },
				calls,
			),
			user: "dana",
		});
		expect(result).toStrictEqual({
			code: 6,
			stdout: "",
			stderr: `error: No service. (service.start_failed)\nhint: ${NEXT_STEPS["service.start_failed"]}\n`,
		});
	});

	it("serves under the agent profile --agent names, once it is found (ADR 0014)", async () => {
		const seen: unknown[] = [];
		const profile = { name: "ship-cl", client: "claude-code", notes: null, added_at: "2026-12-03" };
		const api = { ...fakeApi(ok(profile)) };
		api.showAgent = async (input) => {
			seen.push(input);
			return ok(profile);
		};
		let served: unknown;
		const result = await run(["mcp", "start", "--agent", "ship-cl", "--actor", "dana"], api, {
			mcp: {
				...unusedMcp,
				serve: async (input) => {
					served = input;
					return ok(null);
				},
			},
		});
		expect(result).toStrictEqual({ code: 0, stdout: "", stderr: "" });
		expect(seen).toStrictEqual([{ name: "ship-cl" }]);
		expect(served).toStrictEqual({ actor: "dana", agent: "ship-cl" });
	});

	it("takes the profile from SHIPFR_AGENT when --agent is left out (ADR 0015)", async () => {
		const seen: unknown[] = [];
		const profile = { name: "ship-cx", client: "codex", notes: null, added_at: "2026-12-03" };
		const api = { ...fakeApi(ok(profile)) };
		api.showAgent = async (input) => {
			seen.push(input);
			return ok(profile);
		};
		let served: unknown;
		const result = await run(["mcp", "start", "--actor", "dana"], api, {
			env: { SHIPFR_AGENT: "ship-cx" },
			mcp: {
				...unusedMcp,
				serve: async (input) => {
					served = input;
					return ok(null);
				},
			},
		});
		expect(result).toStrictEqual({ code: 0, stdout: "", stderr: "" });
		expect(seen).toStrictEqual([{ name: "ship-cx" }]);
		expect(served).toStrictEqual({ actor: "dana", agent: "ship-cx" });
	});

	it("refuses an unknown --agent as a usage error naming the known profiles, and serves nothing", async () => {
		const calls = { n: 0 };
		const unknown: Outcome<never> = {
			ok: false,
			error: {
				code: "not_found.agent",
				message: "There is no agent profile named ship-xx.",
				hint: "Known profiles: ship-cl, ship-cx. Add one with `shipfr agent add ship-xx`.",
				details: { name: "ship-xx", agents: ["ship-cl", "ship-cx"] },
			},
		};
		const result = await run(["mcp", "start", "--agent", "ship-xx"], fakeApi(unknown), {
			mcp: serving(ok(null), calls),
			user: "dana",
		});
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toBe(
			"error: --agent ship-xx names no agent profile, so MCP was not started. (invalid_input)\nhint: Known profiles: ship-cl, ship-cx. Add one with `shipfr agent add ship-xx`.\n",
		);
		expect(calls.n).toBe(0);
	});

	it.each([
		[["mcp", "start", "--json"], "takes no --json"],
		[["--json", "mcp", "start"], "takes no --json"],
		[["mcp", "start", "--project", "ATL"], "takes no --project"],
		[["--project", "ATL", "mcp", "start", "--json"], "takes no --json"],
		[["mcp", "start", "--bogus"], "Unknown option"],
		[["mcp", "start", "--bogus", "--json"], "Unknown option"],
	])("refuses %j as a usage error on stderr, never on stdout", async (argv, message) => {
		const calls = { n: 0 };
		const result = await run(argv, fakeApi(ok(null)), { mcp: serving(ok(null), calls) });
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain(message);
		expect(calls.n).toBe(0);
	});
});

describe("mcp setup and mcp doctor", () => {
	const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });
	const setupResult: McpSetup = {
		client: "codex",
		name: "shipfr",
		entry: { command: "shipfr", args: ["mcp", "start"] },
		client_command: ["codex", "mcp", "add", "shipfr", "--", "shipfr", "mcp", "start"],
		local_command: null,
		remove_command: null,
		local_leaves_out: [],
		keep: null,
		config: {
			path: "/home/dana/.codex/config.toml",
			scope: "user",
			state: "missing_entry",
			revision: "sha256:aaaa",
			current: null,
		},
		snippet: '[mcp_servers.shipfr]\ncommand = "shipfr"\nargs = ["mcp", "start"]\n',
		write: null,
	};
	const checks: McpCheck[] = [
		{
			name: "shipfr",
			status: "ok",
			message: "shipfr 1.0.0 is on PATH at /usr/bin/shipfr.",
			hint: null,
			details: {},
		},
		{
			name: "project",
			status: "ok",
			message: "/home/dana/dev/atlas resolves to ATL.",
			hint: null,
			details: {},
		},
		{ name: "service", status: "ok", message: "The service runs.", hint: null, details: {} },
		{
			name: "mcp",
			status: "ok",
			message: "mcp start answered with 22 tools.",
			hint: null,
			details: {},
		},
	];
	const control = (
		answers: { setup?: Outcome<McpSetup>; doctor?: Outcome<McpDoctor> },
		seen: unknown[] = [],
	): McpControl => ({
		...unusedMcp,
		setup: async (input) => {
			seen.push(input);
			return answers.setup ?? ok(setupResult);
		},
		doctor: async (input) => {
			seen.push(input);
			return (
				answers.doctor ??
				ok({
					checks,
					project: null,
					protocol_version: "2025-11-25",
					protocol_versions: ["2026-07-28", "2025-11-25", "2025-06-18"],
					tools: { count: 22, names: [] },
				})
			);
		},
	});

	it("prints the client's own command, the file, what it holds and what --write adds", async () => {
		const seen: unknown[] = [];
		const result = await run(["mcp", "setup", "codex"], fakeApi(ok(null)), {
			mcp: control({}, seen),
		});
		expect(result.code).toBe(0);
		expect(seen).toStrictEqual([{ scope: { cwd: "/home/dana/dev/atlas" }, client: "codex" }]);
		expect(result.stdout).toContain("codex mcp add shipfr -- shipfr mcp start");
		expect(result.stdout).toContain("shipfr mcp setup codex --write");
		expect(result.stdout).toContain(
			"File: ~/.codex/config.toml (your own file, for every folder you run Codex in)",
		);
		expect(result.stdout).toContain("Now:  no server named shipfr");
		expect(result.stdout).toContain('  args = ["mcp", "start"]');
	});

	it("passes --write, --replace, --name, --agent, --actor and --project, and prints the lines it added", async () => {
		const seen: unknown[] = [];
		const written: McpSetup = {
			...setupResult,
			write: {
				change: "added",
				previous_revision: null,
				revision: "sha256:bbbb",
				lines: ["[mcp_servers.x]"],
				kept: ["type", "env.API_KEY"],
			},
		};
		const result = await run(
			[
				"mcp",
				"setup",
				"codex",
				"--write",
				"--replace",
				"--name",
				"x",
				"--agent",
				"ship-cl",
				"--actor",
				"Jane Doe",
				"--project",
				"ATL",
			],
			fakeApi(ok(null)),
			{ mcp: control({ setup: ok(written) }, seen) },
		);
		expect(seen).toStrictEqual([
			{
				scope: { cwd: "/home/dana/dev/atlas", project: "ATL" },
				client: "codex",
				name: "x",
				agent: "ship-cl",
				actor: "Jane Doe",
				write: true,
				replace: true,
			},
		]);
		expect(result.stdout).toContain(
			"Added the MCP server shipfr in ~/.codex/config.toml:\n  [mcp_servers.x]\nKept, values not shown: type, env.API_KEY\n",
		);
	});

	// SHIP-364.7, ADR 0036 call 11: on Windows the shared .mcp.json keeps `shipfr mcp start`, and the person adds their
	// own local entry through cmd with Claude Code's command.
	it("names Claude Code's command for a local entry on Windows, written or not", async () => {
		const shared = { command: "shipfr", args: ["mcp", "start"] };
		const windows: McpSetup = {
			client: "claude-code",
			name: "shipfr",
			entry: shared,
			client_command: [
				"claude",
				"mcp",
				"add",
				"--scope",
				"project",
				"shipfr",
				"--",
				"shipfr",
				"mcp",
				"start",
			],
			local_command: [
				"claude",
				"mcp",
				"add",
				"--env",
				"NoDefaultCurrentDirectoryInExePath=1",
				"--scope",
				"local",
				"shipfr",
				"--",
				"C:\\Windows\\System32\\cmd.exe",
				"/c",
				"shipfr",
				"mcp",
				"start",
			],
			remove_command: null,
			local_leaves_out: [],
			keep: null,
			config: {
				path: "/home/dana/dev/atlas/.mcp.json",
				scope: "project",
				state: "absent",
				revision: null,
				current: null,
			},
			snippet: '"shipfr": {\n  "command": "shipfr"\n}',
			write: null,
		};
		const local =
			"claude mcp add --env NoDefaultCurrentDirectoryInExePath=1 --scope local shipfr -- C:\\Windows\\System32\\cmd.exe /c shipfr mcp start";
		// Claude Code refuses a second entry of a name, so an older one goes first.
		const remove =
			"If you have one there already, first run claude mcp remove --scope local shipfr\n";
		const printed = await run(["mcp", "setup", "claude-code"], fakeApi(ok(null)), {
			mcp: control({ setup: ok(windows) }),
		});
		expect(printed.code).toBe(0);
		expect(printed.stdout).toContain(
			`  On Windows, also add your own entry here, which Claude Code starts instead; the shared\n  file keeps shipfr mcp start for teammates on other systems:\n      ${local}\n  ${remove}`,
		);
		const written = await run(["mcp", "setup", "claude-code", "--write"], fakeApi(ok(null)), {
			mcp: control({
				setup: ok({
					...windows,
					write: {
						change: "added",
						previous_revision: null,
						revision: "sha256:bbbb",
						lines: ['"shipfr": {'],
						kept: [],
					},
				}),
			}),
		});
		expect(written.stdout).toContain(
			`On Windows, Claude Code can't start that entry: add your own here, which it starts instead:\n    ${local}\n${remove}`,
		);
		// Over an older ShipFR's entry, the two commands that renew it, ready to paste (SHIP-518).
		const renew = await run(["mcp", "setup", "claude-code"], fakeApi(ok(null)), {
			mcp: control({
				setup: ok({
					...windows,
					remove_command: ["claude", "mcp", "remove", "--scope", "local", "shipfr"],
				}),
			}),
		});
		expect(renew.stdout).toContain(
			`Renew it with these two commands, here:\n      claude mcp remove --scope local shipfr\n      ${local}\n`,
		);
		expect(renew.stdout).not.toContain("If you have one there already");
		// Elsewhere, and for Codex, there is no such line.
		const codex = await run(["mcp", "setup", "codex"], fakeApi(ok(null)), { mcp: control({}) });
		expect(codex.stdout).not.toContain("On Windows");
	});

	it("says an entry an older ShipFR wrote is renewed by --write, without --replace (SHIP-518)", async () => {
		const current = { command: "cmd", args: ["/c", "shipfr", "mcp", "start"] };
		const outdated: McpSetup = {
			...setupResult,
			config: { ...setupResult.config, state: "outdated", current },
		};
		const result = await run(["mcp", "setup", "codex"], fakeApi(ok(null)), {
			mcp: control({ setup: ok(outdated) }),
		});
		expect(result.stdout).toContain(
			"Now:  shipfr as an older ShipFR wrote it, which --write renews\n",
		);
		expect(result.stdout).toContain("    shipfr mcp setup codex --write\n");
	});

	it("prints the command that keeps an entry's settings, quoted for the machine's shells, and names what it leaves out", async () => {
		const current = { command: "shipfr", args: ["mcp", "start", "--read-only", "..."] };
		const command = ["shipfr", "mcp", "setup", "codex", "--read-only", "--actor", "Jane O'Doe"];
		const held: McpSetup = {
			...setupResult,
			config: { ...setupResult.config, state: "differs", current },
			keep: { read_only: true, command: [...command, "--write"], leaves_out: ["args"] },
		};
		const windows = {
			...held,
			entry: { ...held.entry, env: { NoDefaultCurrentDirectoryInExePath: "1" } },
		};
		for (const [setup, actor] of [
			[held, "'Jane O'\\''Doe'"],
			[windows, '"Jane O\'Doe"'],
		] as const) {
			const { stdout } = await run(["mcp", "setup", "codex"], fakeApi(ok(null)), {
				mcp: control({ setup: ok(setup) }),
			});
			expect(stdout).toContain("Codex already has an entry named shipfr, and it is read-only.");
			expect(stdout).toContain(
				`    shipfr mcp setup codex --read-only --actor ${actor} --write\n    It leaves out, for you to set again if you need it: other words of its args\n`,
			);
			expect(stdout).toContain("drops them: without --read-only its agent can write.");
			// Neither command of the two that would drop them.
			expect(stdout).not.toContain("codex mcp add");
			expect(stdout).not.toContain("codex --write");
		}
	});

	it("shows the entry there without quotes that nothing needs, on Windows too", async () => {
		const args = ["...", "shipfr@latest", "mcp", "start"];
		const elsewhere: McpSetup = {
			...setupResult,
			config: {
				...setupResult.config,
				state: "differs",
				current: { command: "./tools/shipfr", args },
			},
		};
		const env = { NoDefaultCurrentDirectoryInExePath: "1" };
		for (const setup of [elsewhere, { ...elsewhere, entry: { ...elsewhere.entry, env } }]) {
			const { stdout } = await run(["mcp", "setup", "codex"], fakeApi(ok(null)), {
				mcp: control({ setup: ok(setup) }),
			});
			expect(stdout).toContain(
				"another server named shipfr, running ./tools/shipfr ... shipfr@latest mcp start\n",
			);
		}
	});

	it("answers --json with the setup envelope", async () => {
		const result = await run(["mcp", "setup", "codex", "--json"], fakeApi(ok(null)), {
			mcp: control({}),
		});
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: true,
			command: "mcp.setup",
			data: setupResult,
		});
	});

	it.each([
		[["mcp", "setup", "cursor"], "can't set up cursor", 2],
		[["mcp", "setup", "codex", "--replace"], "needs --write", 2],
		[["mcp", "doctor", "--project", "ATL"], "takes no --project", 2],
		[["mcp", "doctor", "--client", "cursor"], "isn't a client", 2],
	])("refuses %j", async (argv, message, code) => {
		const seen: unknown[] = [];
		const result = await run(argv, fakeApi(ok(null)), { mcp: control({}, seen) });
		expect(result.code).toBe(code);
		expect(result.stderr).toContain(message);
		expect(seen).toStrictEqual([]);
		const json = await run([...argv, "--json"], fakeApi(ok(null)), { mcp: control({}) });
		expect(JSON.parse(json.stdout)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
	});

	it.each([
		["setup.entry_exists", 4],
		["setup.config_invalid", 5],
		["setup.config_unsupported", 5],
		["conflict.stale_revision", 4],
	] as const)("exits on %s with its category's code", async (code, exit) => {
		const result = await run(["mcp", "setup", "codex", "--write", "--json"], fakeApi(ok(null)), {
			mcp: control({ setup: { ok: false, error: { code, message: "No." } } }),
		});
		expect(result.code).toBe(exit);
		expect(JSON.parse(result.stdout)).toMatchObject({
			ok: false,
			command: "mcp.setup",
			error: { code },
		});
	});

	it("doctor prints one line per check and what a client gets", async () => {
		const seen: unknown[] = [];
		const result = await run(
			["mcp", "doctor", "--client", "codex", "--agent", "ship-cl"],
			fakeApi(ok(null)),
			{
				mcp: control({}, seen),
			},
		);
		expect(seen).toStrictEqual([{ client: "codex", agent: "ship-cl" }]);
		expect(result.code).toBe(0);
		expect(result.stdout.split("\n").slice(0, 4)).toStrictEqual([
			"ok  shipfr   shipfr 1.0.0 is on PATH at /usr/bin/shipfr.",
			"ok  project  /home/dana/dev/atlas resolves to ATL.",
			"ok  service  The service runs.",
			"ok  mcp      mcp start answered with 22 tools.",
		]);
		expect(result.stdout).toContain(
			"Ready: a client started here gets ShipFR's 22 tools over MCP 2025-11-25.",
		);
	});

	it("doctor never says ready when the client would start another program (SHIP-678)", async () => {
		const client: McpCheck = {
			name: "client",
			status: "warn",
			message: "claude-code's entry shipfr runs `./tools/shipfr mcp start`.",
			hint: "Don't let claude-code start it.",
			details: { client: "claude-code", other_program: true },
		};
		const doctor = {
			ok: true as const,
			value: {
				checks: [...checks, client],
				project: null,
				protocol_version: "2025-11-25",
				protocol_versions: ["2025-11-25"],
				tools: { count: 22, names: [] },
			},
			warnings: [],
		};
		const result = await run(["mcp", "doctor", "--client", "claude-code"], fakeApi(ok(null)), {
			mcp: control({ doctor }),
		});
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("./tools/shipfr mcp start");
		expect(result.stdout).not.toContain("Ready:");
		expect(result.stdout).toMatch(
			/\nNot ready: ShipFR's MCP server works here, but Claude Code would start another program in its place\.\n$/,
		);
		const details = { client: "codex", code_variables: ["NODE_OPTIONS"] };
		const variables: Outcome<McpDoctor> = {
			...doctor,
			value: { ...doctor.value, checks: [...checks, { ...client, details }] },
		};
		const code = await run(["mcp", "doctor", "--client", "codex"], fakeApi(ok(null)), {
			mcp: control({ doctor: variables }),
		});
		expect(code.stdout).not.toContain("Ready:");
		expect(code.stdout).toMatch(
			/\nNot ready: ShipFR's MCP server works here, but Codex's entry can make it run other code\.\n$/,
		);
	});

	it("doctor says ready and read-only only when each of the client's entries is (SHIP-680)", async () => {
		const access: McpCheck = { ...checks[0], name: "access", status: "ok" } as McpCheck;
		const entry = (status: McpCheck["status"], details: McpCheck["details"]): McpCheck => ({
			name: "client",
			status,
			message: "An entry.",
			hint: null,
			details: { client: "codex", ...details },
		});
		const last = async (...clients: McpCheck[]): Promise<string> => {
			const doctor: Outcome<McpDoctor> = {
				ok: true,
				value: {
					checks: [...checks, access, ...clients],
					project: null,
					protocol_version: "2025-11-25",
					protocol_versions: ["2025-11-25"],
					tools: { count: 22, names: [] },
				},
				warnings: [],
			};
			const args = ["mcp", "doctor", "--read-only", "--client", "codex"];
			const { stdout } = await run(args, fakeApi(ok(null)), { mcp: control({ doctor }) });
			return stdout.trimEnd().split("\n").at(-1) ?? "";
		};
		const fine = entry("ok", {});
		const ready = "Ready: a client started here gets ShipFR's 22 tools over MCP 2025-11-25";
		expect(await last(fine, fine)).toBe(`${ready}, read-only.`);
		const writes = entry("warn", { read_only: false });
		for (const clients of [[writes, fine], [fine, writes], [writes]]) {
			expect(await last(...clients)).toBe(`${ready}, but its agent can write.`);
		}
		const works = "Not ready: ShipFR's MCP server works here, but";
		expect(await last(entry("warn", { starts: false }), fine)).toBe(
			`${works} Codex has an entry that doesn't start it.`,
		);
		expect(await last(fine, entry("warn", { starts: false, unread: true }))).toBe(
			`${works} ShipFR couldn't read all that Codex starts.`,
		);
		expect(await last(writes, entry("warn", { other_program: true }))).toBe(
			`${works} Codex would start another program in its place.`,
		);
	});

	it("doctor shows every check above the first failure, and exits with its category's code", async () => {
		const failed: McpCheck[] = [
			checks[0] as McpCheck,
			checks[1] as McpCheck,
			checks[2] as McpCheck,
			{
				name: "mcp",
				status: "fail",
				message: "mcp start exited.",
				hint: "Run it yourself.",
				details: {},
			},
		];
		const doctor: Outcome<McpDoctor> = {
			ok: false,
			error: {
				code: "mcp.handshake_failed",
				message: "mcp start exited.",
				hint: "Run it yourself.",
				details: { reason: "exited", checks: failed },
			},
		};
		const result = await run(["mcp", "doctor"], fakeApi(ok(null)), { mcp: control({ doctor }) });
		expect(result.code).toBe(6);
		expect(result.stdout).toContain("fail  mcp      mcp start exited.");
		expect(result.stderr).toBe(
			"error: mcp start exited. (mcp.handshake_failed)\nhint: Run it yourself.\n",
		);
		const json = await run(["mcp", "doctor", "--json"], fakeApi(ok(null)), {
			mcp: control({ doctor }),
		});
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: false,
			command: "mcp.doctor",
			error: { code: "mcp.handshake_failed", details: { checks: failed } },
		});
	});
});

describe("shipfr issue claim, renew, release and revoke", () => {
	const claimed: IssueClaim = {
		project: {
			uid: detail.uid,
			key: "ATL",
			name: "Atlas",
			path: "/home/dana/dev/atlas",
			state: "ok",
		},
		issue: {
			uid: "019b3fa1-2ce8-7000-8000-000000000042",
			id: "ATL-42",
			title: "Add email sign-in",
			file: ".shipfr/issues/ATL-42-add-email-sign-in.md",
		},
		change: "claimed",
		claim: {
			actor: "ship-cl",
			via: "cli",
			agent: null,
			session: null,
			generation: 3,
			epoch: 1,
			claimed_at: "2026-12-02T10:00:00.000Z",
			renewed_at: "2026-12-02T10:00:00.000Z",
			expires_at: "2026-12-02T11:00:00.000Z",
		},
	};

	function recording(outcome: Outcome<unknown>): { api: ShipfrApi; calls: [string, unknown][] } {
		const calls: [string, unknown][] = [];
		const api = fakeApi(outcome);
		const record =
			(name: keyof ShipfrApi) =>
			async (input: unknown): Promise<never> => {
				calls.push([name, input]);
				return outcome as never;
			};
		return {
			calls,
			api: {
				...api,
				claimIssue: record("claimIssue"),
				renewClaim: record("renewClaim"),
				releaseClaim: record("releaseClaim"),
				revokeClaim: record("revokeClaim"),
			},
		};
	}

	it("claims with the actor's token from the holder files, never from the command line", async () => {
		const { api, calls } = recording({ ok: true, value: claimed, warnings: [] });
		const done = await run(["issue", "claim", "ATL-42", "--actor", "ship-cl", "--for", "2h"], api);
		expect(done.code).toBe(0);
		expect(calls).toStrictEqual([
			[
				"claimIssue",
				{
					scope: { cwd: "/home/dana/dev/atlas" },
					ref: "ATL-42",
					holder: { token: tokenOf("ship-cl"), actor: "ship-cl", via: "cli" },
					lease_minutes: 120,
				},
			],
		]);
		expect(done.stdout).toContain("Claimed ATL-42  Add email sign-in");
		expect(done.stdout).toContain("ship-cl (cli)");
		expect(done.stdout).toContain("2026-12-02T11:00:00.000Z");
		expect(done.stdout + done.stderr).not.toContain(tokenOf("ship-cl"));
		const json = await run(["issue", "claim", "ATL-42", "--json"], api, { user: "dana" });
		expect(JSON.parse(json.stdout).command).toBe("issue.claim");
		expect(json.stdout).not.toContain(tokenOf("dana"));
	});

	it("takes the actor from --actor, then SHIPFR_ACTOR, then the user name, and needs one", async () => {
		const { api, calls } = recording({ ok: true, value: claimed, warnings: [] });
		await run(["issue", "renew", "ATL-42"], api, {
			env: { SHIPFR_ACTOR: "ship-cx" },
			user: "dana",
		});
		await run(["issue", "release", "ATL-42"], api, { user: "dana" });
		await run(["issue", "revoke", "ATL-42", "--actor", "lee"], api, { user: "dana" });
		expect(
			calls.map(([name, input]) => [
				name,
				(input as { holder?: { actor: string } }).holder?.actor ??
					(input as { actor: string }).actor,
			]),
		).toStrictEqual([
			["renewClaim", "ship-cx"],
			["releaseClaim", "dana"],
			["revokeClaim", "lee"],
		]);
		expect((calls[2]?.[1] ?? {}) as Record<string, unknown>).not.toHaveProperty("holder");
		const none = await run(["issue", "claim", "ATL-42"], api, { env: { SHIPFR_ACTOR: "" } });
		expect(none.code).toBe(2);
		expect(none.stderr).toContain("such as --actor agent-1.");
		const ask = await run(["issue", "ask", "ATL-42", "Which font?"], api);
		expect(ask.code).toBe(2);
		expect(ask.stderr).toContain("such as --actor agent-1.");
	});

	it.each(["30", "30m", "90 minutes", "2h", "24h"])("reads --for %s as minutes", async (given) => {
		const { api, calls } = recording({ ok: true, value: claimed, warnings: [] });
		await run(["issue", "claim", "ATL-42", "--for", given], api, { user: "dana" });
		expect(((calls[0]?.[1] ?? {}) as { lease_minutes?: number }).lease_minutes).toBe(
			{ "30": 30, "30m": 30, "90 minutes": 90, "2h": 120, "24h": 1440 }[given],
		);
	});

	it("refuses a --for it can't read, before asking for a token", async () => {
		const { api, calls } = recording({ ok: true, value: claimed, warnings: [] });
		const asked: string[] = [];
		const done = await run(["issue", "claim", "ATL-42", "--for", "1.5h"], api, {
			user: "dana",
			holders: {
				tokenFor: async (actor) => {
					asked.push(actor);
					return { ok: true, value: tokenOf(actor), warnings: [] };
				},
				existingToken: async () => ({ ok: true, value: null, warnings: [] }),
			},
		});
		expect(done.code).toBe(2);
		expect(calls).toStrictEqual([]);
		expect(asked).toStrictEqual([]);
	});

	it("reports a holder file it can't use as the failure, and sends nothing", async () => {
		const { api, calls } = recording({ ok: true, value: claimed, warnings: [] });
		const done = await run(["issue", "claim", "ATL-42", "--json"], api, {
			user: "dana",
			holders: {
				tokenFor: async () => ({
					ok: false,
					error: { code: "io.failure", message: "holders/x is not a regular file" },
				}),
				existingToken: async () => ({ ok: true, value: null, warnings: [] }),
			},
		});
		expect(done.code).toBe(6);
		expect(JSON.parse(done.stdout).error.code).toBe("io.failure");
		expect(calls).toStrictEqual([]);
	});

	it("prints a conflict naming the owner and when the lease ends, exit 4", async () => {
		const { api } = recording({
			ok: false,
			error: {
				code: "conflict.claim_held",
				message:
					"ATL-42 is claimed by ship-cl (cli) until 2026-12-02T11:00:00.000Z, so it was not claimed.",
				hint: "Pick other work.",
				details: { actor: "ship-cl", expires_at: "2026-12-02T11:00:00.000Z" },
			},
		});
		const done = await run(["issue", "claim", "ATL-42"], api, { user: "dana" });
		expect(done.code).toBe(4);
		expect(done.stderr).toContain("claimed by ship-cl (cli) until 2026-12-02T11:00:00.000Z");
		expect(done.stderr).toContain(
			"\n  Lease ends 2026-12-02 11:00 UTC (2026-12-02T11:00:00.000Z)\n",
		);
	});

	it("gives a lease end in local time with the ISO 8601 value beside it; --json keeps the ISO value (SHIP-261)", async () => {
		const env = { NO_COLOR: "1", TZ: "Asia/Kolkata" };
		const held = recording({
			ok: false,
			error: {
				code: "conflict.claim_held",
				message:
					"ATL-42 is claimed by ship-cl (cli) until 2026-12-02T11:00:00.000Z, so it was not claimed.",
				hint: "Pick other work.",
				details: { actor: "ship-cl", expires_at: "2026-12-02T11:00:00.000Z" },
			},
		});
		const refused = await run(["issue", "claim", "ATL-42"], held.api, { user: "dana", env });
		expect(refused.stderr).toContain(
			"\n  Lease ends 2026-12-02 16:30 GMT+5:30 (2026-12-02T11:00:00.000Z)\n",
		);
		const refusedJson = JSON.parse(
			(await run(["issue", "claim", "ATL-42", "--json"], held.api, { user: "dana", env })).stdout,
		);
		expect(refusedJson.error.details.expires_at).toBe("2026-12-02T11:00:00.000Z");
		expect(JSON.stringify(refusedJson)).not.toContain("Lease ends");

		const { api } = recording({ ok: true, value: claimed, warnings: [] });
		const text = await run(["issue", "claim", "ATL-42"], api, { user: "dana", env });
		expect(text.stdout).toContain(
			"Until       2026-12-02 16:30 GMT+5:30 (2026-12-02T11:00:00.000Z)\n",
		);
		const json = JSON.parse(
			(await run(["issue", "claim", "ATL-42", "--json"], api, { user: "dana", env })).stdout,
		);
		expect(json.data).toStrictEqual(claimed);

		// An unknown zone in TZ falls back to the system's, and still gives the ISO value beside it.
		const unknown = await run(["issue", "claim", "ATL-42"], api, {
			user: "dana",
			env: { NO_COLOR: "1", TZ: "Nowhere/Atlantis" },
		});
		expect(unknown.code).toBe(0);
		expect(unknown.stdout).toMatch(
			/Until {7}\d{4}-\d{2}-\d{2} \d{2}:\d{2} \S+ \(2026-12-02T11:00:00\.000Z\)\n/,
		);
	});

	it("says when there was nothing to release, and shows the claim in issue show", async () => {
		const none = recording({
			ok: true,
			value: { ...claimed, change: "none", claim: null },
			warnings: [],
		});
		const released = await run(["issue", "release", "ATL-42"], none.api, { user: "dana" });
		expect(released.stdout).toContain(
			"ATL-42  Add email sign-in is not claimed; nothing to release",
		);
	});

	it("offers no option that takes a token", async () => {
		for (const command of ["claim", "renew", "release", "revoke"]) {
			const help = await run(
				["issue", command, "--help"],
				fakeApi({ ok: true, value: null, warnings: [] }),
			);
			expect(help.stdout.toLowerCase()).not.toContain("token");
		}
	});
});

// SHIP-39, SHIP-40: an edit's claim by handle (the actor), and resetting a project's claims.
describe("shipfr issue edit under a claim, and project reset-claims", () => {
	function recording(outcome: Outcome<unknown>): { api: ShipfrApi; calls: [string, unknown][] } {
		const calls: [string, unknown][] = [];
		const record =
			(name: keyof ShipfrApi) =>
			async (input: unknown): Promise<never> => {
				calls.push([name, input]);
				return outcome as never;
			};
		return {
			calls,
			api: {
				...fakeApi(outcome),
				editIssue: record("editIssue"),
				resetClaims: record("resetClaims"),
			},
		};
	}

	/** Holder files where only `actors` ever claimed; records each actor asked for. */
	function holdersFor(actors: string[], asked: string[] = []): HolderTokens {
		return {
			tokenFor: async () => {
				throw new Error("an edit never makes a token");
			},
			existingToken: async (actor) => {
				asked.push(actor);
				return { ok: true, value: actors.includes(actor) ? tokenOf(actor) : null, warnings: [] };
			},
		};
	}

	it("sends the actor's existing token with a status change, never on the command line or in output", async () => {
		const { api, calls } = recording({ ok: false, error: { code: "internal", message: "x" } });
		const done = await run(
			["issue", "edit", "ATL-42", "--status", "done", "--actor", "ship-cl"],
			api,
			{
				holders: holdersFor(["ship-cl"]),
			},
		);
		expect(calls).toStrictEqual([
			[
				"editIssue",
				{
					scope: { cwd: "/home/dana/dev/atlas" },
					ref: "ATL-42",
					holder: { token: tokenOf("ship-cl"), actor: "ship-cl", via: "cli" },
					status: "done",
					reopen: { via: "cli" },
				},
			],
		]);
		expect(done.stdout + done.stderr).not.toContain(tokenOf("ship-cl"));
	});

	it("takes the actor as claims do, sends no token for an actor that never claimed, and asks nothing for other fields", async () => {
		const { api, calls } = recording({ ok: false, error: { code: "internal", message: "x" } });
		const asked: string[] = [];
		const holders = holdersFor(["ship-cx"], asked);
		await run(["issue", "edit", "ATL-42", "--status", "done"], api, {
			env: { SHIPFR_ACTOR: "ship-cx" },
			user: "dana",
			holders,
		});
		await run(["issue", "edit", "ATL-42", "--status", "done"], api, { user: "dana", holders });
		await run(["issue", "edit", "ATL-42", "--title", "New"], api, { user: "dana", holders });
		expect(asked).toStrictEqual(["ship-cx", "dana"]);
		// An actor that never claimed is named only, for the command a refusal's hint gives; no token is made. An edit
		// no claim protects names its actor only, for the activity log (ADR 0024).
		expect(
			calls.map(([, input]) => {
				const { holder, actor } = input as { holder?: { actor: string }; actor?: string };
				return [holder?.actor, actor];
			}),
		).toStrictEqual([
			["ship-cx", undefined],
			[undefined, "dana"],
			[undefined, "dana"],
		]);
	});

	it("reports a holder file it can't read as the failure, and sends nothing", async () => {
		const { api, calls } = recording({ ok: false, error: { code: "internal", message: "x" } });
		const done = await run(["issue", "edit", "ATL-42", "--status", "done", "--json"], api, {
			user: "dana",
			holders: {
				tokenFor: async () => ({ ok: false, error: { code: "internal", message: "unused" } }),
				existingToken: async () => ({
					ok: false,
					error: { code: "io.failure", message: "holders/x is not a regular file" },
				}),
			},
		});
		expect(done.code).toBe(6);
		expect(JSON.parse(done.stdout)).toMatchObject({
			command: "issue.edit",
			error: { code: "io.failure" },
		});
		expect(calls).toStrictEqual([]);
	});

	it("prints a fenced edit's conflict with the command to claim again, exit 4", async () => {
		const { api } = recording({
			ok: false,
			error: {
				code: "conflict.claim_lost",
				message:
					"You hold no live claim on ATL-42: its lease ended at 2026-12-02T11:00:00.000Z. Nothing was written.",
				hint: "Read it again, then claim it again with `shipfr issue claim ATL-42 --actor ship-cl`.",
				details: { reason: "expired", submitted: { ref: "ATL-42", status: "done" } },
			},
		});
		const done = await run(["issue", "edit", "ATL-42", "--status", "done"], api, {
			user: "ship-cl",
		});
		expect(done.code).toBe(4);
		expect(done.stderr).toContain("Nothing was written.");
		expect(done.stderr).toContain("shipfr issue claim ATL-42 --actor ship-cl");
		const json = await run(["issue", "edit", "ATL-42", "--status", "done", "--json"], api, {
			user: "ship-cl",
		});
		expect(JSON.parse(json.stdout).error.details.submitted).toStrictEqual({
			ref: "ATL-42",
			status: "done",
		});
	});

	it("offers no option on issue edit that takes a token, and refuses --token", async () => {
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		const help = await run(["issue", "edit", "--help"], api);
		expect(help.stdout).toContain("--actor");
		expect(help.stdout.toLowerCase()).not.toContain("token");
		const token = await run(["issue", "edit", "ATL-42", "--status", "done", "--token", "x"], api);
		expect(token.code).toBe(2);
	});

	it("resets the project's claims as the actor, readable and --json", async () => {
		const reset = {
			project: {
				uid: detail.uid,
				key: "ATL",
				name: "Atlas",
				path: "/home/dana/dev/atlas",
				state: "ok",
			},
			epoch: 3,
			ended: 2,
			reset_at: "2026-12-02T10:00:00.000Z",
		};
		const { api, calls } = recording({ ok: true, value: reset, warnings: [] });
		const done = await run(["project", "reset-claims"], api, { user: "dana" });
		expect(done.code).toBe(0);
		expect(calls).toStrictEqual([
			["resetClaims", { scope: { cwd: "/home/dana/dev/atlas" }, actor: "dana" }],
		]);
		expect(done.stdout).toContain("Reset the claims: 2 live claims ended");
		expect(done.stdout).toContain("Epoch");
		const json = await run(
			["project", "reset-claims", "--project", "ATL", "--actor", "lee", "--json"],
			api,
		);
		expect(JSON.parse(json.stdout)).toMatchObject({ command: "project.reset-claims", data: reset });
		expect(calls[1]).toStrictEqual([
			"resetClaims",
			{ scope: { cwd: "/home/dana/dev/atlas", project: "ATL" }, actor: "lee" },
		]);
		const none = await run(["project", "reset-claims"], api, { env: { SHIPFR_ACTOR: "" } });
		expect(none.code).toBe(2);
	});
});

// SHIP-13.2: the doc commands, over ShipfrApi.
describe("shipfr doc", () => {
	const ATLAS = {
		uid: "019b3fa1-2ce8-7000-8000-000000000001",
		key: "ATL",
		name: "Atlas",
		path: "/home/dana/dev/atlas",
		state: "ok",
	} as const;
	const REV = `sha256:${"a".repeat(64)}`;
	const LIST: DocList = {
		project: ATLAS,
		mounts: [
			{
				key: "docs",
				path: "docs",
				exclude: ["drafts"],
				landing: null,
				state: "ok",
				document_count: 2,
			},
			{
				key: "gone",
				path: "gone",
				exclude: [],
				landing: null,
				state: "missing",
				document_count: 0,
			},
		],
		documents: [
			{
				path: "docs/api/http.md",
				mount: "docs",
				title: "HTTP API",
				title_from: "heading",
				revision: REV,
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
			},
			{
				path: "docs/guide.md",
				mount: "docs",
				title: "The guide",
				title_from: "frontmatter",
				revision: REV,
				size: 20,
				modified_at: "2026-12-01T00:00:00.000Z",
				id: null,
				status: null,
				type: null,
				owner: null,
				reviewed_at: null,
				review_state: null,
				superseded_by: null,
				archived_at: null,
			},
		],
		total: 2,
		archived_left_out: 0,
		next_cursor: null,
		skipped: [
			{
				path: "docs/big.md",
				mount: "docs",
				reason: "too_large",
				limit: "document_bytes",
				max: 4096,
			},
		],
	};

	function recordingDocs(outcome: Outcome<unknown>): {
		api: ShipfrApi;
		calls: [string, unknown][];
	} {
		const calls: [string, unknown][] = [];
		const record =
			(name: keyof ShipfrApi) =>
			async (input: unknown): Promise<never> => {
				calls.push([name, input]);
				return outcome as never;
			};
		return {
			calls,
			api: {
				...fakeApi(outcome),
				listDocs: record("listDocs"),
				showDoc: record("showDoc"),
				listDocLinks: record("listDocLinks"),
				mountDocs: record("mountDocs"),
				unmountDocs: record("unmountDocs"),
			},
		};
	}

	it("sends each command's fields with the scope", async () => {
		const { api, calls } = recordingDocs({ ok: false, error: { code: "internal", message: "x" } });
		await run(["doc", "list", "--mount", "docs", "--project", "ATL"], api);
		await run(["doc", "list", "--limit", "5", "--cursor", "abc"], api);
		await run(["doc", "show", "docs/guide.md"], api);
		await run(["doc", "links"], api);
		await run(["doc", "links", "--problems", "--project", "ATL"], api);
		await run(["doc", "links", "--limit", "2", "--cursor", "abc"], api);
		await run(
			[
				"doc",
				"mount",
				"docs",
				"--key",
				"handbook",
				"--exclude",
				"drafts",
				"--exclude",
				"**/old",
				"--landing",
				"index.md",
				"--expected-revision",
				"sha256:abc",
				"--idempotency-key",
				"k-1",
			],
			api,
		);
		await run(["doc", "mount", "."], api);
		await run(["doc", "unmount", "docs", "--idempotency-key", "k-2"], api);
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(calls).toStrictEqual([
			["listDocs", { scope: { ...scope, project: "ATL" }, mount: "docs" }],
			["listDocs", { scope, limit: 5, cursor: "abc" }],
			["showDoc", { scope, path: "docs/guide.md" }],
			["listDocLinks", { scope }],
			["listDocLinks", { scope: { ...scope, project: "ATL" }, problems: true }],
			["listDocLinks", { scope, limit: 2, cursor: "abc" }],
			[
				"mountDocs",
				{
					scope,
					path: "docs",
					key: "handbook",
					exclude: ["drafts", "**/old"],
					landing: "index.md",
					expected_revision: "sha256:abc",
					idempotency_key: "k-1",
				},
			],
			["mountDocs", { scope, path: "." }],
			["unmountDocs", { scope, key: "docs", idempotency_key: "k-2" }],
		]);
	});

	it("creates and updates documents, reading the revision first when none is given (ADR 0017)", async () => {
		const calls: [string, unknown][] = [];
		const document = {
			path: "decisions/decision-4-x.md",
			mount: "decisions",
			title: "X",
			title_from: "frontmatter",
			revision: `sha256:${"a".repeat(64)}`,
			size: 10,
			modified_at: "2026-12-03T10:00:00.000Z",
			id: "decision-4",
			status: "proposed",
			frontmatter: { id: "decision-4", title: "X", status: "proposed" },
			body: "",
			diagnostics: [],
		};
		const project = { uid: "u", key: "ATL", name: "Atlas", path: "/home/dana/dev/atlas" };
		const written = { project, change: "created", document, previous_revision: null };
		const api: ShipfrApi = {
			...fakeApi({ ok: true, value: written, warnings: [] }),
			showDoc: async (input) => {
				calls.push(["showDoc", input]);
				return {
					ok: true,
					value: { project, document, linked_documents: [], linked_issues: [] },
					warnings: [],
				} as never;
			},
			createDoc: async (input) => {
				calls.push(["createDoc", input]);
				return { ok: true, value: written, warnings: [] } as never;
			},
			updateDoc: async (input) => {
				calls.push(["updateDoc", input]);
				return { ok: true, value: { ...written, change: "updated" }, warnings: [] } as never;
			},
		};
		const created = await run(
			["doc", "create", "decisions", "--series", "decision", "--title", "X", "--body-file", "-"],
			api,
			{ stdin: new TextEncoder().encode("## Context\n") },
		);
		expect(created.code).toBe(0);
		expect(created.stdout).toContain("Created decisions/decision-4-x.md.");
		expect(created.stdout).toMatch(/ID\s+decision-4/);
		const updated = await run(
			["doc", "edit", "decision-4", "--status", "accepted", "--clear", "superseded-by"],
			api,
		);
		expect(updated.code).toBe(0);
		expect(updated.stdout).toContain("Updated decisions/decision-4-x.md.");
		await run(
			["doc", "update", "docs/a.md", "--body-file", "a.md", "--expected-revision", "sha256:abc"],
			api,
			{ files: { "a.md": new TextEncoder().encode("New\n") } },
		);
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(calls).toStrictEqual([
			[
				"createDoc",
				{ scope, path: "decisions", series: "decision", title: "X", body: "## Context\n" },
			],
			["showDoc", { scope, path: "decision-4" }],
			[
				"updateDoc",
				{
					scope,
					path: "decision-4",
					expected_revision: document.revision,
					status: "accepted",
					superseded_by: null,
				},
			],
			["updateDoc", { scope, path: "docs/a.md", expected_revision: "sha256:abc", body: "New\n" }],
		]);
		// A new body without the revision read is refused before the body, or anything else, is read.
		const blind = await run(
			[
				"doc",
				"update",
				"docs/it's.md",
				"--project=ATL",
				"--title",
				"x".repeat(81),
				"--body-file",
				"-",
			],
			api,
		);
		expect(blind.code).toBe(2);
		expect(blind.stderr).toContain(
			"Setting the whole body replaces text you must have read, so it needs the revision you read (expected_revision). Nothing was written.",
		);
		expect(blind.stderr).toContain("`shipfr doc show 'docs/it'\\''s.md' --project ATL`");
		expect(blind.stderr).toContain(
			"`shipfr doc update 'docs/it'\\''s.md' --project=ATL --title '…' --body-file - --expected-revision <revision>`",
		);
		expect(calls).toHaveLength(4);
		const none = await run(["doc", "update", "docs/a.md"], api);
		expect(none.code).toBe(2);
		expect(none.stderr).toContain("doc update needs a change");
		const bad = await run(["doc", "update", "docs/a.md", "--clear", "body"], api);
		expect(bad.code).toBe(2);
	});

	it("appends under a heading, reading the revision first, and shows the headings on a refusal (ADR 0027)", async () => {
		const calls: [string, unknown][] = [];
		const document = {
			path: "docs/guide.md",
			mount: "docs",
			title: "Guide",
			title_from: "heading",
			revision: `sha256:${"b".repeat(64)}`,
			size: 10,
			modified_at: "2026-12-06T10:00:00.000Z",
			id: null,
			status: null,
			type: null,
			owner: null,
			reviewed_at: null,
			review_state: null,
			superseded_by: null,
			frontmatter: null,
			frontmatter_source: null,
			body: "# Guide\n",
			diagnostics: [],
		};
		const project = { uid: "u", key: "ATL", name: "Atlas", path: "/home/dana/dev/atlas" };
		const heading = { line: 9, level: 2, text: "Setup", parents: ["Guide"] };
		const appended = {
			project,
			change: "updated",
			document,
			previous_revision: `sha256:${"a".repeat(64)}`,
			heading,
			line: 17,
		};
		let answer: Outcome<unknown> = { ok: true, value: appended, warnings: [] };
		const api: ShipfrApi = {
			...fakeApi({ ok: true, value: appended, warnings: [] }),
			showDoc: async (input) => {
				calls.push(["showDoc", input]);
				return {
					ok: true,
					value: { project, document, linked_documents: [], linked_issues: [] },
					warnings: [],
				} as never;
			},
			appendDoc: async (input) => {
				calls.push(["appendDoc", input]);
				return answer as never;
			},
		};
		const done = await run(
			["doc", "append", "docs/guide.md", "--heading", "## Setup", "--body-file", "-"],
			api,
			{ stdin: new TextEncoder().encode("Then run it.\n") },
		);
		expect(done.code).toBe(0);
		expect(done.stdout).toContain(
			"Appended to docs/guide.md under ## Setup (line 9), from line 17.",
		);
		await run(
			[
				"doc",
				"append",
				"docs/guide.md",
				"--heading",
				"Linux",
				"--heading-line",
				"13",
				"--body-file",
				"a.md",
				"--expected-revision",
				"sha256:abc",
				"--idempotency-key",
				"k-1",
			],
			api,
			{ files: { "a.md": new TextEncoder().encode("Or dnf.\n") } },
		);
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(calls).toStrictEqual([
			["showDoc", { scope, path: "docs/guide.md" }],
			[
				"appendDoc",
				{
					scope,
					path: "docs/guide.md",
					expected_revision: document.revision,
					heading: "## Setup",
					text: "Then run it.\n",
				},
			],
			[
				"appendDoc",
				{
					scope,
					path: "docs/guide.md",
					expected_revision: "sha256:abc",
					heading: "Linux",
					heading_line: 13,
					text: "Or dnf.\n",
					idempotency_key: "k-1",
				},
			],
		]);

		answer = {
			ok: false,
			error: {
				code: "invalid_input",
				message: 'docs/guide.md has 2 headings "linux" (lines 13, 20), so nothing was written.',
				hint: "Pick one with its line as `heading_line`.",
				details: {
					reason: "ambiguous_heading",
					candidates: [
						{ line: 13, level: 3, text: "Linux", parents: ["Guide", "Setup"] },
						{ line: 20, level: 2, text: "Linux", parents: ["Guide"] },
					],
				},
			},
		};
		const ambiguous = await run(
			[
				"doc",
				"append",
				"docs/guide.md",
				"--heading",
				"linux",
				"--body-file",
				"a.md",
				"--expected-revision",
				"sha256:abc",
			],
			api,
			{ files: { "a.md": new TextEncoder().encode("x\n") } },
		);
		expect(ambiguous.code).toBe(2);
		expect(ambiguous.stderr).toMatch(/line 13\s+### Linux\s+\(under Guide > Setup\)\n/);
		expect(ambiguous.stderr).toMatch(/line 20\s+## Linux\s+\(under Guide\)\n/);
		answer = {
			ok: false,
			error: {
				code: "not_found.heading",
				message: 'docs/guide.md has no heading "Install", so nothing was written.',
				details: { headings: [{ line: 5, level: 1, text: "Guide", parents: [] }] },
			},
		};
		const missing = await run(
			[
				"doc",
				"append",
				"docs/guide.md",
				"--heading",
				"Install",
				"--body-file",
				"a.md",
				"--expected-revision",
				"sha256:abc",
			],
			api,
			{ files: { "a.md": new TextEncoder().encode("x\n") } },
		);
		expect(missing.code).toBe(3);
		expect(missing.stderr).toMatch(/ {2}line 5\s+# Guide\n/);
		const bad = await run(
			[
				"doc",
				"append",
				"docs/guide.md",
				"--heading",
				"x",
				"--heading-line",
				"two",
				"--body-file",
				"-",
			],
			api,
		);
		expect(bad.code).toBe(2);
		const noHeading = await run(["doc", "append", "docs/guide.md", "--body-file", "-"], api);
		expect(noHeading.code).toBe(2);
	});

	it("sets and clears a lifecycle, records a review, and shows it in doc list and doc show (ADR 0027)", async () => {
		const calls: [string, unknown][] = [];
		const document = {
			path: "docs/spec.md",
			mount: "docs",
			title: "Search spec",
			title_from: "frontmatter",
			revision: `sha256:${"b".repeat(64)}`,
			size: 10,
			modified_at: "2026-12-03T10:00:00.000Z",
			id: null,
			status: "draft",
			type: "spec",
			owner: "ada",
			reviewed_at: "2026-12-05",
			review_state: "changed",
			superseded_by: "docs/spec-v2.md",
			frontmatter: { type: "spec", status: "draft", owner: "ada" },
			frontmatter_source: null,
			body: "Text.\n",
			diagnostics: [],
		};
		const project = { uid: "u", key: "ATL", name: "Atlas", path: "/home/dana/dev/atlas" };
		const written = { project, change: "updated", document, previous_revision: document.revision };
		const shown = { project, document, linked_documents: [], linked_issues: [] };
		const api: ShipfrApi = {
			...fakeApi({ ok: true, value: written, warnings: [] }),
			showDoc: async (input) => {
				calls.push(["showDoc", input]);
				return { ok: true, value: shown, warnings: [] } as never;
			},
			updateDoc: async (input) => {
				calls.push(["updateDoc", input]);
				return { ok: true, value: written, warnings: [] } as never;
			},
		};
		const set = await run(
			[
				"doc",
				"update",
				"docs/spec.md",
				"--type",
				"spec",
				"--owner",
				"ada",
				"--superseded-by",
				"docs/spec-v2.md",
				"--clear",
				"review",
				"--expected-revision",
				"sha256:abc",
			],
			api,
		);
		expect(set.code).toBe(0);
		expect(set.stdout).toMatch(/Type\s+spec/);
		expect(set.stdout).toMatch(/Owner\s+ada/);
		const cleared = await run(
			[
				"doc",
				"update",
				"docs/spec.md",
				"--clear",
				"type",
				"--clear",
				"owner",
				"--expected-revision",
				"sha256:abc",
			],
			api,
		);
		expect(cleared.code).toBe(0);
		const reviewed = await run(["doc", "review", "docs/spec.md", "--idempotency-key", "k-r"], api, {
			tty: true,
			stdinTTY: true,
			readLine: async () => "yes",
		});
		expect(reviewed.code).toBe(0);
		const json = await run(
			["doc", "review", "docs/spec.md", "--expected-revision", "sha256:abc", "--json"],
			api,
		);
		expect(JSON.parse(json.stdout).command).toBe("doc.review");
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(calls).toStrictEqual([
			[
				"updateDoc",
				{
					scope,
					path: "docs/spec.md",
					expected_revision: "sha256:abc",
					type: "spec",
					owner: "ada",
					superseded_by: "docs/spec-v2.md",
					review: false,
				},
			],
			[
				"updateDoc",
				{ scope, path: "docs/spec.md", expected_revision: "sha256:abc", type: null, owner: null },
			],
			["showDoc", { scope, path: "docs/spec.md" }],
			[
				"updateDoc",
				{
					scope,
					path: "docs/spec.md",
					expected_revision: document.revision,
					review: true,
					idempotency_key: "k-r",
				},
			],
			["updateDoc", { scope, path: "docs/spec.md", expected_revision: "sha256:abc", review: true }],
		]);
		const show = await run(["doc", "show", "docs/spec.md"], api);
		expect(show.stdout).toMatch(/Type\s+spec\n/);
		expect(show.stdout).toMatch(/Status\s+draft\n/);
		expect(show.stdout).toMatch(/Owner\s+ada\n/);
		expect(show.stdout).toMatch(/Reviewed\s+2026-12-05, changed since review\n/);
		expect(show.stdout).toMatch(/Superseded by\s+docs\/spec-v2\.md\n/);
		const listed = await run(
			["doc", "list"],
			fakeApi({
				ok: true,
				value: {
					...LIST,
					documents: [LIST.documents[0], { ...LIST.documents[1], ...document, mount: "docs" }],
				},
				warnings: [],
			}),
		);
		expect(listed.stdout).toMatch(/PATH\s+TYPE\s+STATUS\s+OWNER\s+REVIEWED\s+TITLE/);
		expect(listed.stdout).toMatch(
			/docs\/spec\.md\s+spec\s+draft\s+ada\s+2026-12-05, changed since review\s+Search spec/,
		);
		const bad = await run(["doc", "update", "docs/a.md", "--owner", "x", "--clear", "owner"], api);
		expect(bad.code).toBe(2);
	});

	it("lists mounts, documents by path and skipped files", async () => {
		const listed = await run(["doc", "list"], fakeApi({ ok: true, value: LIST, warnings: [] }));
		expect(listed.code).toBe(0);
		expect(listed.stdout).toContain("docs  docs  2 documents");
		expect(listed.stdout).toContain("gone  gone  missing");
		expect(listed.stdout).toMatch(/docs\/api\/http\.md\s+HTTP API\n/);
		expect(listed.stdout).toMatch(/docs\/guide\.md\s+The guide\n/);
		// The limit as set, never a fixed size (ADR 0033).
		expect(listed.stdout).toMatch(/docs\/big\.md\s+larger than document_bytes \(4,096 bytes\)/);
		const empty = await run(
			["doc", "list"],
			fakeApi({
				ok: true,
				value: { ...LIST, mounts: [], documents: [], skipped: [] },
				warnings: [],
			}),
		);
		expect(empty.stdout).toContain("Nothing is mounted");
		expect(listed.stdout).not.toContain("--cursor");
		const paged = await run(
			["doc", "list", "--limit", "2"],
			fakeApi({ ok: true, value: { ...LIST, total: 5, next_cursor: "eyJvIjoyfQ" }, warnings: [] }),
		);
		expect(paged.stdout).toContain(
			"2 shown. For the next page, run the same command with --cursor eyJvIjoyfQ\n",
		);
	});

	it("prints a doc list envelope with --json", async () => {
		const listed = await run(
			["doc", "list", "--json"],
			fakeApi({ ok: true, value: LIST, warnings: [] }),
		);
		expect(JSON.parse(listed.stdout)).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "doc.list",
			data: LIST,
			meta: { warnings: [] },
		});
	});

	it("shows a document's title and body", async () => {
		const shown = await run(
			["doc", "show", "docs/guide.md"],
			fakeApi({
				ok: true,
				value: {
					project: ATLAS,
					document: {
						...LIST.documents[1],
						frontmatter: { title: "The guide" },
						body: "Read me.\n",
						diagnostics: [],
					},
					linked_documents: [],
					linked_issues: [],
				},
				warnings: [],
			}),
		);
		expect(shown.code).toBe(0);
		expect(shown.stdout).toMatch(/^The guide\n/);
		expect(shown.stdout).toContain("docs/guide.md  sha256:aaaaaaaaaaaa\n");
		expect(shown.stdout).toContain("Linked from    (none)\n");
		expect(shown.stdout).toContain("Linked issues  (none)\n");
		expect(shown.stdout).toContain("  Read me.\n");
	});

	it("shows the documents that link to a document (SHIP-330.1)", async () => {
		const shown = await run(
			["doc", "show", "docs/guide.md"],
			fakeApi({
				ok: true,
				value: {
					project: ATLAS,
					document: { ...LIST.documents[1], frontmatter: null, body: "", diagnostics: [] },
					linked_documents: [
						{ path: "docs/index.md", mount: "docs", title: "Atlas docs" },
						{ path: "docs/setup/install.md", mount: "docs", title: "Install" },
					],
					linked_issues: [],
				},
				warnings: [],
			}),
		);
		expect(shown.stdout).toContain(
			"Linked from    docs/index.md  Atlas docs\n               docs/setup/install.md  Install\n",
		);
	});

	it("shows the issues that link to a document, and an issue's documents with the ones that don't resolve (SHIP-13.4)", async () => {
		const shown = await run(
			["doc", "show", "docs/guide.md"],
			fakeApi({
				ok: true,
				value: {
					project: ATLAS,
					document: {
						...LIST.documents[1],
						frontmatter: null,
						body: "",
						diagnostics: [],
					},
					linked_documents: [],
					linked_issues: [
						{
							uid: null,
							id: "ATL-42",
							title: "Add email sign-in",
							status: "in_progress",
							file: ".shipfr/issues/ATL-42-add-email-sign-in.md",
						},
						{
							uid: null,
							id: "ATL-43",
							title: "Reset password",
							status: "todo",
							file: ".shipfr/issues/ATL-43-reset-password.md",
						},
					],
				},
				warnings: [],
			}),
		);
		expect(shown.stdout).toContain(
			"Linked issues  ATL-42  Add email sign-in  (In Progress)\n               ATL-43  Reset password  (To Do)\n",
		);
	});

	it("exits 3 for a refused document, with the reason in the envelope", async () => {
		const refused = await run(
			["doc", "show", "../secret.md", "--json"],
			fakeApi({
				ok: false,
				error: {
					code: "not_found.document",
					message: "no",
					hint: "h",
					details: { path: "../secret.md", reason: "path_form" },
				},
			}),
		);
		expect(refused.code).toBe(3);
		expect(JSON.parse(refused.stdout)).toMatchObject({
			ok: false,
			command: "doc.show",
			error: {
				code: "not_found.document",
				category: "not_found",
				details: { reason: "path_form" },
			},
		});
	});

	it("lists broken and ambiguous links by file and line, with why (SHIP-330.3)", async () => {
		const link = {
			source: "document",
			issue: null,
			state: "unresolved",
			path: null,
			listed_path: null,
			candidates: [],
		} as const;
		const value = {
			project: ATLAS,
			links: [
				{
					...link,
					file: "docs/a.md",
					line: 3,
					form: "relative",
					target: "docs/gone.md",
					reason: "missing",
				},
				{
					...link,
					file: "docs/a.md",
					line: 5,
					form: "relative",
					target: "docs/readme.md",
					reason: "case_mismatch",
					listed_path: "docs/README.md",
				},
				{
					...link,
					file: "docs/a.md",
					line: 7,
					form: "relative",
					target: "docs/big.md",
					reason: "too_large",
				},
				{
					...link,
					file: ".shipfr/issues/ATL-1-x.md",
					source: "issue",
					issue: "ATL-1",
					line: 9,
					form: "wiki",
					target: "guide",
					state: "ambiguous",
					reason: null,
					candidates: ["docs/guide.md", "docs/old/guide.md"],
				},
			],
			checked: { documents: 4, issues: 1, links: 8, unresolved: 3, ambiguous: 1 },
			total: 4,
			next_cursor: null,
		} as const;
		const shown = await run(
			["doc", "links", "--problems"],
			fakeApi({ ok: true, value, warnings: [] }),
		);
		expect(shown.code).toBe(0);
		expect(shown.stdout).toMatch(/docs\/a\.md:3\s+docs\/gone\.md\s+no such document/);
		expect(shown.stdout).toMatch(
			/docs\/a\.md:5\s+docs\/readme\.md\s+differs only in case from docs\/README\.md/,
		);
		expect(shown.stdout).toMatch(
			/docs\/a\.md:7\s+docs\/big\.md\s+larger than document_bytes, the size limit/,
		);
		expect(shown.stdout).toMatch(
			/\.shipfr\/issues\/ATL-1-x\.md:9\s+\[\[guide\]\]\s+ambiguous: docs\/guide\.md, docs\/old\/guide\.md\s+ATL-1/,
		);
		expect(shown.stdout).toContain("8 links in 4 documents and 1 issue: 3 broken, 1 ambiguous.");
		const none = await run(
			["doc", "links"],
			fakeApi({
				ok: true,
				value: { ...value, links: [], checked: { ...value.checked, unresolved: 0, ambiguous: 0 } },
				warnings: [],
			}),
		);
		expect(none.stdout).toContain("8 links in 4 documents and 1 issue: none broken or ambiguous.");
		const json = await run(["doc", "links", "--json"], fakeApi({ ok: true, value, warnings: [] }));
		expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, command: "doc.links", data: value });
		expect(shown.stdout).not.toContain("For the next page");
		const paged = await run(
			["doc", "links", "--problems", "--limit", "2"],
			fakeApi({
				ok: true,
				value: { ...value, links: value.links.slice(0, 2), next_cursor: "c2" },
				warnings: [],
			}),
		);
		expect(paged.stdout).toContain(
			"2 shown. For the next page, run the same command with --cursor c2",
		);
		const badLimit = await run(["doc", "links", "--limit", "x", "--json"], fakeApi(null as never));
		expect(badLimit.code).toBe(2);
		expect(JSON.parse(badLimit.stdout)).toMatchObject({
			ok: false,
			command: "doc.links",
			error: { code: "invalid_input" },
		});
	});

	it("says what mount and unmount changed", async () => {
		const result = {
			project: ATLAS,
			change: "mounted",
			mount: { key: "docs", path: "docs", exclude: ["drafts"], landing: null },
			previous_revision: REV,
			revision: `sha256:${"b".repeat(64)}`,
		} as const;
		const mounted = await run(
			["doc", "mount", "docs"],
			fakeApi({ ok: true, value: result, warnings: [] }),
		);
		expect(mounted.stdout).toContain("Mounted docs as `docs` in .shipfr/project.md.");
		expect(mounted.stdout).toContain("drafts");
		const unmounted = await run(
			["doc", "unmount", "docs"],
			fakeApi({ ok: true, value: { ...result, change: "unmounted" }, warnings: [] }),
		);
		expect(unmounted.stdout).toContain("docs is untouched");
		const conflict = await run(
			["doc", "mount", "docs"],
			fakeApi({ ok: false, error: { code: "conflict.mount_exists", message: "no" } }),
		);
		expect(conflict.code).toBe(4);
	});
});

describe("shipfr issue ready", () => {
	const PROJECT = {
		uid: "019b3fa1-2ce8-7000-8000-000000000001",
		key: "ATL",
		name: "Atlas",
		path: "/home/dana/dev/atlas",
		state: "ok" as const,
	};
	const READY: ReadyList = {
		project: PROJECT,
		issues: [
			{
				uid: "019b3fa1-2ce8-7000-8000-000000000046",
				id: "ATL-46",
				title: "Open a shared trip in the web app",
				status: "todo",
				status_label: "To Do",
				priority: "high",
				labels: ["web"],
				criteria_progress: {
					acceptance_criteria: { checked: 0, total: 2 },
					definition_of_done: { checked: 0, total: 0 },
				},
				revision: `sha256:${"a".repeat(64)}`,
				prerequisites: 1,
			},
			{
				uid: "019b3fa1-2ce8-7000-8000-000000000003",
				id: "ATL-3",
				title: "Write the import guide",
				status: "todo",
				status_label: "To Do",
				priority: null,
				labels: [],
				criteria_progress: null,
				revision: `sha256:${"b".repeat(64)}`,
				prerequisites: 0,
			},
		],
		ready: 2,
		excluded: { invalid: 1, state: 4, blocked: 0, waiting: 2, sub_issues: 1, claimed: 3 },
		next_cursor: null,
		states: SIMPLE_WORKFLOW.states,
	};

	function recording(outcome: Outcome<unknown>): { api: ShipfrApi; calls: unknown[] } {
		const calls: unknown[] = [];
		return {
			calls,
			api: {
				...fakeApi(outcome),
				readyIssues: async (input) => {
					calls.push(input);
					return outcome as never;
				},
			},
		};
	}

	it("sends the scope, limit and cursor", async () => {
		const { api, calls } = recording({ ok: true, value: READY, warnings: [] });
		await run(["issue", "ready"], api);
		await run(["issue", "ready", "--limit", "5", "--cursor", "abc", "--project", "ATL"], api);
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(calls).toStrictEqual([
			{ scope },
			{ scope: { ...scope, project: "ATL" }, limit: 5, cursor: "abc" },
		]);
		const bad = await run(["issue", "ready", "--limit", "x", "--json"], api);
		expect(bad.code).toBe(2);
		expect(JSON.parse(bad.stdout)).toMatchObject({
			command: "issue.ready",
			error: { code: "invalid_input" },
		});
		expect(calls).toHaveLength(2);
	});

	it("prints the ready issues in order, the count and what was left out", async () => {
		const shown = await run(["issue", "ready"], fakeApi({ ok: true, value: READY, warnings: [] }));
		expect(shown.code).toBe(0);
		expect(shown.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"ID      STATUS  PRIORITY  TITLE",
				"ATL-46  To Do   High      Open a shared trip in the web app",
				"ATL-3   To Do   -         Write the import guide",
				"",
				"2 ready. Left out: 1 invalid, 4 not in a ready state, 2 waiting on a prerequisite, 1 waiting on sub-issues, 3 claimed",
				"",
			].join("\n"),
		);
		const paged = await run(
			["issue", "ready", "--limit", "2"],
			fakeApi({ ok: true, value: { ...READY, ready: 5, next_cursor: "eyJrIjoxfQ" }, warnings: [] }),
		);
		expect(paged.stdout).toContain(
			"2 shown. For the next page, run the same command with --cursor eyJrIjoxfQ\n",
		);
	});

	it("says nothing is ready, with what was left out", async () => {
		const none = await run(
			["issue", "ready"],
			fakeApi({
				ok: true,
				value: {
					...READY,
					issues: [],
					ready: 0,
					excluded: { invalid: 0, state: 2, blocked: 1, waiting: 0, sub_issues: 0, claimed: 0 },
				},
				warnings: [],
			}),
		);
		expect(none.stdout).toContain(
			"Nothing is ready to start. Left out: 2 not in a ready state, 1 blocked.\n",
		);
	});

	it("prints the issue.ready envelope with --json, and a failure's exit code", async () => {
		const listed = await run(
			["issue", "ready", "--json"],
			fakeApi({ ok: true, value: READY, warnings: [] }),
		);
		expect(JSON.parse(listed.stdout)).toStrictEqual({
			schema_version: 1,
			ok: true,
			command: "issue.ready",
			data: READY,
			meta: { warnings: [] },
		});
		const invalid = await run(
			["issue", "ready", "--json"],
			fakeApi({
				ok: false,
				error: { code: "workflow.invalid", message: "The workflow is invalid." },
			}),
		);
		expect(invalid.code).toBe(5);
		expect(JSON.parse(invalid.stdout)).toMatchObject({
			ok: false,
			command: "issue.ready",
			error: { code: "workflow.invalid" },
		});
	});
});

describe("shipfr issue next (ADR 0013)", () => {
	const ROW = {
		uid: "019b3fa1-2ce8-7000-8000-000000000046",
		id: "ATL-46",
		title: "Open a shared trip in the web app",
		status: "todo",
		status_label: "To Do",
		priority: "high",
		labels: [],
		criteria_progress: null,
		revision: `sha256:${"a".repeat(64)}`,
		prerequisites: 0,
	} as const;
	const project = {
		uid: detail.uid,
		key: "ATL",
		name: "Atlas",
		path: detail.path,
		state: "ok",
	} as const;
	const CLAIM = {
		actor: "ship-cl",
		via: "cli",
		agent: null,
		session: null,
		generation: 1,
		epoch: 1,
		claimed_at: "2026-12-03T10:00:00.000Z",
		renewed_at: "2026-12-03T10:00:00.000Z",
		expires_at: "2026-12-03T10:30:00.000Z",
	};

	function recording(outcome: Outcome<unknown>): { api: ShipfrApi; calls: unknown[] } {
		const calls: unknown[] = [];
		return {
			calls,
			api: {
				...fakeApi(outcome),
				nextIssue: async (input) => {
					calls.push(input);
					return outcome as never;
				},
			},
		};
	}

	it("looks without a holder, and claims with the actor's holder, lease and key; next is the same command", async () => {
		const { api, calls } = recording({
			ok: true,
			value: { project, issue: ROW, claim: null },
			warnings: [],
		});
		expect((await run(["issue", "next"], api)).code).toBe(0);
		const viaAlias = await run(
			[
				"next",
				"--claim",
				"--for",
				"30m",
				"--actor",
				"ship-cl",
				"--idempotency-key",
				"k-1",
				"--json",
			],
			api,
		);
		expect(JSON.parse(viaAlias.stdout)).toMatchObject({ ok: true, command: "issue.next" });
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(calls).toStrictEqual([
			{ scope },
			{
				scope,
				claim: true,
				holder: { token: tokenOf("ship-cl"), actor: "ship-cl", via: "cli" },
				lease_minutes: 30,
				idempotency_key: "k-1",
			},
		]);
		const bad = await run(["next", "--claim", "--for", "soon"], api);
		expect(bad.code).toBe(2);
		expect(calls).toHaveLength(2);
	});

	it("prints the issue and the claim, and the status left as it was", async () => {
		const looked = await run(
			["issue", "next"],
			fakeApi({ ok: true, value: { project, issue: ROW, claim: null }, warnings: [] }),
		);
		expect(looked.stdout).toBe(
			[
				"ATL  Atlas  ~/dev/atlas",
				"",
				"Next: ATL-46  Open a shared trip in the web app",
				"Status    To Do",
				"Priority  High",
				`Revision  sha256:${"a".repeat(64)}`,
				"",
				"Claim it with `shipfr issue next --claim` (or `shipfr issue claim ATL-46`).",
				"",
			].join("\n"),
		);
		const claimed = await run(
			["next", "--claim"],
			fakeApi({ ok: true, value: { project, issue: ROW, claim: CLAIM }, warnings: [] }),
			{ env: { SHIPFR_ACTOR: "ship-cl" } },
		);
		expect(claimed.stdout).toContain("Claimed ATL-46  Open a shared trip in the web app\n");
		expect(claimed.stdout).toContain(
			"Claimed by  ship-cl (cli)\nUntil       2026-12-03 10:30 UTC (2026-12-03T10:30:00.000Z)\n",
		);
		expect(claimed.stdout).toContain("The status is unchanged");
	});

	it("exits 3 on ready.none, with the envelope and its counts", async () => {
		const none = await run(
			["next", "--claim", "--json"],
			fakeApi({
				ok: false,
				error: {
					code: "ready.none",
					message: "Nothing in ATL is ready to start.",
					details: {
						ready: 0,
						excluded: { invalid: 0, state: 2, blocked: 0, waiting: 0, sub_issues: 0, claimed: 1 },
					},
				},
			}),
			{ env: { SHIPFR_ACTOR: "ship-cl" } },
		);
		expect(none.code).toBe(3);
		expect(JSON.parse(none.stdout)).toMatchObject({
			ok: false,
			command: "issue.next",
			error: { code: "ready.none", category: "not_found", details: { excluded: { claimed: 1 } } },
		});
	});
});

describe("issue comment and issue comments (SHIP-300.4, ADR 0021)", () => {
	const project = {
		uid: detail.uid,
		key: "ATL",
		name: "Atlas",
		path: detail.path,
		state: "ok",
	} as const;
	const comment = (n: number, more: Partial<CommentView> = {}): CommentView => ({
		id: `ATL-1-c${n}`,
		uid: `019b3fa1-2ce8-7000-8000-0000000c000${n}`,
		file: `.shipfr/comments/ATL-1-c${n}.md`,
		actor: "dana",
		agent: null,
		via: "cli",
		session: null,
		created_at: `2026-12-05T03:0${n}:00Z`,
		reply_to: null,
		body: `Comment ${n}.\nSecond line.`,
		revision: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		diagnostics: [],
		...more,
	});
	const added: CommentAdd = {
		project,
		issue: { uid: "019b3fa1-2ce8-7000-8000-000000000041", id: "ATL-1" },
		comment: comment(1),
	};

	function recordingComments() {
		const inputs: unknown[] = [];
		const api = fakeApi({ ok: true, value: added, warnings: [] });
		api.addComment = async (input) => {
			inputs.push(input);
			return { ok: true, value: added, warnings: [] };
		};
		return { api, inputs };
	}

	it("takes the text from the argument, a file or standard input, attributed to the actor", async () => {
		const { api, inputs } = recordingComments();
		const env = { SHIPFR_ACTOR: "dana" };
		expect((await run(["issue", "comment", "ATL-1", "Looks good."], api, { env })).code).toBe(0);
		expect(
			(
				await run(
					["issue", "comment", "ATL-1", "--body-file", "c.md", "--idempotency-key", "k-1"],
					api,
					{
						env,
						files: { "c.md": new TextEncoder().encode("From a file.\n") },
					},
				)
			).code,
		).toBe(0);
		expect(
			(
				await run(["issue", "comment", "ATL-1", "--body-file", "-", "--actor", "lee"], api, {
					env,
					stdin: new TextEncoder().encode("From a pipe.\n"),
				})
			).code,
		).toBe(0);
		expect(inputs).toStrictEqual([
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-1",
				body: "Looks good.",
				author: { actor: "dana", via: "cli" },
			},
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-1",
				body: "From a file.\n",
				author: { actor: "dana", via: "cli" },
				idempotency_key: "k-1",
			},
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-1",
				body: "From a pipe.\n",
				author: { actor: "lee", via: "cli" },
			},
		]);
	});

	it.each([
		[
			["issue", "comment", "ATL-1", "Text", "--body-file", "c.md"],
			"Give the text or --body-file, not both.",
		],
		[["issue", "comment", "ATL-1"], "Give the comment's text as an argument"],
		[["issue", "comment", "ATL-1", "--body-file", "missing.md"], "Can't read the body"],
	])("refuses %j as a usage error, exit 2, without calling the API", async (argv, message) => {
		const { api, inputs } = recordingComments();
		const result = await run([...argv, "--json"], api, {
			env: { SHIPFR_ACTOR: "dana" },
			files: { "c.md": new TextEncoder().encode("x") },
		});
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "issue.comment",
			error: { code: "invalid_input" },
		});
		expect(JSON.parse(result.stdout).error.message).toContain(message);
		expect(inputs).toStrictEqual([]);
	});

	it("prints the comment added, and its envelope with --json", async () => {
		const { api } = recordingComments();
		const result = await run(["issue", "comment", "ATL-1", "Looks good."], api, {
			env: { SHIPFR_ACTOR: "dana" },
		});
		expect(result.stdout).toContain("Added ATL-1-c1 to ATL-1\n");
		expect(result.stdout).toContain("dana (cli)");
		expect(result.stdout).toContain(".shipfr/comments/ATL-1-c1.md");
		const json = await run(["issue", "comment", "ATL-1", "Looks good.", "--json"], api, {
			env: { SHIPFR_ACTOR: "dana" },
		});
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: true,
			command: "issue.comment",
			data: { comment: { id: "ATL-1-c1" } },
		});
	});

	it("lists comments oldest first with author and time, pages, and says when there are none", async () => {
		const list: CommentList = {
			project,
			issue: added.issue,
			comments: [
				comment(1),
				comment(2, {
					agent: "ship-cl",
					actor: "ship-cl",
					via: "mcp claude-code",
					reply_to: "ATL-1-c1",
				}),
			],
			total: 3,
			offset: 0,
			limit: 2,
		};
		const seen: unknown[] = [];
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		api.listComments = async (input) => {
			seen.push(input);
			return { ok: true, value: list, warnings: [] };
		};
		const result = await run(["issue", "comments", "ATL-1", "--limit", "2"], api);
		expect(seen).toStrictEqual([
			{ scope: { cwd: "/home/dana/dev/atlas" }, ref: "ATL-1", limit: 2 },
		]);
		expect(result.stdout).toBe(
			[
				"ATL-1  3 comments",
				"",
				"ATL-1-c1  dana (cli)  2026-12-05T03:01:00Z",
				"  Comment 1.",
				"  Second line.",
				"",
				"ATL-1-c2  ship-cl (ship-cl, mcp claude-code)  2026-12-05T03:02:00Z  (in reply to ATL-1-c1)",
				"  Comment 2.",
				"  Second line.",
				"",
				"1 to 2 of 3 shown; --offset 2 for more.",
				"",
			].join("\n"),
		);
		const none = fakeApi({ ok: true, value: { ...list, comments: [], total: 0 }, warnings: [] });
		expect((await run(["issue", "comments", "ATL-1"], none)).stdout).toBe(
			"ATL-1 has no comments.\n",
		);
		expect((await run(["issue", "comments", "ATL-1", "--limit", "x"], none)).code).toBe(2);
	});
});

describe("issue link and issue links (SHIP-331.1, ADR 0028)", () => {
	const project = {
		uid: detail.uid,
		key: "ATL",
		name: "Atlas",
		path: detail.path,
		state: "ok",
	} as const;
	const link = (n: number, more: Partial<GitLinkView> = {}): GitLinkView => ({
		id: `ATL-1-g${n}`,
		uid: `019b3fa1-2ce8-7000-8000-0000000d000${n}`,
		file: `.shipfr/git-links/ATL-1-g${n}.md`,
		kind: "pull_request",
		repository: "atlas",
		remote: "github.com/acme/atlas",
		branch: null,
		head: null,
		base: null,
		commit: null,
		subject: null,
		url: "https://github.com/acme/atlas/pull/812",
		number: 812,
		state: null,
		merge_commit: null,
		paths: [],
		paths_truncated: 0,
		removed: false,
		source: "told",
		actor: "dana",
		agent: null,
		via: "cli",
		session: null,
		created_at: `2026-12-06T03:0${n}:00Z`,
		note: null,
		revision: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		diagnostics: [],
		...more,
	});
	const added: GitLinkAdd = {
		project,
		issue: { uid: "019b3fa1-2ce8-7000-8000-000000000041", id: "ATL-1" },
		link: link(1),
		change: "added",
	};

	function recordingLinks() {
		const inputs: unknown[] = [];
		const api = fakeApi({ ok: true, value: added, warnings: [] });
		api.addGitLink = async (input) => {
			inputs.push(input);
			return { ok: true, value: added, warnings: [] };
		};
		return { api, inputs };
	}

	it("sends one kind with its target, repository, paths and note, attributed to the actor", async () => {
		const { api, inputs } = recordingLinks();
		const env = { SHIPFR_ACTOR: "dana" };
		const pr = ["issue", "link", "ATL-1", "--pr", "https://github.com/acme/atlas/pull/812"];
		expect((await run(pr, api, { env })).code).toBe(0);
		const branch = [
			"issue",
			"link",
			"ATL-1",
			"--branch",
			"atl-1",
			"--repo",
			"atlas",
			"--path",
			"src/a.ts",
			"--path",
			"src/b.ts",
			"--note",
			"Work in progress.",
		];
		expect((await run(branch, api, { env })).code).toBe(0);
		const commit = [
			"issue",
			"link",
			"ATL-1",
			"--commit",
			"3310adc",
			"--remote",
			"git@github.com:acme/atlas.git",
			"--body-file",
			"-",
			"--idempotency-key",
			"k-1",
			"--actor",
			"lee",
		];
		expect(
			(await run(commit, api, { env, stdin: new TextEncoder().encode("Squashed.\n") })).code,
		).toBe(0);
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(inputs).toStrictEqual([
			{
				scope,
				ref: "ATL-1",
				kind: "pull_request",
				url: "https://github.com/acme/atlas/pull/812",
				author: { actor: "dana", via: "cli" },
			},
			{
				scope,
				ref: "ATL-1",
				kind: "branch",
				branch: "atl-1",
				repository: "atlas",
				paths: ["src/a.ts", "src/b.ts"],
				note: "Work in progress.",
				author: { actor: "dana", via: "cli" },
			},
			{
				scope,
				ref: "ATL-1",
				kind: "commit",
				commit: "3310adc",
				remote: "git@github.com:acme/atlas.git",
				note: "Squashed.\n",
				author: { actor: "lee", via: "cli" },
				idempotency_key: "k-1",
			},
		]);
	});

	it("sends --checkout with its base and note, and no target, for the checkout to be read where it runs", async () => {
		const { api, inputs } = recordingLinks();
		const env = { SHIPFR_ACTOR: "dana" };
		expect((await run(["issue", "link", "ATL-1", "--checkout"], api, { env })).code).toBe(0);
		expect(
			(
				await run(
					[
						"issue",
						"link",
						"ATL-1",
						"--checkout",
						"--base",
						"main",
						"--repo",
						"atlas",
						"--note",
						"WIP",
					],
					api,
					{ env },
				)
			).code,
		).toBe(0);
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(inputs).toStrictEqual([
			{ scope, ref: "ATL-1", checkout: true, author: { actor: "dana", via: "cli" } },
			{
				scope,
				ref: "ATL-1",
				checkout: true,
				base: "main",
				repository: "atlas",
				note: "WIP",
				author: { actor: "dana", via: "cli" },
			},
		]);
	});

	it.each([
		[
			["issue", "link", "ATL-1"],
			"Give one of --branch <name>, --commit <sha>, --pr <url> or --checkout",
		],
		[["issue", "link", "ATL-1", "--branch", "a", "--commit", "abc1234"], "Give one of"],
		[["issue", "link", "ATL-1", "--checkout", "--branch", "a"], "Give one of"],
		[["issue", "link", "ATL-1", "--checkout", "--path", "a.ts"], "leave out --remote and --path"],
		[["issue", "link", "ATL-1", "--branch", "a", "--base", "main"], "--base goes with --checkout"],
		[["issue", "link", "ATL-1", "--branch", "a", "--note", "x", "--body-file", "n.md"], "not both"],
		[["issue", "link", "ATL-1", "--branch", "a", "--state", "merged"], "go with --pr"],
		[["issue", "link", "ATL-1", "--checkout", "--merge-commit", "abc1234"], "go with --pr"],
		[
			["issue", "link", "ATL-1", "--pr", "https://x.dev/p/1", "--state", "done"],
			"--state is one of",
		],
	])("refuses %j as a usage error, exit 2, without calling the API", async (argv, message) => {
		const { api, inputs } = recordingLinks();
		const result = await run([...argv, "--json"], api, {
			env: { SHIPFR_ACTOR: "dana" },
			files: { "n.md": new TextEncoder().encode("x") },
		});
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stdout)).toMatchObject({
			command: "issue.link",
			error: { code: "invalid_input" },
		});
		expect(JSON.parse(result.stdout).error.message).toContain(message);
		expect(inputs).toStrictEqual([]);
	});

	it("prints the link added, and its envelope with --json", async () => {
		const { api } = recordingLinks();
		const env = { SHIPFR_ACTOR: "dana" };
		const result = await run(["issue", "link", "ATL-1", "--pr", added.link.url ?? ""], api, {
			env,
		});
		expect(result.stdout).toContain(
			"Linked PR #812 https://github.com/acme/atlas/pull/812 to ATL-1  ATL-1-g1\n",
		);
		expect(result.stdout).toContain("atlas (github.com/acme/atlas)");
		expect(result.stdout).toContain(".shipfr/git-links/ATL-1-g1.md");
		const json = await run(["issue", "link", "ATL-1", "--branch", "x", "--json"], api, { env });
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: true,
			command: "issue.link",
			data: { link: { id: "ATL-1-g1" } },
		});
	});

	it("lists the current links, or every record with --history, and says when there are none", async () => {
		const list: GitLinkList = {
			project,
			issue: added.issue,
			current: [
				link(2, { state: "merged" }),
				link(3, {
					kind: "branch",
					url: null,
					number: null,
					branch: "atl-1",
					paths: ["src/a.ts"],
					note: "Rebased.",
				}),
			],
			records: [link(1), link(2, { state: "merged" })],
			derived: [],
		};
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		expect((await run(["issue", "links", "ATL-1"], api)).stdout).toBe(
			[
				"ATL-1  2 Git links  (a branch is not proof of merge)",
				"  ATL-1-g2  PR #812 https://github.com/acme/atlas/pull/812  merged (told)  told by dana (cli)",
				"  ATL-1-g3  branch atl-1  atlas (github.com/acme/atlas)  told by dana (cli)",
				"    1 changed path: src/a.ts",
				"    Rebased.",
				"",
			].join("\n"),
		);
		const history = (await run(["issue", "links", "ATL-1", "--history"], api)).stdout;
		expect(history).toContain("2 Git link records");
		expect(history).toContain(
			"ATL-1-g1  PR #812 https://github.com/acme/atlas/pull/812  state not told",
		);
		const none = fakeApi({ ok: true, value: { ...list, current: [], records: [] }, warnings: [] });
		expect((await run(["issue", "links", "ATL-1"], none)).stdout).toBe("ATL-1 has no Git links.\n");
	});

	it("sends --state and --merge-commit with --pr, and issue unlink as a removal by link ID (SHIP-331.3)", async () => {
		const { api, inputs } = recordingLinks();
		const env = { SHIPFR_ACTOR: "dana" };
		const url = "https://github.com/acme/atlas/pull/812";
		const told = ["issue", "link", "ATL-1", "--pr", url, "--state", "open"];
		expect((await run(told, api, { env })).code).toBe(0);
		const merged = ["issue", "link", "ATL-1", "--pr", url, "--merge-commit", "3310adc9e1f0"];
		expect((await run(merged, api, { env })).code).toBe(0);
		const unlink = [
			"issue",
			"unlink",
			"ATL-1",
			"ATL-1-g2",
			"--note",
			"Wrong PR.",
			"--actor",
			"lee",
		];
		expect((await run(unlink, api, { env })).code).toBe(0);
		const scope = { cwd: "/home/dana/dev/atlas" };
		expect(inputs).toStrictEqual([
			{
				scope,
				ref: "ATL-1",
				kind: "pull_request",
				url,
				state: "open",
				author: { actor: "dana", via: "cli" },
			},
			{
				scope,
				ref: "ATL-1",
				kind: "pull_request",
				url,
				merge_commit: "3310adc9e1f0",
				author: { actor: "dana", via: "cli" },
			},
			{
				scope,
				ref: "ATL-1",
				link: "ATL-1-g2",
				removed: true,
				note: "Wrong PR.",
				author: { actor: "lee", via: "cli" },
			},
		]);
		const missing = await run(["issue", "unlink", "ATL-1", "--json"], api, { env });
		expect(missing.code).toBe(2);
	});

	it.each([
		[
			"changed" as const,
			{ state: "merged" as const, merge_commit: "3310adc9e1f0" },
			"Changed PR #812 https://github.com/acme/atlas/pull/812 on ATL-1  ATL-1-g1\n",
		],
		[
			"removed" as const,
			{ removed: true },
			"Removed PR #812 https://github.com/acme/atlas/pull/812 from ATL-1  ATL-1-g1\n",
		],
		[
			"unchanged" as const,
			{ state: "open" as const },
			"Unchanged PR #812 https://github.com/acme/atlas/pull/812 on ATL-1: it says this already, nothing written  ATL-1-g1\n",
		],
	])("words a %s link", async (change, more, heading) => {
		const value: GitLinkAdd = { ...added, link: link(1, more), change };
		const api = fakeApi({ ok: true, value, warnings: [] });
		const result = await run(["issue", "unlink", "ATL-1", "ATL-1-g1"], api, {
			env: { SHIPFR_ACTOR: "dana" },
		});
		expect(result.stdout.startsWith(heading)).toBe(true);
		if (change === "changed") {
			expect(result.stdout).toContain("State         merged (told)");
			expect(result.stdout).toContain("Merge commit  3310adc9e1f0");
		}
	});

	it("shows each current link's proof and the links executions name, never a branch as merged (SHIP-331.3)", async () => {
		const list: GitLinkList = {
			project,
			issue: added.issue,
			current: [
				link(2, {
					state: "merged",
					merge_commit: "3310adc9e1f0",
					proof: "merged (told by dana); merge commit 3310adc9e1f0 is in local main",
				}),
				link(3, {
					kind: "branch",
					url: null,
					number: null,
					branch: "merged-atl-1",
					head: "4f2c9e1d0a7b",
					proof: "head 4f2c9e1d0a7b is present locally, not in main",
				}),
			],
			records: [link(2), link(3)],
			derived: [
				{
					execution: "ATL-1-e2",
					entry: "Submitted",
					at: "2026-12-06T04:00:00Z",
					branch: "atl-1",
					revision: "9d8c7b6a5f4e3d2c",
					local: null,
					proof: "revision 9d8c7b6a5f4e is not found locally",
				},
			],
		};
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		expect((await run(["issue", "links", "ATL-1"], api)).stdout).toBe(
			[
				"ATL-1  2 Git links  (a branch is not proof of merge)",
				"  ATL-1-g2  PR #812 https://github.com/acme/atlas/pull/812  merged (told by dana); merge commit 3310adc9e1f0 is in local main  told by dana (cli)",
				"  ATL-1-g3  branch merged-atl-1 at 4f2c9e1d0a7b  atlas (github.com/acme/atlas)  head 4f2c9e1d0a7b is present locally, not in main  told by dana (cli)",
				"  From executions (derived, not records)",
				"  ATL-1-e2  Submitted  branch atl-1  revision 9d8c7b6a5f4e is not found locally  2026-12-06T04:00:00Z",
				"",
			].join("\n"),
		);
	});
});

describe("export bundle (SHIP-315.1)", () => {
	const ok = <T>(value: T): Outcome<T> => ({ ok: true, value, warnings: [] });
	const exported: BundleExport = {
		project: {
			uid: "019b3fa1-2ce8-7000-8000-000000000001",
			key: "ATL",
			name: "Atlas",
			path: "/home/dana/dev/atlas",
		},
		bundle:
			'{"shipfr_import":1,"source":{"name":"atl"}}\n{"kind":"issue","id":"ATL-1","title":"T","status":"todo"}\n',
		revision: `sha256:${"ab".repeat(32)}`,
		bytes: 103,
		lines: 2,
		counts: [
			{ kind: "issue", records: 1 },
			{ kind: "milestone", records: 0 },
			{ kind: "document", records: 0 },
			{ kind: "person", records: 0 },
			{ kind: "comment", records: 0 },
			{ kind: "attachment", records: 0 },
		],
		not_held: [
			{
				item: "uid",
				message: "Records are named by their readable IDs.",
				records: 1,
				examples: ["ATL-1"],
			},
		],
	};

	it("prints the bundle alone on stdout and the summary on stderr", async () => {
		const result = await run(["export", "bundle"], fakeApi(ok(exported)));
		expect(result.code).toBe(0);
		expect(result.stdout).toBe(exported.bundle);
		expect(result.stderr).toContain("Exported ATL  Atlas to standard output: 1 issue.");
		expect(result.stderr).toContain("uid  1 record  ATL-1");
		expect(result.stderr).toContain("Nothing in the project was written.");
	});

	it("writes the file with --output and reports it, with --json as data without the text", async () => {
		const written = new Map<string, Uint8Array>();
		const text = await run(["export", "bundle", "--output", "b.jsonl"], fakeApi(ok(exported)), {
			written,
		});
		expect(text.code).toBe(0);
		expect(new TextDecoder().decode(written.get("b.jsonl"))).toBe(exported.bundle);
		expect(text.stdout).toContain("Exported ATL  Atlas to ~/dev/atlas/b.jsonl: 1 issue.");
		expect(text.stdout).toContain("Check it: shipfr import check ~/dev/atlas/b.jsonl");

		const json = await run(
			["export", "bundle", "--output", "b.jsonl", "--json"],
			fakeApi(ok(exported)),
		);
		expect(json.code).toBe(0);
		const envelope = JSON.parse(json.stdout);
		expect(envelope.command).toBe("export.bundle");
		expect(envelope.data.output).toBe("/home/dana/dev/atlas/b.jsonl");
		expect(envelope.data.bundle).toBeUndefined();
		expect(envelope.data.revision).toBe(exported.revision);
	});

	it("refuses --json without --output, and reports a file it can't write", async () => {
		const usage = await run(["export", "bundle", "--json"], fakeApi(ok(exported)));
		expect(usage.code).toBe(2);
		expect(JSON.parse(usage.stdout).error.code).toBe("invalid_input");

		const failed = await run(
			["export", "bundle", "--output", "nope/b.jsonl"],
			fakeApi(ok(exported)),
		);
		expect(failed.code).toBe(6);
		expect(failed.stdout).toBe("");
		expect(failed.stderr).toContain("nope/b.jsonl can't be written: ENOENT");
	});
});

describe("export archive (SHIP-315.2)", () => {
	const unused: Outcome<unknown> = {
		ok: false,
		error: { code: "internal", message: "export archive never calls the API." },
	};
	const exported: ArchiveExport = {
		project: {
			uid: "019b3fa1-2ce8-7000-8000-000000000001",
			key: "ATL",
			name: "Atlas",
			path: "/home/dana/dev/atlas",
		},
		output: "/home/dana/out/atlas.zip",
		bytes: 4023,
		revision: `sha256:${"cd".repeat(32)}`,
		root: "atlas",
		counts: [
			{ role: "descriptor", files: 1 },
			{ role: "issue", files: 2 },
			{ role: "milestone", files: 0 },
			{ role: "workflow", files: 0 },
			{ role: "comment", files: 0 },
			{ role: "execution", files: 0 },
			{ role: "import", files: 0 },
			{ role: "document", files: 1 },
			{ role: "image", files: 1 },
			{ role: "other", files: 0 },
		],
		file_bytes: 2201,
		skipped: [
			{ path: "docs/out.md", reason: "symlink" },
			{ path: "assets/big.bin", reason: "too_large", limit: "asset_bytes", max: 1024 },
			{ path: "assets/old.bin", reason: "too_large" },
		],
		left_out: ["claims", "search_index"],
	};

	it("passes the scope and --output to the in-process writer, and prints what it wrote", async () => {
		const asked: ExportArchiveInput[] = [];
		const result = await run(
			["export", "archive", "--output", "../out/atlas.zip"],
			fakeApi(unused),
			{
				archive: async (input) => {
					asked.push(input);
					return { ok: true, value: exported, warnings: [] };
				},
			},
		);
		expect(result.code).toBe(0);
		expect(asked).toEqual([{ scope: { cwd: "/home/dana/dev/atlas" }, output: "../out/atlas.zip" }]);
		expect(result.stdout).toContain(
			"Exported ATL  Atlas to ~/out/atlas.zip: 2 issues, 1 document, 1 image.",
		);
		expect(result.stdout).toContain(
			"Archive  ~/out/atlas.zip  4023 bytes  5 files of 2201 bytes  sha256:cdcdcdcdcdcd",
		);
		expect(result.stdout).toMatch(/docs\/out\.md\s+a symbolic link, not followed/);
		// A file over a limit names it and its value (ADR 0033); one without them says only the limit.
		expect(result.stdout).toMatch(/assets\/big\.bin\s+larger than asset_bytes \(1,024 bytes\)/);
		expect(result.stdout).toMatch(/assets\/old\.bin\s+larger than the size limit\n/);
		expect(result.stdout).toContain("unzip atlas.zip && cd atlas && shipfr project add");
	});

	it("reports as data with --json, and fails with the writer's error and exit code", async () => {
		const json = await run(["export", "archive", "--json", "--project", "ATL"], fakeApi(unused), {
			archive: async () => ({ ok: true, value: exported, warnings: [] }),
		});
		expect(json.code).toBe(0);
		const envelope = JSON.parse(json.stdout);
		expect(envelope.command).toBe("export.archive");
		expect(envelope.data).toEqual(exported);

		const exists = await run(["export", "archive", "--json"], fakeApi(unused), {
			archive: async () => ({
				ok: false,
				error: {
					code: "export.exists",
					message: "/home/dana/dev/atlas/atlas.zip already exists.",
					details: { path: "/home/dana/dev/atlas/atlas.zip" },
				},
			}),
		});
		expect(exists.code).toBe(4);
		expect(JSON.parse(exists.stdout)).toMatchObject({
			ok: false,
			command: "export.archive",
			error: { code: "export.exists" },
		});

		const changed = await run(["export", "archive"], fakeApi(unused), {
			archive: async () => ({
				ok: false,
				error: { code: "export.changed", message: "A file changed while exporting." },
			}),
		});
		expect(changed.code).toBe(4);
		expect(changed.stderr).toContain("A file changed while exporting.");
	});
});

describe("issue approve, request-changes, plan and reviews (ADR 0026, SHIP-329.2)", () => {
	const project = {
		uid: detail.uid,
		key: "ATL",
		name: "Atlas",
		path: detail.path,
		state: "ok",
	} as const;
	const issue = { uid: "019b3fa1-2ce8-7000-8000-000000000041", id: "ATL-1" };
	const PLAN = `sha256:${"a".repeat(64)}`;
	const OLD = `sha256:${"b".repeat(64)}`;
	const review = (n: number, more: Partial<ReviewView> = {}): ReviewView => ({
		id: `ATL-1-r${n}`,
		uid: `019b3fa1-2ce8-7000-8000-0000000b000${n}`,
		file: `.shipfr/reviews/ATL-1-r${n}.md`,
		decision: "approved",
		plan_revision: PLAN,
		reason: null,
		move: null,
		refused: null,
		actor: "dana",
		agent: null,
		via: "terminal",
		session: null,
		created_at: `2026-12-05T03:0${n}:00Z`,
		standing: "verified",
		unverified: null,
		body: "1. Do it.",
		revision: `sha256:${"c".repeat(64)}`,
		diagnostics: [],
		...more,
	});
	const list: ReviewList = {
		project,
		issue,
		plan: { revision: PLAN, section: "Plan", line: 9 },
		plan_text: "1. Do it.\n2. Test it.",
		state: "stale",
		reviews: [
			review(1, { plan_revision: OLD, standing: "stale", body: "1. Do it." }),
			review(2, {
				decision: "changes_requested",
				reason: "Say how.",
				standing: "unverified",
				unverified: "no_seal",
			}),
		],
		diff: {
			review: "ATL-1-r1",
			from_revision: OLD,
			to_revision: PLAN,
			lines: [
				{ op: " ", text: "1. Do it." },
				{ op: "+", text: "2. Test it." },
			],
		},
	};
	const added: ReviewAdd = { project, issue, review: review(3), state: "approved" };

	function recordingReviews(answer: ReviewList = list) {
		const inputs: ReviewPlanInput[] = [];
		const api = fakeApi({ ok: true, value: answer, warnings: [] });
		api.reviewPlan = async (input) => {
			inputs.push(input);
			return { ok: true, value: added, warnings: [] };
		};
		return { api, inputs };
	}
	const terminal = (answer: string | null) => ({
		tty: true,
		stdinTTY: true,
		readLine: async () => answer,
		env: { SHIPFR_ACTOR: "dana" },
	});

	it("is refused with review.person_required without a terminal or with --json, and nothing is sent", async () => {
		const { api, inputs } = recordingReviews();
		const piped = await run(["issue", "approve", "ATL-1"], api, {
			env: { SHIPFR_ACTOR: "dana" },
			readLine: async () => "yes",
		});
		expect(piped.code).toBe(5);
		expect(piped.stderr).toContain("needs a terminal");
		const json = await run(["issue", "approve", "ATL-1", "--json"], api, terminal("yes"));
		expect(json.code).toBe(5);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: false,
			command: "issue.approve",
			error: { code: "review.person_required", details: { reason: "json" } },
		});
		const half = await run(["issue", "request-changes", "ATL-1", "--reason", "No."], api, {
			...terminal("yes"),
			stdinTTY: false,
		});
		expect(half.stderr).toContain("review.person_required");
		expect(inputs).toStrictEqual([]);
	});

	it("shows the plan, its revision and the change since approval, and sends that revision once yes is typed", async () => {
		const { api, inputs } = recordingReviews();
		const approved = await run(["issue", "approve", "ATL-1"], api, terminal("yes"));
		expect(approved.code).toBe(0);
		expect(approved.stdout).toContain("Plan of ATL-1");
		expect(approved.stdout).toContain(PLAN);
		expect(approved.stdout).toContain("2. Test it.");
		expect(approved.stdout).toContain("+ 2. Test it.");
		expect(approved.stdout).toContain("Type yes to confirm");
		expect(approved.stdout).toContain("Approved the plan of ATL-1");
		const asked = await run(
			["issue", "request-changes", "ATL-1", "--reason", " Say how. ", "--idempotency-key", "k-1"],
			api,
			terminal("y"),
		);
		expect(asked.code).toBe(0);
		expect(inputs).toStrictEqual([
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-1",
				decision: "approved",
				plan_revision: PLAN,
				author: { actor: "dana", via: "terminal" },
			},
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-1",
				decision: "changes_requested",
				plan_revision: PLAN,
				reason: "Say how.",
				author: { actor: "dana", via: "terminal" },
				idempotency_key: "k-1",
			},
		]);
	});

	it("writes nothing when the person doesn't type yes, or there is no plan", async () => {
		const { api, inputs } = recordingReviews();
		for (const answer of ["no", "", null]) {
			const declined = await run(["issue", "approve", "ATL-1"], api, terminal(answer));
			expect(declined.code).toBe(2);
			expect(declined.stderr).toContain("Not confirmed, so nothing was written.");
		}
		const none = recordingReviews({ ...list, plan: null, plan_text: null, state: "no_plan" });
		const empty = await run(["issue", "approve", "ATL-1"], none.api, terminal("yes"));
		expect(empty.code).toBe(2);
		expect(empty.stderr).toContain("ATL-1 has no plan to review.");
		expect([...inputs, ...none.inputs]).toStrictEqual([]);
	});

	it("passes a stale plan's refusal on as a conflict", async () => {
		const { api } = recordingReviews();
		api.reviewPlan = async () => ({
			ok: false,
			error: {
				code: "conflict.stale_revision",
				message: "The plan of ATL-1 changed since it was shown. Nothing was written.",
				details: { field: "plan", current_revision: OLD },
			},
		});
		const stale = await run(["issue", "approve", "ATL-1"], api, terminal("yes"));
		expect(stale.code).toBe(4);
		expect(stale.stderr).toContain("changed since it was shown");
	});

	it("prints the plan, the diff since approval, and each review with its standing", async () => {
		const { api } = recordingReviews();
		const plan = await run(["issue", "plan", "ATL-1"], api);
		expect(plan.code).toBe(0);
		expect(plan.stdout).toContain(PLAN);
		expect(plan.stdout).toContain("Stale: the plan changed since it was reviewed");
		// Indented, so a line of the plan never reads as one of ShipFR's.
		expect(plan.stdout).toContain("\n\n  1. Do it.\n  2. Test it.\n");
		const diff = await run(["issue", "plan", "ATL-1", "--diff"], api);
		expect(diff.stdout).toContain(
			"Since ATL-1-r1 approved sha256:bbbbbbbbbbbb, now sha256:aaaaaaaaaaaa:",
		);
		expect(diff.stdout).toContain("+ 2. Test it.");
		expect(diff.stdout).not.toContain("\n1. Do it.\n2. Test it.");
		const reviews = await run(["issue", "reviews", "ATL-1"], api);
		expect(reviews.stdout).toContain("ATL-1-r1  approved  stale  dana (terminal)");
		expect(reviews.stdout).toContain(
			"ATL-1-r2  changes requested  unverified (no seal: not written by ShipFR)",
		);
		expect(reviews.stdout).toContain("Reason  Say how.");
		const json = await run(["issue", "reviews", "ATL-1", "--json"], api);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: true,
			command: "issue.reviews",
			data: { state: "stale" },
		});
	});

	it("lists an override with its move, reason and the reasons it skipped (SHIP-329.5)", async () => {
		const override = review(3, {
			decision: "override",
			plan_revision: null,
			move: { from: "review", to: "done" },
			refused: [
				{ code: "acceptance_criteria", message: "AC-1 is not checked" },
				{ code: "acceptance_criteria", message: "AC-2 is not checked" },
			],
			reason: "Checked by hand.",
			via: "cli",
			body: "",
		});
		const { api } = recordingReviews({ ...list, reviews: [override] });
		const reviews = await run(["issue", "reviews", "ATL-1"], api);
		expect(reviews.code).toBe(0);
		expect(reviews.stdout).toContain("ATL-1-r3  override Review to Done  verified  dana (cli)");
		expect(reviews.stdout).toContain(
			"Move    Review to Done\n  Reason  Checked by hand.\n  Skipped AC-1 is not checked\n          AC-2 is not checked\n",
		);
	});
});

describe("issue evidence (ADR 0026, SHIP-329.3)", () => {
	const project = {
		uid: detail.uid,
		key: "ATL",
		name: "Atlas",
		path: detail.path,
		state: "ok",
	} as const;
	const issue = { uid: "019b3fa1-2ce8-7000-8000-000000000041", id: "ATL-1" };
	const record = (n: number, more: Partial<EvidenceView> = {}): EvidenceView => ({
		id: `ATL-1-ev${n}`,
		uid: `019b3fa1-2ce8-7000-8000-00000000080${n}`,
		file: `.shipfr/evidence/ATL-1-ev${n}.md`,
		criteria: [{ id: "AC-1", text_sha256: `sha256:${"d".repeat(64)}`, stale: [] }],
		plan_revision: null,
		outcome: "passed",
		provenance: "observed",
		source: "ci: run 812",
		artifact: null,
		artifact_sha256: null,
		execution: null,
		commit: null,
		commit_check: null,
		actor: "ci",
		agent: null,
		via: "cli",
		session: null,
		created_at: `2026-12-06T10:0${n}:00Z`,
		body: "",
		revision: `sha256:${"e".repeat(64)}`,
		diagnostics: [],
		valid: true,
		...more,
	});
	const summary = (view: EvidenceView) => ({
		id: view.id,
		outcome: view.outcome,
		provenance: view.provenance,
		source: view.source,
		actor: view.actor,
		created_at: view.created_at,
	});
	const older = record(1, {
		outcome: "failed",
		provenance: "self_reported",
		actor: "dana",
		criteria: [{ id: "AC-2", text_sha256: `sha256:${"d".repeat(64)}`, stale: ["plan_changed"] }],
	});
	const newer = record(2);
	const list: EvidenceList = {
		project,
		issue,
		plan: null,
		criteria: [
			{
				id: "AC-1",
				text: "Opens signed out",
				removed: false,
				checked: true,
				current: summary(newer),
				stale: [],
				history: [],
			},
			{
				id: "AC-2",
				text: "Revokes",
				removed: false,
				checked: false,
				current: null,
				stale: [{ ...summary(older), reasons: ["plan_changed"] }],
				history: [],
			},
		],
		records: [older, newer],
	};
	const added: EvidenceAdd = {
		project,
		issue,
		evidence: newer,
		criteria: [list.criteria[0] as never],
	};

	function recording() {
		const inputs: AddEvidenceInput[] = [];
		const api = fakeApi({ ok: true, value: list, warnings: [] });
		api.addEvidence = async (input) => {
			inputs.push(input);
			return { ok: true, value: added, warnings: [] };
		};
		return { api, inputs };
	}

	it("records evidence with the criteria, outcome, source and author, and never a provenance", async () => {
		const { api, inputs } = recording();
		const out = await run(
			[
				"issue",
				"evidence",
				"ATL-1",
				"--ac",
				"AC-1, 4",
				"--passed",
				"--source",
				"pnpm test",
				"--observed",
				"--artifact",
				"https://ci.example.com/runs/812",
				"--commit",
				"4f1e2ab",
				"--body-file",
				"out.md",
				"--idempotency-key",
				"k-1",
			],
			api,
			{
				env: { SHIPFR_ACTOR: "ci" },
				files: { "out.md": new TextEncoder().encode("14 passed.\n") },
			},
		);
		expect(out.code).toBe(0);
		expect(out.stdout).toContain("Recorded evidence on ATL-1");
		expect(out.stdout).toContain("passed, observed");
		expect(inputs).toStrictEqual([
			{
				scope: { cwd: "/home/dana/dev/atlas" },
				ref: "ATL-1",
				criteria: ["AC-1", "4"],
				outcome: "passed",
				source: "pnpm test",
				observed: true,
				artifact: "https://ci.example.com/runs/812",
				commit: "4f1e2ab",
				body: "14 passed.\n",
				author: { actor: "ci", via: "cli" },
				idempotency_key: "k-1",
			},
		]);
		const json = await run(
			["issue", "evidence", "ATL-1", "--ac", "1", "--failed", "--source", "x", "--json"],
			api,
			{ env: { SHIPFR_ACTOR: "ci" } },
		);
		expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, command: "issue.evidence" });
	});

	it("refuses a recording without an outcome, with both, without a source, or without --ac", async () => {
		const { api, inputs } = recording();
		const env = { env: { SHIPFR_ACTOR: "ci" } };
		const none = await run(["issue", "evidence", "ATL-1", "--ac", "1", "--source", "x"], api, env);
		expect(none.code).toBe(2);
		expect(none.stderr).toContain("--passed or --failed");
		const both = await run(
			["issue", "evidence", "ATL-1", "--ac", "1", "--passed", "--failed", "--source", "x"],
			api,
			env,
		);
		expect(both.stderr).toContain("not both");
		const quiet = await run(["issue", "evidence", "ATL-1", "--ac", "1", "--passed"], api, env);
		expect(quiet.stderr).toContain("--source");
		const json = await run(
			["issue", "evidence", "ATL-1", "--passed", "--source", "x", "--json"],
			api,
			env,
		);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: false,
			command: "issue.evidence-list",
			error: { code: "invalid_input" },
		});
		expect(inputs).toStrictEqual([]);
	});

	it("lists each criterion's current evidence, the stale ones with why, and every record", async () => {
		const { api } = recording();
		const out = await run(["issue", "evidence", "ATL-1"], api);
		expect(out.code).toBe(0);
		expect(out.stdout).toContain("Evidence of ATL-1");
		expect(out.stdout).toContain("1 of 2 criteria have current evidence that passed");
		expect(out.stdout).toContain("[x] AC-1  Opens signed out");
		expect(out.stdout).toContain("passed, observed  ATL-1-ev2  ci: ci: run 812");
		expect(out.stdout).toContain("stale  ATL-1-ev1  failed, self-reported: the plan changed");
		expect(out.stdout).toContain("Records  2");
		expect(out.stdout).toContain("A checked box is self-reported");
		const json = await run(["issue", "evidence", "ATL-1", "--json"], api);
		expect(JSON.parse(json.stdout)).toMatchObject({
			ok: true,
			command: "issue.evidence-list",
			data: { criteria: [{ id: "AC-1" }, { id: "AC-2" }] },
		});
	});

	it("shows a record's commit beside the head the issue's branch was linked at when they differ, informational", async () => {
		const check = {
			link: "ATL-1-g1",
			against: "linked_head",
			commit: "9d81b07c3e5f",
			same: false,
			text: "made at 4f1e2ab; branch atl-44 was linked at 9d81b07",
		} as const;
		const moved = record(2, { commit: "4f1e2ab", commit_check: check });
		const api = fakeApi({
			ok: true,
			value: {
				...list,
				criteria: [
					{
						...(list.criteria[0] as CriterionEvidence),
						current: { ...summary(moved), commit_check: check },
					},
				],
				records: [moved],
			},
			warnings: [],
		});
		const out = await run(["issue", "evidence", "ATL-1"], api);
		expect(out.code).toBe(0);
		expect(out.stdout).toContain(
			"passed, observed  ATL-1-ev2  ci: ci: run 812\n  made at 4f1e2ab; branch atl-44 was linked at 9d81b07\n",
		);
		expect(out.stdout).toContain(
			"Commit    4f1e2ab (made at 4f1e2ab; branch atl-44 was linked at 9d81b07)",
		);
		expect(out.stdout).not.toContain("stale");
	});
});

describe("issue bulk (ADR 0031, SHIP-337.9)", () => {
	const atl = {
		uid: detail.uid,
		key: "ATL",
		name: "Atlas",
		path: detail.path,
		state: "ok" as const,
	};
	const item = (ref: string, result: BulkItem["result"], code?: string): BulkItem => ({
		ref,
		project: atl,
		issue: null,
		result,
		revision: `sha256:${ref.toLowerCase()}`,
		error: code === undefined ? null : { code: code as never, message: `${ref} is held` },
		warnings: [],
	});
	const answer = (dry: boolean, items: BulkItem[]): IssueBulkEdit => {
		const counts = { changed: 0, unchanged: 0, failed: 0, not_reached: 0 };
		for (const one of items) counts[one.result] += 1;
		return {
			dry_run: dry,
			change: { priority: "high" },
			items,
			projects: [{ project: atl, ...counts }],
			counts,
		};
	};
	/** A fake API whose preview answers `preview` and whose apply changes every item sent unless `fail` names it. */
	function bulkApi(preview: BulkItem[], fail: string[] = []) {
		const inputs: BulkEditIssuesInput[] = [];
		const api = fakeApi({ ok: true, value: null, warnings: [] });
		api.bulkEditIssues = async (input) => {
			inputs.push(input);
			if (input.dry_run === true) return { ok: true, value: answer(true, preview), warnings: [] };
			const items = input.items.map((one) =>
				item(
					one.ref,
					fail.includes(one.ref) ? "failed" : "changed",
					fail.includes(one.ref) ? "conflict.claim_held" : undefined,
				),
			);
			return { ok: true, value: answer(false, items), warnings: [] };
		};
		return { api, inputs };
	}
	const terminal = (reply: string | null) => ({
		tty: true,
		stdinTTY: true,
		readLine: async () => reply,
		env: { SHIPFR_ACTOR: "dana", NO_COLOR: "1" },
	});

	it("asks at a terminal and applies only what the preview would change, with its revisions", async () => {
		const { api, inputs } = bulkApi([
			item("ATL-1", "changed"),
			item("ATL-2", "unchanged"),
			item("ATL-3", "changed"),
		]);
		const done = await run(
			["issue", "bulk", "ATL-1", "ATL-2", "ATL-3", "--priority", "high"],
			api,
			terminal("y"),
		);
		expect(done.code, done.stderr).toBe(0);
		expect(done.stdout).toContain("Would change: priority high");
		expect(done.stdout).toContain("Apply to 2 issues? [y/N] ");
		expect(done.stdout).toContain("In all: 2 changed, 1 already so, 0 failed.");
		expect(inputs.map((input) => input.dry_run ?? false)).toStrictEqual([true, false]);
		expect(inputs[1]?.items).toStrictEqual([
			{ ref: "ATL-1", project: atl.uid, expected_revision: "sha256:atl-1" },
			{ ref: "ATL-3", project: atl.uid, expected_revision: "sha256:atl-3" },
		]);
	});

	it("changes nothing when the answer isn't yes, and without a terminal needs --yes", async () => {
		const declined = bulkApi([item("ATL-1", "changed")]);
		const no = await run(
			["issue", "bulk", "ATL-1", "--priority", "high"],
			declined.api,
			terminal("n"),
		);
		expect(no.code).toBe(0);
		expect(no.stdout).toContain("Nothing was changed.");
		expect(declined.inputs.map((input) => input.dry_run)).toStrictEqual([true]);

		const piped = bulkApi([item("ATL-1", "changed")]);
		const refused = await run(["issue", "bulk", "ATL-1", "--priority", "high"], piped.api, {
			env: { SHIPFR_ACTOR: "dana" },
			readLine: async () => "y",
		});
		expect(refused.code).toBe(2);
		expect(refused.stderr).toContain("needs --yes");
		const json = await run(
			["issue", "bulk", "ATL-1", "--priority", "high", "--json"],
			piped.api,
			terminal("y"),
		);
		expect(json.code).toBe(2);
		expect(piped.inputs.every((input) => input.dry_run === true)).toBe(true);
	});

	it("prints an item's warnings under its line", async () => {
		const replayed = {
			...item("ATL-1", "changed"),
			warnings: [
				{
					code: "idempotency.replayed" as const,
					severity: "warning" as const,
					message: "Answered from the first edit's receipt.",
				},
			],
		} as BulkItem;
		const api = fakeApi({ ok: true, value: answer(true, [replayed]), warnings: [] });
		const shown = await run(["issue", "bulk", "ATL-1", "--priority", "high", "--dry-run"], api, {
			env: { SHIPFR_ACTOR: "dana", NO_COLOR: "1" },
		});
		expect(shown.code).toBe(0);
		expect(shown.stdout).toContain(
			"ATL-1  would change\n    warning: idempotency.replayed: Answered from the first edit's receipt.\n",
		);
	});

	it("exits 1 when an issue failed, printing every line", async () => {
		const { api } = bulkApi([item("ATL-1", "changed"), item("ATL-2", "changed")], ["ATL-2"]);
		const done = await run(
			["issue", "bulk", "ATL-1", "ATL-2", "--priority", "high", "--yes"],
			api,
			{
				env: { SHIPFR_ACTOR: "dana", NO_COLOR: "1" },
			},
		);
		expect(done.code).toBe(1);
		expect(done.stdout).toContain("ATL-1  changed");
		expect(done.stdout).toContain("ATL-2  failed: conflict.claim_held: ATL-2 is held");
		expect(done.stdout).toContain("ATL: 1 changed, 0 already so, 1 failed");
	});

	it.each([
		[["ATL-1"], "needs a change"],
		[["--priority", "high"], "needs the issues"],
		[["ATL-1", "--where", "status=todo", "--priority", "high"], "not both"],
		[["--where", "colour=red", "--priority", "high"], `can't filter by "colour"`],
		[["--where", "claimed=maybe", "--priority", "high"], "takes yes or no"],
	])("refuses %j as a usage error", async (args, message) => {
		const { api, inputs } = bulkApi([]);
		const refused = await run(["issue", "bulk", ...args, "--yes"], api, {
			env: { SHIPFR_ACTOR: "dana" },
		});
		expect(refused.code).toBe(2);
		expect(refused.stderr).toContain(message);
		expect(inputs).toStrictEqual([]);
	});
});

describe("shipfr release notes --regenerate on a terminal (ADR 0031, call 7)", () => {
	const projectRef = { uid: "p1", key: "ATL", name: "Atlas", path: "/home/dana/dev/atlas" };
	const release = {
		id: "release-1",
		uid: "r1",
		file: ".shipfr/releases/release-1-0-12-0.md",
		version: "0.12.0",
		title: null,
		status: "released",
		revision: "sha256:aaaaaaaaaaaaaaaa",
		shipped: ["u41"],
	};
	const notes = (changed: boolean) =>
		({
			project: projectRef,
			release,
			notes: changed ? "\n- Ours (ATL-41)\n" : "\n- Plan the trip page (ATL-41)\n",
			generated: "\n- Plan the trip page (ATL-41)\n",
			diff: changed
				? [
						{ op: " ", text: "" },
						{ op: "-", text: "- Ours (ATL-41)" },
						{ op: "+", text: "- Plan the trip page (ATL-41)" },
						{ op: " ", text: "" },
					]
				: [{ op: " ", text: "" }],
		}) as unknown as ReleaseNotes;
	function recording(changed: boolean) {
		const edits: EditReleaseInput[] = [];
		const api = fakeApi({ ok: true, value: notes(changed), warnings: [] });
		api.editRelease = async (input) => {
			edits.push(input);
			const value = {
				project: projectRef,
				release: { ...release, revision: "sha256:bbbbbbbbbbbbbbbb" },
				change: changed ? "replaced" : "unchanged",
				changes: [],
				previous_revision: release.revision,
				revision: changed ? "sha256:bbbbbbbbbbbbbbbb" : release.revision,
			} as unknown as ReleaseEdit;
			return { ok: true, value, warnings: [] };
		};
		return { api, edits };
	}
	const terminal = (answer: string | null) => ({
		tty: true,
		stdinTTY: true,
		readLine: async () => answer,
	});

	it("shows the diff and asks; y replaces the notes at the revision shown", async () => {
		const { api, edits } = recording(true);
		const yes = await run(["release", "notes", "0.12.0", "--regenerate"], api, terminal("y"));
		expect(yes.code).toBe(0);
		expect(yes.stdout).toContain("- - Ours (ATL-41)");
		expect(yes.stdout).toContain("+ - Plan the trip page (ATL-41)");
		expect(yes.stdout).toContain("Replace the notes of 0.12.0 with the ones above? [y/N]");
		expect(edits).toStrictEqual([
			expect.objectContaining({
				ref: "0.12.0",
				regenerate_notes: true,
				expected_revision: release.revision,
			}),
		]);
	});

	it("writes nothing when the answer is not yes, or with --json without --yes", async () => {
		const { api, edits } = recording(true);
		for (const answer of ["", "n", null]) {
			const no = await run(["release", "notes", "0.12.0", "--regenerate"], api, terminal(answer));
			expect(no.code).toBe(2);
			expect(no.stderr).toContain("Not confirmed");
		}
		const json = await run(
			["release", "notes", "0.12.0", "--regenerate", "--json"],
			api,
			terminal("y"),
		);
		expect(json.code).toBe(2);
		expect(edits).toStrictEqual([]);
	});

	it("says a planned release has nothing to regenerate on a dry run", async () => {
		const planned = {
			...notes(false),
			release: { ...release, status: "planned", shipped: [] },
			generated: null,
			diff: [],
		} as unknown as ReleaseNotes;
		const api = fakeApi({ ok: true, value: planned, warnings: [] });
		const dry = await run(["release", "notes", "0.13.0", "--regenerate", "--dry-run"], api);
		expect(dry.code).toBe(0);
		expect(dry.stdout).toContain("It is planned: its notes are written when it ships");
		expect(dry.stdout).not.toContain("already match");
	});

	it("asks nothing when the notes already match", async () => {
		const { api, edits } = recording(false);
		const same = await run(["release", "notes", "0.12.0", "--regenerate"], api, terminal(null));
		expect(same.code).toBe(0);
		expect(same.stdout).not.toContain("[y/N]");
		expect(same.stdout).toContain("already has these values");
		expect(edits).toHaveLength(1);
	});
});

describe("shipfr release changelog --output (ADR 0031, call 7)", () => {
	const changelog = {
		project: { uid: "p1", key: "ATL", name: "Atlas", path: "/home/dana/dev/atlas" },
		markdown: "<!-- shipfr release changelog -->\n\n# Changelog\n",
		releases: [],
	};
	const api = () => fakeApi({ ok: true, value: changelog, warnings: [] });
	const encode = (text: string) => new TextEncoder().encode(text);

	it("writes a new file or one ShipFR wrote, and refuses any other", async () => {
		const written = new Map<string, Uint8Array>();
		const fresh = await run(["release", "changelog", "--output", "CHANGELOG.md"], api(), {
			written,
		});
		expect(fresh.code).toBe(0);
		expect(new TextDecoder().decode(written.get("CHANGELOG.md"))).toBe(changelog.markdown);
		const ours = await run(["release", "changelog", "--output", "CHANGELOG.md"], api(), {
			written,
			files: { "CHANGELOG.md": encode("\uFEFF<!-- shipfr release changelog -->\r\n# Old\r\n") },
		});
		expect(ours.code).toBe(0);

		const theirs = new Map<string, Uint8Array>();
		const refused = await run(["release", "changelog", "--output", "CHANGELOG.md"], api(), {
			written: theirs,
			files: { "CHANGELOG.md": encode("# Changelog\n<!-- shipfr release changelog -->\n") },
		});
		expect(refused.code).toBe(4);
		expect(refused.stderr).toContain("not a changelog ShipFR wrote");
		expect(theirs.size).toBe(0);
		const unwritable = await run(["release", "changelog", "--output", "nope/CHANGELOG.md"], api());
		expect(unwritable.code).not.toBe(0);
		expect(unwritable.stderr).toContain("can't be written");
	});

	it("prints the Markdown alone without --output", async () => {
		const printed = await run(["release", "changelog"], api());
		expect(printed.stdout).toBe(changelog.markdown);
	});
});
