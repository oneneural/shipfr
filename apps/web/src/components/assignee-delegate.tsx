import { Bot } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

/**
 * The assignee, and beside it the agent profile the work is delegated to (ADR 0029): the person stays accountable, the
 * profile does the work. The issue rows and the board's cards show it; the whole pair is in the title. `quiet`, a row's
 * cell, leaves no one empty and says "Unassigned" to screen readers only (SHIP-433.1).
 */
export function AssigneeDelegate({
	assignee,
	delegate,
	quiet = false,
	className,
}: {
	assignee: string | null;
	delegate: string | null;
	quiet?: boolean;
	className?: string;
}): ReactElement {
	const title =
		delegate === null
			? (assignee ?? undefined)
			: `${assignee ?? "Unassigned"}, delegated to ${delegate}`;
	return (
		<span className={cn("flex min-w-0 items-center gap-1", className)} title={title}>
			<span
				className={cn(
					"truncate",
					assignee === null ? "text-muted-foreground" : "text-foreground",
					quiet && assignee === null && "sr-only",
				)}
			>
				{assignee ?? "Unassigned"}
			</span>
			{delegate === null ? null : <DelegateMark delegate={delegate} />}
		</span>
	);
}

/** The delegate's mark: an agent's icon and its profile name, read as "delegated to" (ADR 0029). */
function DelegateMark({ delegate }: { delegate: string }): ReactElement {
	return (
		<span
			data-delegate={delegate}
			className="inline-flex min-w-0 shrink items-center gap-0.5 text-muted-foreground"
		>
			<Bot className="size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			<span className="sr-only">delegated to </span>
			<span className="truncate">{delegate}</span>
		</span>
	);
}
