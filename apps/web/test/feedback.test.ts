import { describe, expect, it } from "vitest";
import { feedbackHref } from "../src/feedback.ts";

// The Help menu's Send feedback (SHIP-366): the bug report form with the version, or the chooser without one.

describe("feedbackHref", () => {
	it("fills in the bug report form with the version the service runs, and nothing else", () => {
		const href = new URL(feedbackHref("0.12.0-pre.1"));
		expect(href.origin + href.pathname).toBe("https://github.com/oneneural/shipfr/issues/new");
		expect([...href.searchParams]).toEqual([
			["template", "bug_report.yml"],
			["version", "0.12.0-pre.1"],
		]);
	});

	it("opens the issue chooser while the version is unknown", () => {
		for (const version of [null, undefined, ""]) {
			expect(feedbackHref(version)).toBe("https://github.com/oneneural/shipfr/issues/new/choose");
		}
	});
});
