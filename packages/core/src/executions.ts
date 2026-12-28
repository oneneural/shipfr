import {
	DISPATCH_KEY,
	type Diagnostic,
	EXECUTION_CONTROLS,
	EXECUTION_OUTCOMES,
	EXECUTION_RUNNER_INSTANCE_MAX,
	EXECUTION_RUNNER_NAME_MAX,
	EXECUTION_SUMMARY_CHARS,
	EXECUTIONS_FOLDER,
	type ExecutionAttempt,
	type ExecutionControl,
	type ExecutionEntry,
	type ExecutionFileProblem,
	type ExecutionLatest,
	type ExecutionOutcome,
	type ExecutionRunner,
	type ExecutionState,
	type ExecutionSummary,
	type ExecutionView,
	type ExecutionWorkspace,
	type Outcome,
	type ParsedSource,
} from "@shipfr/contracts";
import {
	type ExecutionBody,
	type ExecutionEntrySource,
	plainText,
	readExecutionBody,
} from "@shipfr/markdown";
import { AGENT_NAME } from "./agents.ts";
import { type ClaimTime, claimTime } from "./claims.ts";
import { ownedText, ownedUids, ownsProjectUid, type ProjectOwner } from "./forks.ts";
import { deepFreeze } from "./freeze.ts";
import {
	type FileRules,
	hasError,
	locate,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { ISSUE_ID_SOURCE, normalizeIssueId } from "./issue-ids.ts";
import { unreadableDiagnostic } from "./limits.ts";
import { folderFailure } from "./link-out.ts";
import { success } from "./outcome.ts";
import type {
	ClaimEpoch,
	ClaimRecord,
	ContentReader,
	ExecutionRecord,
	ExecutionsRead,
	SourceRead,
	StartWritten,
} from "./ports.ts";
import { recordNameCheck } from "./record-names.ts";
import { suspectedInSource } from "./secret-writes.ts";
import { wholeSeconds } from "./time.ts";
import {
	extensions,
	isPlainMapping,
	isSingleLine,
	RUNNER_NAME,
	singleLine,
	timestamp,
	uid,
	type ValueCheck,
} from "./values.ts";

/**
 * An execution's ID as ShipFR writes it: the issue's readable ID (dotted for a child, ADR 0017), `-e`, and a number
 * (ADR 0014): `ATL-44-e1`, `SHIP-282.5-e1`.
 */
const EXECUTION_ID = new RegExp(`^(${ISSUE_ID_SOURCE})-e([1-9][0-9]*)$`);
const executionNameProblems = recordNameCheck(EXECUTION_ID);
/** The same, as a person types it: any case, leading zeros allowed. */
const EXECUTION_ID_ANY_CASE =
	/^([A-Za-z][A-Za-z0-9]{1,9}-[0-9]+(?:\.[0-9]+)*)-[eE]0*([1-9][0-9]*)$/;
const UID_ANY_CASE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The execution ID a file name is, `ATL-44-e1` for `ATL-44-e1.md`, or null. */
function executionNameId(name: string): string | null {
	if (!name.endsWith(".md")) return null;
	const id = name.slice(0, -3);
	return EXECUTION_ID.test(id) ? id : null;
}

/** The issue ID and number of an execution ID, or null when it isn't one. */
export function splitExecutionId(
	id: string,
): { readonly issue: string; readonly n: number } | null {
	const match = EXECUTION_ID.exec(id);
	return match === null ? null : { issue: match[1] as string, n: Number(match[2]) };
}

/** What a reference to an execution names: its ID (normalized), its UID, or neither (then maybe an issue). */
export type ExecutionRef =
	| { readonly kind: "id"; readonly id: string }
	| { readonly kind: "uid"; readonly uid: string }
	| { readonly kind: "other" };

export function parseExecutionRef(ref: string): ExecutionRef {
	const text = ref.trim();
	if (UID_ANY_CASE.test(text)) return { kind: "uid", uid: text.toLowerCase() };
	const match = EXECUTION_ID_ANY_CASE.exec(text);
	const issue = match === null ? null : normalizeIssueId(match[1] as string);
	if (match === null || issue === null) return { kind: "other" };
	return { kind: "id", id: `${issue}-e${match[2]}` };
}

const executionId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as ATL-44-e1" }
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

const positiveInteger: ValueCheck = (value) =>
	typeof value !== "number" || !Number.isInteger(value)
		? { code: "validation.wrong_type", expected: "a positive integer" }
		: value >= 1
			? null
			: { code: "validation.bad_value", expected: "a positive integer" };

const outcome: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: EXECUTION_OUTCOMES.join(", ") }
		: (EXECUTION_OUTCOMES as readonly string[]).includes(value)
			? null
			: { code: "validation.bad_value", expected: `one of ${EXECUTION_OUTCOMES.join(", ")}` };

/**
 * The attempt's runner (ADR 0030) is never a reason to refuse the file: a runner that breaks its rule leaves the
 * attempt without one (`readRunner`), and the file stays valid and writable for its holder.
 */
const runner: ValueCheck = () => null;

/** Nor is its dispatch key or `retry_of` (ADR 0030): one that breaks its rule is read as absent (`readDispatch`). */
const dispatch: ValueCheck = () => null;

/** ADR 0014's frontmatter of an execution file, with ADR 0030's runner. */
export const EXECUTION_RULES: FileRules = {
	noun: "The execution",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: executionId },
		project_uid: { required: true, check: uid },
		issue_uid: { required: true, check: uid },
		agent: { required: false, check: agentName },
		actor: { required: true, check: singleLine },
		via: { required: true, check: singleLine },
		session: { required: false, check: uid },
		generation: { required: true, check: positiveInteger },
		started_at: { required: true, check: timestamp },
		ended_at: { required: false, check: timestamp },
		outcome: { required: false, check: outcome },
		runner: { required: false, check: runner },
		dispatch_key: { required: false, check: dispatch },
		retry_of: { required: false, check: dispatch },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(["evidence", "approvals", "requested_by"]),
};

/** The facts and fields each kind of entry may have (ADR 0014), in the order ShipFR writes them. */
const ENTRY_SHAPES: Readonly<
	Record<ExecutionEntrySource["kind"], { facts: readonly string[]; fields: readonly string[] }>
> = {
	Progress: { facts: ["At", "Phase"], fields: ["Links", "Blocker"] },
	Handoff: {
		facts: ["At", "Branch", "Revision"],
		fields: [
			"Done",
			"Remaining",
			"Files",
			"Decisions",
			"Checks run",
			"Problems",
			"Next step",
			"Open input",
		],
	},
	Workspace: {
		facts: [
			"At",
			"Repository",
			"Branch",
			"Head",
			"Base",
			"Worktree",
			"Isolation",
			"Source",
			"Paths truncated",
		],
		fields: ["Paths"],
	},
	Resumed: { facts: ["At", "Session", "Actor", "Via", "Generation"], fields: [] },
	Submitted: { facts: ["At", "Branch", "Revision", "To"], fields: [] },
	Ended: { facts: ["At", "Reason", "By", "Control"], fields: [] },
};

/** One execution file as read and checked on its own. */
export interface ExecutionFile {
	/** The file name in `.shipfr/executions/`. */
	readonly name: string;
	/** Relative to the project root. */
	readonly file: string;
	readonly revision: string | null;
	/** The frontmatter's values where they follow their rule; null otherwise. */
	readonly uid: string | null;
	readonly id: string | null;
	readonly issueUid: string | null;
	readonly agent: string | null;
	readonly actor: string | null;
	readonly via: string | null;
	readonly session: string | null;
	readonly generation: number | null;
	readonly startedAt: string | null;
	readonly endedAt: string | null;
	readonly outcome: ExecutionOutcome | null;
	/** The runner its frontmatter names (ADR 0030), when the key follows its rule. */
	readonly runner: ExecutionRunner | null;
	/** The dispatch key its frontmatter names (ADR 0030), when it follows its rule. */
	readonly dispatchKey: string | null;
	/** The attempt it retries, by ID (ADR 0030), when the key follows its rule. */
	readonly retryOf: string | null;
	/** The body's entries; null when the file can't be parsed. */
	readonly body: ExecutionBody | null;
	/** The body's text as read, for an entry's own text (ADR 0015); absent when the file can't be parsed. */
	readonly text?: string;
	readonly diagnostics: readonly Diagnostic[];
	/** No error: ShipFR may write it. */
	readonly valid: boolean;
	/** It declares a newer schema: shown, never written. */
	readonly newerSchema: boolean;
	/** Each frontmatter key's 1-based file line, for a diagnostic that compares files; empty when it can't be parsed. */
	readonly keyLines: ReadonlyMap<string, number>;
	/** Only on an attempt from this machine's record: what became of its file. */
	readonly lost?: LostFile;
	/** Only when its file names another issue, runner, dispatch key or `retry_of` than this machine's record: as read. */
	readonly asRead?: ExecutionFile;
}

/** What became of the file of an attempt started here that no file holds. */
interface LostFile {
	readonly problem: ExecutionFileProblem;
	/** Another attempt's file has its name. */
	readonly taken: boolean;
}

/**
 * The view of each frozen parse (SHIP-410.2), as `issue-view.ts` keeps an issue's: a content reader may give back the
 * same frozen parse while a file's bytes are the same (the store does), and a view depends only on that parse, the
 * file's name and the UIDs its project owns, so it is checked once. It is kept only as long as its parse is.
 */
const kept = new WeakMap<
	ParsedSource,
	{ readonly name: string; readonly owned: string; readonly view: ExecutionFile }
>();

/**
 * An execution file as it is on disk: its values where they follow their rule, and every problem on its own. The view
 * of a frozen parse is frozen, and reused for the same name and project. Its state is never kept: that is the runtime
 * store's and the clock's (`livenessOf`), worked out on every read.
 */
export function viewExecution(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
): ExecutionFile {
	if (read.kind !== "read" || !Object.isFrozen(read.source)) {
		return checkExecution(name, read, owner);
	}
	const owned = ownedUids(owner).join(" ");
	const found = kept.get(read.source);
	if (found !== undefined && found.name === name && found.owned === owned) return found.view;
	const view = deepFreeze(checkExecution(name, read, owner));
	kept.set(read.source, { name, owned, view });
	return view;
}

function checkExecution(
	name: string,
	read: Exclude<SourceRead, { kind: "missing" }>,
	owner: ProjectOwner,
): ExecutionFile {
	const file = `${EXECUTIONS_FOLDER}/${name}`;
	const none = {
		name,
		file,
		uid: null,
		id: null,
		issueUid: null,
		agent: null,
		actor: null,
		via: null,
		session: null,
		generation: null,
		startedAt: null,
		endedAt: null,
		outcome: null,
		runner: null,
		dispatchKey: null,
		retryOf: null,
		body: null,
		valid: false,
		newerSchema: false,
		keyLines: new Map<string, number>(),
	};
	if (read.kind === "unreadable") {
		return {
			...none,
			revision: null,
			diagnostics: [unreadableDiagnostic(file, read)],
		};
	}
	const { source } = read;
	if (!source.ok) return { ...none, revision: source.revision, diagnostics: source.diagnostics };

	const validation = validateFrontmatter(source, EXECUTION_RULES);
	const at = locate(source);
	const diagnostics: Diagnostic[] = [...validation.diagnostics];
	const value = <T>(key: string): T | null =>
		validation.brokenKeys.has(key) ? null : ((source.data[key] as T | undefined) ?? null);
	const project = value<string>("project_uid");
	if (project !== null && !ownsProjectUid(owner, project)) {
		diagnostics.push({
			code: "validation.project_mismatch",
			severity: "error",
			message: `\`project_uid\` is ${project}, but the project's descriptor has ${ownedText(owner)}.`,
			...at("project_uid"),
		});
	}
	const endedAt = value<string>("ended_at");
	const ended = value<ExecutionOutcome>("outcome");
	if ((endedAt === null) !== (ended === null) && !validation.brokenKeys.has("ended_at")) {
		const missing = endedAt === null ? "ended_at" : "outcome";
		diagnostics.push({
			code: "validation.missing_key",
			severity: "error",
			message: `\`${missing}\` is required with \`${missing === "ended_at" ? "outcome" : "ended_at"}\`: an execution ends with both.`,
			...at(missing === "ended_at" ? "outcome" : "ended_at"),
		});
	}
	const id = value<string>("id");
	diagnostics.push(...executionNameProblems(name, id, at));
	const body = readExecutionBody(source.body);
	diagnostics.push(...entryDiagnostics(body, source, ended));
	const ran = readRunner(source.data.runner, at("runner"));
	diagnostics.push(...ran.diagnostics);
	const dispatchKey = readDispatch(
		source.data.dispatch_key,
		"dispatch_key",
		DISPATCH_KEY,
		"1 to 200 characters of A-Z a-z 0-9 . _ : / -",
		at("dispatch_key"),
	);
	const retryOf = readDispatch(
		source.data.retry_of,
		"retry_of",
		EXECUTION_ID,
		"an execution's ID (ATL-44-e1)",
		at("retry_of"),
	);
	diagnostics.push(...dispatchKey.diagnostics, ...retryOf.diagnostics);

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
		agent: value("agent"),
		actor: value("actor"),
		via: value("via"),
		session: value("session"),
		generation: value("generation"),
		startedAt: value("started_at"),
		endedAt,
		outcome: ended,
		runner: ran.runner,
		dispatchKey: dispatchKey.value,
		retryOf: retryOf.value,
		body,
		text: source.body,
		diagnostics: ordered,
		valid: !hasError(ordered),
		newerSchema: validation.newerSchema,
		keyLines: source.keyLines,
	};
}

/**
 * The runner a file names (ADR 0030), as contracts give it, with what reading it found. A mapping that breaks the
 * rule (no profile-form name of at most 64 characters, an instance that isn't one line of at most 100, controls that
 * aren't a list) leaves the attempt without a runner, with a warning. A control this build doesn't know is ignored
 * with a note, and the known ones are kept; so are other keys of the mapping, unread.
 */
function readRunner(
	value: unknown,
	at: { readonly line?: number },
): { readonly runner: ExecutionRunner | null; readonly diagnostics: readonly Diagnostic[] } {
	if (value === undefined || value === null) return { runner: null, diagnostics: [] };
	const ignored = (why: string): { runner: null; diagnostics: Diagnostic[] } => ({
		runner: null,
		diagnostics: [
			{
				code: "execution.runner_ignored",
				severity: "warning",
				message: `\`runner\` is ignored: ${why}. The attempt is read as having no runner.`,
				...at,
			},
		],
	});
	if (!isPlainMapping(value)) return ignored("it is not a mapping");
	const { name, instance, controls } = value as Record<string, unknown>;
	if (typeof name !== "string" || !RUNNER_NAME.test(name)) {
		return ignored(
			`its name is missing or not a lowercase letter, then lowercase letters, digits and -, at most ${EXECUTION_RUNNER_NAME_MAX} in all`,
		);
	}
	if (
		instance !== undefined &&
		instance !== null &&
		(typeof instance !== "string" ||
			!isSingleLine(instance) ||
			instance.length > EXECUTION_RUNNER_INSTANCE_MAX)
	) {
		return ignored(
			`its instance is not one line of at most ${EXECUTION_RUNNER_INSTANCE_MAX} characters`,
		);
	}
	if (controls !== undefined && controls !== null && !Array.isArray(controls)) {
		return ignored("its controls are not a list");
	}
	const diagnostics: Diagnostic[] = [];
	const known: ExecutionControl[] = [];
	for (const item of Array.isArray(controls) ? controls : []) {
		if ((EXECUTION_CONTROLS as readonly unknown[]).includes(item)) {
			if (!known.includes(item as ExecutionControl)) known.push(item as ExecutionControl);
			continue;
		}
		diagnostics.push({
			code: "execution.unknown_control",
			severity: "note",
			message: `${JSON.stringify(item)} is not a control this version knows (${EXECUTION_CONTROLS.join(", ")}); it is ignored.`,
			...at,
		});
	}
	return {
		runner: {
			name,
			instance: typeof instance === "string" ? instance : null,
			controls: EXECUTION_CONTROLS.filter((control) => known.includes(control)),
		},
		diagnostics,
	};
}

/**
 * A dispatch key or `retry_of` a file names (ADR 0030): a string of its form, else read as absent with a warning, so
 * the file stays valid and writable for its holder.
 */
function readDispatch(
	value: unknown,
	key: "dispatch_key" | "retry_of",
	form: RegExp,
	expected: string,
	at: { readonly line?: number },
): { readonly value: string | null; readonly diagnostics: readonly Diagnostic[] } {
	if (value === undefined || value === null) return { value: null, diagnostics: [] };
	if (typeof value === "string" && form.test(value)) return { value, diagnostics: [] };
	return {
		value: null,
		diagnostics: [
			{
				code: "execution.dispatch_ignored",
				severity: "warning",
				message: `\`${key}\` is ignored: it is not ${expected}. The attempt is read without it.`,
				...at,
			},
		],
	};
}

/** A Workspace entry as contracts give it (ADR 0030): its facts, and its `Paths` list. */
export function workspaceOf(entry: ExecutionEntrySource): ExecutionWorkspace {
	const fact = (label: string): string | null => {
		const value = entry.facts.find(([name]) => name === label)?.[1];
		return value === undefined || value === "" ? null : value;
	};
	const paths = entry.fields.find(([name]) => name === "Paths")?.[1] ?? "";
	const truncated = Number(fact("Paths truncated") ?? "0");
	return {
		n: entry.n,
		at: fact("At"),
		repository: fact("Repository"),
		branch: fact("Branch"),
		head: fact("Head"),
		base: fact("Base"),
		worktree: fact("Worktree"),
		isolation: fact("Isolation"),
		source: fact("Source"),
		paths: paths
			.split("\n")
			.map((line) => /^[-*+] (.*)$/.exec(line.trim())?.[1]?.trim() ?? "")
			.filter((path) => path !== ""),
		paths_truncated: Number.isInteger(truncated) && truncated > 0 ? truncated : 0,
	};
}

/** The latest Workspace entry of a file (ADR 0030), or null before the first. */
export function latestWorkspace(file: ExecutionFile): ExecutionWorkspace | null {
	const entries = file.body?.entries ?? [];
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as ExecutionEntrySource;
		if (entry.kind === "Workspace") return workspaceOf(entry);
	}
	return null;
}

/** ADR 0014's reading rules for entries: notes and warnings that never block anything. */
function entryDiagnostics(
	body: ExecutionBody,
	source: Extract<ParsedSource, { ok: true }>,
	ended: ExecutionOutcome | null,
): Diagnostic[] {
	const line = (bodyLine: number): number => source.bodyLine + bodyLine - 1;
	const diagnostics: Diagnostic[] = body.unknown.map(({ heading, line: at }) => ({
		code: "execution.unknown_entry",
		severity: "note",
		message: `"## ${heading}" is not an entry ShipFR knows; it is kept as written.`,
		line: line(at),
	}));
	const counts = new Map<string, number>();
	let closed = false;
	for (const entry of body.entries) {
		const heading = `${entry.kind}${entry.n === null ? "" : ` ${entry.n}`}`;
		const count = (counts.get(entry.kind) ?? 0) + 1;
		counts.set(entry.kind, count);
		if (closed) {
			diagnostics.push({
				code: "execution.entry_order",
				severity: "warning",
				message: `"${heading}" comes after the execution ended.`,
				line: line(entry.line),
			});
		} else if (entry.n !== null && entry.n !== count) {
			diagnostics.push({
				code: "execution.entry_order",
				severity: "warning",
				message: `"${heading}" is ${entry.kind} number ${count} in the file.`,
				line: line(entry.line),
			});
		}
		if (entry.kind === "Submitted" || entry.kind === "Ended") closed = true;
		const shape = ENTRY_SHAPES[entry.kind];
		for (const [label] of entry.facts) {
			if (!shape.facts.includes(label)) {
				diagnostics.push(unknown(`"${label}" is not a fact of ${heading}`, line(entry.line)));
			}
		}
		for (const [name] of entry.fields) {
			if (!shape.fields.includes(name)) {
				diagnostics.push(unknown(`"### ${name}" is not a field of ${heading}`, line(entry.line)));
			}
		}
	}
	const last = body.entries.at(-1);
	const lastEnd =
		last?.kind === "Submitted"
			? "submitted"
			: last?.kind === "Ended"
				? (last.facts.find(([label]) => label === "Reason")?.[1] ?? null)
				: null;
	if (ended !== null ? lastEnd !== ended : lastEnd !== null) {
		diagnostics.push({
			code: "execution.end_mismatch",
			severity: "warning",
			message:
				ended === null
					? "The last entry ends the execution, but the frontmatter has no `outcome`."
					: `\`outcome\` is ${ended}, but the last entry ${last === undefined ? "is missing" : `is "${last.kind}"${lastEnd === null ? "" : ` (${lastEnd})`}`}.`,
			...(last === undefined ? {} : { line: line(last.line) }),
		});
	}
	return diagnostics;
}

function unknown(what: string, line: number): Diagnostic {
	return {
		code: "metadata.unknown_key",
		severity: "note",
		message: `${what}; it is kept as written.`,
		line,
	};
}

/**
 * Whether the holder of a live execution may write to its file: it has no error but on its end (ADR 0014). This
 * computer's record says whether the execution runs, so an `outcome` or `ended_at` that breaks its rule, or stands
 * without the other, stops nobody; the entry that ends it puts both right.
 */
export function takesEntries(file: ExecutionFile): boolean {
	return file.diagnostics.every(
		(one) => one.severity !== "error" || one.key === "outcome" || one.key === "ended_at",
	);
}

/** Every execution file of a project, read and checked on its own; a file removed meanwhile is left out. */
export async function loadExecutions(
	content: ContentReader,
	root: string,
	owner: ProjectOwner,
	/** Only names this keeps, so a command on one issue reads only its files. */
	keep: (name: string) => boolean = () => true,
): Promise<Outcome<ExecutionFile[]>> {
	const folder = await content.listExecutionFiles(root);
	if (folder.kind === "unreadable") {
		return folderFailure(EXECUTIONS_FOLDER, root, folder);
	}
	const reads = await Promise.all(
		folder.names
			.filter(keep)
			.map(
				async (name): Promise<[string, SourceRead]> => [
					name,
					await content.readExecutionFile(root, name),
				],
			),
	);
	const files: ExecutionFile[] = [];
	for (const [name, read] of reads) {
		if (read.kind === "missing") continue;
		if (read.kind === "read") content.workingOn?.(root, `${EXECUTIONS_FOLDER}/${name}`);
		files.push(viewExecution(name, read, owner));
	}
	return success(checkExecutionSet(files));
}

const fileNameOf = (row: Pick<ExecutionRecord, "file">): string =>
	row.file.slice(row.file.lastIndexOf("/") + 1);

/** Whether a file has the name of the attempt with this ID, in any case. */
function sameName(name: string, id: string): boolean {
	return name.toLowerCase() === `${id.toLowerCase()}.md`;
}

/** Whether an attempt still runs by its row and its issue's claim alone, whatever its file says. */
function runsNow(row: ExecutionRecord, liveness: Extract<Liveness, { kind: "read" }>): boolean {
	const claim = liveness.claims.get(row.issueUid) ?? null;
	return row.endedAt === null && derivedEnd(row, claim, liveness.time, liveness.epoch) === null;
}

/**
 * The project's attempts, from their files and this machine's record of those started here (ADR 0014). One started here
 * is held by the file with its UID, whatever that is named, and its issue, runner, dispatch key and `retry_of` are the
 * record's. Without such a file it comes from the record (`lost`): an unreadable file under its name is that altered
 * file, and a file there with another UID is another attempt, which stands for itself.
 *
 * With `keep`, only files of these names count, and a lost attempt only while it runs or when it is among `uids`. An
 * attempt that runs is looked for in the whole folder, after its row was read, before it is called lost.
 */
export async function loadAttempts(
	content: ContentReader,
	project: ProjectOwner & { readonly path: string },
	liveness: Liveness,
	ask: {
		readonly keep?: (name: string) => boolean;
		/** The files already read. */
		readonly files?: readonly ExecutionFile[];
		/** Only these attempts are sought, instead of every one of the project. */
		readonly issueUid?: string;
		readonly uids?: ReadonlySet<string>;
		/** For a list: a lost attempt that ended isn't in one (`isListedAttempt`), so none is made. */
		readonly listed?: boolean;
	} = {},
): Promise<Outcome<ExecutionFile[]>> {
	const keep = ask.keep ?? (() => true);
	const read =
		ask.files === undefined
			? await loadExecutions(content, project.path, project, keep)
			: success(ask.files);
	if (!read.ok) return read;
	if (liveness.kind !== "read") return success([...read.value]);
	const rows = [...liveness.rows.values()].filter((row) => row.started !== undefined);
	const have = new Set(read.value.map((file) => file.uid));
	const sought = new Set(
		rows
			.filter(
				(row) =>
					!have.has(row.uid) &&
					(ask.uids?.has(row.uid) === true ||
						((ask.issueUid === undefined || ask.issueUid === row.issueUid) &&
							runsNow(row, liveness))),
			)
			.map((row) => row.uid),
	);
	let files = read.value;
	if (sought.size > 0) {
		const all = await loadExecutions(content, project.path, project);
		if (!all.ok) return all;
		files = all.value.filter(
			(file) => keep(file.name) || (file.uid !== null && sought.has(file.uid)),
		);
	}
	const every = ask.keep === undefined && ask.issueUid === undefined && ask.listed !== true;
	return success(placeAttempts(files, rows, (row) => every || sought.has(row.uid)));
}

/** The files with this machine's record of the attempts started here, and those that no file holds, if `wanted`. */
function placeAttempts(
	files: readonly ExecutionFile[],
	rows: readonly ExecutionRecord[],
	wanted: (row: ExecutionRecord) => boolean,
): ExecutionFile[] {
	const byName = new Map(files.map((file) => [file.name, file]));
	const byUid = new Map(rows.map((row) => [row.uid, row]));
	const held = new Set(files.map((file) => file.uid));
	const altered = new Map<ExecutionFile, ExecutionFile>();
	const lost: ExecutionFile[] = [];
	for (const row of rows) {
		if (held.has(row.uid)) continue;
		const named = byName.get(fileNameOf(row));
		if (named !== undefined && named.uid === null) altered.set(named, lostAttempt(row, named));
		else if (wanted(row)) lost.push(lostAttempt(row, named ?? null));
	}
	return [
		...files.map((file) => {
			const row = file.uid === null ? undefined : byUid.get(file.uid);
			return row === undefined ? (altered.get(file) ?? file) : byRecord(file, row);
		}),
		...lost,
	];
}

/** An attempt's file with what this machine's record says it was started with; the file itself when they agree. */
export function byRecord(file: ExecutionFile, row: ExecutionRecord): ExecutionFile {
	const { started } = row;
	if (started === undefined) return file;
	const recorded = {
		issueUid: row.issueUid,
		runner: started.runner,
		dispatchKey: started.dispatchKey,
		retryOf: started.retryOf,
	};
	return differing(file, recorded).length === 0 ? file : { ...file, ...recorded, asRead: file };
}

/** The frontmatter keys in which a file says otherwise. */
function differing(
	file: ExecutionFile,
	by: Pick<ExecutionFile, "issueUid" | "runner" | "dispatchKey" | "retryOf">,
): ("issue_uid" | "runner" | "dispatch_key" | "retry_of")[] {
	return [
		...(file.issueUid === by.issueUid ? [] : ["issue_uid" as const]),
		...(JSON.stringify(runnerParts(file.runner)) === JSON.stringify(runnerParts(by.runner))
			? []
			: ["runner" as const]),
		...(file.dispatchKey === by.dispatchKey ? [] : ["dispatch_key" as const]),
		...(file.retryOf === by.retryOf ? [] : ["retry_of" as const]),
	];
}

const runnerParts = (runner: ExecutionRunner | null): unknown =>
	runner === null ? null : [runner.name, runner.instance, runner.controls];

/** An attempt started here whose file is gone or altered (`there`), as the record has it: never its reports. */
export function lostAttempt(row: ExecutionRecord, there: ExecutionFile | null): ExecutionFile {
	const started = row.started;
	const altered = there !== null && there.uid === null;
	return {
		name: fileNameOf(row),
		file: row.file,
		revision: null,
		uid: row.uid,
		id: row.id,
		issueUid: row.issueUid,
		agent: row.agent,
		actor: started?.actor ?? null,
		via: started?.via ?? null,
		session: row.session,
		generation: row.generation,
		startedAt: wholeSeconds(new Date(row.startedAt)),
		endedAt: null,
		outcome: null,
		runner: started?.runner ?? null,
		dispatchKey: started?.dispatchKey ?? null,
		retryOf: started?.retryOf ?? null,
		body: null,
		diagnostics: altered ? there.diagnostics : [],
		valid: !altered,
		newerSchema: altered && there.newerSchema,
		keyLines: new Map(),
		lost: { problem: altered ? "altered" : "missing", taken: there !== null && !altered },
	};
}

/** What the landed write of a new attempt's file records, from the file itself; null when it can't be told. */
export function startWrittenBy(
	name: string,
	read: SourceRead,
	project: ProjectOwner,
): StartWritten | null {
	if (read.kind === "missing") return null;
	const { uid, issueUid, actor, via, runner, dispatchKey, retryOf } = viewExecution(
		name,
		read,
		project,
	);
	if (uid === null || issueUid === null || actor === null || via === null) return null;
	return { projectUid: project.uid, issueUid, uid, actor, via, runner, dispatchKey, retryOf };
}

/** Whether a list shows an attempt: not one that ended and has no file, as after a prune. By its ID it is still shown. */
export function isListedAttempt(summary: Pick<ExecutionSummary, "missing" | "state">): boolean {
	return (
		summary.missing !== "missing" || summary.state === "running" || summary.state === "waiting"
	);
}

/**
 * The attempts a reference to an execution names, more than one only for a copy. An ID means the attempt that runs here
 * under it before a file that took its name, then the file of that name, one that says it is that ID, and one started
 * here under it, whatever its file is called now or whether it has one.
 */
export async function findAttempts(
	content: ContentReader,
	project: ProjectOwner & { readonly path: string },
	ref: Exclude<ExecutionRef, { kind: "other" }>,
	liveness: Liveness,
	/** The files read first for an ID, before the whole folder. */
	near: (name: string) => boolean = (name) => ref.kind === "id" && sameName(name, ref.id),
): Promise<Outcome<ExecutionFile[]>> {
	const rows = liveness.kind === "read" ? [...liveness.rows.values()] : [];
	const mine = (uid: string | null): boolean =>
		uid !== null &&
		(ref.kind === "uid"
			? uid === ref.uid
			: rows.some((row) => row.uid === uid && row.id === ref.id));
	const uids = new Set(rows.filter((row) => mine(row.uid)).map((row) => row.uid));
	const runs = (file: ExecutionFile): boolean => {
		const row = rowOf(file, liveness);
		return row !== undefined && liveness.kind === "read" && runsNow(row, liveness);
	};
	const rules: ((file: ExecutionFile) => boolean)[] =
		ref.kind === "uid"
			? [(file) => file.uid === ref.uid]
			: [
					(file) => file.lost !== undefined && mine(file.uid) && runs(file),
					(file) => file.lost?.problem !== "missing" && sameName(file.name, ref.id),
					(file) => file.lost?.problem !== "missing" && file.id === ref.id,
					(file) => mine(file.uid),
				];
	const first = (files: readonly ExecutionFile[], among = rules): ExecutionFile[] => {
		for (const rule of among) {
			const found = files.filter(rule);
			if (found.length > 0) return found;
		}
		return [];
	};
	if (ref.kind === "id") {
		const beside = await loadAttempts(content, project, liveness, { keep: near, uids });
		if (!beside.ok) return beside;
		const found = first(beside.value, rules.slice(0, 2));
		if (found.length > 0) return success(found);
	}
	const all = await loadAttempts(content, project, liveness, { uids });
	return all.ok ? success(first(all.value)) : all;
}

/**
 * ADR 0014's identity rules across the files read: each file whose uid another has gets `identity.duplicate_uid`, an
 * error, and each whose id another has gets `identity.duplicate_id`, a warning, naming the others, as issues get them
 * (ADR 0001, ADR 0037 C10). Values that broke their own rule are null, so they are not compared.
 */
function checkExecutionSet(files: readonly ExecutionFile[]): ExecutionFile[] {
	const found = new Map<ExecutionFile, Diagnostic[]>();
	for (const [key, severity, code, after] of [
		["uid", "error", "identity.duplicate_uid", "Give the copied file a new uid and id."],
		[
			"id",
			"warning",
			"identity.duplicate_id",
			"Show these executions by UID until one has a new id.",
		],
	] as const) {
		const groups = new Map<string, ExecutionFile[]>();
		for (const file of files) {
			const value = file[key];
			if (value === null) continue;
			const group = groups.get(value);
			if (group === undefined) groups.set(value, [file]);
			else group.push(file);
		}
		for (const [value, group] of groups) {
			if (group.length < 2) continue;
			for (const file of group) {
				const others = group.filter((other) => other !== file).map((other) => other.file);
				const diagnostic: Diagnostic = {
					code,
					severity,
					message: `${others.join(", ")} ${others.length > 1 ? "have" : "has"} the same ${key}, ${value}. ${after}`,
					...locate(file)(key),
				};
				const more = found.get(file);
				if (more === undefined) found.set(file, [diagnostic]);
				else more.push(diagnostic);
			}
		}
	}
	if (found.size === 0) return [...files];
	return files.map((file) => {
		const more = found.get(file);
		if (more === undefined) return file;
		const diagnostics = sortDiagnostics([...file.diagnostics, ...more]);
		return { ...file, diagnostics, valid: !hasError(diagnostics) };
	});
}

/**
 * The attempts chain `file` belongs to (ADR 0030): of its issue's executions (`files`, itself among them or not), those
 * joined to it by `retry_of` either way, itself included, oldest first by number.
 */
export function attemptChain(
	file: ExecutionFile,
	files: readonly ExecutionFile[],
	liveness: Liveness,
	issueId: string | null,
): ExecutionAttempt[] {
	const idOf = (one: ExecutionFile): string =>
		one.id ?? executionNameId(one.name) ?? one.name.replace(/\.md$/, "");
	const all = files.some((one) => one.name === file.name && one.uid === file.uid)
		? [...files]
		: [...files, file];
	const chain = new Set<string>([idOf(file)]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const one of all) {
			const id = idOf(one);
			const joined =
				!chain.has(id) &&
				((one.retryOf !== null && chain.has(one.retryOf)) ||
					all.some((other) => chain.has(idOf(other)) && other.retryOf === id));
			if (joined) {
				chain.add(id);
				grew = true;
			}
		}
	}
	const number = (id: string): number => splitExecutionId(id)?.n ?? Number.MAX_SAFE_INTEGER;
	return all
		.filter((one) => chain.has(idOf(one)))
		.map((one) => {
			const summary = summarize(one, liveness, issueId);
			return {
				id: summary.id,
				state: summary.state,
				started_at: summary.started_at,
				ended_at: summary.ended_at,
				retry_of: one.retryOf,
			};
		})
		.sort((a, b) => number(a.id) - number(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Whether a file name may hold one of the issue's executions: its ID, `-e`, a number, in any case. */
export function namesIssue(issueId: string): (name: string) => boolean {
	const prefix = `${issueId.toLowerCase()}-e`;
	return (name) => name.toLowerCase().startsWith(prefix);
}

/** How an execution ended, when it did: the outcome, when, and by whom (for `revoked` and `reset`). */
export interface ExecutionEnd {
	readonly outcome: ExecutionOutcome;
	/** Null when no one recorded when (the claim it ran under is gone). */
	readonly at: string | null;
	readonly by: string | null;
}

/**
 * How a live-looking execution ended, from the claim it runs under (ADR 0014's states), or null while it is alive:
 * its claim's generation is the execution's, held, from the project's current epoch, with its lease running.
 */
export function derivedEnd(
	row: Pick<ExecutionRecord, "generation">,
	record: ClaimRecord | null,
	time: ClaimTime,
	epoch: ClaimEpoch,
): ExecutionEnd | null {
	if (record === null || record.generation !== row.generation) {
		return { outcome: "expired", at: null, by: null };
	}
	if (record.state === "released") return { outcome: "released", at: record.endedAt, by: null };
	if (record.state === "revoked") {
		return { outcome: "revoked", at: record.endedAt, by: record.endedBy };
	}
	if (record.epoch !== epoch.epoch) return { outcome: "reset", at: epoch.rotatedAt, by: epoch.by };
	if (time.stepped) return { outcome: "expired", at: new Date(time.now).toISOString(), by: null };
	if (time.now >= Date.parse(record.expiresAt)) {
		return { outcome: "expired", at: record.expiresAt, by: null };
	}
	return null;
}

/** The runtime store's view of a project's executions, for working out each one's state. */
export type Liveness =
	| {
			readonly kind: "read";
			readonly rows: ReadonlyMap<string, ExecutionRecord>;
			readonly claims: ReadonlyMap<string, ClaimRecord>;
			readonly time: ClaimTime;
			readonly epoch: ClaimEpoch;
			/** Lowercase execution ID to the title of the newest pending request it asked (ADR 0029). */
			readonly asking: ReadonlyMap<string, string>;
			/** The appends to execution files the journal still has open: file name to the revision put in place. */
			readonly appending: ReadonlyMap<string, string>;
			/** False when the checkout is known to be off its home branch, where a missing file says nothing (ADR 0008). */
			readonly atHome?: boolean;
	  }
	| { readonly kind: "unavailable" };

const NOT_ASKING: ReadonlyMap<string, string> = new Map();

/** `asking` is `askingExecutions`' map: an execution a pending request names is `waiting` while it runs. */
export function livenessOf(
	read: ExecutionsRead,
	clock: Date,
	asking: ReadonlyMap<string, string> = NOT_ASKING,
	atHome = true,
): Liveness {
	if (read.kind === "unavailable") return { kind: "unavailable" };
	return {
		kind: "read",
		rows: new Map(read.executions.map((row) => [row.uid, row])),
		claims: read.claims,
		time: claimTime(clock, read.highWater),
		epoch: read.epoch,
		asking,
		appending: read.appending,
		atHome,
	};
}

/**
 * Whether the write that gave the file `written`, its revision, is the submit that ended the attempt: the file has that
 * revision, and its last entry, the one the write appended, is the `Submitted` its frontmatter's end goes with. A
 * report appended to a file whose end a pull brought has another last entry, so that end isn't taken for ShipFR's own.
 */
export function submittedBy(file: ExecutionFile, written: string | undefined): boolean {
	return (
		written !== undefined &&
		file.revision === written &&
		file.outcome === "submitted" &&
		file.endedAt !== null &&
		file.body?.entries.at(-1)?.kind === "Submitted"
	);
}

/**
 * An end as it is shown: the file's own time, in whole seconds, when the file says the same end, else the record's.
 */
export function shownEnd(
	file: Pick<ExecutionFile, "outcome" | "endedAt">,
	outcome: ExecutionOutcome,
	at: string | null,
): string | null {
	const same =
		at !== null &&
		file.outcome === outcome &&
		file.endedAt !== null &&
		wholeSeconds(new Date(file.endedAt)) === wholeSeconds(new Date(at));
	return same ? file.endedAt : at;
}

/**
 * An execution's state now, when it ended, and its last update (ADR 0014's States and liveness). An execution this
 * computer has a row for goes by the row and its claim alone: a pull may have changed what its file says. Only the file
 * of one without a row, or whose row can't be read, says how it ended. A submit whose journal entry is still open is
 * ShipFR's own end, not in the row yet.
 */
function stateOf(
	file: ExecutionFile,
	liveness: Liveness,
): { state: ExecutionState; endedAt: string | null; lastUpdate: string | null } {
	const entries = file.body?.entries ?? [];
	const row = rowOf(file, liveness);
	if (liveness.kind === "unavailable" || row === undefined) {
		const lastUpdate = lastAt(entries);
		return file.outcome !== null
			? { state: file.outcome, endedAt: file.endedAt, lastUpdate }
			: { state: "orphaned", endedAt: null, lastUpdate };
	}
	if (row.endedAt !== null && row.outcome !== null) {
		const recorded = lastAt(recordedEntries(entries, row.outcome, row.endedAt));
		return {
			state: row.outcome,
			endedAt: shownEnd(file, row.outcome, row.endedAt),
			lastUpdate: file.outcome === row.outcome ? recorded : later(recorded, row.lastSeenAt),
		};
	}
	if (submittedBy(file, liveness.appending.get(file.name))) {
		return { state: "submitted", endedAt: file.endedAt, lastUpdate: lastAt(entries) };
	}
	// An end in the file isn't this attempt's: neither when it was last heard from nor what it waits on.
	const reported = entries.filter((entry) => !isEnd(entry));
	const lastUpdate = later(lastAt(reported), row.lastSeenAt);
	const end = derivedEnd(
		row,
		liveness.claims.get(row.issueUid) ?? null,
		liveness.time,
		liveness.epoch,
	);
	if (end !== null) return { state: end.outcome, endedAt: end.at, lastUpdate };
	const waiting = isWaiting(reported) || askedOf(file, liveness) !== null;
	return { state: waiting ? "waiting" : "running", endedAt: null, lastUpdate };
}

/** The title of the newest pending request this execution asked, or null (ADR 0029's amendment to ADR 0014). */
function askedOf(file: ExecutionFile, liveness: Liveness): string | null {
	if (liveness.kind !== "read" || liveness.asking.size === 0) return null;
	const id = file.id ?? executionNameId(file.name);
	return id === null ? null : (liveness.asking.get(id.toLowerCase()) ?? null);
}

/** Running, and the last entry asks for an answer: a Progress with a Blocker, or a Handoff with Open input. */
function isWaiting(entries: readonly ExecutionEntrySource[]): boolean {
	const last = entries.at(-1);
	if (last === undefined) return false;
	const asks = last.kind === "Progress" ? "Blocker" : last.kind === "Handoff" ? "Open input" : null;
	return asks !== null && last.fields.some(([name, value]) => name === asks && value !== "");
}

function lastAt(entries: readonly ExecutionEntrySource[]): string | null {
	return entries.at(-1)?.facts.find(([label]) => label === "At")?.[1] ?? null;
}

/** This computer's row of an execution; undefined without one, or when the runtime store can't be read. */
function rowOf(file: ExecutionFile, liveness: Liveness): ExecutionRecord | undefined {
	return liveness.kind === "read" && file.uid !== null ? liveness.rows.get(file.uid) : undefined;
}

const isEnd = (entry: ExecutionEntrySource): boolean =>
	entry.kind === "Submitted" || entry.kind === "Ended";

/**
 * A file's entries without the ends that aren't the execution's by this computer's record (ADR 0014): every one while
 * it runs, and one of another kind, reason or time once it ended. A pull may have brought them, so nothing derived from
 * the entries counts them, and `execution show` marks them.
 */
function recordedEntries(
	entries: readonly ExecutionEntrySource[],
	state: ExecutionState,
	endedAt: string | null,
): readonly ExecutionEntrySource[] {
	const seconds = (at: string | undefined): string | null =>
		at === undefined || Number.isNaN(Date.parse(at)) ? null : wholeSeconds(new Date(at));
	const ended = endedAt === null ? null : seconds(endedAt);
	return entries.filter((entry) => {
		if (!isEnd(entry)) return true;
		if (state === "running" || state === "waiting") return false;
		const fact = (label: string): string | undefined =>
			entry.facts.find(([name]) => name === label)?.[1];
		const says = entry.kind === "Submitted" ? "submitted" : fact("Reason");
		return says === state && (ended === null || seconds(fact("At")) === ended);
	});
}

/** The entries `execution show` gives, in file order, each end that only the file says marked `unrecorded`. */
export function shownEntries(file: ExecutionFile, liveness: Liveness): ExecutionEntry[] {
	const entries = file.body?.entries ?? [];
	if (rowOf(file, liveness) === undefined) return entries.map(entryOf);
	const { state, endedAt } = stateOf(file, liveness);
	const recorded = new Set(recordedEntries(entries, state, endedAt));
	return entries.map((entry) =>
		recorded.has(entry) ? entryOf(entry) : { ...entryOf(entry), unrecorded: true },
	);
}

function later(a: string | null, b: string | null): string | null {
	if (a === null) return b;
	if (b === null) return a;
	return Date.parse(a) >= Date.parse(b) ? a : b;
}

/** An execution as lists show it. `issueId` is the readable ID of its issue, when the project has it. */
export function summarize(
	file: ExecutionFile,
	liveness: Liveness,
	issueId: string | null,
): ExecutionSummary {
	const { state, endedAt, lastUpdate } = stateOf(file, liveness);
	const row = rowOf(file, liveness);
	const id = file.id ?? executionNameId(file.name) ?? file.name.replace(/\.md$/, "");
	const live = state === "running" || state === "waiting";
	const claim =
		live && liveness.kind === "read" && row !== undefined
			? liveness.claims.get(row.issueUid)
			: undefined;
	const mismatches =
		row === undefined || !live
			? []
			: [
					file.lost === undefined
						? claim === undefined
							? null
							: holderMismatch(file, id, row, claim)
						: missingFile(file, id, file.lost, issueId, liveness),
					stateMismatch(file, id, state, endedAt),
				].filter((one) => one !== null);
	const entries = file.body?.entries ?? [];
	return {
		uid: file.uid,
		id,
		file: file.file,
		issue: { uid: file.issueUid, id: issueId },
		// Who runs it is this computer's record, when it has one, never the file, which a pull may have changed (ADR 0014):
		// its row's profile, and while it is live its claim's actor.
		agent: row === undefined ? file.agent : row.agent,
		actor: claim?.actor ?? file.actor,
		via: file.via,
		// The session holding it now, which a resume changes (ADR 0014); the file names the one that started it.
		session: row === undefined ? file.session : row.session,
		generation: file.generation,
		started_at: file.startedAt,
		ended_at: endedAt,
		state,
		last_update: lastUpdate,
		entries: entries.length,
		...whereItIs(
			row === undefined ? entries : recordedEntries(entries, state, endedAt),
			state,
			askedOf(file, liveness),
		),
		runner: file.runner,
		workspace: latestWorkspace(file),
		dispatch_key: file.dispatchKey,
		retry_of: file.retryOf,
		worktree_path: row?.worktreePath ?? null,
		// Filled in by `withOverlaps`, which reads the project's other live attempts.
		overlaps: [],
		revision: file.revision ?? "",
		...(file.lost === undefined ? {} : { missing: file.lost.problem }),
		diagnostics: mismatches.length === 0 ? file.diagnostics : [...file.diagnostics, ...mismatches],
	};
}

/**
 * The warning on an attempt this computer has a record of whose file says another end: any end, whole or not, while the
 * attempt runs, or another outcome than it ended with. What the file says is in `details`, never in the sentence. A file
 * without an end is no mismatch: the next write that touches the issue gives it its own. Every reader gives it for an
 * attempt that runs, and `execution show` alone for one that ended (`endedMismatch`), so a list of old attempts whose
 * files an earlier version left otherwise stays quiet.
 */
function stateMismatch(
	file: ExecutionFile,
	id: string,
	state: ExecutionState,
	endedAt: string | null,
): Diagnostic | null {
	const live = state === "running" || state === "waiting";
	const differs = live
		? file.outcome !== null || file.endedAt !== null
		: file.outcome !== null && file.outcome !== state;
	if (!differs) return null;
	const says = live
		? `${file.file} says that ${id} ended, but by this computer's record it is ${state}. The record counts: its holder goes on with it.`
		: `${file.file} says that ${id} ended otherwise than by this computer's record. The record counts: ${state}${endedAt === null ? "" : ` at ${endedAt}`}.`;
	return stateMismatchWarning(file, id, state, endedAt, says);
}

/** The same warning on an attempt that ended here, for `execution show`; null when its file says the same. */
export function endedMismatch(
	file: ExecutionFile,
	summary: Pick<ExecutionSummary, "id" | "state" | "ended_at">,
	liveness: Liveness,
): Diagnostic | null {
	const live = summary.state === "running" || summary.state === "waiting";
	return live || rowOf(file, liveness) === undefined
		? null
		: stateMismatch(file, summary.id, summary.state, summary.ended_at);
}

/** `execution.state_mismatch` with this sentence, on the file as it was read. */
export function stateMismatchWarning(
	file: ExecutionFile,
	id: string,
	state: ExecutionState,
	endedAt: string | null,
	message: string,
): Diagnostic {
	return {
		code: "execution.state_mismatch",
		severity: "warning",
		message,
		...locate(file)(file.outcome === null ? "ended_at" : "outcome"),
		details: {
			execution: id,
			file: file.file,
			state,
			ended_at: endedAt,
			from_file: { outcome: file.outcome, ended_at: file.endedAt },
		},
	};
}

/** The warning on an attempt that runs here and that no file holds: that it still counts, and what ends it. */
function missingFile(
	file: ExecutionFile,
	id: string,
	lost: LostFile,
	issueId: string | null,
	liveness: Liveness,
): Diagnostic | null {
	if (liveness.kind !== "read" || liveness.atHome === false) return null;
	const what = lost.taken
		? `another attempt's file has its name, ${file.file}`
		: lost.problem === "missing"
			? `its file, ${file.file}, is missing here`
			: `its file, ${file.file}, has been altered so that ShipFR can't read it`;
	const next = lost.taken
		? "Reports to it are refused until that file is renamed."
		: lost.problem === "missing"
			? "Its next report makes the file again."
			: "Reports to it are refused until the file is put right.";
	const issue = issueId ?? splitExecutionId(id)?.issue ?? id;
	return {
		code: "execution.missing",
		severity: "warning",
		message: `${id} runs on this machine, and ${what}, so its reports aren't shown.${file.runner === null ? "" : ` Its runner, ${file.runner.name}, is still asked.`} ${next} If it shouldn't run any more, end it: ${endingWith(issue)}.`,
		details: { execution: id, file: file.file, problem: lost.problem },
	};
}

/** The keys of an attempt's file that this computer's record has too, in words. */
const STARTED_WITH = {
	agent: "agent profile",
	actor: "actor",
	issue_uid: "issue",
	runner: "runner",
	dispatch_key: "dispatch key",
	retry_of: "retried attempt",
} as const;

/** What ends a live attempt at an issue, for its holder and for anyone else. */
function endingWith(issue: string): string {
	return `\`shipfr issue release ${issue}\` as its holder (MCP: issue_release), or \`shipfr issue revoke ${issue}\` in a terminal`;
}

/**
 * The warning on a live attempt whose file names another agent profile, actor, issue, runner, dispatch key or retried
 * attempt than this computer's record: what the file says is in `details`, never in the sentence. The file names who started the attempt, so after a resume (its
 * claim was granted after the attempt started) two differences are a resume's own: a session with a profile may take
 * over an attempt without one, and another actor of the profile an attempt with one.
 */
function holderMismatch(
	file: ExecutionFile,
	id: string,
	row: ExecutionRecord,
	claim: ClaimRecord,
): Diagnostic | null {
	const resumed = Date.parse(claim.claimedAt) > Date.parse(row.startedAt);
	const agentDiffers = file.agent !== row.agent && !(resumed && file.agent === null);
	const actorDiffers = file.actor !== claim.actor && !(resumed && row.agent !== null);
	const said = file.asRead ?? file;
	const differs = [
		...(agentDiffers ? ["agent" as const] : []),
		...(actorDiffers ? ["actor" as const] : []),
		...differing(said, file),
	];
	const [key] = differs;
	if (key === undefined) return null;
	return {
		code: "execution.holder_mismatch",
		severity: "warning",
		message: `${file.file} doesn't match this computer's record of who runs ${id} (${differs.map((one) => STARTED_WITH[one]).join(" and ")}). The record counts: ${claim.actor}, ${row.agent === null ? "without an agent profile" : `under the agent profile ${row.agent}`}${file.asRead === undefined ? "" : `, ${file.runner === null ? "without a runner" : `on the runner ${file.runner.name}`}`}.`,
		...locate(file)(key),
		details: {
			execution: id,
			file: file.file,
			agent: row.agent,
			actor: claim.actor,
			from_file: {
				agent: file.agent,
				actor: file.actor,
				...(file.asRead === undefined
					? {}
					: {
							issue_uid: said.issueUid,
							runner: said.runner,
							dispatch_key: said.dispatchKey,
							retry_of: said.retryOf,
						}),
			},
		},
	};
}

/**
 * Where the work is (SHIP-314.1): the newest phase, the newest progress, handoff or submit, and what it waits on:
 * the last entry's Blocker or Open input, else the title of a pending request it asked (`asked`).
 */
function whereItIs(
	entries: readonly ExecutionEntrySource[],
	state: ExecutionState,
	asked: string | null,
): Pick<ExecutionSummary, "phase" | "latest" | "blocker"> {
	const fact = (entry: ExecutionEntrySource, label: string): string | null =>
		entry.facts.find(([name]) => name === label)?.[1] ?? null;
	const field = (entry: ExecutionEntrySource, name: string): string | null =>
		entry.fields.find(([each]) => each === name)?.[1] ?? null;
	let phase: string | null = null;
	let latest: ExecutionLatest | null = null;
	for (let i = entries.length - 1; i >= 0 && (phase === null || latest === null); i--) {
		const entry = entries[i] as ExecutionEntrySource;
		if (phase === null && entry.kind === "Progress") {
			const value = fact(entry, "Phase");
			if (value !== null && value !== "") phase = value;
		}
		if (latest === null && LATEST_KINDS.has(entry.kind)) {
			latest = {
				kind: entry.kind.toLowerCase() as ExecutionLatest["kind"],
				n: entry.n,
				at: fact(entry, "At"),
				text: shortPlain(entry.text),
			};
		}
	}
	const last = entries.at(-1);
	const asks =
		state !== "waiting" || last === undefined
			? null
			: last.kind === "Progress"
				? field(last, "Blocker")
				: last.kind === "Handoff"
					? field(last, "Open input")
					: null;
	const blocker = asks !== null && asks !== "" ? asks : state === "waiting" ? asked : null;
	return {
		phase,
		latest,
		blocker: blocker === null || blocker === "" ? null : shortPlain(blocker),
	};
}

/** The same, after an entry an agent just posted (`written`) on an execution summarized before it. */
export function afterEntry(
	before: Pick<ExecutionSummary, "phase" | "latest">,
	written: ExecutionEntry,
): Pick<ExecutionSummary, "phase" | "latest" | "blocker"> {
	const phase = written.kind === "progress" ? written.facts.Phase : undefined;
	const asks =
		written.kind === "progress"
			? written.fields.Blocker
			: written.kind === "handoff"
				? written.fields["Open input"]
				: undefined;
	const latestKind =
		written.kind === "progress" || written.kind === "handoff" ? written.kind : null;
	return {
		phase: phase === undefined || phase === "" ? before.phase : phase,
		latest:
			latestKind === null
				? before.latest
				: { kind: latestKind, n: written.n, at: written.at, text: shortPlain(written.text) },
		blocker: asks === undefined || asks === "" ? null : shortPlain(asks),
	};
}

const LATEST_KINDS: ReadonlySet<ExecutionEntrySource["kind"]> = new Set([
	"Progress",
	"Handoff",
	"Submitted",
]);

/** Markdown as plain text on one line, cut at a word to `EXECUTION_SUMMARY_CHARS`, with `…` where cut. */
function shortPlain(markdown: string): string {
	const text = plainText(markdown).text.replace(/\s+/g, " ").trim();
	if (text.length <= EXECUTION_SUMMARY_CHARS) return text;
	const cut = text.slice(0, EXECUTION_SUMMARY_CHARS + 1);
	const space = cut.lastIndexOf(" ");
	return `${(space > EXECUTION_SUMMARY_CHARS / 2 ? cut.slice(0, space) : cut.slice(0, EXECUTION_SUMMARY_CHARS)).trimEnd()}…`;
}

/** The live execution `issue show` gives, from the summary of a running or waiting one. */
export function viewOfLive(summary: ExecutionSummary): ExecutionView | null {
	if (summary.state !== "running" && summary.state !== "waiting") return null;
	if (summary.uid === null || summary.actor === null) return null;
	return {
		uid: summary.uid,
		id: summary.id,
		state: summary.state,
		agent: summary.agent,
		actor: summary.actor,
		session: summary.session,
		last_update: summary.last_update ?? summary.started_at ?? "",
		runner: summary.runner,
		workspace: summary.workspace,
		overlaps: summary.overlaps,
		...(summary.missing === undefined ? {} : { missing: summary.missing }),
	};
}

/** An entry as `execution show` gives it. */
export function entryOf(entry: ExecutionEntrySource): ExecutionEntry {
	return {
		kind: entry.kind.toLowerCase() as ExecutionEntry["kind"],
		n: entry.n,
		at: entry.facts.find(([label]) => label === "At")?.[1] ?? null,
		facts: Object.fromEntries(entry.facts),
		text: entry.text,
		fields: Object.fromEntries(entry.fields),
	};
}
