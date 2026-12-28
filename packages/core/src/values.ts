import {
	BLOCKED_TYPES,
	ESTIMATE_UNITS,
	EXECUTION_RUNNER_NAME,
	isSingleLine as isOneLine,
	PRIORITIES,
	type ValidationCode,
} from "@shipfr/contracts";
import { isIssueId } from "./issue-ids.ts";

/** A value that breaks its key's rule: `wrong_type` or `bad_value`, and what the value must be. */
interface ValueProblem {
	readonly code: Exclude<ValidationCode, "validation.missing_key">;
	readonly expected: string;
}

export type ValueCheck = (value: unknown) => ValueProblem | null;

const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,9}$/;
const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/;
const NAMESPACE = /^[a-z][a-z0-9.-]*$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const wrongType = (expected: string): ValueProblem => ({ code: "validation.wrong_type", expected });
const badValue = (expected: string): ValueProblem => ({ code: "validation.bad_value", expected });

export const isUid = (value: string): boolean => UID.test(value);
export const isProjectKey = (value: string): boolean => PROJECT_KEY.test(value);

/** One line with something on it (contracts' rule, which the environment's runner check shares). */
export const isSingleLine = isOneLine;

export const string: ValueCheck = (value) =>
	typeof value === "string" ? null : wrongType("a string");

export const singleLine: ValueCheck = (value) => {
	if (typeof value !== "string") return wrongType("a string");
	return isSingleLine(value) ? null : badValue("a non-empty string without line breaks");
};

export const uid: ValueCheck = (value) => {
	if (typeof value !== "string") return wrongType("a UUID string");
	return isUid(value)
		? null
		: badValue("a UUID in lowercase canonical form (8-4-4-4-12 hexadecimal digits)");
};

export const projectKey: ValueCheck = (value) => {
	if (typeof value !== "string") return wrongType("a string such as ATL");
	return isProjectKey(value)
		? null
		: badValue("2 to 10 characters: an uppercase letter, then uppercase letters or digits (ATL)");
};

/** RFC 3339 in UTC ending in `Z`, with a real calendar date and time; fractional seconds are allowed. */
export const timestamp: ValueCheck = (value) => {
	const expected = 'an RFC 3339 UTC timestamp such as "2026-11-29T10:05:00Z"';
	if (typeof value !== "string") return wrongType(expected);
	const match = TIMESTAMP.exec(value);
	if (match === null) return badValue(expected);
	const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
		number,
		number,
		number,
		number,
		number,
		number,
	];
	const ok = isCalendarDate(year, month, day) && hour <= 23 && minute <= 59 && second <= 59;
	return ok ? null : badValue(expected);
};

/**
 * A readable ID (ADR 0001, ADR 0017): the project key, `-`, a positive integer, then zero or more `.` and a positive
 * integer, none with leading zeros (`ATL-42`, `ATL-42.1`).
 */
export const readableId: ValueCheck = (value) => {
	const expected =
		"a project key, a hyphen and a number, then optionally . and a number for a child, without leading zeros (ATL-42, ATL-42.1)";
	if (typeof value !== "string") return wrongType("a string such as ATL-42");
	return isIssueId(value) ? null : badValue(expected);
};

/** An issue's `type` (ADR 0017): 1 to 32 characters, a lowercase letter, then lowercase letters, digits and hyphens. */
export const issueType: ValueCheck = (value) => {
	const expected =
		"1 to 32 characters: a lowercase letter, then lowercase letters, digits and hyphens (feature, bug)";
	if (typeof value !== "string") return wrongType(expected);
	return isIssueType(value) ? null : badValue(expected);
};

/** A profile's name (ADR 0014): a lowercase letter, then lowercase letters, digits and `-`, at most 32 in all. */
export const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * A runner's name (ADR 0030): the form of a profile name, a lowercase letter, then lowercase letters, digits and `-`,
 * but up to 64 in all, so a client's name fits.
 */
export const RUNNER_NAME = EXECUTION_RUNNER_NAME;

/** An issue's `delegate` (ADR 0029): an ADR 0014 agent profile name, a lowercase letter, then up to 31 lowercase letters, digits and hyphens. */
export const agentProfile: ValueCheck = (value) => {
	const expected =
		"an agent profile name: a lowercase letter, then up to 31 lowercase letters, digits and hyphens (agent-1)";
	if (typeof value !== "string") return wrongType(expected);
	return AGENT_NAME.test(value) ? null : badValue(expected);
};

export function isIssueType(value: string): boolean {
	return /^[a-z][a-z0-9-]{0,31}$/.test(value);
}

/** One of a fixed set of plain strings, such as the statuses of a project's workflow. */
export function oneOf(values: readonly string[]): ValueCheck {
	const expected = `one of ${values.join(", ")}`;
	return (value) => {
		if (typeof value !== "string") return wrongType(expected);
		return values.includes(value) ? null : badValue(expected);
	};
}

/**
 * A status checked only for its form, a state's slug (ADR 0012): where the workflow is invalid or not read. Where it
 * is read, `oneOf` its states checks it.
 */
export function isStateSlug(value: unknown): value is string {
	return typeof value === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(value);
}

export const statusForm: ValueCheck = (value) => {
	const expected = "a state's slug: a lowercase letter, then lowercase letters, digits and _";
	if (typeof value !== "string") return wrongType(expected);
	return /^[a-z][a-z0-9_]{0,31}$/.test(value) ? null : badValue(expected);
};
export const priority: ValueCheck = oneOf(PRIORITIES);
export const blockedType: ValueCheck = oneOf(BLOCKED_TYPES);

export const boolean: ValueCheck = (value) =>
	typeof value === "boolean" ? null : wrongType("true or false");

/** A `YYYY-MM-DD` string that is a real calendar date. */
export const date: ValueCheck = (value) => {
	const expected = 'a date such as "2026-12-15"';
	if (typeof value !== "string") return wrongType(expected);
	const match = DATE.exec(value);
	if (match === null) return badValue(expected);
	const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
	return isCalendarDate(year, month, day) ? null : badValue(expected);
};

/** A list of non-empty strings without line breaks. */
export const labels: ValueCheck = (value) => {
	const expected = "a list of non-empty strings without line breaks";
	if (!Array.isArray(value)) return wrongType(expected);
	for (const entry of value) {
		if (typeof entry !== "string") return wrongType(expected);
		if (!isSingleLine(entry)) return badValue(expected);
	}
	return null;
};

/**
 * An issue's `documents`: a list of strings (ADR 0010). What each names is checked where links are resolved, as a
 * warning, so a broken link never makes the issue invalid.
 */
export const documentPaths: ValueCheck = (value) => {
	const expected = "a list of document paths, each a string";
	if (!Array.isArray(value)) return wrongType(expected);
	for (const entry of value) if (typeof entry !== "string") return wrongType(expected);
	return null;
};

/**
 * `blocked_by` (ADR 0013): each entry a UID in lowercase canonical form (an issue of this project), or a mapping of
 * exactly `project_uid` and `issue_uid`, each such a UID (an issue in another project).
 */
export const linkEntries: ValueCheck = (value) => {
	const expected = "a list of issue UIDs, or mappings of project_uid and issue_uid";
	if (!Array.isArray(value)) return wrongType(expected);
	for (const entry of value) {
		const problem = linkEntryProblem(entry, expected);
		if (problem !== null) return problem;
	}
	return null;
};

/**
 * `duplicate_of` (ADR 0031): one link entry, a UID in lowercase canonical form (an issue of this project) or a mapping
 * of exactly `project_uid` and `issue_uid`, each such a UID (an issue in another project).
 */
export const linkEntry: ValueCheck = (value) =>
	linkEntryProblem(value, "an issue UID, or a mapping of project_uid and issue_uid");

function linkEntryProblem(entry: unknown, expected: string): ValueProblem | null {
	if (typeof entry === "string") return isUid(entry) ? null : badValue(expected);
	if (!isPlainMapping(entry)) return wrongType(expected);
	const keys = Object.keys(entry);
	const { project_uid: project, issue_uid: issue } = entry;
	const ok =
		keys.length === 2 &&
		typeof project === "string" &&
		isUid(project) &&
		typeof issue === "string" &&
		isUid(issue);
	return ok ? null : badValue(expected);
}

/** A mapping of exactly `value`, a positive number, and `unit`, one of the estimate units. */
export const estimate: ValueCheck = (value) => {
	const expected = `a mapping of value, a positive number, and unit, one of ${ESTIMATE_UNITS.join(", ")}`;
	if (!isPlainMapping(value)) return wrongType(expected);
	const keys = Object.keys(value);
	const amount = value.value;
	const unit = value.unit;
	const ok =
		keys.length === 2 &&
		typeof amount === "number" &&
		Number.isFinite(amount) &&
		amount > 0 &&
		typeof unit === "string" &&
		(ESTIMATE_UNITS as readonly string[]).includes(unit);
	return ok ? null : badValue(expected);
};

/** A mapping of namespaces (lowercase letters, digits, hyphens and dots, starting with a letter); `shipfr` is reserved. */
export const extensions: ValueCheck = (value) => {
	const expected = "a mapping of namespaces such as acme or com.example.sync";
	if (!isPlainMapping(value)) return wrongType(expected);
	for (const name of Object.keys(value)) {
		if (!NAMESPACE.test(name)) return badValue(`${expected}; "${name}" is not a namespace`);
		if (name === "shipfr") return badValue(`${expected}; the shipfr namespace is reserved`);
	}
	return null;
};

export function isPlainMapping(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCalendarDate(year: number, month: number, day: number): boolean {
	if (month < 1 || month > 12 || day < 1) return false;
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
