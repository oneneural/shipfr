import { closedUnanswered, neverSent } from "@shipfr/client";
import { API_VERSION, type Diagnostic, type Outcome, type ShipfrApi } from "@shipfr/contracts";
import { sharedApiVersion } from "@shipfr/core";
import { type ServiceFiles, stoppedCleanly } from "@shipfr/store";
import { whyBusy } from "./busy.ts";
import { createLocalClient } from "./local-client.ts";
import {
	fitOf,
	lacks,
	olderWarning,
	type RunningService,
	ranHereWarning,
} from "./older-service.ts";

/** Where one command's calls go: the running service (of `session`), or ShipFR in this process. */
type Route =
	| {
			readonly kind: "service";
			readonly api: ShipfrApi;
			readonly session: string;
			/** The service, when it is older than this shipfr. */
			readonly older?: RunningService;
	  }
	| { readonly kind: "in-process"; readonly warning?: Diagnostic };

/**
 * `ShipfrApi` that goes through the running service when there is one, and runs in-process otherwise. The service
 * is found by reading its record (nothing is created or cleaned here: reads never write). A call that never ran
 * there runs in-process instead: nothing listened at the record's address, the service refused it because it was
 * stopping, or the connection closed with no answer and the service's files show it stopped cleanly (a clean stop
 * never cuts a call it ran, SHIP-326). Any other call that was sent is never repeated in-process, since it may have
 * been applied. Both paths take the same lock files.
 *
 * A service of another release is used too, when it has this API major (ADR 0004, SHIP-421): a newer one as it is, an
 * older one at its own API version, with a warning; a call the older one lacks runs in-process. No command restarts it.
 */
export function routedApi(
	inProcess: ShipfrApi,
	files: ServiceFiles,
	version: string,
	/** Tests only: how long the service may take to answer, and how requests reach it. */
	transport: { readonly timeoutMs?: number; readonly fetch?: typeof fetch } = {},
): ShipfrApi {
	let route: Promise<Route> | undefined;
	const choose = (): Promise<Route> => {
		route ??= discover(files, version, transport);
		return route;
	};

	const through =
		<K extends keyof ShipfrApi>(method: K) =>
		async (...args: Parameters<ShipfrApi[K]>): Promise<Awaited<ReturnType<ShipfrApi[K]>>> => {
			type Result = Awaited<ReturnType<ShipfrApi[K]>>;
			const run = (api: ShipfrApi): Promise<Result> =>
				(api[method] as (...a: Parameters<ShipfrApi[K]>) => Promise<Result>)(...args);
			const chosen = await choose();
			if (chosen.kind === "service") {
				const { older } = chosen;
				if (older !== undefined && lacks(older, method, args[0])) {
					const here = (await run(inProcess)) as Outcome<unknown>;
					return withWarning(here, ranHereWarning(older, version)) as Result;
				}
				const outcome = await run(chosen.api);
				if (!(await neverRan(outcome as Outcome<unknown>, files, chosen.session))) {
					if (older === undefined) return outcome;
					const said = olderWarning(older, version, { why: "command" });
					return withWarning(outcome as Outcome<unknown>, said) as Result;
				}
				// The service went away since its record was written, or is stopping: the call never ran, so run it here.
				route = Promise.resolve({ kind: "in-process" });
			}
			const outcome = await run(inProcess);
			const warning = chosen.kind === "in-process" ? chosen.warning : undefined;
			return (
				warning === undefined ? outcome : withWarning(outcome as Outcome<unknown>, warning)
			) as Result;
		};

	return {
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
		// `shipfr doctor` runs in this process, never through the service, so it works while the service is down and
		// judges the service from outside (ADR 0034).
		checkHealth: (input) => inProcess.checkHealth(input),
	};
}

async function discover(
	files: ServiceFiles,
	version: string,
	transport: { readonly timeoutMs?: number; readonly fetch?: typeof fetch },
): Promise<Route> {
	const { record, lock, lockDead } = await files.read();
	if (record === null || lock === null || lockDead || lock.session !== record.session) {
		return { kind: "in-process" };
	}
	const clientOf = (apiVersion?: string) =>
		createLocalClient({
			address: record.address,
			token: record.token,
			whyNoAnswer: () => whyBusy(files),
			...(apiVersion === undefined ? {} : { apiVersion }),
			...(transport.timeoutMs === undefined ? {} : { timeoutMs: transport.timeoutMs }),
			...(transport.fetch === undefined ? {} : { fetch: transport.fetch }),
		});
	const found = await fitOf(record, version, () => clientOf().status());
	// It went away before it said its API version.
	if (!found.ok && (await neverRan(found, files, record.session))) return { kind: "in-process" };
	if (!found.ok || found.value.fit === "incompatible" || found.value.api_version === null) {
		return {
			kind: "in-process",
			warning: {
				code: "service.version_mismatch",
				severity: "warning",
				message: `The running ShipFR service is version ${record.version} and this shipfr is ${version}, so this command ran in-process. Restart the service with \`shipfr service stop\` and \`shipfr service start\`.`,
			},
		};
	}
	return {
		kind: "service",
		session: record.session,
		api: clientOf(sharedApiVersion(API_VERSION, found.value.api_version)),
		...(found.value.fit === "older" ? { older: found.value } : {}),
	};
}

/**
 * True when a call sent to the service of `session` never ran there: nothing listened, the service refused it unrun,
 * or the connection closed with no answer and the files show that service stopped cleanly.
 */
export async function neverRan(
	outcome: Outcome<unknown>,
	files: ServiceFiles,
	session: string,
): Promise<boolean> {
	if (neverSent(outcome)) return true;
	return closedUnanswered(outcome) && stoppedCleanly(await files.read(), session);
}

function withWarning<T>(outcome: Outcome<T>, warning: Diagnostic): Outcome<T> {
	return outcome.ok ? { ...outcome, warnings: [...outcome.warnings, warning] } : outcome;
}
