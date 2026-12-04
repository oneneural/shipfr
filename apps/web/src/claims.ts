import type { HeldIssue } from "./issues.ts";
import { issueRef } from "./issues.ts";

/**
 * Resetting a project's claims from the browser (SHIP-289.9, ADR 0020): what the confirmation says, read from the
 * project's live claims as the list shows them, and what the service's answer adds to it.
 */

/** One holder and the issues it holds, in the order the status bar lists them. */
export interface Holder {
	readonly actor: string;
	readonly issues: readonly string[];
}

/** The holders of `held`, each once, with their issues in the list's order. */
export function holdersOf(held: readonly HeldIssue[]): readonly Holder[] {
	const byActor = new Map<string, string[]>();
	for (const { issue, claim } of held) {
		const issues = byActor.get(claim.actor);
		if (issues === undefined) byActor.set(claim.actor, [issueRef(issue)]);
		else issues.push(issueRef(issue));
	}
	return [...byActor].map(([actor, issues]) => ({ actor, issues }));
}

/** What the confirmation says before anything is sent. */
export interface ResetConfirmation {
	readonly title: string;
	readonly body: string;
	/** The confirm button's words; null when there is nothing to reset, so only Close is offered. */
	readonly confirm: string | null;
}

/** `n` claims in words: "1 live claim", "3 live claims". */
function liveClaims(n: number): string {
	return n === 1 ? "1 live claim" : `${n} live claims`;
}

/** "a", "a and b", "a, b and c". */
function listed(items: readonly string[]): string {
	if (items.length <= 1) return items.join("");
	return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The confirmation for resetting the claims of the project `ref`, which `held` names. */
export function resetConfirmation(ref: string, held: readonly HeldIssue[]): ResetConfirmation {
	const title = `Reset claims in ${ref}?`;
	if (held.length === 0) {
		return {
			title: `No claims in ${ref}`,
			body: `No one holds a claim in ${ref}, so there is nothing to reset.`,
			confirm: null,
		};
	}
	const holders = holdersOf(held).map(({ actor, issues }) => `${actor} (${issues.join(", ")})`);
	const each = holders.length === 1 ? "It" : "Each";
	return {
		title,
		body: `This ends ${liveClaims(held.length)}, held by ${listed(holders)}. ${each} must claim again before it can write; its next write answers that the claim was lost.`,
		confirm: held.length === 1 ? "Reset 1 claim" : `Reset ${held.length} claims`,
	};
}

/**
 * What to tell the person after the service answered that it ended `ended` claims, when the confirmation had shown
 * `shown`: nothing when they agree, else the real number (a claim was taken while they confirmed, or a lease the
 * browser still counted had ended by the service's clock).
 */
export function resetDifference(shown: number, ended: number): string | null {
	if (ended === shown) return null;
	const words = ended === 1 ? "1 claim" : `${ended} claims`;
	return ended > shown
		? `Ended ${words}, ${ended - shown} more than shown: a claim was taken while you confirmed.`
		: `Ended ${words}, ${shown - ended} fewer than shown: the rest had already ended.`;
}
