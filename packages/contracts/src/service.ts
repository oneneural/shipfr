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
}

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

export type ServiceStartOutcome = "started" | "already_running";

export interface ServiceStart {
	readonly outcome: ServiceStartOutcome;
	readonly status: ServiceStatus;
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
}

/** Starting, inspecting and stopping the one local service. The `shipfr` app implements it; the CLI calls it. */
export interface ServiceControl {
	/** Starts the service in the background and waits until it answers, or reports the one that runs. */
	start(input: ServiceStartInput): Promise<Outcome<ServiceStart>>;
	/**
	 * Runs the service in this process. Resolves once it answers (or with the one already running); the process
	 * then keeps serving until the service stops.
	 */
	serve(input: ServiceStartInput): Promise<Outcome<ServiceStart>>;
	status(): Promise<Outcome<ServiceStatus>>;
	stop(): Promise<Outcome<ServiceStop>>;
	/**
	 * Starts the service when none runs, then asks it for a one-time sign-in code for the browser. The URL opens the
	 * scope's project when the scope names a registered project, and the workspace otherwise.
	 */
	open(input: WebOpenInput): Promise<Outcome<WebOpen>>;
	/** Changes the service's settings in the data folder (ADR 0022); a running service uses them once it restarts. */
	set(input: ServiceSetInput): Promise<Outcome<ServiceSet>>;
}

export interface WebOpenInput {
	/** The project to open: `--project`, else the one holding the current folder; none opens the workspace. */
	readonly scope: Scope;
}

/** What `shipfr open` prepared: a sign-in link that works once, before `expires_at`. */
export interface WebOpen {
	/** `http://127.0.0.1:<port>/signin?code=<code>&to=<path>`: open it once in a browser to sign in. */
	readonly url: string;
	/** The service's address, `http://127.0.0.1:<port>`; the app lives at its root. */
	readonly address: string;
	/**
	 * The same one-time link at each address the service answers at from the local network (ADR 0022), for a browser
	 * on another machine; empty when it listens on 127.0.0.1 only. One code: whichever link opens first uses it.
	 */
	readonly network_urls: readonly string[];
	/** When the code stops working, ISO 8601 in UTC. */
	readonly expires_at: string;
	/** The project the link opens; null for the workspace. */
	readonly project: {
		readonly uid: string;
		readonly key: string | null;
		readonly name: string | null;
	} | null;
	/** Whether the service was started for this. */
	readonly started: boolean;
	/** Whether a browser was asked to open the link; false with `--no-browser` or when none could be started. */
	readonly opened: boolean;
}

/** A one-time code from `POST /v1/web/code`. */
export interface WebCode {
	readonly code: string;
	readonly expires_at: string;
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
	nextIssue: "/v1/nextIssue",
	editIssue: "/v1/editIssue",
	createIssue: "/v1/createIssue",
	addComment: "/v1/addComment",
	listComments: "/v1/listComments",
	listMilestones: "/v1/listMilestones",
	showMilestone: "/v1/showMilestone",
	createMilestone: "/v1/createMilestone",
	editMilestone: "/v1/editMilestone",
	claimIssue: "/v1/claimIssue",
	renewClaim: "/v1/renewClaim",
	releaseClaim: "/v1/releaseClaim",
	revokeClaim: "/v1/revokeClaim",
	resetClaims: "/v1/resetClaims",
	listDocs: "/v1/listDocs",
	showDoc: "/v1/showDoc",
	showImage: "/v1/showImage",
	createDoc: "/v1/createDoc",
	updateDoc: "/v1/updateDoc",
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
	resumeExecution: "/v1/resumeExecution",
	postProgress: "/v1/postProgress",
	postHandoff: "/v1/postHandoff",
	submitIssue: "/v1/submitIssue",
	rankIssue: "/v1/rankIssue",
	importBacklog: "/v1/importBacklog",
	checkImportBundle: "/v1/checkImportBundle",
	importBundle: "/v1/importBundle",
	exportBundle: "/v1/exportBundle",
	importFile: "/v1/importFile",
};

/**
 * `GET ?project=<ref>&src=<address>[&document=<path>]`: an image's bytes, by `showImage`'s rules (SHIP-305.3); a
 * refusal answers its `Outcome` as JSON.
 */
export const IMAGE_ROUTE = "/v1/image";

/** `GET`: the service's `Outcome<ServiceStatus>`. */
export const SERVICE_STATUS_ROUTE = "/v1/service";

/** `POST`: answers `Outcome<ServiceStop>`, then stops the service once requests in flight have finished. */
export const SERVICE_STOP_ROUTE = "/v1/service/stop";

/** `POST`, with the service token only: answers `Outcome<WebCode>`, a code a browser swaps for its sign-in cookie. */
export const WEB_CODE_ROUTE = "/v1/web/code";

/** `GET ?code=<code>&to=<path>`: swaps a one-time code for the browser's cookie and redirects to `to`. */
export const WEB_SIGN_IN_ROUTE = "/signin";

/** How long a one-time sign-in code works. */
export const WEB_CODE_TTL_MS = 60_000;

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
