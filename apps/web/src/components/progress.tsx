import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

/**
 * How far a list of items is checked, as a small ring filling clockwise from the top, then `checked/total` in mono.
 * Done (all checked) draws in the done colour. Decorative beside its text; `label` is the accessible name.
 */
export function Progress({
	checked,
	total,
	label,
	className,
}: {
	checked: number;
	total: number;
	label: string;
	className?: string;
}): ReactElement {
	const share = total === 0 ? 0 : checked / total;
	const done = total > 0 && checked === total;
	// A circle of radius 5 has a circumference of 10π; the dash draws the checked share of it.
	const length = 10 * Math.PI;
	return (
		<span
			className={cn(
				"inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums",
				done ? "text-status-done" : "text-muted-foreground",
				className,
			)}
			title={label}
		>
			<svg viewBox="0 0 14 14" className="size-3" aria-hidden="true">
				<circle
					cx="7"
					cy="7"
					r="5"
					fill="none"
					stroke="currentColor"
					strokeOpacity="0.3"
					strokeWidth="2"
				/>
				{share > 0 ? (
					<circle
						cx="7"
						cy="7"
						r="5"
						fill="none"
						stroke="currentColor"
						strokeWidth="2"
						strokeDasharray={`${share * length} ${length}`}
						transform="rotate(-90 7 7)"
					/>
				) : null}
			</svg>
			<span className="sr-only">{label}</span>
			<span aria-hidden="true">
				{checked}/{total}
			</span>
		</span>
	);
}
