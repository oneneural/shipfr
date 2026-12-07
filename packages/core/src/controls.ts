import {
	CONTROL_KINDS,
	CONTROL_OUTCOMES,
	CONTROL_RUNNER_MAX,
	CONTROLS_FOLDER,
	type ControlAckView,
	type ControlKind,
	type ControlOutcome,
	type ControlState,
	type ControlView,
	type Diagnostic,
	type ExecutionRunner,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { planText } from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import { livenessOf, loadExecutions, summarize } from "./executions.ts";
import {
	type FileRules,
	hasError,
	locate,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { ISSUE_ID_SOURCE, normalizeIssueId } from "./issue-ids.ts";
import { failure, success } from "./outcome.ts";
import type { ClaimReader, ContentReader, SourceRead } from "./ports.ts";
import { characters, isPersonVia, sameAsker } from "./requests.ts";
import {
	extensions,
	isSingleLine,
	oneOf,
	singleLine,
	timestamp,
	uid,
	type ValueCheck,
} from "./values.ts";

// Controls and their acknowledgements (ADR 0030): one file each in `.shipfr/controls/`, read and judged here. A
// control's state is derived on read from its acknowledgement, its attempt and the project's other attempts.

/** A control's ID as ShipFR writes it: its execution's ID, `-c` and a number: `ATL-44-e1-c1`. */
const CONTROL_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-e([1-9][0-9]*)-c([1-9][0-9]*)$`);

/** The suffix of an acknowledgement's ID, after its control's. */
const ACK_SUFFIX = "-ack";

/** An acknowledgement's ID: its control's ID and `-ack`. */
const ACK_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-e([1-9][0-9]*)-c([1-9][0-9]*)${ACK_SUFFIX}$`);

/** A control ID as a person types it: any case, leading zeros allowed. */
const CONTROL_ID_ANY_CASE = /^(.+)-e0*([1-9][0-9]*)-c0*([1-9][0-9]*)$/i;

const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The control ID a file name is (`ATL-44-e1-c1` for `ATL-44-e1-c1.md`), or null; an acknowledgement's is not one. */
export function controlNameId(name: string): string | null {
	if (!name.endsWith(".md")) return null;
	const id = name.slice(0, -3);
	return CONTROL_ID.test(id) ? id : null;
}

/**
 * Whether a file in `.shipfr/controls/` is read as a control: any Markdown file but an acknowledgement (`-ack.md`, in
 * any case). A renamed control is found by its frontmatter `id`, so list, show, numbering and the open check all read
 * the same files.
 */
export function isControlName(name: string): boolean {
	return name.endsWith(".md") && !name.toLowerCase().endsWith(`${ACK_SUFFIX}.md`);
}

/** The file name of a control's acknowledgement. */
export function ackName(controlId: string): string {
	return `${controlId}${ACK_SUFFIX}.md`;
}

/** The execution ID a control ID starts with (`ATL-44-e1` for `ATL-44-e1-c1`). */
function executionIdOf(controlId: string): string | null {
	const match = CONTROL_ID.exec(controlId);
	return match === null ? null : `${match[1]}-e${match[2]}`;
}

/** The issue ID a control ID starts with. */
function controlIssueId(controlId: string): string | null {
	return CONTROL_ID.exec(controlId)?.[1] ?? null;
}

function numberOf(id: string | null): number | null {
	const match = id === null ? null : CONTROL_ID.exec(id);
	return match === null || match === undefined ? null : Number(match[3]);
}

/** What a reference to a control names: its ID in written form, or its UID. */
export type ControlRef =
	| { readonly kind: "id"; readonly id: string }
	| { readonly kind: "uid"; readonly uid: string };

/** A control ID (any case, `atl-044-e01-c01` is `ATL-44-e1-c1`) or UID. */
export function parseControlRef(ref: unknown): Outcome<ControlRef> {
	const text = typeof ref === "string" ? ref.trim() : "";
	if (UID_ANY_CASE.test(text)) return success({ kind: "uid", uid: text.toLowerCase() });
	const match = CONTROL_ID_ANY_CASE.exec(text);
	const issue = match === null ? null : normalizeIssueId(match[1] ?? "");
	if (match === null || issue === null) {
		return failure(
			"invalid_input",
			`${JSON.stringify(ref)} is not a control: give its ID, such as ATL-44-e1-c1, or its UID.`,
			{ details: { field: "id" } },
		);
	}
	return success({ kind: "id", id: `${issue}-e${match[2]}-c${match[3]}` });
}

const controlId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-e1-c1" }
		: CONTROL_ID.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "an execution's ID, -c and a number (ATL-44-e1-c1)",
				};

const ackId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-e1-c1-ack" }
		: ACK_ID.test(value)
			? null
			: { code: "validation.bad_value", expected: "a control's ID and -ack (ATL-44-e1-c1-ack)" };

const agentName: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a profile name" }
		: AGENT_NAME.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "a profile name: a lowercase letter, then lowercase letters, digits and -",
				};

const runnerName: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string" }
		: value.trim() !== "" && isSingleLine(value) && characters(value) <= CONTROL_RUNNER_MAX
			? null
			: {
					code: "validation.bad_value",
					expected: `one line of 1 to ${CONTROL_RUNNER_MAX} characters`,
				};

/** ADR 0030's frontmatter of a control file. */
const CONTROL_RULES: FileRules = {
	noun: "The control",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: controlId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		execution_uid: { required: true, check: uid },
		kind: { required: true, check: oneOf(CONTROL_KINDS) },
		actor: { required: true, check: singleLine },
		agent: { required: false, check: agentName },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		created_at: { required: true, check: timestamp },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** ADR 0030's frontmatter of an acknowledgement file. */
const ACK_RULES: FileRules = {
	noun: "The acknowledgement",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: ackId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		control_uid: { required: true, check: uid },
		outcome: { required: true, check: oneOf(CONTROL_OUTCOMES) },
		runner: { required: false, check: runnerName },
		actor: { required: true, check: singleLine },
		agent: { required: false, check: agentName },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		created_at: { required: true, check: timestamp },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** A control file as read and checked on its own. */
interface ControlFile {
	readonly name: string;
	readonly file: string;
	readonly revision: string | null;
	readonly uid: string | null;
	readonly id: string | null;
	readonly issueUid: string | null;
	readonly executionUid: string | null;
	readonly kind: ControlKind | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly createdAt: string | null;
	/** The reason (blank lines at both ends dropped); empty when none; null when the file can't be parsed. */
	readonly body: string | null;
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/** An acknowledgement file as read and checked on its own. */
interface AckFile {
	readonly name: string;
	readonly file: string;
	readonly revision: string | null;
	readonly uid: string | null;
	readonly id: string | null;
	readonly issueUid: string | null;
	readonly controlUid: string | null;
	readonly outcome: ControlOutcome | null;
	readonly runner: string | null;
	readonly actor: string | null;
	readonly agent: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly createdAt: string | null;
	/** Why; empty when none; null when the file can't be parsed. */
	readonly body: string | null;
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/** A control with its acknowledgement file, if it has one. */
export interface ControlRecord {
	readonly control: ControlFile;
	readonly ack: AckFile | null;
}

function unreadable(file: string, message: string): Diagnostic[] {
	return [
		{ code: "file.unreadable", severity: "error", message: `${file} can't be read: ${message}.` },
	];
}

function checkProject(
	project: string | null,
	projectUid: string,
	diagnostics: Diagnostic[],
	at: (key: string) => { key: string; line?: number },
): void {
	if (project !== null && project !== projectUid) {
		diagnostics.push({
			code: "validation.project_mismatch",
			severity: "error",
			message: `\`project_uid\` is ${project}, but the project's descriptor has ${projectUid}.`,
			...at("project_uid"),
		});
	}
}

/** A control file as it is on disk (ADR 0030): its values where they follow their rule, and every problem. */
function viewControlFile(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	projectUid: string,
): ControlFile {
	const file = `${CONTROLS_FOLDER}/${name}`;
	const none = {
		name,
		file,
		uid: null,
		id: null,
		issueUid: null,
		executionUid: null,
		kind: null,
		actor: null,
		agent: null,
		via: null,
		session: null,
		createdAt: null,
		body: null,
		valid: false,
	};
	if (read.kind === "unreadable") {
		return { ...none, revision: null, diagnostics: unreadable(file, read.message) };
	}
	const { source } = read;
	if (!source.ok) return { ...none, revision: source.revision, diagnostics: source.diagnostics };
	const validation = validateFrontmatter(source, CONTROL_RULES);
	const at = locate(source);
	const diagnostics: Diagnostic[] = [...validation.diagnostics];
	const value = <T>(key: string): T | null =>
		validation.brokenKeys.has(key) ? null : ((source.data[key] as T | undefined) ?? null);
	checkProject(value<string>("project_uid"), projectUid, diagnostics, at);
	const id = value<string>("id");
	const named = controlNameId(name);
	if (id !== null && named !== null && named !== id) {
		diagnostics.push({
			code: "identity.file_name_mismatch",
			severity: "warning",
			message: `The file is named ${name}, but its \`id\` is ${id}.`,
			...at("id"),
		});
	}
	const ordered = sortDiagnostics(diagnostics);
	return {
		name,
		file,
		revision: source.revision,
		uid: value("uid"),
		id,
		issueUid: value("issue_uid"),
		executionUid: value("execution_uid"),
		kind: value("kind"),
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

/** An acknowledgement file as it is on disk (ADR 0030): its values and every problem. It is never repaired. */
function viewAckFile(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	projectUid: string,
): AckFile {
	const file = `${CONTROLS_FOLDER}/${name}`;
	const none = {
		name,
		file,
		uid: null,
		id: null,
		issueUid: null,
		controlUid: null,
		outcome: null,
		runner: null,
		actor: null,
		agent: null,
		via: null,
		session: null,
		createdAt: null,
		body: null,
		valid: false,
	};
	if (read.kind === "unreadable") {
		return { ...none, revision: null, diagnostics: unreadable(file, read.message) };
	}
	const { source } = read;
	if (!source.ok) return { ...none, revision: source.revision, diagnostics: source.diagnostics };
	const validation = validateFrontmatter(source, ACK_RULES);
	const at = locate(source);
	const diagnostics: Diagnostic[] = [...validation.diagnostics];
	const value = <T>(key: string): T | null =>
		validation.brokenKeys.has(key) ? null : ((source.data[key] as T | undefined) ?? null);
	checkProject(value<string>("project_uid"), projectUid, diagnostics, at);
	const id = value<string>("id");
	if (id !== null && `${id}.md` !== name) {
		diagnostics.push({
			code: "identity.file_name_mismatch",
			severity: "warning",
			message: `The file is named ${name}, but its \`id\` is ${id}.`,
			...at("id"),
		});
	}
	const ordered = sortDiagnostics(diagnostics);
	return {
		name,
		file,
		revision: source.revision,
		uid: value("uid"),
		id,
		issueUid: value("issue_uid"),
		controlUid: value("control_uid"),
		outcome: value("outcome"),
		runner: value("runner"),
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

/**
 * Why an acknowledgement doesn't count (ADR 0030), or null when it does: it breaks the format or names another
 * control, it refuses without saying why, or it withdraws and is neither the asker's nor a person's.
 */
export function faultOf(control: ControlFile, ack: AckFile): string | null {
	if (!ack.valid || control.uid === null || ack.controlUid !== control.uid) {
		return "The acknowledgement file breaks a rule or names another control, so it doesn't answer the control.";
	}
	if (ack.outcome === "refused" && (ack.body ?? "") === "") {
		return "The acknowledgement refuses without a reason, so it doesn't count.";
	}
	if (ack.outcome === "withdrawn" && !sameAsker(control, ack) && !isPersonVia(ack.via)) {
		return "The withdrawal is neither the asker's nor a person's (from the web or a terminal), so it doesn't count.";
	}
	return null;
}

/** What a control's state needs to know of its attempt (ADR 0030). */
export interface AttemptFacts {
	readonly id: string;
	readonly uid: string;
	readonly issueUid: string | null;
	readonly startedAt: string | null;
	readonly issueId: string | null;
	readonly runner: ExecutionRunner | null;
	/** Running or waiting now. */
	readonly live: boolean;
	/** It ended, as far as ShipFR can tell; false when the runtime store can't be read. */
	readonly ended: boolean;
	/** ShipFR can't tell whether it ended: its file records no end and the runtime store can't be read. */
	readonly endUnknown: boolean;
	/** When it ended; null while it runs, or when no one recorded it. */
	readonly endedAt: string | null;
}

/** The project's attempts as controls need them: each by UID, and the dispatch keys taken, each to its attempt's ID. */
export interface ControlContext {
	readonly attempts: ReadonlyMap<string, AttemptFacts>;
	readonly dispatched: ReadonlyMap<string, string>;
	readonly issueIds: ReadonlyMap<string, string | null>;
}

/**
 * The project's attempts, read from their files and the runtime store, for judging controls. An attempt whose state
 * can't be told (the runtime store can't be read) is neither live nor ended.
 */
export async function controlContext(
	ports: {
		readonly content: ContentReader;
		readonly reader: ClaimReader;
		readonly now: Date;
	},
	project: ProjectDetail,
	issueIds: ReadonlyMap<string, string | null>,
): Promise<Outcome<ControlContext>> {
	const files = await loadExecutions(ports.content, project.path, project.uid);
	if (!files.ok) return files;
	const read = await ports.reader.readExecutions(project.uid);
	const liveness = livenessOf(read, ports.now);
	const attempts = new Map<string, AttemptFacts>();
	const dispatched = new Map<string, string>();
	for (const file of files.value) {
		const issueId = file.issueUid === null ? null : (issueIds.get(file.issueUid) ?? null);
		const summary = summarize(file, liveness, issueId);
		const live = summary.state === "running" || summary.state === "waiting";
		if (file.uid !== null && !attempts.has(file.uid)) {
			attempts.set(file.uid, {
				id: summary.id,
				uid: file.uid,
				issueUid: file.issueUid,
				startedAt: file.startedAt,
				issueId,
				runner: file.runner,
				live,
				ended: !live && (summary.state !== "orphaned" || liveness.kind === "read"),
				endUnknown: !live && summary.state === "orphaned" && liveness.kind !== "read",
				endedAt: live ? null : summary.ended_at,
			});
		}
		if (file.dispatchKey !== null && !dispatched.has(file.dispatchKey)) {
			dispatched.set(file.dispatchKey, summary.id);
		}
	}
	return success({ attempts, dispatched, issueIds });
}

/** Whether `at` is at or after `since`; true when either is unknown. */
function atOrAfter(at: string | null, since: string | null): boolean {
	if (at === null || since === null) return true;
	return Date.parse(at) >= Date.parse(since);
}

/**
 * A control's state (ADR 0030), its acknowledgement judged against it. In order: a withdrawal or refusal that counts;
 * `done` (a cancel's attempt ended after the control was made, a retry's dispatch key taken by an attempt); an
 * acceptance; else `pending` when the attempt's runner lists the kind, `unsupported` when it doesn't or there is none.
 */
export function judge(
	record: ControlRecord,
	context: ControlContext,
): {
	readonly state: ControlState;
	readonly ack: ControlAckView | null;
	readonly runner: { readonly name: string; readonly supports: boolean } | null;
	readonly retriedBy: string | null;
} {
	const { control, ack } = record;
	const attempt =
		control.executionUid === null ? undefined : context.attempts.get(control.executionUid);
	const runner =
		attempt?.runner === null || attempt?.runner === undefined
			? null
			: {
					name: attempt.runner.name,
					supports: control.kind !== null && attempt.runner.controls.includes(control.kind),
				};
	const fault = ack === null ? null : faultOf(control, ack);
	const counts = ack !== null && fault === null;
	const view: ControlAckView | null =
		ack === null
			? null
			: {
					id: ack.id ?? ack.name.replace(/\.md$/, ""),
					uid: ack.uid,
					file: ack.file,
					outcome: ack.outcome,
					runner: ack.runner,
					actor: ack.actor,
					agent: ack.agent,
					via: ack.via,
					session: ack.session,
					created_at: ack.createdAt,
					body: ack.body,
					counts,
					revision: ack.revision,
					diagnostics: sortDiagnostics([
						...ack.diagnostics,
						...(fault === null
							? []
							: [
									{
										code: "control.ack_ignored" as const,
										severity: "note" as const,
										message: fault,
									},
								]),
					]),
				};
	const id = control.id ?? controlNameId(control.name);
	const retriedBy =
		control.kind === "retry" && id !== null ? (context.dispatched.get(id) ?? null) : null;
	const outcome = counts ? ack?.outcome : null;
	const done =
		control.kind === "retry"
			? retriedBy !== null
			: control.kind === "cancel" &&
				attempt !== undefined &&
				attempt.ended &&
				atOrAfter(attempt.endedAt, control.createdAt);
	const state: ControlState =
		outcome === "withdrawn"
			? "withdrawn"
			: outcome === "refused"
				? "refused"
				: done
					? "done"
					: outcome === "accepted"
						? "accepted"
						: runner?.supports === true
							? "pending"
							: "unsupported";
	return { state, ack: view, runner, retriedBy };
}

/** A control as results show it, with its issue's and attempt's readable IDs when the project has them. */
export function controlViewOf(record: ControlRecord, context: ControlContext): ControlView {
	const { control } = record;
	const { state, ack, runner, retriedBy } = judge(record, context);
	const id = control.id ?? controlNameId(control.name) ?? control.name.replace(/\.md$/, "");
	const attempt =
		control.executionUid === null ? undefined : context.attempts.get(control.executionUid);
	return {
		id,
		uid: control.uid,
		file: control.file,
		issue: {
			uid: control.issueUid,
			id:
				(control.issueUid === null ? undefined : context.issueIds.get(control.issueUid)) ??
				controlIssueId(id),
		},
		execution: { uid: control.executionUid, id: attempt?.id ?? executionIdOf(id) },
		kind: control.kind,
		actor: control.actor,
		agent: control.agent,
		via: control.via,
		session: control.session,
		created_at: control.createdAt,
		reason: control.body,
		state,
		runner,
		retried_by: retriedBy,
		ack,
		valid: control.valid,
		revision: control.revision,
		diagnostics: control.diagnostics,
	};
}

function folderFailure(root: string, message: string): Outcome<never> {
	return failure("io.failure", `${CONTROLS_FOLDER} at ${root} can't be read: ${message}.`, {
		details: { path: root },
	});
}

/**
 * Every control of the project in `.shipfr/controls/` (`isControlName`, so a renamed one too, as `findControl` finds
 * it), each read and checked with its acknowledgement file, newest first. A file removed meanwhile is left out.
 */
export async function loadControls(
	content: ContentReader,
	root: string,
	projectUid: string,
): Promise<Outcome<ControlRecord[]>> {
	const folder = await content.listControlFiles(root);
	if (folder.kind === "unreadable") return folderFailure(root, folder.message);
	const names = new Set(folder.names);
	const records = await Promise.all(
		folder.names
			.filter(isControlName)
			.map((name) => loadRecord(content, root, projectUid, name, names)),
	);
	return success(sortNewestFirst(records.filter((record) => record !== null)));
}

/** One control by its file name, with its acknowledgement when the folder (`names`) has one. */
export async function loadRecord(
	content: ContentReader,
	root: string,
	projectUid: string,
	name: string,
	names?: ReadonlySet<string>,
): Promise<ControlRecord | null> {
	const read = await content.readControlFile(root, name);
	if (read.kind === "missing") return null;
	const control = viewControlFile(name, read, projectUid);
	const answer = ackName(name.slice(0, -3));
	if (names !== undefined && !names.has(answer)) return { control, ack: null };
	const answered = await content.readControlFile(root, answer);
	return {
		control,
		ack: answered.kind === "missing" ? null : viewAckFile(answer, answered, projectUid),
	};
}

/** Newest first: by `created_at`, then by number; a file without a valid time last. */
function sortNewestFirst(records: readonly ControlRecord[]): ControlRecord[] {
	const n = (record: ControlRecord): number =>
		numberOf(record.control.id) ?? numberOf(controlNameId(record.control.name)) ?? 0;
	return [...records].sort((a, b) => {
		const x = a.control.createdAt;
		const y = b.control.createdAt;
		if (x !== y) {
			if (x === null) return 1;
			if (y === null) return -1;
			const byTime = Date.parse(y) - Date.parse(x);
			if (byTime !== 0) return byTime;
		}
		const byNumber = n(b) - n(a);
		if (byNumber !== 0) return byNumber;
		return a.control.name < b.control.name ? 1 : a.control.name > b.control.name ? -1 : 0;
	});
}

/**
 * Finds a control in the project by ID (any case, by file name, else by frontmatter `id`) or by UID. Null when none
 * has it.
 */
export async function findControl(
	content: ContentReader,
	root: string,
	projectUid: string,
	ref: ControlRef,
): Promise<Outcome<ControlRecord | null>> {
	const folder = await content.listControlFiles(root);
	if (folder.kind === "unreadable") return folderFailure(root, folder.message);
	const names = new Set(folder.names);
	if (ref.kind === "id") {
		const exact = `${ref.id}.md`;
		if (names.has(exact)) return success(await loadRecord(content, root, projectUid, exact, names));
	}
	// A control named otherwise, or asked for by UID: read each control file's frontmatter.
	for (const name of folder.names) {
		if (!isControlName(name)) continue;
		const read = await content.readControlFile(root, name);
		if (read.kind !== "read" || !read.source.ok) continue;
		const data = read.source.data;
		const hit =
			ref.kind === "uid"
				? typeof data.uid === "string" && data.uid.toLowerCase() === ref.uid
				: typeof data.id === "string" && data.id.toLowerCase() === ref.id.toLowerCase();
		if (hit) return success(await loadRecord(content, root, projectUid, name, names));
	}
	return success(null);
}

/** Whether a file name may hold one of an attempt's controls: its ID, `-c`, a number, in any case. */
function namesAttemptControl(executionId: string): (name: string) => boolean {
	const prefix = `${executionId.toLowerCase()}-c`;
	return (name) => {
		const lower = name.toLowerCase();
		return lower.startsWith(prefix) && /^[0-9]+\.md$/.test(lower.slice(prefix.length));
	};
}

/**
 * The next control ID of an attempt: one more than the highest number among its control files' names and `id`s (ADR
 * 0030, as for requests). Acknowledgement files don't count.
 */
export function nextControlId(
	executionId: string,
	names: readonly string[],
	ids: readonly (string | null)[],
): string {
	const keep = namesAttemptControl(executionId);
	let highest = 0;
	for (const name of names) {
		if (!keep(name)) continue;
		const n = Number(name.slice(executionId.length + 2, -3));
		if (Number.isSafeInteger(n) && n > highest) highest = n;
	}
	const prefix = `${executionId.toLowerCase()}-c`;
	for (const id of ids) {
		const n = numberOf(id);
		if (n !== null && id?.toLowerCase().startsWith(prefix) && n > highest) highest = n;
	}
	return `${executionId}-c${highest + 1}`;
}

/** Whether a control still waits on its runner: pending, unsupported, or accepted and not yet done. */
export function isOpen(state: ControlState): boolean {
	return state === "pending" || state === "unsupported" || state === "accepted";
}
