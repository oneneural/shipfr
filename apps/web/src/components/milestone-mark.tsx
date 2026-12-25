import type { MilestoneStatus } from "@shipfr/contracts";
import { Flag } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

/** A milestone's flag: the accent and filled for the current one, the done colour once it is marked done. */
export function MilestoneIcon({
	status,
	current = false,
}: {
	status: MilestoneStatus | null;
	current?: boolean;
}): ReactElement {
	return (
		<Flag
			className={cn(
				"size-4 shrink-0",
				current
					? "fill-current text-primary"
					: status === "done"
						? "text-status-done"
						: "text-muted-foreground",
			)}
			strokeWidth={1.5}
			aria-hidden="true"
		/>
	);
}

/** Says a milestone is the current one: the first open one in the project's order (`byWork`). */
export function CurrentMark(): ReactElement {
	return (
		<span
			data-milestone-current=""
			className="shrink-0 rounded-sm border border-primary/60 px-1.5 font-medium text-foreground text-xs leading-[18px]"
		>
			Current
		</span>
	);
}
