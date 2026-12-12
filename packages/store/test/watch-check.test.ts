import {
	watch as fsWatch,
	mkdirSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { type WatchMount, watchMountOf } from "@shipfr/core";
import { afterEach, describe, expect, it } from "vitest";
import { type FolderWatch, type WatchOptions, watchProjectFolders } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-13.11: `check()` finds a change by comparing stats, without any file event, so a change whose event a busy
// macOS fseventsd dropped is still found. These tests call it right after each change, before an event could be
// delivered, and ignore the watcher's hints; so they need no file event and run with the rest of the suite.

const open: FolderWatch[] = [];
afterEach(() => {
	for (const watch of open.splice(0)) watch.close();
});

/**
 * Spins until the clock has passed `path`'s change time by more than a tick. A file system stamps the change time from
 * a coarse clock (15.6 ms on Windows), so two edits within one tick can carry the same one, and an edit that keeps the
 * size and the modification time is then the same stats: only after a tick can the change time tell it.
 */
function pastTick(path: string): void {
	const changed = statSync(path).ctimeMs;
	const deadline = Date.now() + 1_000;
	while (Date.now() <= changed + 20 && Date.now() < deadline) {
		// Spinning: the wait is for the clock to move, not for anything to happen.
	}
}

/** A path below the root as a test names it, with `/` on every system. */
const relativeTo = (root: string, path: string): string =>
	path
		.slice(root.length + 1)
		.split(sep)
		.join("/") || ".";

function project(withIssues = true): { root: string; issues: string; descriptor: string } {
	const root = tempFolder();
	const issues = join(root, ".shipfr", "issues");
	mkdirSync(withIssues ? issues : join(root, ".shipfr"), { recursive: true });
	const descriptor = join(root, ".shipfr", "project.md");
	writeFileSync(descriptor, "---\n---\n");
	return { root, issues, descriptor };
}

function watch(root: string): FolderWatch {
	const w = watchProjectFolders(root, () => undefined);
	open.push(w);
	return w;
}

const names = (w: FolderWatch): string[] | string | null => {
	const hint = w.check();
	if (hint === null) return null;
	return hint.kind === "names" ? [...hint.names].sort() : hint.kind;
};

describe("FolderWatch.check", () => {
	it("finds nothing when nothing changed, however often it runs", () => {
		const { root, issues } = project();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		const w = watch(root);
		expect(w.check()).toBeNull();
		expect(w.check()).toBeNull();
	});

	it("names a created, an edited, a renamed and a deleted issue file, each once", () => {
		const { root, issues } = project();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		writeFileSync(join(issues, "ATL-2-two.md"), "b");
		const w = watch(root);

		writeFileSync(join(issues, "ATL-3-three.md"), "c");
		expect(names(w)).toStrictEqual(["ATL-3-three.md"]);
		expect(w.check()).toBeNull();

		// A new size, which every system stamps at once: an edit that keeps it can share the last stats within a tick
		// of the clock (see `pastTick`), and has its own test below.
		writeFileSync(join(issues, "ATL-1-one.md"), "zz");
		expect(names(w)).toStrictEqual(["ATL-1-one.md"]);

		renameSync(join(issues, "ATL-2-two.md"), join(issues, "ATL-2-moved.md"));
		expect(names(w)).toStrictEqual(["ATL-2-moved.md", "ATL-2-two.md"]);

		rmSync(join(issues, "ATL-3-three.md"));
		expect(names(w)).toStrictEqual(["ATL-3-three.md"]);
		expect(w.check()).toBeNull();
	});

	it("names an atomic write over a name (a new inode)", () => {
		const { root, issues } = project();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		const w = watch(root);
		writeFileSync(join(issues, ".ATL-1-one.md.1.tmp"), "a");
		renameSync(join(issues, ".ATL-1-one.md.1.tmp"), join(issues, "ATL-1-one.md"));
		expect(names(w)).toStrictEqual(["ATL-1-one.md"]);
	});

	it("names an in-place edit that keeps the size and the modification time", () => {
		const { root, issues } = project();
		const file = join(issues, "ATL-1-one.md");
		writeFileSync(file, "aaaa");
		const mtime = new Date("2026-01-01T00:00:00Z");
		utimesSync(file, mtime, mtime);
		const w = watch(root);
		pastTick(file);
		writeFileSync(file, "bbbb");
		utimesSync(file, mtime, mtime);
		expect(names(w)).toStrictEqual(["ATL-1-one.md"]);
	});

	it("gives no issue names for a change to project.md alone", () => {
		const { root, descriptor } = project();
		const w = watch(root);
		writeFileSync(descriptor, "---\nname: x\n---\n");
		expect(names(w)).toStrictEqual([]);
		rmSync(descriptor);
		expect(names(w)).toStrictEqual([]);
	});

	it("gives no issue names for a workflow file created, edited or deleted, a folder made later included (SHIP-272)", () => {
		const { root } = project();
		const workflows = join(root, ".shipfr", "workflows");
		const w = watch(root);
		mkdirSync(workflows);
		expect(w.check()).toBeNull();
		writeFileSync(join(workflows, "flow.md"), "---\n---\n");
		expect(names(w)).toStrictEqual([]);
		expect(w.check()).toBeNull();
		writeFileSync(join(workflows, "flow.md"), "---\nname: x\n---\n");
		expect(names(w)).toStrictEqual([]);
		writeFileSync(join(workflows, ".flow.md.1.tmp"), "a");
		writeFileSync(join(workflows, "notes.txt"), "a");
		expect(w.check()).toBeNull();
		rmSync(join(workflows, "flow.md"));
		expect(names(w)).toStrictEqual([]);
		expect(w.check()).toBeNull();
	});

	it("is no longer current once the workflows folder appears, so it is watched again (SHIP-272)", () => {
		const { root } = project();
		const w = watch(root);
		expect(w.current()).toBe(true);
		mkdirSync(join(root, ".shipfr", "workflows"));
		expect(w.current()).toBe(false);
	});

	it("gives no issue names for a milestone file created, edited or deleted, a folder made later included (SHIP-282.11)", () => {
		const { root } = project();
		const milestones = join(root, ".shipfr", "milestones");
		const w = watch(root);
		mkdirSync(milestones);
		expect(w.check()).toBeNull();
		writeFileSync(join(milestones, "m-1-beta.md"), "---\n---\n");
		expect(names(w)).toStrictEqual([]);
		expect(w.check()).toBeNull();
		writeFileSync(join(milestones, "m-1-beta.md"), "---\ntitle: x\n---\n");
		expect(names(w)).toStrictEqual([]);
		writeFileSync(join(milestones, ".m-1-beta.md.1.tmp"), "a");
		expect(w.check()).toBeNull();
		rmSync(join(milestones, "m-1-beta.md"));
		expect(names(w)).toStrictEqual([]);
		expect(w.check()).toBeNull();
	});

	it("is no longer current once the milestones folder appears, so it is watched again (SHIP-282.11)", () => {
		const { root } = project();
		const w = watch(root);
		expect(w.current()).toBe(true);
		mkdirSync(join(root, ".shipfr", "milestones"));
		expect(w.current()).toBe(false);
	});

	it("gives no issue names for an epic file created, edited or deleted, and is no longer current once the epics folder appears (ADR 0031)", () => {
		const { root } = project();
		const epics = join(root, ".shipfr", "epics");
		const w = watch(root);
		expect(w.current()).toBe(true);
		mkdirSync(epics);
		expect(w.current()).toBe(false);
		expect(w.check()).toBeNull();
		writeFileSync(join(epics, "epic-1-sign-in.md"), "---\n---\n");
		expect(names(w)).toStrictEqual([]);
		writeFileSync(join(epics, "epic-1-sign-in.md"), "---\ntitle: x\n---\n");
		expect(names(w)).toStrictEqual([]);
		writeFileSync(join(epics, ".epic-1-sign-in.md.1.tmp"), "a");
		expect(w.check()).toBeNull();
		rmSync(join(epics, "epic-1-sign-in.md"));
		expect(names(w)).toStrictEqual([]);
	});

	it("gives no issue names for a cycle file created, edited or deleted, and is no longer current once the cycles folder appears (ADR 0031)", () => {
		const { root } = project();
		const cycles = join(root, ".shipfr", "cycles");
		const w = watch(root);
		expect(w.current()).toBe(true);
		mkdirSync(cycles);
		expect(w.current()).toBe(false);
		expect(w.check()).toBeNull();
		writeFileSync(join(cycles, "cycle-1.md"), "---\n---\n");
		expect(names(w)).toStrictEqual([]);
		writeFileSync(join(cycles, "cycle-1.md"), "---\ntitle: x\n---\n");
		expect(names(w)).toStrictEqual([]);
		writeFileSync(join(cycles, ".cycle-1.md.1.tmp"), "a");
		expect(w.check()).toBeNull();
		rmSync(join(cycles, "cycle-1.md"));
		expect(names(w)).toStrictEqual([]);
	});

	it("gives no issue names for a release file created, edited or deleted, and is no longer current once the releases folder appears (ADR 0031)", () => {
		const { root } = project();
		const releases = join(root, ".shipfr", "releases");
		const w = watch(root);
		expect(w.current()).toBe(true);
		mkdirSync(releases);
		expect(w.current()).toBe(false);
		expect(w.check()).toBeNull();
		writeFileSync(join(releases, "release-1-0-12-0.md"), "---\n---\n");
		expect(names(w)).toStrictEqual([]);
		writeFileSync(join(releases, "release-1-0-12-0.md"), "---\nstatus: released\n---\n");
		expect(names(w)).toStrictEqual([]);
		writeFileSync(join(releases, ".release-1-0-12-0.md.1.tmp"), "a");
		expect(w.check()).toBeNull();
		rmSync(join(releases, "release-1-0-12-0.md"));
		expect(names(w)).toStrictEqual([]);
	});

	it("gives `all` when the issues folder appears, or is removed and made again", () => {
		const { root, issues } = project(false);
		const w = watch(root);
		mkdirSync(issues);
		expect(names(w)).toBe("all");
		expect(w.check()).toBeNull();
		rmSync(issues, { recursive: true });
		mkdirSync(issues);
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		expect(names(w)).toBe("all");
	});

	it("never names a temporary file or a name that isn't Markdown", () => {
		const { root, issues } = project();
		const w = watch(root);
		writeFileSync(join(issues, ".ATL-2.md.9.tmp"), "a");
		writeFileSync(join(issues, "notes.txt"), "a");
		expect(w.check()).toBeNull();
	});

	it("reads and writes nothing in the project", () => {
		const { root, issues } = project();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		const before = snapshot(root);
		const w = watch(root);
		for (let i = 0; i < 5; i += 1) w.check();
		expect(snapshot(root)).toStrictEqual(before);
	});

	it("tells the newest change time of what it found, which the service weighs against a file event's latency (SHIP-282.10)", () => {
		const { root, issues, descriptor } = project();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		const w = watch(root);
		const before = Date.now() - 1_000;
		// A new size, so the edit shows even within the first write's tick (15.6 ms on Windows, SHIP-394).
		writeFileSync(join(issues, "ATL-1-one.md"), "bb");
		writeFileSync(join(issues, "ATL-2-two.md"), "c");
		const hint = w.check();
		expect(hint).toMatchObject({ kind: "names", names: ["ATL-1-one.md", "ATL-2-two.md"] });
		const at = hint !== null && "changedAt" in hint ? (hint.changedAt ?? 0) : 0;
		expect(at).toBeGreaterThan(before);
		expect(at).toBeLessThanOrEqual(Date.now() + 1_000);
		writeFileSync(descriptor, "---\nkey: ATL\n---\n");
		expect(w.check()).toMatchObject({ kind: "names", names: [], changedAt: expect.any(Number) });
		// A deleted file tells no time.
		rmSync(join(issues, "ATL-2-two.md"));
		expect(w.check()).toStrictEqual({ kind: "names", names: ["ATL-2-two.md"] });
	});

	it("gives nothing after close", () => {
		const { root, issues } = project();
		const w = watch(root);
		w.close();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		expect(w.check()).toBeNull();
	});
});

// SHIP-13.12: `checkDocuments()` compares the documents of a project's mounts (the walk `doc list` makes) and the set
// of their folders. Stats only, so these too need no file event.
describe("FolderWatch.checkDocuments", () => {
	const docsMount = (exclude: readonly string[] = ["drafts"]): WatchMount =>
		watchMountOf({ key: "docs", path: "docs", exclude: [...exclude], landing: null });

	function mounted(): { root: string; docs: string } {
		const { root } = project();
		const docs = join(root, "docs");
		mkdirSync(join(docs, "api"), { recursive: true });
		mkdirSync(join(docs, "drafts"));
		mkdirSync(join(docs, "node_modules", "x"), { recursive: true });
		mkdirSync(join(docs, ".git"));
		writeFileSync(join(docs, "guide.md"), "# Guide\n");
		writeFileSync(join(docs, "api", "http.md"), "# HTTP\n");
		writeFileSync(join(docs, "drafts", "wip.md"), "# WIP\n");
		return { root, docs };
	}

	function watchMounts(
		root: string,
		mounts: readonly WatchMount[],
		options: WatchOptions = {},
	): FolderWatch {
		const w = watchProjectFolders(root, () => undefined, mounts, options);
		open.push(w);
		return w;
	}

	const paths = (w: FolderWatch): string[] | string | null => {
		const hint = w.checkDocuments();
		if (hint === null) return null;
		return hint.paths === "all" ? `all:${hint.reason}` : [...hint.paths].sort();
	};

	it("finds nothing when nothing changed", () => {
		const { root } = mounted();
		const w = watchMounts(root, [docsMount()]);
		expect(w.checkDocuments()).toBeNull();
		expect(w.checkDocuments()).toBeNull();
	});

	it("names a created, an edited in place, an atomically replaced, a renamed and a deleted document", () => {
		const { root, docs } = mounted();
		const w = watchMounts(root, [docsMount()]);
		writeFileSync(join(docs, "new.md"), "# New\n");
		expect(paths(w)).toStrictEqual(["docs/new.md"]);
		expect(w.checkDocuments()).toBeNull();

		const guide = join(docs, "guide.md");
		const mtime = new Date("2026-01-01T00:00:00Z");
		utimesSync(guide, mtime, mtime);
		expect(paths(w)).toStrictEqual(["docs/guide.md"]);
		pastTick(guide);
		writeFileSync(guide, "# Gxide\n");
		utimesSync(guide, mtime, mtime);
		expect(paths(w)).toStrictEqual(["docs/guide.md"]);

		writeFileSync(join(docs, ".guide.md.tmp"), "# Replaced\n");
		renameSync(join(docs, ".guide.md.tmp"), guide);
		expect(paths(w)).toStrictEqual(["docs/guide.md"]);

		renameSync(join(docs, "api", "http.md"), join(docs, "api", "rest.md"));
		expect(paths(w)).toStrictEqual(["docs/api/http.md", "docs/api/rest.md"]);

		rmSync(join(docs, "new.md"));
		expect(paths(w)).toStrictEqual(["docs/new.md"]);
	});

	it("never names an excluded, hidden, node_modules or non-Markdown file, nor a link that leaves the mount or leads to an excluded one", () => {
		const { root, docs } = mounted();
		writeFileSync(join(root, "outside.md"), "# Outside\n");
		const w = watchMounts(root, [docsMount()]);
		writeFileSync(join(docs, "drafts", "wip.md"), "# WIP, edited\n");
		writeFileSync(join(docs, "drafts", "more.md"), "# More\n");
		writeFileSync(join(docs, "node_modules", "x", "README.md"), "# x\n");
		writeFileSync(join(docs, ".git", "HEAD.md"), "x\n");
		writeFileSync(join(docs, ".hidden.md"), "x\n");
		writeFileSync(join(docs, "notes.txt"), "x\n");
		symlinkSync(join(root, "outside.md"), join(docs, "escape.md"));
		symlinkSync(join(docs, "drafts", "wip.md"), join(docs, "sneaky.md"));
		expect(w.checkDocuments()).toBeNull();
		writeFileSync(join(root, "outside.md"), "# Outside, edited\n");
		expect(w.checkDocuments()).toBeNull();
	});

	it("gives `all` for a folder made or removed, once, and then names its documents (folder by folder)", () => {
		const { root, docs } = mounted();
		const w = watchMounts(root, [docsMount()], { recursive: false });
		mkdirSync(join(docs, "guides"));
		writeFileSync(join(docs, "guides", "a.md"), "# A\n");
		expect(paths(w)).toBe("all:folders");
		expect(w.checkDocuments()).toBeNull();
		writeFileSync(join(docs, "guides", "a.md"), "# A, edited\n");
		expect(paths(w)).toStrictEqual(["docs/guides/a.md"]);
		rmSync(join(docs, "guides"), { recursive: true });
		expect(paths(w)).toBe("all:folders");
		// A folder made in an excluded one changes nothing.
		mkdirSync(join(docs, "drafts", "deeper"));
		mkdirSync(join(docs, "node_modules", "y"));
		expect(w.checkDocuments()).toBeNull();
	});

	it("gives `all` when a mount appears or goes", () => {
		const { root } = project();
		const w = watchMounts(root, [docsMount()]);
		expect(w.checkDocuments()).toBeNull();
		mkdirSync(join(root, "docs"));
		writeFileSync(join(root, "docs", "a.md"), "# A\n");
		expect(paths(w)).toBe("all:folders");
		rmSync(join(root, "docs"), { recursive: true });
		expect(paths(w)).toBe("all:folders");
	});

	it("covers a file mount by its own name", () => {
		const { root } = project();
		writeFileSync(join(root, "README.md"), "# Atlas\n");
		writeFileSync(join(root, "OTHER.md"), "# Other\n");
		const readme = watchMountOf({ key: "readme", path: "README.md", exclude: [], landing: null });
		const w = watchMounts(root, [readme]);
		writeFileSync(join(root, "OTHER.md"), "# Other, edited\n");
		expect(w.checkDocuments()).toBeNull();
		writeFileSync(join(root, "README.md"), "# Atlas, edited\n");
		expect(paths(w)).toStrictEqual(["README.md"]);
	});

	it("watches the shallowest folders up to the cap, and says which changes were beyond it", () => {
		const { root, docs } = mounted();
		mkdirSync(join(docs, "api", "v1", "deep"), { recursive: true });
		const w = watchMounts(root, [docsMount()], { mountFolderCap: 2, recursive: false });
		// docs, docs/api, docs/api/v1, docs/api/v1/deep: drafts, node_modules and .git are never walked.
		expect(w.folders()).toStrictEqual({ total: 4, watched: 2 });
		writeFileSync(join(docs, "api", "v1", "deep", "x.md"), "# X\n");
		writeFileSync(join(docs, "api", "y.md"), "# Y\n");
		const hint = w.checkDocuments();
		expect(hint).toStrictEqual({
			kind: "documents",
			paths: ["docs/api/v1/deep/x.md", "docs/api/y.md"],
			unwatched: ["docs/api/v1/deep/x.md"],
			changedAt: expect.any(Number),
		});
	});

	it("is no longer current once the saved views folder appears, so it is watched again (ADR 0031)", () => {
		const { root } = project();
		const w = watch(root);
		expect(w.current()).toBe(true);
		mkdirSync(join(root, ".shipfr", "views"));
		expect(w.current()).toBe(false);
	});

	it("follows new mounts in place, and never opens a watcher on an excluded folder (folder by folder)", () => {
		const { root, docs } = mounted();
		const opened: string[] = [];
		const spy: WatchOptions["watch"] = (path, listener) => {
			opened.push(relativeTo(root, path));
			return fsWatch(path, listener);
		};
		const w = watchMounts(root, [], { watch: spy, recursive: false, shared: false });
		// `.shipfr/comments`, `.shipfr/controls`, `.shipfr/cycles`, `.shipfr/epics`, `.shipfr/evidence`, `.shipfr/git-links`,
		// `.shipfr/milestones`, `.shipfr/releases`, `.shipfr/requests`, `.shipfr/reviews`, `.shipfr/views` and `.shipfr/workflows` are tried
		// too; they don't exist here, so nothing is watched there (SHIP-272, SHIP-282.11, SHIP-300.5, ADR 0026, ADR 0028,
		// ADR 0029, ADR 0030, ADR 0031).
		expect(opened.sort()).toStrictEqual([
			".shipfr",
			".shipfr/comments",
			".shipfr/controls",
			".shipfr/cycles",
			".shipfr/epics",
			".shipfr/evidence",
			".shipfr/git-links",
			".shipfr/issues",
			".shipfr/milestones",
			".shipfr/releases",
			".shipfr/requests",
			".shipfr/reviews",
			".shipfr/views",
			".shipfr/workflows",
		]);
		opened.length = 0;
		w.mounts([docsMount()]);
		expect(opened.sort()).toStrictEqual(["docs", "docs/api"]);
		opened.length = 0;
		w.mounts([docsMount([])]);
		// The same folders plus drafts, now that it isn't excluded; the others stay open.
		expect(opened).toStrictEqual(["docs/drafts"]);
		expect(w.checkDocuments()).toBeNull();
		writeFileSync(join(docs, "drafts", "wip.md"), "# WIP, edited\n");
		expect(paths(w)).toStrictEqual(["docs/drafts/wip.md"]);
	});

	// On macOS each folder mount is one recursive watcher: closing a watcher there blocks while the process's FSEvents
	// stream is rebuilt (ADR 0006), so a mount costs one close.
	describe("recursive (macOS)", () => {
		function spied(root: string): {
			opened: [string, boolean][];
			listeners: Map<string, (type: string, name: string | null) => void>;
			watch: NonNullable<WatchOptions["watch"]>;
		} {
			const opened: [string, boolean][] = [];
			const listeners = new Map<string, (type: string, name: string | null) => void>();
			return {
				opened,
				listeners,
				watch: (path, listener, deep) => {
					const at = relativeTo(root, path);
					opened.push([at, deep]);
					listeners.set(at, listener);
					return fsWatch(path, () => undefined);
				},
			};
		}

		it("watches each folder mount by one recursive watcher, and a file mount's folder for its name", () => {
			const { root } = mounted();
			writeFileSync(join(root, "README.md"), "# Atlas\n");
			const readme = watchMountOf({ key: "readme", path: "README.md", exclude: [], landing: null });
			const spy = spied(root);
			const w = watchMounts(root, [docsMount(), readme], {
				watch: spy.watch,
				recursive: true,
				shared: false,
			});
			expect(spy.opened.filter(([at]) => !at.startsWith(".shipfr")).sort()).toStrictEqual([
				[".", false],
				["docs", true],
			]);
			// Every folder is covered: nothing capped.
			expect(w.folders()).toStrictEqual({ total: 3, watched: 3 });
			spy.opened.length = 0;
			w.mounts([docsMount([]), readme]);
			// The same folders: only the filter changes, nothing is closed or opened.
			expect(spy.opened).toStrictEqual([]);
		});

		it("drops every event below an excluded folder before anything else, and names the rest by path", () => {
			const { root, docs } = mounted();
			const hints: unknown[] = [];
			const spy = spied(root);
			const w = watchProjectFolders(root, (h) => hints.push(h), [docsMount()], {
				watch: spy.watch,
				recursive: true,
				shared: false,
			});
			open.push(w);
			const send = spy.listeners.get("docs");
			if (send === undefined) throw new Error("docs not watched");
			for (const name of [
				"node_modules/x/r.md",
				".git/HEAD",
				"drafts/wip.md",
				"drafts",
				"notes.txt",
			]) {
				send("change", name);
			}
			expect(hints).toStrictEqual([]);
			send("change", "api/http.md");
			send("rename", "guide.md");
			expect(hints).toStrictEqual([
				{ kind: "documents", paths: ["docs/api/http.md"], unwatched: [] },
				{ kind: "documents", paths: ["docs/guide.md"], unwatched: [] },
			]);
			hints.length = 0;
			// A folder made, renamed or removed below: look at every document, with no watcher to change.
			mkdirSync(join(docs, "guides"));
			send("rename", "guides");
			send("rename", "api");
			expect(hints).toStrictEqual([
				{ kind: "documents", paths: "all", reason: "unnamed" },
				{ kind: "documents", paths: "all", reason: "unnamed" },
			]);
			expect(spy.opened.filter(([at]) => at.startsWith("docs/"))).toStrictEqual([]);
		});

		it("names a document in a folder made later, and one gone with its folder", () => {
			const { root, docs } = mounted();
			const w = watchMounts(root, [docsMount()], { recursive: true });
			mkdirSync(join(docs, "guides"));
			writeFileSync(join(docs, "guides", "a.md"), "# A\n");
			expect(paths(w)).toStrictEqual(["docs/guides/a.md"]);
			rmSync(join(docs, "guides"), { recursive: true });
			expect(paths(w)).toStrictEqual(["docs/guides/a.md"]);
			expect(w.checkDocuments()).toBeNull();
		});
	});

	// On Windows a handle open on a folder stops every folder above it from being renamed, so every folder of a project
	// is watched through one recursive watcher on its root, the one handle, which doesn't stop the root's own move
	// (ADR 0036). Its events are fed here by hand, with the system's separator, as Windows names them.
	describe("shared (Windows)", () => {
		function rooted(root: string): {
			opened: [string, boolean][];
			send: (type: string, ...path: string[]) => void;
			watch: NonNullable<WatchOptions["watch"]>;
		} {
			const opened: [string, boolean][] = [];
			const listeners = new Map<string, (type: string, name: string | null) => void>();
			return {
				opened,
				send: (type, ...path) => {
					const listener = listeners.get(".");
					if (listener === undefined) throw new Error("the root isn't watched");
					listener(type, path.length === 0 ? null : join(...path));
				},
				watch: (path, listener, deep) => {
					const at = relativeTo(root, path);
					opened.push([at, deep]);
					listeners.set(at, listener);
					return fsWatch(path, () => undefined);
				},
			};
		}

		function sharing(mounts: readonly WatchMount[]) {
			const { root, docs } = mounted();
			const hints: unknown[] = [];
			const spy = rooted(root);
			const w = watchProjectFolders(root, (h) => hints.push(h), mounts, {
				watch: spy.watch,
				recursive: true,
				shared: true,
			});
			open.push(w);
			return { root, docs, hints, spy, w };
		}

		it("opens one watcher, recursive, on the project root, for the project's folders and its mounts", () => {
			const { spy, w } = sharing([docsMount()]);
			expect(spy.opened).toStrictEqual([[".", true]]);
			expect(w.current()).toBe(true);
			expect(w.folders()).toStrictEqual({ total: 2, watched: 2 });
		});

		it("gives each folder's listener the events of its own entries, and nothing for the rest of the tree", () => {
			const { hints, spy } = sharing([docsMount()]);
			spy.send("rename", ".shipfr", "issues", "ATL-1-one.md");
			spy.send("change", ".shipfr", "project.md");
			spy.send("rename", ".shipfr", "issues", ".ATL-1-one.md.1.tmp");
			spy.send("change", "docs", "api", "http.md");
			spy.send("change", "docs", "drafts", "wip.md");
			spy.send("change", "node_modules", "x", "README.md");
			spy.send("change", "README.md");
			expect(hints).toStrictEqual([
				{ kind: "names", names: ["ATL-1-one.md"] },
				{ kind: "names", names: [] },
				{ kind: "documents", paths: ["docs/api/http.md"], unwatched: [] },
			]);
		});

		it("drops a folder's `change`, its content's, but not the folder made, removed or replaced", () => {
			const { root, hints, spy, w } = sharing([docsMount()]);
			spy.send("change", ".shipfr", "issues");
			spy.send("change", "docs", "api");
			spy.send("change", ".shipfr");
			expect(hints).toStrictEqual([]);
			rmSync(join(root, ".shipfr", "issues"), { recursive: true });
			mkdirSync(join(root, ".shipfr", "issues"));
			spy.send("rename", ".shipfr", "issues");
			expect(hints).toStrictEqual([{ kind: "all", reason: "issues_folder" }]);
			// Watched again through the same watcher: nothing more is opened, and the new folder's events come.
			expect(spy.opened).toStrictEqual([[".", true]]);
			hints.length = 0;
			spy.send("rename", ".shipfr", "issues", "ATL-2-two.md");
			expect(hints).toStrictEqual([{ kind: "names", names: ["ATL-2-two.md"] }]);
			expect(w.current()).toBe(true);
		});

		it("gives an event with no name to every folder, as each watcher of its own would", () => {
			const { hints, spy } = sharing([docsMount()]);
			spy.send("change");
			expect(hints).toContainEqual({ kind: "all", reason: "unnamed" });
			expect(hints).toContainEqual({ kind: "documents", paths: "all", reason: "unnamed" });
		});

		it("watches a mount reached through a link by a watcher of its own, which the root's doesn't see", () => {
			const { root } = project();
			mkdirSync(join(root, "elsewhere", "api"), { recursive: true });
			writeFileSync(join(root, "elsewhere", "guide.md"), "# Guide\n");
			symlinkSync(join(root, "elsewhere"), join(root, "docs"), "junction");
			const spy = rooted(root);
			const w = watchProjectFolders(root, () => undefined, [docsMount()], {
				watch: spy.watch,
				recursive: true,
				shared: true,
			});
			open.push(w);
			expect(spy.opened).toStrictEqual([
				[".", true],
				["docs", true],
			]);
		});

		it("stops hearing a folder once it is closed, and every folder once the watch is", () => {
			const { hints, spy, w } = sharing([docsMount()]);
			w.mounts([]);
			spy.send("change", "docs", "guide.md");
			expect(hints).toStrictEqual([]);
			w.close();
			spy.send("rename", ".shipfr", "issues", "ATL-1-one.md");
			expect(hints).toStrictEqual([]);
		});
	});

	it("reads and writes nothing in the project", () => {
		const { root, docs } = mounted();
		symlinkSync(join(docs, "guide.md"), join(docs, "link.md"));
		const before = snapshot(root);
		const w = watchMounts(root, [docsMount()]);
		for (let i = 0; i < 5; i += 1) w.checkDocuments();
		expect(snapshot(root)).toStrictEqual(before);
	});
});
