import type { IssueList, ProjectSummary } from "@shipfr/contracts";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { issuesQuery, projectsQuery } from "./api.ts";
import type { IssueRefs, IssueRefTarget } from "./components/markdown.tsx";
import { referencedKeys } from "./components/markdown-extras.ts";
import { projectRef } from "./state.ts";

/** Each registered project by its key; a project without a key has no IDs to name. */
export function projectsByKey(
	projects: readonly Pick<ProjectSummary, "key" | "uid">[],
): ReadonlyMap<string, Pick<ProjectSummary, "key" | "uid">> {
	const byKey = new Map<string, Pick<ProjectSummary, "key" | "uid">>();
	for (const project of projects) if (project.key !== null) byKey.set(project.key, project);
	return byKey;
}

/** Every issue with a readable ID in these lists, as an ID in a body names it. */
export function issueTargets(
	lists: readonly (IssueList | undefined)[],
): ReadonlyMap<string, IssueRefTarget> {
	const targets = new Map<string, IssueRefTarget>();
	for (const list of lists) {
		if (list === undefined) continue;
		const project = `/projects/${encodeURIComponent(projectRef(list.project))}`;
		for (const issue of list.issues) {
			if (issue.id === null) continue;
			targets.set(issue.id, {
				id: issue.id,
				title: issue.title,
				status: issue.status,
				states: list.states,
				href: `${project}/issues/${encodeURIComponent(issue.id)}`,
			});
		}
	}
	return targets;
}

const NO_KEYS: ReadonlySet<string> = new Set();

/** The lists' data alone; one function for every render, so `useQueries` runs it only when a list changes. */
const listsOf = (results: readonly { data: IssueList | undefined }[]): (IssueList | undefined)[] =>
	results.map((result) => result.data);

/**
 * The issue IDs a body names, for `Markdown` (SHIP-273.5). The registered projects come from the sidebar's list, and
 * each issue from its project's list, `issuesQuery`, the same query the issues view reads: one request per project
 * the text names, none when it is in the cache already (the issue page's own project always is), and never one per ID.
 * Events refresh those lists, so a status shown here stays live.
 */
export function useIssueRefs(text: string): IssueRefs {
	const navigate = useNavigate();
	const projects = useQuery(projectsQuery).data?.projects;
	const byKey = useMemo(() => projectsByKey(projects ?? []), [projects]);
	const keys = useMemo(
		(): ReadonlySet<string> => (byKey.size === 0 ? NO_KEYS : new Set(byKey.keys())),
		[byKey],
	);
	const named = useMemo(() => referencedKeys(text, keys), [text, keys]);
	const lists = useQueries({
		queries: named.flatMap((key) => {
			const project = byKey.get(key);
			return project === undefined ? [] : [issuesQuery(project.uid)];
		}),
		combine: listsOf,
	});
	const targets = useMemo(() => issueTargets(lists), [lists]);
	return useMemo(
		(): IssueRefs => ({
			keys,
			find: (id) => targets.get(id) ?? null,
			open: (href) => void navigate({ href }),
		}),
		[keys, targets, navigate],
	);
}
