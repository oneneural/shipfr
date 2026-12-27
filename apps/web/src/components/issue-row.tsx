import type { IssueSummary, Priority } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { walkState } from "../issue-walk.ts";
import { fileName, fullTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import type { RowProps } from "../list-keys.ts";
import { AssigneeDelegate } from "./assignee-delegate.tsx";
import { PriorityIcon } from "./priority-icon.tsx";
import { StatusIcon } from "./status-icon.tsx";

/**
 * The one row of an issue, wherever issues are listed (SHIP-433.1): 36 px high, 16 px at the sides, the status, the ID
 * in 80 px, the title with its marks, the priority, then the columns the list adds. It sizes by its list, so the list
 * is a container (`@container`).
 *
 * As the list narrows, columns go before the title truncates (SHIP-299.6): the labels below 800 px, then the issues
 * list's assignee below 640 px. Below 560 px the row folds: the title and the time on the first line, up to two lines
 * of title, then the ID, the priority and the rest under it.
 */

/** The columns after the title: the issues list's, Home and My work's, a plan page's, a list of changes', search's. */
const COLUMNS = {
	// 24 px at the start: the checkbox stands clear of the status there (SHIP-433.3).
	list: "pl-6 grid-cols-[16px_80px_minmax(0,1fr)_16px_152px_104px_44px] @max-[800px]:grid-cols-[16px_80px_minmax(0,1fr)_16px_104px_44px] @max-[640px]:grid-cols-[16px_80px_minmax(0,1fr)_16px_44px]",
	work: "grid-cols-[16px_80px_minmax(0,1fr)_16px_56px_44px]",
	plan: "grid-cols-[16px_80px_minmax(0,1fr)_16px_104px]",
	changes: "grid-cols-[16px_80px_minmax(0,1fr)_16px_44px]",
	found: "grid-cols-[16px_80px_minmax(0,1fr)_56px]",
} as const;

type Columns = keyof typeof COLUMNS;

/** The labels cell and its heading: gone below 800 px of list width. */
export const LABELS_CELL = "@max-[800px]:hidden";
/** The issues list's assignee cell and its heading: gone below 640 px of list width. */
export const ASSIGNEE_CELL = "@max-[640px]:hidden";

/** A plan page's list of rows: as wide as its text, with the rows' own sides outside it. */
export const PLAN_ROWS = "@container -mx-4";

/** The columns' headings, over the rows; gone when they fold. */
export function issueRowHeadings(columns: Columns): string {
	return cn("grid items-center gap-x-3 px-4 @max-[560px]:hidden", COLUMNS[columns]);
}

export interface IssueRowProps {
	/** What the row is: a link to its issue with the list's own keys and data, or a plain element for one with no ref. */
	readonly link: ReactElement<{ className?: string; children?: ReactNode }>;
	readonly columns: Columns;
	/** The status, or what is wrong with a row that isn't an issue. */
	readonly icon: ReactNode;
	readonly id: string | null;
	readonly title: ReactNode;
	/** The title is a stand-in (a file name), so it reads as one. */
	readonly untitled?: boolean;
	/** Said beside the title, and under it when folded: badges, why the row is here. */
	readonly beside?: ReactNode;
	/** Left out for a row that has none to say. */
	readonly priority?: Priority | null;
	readonly labels?: ReactNode;
	readonly assignee?: ReactNode;
	/** The project's key, with its name on hover. The ID says it when folded. */
	readonly project?: { readonly key: string | null; readonly name: string | null };
	/** When it changed, and that in words. */
	readonly time?: { readonly at: string | null; readonly text: string };
	/** A second line under the title. */
	readonly below?: ReactNode;
	/** The row the keys act on. */
	readonly selected?: boolean;
	/** Open beside the list, or picked: the selected row's fill without its bar. */
	readonly filled?: boolean;
}

export function IssueRow({
	link,
	columns,
	icon,
	id,
	title,
	untitled = false,
	beside,
	priority,
	labels,
	assignee,
	project,
	time,
	below,
	selected = false,
	filled = false,
}: IssueRowProps): ReactElement {
	const timed = time !== undefined && time.at !== null;
	return cloneElement(
		link,
		{
			className: cn(
				"relative grid items-center gap-x-3 border-b border-border/60 px-4 text-sm outline-none transition-colors duration-100 ease-out",
				COLUMNS[columns],
				"@max-[560px]:flex @max-[560px]:h-auto @max-[560px]:flex-wrap @max-[560px]:gap-y-0.5 @max-[560px]:py-2",
				"hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
				below === undefined ? "h-9" : "min-h-9 py-1.5",
				filled && "bg-muted hover:bg-muted",
				selected && "item-highlight hover:bg-muted",
				link.props.className,
			),
		},
		<span className="flex h-5 w-4 shrink-0 items-center @max-[560px]:self-start">{icon}</span>,
		<span
			title={id ?? undefined}
			className={cn(
				"truncate font-mono text-muted-foreground text-xs tabular-nums @max-[560px]:order-2 @max-[560px]:self-baseline @max-[560px]:ml-7 @max-[560px]:max-w-40 @max-[560px]:shrink-0",
				id === null && "@max-[560px]:-mr-3 @max-[560px]:w-0",
			)}
		>
			{id}
		</span>,
		<span className="flex min-w-0 items-center gap-2 @max-[560px]:contents">
			<span
				data-row-title=""
				className={cn(
					"truncate @max-[560px]:order-1 @max-[560px]:line-clamp-2 @max-[560px]:grow @max-[560px]:self-start @max-[560px]:whitespace-normal @max-[560px]:[overflow-wrap:anywhere]",
					// The rest of the first line, so what comes after the title always starts the second.
					timed ? "@max-[560px]:basis-[calc(100%-5.5rem)]" : "@max-[560px]:basis-[calc(100%-2rem)]",
					untitled && "text-muted-foreground",
				)}
			>
				{title}
			</span>
			{beside === undefined ? null : (
				<span className="contents @max-[560px]:order-3 @max-[560px]:flex @max-[560px]:self-baseline @max-[560px]:min-w-0 @max-[560px]:flex-1 @max-[560px]:flex-wrap @max-[560px]:items-center @max-[560px]:gap-x-2 @max-[560px]:gap-y-1">
					{beside}
				</span>
			)}
		</span>,
		columns === "found" ? null : priority === undefined ? (
			<span className="@max-[560px]:hidden" />
		) : (
			// Folded, the ID and the priority stay on the first line of marks. An icon has no baseline, so an empty text gives it.
			<span className="flex w-4 shrink-0 items-center @max-[560px]:order-2 @max-[560px]:self-baseline @max-[560px]:before:text-xs @max-[560px]:before:leading-4 @max-[560px]:before:content-['\200b']">
				<PriorityIcon priority={priority} />
			</span>
		),
		labels,
		assignee,
		project === undefined ? null : (
			<span
				data-row-project=""
				title={project.name ?? undefined}
				className="truncate text-right font-mono text-muted-foreground text-xs @max-[560px]:hidden"
			>
				{project.key ?? project.name}
			</span>
		),
		time === undefined ? null : timed ? (
			<time
				dateTime={time.at ?? undefined}
				title={fullTime(time.at)}
				className="text-right font-mono text-muted-foreground text-xs tabular-nums @max-[560px]:order-1 @max-[560px]:w-11 @max-[560px]:shrink-0 @max-[560px]:self-start @max-[560px]:leading-5"
			>
				{time.text}
			</time>
		) : (
			<span className="@max-[560px]:hidden" />
		),
		below === undefined ? null : (
			<span className="col-start-3 col-end-[-1] flex min-w-0 @max-[560px]:order-5 @max-[560px]:basis-full @max-[560px]:pl-7">
				{below}
			</span>
		),
	);
}

/**
 * An issue on a milestone's, epic's, cycle's or release's page: its assignee last, or a word in its place such as
 * Reopened. `data` is the attribute that names the row there.
 */
export function PlanIssueRow({
	issue,
	project,
	data,
	walk,
	keys,
	note = null,
}: {
	issue: IssueSummary;
	project: string;
	data: `data-${string}`;
	/** The list it is in (`issue-walk.ts`): the issue's page goes on through it. */
	walk: string | undefined;
	/** Its part in the page's keys (`usePlanRows`). */
	keys: RowProps;
	note?: string | null;
}): ReactElement {
	const target = issue.id ?? issue.uid;
	return (
		<IssueRow
			link={
				target === null ? (
					<div />
				) : (
					<Link
						to="/projects/$ref/issues/$issue"
						params={{ ref: project, issue: target }}
						state={walkState(walk)}
						{...keys}
						{...{ [data]: target }}
					/>
				)
			}
			columns="plan"
			selected={keys["data-selected"] !== undefined}
			icon={<StatusIcon status={issue.status} blocked={issue.blocked} />}
			id={issue.id}
			title={issue.title ?? fileName(issue.file)}
			untitled={issue.title === null}
			priority={issue.priority}
			assignee={
				note === null ? (
					<AssigneeDelegate
						quiet
						assignee={issue.assignee}
						delegate={issue.delegate}
						className="justify-end @max-[560px]:order-4 @max-[560px]:max-w-48 @max-[560px]:text-xs"
					/>
				) : (
					<span
						data-reopened=""
						className="truncate text-right text-status-progress text-xs @max-[560px]:order-4"
					>
						{note}
					</span>
				)
			}
		/>
	);
}
