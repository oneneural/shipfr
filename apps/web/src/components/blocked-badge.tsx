import { BLOCKED_TYPE_LABEL, type BlockedType } from "@shipfr/contracts";
import type { ReactElement } from "react";
import { cn } from "../lib/cn.ts";

/** What a blocked issue's badge says: `Blocked · Decision`, or `Blocked` for a v1 file without a type (ADR 0012). */
export function blockedText(type: BlockedType | null): string {
	return type === null ? "Blocked" : `Blocked · ${BLOCKED_TYPE_LABEL[type]}`;
}

/**
 * The list's mark of a blocked issue, beside its title: the type in words, the note and next action on hover. The
 * state is kept while blocked, so the status icon beside it still says where the issue is.
 */
export function BlockedBadge({
	type,
	reason,
	nextAction,
	className,
}: {
	type: BlockedType | null;
	reason: string | null;
	nextAction: string | null;
	className?: string;
}): ReactElement {
	const hover = [reason, nextAction === null ? null : `Next: ${nextAction}`]
		.filter((line) => line !== null)
		.join("\n");
	return (
		<span
			data-blocked-badge={type ?? ""}
			title={hover === "" ? undefined : hover}
			className={cn(
				"inline-flex shrink-0 items-center gap-1 rounded-sm border border-destructive/40 px-1.5 text-destructive text-xs leading-5",
				className,
			)}
		>
			<span aria-hidden="true" className="size-1.5 rounded-full bg-destructive" />
			{blockedText(type)}
		</span>
	);
}
