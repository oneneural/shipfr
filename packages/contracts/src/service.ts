import type { Outcome, Scope, ShipfrApi } from "./api.ts";
import type { ErrorCategory } from "./errors.ts";

/**
 * The local service as `shipfr service status` reports it. While it runs, every field is set; when it doesn't,
 * only `running`, `stale` and `data_folder` carry information and the rest are null.
 */
export interface ServiceStatus {
	readonly running: boolean;
	/** Not running, but files left by a service that was killed or crashed are still there (the next start or stop removes them). */
	readonly stale: boolean;
	/** The data folder the service serves, and whose `service/` folder holds its files. */
	readonly data_folder: string;
	readonly pid: number | null;
	/** `http://127.0.0.1:<port>`. */
	readonly address: string | null;
	/** The shipfr version the service runs. */
	readonly version: string | null;
	/**
	 * The HTTP API version it serves (ADR 0035), `API_VERSION` of its build, such as `1.0`. Null when it isn't running,
	 * or when it is a service from before ADR 0035, which didn't say.
	 */
	readonly api_version: string | null;
	/** When it started, ISO 8601 in UTC. */
	readonly started_at: string | null;
	readonly uptime_seconds: number | null;
	/** Requests answered since it started, this one excluded. */
	readonly requests: number | null;
	/**
	 * The addresses it answers at from the local network (`http://192.168.1.20:50445`, ADR 0022): empty when it
	 * listens on 127.0.0.1 only, null when it isn't running.
	 */
	readonly network: readonly string[] | null;
	/** The settings in the data folder's `config.json`, which the next start uses (ADR 0022). */
	readonly settings: ServiceSettings;
	/**
	 * Whether only the owner reaches it (ADR 0033): `enforced` (Linux and macOS), `unavailable` (Windows, where another
	 * user on this machine can reach it), null when it isn't running.
	 */
	readonly owner_check: OwnerCheckState | null;
	/**
	 * Only in `GET /v1/service`'s answer (ADR 0034): whether a page may add a folder or change a project's mounts, that
	 * is, the request came over this machine's loopback (always so when the service listens on 127.0.0.1 only) and the
	 * service's owner check can tell the page is the owner's. False on a service with no owner check.
	 */
	readonly local?: boolean;
	/** Only from `shipfr`'s own commands: the version and API of the `shipfr` that asked, beside the service's. */
	readonly shipfr?: { readonly version: string; readonly api_version: string };
}

/** Whether a running service checks that each connection from this machine is its owner's (ADR 0033). */
export type OwnerCheckState = "enforced" | "unavailable";

/**
 * The service's settings, kept as `service` in the data folder's `config.json` (ADR 0022). `port` null lets the OS
 * pick a free port at each start; `network` true listens on the local network too.
 */
export interface ServiceSettings {
	readonly port: number | null;
	readonly network: boolean;
}

/** `shipfr service set`: each setting given changes, the others stay. `port` null goes back to a port the OS picks. */
export interface ServiceSetInput {
	readonly port?: number | null;
	readonly network?: boolean;
}

/** What `shipfr service set` wrote. */
export interface ServiceSet {
	readonly previous: ServiceSettings;
	readonly settings: ServiceSettings;
	/** Whether a running service listens otherwise than these settings say, so it needs a restart to use them. */
	readonly restart_needed: boolean;
}

/** `restarted`: an older service ran, and this ShipFR's replaced it (ADR 0004). */
export type ServiceStartOutcome = "started" | "already_running" | "restarted";

export interface ServiceStart {
	readonly outcome: ServiceStartOutcome;
	readonly status: ServiceStatus;
	/** The service it replaced; only with `restarted`. */
	readonly replaced?: { readonly version: string; readonly pid: number };
}

export type ServiceStopOutcome = "stopped" | "not_running";

export interface ServiceStop {
	readonly outcome: ServiceStopOutcome;
	/** The stopped service's pid and address; null when none was running. */
	readonly pid: number | null;
	readonly address: string | null;
	/** Files left by a killed service were removed. */
	readonly removed_stale: boolean;
}

export interface ServiceStartInput {
	/** The port to listen on for this start: else `SHIPFR_SERVICE_PORT`, else the port setting, else one the OS picks. */
	readonly port?: number;
	/** Leave an older service running, where `start` restarts it if it may: for a caller that only needs one to run. */
	readonly keep_older?: boolean;
}

/** Starting, inspecting and stopping the one local service. The `shipfr` app implements it; the CLI calls it. */
export interface ServiceControl {
	/**
	 * Starts the service in the background and waits until it answers, or reports the one that runs. It restarts an
	 * older one that ShipFR started in the background when no claim is live (ADR 0004), unless `keep_older`.
	 */
	start(input: ServiceStartInput): Promise<Outcome<ServiceStart>>;
	/**
	 * Runs the service in this process. Resolves once it answers (or with the one already running); the process
	 * then keeps serving until the service stops.
	 */
	serve(input: ServiceStartInput): Promise<Outcome<ServiceStart>>;
	status(): Promise<Outcome<ServiceStatus>>;
	stop(): Promise<Outcome<ServiceStop>>;
	/**
	 * Starts the service when none runs, then gives the board's address: the scope's project when the scope names a
	 * registered project, and the workspace otherwise. A browser opens it without signing in (ADR 0023).
	 */
	open(input: WebOpenInput): Promise<Outcome<WebOpen>>;
	/** Changes the service's settings in the data folder (ADR 0022); a running service uses them once it restarts. */
	set(input: ServiceSetInput): Promise<Outcome<ServiceSet>>;
}

export interface WebOpenInput {
	/** The project to open: `--project`, else the one holding the current folder; none opens the workspace. */
	readonly scope: Scope;
}

/** What `shipfr open` prepared: the board's address on this machine and on the local network. */
export interface WebOpen {
	/** `http://127.0.0.1:<port>/projects/<key>`, or `http://127.0.0.1:<port>/` for the workspace. */
	readonly url: string;
	/** The service's address, `http://127.0.0.1:<port>`; the app lives at its root. */
	readonly address: string;
	/**
	 * The same page at each address the service answers at from the local network (ADR 0022), for a browser on
	 * another machine; empty when it listens on 127.0.0.1 only.
	 */
	readonly network_urls: readonly string[];
	/** The project the URL opens; null for the workspace. */
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
	} | null;
	/** Whether the service was started for this. */
	readonly started: boolean;
	/** Whether a browser was asked to open the URL; false with `--no-browser` or when none could be started. */
	readonly opened: boolean;
}

/**
 * The service's routes: one `POST` per `ShipfrApi` method, with the method's input as the JSON body (`{}` for none)
 * and its `Outcome` as the JSON answer.
 */
export const API_ROUTES: Readonly<Record<keyof ShipfrApi, string>> = {
	addProject: "/v1/addProject",
	createProject: "/v1/createProject",
	home: "/v1/home",
	setHome: "/v1/setHome",
	relocateProject: "/v1/relocateProject",
	detachCheckout: "/v1/detachCheckout",
	archiveProject: "/v1/archiveProject",
	unarchiveProject: "/v1/unarchiveProject",
	unregisterProject: "/v1/unregisterProject",
	bindRepository: "/v1/bindRepository",
	unbindRepository: "/v1/unbindRepository",
	listProjects: "/v1/listProjects",
	showProject: "/v1/showProject",
	workspace: "/v1/workspace",
	listIssues: "/v1/listIssues",
	showIssue: "/v1/showIssue",
	issueContext: "/v1/issueContext",
	readyIssues: "/v1/readyIssues",
	projectHome: "/v1/projectHome",
	nextIssue: "/v1/nextIssue",
	editIssue: "/v1/editIssue",
	bulkEditIssues: "/v1/bulkEditIssues",
	createIssue: "/v1/createIssue",
	addComment: "/v1/addComment",
	listComments: "/v1/listComments",
	addGitLink: "/v1/addGitLink",
	listGitLinks: "/v1/listGitLinks",
	reviewPlan: "/v1/reviewPlan",
	listReviews: "/v1/listReviews",
	addEvidence: "/v1/addEvidence",
	listEvidence: "/v1/listEvidence",
	askRequest: "/v1/askRequest",
	showRequest: "/v1/showRequest",
	listRequests: "/v1/listRequests",
	answerRequest: "/v1/answerRequest",
	withdrawRequest: "/v1/withdrawRequest",
	cancelExecution: "/v1/cancelExecution",
	retryExecution: "/v1/retryExecution",
	listControls: "/v1/listControls",
	showControl: "/v1/showControl",
	ackControl: "/v1/ackControl",
	listMilestones: "/v1/listMilestones",
	showMilestone: "/v1/showMilestone",
	createMilestone: "/v1/createMilestone",
	editMilestone: "/v1/editMilestone",
	rankMilestone: "/v1/rankMilestone",
	listEpics: "/v1/listEpics",
	showEpic: "/v1/showEpic",
	createEpic: "/v1/createEpic",
	editEpic: "/v1/editEpic",
	listCycles: "/v1/listCycles",
	showCycle: "/v1/showCycle",
	createCycle: "/v1/createCycle",
	editCycle: "/v1/editCycle",
	moveUnfinished: "/v1/moveUnfinished",
	listReleases: "/v1/listReleases",
	showRelease: "/v1/showRelease",
	createRelease: "/v1/createRelease",
	editRelease: "/v1/editRelease",
	releaseNotes: "/v1/releaseNotes",
	releaseChangelog: "/v1/releaseChangelog",
	listViews: "/v1/listViews",
	showView: "/v1/showView",
	saveView: "/v1/saveView",
	editView: "/v1/editView",
	removeView: "/v1/removeView",
	claimIssue: "/v1/claimIssue",
	renewClaim: "/v1/renewClaim",
	releaseClaim: "/v1/releaseClaim",
	revokeClaim: "/v1/revokeClaim",
	resetClaims: "/v1/resetClaims",
	listLiveClaims: "/v1/listLiveClaims",
	listDocs: "/v1/listDocs",
	showDoc: "/v1/showDoc",
	listDocLinks: "/v1/listDocLinks",
	showImage: "/v1/showImage",
	createDoc: "/v1/createDoc",
	updateDoc: "/v1/updateDoc",
	appendDoc: "/v1/appendDoc",
	renameDoc: "/v1/renameDoc",
	mountDocs: "/v1/mountDocs",
	unmountDocs: "/v1/unmountDocs",
	search: "/v1/search",
	indexStatus: "/v1/indexStatus",
	rebuildIndex: "/v1/rebuildIndex",
	showWorkflow: "/v1/showWorkflow",
	useWorkflow: "/v1/useWorkflow",
	validateWorkflow: "/v1/validateWorkflow",
	listAgents: "/v1/listAgents",
	addAgent: "/v1/addAgent",
	showAgent: "/v1/showAgent",
	removeAgent: "/v1/removeAgent",
	startExecution: "/v1/startExecution",
	listExecutions: "/v1/listExecutions",
	showExecution: "/v1/showExecution",
	listActivity: "/v1/listActivity",
	resumeExecution: "/v1/resumeExecution",
	postProgress: "/v1/postProgress",
	postHandoff: "/v1/postHandoff",
	submitIssue: "/v1/submitIssue",
	rankIssue: "/v1/rankIssue",
	importBacklog: "/v1/importBacklog",
	checkImportBundle: "/v1/checkImportBundle",
	importBundle: "/v1/importBundle",
	exportBundle: "/v1/exportBundle",
	createBackup: "/v1/createBackup",
	listBackups: "/v1/listBackups",
	restoreBackup: "/v1/restoreBackup",
	upgradeProject: "/v1/upgradeProject",
	importFile: "/v1/importFile",
	showSettings: "/v1/showSettings",
	setSettings: "/v1/setSettings",
	collectDiagnostics: "/v1/collectDiagnostics",
	checkHealth: "/v1/checkHealth",
	pruneProject: "/v1/pruneProject",
};

/** Whether a method only reads (ADR 0035): a read-only connection, one with the read token, may call only the reads. */
export type ApiAccess = "read" | "write";

/**
 * What each method does, for the read token (ADR 0035): `read` answers a read-only connection, `write` is refused to
 * it with `access.read_only` (HTTP 403) before it runs. Exhaustive, so a new method doesn't compile until it is
 * classed. A dry run or a `verify` mode goes with its method. `checkImportBundle` writes nothing but is `write`: it
 * reads a file at a path the caller names, with the service's permissions. Two reads become writes with one input,
 * in `API_ACCESS_WRITE_WHEN`.
 */
const ACCESS = {
	addProject: "write",
	createProject: "write",
	home: "read",
	setHome: "write",
	relocateProject: "write",
	detachCheckout: "write",
	archiveProject: "write",
	unarchiveProject: "write",
	unregisterProject: "write",
	bindRepository: "write",
	unbindRepository: "write",
	listProjects: "read",
	showProject: "read",
	workspace: "read",
	listIssues: "read",
	showIssue: "read",
	issueContext: "read",
	readyIssues: "read",
	projectHome: "read",
	nextIssue: "read",
	editIssue: "write",
	bulkEditIssues: "write",
	createIssue: "write",
	addComment: "write",
	listComments: "read",
	addGitLink: "write",
	listGitLinks: "read",
	reviewPlan: "write",
	listReviews: "read",
	addEvidence: "write",
	listEvidence: "read",
	askRequest: "write",
	showRequest: "read",
	listRequests: "read",
	answerRequest: "write",
	withdrawRequest: "write",
	cancelExecution: "write",
	retryExecution: "write",
	listControls: "read",
	showControl: "read",
	ackControl: "write",
	listMilestones: "read",
	showMilestone: "read",
	createMilestone: "write",
	editMilestone: "write",
	rankMilestone: "write",
	listEpics: "read",
	showEpic: "read",
	createEpic: "write",
	editEpic: "write",
	listCycles: "read",
	showCycle: "read",
	createCycle: "write",
	editCycle: "write",
	moveUnfinished: "write",
	listReleases: "read",
	showRelease: "read",
	createRelease: "write",
	editRelease: "write",
	releaseNotes: "read",
	releaseChangelog: "read",
	listViews: "read",
	showView: "read",
	saveView: "write",
	editView: "write",
	removeView: "write",
	claimIssue: "write",
	renewClaim: "write",
	releaseClaim: "write",
	revokeClaim: "write",
	resetClaims: "write",
	listLiveClaims: "read",
	listDocs: "read",
	showDoc: "read",
	listDocLinks: "read",
	showImage: "read",
	createDoc: "write",
	updateDoc: "write",
	appendDoc: "write",
	renameDoc: "write",
	mountDocs: "write",
	unmountDocs: "write",
	search: "read",
	indexStatus: "read",
	rebuildIndex: "write",
	showWorkflow: "read",
	useWorkflow: "write",
	validateWorkflow: "read",
	listAgents: "read",
	addAgent: "write",
	showAgent: "read",
	removeAgent: "write",
	startExecution: "write",
	listExecutions: "read",
	showExecution: "read",
	listActivity: "read",
	resumeExecution: "write",
	postProgress: "write",
	postHandoff: "write",
	submitIssue: "write",
	rankIssue: "write",
	importBacklog: "write",
	checkImportBundle: "write",
	importBundle: "write",
	exportBundle: "read",
	createBackup: "write",
	listBackups: "read",
	restoreBackup: "write",
	upgradeProject: "write",
	importFile: "write",
	showSettings: "read",
	setSettings: "write",
	collectDiagnostics: "read",
	checkHealth: "read",
	pruneProject: "write",
} as const satisfies Readonly<Record<keyof ShipfrApi, ApiAccess>>;

export const API_ACCESS: Readonly<Record<keyof ShipfrApi, ApiAccess>> = ACCESS;

/** The methods `API_ACCESS` classes `write`: those `API_GUARD` names a guard for. */
export type WriteMethod = {
	[M in keyof typeof ACCESS]: (typeof ACCESS)[M] extends "write" ? M : never;
}[keyof typeof ACCESS];

/**
 * How a write keeps a caller from changing what it didn't see (ADR 0035), one class per write method:
 *
 * - `revision_required`: the caller names what it read, and a stale value is refused with nothing written.
 * - `revision_optional`: takes the revision read, optionally; without one the write applies to what ShipFR reads under
 *   the project lock, checked again at the write.
 * - `create`: a new file or folder, named under the project lock, never written over.
 * - `first_wins`: one answer with a fixed name; a second is a conflict.
 * - `claim`: fenced by the holder's token and the claim's generation (ADR 0009).
 * - `state`: names the state it wants, so a repeat, or a caller that saw an old state, can't undo another change.
 * - `derived`: writes only what is rebuilt from the files.
 * - `no_write`: writes nothing; classed `write` only to keep it from the read token.
 */
export type ApiGuardClass =
	| "revision_required"
	| "revision_optional"
	| "create"
	| "first_wins"
	| "claim"
	| "state"
	| "derived"
	| "no_write";

/**
 * A mode of a call, as its input selects it: each key, dotted for a nested one (`section.mode`), with the value it must
 * have, or `true` for any value but `false` or `null` (as `isWriteCall` reads a key).
 */
export type ApiGuardWhen = Readonly<Record<string, string | true>>;

/** A mode in which a method has another guard than its own, such as `editIssue` given a `body`. */
export interface ApiGuardMode {
	readonly when: ApiGuardWhen;
	readonly class: ApiGuardClass;
	/** The input keys this mode's guard reads: the revision read, or the idempotency key. */
	readonly fields: readonly string[];
}

/** A write method's guard (ADR 0035), which the reference shows as `x-shipfr-guard`. */
export interface ApiGuard {
	readonly class: ApiGuardClass;
	/**
	 * The input keys the guard reads: the revision read (`expected_revision`, `plan_revision`, ...), a plan's digests,
	 * or a create's `idempotency_key`. Dotted for a key in each item (`items.expected_revision`). Empty when it reads none.
	 */
	readonly fields: readonly string[];
	/** The mode the class holds in, when only one does: `upgradeProject`'s revision is needed with `mode: "apply"`. */
	readonly when?: ApiGuardWhen;
	/** The modes that change the guard, a stricter one first. */
	readonly modes?: readonly ApiGuardMode[];
}

const REVISION = ["expected_revision"] as const;
const KEYED = ["idempotency_key"] as const;
const BODY_REPLACE: ApiGuardMode = {
	when: { body: true },
	class: "revision_required",
	fields: REVISION,
};

/**
 * The methods with a guard: every write, and `nextIssue`, a read that takes a claim with `claim`
 * (`API_ACCESS_WRITE_WHEN`). `listControls` with `runner`, the other such read, has none: its check-in is bookkeeping,
 * the runner's latest kept, not a record anyone edits.
 */
export type GuardedMethod = WriteMethod | "nextIssue";

/**
 * Every write method's guard (ADR 0035), exhaustive over `WriteMethod`, so a new write doesn't compile until it names
 * one, and `nextIssue`'s, which holds with `claim`. Each `revision_required` field, and each mode that requires one, is
 * refused without it as `invalid_input` (`details.reason: "revision_required"`) and stale as a 409 conflict, with
 * nothing written. The reference (`x-shipfr-guard`) and the tests read it.
 */
export const API_GUARD: Readonly<Record<GuardedMethod, ApiGuard>> = {
	// The caller names what it read.
	updateDoc: { class: "revision_required", fields: REVISION },
	appendDoc: { class: "revision_required", fields: REVISION },
	removeView: { class: "revision_required", fields: REVISION },
	reviewPlan: { class: "revision_required", fields: ["plan_revision"] },
	answerRequest: { class: "revision_required", fields: ["request_revision"] },
	withdrawRequest: { class: "revision_required", fields: ["request_revision"] },
	bulkEditIssues: { class: "revision_required", fields: ["items.expected_revision"] },
	upgradeProject: {
		class: "revision_required",
		fields: ["plan_revision"],
		when: { mode: "apply" },
	},
	// `plan_revision` when the project is in use (`conflict.target_changed`), for each of the three imports.
	importBacklog: {
		class: "revision_required",
		fields: ["source_revision", "plan_revision"],
		when: { mode: "apply" },
	},
	importBundle: {
		class: "revision_required",
		fields: ["source_revision", "config_revision", "plan_revision"],
		when: { mode: "apply" },
		modes: [{ when: { mode: "init" }, class: "create", fields: [] }],
	},
	importFile: {
		class: "revision_required",
		fields: ["source_revision", "config_revision", "plan_revision"],
		when: { mode: "apply" },
		modes: [{ when: { mode: "init" }, class: "create", fields: [] }],
	},
	pruneProject: { class: "revision_required", fields: ["expected"] },
	// A splice of named fields; a whole-body replace (and a description's, and a section set) needs the revision.
	editIssue: {
		class: "revision_optional",
		fields: REVISION,
		modes: [
			BODY_REPLACE,
			{ when: { description: true }, class: "revision_required", fields: REVISION },
			{ when: { "section.mode": "set" }, class: "revision_required", fields: REVISION },
		],
	},
	rankIssue: { class: "revision_optional", fields: REVISION },
	rankMilestone: { class: "revision_optional", fields: REVISION },
	editMilestone: { class: "revision_optional", fields: REVISION, modes: [BODY_REPLACE] },
	editEpic: { class: "revision_optional", fields: REVISION, modes: [BODY_REPLACE] },
	editCycle: { class: "revision_optional", fields: REVISION, modes: [BODY_REPLACE] },
	editRelease: {
		class: "revision_optional",
		fields: REVISION,
		modes: [
			BODY_REPLACE,
			{ when: { regenerate_notes: true }, class: "revision_required", fields: REVISION },
		],
	},
	editView: { class: "revision_optional", fields: REVISION, modes: [BODY_REPLACE] },
	mountDocs: { class: "revision_optional", fields: REVISION },
	unmountDocs: { class: "revision_optional", fields: REVISION },
	useWorkflow: { class: "revision_optional", fields: REVISION },
	submitIssue: { class: "revision_optional", fields: REVISION },
	renameDoc: { class: "revision_optional", fields: ["plan"] },
	// A new file or folder, never written over.
	createIssue: { class: "create", fields: KEYED },
	addComment: { class: "create", fields: KEYED },
	addGitLink: { class: "create", fields: KEYED },
	addEvidence: { class: "create", fields: KEYED },
	askRequest: { class: "create", fields: KEYED },
	cancelExecution: { class: "create", fields: KEYED },
	retryExecution: { class: "create", fields: KEYED },
	createMilestone: { class: "create", fields: KEYED },
	createEpic: { class: "create", fields: KEYED },
	createCycle: { class: "create", fields: KEYED },
	createRelease: { class: "create", fields: KEYED },
	saveView: { class: "create", fields: KEYED },
	createDoc: { class: "create", fields: KEYED },
	createProject: { class: "create", fields: [] },
	createBackup: { class: "create", fields: [] },
	restoreBackup: { class: "create", fields: [], when: { mode: "apply" } },
	// One answer with a fixed name.
	ackControl: { class: "first_wins", fields: [] },
	// Fenced by the claim; `nextIssue` only with `claim`, a read otherwise.
	nextIssue: { class: "claim", fields: [], when: { claim: true } },
	claimIssue: { class: "claim", fields: [] },
	renewClaim: { class: "claim", fields: [] },
	releaseClaim: { class: "claim", fields: [] },
	startExecution: { class: "claim", fields: [] },
	resumeExecution: { class: "claim", fields: [] },
	postProgress: { class: "claim", fields: [] },
	postHandoff: { class: "claim", fields: [] },
	// Names the state it wants.
	addProject: {
		class: "state",
		fields: [],
		modes: [
			{ when: { copy: "fork" }, class: "revision_required", fields: REVISION },
			{ when: { init: true }, class: "create", fields: [] },
		],
	},
	relocateProject: { class: "state", fields: [] },
	detachCheckout: { class: "state", fields: [] },
	archiveProject: { class: "state", fields: [] },
	unarchiveProject: { class: "state", fields: [] },
	unregisterProject: { class: "state", fields: [] },
	bindRepository: { class: "state", fields: [] },
	unbindRepository: { class: "state", fields: [] },
	setHome: { class: "state", fields: [] },
	setSettings: { class: "state", fields: [] },
	addAgent: { class: "state", fields: [] },
	removeAgent: { class: "state", fields: [] },
	revokeClaim: { class: "state", fields: [] },
	resetClaims: { class: "state", fields: [] },
	// Each issue checked against its revision as ShipFR read it.
	moveUnfinished: { class: "state", fields: [] },
	rebuildIndex: { class: "derived", fields: [] },
	checkImportBundle: { class: "no_write", fields: [] },
};

/**
 * The two reads that write when their input carries a key (ADR 0035), with any value but `false` or `null`:
 * `nextIssue` with `claim` takes a claim, and `listControls` with `runner` records the runner's check-in.
 */
export const API_ACCESS_WRITE_WHEN: Readonly<Partial<Record<keyof ShipfrApi, string>>> = {
	nextIssue: "claim",
	listControls: "runner",
};

/**
 * Whether a call writes, as the service judges a read-only connection's (ADR 0035): a method `API_ACCESS` classes
 * `write`, or one of `API_ACCESS_WRITE_WHEN`'s reads given its key with any value but `false` or `null`. Only that key
 * of the input is read. The service refuses such a call to the read token; MCP's drift test checks tool hints by it.
 */
export function isWriteCall(method: keyof ShipfrApi, input: unknown): boolean {
	if (API_ACCESS[method] === "write") return true;
	const key = API_ACCESS_WRITE_WHEN[method];
	if (key === undefined || typeof input !== "object" || input === null) return false;
	const value = (input as Readonly<Record<string, unknown>>)[key];
	return value !== undefined && value !== false && value !== null;
}

/**
 * The HTTP API version (ADR 0035): a major and a minor, each a whole number. The major is the path's (`/v1/`); the minor
 * goes up by one in a change that adds to the API. Within a major only additions are made, so a program written for
 * `1.0` keeps working on every `1.N`.
 */
export const API_VERSION = "1.6";

/**
 * The header that says the API version (ADR 0035): on every answer under `/v1/`, `API_VERSION`; on a request,
 * optionally, the version the program was written for. One the service doesn't have, another major or a newer minor,
 * is refused with `api.version_unsupported` before the route runs. Without it nothing is checked.
 */
export const API_VERSION_HEADER = "ShipFR-API-Version";

/** What a minor of the API added to one method: the method itself, a right answer, or keys and values of its input. */
export interface ApiAddition {
	/** The minor the method came with; none for one of 1.0. */
	readonly method?: number;
	/**
	 * The minor from which the method's answer is right for the same input, when an older service's would mislead: a
	 * client then sends it no call of this method at all, whatever the input. The reference can't show this.
	 */
	readonly answer?: number;
	/**
	 * The minor each later input came with: a key by its dotted path, a list's items under the list's own (`items.ref`),
	 * and a value a key newly takes as `<path>=<value>`.
	 */
	readonly inputs?: Readonly<Record<string, number>>;
}

/**
 * What each API minor added since 1.0 (ADR 0035): a client that finds an older service looks here before it sends a call,
 * so what that service lacks is told as such, not as a mistake in the input. A test holds it to the released references.
 */
export const API_SINCE: Readonly<Partial<Record<keyof ShipfrApi, ApiAddition>>> = {
	rankMilestone: { method: 1 },
	projectHome: { method: 2 },
	// Before 1.4 the dry run, the import and the check all left out Backlog.md's finished tasks and didn't say so (SHIP-582).
	importBacklog: { answer: 4, inputs: { completed: 4 } },
	editIssue: { inputs: { description: 5 } },
	createIssue: {
		inputs: {
			milestone: 6,
			blocked: 6,
			blocked_type: 6,
			blocked_reason: 6,
			blocked_owner: 6,
			blocked_next_action: 6,
			blocked_by: 6,
			related: 6,
			duplicate_of: 6,
			description: 6,
		},
	},
	listControls: { inputs: { "state=unverified": 5 } },
};

/** The lowest API minor for this call: its method's, its answer's, or a later key's or value's that the input sends. */
export function apiMinorFor(
	method: keyof ShipfrApi,
	input: unknown,
	since: Readonly<Partial<Record<keyof ShipfrApi, ApiAddition>>> = API_SINCE,
): number {
	const added = since[method];
	const inputs = added?.inputs;
	let minor = Math.max(added?.method ?? 0, added?.answer ?? 0);
	if (inputs === undefined) return minor;
	const need = (path: string): void => {
		if (Object.hasOwn(inputs, path)) minor = Math.max(minor, inputs[path] ?? 0);
	};
	const visit = (value: unknown, at: string): void => {
		if (typeof value === "string") need(`${at}=${value}`);
		else if (Array.isArray(value)) for (const item of value) visit(item, at);
		else if (typeof value === "object" && value !== null) {
			for (const [key, child] of Object.entries(value)) {
				if (child === undefined) continue;
				const path = at === "" ? key : `${at}.${key}`;
				need(path);
				visit(child, path);
			}
		}
	};
	visit(input, "");
	return minor;
}

/**
 * `GET ?project=<ref>&src=<address>[&document=<path>]`: an image's bytes, by `showImage`'s rules (SHIP-305.3); a
 * refusal answers its `Outcome` as JSON.
 */
export const IMAGE_ROUTE = "/v1/image";

/**
 * `GET`: `Outcome<WebKey>`, the key the web app seals its private cookies with (ADR 0033), answered with
 * `Cache-Control: no-store`. A damaged `browser.key` is `store.browser_key_invalid` (503).
 */
export const WEB_KEY_ROUTE = "/v1/web/key";

/** The browser key: 32 bytes, base64url. The page keeps it in memory only. */
export interface WebKey {
	readonly key: string;
}

/** Why `browser.key` can't be used: it is never repaired or replaced (`store.browser_key_invalid`). */
export type BrowserKeyInvalidReason = "not_a_file" | "wrong_size" | "not_owned" | "unreadable";

/**
 * `GET`: the API's reference (ADR 0035), the OpenAPI 3.1 document this service was built with, as JSON, for the token,
 * the read token and the web app's pages. Not an `Outcome`: the document itself.
 */
export const OPENAPI_ROUTE = "/v1/openapi.json";

/** `GET`: the service's `Outcome<ServiceStatus>`. */
export const SERVICE_STATUS_ROUTE = "/v1/service";

/** `POST`: answers `Outcome<ServiceStop>`, then stops the service once requests in flight have finished. */
export const SERVICE_STOP_ROUTE = "/v1/service/stop";

/** The HTTP status of a failed outcome, by its error category. A success is 200. */
export const HTTP_STATUS: Readonly<Record<ErrorCategory, number>> = {
	invalid_argument: 400,
	not_found: 404,
	ambiguous_project: 409,
	ambiguous_issue: 409,
	recovery_required: 409,
	conflict: 409,
	validation_failed: 422,
	schema_unsupported: 422,
	store_unavailable: 503,
	io_failure: 500,
	internal: 500,
};
