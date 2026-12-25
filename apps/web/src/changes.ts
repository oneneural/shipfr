import type { ServiceEvent } from "@shipfr/contracts";

/** Who last changed each issue's file while this page was open, by UID: a name, or words for a change outside ShipFR. */
const lastBy = new Map<string, string>();

/** For each issue, by UID: its file's revision after the last change this page saw, and who last moved it. */
const movedBy = new Map<
	string,
	{ readonly revision: string | null; readonly status: string | null; readonly rank: string | null }
>();

/** Notes who made a change to an issue's file, for the conflict view's "theirs" (ADR 0020). Claims change no file. */
export function noteChange(event: ServiceEvent): void {
	// Changes were missed: nobody is named for what they may have moved.
	if (event.type === "resync") movedBy.clear();
	if (event.type !== "change" || event.issue === null || event.issue.uid === null) return;
	if (event.kind !== "issue.edited" && event.kind !== "issue.created") return;
	const by =
		event.origin === "external"
			? "an editor or another tool"
			: "actor" in event && typeof event.actor === "string"
				? event.actor
				: null;
	// A change made outside ShipFR doesn't say what it changed, so it may have moved the issue: nobody is named for it.
	const known = event.origin === "external" ? undefined : movedBy.get(event.issue.uid);
	movedBy.set(event.issue.uid, {
		revision: event.revision,
		status: event.fields?.includes("status") ? by : (known?.status ?? null),
		rank: event.fields?.includes("rank") ? by : (known?.rank ?? null),
	});
	if (by === null) lastBy.delete(event.issue.uid);
	else lastBy.set(event.issue.uid, by);
}

/** Who last changed the issue, when a change event this page saw said so. */
export function lastChangeBy(uid: string | null): string | null {
	return uid === null ? null : (lastBy.get(uid) ?? null);
}

/**
 * Who last changed the issue's status, or its place in the order, when this page's events say so for the file as it is
 * at `revision`; null when they don't, so nobody is named for a change the page hasn't heard of.
 */
export function movedLastBy(
	uid: string | null,
	field: "status" | "rank",
	revision: string | null,
): string | null {
	const known = uid === null ? undefined : movedBy.get(uid);
	return known === undefined || revision === null || known.revision !== revision
		? null
		: known[field];
}
