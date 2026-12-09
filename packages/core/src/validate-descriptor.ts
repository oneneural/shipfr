import type { Diagnostic } from "@shipfr/contracts";
import { forkedFromCheck } from "./forks.ts";
import {
	type FileRules,
	type FileValidation,
	type ReadSource,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { readMounts } from "./mounts.ts";
import { readRepositories } from "./repositories.ts";
import { extensions, projectKey, singleLine, string, timestamp, uid } from "./values.ts";

/**
 * The descriptor keys of file format v1 (ADR 0001), in the order the ADR lists them. Exported for the test that keeps
 * the spec's key table (docs/format/project.md) equal to it.
 */
export const DESCRIPTOR_RULES: FileRules = {
	noun: "The descriptor",
	keys: {
		uid: { required: true, check: uid },
		key: { required: true, check: projectKey },
		name: { required: true, check: singleLine },
		description: { required: false, check: string },
		created_at: { required: false, check: timestamp },
		extensions: { required: false, check: extensions },
		// ADR 0010: every problem in `documentation` is a warning (`readMounts`), never an error, so a bad mount can't
		// stop writes to the project.
		documentation: { required: false, check: () => null },
		// ADR 0016: every problem in `repositories` is a warning too (`readRepositories`).
		repositories: { required: false, check: () => null },
		// ADR 0034: the UIDs a fork was made from, whose records it carries.
		forked_from: { required: false, check: forkedFromCheck },
	},
	reserved: new Set(["workflow", "path_base", "aliases"]),
};

/** Checks every descriptor rule of ADR 0001, ADR 0010 and ADR 0016 against a parsed `.shipfr/project.md`. */
export function validateDescriptor(source: ReadSource): FileValidation {
	const validation = validateFrontmatter(source, DESCRIPTOR_RULES);
	const mounts = readMounts(source.data.documentation, source.keyLines.get("documentation"));
	const repositories = readRepositories(
		source.data.repositories,
		source.keyLines.get("repositories"),
	);
	const more = [...mounts.diagnostics, ...repositories.diagnostics, ...forkedFromItself(source)];
	if (more.length === 0) return validation;
	const diagnostics = sortDiagnostics([...validation.diagnostics, ...more]);
	return {
		...validation,
		diagnostics,
		valid: validation.valid && !diagnostics.some((d) => d.severity === "error"),
	};
}

/** A `forked_from` that names the project's own UID: a fork is always a new UID (ADR 0034). */
function forkedFromItself(source: ReadSource): Diagnostic[] {
	const { forked_from: forks, uid } = source.data;
	if (!Array.isArray(forks) || forkedFromCheck(forks) !== null) return [];
	if (!forks.some((item) => (item as { uid?: unknown }).uid === uid)) return [];
	const line = source.keyLines.get("forked_from");
	return [
		{
			code: "validation.bad_value",
			severity: "error",
			message: "`forked_from` lists the project's own uid: a fork always has a new uid.",
			key: "forked_from",
			...(line === undefined ? {} : { line }),
		},
	];
}
