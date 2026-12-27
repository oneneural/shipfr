import type { IssueListItem, MilestoneSummary, ProjectListItem } from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Flag, FolderGit2, House, UserRound } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo } from "react";
import { issuesQuery, milestonesQuery, projectQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { EMPTY_LINK, EmptyButtons, EmptyState } from "../components/empty-state.tsx";
import { IssueRow, PLAN_ROWS } from "../components/issue-row.tsx";
import { MachinePath } from "../components/machine-path.tsx";
import { Markdown } from "../components/markdown.tsx";
import { CurrentMark, MilestoneIcon } from "../components/milestone-mark.tsx";
import { MilestoneProgressBar } from "../components/milestone-progress.tsx";
import { Problems } from "../components/problems.tsx";
import { Mounts, Repositories } from "../components/project-setup.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { useIssueRefs } from "../issue-refs.ts";
import { walkOf, walkState } from "../issue-walk.ts";
import { fileName, fullTime, relativeTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed, useNow } from "../lib/hooks.ts";
import { type RowProps, SELECTED_ROW, useListKeys } from "../list-keys.ts";
import { byWork, milestoneRef } from "../milestones.ts";
import { recentProgress, type StatusCounts, statusCounts, statusLinks } from "../overview.ts";
import { issueCountLabel, LOCATION_LABEL, projectName, projectRef, STATE_LABEL } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";

/** A link in the overview's rows and counts: no chrome until hovered or focused. */
const ROW_LINK =
	"outline-none transition-colors duration-100 ease-out hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring";

/**
 * A project's overview (SHIP-282.11, SHIP-299.5): where it is heading and how it is going (its open milestones, its
 * issues' counts by state with blocked and claimed, and its recent progress), then where it lives (the home or its own
 * folder, ADR 0016), the code repositories it binds with this machine's checkout of each, its doc mounts, and its
 * descriptor's text as Markdown. Reads only the project, its milestones and its issue list. Live: every change in the
 * project (a move, a new milestone, a bind) reads them again.
 */
export function ProjectOverview({ project }: { project: ProjectListItem }): ReactElement {
	const name = projectName(project);
	const ref = projectRef(project);
	const query = useQuery(projectQuery(project.uid));
	const slow = useDelayed(query.isPending, 150);
	const detail = query.data;
	const rowOf = useOverviewRows(project.uid);
	const issueRefs = useIssueRefs(detail?.overview ?? "", project.uid);
	const state = STATE_LABEL[project.state];
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader
				trail={[name]}
				title="Overview"
				note={
					<>
						{project.key === null ? null : (
							<span className="font-mono text-muted-foreground text-sm">{project.key}</span>
						)}
						{state === null ? null : <span className="text-destructive text-sm">{state}</span>}
					</>
				}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex max-w-[880px] flex-col gap-8 px-8 pt-6 pb-12">
					<Problems diagnostics={project.diagnostics} />
					{detail?.description == null ? null : (
						<p className="text-[15px] leading-6">{detail.description}</p>
					)}
					<Goals project={project} rowOf={rowOf} />
					<ProjectStatus project={project} rowOf={rowOf} />
					<Section title="Where it lives">
						<dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-6 gap-y-3 text-sm">
							<dt className="text-muted-foreground">Location</dt>
							<dd data-project-location={project.location} className="flex items-center gap-2">
								{project.location === "home" ? (
									<House
										className="size-4 text-muted-foreground"
										strokeWidth={1.5}
										aria-hidden="true"
									/>
								) : (
									<FolderGit2
										className="size-4 text-muted-foreground"
										strokeWidth={1.5}
										aria-hidden="true"
									/>
								)}
								{LOCATION_LABEL[project.location]}
							</dd>
							<dt className="text-muted-foreground">Folder</dt>
							<dd className="break-all font-mono text-[13px]">
								<MachinePath path={project.path} />
							</dd>
							{project.git === null ? null : (
								<>
									<dt className="text-muted-foreground">Branch</dt>
									<dd className="font-mono text-[13px]">
										{project.git.home_branch.replace(/^refs\/heads\//, "")}
									</dd>
								</>
							)}
							<dt className="text-muted-foreground">Issues</dt>
							<dd>
								<Link
									to="/projects/$ref"
									params={{ ref }}
									className="underline-offset-4 hover:underline"
								>
									{issueCountLabel(project.issue_count)}
								</Link>
							</dd>
							<dt className="text-muted-foreground">Added</dt>
							<dd>
								<time dateTime={project.added_at}>{fullTime(project.added_at)}</time>
							</dd>
						</dl>
					</Section>
					{query.isError ? (
						<div role="alert">
							<p className="font-medium">ShipFR couldn't read {name}'s descriptor.</p>
							<p className="text-muted-foreground">{query.error.message}</p>
						</div>
					) : detail === undefined ? (
						slow ? (
							<div className="flex flex-col gap-2" aria-hidden="true">
								<span className="h-3 w-3/4 rounded-sm bg-muted" />
								<span className="h-3 w-1/2 rounded-sm bg-muted" />
							</div>
						) : null
					) : (
						<>
							<Section title="Repositories" count={detail.repositories?.length ?? 0}>
								<Repositories repositories={detail.repositories ?? []} projectRef={ref} />
							</Section>
							<Section title="Doc mounts" count={detail.documentation.length}>
								<Mounts mounts={detail.documentation} project={project} />
							</Section>
							{detail.overview === null || detail.overview.trim() === "" ? null : (
								<Section title="About">
									<Markdown text={detail.overview} issueRefs={issueRefs} />
								</Section>
							)}
							<p className="text-muted-foreground text-xs">
								<span className="font-mono">{detail.descriptor.file}</span>
								{detail.descriptor.revision === null ? null : (
									<>
										{" · "}
										<span className="font-mono" title={detail.descriptor.revision}>
											{detail.descriptor.revision.replace(/^sha256:/, "").slice(0, 12)}
										</span>
									</>
								)}
							</p>
						</>
					)}
				</div>
			</div>
		</div>
	);
}

/** A row's part in the page's keys: a goal's, or an issue's in one part of Recent progress. */
type RowOf = (part: "goal" | ProgressKind, file: string) => RowProps;

/** The keys over the page's two lists, as they stand: the goals, then the issues of Recent progress. */
function useOverviewRows(uid: string): RowOf {
	const goals = useQuery(milestonesQuery(uid)).data?.milestones;
	const issues = useQuery(issuesQuery(uid)).data;
	const keys = useMemo(() => {
		const progress = issues === undefined ? null : recentProgress(issues);
		const part = (kind: ProgressKind, rows: readonly IssueListItem[]): string[] =>
			rows.flatMap((row) => (row.id === null && row.uid === null ? [] : [`${kind} ${row.file}`]));
		return [
			...(goals === undefined ? [] : byWork(goals).open).flatMap((goal) =>
				milestoneRef(goal) === null ? [] : [`goal ${goal.file}`],
			),
			...(progress === null ? [] : part("done", progress.done)),
			...(progress === null ? [] : part("changed", progress.changed)),
		];
	}, [goals, issues]);
	const list = useListKeys({ page: `overview ${uid}`, keys });
	return (part, file) => list.row(`${part} ${file}`);
}

function Section({
	title,
	count,
	children,
}: {
	title: string;
	count?: number;
	children: ReactNode;
}): ReactElement {
	const id = `overview-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
	return (
		<section aria-labelledby={id} data-overview-section={id} className="flex flex-col gap-3">
			<h2 id={id} className="flex items-center gap-2 border-b pb-2 font-semibold text-sm">
				{title}
				{count === undefined ? null : (
					<span className="font-normal text-muted-foreground tabular-nums">{count}</span>
				)}
			</h2>
			{children}
		</section>
	);
}

/** What a section shows while its read is out: nothing for the first 150 ms, then two quiet lines. */
function Waiting({ pending }: { pending: boolean }): ReactElement | null {
	const slow = useDelayed(pending, 150);
	if (!slow) return null;
	return (
		<div className="flex flex-col gap-2" aria-hidden="true">
			<span className="h-3 w-3/4 rounded-sm bg-muted" />
			<span className="h-3 w-1/2 rounded-sm bg-muted" />
		</div>
	);
}

function Failed({ what, message }: { what: string; message: string }): ReactElement {
	return (
		<div role="alert" className="text-sm">
			<p className="font-medium">ShipFR couldn't read {what}.</p>
			<p className="text-muted-foreground">{message}</p>
		</div>
	);
}

/**
 * Goals (SHIP-299.5): the project's milestones not marked done, in order, each with its progress and due date and
 * opening its page; or, plainly, that there are none, with the command that makes one.
 */
function Goals({ project, rowOf }: { project: ProjectListItem; rowOf: RowOf }): ReactElement {
	const ref = projectRef(project);
	const list = useQuery(milestonesQuery(project.uid));
	const milestones = list.data?.milestones;
	const work = milestones === undefined ? undefined : byWork(milestones);
	const goals = work?.open;
	return (
		<Section title="Goals" {...(goals === undefined ? {} : { count: goals.length })}>
			{list.isError ? (
				<Failed what="the milestones" message={list.error.message} />
			) : milestones === undefined || goals === undefined ? (
				<Waiting pending={list.isPending} />
			) : goals.length === 0 ? (
				<EmptyState
					name="overview-goals"
					data-goals-empty=""
					variant="section"
					title={milestones.length === 0 ? "No milestones yet" : "No open milestones"}
					sentence={
						milestones.length === 0
							? "A milestone groups issues toward one outcome and shows how far they are."
							: `All ${milestones.length} are marked done; a new one shows here.`
					}
				>
					<CopyCommand
						command={`shipfr milestone create --title "First release" --project ${ref}`}
					/>
				</EmptyState>
			) : (
				<ul data-goals="" className="flex flex-col">
					{goals.map((goal) => (
						<li key={goal.file} className="border-b border-border/60 last:border-b-0">
							<GoalRow
								goal={goal}
								projectRef={ref}
								current={goal === work?.current}
								keys={rowOf("goal", goal.file)}
							/>
						</li>
					))}
				</ul>
			)}
		</Section>
	);
}

const GOAL_GRID =
	"grid h-10 grid-cols-[16px_48px_minmax(0,1fr)_168px_112px] items-center gap-x-3 px-2 text-sm max-lg:grid-cols-[16px_48px_minmax(0,1fr)_120px]";

function GoalRow({
	goal,
	projectRef: ref,
	current,
	keys,
}: {
	goal: MilestoneSummary;
	projectRef: string;
	/** The first open one in the project's order: the one being worked. */
	current: boolean;
	keys: RowProps;
}): ReactElement {
	const target = milestoneRef(goal);
	const troubled = goal.diagnostics.some((d) => d.severity !== "note");
	const cells = (
		<>
			<MilestoneIcon status={goal.status} current={current} />
			<span className="truncate font-mono text-muted-foreground text-xs">{goal.id ?? "-"}</span>
			<span className="flex min-w-0 items-center gap-2">
				<span
					className={cn(
						"truncate",
						goal.title === null && "text-muted-foreground",
						current && "font-medium",
					)}
				>
					{goal.title ?? fileName(goal.file)}
				</span>
				{current ? <CurrentMark /> : null}
				{troubled ? (
					<span
						className="flex shrink-0 items-center text-status-progress"
						title={goal.diagnostics.map((d) => d.message).join("\n")}
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						<span className="sr-only">Has problems</span>
					</span>
				) : null}
			</span>
			<MilestoneProgressBar progress={goal.progress} />
			<span
				data-goal-due={goal.due ?? ""}
				className="whitespace-nowrap text-right font-mono text-muted-foreground text-xs tabular-nums max-lg:hidden"
			>
				{goal.due === null ? "No due date" : `Due ${goal.due}`}
			</span>
		</>
	);
	if (target === null) {
		return (
			<div data-goal="" className={GOAL_GRID}>
				{cells}
			</div>
		);
	}
	return (
		<Link
			to="/projects/$ref/milestones/$milestone"
			params={{ ref, milestone: target }}
			data-goal={target}
			{...keys}
			className={cn(GOAL_GRID, ROW_LINK, "rounded-sm", SELECTED_ROW)}
		>
			{cells}
		</Link>
	);
}

/**
 * Status and Recent progress (SHIP-299.5), from the project's issue list: the count in each state, blocked and claimed,
 * each opening the list filtered to it; then the issues done last and the other latest changes, each opening its issue.
 */
function ProjectStatus({
	project,
	rowOf,
}: {
	project: ProjectListItem;
	rowOf: RowOf;
}): ReactElement {
	const ref = projectRef(project);
	const list = useQuery(issuesQuery(project.uid));
	const now = useNow(30_000);
	const data = list.data;
	const failed = list.isError ? <Failed what="the issues" message={list.error.message} /> : null;
	if (data === undefined) {
		return (
			<>
				<Section title="Status">{failed ?? <Waiting pending={list.isPending} />}</Section>
				<Section title="Recent progress">{failed ?? <Waiting pending={list.isPending} />}</Section>
			</>
		);
	}
	const counts = statusCounts(data, now);
	const progress = recentProgress(data);
	return (
		<StatesContext.Provider value={viewStates(data.states)}>
			<Section title="Status" count={counts.total}>
				<StatusCountLinks counts={counts} projectRef={ref} />
			</Section>
			<Section title="Recent progress">
				{progress.doneTotal + progress.changedTotal === 0 ? (
					<EmptyState
						name="overview-progress"
						data-progress-empty=""
						variant="section"
						title="No issues yet"
						sentence="Each issue moved to Done, and every other change, shows here as it happens."
					>
						<EmptyButtons>
							<Link to="/projects/$ref" params={{ ref }} className={EMPTY_LINK}>
								Go to Issues
							</Link>
						</EmptyButtons>
					</EmptyState>
				) : (
					<div className="flex flex-col gap-4">
						<ProgressList
							kind="done"
							title="Done lately"
							issues={progress.done}
							more={progress.doneTotal - progress.done.length}
							empty="Nothing is done yet."
							rowOf={rowOf}
							projectRef={ref}
							now={now}
						/>
						<ProgressList
							kind="changed"
							title="Other changes"
							issues={progress.changed}
							more={progress.changedTotal - progress.changed.length}
							empty="No other changes."
							rowOf={rowOf}
							projectRef={ref}
							now={now}
						/>
					</div>
				)}
			</Section>
		</StatesContext.Provider>
	);
}

/** The counts as links: each state in workflow order, then blocked and claimed; unreadable statuses only as words. */
function StatusCountLinks({
	counts,
	projectRef: ref,
}: {
	counts: StatusCounts;
	projectRef: string;
}): ReactElement {
	const link = cn(ROW_LINK, "flex h-8 items-center gap-2 rounded-md px-2 text-sm");
	const number = (n: number) => (
		<span data-count="" className="font-medium tabular-nums">
			{n}
		</span>
	);
	return (
		<div className="flex flex-col gap-2">
			<ul data-status-counts="" className="-mx-2 flex flex-wrap items-center gap-x-2 gap-y-1">
				{counts.states.map((state) => {
					const to = statusLinks.state(state.slug);
					return (
						<li key={state.slug}>
							<Link
								to={to.to}
								params={{ ref }}
								search={to.search}
								data-status-count={state.slug}
								className={cn(link, state.count === 0 && "text-muted-foreground")}
							>
								<StatusIcon status={state.slug} />
								<span className={cn(state.count > 0 && "text-muted-foreground")}>
									{state.label}
								</span>
								{number(state.count)}
							</Link>
						</li>
					);
				})}
				<li aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
				<li>
					<Link
						to={statusLinks.blocked.to}
						params={{ ref }}
						search={statusLinks.blocked.search}
						data-status-count="blocked"
						className={cn(link, counts.blocked === 0 && "text-muted-foreground")}
					>
						<Flag
							className={cn(
								"size-4",
								counts.blocked > 0 ? "text-destructive" : "text-muted-foreground",
							)}
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<span className={cn(counts.blocked > 0 && "text-muted-foreground")}>Blocked</span>
						{number(counts.blocked)}
					</Link>
				</li>
				<li>
					<Link
						to={statusLinks.claimed.to}
						params={{ ref }}
						search={statusLinks.claimed.search}
						data-status-count="claimed"
						className={cn(link, counts.claimed === 0 && "text-muted-foreground")}
					>
						<UserRound
							className="size-4 text-muted-foreground"
							strokeWidth={1.5}
							aria-hidden="true"
						/>
						<span className={cn(counts.claimed > 0 && "text-muted-foreground")}>Claimed</span>
						{number(counts.claimed)}
					</Link>
				</li>
			</ul>
			{counts.unreadable === 0 ? null : (
				<p
					data-status-unreadable=""
					className="flex items-center gap-1.5 text-status-progress text-xs"
				>
					<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
					{counts.unreadable === 1
						? "1 issue has a status ShipFR can't read; the list shows it under every state."
						: `${counts.unreadable} issues have a status ShipFR can't read; the list shows them under every state.`}
				</p>
			)}
		</div>
	);
}

type ProgressKind = "done" | "changed";

/** One part of Recent progress: its issues newest first, each opening its issue, and how many more there are. */
function ProgressList({
	kind,
	title,
	issues,
	more,
	empty,
	rowOf,
	projectRef: ref,
	now,
}: {
	kind: ProgressKind;
	title: string;
	issues: readonly IssueListItem[];
	more: number;
	empty: string;
	rowOf: RowOf;
	projectRef: string;
	now: number;
}): ReactElement {
	const id = `overview-progress-${kind}`;
	const walk = walkOf(ref, issues);
	return (
		<div data-progress={kind} className="flex flex-col gap-1">
			<h3 id={id} className="font-medium text-muted-foreground text-xs">
				{title}
			</h3>
			{issues.length === 0 ? (
				<p className="text-muted-foreground text-sm">{empty}</p>
			) : (
				<ul aria-labelledby={id} className={PLAN_ROWS}>
					{issues.map((issue) => {
						const target = issue.id ?? issue.uid;
						const keys = rowOf(kind, issue.file);
						return (
							<li key={issue.uid ?? issue.file}>
								<IssueRow
									columns="changes"
									selected={keys["data-selected"] !== undefined}
									link={
										target === null ? (
											<div />
										) : (
											<Link
												to="/projects/$ref/issues/$issue"
												params={{ ref, issue: target }}
												state={walkState(walk)}
												data-progress-row={target}
												{...keys}
											/>
										)
									}
									icon={<StatusIcon status={issue.status} blocked={issue.blocked} />}
									id={issue.id}
									title={issue.title ?? fileName(issue.file)}
									untitled={issue.title === null}
									priority={issue.priority}
									time={{ at: issue.updated_at, text: relativeTime(issue.updated_at, now) }}
								/>
							</li>
						);
					})}
				</ul>
			)}
			{more <= 0 ? null : (
				<p className="text-muted-foreground text-xs">
					{more} more {kind === "done" ? "done" : "changed"} before these
				</p>
			)}
		</div>
	);
}
