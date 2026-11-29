import { type Diagnostic, FORMAT_VERSION, type ParsedSource } from "@shipfr/contracts";
import {
	extensions,
	projectKey,
	singleLine,
	string,
	timestamp,
	uid,
	type ValueCheck,
} from "./values.ts";

interface KeyRule {
	readonly required: boolean;
	readonly check: ValueCheck;
}

/** The descriptor keys of file format v1 (ADR 0001), in the order the ADR lists them. */
const DESCRIPTOR_KEYS: Readonly<Record<string, KeyRule>> = {
	uid: { required: true, check: uid },
	key: { required: true, check: projectKey },
	name: { required: true, check: singleLine },
	description: { required: false, check: string },
	created_at: { required: false, check: timestamp },
	extensions: { required: false, check: extensions },
};

/** Keys later versions will use: preserved and not interpreted in v1, and not reported. */
const RESERVED_KEYS: ReadonlySet<string> = new Set([
	"workflow",
	"path_base",
	"repositories",
	"documentation",
	"aliases",
]);

export interface DescriptorValidation {
	/** Errors first, then warnings and notes, each in file order. */
	readonly diagnostics: readonly Diagnostic[];
	/** The file declares a newer schema than this ShipFR supports: show it, never write it. */
	readonly newerSchema: boolean;
	/** No error diagnostics. */
	readonly valid: boolean;
}

type ReadSource = Extract<ParsedSource, { ok: true }>;

/** Checks every descriptor rule of ADR 0001 against a parsed `.shipfr/project.md`. */
export function validateDescriptor(source: ReadSource): DescriptorValidation {
	const { data, keyLines } = source;
	const diagnostics: Diagnostic[] = [];
	const at = (key: string): { key: string; line?: number } => {
		const line = keyLines.get(key);
		return line === undefined ? { key } : { key, line };
	};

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
			message: `The descriptor uses schema_version ${version}; this ShipFR supports ${FORMAT_VERSION}. It is shown read-only and never written.`,
			...at("schema_version"),
		});
	}

	for (const [key, rule] of Object.entries(DESCRIPTOR_KEYS)) {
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
			if (key === "schema_version" || Object.hasOwn(DESCRIPTOR_KEYS, key) || RESERVED_KEYS.has(key))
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
	return { diagnostics: ordered, newerSchema, valid: !ordered.some((d) => d.severity === "error") };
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
