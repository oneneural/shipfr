import type { ServiceEvent } from "@shipfr/contracts";

/** Who last changed each issue's file while this page was open, by UID: a name, or words for a change outside ShipFR. */
const lastBy = new Map<string, string>();

/** Notes who made a change to an issue's file, for the conflict view's "theirs" (ADR 0020). Claims change no file. */
export function noteChange(event: ServiceEvent): void {
	if (event.type !== "change" || event.issue === null || event.issue.uid === null) return;
	if (event.kind !== "issue.edited" && event.kind !== "issue.created") return;
	const by =
		event.origin === "external"
			? "an editor or another tool"
			: "actor" in event && typeof event.actor === "string"
				? event.actor
				: null;
	if (by === null) lastBy.delete(event.issue.uid);
	else lastBy.set(event.issue.uid, by);
}

/** Who last changed the issue, when a change event this page saw said so. */
export function lastChangeBy(uid: string | null): string | null {
	return uid === null ? null : (lastBy.get(uid) ?? null);
}
