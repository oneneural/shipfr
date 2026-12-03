import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backlogBody, backlogMarkers, restoreBacklogBody } from "../src/index.ts";

const task = (text: string): string => backlogBody(text, { demote: true }).body;

describe("backlogBody", () => {
	it("removes marker lines with their line break and keeps the lines around them", () => {
		const source = [
			"",
			"## Description",
			"",
			"<!-- SECTION:DESCRIPTION:BEGIN -->",
			"Text.",
			"<!-- SECTION:DESCRIPTION:END -->",
			"",
			"## Final Summary",
			"",
			"<!-- SECTION:FINAL_SUMMARY:BEGIN -->",
			"Done.",
			"<!-- SECTION:FINAL_SUMMARY:END -->",
			"",
		].join("\n");
		const result = backlogBody(source, { demote: true });
		expect(result.body).toBe("\n## Description\n\nText.\n\n## Final Summary\n\nDone.\n");
		expect(result.markers).toBe(4);
	});

	it("turns criteria IDs into AC-n and DOD-n between their markers only", () => {
		const source = [
			"## Acceptance Criteria",
			"<!-- AC:BEGIN -->",
			"- [x] #1 First",
			"- [ ] #2 Second #3 stays",
			"<!-- AC:END -->",
			"",
			"## Definition of Done",
			"<!-- DOD:BEGIN -->",
			"- [ ] #1 Docs",
			"<!-- DOD:END -->",
			"",
			"- [ ] #4 outside any marker",
			"",
		].join("\n");
		const result = backlogBody(source, { demote: true });
		expect(result.body).toBe(
			[
				"## Acceptance Criteria",
				"- [x] AC-1 First",
				"- [ ] AC-2 Second #3 stays",
				"",
				"## Definition of Done",
				"- [ ] DOD-1 Docs",
				"",
				"- [ ] #4 outside any marker",
				"",
			].join("\n"),
		);
		expect(result.criteria).toBe(3);
	});

	it("moves headings inside a marked section down one level, outside fenced code", () => {
		const source = [
			"## Implementation Plan",
			"",
			"<!-- SECTION:PLAN:BEGIN -->",
			"Intro.",
			"",
			"## Open points",
			"### Sub",
			"   ##### Five",
			"```md",
			"## In a fence",
			"```",
			"~~~~",
			"## Still fenced",
			"~~~",
			"~~~~",
			"#hashtag is not a heading",
			"<!-- SECTION:PLAN:END -->",
			"",
			"## Not inside",
			"",
		].join("\n");
		const result = backlogBody(source, { demote: true });
		expect(result.body).toBe(
			[
				"## Implementation Plan",
				"",
				"Intro.",
				"",
				"### Open points",
				"#### Sub",
				"   ###### Five",
				"```md",
				"## In a fence",
				"```",
				"~~~~",
				"## Still fenced",
				"~~~",
				"~~~~",
				"#hashtag is not a heading",
				"",
				"## Not inside",
				"",
			].join("\n"),
		);
		expect(result.demoted).toBe(3);
		expect(result.unmovable).toStrictEqual([]);
	});

	it("reports level-1 and level-6 headings inside a section and leaves them", () => {
		const source = [
			"## Implementation Notes",
			"<!-- SECTION:NOTES:BEGIN -->",
			"# Top",
			"###### Deep",
			"<!-- SECTION:NOTES:END -->",
			"# Outside is fine",
			"",
		].join("\n");
		const result = backlogBody(source, { demote: true });
		expect(result.unmovable).toStrictEqual([
			{ line: 3, level: 1, text: "# Top" },
			{ line: 4, level: 6, text: "###### Deep" },
		]);
		expect(result.body).toBe("## Implementation Notes\n# Top\n###### Deep\n# Outside is fine\n");
	});

	it("keeps headings when told not to demote (decisions)", () => {
		const source =
			"## Context\n\n<!-- SECTION:CONTEXT:BEGIN -->\n## Inner\n<!-- SECTION:CONTEXT:END -->\n";
		const result = backlogBody(source, { demote: false });
		expect(result.body).toBe("## Context\n\n## Inner\n");
		expect(result.demoted).toBe(0);
	});

	it("keeps CRLF line breaks and a body without a final line break", () => {
		expect(task("a\r\n<!-- SECTION:X:BEGIN -->\r\n## H\r\n<!-- SECTION:X:END -->\r\nb")).toBe(
			"a\r\n### H\r\nb",
		);
	});

	it("leaves a body without markers byte for byte", () => {
		const source = "## Description\n\n## Heading\n\n```\n<!-- not a marker -->\n```\n";
		expect(task(source)).toBe(source);
		expect(task("")).toBe("");
	});
});

describe("restoreBacklogBody", () => {
	const fixtures = join(import.meta.dirname, "fixtures", "format-v1-records");

	it("maps ADR 0017's imported task body back to its Backlog.md source byte for byte", () => {
		const source = readFileSync(join(fixtures, "backlog-ship-13.7.md"), "utf8");
		const sourceBody = source.slice(source.indexOf("\n---\n") + 5);
		const imported = readFileSync(
			join(fixtures, "SHIP-13.7-prove-shipfr-works-with-the-network-off-and-script.md"),
			"utf8",
		);
		const importedBody = imported.slice(imported.indexOf("\n---\n") + 5);
		expect(task(sourceBody)).toBe(importedBody);
		expect(restoreBacklogBody(importedBody, backlogMarkers(sourceBody), { demote: true })).toBe(
			sourceBody,
		);
	});

	it("reverses markers, criteria IDs and demoted headings, leaving fenced code and other text", () => {
		const source = [
			"## Acceptance Criteria",
			"<!-- AC:BEGIN -->",
			"- [x] #1 First",
			"<!-- AC:END -->",
			"",
			"## Implementation Plan",
			"",
			"<!-- SECTION:PLAN:BEGIN -->",
			"## Open points",
			"```",
			"## not a heading",
			"```",
			"##### Deep",
			"<!-- SECTION:PLAN:END -->",
			"",
			"## Outside",
			"",
		].join("\n");
		const imported = task(source);
		expect(imported).toContain("### Open points");
		expect(restoreBacklogBody(imported, backlogMarkers(source), { demote: true })).toBe(source);
		// A changed byte shows: the restored body is no longer the source.
		expect(
			restoreBacklogBody(imported.replace("First", "Frist"), backlogMarkers(source), {
				demote: true,
			}),
		).not.toBe(source);
	});

	it("puts back a marker that ended the body without a line break, and CRLF lines", () => {
		const source =
			"## Description\r\n\r\n<!-- SECTION:DESCRIPTION:BEGIN -->\r\nText.\r\n<!-- SECTION:DESCRIPTION:END -->";
		const imported = task(source);
		expect(restoreBacklogBody(imported, backlogMarkers(source), { demote: true })).toBe(source);
	});
});
