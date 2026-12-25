import type { ClaimView, IssueListItem } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Plus } from "lucide-react";
import {
	memo,
	type ReactElement,
	type PointerEvent as ReactPointerEvent,
	useMemo,
	useRef,
	useState,
} from "react";
import { useGradual } from "../gradual.ts";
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
import { type IssueScope, issueTarget, listKey } from "../view.ts";
import { AssigneeDelegate } from "./assignee-delegate.tsx";
import { BlockedBadge } from "./blocked-badge.tsx";
import { ClaimBadge } from "./claim-badge.tsx";
import { RowOpenIn } from "./open-in-button.tsx";
import { PickBox } from "./pick-box.tsx";
import { PriorityIcon } from "./priority-icon.tsx";
import { Progress } from "./progress.tsx";
import { DropLine, dropLine, useRowDrag } from "./row-drag.tsx";
import { StatusIcon } from "./status-icon.tsx";

/**
 * The row grid: status, ID, title, priority, labels, assignee, updated. As the list narrows, columns go before the
 * title truncates (SHIP-299.6): the labels below 800 px of list width (the widest column), then the assignee below
 * 640 px; both stay in the detail. Status, ID, title, priority and the updated time always show, and the title keeps
 * at least about 330 px down to the 480 px the pane leaves the list.
 */
const GRID =
	"grid grid-cols-[16px_64px_minmax(0,1fr)_16px_152px_104px_44px] @max-[800px]:grid-cols-[16px_64px_minmax(0,1fr)_16px_104px_44px] @max-[640px]:grid-cols-[16px_64px_minmax(0,1fr)_16px_44px] items-center gap-x-3 px-4";
/** The labels cell and heading: gone below 800 px of list width. */
const LABELS_CELL = "@max-[800px]:hidden";
/** The assignee cell and heading: gone below 640 px of list width. */
const ASSIGNEE_CELL = "@max-[640px]:hidden";

/** What the list says about a file that isn't fine, beside its title. */
const STATE_TEXT = { ok: null, read_only: "Read-only", invalid: "Invalid" } as const;

export interface IssueListProps {
	readonly groups: readonly IssueGroup[];
	readonly project: string;
	/**
	 * The view the list is (SHIP-289.6): its rows open issues over it, and in Blocked each row says under its title why
	 * the issue is blocked, what is next and who does it.
	 */
	readonly scope?: IssueScope;
	/** The saved view the list is (ADR 0031), by the ref in its URL: its rows open issues over it. */
	readonly savedView?: string;
	/** The selected row's ref (moved by the keyboard), and the open one's (in the detail). */
	readonly selected: string | null;
	readonly open: string | null;
	readonly now: number;
	/** Keeps each row's element, for focus and scrolling, by ref. */
	readonly rowRef: (ref: string, element: HTMLAnchorElement | null) => void;
	readonly onFocusRow: (ref: string) => void;
	/** Opens quick create in a group's state (its +); none while the project can't be written. */
	readonly onCreateIn?: (status: string) => void;
	/**
	 * Moves the row `key` names to index `to` among the other rows of its group, from a drag (SHIP-289.3); none while the
	 * project can't be written. The "No status" group is never reordered.
	 */
	readonly onReorder?: (key: string, to: number) => void;
	/**
	 * The element that says how to move a row from the keyboard, or why it can't be moved under a sort, for the rows'
	 * `aria-describedby`.
	 */
	readonly orderHintId?: string;
	/** The rows picked for a bulk edit (SHIP-337.10), by ref; with `onPick`, each row has its box. */
	readonly picked?: ReadonlySet<string>;
	/** Picks the row or unpicks it, or with `range` picks every row from the anchor to it (Shift-click). */
	readonly onPick?: (key: string, range: boolean) => void;
	/** Where the list is about to be scrolled when it first shows, in px (a place gone back to). */
	readonly startAt?: number;
}

/** A row's height, border included: what the rows not drawn yet keep free (`h-9`). */
const ROW_HEIGHT = 36;

/** Wireframe 01's list: one section per status, then a row per issue. Every row is a link to its detail. */
export function IssueList({
	groups,
	project,
	scope = "all",
	savedView,
	selected,
	open,
	now,
	rowRef,
	onFocusRow,
	onCreateIn,
	onReorder,
	orderHintId,
	picked,
	onPick,
	startAt = 0,
}: IssueListProps): ReactElement {
	const picking = picked !== undefined && picked.size > 0;
	const tabbable = selected ?? (groups[0]?.issues[0] ? issueRef(groups[0].issues[0]) : null);
	const scroller = useRef<HTMLDivElement>(null);
	const refs = useMemo(() => groups.map((group) => group.issues.map(issueRef)), [groups]);
	const keys = useMemo(() => refs.flat(), [refs]);
	const { limit, late } = useGradual({
		keys,
		total: keys.length,
		// The open issue's row can wait: its keys act on the issue, and closing it makes the row the selected one.
		needed: selected === null || selected === open ? -1 : keys.indexOf(selected),
		rowHeight: ROW_HEIGHT,
		scrolled: () => scroller.current?.scrollTop ?? startAt,
	});
	let before = 0;
	const { drag, startDrag, swallowClick } = useRowDrag("[data-issue-list]", onReorder);
	return (
		<div
			ref={scroller}
			data-issue-list=""
			data-dragging={drag === null ? undefined : ""}
			onClickCapture={swallowClick}
			className={cn("min-h-0 flex-1 overflow-y-auto pb-4", drag !== null && "cursor-grabbing")}
		>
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
				<span className={LABELS_CELL}>Labels</span>
				<span className={ASSIGNEE_CELL}>Assignee</span>
				<span className="text-right">Updated</span>
			</div>
			{groups.map((group, at) => {
				const id = `group-${group.status ?? "none"}`;
				const reorderable = onReorder !== undefined && group.status !== null;
				const own = refs[at] ?? [];
				const start = before;
				const drawn = Math.min(Math.max(limit - start, 0), group.issues.length);
				before += group.issues.length;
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
						<ul
							aria-label={group.label}
							// The rows still to come keep their place, so the scrollbar and a place gone back to are right.
							style={
								drawn === group.issues.length
									? undefined
									: { paddingBottom: (group.issues.length - drawn) * ROW_HEIGHT }
							}
						>
							{group.issues.slice(0, drawn).map((issue, index) => {
								const ref = own[index] ?? issueRef(issue);
								return (
									<IssueItem
										key={issue.file}
										issue={issue}
										project={project}
										scope={scope}
										savedView={savedView}
										issueRef={ref}
										selected={ref === selected}
										open={ref === open}
										tabbable={ref === tabbable}
										claim={liveClaim(issue, now)}
										updated={relativeTime(issue.updated_at, now)}
										late={late(ref, start + index)}
										rowRef={rowRef}
										onFocusRow={onFocusRow}
										movable={reorderable}
										startDrag={startDrag}
										dragged={drag?.key === ref}
										line={drag === null ? null : dropLine(drag, own, index)}
										picked={picked?.has(ref) === true}
										picking={picking}
										onPick={onPick}
										describedBy={group.status === null ? undefined : orderHintId}
									/>
								);
							})}
						</ul>
					</section>
				);
			})}
		</div>
	);
}

interface IssueItemProps {
	issue: IssueListItem;
	project: string;
	scope: IssueScope;
	savedView: string | undefined;
	issueRef: string;
	selected: boolean;
	open: boolean;
	tabbable: boolean;
	/** The live claim and the updated time in words, not the clock they come from, which would draw every row again. */
	claim: ClaimView | null;
	updated: string;
	/** Whether the row comes in a later step of a long list (`gradual.ts`), so it doesn't fade in. */
	late: boolean;
	rowRef: IssueListProps["rowRef"];
	onFocusRow: IssueListProps["onFocusRow"];
	/** Whether the row can be dragged in its group: the link's own drag is then off, and so is selecting its text. */
	movable: boolean;
	startDrag: (event: ReactPointerEvent<HTMLElement>, key: string) => void;
	dragged: boolean;
	/** Where the line goes that says where the dragged row would land. */
	line: "before" | "after" | null;
	/** Picked for a bulk edit: tinted, and said so. */
	picked: boolean;
	/** Something is picked, so every row shows its box. */
	picking: boolean;
	onPick: ((key: string, range: boolean) => void) | undefined;
	describedBy: string | undefined;
}

/**
 * A row in its group. Memoised (SHIP-410.1): opening an issue, moving the selection or a filter draws only the rows that
 * change, so every prop is a plain value or keeps its identity between renders.
 */
const IssueItem = memo(function IssueItem(props: IssueItemProps): ReactElement {
	const { issue, scope, issueRef: ref, movable, startDrag, line, picked, onPick } = props;
	// As it came in: a row already here never fades because it moved.
	const [fades] = useState(!props.late);
	return (
		<li
			data-row={ref}
			data-drop={line ?? undefined}
			onPointerDown={movable ? (event) => startDrag(event, ref) : undefined}
			className={cn(
				"group/pick relative",
				fades && "animate-in fade-in [animation-duration:150ms]",
				// Blocked's rows are as tall as what they say.
				scope !== "blocked" && "skip-row",
				props.dragged && "opacity-50",
			)}
		>
			{onPick === undefined ? null : (
				<PickBox
					label={issue.id ?? issue.title ?? ref}
					checked={picked}
					shown={props.picking}
					onPick={(range) => onPick(ref, range)}
					className="top-[11px] left-px"
				/>
			)}
			<DropLine at={line} />
			<IssueRow {...props} />
			{issue.id === null ? null : (
				<RowOpenIn
					project={props.project}
					issue={ref}
					name={issue.id}
					tabbable={props.tabbable}
					className="top-1 right-2.5"
				/>
			)}
		</li>
	);
});

function IssueRow({
	issue,
	project,
	scope,
	savedView,
	issueRef: ref,
	selected,
	open,
	tabbable,
	claim,
	updated,
	rowRef,
	onFocusRow,
	movable,
	describedBy,
	picked,
	onPick,
}: IssueItemProps): ReactElement {
	const labels = visibleLabels(issue.labels);
	const progress = progressText(issue.criteria_progress);
	const stateText = STATE_TEXT[issue.state];
	const troubled = issue.diagnostics.some((d) => d.severity !== "note");
	const blockDetail = scope === "blocked" && issue.blocked;
	return (
		<Link
			{...issueTarget(project, scope, ref, savedView)}
			search
			state={{ fromList: listKey(project, scope, savedView) }}
			ref={(element) => rowRef(ref, element)}
			tabIndex={tabbable ? 0 : -1}
			aria-current={open ? "page" : undefined}
			data-issue={ref}
			data-selected={selected ? "" : undefined}
			aria-describedby={describedBy}
			draggable={movable ? false : undefined}
			data-picked={picked ? "" : undefined}
			onFocus={() => onFocusRow(ref)}
			// Shift-click picks every row from the anchor to this one (SHIP-337.10), never opening a window or selecting text.
			onMouseDown={
				onPick === undefined
					? undefined
					: (event) => {
							if (event.shiftKey) event.preventDefault();
						}
			}
			onClick={
				onPick === undefined
					? undefined
					: (event) => {
							if (!event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
							event.preventDefault();
							event.currentTarget.focus({ preventScroll: true });
							onPick(ref, true);
						}
			}
			className={cn(
				GRID,
				blockDetail ? "min-h-9 py-1.5" : "h-9",
				"border-b border-border/60 text-sm outline-none transition-colors duration-100 ease-out",
				"hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
				(selected || open) && "bg-muted",
				// Picked: the selected row's background, so its text keeps its contrast; the checked box marks it.
				picked && "bg-muted",
				movable && "select-none",
			)}
		>
			<StatusIcon status={issue.status} blocked={issue.blocked} />
			<span className="truncate font-mono text-muted-foreground text-xs">{issue.id ?? "-"}</span>
			<span className="flex min-w-0 items-center gap-2">
				<span className={cn("truncate", issue.title === null && "text-muted-foreground")}>
					{issue.title ?? fileName(issue.file)}
				</span>
				{picked ? <span className="sr-only">Selected</span> : null}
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
			<span className={cn("flex min-w-0 items-center gap-1 overflow-hidden", LABELS_CELL)}>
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
			<AssigneeDelegate
				assignee={issue.assignee}
				delegate={issue.delegate}
				className={ASSIGNEE_CELL}
			/>
			<time
				dateTime={issue.updated_at ?? undefined}
				title={fullTime(issue.updated_at)}
				className="text-right font-mono text-muted-foreground text-xs tabular-nums"
			>
				{updated}
			</time>
			{blockDetail ? <BlockDetail issue={issue} /> : null}
		</Link>
	);
}

/**
 * The Blocked view's second line of a row (SHIP-289.6), under its title: why it is blocked, the next action and who
 * takes it, each saying so when the file doesn't. The type is the badge beside the title.
 */
function BlockDetail({
	issue,
}: {
	issue: Pick<IssueListItem, "blocked_reason" | "blocked_next_action" | "blocked_owner">;
}): ReactElement {
	const missing = "text-muted-foreground italic";
	return (
		<span
			data-block-detail=""
			className="col-start-3 col-end-[-1] flex min-w-0 items-baseline gap-4 pb-0.5 text-xs"
		>
			<span
				data-block-reason=""
				className={cn(
					"min-w-0 flex-1 truncate",
					issue.blocked_reason === null ? missing : "text-foreground/80",
				)}
				title={issue.blocked_reason ?? undefined}
			>
				{issue.blocked_reason ?? "No reason given"}
			</span>
			<span
				data-block-next=""
				className="min-w-0 max-w-[45%] truncate text-muted-foreground"
				title={issue.blocked_next_action ?? undefined}
			>
				Next:{" "}
				<span className={issue.blocked_next_action === null ? missing : "text-foreground/80"}>
					{issue.blocked_next_action ?? "not named"}
				</span>
			</span>
			<span data-block-owner="" className="shrink-0 text-muted-foreground">
				Next by{" "}
				<span className={issue.blocked_owner === null ? missing : "text-foreground/80"}>
					{issue.blocked_owner ?? "no one named"}
				</span>
			</span>
		</span>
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
