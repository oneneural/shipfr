import type { Diagnostic, ParsedSource } from "@shipfr/contracts";
import { type FileRules, validateFrontmatter } from "./frontmatter-rules.ts";
import { date, extensions, oneOf, singleLine, timestamp, uid, type ValueCheck } from "./values.ts";

/** Where milestone files live (ADR 0017). */
export const MILESTONES_FOLDER = ".shipfr/milestones";

const MILESTONE_ID = /^m-(0|[1-9][0-9]*)$/;

const milestoneId: ValueCheck = (value) =>
	typeof value !== "string"
		? { code: "validation.wrong_type", expected: "a string such as m-1" }
		: MILESTONE_ID.test(value)
			? null
			: {
					code: "validation.bad_value",
					expected: "m- and a number without leading zeros, in lowercase (m-0, m-6)",
				};

/** ADR 0017's keys of a milestone file. */
const MILESTONE_RULES: FileRules = {
	noun: "The milestone",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: milestoneId },
		project_uid: { required: true, check: uid },
		title: { required: true, check: singleLine },
		status: { required: true, check: oneOf(["open", "done"]) },
		created_at: { required: false, check: timestamp },
		due: { required: false, check: date },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set(),
};

/** The problems of one imported milestone file, by ADR 0017's milestone rules and against its project. */
export function checkImportedMilestone(
	path: string,
	source: Extract<ParsedSource, { ok: true }>,
	projectUid: string,
): Diagnostic[] {
	const found = [...validateFrontmatter(source, MILESTONE_RULES).diagnostics];
	if (source.data.project_uid !== projectUid) {
		found.push({
			code: "validation.project_mismatch",
			severity: "error",
			message: `${path}: \`project_uid\` is not this project's uid.`,
			key: "project_uid",
		});
	}
	return found;
}
