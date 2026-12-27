import type { ClaimView, IssueListItem, IssueStatus, WorkflowState } from "@shipfr/contracts";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Plus } from "lucide-react";
import {
	memo,
	type ReactElement,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useMemo,
	useRef,
	useState,
} from "react";
import { acceptsDrop } from "../board.ts";
import { useGradual } from "../gradual.ts";
import {
	fileName,
	type IssueGroup,
	issueRef,
	liveClaim,
	progressText,
	visibleLabels,
} from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useStable } from "../lib/hooks.ts";
import type { MoveNotice } from "../moving.ts";
import { dropIndex } from "../order.ts";
import { issueTarget, listKey } from "../view.ts";
import { AssigneeDelegate } from "./assignee-delegate.tsx";
import { BlockedBadge } from "./blocked-badge.tsx";
import { ClaimBadge } from "./claim-badge.tsx";
import { FieldNoticeView } from "./edit-fields.tsx";
import { RowOpenIn } from "./open-in-button.tsx";
import { PickBox } from "./pick-box.tsx";
import { PriorityIcon } from "./priority-icon.tsx";
import { Progress } from "./progress.tsx";
import { DRAG_START_PX, SCROLL_EDGE_PX, SCROLL_STEP_PX } from "./row-drag.tsx";
import { StatusIcon } from "./status-icon.tsx";
import { WaitsBadge } from "./waits-badge.tsx";

/** A column's name in the DOM: its status, or empty for "No status". */
const columnKey = (status: IssueStatus | null): string => status ?? "";

/** Whether letting go here would be refused: over another column the workflow doesn't let the card into. */
const refused = (drag: Drag): boolean =>
	drag.over !== null && drag.over !== columnKey(drag.from) && !drag.accepts;

/**
 * A card being dragged: its ref and column, where the pointer is, and what letting go would do: put it at `to` among
 * the other cards of its own column, or move it to the column `over` names when the workflow allows (`accepts`).
 */
interface Drag {
	readonly key: string;
	readonly from: IssueStatus | null;
	/** The column under the pointer (`columnKey`), or null between and outside columns. */
	readonly over: string | null;
	readonly to: number;
	readonly accepts: boolean;
	readonly x: number;
	readonly y: number;
	/** Where the card was grabbed, from its top left corner, and its width: the ghost follows the pointer by these. */
	readonly dx: number;
	readonly dy: number;
	readonly width: number;
}

export interface IssueBoardProps {
	readonly columns: readonly IssueGroup[];
	/** The project's workflow states, for which columns a card may move to. */
	readonly states: readonly WorkflowState[];
	readonly project: string;
	/** The saved view the board is (ADR 0031), by the ref in its URL: its cards open issues over it. */
	readonly savedView?: string;
	readonly selected: string | null;
	readonly open: string | null;
	readonly now: number;
	readonly rowRef: (ref: string, element: HTMLAnchorElement | null) => void;
	readonly onFocusRow: (ref: string) => void;
	/** Opens quick create in a column's state (its +); none while the project can't be written. */
	readonly onCreateIn?: (status: string) => void;
	/**
	 * Moves the card `key` names to index `to` among the other cards of its column (`rankIssue`, as the list does). None
	 * while the board is sorted by anything but the manual order (SHIP-289.5): cards still move between columns.
	 */
	readonly onReorder?: (key: string, to: number) => void;
	/** Moves the card `key` names to another column (`editIssue` with `status`). */
	readonly onMove?: (key: string, status: IssueStatus) => void;
	/** Why the last column move didn't land: shown under its card (wireframe 02). */
	readonly notice: MoveNotice | null;
	readonly onDismissNotice: () => void;
	/** The element that says how to move a card from the keyboard, for the cards' `aria-describedby`. */
	readonly hintId?: string;
	/** The cards picked for a bulk edit (SHIP-337.10), by ref; with `onPick`, each card has its box. */
	readonly picked?: ReadonlySet<string>;
	/** Picks the card or unpicks it, or with `range` picks every card from the anchor to it (Shift-click). */
	readonly onPick?: (key: string, range: boolean) => void;
}

/** About a card's height and the gap under it: what a card not in the page yet keeps free. */
const CARD_HEIGHT = 108;

/**
 * Wireframe 02's board (SHIP-289.4): a column per workflow state, each with its cards in the project's manual order.
 * Every card is a link to its issue. A card is dragged within its column to put it in order, or to another column the
 * workflow allows to change its status; the keyboard's moves are the page's (`project-issues.tsx`).
 */
export function IssueBoard({
	columns,
	states,
	project,
	savedView,
	selected,
	open,
	now,
	rowRef,
	onFocusRow,
	onCreateIn,
	onReorder,
	onMove,
	notice,
	onDismissNotice,
	hintId,
	picked,
	onPick,
}: IssueBoardProps): ReactElement {
	const picking = picked !== undefined && picked.size > 0;
	const first = columns.find((column) => column.issues.length > 0)?.issues[0];
	const tabbable = selected ?? (first === undefined ? null : issueRef(first));
	const { drag, startDrag, swallowClick } = useCardDrag(states, onReorder, onMove);
	const writable = onMove !== undefined;
	const dismissNotice = useStable(onDismissNotice);
	const board = useRef<HTMLDivElement>(null);
	const refs = useMemo(() => columns.map((column) => column.issues.map(issueRef)), [columns]);
	const keys = useMemo(() => refs.flat(), [refs]);
	// Every column draws its first cards, then the rest, side by side: the count is one column's.
	const { limit, late } = useGradual({
		keys,
		total: Math.max(0, ...refs.map((column) => column.length)),
		needed:
			selected === null || selected === open
				? -1
				: Math.max(-1, ...refs.map((column) => column.indexOf(selected))),
		rowHeight: CARD_HEIGHT,
		scrolled: () =>
			Math.max(
				0,
				...[...(board.current?.querySelectorAll("[data-column-cards]") ?? [])].map(
					(cards) => cards.scrollTop,
				),
			),
	});
	const dragged =
		drag === null
			? undefined
			: columns.flatMap((column) => column.issues).find((issue) => issueRef(issue) === drag.key);
	const noticeShown =
		notice !== null &&
		columns.some((column) => column.issues.some((issue) => issueRef(issue) === notice.ref));
	return (
		<div
			data-issue-list=""
			data-issue-board=""
			data-dragging={drag === null ? undefined : ""}
			onClickCapture={swallowClick}
			className={cn(
				"flex min-h-0 flex-1 flex-col",
				drag !== null && (refused(drag) ? "cursor-not-allowed" : "cursor-grabbing"),
			)}
		>
			{notice === null || noticeShown ? null : (
				<div data-move-notice={notice.ref} className="mx-4 mt-2">
					<FieldNoticeView notice={{ ...notice, field: "status" }} onDismiss={onDismissNotice} />
				</div>
			)}
			<div
				ref={board}
				data-board-scroll=""
				className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4"
			>
				{columns.map((column, at) => {
					const key = columnKey(column.status);
					const id = `column-${column.status ?? "none"}`;
					const cards = refs[at] ?? [];
					const drawn = Math.min(limit, column.issues.length);
					const own = drag !== null && drag.from === column.status;
					const from = own ? cards.indexOf(drag.key) : -1;
					const over = drag !== null && drag.over === key;
					// A column another card is dragged over says whether it takes it; the others wait, dimmed if they wouldn't.
					const takes = drag === null || own ? null : acceptsDrop(states, drag.from, column.status);
					const lineAt = (index: number): "before" | "after" | null => {
						if (
							drag === null ||
							onReorder === undefined ||
							!over ||
							from < 0 ||
							drag.to === from ||
							index === from
						)
							return null;
						const among = index < from ? index : index - 1;
						if (among === drag.to) return "before";
						return among === cards.length - 2 && drag.to === cards.length - 1 ? "after" : null;
					};
					return (
						<section
							key={key}
							aria-labelledby={id}
							data-column={key}
							data-accepts={takes === null ? undefined : takes ? "yes" : "no"}
							data-over={over ? "" : undefined}
							className={cn(
								"flex w-72 shrink-0 flex-col rounded-md border border-transparent bg-muted/40 transition-[opacity,border-color,background-color] duration-100 ease-out",
								takes === false && "opacity-50",
								over && takes === true && "border-ring bg-muted",
							)}
						>
							<h2
								id={id}
								className="flex h-10 shrink-0 items-center gap-2 px-3 font-medium text-sm"
							>
								<StatusIcon status={column.status} />
								{column.label}
								<span className="font-normal text-muted-foreground tabular-nums">
									{column.issues.length}
								</span>
								{onCreateIn === undefined || column.status === null ? null : (
									<button
										type="button"
										data-create-in={column.status}
										aria-label={`New issue in ${column.label}`}
										title={`New issue in ${column.label}`}
										onClick={() => onCreateIn(column.status as string)}
										className="ml-auto rounded-sm p-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
									>
										<Plus className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
									</button>
								)}
							</h2>
							<ul
								aria-label={column.label}
								data-column-cards=""
								className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2"
							>
								{column.issues.slice(0, drawn).map((issue, index) => {
									const ref = cards[index] ?? issueRef(issue);
									return (
										<BoardItem
											key={issue.file}
											issue={issue}
											project={project}
											savedView={savedView}
											issueRef={ref}
											status={column.status}
											selected={ref === selected}
											open={ref === open}
											tabbable={ref === tabbable}
											claim={liveClaim(issue, now)}
											late={late(ref, index)}
											rowRef={rowRef}
											onFocusRow={onFocusRow}
											movable={writable && issue.state === "ok" && (issue.id ?? issue.uid) !== null}
											startDrag={startDrag}
											dragged={drag?.key === ref}
											line={drag === null ? null : lineAt(index)}
											picked={picked?.has(ref) === true}
											picking={picking}
											onPick={onPick}
											hintId={hintId}
											notice={notice?.ref === ref ? notice : null}
											onDismissNotice={dismissNotice}
										/>
									);
								})}
								{drawn === column.issues.length ? null : (
									// The cards still to come keep about their place, so the scrollbar is right.
									<li
										aria-hidden="true"
										data-cards-to-come=""
										className="shrink-0"
										style={{ height: (column.issues.length - drawn) * CARD_HEIGHT }}
									/>
								)}
							</ul>
						</section>
					);
				})}
			</div>
			{drag === null || dragged === undefined ? null : (
				<div
					aria-hidden="true"
					data-card-ghost=""
					ref={(element) => {
						if (element === null) return;
						element.style.left = `${drag.x - drag.dx}px`;
						element.style.top = `${drag.y - drag.dy}px`;
						element.style.width = `${drag.width}px`;
					}}
					className="pointer-events-none fixed z-50 rotate-1 opacity-95 shadow-popover"
				>
					<CardBody issue={dragged} claim={liveClaim(dragged, now)} />
				</div>
			)}
		</div>
	);
}

interface BoardItemProps {
	issue: IssueListItem;
	project: string;
	savedView: string | undefined;
	issueRef: string;
	/** The card's column. */
	status: IssueStatus | null;
	selected: boolean;
	open: boolean;
	tabbable: boolean;
	/** The live claim, not the clock it comes from, which would draw every card again. */
	claim: ClaimView | null;
	/** Whether the card comes in a later step of a long board (`gradual.ts`), so it doesn't fade in. */
	late: boolean;
	rowRef: IssueBoardProps["rowRef"];
	onFocusRow: IssueBoardProps["onFocusRow"];
	movable: boolean;
	startDrag: (event: ReactPointerEvent<HTMLElement>, key: string, from: IssueStatus | null) => void;
	dragged: boolean;
	/** Where the line goes that says where the dragged card would land. */
	line: "before" | "after" | null;
	/** Picked for a bulk edit: tinted, and said so. */
	picked: boolean;
	/** Something is picked, so every card shows its box. */
	picking: boolean;
	onPick: ((key: string, range: boolean) => void) | undefined;
	hintId: string | undefined;
	/** Why this card's last move didn't land. */
	notice: MoveNotice | null;
	onDismissNotice: () => void;
}

/** A card in its column. Memoised as the list's rows are (SHIP-410.1): only the cards that change are drawn again. */
const BoardItem = memo(function BoardItem(props: BoardItemProps): ReactElement {
	const { issue, issueRef: ref, movable, startDrag, line, picked, onPick, notice } = props;
	// As it came in: a card already here never fades because it moved.
	const [fades] = useState(!props.late);
	return (
		<li
			data-card={ref}
			data-drop={line ?? undefined}
			onPointerDown={movable ? (event) => startDrag(event, ref, props.status) : undefined}
			className={cn(
				"group/pick relative",
				fades && "animate-in fade-in [animation-duration:150ms]",
				props.dragged && "opacity-40",
			)}
		>
			{onPick === undefined ? null : (
				// Over the card's status, which its column already says.
				<PickBox
					label={issue.id ?? issue.title ?? ref}
					checked={picked}
					shown={props.picking}
					onPick={(range) => onPick(ref, range)}
					className="top-[11px] left-[13px]"
				/>
			)}
			{line === null ? null : (
				<span
					aria-hidden="true"
					className={cn(
						"pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-ring",
						line === "before" ? "-top-[5px]" : "-bottom-[5px]",
					)}
				/>
			)}
			<IssueCard {...props} />
			{issue.id === null ? null : (
				<RowOpenIn
					project={props.project}
					issue={ref}
					name={issue.id}
					tabbable={props.tabbable}
					className="top-1 right-1"
				/>
			)}
			{notice === null ? null : (
				<div data-move-notice={ref}>
					<FieldNoticeView
						notice={{ ...notice, field: "status" }}
						onDismiss={props.onDismissNotice}
					/>
				</div>
			)}
		</li>
	);
});

/** A card: status, ID and priority, the title, then what the list's row says beside it, and the assignee. */
function IssueCard({
	issue,
	project,
	savedView,
	issueRef: ref,
	selected,
	open,
	tabbable,
	claim,
	rowRef,
	onFocusRow,
	movable,
	hintId,
	picked,
	picking,
	onPick,
}: BoardItemProps): ReactElement {
	return (
		<Link
			{...issueTarget(project, "all", ref, savedView)}
			search
			state={{ fromList: listKey(project, "all", savedView) }}
			ref={(element) => rowRef(ref, element)}
			tabIndex={tabbable ? 0 : -1}
			aria-current={open ? "page" : undefined}
			data-issue={ref}
			data-selected={selected ? "" : undefined}
			aria-describedby={movable ? hintId : undefined}
			draggable={movable ? false : undefined}
			data-picked={picked ? "" : undefined}
			onFocus={() => onFocusRow(ref)}
			// Shift-click picks every card from the anchor to this one (SHIP-337.10), never opening a window.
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
				"block rounded-md border bg-background outline-none transition-colors duration-100 ease-out",
				"hover:border-ring/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-1 focus-visible:outline-ring",
				(selected || open) && "border-ring/60 bg-muted/60",
				picked && "border-ring",
				movable && "select-none",
			)}
		>
			<CardBody
				issue={issue}
				claim={claim}
				picked={picked}
				boxShown={onPick === undefined ? "never" : picking ? "always" : "hover"}
			/>
		</Link>
	);
}

/** What the list says about a file that isn't fine. */
const STATE_TEXT = { ok: null, read_only: "Read-only", invalid: "Invalid" } as const;

function CardBody({
	issue,
	claim,
	picked = false,
	boxShown = "never",
}: {
	issue: IssueListItem;
	claim: ClaimView | null;
	picked?: boolean;
	/** When the pick box covers the status icon: never, on hover, or always (something is picked). */
	boxShown?: "never" | "hover" | "always";
}): ReactElement {
	const labels = visibleLabels(issue.labels);
	const progress = progressText(issue.criteria_progress);
	const stateText = STATE_TEXT[issue.state];
	const troubled = issue.diagnostics.some((d) => d.severity !== "note");
	return (
		<span className="flex flex-col gap-1.5 rounded-md bg-background px-3 py-2.5 text-sm">
			<span className="flex items-center gap-2">
				<span
					className={cn(
						"flex",
						(picked || boxShown === "always") && "invisible",
						boxShown === "hover" && "group-hover/pick:invisible group-focus-within/pick:invisible",
					)}
				>
					<StatusIcon status={issue.status} blocked={issue.blocked} />
				</span>
				<span className="truncate font-mono text-muted-foreground text-xs">{issue.id ?? "-"}</span>
				<PriorityIcon priority={issue.priority} className="ml-auto" />
			</span>
			<span
				className={cn("line-clamp-2 font-medium", issue.title === null && "text-muted-foreground")}
			>
				{issue.title ?? fileName(issue.file)}
				{picked ? <span className="sr-only"> (selected)</span> : null}
			</span>
			<span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
				{stateText !== null || troubled ? (
					<span
						className={cn(
							"flex shrink-0 items-center gap-1",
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
				<WaitsBadge waits={issue.waits_on} />
				{claim === null ? null : <ClaimBadge claim={claim} />}
				{progress === null ? null : (
					<Progress checked={progress.checked} total={progress.total} label={progress.full} />
				)}
				{labels.shown.map((label) => (
					<span
						key={label}
						className="max-w-24 truncate rounded-sm border px-1.5 text-muted-foreground leading-5"
					>
						{label}
					</span>
				))}
				{labels.more > 0 ? (
					<span
						className="shrink-0 rounded-sm border px-1 text-muted-foreground leading-5"
						title={issue.labels.join(", ")}
					>
						+{labels.more}
					</span>
				) : null}
				<AssigneeDelegate assignee={issue.assignee} delegate={issue.delegate} className="ml-auto" />
			</span>
		</span>
	);
}

/**
 * Dragging a card (SHIP-289.4), with pointer events as the list's rows are: the button held and moved past
 * `DRAG_START_PX` starts it and a ghost of the card follows the pointer. Over its own column a line shows where it
 * lands among the other cards (by their middles); over another column, the column shows whether the workflow lets it
 * in. The board scrolls near its sides and a column near its ends; Esc cancels; letting go drops it, and nowhere, or
 * on a column that won't take it, does nothing. The click that ends a drag doesn't open the issue.
 */
function useCardDrag(
	states: readonly WorkflowState[],
	onReorder: IssueBoardProps["onReorder"],
	onMove: IssueBoardProps["onMove"],
): {
	readonly drag: Drag | null;
	readonly startDrag: (
		event: ReactPointerEvent<HTMLElement>,
		key: string,
		from: IssueStatus | null,
	) => void;
	readonly swallowClick: (event: {
		preventDefault: () => void;
		stopPropagation: () => void;
	}) => void;
} {
	const [drag, setDrag] = useState<Drag | null>(null);
	const dragged = useRef(false);

	const startDrag = useStable(
		(event: ReactPointerEvent<HTMLElement>, key: string, from: IssueStatus | null): void => {
			if (onMove === undefined) return;
			if (event.button !== 0 || event.pointerType === "touch") return;
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			const item = event.currentTarget;
			const board = item.closest<HTMLElement>("[data-issue-board]");
			const scroller = board?.querySelector<HTMLElement>("[data-board-scroll]") ?? null;
			const box = item.getBoundingClientRect();
			const startX = event.clientX;
			const startY = event.clientY;
			const grab = { dx: startX - box.left, dy: startY - box.top, width: box.width };
			const home = columnKey(from);
			let current: Drag | null = null;
			/** Esc ends the drag; the pointer's release still ends the gesture, without a drop or a click. */
			let cancelled = false;

			const columnAt = (x: number): HTMLElement | null => {
				if (board === null) return null;
				for (const column of board.querySelectorAll<HTMLElement>("[data-column]")) {
					const edge = column.getBoundingClientRect();
					if (x >= edge.left && x <= edge.right) return column;
				}
				return null;
			};
			const move = (e: PointerEvent): void => {
				if (cancelled) return;
				if (
					current === null &&
					Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_START_PX
				) {
					return;
				}
				e.preventDefault();
				if (scroller !== null) {
					const edge = scroller.getBoundingClientRect();
					if (e.clientX < edge.left + SCROLL_EDGE_PX) scroller.scrollBy(-SCROLL_STEP_PX, 0);
					else if (e.clientX > edge.right - SCROLL_EDGE_PX) scroller.scrollBy(SCROLL_STEP_PX, 0);
				}
				const column = columnAt(e.clientX);
				const over = column?.dataset.column ?? null;
				let to = current?.to ?? 0;
				let accepts = false;
				if (column !== null && over === home && onReorder !== undefined) {
					const cards = column.querySelector<HTMLElement>("[data-column-cards]");
					if (cards !== null) {
						const edge = cards.getBoundingClientRect();
						if (e.clientY < edge.top + SCROLL_EDGE_PX) cards.scrollBy(0, -SCROLL_STEP_PX);
						else if (e.clientY > edge.bottom - SCROLL_EDGE_PX) cards.scrollBy(0, SCROLL_STEP_PX);
						const middles = [...cards.children]
							.filter(
								(child): child is HTMLElement =>
									child instanceof HTMLElement &&
									// Not the room kept for the cards still to come.
									child.dataset.card !== undefined &&
									child.dataset.card !== key,
							)
							.map((child) => {
								const rect = child.getBoundingClientRect();
								return rect.top + rect.height / 2;
							});
						to = dropIndex(middles, e.clientY);
					}
				} else if (over !== null) {
					accepts = acceptsDrop(states, from, over === "" ? null : over);
				}
				current = { key, from, over, to, accepts, x: e.clientX, y: e.clientY, ...grab };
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
				if (!drop || cancelled) return;
				const { over, to, accepts } = current;
				if (over === home) {
					onReorder?.(key, to);
				} else if (over !== null && over !== "" && accepts) {
					onMove(key, over);
				}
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
