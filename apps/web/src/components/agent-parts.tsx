import type { ExecutionState } from "@shipfr/contracts";
import { AlertTriangle, Clock } from "lucide-react";
import type { ReactElement } from "react";
import { heartbeatAgo } from "../agents.ts";
import { fullTime } from "../issues.ts";
import { cn } from "../lib/cn.ts";
import { useNow } from "../lib/hooks.ts";

/**
 * The parts the agents view, an issue's Agent work and the execution page share (SHIP-314.1): a heartbeat's age that
 * moves on each second, the "Waiting for you" badge and the live dot. A heartbeat is recency, never proof of
 * progress (DESIGN.md), so nothing here says "working".
 */

/** How long ago `iso` was (`12 s ago`), moving on each second, with the full time on hover. */
export function HeartbeatAgo({
	iso,
	className,
}: {
	iso: string | null;
	className?: string;
}): ReactElement {
	const now = useNow(1_000);
	if (iso === null) return <span className={cn("text-muted-foreground", className)}>never</span>;
	return (
		<span
			data-heartbeat={iso}
			title={`Last heard from ${fullTime(iso)}`}
			className={cn("inline-flex items-center gap-1.5 font-mono tabular-nums", className)}
		>
			<Clock className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
			{heartbeatAgo(iso, now)}
		</span>
	);
}

/** The mark of an agent that waits on a person (wireframe 05): an outlined badge with a warning sign. */
export function WaitingBadge(): ReactElement {
	return (
		<span
			data-waiting-badge=""
			className="inline-flex shrink-0 items-center gap-1.5 rounded-sm border border-status-progress/60 px-2 font-medium text-xs leading-6"
		>
			<AlertTriangle
				className="size-3.5 shrink-0 text-status-progress"
				strokeWidth={1.5}
				aria-hidden="true"
			/>
			Waiting for you
		</span>
	);
}

/** The live dot beside an agent: a slow pulse while it was heard from lately, static grey once quiet. */
export function AgentDot({ quiet }: { quiet: boolean }): ReactElement {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"size-1.5 shrink-0 rounded-full",
				quiet
					? "bg-muted-foreground"
					: "bg-status-done motion-safe:animate-pulse [animation-duration:2s]",
			)}
		/>
	);
}

/** An execution's state in words, as the CLI names them. */
export const EXECUTION_STATE_LABEL: Readonly<Record<ExecutionState, string>> = {
	running: "Running",
	waiting: "Waiting",
	submitted: "Submitted",
	released: "Released",
	revoked: "Revoked",
	expired: "Lease ran out",
	reset: "Claims reset",
	orphaned: "Orphaned",
};
