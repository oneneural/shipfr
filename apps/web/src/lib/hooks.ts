import { type RefObject, useEffect, useState } from "react";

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
