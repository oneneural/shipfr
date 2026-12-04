import type { IssueListItem } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Plus } from "lucide-react";
import type { ReactElement } from "react";
import {
	fileName,
	fullTime,
	type IssueGroup,
	issueRef,
	liveClaim,
	progressText,
	relativeTime,
	visibleLabels,
} from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { BlockedBadge } from "./blocked-badge.tsx";
import { ClaimBadge } from "./claim-badge.tsx";
import { PriorityIcon } from "./priority-icon.tsx";
import { Progress } from "./progress.tsx";
import { StatusIcon } from "./status-icon.tsx";

/**
 * The row grid: status, ID, title, priority, labels, assignee, updated. Below 600 px of list width the labels column
 * goes (they stay in the detail), so the rest stays readable down to the list's 480 px minimum.
 */
const GRID =
	"grid grid-cols-[16px_64px_minmax(0,1fr)_16px_152px_104px_44px] @max-[600px]:grid-cols-[16px_64px_minmax(0,1fr)_16px_104px_44px] items-center gap-x-3 px-4";

/** What the list says about a file that isn't fine, beside its title. */
const STATE_TEXT = { ok: null, read_only: "Read-only", invalid: "Invalid" } as const;

export interface IssueListProps {
	readonly groups: readonly IssueGroup[];
	readonly project: string;
	/** The selected row's ref (moved by the keyboard), and the open one's (in the detail). */
	readonly selected: string | null;
	readonly open: string | null;
	readonly now: number;
	/** Keeps each row's element, for focus and scrolling, by ref. */
	readonly rowRef: (ref: string, element: HTMLAnchorElement | null) => void;
	readonly onFocusRow: (ref: string) => void;
	/** Opens quick create in a group's state (its +); none while the project can't be written. */
	readonly onCreateIn?: (status: string) => void;
}

/** Wireframe 01's list: one section per status, then a row per issue. Every row is a link to its detail. */
export function IssueList({
	groups,
	project,
	selected,
	open,
	now,
	rowRef,
	onFocusRow,
	onCreateIn,
}: IssueListProps): ReactElement {
	const tabbable = selected ?? (groups[0]?.issues[0] ? issueRef(groups[0].issues[0]) : null);
	return (
		<div data-issue-list="" className="min-h-0 flex-1 overflow-y-auto pb-4">
			<div
				className={cn(
					GRID,
					"sticky top-0 z-10 h-8 border-b bg-background text-muted-foreground text-xs",
				)}
				aria-hidden="true"
			>
				<span />
				<span>Issue</span>
				<span>Title</span>
				<span>Pri.</span>
				<span className="@max-[600px]:hidden">Labels</span>
				<span>Assignee</span>
				<span className="text-right">Updated</span>
			</div>
			{groups.map((group) => {
				const id = `group-${group.status ?? "none"}`;
				return (
					<section key={id} aria-labelledby={id}>
						<h2 id={id} className="flex h-9 items-center gap-2 px-4 pt-2 font-medium text-sm">
							<StatusIcon status={group.status} />
							{group.label}
							<span className="font-normal text-muted-foreground tabular-nums">
								{group.issues.length}
							</span>
							{onCreateIn === undefined || group.status === null ? null : (
								<button
									type="button"
									data-create-in={group.status}
									aria-label={`New issue in ${group.label}`}
									title={`New issue in ${group.label}`}
									onClick={() => onCreateIn(group.status as string)}
									className="ml-auto rounded-sm p-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
								>
									<Plus className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
								</button>
							)}
						</h2>
						<ul>
							{group.issues.map((issue) => {
								const ref = issueRef(issue);
								return (
									<li key={issue.file}>
										<IssueRow
											issue={issue}
											project={project}
											issueRef={ref}
											selected={ref === selected}
											open={ref === open}
											tabbable={ref === tabbable}
											now={now}
											rowRef={rowRef}
											onFocusRow={onFocusRow}
										/>
									</li>
								);
							})}
						</ul>
					</section>
				);
			})}
		</div>
	);
}

function IssueRow({
	issue,
	project,
	issueRef: ref,
	selected,
	open,
	tabbable,
	now,
	rowRef,
	onFocusRow,
}: {
	issue: IssueListItem;
	project: string;
	issueRef: string;
	selected: boolean;
	open: boolean;
	tabbable: boolean;
	now: number;
	rowRef: IssueListProps["rowRef"];
	onFocusRow: IssueListProps["onFocusRow"];
}): ReactElement {
	const labels = visibleLabels(issue.labels);
	const progress = progressText(issue.criteria_progress);
	const stateText = STATE_TEXT[issue.state];
	const troubled = issue.diagnostics.some((d) => d.severity !== "note");
	const claim = liveClaim(issue, now);
	return (
		<Link
			to="/projects/$ref/issues/$issue"
			params={{ ref: project, issue: ref }}
			state={{ fromList: project }}
			ref={(element) => rowRef(ref, element)}
			tabIndex={tabbable ? 0 : -1}
			aria-current={open ? "page" : undefined}
			data-issue={ref}
			data-selected={selected ? "" : undefined}
			onFocus={() => onFocusRow(ref)}
			className={cn(
				GRID,
				"h-9 border-b border-border/60 text-sm outline-none transition-colors duration-100 ease-out animate-in fade-in [animation-duration:150ms]",
				"hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
				(selected || open) && "bg-muted",
			)}
		>
			<StatusIcon status={issue.status} blocked={issue.blocked} />
			<span className="truncate font-mono text-muted-foreground text-xs">{issue.id ?? "-"}</span>
			<span className="flex min-w-0 items-center gap-2">
				<span className={cn("truncate", issue.title === null && "text-muted-foreground")}>
					{issue.title ?? fileName(issue.file)}
				</span>
				{stateText !== null || troubled ? (
					<span
						className={cn(
							"flex shrink-0 items-center gap-1 text-xs",
							stateText === null ? "text-status-progress" : "text-destructive",
						)}
						title={issue.diagnostics.map((d) => d.message).join("\n")}
					>
						<AlertTriangle className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
						{stateText ?? <span className="sr-only">Has problems</span>}
					</span>
				) : null}
				{issue.blocked ? (
					<BlockedBadge
						type={issue.blocked_type}
						reason={issue.blocked_reason}
						nextAction={issue.blocked_next_action}
					/>
				) : null}
				{claim === null ? null : <ClaimBadge claim={claim} />}
				{progress === null ? null : (
					<Progress checked={progress.checked} total={progress.total} label={progress.full} />
				)}
			</span>
			<PriorityIcon priority={issue.priority} />
			<span className="flex min-w-0 items-center gap-1 overflow-hidden @max-[600px]:hidden">
				{labels.shown.map((label) => (
					<span
						key={label}
						className="max-w-24 truncate rounded-sm border px-1.5 text-muted-foreground text-xs leading-5"
					>
						{label}
					</span>
				))}
				{labels.more > 0 ? (
					<span
						className="shrink-0 rounded-sm border px-1 text-muted-foreground text-xs leading-5"
						title={issue.labels.join(", ")}
					>
						+{labels.more}
					</span>
				) : null}
			</span>
			<span
				className={cn("truncate", issue.assignee === null && "text-muted-foreground")}
				title={issue.assignee ?? undefined}
			>
				{issue.assignee ?? "Unassigned"}
			</span>
			<time
				dateTime={issue.updated_at ?? undefined}
				title={fullTime(issue.updated_at)}
				className="text-right font-mono text-muted-foreground text-xs tabular-nums"
			>
				{relativeTime(issue.updated_at, now)}
			</time>
		</Link>
	);
}

/** Rows in the real layout while the list loads for longer than 150 ms; no spinner. */
export function IssueListSkeleton(): ReactElement {
	return (
		<div className="flex flex-col gap-px px-4 pt-10" aria-hidden="true">
			{["a", "b", "c", "d", "e", "f"].map((key) => (
				<div key={key} className="flex h-9 items-center gap-3">
					<span className="size-3.5 rounded-full bg-muted" />
					<span className="h-3 w-14 rounded-sm bg-muted" />
					<span className="h-3 flex-1 rounded-sm bg-muted motion-safe:animate-pulse" />
				</div>
			))}
		</div>
	);
}
