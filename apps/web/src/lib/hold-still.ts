import { type RefObject, useEffect } from "react";

/** The box that scrolls around an element: the page's body, or the pane's. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
	for (let box = element.parentElement; box !== null; box = box.parentElement) {
		if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
	}
	return null;
}

/**
 * Keeps an element where it is on the screen while the focus is in it, whatever arrives above it (a comment by somebody
 * else, a question): the box around it scrolls by as much as the element was moved, before anything is painted. An
 * element scrolled out of view is left alone. The browser's own anchoring can't do this, since it holds what is at the
 * top of the view, not the place a person types in.
 */
export function useHoldStill(target: RefObject<HTMLElement | null>): void {
	useEffect(() => {
		const element = target.current;
		if (element === null) return;
		let release: (() => void) | null = null;
		const hold = (): void => {
			const scroller = scrollerOf(element);
			if (release !== null || scroller === null) return;
			/** Where it is in the box's content, which scrolling doesn't change. */
			const place = (): number =>
				element.getBoundingClientRect().top -
				scroller.getBoundingClientRect().top +
				scroller.scrollTop;
			let at = place();
			const watch = new ResizeObserver(() => {
				const moved = place() - at;
				if (moved === 0) return;
				const top = at - scroller.scrollTop;
				at += moved;
				if (top < scroller.clientHeight && top + element.offsetHeight > 0) {
					scroller.scrollTop += moved;
				}
			});
			for (const child of scroller.children) watch.observe(child);
			const anchoring = scroller.style.overflowAnchor;
			scroller.style.overflowAnchor = "none";
			release = () => {
				watch.disconnect();
				scroller.style.overflowAnchor = anchoring;
				release = null;
			};
		};
		const leave = (event: FocusEvent): void => {
			if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return;
			release?.();
		};
		if (element.contains(document.activeElement)) hold();
		element.addEventListener("focusin", hold);
		element.addEventListener("focusout", leave);
		return () => {
			release?.();
			element.removeEventListener("focusin", hold);
			element.removeEventListener("focusout", leave);
		};
	}, [target]);
}
