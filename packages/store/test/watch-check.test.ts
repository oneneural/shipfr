import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type FolderWatch, watchProjectFolders } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

// SHIP-13.11: `check()` finds a change by comparing stats, without any file event, so a change whose event a busy
// macOS fseventsd dropped is still found. These tests call it right after each change, before an event could be
// delivered, and ignore the watcher's hints; so they need no file event and run with the rest of the suite.

const open: FolderWatch[] = [];
afterEach(() => {
	for (const watch of open.splice(0)) watch.close();
});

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

		writeFileSync(join(issues, "ATL-1-one.md"), "z");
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

	it("gives nothing after close", () => {
		const { root, issues } = project();
		const w = watch(root);
		w.close();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		expect(w.check()).toBeNull();
	});
});
