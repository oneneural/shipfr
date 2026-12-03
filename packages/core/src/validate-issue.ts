import {
	type FileRules,
	type FileValidation,
	type ReadSource,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import {
	blockedType,
	boolean,
	date,
	documentPaths,
	estimate,
	extensions,
	labels,
	priority,
	readableId,
	singleLine,
	status,
	string,
	timestamp,
	uid,
	uidList,
} from "./values.ts";

/**
 * The issue keys of file format v1 (ADR 0001), in the order the ADR lists them, with the blocked keys ADR 0012 adds
 * beside `blocked` and `blocked_reason`.
 */
const ISSUE_RULES: FileRules = {
	noun: "The issue",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: readableId },
		project_uid: { required: true, check: uid },
		title: { required: true, check: singleLine },
		status: { required: true, check: status },
		created_at: { required: true, check: timestamp },
		blocked: { required: false, check: boolean },
		blocked_type: { required: false, check: blockedType },
		blocked_reason: { required: false, check: string },
		blocked_owner: { required: false, check: singleLine },
		blocked_next_action: { required: false, check: singleLine },
		priority: { required: false, check: priority },
		assignee: { required: false, check: singleLine },
		labels: { required: false, check: labels },
		estimate: { required: false, check: estimate },
		due: { required: false, check: date },
		blocked_by: { required: false, check: uidList },
		// Only its shape is an error; an entry that is not a document is a warning where links are resolved (ADR 0010).
		documents: { required: false, check: documentPaths },
		extensions: { required: false, check: extensions },
	},
	reserved: new Set([
		"type",
		"parent_uid",
		"milestone_uid",
		"cycle_uid",
		"release_uid",
		"updated_at",
		"aliases",
	]),
};

/**
 * Checks every rule of ADR 0001 that one issue file can break on its own. The rules that compare files (identity,
 * the project, links) are in `issue-set.ts`.
 */
export function validateIssue(source: ReadSource): FileValidation {
	return validateFrontmatter(source, ISSUE_RULES);
}
