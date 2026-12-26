import { CHANGELOG_MARKER, isGeneratedChangelog } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { diffLines } from "../src/line-diff.ts";
import { changelogMarkdown, releaseNotes } from "../src/release-notes.ts";

// The pure parts of ADR 0031's notes and changelog: the marker `--output` looks for, and the notes' lines.

describe("the changelog marker", () => {
	it("is a changelog ShipFR wrote only when the first line is the marker", () => {
		expect(isGeneratedChangelog(`${CHANGELOG_MARKER}\n\n# Changelog\n`)).toBe(true);
		expect(isGeneratedChangelog(`﻿${CHANGELOG_MARKER}\r\n# Changelog\r\n`)).toBe(true);
		expect(isGeneratedChangelog(`${CHANGELOG_MARKER}  \n`)).toBe(true);
		expect(isGeneratedChangelog("# Changelog\n")).toBe(false);
		expect(isGeneratedChangelog(`\n${CHANGELOG_MARKER}\n`)).toBe(false);
		expect(isGeneratedChangelog(`# Changelog\n${CHANGELOG_MARKER}\n`)).toBe(false);
		expect(isGeneratedChangelog("")).toBe(false);
	});
});

describe("release notes", () => {
	it("names an issue by its title on one line, and by its ID alone without one", () => {
		expect(
			releaseNotes([
				{ uid: "u1", id: "ATL-1", title: "Two\nlines  here", type: "feature" },
				{ uid: "u2", id: null, title: null, type: "feature" },
			]),
		).toBe("\n### Added\n\n- Two lines here (ATL-1)\n- u2\n");
		expect(releaseNotes([])).toBe("");
	});
});

describe("the changelog", () => {
	const release = (n: number, body: string) => ({
		id: `release-${n}`,
		uid: `u${n}`,
		file: `release-${n}.md`,
		version: `${n}.0.0`,
		status: "released",
		released_at: `2026-12-0${n}T09:00:00Z`,
		body,
	});

	it("ends a code block that a release's notes leave open, so older releases stay readable (SHIP-541)", () => {
		const markdown = changelogMarkdown([
			release(1, "Old.\n"),
			release(2, "New:\n\n````sh\nnpm i\n"),
			release(3, "```\nx\n```\n"),
		]);
		expect(markdown).toBe(
			`${CHANGELOG_MARKER}\n\n# Changelog\n\n## 3.0.0 (2026-12-03)\n\n\`\`\`\nx\n\`\`\`\n\n## 2.0.0 (2026-12-02)\n\nNew:\n\n\`\`\`\`sh\nnpm i\n\`\`\`\`\n\n## 1.0.0 (2026-12-01)\n\nOld.\n`,
		);
	});

	it("leaves a code block open in a list alone, since it ends with the list", () => {
		const notes = "- New:\n\n  ```\n  npm i";
		expect(changelogMarkdown([release(1, "Old.\n"), release(2, notes)])).toContain(
			`\n\n${notes}\n\n## 1.0.0 (2026-12-01)\n`,
		);
	});
});

describe("the line diff", () => {
	it("keeps common lines, and gives every line removed then added past its size limit", () => {
		expect(diffLines(["a", "b", "c"], ["a", "x", "c"])).toStrictEqual([
			{ op: " ", text: "a" },
			{ op: "-", text: "b" },
			{ op: "+", text: "x" },
			{ op: " ", text: "c" },
		]);
		const big = Array.from({ length: 1200 }, (_, i) => `line ${i}`);
		const lines = diffLines(big, big);
		expect(lines).toHaveLength(2400);
		expect(lines[0]).toStrictEqual({ op: "-", text: "line 0" });
		expect(lines[1200]).toStrictEqual({ op: "+", text: "line 0" });
	});
});
