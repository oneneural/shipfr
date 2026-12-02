import {
	type CreateIssueInput,
	EDITABLE_FIELDS,
	type EditIssueInput,
	ESTIMATE_UNITS,
	type Estimate,
	type EstimateUnit,
	type IssueStatus,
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

/**
 * How an edit changes the linked documents: a whole new list (`[]` clears it), or links removed and then added. Paths
 * are in NFC; whether each added one is a document is checked under the project lock, where it is written.
 */
export type DocumentEdit = LabelEdit;

/** The values an edit asks for, as the file will hold them. A field left out is not asked for. */
export interface AskedValues {
	/** The text fields, in `EDITABLE_FIELDS` order; null clears. */
	readonly text: ReadonlyMap<TextField, string | null>;
	readonly labels?: LabelEdit;
	readonly documents?: DocumentEdit;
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
export function parseAskedValues(
	input: FieldInput,
	{ noneAllowed = false }: { readonly noneAllowed?: boolean } = {},
): Outcome<AskedValues> {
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
	const documents = parseDocuments(input);
	if (!documents.ok) return documents;
	const body = input.body === undefined ? undefined : parseBody(input.body);
	if (body !== undefined && !body.ok) return body;

	const none =
		text.size === 0 &&
		labels.value === null &&
		estimate === undefined &&
		documents.value === null &&
		body === undefined;
	if (none && !noneAllowed) {
		return failure(
			"invalid_input",
			`Nothing to change: give at least one of ${EDITABLE_FIELDS.join(", ")}, or only an expected revision to check it.`,
		);
	}
	return success({
		text,
		...(labels.value === null ? {} : { labels: labels.value }),
		...(estimate === undefined ? {} : { estimate: estimate.value }),
		...(documents.value === null ? {} : { documents: documents.value }),
		...(body === undefined ? {} : { body: body.value }),
	});
}

/** The values of a new issue, as the file will hold them. Optional ones are left out when not given. */
export interface NewIssueValues {
	readonly title: string;
	readonly status: IssueStatus;
	readonly priority?: Priority;
	readonly assignee?: string;
	/** At least one label, each once; left out when none was given. */
	readonly labels?: readonly string[];
	readonly estimate?: Estimate;
	readonly due?: string;
	readonly body: string;
}

/**
 * Checks every value of a new issue with the same rules as an edit, before anything is read for writing: a title is
 * required, the status defaults to `todo`, an empty list of labels is no labels, the body defaults to empty.
 */
export function parseNewIssueValues(
	input: Omit<CreateIssueInput, "scope">,
): Outcome<NewIssueValues> {
	if (typeof input.title !== "string" || input.title.trim() === "") {
		return failure("invalid_input", "An issue needs a title: a non-empty single line.", {
			hint: 'Give a title, such as "Add email sign-in".',
			details: { field: "title" },
		});
	}
	const title = text("title", input.title);
	if (!title.ok) return title;
	const status =
		input.status === undefined ? success<IssueStatus>("todo") : parseStatus(input.status);
	if (!status.ok) return status;
	const priority = input.priority === undefined ? undefined : parsePriority(input.priority);
	if (priority !== undefined && !priority.ok) return priority;
	const assignee = input.assignee === undefined ? undefined : text("assignee", input.assignee);
	if (assignee !== undefined && !assignee.ok) return assignee;
	const labels = parseLabels(input.labels === undefined ? {} : { labels: input.labels });
	if (!labels.ok) return labels;
	const estimate = input.estimate === undefined ? undefined : parseEstimate(input.estimate);
	if (estimate !== undefined && !estimate.ok) return estimate;
	const due = input.due === undefined ? undefined : parseDue(input.due);
	if (due !== undefined && !due.ok) return due;
	const body = parseBody(input.body ?? "");
	if (!body.ok) return body;

	const list = labels.value?.kind === "set" ? labels.value.labels : [];
	return success({
		title: title.value,
		status: status.value,
		...(priority === undefined ? {} : { priority: priority.value }),
		...(assignee === undefined ? {} : { assignee: assignee.value }),
		...(list.length === 0 ? {} : { labels: list }),
		...(estimate === undefined || estimate.value === null ? {} : { estimate: estimate.value }),
		...(due === undefined ? {} : { due: due.value }),
		body: body.value,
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
export function text(field: string, value: string): Outcome<string> {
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

function parseLabels(
	input: Pick<FieldInput, "labels" | "add_labels" | "remove_labels">,
): Outcome<LabelEdit | null> {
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

/**
 * The documents an edit links and unlinks, in NFC (ADR 0010), as labels are edited. Only their shape is checked here:
 * strings without NUL, each once, never both added and removed. Whether a path is a document is decided where it is
 * written, under the project lock.
 */
function parseDocuments(
	input: Pick<FieldInput, "documents" | "add_documents" | "remove_documents">,
): Outcome<DocumentEdit | null> {
	const { documents, add_documents: added = [], remove_documents: removed = [] } = input;
	for (const path of [...(documents ?? []), ...added, ...removed]) {
		if (typeof path !== "string" || path.includes("\0")) {
			return failure("invalid_input", "A document path must be text without NUL characters.", {
				hint: "Give the path relative to the project root, as `shipfr doc list` shows it.",
				details: { field: "documents" },
			});
		}
	}
	const nfc = (paths: readonly string[]): string[] => paths.map((path) => path.normalize("NFC"));
	if (documents !== undefined) {
		if (added.length > 0 || removed.length > 0) {
			return failure(
				"invalid_input",
				"Give the whole list of documents, or documents to add and remove, not both.",
				{ details: { field: "documents" } },
			);
		}
		const list = nfc(documents ?? []);
		const repeated = list.find((path, i) => list.indexOf(path) !== i);
		if (repeated !== undefined) {
			return failure(
				"invalid_input",
				`The document ${JSON.stringify(repeated)} is given more than once.`,
				{ details: { field: "documents", value: repeated } },
			);
		}
		return success({ kind: "set", labels: list });
	}
	const add = nfc(added);
	const remove = nfc(removed);
	const both = add.find((path) => remove.includes(path));
	if (both !== undefined) {
		return failure(
			"invalid_input",
			`The document ${JSON.stringify(both)} is both linked and unlinked.`,
			{ details: { field: "documents", value: both } },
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
