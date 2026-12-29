import { readFileSync } from "node:fs";
import type { IssueDetail, IssueShow, ShipfrError } from "@shipfr/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { tickedShow, tickRefusal } from "../src/checklist.ts";
import { Markdown } from "../src/components/markdown.tsx";
import { bodyCriteria } from "../src/criteria.ts";
import { BODY, CRITERIA } from "./criteria-fixture.ts";

// SHIP-271.8: what the page shows at once when a box is ticked, and what it says when the tick is refused.

// The body starts on file line 10: AC-2 is file line 18, AC-3 (removed) 19, DOD-2 25, "Ask Dana" 29.
const SHOW = {
	issue: {
		body: BODY,
		body_line: 10,
		criteria: CRITERIA,
		criteria_progress: {
			acceptance_criteria: { checked: 1, total: 3 },
			definition_of_done: { checked: 1, total: 2 },
		},
		revision: "sha256:1",
	} as unknown as IssueDetail,
} as IssueShow;

describe("tickedShow", () => {
	it("flips the one character and the criterion's progress", () => {
		const ticked = tickedShow(SHOW, 18, true);
		expect(ticked?.issue.body).toBe(BODY.replace("- [ ] AC-2", "- [x] AC-2"));
		expect(ticked?.issue.criteria?.acceptance_criteria.items[1]?.checked).toBe(true);
		expect(ticked?.issue.criteria?.acceptance_criteria).toMatchObject({ checked: 2, total: 3 });
		expect(ticked?.issue.criteria_progress?.acceptance_criteria).toStrictEqual({
			checked: 2,
			total: 3,
		});
		expect(ticked?.issue.criteria?.definition_of_done).toBe(CRITERIA.definition_of_done);
		// Back again is the same issue.
		expect(ticked === null ? null : tickedShow(ticked, 18, false)?.issue.body).toBe(BODY);
	});

	it("finds a box by the pattern core finds it by", () => {
		const pattern = (path: string): string | undefined =>
			/^const TASK_ITEM = .*$/m.exec(
				readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8"),
			)?.[0];
		const core = pattern("packages/core/src/task-items.ts");
		expect(core).toBeDefined();
		expect(pattern("apps/web/src/checklist.ts")).toBe(core);
	});

	it("reads a line with very many quote marks once", () => {
		const of = (body: string) => ({ issue: { ...SHOW.issue, body, body_line: 1 } }) as IssueShow;
		const plain = Math.max(
			3,
			cpuOf(() => tickedShow(of("a ".repeat(20_000)), 1, true)),
		);
		for (const count of [30, 40_000]) {
			const show = of(`${"> ".repeat(count)}a`);
			expect(cpuOf(() => tickedShow(show, 1, true), 1)).toBeLessThan(plain * 20);
		}
		expect(tickedShow(of("> >  > - [ ] a"), 1, true)?.issue.body).toBe("> >  > - [x] a");
	});

	it("flips any other task item, keeps CRLF, and is null for a line with no box", () => {
		expect(tickedShow(SHOW, 29, true)?.issue.body).toBe(
			BODY.replace("- [ ] Ask Dana", "- [x] Ask Dana"),
		);
		const crlf = { ...SHOW, issue: { ...SHOW.issue, body: BODY.replace(/\n/g, "\r\n") } };
		expect(tickedShow(crlf, 29, true)?.issue.body).toBe(
			BODY.replace("- [ ] Ask Dana", "- [x] Ask Dana").replace(/\n/g, "\r\n"),
		);
		expect(tickedShow(SHOW, 11, true)).toBeNull();
		expect(tickedShow(SHOW, 9, true)).toBeNull();
		expect(tickedShow({ ...SHOW, issue: { ...SHOW.issue, body: null } }, 18, true)).toBeNull();
	});
});

describe("tickRefusal", () => {
	const error = (code: string, details?: Record<string, unknown>): ShipfrError =>
		({ code, category: "conflict", message: "No.", details }) as unknown as ShipfrError;

	it("says the issue changed, who holds the claim, or what went wrong", () => {
		expect(tickRefusal(error("conflict.stale_revision"), "ATL-44", "AC-2")).toStrictEqual({
			kind: "stale",
			message:
				"ATL-44 changed since this page read it, so the box wasn't changed. It now shows the latest.",
		});
		expect(
			tickRefusal(error("conflict.claim_held", { actor: "agent-a", via: "mcp" }), "ATL-44", "AC-2"),
		).toStrictEqual({
			kind: "claimed",
			message: "agent-a (mcp) holds ATL-44's claim, so only they can tick AC-2.",
		});
		expect(tickRefusal(error("validation.failed"), "ATL-44", null)).toStrictEqual({
			kind: "failed",
			message: "No.",
		});
	});
});

describe("boxes that tick", () => {
	const html = renderToStaticMarkup(
		createElement(Markdown, {
			text: BODY,
			criteria: bodyCriteria(CRITERIA, 10),
			ticking: { bodyLine: 10, tick: () => undefined },
		}),
	);

	it("enables every box but a removed criterion's, and gives other items their file line", () => {
		const boxes = [...html.matchAll(/<input type="checkbox"[^>]*>/g)].map((m) => m[0]);
		expect(boxes).toHaveLength(7);
		expect(boxes.filter((box) => box.includes('disabled=""'))).toHaveLength(1);
		expect(html).toMatch(/data-criterion="AC-3"[^>]*>.*?<input type="checkbox" disabled=""/);
		expect(html).toMatch(
			/<li data-task-line="29" data-checked="false"[^>]*><span[^>]*><input type="checkbox" aria-labelledby="([^"]+)"[^>]*>.*?<span id="\1">Ask Dana about link previews<\/span>/,
		);
	});
});
