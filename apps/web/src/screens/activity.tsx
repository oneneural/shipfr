import type { ActivityEntry, ProjectListItem, WorkflowState } from "@shipfr/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	AlertTriangle,
	ArrowRight,
	ClipboardCheck,
	FileCheck,
	FileText,
	Folder,
	GitBranch,
	Hand,
	type LucideIcon,
	MessageSquare,
	Pencil,
	Play,
	Plus,
} from "lucide-react";
import { type ReactElement, type ReactNode, useId, useMemo } from "react";
import {
	ACTIVITY_GROUPS,
	type ActivityGroup,
	type ActivityParams,
	byDay,
	keptText,
	kindsOf,
	namesIn,
	whatOf,
	whoOf,
} from "../activity.ts";
import { activityQuery, agentsQuery, projectsQuery } from "../api.ts";
import { EMPTY_LINK, EmptyButtons, EmptyState } from "../components/empty-state.tsx";
import { Button } from "../components/ui/button.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { fullTime, relativeTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed, useNow } from "../lib/hooks.ts";
import { HOLDS_SELECTED, type RowProps, useListKeys } from "../list-keys.ts";
import { projectName, projectRef } from "../state.ts";
import { useAcrossProjects } from "../workspace-reads.ts";

/**
 * `/activity` and `/projects/$ref/activity` (SHIP-314.3, ADR 0024): what changed and who changed it, newest first,
 * grouped by day, from the activity log in the data folder. Filters by project (the page itself), person or agent and
 * kind, all in the URL; older entries a page at a time. Live: every recorded change reads the pages again, so a new
 * entry appears at the top. Read-only.
 */
export function ActivityView({
	project,
	params,
}: {
	project: ProjectListItem | null;
	params: ActivityParams;
}): ReactElement | null {
	const projects = useQuery(projectsQuery).data?.projects;
	const navigate = useNavigate();
	const across = useAcrossProjects();
	const profiles = useQuery(agentsQuery).data?.agents;
	const now = useNow(60_000);
	const query = useInfiniteQuery(
		activityQuery(project?.uid ?? null, params.who, kindsOf(params.kind)),
	);
	const loading = useDelayed(query.isPending, 150);
	const entries = useMemo(
		() => query.data?.pages.flatMap((page) => page.entries) ?? [],
		[query.data],
	);
	const statesBy = useMemo(() => {
		const map = new Map<string, readonly WorkflowState[]>();
		for (const { project: each, list } of across.lists) map.set(each.uid, list.states);
		return map;
	}, [across.lists]);
	const byUid = useMemo(() => new Map(projects?.map((each) => [each.uid, each])), [projects]);
	const names = useMemo(
		() =>
			[...new Set([...namesIn(entries), ...(profiles ?? []).map((profile) => profile.name)])].sort(
				(a, b) => a.localeCompare(b),
			),
		[entries, profiles],
	);
	const list = useListKeys({
		page: `activity ${project?.uid ?? ""}`,
		keys: entries
			.filter((entry) => opens(entry, byUid.get(entry.project.uid) ?? null, project === null))
			.map((entry) => entry.cursor),
		shownBy: JSON.stringify([params.who, params.kind]),
	});
	if (projects === undefined) return null;
	const first = query.data?.pages[0];
	const warnings = first?.warnings ?? [];
	const filtered = params.who !== undefined || params.kind !== undefined;
	// The filters are the URL's: clearing them keeps the page's project.
	const clearFilters = (): Promise<void> =>
		project === null
			? navigate({ to: "/activity", search: {} })
			: navigate({
					to: "/projects/$ref/activity",
					params: { ref: projectRef(project) },
					search: {},
				});

	return (
		<>
			<ViewHeader
				trail={[project === null ? "Workspace" : projectName(project)]}
				title={<span data-view-title="">Activity</span>}
			>
				<Filters project={project} projects={projects} params={params} names={names} />
			</ViewHeader>
			<div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-8" data-activity-view="">
				<p className="text-muted-foreground text-sm" data-activity-kept="">
					{first === undefined ? "Reading the activity…" : keptText(first.retention)}
				</p>
				{warnings.length === 0 ? null : (
					<div
						role="note"
						data-activity-unavailable=""
						className="mt-4 flex items-start gap-2 rounded-md border border-destructive/40 px-3 py-2 text-sm"
					>
						<AlertTriangle
							className="mt-0.5 size-4 shrink-0 text-destructive"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<p>{warnings.map((warning) => warning.message).join(" ")}</p>
					</div>
				)}
				{query.isError ? (
					<p role="alert" className="mt-6 text-sm">
						The activity can't be read: {query.error.message}
					</p>
				) : query.isPending ? (
					loading ? (
						<Skeleton />
					) : null
				) : entries.length === 0 ? (
					<div className="mt-6">
						{filtered ? (
							<EmptyState
								name="activity-filtered"
								data-activity-empty=""
								variant="section"
								title="No activity matches these filters"
								sentence="Clear them to see every change."
							>
								<EmptyButtons>
									<Button
										variant="outline"
										size="sm"
										data-activity-empty-clear=""
										onClick={() => void clearFilters()}
									>
										Clear filters
									</Button>
								</EmptyButtons>
							</EmptyState>
						) : (
							<EmptyState
								name="activity"
								data-activity-empty=""
								variant="section"
								title={`Nothing has changed${project === null ? "" : ` in ${projectRef(project)}`} yet`}
								sentence="Changes made here, in the terminal or by an agent over MCP show up as they happen."
							>
								{project === null ? (
									<Link to="/projects" className={EMPTY_LINK}>
										Go to Projects
									</Link>
								) : (
									<Link
										to="/projects/$ref"
										params={{ ref: projectRef(project) }}
										className={EMPTY_LINK}
									>
										Go to Issues
									</Link>
								)}
							</EmptyState>
						)}
					</div>
				) : (
					<Days
						entries={entries}
						now={Math.max(now, across.now)}
						byUid={byUid}
						showProject={project === null}
						statesBy={statesBy}
						rowOf={list.row}
					/>
				)}
				{query.hasNextPage ? (
					<button
						type="button"
						data-activity-more=""
						disabled={query.isFetchingNextPage}
						onClick={() => void query.fetchNextPage()}
						className="mt-4 h-7 rounded-sm border px-2.5 text-sm outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid disabled:opacity-50"
					>
						{query.isFetchingNextPage ? "Reading…" : "Show older activity"}
					</button>
				) : null}
			</div>
		</>
	);
}

const CONTROL =
	"h-7 rounded-sm border border-field bg-background px-2 text-sm outline-none focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid";

/** The project (which page), the person or agent, and the kind; the last two are the URL's search values. */
function Filters({
	project,
	projects,
	params,
	names,
}: {
	project: ProjectListItem | null;
	projects: readonly ProjectListItem[];
	params: ActivityParams;
	names: readonly string[];
}): ReactElement {
	const navigate = useNavigate();
	const listId = useId();
	const set = (next: {
		readonly who?: string | undefined;
		readonly kind?: ActivityGroup | undefined;
	}): void => {
		const search = {
			...(next.who === undefined ? {} : { who: next.who }),
			...(next.kind === undefined ? {} : { kind: next.kind }),
		};
		void (project === null
			? navigate({ to: "/activity", search, replace: true })
			: navigate({
					to: "/projects/$ref/activity",
					params: { ref: projectRef(project) },
					search,
					replace: true,
				}));
	};
	return (
		<div className="flex flex-wrap items-center gap-2" data-activity-filters="">
			<label className="flex items-center gap-1.5 text-muted-foreground text-sm">
				<span className="sr-only @min-[640px]/header:not-sr-only">Project</span>
				<select
					data-activity-project=""
					className={cn(CONTROL, "max-w-44")}
					value={project === null ? "" : project.uid}
					onChange={(event) => {
						const chosen = projects.find((each) => each.uid === event.target.value);
						const search = {
							...(params.who === undefined ? {} : { who: params.who }),
							...(params.kind === undefined ? {} : { kind: params.kind }),
						};
						void (chosen === undefined
							? navigate({ to: "/activity", search })
							: navigate({
									to: "/projects/$ref/activity",
									params: { ref: projectRef(chosen) },
									search,
								}));
					}}
				>
					<option value="">Every project</option>
					{projects.map((each) => (
						<option key={each.uid} value={each.uid}>
							{each.key === null ? projectName(each) : `${each.key}  ${projectName(each)}`}
						</option>
					))}
				</select>
			</label>
			<label className="flex items-center gap-1.5 text-muted-foreground text-sm">
				<span className="sr-only @min-[640px]/header:not-sr-only">Who</span>
				<input
					data-activity-who=""
					className={cn(CONTROL, "w-40")}
					list={listId}
					placeholder="Person or agent"
					defaultValue={params.who ?? ""}
					key={params.who ?? ""}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							const value = event.currentTarget.value.trim();
							set({ ...params, who: value === "" ? undefined : value });
						}
					}}
					onBlur={(event) => {
						const value = event.currentTarget.value.trim();
						if (value !== (params.who ?? "")) {
							set({ ...params, who: value === "" ? undefined : value });
						}
					}}
				/>
				<datalist id={listId}>
					{names.map((name) => (
						<option key={name} value={name} />
					))}
				</datalist>
			</label>
			<label className="flex items-center gap-1.5 text-muted-foreground text-sm">
				<span className="sr-only @min-[640px]/header:not-sr-only">Kind</span>
				<select
					data-activity-kind-filter=""
					className={CONTROL}
					value={params.kind ?? ""}
					onChange={(event) =>
						set({
							...params,
							kind: event.target.value === "" ? undefined : (event.target.value as ActivityGroup),
						})
					}
				>
					<option value="">Every kind</option>
					{ACTIVITY_GROUPS.map((each) => (
						<option key={each.group} value={each.group}>
							{each.label}
						</option>
					))}
				</select>
			</label>
			{params.who === undefined && params.kind === undefined ? null : (
				<button
					type="button"
					data-activity-clear=""
					onClick={() => set({})}
					className="h-7 rounded-sm px-2 text-muted-foreground text-sm outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid"
				>
					Clear
				</button>
			)}
		</div>
	);
}

function Days({
	entries,
	now,
	byUid,
	showProject,
	statesBy,
	rowOf,
}: {
	entries: readonly ActivityEntry[];
	now: number;
	byUid: ReadonlyMap<string, ProjectListItem>;
	showProject: boolean;
	statesBy: ReadonlyMap<string, readonly WorkflowState[]>;
	rowOf: (cursor: string) => RowProps;
}): ReactElement {
	return (
		<div className="mt-2">
			{byDay(entries, now).map(({ day, label, entries: those }) => (
				<section key={day} aria-label={label} className="mt-4">
					<h2 className="font-medium text-muted-foreground text-xs" data-activity-day="">
						{label}
					</h2>
					<ul className="-mx-2 mt-1 border-t text-sm">
						{those.map((entry) => (
							<Line
								key={entry.cursor}
								entry={entry}
								now={now}
								project={byUid.get(entry.project.uid) ?? null}
								showProject={showProject}
								states={statesBy.get(entry.project.uid)}
								keys={rowOf(entry.cursor)}
							/>
						))}
					</ul>
				</section>
			))}
		</div>
	);
}

const ICONS: Readonly<Record<ActivityGroup, LucideIcon>> = {
	created: Plus,
	edited: Pencil,
	moved: ArrowRight,
	claims: Hand,
	comments: MessageSquare,
	git: GitBranch,
	reviews: ClipboardCheck,
	evidence: FileCheck,
	documents: FileText,
	executions: Play,
	projects: Folder,
};

function groupOf(entry: ActivityEntry): ActivityGroup {
	return ACTIVITY_GROUPS.find((each) => each.kinds.includes(entry.kind))?.group ?? "edited";
}

const LINK =
	"rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 focus-visible:outline-solid";

function Line({
	entry,
	now,
	project,
	showProject,
	states,
	keys,
}: {
	entry: ActivityEntry;
	now: number;
	project: ProjectListItem | null;
	showProject: boolean;
	states: readonly WorkflowState[] | undefined;
	keys: RowProps;
}): ReactElement {
	const who = whoOf(entry);
	const what = whatOf(entry, states);
	const group = groupOf(entry);
	const Icon = ICONS[group];
	const ref = project === null ? (entry.project.key ?? entry.project.uid) : projectRef(project);
	return (
		<li
			data-activity-entry={entry.cursor}
			data-activity-kind={entry.kind}
			className={cn("flex items-start gap-3 border-b px-2 py-2.5", HOLDS_SELECTED)}
		>
			<Icon
				className="mt-0.5 size-4 shrink-0 text-muted-foreground"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			<p className="min-w-0 flex-1 leading-5">
				<span
					data-activity-actor=""
					className={cn("font-medium", who.outside ? "text-muted-foreground" : "font-mono")}
				>
					{who.name}
				</span>
				{who.agent === null ? null : <span className="text-muted-foreground"> ({who.agent})</span>}{" "}
				<span className="text-muted-foreground">{what.verb}</span>{" "}
				{showProject && entry.issue === null && entry.document === null ? (
					<ProjectLink project={project} entry={entry} keys={keys} />
				) : null}
				<Item entry={entry} refName={ref} showProject={showProject} project={project} keys={keys} />
				{what.after === null ? null : (
					<>
						{" "}
						<span className="text-muted-foreground" data-activity-after="">
							{entry.execution !== null && project !== null ? (
								<Link
									to="/projects/$ref/executions/$execution"
									params={{ ref, execution: entry.execution.id }}
									className="underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-solid"
								>
									{what.after}
								</Link>
							) : (
								what.after
							)}
						</span>
					</>
				)}
				{entry.via === null ? null : (
					<span className="text-muted-foreground" data-activity-via="">
						{" "}
						via {entry.via}
					</span>
				)}
				{/* A write that added a secret because it said so (ADR 0033). */}
				{entry.allow_secret ? (
					<span className="text-muted-foreground" data-activity-secret="">
						{" "}
						(secret allowed)
					</span>
				) : null}
			</p>
			<span
				className="shrink-0 text-muted-foreground text-xs tabular-nums"
				title={fullTime(entry.at)}
				data-activity-at={entry.at}
			>
				{relativeTime(entry.at, now)}
			</span>
		</li>
	);
}

/** Whether an entry links to what it is about (`Item`, `ProjectLink`): one that doesn't is passed over by the keys. */
function opens(
	entry: ActivityEntry,
	project: ProjectListItem | null,
	showProject: boolean,
): boolean {
	if (project === null) return false;
	if (entry.document !== null) return true;
	if (entry.issue === null) return showProject;
	return entry.kind !== "issue.deleted" && (entry.issue.id ?? entry.issue.uid ?? "") !== "";
}

/** The project an entry names, on the workspace page, for a project change. */
function ProjectLink({
	project,
	entry,
	keys,
}: {
	project: ProjectListItem | null;
	entry: ActivityEntry;
	keys: RowProps;
}): ReactNode {
	const name = project === null ? (entry.project.key ?? entry.project.uid) : projectName(project);
	if (project === null) return <span className="font-medium">{name}</span>;
	return (
		<Link
			to="/projects/$ref/overview"
			params={{ ref: projectRef(project) }}
			{...keys}
			className={LINK}
		>
			{name}
		</Link>
	);
}

/** The issue or document an entry is about, linked to its page; a deleted issue or a gone project, as text. */
function Item({
	entry,
	refName,
	showProject,
	project,
	keys,
}: {
	entry: ActivityEntry;
	refName: string;
	showProject: boolean;
	project: ProjectListItem | null;
	keys: RowProps;
}): ReactNode {
	const prefix = showProject ? (
		<span className="font-mono text-muted-foreground text-xs">{entry.project.key ?? ""} </span>
	) : null;
	if (entry.document !== null) {
		const path = entry.document.path;
		return (
			<>
				{prefix}
				{project === null ? (
					<span className="font-medium font-mono">{path}</span>
				) : (
					<Link
						to="/projects/$ref/docs/$"
						params={{ ref: refName, _splat: path }}
						data-activity-item=""
						{...keys}
						className={cn(LINK, "font-mono")}
					>
						{path}
					</Link>
				)}
			</>
		);
	}
	if (entry.issue === null) return null;
	const id = entry.issue.id ?? entry.issue.uid ?? "";
	const label = (
		<>
			<span className="font-mono text-muted-foreground">{entry.issue.id ?? ""}</span>
			{entry.issue.title === null ? null : (
				<span>
					{entry.issue.id === null ? "" : " "}
					{entry.issue.title}
				</span>
			)}
		</>
	);
	if (!opens(entry, project, showProject)) {
		return (
			<>
				{prefix}
				<span className="font-medium">{label}</span>
			</>
		);
	}
	return (
		<>
			{prefix}
			<Link
				to="/projects/$ref/issues/$issue"
				params={{ ref: refName, issue: id }}
				data-activity-item=""
				{...keys}
				className={LINK}
			>
				{label}
			</Link>
		</>
	);
}

function Skeleton(): ReactElement {
	return (
		<div
			className="mt-4 flex flex-col gap-3 border-t pt-3"
			aria-hidden="true"
			data-activity-loading=""
		>
			{[0, 1, 2].map((n) => (
				<div key={n} className="flex gap-4">
					<span className="h-3 w-20 rounded-sm bg-muted" />
					<span className="h-3 w-1/2 rounded-sm bg-muted" />
				</div>
			))}
		</div>
	);
}
