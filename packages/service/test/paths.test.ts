import { describe, expect, it } from "vitest";
import {
	FOLDER,
	forOffLoopback,
	HIDDEN_PATH,
	isAbsolutePath,
	saysAnotherPath,
	withoutPaths,
} from "../src/paths.ts";

// ADR 0034 (2026-12-09): a page off loopback is told no place on the ShipFR machine. A field that names a place and
// holds an absolute path answers "", ShipFR's own words have their paths replaced, and what a person or an agent wrote
// is never changed.

describe("isAbsolutePath", () => {
	it.each([
		["/home/dana/dev/atlas", true],
		["/", true],
		["~", true],
		["~/ShipFR", true],
		["C:\\Users\\dana\\atlas", true],
		["c:/Users/dana", true],
		["\\\\server\\share\\atlas", true],
		["docs/spec.md", false],
		[".shipfr/issues/ATL-42-add-email-sign-in.md", false],
		[".", false],
		["~dana", true],
		["~dana/dev/atlas", true],
		["refs/heads/main", false],
		["http://192.168.1.20:4321", false],
		["", false],
	])("%s is %s", (value, absolute) => {
		expect(isAbsolutePath(value)).toBe(absolute);
	});
});

describe("withoutPaths", () => {
	it.each([
		[
			"There is no .shipfr/project.md at /home/dana/dev/gone. The folder was moved.",
			`There is no .shipfr/project.md at ${HIDDEN_PATH}. The folder was moved.`,
		],
		// In a command (a code span), a folder reads as <folder>, as the web's commands name it.
		["ShipFR can't read `/Users/Dana Smith/dev/atlas`.", `ShipFR can't read \`${FOLDER}\`.`],
		['The folder "/srv/my projects/a" is gone', `The folder ${HIDDEN_PATH} is gone`],
		["Run `shipfr project add /home/dana/atlas`", `Run \`shipfr project add ${FOLDER}\``],
		["Run `cd ~dana/x && shipfr project add`.", `Run \`cd ${FOLDER} && shipfr project add\`.`],
		['(usually `git -C "/srv/my x" switch main`)', `(usually \`git -C "${FOLDER}" switch main\`)`],
		["copies (/a/b,/c/d) here", `copies (${HIDDEN_PATH},${HIDDEN_PATH}) here`],
		["checkout=/a/b; then", `checkout=${HIDDEN_PATH}; then`],
		["in (/home/dana/x), then", `in (${HIDDEN_PATH}), then`],
		["the home ~/ShipFR/notes: missing", `the home ${HIDDEN_PATH}: missing`],
		["at C:\\Users\\dana\\atlas.", `at ${HIDDEN_PATH}.`],
		["/var/data is first", `${HIDDEN_PATH} is first`],
		// What isn't a place: a URL, a relative path, a fraction, a link's words.
		["Open http://127.0.0.1:4321/projects/ATL", "Open http://127.0.0.1:4321/projects/ATL"],
		["docs/spec.md changed since", "docs/spec.md changed since"],
		["1/2 done, and/or later", "1/2 done, and/or later"],
		["open / closed", "open / closed"],
	])("%s", (text, shown) => {
		expect(withoutPaths(text)).toBe(shown);
	});

	// Core writes a project's folder into its words unquoted, so a folder with a space in it is found by the place the
	// answer names, whole, with a file under it.
	it.each([
		[
			"/Users/dana/My Projects/atlas is on feature, not its home branch main.",
			"/Users/dana/My Projects/atlas",
			`${HIDDEN_PATH} is on feature, not its home branch main.`,
		],
		[
			"Switch /Users/dana/My Projects/atlas back (usually `git -C /Users/dana/My Projects/atlas switch main`).",
			"/Users/dana/My Projects/atlas",
			`Switch ${HIDDEN_PATH} back (usually \`git -C ${FOLDER} switch main\`).`,
		],
		[
			"C:\\Users\\Dana Smith\\dev\\atlas is on feature.",
			"C:\\Users\\Dana Smith\\dev\\atlas",
			`${HIDDEN_PATH} is on feature.`,
		],
		[
			"Could not read C:\\Users\\Dana Smith\\dev\\atlas\\.shipfr\\issues\\ATL-1.md: EACCES",
			"C:\\Users\\Dana Smith\\dev\\atlas",
			`Could not read ${HIDDEN_PATH}: EACCES`,
		],
		[
			"ShipFR can't tell which branch /srv/a b (copy) is on: git failed.",
			"/srv/a b (copy)",
			`ShipFR can't tell which branch ${HIDDEN_PATH} is on: git failed.`,
		],
	])("%s", (text, place, shown) => {
		expect(withoutPaths(text, [place])).toBe(shown);
	});
});

describe("forOffLoopback", () => {
	it("blanks every place a field names, at any depth, and keeps relative paths", () => {
		const answer = {
			ok: true,
			value: {
				projects: [
					{
						uid: "u1",
						key: "ATL",
						name: "Atlas",
						path: "/home/dana/dev/atlas",
						git: { common_dir: "/home/dana/dev/atlas/.git", home_branch: "refs/heads/main" },
						checkouts: [{ path: "/home/dana/dev/atlas-copy", added_at: "2026-12-09T10:00:00Z" }],
					},
				],
				home: { path: "/home/dana/ShipFR", source: "default" },
				data_folder: "/home/dana/.local/share/shipfr",
				worktree_path: "C:\\work\\atlas",
				work_folder: "/home/dana/dev/wt-42/apps/web",
				repositories: [{ key: "web", local: { path: "/home/dana/web", folder: null } }],
				folder: "\\\\server\\share",
				documents: [{ path: "docs/spec.md", mount: "docs" }],
				mounts: [
					{ key: "docs", path: "docs" },
					{ key: "root", path: "." },
				],
			},
			warnings: [],
			worktree: "/home/dana/dev/atlas-wt",
		};
		expect(forOffLoopback(answer)).toStrictEqual({
			ok: true,
			value: {
				projects: [
					{
						uid: "u1",
						key: "ATL",
						name: "Atlas",
						path: "",
						git: { common_dir: "", home_branch: "refs/heads/main" },
						checkouts: [{ path: "", added_at: "2026-12-09T10:00:00Z" }],
					},
				],
				home: { path: "", source: "default" },
				data_folder: "",
				worktree_path: "",
				work_folder: "",
				repositories: [{ key: "web", local: { path: "", folder: null } }],
				folder: "",
				documents: [{ path: "docs/spec.md", mount: "docs" }],
				mounts: [
					{ key: "docs", path: "docs" },
					{ key: "root", path: "." },
				],
			},
			warnings: [],
			worktree: "",
		});
	});

	it("replaces paths in ShipFR's words: errors, diagnostics, unreadable projects and undo commands", () => {
		const failed = {
			ok: false,
			error: {
				code: "project.missing",
				message: "There is no .shipfr/project.md at /home/dana/dev/gone.",
				hint: "If it moved, run `shipfr project relocate` in /home/dana/dev/new.",
				details: { path: "/home/dana/dev/gone" },
			},
		};
		expect(forOffLoopback(failed)).toStrictEqual({
			ok: false,
			error: {
				code: "project.missing",
				message: `There is no .shipfr/project.md at ${HIDDEN_PATH}.`,
				hint: `If it moved, run \`shipfr project relocate\` in ${HIDDEN_PATH}.`,
				details: { path: "" },
			},
		});
		const unread = {
			unread: [{ uid: "u", key: null, path: "/x/y", message: "No folder at /x/y." }],
		};
		expect(forOffLoopback(unread)).toStrictEqual({
			unread: [{ uid: "u", key: null, path: "", message: `No folder at ${HIDDEN_PATH}.` }],
		});
		expect(forOffLoopback({ undo: "shipfr project add /x/y" })).toStrictEqual({
			undo: `shipfr project add ${FOLDER}`,
		});
	});

	it("replaces a place the answer names wherever its words name it, spaces and all", () => {
		const paused = {
			project: { uid: "u", key: "ATL", path: "/Users/dana/My Projects/atlas/" },
			warnings: [
				{
					code: "project.branch_switched",
					message: "/Users/dana/My Projects/atlas is on feature, not its home branch main.",
				},
			],
			error: {
				code: "io.failure",
				message: "Could not write /Users/dana/My Projects/atlas/.shipfr/issues/ATL-1.md: EACCES",
				details: { path: "/Users/dana/My Projects/atlas/.shipfr/issues/ATL-1.md" },
			},
		};
		expect(forOffLoopback(paused)).toStrictEqual({
			project: { uid: "u", key: "ATL", path: "" },
			warnings: [
				{
					code: "project.branch_switched",
					message: `${HIDDEN_PATH} is on feature, not its home branch main.`,
				},
			],
			error: {
				code: "io.failure",
				message: `Could not write ${HIDDEN_PATH}: EACCES`,
				details: { path: "" },
			},
		});
	});

	it("never changes what a person or an agent wrote", () => {
		const document = {
			title: "/etc/hosts",
			body: "Run it in /home/dana/dev/atlas.\n",
			frontmatter: { path: "/srv/api", owner: "dana", nested: { root: "/" } },
			labels: ["/api"],
			entries: [
				{
					text: "Working in /home/dana/dev/atlas",
					facts: { Folder: "/home/dana/dev/atlas" },
					fields: { path: "/home/dana/dev/atlas" },
				},
			],
			fields: ["status"],
		};
		expect(forOffLoopback(document)).toStrictEqual(document);
	});

	it("leaves the value it is given as it was", () => {
		const answer = { path: "/home/dana", list: [{ path: "/x" }] };
		const copy = structuredClone(answer);
		forOffLoopback(answer);
		expect(answer).toStrictEqual(copy);
		expect(forOffLoopback(null)).toBeNull();
		expect(forOffLoopback("/home/dana")).toBe("/home/dana");
	});
});

describe("saysAnotherPath", () => {
	it("is true only when ShipFR's words name a path the answer and the known places don't", () => {
		const paused = {
			project: { path: "/Users/dana/My Projects/atlas" },
			warnings: [{ message: "/Users/dana/My Projects/atlas is on spike." }],
		};
		expect(saysAnotherPath(paused)).toBe(false);
		expect(saysAnotherPath({ warnings: [{ message: "/srv/My Work/side is on spike." }] })).toBe(
			true,
		);
		expect(
			saysAnotherPath({ warnings: [{ message: "The data folder /data is full." }] }, ["/data"]),
		).toBe(false);
		// A path under a known place may be a folder with a space that only the projects' places name whole.
		expect(
			saysAnotherPath({ warnings: [{ message: "/home/dana/My Projects/x is on spike." }] }, [
				"/home/dana",
			]),
		).toBe(true);
		expect(
			saysAnotherPath({ warnings: [{ message: "The index /data/index.sqlite is damaged." }] }, [
				"/data",
			]),
		).toBe(true);
		expect(saysAnotherPath({ warnings: [{ message: "open / closed" }], body: "/etc/hosts" })).toBe(
			false,
		);
	});

	it("replaces a known place whole for any number of places, one pattern per answer", () => {
		const places = Array.from({ length: 4000 }, (_, index) => `/home/dana/dev/project ${index}`);
		const messages = Array.from({ length: 3000 }, (_, index) => ({
			message: `/home/dana/dev/project ${index % 4000} is on spike.`,
			hint: "Nothing to do.",
		}));
		const shown = forOffLoopback({ messages }, places);
		const wrong = shown.messages.filter(
			(item) => item.message !== `${HIDDEN_PATH} is on spike.` || item.hint !== "Nothing to do.",
		);
		expect(wrong).toStrictEqual([]);
	});
});

// Each text as core's message says it: as written, with a quote in it as \u0022 (core's link-out.test.ts).
describe("where a link out of a project leads", () => {
	it.each([
		"../../hidden place/x",
		"/hidden place/x",
		"\\\\computer\\hidden",
		"a \\u0022hidden\\u0022 one",
		"C:\\hidden",
	])("is never told: %s", (target) => {
		const message = `.shipfr/issues is a symbolic link that leads out of the project, to "${target}", so ShipFR reads nothing through it.`;
		const told = forOffLoopback({ message, hint: message, warnings: [{ message }] });
		expect(JSON.stringify(told)).not.toContain("hidden");
		expect(told.message).toMatch(
			/^\.shipfr\/issues is a symbolic link .+, so ShipFR reads nothing/,
		);
		expect(saysAnotherPath({ message })).toBe(false);
	});
});

describe("a write refused for a Git command at work (SHIP-714)", () => {
	it("names neither the folder nor Git's lock file, a space in the path included", () => {
		const root = "/home/dana/my projects/atlas";
		const lock = `${root}/.git/index.lock`;
		const error = {
			code: "store.git_busy",
			message: `A Git command is at work in ${root}: ${lock} has been there for 3 minutes. Nothing was changed.`,
			hint: `Try again. If no Git command is running there, delete ${lock}, then try again.`,
			details: { registered_path: root, lock_path: lock, lock_seconds: 180 },
		};
		const told = forOffLoopback({ ok: false, error });
		expect(JSON.stringify(told)).not.toMatch(/dana|my projects|index\.lock/);
		expect(told.error.details).toStrictEqual({
			registered_path: "",
			lock_path: "",
			lock_seconds: 180,
		});
		expect(told.error.hint).toBe(
			`Try again. If no Git command is running there, delete ${HIDDEN_PATH}, then try again.`,
		);
	});
});
