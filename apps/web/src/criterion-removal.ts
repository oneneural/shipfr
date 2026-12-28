import { answerLost } from "@shipfr/client";
import type { CriteriaSection, Criterion, IssueShow, Outcome } from "@shipfr/contracts";
import { newKey, unreachableText } from "./edits.ts";

/** How a criterion is removed: the issue as the page has it, a fresh read of it, and the write. */
export interface RemovalFile {
	readonly shown: () => IssueShow | undefined;
	readonly read: () => Promise<IssueShow | "gone" | null>;
	readonly send: (revision: string, key: string) => Promise<Outcome<unknown>>;
}

/** How often one removal is sent again because something else in the file changed meanwhile. */
const RESENDS = 5;

function itemIn(show: IssueShow, section: CriteriaSection, id: string): Criterion | undefined {
	return show.issue.criteria?.[section].items.find((item) => item.id === id);
}

/**
 * Removes one criterion as the person saw it (SHIP-429); answers what went wrong, or null once it is removed. A file
 * that changed since is read again: the removal goes out again when that ID still has the same words, and is told when
 * it hasn't, since the person agreed to remove those words. A lost answer goes again under the same key.
 */
export async function removeCriterion(
	file: RemovalFile,
	section: CriteriaSection,
	id: string,
	text: string,
): Promise<string | null> {
	let show: IssueShow | "gone" | null | undefined = file.shown();
	for (let sent = 1; ; sent += 1) {
		if (show === "gone") return "The issue was removed or moved, so nothing was written.";
		if (show == null) return "The issue can't be read now, so nothing was written.";
		const item = itemIn(show, section, id);
		if (item?.removed) return null;
		if (item?.text !== text || show.issue.revision === null) {
			return `${id} changed since you read it, so it wasn't removed. The page now shows it as it is.`;
		}
		const key = newKey();
		let outcome = await file.send(show.issue.revision, key);
		if (answerLost(outcome)) outcome = await file.send(show.issue.revision, key);
		if (outcome.ok) {
			await file.read();
			return null;
		}
		const { error } = outcome;
		const lost = answerLost(outcome) || error.code === "conflict.idempotency_pending";
		if (!lost && (error.code !== "conflict.stale_revision" || sent > RESENDS)) {
			return unreachableText(error) ?? error.message;
		}
		show = await file.read();
		if (!lost) continue;
		if (show !== null && show !== "gone" && itemIn(show, section, id)?.removed) return null;
		return `ShipFR didn't answer, so ${id} may have been removed. Try again.`;
	}
}
