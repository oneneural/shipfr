import type {
	IssueSummary,
	MilestoneDetail,
	MilestoneProgress,
	MilestoneStatus,
	MilestoneSummary,
	ProjectSummary,
} from "@shipfr/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Flag } from "lucide-react";
import { type ReactElement, useEffect, useMemo } from "react";
import { milestoneQuery, milestonesQuery } from "../api.ts";
import { CopyCommand } from "../components/copy-command.tsx";
import { Markdown } from "../components/markdown.tsx";
import { PriorityIcon } from "../components/priority-icon.tsx";
import { Problems } from "../components/problems.tsx";
import { StatusIcon } from "../components/status-icon.tsx";
import { ViewHeader } from "../components/view-header.tsx";
import { useIssueRefs } from "../issue-refs.ts";
import { fileName, fullTime, groupIssues } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useDelayed } from "../lib/hooks.ts";
import {
	doneWithOpen,
	milestonePercent,
	milestoneProgressText,
	milestoneRef,
} from "../milestones.ts";
import { ApiError, projectName, projectRef } from "../state.ts";
import { StatesContext, viewStates } from "../statuses.ts";

/** The page's title in the browser while a milestone is open, and once it closes. */
const APP_TITLE = "ShipFR";

/**
 * A project's milestones (ADR 0017, SHIP-282.11): each with its status, progress and due date, opening its page; or,
 * with `milestone`, that one with its issues by state. Live: an issue change moves the progress, and a milestone file
 * changed by ShipFR or outside it (`project.edited` with `fields: ["milestones"]`) reads them again.
 */
export function ProjectMilestones({
	project,
	milestone,
}: {
	project: ProjectSummary;
	/** The milestone the URL names; null on `/projects/$ref/milestones`. */
	milestone: string | null;
}): ReactElement {
	return milestone === null ? (
		<MilestoneList project={project} />
	) : (
		<MilestonePage key={milestone} project={project} milestoneRef={milestone} />
	);
}

const GRID =
	"grid grid-cols-[16px_48px_minmax(0,1fr)_168px_64px_96px] items-center gap-x-3 px-6 max-lg:grid-cols-[16px_48px_minmax(0,1fr)_120px_64px]";

function MilestoneList({ project }: { project: ProjectSummary }): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const list = useQuery(milestonesQuery(project.uid));
	const slow = useDelayed(list.isPending, 150);
	const milestones = list.data?.milestones;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ViewHeader trail={[name, "Milestones"]} title="Milestones">
				{milestones === undefined ? null : (
					<span className="text-muted-foreground text-sm tabular-nums">{milestones.length}</span>
				)}
			</ViewHeader>
			{list.isError ? (
				<div role="alert" className="px-6 py-6">
					<p className="font-medium">ShipFR couldn't list the milestones of {name}.</p>
					<p className="text-muted-foreground">{list.error.message}</p>
				</div>
			) : milestones === undefined ? (
				slow ? (
					<RowsSkeleton />
				) : null
			) : milestones.length === 0 ? (
				<div className="flex max-w-xl flex-col gap-3 px-6 py-6">
					<p>
						{name} has no milestones yet. A milestone groups issues toward one outcome, and shows
						how far they are.
					</p>
					<CopyCommand command={'shipfr milestone create --title "First release"'} />
				</div>
			) : (
				<div data-milestone-list="" className="min-h-0 flex-1 overflow-y-auto pb-4">
					<div
						className={cn(
							GRID,
							"sticky top-0 z-10 h-8 border-b bg-background text-muted-foreground text-xs",
						)}
						aria-hidden="true"
					>
						<span />
						<span>ID</span>
						<span>Title</span>
						<span>Progress</span>
						<span>Status</span>
						<span className="text-right max-lg:hidden">Due</span>
					</div>
					<ul>
						{milestones.map((milestone) => (
							<li key={milestone.file}>
								<MilestoneRow milestone={milestone} project={ref} />
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}

function MilestoneRow({
	milestone,
	project,
}: {
	milestone: MilestoneSummary;
	project: string;
}): ReactElement {
	const target = milestoneRef(milestone);
	const troubled = milestone.diagnostics.some((d) => d.severity !== "note");
	const cells = (
		<>
			<MilestoneIcon status={milestone.status} />
			<span className="truncate font-mono text-muted-foreground text-xs">
				{milestone.id ?? "-"}
			</span>
			<span className="flex min-w-0 items-center gap-2">
				<span className={cn("truncate", milestone.title === null && "text-muted-foreground")}>
					{milestone.title ?? fileName(milestone.file)}
				</span>
				{troubled ? (
					<span
						className="flex shrink-0 items-center text-status-progress"
						title={milestone.diagnostics.map((d) => d.message).join("\n")}
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						<span className="sr-only">Has problems</span>
					</span>
				) : null}
			</span>
			<ProgressBar progress={milestone.progress} />
			<StatusText status={milestone.status} />
			<span className="text-right font-mono text-muted-foreground text-xs tabular-nums max-lg:hidden">
				{milestone.due ?? ""}
			</span>
		</>
	);
	const row =
		"h-10 border-b border-border/60 text-sm transition-colors duration-100 ease-out animate-in fade-in [animation-duration:150ms]";
	if (target === null) {
		return <div className={cn(GRID, row)}>{cells}</div>;
	}
	return (
		<Link
			to="/projects/$ref/milestones/$milestone"
			params={{ ref: project, milestone: target }}
			data-milestone-row={target}
			className={cn(
				GRID,
				row,
				"outline-none hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
			)}
		>
			{cells}
		</Link>
	);
}

/** A flag, in the done colour once the milestone is marked done. */
function MilestoneIcon({ status }: { status: MilestoneStatus | null }): ReactElement {
	return (
		<Flag
			className={cn("size-4", status === "done" ? "text-status-done" : "text-muted-foreground")}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

function StatusText({ status }: { status: MilestoneStatus | null }): ReactElement {
	return (
		<span
			data-milestone-status={status ?? ""}
			className={cn("text-xs", status === "done" ? "text-status-done" : "text-muted-foreground")}
		>
			{status === "done" ? "Done" : status === "open" ? "Open" : "No status"}
		</span>
	);
}

/** How far a milestone's issues are: a thin bar of the done share, then `done/total`; the counts in words on hover. */
function ProgressBar({
	progress,
	className,
}: {
	progress: MilestoneProgress;
	className?: string;
}): ReactElement {
	const percent = milestonePercent(progress);
	const complete = progress.total > 0 && progress.done === progress.total;
	const label = milestoneProgressText(progress);
	return (
		<span
			data-milestone-progress={`${progress.done}/${progress.total}`}
			className={cn("flex min-w-0 items-center gap-2", className)}
			title={label}
		>
			<span
				className="relative h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-muted"
				aria-hidden="true"
			>
				<span
					className={cn(
						"absolute inset-y-0 left-0 rounded-full",
						complete ? "bg-status-done" : "bg-primary",
						PERCENT_WIDTH[Math.round(percent / 5)],
					)}
				/>
			</span>
			<span className="sr-only">{label}</span>
			<span
				className="w-16 shrink-0 text-right font-mono text-muted-foreground text-xs tabular-nums"
				aria-hidden="true"
			>
				{progress.done}/{progress.total}
			</span>
		</span>
	);
}

/**
 * The bar's width in steps of 5 %, as classes: the page's CSP allows no inline styles (Base UI's CSP mode), so a
 * width can't be set from a number at run time.
 */
const PERCENT_WIDTH: readonly string[] = [
	"w-0",
	"w-[5%]",
	"w-[10%]",
	"w-[15%]",
	"w-[20%]",
	"w-[25%]",
	"w-[30%]",
	"w-[35%]",
	"w-[40%]",
	"w-[45%]",
	"w-[50%]",
	"w-[55%]",
	"w-[60%]",
	"w-[65%]",
	"w-[70%]",
	"w-[75%]",
	"w-[80%]",
	"w-[85%]",
	"w-[90%]",
	"w-[95%]",
	"w-full",
];

function RowsSkeleton(): ReactElement {
	return (
		<div className="flex flex-col gap-px px-6 pt-10" aria-hidden="true">
			{["a", "b", "c"].map((key) => (
				<div key={key} className="flex h-10 items-center gap-3">
					<span className="size-3.5 rounded-full bg-muted" />
					<span className="h-3 w-10 rounded-sm bg-muted" />
					<span className="h-3 flex-1 rounded-sm bg-muted motion-safe:animate-pulse" />
				</div>
			))}
		</div>
	);
}

/**
 * One milestone: its title, status, due date and progress (with the open count when it was marked done with open
 * issues), its body as Markdown, then its issues by state in workflow order, each opening its page. One that is gone
 * says so.
 */
function MilestonePage({
	project,
	milestoneRef: wanted,
}: {
	project: ProjectSummary;
	milestoneRef: string;
}): ReactElement {
	const ref = projectRef(project);
	const name = projectName(project);
	const query = useQuery(milestoneQuery(project.uid, wanted));
	const slow = useDelayed(query.isPending, 150);
	const gone =
		query.isError &&
		query.error instanceof ApiError &&
		query.error.error.code.startsWith("not_found");
	const shown = query.isError ? undefined : query.data;
	const milestone = shown?.milestone;
	const title = milestone?.title ?? null;
	const heading = milestone?.id ?? wanted;

	useEffect(() => {
		document.title = `${title === null ? heading : `${heading} ${title}`} · ${APP_TITLE}`;
		return () => {
			document.title = APP_TITLE;
		};
	}, [heading, title]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-12 shrink-0 items-center border-b px-6">
				<nav aria-label="Breadcrumb" className="min-w-0">
					<ol className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-sm">
						<li>{name}</li>
						<li className="flex items-center gap-1.5">
							<span aria-hidden="true">/</span>
							<Link
								to="/projects/$ref/milestones"
								params={{ ref }}
								className="rounded-sm transition-colors duration-100 ease-out hover:text-foreground"
							>
								Milestones
							</Link>
						</li>
						<li className="flex min-w-0 items-center gap-1.5">
							<span aria-hidden="true">/</span>
							<span aria-current="page" className="truncate font-mono text-[13px] text-foreground">
								{heading}
							</span>
						</li>
					</ol>
				</nav>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				{gone ? (
					<p className="px-8 py-6 text-muted-foreground">
						{wanted} is no longer a milestone of {name}: it was deleted, or its ID changed.
					</p>
				) : query.isError ? (
					<div role="alert" className="px-8 py-6">
						<p className="font-medium">ShipFR couldn't read {wanted}.</p>
						<p className="text-muted-foreground">{query.error.message}</p>
					</div>
				) : shown === undefined || milestone === undefined ? (
					slow ? (
						<RowsSkeleton />
					) : null
				) : (
					<StatesContext.Provider value={viewStates(shown.states)}>
						<MilestoneContent
							milestone={milestone}
							issues={shown.issues}
							states={shown.states}
							project={ref}
							projectUid={project.uid}
						/>
					</StatesContext.Provider>
				)}
			</div>
		</div>
	);
}

function MilestoneContent({
	milestone,
	issues,
	states,
	project,
	projectUid,
}: {
	milestone: MilestoneDetail;
	issues: readonly IssueSummary[];
	states: Parameters<typeof groupIssues>[1];
	project: string;
	projectUid: string;
}): ReactElement {
	const groups = useMemo(() => groupIssues(issues, viewStates(states)), [issues, states]);
	const issueRefs = useIssueRefs(milestone.body ?? "", projectUid);
	const caveat = doneWithOpen(milestone);
	return (
		<article
			data-milestone-page={milestone.id ?? milestone.uid ?? milestone.file}
			className="mx-auto flex max-w-[960px] flex-col gap-5 px-8 pt-6 pb-12 animate-in fade-in [animation-duration:150ms]"
		>
			<header className="flex flex-col gap-3 border-b pb-5">
				<span className="flex items-center gap-2 font-mono text-muted-foreground text-xs">
					<MilestoneIcon status={milestone.status} />
					{milestone.id ?? fileName(milestone.file)}
				</span>
				<h1
					className={cn(
						"font-semibold text-xl leading-7",
						milestone.title === null && "text-muted-foreground",
					)}
				>
					{milestone.title ?? fileName(milestone.file)}
				</h1>
				<dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
					<div className="flex items-center gap-2">
						<dt className="text-muted-foreground">Status</dt>
						<dd>
							<StatusText status={milestone.status} />
						</dd>
					</div>
					{milestone.due === null ? null : (
						<div className="flex items-center gap-2">
							<dt className="text-muted-foreground">Due</dt>
							<dd className="font-mono text-[13px]">{milestone.due}</dd>
						</div>
					)}
					<div className="flex min-w-64 flex-1 items-center gap-2">
						<dt className="text-muted-foreground">Progress</dt>
						<dd className="flex min-w-0 flex-1 items-center gap-3">
							<ProgressBar progress={milestone.progress} className="max-w-56 flex-1" />
							<span className="text-muted-foreground text-xs">
								{milestonePercent(milestone.progress)}% ·{" "}
								{milestoneProgressText(milestone.progress)}
							</span>
						</dd>
					</div>
				</dl>
				{caveat === null ? null : (
					<p
						data-done-with-open=""
						className="flex items-center gap-1.5 text-sm text-status-progress"
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						{caveat}
					</p>
				)}
			</header>
			<Problems diagnostics={milestone.diagnostics} />
			{milestone.body === null || milestone.body.trim() === "" ? null : (
				<Markdown text={milestone.body} issueRefs={issueRefs} />
			)}
			<section aria-label="Issues" className="flex flex-col">
				{groups.length === 0 ? (
					<p className="text-muted-foreground">
						No issues are filed under this milestone yet.{" "}
						<span className="font-mono text-xs">
							shipfr issue edit &lt;ID&gt; --milestone {milestone.id ?? milestone.uid}
						</span>
					</p>
				) : (
					groups.map((group) => {
						const id = `milestone-group-${group.status ?? "none"}`;
						return (
							<section key={id} aria-labelledby={id} data-milestone-group={group.status ?? ""}>
								<h2 id={id} className="flex h-9 items-center gap-2 pt-2 font-medium text-sm">
									<StatusIcon status={group.status} />
									{group.label}
									<span className="font-normal text-muted-foreground tabular-nums">
										{group.issues.length}
									</span>
								</h2>
								<ul>
									{group.issues.map((issue) => (
										<li key={issue.file}>
											<IssueLine issue={issue} project={project} />
										</li>
									))}
								</ul>
							</section>
						);
					})
				)}
			</section>
			{milestone.updated_at === null ? null : (
				<p className="text-muted-foreground text-xs">
					<span className="font-mono">{milestone.file}</span> · changed{" "}
					<time dateTime={milestone.updated_at}>{fullTime(milestone.updated_at)}</time>
				</p>
			)}
		</article>
	);
}

/** An issue of the milestone: status, ID, title, priority and assignee, opening the issue's page. */
function IssueLine({ issue, project }: { issue: IssueSummary; project: string }): ReactElement {
	const content = (
		<>
			<StatusIcon status={issue.status} blocked={issue.blocked} />
			<span className="truncate font-mono text-muted-foreground text-xs">{issue.id ?? "-"}</span>
			<span className={cn("truncate", issue.title === null && "text-muted-foreground")}>
				{issue.title ?? fileName(issue.file)}
			</span>
			<PriorityIcon priority={issue.priority} />
			<span className={cn("truncate text-xs", issue.assignee === null && "text-muted-foreground")}>
				{issue.assignee ?? "Unassigned"}
			</span>
		</>
	);
	const grid =
		"grid h-9 grid-cols-[16px_88px_minmax(0,1fr)_16px_104px] items-center gap-x-3 rounded-sm border-b border-border/60 px-2 text-sm";
	const target = issue.id ?? issue.uid;
	if (target === null) return <div className={grid}>{content}</div>;
	return (
		<Link
			to="/projects/$ref/issues/$issue"
			params={{ ref: project, issue: target }}
			data-milestone-issue={target}
			className={cn(grid, "transition-colors duration-100 ease-out hover:bg-muted/60")}
		>
			{content}
		</Link>
	);
}
