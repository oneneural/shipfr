import { type Diagnostic, FORMAT_VERSION, type ParsedSource } from "@shipfr/contracts";
import { isRank, RANK_READ_MAX } from "./rank.ts";
import type { ValueCheck } from "./values.ts";

/** One key of a file kind in file format v1 (ADR 0001). */
interface KeyRule {
	readonly required: boolean;
	readonly check: ValueCheck;
}

/** The keys of one kind of file: those v1 defines, and those it reserves for later versions. */
export interface FileRules {
	/** How a message names the file, such as "The descriptor". */
	readonly noun: string;
	readonly keys: Readonly<Record<string, KeyRule>>;
	/** Preserved and not interpreted in v1, and not reported. */
	readonly reserved: ReadonlySet<string>;
}

export interface FileValidation {
	/** Errors first, then warnings and notes, each in file order. */
	readonly diagnostics: readonly Diagnostic[];
	/** The file declares a newer schema than this ShipFR supports: show it, never write it. */
	readonly newerSchema: boolean;
	/** No error diagnostics. */
	readonly valid: boolean;
	/** The keys whose value is present and breaks its rule, so a view shows them as missing. */
	readonly brokenKeys: ReadonlySet<string>;
}

export type ReadSource = Extract<ParsedSource, { ok: true }>;

/** Checks `schema_version`, every key rule, and unknown keys, against a parsed file. */
export function validateFrontmatter(source: ReadSource, rules: FileRules): FileValidation {
	const { data } = source;
	const diagnostics: Diagnostic[] = [];
	const brokenKeys = new Set<string>();
	const at = locate(source);

	const version = data.schema_version;
	let newerSchema = false;
	if (version === undefined || version === null) {
		diagnostics.push({
			code: "validation.missing_key",
			severity: "error",
			message: "`schema_version` is missing; it must be 1.",
			...at("schema_version"),
		});
	} else if (typeof version !== "number" || !Number.isInteger(version)) {
		diagnostics.push({
			code: "validation.wrong_type",
			severity: "error",
			message: `\`schema_version\` must be the integer 1; found ${shown(version)}.`,
			...at("schema_version"),
		});
	} else if (version < 1) {
		diagnostics.push({
			code: "validation.bad_value",
			severity: "error",
			message: `\`schema_version\` must be 1; found ${version}.`,
			...at("schema_version"),
		});
	} else if (version > FORMAT_VERSION) {
		newerSchema = true;
		diagnostics.push({
			code: "schema.unsupported",
			severity: "warning",
			message: `${rules.noun} uses schema_version ${version}; this ShipFR supports ${FORMAT_VERSION}. It is shown read-only and never written.`,
			...at("schema_version"),
		});
	}

	for (const [key, rule] of Object.entries(rules.keys)) {
		const value = data[key];
		if (value === undefined || value === null) {
			if (rule.required) {
				diagnostics.push({
					code: "validation.missing_key",
					severity: "error",
					message: `\`${key}\` is required.`,
					...at(key),
				});
			}
			continue;
		}
		const problem = rule.check(value);
		if (problem !== null) {
			brokenKeys.add(key);
			diagnostics.push({
				code: problem.code,
				severity: "error",
				message: `\`${key}\` must be ${problem.expected}; found ${shown(value)}.`,
				...at(key),
			});
		}
	}

	// A newer schema may define keys v1 doesn't know; they are expected there, not typos.
	if (!newerSchema) {
		for (const key of Object.keys(data)) {
			if (key === "schema_version" || Object.hasOwn(rules.keys, key) || rules.reserved.has(key))
				continue;
			diagnostics.push({
				code: "metadata.unknown_key",
				severity: "note",
				message: `\`${key}\` is not a ShipFR key; it is kept as written. Third-party data belongs under \`extensions\`.`,
				...at(key),
			});
		}
	}

	const ordered = sortDiagnostics(diagnostics);
	return {
		diagnostics: ordered,
		newerSchema,
		valid: !hasError(ordered),
		brokenKeys,
	};
}

/** Where a diagnostic about a top-level key points: the key, and its line when it is in the file. */
export function locate(
	source: Pick<ReadSource, "keyLines">,
): (key: string) => { key: string; line?: number } {
	return (key) => {
		const line = source.keyLines.get(key);
		return line === undefined ? { key } : { key, line };
	};
}

/**
 * A `rank` that isn't one (ADR 0018) is a warning, never an error: the file stays valid, and sorts at its readable
 * number until a move gives it a rank.
 */
export function rankDiagnostics(source: ReadSource, noun: "issue" | "milestone"): Diagnostic[] {
	const { rank } = source.data;
	if (rank === undefined || rank === null || isRank(rank)) return [];
	return [
		{
			code: "rank.invalid",
			severity: "warning",
			message: `\`rank\` must be 1 to ${RANK_READ_MAX} of the digits 0-9, A-Z and a-z, not ending in 0; found ${JSON.stringify(rank) ?? String(rank)}. The ${noun} sorts at its readable number until \`shipfr ${noun} rank\` moves it.`,
			...locate(source)("rank"),
		},
	];
}

export function hasError(diagnostics: readonly Diagnostic[]): boolean {
	return diagnostics.some((d) => d.severity === "error");
}

const SEVERITY_ORDER = { error: 0, warning: 1, note: 2 } as const;

export function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
	return [...diagnostics].sort(
		(a, b) =>
			SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
			(a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER),
	);
}

/** A short, unambiguous rendering of a found value for a message. */
function shown(value: unknown): string {
	if (Array.isArray(value)) return "a list";
	if (typeof value === "object" && value !== null) return "a mapping";
	const text = JSON.stringify(value) ?? String(value);
	return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}
