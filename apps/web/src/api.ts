import { createServiceClient, type ServiceClient } from "@shipfr/client";
import type { IssueList, IssueShow, ProjectList } from "@shipfr/contracts";
import { queryOptions } from "@tanstack/react-query";
import { unwrap } from "./state.ts";

/**
 * The one way the app reaches ShipFR: the local service that served this page, with no token. The browser sends its
 * sign-in cookie, which only this page can (ADR 0007).
 */
export const service: ServiceClient = createServiceClient({ address: "" });

/** The web app has no folder of its own; a project is always named, so this only fills the scope. */
const NO_FOLDER = "/";

export const projectsQuery = queryOptions({
	queryKey: ["projects"],
	queryFn: (): Promise<ProjectList> => unwrap(service.listProjects()),
});

/**
 * Everything read about one project sits under `["project", uid]`, whichever way the URL names it, so one change event
 * refreshes the list and any open issue together (`invalidationsFor`).
 */
export const issuesQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "issues"],
		queryFn: (): Promise<IssueList> =>
			unwrap(service.listIssues({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

export const issueQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "issue", ref],
		queryFn: (): Promise<IssueShow> =>
			unwrap(service.showIssue({ scope: { cwd: NO_FOLDER, project: projectUid }, ref })),
		// An issue that is gone stays gone: say so at once rather than after retries.
		retry: false,
	});
