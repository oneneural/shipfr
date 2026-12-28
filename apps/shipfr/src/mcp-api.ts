import { setTimeout as delay } from "node:timers/promises";
import { answerLost, neverSent } from "@shipfr/client";
import {
	API_VERSION,
	type LogSink,
	type Outcome,
	type ShipfrApi,
	type ShipfrError,
} from "@shipfr/contracts";
import { sharedApiVersion } from "@shipfr/core";
import type { ServiceFiles, ServiceRecord } from "@shipfr/store";
import { whyBusy } from "./busy.ts";
import { createLocalClient } from "./local-client.ts";
import {
	fitOf,
	type KeptOlder,
	lacks,
	lacksCall,
	olderWarning,
	type RunningService,
} from "./older-service.ts";
import { neverRan } from "./routed-api.ts";
import {
	type LocalServiceControl,
	noReadToken,
	READ_ONLY_RESTART_HINT,
} from "./service-control.ts";

export interface McpApiDeps {
	readonly files: ServiceFiles;
	readonly version: string;
	/** Starts the service in the background when none runs, and replaces an older one when it may (ADR 0004). */
	readonly control: LocalServiceControl;
	/** Who asks, for the log of a service that replaces an older one. */
	readonly askedBy: string;
	/** One line for stderr, through the funnel, such as the service this MCP server started. */
	readonly log: LogSink;
	/** Hands the funnel the service token each call reads, so no line shows it (ADR 0033). */
	readonly hold?: (credential: string) => void;
	/**
	 * `health_check` with no service of this version running (ADR 0034): this process's own ShipFR, which judges the
	 * environment the client started the server with. The check never starts the service. None (tests): it goes
	 * through the service like every other call.
	 */
	readonly local?: Pick<ShipfrApi, "checkHealth">;
	/**
	 * Read-only (ADR 0035): every call, a status poll's too, carries the record's read token and never the token, so the
	 * service refuses each write with `access.read_only`. A record without a read token is a service from before it:
	 * refused as another version's, never used with the token.
	 */
	readonly readOnly?: boolean;
	/** Tests only: how requests reach the service, to lose an answer. */
	readonly fetch?: typeof fetch;
	/** Tests only: how long before an older service that was left running is looked at again (default 30 s). */
	readonly recheckMs?: number;
	/** Tests only: how long a lost answer waits for its service to answer again or be gone (default 5 s). */
	readonly settleMs?: number;
}

/** How often a lost answer looks again at the service that lost it. */
const SETTLE_POLL_MS = 25;
/** How often a session looks again whether an older service may be replaced now, such as once a claim has ended. */
const RECHECK_MS = 30_000;

export interface McpApi {
	/** `ShipfrApi` that always goes through the local service, never in-process. */
	readonly api: ShipfrApi;
	/** Makes sure a service this ShipFR can use runs: starts one when none does, and replaces an older one if it may. */
	ensure(): Promise<Outcome<null>>;
	/** The version of the running service, from its record; null when none runs. Starts nothing. */
	serviceVersion(): Promise<string | null>;
}

/**
 * What MCP calls: every method goes through the one local service (doc-3), so however many agents connect there
 * is one write authority, except a review, which MCP never records (ADR 0026), and a health check with no service of
 * this version running, which judges this process's environment (ADR 0034). The rest is `serviceApi`'s.
 */
export function mcpApi(deps: McpApiDeps): McpApi {
	const through = serviceApi(deps);
	return {
		...through,
		api: {
			...through.api,
			// MCP never records a review (ADR 0026): an agent's interface is refused here too, whatever calls it.
			reviewPlan: () =>
				Promise.resolve({
					ok: false,
					error: {
						code: "review.person_required",
						message:
							"Only a person approves a plan or asks for changes: from the web issue page, or with the CLI in a terminal. MCP can't, and nothing was written.",
						hint: "Ask the person to review the plan in the web app (`shipfr open`) or with `shipfr issue approve <ref>` in their terminal.",
					},
				}),
			// Through the service when one of this version runs, else in this process: a health check starts nothing.
			checkHealth: async (input) => {
				const local = deps.local;
				if (local === undefined) return through.api.checkHealth(input);
				const { record, lock, lockDead } = await deps.files.read();
				const running =
					record !== null &&
					lock !== null &&
					!lockDead &&
					lock.session === record.session &&
					record.version === deps.version;
				const token = running ? tokenOf(record, deps) : undefined;
				if (!running || token === undefined) return local.checkHealth(input);
				const outcome = await createLocalClient({
					address: record.address,
					token,
					whyNoAnswer: () => whyBusy(deps.files),
					...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
				}).checkHealth(input);
				// It went away before it answered: the check runs here instead, as it would have with none running.
				return (await neverRan(outcome, deps.files, record.session))
					? local.checkHealth(input)
					: outcome;
			},
		},
	};
}

/**
 * Every method through the one local service, never in-process: MCP's calls, and the read-only CLI's (ADR 0035). Each
 * call reads the service's record; with none, or a stale one, it starts the service first. A call that never ran
 * there (the service exited between the read and the send, refused it because it was stopping, or stopped cleanly and
 * closed the connection with no answer, SHIP-326) starts it and is sent once more. One that was sent and lost its
 * answer may have applied: a write with an idempotency key is sent once more, since the key makes it apply at most once
 * (the repeat gets the first result); anything else is reported and never sent again. Before that one resend it waits
 * until the service that lost the answer answers again or is gone: a service killed mid-call looks alive for a moment,
 * and a resend sent to it then is lost too.
 *
 * The service may be of another release (ADR 0035, SHIP-421). A newer one of this API major is used as it is. An older
 * one is replaced when that cuts nobody off, else used at its own API version: the first answer says it is older, and a
 * call it lacks is refused here, unsent. Another major is refused as `service.version_mismatch`.
 */
export function serviceApi(deps: McpApiDeps): McpApi {
	let starting:
		| { readonly after: string | null; readonly done: Promise<Outcome<null>> }
		| undefined;

	/** Starts the service, once for every call that waits. A call made after a stop never waits for a start from before. */
	const start = async (): Promise<Outcome<null>> => {
		const after = await deps.files.stopMark();
		while (starting !== undefined) {
			const shared = starting;
			if ((await deps.files.calledOff(shared.after)) === null) return shared.done;
			// Called off. Another call may have started the next one meanwhile, to share.
			if (starting === shared) break;
		}
		const done = (async (): Promise<Outcome<null>> => {
			const started = await deps.control.start({ keep_older: true });
			if (!started.ok) return started;
			const { status } = started.value;
			if (started.value.outcome === "started") {
				deps.log("mcp", `started the ShipFR service at ${status.address} (pid ${status.pid}).`);
			}
			return { ok: true, value: null, warnings: [] };
		})().finally(() => {
			if (starting?.done === done) starting = undefined;
		});
		starting = { after, done };
		return done;
	};

	/** How the running service fits, asked once per service: a record from before SHIP-421 doesn't say its API. */
	let known: RunningService | undefined;
	const fit = async (record: ServiceRecord, token: string): Promise<Outcome<RunningService>> => {
		if (known?.record.session === record.session) {
			return { ok: true, value: known, warnings: [] };
		}
		const found = await fitOf(record, deps.version, () => clientOf(record, token).status());
		if (found.ok) known = found.value;
		return found;
	};

	/** Why an older service was left running, and when that was last looked at. */
	let left: { readonly session: string; readonly at: number; readonly kept: KeptOlder } | undefined;
	let replacing: Promise<KeptOlder | null> | undefined;
	/** Replaces the older service, once for every call that waits: null when it is gone, else why it stays. */
	const replaceOlder = (older: RunningService): Promise<KeptOlder | null> => {
		const { session, version } = older.record;
		if (left?.session === session && Date.now() - left.at < (deps.recheckMs ?? RECHECK_MS)) {
			return Promise.resolve(left.kept);
		}
		replacing ??= (async (): Promise<KeptOlder | null> => {
			const done = await deps.control.replaceOlder(older, deps.askedBy);
			if (!done.ok) {
				deps.log("mcp", `could not replace the older ShipFR service: ${done.error.message}`);
				// Stopped, and the next one didn't start: the call starts it, or says why it can't.
				return null;
			}
			if (done.value.replaced) {
				const { address, pid } = done.value.status;
				deps.log(
					"mcp",
					`replaced the ShipFR service ${version} with ${deps.version} at ${address} (pid ${pid}).`,
				);
				return null;
			}
			left = { session, at: Date.now(), kept: done.value.kept };
			return done.value.kept;
		})().finally(() => {
			replacing = undefined;
		});
		return replacing;
	};

	const clientOf = (record: ServiceRecord, token: string, apiVersion?: string) =>
		createLocalClient({
			address: record.address,
			token,
			whyNoAnswer: () => whyBusy(deps.files),
			...(apiVersion === undefined ? {} : { apiVersion }),
			...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
		});

	/** The running service a call goes to; `kept` says why an older one still runs, null when it isn't older. */
	interface Found {
		readonly api: ShipfrApi;
		readonly session: string;
		readonly service: RunningService;
		readonly kept: KeptOlder | null;
	}

	/** The client for the running service and its session, starting it when none runs. */
	const client = async (): Promise<Outcome<Found>> => {
		// A start, and the replacement of an older service it may find, then the look that finds the new one.
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const { record, lock, lockDead } = await deps.files.read();
			if (record !== null && lock !== null && !lockDead && lock.session === record.session) {
				const token = tokenOf(record, deps);
				if (token === undefined) return noReadToken(record.version, deps.version);
				const found = await fit(record, token);
				if (!found.ok) {
					if (attempt === 2 || !(await neverRan(found, deps.files, record.session))) return found;
					// It went away before it said its API version.
					if (stopping(found)) await awaitGone(record.session);
					const started = await start();
					if (!started.ok) return started;
					continue;
				}
				const service = found.value;
				if (service.fit === "incompatible" || service.api_version === null) {
					return mismatch(record.version, deps.version, deps.readOnly === true);
				}
				const kept = service.fit === "older" ? await replaceOlder(service) : null;
				if (service.fit === "older") {
					// Replaced, or another service of the older release took its place: that one is the one to call.
					const now = (await deps.files.read()).record?.session;
					if (kept === null || now !== record.session) continue;
				}
				return {
					ok: true,
					value: {
						session: record.session,
						service,
						kept,
						api: clientOf(record, token, sharedApiVersion(API_VERSION, service.api_version)),
					},
					warnings: [],
				};
			}
			if (attempt === 2) break;
			const started = await start();
			if (!started.ok) return started;
		}
		return failure(
			"service.unavailable",
			"The ShipFR service was started but its record can't be read.",
			"Run `shipfr service status`.",
		);
	};

	/**
	 * After a lost answer: waits until the service that lost it answers its status again, or is gone (no record, its
	 * lock dead, or another run's), so the resend reaches a service that can answer it. Gives up after `settleMs` and
	 * lets the resend go as it would.
	 */
	const settleAfterLoss = async (): Promise<void> => {
		const deadline = Date.now() + (deps.settleMs ?? 5_000);
		for (;;) {
			const { record, lock, lockDead } = await deps.files.read();
			if (record === null || lock === null || lockDead || lock.session !== record.session) return;
			const token = tokenOf(record, deps);
			if (token === undefined) return;
			const status = await clientOf(record, token).status();
			if (status.ok || Date.now() >= deadline) return;
			await delay(SETTLE_POLL_MS);
		}
	};

	/**
	 * After a refusal from a stopping service: waits until its record is gone (it is removed as the stop begins), so
	 * the next call starts a new service instead of finding the stopping one. Gives up after `settleMs`.
	 */
	const awaitGone = async (session: string): Promise<void> => {
		const deadline = Date.now() + (deps.settleMs ?? 5_000);
		while ((await deps.files.read()).record?.session === session && Date.now() < deadline) {
			await delay(SETTLE_POLL_MS);
		}
	};

	/** The older service this session was last told about. */
	let told: string | undefined;

	const through =
		<K extends keyof ShipfrApi>(method: K) =>
		async (...args: Parameters<ShipfrApi[K]>): Promise<Awaited<ReturnType<ShipfrApi[K]>>> => {
			type Result = Awaited<ReturnType<ShipfrApi[K]>>;
			const run = (api: ShipfrApi): Promise<Result> =>
				(api[method] as (...a: Parameters<ShipfrApi[K]>) => Promise<Result>)(...args);
			// The call never ran: nothing was listening (the service went away since its record was read), or it was
			// stopping. Nothing happened, so start it again and send the call once more.
			let unsentRetries = 1;
			// The answer was lost after the call was sent: only a keyed write or a holder's own claim call may go again.
			let lostResends = isKeyedWrite(method, args[0]) || isHolderCall(method) ? 1 : 0;
			for (;;) {
				const found = await client();
				if (!found.ok) return found as Result;
				const { api, session, service, kept } = found.value;
				if (kept !== null && lacks(service, method, args[0])) {
					return lacksCall(service, deps.version, method, args[0], kept) as Result;
				}
				const outcome = await run(api);
				if (unsentRetries > 0 && (await neverRan(outcome, deps.files, session))) {
					unsentRetries -= 1;
					if (stopping(outcome)) await awaitGone(session);
					continue;
				}
				if (answerLost(outcome) && lostResends > 0) {
					lostResends -= 1;
					await settleAfterLoss();
					continue;
				}
				// Said once for each older service this session meets, on the first answer that can carry it.
				if (kept === null || !outcome.ok || told === session) return outcome;
				told = session;
				return {
					...outcome,
					warnings: [...outcome.warnings, olderWarning(service, deps.version, kept)],
				};
			}
		};

	return {
		api: {
			addProject: through("addProject"),
			relocateProject: through("relocateProject"),
			detachCheckout: through("detachCheckout"),
			archiveProject: through("archiveProject"),
			unarchiveProject: through("unarchiveProject"),
			unregisterProject: through("unregisterProject"),
			bindRepository: through("bindRepository"),
			unbindRepository: through("unbindRepository"),
			createProject: through("createProject"),
			home: through("home"),
			setHome: through("setHome"),
			listProjects: through("listProjects"),
			showProject: through("showProject"),
			workspace: through("workspace"),
			listIssues: through("listIssues"),
			readyIssues: through("readyIssues"),
			projectHome: through("projectHome"),
			nextIssue: through("nextIssue"),
			showIssue: through("showIssue"),
			issueContext: through("issueContext"),
			editIssue: through("editIssue"),
			bulkEditIssues: through("bulkEditIssues"),
			createIssue: through("createIssue"),
			addComment: through("addComment"),
			listComments: through("listComments"),
			addGitLink: through("addGitLink"),
			listGitLinks: through("listGitLinks"),
			reviewPlan: through("reviewPlan"),
			listReviews: through("listReviews"),
			addEvidence: through("addEvidence"),
			listEvidence: through("listEvidence"),
			askRequest: through("askRequest"),
			showRequest: through("showRequest"),
			listRequests: through("listRequests"),
			answerRequest: through("answerRequest"),
			withdrawRequest: through("withdrawRequest"),
			cancelExecution: through("cancelExecution"),
			retryExecution: through("retryExecution"),
			showControl: through("showControl"),
			listControls: through("listControls"),
			ackControl: through("ackControl"),
			listMilestones: through("listMilestones"),
			showMilestone: through("showMilestone"),
			createMilestone: through("createMilestone"),
			editMilestone: through("editMilestone"),
			rankMilestone: through("rankMilestone"),
			listEpics: through("listEpics"),
			showEpic: through("showEpic"),
			createEpic: through("createEpic"),
			editEpic: through("editEpic"),
			listCycles: through("listCycles"),
			showCycle: through("showCycle"),
			createCycle: through("createCycle"),
			editCycle: through("editCycle"),
			moveUnfinished: through("moveUnfinished"),
			listReleases: through("listReleases"),
			showRelease: through("showRelease"),
			createRelease: through("createRelease"),
			editRelease: through("editRelease"),
			releaseNotes: through("releaseNotes"),
			releaseChangelog: through("releaseChangelog"),
			listViews: through("listViews"),
			showView: through("showView"),
			saveView: through("saveView"),
			editView: through("editView"),
			removeView: through("removeView"),
			claimIssue: through("claimIssue"),
			renewClaim: through("renewClaim"),
			releaseClaim: through("releaseClaim"),
			revokeClaim: through("revokeClaim"),
			resetClaims: through("resetClaims"),
			listLiveClaims: through("listLiveClaims"),
			listDocs: through("listDocs"),
			showDoc: through("showDoc"),
			listDocLinks: through("listDocLinks"),
			showImage: through("showImage"),
			createDoc: through("createDoc"),
			updateDoc: through("updateDoc"),
			appendDoc: through("appendDoc"),
			renameDoc: through("renameDoc"),
			mountDocs: through("mountDocs"),
			unmountDocs: through("unmountDocs"),
			search: through("search"),
			indexStatus: through("indexStatus"),
			rebuildIndex: through("rebuildIndex"),
			showWorkflow: through("showWorkflow"),
			useWorkflow: through("useWorkflow"),
			validateWorkflow: through("validateWorkflow"),
			listAgents: through("listAgents"),
			addAgent: through("addAgent"),
			showAgent: through("showAgent"),
			removeAgent: through("removeAgent"),
			startExecution: through("startExecution"),
			listExecutions: through("listExecutions"),
			listActivity: through("listActivity"),
			showExecution: through("showExecution"),
			resumeExecution: through("resumeExecution"),
			postProgress: through("postProgress"),
			postHandoff: through("postHandoff"),
			submitIssue: through("submitIssue"),
			rankIssue: through("rankIssue"),
			importBacklog: through("importBacklog"),
			checkImportBundle: through("checkImportBundle"),
			exportBundle: through("exportBundle"),
			createBackup: through("createBackup"),
			listBackups: through("listBackups"),
			collectDiagnostics: through("collectDiagnostics"),
			restoreBackup: through("restoreBackup"),
			upgradeProject: through("upgradeProject"),
			importBundle: through("importBundle"),
			importFile: through("importFile"),
			showSettings: through("showSettings"),
			setSettings: through("setSettings"),
			pruneProject: through("pruneProject"),
			checkHealth: through("checkHealth"),
		},
		async ensure() {
			const found = await client();
			return found.ok ? { ok: true, value: null, warnings: [] } : found;
		},
		async serviceVersion() {
			const { record, lock, lockDead } = await deps.files.read();
			return record !== null && lock !== null && !lockDead && lock.session === record.session
				? record.version
				: null;
		},
	};
}

/** A write that carries an idempotency key, so sending it twice applies it at most once. */
function isKeyedWrite(method: keyof ShipfrApi, input: unknown): boolean {
	return (
		(method === "createIssue" ||
			method === "editIssue" ||
			method === "bulkEditIssues" ||
			method === "addComment" ||
			method === "addGitLink" ||
			method === "createMilestone" ||
			method === "editMilestone" ||
			method === "rankMilestone" ||
			method === "createEpic" ||
			method === "editEpic" ||
			method === "createCycle" ||
			method === "editCycle" ||
			method === "moveUnfinished" ||
			method === "createRelease" ||
			method === "editRelease" ||
			method === "saveView" ||
			method === "editView" ||
			method === "removeView" ||
			method === "nextIssue" ||
			method === "createDoc" ||
			method === "updateDoc" ||
			method === "appendDoc" ||
			method === "renameDoc" ||
			method === "mountDocs" ||
			method === "unmountDocs" ||
			method === "useWorkflow" ||
			method === "postProgress" ||
			method === "postHandoff" ||
			method === "submitIssue" ||
			method === "rankIssue") &&
		typeof input === "object" &&
		input !== null &&
		"idempotency_key" in input &&
		input.idempotency_key !== undefined
	);
}

/**
 * A claim, renewal or release by one holder: sent twice, it ends as once (a repeated claim renews, a repeated release
 * finds nothing to do, and someone else's claim meanwhile is a conflict). A revoke is not: it could end a claim made
 * since the first one.
 */
function isHolderCall(method: keyof ShipfrApi): boolean {
	return (
		method === "claimIssue" ||
		method === "renewClaim" ||
		method === "releaseClaim" ||
		// A second start by the same holder returns the live execution as it is (ADR 0014), and so does a second resume.
		method === "startExecution" ||
		method === "resumeExecution"
	);
}

/** The service's refusal of a call because it was stopping. */
function stopping(outcome: Outcome<unknown>): boolean {
	return neverSent(outcome) && !outcome.ok && outcome.error.details?.reason === "stopping";
}

/**
 * The token a call to the service of `record` carries: the read token when read-only, else the token. Each is handed to
 * the funnel first, so no log line shows it (ADR 0033); undefined when read-only and the record has no read token.
 */
function tokenOf(
	record: ServiceRecord,
	deps: Pick<McpApiDeps, "hold" | "readOnly">,
): string | undefined {
	deps.hold?.(record.token);
	if (record.read_token !== undefined) deps.hold?.(record.read_token);
	return deps.readOnly === true ? record.read_token : record.token;
}

/** The person stops the service of another version; a read-only caller may not (ADR 0035), so it asks them to. */
const RESTART_HINT = "Run `shipfr service stop`; the next call starts the service of this version.";

function mismatch(running: string, mine: string, readOnly: boolean): Outcome<never> {
	return {
		ok: false,
		error: {
			code: "service.version_mismatch",
			message: `The running ShipFR service is version ${running} and this shipfr is ${mine}, so the call was not sent. Nothing was written.`,
			hint: readOnly ? READ_ONLY_RESTART_HINT : RESTART_HINT,
			details: { service_version: running, version: mine },
		},
	};
}

function failure(code: ShipfrError["code"], message: string, hint: string): Outcome<never> {
	return { ok: false, error: { code, message, hint } };
}
