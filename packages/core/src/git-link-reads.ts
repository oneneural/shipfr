import type { GitLinkList, ListGitLinksInput, Outcome, ProjectDetail } from "@shipfr/contracts";
import { checkGitLinks, type GitLinkCheck } from "./git-link-checks.ts";
import { loadIssueGitLinks } from "./git-links.ts";
import { findIssue, loadIssues, parseIssueRef, refOf } from "./issues.ts";
import { success } from "./outcome.ts";
import type { ContentReader } from "./ports.ts";

/**
 * An issue's Git links (ADR 0028): the current link of each target and every record, oldest first. Reads the issue
 * files to find the issue, then only the Git link files whose names say they are its, and its execution files for the
 * links they name. Writes nothing; asks local Git where the newest commits are (ADR 0028, call C).
 */
export async function listGitLinks(
	content: ContentReader,
	project: ProjectDetail,
	input: Omit<ListGitLinksInput, "scope">,
	check: GitLinkCheck,
): Promise<Outcome<GitLinkList>> {
	const ref = parseIssueRef(input.ref);
	if (!ref.ok) return ref;
	const issues = await loadIssues(content, project);
	if (!issues.ok) return issues;
	const found = findIssue(issues.value, ref.value, project);
	if (!found.ok) return found;
	const { uid, id } = found.value.detail;
	const loaded = await loadIssueGitLinks(content, project.path, project.uid, { uid, id });
	if (!loaded.ok) return loaded;
	const checked = await checkGitLinks(content, check, project, { uid, id }, loaded.value);
	return success({
		project: refOf(project),
		issue: { uid, id },
		current: checked.current,
		records: loaded.value.map((file) => file.view),
		derived: checked.derived,
	});
}
