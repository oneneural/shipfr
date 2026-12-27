import { createHash } from "node:crypto";
import {
	API_ACCESS,
	API_ACCESS_WRITE_WHEN,
	API_GUARD,
	API_ROUTES,
	API_VERSION,
	API_VERSION_HEADER,
	type ApiGuard,
	ERROR_CATEGORY,
	type ErrorCategory,
	EVENTS_ROUTE,
	type GuardedMethod,
	HTTP_STATUS,
	IMAGE_ROUTE,
	OPENAPI_ROUTE,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	type ShipfrApi,
	WEB_KEY_ROUTE,
} from "@shipfr/contracts";
import { z } from "zod";
import { BROWSER_ROUTES, LOCAL_ONLY } from "./browser-routes.ts";
import { INPUT_SCHEMAS } from "./schemas.ts";

type Method = keyof ShipfrApi;

/** A JSON value, as the reference holds it. */
export type Json = null | boolean | number | string | readonly Json[] | JsonObject;

/** A JSON object, as the reference holds it. */
export interface JsonObject {
	readonly [key: string]: Json;
}

/**
 * Each method's output, by its TypeScript name in `@shipfr/contracts` (`x-shipfr-type`): outputs are named, not
 * modelled (ADR 0035, call 8). A test checks it against `ShipfrApi`.
 */
const OUTPUT_TYPES: Readonly<Record<Method, string>> = {
	ackControl: "ControlAck",
	addAgent: "AgentChange",
	addComment: "CommentAdd",
	addEvidence: "EvidenceAdd",
	addGitLink: "GitLinkAdd",
	addProject: "AddProjectResult",
	answerRequest: "RequestResolve",
	appendDoc: "DocAppendResult",
	archiveProject: "ProjectArchiveResult",
	askRequest: "RequestAsk",
	bindRepository: "BindingResult",
	bulkEditIssues: "IssueBulkEdit",
	cancelExecution: "ControlCreate",
	checkHealth: "HealthReport",
	checkImportBundle: "BundleCheck",
	claimIssue: "IssueClaim",
	collectDiagnostics: "DiagnosticsBundle",
	createBackup: "BackupCreated",
	createCycle: "CycleCreate",
	createDoc: "DocWriteResult",
	createEpic: "EpicCreate",
	createIssue: "IssueCreate",
	createMilestone: "MilestoneCreate",
	createProject: "CreateProjectResult",
	createRelease: "ReleaseCreate",
	detachCheckout: "DetachCheckoutResult",
	editCycle: "CycleEdit",
	editEpic: "EpicEdit",
	editIssue: "IssueEdit",
	editMilestone: "MilestoneEdit",
	editRelease: "ReleaseEdit",
	editView: "ViewEdit",
	exportBundle: "BundleExport",
	home: "HomeInfo",
	importBacklog: "BacklogImportResult",
	importBundle: "BundleImportResult",
	importFile: "BundleImportResult",
	indexStatus: "IndexStatus",
	issueContext: "IssueContext",
	listActivity: "ActivityList",
	listAgents: "AgentList",
	listBackups: "BackupList",
	listComments: "CommentList",
	listControls: "ControlList",
	listCycles: "CycleList",
	listDocLinks: "DocLinks",
	listDocs: "DocList",
	listEpics: "EpicList",
	listEvidence: "EvidenceList",
	listExecutions: "ExecutionList",
	listGitLinks: "GitLinkList",
	listIssues: "IssueList",
	listLiveClaims: "LiveClaimList",
	listMilestones: "MilestoneList",
	listProjects: "ProjectList",
	listReleases: "ReleaseList",
	listRequests: "RequestList",
	listReviews: "ReviewList",
	listViews: "ViewList",
	mountDocs: "DocMountResult",
	moveUnfinished: "CycleMoveUnfinished",
	nextIssue: "NextIssue",
	postHandoff: "ExecutionPost",
	postProgress: "ExecutionPost",
	projectHome: "ProjectHome",
	pruneProject: "ProjectPrune",
	rankIssue: "IssueRank",
	rankMilestone: "MilestoneRank",
	readyIssues: "ReadyList",
	rebuildIndex: "IndexRebuild",
	releaseChangelog: "ReleaseChangelog",
	releaseClaim: "IssueClaim",
	releaseNotes: "ReleaseNotes",
	relocateProject: "RelocateProjectResult",
	removeAgent: "AgentChange",
	removeView: "ViewRemove",
	renameDoc: "DocRenameResult",
	renewClaim: "IssueClaim",
	resetClaims: "ClaimsReset",
	restoreBackup: "BackupRestored",
	resumeExecution: "ExecutionResume",
	retryExecution: "ControlCreate",
	reviewPlan: "ReviewAdd",
	revokeClaim: "IssueClaim",
	saveView: "ViewSave",
	search: "SearchResult",
	setHome: "SetHomeResult",
	setSettings: "SettingsSet",
	showAgent: "AgentProfile",
	showControl: "ControlShow",
	showCycle: "CycleShow",
	showDoc: "DocShow",
	showEpic: "EpicShow",
	showExecution: "ExecutionShow",
	showImage: "ImageShow",
	showIssue: "IssueShow",
	showMilestone: "MilestoneShow",
	showProject: "ProjectDetail",
	showRelease: "ReleaseShow",
	showRequest: "RequestShow",
	showSettings: "SettingsShow",
	showView: "ViewShow",
	showWorkflow: "WorkflowView",
	startExecution: "ExecutionStart",
	submitIssue: "IssueSubmit",
	unarchiveProject: "ProjectArchiveResult",
	unbindRepository: "BindingResult",
	unmountDocs: "DocMountResult",
	unregisterProject: "ProjectUnregisterResult",
	updateDoc: "DocWriteResult",
	upgradeProject: "ProjectUpgrade",
	useWorkflow: "WorkflowUse",
	validateWorkflow: "WorkflowView",
	withdrawRequest: "RequestResolve",
	workspace: "WorkspaceInfo",
};

/** The statuses a failure may have: each category's (`HTTP_STATUS`), and 401, 403 and 413 from the service's own checks. */
const FAILURE_STATUSES: readonly number[] = [
	...new Set([...Object.values(HTTP_STATUS), 401, 403, 413]),
].sort((a, b) => a - b);

/**
 * The statuses of a route that runs no method: a malformed or unsupported version (400, 422), a refusal (401, 403) and
 * a thrown error (500).
 */
const CHECK_STATUSES: readonly number[] = [400, 401, 403, 422, 500];

/** What the service's own checks answer at a status, beside the categories that have it. */
const CHECK_FAILURES: Readonly<Record<number, string>> = {
	401: "`service.refused`: no valid token for the route, or a credential in the URL",
	403: "`service.refused`: a foreign Host, Origin or peer, another user on this machine, a caller the service couldn't check (`owner_unchecked`: nothing ran, so send it again once), or a page off loopback on a route for this machine only; `access.read_only`: the read token on a write",
	413: "`limit.exceeded`: a body over `limits.request_bytes`",
};

const JSON_TYPE = "application/json";

const ref = (path: string): JsonObject => ({ $ref: `#/components/${path}` });

/** The failure answers a route may give, each the `Failure` envelope at its status. */
function failures(statuses: readonly number[]): JsonObject {
	return Object.fromEntries(
		statuses.map((status) => [String(status), ref(`responses/Failure${status}`)]),
	);
}

/** A success: the `Success` envelope, its `value` named by its TypeScript type. */
function success(type: string): JsonObject {
	return {
		description: `Success: \`ok\` is true and \`value\` is a \`${type}\`.`,
		headers: { [API_VERSION_HEADER]: ref("headers/ApiVersion") },
		content: {
			[JSON_TYPE]: {
				schema: {
					allOf: [ref("schemas/Success")],
					properties: { value: { type: "object", "x-shipfr-type": type } },
				},
			},
		},
	};
}

/** Who may call a route: the token always, the read token on a read, and a page on the browser's list. */
function security(read: boolean, page: boolean): Json[] {
	return [{ token: [] }, ...(read ? [{ read_token: [] }] : []), ...(page ? [{ browser: [] }] : [])];
}

/**
 * Whether a page may call a route without the token (ADR 0020, ADR 0023), and if so, whether only from this machine's
 * loopback when the service listens on the network: the `LOCAL_ONLY` routes, and the web key, which a page on the
 * network never gets (ADR 0033).
 */
function browser(route: string): JsonObject {
	return BROWSER_ROUTES.has(route)
		? { page: true, local_only: LOCAL_ONLY.has(route) || route === `GET ${WEB_KEY_ROUTE}` }
		: { page: false };
}

/** A guard as JSON: its class, the fields it reads, the mode it holds in and the modes that change it. */
function guardJson(guard: ApiGuard): JsonObject {
	return {
		class: guard.class,
		fields: [...guard.fields],
		...(guard.when === undefined ? {} : { when: { ...guard.when } }),
		...(guard.modes === undefined
			? {}
			: {
					modes: guard.modes.map((mode) => ({
						when: { ...mode.when },
						class: mode.class,
						fields: [...mode.fields],
					})),
				}),
	};
}

/**
 * A method's input as JSON Schema (draft 2020-12), the shape the service checks before core. zod marks a `readonly()`
 * value `readOnly`, which in a request would tell a client not to send it, so that mark is left out.
 */
function inputSchema(method: Method): Json {
	const schema = z.toJSONSchema(INPUT_SCHEMAS[method], {
		io: "input",
		target: "draft-2020-12",
		unrepresentable: "throw",
	});
	const { $schema: _dialect, ...rest } = schema as Record<string, unknown>;
	return withoutReadOnly(rest);
}

function withoutReadOnly(value: unknown): Json {
	if (Array.isArray(value)) return value.map(withoutReadOnly);
	if (typeof value !== "object" || value === null) return value as Json;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([key, entry]) => !(key === "readOnly" && typeof entry === "boolean"))
			.map(([key, entry]) => [key, withoutReadOnly(entry)]),
	);
}

/** One method's route: `POST`, its input as the body, its `Outcome` as the answer. */
function methodOperation(method: Method): JsonObject {
	const route = `POST ${API_ROUTES[method]}`;
	const writeWhen = API_ACCESS_WRITE_WHEN[method];
	const read = API_ACCESS[method] === "read";
	const guard = Object.hasOwn(API_GUARD, method) ? API_GUARD[method as GuardedMethod] : undefined;
	return {
		operationId: method,
		parameters: [ref("parameters/ApiVersion")],
		requestBody: { required: true, content: { [JSON_TYPE]: { schema: inputSchema(method) } } },
		responses: { "200": success(OUTPUT_TYPES[method]), ...failures(FAILURE_STATUSES) },
		security: security(read, BROWSER_ROUTES.has(route)),
		"x-shipfr-access": {
			class: API_ACCESS[method],
			...(writeWhen === undefined ? {} : { write_when: writeWhen }),
		},
		"x-shipfr-browser": browser(route),
		...(guard === undefined ? {} : { "x-shipfr-guard": guardJson(guard) }),
		"x-shipfr-type": OUTPUT_TYPES[method],
	};
}

/** The routes beyond the methods: the status, the event stream, the images, this reference, the web key and the stop. */
function otherPaths(): Record<string, JsonObject> {
	const version = ref("parameters/ApiVersion");
	const versioned = { [API_VERSION_HEADER]: ref("headers/ApiVersion") };
	const query = (name: string, required: boolean, description: string): JsonObject => ({
		name,
		in: "query",
		required,
		description,
		schema: { type: "string" },
	});
	return {
		[SERVICE_STATUS_ROUTE]: {
			get: {
				operationId: "serviceStatus",
				description: "The service's status, with the API version it serves (`api_version`).",
				parameters: [version],
				responses: { "200": success("ServiceStatus"), ...failures(CHECK_STATUSES) },
				security: security(true, true),
				"x-shipfr-browser": browser(`GET ${SERVICE_STATUS_ROUTE}`),
				"x-shipfr-type": "ServiceStatus",
			},
		},
		[EVENTS_ROUTE]: {
			get: {
				operationId: "events",
				description:
					"The changes the service publishes, as server-sent events: each event's `event` is its `type` and its `id` the cursor to resume from.",
				parameters: [
					version,
					{
						name: "Last-Event-ID",
						in: "header",
						required: false,
						description: "The cursor of the last event seen, to resume after it.",
						schema: { type: "string" },
					},
				],
				responses: {
					"200": {
						description: "A stream of `ServiceEvent`s.",
						headers: versioned,
						content: { "text/event-stream": { schema: { type: "string" } } },
					},
					...failures(CHECK_STATUSES),
				},
				security: security(true, true),
				"x-shipfr-browser": browser(`GET ${EVENTS_ROUTE}`),
				"x-shipfr-type": "ServiceEvent",
			},
		},
		[IMAGE_ROUTE]: {
			get: {
				operationId: "image",
				description:
					"An image a document or an issue body shows, by `showImage`'s rules: its bytes, or its refusal as a `Failure`.",
				parameters: [
					version,
					query("project", true, "The project: a key, a UID or a path."),
					query("src", true, "The image's address as the Markdown names it."),
					query(
						"document",
						false,
						"The document that names it, by its path; none for an issue body.",
					),
				],
				responses: {
					"200": {
						description: "The image's bytes, typed by what they are.",
						headers: versioned,
						content: { "image/*": {} },
					},
					...failures(FAILURE_STATUSES),
				},
				security: security(true, true),
				"x-shipfr-browser": browser(`GET ${IMAGE_ROUTE}`),
			},
		},
		[OPENAPI_ROUTE]: {
			get: {
				operationId: "apiReference",
				description: "This document: the reference the service was built with.",
				parameters: [version],
				responses: {
					"200": {
						description: "The OpenAPI document.",
						headers: versioned,
						content: { [JSON_TYPE]: { schema: { type: "object" } } },
					},
					...failures(CHECK_STATUSES),
				},
				security: security(true, true),
				"x-shipfr-browser": browser(`GET ${OPENAPI_ROUTE}`),
			},
		},
		[WEB_KEY_ROUTE]: {
			get: {
				operationId: "webKey",
				description:
					"The key the web app seals its private cookies with, never cached. A page gets it from this machine's loopback only; the read token never.",
				parameters: [version],
				responses: {
					"200": success("WebKey"),
					...failures([...CHECK_STATUSES, 404, 503].sort((a, b) => a - b)),
				},
				security: security(false, true),
				"x-shipfr-browser": browser(`GET ${WEB_KEY_ROUTE}`),
				"x-shipfr-type": "WebKey",
			},
		},
		[SERVICE_STOP_ROUTE]: {
			post: {
				operationId: "stopService",
				description:
					"Stops the service once the requests in flight have been answered, this one included.",
				parameters: [version],
				requestBody: {
					required: false,
					content: { [JSON_TYPE]: { schema: { type: "object" } } },
				},
				responses: { "200": success("ServiceStop"), ...failures(CHECK_STATUSES) },
				security: security(false, false),
				"x-shipfr-browser": browser(`POST ${SERVICE_STOP_ROUTE}`),
				"x-shipfr-type": "ServiceStop",
			},
		},
	};
}

const DESCRIPTION = `The local ShipFR service's HTTP API, on http://127.0.0.1:<port> (the address in the data folder's service/service.json, or \`shipfr service status\`). The hand-written guide is packages/service/docs/http-api.md in the ShipFR repository.

Every route answers JSON: a method's \`Outcome\`, \`{ ok: true, value, warnings }\` or \`{ ok: false, error }\`, a failure at its category's status. Within API ${API_VERSION.split(".")[0]} only additions are made: a client treats an unknown error code as its category, an unknown output key as absent and an unknown event kind as "something changed".

Request bodies are the shape the service checks before ShipFR's rules, not the rules that join keys. Outputs are named, not modelled: \`value\` is an open object whose \`x-shipfr-type\` names its TypeScript type in @shipfr/contracts.

Extensions: \`x-shipfr-access\` is \`read\` or \`write\` (a write is refused to the read token), with \`write_when\`, the input key that makes a read write; \`x-shipfr-browser\` says whether a page may call the route without the token, and \`local_only\`, with the network setting on, from this machine's loopback only; \`x-shipfr-guard\` is how a write keeps a caller from changing what it didn't see (its class, the input fields it reads, the mode it holds in and the modes that change it); \`x-shipfr-type\` names the output.`;

/** Builds the reference. */
function build(): JsonObject {
	const paths: Record<string, JsonObject> = otherPaths();
	for (const method of Object.keys(API_ROUTES) as Method[]) {
		paths[API_ROUTES[method]] = { post: methodOperation(method) };
	}
	const codes = (Object.keys(ERROR_CATEGORY) as (keyof typeof ERROR_CATEGORY)[]).sort();
	const categories = (Object.keys(HTTP_STATUS) as ErrorCategory[]).sort();
	const responses = Object.fromEntries(
		FAILURE_STATUSES.map((status) => {
			const named = categories.filter((category) => HTTP_STATUS[category] === status);
			const said = [
				...(named.length === 0 ? [] : [named.map((category) => `\`${category}\``).join(", ")]),
				...(Object.hasOwn(CHECK_FAILURES, status) ? [CHECK_FAILURES[status]] : []),
			];
			return [
				`Failure${status}`,
				{
					description: `A failure: ${said.join("; ")}.`,
					headers: { [API_VERSION_HEADER]: ref("headers/ApiVersion") },
					content: { [JSON_TYPE]: { schema: ref("schemas/Failure") } },
				},
			];
		}),
	);
	return {
		openapi: "3.1.0",
		info: {
			title: "ShipFR local HTTP API",
			version: API_VERSION,
			description: DESCRIPTION,
			license: { name: "AGPL-3.0-or-later", identifier: "AGPL-3.0-or-later" },
		},
		security: security(true, true),
		paths,
		components: {
			parameters: {
				ApiVersion: {
					name: API_VERSION_HEADER,
					in: "header",
					required: false,
					description:
						"The API version the program was written for, `<major>.<minor>`. Another major or a newer minor is refused with `api.version_unsupported` (422) before the route runs; without it nothing is checked.",
					schema: { type: "string", examples: [API_VERSION] },
				},
			},
			headers: {
				ApiVersion: {
					description: "The API version that made the answer, on every answer under /v1/.",
					schema: { type: "string", examples: [API_VERSION] },
				},
			},
			responses,
			schemas: {
				Outcome: { oneOf: [ref("schemas/Success"), ref("schemas/Failure")] },
				Success: {
					type: "object",
					required: ["ok", "value", "warnings"],
					properties: {
						ok: { const: true },
						value: {},
						warnings: { type: "array", items: ref("schemas/Diagnostic") },
						worktree: {
							type: "string",
							description:
								"The Git worktree the call ran in, when it reached the project's checkout from another.",
						},
						binding: { type: "object", "x-shipfr-type": "BindingRoute" },
						checkout: {
							type: "string",
							description:
								"The attached checkout the call ran in, when it reached the registered one from there.",
						},
					},
				},
				Failure: {
					type: "object",
					required: ["ok", "error"],
					properties: { ok: { const: false }, error: ref("schemas/ShipfrError") },
				},
				ShipfrError: {
					type: "object",
					required: ["code", "message"],
					properties: {
						code: ref("schemas/ErrorCode"),
						message: { type: "string" },
						hint: { type: "string", description: "The next step." },
						details: { type: "object", description: "Machine-readable facts about the failure." },
						category: {
							...ref("schemas/ErrorCategory"),
							description: "The code's category, for a program that doesn't know the code.",
						},
					},
				},
				ErrorCode: {
					type: "string",
					enum: codes,
					description:
						"Each code's category is in `x-shipfr-errors`, and each category's status in `x-shipfr-statuses`.",
				},
				ErrorCategory: { type: "string", enum: categories },
				Diagnostic: { type: "object", "x-shipfr-type": "Diagnostic" },
			},
			securitySchemes: {
				token: {
					type: "http",
					scheme: "bearer",
					description:
						"The service token, `token` in service/service.json (mode 0600), new at each start: every route.",
				},
				read_token: {
					type: "http",
					scheme: "bearer",
					description:
						"The read token, `read_token` in the same file, new at each start: the reads, the status, the event stream, the images and this reference. A write is refused with `access.read_only` (403).",
				},
				browser: {
					type: "apiKey",
					in: "header",
					name: "Origin",
					description:
						"No credential: the service's own pages, on the routes whose `x-shipfr-browser.page` is true. A POST carries the service's Origin and a JSON Content-Type, and `Sec-Fetch-Site`, when sent, is `same-origin`.",
				},
			},
			"x-shipfr-errors": Object.fromEntries(codes.map((code) => [code, ERROR_CATEGORY[code]])),
			"x-shipfr-statuses": Object.fromEntries(
				categories.map((category) => [category, HTTP_STATUS[category]]),
			),
		},
	};
}

let built: JsonObject | undefined;

/**
 * The API's reference (ADR 0035): an OpenAPI 3.1 document built from the routes (`API_ROUTES`), the input schemas,
 * `API_ACCESS`, `API_GUARD`, the browser's list and the error tables. `GET /v1/openapi.json` answers it, and
 * `pnpm api:reference` writes it to `docs/openapi.json`.
 */
export function apiReference(): JsonObject {
	built ??= build();
	return built;
}

/** A JSON value as the reference's file holds it: keys sorted, two-space indent and a final newline, so its bytes are stable. */
export function referenceText(value: Json): string {
	return `${JSON.stringify(sorted(value), null, 2)}\n`;
}

function sorted(value: Json): Json {
	if (Array.isArray(value)) return value.map(sorted);
	if (typeof value !== "object" || value === null) return value;
	const object = value as JsonObject;
	return Object.fromEntries(
		Object.keys(object)
			.sort()
			.map((key) => [key, sorted(object[key] as Json)]),
	);
}

/** One API version's reference, as `test/fixtures/api/versions.json` records it (ADR 0035). */
export interface RecordedVersion {
	readonly version: string;
	/** `routesDigest` of the reference that version froze. */
	readonly sha256: string;
	/**
	 * SHA-256 of its released fixture's bytes, `test/fixtures/api/v<version>.json`, recorded when the fixture is added, so
	 * no part of the fixture (its components included) changes after.
	 */
	readonly fixture?: string;
}

/**
 * The digest a version records (ADR 0035): SHA-256 of the reference's `paths` without their descriptions, as
 * `referenceText` writes them: the routes, their inputs and their guards, which change only with the minor. A new error
 * code (in `components`) or a reworded description changes the file, not the digest.
 */
export function routesDigest(reference: JsonObject): string {
	return createHash("sha256")
		.update(referenceText(withoutDescriptions(reference.paths ?? {})))
		.digest("hex");
}

/** A value without its `description` texts: a key whose value is a schema (a property named so) is kept. */
function withoutDescriptions(value: Json): Json {
	if (Array.isArray(value)) return value.map(withoutDescriptions);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value as JsonObject)
			.filter(([key, entry]) => !(key === "description" && typeof entry === "string"))
			.map(([key, entry]) => [key, withoutDescriptions(entry)]),
	);
}
