import {
	EXECUTION_ENTRY_MAX_BYTES,
	EXECUTION_FACT_MAX,
	EXECUTION_ITEM_MAX,
	EXECUTION_ITEMS_MAX,
	type ExecutionPost,
	type Outcome,
	type PostHandoffInput,
	type PostProgressInput,
	type ProjectDetail,
} from "@shipfr/contracts";
import { readEntryText } from "@shipfr/markdown";
import type { PlaceRead } from "./execution-places.ts";
import { appendEntry, type ExecutionPorts, type PostedEntry } from "./execution-writes.ts";
import { parseIdempotencyKey } from "./idempotency.ts";
import { failure, success } from "./outcome.ts";
import { refuseTranscripts } from "./retention.ts";

// Progress reports and handoffs (ADR 0014, SHIP-277.4): the text an agent sends, checked so it can't break the
// entries around it, then appended to its live execution under its claim.

/** A field of an entry: its name in the file, the input key that gives it, and whether it is a list. */
interface FieldRule {
	readonly name: string;
	readonly key: string;
	readonly list: boolean;
	readonly required: boolean;
}

/** Progress: the summary is required; `Links` and `Blocker` are optional (ADR 0014's entries table). */
const PROGRESS_FIELDS: readonly FieldRule[] = [
	{ name: "Links", key: "links", list: true, required: false },
	{ name: "Blocker", key: "blocker", list: false, required: false },
];

/** Handoff, in the order ShipFR writes them (ADR 0014's example): `Done`, `Remaining` and `Next step` are required. */
const HANDOFF_FIELDS: readonly FieldRule[] = [
	{ name: "Done", key: "done", list: false, required: true },
	{ name: "Remaining", key: "remaining", list: false, required: true },
	{ name: "Files", key: "files", list: true, required: false },
	{ name: "Decisions", key: "decisions", list: false, required: false },
	{ name: "Checks run", key: "checks_run", list: true, required: false },
	{ name: "Problems", key: "problems", list: false, required: false },
	{ name: "Next step", key: "next_step", list: false, required: true },
	{ name: "Open input", key: "open_input", list: false, required: false },
];

/** `execution progress`: a `## Progress <n>` entry on the caller's live execution. */
export function postProgress(
	ports: ExecutionPorts,
	project: ProjectDetail,
	input: Omit<PostProgressInput, "scope">,
	place: PlaceRead | null = null,
): Promise<Outcome<ExecutionPost>> {
	const { holder, idempotency_key, checkout, workspace, folder: _folder, ...rest } = input;
	const checked = checkEntry("Progress", rest, [["Phase", "phase"]], PROGRESS_FIELDS, true);
	// Under `retention.transcripts: refuse`, a link to a place outside the project is refused (ADR 0033).
	const refused = checked.ok
		? refuseTranscripts<PostedEntry>(ports, "links", listOf(checked.value, "Links"))
		: null;
	const entry: Outcome<PostedEntry> = refused ?? checked;
	return post(ports, project, input.ref, holder, entry, idempotency_key, place, {
		kind: "progress",
		...rest,
		...placeKey(checkout, workspace),
	});
}

/** `execution handoff`: a `## Handoff <n>` entry on the caller's live execution, for the next session. */
export function postHandoff(
	ports: ExecutionPorts,
	project: ProjectDetail,
	input: Omit<PostHandoffInput, "scope">,
	place: PlaceRead | null = null,
): Promise<Outcome<ExecutionPost>> {
	const { holder, idempotency_key, checkout, workspace, folder: _folder, ...rest } = input;
	const checked = checkEntry(
		"Handoff",
		rest,
		[
			["Branch", "branch"],
			["Revision", "revision"],
		],
		HANDOFF_FIELDS,
		false,
	);
	// Under `retention.transcripts: refuse`, a file outside the project in the handoff's Files is refused (ADR 0033).
	const refused = checked.ok
		? refuseTranscripts<PostedEntry>(ports, "files", listOf(checked.value, "Files"))
		: null;
	const entry: Outcome<PostedEntry> = refused ?? checked;
	return post(ports, project, input.ref, holder, entry, idempotency_key, place, {
		kind: "handoff",
		...rest,
		...placeKey(checkout, workspace),
	});
}

/** A list field's items (a progress entry's `Links`, a handoff's `Files`), one each, as written. */
function listOf(entry: PostedEntry, field: "Links" | "Files"): string[] {
	const items = entry.fields?.find(([name]) => name === field)?.[1] ?? "";
	return items === "" ? [] : items.split("\n").map((line) => line.replace(/^- /, ""));
}

/** What a resend compares of a post's place (ADR 0030): whether it read the checkout, and a told workspace. */
function placeKey(checkout: unknown, workspace: unknown): Readonly<Record<string, unknown>> {
	return {
		...(checkout === undefined ? {} : { checkout }),
		...(workspace === undefined ? {} : { workspace }),
	};
}

async function post(
	ports: ExecutionPorts,
	project: ProjectDetail,
	ref: unknown,
	holder: PostProgressInput["holder"],
	entry: Outcome<PostedEntry>,
	idempotencyKey: string | undefined,
	place: PlaceRead | null,
	keyInput: Readonly<Record<string, unknown>>,
): Promise<Outcome<ExecutionPost>> {
	if (typeof ref !== "string" || ref.trim() === "") {
		return failure("invalid_input", "ref must name an execution or an issue.", {
			details: { field: "ref" },
		});
	}
	if (!entry.ok) return entry;
	const key = parseIdempotencyKey(idempotencyKey);
	if (!key.ok) return key;
	return appendEntry(ports, project, {
		ref,
		holder,
		entry: entry.value,
		...(key.value === null ? {} : { key: { key: key.value, input: keyInput } }),
		...(place === null || place.kind === "none" ? {} : { place }),
	});
}

/**
 * A submit's text (ADR 0014's `Submitted` entry): the summary, from `summary` or `body` (not both), required, Markdown
 * with no heading of level 1 to 3 and no open fence; `branch` and `revision` as single-line facts; within the entry's
 * size bound with room for `To`.
 */
export function checkSubmitText(input: {
	readonly summary?: unknown;
	readonly body?: unknown;
	readonly branch?: unknown;
	readonly revision?: unknown;
}): Outcome<{ readonly facts: readonly (readonly [string, string])[]; readonly text: string }> {
	if (input.summary !== undefined && input.body !== undefined) {
		return failure("invalid_input", "Give summary or body, not both: each is the whole summary.", {
			details: { field: "summary" },
		});
	}
	const field = input.body !== undefined ? "body" : "summary";
	const given = input.body ?? input.summary;
	const text = given === undefined ? "" : markdown(field, given);
	if (typeof text !== "string") return text;
	if (text === "") {
		return failure("invalid_input", "The summary is required: what was done, for the reviewer.", {
			details: { field },
		});
	}
	const facts: [string, string][] = [];
	for (const [label, key] of [
		["Branch", "branch"],
		["Revision", "revision"],
	] as const) {
		const value = input[key];
		if (value === undefined) continue;
		const fact = singleLine(key, value, EXECUTION_FACT_MAX);
		if (!fact.ok) return fact;
		if (fact.value !== "") facts.push([label, fact.value]);
	}
	// `To` is a state's slug; the bound leaves room for it.
	const bytes = new TextEncoder().encode(
		[...facts.flat(), "To", "x".repeat(EXECUTION_FACT_MAX), text].join("\n"),
	).length;
	if (bytes > EXECUTION_ENTRY_MAX_BYTES) {
		return failure(
			"invalid_input",
			`The summary is ${bytes} bytes with its facts; one entry holds at most ${EXECUTION_ENTRY_MAX_BYTES} bytes of text (64 KiB).`,
			{
				hint: "Shorten it, or link to a document with the detail.",
				details: { field, size: bytes, max: EXECUTION_ENTRY_MAX_BYTES },
			},
		);
	}
	return success({ facts, text });
}

/**
 * Checks an entry's input by ADR 0014's rules for text agents send and its size bounds, and gives the entry: its
 * facts (single lines), its text and fields (Markdown with no heading of level 1 to 3, no setext heading and no open
 * fence; list fields as single-line items), from the input's own keys or from `body`, the entry in its own shape.
 */
function checkEntry(
	kind: PostedEntry["kind"],
	input: Readonly<Record<string, unknown>>,
	factKeys: readonly (readonly [label: string, key: string])[],
	rules: readonly FieldRule[],
	textRequired: boolean,
): Outcome<PostedEntry> {
	const facts: [string, string][] = [];
	for (const [label, key] of factKeys) {
		const value = input[key];
		if (value === undefined) continue;
		const fact = singleLine(key, value, EXECUTION_FACT_MAX);
		if (!fact.ok) return fact;
		if (fact.value !== "") facts.push([label, fact.value]);
	}

	let text: string;
	const given = new Map<string, string | readonly string[]>();
	if (input.body !== undefined) {
		const clash = ["summary", ...rules.map((rule) => rule.key)].find(
			(key) => input[key] !== undefined,
		);
		if (clash !== undefined) {
			return failure(
				"invalid_input",
				`Give ${clash} or body, not both: body holds the summary and every field in the entry's own shape.`,
				{ details: { field: clash } },
			);
		}
		const parsed = fromBody(input.body, rules);
		if (!parsed.ok) return parsed;
		text = parsed.value.text;
		for (const [key, value] of parsed.value.fields) given.set(key, value);
	} else {
		const summary = input.summary === undefined ? "" : markdown("summary", input.summary);
		if (typeof summary !== "string") return summary;
		text = summary;
		for (const rule of rules) {
			const value = input[rule.key];
			if (value === undefined) continue;
			const checked = rule.list ? listItems(rule.key, value) : markdown(rule.key, value);
			if (typeof checked !== "string" && !Array.isArray(checked)) return checked as Outcome<never>;
			given.set(rule.key, checked as string | readonly string[]);
		}
	}

	if (textRequired && text === "") {
		return failure(
			"invalid_input",
			"The summary is required: what happened since the last report.",
			{
				details: { field: "summary" },
			},
		);
	}
	const fields: [string, string][] = [];
	for (const rule of rules) {
		const value = given.get(rule.key);
		const written =
			value === undefined
				? ""
				: typeof value === "string"
					? value
					: value.map((item) => `- ${item}`).join("\n");
		if (written === "") {
			if (rule.required) {
				return failure("invalid_input", `${rule.name} is required in a ${kind.toLowerCase()}.`, {
					details: { field: rule.key },
				});
			}
			continue;
		}
		fields.push([rule.name, written]);
	}
	const bytes = new TextEncoder().encode(
		[...facts.flat(), text, ...fields.flat()].join("\n"),
	).length;
	if (bytes > EXECUTION_ENTRY_MAX_BYTES) {
		return failure(
			"invalid_input",
			`The entry is ${bytes} bytes; one entry holds at most ${EXECUTION_ENTRY_MAX_BYTES} bytes of text (64 KiB).`,
			{
				hint: "Shorten it, or link to a document with the detail.",
				details: { field: "entry", size: bytes, max: EXECUTION_ENTRY_MAX_BYTES },
			},
		);
	}
	return success({ kind, facts, text, fields });
}

/**
 * The summary and fields of `body`: Markdown in the entry's own shape (ADR 0014), the text and then a level-3 heading
 * per field, by name in any case. A heading of level 1 or 2, an unknown or repeated field, or a list field with a line
 * that isn't a single-line item is refused with its line in the body.
 */
function fromBody(
	body: unknown,
	rules: readonly FieldRule[],
): Outcome<{
	readonly text: string;
	readonly fields: readonly (readonly [key: string, value: string | readonly string[]])[];
}> {
	if (typeof body !== "string") return wrongType("body", "Markdown text");
	const read = readEntryText(body);
	const broken = breaks("body", read, 2);
	if (broken !== null) return broken;
	const fields: [string, string | readonly string[]][] = [];
	for (const field of read.fields) {
		const rule = rules.find((r) => r.name.toLowerCase() === field.name.trim().toLowerCase());
		if (rule === undefined) {
			return failure(
				"invalid_input",
				`body line ${field.line}: "### ${field.name}" is not a field of this entry. The fields are ${rules.map((r) => r.name).join(", ")}.`,
				{ details: { field: "body", line: field.line, name: field.name } },
			);
		}
		if (fields.some(([key]) => key === rule.key)) {
			return failure(
				"invalid_input",
				`body line ${field.line}: "### ${rule.name}" is given twice.`,
				{
					details: { field: "body", line: field.line, name: rule.name },
				},
			);
		}
		if (!rule.list) {
			fields.push([rule.key, field.value]);
			continue;
		}
		const items: string[] = [];
		const lines = field.value === "" ? [] : field.value.split("\n");
		for (const [i, line] of lines.entries()) {
			if (line.trim() === "") continue;
			const item = /^[-*+][ \t]+(?![ \t])(.*)$/.exec(line);
			// The value starts on the first non-blank line after the heading.
			const at = field.line + 1 + i + leadingBlank(body, field.line);
			if (item === null) {
				return failure(
					"invalid_input",
					`body line ${at}: ${rule.name} is a list: each line is "- " and one item.`,
					{ details: { field: "body", line: at, name: rule.name } },
				);
			}
			const checked = singleLine(rule.key, item[1], EXECUTION_ITEM_MAX);
			if (!checked.ok) return checked;
			if (checked.value !== "") items.push(checked.value);
		}
		if (items.length > EXECUTION_ITEMS_MAX) return tooMany(rule.key, items.length);
		fields.push([rule.key, items]);
	}
	return success({ text: read.text, fields });
}

/** How many blank lines follow the heading at `line` (1-based) in `body`, before its field's first line. */
function leadingBlank(body: string, line: number): number {
	const lines = body.split(/\r?\n/);
	let n = 0;
	while ((lines[line + n] ?? "x").trim() === "" && line + n < lines.length) n++;
	return n;
}

/** A Markdown text field, checked: its text, or the refusal. */
function markdown(field: string, value: unknown): string | Outcome<never> {
	if (typeof value !== "string") return wrongType(field, "Markdown text");
	const read = readEntryText(value);
	const broken = breaks(field, read, 3);
	if (broken !== null) return broken;
	return read.text;
}

/**
 * Text that would break the entries around it (ADR 0014): an ATX heading up to `maxLevel` outside fenced code, a
 * setext heading, or a fence never closed. Null when there is none.
 */
function breaks(
	field: string,
	read: ReturnType<typeof readEntryText>,
	maxLevel: number,
): Outcome<never> | null {
	const heading = read.headings.find((h) => h.level <= maxLevel);
	const problems: [line: number, what: string][] = [];
	if (heading !== undefined) {
		problems.push([
			heading.line,
			`a level-${heading.level} heading (use level ${maxLevel + 1} or below${maxLevel === 2 ? " inside a field" : ""}, or plain text)`,
		]);
	}
	const setext = read.setext[0];
	if (setext !== undefined) {
		problems.push([
			setext,
			"a setext heading (a line of = or - under text): put a blank line before a --- rule",
		]);
	}
	if (read.openFence !== null) problems.push([read.openFence, "a code fence that is never closed"]);
	const first = problems.sort((a, b) => a[0] - b[0])[0];
	if (first === undefined) return null;
	const [line, what] = first;
	return failure(
		"invalid_input",
		`${field} line ${line} holds ${what}, which would break the execution file's entries.`,
		{ details: { field, line } },
	);
}

/** A list field as given: single-line items, at most `EXECUTION_ITEMS_MAX`; blank items are left out. */
function listItems(field: string, value: unknown): readonly string[] | Outcome<never> {
	if (!Array.isArray(value)) return wrongType(field, "a list of single-line strings");
	if (value.length > EXECUTION_ITEMS_MAX) return tooMany(field, value.length);
	const items: string[] = [];
	for (const item of value) {
		const checked = singleLine(field, item, EXECUTION_ITEM_MAX);
		if (!checked.ok) return checked;
		if (checked.value !== "") items.push(checked.value);
	}
	return items;
}

/** One line of text without control characters, at most `max` characters once trimmed. */
function singleLine(field: string, value: unknown, max: number): Outcome<string> {
	if (typeof value !== "string") return wrongType(field, "a single line of text");
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses.
	if (/[\u0000-\u001f\u007f]/.test(value)) {
		return failure(
			"invalid_input",
			`${field} must be a single line: no line breaks or control characters.`,
			{ details: { field } },
		);
	}
	const trimmed = value.trim();
	if ([...trimmed].length > max) {
		return failure(
			"invalid_input",
			`${field} has ${[...trimmed].length} characters; at most ${max}.`,
			{
				details: { field, max },
			},
		);
	}
	return success(trimmed);
}

function tooMany(field: string, count: number): Outcome<never> {
	return failure(
		"invalid_input",
		`${field} has ${count} items; a list holds at most ${EXECUTION_ITEMS_MAX}.`,
		{ details: { field, count, max: EXECUTION_ITEMS_MAX } },
	);
}

function wrongType(field: string, expected: string): Outcome<never> {
	return failure("invalid_input", `${field} must be ${expected}.`, { details: { field } });
}
