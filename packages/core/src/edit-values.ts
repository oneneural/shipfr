import {
	EDITABLE_FIELDS,
	type EditableField,
	type EditIssueInput,
	type Outcome,
	PRIORITIES,
	type Priority,
} from "@shipfr/contracts";
import { parseStatus } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import { date, isSingleLine } from "./values.ts";

/** The values an edit asks for, by field, in `EDITABLE_FIELDS` order; null clears. */
export type AskedValues = ReadonlyMap<EditableField, string | null>;

type FieldInput = Pick<EditIssueInput, EditableField>;

// Control characters (line breaks among them) and the Unicode line and paragraph separators.
const UNSAFE_TEXT = /[\p{Cc}\u2028\u2029]/u;

/**
 * Checks every value an edit asks for before anything is read for writing, and returns them as the file will hold
 * them: the status slug, the lowercase priority. A bad value is `invalid_input` naming what is allowed.
 */
export function parseAskedValues(input: FieldInput): Outcome<AskedValues> {
	const asked = new Map<EditableField, string | null>();
	for (const field of EDITABLE_FIELDS) {
		const given = input[field];
		if (given === undefined) continue;
		const parsed = parseField(field, given);
		if (!parsed.ok) return parsed;
		asked.set(field, parsed.value);
	}
	if (asked.size === 0) {
		return failure(
			"invalid_input",
			`Nothing to change: give at least one of ${EDITABLE_FIELDS.join(", ")}.`,
		);
	}
	return success(asked);
}

function parseField(field: EditableField, given: string | null): Outcome<string | null> {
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

/** A title or assignee: a non-empty single line, written exactly as given (never trimmed). */
function text(field: EditableField, value: string): Outcome<string> {
	if (isSingleLine(value) && value === value.trim() && !UNSAFE_TEXT.test(value)) {
		return success(value);
	}
	return failure(
		"invalid_input",
		`${JSON.stringify(value)} is not a valid ${field}: use a non-empty single line without control characters or leading or trailing spaces.`,
		{ details: { field, value } },
	);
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
