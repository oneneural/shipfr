import type { IssueStatus, WorkflowCategory } from "@shipfr/contracts";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";
import { statusCategory, statusLabel, useStates } from "../statuses.ts";

/** Drawn by the state's category (ADR 0012), so a renamed or added state still draws as what it means. */
const COLOUR: Readonly<Record<WorkflowCategory, string>> = {
	backlog: "text-muted-foreground",
	unstarted: "text-muted-foreground",
	started: "text-status-progress",
	review: "text-status-review",
	done: "text-status-done",
	canceled: "text-muted-foreground",
};

/**
 * A status as the design guide draws it, by its category in the project's states (`StatesContext`): an empty circle (To Do), half-filled (In Progress), a circle with a dot
 * (Review), filled with a check (Done), and a dashed circle when the status can't be read. The blocked flag is a small
 * red badge. Lucide has no half-filled circle, so these are drawn here. The label is the accessible name.
 */
export function StatusIcon({
	status,
	blocked = false,
	className,
	state,
}: {
	status: IssueStatus | null;
	blocked?: boolean;
	className?: string;
	/** The state's label and category as the service gave them (a search hit's), over `StatesContext`'s. */
	state?: { readonly label: string; readonly category: WorkflowCategory } | null;
}): ReactElement {
	const states = useStates();
	const named = status === null ? "No status" : (state?.label ?? statusLabel(status, states));
	const label = `${named}${blocked ? ", blocked" : ""}`;
	const category = status === null ? null : (state?.category ?? statusCategory(status, states));
	return (
		<svg
			viewBox="0 0 16 16"
			role="img"
			aria-label={label}
			className={cn(
				"size-3.5 shrink-0",
				category === null ? "text-muted-foreground" : COLOUR[category],
				className,
			)}
		>
			<title>{label}</title>
			<Shape category={status === null ? null : (category ?? "unstarted")} />
			{blocked ? (
				<circle
					cx="13"
					cy="3"
					r="2.6"
					className="fill-destructive stroke-background"
					strokeWidth="1.5"
				/>
			) : null}
		</svg>
	);
}

function Shape({ category }: { category: WorkflowCategory | null }): ReactElement {
	const ring = (
		<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
	);
	switch (category) {
		case null:
			return (
				<circle
					cx="8"
					cy="8"
					r="6.25"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					strokeDasharray="2.5 2.4"
				/>
			);
		case "backlog":
			return (
				<circle
					cx="8"
					cy="8"
					r="6.25"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					strokeDasharray="1 2.2"
				/>
			);
		case "unstarted":
			return ring;
		case "canceled":
			return (
				<>
					{ring}
					<path
						d="M5.5 10.5 L10.5 5.5"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
					/>
				</>
			);
		case "started":
			return (
				<>
					{ring}
					<path d="M8 3.5 A4.5 4.5 0 0 1 8 12.5 Z" fill="currentColor" />
				</>
			);
		case "review":
			return (
				<>
					{ring}
					<circle cx="8" cy="8" r="2.5" fill="currentColor" />
				</>
			);
		case "done":
			return (
				<>
					<circle cx="8" cy="8" r="7" fill="currentColor" />
					<path
						d="M5 8.2 L7.1 10.2 L11 6"
						fill="none"
						className="stroke-background"
						strokeWidth="1.6"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</>
			);
	}
}
