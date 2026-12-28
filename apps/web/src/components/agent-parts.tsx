import {
	type Diagnostic,
	type ExecutionOverlap,
	type ExecutionRunner,
	type ExecutionState,
	type ExecutionWorkspace,
	overlapText,
	runnerText,
	workspaceText,
} from "@shipfr/contracts";
import { AlertTriangle, Clock, GitBranch } from "lucide-react";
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
	icon = true,
}: {
	iso: string | null;
	className?: string;
	/** The clock before it; left out in a sentence. */
	icon?: boolean;
}): ReactElement {
	const now = useNow(1_000);
	if (iso === null) return <span className={cn("text-muted-foreground", className)}>never</span>;
	return (
		<span
			data-heartbeat={iso}
			title={`Last heard from ${fullTime(iso)}`}
			className={cn(
				"tabular-nums",
				icon && "inline-flex items-center gap-1.5 font-mono",
				className,
			)}
		>
			{icon ? <Clock className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" /> : null}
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

/**
 * What runs an execution and where it works (ADR 0030), in the words the CLI uses: "Run by herdr pane-3" and the
 * branch, worktree and isolation of its latest Workspace entry. Nothing when neither is recorded.
 */
export function ExecutionPlace({
	runner,
	workspace,
	className,
}: {
	runner: ExecutionRunner | null;
	workspace: ExecutionWorkspace | null;
	className?: string;
}): ReactElement | null {
	if (runner === null && workspace === null) return null;
	return (
		<span
			className={cn(
				"flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground text-xs",
				className,
			)}
		>
			{workspace === null ? null : (
				<span
					className="inline-flex min-w-0 items-center gap-1.5"
					data-execution-workspace=""
					title={workspace.source === "told" ? "As the runner told it" : "Read from Git"}
				>
					<GitBranch className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
					<span className="truncate font-mono">{workspaceText(workspace)}</span>
				</span>
			)}
			{runner === null ? null : (
				<span className="truncate" data-execution-runner="">
					Run by {runnerText(runner)}
				</span>
			)}
		</span>
	);
}

/**
 * The other live attempts an execution overlaps (ADR 0030): one warning line each, naming the attempt and the shared
 * paths (all of them on hover). Advisory: it never says the work is free of conflicts, so nothing shows when none.
 */
export function ExecutionOverlaps({
	overlaps,
	className,
}: {
	overlaps: readonly ExecutionOverlap[];
	className?: string;
}): ReactElement | null {
	if (overlaps.length === 0) return null;
	return (
		<ul
			className={cn("flex min-w-0 flex-col gap-0.5 text-xs", className)}
			data-execution-overlaps=""
		>
			{overlaps.map((overlap) => (
				<li
					key={`${overlap.kind} ${overlap.execution.uid}`}
					className="flex min-w-0 items-center gap-1.5"
					data-execution-overlap={overlap.kind}
					title={overlap.paths.length === 0 ? undefined : overlap.paths.join("\n")}
				>
					<AlertTriangle
						className="size-3.5 shrink-0 text-status-progress"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="sr-only">Warning: </span>
					<span className="truncate">
						{overlap.kind === "shared_worktree" ? "Same worktree: " : "Overlap: "}
						{overlapText(overlap)}
					</span>
				</li>
			))}
		</ul>
	);
}

/**
 * Where an execution's file says otherwise than this computer's record, which the page shows (ADR 0014): who runs it, or
 * whether it ended, or that its file is gone, as after a `git pull`. One warning line each; nothing when they agree.
 */
export function ExecutionMismatches({
	diagnostics,
	className,
}: {
	diagnostics: readonly Diagnostic[];
	className?: string;
}): ReactElement | null {
	const found = diagnostics.filter(
		({ code }) =>
			code === "execution.holder_mismatch" ||
			code === "execution.state_mismatch" ||
			code === "execution.missing",
	);
	if (found.length === 0) return null;
	return (
		<ul className={cn("flex min-w-0 flex-col gap-0.5 text-xs", className)}>
			{found.map((one) => (
				<li key={one.code} className="flex min-w-0 gap-1.5" data-execution-mismatch={one.code}>
					<AlertTriangle
						className="mt-px size-3.5 shrink-0 text-status-progress"
						strokeWidth={1.5}
						aria-hidden="true"
					/>
					<span className="min-w-0 break-words">
						<span className="sr-only">Warning: </span>
						{one.message}
					</span>
				</li>
			))}
		</ul>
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
