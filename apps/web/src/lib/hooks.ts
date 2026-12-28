import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** The time now, updated every `everyMs`, so relative times ("18 m") move on while the page is open. */
export function useNow(everyMs: number): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), everyMs);
		return () => clearInterval(timer);
	}, [everyMs]);
	return now;
}

/** True once `on` has stayed true for `ms`: loading states show only after 150 ms (design guide). */
export function useDelayed(on: boolean, ms: number): boolean {
	const [shown, setShown] = useState(false);
	useEffect(() => {
		if (!on) {
			setShown(false);
			return;
		}
		const timer = setTimeout(() => setShown(true), ms);
		return () => clearTimeout(timer);
	}, [on, ms]);
	return shown;
}

/** An element's width in CSS pixels, kept current as it resizes; 0 before it is laid out. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const element = ref.current;
		if (element === null) return;
		setWidth(element.getBoundingClientRect().width);
		const observer = new ResizeObserver(([entry]) => {
			if (entry !== undefined) setWidth(entry.contentRect.width);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref]);
	return width;
}

/**
 * One function for the component's whole life that calls the latest `handler`, so a memoised row given it renders again
 * only when the row itself changes. For event handlers: never call it while rendering.
 */
export function useStable<A extends readonly unknown[], R>(
	handler: (...args: A) => R,
): (...args: A) => R {
	const latest = useRef(handler);
	useLayoutEffect(() => {
		latest.current = handler;
	});
	return useCallback((...args: A) => latest.current(...args), []);
}

/** Runs `then` when the component is left for good while `on` is true: not when it is only drawn anew in its place. */
export function useWhenLeft(on: boolean, then: () => void): void {
	const shown = useRef(false);
	const run = useStable(then);
	useEffect(() => {
		shown.current = true;
		return () => {
			shown.current = false;
			if (!on) return;
			window.setTimeout(() => {
				if (!shown.current) run();
			}, 0);
		};
	}, [on, run]);
}
