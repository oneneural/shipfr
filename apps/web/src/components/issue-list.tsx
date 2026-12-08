import type { IssueListItem } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Plus } from "lucide-react";
import {
	type ReactElement,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useRef,
	useState,
} from "react";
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
import { dropIndex } from "../order.ts";
import { type IssueScope, issueTarget, listKey } from "../view.ts";
import { AssigneeDelegate } from "./assignee-delegate.tsx";
import { BlockedBadge } from "./blocked-badge.tsx";
import { ClaimBadge } from "./claim-badge.tsx";
import { PickBox } from "./pick-box.tsx";
import { PriorityIcon } from "./priority-icon.tsx";
import { Progress } from "./progress.tsx";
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

/** How far the pointer goes with the button down before a row starts to move: less is a click. */
export const DRAG_START_PX = 4;
/** Within this distance of the list's top or bottom edge a drag scrolls the list. */
export const SCROLL_EDGE_PX = 40;
export const SCROLL_STEP_PX = 12;

/** A row being dragged: its ref and the index it would land at among the other rows of its group. */
interface Drag {
	readonly key: string;
	readonly to: number;
}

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
}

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
}: IssueListProps): ReactElement {
	const picking = picked !== undefined && picked.size > 0;
	const tabbable = selected ?? (groups[0]?.issues[0] ? issueRef(groups[0].issues[0]) : null);
	const { drag, startDrag, swallowClick } = useRowDrag(onReorder);
	return (
		<div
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
			{groups.map((group) => {
				const id = `group-${group.status ?? "none"}`;
				const reorderable = onReorder !== undefined && group.status !== null;
				const refs = group.issues.map(issueRef);
				const from = drag === null ? -1 : refs.indexOf(drag.key);
				// The line where the dragged row would land: above the row now at its index among the others, or below the last.
				const lineAt = (index: number): "before" | "after" | null => {
					if (drag === null || from < 0 || drag.to === from || index === from) return null;
					const among = index < from ? index : index - 1;
					if (among === drag.to) return "before";
					return among === refs.length - 2 && drag.to === refs.length - 1 ? "after" : null;
				};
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
						<ul aria-label={group.label}>
							{group.issues.map((issue, index) => {
								const ref = issueRef(issue);
								const line = lineAt(index);
								return (
									<li
										key={issue.file}
										data-row={ref}
										data-drop={line ?? undefined}
										onPointerDown={reorderable ? (event) => startDrag(event, ref) : undefined}
										className={cn("group/pick relative", drag?.key === ref && "opacity-50")}
									>
										{onPick === undefined ? null : (
											<PickBox
												label={issue.id ?? issue.title ?? ref}
												checked={picked?.has(ref) === true}
												shown={picking}
												onPick={(range) => onPick(ref, range)}
												className="top-[11px] left-px"
											/>
										)}
										{line === null ? null : (
											<span
												aria-hidden="true"
												className={cn(
													"pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-ring",
													line === "before" ? "-top-px" : "-bottom-px",
												)}
											/>
										)}
										<IssueRow
											issue={issue}
											project={project}
											scope={scope}
											{...(savedView === undefined ? {} : { savedView })}
											issueRef={ref}
											selected={ref === selected}
											open={ref === open}
											tabbable={ref === tabbable}
											now={now}
											rowRef={rowRef}
											onFocusRow={onFocusRow}
											movable={reorderable}
											picked={picked?.has(ref) === true}
											{...(onPick === undefined ? {} : { onPick })}
											{...(group.status !== null && orderHintId !== undefined
												? { describedBy: orderHintId }
												: {})}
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
	scope,
	savedView,
	issueRef: ref,
	selected,
	open,
	tabbable,
	now,
	rowRef,
	onFocusRow,
	movable,
	describedBy,
	picked,
	onPick,
}: {
	issue: IssueListItem;
	project: string;
	scope: IssueScope;
	savedView?: string;
	issueRef: string;
	selected: boolean;
	open: boolean;
	tabbable: boolean;
	now: number;
	rowRef: IssueListProps["rowRef"];
	onFocusRow: IssueListProps["onFocusRow"];
	/** Whether the row can be dragged in its group: the link's own drag is then off, and so is selecting its text. */
	movable: boolean;
	describedBy?: string;
	/** Picked for a bulk edit: tinted, and said so. */
	picked: boolean;
	onPick?: (key: string, range: boolean) => void;
}): ReactElement {
	const labels = visibleLabels(issue.labels);
	const progress = progressText(issue.criteria_progress);
	const stateText = STATE_TEXT[issue.state];
	const troubled = issue.diagnostics.some((d) => d.severity !== "note");
	const claim = liveClaim(issue, now);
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
				"border-b border-border/60 text-sm outline-none transition-colors duration-100 ease-out animate-in fade-in [animation-duration:150ms]",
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
				{relativeTime(issue.updated_at, now)}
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

/**
 * Dragging a row within its group (SHIP-289.3), with pointer events: the button held and moved past `DRAG_START_PX`
 * starts it, a line shows where the row lands among the others (by their middles), the list scrolls near its edges,
 * Esc cancels and letting go drops it. The click that ends a drag doesn't open the issue.
 */
function useRowDrag(onReorder: IssueListProps["onReorder"]): {
	readonly drag: Drag | null;
	readonly startDrag: (event: ReactPointerEvent<HTMLElement>, key: string) => void;
	readonly swallowClick: (event: {
		preventDefault: () => void;
		stopPropagation: () => void;
	}) => void;
} {
	const [drag, setDrag] = useState<Drag | null>(null);
	const dragged = useRef(false);

	const startDrag = useCallback(
		(event: ReactPointerEvent<HTMLElement>, key: string): void => {
			if (onReorder === undefined || event.button !== 0 || event.pointerType === "touch") return;
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			const item = event.currentTarget;
			const startY = event.clientY;
			let current: Drag | null = null;
			/** Esc ends the drag; the pointer's release still ends the gesture, without a drop or a click. */
			let cancelled = false;
			const others = (): HTMLElement[] => {
				const list = item.parentElement;
				if (list === null) return [];
				return [...list.children].filter(
					(child): child is HTMLElement =>
						child instanceof HTMLElement && child.dataset.row !== key,
				);
			};
			const scroller = item.closest<HTMLElement>("[data-issue-list]");
			const move = (e: PointerEvent): void => {
				if (cancelled || (current === null && Math.abs(e.clientY - startY) < DRAG_START_PX)) return;
				e.preventDefault();
				if (scroller !== null) {
					const edge = scroller.getBoundingClientRect();
					if (e.clientY < edge.top + SCROLL_EDGE_PX) scroller.scrollBy(0, -SCROLL_STEP_PX);
					else if (e.clientY > edge.bottom - SCROLL_EDGE_PX) scroller.scrollBy(0, SCROLL_STEP_PX);
				}
				const middles = others().map((row) => {
					const box = row.getBoundingClientRect();
					return box.top + box.height / 2;
				});
				const to = dropIndex(middles, e.clientY);
				if (current?.to === to) return;
				current = { key, to };
				setDrag(current);
			};
			const finish = (drop: boolean): void => {
				window.removeEventListener("pointermove", move);
				window.removeEventListener("pointerup", up);
				window.removeEventListener("pointercancel", cancel);
				window.removeEventListener("keydown", onEscape, true);
				setDrag(null);
				if (current === null) return;
				// The click this pointerup makes would open the issue.
				dragged.current = true;
				setTimeout(() => {
					dragged.current = false;
				}, 0);
				if (drop && !cancelled) onReorder(current.key, current.to);
			};
			const up = (): void => finish(true);
			const cancel = (): void => finish(false);
			const onEscape = (e: KeyboardEvent): void => {
				if (e.key !== "Escape" || current === null || cancelled) return;
				e.preventDefault();
				e.stopPropagation();
				cancelled = true;
				setDrag(null);
			};
			window.addEventListener("pointermove", move);
			window.addEventListener("pointerup", up);
			window.addEventListener("pointercancel", cancel);
			window.addEventListener("keydown", onEscape, true);
		},
		[onReorder],
	);

	const swallowClick = useCallback(
		(event: { preventDefault: () => void; stopPropagation: () => void }): void => {
			if (!dragged.current) return;
			dragged.current = false;
			event.preventDefault();
			event.stopPropagation();
		},
		[],
	);

	return { drag, startDrag, swallowClick };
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
