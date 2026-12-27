import { createServiceClient, type ServiceClient } from "@shipfr/client";
import {
	type ActivityKind,
	type ActivityList,
	type AgentList,
	COMMENTS_LIMIT_MAX,
	type CommentView,
	type CycleList,
	type CycleShow,
	type Diagnostic,
	type DocLinks,
	type DocList,
	type DocShow,
	type EpicList,
	type EpicShow,
	EXECUTION_ENTRIES_MAX,
	EXECUTION_LIST_MAX,
	type ExecutionList,
	type ExecutionShow,
	type ExecutionSummary,
	type GitLinkList,
	type HealthReport,
	type HomeInfo,
	type ImageShow,
	type IndexStatus,
	type IssueList,
	type IssueShow,
	type LiveClaimList,
	type MilestoneList,
	type MilestoneShow,
	type ProjectDetail,
	type ProjectHome,
	type ProjectList,
	type ProjectSummary,
	type ReleaseChangelog,
	type ReleaseList,
	type ReleaseShow,
	type RequestList,
	type ReviewList,
	type SearchInput,
	type SearchResult,
	type ServiceStatus,
	type SettingsShow,
	type WorkflowView,
	type WorkspaceInfo,
} from "@shipfr/contracts";
import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { waitsForService, whileAnswering } from "./connection.ts";
import type { ImageSource } from "./images.ts";
import { type IssuePrompt, issuePrompt, PROMPT_TARGETS, type PromptPlace } from "./issue-prompt.ts";
import { PAUSE_POLL_MS, type Pause, pauseOf } from "./paused.ts";
import { confirmingSecrets } from "./secret-confirm.ts";
import { ApiError, unwrap } from "./state.ts";

/**
 * The one way the app reaches ShipFR: the local service that served this page, with no token and no sign-in. The
 * service answers it on ADR 0020's browser routes, from this page's own origin only (ADR 0023). A write refused for a
 * secret asks the person first, and goes again with `allow_secret` only on yes (ADR 0033). While the service is away,
 * nothing is sent (SHIP-517).
 */
export const service: ServiceClient = confirmingSecrets(
	whileAnswering(createServiceClient({ address: "" })),
);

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
		queryFn: async (): Promise<IssueRead> => {
			const result = await service.showIssue({
				scope: { cwd: NO_FOLDER, project: projectUid },
				ref,
			});
			if (!result.ok) throw new ApiError(result.error);
			return issueRead(result.value, result.warnings);
		},
		// An issue that is gone stays gone: say so at once rather than after retries.
		retry: waitsForService,
	});

/** An issue as the app reads it: `showIssue`'s value, and why its comments or reviews can't be read, when they can't. */
export type IssueRead = IssueShow & {
	readonly comments_unreadable?: string;
	readonly reviews_unreadable?: string;
	readonly evidence_unreadable?: string;
};

/**
 * A read of an issue, with what couldn't be read of it. A comments or reviews folder that can't be read is a warning,
 * not a failed read (ADR 0021, ADR 0026): the page says so.
 */
export function issueRead(value: IssueShow, warnings: readonly Diagnostic[]): IssueRead {
	const said = (code: string): string | undefined => warnings.find((w) => w.code === code)?.message;
	const comments = said("comments.unreadable");
	const reviews = said("reviews.unreadable");
	const evidence = said("evidence.unreadable");
	return {
		...value,
		...(comments === undefined ? {} : { comments_unreadable: comments }),
		...(reviews === undefined ? {} : { reviews_unreadable: reviews }),
		...(evidence === undefined ? {} : { evidence_unreadable: evidence }),
	};
}

/**
 * An issue's plan, its reviews and what changed since the last approval (ADR 0026). Under the issue's key, so a change
 * in the project (a review added, a review file edited outside ShipFR) reads it again.
 */
export const reviewsQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "issue", ref, "reviews"],
		queryFn: (): Promise<ReviewList> =>
			unwrap(service.listReviews({ scope: { cwd: NO_FOLDER, project: projectUid }, ref })),
	});

/**
 * A project's requests to people, every state, newest first (ADR 0029), for the inbox and the sidebar's count
 * (SHIP-333.3). Under its own `["requests", uid]` key, not the project's: the sidebar reads it on every page, so only a
 * request's events (asked, answered, withdrawn, edited by hand), a project change and an issue's new ID read it again,
 * never a claim renewal or a progress report (`invalidationsFor`).
 */
export const requestsQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["requests", projectUid],
		queryFn: (): Promise<RequestList> =>
			unwrap(service.listRequests({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/** One issue's requests, every state, newest first (ADR 0029), for its Requests panel. Under the project's requests key. */
export const issueRequestsQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["requests", projectUid, "issue", ref],
		queryFn: (): Promise<RequestList> =>
			unwrap(service.listRequests({ scope: { cwd: NO_FOLDER, project: projectUid }, issue: ref })),
	});

/**
 * An issue's Git links with every record, oldest first (ADR 0028), for the history the issue page shows on demand.
 * Under the issue's key, so a change in the project (a link added anywhere, a link file edited outside ShipFR) reads it
 * again.
 */
export const gitLinksQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "issue", ref, "git-links"],
		queryFn: (): Promise<GitLinkList> =>
			unwrap(service.listGitLinks({ scope: { cwd: NO_FOLDER, project: projectUid }, ref })),
	});

/**
 * Every comment of an issue, oldest first (ADR 0021): read page by page when the reader asks for the ones before the
 * latest `showIssue` carries. Under the issue's key, so a change in the project reads them again.
 */
export const commentsQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "issue", ref, "comments"],
		queryFn: async (): Promise<readonly CommentView[]> => {
			const all: CommentView[] = [];
			for (;;) {
				const page = await unwrap(
					service.listComments({
						scope: { cwd: NO_FOLDER, project: projectUid },
						ref,
						limit: COMMENTS_LIMIT_MAX,
						offset: all.length,
					}),
				);
				all.push(...page.comments);
				if (page.comments.length === 0 || all.length >= page.total) return all;
			}
		},
	});

/**
 * What Home shows of a project, in one read (SHIP-410.2). Under the project's key, so any change in it (a claim or an
 * execution's end included) reads it again.
 */
export const projectHomeQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "home"],
		queryFn: (): Promise<ProjectHome> =>
			unwrap(service.projectHome({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/**
 * A project's newest ended executions (ADR 0014), for the agents view (SHIP-314.1). Under the
 * project's key, so an execution's end or a claim reads them again.
 */
export const endedExecutionsQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "executions", "ended"],
		queryFn: (): Promise<ExecutionList> =>
			unwrap(
				service.listExecutions({
					scope: { cwd: NO_FOLDER, project: projectUid },
					live: false,
					limit: EXECUTION_LIST_MAX,
				}),
			),
	});

/**
 * A project's live executions (ADR 0014), for the agents view (SHIP-314.1): what each holder is doing, its phase,
 * latest word and what it waits on. Under the project's key, so a progress report, handoff, claim or end reads it again.
 */
export const liveExecutionsQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "executions", "live"],
		// Every page: an asker past the first page would otherwise read as ended while it still works (SHIP-333.3).
		queryFn: async (): Promise<ExecutionList> => {
			const ask = {
				scope: { cwd: NO_FOLDER, project: projectUid },
				live: true,
				limit: EXECUTION_LIST_MAX,
			};
			let page = await unwrap(service.listExecutions(ask));
			const executions = [...page.executions];
			while (page.next_cursor !== null) {
				page = await unwrap(service.listExecutions({ ...ask, cursor: page.next_cursor }));
				executions.push(...page.executions);
			}
			return { ...page, executions, next_cursor: null };
		},
	});

/**
 * An issue's live execution, else its latest, with its last handoff, for the issue's Agent work (SHIP-314.1); null when
 * the issue has none. The newest by start is the live one when there is one (one at a time, ADR 0014). It lists first,
 * so an issue with none answers with an empty list rather than a refusal; then reads only that one's newest entry.
 */
export const issueExecutionQuery = (projectUid: string, issueRef: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "issue-execution", issueRef],
		queryFn: async (): Promise<ExecutionShow | null> => {
			const scope = { cwd: NO_FOLDER, project: projectUid };
			const list = await unwrap(service.listExecutions({ scope, issue: issueRef, limit: 1 }));
			const newest = list.executions[0];
			if (newest === undefined) return null;
			return unwrap(service.showExecution({ scope, ref: newest.uid ?? newest.id, limit: 1 }));
		},
	});

/**
 * What the Open in menu needs of an issue (SHIP-418): its project's repositories and its live attempt, for the folder a
 * tool opens in. Read each time the menu opens, never from before: a checkout may have gone since.
 */
export const openInQuery = (projectUid: string, issueRef: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "open-in", issueRef],
		queryFn: async (): Promise<{
			readonly project: ProjectDetail;
			readonly attempt: ExecutionSummary | null;
		}> => {
			const scope = { cwd: NO_FOLDER, project: projectUid };
			const [project, live] = await Promise.all([
				unwrap(service.showProject(scope)),
				unwrap(service.listExecutions({ scope, issue: issueRef, live: true, limit: 1 })),
			]);
			return { project, attempt: live.executions[0] ?? null };
		},
		staleTime: 0,
		gcTime: 0,
	});

/** The prompt an issue opens `target` with (SHIP-419), from its context pack as it is now. */
export const promptQuery = (
	projectUid: string,
	issueRef: string,
	target: keyof typeof PROMPT_TARGETS,
	place: PromptPlace,
	/** The person's own, for a tool with ShipFR's MCP (SHIP-420); null for ShipFR's. */
	wording: string | null,
) =>
	queryOptions({
		queryKey: ["project", projectUid, "open-in-prompt", issueRef, target, wording],
		queryFn: (): Promise<IssuePrompt> =>
			unwrap(
				issuePrompt(
					PROMPT_TARGETS[target],
					place,
					(budget_bytes) =>
						service.issueContext({
							scope: { cwd: NO_FOLDER, project: projectUid },
							ref: issueRef,
							budget_bytes,
						}),
					wording,
				),
			),
		staleTime: 0,
		gcTime: 0,
		retry: waitsForService,
	});

/** One execution and its entries, newest first, a page at a time (the execution page, SHIP-314.1). */
export const executionQuery = (projectUid: string, ref: string) =>
	infiniteQueryOptions({
		queryKey: ["project", projectUid, "execution", ref],
		queryFn: ({ pageParam }): Promise<ExecutionShow> =>
			unwrap(
				service.showExecution({
					scope: { cwd: NO_FOLDER, project: projectUid },
					ref,
					limit: EXECUTION_ENTRIES_MAX,
					...(pageParam === null ? {} : { cursor: pageParam }),
				}),
			),
		initialPageParam: null as string | null,
		getNextPageParam: (page) => page.next_cursor,
	});

/**
 * A project's mounts and documents (`listDocs`): the docs view's tree. Archived documents too (ADR 0027): the tree
 * puts them under its Archived toggle, and a record ID or a successor may name one.
 */
export const docsQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "docs"],
		queryFn: (): Promise<DocList> =>
			unwrap(service.listDocs({ scope: { cwd: NO_FOLDER, project: projectUid }, archived: true })),
	});

/**
 * A project's broken and ambiguous document links (`listDocLinks` with `problems`, SHIP-330.3): the docs view's
 * Broken links list and its count. A scan of every document and issue body, so it has a key of its own, outside the
 * project's: only a change that can move a link reads it again (`invalidationsFor`), never a claim, a comment or an
 * issue's status.
 */
export const docLinksQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["doc-links", projectUid],
		queryFn: (): Promise<DocLinks> =>
			unwrap(
				service.listDocLinks({ scope: { cwd: NO_FOLDER, project: projectUid }, problems: true }),
			),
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
		retry: waitsForService,
	});

/**
 * An image a body shows (SHIP-305.3): its resolved path, type and pixel size, or why it isn't shown. Under the
 * project's key, so a change in the project reads it again; a refusal stays one, so it isn't retried.
 */
export const imageQuery = (source: ImageSource, src: string) =>
	queryOptions({
		queryKey: ["project", source.projectUid, "image", source.document ?? null, src],
		queryFn: (): Promise<ImageShow> =>
			unwrap(
				service.showImage({
					scope: { cwd: NO_FOLDER, project: source.projectUid },
					src,
					...(source.document === undefined ? {} : { document: source.document }),
				}),
			),
		retry: waitsForService,
	});

/**
 * The service's own status (`GET /v1/service`), read once: `local` says whether this page came over this machine's
 * loopback, so it may add a folder or change a project's mounts (ADR 0034).
 */
export const serviceStatusQuery = queryOptions({
	queryKey: ["service-status"],
	queryFn: (): Promise<ServiceStatus> => unwrap(service.status()),
	staleTime: Number.POSITIVE_INFINITY,
	retry: waitsForService,
});

/**
 * The settings screen's reads of this machine (ADR 0034). The limits and retention (`showSettings`) are read again on
 * `settings.changed`; health, the home and the data folder on any project change (`invalidationsFor`). Health, home and
 * data folder are this machine's own: a page elsewhere is refused `local_only`, which the screen says, so none retries.
 */
export const settingsQuery = queryOptions({
	queryKey: ["settings"],
	queryFn: (): Promise<SettingsShow> => unwrap(service.showSettings()),
	retry: waitsForService,
});

export const healthQuery = queryOptions({
	queryKey: ["health"],
	queryFn: (): Promise<HealthReport> =>
		unwrap(service.checkHealth({ scope: { cwd: NO_FOLDER }, all: true })),
	retry: waitsForService,
});

export const homeQuery = queryOptions({
	queryKey: ["home"],
	queryFn: (): Promise<HomeInfo> => unwrap(service.home()),
	retry: waitsForService,
});

export const workspaceQuery = queryOptions({
	queryKey: ["workspace"],
	queryFn: (): Promise<WorkspaceInfo> => unwrap(service.workspace()),
	retry: waitsForService,
});

/** A project's workflow (ADR 0012): its states and categories. Under the project's key, so its changes read it again. */
export const workflowQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "workflow"],
		queryFn: (): Promise<WorkflowView> =>
			unwrap(service.showWorkflow({ scope: { cwd: NO_FOLDER, project: projectUid } })),
		retry: waitsForService,
	});

/** A project's descriptor as `showProject` reads it: its overview, repositories and mounts (SHIP-282.11). */
export const projectQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "detail"],
		queryFn: (): Promise<ProjectDetail> =>
			unwrap(service.showProject({ cwd: NO_FOLDER, project: projectUid })),
	});

/**
 * Whether a project is paused (`paused.ts`): the warnings of a read of the project. Under the project's key, so any
 * change in it reads it again; a project in Git is also read again every `PAUSE_POLL_MS` while the page is in view,
 * since a branch switch gives no event.
 */
export const pauseQuery = (project: Pick<ProjectSummary, "uid" | "git">) =>
	queryOptions({
		queryKey: ["project", project.uid, "pause"],
		queryFn: async (): Promise<Pause | null> => {
			const outcome = await service.showProject({ cwd: NO_FOLDER, project: project.uid });
			if (!outcome.ok) throw new ApiError(outcome.error);
			return pauseOf(outcome.warnings);
		},
		refetchInterval: project.git === null ? false : PAUSE_POLL_MS,
		// The next poll asks again; a failed read shows no notice rather than retrying at once.
		retry: waitsForService,
	});

/**
 * A project's milestones with their progress (ADR 0017). Under the project's key, so an issue change (progress) and a
 * milestone change (`project.edited` with `fields: ["milestones"]`) both read them again.
 */
export const milestonesQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "milestones"],
		queryFn: (): Promise<MilestoneList> =>
			unwrap(service.listMilestones({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/** One milestone by ID or UID, with its issues by state. */
export const milestoneQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "milestone", ref],
		queryFn: (): Promise<MilestoneShow> =>
			unwrap(service.showMilestone({ scope: { cwd: NO_FOLDER, project: projectUid }, ref })),
		// A milestone that is gone stays gone: say so at once rather than after retries.
		retry: waitsForService,
	});

/**
 * A project's changelog (ADR 0031): its released and rolled-back releases newest first, as Markdown. Under the
 * project's key, so a release change (`project.edited` with `fields: ["releases"]`) reads it again.
 */
export const changelogQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "changelog"],
		queryFn: (): Promise<ReleaseChangelog> =>
			unwrap(service.releaseChangelog({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/**
 * A project's epics with their progress (ADR 0031). Under the project's key, so an issue change (progress) and an epic
 * change (`project.edited` with `fields: ["epics"]`) both read them again.
 */
export const epicsQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "epics"],
		queryFn: (): Promise<EpicList> =>
			unwrap(service.listEpics({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/** One epic by ID or UID, with its issues by state. */
export const epicQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "epic", ref],
		queryFn: (): Promise<EpicShow> =>
			unwrap(service.showEpic({ scope: { cwd: NO_FOLDER, project: projectUid }, ref })),
		// An epic that is gone stays gone: say so at once rather than after retries.
		retry: waitsForService,
	});

/**
 * A project's cycles with their phase and progress (ADR 0031). Under the project's key, so an issue change and a cycle
 * change (`project.edited` with `fields: ["cycles"]`) both read them again.
 */
export const cyclesQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "cycles"],
		queryFn: (): Promise<CycleList> =>
			unwrap(service.listCycles({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/** One cycle by ID, UID, current or next, with its issues by state. */
export const cycleQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "cycle", ref],
		queryFn: (): Promise<CycleShow> =>
			unwrap(service.showCycle({ scope: { cwd: NO_FOLDER, project: projectUid }, ref })),
		// A cycle that is gone stays gone: say so at once rather than after retries.
		retry: waitsForService,
	});

/**
 * A project's releases with their planned issues' progress and shipped counts (ADR 0031). Under the project's key, so
 * an issue change and a release change (`project.edited` with `fields: ["releases"]`) both read them again.
 */
export const releasesQuery = (projectUid: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "releases"],
		queryFn: (): Promise<ReleaseList> =>
			unwrap(service.listReleases({ scope: { cwd: NO_FOLDER, project: projectUid } })),
	});

/** One release by ID, UID or version, with its planned issues and its frozen shipped list. */
export const releaseQuery = (projectUid: string, ref: string) =>
	queryOptions({
		queryKey: ["project", projectUid, "release", ref],
		queryFn: (): Promise<ReleaseShow> =>
			unwrap(service.showRelease({ scope: { cwd: NO_FOLDER, project: projectUid }, ref })),
		// A release that is gone stays gone: say so at once rather than after retries.
		retry: waitsForService,
	});

/** The most hits the search view shows at once. */
export const SEARCH_VIEW_LIMIT = 50;

/**
 * A search of one project (`projectUid`) or of every project (null; with `archived`, the archived ones too: ADR 0013).
 * Every search sits under `["search"]`, so any change refreshes the results on screen (`invalidationsFor`). The
 * previous results stay while the next arrive, so the list never blanks between keystrokes.
 */
export const searchQuery = (
	query: string,
	projectUid: string | null,
	archived = false,
	/** The search view's filters (SHIP-311.2); it also asks for each filter's values among the matches. */
	filters: Pick<
		SearchInput,
		"kind" | "type" | "status" | "label" | "assignee" | "claimed_by"
	> | null = null,
) =>
	queryOptions({
		queryKey: [
			"search",
			projectUid ?? (archived ? "all+archived" : "all"),
			query,
			...(filters === null ? [] : [filters]),
		],
		queryFn: (): Promise<SearchResult> =>
			unwrap(
				service.search({
					...(projectUid === null
						? { scope: { cwd: NO_FOLDER }, all: true, ...(archived ? { archived: true } : {}) }
						: { scope: { cwd: NO_FOLDER, project: projectUid } }),
					query,
					limit: SEARCH_VIEW_LIMIT,
					...(filters === null ? {} : { ...filters, facets: true }),
				}),
			),
		placeholderData: keepPreviousData,
		retry: waitsForService,
	});

/** The agent profiles (`agents.json`), whose names the assignee picker suggests (ADR 0020). */
export const agentsQuery = queryOptions({
	queryKey: ["agents"],
	queryFn: (): Promise<AgentList> => unwrap(service.listAgents()),
	retry: waitsForService,
});

/**
 * The live claims across the registered projects (ADR 0031), for the status bar's "n agents active" outside a project:
 * one read of the runtime store, no issue file, so the projects page still reads a row's issues only near the view.
 * Under its own key, read again on a claim's, an execution's or a project's event (`invalidationsFor`). `unavailable`
 * keeps the `claims.unavailable` warning's message: the empty list then means "not known", not "no one".
 */
export const liveClaimsQuery = queryOptions({
	queryKey: ["live-claims"],
	queryFn: async (): Promise<LiveClaimList & { readonly unavailable: string | null }> => {
		const outcome = await service.listLiveClaims({});
		if (!outcome.ok) throw new ApiError(outcome.error);
		const warning = outcome.warnings.find(({ code }) => code === "claims.unavailable");
		return { ...outcome.value, unavailable: warning?.message ?? null };
	},
	retry: waitsForService,
});

/** How current the index is for every project (read-only); the status bar shows it. */
export const indexStatusQuery = queryOptions({
	queryKey: ["index"],
	queryFn: (): Promise<IndexStatus> => unwrap(service.indexStatus({ scope: { cwd: NO_FOLDER } })),
});

/** How many entries an Activity page reads at a time. */
const ACTIVITY_PAGE = 50;

/**
 * Attributed changes, newest first, a page at a time (SHIP-314.3, ADR 0024): one project's, or every project's when
 * `projectUid` is null, by who made them and their kinds. Under its own key, which every recorded change refreshes
 * (`invalidationsFor`), so the pages already read are read again and new entries appear at the top.
 */
export const activityQuery = (
	projectUid: string | null,
	who: string | undefined,
	kinds: readonly ActivityKind[] | undefined,
) =>
	infiniteQueryOptions({
		queryKey: ["activity", projectUid ?? "all", who ?? "", kinds?.join(",") ?? ""],
		// The warnings stay with the page: a log that can't be read says so (`activity.unavailable`).
		queryFn: async ({
			pageParam,
		}): Promise<ActivityList & { readonly warnings: readonly Diagnostic[] }> => {
			const outcome = await service.listActivity({
				scope: projectUid === null ? { cwd: NO_FOLDER } : { cwd: NO_FOLDER, project: projectUid },
				...(projectUid === null ? { all: true } : {}),
				...(who === undefined ? {} : { actor: who }),
				...(kinds === undefined ? {} : { kind: kinds }),
				limit: ACTIVITY_PAGE,
				...(pageParam === null ? {} : { cursor: pageParam }),
			});
			if (!outcome.ok) throw new ApiError(outcome.error);
			return { ...outcome.value, warnings: outcome.warnings };
		},
		initialPageParam: null as string | null,
		getNextPageParam: (page) => page.next_cursor,
		placeholderData: keepPreviousData,
	});
