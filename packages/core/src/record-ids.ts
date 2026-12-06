import { DECISION_STATUSES, type Diagnostic, RECORD_ID_PATTERN } from "@shipfr/contracts";

/** A record ID split into its series and number (ADR 0017). */
export interface RecordId {
	readonly id: string;
	readonly series: string;
	readonly number: number;
}

/** A series name alone: a lowercase letter, then lowercase letters and digits. */
const SERIES = /^[a-z][a-z0-9]*$/;
/** A date, or an RFC 3339 timestamp, as a record's `date` takes it. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const LINE_BREAK = /[\r\n\u2028\u2029]/;
/** A document `type` (ADR 0027): a lowercase slug such as `spec` or `runbook`. */
const TYPE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_TYPE = 40;
/** `reviewed_revision`: `sha256:` and the hex digest of the body reviewed. */
const BODY_REVISION = /^sha256:[0-9a-f]{64}$/;
/** A document path as `superseded_by` gives it: from the project root, `/`-separated, ending `.md` or `.markdown`. */
const DOCUMENT_PATH = /\.(?:md|markdown)$/i;

/** The record ID a string names, or null when it is not of the form `<series>-<n>`. */
export function parseRecordId(value: string): RecordId | null {
	const match = RECORD_ID_PATTERN.exec(value);
	if (match === null || match[1] === undefined || match[2] === undefined) return null;
	const number = Number(match[2]);
	if (!Number.isSafeInteger(number)) return null;
	return { id: value, series: match[1], number };
}

export function isSeries(value: string): boolean {
	return SERIES.test(value);
}

/** A date (`2026-12-03`) or an RFC 3339 timestamp, each a real calendar day. */
export function isRecordDate(value: string): boolean {
	if (!DATE.test(value) && !TIMESTAMP.test(value)) return false;
	const day = value.slice(0, 10);
	const parsed = new Date(`${day}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

/** Whether `status` is one a record of `series` may have: one of four for a decision, any single line otherwise. */
export function isRecordStatus(series: string, status: string): boolean {
	if (series === "decision") return (DECISION_STATUSES as readonly string[]).includes(status);
	return isSingleLine(status);
}

/** Whether `value` is a single line with something on it: an `owner`, or a `status` outside the decision series. */
function isSingleLine(value: string): boolean {
	return value.trim() !== "" && !LINE_BREAK.test(value);
}

/** Whether `value` is a document `type` (ADR 0027): a lowercase slug of at most 40 characters. */
export function isDocumentType(value: string): boolean {
	return value.length <= MAX_TYPE && TYPE.test(value);
}

/**
 * Whether `value` is a document path a `superseded_by` may name (ADR 0027): relative to the project root, `/`-separated,
 * no empty, `.` or `..` segment, ending `.md` or `.markdown`. Whether a document is there is checked apart.
 */
function isDocumentPathForm(value: string): boolean {
	if (
		!isSingleLine(value) ||
		value.startsWith("/") ||
		value.includes("\\") ||
		!DOCUMENT_PATH.test(value)
	) {
		return false;
	}
	return value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** Whether `value` is what a `superseded_by` takes: a record ID or a document path. */
export function isSupersededBy(value: string): boolean {
	return parseRecordId(value) !== null || isDocumentPathForm(value);
}

/**
 * What a document's frontmatter says about it as a record (ADR 0017) and about its lifecycle (ADR 0027), with a warning
 * for each key of the wrong form.
 */
export interface RecordKeys {
	readonly id: RecordId | null;
	readonly status: string | null;
	readonly date: string | null;
	/** A record ID or a document path. */
	readonly supersededBy: string | null;
	readonly type: string | null;
	readonly owner: string | null;
	readonly reviewedAt: string | null;
	/** `sha256:` and the hex digest of the body that was reviewed. */
	readonly reviewedRevision: string | null;
	/** When it was archived (ADR 0027): a date or an RFC 3339 timestamp. */
	readonly archivedAt: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

const NO_KEYS = {
	id: null,
	status: null,
	date: null,
	supersededBy: null,
	type: null,
	owner: null,
	reviewedAt: null,
	reviewedRevision: null,
	archivedAt: null,
} as const;

/**
 * Reads `id`, `date`, `status`, `superseded_by`, `type`, `owner`, `reviewed_at`, `reviewed_revision` and `archived_at`. A value of the
 * wrong form is `document.bad_value` and is ignored; the document stays valid (ADR 0010). Any document may have a
 * `status` (ADR 0027): one of four for a decision record, any single line otherwise.
 */
export function readRecordKeys(frontmatter: Readonly<Record<string, unknown>> | null): RecordKeys {
	const diagnostics: Diagnostic[] = [];
	const bad = (key: string, why: string): void => {
		diagnostics.push({
			code: "document.bad_value",
			severity: "warning",
			message: `\`${key}\` ${why}, so it is ignored.`,
			key,
		});
	};
	if (frontmatter === null) return { ...NO_KEYS, diagnostics };
	const line = (key: string, test: (value: string) => boolean, why: string): string | null => {
		const raw = frontmatter[key];
		if (raw === undefined || raw === null) return null;
		if (typeof raw === "string" && test(raw)) return raw;
		bad(key, why);
		return null;
	};
	let id: RecordId | null = null;
	const rawId = frontmatter.id;
	if (rawId !== undefined && rawId !== null) {
		id = typeof rawId === "string" ? parseRecordId(rawId) : null;
		if (id === null) {
			bad("id", "is not a record ID such as decision-42 (a series, `-`, and a number)");
		}
	}
	let date: string | null = null;
	const rawDate = frontmatter.date;
	if (rawDate !== undefined && rawDate !== null) {
		if (typeof rawDate === "string" && isRecordDate(rawDate)) date = rawDate;
		else bad("date", "is neither a date (2026-12-03) nor a timestamp");
	}
	const series = id?.series ?? "";
	const status = line(
		"status",
		(value) => isRecordStatus(series, value),
		series === "decision"
			? `is not a decision status (${DECISION_STATUSES.join(", ")})`
			: "is not a single line",
	);
	const supersededBy = line(
		"superseded_by",
		isSupersededBy,
		"is neither a record ID nor a document path from the project root",
	);
	const type = line("type", isDocumentType, "is not a lowercase slug such as spec or runbook");
	const owner = line("owner", isSingleLine, "is not a single line");
	const reviewedAt = line(
		"reviewed_at",
		isRecordDate,
		"is neither a date (2026-12-03) nor a timestamp",
	);
	const reviewedRevision = line(
		"reviewed_revision",
		(value) => BODY_REVISION.test(value),
		"is not `sha256:` and 64 hex digits",
	);
	const archivedAt = line(
		"archived_at",
		isRecordDate,
		"is neither a date (2026-12-03) nor a timestamp",
	);
	return {
		id,
		status,
		date,
		supersededBy,
		type,
		owner,
		reviewedAt,
		reviewedRevision,
		archivedAt,
		diagnostics,
	};
}

/**
 * The number a file name gives a series: `decision-42-some-title.md` and `decision-42.md` are 42 of `decision`; null
 * otherwise.
 */
export function numberInName(name: string, series: string): number | null {
	const match = /^([a-z][a-z0-9]*)-([1-9][0-9]*)(?:-[^/]*)?\.(?:md|markdown)$/i.exec(name);
	if (match === null || match[1]?.toLowerCase() !== series || match[2] === undefined) return null;
	const number = Number(match[2]);
	return Number.isSafeInteger(number) ? number : null;
}
