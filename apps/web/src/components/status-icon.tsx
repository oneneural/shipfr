import { type IssueStatus, STATUS_LABEL } from "@shipfr/contracts";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

const COLOUR: Readonly<Record<IssueStatus, string>> = {
	todo: "text-muted-foreground",
	in_progress: "text-status-progress",
	review: "text-status-review",
	done: "text-status-done",
};

/**
 * A status as the design guide draws it: an empty circle (To Do), half-filled (In Progress), a circle with a dot
 * (Review), filled with a check (Done), and a dashed circle when the status can't be read. The blocked flag is a small
 * red badge. Lucide has no half-filled circle, so these are drawn here. The label is the accessible name.
 */
export function StatusIcon({
	status,
	blocked = false,
	className,
}: {
	status: IssueStatus | null;
	blocked?: boolean;
	className?: string;
}): ReactElement {
	const label = `${status === null ? "No status" : STATUS_LABEL[status]}${blocked ? ", blocked" : ""}`;
	return (
		<svg
			viewBox="0 0 16 16"
			role="img"
			aria-label={label}
			className={cn(
				"size-3.5 shrink-0",
				status === null ? "text-muted-foreground" : COLOUR[status],
				className,
			)}
		>
			<title>{label}</title>
			<Shape status={status} />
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

function Shape({ status }: { status: IssueStatus | null }): ReactElement {
	const ring = (
		<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
	);
	switch (status) {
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
		case "todo":
			return ring;
		case "in_progress":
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
