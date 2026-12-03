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
	return status.trim() !== "" && !LINE_BREAK.test(status);
}

/** What a document's frontmatter says about it as a record (ADR 0017), with a warning for each key of the wrong form. */
export interface RecordKeys {
	readonly id: RecordId | null;
	readonly status: string | null;
	readonly date: string | null;
	readonly supersededBy: string | null;
	readonly diagnostics: readonly Diagnostic[];
}

/**
 * Reads `id`, `date`, `status` and `superseded_by`. A value of the wrong form is `document.bad_value` and is ignored;
 * the document stays valid (ADR 0010). A `status` is a record's only when the document has a valid `id`.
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
	if (frontmatter === null) {
		return { id: null, status: null, date: null, supersededBy: null, diagnostics };
	}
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
	let status: string | null = null;
	const rawStatus = frontmatter.status;
	if (id !== null && rawStatus !== undefined && rawStatus !== null) {
		if (typeof rawStatus === "string" && isRecordStatus(id.series, rawStatus)) status = rawStatus;
		else if (id.series === "decision") {
			bad("status", `is not a decision status (${DECISION_STATUSES.join(", ")})`);
		} else bad("status", "is not a single line");
	}
	let supersededBy: string | null = null;
	const rawSuperseded = frontmatter.superseded_by;
	if (rawSuperseded !== undefined && rawSuperseded !== null) {
		if (typeof rawSuperseded === "string" && parseRecordId(rawSuperseded) !== null) {
			supersededBy = rawSuperseded;
		} else bad("superseded_by", "is not a record ID");
	}
	return { id, status, date, supersededBy, diagnostics };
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
