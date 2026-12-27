import type { IssueListItem, Priority, ProjectListItem, ReadyIssue } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { walkState, walkText } from "../issue-walk.ts";
import { relativeTime } from "../issues.ts";
import { type RowProps, useListKeys } from "../list-keys.ts";
import { isHiddenPath, projectRef } from "../state.ts";
import { EmptyState } from "./empty-state.tsx";
import { IssueRow } from "./issue-row.tsx";

/**
 * The rows of Home and My work (SHIP-299.4): one list across the page's sections, whatever project each row is in. J
 * and K (or ↓ and ↑), Home and End move the selection, Enter opens it, a click opens any. The selection is kept for
 * the page, so coming back to it (B, or the browser's Back) finds the same row selected and focused.
 */

/** Where a row goes: an issue's full page, or the projects page for a project ShipFR can't read. */
export type RowTarget =
	| { readonly kind: "issue"; readonly project: ProjectListItem; readonly ref: string }
	| { readonly kind: "projects" };

/** The ref a row opens an issue by: its readable ID, else its UID. */
export function issueTarget(
	project: ProjectListItem,
	issue: Pick<IssueListItem | ReadyIssue, "id" | "uid">,
): RowTarget {
	return { kind: "issue", project, ref: issue.id ?? issue.uid ?? "" };
}

/** A row's part in the page's list: what `useWorkRows` gives and a row view hands to `WorkRow`. */
export interface WorkRowKeys {
	readonly keys: RowProps;
	/** Whether Tab reaches it: the selected row, else the page's first. */
	readonly tabbable: boolean;
	/** The page's issues in order (`issue-walk.ts`): an issue's page goes on through them. */
	readonly walk: string | undefined;
}

/** The keys over a page's rows (`list-keys.ts`), and what each row is given of them. */
export function useWorkRows(
	page: string,
	rows: readonly { readonly key: string; readonly target: RowTarget }[],
): (key: string) => WorkRowKeys {
	const list = useListKeys({ page, keys: rows.map(({ key }) => key), arrows: true });
	const walk = walkText(
		rows.flatMap(({ target }) =>
			target.kind === "issue" ? [{ project: projectRef(target.project), issue: target.ref }] : [],
		),
	);
	return (key) => ({ keys: list.row(key), tabbable: key === list.tabbable, walk });
}

function targetLink(target: RowTarget) {
	return target.kind === "projects"
		? ({ to: "/projects" } as const)
		: ({
				to: "/projects/$ref/issues/$issue",
				params: { ref: projectRef(target.project), issue: target.ref },
			} as const);
}

/** A row of the page's list: the shared issue row with its project and its time, or a project that can't be read. */
export function WorkRow({
	target,
	keys,
	tabbable,
	walk,
	icon,
	id,
	title,
	project,
	detail,
	beside,
	priority,
	time,
	now,
	data,
}: WorkRowKeys & {
	target: RowTarget;
	icon: ReactNode;
	id: string | null;
	title: string;
	project: ProjectListItem;
	/** Why it is here, in words, beside its title. */
	detail?: ReactNode;
	/** Its badges, such as who holds the claim. */
	beside?: ReactNode;
	priority?: Priority | null;
	time: string | null;
	now: number;
	data?: Readonly<Record<`data-${string}`, string>>;
}): ReactElement {
	return (
		<li>
			<IssueRow
				columns="work"
				selected={keys["data-selected"] !== undefined}
				link={
					<Link
						{...targetLink(target)}
						state={walkState(walk)}
						tabIndex={tabbable ? 0 : -1}
						data-row={id ?? title}
						{...keys}
						{...data}
					/>
				}
				icon={icon}
				id={id}
				title={title}
				beside={
					detail === undefined ? (
						beside
					) : (
						<span
							data-row-detail=""
							className="min-w-0 flex-1 truncate text-muted-foreground text-xs"
						>
							{detail}
						</span>
					)
				}
				{...(priority === undefined ? {} : { priority })}
				project={project}
				time={{ at: time, text: relativeTime(time, now) }}
			/>
		</li>
	);
}

/** A section of rows under its heading, with its count; what would appear, and how, when it has none. */
export function WorkSection({
	id,
	title,
	count,
	empty,
	emptyTitle,
	emptyAction,
	more,
	failed = [],
	children,
}: {
	id: string;
	title: string;
	/** How many it holds in all; null while unknown. */
	count: number | null;
	/** Said when it holds none: one sentence on what shows here (ADR 0034), under `emptyTitle`. */
	empty: ReactNode;
	/** With `empty`: what is missing, in a few words, such as "Nothing needs you". */
	emptyTitle?: string;
	/** With `empty`: the next step, a link or a command. */
	emptyAction?: ReactNode;
	/** Said under the rows when there are more than shown. */
	more?: ReactNode;
	/** Reads that failed for this section, each with its project: said first, so a failure never reads as empty. */
	failed?: readonly { readonly project: ProjectListItem; readonly message: string }[];
	children: ReactNode;
}): ReactElement {
	const headingId = `section-${id}`;
	return (
		<section aria-labelledby={headingId} data-section={id} className="pb-6">
			<h2
				id={headingId}
				className="flex h-9 items-center gap-2 border-b px-4 font-medium text-muted-foreground text-xs"
			>
				{title}
				{count === null ? null : (
					<span data-section-count="" className="tabular-nums">
						{count}
					</span>
				)}
			</h2>
			{failed.length === 0 ? null : (
				<ul data-section-failed="" className="px-4 pt-3 text-sm">
					{failed.map(({ project, message }) => (
						<li key={project.uid} className="flex items-start gap-2 text-destructive">
							<AlertTriangle
								className="mt-0.5 size-3.5 shrink-0"
								strokeWidth={1.5}
								aria-hidden="true"
							/>
							<span>
								{project.name ??
									project.key ??
									(isHiddenPath(project.path) ? project.uid : project.path)}{" "}
								can't be read here: {message}
							</span>
						</li>
					))}
				</ul>
			)}
			{count === 0 && failed.length === 0 ? (
				<div data-section-empty="" className="px-4 py-4">
					<EmptyState
						name={`section-${id}`}
						variant="section"
						{...(emptyTitle === undefined ? {} : { title: emptyTitle })}
						sentence={empty}
					>
						{emptyAction}
					</EmptyState>
				</div>
			) : (
				<ul aria-labelledby={headingId}>{children}</ul>
			)}
			{more === undefined ? null : (
				<p className="px-4 pt-2 text-muted-foreground text-xs">{more}</p>
			)}
		</section>
	);
}
