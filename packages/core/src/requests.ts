import {
	type Diagnostic,
	type Outcome,
	type ProjectDetail,
	REQUEST_OPTION_DESCRIPTION_MAX,
	REQUEST_OPTION_KEY_MAX,
	REQUEST_OPTION_LABEL_MAX,
	REQUEST_OPTIONS_MAX,
	REQUEST_OPTIONS_MIN,
	REQUEST_TITLE_MAX,
	REQUEST_TO_MAX,
	REQUESTS_FOLDER,
	type RequestAnswerBy,
	type RequestKind,
	type RequestOption,
	type RequestState,
	type RequestView,
	type ResolutionFault,
	type ResolutionOutcome,
	type ResolutionView,
	type UnverifiedReason,
} from "@shipfr/contracts";
import { isRevisionOf, planText, resolutionSealMessage } from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import { ownedText, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import {
	type FileRules,
	hasError,
	locate,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { ISSUE_ID_SOURCE, normalizeIssueId } from "./issue-ids.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader, ReviewSeals, SourceRead } from "./ports.ts";
import { recordNameCheck } from "./record-names.ts";
import { suspectedInSource } from "./secret-writes.ts";
import {
	extensions,
	isSingleLine,
	oneOf,
	singleLine,
	timestamp,
	uid,
	type ValueCheck,
} from "./values.ts";

// Requests to people and their resolutions (ADR 0029): one file each in `.shipfr/requests/`, read and judged here.

/** A request's ID as ShipFR writes it: the issue's readable ID, `-q` and a number: `ATL-44-q1`. */
const REQUEST_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-q([1-9][0-9]*)$`);
const requestNameProblems = recordNameCheck(REQUEST_ID);

/** The suffix of a resolution's ID, after its request's. */
const RESOLUTION_SUFFIX = "-resolution";

/** A resolution's ID: its request's ID and `-resolution`. */
const RESOLUTION_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-q([1-9][0-9]*)${RESOLUTION_SUFFIX}$`);

/** An execution's ID (ADR 0014). */
const EXECUTION_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-e([1-9][0-9]*)$`);

/** A request ID as a person types it: any case, leading zeros allowed. */
const REQUEST_ID_ANY_CASE = /^(.+)-q0*([1-9][0-9]*)$/i;

const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An option's key (ADR 0029). */
export const OPTION_KEY = new RegExp(`^[a-z0-9][a-z0-9-]{0,${REQUEST_OPTION_KEY_MAX - 1}}$`);

const REVISION = /^sha256:[0-9a-f]{64}$/;
const SEAL = /^hmac-sha256:[0-9a-f]{64}$/;

const KINDS: readonly RequestKind[] = ["question", "decision"];
const ANSWER_BY: readonly RequestAnswerBy[] = ["person", "anyone"];
const OUTCOMES: readonly ResolutionOutcome[] = ["answered", "withdrawn"];

/** The number of characters (code points) of a text, as ADR 0029's bounds count them. */
export function characters(text: string): number {
	return [...text].length;
}

/**
 * Whether `via` is a person's surface (ADR 0029): the web page, the CLI in a terminal, or MCP elicitation (the client
 * shows the form to its user, not to the model).
 */
export function isPersonVia(via: string | null | undefined): boolean {
	return via === "web" || via === "terminal" || isElicitedVia(via);
}

/** Whether `via` is MCP elicitation's (ADR 0029, call 3): `elicitation`, or `elicitation <client>`. */
function isElicitedVia(via: string | null | undefined): boolean {
	return via === "elicitation" || (via?.startsWith("elicitation ") ?? false);
}

/** Whether two attributions are the same asker: the same actor, or the same agent profile when both have one. */
export function sameAsker(
	a: { readonly actor: string | null; readonly agent: string | null },
	b: { readonly actor: string | null; readonly agent: string | null },
): boolean {
	return (a.actor !== null && a.actor === b.actor) || (a.agent !== null && a.agent === b.agent);
}

/**
 * Whether an answer is the asker's own (ADR 0029), when it is written and when it is counted: it has the asker's agent
 * profile, or the asker's name from a surface that isn't a person's. On a person's surface the name alone says nothing:
 * an agent started without a name of its own asks under the OS user's, which is the person's who answers.
 */
export function isOwnAnswer(
	request: { readonly actor: string | null; readonly agent: string | null },
	answer: {
		readonly actor: string | null;
		readonly agent: string | null;
		readonly via: string | null;
	},
): boolean {
	if (request.agent !== null && request.agent === answer.agent) return true;
	return sameAsker(request, answer) && !isPersonVia(answer.via);
}

/** The request ID a file name is (`ATL-44-q1` for `ATL-44-q1.md`), or null; a resolution's name is not one. */
export function requestNameId(name: string): string | null {
	if (!name.endsWith(".md")) return null;
	const id = name.slice(0, -3);
	return REQUEST_ID.test(id) ? id : null;
}

/** The file name of a request's resolution. */
export function resolutionName(requestId: string): string {
	return `${requestId}${RESOLUTION_SUFFIX}.md`;
}

/** The request file a resolution's file name answers (`ATL-44-q1.md` for `ATL-44-q1-resolution.md`), or null. */
export function requestOfResolution(name: string): string | null {
	const suffix = `${RESOLUTION_SUFFIX}.md`;
	return name.endsWith(suffix) ? `${name.slice(0, -suffix.length)}.md` : null;
}

/** The issue ID a request ID starts with. */
export function issueIdOf(requestId: string): string | null {
	return REQUEST_ID.exec(requestId)?.[1] ?? null;
}

function numberOf(id: string | null): number | null {
	const match = id === null ? null : REQUEST_ID.exec(id);
	return match === null || match === undefined ? null : Number(match[2]);
}

/** What a reference to a request names: its ID in written form, or its UID. */
export type RequestRef =
	| { readonly kind: "id"; readonly id: string }
	| { readonly kind: "uid"; readonly uid: string };

/** A request ID (any case, `atl-044-q01` is `ATL-44-q1`) or UID. */
export function parseRequestRef(ref: unknown): Outcome<RequestRef> {
	const text = typeof ref === "string" ? ref.trim() : "";
	if (UID_ANY_CASE.test(text)) return success({ kind: "uid", uid: text.toLowerCase() });
	const match = REQUEST_ID_ANY_CASE.exec(text);
	const issue = match === null ? null : normalizeIssueId(match[1] ?? "");
	if (match === null || issue === null) {
		return failure(
			"invalid_input",
			`${JSON.stringify(ref)} is not a request: give its ID, such as ATL-44-q1, or its UID.`,
			{ details: { field: "id" } },
		);
	}
	return success({ kind: "id", id: `${issue}-q${match[2]}` });
}

const requestId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-q1" }
		: REQUEST_ID.test(value)
			? null
			: { code: "validation.bad_value", expected: "an issue's ID, -q and a number (ATL-44-q1)" };

const resolutionId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-q1-resolution" }
		: RESOLUTION_ID.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a request's ID and -resolution (ATL-44-q1-resolution)",
				};

const executionId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "an execution ID such as ATL-44-e1" }
		: EXECUTION_ID.test(value)
			? null
			: { code: "validation.bad_value", expected: "an issue's ID, -e and a number (ATL-44-e1)" };

const agentName: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a profile name" }
		: AGENT_NAME.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a profile name: a lowercase letter, then lowercase letters, digits and -",
				};

/** One line of 1 to `max` characters. */
function lineOf(max: number): ValueCheck {
	return (value) => {
		if (typeof value !== "string") return { code: "validation.wrong_type", expected: "a string" };
		return value.trim() !== "" && isSingleLine(value) && characters(value) <= max
			? null
			: {
					code: "validation.bad_value",
					expected: `one line of 1 to ${max} characters`,
				};
	};
}

const options: ValueCheck = (value) => {
	const expected = `a list of ${REQUEST_OPTIONS_MIN} to ${REQUEST_OPTIONS_MAX} mappings of key, label and an optional description, keys unique`;
	if (!Array.isArray(value)) return { code: "validation.wrong_type", expected };
	// An empty list is the same as none (ADR 0001): a decision's is judged against its kind after.
	if (value.length === 0) return null;
	if (value.length < REQUEST_OPTIONS_MIN || value.length > REQUEST_OPTIONS_MAX) {
		return { code: "validation.bad_value", expected };
	}
	const keys = new Set<string>();
	for (const item of value) {
		if (item === null || typeof item !== "object" || Array.isArray(item)) {
			return { code: "validation.bad_value", expected };
		}
		const { key, label, description, ...rest } = item as Record<string, unknown>;
		const fits =
			Object.keys(rest).length === 0 &&
			typeof key === "string" &&
			OPTION_KEY.test(key) &&
			!keys.has(key) &&
			lineOf(REQUEST_OPTION_LABEL_MAX)(label) === null &&
			(description === undefined ||
				description === null ||
				lineOf(REQUEST_OPTION_DESCRIPTION_MAX)(description) === null);
		if (!fits) return { code: "validation.bad_value", expected };
		keys.add(key as string);
	}
	return null;
};

const optionKey: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "an option's key" }
		: OPTION_KEY.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected:
						"an option's key: a lowercase letter or digit, then lowercase letters, digits and -",
				};

const revision: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a revision string (sha256: and 64 hex digits)" }
		: REVISION.test(value)
			? null
			: { code: "validation.bad_value", expected: "sha256: and 64 lowercase hex digits" };

export const sealValue: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a seal string (hmac-sha256: and 64 hex digits)" }
		: SEAL.test(value)
			? null
			: { code: "validation.bad_value", expected: "hmac-sha256: and 64 lowercase hex digits" };

/** ADR 0029's frontmatter of a request file; `options` against `kind` is checked after. */
export const REQUEST_RULES: FileRules = {
	noun: "The request",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: requestId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		kind: { required: true, check: oneOf(KINDS) },
		title: { required: true, check: lineOf(REQUEST_TITLE_MAX) },
		options: { required: false, check: options },
		answer_by: { required: true, check: oneOf(ANSWER_BY) },
		to: { required: false, check: lineOf(REQUEST_TO_MAX) },
		execution: { required: false, check: executionId },
		actor: { required: true, check: singleLine },
		agent: { required: false, check: agentName },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		created_at: { required: true, check: timestamp },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** ADR 0029's frontmatter of a resolution file; `option` against `outcome` is checked after. */
export const RESOLUTION_RULES: FileRules = {
	noun: "The resolution",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: resolutionId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		request_uid: { required: true, check: uid },
		request_revision: { required: true, check: revision },
		outcome: { required: true, check: oneOf(OUTCOMES) },
		option: { required: false, check: optionKey },
		actor: { required: true, check: singleLine },
		agent: { required: false, check: agentName },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		created_at: { required: true, check: timestamp },
		seal: { required: false, check: sealValue },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** A request file as read and checked on its own. */
interface RequestFile {
	readonly name: string;
	readonly file: string;
	readonly revision: string | null;
	/** The bytes read, which `revision` names; null when the file or its reader gives none. */
	readonly bytes: Uint8Array | null;
	readonly uid: string | null;
	readonly id: string | null;
	readonly issueUid: string | null;
	readonly kind: RequestKind | null;
	readonly title: string | null;
	readonly options: readonly RequestOption[];
	readonly answerBy: RequestAnswerBy | null;
	readonly to: string | null;
	readonly execution: string | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly createdAt: string | null;
	readonly body: string | null;
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/** A resolution file as read and checked on its own, its seal checked against this machine's key. */
interface ResolutionFile {
	readonly name: string;
	readonly file: string;
	readonly revision: string | null;
	readonly uid: string | null;
	readonly id: string | null;
	readonly issueUid: string | null;
	readonly requestUid: string | null;
	readonly requestRevision: string | null;
	readonly outcome: ResolutionOutcome | null;
	readonly option: string | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly createdAt: string | null;
	/** The text (blank lines at both ends dropped, LF line endings); null when empty or the file can't be parsed. */
	readonly body: string | null;
	readonly unverified: UnverifiedReason | null;
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/** A request with its resolution file, if it has one. */
export interface RequestRecord {
	readonly request: RequestFile;
	readonly resolution: ResolutionFile | null;
}

/** A request file as it is on disk (ADR 0029): its values where they follow their rule, and every problem. */
export function viewRequestFile(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
): RequestFile {
	const file = `${REQUESTS_FOLDER}/${name}`;
	const none = {
		name,
		file,
		uid: null,
		id: null,
		issueUid: null,
		kind: null,
		title: null,
		options: [],
		answerBy: null,
		to: null,
		execution: null,
		actor: null,
		agent: null,
		via: null,
		session: null,
		createdAt: null,
		body: null,
		valid: false,
	};
	if (read.kind === "unreadable") {
		return {
			...none,
			revision: null,
			bytes: null,
			diagnostics: [unreadableDiagnostic(file, read)],
		};
	}
	const { source } = read;
	const bytes = read.bytes ?? null;
	if (!source.ok) {
		return { ...none, revision: source.revision, bytes, diagnostics: source.diagnostics };
	}
	const validation = validateFrontmatter(source, REQUEST_RULES);
	const at = locate(source);
	const diagnostics: Diagnostic[] = [...validation.diagnostics];
	const value = <T>(key: string): T | null =>
		validation.brokenKeys.has(key) ? null : ((source.data[key] as T | undefined) ?? null);
	checkProject(value<string>("project_uid"), owner, diagnostics, at);
	const id = value<string>("id");
	diagnostics.push(...requestNameProblems(name, id, at));
	const kind = value<RequestKind>("kind");
	const given = source.data.options;
	const empty = Array.isArray(given) && given.length === 0;
	const hasOptions = given !== undefined && given !== null && !empty;
	if (kind === "decision" && empty) {
		diagnostics.push({
			code: "validation.bad_value",
			severity: "error",
			message: `A decision needs ${REQUEST_OPTIONS_MIN} to ${REQUEST_OPTIONS_MAX} \`options\`; found an empty list.`,
			...at("options"),
		});
	} else if (kind === "decision" && !hasOptions && !validation.brokenKeys.has("options")) {
		diagnostics.push({
			code: "validation.missing_key",
			severity: "error",
			message: "`options` is required for a decision.",
			...at("options"),
		});
	}
	if (kind === "question" && hasOptions) {
		diagnostics.push({
			code: "validation.bad_value",
			severity: "error",
			message:
				"A question has no `options`: it is answered in text. Make it a decision, or remove them.",
			...at("options"),
		});
	}
	// A secret written outside ShipFR (ADR 0033): warned where it is, never shown.
	diagnostics.push(...suspectedInSource(file, source));
	const ordered = sortDiagnostics(diagnostics);
	return {
		name,
		file,
		revision: source.revision,
		bytes,
		uid: value("uid"),
		id,
		issueUid: value("issue_uid"),
		kind,
		title: value("title"),
		options: optionsOf(value("options")),
		answerBy: value("answer_by"),
		to: value("to"),
		execution: value("execution"),
		actor: value("actor"),
		agent: value("agent"),
		via: value("via"),
		session: value("session"),
		createdAt: value("created_at"),
		body: planText(source.body) ?? "",
		diagnostics: ordered,
		valid: !hasError(ordered),
	};
}

function optionsOf(value: unknown): RequestOption[] {
	if (!Array.isArray(value)) return [];
	return value.map((item) => {
		const { key, label, description } = item as Record<string, string | null | undefined>;
		return { key: key as string, label: label as string, description: description ?? null };
	});
}

function checkProject(
	project: string | null,
	owner: ProjectOwner,
	diagnostics: Diagnostic[],
	at: (key: string) => { key: string; line?: number },
): void {
	if (project !== null && !ownsProjectUid(owner, project)) {
		diagnostics.push({
			code: "validation.project_mismatch",
			severity: "error",
			message: `\`project_uid\` is ${project}, but the project's descriptor has ${ownedText(owner)}.`,
			...at("project_uid"),
		});
	}
}

/**
 * A resolution file as it is on disk (ADR 0029): its values, every problem, and whether its seal checks with this
 * machine's key. A resolution is never repaired. With its `request`, a `request_uid` or `issue_uid` naming another is
 * `validation.bad_value`, so the file is invalid and resolves nothing.
 */
export async function viewResolutionFile(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
	seals: Pick<ReviewSeals, "check">,
	request?: Pick<RequestFile, "uid" | "issueUid">,
): Promise<ResolutionFile> {
	const judged = resolutionFileOf(name, read, owner, request);
	// The seal is checked on a valid file only: an invalid one never counts, whatever its seal.
	if (!judged.valid || read.kind !== "read" || !read.source.ok) return judged;
	const { source } = read;
	const seal = typeof source.data.seal === "string" ? source.data.seal : null;
	if (seal === null) return { ...judged, unverified: "no_seal" };
	const checked = await seals.check(resolutionSealMessage(source.data, source.body), seal, {
		// Trusted keys are listed by the project's own UID: a fork's carried records verify with this machine's key
		// only (ADR 0034).
		projectUid: owner.uid,
		path: judged.file,
		sha256: source.revision.slice("sha256:".length),
	});
	return { ...judged, unverified: checked === "verified" ? null : checked };
}

/**
 * A resolution file judged by its own rules alone (and against its `request` when given), its seal not checked
 * (`unverified` null). The format upgrade judges a resolution by these rules (ADR 0032).
 */
export function resolutionFileOf(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
	request?: Pick<RequestFile, "uid" | "issueUid">,
): ResolutionFile {
	const file = `${REQUESTS_FOLDER}/${name}`;
	const none = {
		name,
		file,
		uid: null,
		id: null,
		issueUid: null,
		requestUid: null,
		requestRevision: null,
		outcome: null,
		option: null,
		actor: null,
		agent: null,
		via: null,
		session: null,
		createdAt: null,
		body: null,
		unverified: null,
		valid: false,
	};
	if (read.kind === "unreadable") {
		return { ...none, revision: null, diagnostics: [unreadableDiagnostic(file, read)] };
	}
	const { source } = read;
	if (!source.ok) return { ...none, revision: source.revision, diagnostics: source.diagnostics };
	const validation = validateFrontmatter(source, RESOLUTION_RULES);
	const at = locate(source);
	const diagnostics: Diagnostic[] = [...validation.diagnostics];
	const value = <T>(key: string): T | null =>
		validation.brokenKeys.has(key) ? null : ((source.data[key] as T | undefined) ?? null);
	checkProject(value<string>("project_uid"), owner, diagnostics, at);
	const id = value<string>("id");
	if (id !== null && `${id}.md` !== name) {
		diagnostics.push({
			code: "identity.file_name_mismatch",
			severity: "warning",
			message: `The file is named ${name}, but its \`id\` is ${id}.`,
			...at("id"),
		});
	}
	const outcome = value<ResolutionOutcome>("outcome");
	const option = value<string>("option");
	if (outcome === "withdrawn" && option !== null) {
		diagnostics.push({
			code: "validation.bad_value",
			severity: "error",
			message: "A withdrawal names no `option`.",
			...at("option"),
		});
	}
	if (request !== undefined) {
		for (const [key, want] of [
			["request_uid", request.uid],
			["issue_uid", request.issueUid],
		] as const) {
			const given = value<string>(key);
			if (given === null || want === null || given === want) continue;
			diagnostics.push({
				code: "validation.bad_value",
				severity: "error",
				message: `\`${key}\` is ${given}, but the request's ${key === "request_uid" ? "`uid`" : "`issue_uid`"} is ${want}: the resolution resolves nothing.`,
				...at(key),
			});
		}
	}
	// A secret written outside ShipFR (ADR 0033): warned where it is, never shown.
	diagnostics.push(...suspectedInSource(file, source));
	const ordered = sortDiagnostics(diagnostics);
	return {
		name,
		file,
		revision: source.revision,
		uid: value("uid"),
		id,
		issueUid: value("issue_uid"),
		requestUid: value("request_uid"),
		requestRevision: value("request_revision"),
		outcome,
		option,
		actor: value("actor"),
		agent: value("agent"),
		via: value("via"),
		session: value("session"),
		createdAt: value("created_at"),
		body: planText(source.body),
		unverified: null,
		diagnostics: ordered,
		valid: !hasError(ordered),
	};
}

/** Why a resolution doesn't resolve its request (ADR 0029, "When a resolution counts"), or null when it does. */
function faultOf(request: RequestFile, resolution: ResolutionFile): ResolutionFault | null {
	if (!resolution.valid || request.uid === null || resolution.requestUid !== request.uid) {
		return "invalid";
	}
	if (resolution.unverified !== null) return resolution.unverified;
	if (resolution.outcome === "withdrawn") {
		return sameAsker(request, resolution) || isPersonVia(resolution.via) ? null : "not_a_person";
	}
	if (isOwnAnswer(request, resolution)) return "own_request";
	if (request.answerBy !== "anyone" && !isPersonVia(resolution.via)) return "not_a_person";
	if (request.kind === "decision") {
		return request.options.some((option) => option.key === resolution.option) ? null : "bad_answer";
	}
	return resolution.option === null && resolution.body !== null ? null : "bad_answer";
}

/** Each fault's note; an invalid resolution has none, since its errors say what is wrong. */
const FAULT_MESSAGE: Readonly<Record<Exclude<ResolutionFault, "invalid">, string>> = {
	no_seal:
		"The resolution has no seal: ShipFR didn't write it, so it doesn't resolve the request. Remove it by hand to answer here.",
	bad_seal:
		"The resolution's seal doesn't match what it says: it was edited, or written by something else, so it doesn't resolve the request. Remove it by hand to answer here.",
	no_key:
		"This machine has no key to check the resolution's seal (it was written on another machine, or the key was lost), so it doesn't resolve the request here.",
	own_request:
		"The resolution is an answer by the request's own asker, not from a person's surface (the web, a terminal or MCP elicitation), so it doesn't count. Remove it by hand to answer here.",
	not_a_person:
		"The request needs a person, and the resolution came from a surface that isn't a person's (the web, a terminal or MCP elicitation), so it doesn't count.",
	bad_answer:
		"The answer doesn't fit the request: a decision's answer names one of its options, a question's has text.",
};

/** A request's state, and its resolution judged against it. */
export function judge(record: RequestRecord): {
	readonly state: RequestState;
	readonly resolution: ResolutionView | null;
} {
	const { request, resolution } = record;
	if (resolution === null) return { state: "pending", resolution: null };
	const fault = faultOf(request, resolution);
	// The seal covers \`request_revision\`, so it is what the person was shown; a request edited after it (requests
	// aren't sealed) keeps the answer, flagged, and never shows an edited option label as the one chosen. Line endings
	// alone, which Git converts, are no edit.
	const changed =
		resolution.requestRevision !== null &&
		request.revision !== null &&
		resolution.requestRevision !== request.revision &&
		(request.bytes === null || !isRevisionOf(request.bytes, resolution.requestRevision));
	const notes: Diagnostic[] = [
		...(fault === null || fault === "invalid"
			? []
			: [
					{
						code: "request.resolution_ignored" as const,
						severity: "note" as const,
						message: FAULT_MESSAGE[fault],
					},
				]),
		...(changed
			? [
					{
						code: "request.changed_since_answer" as const,
						severity: "warning" as const,
						message: `The request changed since it was ${resolution.outcome === "withdrawn" ? "withdrawn" : "answered"}: it was ${shortRevision(resolution.requestRevision)} then and is ${shortRevision(request.revision)} now. Read the ${resolution.outcome === "withdrawn" ? "withdrawal" : "answer"} against what was asked then${resolution.option === null ? "" : `: the option chosen was \`${resolution.option}\``}.`,
					},
				]
			: []),
	];
	const view: ResolutionView = {
		id: resolution.id ?? resolution.name.replace(/\.md$/, ""),
		uid: resolution.uid,
		file: resolution.file,
		outcome: resolution.outcome,
		option: resolution.option,
		option_label: changed
			? null
			: (request.options.find((option) => option.key === resolution.option)?.label ?? null),
		request_revision: resolution.requestRevision,
		request_changed: changed,
		actor: resolution.actor,
		agent: resolution.agent,
		via: resolution.via,
		session: resolution.session,
		created_at: resolution.createdAt,
		body: resolution.body,
		counts: fault === null,
		fault,
		revision: resolution.revision,
		diagnostics: sortDiagnostics([...resolution.diagnostics, ...notes]),
	};
	const state: RequestState =
		fault === null ? (resolution.outcome === "withdrawn" ? "withdrawn" : "answered") : "pending";
	return { state, resolution: view };
}

/** A request as results show it, with its issue's readable ID when the project has that issue. */
export function requestViewOf(
	record: RequestRecord,
	issueIds: ReadonlyMap<string, string | null>,
): RequestView {
	const { request } = record;
	const { state, resolution } = judge(record);
	const id = request.id ?? requestNameId(request.name) ?? request.name.replace(/\.md$/, "");
	return {
		id,
		uid: request.uid,
		file: request.file,
		issue: {
			uid: request.issueUid,
			id: (request.issueUid === null ? undefined : issueIds.get(request.issueUid)) ?? issueIdOf(id),
		},
		kind: request.kind,
		title: request.title,
		options: request.options,
		answer_by: request.answerBy,
		to: request.to,
		execution: request.execution,
		actor: request.actor,
		agent: request.agent,
		via: request.via,
		session: request.session,
		created_at: request.createdAt,
		body: request.body,
		state,
		resolution,
		valid: request.valid,
		revision: request.revision,
		diagnostics: request.diagnostics,
	};
}

/**
 * Every request of the project in `.shipfr/requests/`, each read and checked with its resolution file, newest first.
 * `keep` limits which request names are read (one issue's). A file removed meanwhile is left out.
 */
export async function loadRequests(
	ports: { readonly content: ContentReader; readonly seals: ReviewSeals },
	root: string,
	owner: ProjectOwner,
	keep: (name: string) => boolean = () => true,
): Promise<Outcome<RequestRecord[]>> {
	const folder = await ports.content.listRequestFiles(root);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`${REQUESTS_FOLDER} at ${root} can't be read: ${folder.message}.`,
			{
				details: { path: root },
			},
		);
	}
	const names = new Set(folder.names);
	const records = await Promise.all(
		folder.names
			.filter((name) => requestNameId(name) !== null && keep(name))
			.map((name) => loadRecord(ports, root, owner, name, names)),
	);
	return success(sortNewestFirst(records.filter((record) => record !== null)));
}

/** One request by its file name, with its resolution when the folder (`names`) has one. */
export async function loadRecord(
	ports: { readonly content: ContentReader; readonly seals: ReviewSeals },
	root: string,
	owner: ProjectOwner,
	name: string,
	names?: ReadonlySet<string>,
): Promise<RequestRecord | null> {
	const read = await ports.content.readRequestFile(root, name);
	if (read.kind === "missing") return null;
	const request = viewRequestFile(name, read, owner);
	const answer = resolutionName(name.slice(0, -3));
	if (names !== undefined && !names.has(answer)) return { request, resolution: null };
	const answered = await ports.content.readRequestFile(root, answer);
	return {
		request,
		resolution:
			answered.kind === "missing"
				? null
				: await viewResolutionFile(answer, answered, owner, ports.seals, request),
	};
}

/** Newest first (ADR 0029): by `created_at`, then by number; a file without a valid time last. */
function sortNewestFirst(records: readonly RequestRecord[]): RequestRecord[] {
	const n = (record: RequestRecord): number =>
		numberOf(record.request.id) ?? numberOf(requestNameId(record.request.name)) ?? 0;
	return [...records].sort((a, b) => {
		const x = a.request.createdAt;
		const y = b.request.createdAt;
		if (x !== y) {
			if (x === null) return 1;
			if (y === null) return -1;
			const byTime = Date.parse(y) - Date.parse(x);
			if (byTime !== 0) return byTime;
		}
		const byNumber = n(b) - n(a);
		if (byNumber !== 0) return byNumber;
		return a.request.name < b.request.name ? 1 : a.request.name > b.request.name ? -1 : 0;
	});
}

/**
 * Finds a request in the project by ID (any case, by file name, else by frontmatter `id`) or by UID. Null when none
 * has it.
 */
export async function findRequest(
	ports: { readonly content: ContentReader; readonly seals: ReviewSeals },
	root: string,
	owner: ProjectOwner,
	ref: RequestRef,
): Promise<Outcome<RequestRecord | null>> {
	const folder = await ports.content.listRequestFiles(root);
	if (folder.kind === "unreadable") {
		return failure(
			"io.failure",
			`${REQUESTS_FOLDER} at ${root} can't be read: ${folder.message}.`,
			{
				details: { path: root },
			},
		);
	}
	const names = new Set(folder.names);
	if (ref.kind === "id") {
		const exact = `${ref.id}.md`;
		if (names.has(exact)) return success(await loadRecord(ports, root, owner, exact, names));
	}
	// A request named otherwise, or asked for by UID: read each request file's frontmatter.
	for (const name of folder.names) {
		if (requestNameId(name) === null && !name.toLowerCase().includes("-q")) continue;
		if (name.endsWith(`${RESOLUTION_SUFFIX}.md`)) continue;
		const read = await ports.content.readRequestFile(root, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		const data = read.source.data;
		const hit =
			ref.kind === "uid"
				? typeof data.uid === "string" && data.uid.toLowerCase() === ref.uid
				: typeof data.id === "string" && data.id.toLowerCase() === ref.id.toLowerCase();
		if (hit) return success(await loadRecord(ports, root, owner, name, names));
	}
	return success(null);
}

/** Whether a file name may hold one of the issue's requests: its ID, `-q`, a number, in any case. */
export function namesIssueRequest(issueId: string): (name: string) => boolean {
	const prefix = `${issueId.toLowerCase()}-q`;
	return (name) => {
		const lower = name.toLowerCase();
		return lower.startsWith(prefix) && /^[0-9]+\.md$/.test(lower.slice(prefix.length));
	};
}

/**
 * The next request ID of an issue: one more than the highest number among its request files' names and `id`s (ADR
 * 0029, as for reviews). Resolution files don't count.
 */
export function nextRequestId(
	issueId: string,
	names: readonly string[],
	ids: readonly (string | null)[],
): string {
	const keep = namesIssueRequest(issueId);
	let highest = 0;
	for (const name of names) {
		if (!keep(name)) continue;
		const n = Number(name.slice(issueId.length + 2, -3));
		if (Number.isSafeInteger(n) && n > highest) highest = n;
	}
	for (const id of ids) {
		const n = numberOf(id);
		if (n !== null && id?.toLowerCase().startsWith(`${issueId.toLowerCase()}-q`) && n > highest) {
			highest = n;
		}
	}
	return `${issueId}-q${highest + 1}`;
}

/** `sha256:` and the first 12 hex digits, as messages show a revision. */
function shortRevision(revision: string | null): string {
	return revision === null ? "unknown" : revision.slice(0, "sha256:".length + 12);
}

/** What reading an issue's requests needs: the files, and the key that checks a resolution's seal. */
export interface RequestReadPorts {
	readonly content: ContentReader;
	readonly seals: ReviewSeals;
}

/**
 * All of one issue's requests, newest first (ADR 0029). A request filed under the issue's ID whose `issue_uid` names
 * another issue is left out.
 */
export async function issueRequestsOf(
	ports: RequestReadPorts,
	project: ProjectDetail,
	issue: { readonly uid: string; readonly id: string | null },
): Promise<Outcome<RequestView[]>> {
	const loaded = await loadRequests(
		ports,
		project.path,
		project,
		issue.id === null ? () => true : namesIssueRequest(issue.id),
	);
	if (!loaded.ok) return loaded;
	const ids = new Map([[issue.uid, issue.id]]);
	return success(
		loaded.value
			.filter((record) => record.request.issueUid === issue.uid)
			.map((record) => requestViewOf(record, ids)),
	);
}

/**
 * The requests `issue show`, `execution show` and the context pack carry: every pending one, and those resolved at or
 * after `since` (from `requestsSince`); all of them when `since` is null.
 */
export function currentRequests(
	views: readonly RequestView[],
	since: string | null,
): RequestView[] {
	return views.filter(
		(view) =>
			view.state === "pending" || since === null || (view.resolution?.created_at ?? "") >= since,
	);
}

/**
 * Since when the execution that started at `start` is shown resolved requests (ADR 0029): the start of the issue's
 * execution before it, so an answer given while the previous session ran, or after it stopped and before this one
 * started, reaches the next session. Null (every request) when `start` is null or no execution of the issue started
 * before it. `starts` are the issue's executions' start times, this one's included.
 */
export function requestsSince(
	start: string | null,
	starts: readonly (string | null)[],
): string | null {
	if (start === null) return null;
	let previous: string | null = null;
	for (const at of starts) {
		if (at !== null && at < start && (previous === null || at > previous)) previous = at;
	}
	return previous;
}

/**
 * The executions a pending request names, lowercase, with the newest such request's title (ADR 0029's amendment to
 * ADR 0014): each is `waiting` while it runs. `views` are newest first.
 */
export function askingOf(views: readonly RequestView[]): ReadonlyMap<string, string> {
	const asking = new Map<string, string>();
	for (const view of views) {
		if (view.execution === null || view.state !== "pending") continue;
		const key = view.execution.toLowerCase();
		if (!asking.has(key)) asking.set(key, view.title ?? "");
	}
	return asking;
}

/** `askingOf` over a whole project's requests; empty when the folder can't be read, so executions show as before. */
export async function askingExecutions(
	ports: RequestReadPorts,
	project: ProjectDetail,
): Promise<ReadonlyMap<string, string>> {
	const loaded = await loadRequests(ports, project.path, project);
	if (!loaded.ok) return new Map();
	return askingOf(loaded.value.map((record) => requestViewOf(record, new Map())));
}
