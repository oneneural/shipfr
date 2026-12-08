import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { PortFailure, type WriteEntry, type WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore, type FileOps } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-346.8, ADR 0033: `shipfr prune` removes an evidence or execution file only at the digest it listed: renamed to a
// temporary name, hashed there, then unlinked; a file changed meanwhile goes back under its name, or is kept aside.

const PATH = ".shipfr/evidence/ATL-1-ev1.md";
const TEXT = "---\nid: ATL-1-ev1\n---\n\nRun 812 passed.\n";

function project(): { root: string; at: string; folder: string } {
	const root = tempFolder();
	const folder = join(root, ".shipfr", "evidence");
	mkdirSync(folder, { recursive: true });
	const at = join(folder, "ATL-1-ev1.md");
	writeFileSync(at, TEXT);
	return { root, at, folder };
}

function journal(): { plans: WritePlan[]; begin: (plan: WritePlan) => Promise<void> } {
	const plans: WritePlan[] = [];
	return { plans, begin: async (plan) => void plans.push(plan) };
}

/** File operations that run `after` once the first rename (the move aside) is done. */
function afterRename(after: (temp: string) => void): FileOps {
	let done = false;
	return {
		open,
		link,
		unlink,
		rename: async (from, to) => {
			await rename(from, to);
			if (!done) {
				done = true;
				after(to);
			}
		},
	};
}

const entryOf = (plan: WritePlan, expected: string): WriteEntry => ({
	projectUid: "p",
	operation: "evidence.remove",
	key: null,
	issueUid: null,
	issueId: "ATL-1-ev1",
	file: plan.file,
	expectedRevision: expected,
	newRevision: "",
	temps: plan.temps,
	planned: null,
	startedAt: "2026-12-09T10:00:00Z",
});

describe("removeRecordFile (ADR 0033)", () => {
	it("removes the file at the listed digest, journaling the move aside first", async () => {
		const { root, at, folder } = project();
		const j = journal();
		const removed = await createFileContentStore().removeRecordFile(
			root,
			PATH,
			revisionOf(new TextEncoder().encode(TEXT)),
			j,
		);
		expect(removed).toStrictEqual({ kind: "removed" });
		expect(existsSync(at)).toBe(false);
		expect(readdirSync(folder)).toStrictEqual([]);
		expect(j.plans).toHaveLength(1);
		expect(j.plans[0]).toMatchObject({ file: PATH, newRevision: "" });
		expect(j.plans[0]?.temps[0]).toMatch(/^\.ATL-1-ev1\.md\..+\.tmp$/);
	});

	it("leaves a file changed since the list as it is, journaling nothing", async () => {
		const { root, at } = project();
		const j = journal();
		const removed = await createFileContentStore().removeRecordFile(
			root,
			PATH,
			`sha256:${"0".repeat(64)}`,
			j,
		);
		expect(removed).toMatchObject({ kind: "changed", keptAside: null });
		expect(readFileSync(at, "utf8")).toBe(TEXT);
		expect(j.plans).toStrictEqual([]);
		expect(
			await createFileContentStore().removeRecordFile(root, ".shipfr/evidence/none.md", "x", j),
		).toStrictEqual({
			kind: "gone",
		});
	});

	it("puts a file edited after the move back under its name, never deleting it", async () => {
		const { root, at, folder } = project();
		const ops = afterRename((temp) => writeFileSync(temp, "edited by hand\n"));
		const removed = await createFileContentStore({ fileOps: ops }).removeRecordFile(
			root,
			PATH,
			revisionOf(new TextEncoder().encode(TEXT)),
			journal(),
		);
		expect(removed).toStrictEqual({
			kind: "changed",
			currentRevision: revisionOf(new TextEncoder().encode("edited by hand\n")),
			keptAside: null,
		});
		expect(readFileSync(at, "utf8")).toBe("edited by hand\n");
		expect(readdirSync(folder)).toStrictEqual(["ATL-1-ev1.md"]);
	});

	it("keeps an edited file aside when a new file took its name, and leaves the new one", async () => {
		const { root, at, folder } = project();
		const ops = afterRename((temp) => {
			writeFileSync(temp, "edited by hand\n");
			writeFileSync(at, "made again\n");
		});
		const removed = await createFileContentStore({ fileOps: ops }).removeRecordFile(
			root,
			PATH,
			revisionOf(new TextEncoder().encode(TEXT)),
			journal(),
		);
		if (removed.kind !== "changed") throw new Error(removed.kind);
		expect(removed.keptAside).toMatch(/^\.ATL-1-ev1\.md\..+\.tmp$/);
		expect(readFileSync(at, "utf8")).toBe("made again\n");
		expect(readFileSync(join(folder, removed.keptAside ?? ""), "utf8")).toBe("edited by hand\n");
	});

	it("reads an interrupted removal's file and temporary file, and drops the temporary file only at the listed digest", async () => {
		const { root, at, folder } = project();
		const expected = revisionOf(new TextEncoder().encode(TEXT));
		const j = journal();
		// Stopped after the move aside: the file is gone, its bytes in the temporary file.
		const ops = afterRename(() => {
			throw new Error("stopped");
		});
		await expect(
			createFileContentStore({ fileOps: ops }).removeRecordFile(root, PATH, expected, j),
		).rejects.toBeInstanceOf(PortFailure);
		const plan = j.plans[0];
		if (plan === undefined) throw new Error("no plan");
		const store = createFileContentStore();
		const entry = entryOf(plan, expected);
		expect(await store.readRemoval(root, entry)).toStrictEqual({ file: null, temp: expected });
		writeFileSync(join(folder, plan.temps[0] ?? ""), "changed\n");
		await store.dropRemovalTemp(root, entry);
		expect(readdirSync(folder)).toStrictEqual([plan.temps[0]]);
		writeFileSync(join(folder, plan.temps[0] ?? ""), TEXT);
		writeFileSync(at, TEXT);
		expect(await store.readRemoval(root, entry)).toStrictEqual({ file: expected, temp: expected });
		await store.dropRemovalTemp(root, entry);
		expect(readdirSync(folder)).toStrictEqual(["ATL-1-ev1.md"]);
	});

	it.each([
		".shipfr/issues/ATL-1-x.md",
		".shipfr/evidence/../issues/ATL-1-x.md",
		".shipfr/evidence/.hidden.md",
		".shipfr/evidence/sub/ATL-1-ev1.md",
		"/etc/passwd",
		".shipfr/evidence/ATL-1-ev1.txt",
	])("refuses to remove %s, outside the two folders' record files", async (path) => {
		const { root } = project();
		await expect(
			createFileContentStore().removeRecordFile(root, path, "x", journal()),
		).rejects.toBeInstanceOf(PortFailure);
	});
});
