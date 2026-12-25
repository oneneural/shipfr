import {
	type ReactElement,
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useRef,
	useState,
} from "react";
import { cn } from "../lib/cn.ts";
import { useStable } from "../lib/hooks.ts";
import { dropIndex } from "../order.ts";

// Dragging a row to a new place in its group: the issue list's (SHIP-289.3) and the milestones page's (SHIP-347.2).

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

/** Where the line goes that says where the dragged row would land, for the row at `index` of a group's `refs`. */
export function dropLine(
	drag: Drag | null,
	refs: readonly string[],
	index: number,
): "before" | "after" | null {
	const from = drag === null ? -1 : refs.indexOf(drag.key);
	if (drag === null || from < 0 || drag.to === from || index === from) return null;
	// Above the row now at its index among the others, or below the last.
	const among = index < from ? index : index - 1;
	if (among === drag.to) return "before";
	return among === refs.length - 2 && drag.to === refs.length - 1 ? "after" : null;
}

/** The line itself, in a row that is `relative`; nothing when `at` is null. */
export function DropLine({ at }: { at: "before" | "after" | null }): ReactElement | null {
	if (at === null) return null;
	return (
		<span
			aria-hidden="true"
			className={cn(
				"pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-ring",
				at === "before" ? "-top-px" : "-bottom-px",
			)}
		/>
	);
}

/**
 * Dragging a row within its group (SHIP-289.3), with pointer events: the button held and moved past `DRAG_START_PX`
 * starts it, a line shows where the row lands among the others (by their middles), the list scrolls near its edges,
 * Esc cancels and letting go drops it. The click that ends a drag doesn't open the row. Each row is a `[data-row]`
 * child of its group's list.
 */
export function useRowDrag(
	/** The element that scrolls the rows. */
	scrollerSelector: string,
	onReorder: ((key: string, to: number) => void) | undefined,
): {
	readonly drag: Drag | null;
	readonly startDrag: (event: ReactPointerEvent<HTMLElement>, key: string) => void;
	readonly swallowClick: (event: {
		preventDefault: () => void;
		stopPropagation: () => void;
	}) => void;
} {
	const [drag, setDrag] = useState<Drag | null>(null);
	const dragged = useRef(false);

	// The same function for the hook's life, so the memoised rows given it don't render again (SHIP-410.1).
	const startDrag = useStable((event: ReactPointerEvent<HTMLElement>, key: string): void => {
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
				(child): child is HTMLElement => child instanceof HTMLElement && child.dataset.row !== key,
			);
		};
		const scroller = item.closest<HTMLElement>(scrollerSelector);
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
			// The click this pointerup makes would open the row.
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
	});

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
