import {
	type FileRules,
	type FileValidation,
	type ReadSource,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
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
	},
	reserved: new Set(["workflow", "path_base", "repositories", "documentation", "aliases"]),
};

/** Checks every descriptor rule of ADR 0001 against a parsed `.shipfr/project.md`. */
export function validateDescriptor(source: ReadSource): FileValidation {
	return validateFrontmatter(source, DESCRIPTOR_RULES);
}
