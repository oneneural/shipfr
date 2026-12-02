import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROCESS_TIMEOUT } from "../../../test/timeouts.ts";
import {
	createFileContentStore,
	type FolderHint,
	type FolderWatch,
	watchProjectFolders,
} from "../src/index.ts";

// SHIP-11.3: the folder watcher over real folders and `node:fs.watch`. It reports hints; deciding what changed is
// the reconciler's job, so these tests only check that each change is hinted, and nothing is for temporary files.

const made: string[] = [];
const open: FolderWatch[] = [];
afterEach(() => {
	for (const watch of open.splice(0)) watch.close();
	for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function project(withIssues = true): { root: string; issues: string } {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
	made.push(root);
	const issues = join(root, ".shipfr", "issues");
	mkdirSync(withIssues ? issues : join(root, ".shipfr"), { recursive: true });
	writeFileSync(join(root, ".shipfr", "project.md"), "---\n---\n");
	return { root, issues };
}

function watching(root: string) {
	const hints: FolderHint[] = [];
	const watch = watchProjectFolders(root, (hint) => hints.push(hint));
	open.push(watch);
	const names = (): string[] => hints.flatMap((h) => (h.kind === "names" ? h.names : []));
	return { hints, names, watch };
}

// These tests check that a change is hinted, not how fast: FSEvents (macOS) comes from another process and can take
// seconds on a busy machine, as it is while the whole suite runs. A change never hinted still fails.
async function until(check: () => boolean, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("timed out");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

// FSEvents (macOS) can deliver the events of the moments before a watch began; let them pass first.
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

describe("watchProjectFolders", { timeout: PROCESS_TIMEOUT }, () => {
	it("hints an atomic write, a plain write, a rename and a delete by file name", async () => {
		const { root, issues } = project();
		const w = watching(root);
		await settle();
		writeFileSync(join(issues, ".ATL-1-one.md.1.tmp"), "a");
		renameSync(join(issues, ".ATL-1-one.md.1.tmp"), join(issues, "ATL-1-one.md"));
		await until(() => w.names().includes("ATL-1-one.md"));
		w.hints.length = 0;
		writeFileSync(join(issues, "ATL-1-one.md"), "b");
		await until(() => w.names().includes("ATL-1-one.md"));
		w.hints.length = 0;
		renameSync(join(issues, "ATL-1-one.md"), join(issues, "ATL-1-moved.md"));
		await until(() => w.names().includes("ATL-1-one.md") && w.names().includes("ATL-1-moved.md"));
		w.hints.length = 0;
		rmSync(join(issues, "ATL-1-moved.md"));
		await until(() => w.names().includes("ATL-1-moved.md"));
		expect(w.watch.current()).toBe(true);
	});

	// SHIP-11.6: on macOS a file that was ever hard-linked gives no event when it is deleted, so ShipFR's own creates
	// must leave a file that never was.
	it("hints the delete of an issue file ShipFR created, by name", async () => {
		const { root, issues } = project();
		await createFileContentStore().createIssueFile(root, "ATL-1-one.md", {
			fields: [{ key: "title", value: "One", quote: true }],
			body: "",
		});
		const w = watching(root);
		await settle();
		w.hints.length = 0;
		rmSync(join(issues, "ATL-1-one.md"));
		await until(() => w.names().includes("ATL-1-one.md"));
	});

	it("hints the delete of a descriptor ShipFR created", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
		made.push(root);
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		await createFileContentStore().createDescriptor(root, [
			{ key: "name", value: "Atlas", quote: true },
		]);
		const w = watching(root);
		await settle();
		w.hints.length = 0;
		rmSync(join(root, ".shipfr", "project.md"));
		await until(() => w.hints.some((h) => h.kind === "names" && h.names.length === 0));
	});

	it("never hints a temporary file or a name that isn't Markdown", async () => {
		const { root, issues } = project();
		const w = watching(root);
		await settle();
		writeFileSync(join(issues, ".ATL-2.md.9.tmp"), "a");
		writeFileSync(join(issues, "notes.txt"), "a");
		writeFileSync(join(issues, "ATL-3-three.md"), "a");
		await until(() => w.names().includes("ATL-3-three.md"));
		await settle();
		expect(w.names().filter((name) => name !== "ATL-3-three.md")).toStrictEqual([]);
	});

	it("hints the descriptor as no issue names", async () => {
		const { root } = project();
		const w = watching(root);
		await settle();
		w.hints.length = 0;
		writeFileSync(join(root, ".shipfr", "project.md"), "---\nname: x\n---\n");
		await until(() => w.hints.some((h) => h.kind === "names" && h.names.length === 0));
	});

	it("picks up an issues folder made after it started, and the writes in it", async () => {
		const { root, issues } = project(false);
		const w = watching(root);
		await settle();
		mkdirSync(issues);
		await until(() => w.hints.some((h) => h.kind === "all"));
		// A watcher just started can miss its first moments; the service looks at every file once more for that.
		await settle();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		await until(() => w.names().includes("ATL-1-one.md"));
		expect(w.watch.current()).toBe(true);
	});

	it("watches an issues folder that was removed and made again", async () => {
		const { root, issues } = project();
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		const w = watching(root);
		await settle();
		rmSync(issues, { recursive: true });
		mkdirSync(issues);
		await until(() => w.hints.some((h) => h.kind === "all"));
		await settle();
		w.hints.length = 0;
		writeFileSync(join(issues, "ATL-2-two.md"), "a");
		await until(() => w.names().includes("ATL-2-two.md"));
	});

	it("is no longer current once the project folder is moved away", async () => {
		const { root } = project();
		const w = watching(root);
		await settle();
		expect(w.watch.current()).toBe(true);
		renameSync(root, `${root}-moved`);
		made.push(`${root}-moved`);
		expect(w.watch.current()).toBe(false);
	});

	it("is current while .shipfr is missing, and no longer once it appears", () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-watch-")));
		made.push(root);
		const w = watching(root);
		expect(w.watch.current()).toBe(true);
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		expect(w.watch.current()).toBe(false);
	});

	it("reports nothing after close", async () => {
		const { root, issues } = project();
		const w = watching(root);
		await settle();
		w.watch.close();
		w.hints.length = 0;
		writeFileSync(join(issues, "ATL-1-one.md"), "a");
		await settle();
		expect(w.hints).toStrictEqual([]);
		expect(w.watch.current()).toBe(false);
	});
});
