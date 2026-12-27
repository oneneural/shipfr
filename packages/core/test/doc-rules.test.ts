import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { madeUpTexts, numbers } from "../../../test/random.ts";
import { checkPathForm, isMarkdownName, isWithin } from "../src/doc-paths.ts";
import { exclusionsOf, isDefaultExcluded, patternProblem } from "../src/exclusions.ts";
import { readMounts } from "../src/mounts.ts";

// ADR 0010: the path form, the exclusions and the `documentation` value, as text, before any disk.

describe("checkPathForm", () => {
	it.each([
		["docs/guide.md", "docs/guide.md"],
		["README.md", "README.md"],
		["docs/a b/ü.md", "docs/a b/ü.md"],
		// NFD in, NFC out: never refused for its normalization.
		["docs/u\u0308.md", "docs/ü.md"],
	])("accepts %j", (value, path) => {
		expect(checkPathForm(value)).toStrictEqual({ ok: true, path });
	});

	it.each([
		["", "empty"],
		["/etc/passwd", "absolute"],
		["C:/docs/a.md", "drive letter"],
		["docs\\a.md", "backslash"],
		["docs/%2e%2e/a.md", "%"],
		["docs/\u0000.md", "control character"],
		["docs/a\n.md", "line break"],
		["docs/a\u2028.md", "line break"],
		["docs//a.md", "empty segment"],
		["docs/", "empty segment"],
		["../a.md", "`..` segment"],
		["docs/../a.md", "`..` segment"],
		["./a.md", "`.` segment"],
		[".", "`.` segment"],
	])("refuses %j", (value, why) => {
		const form = checkPathForm(value);
		expect(form.ok).toBe(false);
		if (!form.ok) expect(form.why).toContain(why);
	});

	it("accepts `.` only as a mount path", () => {
		expect(checkPathForm(".", { root: true })).toStrictEqual({ ok: true, path: "." });
		expect(checkPathForm("./docs", { root: true }).ok).toBe(false);
	});

	it("knows Markdown names and containment", () => {
		expect([
			isMarkdownName("a.md"),
			isMarkdownName("A.MD"),
			isMarkdownName("a.markdown"),
		]).toStrictEqual([true, true, true]);
		expect([isMarkdownName("a.txt"), isMarkdownName(".md"), isMarkdownName("a.mdx")]).toStrictEqual(
			[false, false, false],
		);
		expect([
			isWithin(".", "a.md"),
			isWithin("docs", "docs/a.md"),
			isWithin("docs", "docs-old/a.md"),
		]).toStrictEqual([true, true, false]);
	});
});

describe("exclusions", () => {
	it("leave out `.shipfr`, hidden segments and `node_modules` by default", () => {
		for (const path of [
			".shipfr/project.md",
			"docs/.git/a.md",
			".hidden.md",
			"a/node_modules/b.md",
		]) {
			expect(isDefaultExcluded(path)).toBe(true);
		}
		expect(isDefaultExcluded("docs/node_modules_old/a.md")).toBe(false);
	});

	it("match `*`, `?` and whole-segment `**`, and a folder excludes what is under it", () => {
		const ex = exclusionsOf(["drafts", "*.tmp.md", "notes/?.md", "**/archive"]);
		expect(ex.excludes("drafts")).toBe(true);
		expect(ex.excludes("drafts/a/b.md")).toBe(true);
		expect(ex.excludes("x.tmp.md")).toBe(true);
		expect(ex.excludes("sub/x.tmp.md")).toBe(false);
		expect(ex.excludes("notes/a.md")).toBe(true);
		expect(ex.excludes("notes/ab.md")).toBe(false);
		expect(ex.excludes("archive/a.md")).toBe(true);
		expect(ex.excludes("a/b/archive/c.md")).toBe(true);
		expect(ex.excludes("Drafts/a.md")).toBe(false);
		expect(ex.excludes("guide.md")).toBe(false);
	});

	it("refuse a pattern of the wrong form or a partial `**`", () => {
		expect(patternProblem("../x")).toContain("`..`");
		expect(patternProblem("a**b")).toContain("whole segment");
		expect(patternProblem("a/**/b")).toBeNull();
	});
});

/** What `exclusionsOf` answered with one regular expression a segment and a search over `**`, before SHIP-707. */
function excludedByPatterns(pattern: string, path: string): boolean {
	const parts = pattern.split("/").map((segment) => {
		if (segment === "**") return null;
		const source = [...segment].map((char) => {
			if (char === "*") return "[^/]*";
			return char === "?" ? "[^/]" : char.replace(/[\\^$.|+(){}[\]]/g, "\\$&");
		});
		return new RegExp(`^${source.join("")}$`, "u");
	});
	const segments = path.split("/");
	const matches = (p: number, s: number): boolean => {
		const part = parts[p];
		if (part === undefined) return true;
		if (part !== null)
			return s < segments.length && part.test(segments[s] ?? "") && matches(p + 1, s + 1);
		return Array.from({ length: segments.length - s + 1 }, (_, i) => s + i).some((next) =>
			matches(p + 1, next),
		);
	};
	return matches(0, 0);
}

describe("an exclusion pattern's matching", () => {
	it("leaves out exactly what it did, for made-up patterns and paths", () => {
		const names = ["a", "b", "ab", "/", "/", "ü", "😀", ".", "+", "(", "a", "-"];
		const paths = [...madeUpTexts(names, 3000, { seed: 3 })]
			.map((path) => path.replace(/\/+/g, "/").replace(/^\/|\/$/g, ""))
			.filter((path) => path !== "" && path !== "." && !isDefaultExcluded(path));
		const patterns = [...madeUpTexts([...names, "*", "?", "*", "/**/"], 6000, { seed: 4 })]
			.map((pattern) => pattern.replace(/\/+/g, "/").replace(/^\/|\/$/g, ""))
			.filter((pattern) => pattern !== "" && patternProblem(pattern) === null);
		const next = numbers(5);
		let excluded = 0;
		for (const pattern of patterns) {
			const { excludes } = exclusionsOf([pattern]);
			for (let i = 0; i < 12; i += 1) {
				const path = paths[next(paths.length)] ?? "a";
				const want = excludedByPatterns(pattern, path);
				if (want) excluded += 1;
				if (excludes(path) !== want) expect({ pattern, path, excluded: !want }).toBeNull();
			}
		}
		// Enough of them match for the comparison to mean something.
		expect(excluded).toBeGreaterThan(1000);
	});

	it.each([
		["many stars in one segment", "*a*a*a*b", `${"a".repeat(80)}.md`],
		["many `**`", `${"**/a/".repeat(5)}b`, `${"a/".repeat(30)}c.md`],
	])("doesn't take longer and longer with %s", (_, pattern, path) => {
		const plain = exclusionsOf(["drafts", "*.txt"]);
		const { excludes } = exclusionsOf([pattern]);
		expect(excludes(path)).toBe(false);
		const often = (read: (path: string) => boolean) => () => {
			for (let i = 0; i < 50; i += 1) read(path);
		};
		expect(cpuOf(often(excludes), 1)).toBeLessThan(cpuOf(often(plain.excludes)) * 30 + 30);
	});
});

describe("readMounts", () => {
	it("reads the mounts in file order, with their defaults", () => {
		expect(
			readMounts(
				[
					{ key: "docs", path: "docs", exclude: ["drafts"], landing: "index.md" },
					{ key: "readme", path: "README.md" },
				],
				7,
			),
		).toStrictEqual({
			mounts: [
				{ key: "docs", path: "docs", exclude: ["drafts"], landing: "index.md" },
				{ key: "readme", path: "README.md", exclude: [], landing: null },
			],
			diagnostics: [],
		});
		expect(readMounts(undefined, undefined)).toStrictEqual({ mounts: [], diagnostics: [] });
		expect(readMounts(null, 3)).toStrictEqual({ mounts: [], diagnostics: [] });
	});

	it("skips a bad mount with a warning, never an error", () => {
		const { mounts, diagnostics } = readMounts(
			[
				"docs",
				{ path: "docs" },
				{ key: "Docs", path: "docs" },
				{ key: "up", path: "../up" },
				{ key: "git", path: ".git" },
				{ key: "ex", path: "x", exclude: "drafts" },
				{ key: "land", path: "y", landing: "a.txt" },
				{ key: "docs", path: "docs", extra: 1 },
				{ key: "docs", path: "other" },
				{ key: "again", path: "docs" },
				{ key: "guide", path: "docs/guide" },
			],
			4,
		);
		expect(mounts.map((m) => m.key)).toStrictEqual(["docs", "guide"]);
		expect(diagnostics.every((d) => d.severity !== "error")).toBe(true);
		expect(diagnostics.filter((d) => d.code === "documentation.invalid_mount")).toHaveLength(10);
		expect(diagnostics.find((d) => d.code === "metadata.unknown_key")).toMatchObject({
			severity: "note",
			line: 4,
		});
		expect(diagnostics.at(-1)?.message).toContain("overlaps mount `docs`");
	});

	it("warns once when `documentation` is not a list", () => {
		expect(readMounts({ key: "docs" }, 2).diagnostics).toMatchObject([
			{ code: "documentation.invalid_mount", severity: "warning", key: "documentation", line: 2 },
		]);
	});
});
