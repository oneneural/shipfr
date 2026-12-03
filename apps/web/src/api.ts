import { createServiceClient, type ServiceClient } from "@shipfr/client";
import type {
	DocList,
	DocShow,
	IndexStatus,
	IssueList,
	IssueShow,
	ProjectList,
	SearchResult,
} from "@shipfr/contracts";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { unwrap } from "./state.ts";

/**
 * The one way the app reaches ShipFR: the local service that served this page, with no token. The browser sends its
 * sign-in cookie, which only this page can (ADR 0007).
 */
export const service: ServiceClient = createServiceClient({ address: "" });

/** The web app has no folder of its own; a project is always named, so this only fills the scope. */
export const NO_FOLDER = "/";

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

/** A project's mounts and documents (`listDocs`): the docs view's tree. */
export const docsQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "docs"],
		queryFn: (): Promise<DocList> =>
			unwrap(service.listDocs({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/**
 * One document by its stored path (`showDoc`), with the issues that link to it. Under the project's key, so any change
 * in the project (a `document.changed` included) reads it again.
 */
export const docQuery = (projectUid: string, path: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "doc", path],
		queryFn: (): Promise<DocShow> =>
			unwrap(service.showDoc({ scope: { cwd: NO_FOLDER, project: projectUid }, path })),
		// A path that isn't a document stays one: say so at once rather than after retries.
		retry: false,
	});

/** The most hits the search view shows at once. */
export const SEARCH_VIEW_LIMIT = 50;

/**
 * A search of one project (`projectUid`) or of every project (null). Every search sits under `["search"]`, so any
 * change refreshes the results on screen (`invalidationsFor`). The previous results stay while the next arrive, so
 * the list never blanks between keystrokes.
 */
export const searchQuery = (query: string, projectUid: string | null) =>
	queryOptions({
		queryKey: ["search", projectUid ?? "all", query],
		queryFn: (): Promise<SearchResult> =>
			unwrap(
				service.search(
					projectUid === null
						? { scope: { cwd: NO_FOLDER }, all: true, query, limit: SEARCH_VIEW_LIMIT }
						: { scope: { cwd: NO_FOLDER, project: projectUid }, query, limit: SEARCH_VIEW_LIMIT },
				),
			),
		placeholderData: keepPreviousData,
		retry: false,
	});

/** How current the index is for every project (read-only); the status bar shows it. */
export const indexStatusQuery = queryOptions({
	queryKey: ["index"],
	queryFn: (): Promise<IndexStatus> => unwrap(service.indexStatus({ scope: { cwd: NO_FOLDER } })),
});
