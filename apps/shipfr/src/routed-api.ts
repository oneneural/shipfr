import { createServiceClient, neverSent } from "@shipfr/client";
import type { Diagnostic, Outcome, ShipfrApi } from "@shipfr/contracts";
import type { ServiceFiles } from "@shipfr/store";

/** Where one command's calls go: the running service, or ShipFR in this process. */
type Route =
	| { readonly kind: "service"; readonly api: ShipfrApi }
	| { readonly kind: "in-process"; readonly warning?: Diagnostic };

/**
 * `ShipfrApi` that goes through the running service when there is one, and runs in-process otherwise. The service
 * is found by reading its record (nothing is created or cleaned here: reads never write). A call that never reached
 * the service (nothing listening at the record's address) runs in-process instead; one that was sent is never
 * repeated in-process, since it may have been applied. Both paths take the same lock files.
 */
export function routedApi(
	inProcess: ShipfrApi,
	files: ServiceFiles,
	version: string,
	timeoutMs?: number,
): ShipfrApi {
	let route: Promise<Route> | undefined;
	const choose = (): Promise<Route> => {
		route ??= discover(files, version, timeoutMs);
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
				const outcome = await run(chosen.api);
				if (!neverSent(outcome as Outcome<unknown>)) return outcome;
				// The service went away since its record was written: nothing was sent, so run it here.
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
		nextIssue: through("nextIssue"),
		showIssue: through("showIssue"),
		issueContext: through("issueContext"),
		editIssue: through("editIssue"),
		createIssue: through("createIssue"),
		addComment: through("addComment"),
		listComments: through("listComments"),
		listMilestones: through("listMilestones"),
		showMilestone: through("showMilestone"),
		createMilestone: through("createMilestone"),
		editMilestone: through("editMilestone"),
		claimIssue: through("claimIssue"),
		renewClaim: through("renewClaim"),
		releaseClaim: through("releaseClaim"),
		revokeClaim: through("revokeClaim"),
		resetClaims: through("resetClaims"),
		listDocs: through("listDocs"),
		showDoc: through("showDoc"),
		showImage: through("showImage"),
		createDoc: through("createDoc"),
		updateDoc: through("updateDoc"),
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
		importBundle: through("importBundle"),
		importFile: through("importFile"),
	};
}

async function discover(files: ServiceFiles, version: string, timeoutMs?: number): Promise<Route> {
	const { record, lock, lockDead } = await files.read();
	if (record === null || lock === null || lockDead || lock.session !== record.session) {
		return { kind: "in-process" };
	}
	if (record.version !== version) {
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
		api: createServiceClient({
			address: record.address,
			token: record.token,
			...(timeoutMs === undefined ? {} : { timeoutMs }),
		}),
	};
}

function withWarning<T>(outcome: Outcome<T>, warning: Diagnostic): Outcome<T> {
	return outcome.ok ? { ...outcome, warnings: [...outcome.warnings, warning] } : outcome;
}
