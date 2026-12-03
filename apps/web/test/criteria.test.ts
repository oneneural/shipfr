import type { IssueCriteria } from "@shipfr/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/components/markdown.tsx";
import { bodyCriteria, criterionLabel, withoutId } from "../src/criteria.ts";

// ADR 0012's ATL-44 example: the body starts on file line 10, so AC-1 (file line 17) is body line 8.
const BODY = `
## Goal

Anyone with the link sees the trip, read-only, without an account.

## Acceptance criteria

- [x] AC-1 The link opens the trip without signing in.
- [ ] AC-2 A revoked link says the trip is no longer shared.
- [ ] AC-3 ~~The link expires after seven days.~~
- [ ] AC-4: The owner revokes the link from the \`trip\` page.

## Definition of Done

- [x] DOD-1 Tests cover the change
- [ ] DOD-2 The docs the change affects are updated

## Notes

- [ ] Ask Dana about link previews
`;

const CRITERIA: IssueCriteria = {
	acceptance_criteria: {
		items: [
			{
				id: "AC-1",
				text: "The link opens the trip without signing in.",
				checked: true,
				removed: false,
				line: 17,
			},
			{
				id: "AC-2",
				text: "A revoked link says the trip is no longer shared.",
				checked: false,
				removed: false,
				line: 18,
			},
			{
				id: "AC-3",
				text: "The link expires after seven days.",
				checked: false,
				removed: true,
				line: 19,
			},
			{
				id: "AC-4",
				text: "The owner revokes the link from the `trip` page.",
				checked: false,
				removed: false,
				line: 20,
			},
		],
		checked: 1,
		total: 3,
	},
	definition_of_done: {
		items: [
			{ id: "DOD-1", text: "Tests cover the change", checked: true, removed: false, line: 24 },
			{
				id: "DOD-2",
				text: "The docs the change affects are updated",
				checked: false,
				removed: false,
				line: 25,
			},
		],
		checked: 1,
		total: 2,
	},
	checked_is_self_reported: true,
};

const render = (criteria: IssueCriteria | null, bodyLine: number | null): string =>
	renderToStaticMarkup(
		createElement(Markdown, { text: BODY, criteria: bodyCriteria(criteria, bodyLine) }),
	);

describe("bodyCriteria", () => {
	it("places each item on its body line, with its section, and keeps each section's progress", () => {
		const placed = bodyCriteria(CRITERIA, 10);
		expect(
			[...(placed?.items.entries() ?? [])].map(([line, item]) => [line, item.id, item.section]),
		).toStrictEqual([
			[8, "AC-1", "acceptance_criteria"],
			[9, "AC-2", "acceptance_criteria"],
			[10, "AC-3", "acceptance_criteria"],
			[11, "AC-4", "acceptance_criteria"],
			[15, "DOD-1", "definition_of_done"],
			[16, "DOD-2", "definition_of_done"],
		]);
		expect(BODY.split("\n")[8 - 1]).toBe("- [x] AC-1 The link opens the trip without signing in.");
		expect(placed?.progress).toStrictEqual({
			acceptance_criteria: { checked: 1, total: 3 },
			definition_of_done: { checked: 1, total: 2 },
		});
	});

	it("is null without a body or without items", () => {
		expect(bodyCriteria(null, 10)).toBeNull();
		expect(bodyCriteria(CRITERIA, null)).toBeNull();
		const none = { items: [], checked: 0, total: 0 };
		expect(
			bodyCriteria(
				{ acceptance_criteria: none, definition_of_done: none, checked_is_self_reported: true },
				10,
			),
		).toBeNull();
	});

	it("strips only a leading ID, with or without its colon", () => {
		expect(withoutId(" AC-2 A revoked link")).toBe("A revoked link");
		expect(withoutId("DOD-12: Docs")).toBe("Docs");
		expect(withoutId(" Ask Dana")).toBe(" Ask Dana");
		expect(
			criterionLabel({ id: "AC-3", text: "Expires", checked: false, removed: true, line: 1 }),
		).toBe("AC-3: Expires (removed)");
	});
});

describe("criteria in the body", () => {
	it("shows each item with its box, its ID apart, and removed ones struck through and said so", () => {
		const html = render(CRITERIA, 10);
		const items = [...html.matchAll(/<li data-criterion="([^"]*)"[^>]*>(.*?)<\/li>/g)];
		expect(items.map((m) => m[1])).toStrictEqual([
			"AC-1",
			"AC-2",
			"AC-3",
			"AC-4",
			"DOD-1",
			"DOD-2",
		]);
		const ac1 = items[0]?.[0] ?? "";
		expect(ac1).toContain('data-checked="true"');
		expect(ac1).toMatch(
			/<input type="checkbox"[^>]*disabled=""[^>]*aria-label="AC-1: The link opens[^>]*checked=""/,
		);
		// The ID shows once, apart from the text.
		expect(ac1.replace(/<[^>]+>/g, "|")).toContain(
			"|AC-1||The link opens the trip without signing in.|",
		);
		const ac3 = items[2]?.[0] ?? "";
		expect(ac3).toContain('data-removed="true"');
		expect(ac3).toContain("<del");
		expect(ac3).toContain(">Removed</span>");
		// Inline Markdown in the text still renders; the colon after the ID goes with it.
		const ac4 = items[3]?.[0] ?? "";
		expect(ac4).toContain(">trip</code>");
		expect(ac4.replace(/<[^>]+>/g, "")).not.toContain(":");
		// Only one box per item: GFM's own is replaced.
		expect(ac1.match(/<input/g)).toHaveLength(1);
	});

	it("puts each section's progress on its heading, and leaves other task lists as they were", () => {
		const html = render(CRITERIA, 10);
		expect(html).toMatch(
			/<h2[^>]*>Acceptance criteria<span[^>]*title="Acceptance criteria: 1 of 3 checked"/,
		);
		expect(html).toMatch(
			/<h2[^>]*>Definition of Done<span[^>]*title="Definition of Done: 1 of 2 checked"/,
		);
		expect(html).toMatch(/<h2[^>]*>Goal<\/h2>/);
		expect(html).toMatch(/<h2[^>]*>Notes<\/h2>/);
		expect(html).toMatch(
			/<li class="relative pl-6[^"]*"><input type="checkbox" disabled=""[^>]*\/> Ask Dana/,
		);
	});

	it("renders the body as before when there is nothing to place", () => {
		expect(render(null, null)).not.toContain("data-criterion");
	});
});
