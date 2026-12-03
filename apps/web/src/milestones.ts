import type { MilestoneProgress, MilestoneSummary } from "@shipfr/contracts";

/** A milestone's progress in words: `3 of 12 done`, with the open and canceled counts when there are any. */
export function milestoneProgressText(progress: MilestoneProgress): string {
	if (progress.total === 0 && progress.canceled === 0) return "No issues";
	const parts = [`${progress.done} of ${progress.total} done`];
	if (progress.open > 0) parts.push(`${progress.open} open`);
	if (progress.canceled > 0) parts.push(`${progress.canceled} canceled`);
	return parts.join(" · ");
}

/** The share of a milestone's issues that are done, 0 to 100, rounded down (0 when it has none). */
export function milestonePercent(progress: Pick<MilestoneProgress, "done" | "total">): number {
	return progress.total === 0 ? 0 : Math.floor((progress.done / progress.total) * 100);
}

/**
 * What a milestone marked done still holds (ADR 0017: done is a person's call, whatever its issues' states): the
 * count of its open issues in words, or null when it is open or has none open.
 */
export function doneWithOpen(
	milestone: Pick<MilestoneSummary, "status" | "progress">,
): string | null {
	if (milestone.status !== "done" || milestone.progress.open === 0) return null;
	const open = milestone.progress.open;
	return `Marked done with ${open} open ${open === 1 ? "issue" : "issues"}`;
}

/**
 * What a milestone goes by in a URL: its ID, else its UID (`showMilestone` takes either); null for a file with
 * neither, which can't be opened.
 */
export function milestoneRef(milestone: Pick<MilestoneSummary, "id" | "uid">): string | null {
	return milestone.id ?? milestone.uid;
}
