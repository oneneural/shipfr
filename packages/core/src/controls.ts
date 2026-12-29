import {
	CLAIM_LEASE_MINUTES,
	CONTROL_KINDS,
	CONTROL_OUTCOMES,
	CONTROL_RUNNER_MAX,
	CONTROLS_FOLDER,
	type ControlAckView,
	type ControlBlockedReason,
	type ControlFileProblem,
	type ControlFromFile,
	type ControlKind,
	type ControlOutcome,
	type ControlRunner,
	type ControlState,
	type ControlUnverifiedReason,
	type ControlView,
	type Diagnostic,
	type ExecutionRunner,
	type ExecutionState,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { controlAckSealMessage, controlSealMessage, planText } from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import { isLive } from "./claims.ts";
import { derivedEnd, livenessOf, loadAttempts, loadExecutions, summarize } from "./executions.ts";
import { ownedText, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import {
	type FileRules,
	hasError,
	locate,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { ISSUE_ID_SOURCE, normalizeIssueId } from "./issue-ids.ts";
import type { IssueFile } from "./issue-view.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { failure, success } from "./outcome.ts";
import type {
	ClaimReader,
	ContentReader,
	ReviewSeals,
	RunnerCheckin,
	SourceRead,
} from "./ports.ts";
import { isFinished } from "./prerequisites.ts";
import { recordNameCheck } from "./record-names.ts";
import { characters, sealValue } from "./requests.ts";
import {
	extensions,
	isSingleLine,
	oneOf,
	singleLine,
	timestamp,
	uid,
	type ValueCheck,
} from "./values.ts";
import { type Attribution, isPersonVia, mayWithdraw } from "./who.ts";

// Controls and their acknowledgements (ADR 0030): one file each in `.shipfr/controls/`, read and judged here. A
// control's state is derived on read from its acknowledgement, its attempt and the project's other attempts. Each is
// sealed as a resolution is: one whose seal doesn't check here is unverified, whatever its `actor` and `via` say.

/** A control's ID as ShipFR writes it: its execution's ID, `-c` and a number: `ATL-44-e1-c1`. */
const CONTROL_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-e([1-9][0-9]*)-c([1-9][0-9]*)$`);
const controlNameProblems = recordNameCheck(CONTROL_ID);

/** The suffix of an acknowledgement's ID, after its control's. */
export const ACK_SUFFIX = "-ack";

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

/** The control file an acknowledgement's file name answers (`ATL-44-e1-c1.md` for `ATL-44-e1-c1-ack.md`), or null. */
export function controlOfAck(name: string): string | null {
	const suffix = `${ACK_SUFFIX}.md`;
	return name.endsWith(suffix) ? `${name.slice(0, -suffix.length)}.md` : null;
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

/** A control ID's own number (1 for `ATL-44-e1-c1`), or null. */
export function controlNumber(id: string | null): number | null {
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
export const CONTROL_RULES: FileRules = {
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
		seal: { required: false, check: sealValue },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** ADR 0030's frontmatter of an acknowledgement file. */
export const ACK_RULES: FileRules = {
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
		seal: { required: false, check: sealValue },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** A control file as read and checked on its own. */
export interface ControlFile {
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
	/** Why it isn't known who made it; null only once its seal has checked, or when it is from this machine's record. */
	readonly unverified: ControlUnverifiedReason | null;
	/** Only on one from this machine's record: what became of its file, and the altered file if there is one. */
	readonly lost?: { readonly problem: ControlFileProblem; readonly file: ControlFile | null };
	/** Its `id` is another control's, given here: it goes by its file's name, so an answer to it is never that one's. */
	readonly namedByFile?: boolean;
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/** An acknowledgement file as read and checked on its own. */
export interface AckFile {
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
	/** As a control's. */
	readonly unverified: ControlUnverifiedReason | null;
	readonly lost?: { readonly problem: ControlFileProblem; readonly file: AckFile | null };
	readonly diagnostics: readonly Diagnostic[];
	readonly valid: boolean;
}

/** A control with its acknowledgement file, if it has one. */
export interface ControlRecord {
	readonly control: ControlFile;
	readonly ack: AckFile | null;
	/** The attempt that this machine's record says a start with this retry's key opened; null when it has none. */
	readonly startedAs: string | null;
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
 * A control file as it is on disk (ADR 0030): its values where they follow their rule, and every problem. Its seal isn't
 * checked, so it stands as unverified: `verifyControlFile` checks it.
 */
export function viewControlFile(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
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
		unverified: "no_seal" as const,
		valid: false,
	};
	if (read.kind === "unreadable") {
		return { ...none, revision: null, diagnostics: [unreadableDiagnostic(file, read)] };
	}
	const { source } = read;
	if (!source.ok) return { ...none, revision: source.revision, diagnostics: source.diagnostics };
	const validation = validateFrontmatter(source, CONTROL_RULES);
	const at = locate(source);
	const diagnostics: Diagnostic[] = [...validation.diagnostics];
	const value = <T>(key: string): T | null =>
		validation.brokenKeys.has(key) ? null : ((source.data[key] as T | undefined) ?? null);
	checkProject(value<string>("project_uid"), owner, diagnostics, at);
	const id = value<string>("id");
	diagnostics.push(...controlNameProblems(name, id, at));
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
		unverified: "no_seal",
		diagnostics: ordered,
		valid: !hasError(ordered),
	};
}

/**
 * An acknowledgement file as it is on disk (ADR 0030): its values and every problem. It is never repaired. Its seal isn't
 * checked, so it stands as unverified: `verifyAckFile` checks it.
 */
export function viewAckFile(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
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
		unverified: "no_seal" as const,
		valid: false,
	};
	if (read.kind === "unreadable") {
		return { ...none, revision: null, diagnostics: [unreadableDiagnostic(file, read)] };
	}
	const { source } = read;
	if (!source.ok) return { ...none, revision: source.revision, diagnostics: source.diagnostics };
	const validation = validateFrontmatter(source, ACK_RULES);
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
		unverified: "no_seal",
		diagnostics: ordered,
		valid: !hasError(ordered),
	};
}

/** Whether a file's seal checks with this machine's key: null when it does, else why it doesn't. */
async function sealFault(
	read: Exclude<SourceRead, { kind: "missing" }>,
	message: typeof controlSealMessage,
	seals: Pick<ReviewSeals, "check">,
): Promise<ControlUnverifiedReason | null> {
	if (read.kind !== "read" || !read.source.ok) return "no_seal";
	const { data, body } = read.source;
	if (typeof data.seal !== "string") return "no_seal";
	const checked = await seals.check(message(data, body), data.seal);
	return checked === "verified" ? null : checked;
}

/** `viewControlFile` with its seal checked (ADR 0030). Whether it is a copy takes the other files too: `withCopies`. */
export async function verifyControlFile(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
	seals: Pick<ReviewSeals, "check">,
): Promise<ControlFile> {
	const control = viewControlFile(name, read, owner);
	const fault = await sealFault(read, controlSealMessage, seals);
	return fault === null ? { ...control, unverified: null } : unverifiedControl(control, fault);
}

/** The control as one nobody here is known to have asked for, with its note. */
export function unverifiedControl(
	control: ControlFile,
	unverified: ControlUnverifiedReason,
): ControlFile {
	if (!control.valid) return { ...control, unverified };
	const note: Diagnostic = {
		code: "control.unverified",
		severity: "note",
		message: UNVERIFIED_CONTROL[unverified],
	};
	return { ...control, unverified, diagnostics: sortDiagnostics([...control.diagnostics, note]) };
}

/** `viewAckFile` with its seal checked (ADR 0030). */
export async function verifyAckFile(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
	seals: Pick<ReviewSeals, "check">,
): Promise<AckFile> {
	return {
		...viewAckFile(name, read, owner),
		unverified: await sealFault(read, controlAckSealMessage, seals),
	};
}

/** Why a control isn't verified here, for its `control.unverified` note. */
const UNVERIFIED_CONTROL: Readonly<Record<ControlUnverifiedReason, string>> = {
	no_seal:
		"The control has no seal: another tool or an older ShipFR wrote it, so ShipFR can't tell who asked, and nobody acts on it.",
	bad_seal:
		"The control's seal doesn't match here: it was made on another machine or edited, so ShipFR can't tell who asked, and nobody acts on it.",
	no_key:
		"This machine has no key to check the control's seal (it was made on another machine, or the key was lost), so ShipFR can't tell who asked, and nobody acts on it.",
	copied:
		"The file is a copy of another control under a second name, so nobody acts on it: the first one counts.",
};

/** Why an unverified acknowledgement doesn't count, for its `control.ack_ignored` note. */
const UNVERIFIED_ACK: Readonly<Record<ControlUnverifiedReason, string>> = {
	no_seal:
		"The acknowledgement has no seal: another tool or an older ShipFR wrote it, so it doesn't answer the control. Remove it by hand to answer here.",
	bad_seal:
		"The acknowledgement's seal doesn't match here: it was made on another machine or edited, so it doesn't answer the control. Remove it by hand to answer here.",
	no_key:
		"This machine has no key to check the acknowledgement's seal (it was made on another machine, or the key was lost), so it doesn't answer the control here.",
	copied: "The acknowledgement is a copy, so it doesn't answer the control.",
};

/** The ID a control is shown and answered by: its own, but its file's name when its own is another control's, as a copy's is. */
export function shownControlId(
	control: Pick<ControlFile, "id" | "name" | "unverified" | "namedByFile">,
): string {
	const named = control.name.replace(/\.md$/, "");
	if (control.unverified === "copied" || control.namedByFile === true) return named;
	return control.id ?? controlNameId(control.name) ?? named;
}

/**
 * Why an acknowledgement doesn't count (ADR 0030), or null when it does: it breaks the format or names another
 * control, it isn't verified here, it refuses without saying why, or it withdraws and is neither the asker's nor a
 * person's.
 */
export function faultOf(control: ControlFile, ack: AckFile): string | null {
	if (!ack.valid || control.uid === null || ack.controlUid !== control.uid) {
		return "The acknowledgement file breaks a rule or names another control, so it doesn't answer the control.";
	}
	if (ack.unverified !== null) return UNVERIFIED_ACK[ack.unverified];
	if (ack.outcome === "withdrawn" && !mayWithdrawControl(control, ack, true)) {
		return `The withdrawal is neither the asker's nor a person's (from the web or a terminal), so it doesn't count. Move ${ack.file} out of its folder to answer or withdraw here.`;
	}
	// The rest was checked when it was given; the record doesn't hold the reason a refusal had.
	if (ack.lost !== undefined) return null;
	// A copy has the first control's UID: the answer to one is never the answer to the other.
	if (ack.id !== `${shownControlId(control)}${ACK_SUFFIX}`) {
		return "The acknowledgement was given to another control, so it doesn't answer this one.";
	}
	if (ack.outcome === "refused" && (ack.body ?? "") === "") {
		return "The acknowledgement refuses without a reason, so it doesn't count.";
	}
	return null;
}

/**
 * Whether `by` may withdraw the control: whoever asked for it, or a person (`mayWithdraw`). Of an unverified one nobody
 * here is known to have asked, whatever name its file gives, so only a person dismisses it. A stored withdrawal of a
 * retry counts by the rule it was given under, the same name or profile: an update never starts what was taken back.
 */
export function mayWithdrawControl(
	control: Attribution & Pick<ControlFile, "kind" | "unverified">,
	by: Attribution,
	stored = false,
): boolean {
	if (control.unverified !== null) return isPersonVia(by.via);
	if (mayWithdraw(control, by, stored)) return true;
	const alike = (key: "actor" | "agent"): boolean =>
		control[key] !== null && control[key] === by[key];
	return stored && control.kind === "retry" && (alike("actor") || alike("agent"));
}

/** What a control's state needs to know of its attempt (ADR 0030). */
export interface AttemptFacts {
	readonly id: string;
	readonly uid: string;
	readonly issueUid: string | null;
	readonly startedAt: string | null;
	readonly issueId: string | null;
	readonly runner: ExecutionRunner | null;
	/** It ran on this machine: the runtime store has its row. Null when the store can't be read. */
	readonly here: boolean | null;
	/** Running or waiting now. */
	readonly live: boolean;
	/** It ended, as far as ShipFR can tell; false when the runtime store can't be read. */
	readonly ended: boolean;
	/** ShipFR can't tell whether it ended: its file records no end and the runtime store can't be read. */
	readonly endUnknown: boolean;
	/** When it ended; null while it runs, or when no one recorded it. */
	readonly endedAt: string | null;
	/** How it ended (its derived state), for a runner's `to_stop`; null while it runs or when it can't be told. */
	readonly endState: "submitted" | "released" | "revoked" | "expired" | "reset" | null;
	/** Its derived state now (`running`, `waiting`, or how it ended), for a runner's `to_stop`. */
	readonly state: ExecutionState;
	/** The claim generation its row holds on this machine; null without one. */
	readonly generation: number | null;
	/** Its holder's last call on the issue on this machine (`last_update`); null without a row. */
	readonly lastSeenAt: string | null;
	/** It is known from this machine's record alone: no file holds it. */
	readonly lost: boolean;
	/** The ID it was started with here, which its file may not say any more; null without a row. */
	readonly startedId: string | null;
}

/** An attempt that took a dispatch key. */
interface DispatchedAttempt {
	readonly id: string;
	readonly issueUid: string | null;
	readonly startedAt: string | null;
}

/** The project's attempts as controls need them: each by UID, and the dispatch keys taken here, each to its attempts. */
export interface ControlContext {
	readonly attempts: ReadonlyMap<string, AttemptFacts>;
	readonly dispatched: ReadonlyMap<string, readonly DispatchedAttempt[]>;
	/** Every dispatch key an attempt of the project names, wherever it ran: none is given to a new control. */
	readonly keys: ReadonlySet<string>;
	/**
	 * The attempts that ran here, have no file now and no record of their start (an older ShipFR's): whether each ended, by
	 * the runtime store alone. A cancel of one is done by this.
	 */
	readonly fileless: ReadonlyMap<string, Pick<AttemptFacts, "ended" | "endedAt">>;
	/** False when the checkout is known to be off its home branch, where a missing file says nothing (ADR 0008). */
	readonly atHome?: boolean;
	readonly issueIds: ReadonlyMap<string, string | null>;
	/** What `blocked` is judged by (ADR 0030); absent when the issues weren't given, so nothing shows blocked. */
	readonly blocking?: BlockingFacts;
}

/** What a control's `blocked` reasons are judged by. */
interface BlockingFacts {
	/** Now, by the claim clock. */
	readonly now: number;
	/** Each issue by UID: whether it is in a done or canceled state, and whether it is marked blocked. */
	readonly issues: ReadonlyMap<string, { readonly closed: boolean; readonly blocked: boolean }>;
	/** Each issue's live claim by UID: its generation, its lease's length, and whether an attempt runs under it. */
	readonly claims: ReadonlyMap<
		string,
		{ readonly generation: number; readonly leaseMs: number; readonly running: boolean }
	>;
	/** Runner check-ins (instance empty when none); none when the store can't be read. */
	readonly checkins: readonly RunnerCheckin[];
}

/** The lease length a control is judged `stalled` or `runner_unseen` by when its attempt's claim doesn't say. */
const DEFAULT_LEASE_MS = CLAIM_LEASE_MINUTES.default * 60_000;

/**
 * The project's attempts, from their files and this machine's record (`loadAttempts`), for judging controls. An attempt whose state
 * can't be told (the runtime store can't be read) is neither live nor ended. Of an attempt that ran here, the runtime
 * store says whether it ended, not its file, which a pull may have changed; and only such an attempt takes a retry's
 * dispatch key. With `blocking`, the project's issues and workflow states, it also gathers what `blocked` is judged by:
 * the live claims and the runner check-ins.
 */
export async function controlContext(
	ports: {
		readonly content: ContentReader;
		readonly reader: ClaimReader;
		readonly now: Date;
	},
	project: ProjectDetail,
	issueIds: ReadonlyMap<string, string | null>,
	blocking?: {
		readonly issues: readonly IssueFile[];
		readonly states: Parameters<typeof isFinished>[1];
		/** A runner checking in now: seen by the controls it is shown, recorded or not. */
		readonly seen?: RunnerCheckin;
	},
): Promise<Outcome<ControlContext>> {
	const files = await loadExecutions(ports.content, project.path, project);
	if (!files.ok) return files;
	const read = await ports.reader.readExecutions(project.uid);
	const liveness = livenessOf(read, ports.now);
	const loaded = await loadAttempts(ports.content, project, liveness, { files: files.value });
	if (!loaded.ok) return loaded;
	const attempts = new Map<string, AttemptFacts>();
	const dispatched = new Map<string, DispatchedAttempt[]>();
	const keys = new Set<string>();
	// Each issue's live claim, and whether an attempt runs under it, for `claim_held` and `live_attempt`.
	const claims = new Map<string, { generation: number; leaseMs: number; running: boolean }>();
	if (liveness.kind === "read") {
		for (const [issueUid, record] of liveness.claims) {
			if (isLive(record, liveness.time, liveness.epoch.epoch)) {
				claims.set(issueUid, {
					generation: record.generation,
					leaseMs: record.leaseMs,
					running: false,
				});
			}
		}
	}
	for (const file of loaded.value) {
		const issueId = file.issueUid === null ? null : (issueIds.get(file.issueUid) ?? null);
		const row =
			liveness.kind === "read" && file.uid !== null ? liveness.rows.get(file.uid) : undefined;
		const here = liveness.kind === "read" ? row !== undefined : null;
		const summary = summarize(file, liveness, issueId);
		const live = summary.state === "running" || summary.state === "waiting";
		if (live && file.issueUid !== null && row !== undefined) {
			const claim = claims.get(file.issueUid);
			if (claim !== undefined && claim.generation === row.generation) claim.running = true;
		}
		if (file.uid !== null && !attempts.has(file.uid)) {
			const state = summary.state;
			attempts.set(file.uid, {
				id: summary.id,
				uid: file.uid,
				issueUid: file.issueUid,
				startedAt: file.startedAt,
				issueId,
				runner: file.runner,
				here,
				live,
				ended: !live && (state !== "orphaned" || liveness.kind === "read"),
				endUnknown: !live && state === "orphaned" && liveness.kind !== "read",
				endedAt: live ? null : summary.ended_at,
				endState:
					state === "submitted" ||
					state === "released" ||
					state === "revoked" ||
					state === "expired" ||
					state === "reset"
						? state
						: null,
				state,
				generation: row?.generation ?? null,
				lastSeenAt: row?.lastSeenAt ?? null,
				lost: file.lost?.problem === "missing",
				startedId: row?.id ?? null,
			});
		}
		if (file.dispatchKey !== null) {
			keys.add(file.dispatchKey);
			if (here === false) continue;
			const { issueUid, startedAt } = file;
			const others = dispatched.get(file.dispatchKey) ?? [];
			dispatched.set(file.dispatchKey, [...others, { id: summary.id, issueUid, startedAt }]);
		}
	}
	const fileless = new Map<string, Pick<AttemptFacts, "ended" | "endedAt">>();
	if (liveness.kind === "read") {
		for (const [uid, row] of liveness.rows) {
			if (attempts.has(uid)) continue;
			const end =
				row.endedAt === null
					? derivedEnd(
							row,
							liveness.claims.get(row.issueUid) ?? null,
							liveness.time,
							liveness.epoch,
						)
					: { at: row.endedAt };
			fileless.set(uid, { ended: end !== null, endedAt: end?.at ?? null });
		}
	}
	if (blocking === undefined) return success({ attempts, dispatched, keys, fileless, issueIds });
	const issues = new Map<string, { closed: boolean; blocked: boolean }>();
	for (const { detail } of blocking.issues) {
		if (detail.uid === null) continue;
		issues.set(detail.uid, {
			closed: isFinished(detail.status, blocking.states),
			blocked: detail.blocked,
		});
	}
	const checked = await ports.reader.readRunnerCheckins(project.uid);
	// A runner checking in now counts as seen by what it is shown, whether or not its check-in is recorded.
	const checkins: RunnerCheckin[] = [
		...(checked.kind === "read" ? checked.checkins : []),
		...(blocking.seen === undefined ? [] : [blocking.seen]),
	];
	const now = liveness.kind === "read" ? liveness.time.now : ports.now.getTime();
	return success({
		attempts,
		dispatched,
		keys,
		fileless,
		issueIds,
		blocking: { now, issues, claims, checkins },
	});
}

/**
 * The attempts an ID names, more than one only for a copy: the one that runs here under it without a file, before the
 * files that say it, then one started here under it (as `findAttempts` does for `execution show`).
 */
export function attemptsNamed(
	context: Pick<ControlContext, "attempts">,
	id: string,
): AttemptFacts[] {
	const all = [...context.attempts.values()];
	for (const rule of [
		(one: AttemptFacts) => one.lost && one.live && one.id === id,
		(one: AttemptFacts) => !one.lost && one.id === id,
		(one: AttemptFacts) => one.startedId === id,
	]) {
		const found = all.filter(rule);
		if (found.length > 0) return found;
	}
	return [];
}

/**
 * Why a pending or accepted control that isn't done is blocked (ADR 0030), the first reason that holds; null when none
 * does, or nothing to judge it by was gathered.
 */
function blockedReason(
	control: Pick<ControlFile, "kind" | "issueUid" | "createdAt">,
	attempt: AttemptFacts | undefined,
	state: "pending" | "accepted",
	ackAt: string | null,
	blocking: BlockingFacts,
): ControlBlockedReason | null {
	const issueUid = control.issueUid ?? attempt?.issueUid ?? null;
	if (control.kind === "retry" && issueUid !== null) {
		const issue = blocking.issues.get(issueUid);
		if (issue?.closed === true) return "issue_closed";
		if (issue?.blocked === true) return "issue_blocked";
		const claim = blocking.claims.get(issueUid);
		// The retried attempt's own claim doesn't block: its runner ends it and starts the next (call 4).
		if (claim !== undefined && claim.generation !== attempt?.generation) {
			return claim.running ? "live_attempt" : "claim_held";
		}
	}
	const claim = issueUid === null ? undefined : blocking.claims.get(issueUid);
	const leaseMs =
		claim !== undefined && claim.generation === attempt?.generation
			? claim.leaseMs
			: DEFAULT_LEASE_MS;
	const longAgo = (at: string | null): boolean => {
		const time = at === null ? Number.NaN : Date.parse(at);
		return !Number.isNaN(time) && blocking.now - time > leaseMs;
	};
	if (state === "accepted") return longAgo(ackAt) ? "stalled" : null;
	if (!longAgo(control.createdAt)) return null;
	const runner = attempt?.runner ?? null;
	if (runner === null) return null;
	// Seen: a check-in that would list this attempt (its runner's name, and either no instance on one side or the same
	// on both, as `control list --runner` matches), or the attempt's holder calling on the issue, as an agent session
	// that is its own runner does.
	const seen = [
		...blocking.checkins.filter((one) => seesAttempt(one, runner)).map((one) => one.seenAt),
		...(attempt?.lastSeenAt == null ? [] : [attempt.lastSeenAt]),
	];
	const since = Date.parse(control.createdAt ?? "");
	return seen.some((at) => Date.parse(at) >= since) ? null : "runner_unseen";
}

/**
 * Why a control just made is blocked: only the retry reasons can hold yet (closed, blocked, claim_held, live_attempt),
 * and only for one its runner can act on. Null when none does, or nothing to judge it by was gathered.
 */
export function blockedOnCreate(
	control: Pick<ControlFile, "kind" | "issueUid" | "createdAt">,
	attempt: AttemptFacts,
	context: ControlContext,
): ControlBlockedReason | null {
	if (context.blocking === undefined) return null;
	return blockedReason(control, attempt, "pending", null, context.blocking);
}

/**
 * Whether a runner checking in as `checkIn` (instance empty for none) runs an attempt that names `runner`: the same
 * name, and the check-in or the attempt names no instance, or both name the same one. `control list --runner` lists
 * the same attempts, so a runner is seen by every control it is shown.
 */
function seesAttempt(
	checkIn: { readonly runner: string; readonly instance: string },
	runner: { readonly name: string; readonly instance: string | null },
): boolean {
	if (checkIn.runner !== runner.name) return false;
	return (
		checkIn.instance === "" || runner.instance === null || checkIn.instance === runner.instance
	);
}

/**
 * The state a `blocked` control is in underneath: `accepted` when an acknowledgement that counts accepts it, else
 * `pending`. A control in any other state is itself.
 */
export function underlyingState(view: ControlView): ControlState {
	if (view.state !== "blocked") return view.state;
	return view.ack?.counts === true && view.ack.outcome === "accepted" ? "accepted" : "pending";
}

/** Whether `at` is at or after `since`; true when either is unknown. */
function atOrAfter(at: string | null, since: string | null): boolean {
	if (at === null || since === null) return true;
	return Date.parse(at) >= Date.parse(since);
}

/** An attempt's runner as a control of `kind` finds it; null when the attempt names none, or isn't the project's. */
export function controlRunner(
	attempt: Pick<AttemptFacts, "runner" | "here"> | undefined,
	kind: ControlKind | null,
): ControlRunner | null {
	if (attempt === undefined || attempt.runner === null) return null;
	const { name, controls } = attempt.runner;
	return {
		name,
		// A runner here is never handed an attempt that ran elsewhere.
		supports: kind !== null && controls.includes(kind) && attempt.here !== false,
		here: attempt.here,
	};
}

/** A control's or an acknowledgement's file, as `saidBy` reads it. */
type Said = Pick<ControlFile, "actor" | "agent" | "via" | "session" | "body" | "unverified"> & {
	readonly runner?: string | null;
	readonly lost?: { readonly file: Said | null };
};

/**
 * Who wrote a file and what it says: as the record's own when it is verified, else apart, as the file's. One from this
 * machine's record has who, no text, and what the altered file in its place says apart.
 */
function saidBy(file: Said): {
	readonly who: Pick<ControlFile, "actor" | "agent" | "via" | "session">;
	readonly text: string | null;
	readonly fromFile: ControlFromFile | null;
} {
	const { actor, agent, via, session, body, unverified, lost } = file;
	const who = { actor, agent, via, session };
	const asFile = (one: Said): ControlFromFile => ({
		actor: one.actor,
		agent: one.agent,
		via: one.via,
		session: one.session,
		runner: one.runner ?? null,
		text: one.body,
	});
	if (unverified === null) {
		return { who, text: body, fromFile: lost?.file == null ? null : asFile(lost.file) };
	}
	return {
		who: { actor: null, agent: null, via: null, session: null },
		text: null,
		fromFile: asFile(file),
	};
}

/**
 * A control's state (ADR 0030), its acknowledgement judged against it. In order: a withdrawal or refusal that counts;
 * `unverified` when this machine can't tell who made it; `done` (a cancel's attempt ended after the control was made, a
 * retry's dispatch key taken by an attempt); an acceptance; else `pending` when the attempt's runner lists the kind, `unsupported` when it doesn't or there is none.
 */
export function judge(
	record: ControlRecord,
	context: ControlContext,
): {
	readonly state: ControlState;
	/** Whether it would move nobody any more (`ControlView.over`). */
	readonly over: boolean;
	readonly ack: ControlAckView | null;
	readonly runner: ControlRunner | null;
	readonly retriedBy: string | null;
	readonly blockedReason: ControlBlockedReason | null;
} {
	const { control, ack } = record;
	const attempt =
		control.executionUid === null ? undefined : context.attempts.get(control.executionUid);
	const runner = controlRunner(attempt, control.kind);
	const fault = ack === null ? null : faultOf(control, ack);
	const counts = ack !== null && fault === null;
	const said = ack === null ? null : saidBy(ack);
	const view: ControlAckView | null =
		ack === null || said === null
			? null
			: {
					id: ack.id ?? ack.name.replace(/\.md$/, ""),
					uid: ack.uid,
					file: ack.file,
					outcome: ack.outcome,
					runner: ack.unverified === null ? ack.runner : null,
					...said.who,
					created_at: ack.createdAt,
					body: said.text,
					counts,
					unverified: ack.unverified,
					from_file: said.fromFile,
					...(ack.lost === undefined ? {} : { missing: ack.lost.problem }),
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
		control.kind === "retry" && id !== null
			? (record.startedAs ?? startedFor(id, control, context.dispatched))
			: null;
	const run =
		attempt ??
		(control.executionUid === null ? undefined : context.fileless.get(control.executionUid));
	const outcome = counts ? ack?.outcome : null;
	const done =
		control.kind === "retry"
			? retriedBy !== null
			: control.kind === "cancel" &&
				run !== undefined &&
				run.ended &&
				atOrAfter(run.endedAt, control.createdAt);
	const settled: ControlState =
		outcome === "withdrawn"
			? "withdrawn"
			: outcome === "refused"
				? "refused"
				: control.unverified !== null
					? "unverified"
					: done
						? "done"
						: outcome === "accepted"
							? "accepted"
							: runner?.supports === true
								? "pending"
								: "unsupported";
	const over =
		settled === "unverified"
			? movesNobody(record, attempt, context)
			: settled === "withdrawn" || settled === "refused" || settled === "done";
	const blockedReasonNow =
		(settled === "pending" || settled === "accepted") && context.blocking !== undefined
			? blockedReason(control, attempt, settled, ack?.createdAt ?? null, context.blocking)
			: null;
	const state: ControlState = blockedReasonNow === null ? settled : "blocked";
	return { state, over, ack: view, runner, retriedBy, blockedReason: blockedReasonNow };
}

/**
 * The attempt that took a retry's ID as its dispatch key, by its file or this machine's record, when the start itself
 * recorded none for the retry. One at another issue, or from before the retry, only happens to have the same key.
 */
function startedFor(
	id: string,
	control: Pick<ControlFile, "issueUid" | "createdAt">,
	dispatched: ControlContext["dispatched"],
): string | null {
	const attempt = dispatched
		.get(id)
		?.find(
			(one) =>
				(control.issueUid === null || one.issueUid === control.issueUid) &&
				atOrAfter(one.startedAt, control.createdAt),
		);
	return attempt?.id ?? null;
}

/**
 * Whether an unverified control would move nobody even if its writer were known, so nobody needs to hear of it: every
 * control from before ShipFR sealed them that is long done, among others. It decides only what is said. A cancel, once its
 * attempt here ended. A retry, once its issue is closed, an attempt at the issue started after it, or a file beside it
 * refused or withdrew it and its attempt no longer runs: while one runs, a file from elsewhere quiets nothing.
 */
function movesNobody(
	{ control, ack }: ControlRecord,
	attempt: AttemptFacts | undefined,
	context: ControlContext,
): boolean {
	if (!control.valid || attempt === undefined || attempt.here === false) return true;
	if (control.kind === "cancel") return attempt.ended;
	if (attempt.issueUid !== null) {
		if (context.blocking?.issues.get(attempt.issueUid)?.closed === true) return true;
		for (const other of context.attempts.values()) {
			if (other.uid === attempt.uid || other.issueUid !== attempt.issueUid) continue;
			if (other.startedAt !== null && atOrAfter(other.startedAt, control.createdAt)) return true;
		}
	}
	return (
		!attempt.live &&
		ack?.valid === true &&
		ack.controlUid === control.uid &&
		(ack.outcome === "refused" || ack.outcome === "withdrawn")
	);
}

/** A control as results show it, with its issue's and attempt's readable IDs when the project has them. */
export function controlViewOf(record: ControlRecord, context: ControlContext): ControlView {
	const { control } = record;
	const { state, over, ack, runner, retriedBy, blockedReason: blocked } = judge(record, context);
	const id = shownControlId(control);
	const said = saidBy(control);
	const attempt =
		control.executionUid === null ? undefined : context.attempts.get(control.executionUid);
	return {
		id,
		// A copy has the first one's UID, so it is named by its file only.
		uid: control.unverified === "copied" ? null : control.uid,
		file: control.file,
		issue: {
			uid: control.issueUid,
			id:
				(control.issueUid === null ? undefined : context.issueIds.get(control.issueUid)) ??
				controlIssueId(id),
		},
		execution: { uid: control.executionUid, id: attempt?.id ?? executionIdOf(id) },
		kind: control.kind,
		...said.who,
		created_at: control.createdAt,
		reason: said.text,
		unverified: control.unverified,
		from_file: said.fromFile,
		...(control.lost === undefined ? {} : { missing: control.lost.problem }),
		state,
		blocked_reason: blocked,
		over,
		runner,
		retried_by: retriedBy,
		ack,
		valid: control.valid,
		revision: control.revision,
		diagnostics:
			control.lost === undefined || over || context.atHome === false
				? control.diagnostics
				: [
						missingControl(
							id,
							control,
							control.lost.problem,
							ack?.counts === true && ack.outcome === "accepted",
						),
					],
	};
}

/** What became of the file of a control given here, after "the file of that control". */
export const CONTROL_FILE_PROBLEM: Readonly<Record<ControlFileProblem, string>> = {
	missing: "is missing here",
	altered: "has been altered",
	no_key: "can't be checked, since this machine has no key for it",
};

/** The warning on an open control whose file is gone or altered: that it still asks, and what ends it. */
function missingControl(
	id: string,
	control: Pick<ControlFile, "actor" | "agent" | "kind">,
	problem: ControlFileProblem,
	accepted: boolean,
): Diagnostic {
	const asked = `${control.agent ?? control.actor} asked for this ${control.kind} on this machine, and the file of that control ${CONTROL_FILE_PROBLEM[problem]}, so ShipFR can't say why.`;
	const ends = accepted
		? `It was accepted, so it is over once ${control.kind === "retry" ? "the next attempt starts" : "the attempt ends"}.`
		: `It still asks until it is answered. If it isn't wanted any more, withdraw it: \`shipfr control ack ${id} --withdraw\` in a terminal.`;
	return { code: "control.missing", severity: "warning", message: `${asked} ${ends}` };
}

/** Whether a list shows the control: not one whose file is gone once it is over, which only `showControl` still tells of. */
export function isListed(view: Pick<ControlView, "missing" | "over">): boolean {
	return view.missing !== "missing" || !view.over;
}

/** Whether a file name may hold one of an attempt's controls: its ID, `-c`, a number, in any case. */
export function namesAttemptControl(executionId: string): (name: string) => boolean {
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
		const n = controlNumber(id);
		if (n !== null && id?.toLowerCase().startsWith(prefix) && n > highest) highest = n;
	}
	return `${executionId}-c${highest + 1}`;
}

/** Whether a control still waits on its runner: pending, unsupported, blocked, or accepted and not yet done. */
export function isOpen(state: ControlState): boolean {
	return (
		state === "pending" || state === "unsupported" || state === "accepted" || state === "blocked"
	);
}
