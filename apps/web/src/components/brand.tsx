import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

/** The Dispatch mark in the accent colour: green on light, lime on dark (docs/design/brand). */
export function Mark({ className }: { className?: string }): ReactElement {
	return (
		<svg viewBox="0 0 64 64" aria-hidden="true" className={cn("text-primary", className)}>
			<g transform="translate(1.2 -2.3)">
				<path
					fill="currentColor"
					d="M12 12H40Q43 12 45 14L54.5 22.1Q56.2 23.6 55.2 24.2L21.2 32.9Q19.8 33.3 19 31.8L10.7 15.1Q9.1 12 12 12ZM9 43.1L54.6 31.3Q56.6 30.8 55.7 32.6L48.2 45.8Q47.4 47.2 45.8 47.6L8.6 56.3Q6 56.9 6.4 54.2L7.8 44.8Q8 43.4 9 43.1Z"
				/>
			</g>
		</svg>
	);
}

/** The mark and the lowercase `shipfr` wordmark in Inter; `wordmarkClassName` can hide the word where space is short. */
export function Lockup({ wordmarkClassName }: { wordmarkClassName?: string }): ReactElement {
	return (
		<span className="flex items-center gap-1.5">
			<Mark className="size-5" />
			<span className={cn("font-[695] text-[15px] tracking-tight", wordmarkClassName)}>shipfr</span>
		</span>
	);
}
