import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readSections as coreSections } from "@shipfr/markdown";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/components/markdown.tsx";
import {
	type BodyPart,
	issueParts,
	linesOf,
	type PartLines,
	partText,
	readSections,
	startsIn,
} from "../src/issue-sections.ts";

/** Every Markdown fixture of the format, as bodies: what an issue's file may hold. */
function fixtureBodies(): Map<string, string> {
	const root = join(import.meta.dirname, "../../../packages/markdown/test/fixtures");
	const found = new Map<string, string>();
	for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
		if (!name.endsWith(".md")) continue;
		const text = readFileSync(join(root, name), "utf8");
		found.set(name, text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ""));
	}
	return found;
}

const AWKWARD: Readonly<Record<string, string>> = {
	empty: "",
	blank: "\n\n  \n",
	"two plans": "Intro\n\n## Plan\n\nFirst plan\n\n## Plan\n\nSecond plan\n",
	"both plan names": "## Implementation Plan\n\nBacklog's\n\n## Plan\n\nOurs\n",
	"two criteria sections":
		"## Acceptance criteria\n\n- [ ] AC-1 One\n\n## Why\n\nBecause\n\n## Acceptance Criteria ##\n\n- [ ] AC-2 Two\n",
	"a heading in a fence": "Text\n\n```md\n## Plan\nnot a plan\n```\n\n## Notes\n\nReal notes\n",
	"a heading in a comment": "Before\n\n<!--\n## Notes\nhidden words\n-->\n\nAfter the comment\n",
	"a heading in a quote": "> ## Plan\n> quoted words\n\n## Plan\n\nReal steps\n",
	"a heading in details":
		"<details>\n<summary>More</summary>\n\n## Notes\n\nfolded words\n\n</details>\n\nLast words\n",
	"a fence never closed": "## Plan\n\n```\ncode words\n\n## Notes\n\nstill code\n",
	"fences the two readers see apart":
		"Intro\n\n``` a`b\n## Plan\nwords one\n```\n## Notes\nwords two\n",
	"a fence in a list": "- item\n  ```\n  listed\n## Plan\n\nsteps\n",
	"a setext heading": "Title\n===\n\nwords\n\n## Notes\n\nNoted\n---\n\nmore notes\n",
	"a lone carriage return": "one\rtwo\n## Plan\rtail\n",
	"no final line break": "## Notes\nlast line",
	indented: " ## Plan\n\nnot a section\n\n## Notes\nyes\n",
};

const bodies = new Map<string, string>([...fixtureBodies(), ...Object.entries(AWKWARD)]);
for (const [name, body] of [...bodies]) {
	if (!body.includes("\r") && body.includes("\n")) {
		bodies.set(`${name}, CRLF`, body.replaceAll("\n", "\r\n"));
	}
}

/** The bodies in twenty groups, a test each: drawing them all takes a second alone, and too long on a loaded machine. */
const GROUPS = Array.from({ length: 20 }, (_, group) => ({
	group: group + 1,
	some: [...bodies].filter((_body, at) => at % 20 === group),
}));

const allParts = (body: string): PartLines[] => {
	const { description, parts } = issueParts(body);
	return [...(description === null ? [] : [description]), ...parts.values()];
};

const html = (body: string, only?: PartLines): string => {
	const of = issueParts(body);
	return renderToStaticMarkup(
		createElement(Markdown, {
			text: body,
			...(only === undefined ? {} : { part: { of, lines: only, name: "part" } }),
		}),
	);
};

/** A page's text in words, without the tags. */
const words = (markup: string): string[] =>
	markup
		.replace(/<[^>]+>/g, " ")
		.split(/\s+/)
		.filter((word) => word !== "")
		.sort();

describe("an issue's body in parts (SHIP-433.2)", () => {
	it("has fixtures to read", () => {
		expect(fixtureBodies().size).toBeGreaterThan(50);
	});

	it("finds the sections core finds, in every fixture", () => {
		for (const [name, body] of bodies) {
			const mine = readSections(linesOf(body));
			const core = coreSections(body);
			if (JSON.stringify(mine) !== JSON.stringify(core)) expect(mine, name).toStrictEqual(core);
		}
	});

	it("gives every line to exactly one part, but for the headings the page draws itself", () => {
		for (const [name, body] of bodies) {
			const parts = allParts(body);
			linesOf(body).forEach((line, at) => {
				const owners = parts.filter((part) => startsIn(part, at)).length;
				const heads = parts.filter((part) => part.without.includes(at)).length;
				if (owners + heads === 1) return;
				// Only a body of blank lines has none.
				if (body.trim() === "" && line.trim() === "") return;
				expect({ owners, heads }, `${name}, line ${at + 1}: ${line}`).toStrictEqual({
					owners: 1,
					heads: 0,
				});
			});
		}
	});

	it.each(GROUPS)(
		"draws every word once, in parts as in the whole body (group $group)",
		({ some }) => {
			expect(some.length).toBeGreaterThan(0);
			for (const [name, body] of some) {
				const whole = words(html(body));
				const parts = allParts(body);
				const shown = parts.map((part) => html(body, part));
				const lines = linesOf(body);
				const headings = parts.flatMap((part) =>
					part.without.flatMap((at) => {
						const line = lines[at] ?? "";
						// The page draws it: unless it was no heading to Markdown (in a comment), so another part shows it.
						return /<!--|<details|``` a/.test(body) &&
							shown.some((each) => each.includes(line.slice(3)))
							? []
							: words(html(line));
					}),
				);
				const drawn = [...shown.flatMap(words), ...headings].sort();
				if (drawn.join(" ") !== whole.join(" ")) expect(drawn, name).toStrictEqual(whole);
			}
		},
	);

	it("takes the plan core writes to and leaves a second one in the description", () => {
		const names = (body: string): Record<string, string> =>
			Object.fromEntries(
				[...issueParts(body).parts].map(([part, lines]): [BodyPart, string] => [
					part,
					partText(issueParts(body), lines).join(" ").trim(),
				]),
			);
		expect(names(AWKWARD["two plans"] ?? "")).toStrictEqual({ plan: "First plan" });
		expect(
			html(
				AWKWARD["two plans"] ?? "",
				issueParts(AWKWARD["two plans"] ?? "").description ?? undefined,
			),
		).toContain("Second plan");
		expect(names(AWKWARD["both plan names"] ?? "")).toStrictEqual({ plan: "Ours" });
		expect(names(AWKWARD["a heading in a fence"] ?? "")).toStrictEqual({ notes: "Real notes" });
		expect(Object.keys(names("## constructor\n\nx\n\n## __proto__\n\ny\n"))).toStrictEqual([]);
	});

	it("keeps a link and a footnote whose definition is in another part, either way", () => {
		const body = [
			"See the [spec] and a footnote[^1].",
			"",
			"[log]: https://example.com/log",
			"",
			"[^2]: Said in the description.",
			"",
			"## Notes",
			"",
			"Read the [log], as noted[^2].",
			"",
			"[spec]: https://example.com/spec",
			"",
			"[^1]: Said in the notes.",
			"",
		].join("\n");
		const { description, parts } = issueParts(body);
		const first = html(body, description ?? undefined);
		expect(first).toContain('href="https://example.com/spec"');
		expect(first).toContain("Said in the notes.");
		expect(first).not.toContain("Said in the description.");
		const notes = html(body, parts.get("notes"));
		expect(notes).toContain('href="https://example.com/log"');
		expect(notes).toContain("Said in the description.");
		expect(notes).not.toContain("[log]");
	});

	it("takes the first of two definitions, as the whole body does", () => {
		const body =
			"## Plan\n\n[a]: https://example.com/first\n\n## Notes\n\nGo to [a].\n\n[a]: https://example.com/second\n";
		expect(html(body)).toContain("example.com/first");
		expect(html(body, issueParts(body).parts.get("notes"))).toContain("example.com/first");
	});

	it("keeps each heading's ID as in the whole body", () => {
		const body =
			"### Steps\n\none\n\n## Plan\n\n### Steps\n\ntwo\n\n## Notes\n\n### Steps\n\nthree\n";
		expect(html(body, issueParts(body).parts.get("plan"))).toContain('id="md-steps-1"');
		expect(html(body, issueParts(body).parts.get("notes"))).toContain('id="md-steps-2"');
	});

	it("has no description when only its sections are written", () => {
		expect(issueParts("\n## Notes\n\nx\n").description).toBeNull();
		expect(issueParts("").description).toBeNull();
		expect(issueParts("Text\n").description).not.toBeNull();
	});
});
