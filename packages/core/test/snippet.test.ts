import { plainText } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import type { IndexHeading, MarkedText } from "../src/ports.ts";
import { SNIPPET_CHARS, snippetAround, snippetHead } from "../src/snippet.ts";

// SHIP-311.1: a hit's snippet is plain text around its matches, bounded, inside the section the match is in, with the
// matched words as ranges and the nearest heading above them named.

/** A body as the index holds it, with every occurrence of `words` marked, as FTS5's highlight() would. */
function body(
	markdown: string,
	...words: string[]
): { marked: MarkedText; headings: IndexHeading[] } {
	const plain = plainText(markdown);
	const highlights: [number, number][] = [];
	for (const word of words) {
		for (const match of plain.text.matchAll(new RegExp(`\\b${word}\\b`, "giu"))) {
			highlights.push([match.index, match.index + match[0].length]);
		}
	}
	highlights.sort((a, b) => a[0] - b[0]);
	return {
		marked: { text: plain.text, highlights },
		headings: plain.headings.map(({ at, end, text }) => ({ at, end, text })),
	};
}

/** The snippet with its ranges as the words they mark. */
function words(markdown: string, title: string | null, ...match: string[]) {
	const { marked, headings } = body(markdown, ...match);
	const snippet = snippetAround(marked, headings, title);
	if (snippet === null) return null;
	return {
		text: snippet.text,
		heading: snippet.heading,
		marked: snippet.highlights.map(([start, end]) => snippet.text.slice(start, end)),
	};
}

const filler = (n: number, word = "filler"): string =>
	Array.from({ length: n }, () => word).join(" ");

describe("snippetAround", () => {
	it("is the whole section when it is short, with no ellipsis and the heading named", () => {
		expect(
			words("# Runbook\n\n## Recovery\n\nRestore the *backup* first.\n", "Runbook", "backup"),
		).toEqual({ text: "Restore the backup first.", heading: "Recovery", marked: ["backup"] });
	});

	it("names no heading above the first one, or when the heading is the title", () => {
		expect(
			words("Restore the backup.\n\n## Later\n\nMore.\n", "Doc", "backup")?.heading,
		).toBeNull();
		expect(words("# Runbook\n\nRestore the backup.\n", "Runbook", "backup")?.heading).toBeNull();
	});

	it("never runs into the next section, or back across the heading", () => {
		const snippet = words(
			"## Before\n\nThe end of the section before.\n\n## Recovery\n\nRestore the backup.\n\n## After\n\nNext steps.\n",
			"Doc",
			"backup",
		);
		expect(snippet).toEqual({
			text: "Restore the backup.",
			heading: "Recovery",
			marked: ["backup"],
		});
	});

	it("shows a matched heading itself, with the start of its section", () => {
		expect(words("Intro.\n\n## Backup policy\n\nKeep three copies.\n", null, "backup")).toEqual({
			text: "Backup policy Keep three copies.",
			heading: "Backup policy",
			marked: ["Backup"],
		});
	});

	it("is bounded, cut at words with an ellipsis on each cut side", () => {
		const snippet = words(`${filler(60)} the backup ${filler(60)}\n`, null, "backup");
		expect(snippet?.text.startsWith("…filler ")).toBe(true);
		expect(snippet?.text.endsWith(" filler…")).toBe(true);
		expect(snippet?.text.length).toBeLessThanOrEqual(SNIPPET_CHARS + 2);
		expect(snippet?.marked).toEqual(["backup"]);
	});

	it("has no ellipsis on a side that ends where the section does", () => {
		const start = words(`The backup ${filler(60)}\n`, null, "backup");
		expect(start?.text.startsWith("The backup")).toBe(true);
		expect(start?.text.endsWith("…")).toBe(true);
		const end = words(`${filler(60)} the backup.\n`, null, "backup");
		expect(end?.text.startsWith("…")).toBe(true);
		expect(end?.text.endsWith("the backup.")).toBe(true);
		// Room left at the end is used before the match.
		expect(end?.text.length).toBeGreaterThan(SNIPPET_CHARS - 20);
	});

	it("goes where most matches are, the earliest on a tie", () => {
		const snippet = words(
			`A restore here. ${filler(40)} restore the backup now. ${filler(40)} backup alone.\n`,
			null,
			"restore",
			"backup",
		);
		expect(snippet?.marked).toEqual(["restore", "backup"]);
		expect(snippet?.text).toContain("restore the backup now.");
	});

	it("keeps ranges true after collapsing white space across lines", () => {
		const snippet = words(
			"- one backup\n- two\n\n| Name | Backup |\n| - | - |\n| a | b |\n",
			null,
			"backup",
		);
		expect(snippet?.text).toBe("one backup two Name Backup a b");
		expect(snippet?.marked).toEqual(["backup", "Backup"]);
	});

	it("keeps UTF-16 ranges true around wide characters", () => {
		const snippet = words("🚀 Café 🚀 backup 🚀\n", null, "backup");
		expect(snippet?.marked).toEqual(["backup"]);
	});

	it("is null when no match is in the body", () => {
		expect(words("Nothing here.\n", "Backup", "backup")).toBeNull();
	});
});

describe("snippetHead", () => {
	it("is the start of the body, without the title's own heading, bounded", () => {
		const { marked, headings } = body(`# Runbook\n\nRestore ${filler(60)}\n`);
		const snippet = snippetHead(marked.text, headings, "Runbook");
		expect(snippet.text.startsWith("Restore filler")).toBe(true);
		expect(snippet.text.endsWith("…")).toBe(true);
		expect(snippet.text.length).toBeLessThanOrEqual(SNIPPET_CHARS + 1);
		expect(snippet).toMatchObject({ highlights: [], heading: null });
	});

	it("keeps a first heading that isn't the title", () => {
		const { marked, headings } = body("## Context\n\nWhy.\n");
		expect(snippetHead(marked.text, headings, "Doc").text).toBe("Context Why.");
	});

	it("is empty for an empty body", () => {
		expect(snippetHead("", [], null).text).toBe("");
	});

	it("is empty when the title's heading is longer than the text it is given (SHIP-639)", () => {
		const long = "word ".repeat(94).trim();
		for (const source of [`# ${long}\n\nBelow.\n`, `${long}\n===\n\nBelow.\n`]) {
			const { marked, headings } = body(source);
			const snippet = snippetHead(marked.text.slice(0, 400), headings, long);
			expect(snippet).toEqual({ text: "", highlights: [], heading: null });
		}
	});
});
