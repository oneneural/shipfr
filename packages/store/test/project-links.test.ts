import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { insideOf, linkOut } from "../src/project-links.ts";
import { tempFolder } from "./temp.ts";

// SHIP-709, SHIP-712: a link is judged by its own text. The texts of every system are judged here on each, as text; the
// links on disk are this system's own.

/** Where a link in `docs/a/` with this text goes on, as one path from the root; null when it leads out. */
function goesTo(
	text: string,
	platform: NodeJS.Platform,
	top: string,
	root = top,
	at = ["docs", "a"],
): string | null {
	const found = insideOf(text, at, top, root, { platform });
	return found === null ? null : [...found.at, ...found.names].join("/");
}

describe("a link's text, on macOS and Linux", () => {
	const TOP = "/home/dana/atlas";

	it.each([
		["b.md", "docs/a/b.md"],
		["./b.md", "docs/a/b.md"],
		["../b.md", "docs/a/../b.md"],
		["../../issues", "docs/a/../../issues"],
		["../../../atlas/issues", "issues"],
		["../../../../dana/atlas", ""],
		["/home/dana/atlas", ""],
		["/home/dana/atlas/x/", "x"],
		["//home/dana//atlas/./x", "x"],
		// A name here, not another computer.
		["\\\\computer\\share\\x.md", "docs/a/\\\\computer\\share\\x.md"],
	])("%s stays in the project", (text, to) => {
		expect(goesTo(text, "linux", TOP)).toBe(to);
	});

	it.each([
		"../../../private",
		"../../../atlas-2/x",
		"../../../Atlas/x",
		"../../../../../../../../..",
		"/home/dana",
		"/home/dana/atlas-2",
		"/home/dana/private/../atlas/x",
		"/net/computer/share",
		"//computer/share",
		"/",
		"",
	])("%s leads out", (text) => {
		expect(goesTo(text, "linux", TOP)).toBeNull();
	});

	it("knows the root by the spelling given and by its real path, and nothing else", () => {
		expect(goesTo("/links/atlas/x", "linux", TOP, "/links/atlas")).toBe("x");
		expect(goesTo("/home/dana/atlas/x", "linux", TOP, "/links/atlas")).toBe("x");
		expect(goesTo("/links/other/x", "linux", TOP, "/links/atlas")).toBeNull();
	});

	it("takes macOS's /tmp and /var for the folders in /private, and Linux's as they are", () => {
		expect(goesTo("/tmp/atlas/x", "darwin", "/private/tmp/atlas")).toBe("x");
		expect(goesTo("/var/folders/atlas/x", "darwin", "/private/var/folders/atlas")).toBe("x");
		expect(goesTo("/tmpfs/atlas/x", "darwin", "/private/tmpfs/atlas")).toBeNull();
		expect(goesTo("/tmp/atlas/x", "linux", "/private/tmp/atlas")).toBeNull();
	});
});

describe("a link's text, on Windows", () => {
	const TOP = "C:\\work\\atlas";

	it.each([
		["b.md", "docs/a/b.md"],
		["..\\b.md", "docs/a/../b.md"],
		["../b.md", "docs/a/../b.md"],
		// Windows settles these before it follows a name.
		["gone\\..\\b.md", "docs/a/b.md"],
		["..\\..\\..\\atlas\\issues", "issues"],
		["..\\..\\..\\ATLAS\\issues", "issues"],
		["C:\\work\\atlas\\x", "x"],
		["c:/WORK/atlas/x", "x"],
		["C:\\work\\atlas\\docs\\guide\\", "docs/guide"],
		["\\\\?\\C:\\work\\atlas\\x", "x"],
		["\\??\\C:\\work\\atlas\\x", "x"],
		["C:\\work\\other\\..\\atlas\\x", "x"],
		["\\work\\atlas\\x", "x"],
	])("%s stays in the project", (text, to) => {
		expect(goesTo(text, "win32", TOP)).toBe(to);
	});

	it.each([
		"\\\\computer\\share\\x.md",
		"//computer/share/x.md",
		"\\\\?\\UNC\\computer\\share\\x.md",
		"\\??\\UNC\\computer\\share\\x.md",
		"//?/UNC/computer/share",
		"\\\\C:\\work\\atlas\\x",
		"\\\\.\\pipe\\x",
		"\\\\?\\GLOBALROOT\\Device\\Mup\\computer\\share",
		"\\\\?\\Volume{0a1b2c3d-0000-0000-0000-100000000000}\\",
		"D:\\work\\atlas\\x",
		"C:\\work\\private",
		"C:\\work\\atlas\\..\\private",
		"C:x",
		"D:",
		"b.md:stream",
		"..\\..\\..\\private",
		"gone\\..\\..\\..\\..\\private",
		"\\private",
		"C:\\work\\ATLAS~1\\x",
	])("%s leads out", (text) => {
		expect(goesTo(text, "win32", TOP)).toBeNull();
	});

	it("follows a project on a share within that share only", () => {
		const share = "\\\\server\\share\\atlas";
		expect(goesTo("\\\\server\\share\\atlas\\x", "win32", share)).toBe("x");
		expect(goesTo("\\\\?\\UNC\\Server\\share\\atlas\\x", "win32", share)).toBe("x");
		expect(goesTo("\\\\server\\share\\private", "win32", share)).toBeNull();
		expect(goesTo("\\\\computer\\share\\atlas\\x", "win32", share)).toBeNull();
	});
});

const NO_POSIX =
	process.platform === "win32" ? "Windows settles `..` in the text first" : undefined;

/** A project with `docs/`, `.shipfr/issues/` and a folder `private` beside it. */
function project(): { root: string; put: (link: string, text: string) => string } {
	const root = join(tempFolder(), "atlas");
	mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
	mkdirSync(join(root, "docs", "guide"), { recursive: true });
	mkdirSync(join(root, "..", "private"));
	writeFileSync(join(root, "..", "private", "x.md"), "# Private\n");
	writeFileSync(join(root, "docs", "guide", "x.md"), "# Guide\n");
	return {
		root,
		put(link, text) {
			symlinkSync(text, join(root, link), "dir");
			return join(root, link);
		},
	};
}

describe("a way through links on disk", () => {
	it("has no link out in real folders, nor where nothing is", () => {
		const { root } = project();
		for (const path of ["docs/guide/x.md", "docs/gone/x.md", "docs/guide/x.md/y"]) {
			expect(linkOut(root, join(root, path))).toBeNull();
		}
		expect(linkOut(root, root)).toBeNull();
	});

	it("names the link and its text as written, for the link and all below it", () => {
		const { root, put } = project();
		const link = put("docs/out", join("..", "..", "private"));
		const found = { path: "docs/out", target: join("..", "..", "private") };
		expect(linkOut(root, link)).toStrictEqual(found);
		expect(linkOut(root, join(link, "x.md"))).toStrictEqual(found);
	});

	it("judges a Windows junction, whose text is always absolute, as any link", () => {
		const { root } = project();
		symlinkSync(join(root, "docs", "guide"), join(root, "in"), "junction");
		symlinkSync(join(root, "..", "private"), join(root, "out"), "junction");
		expect(linkOut(root, join(root, "in", "x.md"))).toBeNull();
		expect(linkOut(root, join(root, "out", "x.md"))?.path).toBe("out");
	});

	it("follows links that stay inside: relative, absolute, back in by name, and through another", () => {
		const { root, put } = project();
		put("relative", join("docs", "guide"));
		put("absolute", join(root, "docs", "guide"));
		put("back", join("..", "atlas", "docs", "guide"));
		put("chain", "absolute");
		for (const link of ["relative", "absolute", "back", "chain"]) {
			expect(linkOut(root, join(root, link, "x.md")), link).toBeNull();
		}
	});

	it("names the link of a chain that leads out, not the first", () => {
		const { root, put } = project();
		put("docs/out", join("..", "..", "private"));
		put("first", join("docs", "out"));
		expect(linkOut(root, join(root, "first", "x.md"))?.path).toBe("docs/out");
	});

	it.skipIf(NO_POSIX !== undefined)(
		skipped("takes a `..` for the parent of where the name before it leads", NO_POSIX),
		() => {
			const { root, put } = project();
			put("docs/top", "..");
			// By its text alone `docs/private`; for the system the folder beside the project.
			symlinkSync("top/../private", join(root, "docs", "raw"));
			symlinkSync(`${root}/docs/top/../private`, join(root, "docs", "whole"));
			expect(linkOut(root, join(root, "docs", "raw", "x.md"))?.path).toBe("docs/raw");
			expect(linkOut(root, join(root, "docs", "whole", "x.md"))?.path).toBe("docs/whole");
		},
	);

	it("ends a loop and a chain that is too long", () => {
		const { root, put } = project();
		put("a", "b");
		put("b", "a");
		expect(linkOut(root, join(root, "a"))).not.toBeNull();
	});

	it("follows an absolute link in a project opened through a link, by either spelling", () => {
		const { root, put } = project();
		const through = join(root, "..", "through");
		symlinkSync(root, through, "dir");
		put("docs/real", join(root, "docs", "guide"));
		put("docs/spelled", join(through, "docs", "guide"));
		for (const link of ["real", "spelled"]) {
			expect(linkOut(through, join(through, "docs", link, "x.md")), link).toBeNull();
		}
	});

	it("follows an absolute link through a place of the person's own, and no other", () => {
		const { root, put } = project();
		const home = join(root, "..", "home");
		symlinkSync(join(root, ".."), home, "dir");
		const link = put("docs/spelled", join(home, "atlas", "docs", "guide"));
		put("docs/out", join(home, "private"));
		expect(linkOut(root, link)?.path).toBe("docs/spelled");
		expect(linkOut(root, link, { places: [home] })).toBeNull();
		expect(linkOut(root, join(root, "docs", "out"), { places: [home] })?.path).toBe("docs/out");
	});

	it("sees a folder that became a link since the last look", () => {
		const { root, put } = project();
		const issues = join(root, ".shipfr", "issues");
		expect(linkOut(root, issues)).toBeNull();
		renameSync(issues, `${issues}-before`);
		put(".shipfr/issues", join("..", "..", "private"));
		expect(linkOut(root, issues)?.path).toBe(".shipfr/issues");
	});
});
