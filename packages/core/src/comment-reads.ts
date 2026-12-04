import {
	COMMENTS_LIMIT_DEFAULT,
	COMMENTS_LIMIT_MAX,
	type CommentList,
	type ListCommentsInput,
	type Outcome,
	type ProjectDetail,
} from "@shipfr/contracts";
import { commentViewOf, loadIssueComments } from "./comments.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { failure, success } from "./outcome.ts";
import type { ContentReader } from "./ports.ts";

/**
 * An issue's comments, oldest first, a page at a time (ADR 0021). Reads the issue files to find the issue, then only
 * the comment files whose names say they are its; writes nothing.
 */
export async function listComments(
	content: ContentReader,
	project: ProjectDetail,
	input: Omit<ListCommentsInput, "scope">,
): Promise<Outcome<CommentList>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const limit = input.limit ?? COMMENTS_LIMIT_DEFAULT;
	if (!Number.isInteger(limit) || limit < 1 || limit > COMMENTS_LIMIT_MAX) {
		return failure(
			"invalid_input",
			`The limit is 1 to ${COMMENTS_LIMIT_MAX}; ${String(limit)} isn't.`,
			{
				details: { field: "limit" },
			},
		);
	}
	const offset = input.offset ?? 0;
	if (!Number.isInteger(offset) || offset < 0) {
		return failure(
			"invalid_input",
			`The offset is a whole number from 0; ${String(offset)} isn't.`,
			{
				details: { field: "offset" },
			},
		);
	}
	const issues = await loadIssues(content, project);
	if (!issues.ok) return issues;
	const found = findIssue(issues.value, ref.value, project);
	if (!found.ok) return found;
	const { uid, id } = found.value.detail;
	const loaded = await loadIssueComments(content, project.path, project.uid, { uid, id });
	if (!loaded.ok) return loaded;
	const all = loaded.value;
	return success({
		project: refOf(project),
		issue: { uid, id },
		comments: all.slice(offset, offset + limit).map((file) => commentViewOf(file, all)),
		total: all.length,
		offset,
		limit,
	});
}
