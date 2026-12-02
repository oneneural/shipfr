import {
	type FileRules,
	type FileValidation,
	type ReadSource,
	sortDiagnostics,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import { readMounts } from "./mounts.ts";
import { extensions, projectKey, singleLine, string, timestamp, uid } from "./values.ts";

/** The descriptor keys of file format v1 (ADR 0001), in the order the ADR lists them. */
const DESCRIPTOR_RULES: FileRules = {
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
	},
	reserved: new Set(["workflow", "path_base", "repositories", "aliases"]),
};

/** Checks every descriptor rule of ADR 0001 and ADR 0010 against a parsed `.shipfr/project.md`. */
export function validateDescriptor(source: ReadSource): FileValidation {
	const validation = validateFrontmatter(source, DESCRIPTOR_RULES);
	const mounts = readMounts(source.data.documentation, source.keyLines.get("documentation"));
	if (mounts.diagnostics.length === 0) return validation;
	return {
		...validation,
		diagnostics: sortDiagnostics([...validation.diagnostics, ...mounts.diagnostics]),
	};
}
