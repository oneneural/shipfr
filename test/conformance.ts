import { readdirSync, readFileSync } from "node:fs";

// The conformance corpus's cases and how a check's answer is compared with a case's expected.json (ADR 0037), shared
// by the core test, which reads each case in memory, and the store test, which reads it through ShipFR's own file
// readers. Validity per file and every error and warning by code, severity and key are compared; messages, lines and
// the order of diagnostics are informative.

/** The corpus's cases folder. */
const CASES = new URL("../docs/format/conformance/cases/", import.meta.url);

/** A warning of a reader's own, never part of the format: no case lists it, and none is compared. */
const READERS_OWN = new Set(["content.secret_suspected"]);

const SEVERITIES = new Set(["error", "warning", "note"]);

interface ExpectedDiagnostic {
	readonly code: string;
	readonly severity: "error" | "warning" | "note";
	readonly key?: string;
}

interface ExpectedFile {
	readonly valid: boolean;
	readonly diagnostics: readonly ExpectedDiagnostic[];
}

export interface Expected {
	readonly files: Readonly<Record<string, ExpectedFile>>;
}

/** What the comparison needs of a check's answer: core's `ProjectCheck`. */
export interface CheckAnswer {
	readonly files: readonly {
		readonly path: string;
		readonly state: string;
		readonly diagnostics: readonly {
			readonly code: string;
			readonly severity: string;
			readonly key?: string;
		}[];
	}[];
}

/** Every case, as `<group>/<name>`, sorted. */
export function caseNames(): string[] {
	return readdirSync(CASES, { withFileTypes: true })
		.filter((group) => group.isDirectory())
		.flatMap((group) =>
			readdirSync(new URL(`${group.name}/`, CASES), { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => `${group.name}/${entry.name}`),
		)
		.sort();
}

/** A case's project folder. */
export function projectFolder(name: string): URL {
	return new URL(`${name}/project/`, CASES);
}

/** A case's expected.json; it throws, naming the case and every problem, when its shape isn't the one ADR 0037 gives. */
export function expectedOf(name: string): Expected {
	const value: unknown = JSON.parse(readFileSync(new URL(`${name}/expected.json`, CASES), "utf8"));
	const problems = shapeProblems(name, value);
	if (problems.length > 0) throw new Error(problems.join("\n"));
	return value as Expected;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Each way `value` isn't an expected.json, naming the case and the file: only `files`, each file only `valid` (a
 * boolean) and `diagnostics` (a list), each diagnostic only `code`, `severity` (error, warning or note) and an optional
 * `key`, each a string. A key the shape doesn't have is never ignored silently.
 */
export function shapeProblems(name: string, value: unknown): string[] {
	const found: string[] = [];
	const extra = (where: string, object: Record<string, unknown>, keys: readonly string[]) => {
		for (const key of Object.keys(object)) {
			if (!keys.includes(key)) found.push(`${where}: unknown key ${JSON.stringify(key)}`);
		}
	};
	if (!isObject(value) || !isObject(value.files))
		return [`${name}: expected.json has no files mapping`];
	extra(`${name}: expected.json`, value, ["files"]);
	for (const [path, file] of Object.entries(value.files)) {
		const at = `${name}: ${path}`;
		if (!isObject(file)) {
			found.push(`${at}: not a mapping`);
			continue;
		}
		extra(at, file, ["valid", "diagnostics"]);
		if (typeof file.valid !== "boolean") found.push(`${at}: valid is not true or false`);
		if (!Array.isArray(file.diagnostics)) {
			found.push(`${at}: diagnostics is not a list`);
			continue;
		}
		for (const [index, d] of file.diagnostics.entries()) {
			const where = `${at}: diagnostics[${index}]`;
			if (!isObject(d)) {
				found.push(`${where}: not a mapping`);
				continue;
			}
			extra(where, d, ["code", "severity", "key"]);
			if (typeof d.code !== "string") found.push(`${where}: code is not a string`);
			if (typeof d.severity !== "string" || !SEVERITIES.has(d.severity)) {
				found.push(`${where}: severity is not error, warning or note`);
			}
			if (d.key !== undefined && typeof d.key !== "string") {
				found.push(`${where}: key is not a string`);
			}
		}
	}
	return found;
}

/** One diagnostic as the corpus compares it. */
function shown(d: {
	readonly code: string;
	readonly severity: string;
	readonly key?: string;
}): string {
	return `${d.severity} ${d.code}${d.key === undefined ? "" : ` (${d.key})`}`;
}

/**
 * Every way a check's answer differs from a case's expected.json, each naming the case and the file: a file listed on
 * one side only, another validity, an error or warning missing or extra, or a listed note not given.
 */
export function differences(name: string, expected: Expected, check: CheckAnswer): string[] {
	const found: string[] = [];
	const given = new Map(check.files.map((file) => [file.path, file]));
	for (const path of Object.keys(expected.files)) {
		if (!given.has(path)) found.push(`${name}: ${path}: expected, but not reported`);
	}
	for (const file of check.files) {
		const want = Object.hasOwn(expected.files, file.path) ? expected.files[file.path] : undefined;
		if (want === undefined) {
			found.push(`${name}: ${file.path}: reported, but not in expected.json`);
			continue;
		}
		const valid = file.state !== "invalid";
		if (valid !== want.valid) {
			found.push(`${name}: ${file.path}: valid is ${valid}, expected ${want.valid}`);
		}
		const left = file.diagnostics
			.filter((d) => !READERS_OWN.has(d.code))
			.map((d) =>
				shown({
					code: d.code,
					severity: d.severity,
					...(d.key === undefined ? {} : { key: d.key }),
				}),
			);
		for (const d of want.diagnostics) {
			const at = left.indexOf(shown(d));
			if (at === -1) found.push(`${name}: ${file.path}: missing ${shown(d)}`);
			else left.splice(at, 1);
		}
		// A reader may give notes the case doesn't list, never an error or a warning.
		for (const extra of left) {
			if (!extra.startsWith("note ")) found.push(`${name}: ${file.path}: unexpected ${extra}`);
		}
	}
	return found;
}
