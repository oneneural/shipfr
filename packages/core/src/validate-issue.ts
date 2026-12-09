import { SIMPLE_WORKFLOW } from "@shipfr/contracts";
import {
	type FileRules,
	type FileValidation,
	type ReadSource,
	validateFrontmatter,
} from "./frontmatter-rules.ts";
import {
	agentProfile,
	blockedType,
	boolean,
	date,
	documentPaths,
	estimate,
	extensions,
	issueType,
	labels,
	linkEntries,
	linkEntry,
	oneOf,
	priority,
	readableId,
	singleLine,
	statusForm,
	string,
	timestamp,
	uid,
	type ValueCheck,
} from "./values.ts";

/**
 * The issue keys of file format v1 (ADR 0001), in the order the ADR lists them, with the blocked keys ADR 0012 adds
 * beside `blocked` and `blocked_reason`, `type`, `parent_uid` and `milestone_uid`, which ADR 0017 gives a meaning, and
 * `epic_uid`, `cycle_uid` and `release_uid` (ADR 0031).
 */
const issueRules = (status: ValueCheck): FileRules => ({
	noun: "The issue",
	keys: {
		uid: { required: true, check: uid },
		id: { required: true, check: readableId },
		project_uid: { required: true, check: uid },
		title: { required: true, check: singleLine },
		status: { required: true, check: status },
		created_at: { required: true, check: timestamp },
		// ADR 0017: a free slug, and the parent issue's UID (a parent that matches no issue, or a cycle, is a warning
		// where the files are compared).
		type: { required: false, check: issueType },
		parent_uid: { required: false, check: uid },
		// ADR 0017: the milestone's UID; one that matches no milestone is a warning where the milestones are read.
		milestone_uid: { required: false, check: uid },
		// ADR 0031: the epic's UID; one that matches no epic is a warning where the epics are read.
		epic_uid: { required: false, check: uid },
		// ADR 0031: the cycle's UID; one that matches no cycle is a warning where the cycles are read.
		cycle_uid: { required: false, check: uid },
		// ADR 0031: the planned release's UID, reserved by ADR 0001; one that matches no release is a warning where the
		// releases are read.
		release_uid: { required: false, check: uid },
		blocked: { required: false, check: boolean },
		blocked_type: { required: false, check: blockedType },
		blocked_reason: { required: false, check: string },
		blocked_owner: { required: false, check: singleLine },
		blocked_next_action: { required: false, check: singleLine },
		priority: { required: false, check: priority },
		assignee: { required: false, check: singleLine },
		// ADR 0029: the agent profile the work is delegated to.
		delegate: { required: false, check: agentProfile },
		labels: { required: false, check: labels },
		estimate: { required: false, check: estimate },
		due: { required: false, check: date },
		// ADR 0013: UIDs of this project, or mappings of project_uid and issue_uid for another project's issues.
		blocked_by: { required: false, check: linkEntries },
		// ADR 0031: related issues and the issue this one duplicates, in the same entry forms.
		related: { required: false, check: linkEntries },
		duplicate_of: { required: false, check: linkEntry },
		// Only its shape is an error; an entry that is not a document is a warning where links are resolved (ADR 0010).
		documents: { required: false, check: documentPaths },
		extensions: { required: false, check: extensions },
	},
	// `rank` (ADR 0018) is known but checked where the issue is viewed: a bad one is a warning, not an error.
	reserved: new Set(["updated_at", "aliases", "rank"]),
});

/**
 * The issue key table, `status` checked for its form only. Exported for the test that keeps the spec's key table
 * (docs/format/issues.md) equal to it.
 */
export const ISSUE_RULES = issueRules(statusForm);
const SIMPLE_RULES = issueRules(oneOf(SIMPLE_WORKFLOW.states.map((state) => state.slug)));

/**
 * Checks every rule of ADR 0001 that one issue file can break on its own. The rules that compare files (identity,
 * the project, links) are in `issue-set.ts`. `status` must name one of `states`, the project's workflow states
 * (ADR 0012), by default the simple preset's; with null (the workflow is invalid or not read here) only its form is
 * checked.
 */
export function validateIssue(
	source: ReadSource,
	states?: readonly string[] | null,
): FileValidation {
	const rules =
		states === undefined ? SIMPLE_RULES : states === null ? ISSUE_RULES : issueRules(oneOf(states));
	return validateFrontmatter(source, rules);
}
