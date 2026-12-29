import { DEFAULT_LIMITS } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { readCriteria } from "../src/criteria.ts";
import { postProgress } from "../src/execution-posts.ts";
import { markdownTable } from "../src/import-markdown.ts";
import { parseSectionAsk } from "../src/sections.ts";
import { planTaskItem } from "../src/task-items.ts";

// SHIP-551: a run of line ends, blanks or quote marks that the rest of a pattern doesn't follow is read once. A pattern
// that can read it in two ways tries every mix of them, so its time doubles with each more, for all projects.

const section = (text: string) => parseSectionAsk({ name: "Notes", mode: "append", text });
const task = (line: string) =>
	planTaskItem(readCriteria(line), 1, { line: 1, checked: true }, "ATL-1");
const imported = (section: string) =>
	markdownTable([{ path: "plan.md", bytes: new TextEncoder().encode(`## One\n\n${section}\n`) }], {
		split: "heading",
		headingLevel: 2,
		documentBytes: DEFAULT_LIMITS.document_bytes,
	});
// Refused before anything is read, since the line holds a line separator.
const posted = (links: string) =>
	postProgress(
		{} as never,
		{} as never,
		{
			ref: "ATL-1",
			body: `Going on.\n\n### Links\n\n${links}`,
		} as never,
	);

describe("a text's time is in step with its length", () => {
	// A few more than a slow pattern can take at once, then very many.
	it.each<[string, (text: string) => unknown, string, string, number]>([
		["Windows line ends inside a note", section, "a", "\r\n", 26],
		["line ends inside a note", section, "a", "\n", 26],
		["quote marks before a task item", task, "", "> ", 30],
		["blanks inside a key's line", imported, "Owner: a", " ", 1_500],
		["blanks before a key's value", imported, "Owner:", " ", 1_500],
		["blanks inside a list's item", posted, "- ", " ", 1_500],
	])("%s", (_, read, before, piece, few) => {
		const after = "\u2028b";
		const plain = Math.max(
			3,
			cpuOf(() => read(`${before}${"a ".repeat(20_000)}${after}`)),
		);
		expect(cpuOf(() => read(before + piece.repeat(few) + after), 1)).toBeLessThan(plain * 20);
		expect(cpuOf(() => read(before + piece.repeat(40_000) + after), 1)).toBeLessThan(plain * 20);
	});
});

describe("what is read stays the same", () => {
	it("a note loses the line ends at its end, whatever they are, and keeps those inside", () => {
		const given = "\r\n \r\nOne\r\n\r\n\rtwo \n\r\r\n\n";
		expect(section(given)).toMatchObject({ ok: true, value: { lines: ["One", "", "", "two "] } });
		expect(section(`a${"\r\n".repeat(10_000)}`)).toMatchObject({ value: { lines: ["a"] } });
		expect(section("a\r\n\r\n ")).toMatchObject({ value: { lines: ["a", "", " "] } });
	});

	const random = (pieces: readonly string[], start: number): (() => string) => {
		let seed = start;
		const next = (below: number): number => {
			seed = (seed * 48_271) % 2_147_483_647;
			return seed % below;
		};
		return () => Array.from({ length: next(12) }, () => pieces[next(pieces.length)]).join("");
	};

	it("a note's text is what the pattern that was here gave, for every mix of blanks and line ends", () => {
		const next = random(["\r", "\n", "\r\n", " ", "\t", "\u00A0", "a"], 3);
		for (let round = 0; round < 3_000; round += 1) {
			const text = round === 0 ? "" : `b${next()}`;
			const lines = text.replace(/(?:\r?\n|\r)+$/, "").split(/\r?\n|\r/);
			const got = section(text);
			if (text === "" ? got.ok : !got.ok || got.value.lines.join("|") !== lines.join("|"))
				expect(got, JSON.stringify(text)).toMatchObject({ value: { lines } });
		}
	});

	it("a task item is found behind quote marks with and without blanks", () => {
		for (const before of ["", "  ", ">", "> ", ">>", "> > ", " >  >\t> ", ">   "]) {
			const plan = task(`${before}- [ ] One`);
			const start = before.length + 3;
			expect(plan, before).toMatchObject({ ok: true, value: { lines: [{ start }] } });
		}
		for (const line of ["> > One", "> >- One", "a > - [ ] One", "> -[ ] One"])
			expect(task(line), line).toMatchObject({ ok: false });
	});

	it("a task item is what the pattern that was here found, in every mix of quote marks and blanks", () => {
		const before = /^((?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|[0-9]{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t])/;
		const next = random([">", " ", "\t", "\u00A0", "\r", "- ", "1. ", "- [ ] a", "-\t[ ]\ta"], 5);
		let found = 0;
		for (let round = 0; round < 5_000; round += 1) {
			const line = round === 0 ? "" : next();
			const start = before.exec(line)?.[1]?.length;
			if (start !== undefined) found += 1;
			const got = task(line);
			const at = got.ok ? got.value.lines[0] : undefined;
			if ((at?.kind === "splice" ? at.start - 1 : undefined) !== start)
				expect(got, JSON.stringify(line)).toMatchObject({ value: { lines: [{ start }] } });
		}
		expect(found).toBeGreaterThan(200);
	});

	it("a key's value keeps every character but the blanks around it", () => {
		const status = (line: string) => imported(line).records[0]?.raw;
		expect(status("status:\t a \u00A0 b\t ")).toStrictEqual({ status: "a \u00A0 b" });
		expect(status("status : \u00A0")).toStrictEqual({ status: "\u00A0" });
		expect(status("status: \t")).toStrictEqual({ status: "" });
		expect(status("status:a")).toStrictEqual({});
		expect(status("status: a\u2028b")).toStrictEqual({});
	});
});
