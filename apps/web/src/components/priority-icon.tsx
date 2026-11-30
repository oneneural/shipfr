import { PRIORITY_LABEL, type Priority } from "@shipfr/contracts";
import { ChevronDown, ChevronsUp, ChevronUp, CircleAlert, Minus } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

const ICON = {
	urgent: CircleAlert,
	high: ChevronsUp,
	medium: ChevronUp,
	low: ChevronDown,
} as const;

/** A priority's icon with its name for screen readers and on hover; a muted dash when there is none. */
export function PriorityIcon({
	priority,
	className,
}: {
	priority: Priority | null;
	className?: string;
}): ReactElement {
	const label = `Priority: ${priority === null ? "None" : PRIORITY_LABEL[priority]}`;
	const Icon = priority === null ? Minus : ICON[priority];
	return (
		<Icon
			role="img"
			aria-label={label}
			strokeWidth={1.5}
			className={cn(
				"size-3.5 shrink-0",
				priority === "urgent"
					? "text-destructive"
					: priority === null
						? "text-muted-foreground/50"
						: "text-foreground/80",
				className,
			)}
		>
			<title>{label}</title>
		</Icon>
	);
}

/** A priority as words, for the properties rail. */
export function priorityText(priority: Priority | null): string {
	return priority === null ? "None" : PRIORITY_LABEL[priority];
}
