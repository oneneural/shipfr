import {
	type EditableField,
	type EditIssueInput,
	LIMIT_SPECS,
	type ShipfrError,
} from "@shipfr/contracts";
import type { CliIo } from "../io.ts";

// What `issue create`, `edit` and `move` take from the command line: their options, parsed into the edit's fields.

export interface CreateOptions {
	readonly project?: string;
	readonly title?: string;
	readonly parent?: string;
	/** An epic's ID or UID, or false for `--no-epic`. */
	readonly epic?: string | false;
	/** A cycle's ID or UID, current or next, or false for `--no-cycle`. */
	readonly cycle?: string | false;
	/** A release's ID, UID or version, or false for `--no-release`. */
	readonly release?: string | false;
	readonly type?: string;
	readonly status?: string;
	readonly priority?: string;
	readonly assignee?: string;
	readonly delegate?: string;
	readonly labels?: string;
	readonly estimate?: string;
	readonly due?: string;
	readonly addDoc: string[];
	readonly bodyFile?: string;
	readonly ac: string[];
	readonly input?: string;
	readonly dryRun?: boolean;
	readonly idempotencyKey?: string;
}

export interface EditOptions extends MoveFlags {
	readonly project?: string;
	readonly title?: string;
	/** A slug, or false for `--no-type`. */
	readonly type?: string | false;
	/** A reference, or false for `--no-parent`. */
	readonly parent?: string | false;
	/** A milestone's ID or UID, or false for `--no-milestone`. */
	readonly milestone?: string | false;
	/** An epic's ID or UID, or false for `--no-epic`. */
	readonly epic?: string | false;
	/** A cycle's ID or UID, current or next, or false for `--no-cycle`. */
	readonly cycle?: string | false;
	/** A release's ID, UID or version, or false for `--no-release`. */
	readonly release?: string | false;
	readonly status?: string;
	readonly priority?: string;
	readonly assignee?: string;
	/** An agent profile, or false for `--no-delegate`. */
	readonly delegate?: string | false;
	readonly addLabel: string[];
	readonly removeLabel: string[];
	readonly labels?: string;
	readonly addDoc: string[];
	readonly removeDoc: string[];
	readonly estimate?: string;
	readonly due?: string;
	readonly bodyFile?: string;
	readonly clear: string[];
	readonly input?: string;
	readonly dryRun?: boolean;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

export interface MoveFlags {
	readonly check?: boolean;
	readonly override?: boolean;
	readonly reason?: string;
}

export interface MoveOptions extends MoveFlags {
	readonly project?: string;
	readonly to?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
	readonly actor?: string;
}

/**
 * `--check`, and `--override` with its `--reason`, as the edit takes them; a usage message when they don't fit. The
 * override carries the CLI's terminal mark (`via: "terminal"`) when `terminal` says a person runs it (ADR 0026): a
 * terminal on standard input and output and no `--json`, as `issue approve` needs; `cli` otherwise. A move (`moving`)
 * also says how it was made, should it reopen the issue (ADR 0026, Reopening), and `--reason` without `--override` is
 * the reopen's reason.
 */
export function moveOptionsOf(
	options: MoveFlags,
	example: string,
	terminal: boolean,
	moving = true,
):
	| {
			check?: true;
			override?: { reason: string; via: "terminal" | "cli" };
			reopen?: { reason?: string; via: "terminal" | "cli" };
	  }
	| string {
	if (options.override === true && options.reason === undefined) {
		return `--override needs --reason saying why, such as ${example} --override --reason "Reviewed in the meeting".`;
	}
	if (options.reason !== undefined && options.override !== true && !moving) {
		return "--reason goes with --override, or with a move out of Done: it says why.";
	}
	const via = terminal ? ("terminal" as const) : ("cli" as const);
	return {
		...(options.check === true ? { check: true as const } : {}),
		...(moving
			? {
					reopen: {
						...(options.reason !== undefined && options.override !== true
							? { reason: options.reason }
							: {}),
						via,
					},
				}
			: {}),
		...(options.override === true && options.reason !== undefined
			? {
					override: {
						reason: options.reason,
						via: terminal ? ("terminal" as const) : ("cli" as const),
					},
				}
			: {}),
	};
}

export type EditFields = Omit<EditIssueInput, "scope" | "ref" | "expected_revision" | "body">;

/**
 * The fields `--clear` may name. The title and status are required, so they can only be changed; the blocked keys
 * change only with `issue block` and `unblock`, dependencies only with `issue dep`, related issues and duplicates
 * only with `issue relate`, `unrelate` and `duplicate`, and the type, parent, milestone, epic, cycle and release with
 * `--no-type`, `--no-parent`, `--no-milestone`, `--no-epic`, `--no-cycle` and `--no-release`.
 */
type Clearable = Exclude<
	EditableField,
	| "title"
	| "type"
	| "parent_uid"
	| "milestone_uid"
	| "epic_uid"
	| "cycle_uid"
	| "release_uid"
	| "status"
	| "body"
	| "blocked_by"
	| "related"
	| "duplicate_of"
	| "blocked"
	| "blocked_type"
	| "blocked_reason"
	| "blocked_owner"
	| "blocked_next_action"
>;
/** The fields `issue edit --clear` names; `issue bulk` takes those of them it changes (`BULK_FIELDS`). */
export const CLEARABLE: readonly Clearable[] = [
	"priority",
	"assignee",
	"delegate",
	"labels",
	"documents",
	"estimate",
	"due",
];

/** The options that set each clearable field, for the set-and-clear usage error. */
const SETS: Readonly<Record<Clearable, (options: EditOptions) => boolean>> = {
	priority: (o) => o.priority !== undefined,
	assignee: (o) => o.assignee !== undefined,
	delegate: (o) => o.delegate !== undefined,
	labels: (o) => o.labels !== undefined || o.addLabel.length > 0 || o.removeLabel.length > 0,
	documents: (o) => o.addDoc.length > 0 || o.removeDoc.length > 0,
	estimate: (o) => o.estimate !== undefined,
	due: (o) => o.due !== undefined,
};

/**
 * The edit's fields from the options, or a usage message. Only the command line's own syntax is checked here; the
 * values' rules (a label given twice, one both added and removed, a unit) are core's.
 */
export function editFields(options: EditOptions): EditFields | string {
	const cleared = parseClear(options.clear);
	if (typeof cleared === "string") return cleared;
	const both = cleared.find((field) => SETS[field](options));
	if (both !== undefined) {
		return both === "labels"
			? "Set the labels or clear them, not both."
			: both === "documents"
				? "Link or unlink documents, or clear them, not both."
				: `Set --${both} or clear it, not both.`;
	}
	const add = labelList(options.addLabel, "--add-label");
	if (typeof add === "string") return add;
	const remove = labelList(options.removeLabel, "--remove-label");
	if (typeof remove === "string") return remove;
	let labels: string[] | undefined;
	if (options.labels !== undefined) {
		if (options.labels.trim() === "") {
			return "Give at least one label with --labels, or clear them with --clear labels.";
		}
		const list = labelList([options.labels], "--labels");
		if (typeof list === "string") return list;
		labels = list;
	}
	let estimate: { value: number; unit: string } | undefined;
	if (options.estimate !== undefined) {
		const parsed = parseEstimate(options.estimate);
		if (typeof parsed === "string") return parsed;
		estimate = parsed;
	}
	const fields: { -readonly [K in keyof EditFields]: EditFields[K] } = {};
	if (options.title !== undefined) fields.title = options.title;
	// `--no-type` clears the type, and `--no-parent` makes the issue top-level (ADR 0017).
	if (options.type !== undefined) fields.type = options.type === false ? null : options.type;
	if (options.parent !== undefined)
		fields.parent = options.parent === false ? null : options.parent;
	// `--no-milestone` takes the issue out of its milestone (ADR 0017).
	if (options.milestone !== undefined)
		fields.milestone = options.milestone === false ? null : options.milestone;
	// `--no-epic` takes the issue out of its epic (ADR 0031).
	if (options.epic !== undefined) fields.epic = options.epic === false ? null : options.epic;
	// `--no-cycle` takes it out of its cycle (ADR 0031).
	if (options.cycle !== undefined) fields.cycle = options.cycle === false ? null : options.cycle;
	// `--no-release` takes the issue out of its release (ADR 0031); a release that shipped it keeps it.
	if (options.release !== undefined)
		fields.release = options.release === false ? null : options.release;
	if (options.status !== undefined) fields.status = options.status;
	if (options.priority !== undefined) fields.priority = options.priority;
	if (options.assignee !== undefined) fields.assignee = options.assignee;
	// `--no-delegate` takes the work back from the agent profile (ADR 0029).
	if (options.delegate !== undefined)
		fields.delegate = options.delegate === false ? null : options.delegate;
	if (labels !== undefined) fields.labels = labels;
	if (add.length > 0) fields.add_labels = add;
	if (remove.length > 0) fields.remove_labels = remove;
	// Paths are passed as given (a file name may hold a comma); core checks each.
	if (options.addDoc.length > 0) fields.add_documents = options.addDoc;
	if (options.removeDoc.length > 0) fields.remove_documents = options.removeDoc;
	if (estimate !== undefined) fields.estimate = estimate;
	if (options.due !== undefined) fields.due = options.due;
	for (const field of cleared) fields[field] = null;
	return fields;
}

/** The labels named by each option, comma-separated or repeated, with spaces around each name trimmed. */
export function labelList(values: readonly string[], option: string): string[] | string {
	const labels: string[] = [];
	for (const name of values.flatMap((value) => value.split(",")).map((word) => word.trim())) {
		if (name === "")
			return `${option} needs label names, separated with commas, none of them empty.`;
		labels.push(name);
	}
	return labels;
}

const ESTIMATE = /^(\d+(?:\.\d+)?)\s*([A-Za-z]+)$/;

/** `3 points`, `3points`, `2.5 hours`, `1 day`: a decimal number and a word. The unit and the number's range are core's. */
export function parseEstimate(text: string): { value: number; unit: string } | string {
	const match = ESTIMATE.exec(text.trim());
	if (match === null) {
		return `"${text}" is not an estimate: give a number and a unit, such as "3 points", "2.5 hours" or "1 day".`;
	}
	return { value: Number(match[1]), unit: match[2] ?? "" };
}

/** The fields named by each `--clear`, comma-separated or repeated, or a usage message. */
function parseClear(values: readonly string[]): Clearable[] | string {
	const fields: Clearable[] = [];
	for (const word of values.flatMap((value) => value.split(","))) {
		const name = word.trim().toLowerCase();
		if (name === "title" || name === "status") {
			return `An issue's ${name} can't be cleared; give a new one with --${name}.`;
		}
		if (name === "body") {
			return "The body can't be cleared with --clear; give an empty file with --body-file.";
		}
		const field = CLEARABLE.find((f) => f === name);
		if (field === undefined) {
			return `"${word.trim()}" can't be cleared: use ${CLEARABLE.join(", ")}.`;
		}
		if (!fields.includes(field)) fields.push(field);
	}
	return fields;
}

/**
 * The most a body file can be: the highest `limits.document_bytes` (ADR 0033). The write itself is refused with
 * `limit.exceeded` when the issue file would pass the limit set.
 */
const MAX_BODY_BYTES = LIMIT_SPECS.document_bytes.max;

/**
 * The text of `--body-file`: a file, or standard input for `-` (refused when it is a terminal, so the CLI never
 * waits for typed input). It must be UTF-8; a leading byte order mark is dropped.
 */
export async function readBody(
	io: CliIo,
	/** The command as the hint shows it, such as `issue edit ATL-42`. */
	shown: string,
	path: string,
): Promise<{ ok: true; body: string } | { ok: false; error: ShipfrError }> {
	const read = await readText(io, {
		path,
		flag: "--body-file",
		field: "body",
		what: "the body",
		max: MAX_BODY_BYTES,
		hint: `Pipe or redirect the body: shipfr ${shown} --body-file - < notes.md`,
		tooLarge: "the most any issue file can hold",
	});
	return read.ok ? { ok: true, body: read.text } : read;
}

/**
 * The text a flag names: a file, or standard input for `-` (refused when it is a terminal, so the CLI never waits for
 * typed input). It must be UTF-8 and at most `max` bytes; a leading byte order mark is dropped.
 */
export async function readText(
	io: CliIo,
	what: {
		readonly path: string;
		/** The flag, such as `--body-file`. */
		readonly flag: string;
		/** The error's `details.field`. */
		readonly field: string;
		/** What is read, as the messages name it: `the body`. */
		readonly what: string;
		readonly max: number;
		/** How to give it on standard input, when that is a terminal. */
		readonly hint: string;
		/** Why `max` is the most, in the message: `the most an issue file can hold`. */
		readonly tooLarge?: string;
	},
): Promise<{ ok: true; text: string } | { ok: false; error: ShipfrError }> {
	const { path } = what;
	const bad = (message: string, hint?: string): { ok: false; error: ShipfrError } => ({
		ok: false,
		error: {
			code: "invalid_input",
			message,
			...(hint === undefined ? {} : { hint }),
			details: { field: what.field, path },
		},
	});
	const from = path === "-" ? "standard input" : path;
	const What = `${what.what.charAt(0).toUpperCase()}${what.what.slice(1)}`;
	if (path === "-" && io.stdin.isTTY === true) {
		return bad(
			`${what.flag} - reads ${what.what} from standard input, which is a terminal here.`,
			what.hint,
		);
	}
	let bytes: Uint8Array;
	try {
		bytes = path === "-" ? await io.stdin.readAll() : await io.readFile(path);
	} catch (error) {
		return bad(
			`Can't read ${what.what} from ${from}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (bytes.length > what.max) {
		return bad(
			`${What} in ${from} is larger than ${what.max} bytes${what.tooLarge === undefined ? "" : `, ${what.tooLarge}`}.`,
		);
	}
	try {
		return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
	} catch {
		return bad(`${What} in ${from} is not valid UTF-8 text.`);
	}
}
