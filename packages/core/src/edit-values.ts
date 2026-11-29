import {
	EDITABLE_FIELDS,
	type EditIssueInput,
	ESTIMATE_UNITS,
	type Estimate,
	type EstimateUnit,
	type Outcome,
	PRIORITIES,
	type Priority,
	type TextField,
} from "@shipfr/contracts";
import { parseStatus } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import { date, isSingleLine } from "./values.ts";

/** How an edit changes the labels: a whole new list (`[]` clears it), or labels removed and then added. */
export type LabelEdit =
	| { readonly kind: "set"; readonly labels: readonly string[] }
	| {
			readonly kind: "change";
			readonly add: readonly string[];
			readonly remove: readonly string[];
	  };

/** The values an edit asks for, as the file will hold them. A field left out is not asked for. */
export interface AskedValues {
	/** The text fields, in `EDITABLE_FIELDS` order; null clears. */
	readonly text: ReadonlyMap<TextField, string | null>;
	readonly labels?: LabelEdit;
	/** Null clears. */
	readonly estimate?: Estimate | null;
	readonly body?: string;
}

type FieldInput = Omit<EditIssueInput, "scope" | "ref" | "expected_revision">;

const TEXT_FIELDS: readonly TextField[] = ["title", "status", "priority", "assignee", "due"];
// Control characters (line breaks among them) and the Unicode line and paragraph separators.
const UNSAFE_TEXT = /[\p{Cc}\u2028\u2029]/u;
/** Issue files are read up to 1 MiB, so a body must fit in that. */
const MAX_BODY_BYTES = 1024 * 1024;
const UNIT_WORDS: Readonly<Record<string, EstimateUnit>> = {
	point: "points",
	points: "points",
	hour: "hours",
	hours: "hours",
	day: "days",
	days: "days",
};

/**
 * Checks every value an edit asks for before anything is read for writing, and returns them as the file will hold
 * them: the status slug, the lowercase priority, the plural estimate unit. A bad value is `invalid_input` naming
 * what is allowed.
 */
export function parseAskedValues(input: FieldInput): Outcome<AskedValues> {
	const text = new Map<TextField, string | null>();
	for (const field of TEXT_FIELDS) {
		const given = input[field];
		if (given === undefined) continue;
		const parsed = parseField(field, given);
		if (!parsed.ok) return parsed;
		text.set(field, parsed.value);
	}
	const labels = parseLabels(input);
	if (!labels.ok) return labels;
	const estimate = input.estimate === undefined ? undefined : parseEstimate(input.estimate);
	if (estimate !== undefined && !estimate.ok) return estimate;
	const body = input.body === undefined ? undefined : parseBody(input.body);
	if (body !== undefined && !body.ok) return body;

	if (text.size === 0 && labels.value === null && estimate === undefined && body === undefined) {
		return failure(
			"invalid_input",
			`Nothing to change: give at least one of ${EDITABLE_FIELDS.join(", ")}.`,
		);
	}
	return success({
		text,
		...(labels.value === null ? {} : { labels: labels.value }),
		...(estimate === undefined ? {} : { estimate: estimate.value }),
		...(body === undefined ? {} : { body: body.value }),
	});
}

/** The labels after an edit, from the file's current list. */
export function nextLabels(current: readonly string[], edit: LabelEdit): readonly string[] {
	if (edit.kind === "set") return edit.labels;
	const kept = current.filter((label) => !edit.remove.includes(label));
	for (const label of edit.add) if (!kept.includes(label)) kept.push(label);
	return kept;
}

function parseField(field: TextField, given: string | null): Outcome<string | null> {
	switch (field) {
		case "title":
			if (given === null || given.trim() === "") {
				return failure("invalid_input", "An issue's title can't be cleared or empty.", {
					hint: "Give a new title instead.",
					details: { field },
				});
			}
			return text(field, given);
		case "status":
			if (given === null) {
				return failure("invalid_input", "An issue's status can't be cleared.", {
					hint: "Give a new status instead.",
					details: { field },
				});
			}
			return parseStatus(given);
		case "priority":
			return given === null ? success(null) : parsePriority(given);
		case "assignee":
			return given === null ? success(null) : text(field, given);
		case "due":
			return given === null ? success(null) : parseDue(given);
	}
}

/** A title, assignee or label: a non-empty single line, written exactly as given (never trimmed). */
function text(field: string, value: string): Outcome<string> {
	if (isSafeText(value)) return success(value);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a valid ${field}: use a non-empty single line without control characters or leading or trailing spaces.`,
		{ details: { field, value } },
	);
}

function isSafeText(value: string): boolean {
	return isSingleLine(value) && value === value.trim() && !UNSAFE_TEXT.test(value);
}

function parseLabels(input: FieldInput): Outcome<LabelEdit | null> {
	const { labels, add_labels: add = [], remove_labels: remove = [] } = input;
	for (const label of [...(labels ?? []), ...add, ...remove]) {
		const checked = text("label", label);
		if (!checked.ok) return checked;
	}
	if (labels !== undefined) {
		if (add.length > 0 || remove.length > 0) {
			return failure(
				"invalid_input",
				"Give the whole list of labels, or labels to add and remove, not both.",
				{ details: { field: "labels" } },
			);
		}
		const list = labels ?? [];
		const repeated = list.find((label, i) => list.indexOf(label) !== i);
		if (repeated !== undefined) {
			return failure(
				"invalid_input",
				`The label ${JSON.stringify(repeated)} is given more than once.`,
				{ details: { field: "labels", value: repeated } },
			);
		}
		return success({ kind: "set", labels: list });
	}
	const both = add.find((label) => remove.includes(label));
	if (both !== undefined) {
		return failure(
			"invalid_input",
			`The label ${JSON.stringify(both)} is both added and removed.`,
			{ details: { field: "labels", value: both } },
		);
	}
	if (add.length === 0 && remove.length === 0) return success(null);
	return success({ kind: "change", add: [...new Set(add)], remove });
}

function parseEstimate(
	given: { readonly value: number; readonly unit: string } | null,
): Outcome<Estimate | null> {
	if (given === null) return success(null);
	const { value, unit } = given;
	const allowed = `a number above 0 and a unit, one of ${ESTIMATE_UNITS.join(", ")}`;
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
		return failure(
			"invalid_input",
			`${JSON.stringify(value)} is not an estimate value: use ${allowed}, such as 3 points.`,
			{ details: { field: "estimate", value, allowed: ESTIMATE_UNITS } },
		);
	}
	const slug = typeof unit === "string" ? UNIT_WORDS[unit.toLowerCase()] : undefined;
	if (slug === undefined) {
		return failure(
			"invalid_input",
			`${JSON.stringify(unit)} is not an estimate unit: use ${ESTIMATE_UNITS.join(", ")}.`,
			{ details: { field: "estimate", value: unit, allowed: ESTIMATE_UNITS } },
		);
	}
	return success({ value, unit: slug });
}

function parseBody(body: string): Outcome<string> {
	if (typeof body !== "string" || body.includes("\0")) {
		return failure("invalid_input", "The body must be text without NUL characters.", {
			details: { field: "body" },
		});
	}
	if (utf8Length(body) > MAX_BODY_BYTES) {
		return failure(
			"invalid_input",
			`The body is larger than ${MAX_BODY_BYTES} bytes, the most an issue file can hold.`,
			{ details: { field: "body" } },
		);
	}
	return success(body);
}

function parsePriority(value: string): Outcome<Priority> {
	const word = value.trim().toLowerCase();
	const priority = PRIORITIES.find((p) => p === word);
	if (priority !== undefined) return success(priority);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a priority. Use one of ${PRIORITIES.join(", ")}.`,
		{ details: { field: "priority", value, allowed: PRIORITIES } },
	);
}

function parseDue(value: string): Outcome<string> {
	if (date(value) === null) return success(value);
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a date: use a real calendar date as YYYY-MM-DD, such as 2026-12-15.`,
		{ details: { field: "due", value } },
	);
}

/** The length of a string in UTF-8 bytes. */
function utf8Length(value: string): number {
	let bytes = 0;
	for (const char of value) {
		const code = char.codePointAt(0) ?? 0;
		bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
	}
	return bytes;
}
