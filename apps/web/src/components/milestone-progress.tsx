import type { MilestoneProgress } from "@shipfr/contracts";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";
import { milestonePercent, milestoneProgressText } from "../milestones.ts";

/** How far a milestone's issues are: a thin bar of the done share, then `done/total`; the counts in words on hover. */
export function MilestoneProgressBar({
	progress,
	className,
}: {
	progress: MilestoneProgress;
	className?: string;
}): ReactElement {
	const percent = milestonePercent(progress);
	const complete = progress.total > 0 && progress.done === progress.total;
	const label = milestoneProgressText(progress);
	return (
		<span
			data-milestone-progress={`${progress.done}/${progress.total}`}
			className={cn("flex min-w-0 items-center gap-2", className)}
			title={label}
		>
			<span
				className="relative h-1.5 min-w-10 flex-1 overflow-hidden rounded-full bg-muted in-data-selected:bg-border"
				aria-hidden="true"
			>
				<span
					className={cn(
						"absolute inset-y-0 left-0 rounded-full",
						complete ? "bg-status-done" : "bg-primary",
						PERCENT_WIDTH[Math.round(percent / 5)],
					)}
				/>
			</span>
			<span className="sr-only">{label}</span>
			<span
				className="w-16 shrink-0 text-right font-mono text-muted-foreground text-xs tabular-nums"
				aria-hidden="true"
			>
				{progress.done}/{progress.total}
			</span>
		</span>
	);
}

/**
 * The bar's width in steps of 5 %, as classes: the page's CSP allows no inline styles (Base UI's CSP mode), so a
 * width can't be set from a number at run time.
 */
const PERCENT_WIDTH: readonly string[] = [
	"w-0",
	"w-[5%]",
	"w-[10%]",
	"w-[15%]",
	"w-[20%]",
	"w-[25%]",
	"w-[30%]",
	"w-[35%]",
	"w-[40%]",
	"w-[45%]",
	"w-[50%]",
	"w-[55%]",
	"w-[60%]",
	"w-[65%]",
	"w-[70%]",
	"w-[75%]",
	"w-[80%]",
	"w-[85%]",
	"w-[90%]",
	"w-[95%]",
	"w-full",
];
