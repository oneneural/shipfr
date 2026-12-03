import type { CriteriaSection, Criterion, IssueCriteria, SectionProgress } from "@shipfr/contracts";

/** A criterion where the body shows it, with the section it is in. */
export interface BodyCriterion extends Criterion {
	readonly section: CriteriaSection;
}

/**
 * An issue's acceptance criteria and Definition of Done as the body's rendering needs them (ADR 0012): each item by the
 * body line it is on, 1-based as Markdown positions count, and each section's progress. Core reads the sections; the
 * page only places what core read.
 */
export interface BodyCriteria {
	readonly items: ReadonlyMap<number, BodyCriterion>;
	readonly progress: Readonly<Record<CriteriaSection, SectionProgress>>;
}

/**
 * Places each criterion on its body line: `line` counts from the file's first line and `bodyLine` is the file line the
 * body starts on, so body line 1 is file line `bodyLine`. Null when the issue has no items in either section.
 */
export function bodyCriteria(
	criteria: IssueCriteria | null,
	bodyLine: number | null,
): BodyCriteria | null {
	if (criteria === null || bodyLine === null) return null;
	const { acceptance_criteria: ac, definition_of_done: dod } = criteria;
	if (ac.items.length === 0 && dod.items.length === 0) return null;
	const items = new Map<number, BodyCriterion>();
	for (const [section, list] of [
		["acceptance_criteria", ac],
		["definition_of_done", dod],
	] as const) {
		for (const item of list.items) items.set(item.line - bodyLine + 1, { ...item, section });
	}
	return {
		items,
		progress: {
			acceptance_criteria: { checked: ac.checked, total: ac.total },
			definition_of_done: { checked: dod.checked, total: dod.total },
		},
	};
}

/** `AC-2: text` or `AC-2 text` at the start of an item's first text, as the file writes it; the ID shows apart. */
const LEADING_ID = /^\s*(?:AC|DOD)-[1-9][0-9]*:? +/;

/** An item's first text without its ID, which the page shows apart; unchanged when it doesn't start with one. */
export function withoutId(text: string): string {
	return text.replace(LEADING_ID, "");
}

/** What a criterion's box says to a screen reader: its ID (or "Item"), its text, and that it was removed. */
export function criterionLabel(item: Criterion): string {
	return `${item.id ?? "Item"}: ${item.text}${item.removed ? " (removed)" : ""}`;
}
