import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ShipfrError } from "@shipfr/contracts";
import { applyBodyLines, bodyLines, readDescription } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { planDescription } from "../src/description.ts";

// SHIP-427: an issue's description, the text before the sections its page shows apart, written as that part alone.

const target = { shown: "ATL-1", file: ".shipfr/issues/ATL-1-one.md", bodyLine: 9 };

function planned(body: string, text: string) {
	return planDescription(body, text, target);
}

/** The body after the edit, in the file's own newline. */
function written(body: string, text: string, newline: "\n" | "\r\n" = "\n"): string {
	const plan = planned(body, text);
	if (!plan.ok) throw new Error(JSON.stringify(plan.error));
	if (plan.value.lines.length === 0) return body;
	const applied = applyBodyLines(body, plan.value.lines, newline);
	if (!applied.ok) throw new Error(applied.message);
	return applied.body;
}

function problem(body: string, text: string): ShipfrError {
	const plan = planned(body, text);
	if (plan.ok) throw new Error(`expected a refusal, got ${JSON.stringify(plan.value)}`);
	return plan.error;
}

const REST = "## Acceptance criteria\n\n- [ ] AC-1 One\n\n## Notes\n\nKept.\n";

describe("planDescription", () => {
	it("changes only the lines that differ", () => {
		const body = `\nOne.\n\nTwo.\n\n${REST}`;
		expect(written(body, "One.\n\nTwo, more.\n\nThree.")).toBe(
			`\nOne.\n\nTwo, more.\n\nThree.\n\n${REST}`,
		);
		expect(planned(body, "One.\n\nTwo, more.")).toMatchObject({
			value: { lines: [{ kind: "splice", line: 3, start: 3, end: 3, text: ", more" }] },
		});
		expect(planned(body, "\n\nOne.\n\nTwo.\n\n\n")).toMatchObject({ value: { lines: [] } });
	});

	it("keeps each line's own ending, and gives a new line its neighbour's", () => {
		const body = "One.\r\nTwo.\nThree.\r\n\r\n## Plan\nx\r\n";
		expect(written(body, "One.\nTwo and a half.\nThree.\nFour.")).toBe(
			"One.\r\nTwo and a half.\nThree.\r\nFour.\r\n\r\n## Plan\nx\r\n",
		);
		expect(written(body, "One.\nThree.")).toBe("One.\r\nThree.\r\n\r\n## Plan\nx\r\n");
	});

	it("keeps the blank lines around it when it is emptied, so the text put back gives the same bytes", () => {
		for (const [body, text, emptied] of [
			[`\nOne.\n\n${REST}`, "One.", `\n\n${REST}`],
			["\nOne.\n", "One.", "\n"],
			["\r\nOne.\r\n\r\n## Notes\r\n", "One.", "\r\n\r\n## Notes\r\n"],
		] as const) {
			expect(written(body, "")).toBe(emptied);
			expect(written(emptied, text)).toBe(body);
		}
	});

	it("writes one where there was none, with a blank line before a heading that follows", () => {
		expect(written("", "One.\nTwo.")).toBe("One.\nTwo.\n");
		expect(written("", "One.", "\r\n")).toBe("One.\r\n");
		expect(written("## Notes\n\nKept.\n", "One.")).toBe("One.\n\n## Notes\n\nKept.\n");
		expect(written("\r\n## Notes\r\n", "One.")).toBe("\r\nOne.\r\n\r\n## Notes\r\n");
	});

	it("keeps a body without a final newline without one", () => {
		expect(written("One.", "One.\n\nTwo.")).toBe("One.\n\nTwo.");
		expect(written("One.\nTwo.", "One.\nTwo, more.")).toBe("One.\nTwo, more.");
	});

	it("leaves the text after the known sections where it is", () => {
		const body = "One.\n\n## Plan\n\nx\n\n## Risks\n\nSome.\n";
		expect(written(body, "Two.")).toBe("Two.\n\n## Plan\n\nx\n\n## Risks\n\nSome.\n");
	});

	it.each([
		["## Plan", 3, "Plan"],
		["## acceptance criteria", 3, "acceptance criteria"],
		["## Final Summary", 3, "Final Summary"],
	])("refuses %s in the text, naming its line", (heading, line, section) => {
		for (const body of [`Old.\n\n${REST}`, REST, "", "\nOld.\n"]) {
			const refusal = problem(body, `New.\n\n${heading}\n\nmine\n`);
			expect(refusal, JSON.stringify(body)).toMatchObject({
				code: "invalid_input",
				details: { field: "description", reason: "section_heading", line },
			});
			expect(refusal.message).toContain(`## ${section}`);
		}
	});

	it("counts the line in the text as given, its blank first lines too", () => {
		expect(problem(`Old.\n\n${REST}`, "\n\nNew.\n## Plan").details).toMatchObject({ line: 4 });
		expect(problem(REST, "\n```\nx").details).toMatchObject({
			reason: "unclosed_fence",
			line: 2,
		});
	});

	it("takes other headings, one in a code block, and a second name that takes nothing over", () => {
		const text = "# Title\n\n## Why\n\nx\n\n```md\n## Plan\n```\n\n### Plan";
		expect(written(`Old.\n\n${REST}`, text)).toBe(`${text}\n\n${REST}`);
		const both = "## Implementation Plan\n\nOld one.";
		expect(written("One.\n\n## Plan\n\nx\n", both)).toBe(`${both}\n\n## Plan\n\nx\n`);
	});

	it("refuses a code block or an HTML comment left open, whatever follows", () => {
		for (const body of [`Old.\n\n${REST}`, "Old.\n"]) {
			expect(problem(body, "New.\n\n```js\nx").details).toMatchObject({
				reason: "unclosed_fence",
				line: 3,
			});
			expect(problem(body, "New.\n\n<!-- hidden\n\nx").details).toMatchObject({
				reason: "unclosed_html",
				line: 3,
			});
		}
		expect(written(`Old.\n\n${REST}`, "New.\n\n<!-- hidden -->\n\n<div>")).toContain("<div>\n\n##");
	});

	it("is the whole rest of a file whose code block is open, so a person can close it", () => {
		const body = "Why.\n\n```\ncode\n\n## Notes\n\nKept.\n";
		const closed = "Why.\n\n```\ncode\n```\n\n## Notes\n\nKept.";
		expect(written(body, closed)).toBe(`${closed}\n`);
		expect(written(body, "Why.\n\n```\nmore\n\n## Notes\n\nKept.")).toBe(
			"Why.\n\n```\nmore\n\n## Notes\n\nKept.\n",
		);
	});

	it("changes a line that holds a lone carriage return, and never writes a new one", () => {
		expect(written("one\rtwo\n", "one\rtwo, three")).toBe("one\rtwo, three\n");
		expect(problem("One.\n", "One.\n\na\rb").details).toMatchObject({ reason: "carriage_return" });
	});
});

/** Every Markdown fixture of the format as a body, and each in the forms a file can have. */
function bodies(): Map<string, string> {
	const root = join(import.meta.dirname, "../../markdown/test/fixtures");
	const found = new Map<string, string>();
	for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
		if (!name.endsWith(".md")) continue;
		const text = readFileSync(join(root, name), "utf8").replace(/^\uFEFF/, "");
		const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
		const lf = body.replaceAll("\r\n", "\n");
		found.set(name, body);
		found.set(`${name}, LF`, lf);
		found.set(`${name}, CRLF`, lf.replaceAll("\n", "\r\n"));
		found.set(`${name}, no final newline`, lf.replace(/\n+$/, ""));
		let at = 0;
		found.set(
			`${name}, mixed`,
			lf.replace(/\n/g, () => (at++ % 3 === 0 ? "\r\n" : "\n")),
		);
	}
	// Many fixtures share a body: each is read once.
	const seen = new Set<string>();
	for (const [name, body] of [...found]) {
		if (seen.has(body)) found.delete(name);
		seen.add(body);
	}
	found.set("a plan in a fence", "Why.\n\n```md\n## Plan\n\nx\n```\n\n## Plan\n\n1. Do it.\n");
	return found;
}

describe("a description written into any file (AC-4)", () => {
	const PIECES = [
		"A new line.",
		"",
		"## Why",
		"- [ ] a box",
		"```md\n## Plan\n```",
		"ünï😀",
		"### Plan",
		"  indented",
		"> quoted",
	];
	it("changes only the lines edited, and reads back as the text given", () => {
		let seed = 427;
		const random = (below: number): number => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return Math.floor((seed / 2147483648) * below);
		};
		let checked = 0;
		for (const [name, body] of bodies()) {
			const before = readDescription(body);
			for (let turn = 0; turn < 4; turn += 1) {
				const now = before.text === "" ? [] : before.text.split("\n");
				const kept = now.map(() => true);
				const next: { text: string; was: number | null }[] = now.map((text, was) => ({
					text,
					was,
				}));
				for (let edit = 0; edit <= random(3); edit += 1) {
					const at = random(next.length + 1);
					const drop = Math.min(random(3), next.length - at);
					for (const { was } of next.slice(at, at + drop)) if (was !== null) kept[was] = false;
					const piece = PIECES[random(PIECES.length)] ?? "";
					next.splice(at, drop, ...piece.split("\n").map((text) => ({ text, was: null })));
				}
				const text = next.map((line) => line.text).join("\n");
				const plan = planned(body, text);
				// An edit that cuts a fence in two is refused, and a refusal writes nothing.
				if (!plan.ok) {
					if (plan.error.code !== "invalid_input") expect.fail(`${name}: ${plan.error.message}`);
					continue;
				}
				const after = written(body, text);
				const where = `${name}, turn ${turn}: ${JSON.stringify(text)}`;
				const trimmed = text.replace(/^(?:[^\S\n]*\n)+/, "").replace(/(?:\n[^\S\n]*)+$/, "");
				const same = trimmed.trim() === "" ? "" : trimmed;
				if (!before.text.includes("```") && readDescription(after).text !== same) {
					expect.fail(`${where} read back as ${JSON.stringify(readDescription(after).text)}`);
				}
				// Everything before the description, and from the blank lines after it on, byte for byte.
				const lines = bodyLines(body);
				if (before.text !== "") {
					const lead = body.slice(0, lines[before.from]?.start);
					const rest = body.slice(lines[before.to]?.start ?? body.length);
					if (!after.startsWith(lead) || !after.endsWith(rest)) expect.fail(where);
				} else {
					const rest = body.slice(lines[before.limit]?.start ?? body.length);
					if (!after.endsWith(rest)) expect.fail(where);
				}
				// Each line kept, but the file's last, is there with its own ending, in order. A line taken out whose
				// text is still there on another line can't be told from that one, so such a turn says nothing here.
				const left = new Set(next.map((line) => line.text));
				if (now.some((line, i) => kept[i] === false && left.has(line))) continue;
				let from = 0;
				for (const [i, keep] of kept.entries()) {
					const line = lines[before.from + i];
					if (!keep || line === undefined || line.newline === "") continue;
					if ((now[i] ?? "").trim() === "") continue;
					const whole = body.slice(line.start, line.end) + line.newline;
					const at = after.indexOf(whole, from);
					if (at < 0) expect.fail(`${where} lost ${JSON.stringify(whole)}`);
					from = at + whole.length;
				}
				checked += 1;
			}
		}
		expect(checked).toBeGreaterThan(300);
	});
});
