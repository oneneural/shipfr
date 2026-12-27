import {
	API_ROUTES,
	API_VERSION,
	API_VERSION_HEADER,
	ERROR_CATEGORY,
	type ErrorCategory,
	isCategory,
	type Outcome,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ServiceStatus,
	type ServiceStop,
	type ShipfrApi,
	type ShipfrError,
	WEB_KEY_ROUTE,
	type WebKey,
} from "@shipfr/contracts";
import {
	causeCode,
	type SubscribeOptions,
	type SubscriptionEnd,
	subscribeEvents,
} from "./subscribe.ts";

export interface ServiceClientOptions {
	/** `http://127.0.0.1:<port>`, from the service's record; `""` in the web app, which the service itself serves. */
	readonly address: string;
	/**
	 * The per-session token, from the service's record. None in the web app, which the service answers only on its
	 * browser routes and from its own pages (ADR 0023).
	 */
	readonly token?: string;
	/**
	 * The API version each request says it was written for (ADR 0035): this ShipFR's by default, or an older service's
	 * own, which it then answers. The caller sends that service only what it has (`apiMinorFor`).
	 */
	readonly apiVersion?: string;
	/**
	 * Defaults to the global `fetch`, a browser's. A program on Node gives one that goes straight to the service: Node's
	 * own sends the token and the body to the environment's proxy when it is told to use one (SHIP-513).
	 */
	readonly fetch?: typeof fetch;
	/** How long to wait for an answer before giving up with `service.unavailable`. Default 30 s. */
	readonly timeoutMs?: number;
	/**
	 * What this machine knows of why the service gave no answer in time (SHIP-707), asked only then: the failure says it.
	 * A browser's client has none.
	 */
	readonly whyNoAnswer?: () => Promise<NoAnswerReason | null>;
}

/** Why a service gives no answer: a sentence for the message, what a person can do, and the facts. */
export interface NoAnswerReason {
	readonly message: string;
	readonly hint: string;
	readonly details: Readonly<Record<string, unknown>>;
}

/** `ShipfrApi` through the local service, plus the service's own status and stop, and its event stream. */
export interface ServiceClient extends ShipfrApi {
	status(): Promise<Outcome<ServiceStatus>>;
	/** The key the web app seals its private cookies with (ADR 0033). */
	webKey(): Promise<Outcome<WebKey>>;
	stop(): Promise<Outcome<ServiceStop>>;
	/**
	 * Follows the service's changes until it stops, refuses, goes away or the signal aborts, reconnecting from the
	 * last cursor when the connection drops (the stream only reads, so opening it again is always safe).
	 */
	subscribe(options: SubscribeOptions): Promise<SubscriptionEnd>;
}

/**
 * True when the request never reached a service (nothing listens at the address), so nothing can have happened and
 * the caller may run the same call another way. Any other failure may have been applied.
 */
export function neverSent(outcome: Outcome<unknown>): boolean {
	return (
		!outcome.ok &&
		outcome.error.code === "service.unavailable" &&
		outcome.error.details?.sent === false
	);
}

/**
 * True when the request was sent but its answer was lost (a reset, a timeout, an answer that isn't ShipFR's): it may
 * have been applied. Only a write with an idempotency key may be sent again after this.
 */
export function answerLost(outcome: Outcome<unknown>): boolean {
	return (
		!outcome.ok &&
		outcome.error.code === "service.unavailable" &&
		outcome.error.details?.sent === true
	);
}

/**
 * True when the request was sent but the connection closed before any answer came (a reset, the other side closing),
 * as when a service stops just as the request reaches it. It may have been applied, so it counts as `answerLost` too;
 * only a caller that can tell the service stopped cleanly, which never cuts a call it ran, may run it another way.
 */
export function closedUnanswered(outcome: Outcome<unknown>): boolean {
	return answerLost(outcome) && !outcome.ok && outcome.error.details?.closed === true;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * A client for the local service. Each method sends its input to the method's route and returns the service's
 * `Outcome` unchanged. Every request but the status and the stop, the event stream's too, says the API version it was
 * written for (`ShipFR-API-Version`, ADR 0035). Transport failures become outcomes too: `service.unavailable` (with `details.sent` saying
 * whether the request left), or `service.refused` when the service turned it away (401, 403).
 */
export function createServiceClient(options: ServiceClientOptions): ServiceClient {
	// Not the bare global: a browser's `fetch` throws "Illegal invocation" when called as a method of another object.
	const send: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const apiVersion = options.apiVersion ?? API_VERSION;

	const noAnswer = async (error: unknown): Promise<Outcome<never>> => {
		const why = isTimeout(error) ? await options.whyNoAnswer?.().catch(() => null) : null;
		return transportFailure(options.address, error, timeoutMs, why ?? null);
	};

	const request = async <T>(
		method: "GET" | "POST",
		path: string,
		body?: unknown,
		anyVersion = false,
	): Promise<Outcome<T>> => {
		let response: Response;
		try {
			response = await send(`${options.address}${path}`, {
				method,
				headers: {
					...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
					...(body === undefined ? {} : { "content-type": "application/json" }),
					// The API version this client was written for (ADR 0035): a service that doesn't serve it refuses the request
					// unrun (`api.version_unsupported`) rather than answer it some other way.
					...(anyVersion ? {} : { [API_VERSION_HEADER]: apiVersion }),
				},
				credentials: "same-origin",
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch (error) {
			return noAnswer(error);
		}
		let parsed: unknown;
		try {
			parsed = await response.json();
		} catch (error) {
			return isTimeout(error)
				? noAnswer(error)
				: unavailable(
						`The service at ${options.address} answered HTTP ${response.status} without a ShipFR outcome.`,
						true,
					);
		}
		if (!isOutcome(parsed)) {
			return unavailable(
				`The service at ${options.address} answered HTTP ${response.status} without a ShipFR outcome.`,
				true,
			);
		}
		return withCategory(parsed as Outcome<T>, response.status);
	};

	const call =
		<K extends keyof ShipfrApi>(method: K) =>
		(input?: unknown) =>
			request<never>("POST", API_ROUTES[method], input ?? {});

	return {
		addProject: call("addProject"),
		relocateProject: call("relocateProject"),
		detachCheckout: call("detachCheckout"),
		archiveProject: call("archiveProject"),
		unarchiveProject: call("unarchiveProject"),
		unregisterProject: call("unregisterProject"),
		bindRepository: call("bindRepository"),
		unbindRepository: call("unbindRepository"),
		createProject: call("createProject"),
		home: () => call("home")(),
		setHome: call("setHome"),
		listProjects: () => call("listProjects")(),
		showProject: call("showProject"),
		workspace: () => call("workspace")(),
		listIssues: call("listIssues"),
		readyIssues: call("readyIssues"),
		projectHome: call("projectHome"),
		nextIssue: call("nextIssue"),
		showIssue: call("showIssue"),
		issueContext: call("issueContext"),
		editIssue: call("editIssue"),
		bulkEditIssues: call("bulkEditIssues"),
		createIssue: call("createIssue"),
		addComment: call("addComment"),
		listComments: call("listComments"),
		addGitLink: call("addGitLink"),
		listGitLinks: call("listGitLinks"),
		reviewPlan: call("reviewPlan"),
		listReviews: call("listReviews"),
		addEvidence: call("addEvidence"),
		listEvidence: call("listEvidence"),
		askRequest: call("askRequest"),
		showRequest: call("showRequest"),
		listRequests: call("listRequests"),
		answerRequest: call("answerRequest"),
		withdrawRequest: call("withdrawRequest"),
		cancelExecution: call("cancelExecution"),
		retryExecution: call("retryExecution"),
		showControl: call("showControl"),
		listControls: call("listControls"),
		ackControl: call("ackControl"),
		listMilestones: call("listMilestones"),
		showMilestone: call("showMilestone"),
		createMilestone: call("createMilestone"),
		editMilestone: call("editMilestone"),
		rankMilestone: call("rankMilestone"),
		listEpics: call("listEpics"),
		showEpic: call("showEpic"),
		createEpic: call("createEpic"),
		editEpic: call("editEpic"),
		listCycles: call("listCycles"),
		showCycle: call("showCycle"),
		createCycle: call("createCycle"),
		editCycle: call("editCycle"),
		moveUnfinished: call("moveUnfinished"),
		listReleases: call("listReleases"),
		showRelease: call("showRelease"),
		createRelease: call("createRelease"),
		editRelease: call("editRelease"),
		releaseNotes: call("releaseNotes"),
		releaseChangelog: call("releaseChangelog"),
		listViews: call("listViews"),
		showView: call("showView"),
		saveView: call("saveView"),
		editView: call("editView"),
		removeView: call("removeView"),
		claimIssue: call("claimIssue"),
		renewClaim: call("renewClaim"),
		releaseClaim: call("releaseClaim"),
		revokeClaim: call("revokeClaim"),
		resetClaims: call("resetClaims"),
		listLiveClaims: call("listLiveClaims"),
		listDocs: call("listDocs"),
		showDoc: call("showDoc"),
		listDocLinks: call("listDocLinks"),
		showImage: call("showImage"),
		createDoc: call("createDoc"),
		updateDoc: call("updateDoc"),
		appendDoc: call("appendDoc"),
		renameDoc: call("renameDoc"),
		search: call("search"),
		indexStatus: call("indexStatus"),
		rebuildIndex: call("rebuildIndex"),
		mountDocs: call("mountDocs"),
		unmountDocs: call("unmountDocs"),
		showWorkflow: call("showWorkflow"),
		useWorkflow: call("useWorkflow"),
		validateWorkflow: call("validateWorkflow"),
		listAgents: () => call("listAgents")(),
		addAgent: call("addAgent"),
		showAgent: call("showAgent"),
		removeAgent: call("removeAgent"),
		startExecution: call("startExecution"),
		listExecutions: call("listExecutions"),
		listActivity: call("listActivity"),
		showExecution: call("showExecution"),
		resumeExecution: call("resumeExecution"),
		postProgress: call("postProgress"),
		postHandoff: call("postHandoff"),
		submitIssue: call("submitIssue"),
		rankIssue: call("rankIssue"),
		importBacklog: call("importBacklog"),
		checkImportBundle: call("checkImportBundle"),
		exportBundle: call("exportBundle"),
		createBackup: call("createBackup"),
		listBackups: () => call("listBackups")(),
		collectDiagnostics: () => call("collectDiagnostics")(),
		checkHealth: call("checkHealth"),
		restoreBackup: call("restoreBackup"),
		upgradeProject: call("upgradeProject"),
		importBundle: call("importBundle"),
		importFile: call("importFile"),
		showSettings: call("showSettings"),
		setSettings: call("setSettings"),
		pruneProject: call("pruneProject"),
		// Neither names an API version, so a service from before this one answers: after an upgrade `service stop` and
		// `service start` must find the old service and end it (SHIP-415).
		status: () => request("GET", SERVICE_STATUS_ROUTE, undefined, true),
		webKey: () => request("GET", WEB_KEY_ROUTE),
		stop: () => request("POST", SERVICE_STOP_ROUTE, {}, true),
		subscribe: (subscription) =>
			subscribeEvents(
				{
					address: options.address,
					...(options.token === undefined ? {} : { token: options.token }),
					apiVersion,
					fetch: send,
				},
				subscription,
			),
	};
}

/**
 * A failure whose code this client doesn't know, from a newer service, keeps the category the service sent with it, or
 * gets one from the HTTP status (ADR 0035), so every caller can tell what kind of failure it is.
 */
function withCategory<T>(outcome: Outcome<T>, status: number): Outcome<T> {
	if (outcome.ok || Object.hasOwn(ERROR_CATEGORY, outcome.error.code)) return outcome;
	if (isCategory(outcome.error.category)) return outcome;
	return {
		ok: false,
		error: { ...outcome.error, category: STATUS_CATEGORY.get(status) ?? "internal" },
	};
}

/** What a failure at each status is, when its code and category say nothing: the service's own refusals included. */
const STATUS_CATEGORY: ReadonlyMap<number, ErrorCategory> = new Map([
	[400, "invalid_argument"],
	[401, "store_unavailable"],
	[403, "validation_failed"],
	[404, "not_found"],
	[409, "conflict"],
	[413, "invalid_argument"],
	[422, "validation_failed"],
	[503, "store_unavailable"],
]);

function transportFailure(
	address: string,
	error: unknown,
	timeoutMs: number,
	why: NoAnswerReason | null,
): Outcome<never> {
	if (isTimeout(error)) {
		const message = `The service at ${address} gave no answer within ${timeoutMs / 1000} s.`;
		return why === null
			? unavailable(message, true)
			: unavailable(`${message} ${why.message}`, true, why.details, why.hint);
	}
	const code = causeCode(error);
	if (code === "ECONNREFUSED") {
		return unavailable(`Nothing is listening at ${address}.`, false);
	}
	const reason = code ?? (error instanceof Error ? error.message : String(error));
	// `fetch` rejects only before the answer's headers, so the connection closed with no answer at all.
	return unavailable(`The connection to the service at ${address} failed (${reason}).`, true, {
		closed: true,
	});
}

function unavailable(
	message: string,
	sent: boolean,
	more: Readonly<Record<string, unknown>> = {},
	hint?: string,
): Outcome<never> {
	const check =
		"Check the result (for example with `shipfr issue show`) before trying again; `shipfr service status` shows the service.";
	const error: ShipfrError = {
		code: "service.unavailable",
		message: sent ? `${message} The request may have been applied.` : message,
		hint: sent
			? hint === undefined
				? check
				: `${hint} ${check}`
			: "Run `shipfr service status`, or `shipfr service start`.",
		details: { sent, ...more },
	};
	return { ok: false, error };
}

function isTimeout(error: unknown): boolean {
	return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function isOutcome(value: unknown): boolean {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	if (v.ok === true) return "value" in v && Array.isArray(v.warnings);
	if (v.ok === false) {
		const error = v.error as Record<string, unknown> | undefined;
		return typeof error?.code === "string" && typeof error.message === "string";
	}
	return false;
}
