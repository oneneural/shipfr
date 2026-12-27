import {
	API_ROUTES,
	EVENTS_ROUTE,
	IMAGE_ROUTE,
	OPENAPI_ROUTE,
	SERVICE_STATUS_ROUTE,
	type ShipfrApi,
	WEB_KEY_ROUTE,
} from "@shipfr/contracts";

type Method = keyof ShipfrApi;

/**
 * The methods a browser may call without the token (ADR 0020, ADR 0023): the reads the web app uses (an issue's comments among them,
 * SHIP-300.5; a project's ready work and its executions for Home, SHIP-299.4; the images
 * documents and issue bodies show, SHIP-305.3, with `GET /v1/image`; one execution and its entries for the agents
 * view, the issue's agent work and the execution page, SHIP-314.1; the activity log for the Activity pages,
 * SHIP-314.3; a project's broken and ambiguous document links, SHIP-330.3; an issue's context pack to share,
 * SHIP-419), creating
 * an issue, editing one,
 * moving one in the manual order (SHIP-289.3), moving a milestone in theirs (SHIP-347.1), ending a project's claims after a confirmation (SHIP-289.9),
 * creating a project in the home (SHIP-299.3), saving a document in a writable mount (SHIP-305.5), archiving or
 * unarchiving a project (SHIP-301), a person's review of an issue's plan with its reviews (ADR 0026: a token call
 * needs the CLI's terminal mark for that), a person's observation recorded as evidence, with an issue's evidence
 * (ADR 0026), a person's comment on an issue (ADR 0021, SHIP-428), an issue's Git links with their history, adding one as told (ADR 0028), the requests to people
 * with a person's answer or withdrawal from the inbox and the issue page (ADR 0029; asking one needs the token), and
 * the live claims across the projects for the status bar, the epics and cycles, created and edited as the local user,
 * with a cycle's unfinished issues moved on, the releases, created, edited, shipped and rolled back as the local user
 * (ADR 0031),
 * and a person's cancel, retry or withdrawal of a control on an agent's attempt (ADR 0030's amendment; a page never
 * answers one as its runner), and, from this machine's loopback only, adding a folder that already holds a project
 * and mounting and unmounting docs (ADR 0034), and the settings screen's reads (ADR 0034): health, the home and the
 * data folder from this machine's loopback only, the limits and retention from any page.
 * Everything else, initialising a folder, unregistering a project, changing the home or a setting,
 * binding, import, workflow, document create, milestone create and edit, agent and execution writes, every other claim write
 * and the index rebuild, needs the token. A new browser feature amends ADR 0020 and this list.
 */
const BROWSER_METHODS: readonly Method[] = [
	"listProjects",
	"showProject",
	"listIssues",
	"showIssue",
	// ADR 0020: a page makes a prompt for another tool from the pack (SHIP-419): the one to share (`asBrowser`).
	"issueContext",
	"listComments",
	"listReviews",
	"listEvidence",
	"listMilestones",
	"showMilestone",
	"listDocs",
	"showDoc",
	"listDocLinks",
	"showImage",
	"search",
	"indexStatus",
	"showWorkflow",
	"listAgents",
	// ADR 0031: the status bar's active agents outside a project.
	"listLiveClaims",
	// ADR 0031's amendment to ADR 0020: the browser plans epics.
	"listEpics",
	"showEpic",
	"createEpic",
	"editEpic",
	// And cycles, with moving a cycle's unfinished issues on.
	"listCycles",
	"showCycle",
	"createCycle",
	"editCycle",
	"moveUnfinished",
	// ADR 0031's amendment to ADR 0020: the browser plans releases, ships and rolls them back (SHIP-337.7).
	"listReleases",
	"showRelease",
	"createRelease",
	"editRelease",
	// ADR 0031: the changelog view, and the notes the browser shows before it regenerates them.
	"releaseNotes",
	"releaseChangelog",
	// ADR 0031's amendment to ADR 0020: the browser saves, edits and removes views (SHIP-337.11).
	"listViews",
	"showView",
	"saveView",
	"editView",
	"removeView",
	"readyIssues",
	// ADR 0020: Home reads each project in one call (SHIP-410.2).
	"projectHome",
	"listExecutions",
	"showExecution",
	"listActivity",
	"createIssue",
	"editIssue",
	// ADR 0031's amendment to ADR 0020: the browser changes many issues at once, as the local user.
	"bulkEditIssues",
	"rankIssue",
	// ADR 0020: a page puts milestones in order, as the local user (SHIP-347.1). Making and editing one needs the token.
	"rankMilestone",
	"resetClaims",
	"createProject",
	"updateDoc",
	"appendDoc",
	"renameDoc",
	"archiveProject",
	"unarchiveProject",
	"reviewPlan",
	"addEvidence",
	"listGitLinks",
	"addGitLink",
	// ADR 0020: a person comments on an issue, as the local user (SHIP-428).
	"addComment",
	"showRequest",
	"listRequests",
	"answerRequest",
	"withdrawRequest",
	// ADR 0030's amendment to ADR 0020: a person cancels, retries or withdraws from the web, as the local user.
	"cancelExecution",
	"retryExecution",
	"ackControl",
	// ADR 0034's amendment to ADR 0020: a page on this machine adds a folder that holds a project, and mounts and
	// unmounts docs, as the local user, from this machine only (`LOCAL_ONLY`).
	"addProject",
	"mountDocs",
	"unmountDocs",
	// ADR 0034: the settings screen's health, home and data folder, from this machine's own pages only (`LOCAL_ONLY`),
	// and its limits and retention, from any page the service answers. `setSettings` stays token-only (ADR 0033).
	"checkHealth",
	"home",
	"workspace",
	"showSettings",
];

/** A browser route only this machine's own pages may call, and what a page elsewhere is told (`LOCAL_ONLY`). */
export interface LocalOnly {
	/** What the page may not do, for the refusal's message. */
	readonly what: string;
	/** The refusal's message off loopback. */
	readonly offLoopback: string;
	/** The step to take instead, on this machine. */
	readonly hint: string;
	/** Whether the page must also be told to be the owner's: a write to the user's folders or registry. */
	readonly owner: boolean;
}

/** A write to the user's folders or registry: the command to run instead, on the machine ShipFR runs on. */
function localWrite(what: string, command: string): LocalOnly {
	return {
		what,
		offLoopback: `Only a page on this machine's 127.0.0.1 can ${what}; this page came from another address.`,
		hint: `On the machine ShipFR runs on, run \`${command}\`, or open ShipFR there with \`shipfr open\`.`,
		owner: true,
	};
}

/** A read of this machine's paths (ADR 0034): shown on this machine only, with the command that shows it there. */
function localRead(what: string, command: string): LocalOnly {
	return {
		what: `read ${what}`,
		offLoopback: `${what[0]?.toUpperCase()}${what.slice(1)} is shown on this machine only: it names paths a network peer has no need of.`,
		hint: `Open ShipFR at http://127.0.0.1 on the machine it runs on, or run \`${command}\` there.`,
		owner: false,
	};
}

/**
 * The browser routes only this machine's loopback may call (ADR 0034), by route, checked before a body is read: a page
 * elsewhere is refused with `local_only` and told what to run instead. `checkHealth` shows the data folder, the
 * registry's paths, PATH, MCP client files and file modes, and `home` and `workspace` the home's and the data folder's
 * paths; the writes reach the user's folders and registry, and also need the owner check. A token call is unchanged.
 */
export const LOCAL_ONLY: ReadonlyMap<string, LocalOnly> = new Map([
	[
		`POST ${API_ROUTES.checkHealth}`,
		{
			what: "check this machine's health",
			offLoopback: `${API_ROUTES.checkHealth} is shown on this machine only: it reads paths, PATH and file modes a network peer has no need of.`,
			hint: "Open ShipFR at http://127.0.0.1 on the machine it runs on, or run `shipfr doctor` there.",
			owner: false,
		},
	],
	[`POST ${API_ROUTES.home}`, localRead("the ShipFR home", "shipfr home")],
	[`POST ${API_ROUTES.workspace}`, localRead("the data folder", "shipfr workspace")],
	[
		`POST ${API_ROUTES.addProject}`,
		localWrite("add a project folder", "shipfr project add <folder>"),
	],
	[`POST ${API_ROUTES.mountDocs}`, localWrite("mount docs", "shipfr doc mount <folder>")],
	[`POST ${API_ROUTES.unmountDocs}`, localWrite("unmount docs", "shipfr doc unmount <key>")],
]);

/**
 * The routes a browser may call without the token: ADR 0020's methods, the images, the event stream, the status and the
 * key the page seals its private cookies with (ADR 0033), and the API's reference (ADR 0035).
 */
export const BROWSER_ROUTES: ReadonlySet<string> = new Set([
	...BROWSER_METHODS.map((method) => `POST ${API_ROUTES[method]}`),
	`GET ${IMAGE_ROUTE}`,
	`GET ${EVENTS_ROUTE}`,
	`GET ${SERVICE_STATUS_ROUTE}`,
	`GET ${WEB_KEY_ROUTE}`,
	`GET ${OPENAPI_ROUTE}`,
]);
