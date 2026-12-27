import {
	type CreateIssueInput,
	type EditIssueInput,
	LIMIT_SPECS,
	type ShipfrError,
} from "@shipfr/contracts";
import { z } from "zod";
import type { CliIo } from "../io.ts";
import { readText } from "./issue-input.ts";

// `issue create --input` and `issue edit --input` (SHIP-300.6): a change as one JSON object, in the API's own field
// names. The shape is checked here, strictly; the values' rules (a unit, a ref, a state) are core's, as for flags.

/**
 * What `issue create --input` takes: `CreateIssueInput` without who, where or how (the scope, the actor, the key and
 * the dry run stay flags). The title may come from `--title` instead.
 */
export type CreateJson = Partial<Pick<CreateIssueInput, "title">> &
	Omit<
		CreateIssueInput,
		// The body holds the description: the page alone sets it apart from the rest.
		"description" | "scope" | "actor" | "idempotency_key" | "dry_run" | "title" | "allow_secret"
	>;

/**
 * What `issue edit --input` takes: `EditIssueInput`'s values. The ref, revision, key, actor, check, override and dry
 * run stay flags; a section entry has `issue note`, and a box by its line is the web page's.
 */
export type EditJson = Omit<
	EditIssueInput,
	| "scope"
	| "ref"
	| "holder"
	| "actor"
	| "idempotency_key"
	| "expected_revision"
	| "check"
	| "override"
	| "reopen"
	| "dry_run"
	| "section"
	| "task_item"
	| "description"
	| "via"
	| "allow_secret"
>;

/** A and B are assignable both ways. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

type Keys<T> = T extends readonly unknown[] ? never : T extends object ? keyof T : never;

/** A and B are the same type with the same keys at every level (as `@shipfr/mcp`'s schemas check theirs). */
type Exact<A, B> =
	Same<A, B> extends true
		? Same<Keys<A>, Keys<B>> extends true
			? A extends readonly unknown[]
				? true
				: A extends object
					? {
							[K in keyof A & keyof B]-?: Exact<NonNullable<A[K]>, NonNullable<B[K]>>;
						}[keyof A & keyof B] extends true
						? true
						: false
					: true
			: false
		: false;

/** The schema unchanged; fails to compile unless its output is exactly `T`, so a contracts field can't be missed. */
function exact<T>() {
	return <S extends z.ZodType>(
		schema: S,
		..._check: Exact<z.output<S>, T> extends true ? [] : [never]
	): S => schema;
}

const text = z.string();
const list = z.array(text).readonly();
const estimate = z.strictObject({ value: z.number(), unit: text }).readonly();

const createSchema = exact<CreateJson>()(
	z.strictObject({
		title: text.exactOptional(),
		parent: text.exactOptional(),
		milestone: text.exactOptional(),
		epic: text.nullable().exactOptional(),
		cycle: text.nullable().exactOptional(),
		release: text.nullable().exactOptional(),
		type: text.exactOptional(),
		status: text.exactOptional(),
		priority: text.exactOptional(),
		assignee: text.exactOptional(),
		delegate: text.exactOptional(),
		labels: list.exactOptional(),
		estimate: estimate.exactOptional(),
		due: text.exactOptional(),
		documents: list.exactOptional(),
		blocked: z.boolean().exactOptional(),
		blocked_type: text.exactOptional(),
		blocked_reason: text.exactOptional(),
		blocked_owner: text.exactOptional(),
		blocked_next_action: text.exactOptional(),
		blocked_by: list.exactOptional(),
		related: list.exactOptional(),
		duplicate_of: text.exactOptional(),
		body: text.exactOptional(),
		acceptance_criteria: list.exactOptional(),
	}),
);

const editSchema = exact<EditJson>()(
	z.strictObject({
		title: text.exactOptional(),
		type: text.nullable().exactOptional(),
		parent: text.nullable().exactOptional(),
		milestone: text.nullable().exactOptional(),
		epic: text.nullable().exactOptional(),
		cycle: text.nullable().exactOptional(),
		release: text.nullable().exactOptional(),
		status: text.exactOptional(),
		blocked: z.boolean().exactOptional(),
		blocked_type: text.nullable().exactOptional(),
		blocked_reason: text.nullable().exactOptional(),
		blocked_owner: text.nullable().exactOptional(),
		blocked_next_action: text.nullable().exactOptional(),
		priority: text.nullable().exactOptional(),
		assignee: text.nullable().exactOptional(),
		delegate: text.nullable().exactOptional(),
		due: text.nullable().exactOptional(),
		labels: list.nullable().exactOptional(),
		add_labels: list.exactOptional(),
		remove_labels: list.exactOptional(),
		documents: list.nullable().exactOptional(),
		add_documents: list.exactOptional(),
		remove_documents: list.exactOptional(),
		add_blocked_by: list.exactOptional(),
		remove_blocked_by: list.exactOptional(),
		add_related: list.exactOptional(),
		remove_related: list.exactOptional(),
		duplicate_of: text.nullable().exactOptional(),
		keep_status: z.boolean().exactOptional(),
		estimate: estimate.nullable().exactOptional(),
		body: text.exactOptional(),
		criteria: z
			.strictObject({
				section: z.enum(["acceptance_criteria", "definition_of_done"]),
				action: z.enum(["add", "check", "uncheck", "remove"]),
				ids: list.exactOptional(),
				texts: list.exactOptional(),
			})
			.readonly()
			.exactOptional(),
	}),
);

const STRING = "a string";
const STRING_OR_NULL = "a string, or null to clear it";
const LIST = "a list of strings";
const LIST_OR_NULL = "a list of strings, or null to clear it";
const ESTIMATE = 'an object such as {"value": 3, "unit": "points"}';
const CRITERIA =
	'an object such as {"section": "acceptance_criteria", "action": "add", "texts": ["..."]}';

/** What each key of `issue create --input` takes, for a wrong type's message; in the order the docs list them. */
const CREATE_TAKES = {
	title: STRING,
	parent: STRING,
	milestone: STRING,
	epic: "a string, or null for no epic",
	cycle: "a string, or null for no cycle",
	release: "a string, or null for no release",
	type: STRING,
	status: STRING,
	priority: STRING,
	assignee: STRING,
	delegate: STRING,
	labels: LIST,
	estimate: ESTIMATE,
	due: STRING,
	documents: LIST,
	blocked: "true or false",
	blocked_type: STRING,
	blocked_reason: STRING,
	blocked_owner: STRING,
	blocked_next_action: STRING,
	blocked_by: LIST,
	related: LIST,
	duplicate_of: STRING,
	body: STRING,
	acceptance_criteria: LIST,
} as const satisfies Record<keyof CreateJson, string>;

/** What each key of `issue edit --input` takes, for a wrong type's message; in the order the docs list them. */
const EDIT_TAKES = {
	title: STRING,
	type: STRING_OR_NULL,
	parent: STRING_OR_NULL,
	milestone: STRING_OR_NULL,
	epic: STRING_OR_NULL,
	cycle: STRING_OR_NULL,
	release: STRING_OR_NULL,
	status: STRING,
	priority: STRING_OR_NULL,
	assignee: STRING_OR_NULL,
	delegate: STRING_OR_NULL,
	due: STRING_OR_NULL,
	labels: LIST_OR_NULL,
	add_labels: LIST,
	remove_labels: LIST,
	documents: LIST_OR_NULL,
	add_documents: LIST,
	remove_documents: LIST,
	add_blocked_by: LIST,
	remove_blocked_by: LIST,
	add_related: LIST,
	remove_related: LIST,
	duplicate_of: STRING_OR_NULL,
	keep_status: "true or false",
	blocked: "true or false",
	blocked_type: STRING_OR_NULL,
	blocked_reason: STRING_OR_NULL,
	blocked_owner: STRING_OR_NULL,
	blocked_next_action: STRING_OR_NULL,
	estimate: `${ESTIMATE}, or null to clear it`,
	body: STRING,
	criteria: CRITERIA,
} as const satisfies Record<keyof EditJson, string>;

/** The flags that set each key, for the message when a key is given both ways. */
const FLAGS: Readonly<Record<string, string>> = {
	title: "--title",
	parent: "--parent or --no-parent",
	type: "--type or --no-type",
	milestone: "--milestone or --no-milestone",
	epic: "--epic or --no-epic",
	cycle: "--cycle or --no-cycle",
	release: "--release or --no-release",
	status: "--status",
	priority: "--priority or --clear priority",
	assignee: "--assignee or --clear assignee",
	delegate: "--delegate, --no-delegate or --clear delegate",
	labels: "--labels or --clear labels",
	add_labels: "--add-label",
	remove_labels: "--remove-label",
	documents: "--clear documents",
	add_documents: "--add-doc",
	remove_documents: "--remove-doc",
	estimate: "--estimate or --clear estimate",
	due: "--due or --clear due",
	body: "--body-file",
	acceptance_criteria: "--ac",
};

/**
 * The most an input can be: 4 MiB, or four times `limits.document_bytes` when that is larger (ADR 0033), for a body
 * escaped and the other fields. The setting is asked only for an input past 4 MiB.
 */
const MAX_INPUT_BYTES = 4 * 1024 * 1024;

type Read<T> = { ok: true; value: T } | { ok: false; error: ShipfrError };

/** `issue create --input`: the file's or standard input's JSON object, checked against the shape. */
export function readCreateJson(io: CliIo, shown: string, path: string): Promise<Read<CreateJson>> {
	return readJson(io, shown, path, createSchema, CREATE_TAKES);
}

/** `issue edit --input`: the file's or standard input's JSON object, checked against the shape. */
export function readEditJson(io: CliIo, shown: string, path: string): Promise<Read<EditJson>> {
	return readJson(io, shown, path, editSchema, EDIT_TAKES);
}

/** The flags that set a key of `issue create` where they differ from `issue edit`'s. */
export const CREATE_FLAGS: Readonly<Record<string, string>> = { documents: "--add-doc" };

/**
 * The usage message when the input and the flags both give a key, or null. `flagged` are the keys the flags set, and
 * `flags` names a command's own flag for a key where it differs from `FLAGS`.
 */
export function bothWays(
	input: Readonly<Record<string, unknown>>,
	flagged: readonly string[],
	path: string,
	flags: Readonly<Record<string, string>> = {},
): string | null {
	const twice = flagged.filter((key) => input[key] !== undefined);
	if (twice.length === 0) return null;
	const from = path === "-" ? "standard input" : path;
	const named = twice
		.map((key) => {
			const flag = Object.hasOwn(flags, key)
				? flags[key]
				: Object.hasOwn(FLAGS, key)
					? FLAGS[key]
					: undefined;
			return `"${key}" (${flag ?? `--${key}`})`;
		})
		.join(", ");
	return `Give each value once: ${named} ${twice.length === 1 ? "is" : "are"} in ${from} and in a flag too. Nothing was written.`;
}

async function readJson<T>(
	io: CliIo,
	shown: string,
	path: string,
	schema: z.ZodType<T>,
	takes: Readonly<Record<string, string>>,
): Promise<Read<T>> {
	const from = path === "-" ? "standard input" : path;
	const bad = (
		message: string,
		details: Readonly<Record<string, unknown>> = {},
		hint?: string,
	): Read<T> => ({
		ok: false,
		error: {
			code: "invalid_input",
			message,
			...(hint === undefined ? {} : { hint }),
			details: { field: "input", path, ...details },
		},
	});
	const read = await readText(io, {
		path,
		flag: "--input",
		field: "input",
		what: "the input",
		max: 4 * LIMIT_SPECS.document_bytes.max,
		hint: `Pipe or redirect the JSON: shipfr ${shown} --input - < change.json`,
	});
	if (!read.ok) return read;
	const size = new TextEncoder().encode(read.text).length;
	if (size > MAX_INPUT_BYTES) {
		const settings = await io.api.showSettings();
		const allowed = Math.max(
			MAX_INPUT_BYTES,
			4 * (settings.ok ? settings.value.settings.limits.document_bytes : 0),
		);
		if (size > allowed) {
			return bad(`The input in ${from} is larger than ${allowed} bytes. Nothing was written.`, {
				size,
				max: allowed,
			});
		}
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(read.text);
	} catch (error) {
		return bad(
			`The input in ${from} is not JSON: ${error instanceof Error ? error.message : String(error)}. Nothing was written.`,
		);
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		return bad(
			`The input in ${from} must be one JSON object, such as {"status": "in_progress"}, not ${kindOf(parsed)}. Nothing was written.`,
		);
	}
	const checked = schema.safeParse(parsed);
	if (checked.success) return { ok: true, value: checked.data };
	const problems = checked.error.issues.map((issue) =>
		problemOf(issue, parsed as Record<string, unknown>, takes),
	);
	return bad(
		`The input in ${from} doesn't fit: ${problems.map((p) => p.message).join(" ")} Nothing was written.`,
		{ problems },
		`The keys are ${Object.keys(takes).join(", ")}.`,
	);
}

interface Problem {
	/** The key, with a dot before each nested key or index (`criteria.section`). */
	readonly key: string;
	readonly reason: "unknown_key" | "wrong_type" | "invalid";
	readonly message: string;
}

function problemOf(
	issue: z.core.$ZodIssue,
	input: Readonly<Record<string, unknown>>,
	takes: Readonly<Record<string, string>>,
): Problem {
	const at = issue.path.map(String);
	if (issue.code === "unrecognized_keys") {
		const keys = issue.keys.map((key) => [...at, key].join("."));
		return {
			key: keys[0] ?? "",
			reason: "unknown_key",
			message: `${keys.length === 1 ? "Unknown key" : "Unknown keys"} ${keys.map((k) => `"${k}"`).join(", ")}.`,
		};
	}
	const key = at.join(".");
	const top = at.length === 1 ? takes[at[0] ?? ""] : undefined;
	if (issue.code === "invalid_type" && top !== undefined) {
		return {
			key,
			reason: "wrong_type",
			message: `"${key}" must be ${top}, not ${kindOf(input[at[0] ?? ""])}.`,
		};
	}
	return {
		key,
		reason: issue.code === "invalid_type" ? "wrong_type" : "invalid",
		message: `"${key}": ${issue.message}.`,
	};
}

/** A JSON value's kind, as a message names it. */
function kindOf(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "a list";
	switch (typeof value) {
		case "string":
			return "a string";
		case "number":
			return "a number";
		case "boolean":
			return value ? "true" : "false";
		default:
			return "an object";
	}
}
