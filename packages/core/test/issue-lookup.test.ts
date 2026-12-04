import type { IssueContext, IssueShow, Outcome, ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryIndex,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-300.3: issue show and the context pack find other issues through the lookup. The search index's rows stand in
// for files whose stamps it still holds; every other file is read. Each answer must be the one reading every file
// gives, whatever happened to the files since the index was written.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };

/**
 * Atlas with six issues: ATL-1 waits on ATL-2 and ATL-3 and is ATL-4's and ATL-5's parent; ATL-6 waits on ATL-1.
 * ATL-5's status is not one of the workflow's states.
 */
function files(): Record<string, string> {
	return {
		"ATL-1-one.md": issueText(1, { status: "in_progress" }, [
			"blocked_by:",
			`  - "${uid(2)}"`,
			`  - "${uid(3)}"`,
		]),
		"ATL-2-two.md": issueText(2, { status: "done" }),
		"ATL-3-three.md": issueText(3),
		"ATL-4-four.md": issueText(4, { parent_uid: `"${uid(1)}"`, status: "done" }),
		"ATL-5-five.md": issueText(5, { parent_uid: `"${uid(1)}"`, status: "shelved" }),
		"ATL-6-six.md": issueText(6, {}, ["blocked_by:", `  - "${uid(1)}"`]),
	};
}

function atlas(issues: Record<string, string> = files()) {
	const content = new MemoryContent().descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas"));
	for (const [name, text] of Object.entries(issues)) content.issue(ROOT, name, text);
	const registry = new MemoryRegistry().with({
		uid: ATLAS_UID,
		path: ROOT,
		added_at: "2026-11-01T09:00:00Z",
	});
	const ports = memoryPorts(content, registry);
	return { content, ports, api: createShipfr(ports) };
}

type Atlas = ReturnType<typeof atlas>;

/** The same project read with an empty index: every issue file is read, as before the lookup. */
function everyFile(t: Atlas): ShipfrApi {
	return createShipfr({ ...t.ports, index: new MemoryIndex() });
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

const show = (api: ShipfrApi, ref: string): Promise<Outcome<IssueShow>> =>
	api.showIssue({ scope, ref });
const context = (api: ShipfrApi, ref: string): Promise<Outcome<IssueContext>> =>
	api.issueContext({ scope, ref });

/** Shows `ref` through the index and by reading every file, expects the same answer, and gives the files read. */
async function same(
	t: Atlas,
	ref: string,
): Promise<{ shown: Outcome<IssueShow>; reads: string[] }> {
	const expected = await show(everyFile(t), ref);
	t.content.issueReads.length = 0;
	const shown = await show(t.api, ref);
	const reads = [...t.content.issueReads];
	expect(shown).toStrictEqual(expected);
	return { shown, reads };
}

/** Builds the index's rows: the first show reads every file and repairs them. */
async function warm(t: Atlas): Promise<void> {
	value(await show(t.api, "ATL-6"));
	expect(t.ports.index.entries.get(ATLAS_UID)?.size).toBe(6);
}

function edit(t: Atlas, name: string, text: string): void {
	t.content.issue(ROOT, name, text);
}

function rename(t: Atlas, from: string, to: string): void {
	const folder = t.content.issues.get(ROOT);
	const bytes = folder?.get(from);
	if (folder === undefined || bytes === undefined) throw new Error(`no ${from}`);
	folder.delete(from);
	folder.set(to, bytes);
}

describe("issue show through the lookup", () => {
	it("reads only the shown issue's file once the index holds the others, by ID and by UID", async () => {
		const t = atlas();
		await warm(t);
		for (const ref of ["ATL-1", uid(1), uid(4), "ATL-6"]) {
			const { reads } = await same(t, ref);
			const name = Object.keys(files()).find(
				(n) => ref === uid(Number(n[4])) || n.startsWith(`${ref}-`),
			);
			expect(reads).toStrictEqual([name]);
		}
		const shown = value(await show(t.api, uid(1)));
		expect(shown.blockers.map((b) => [b.id, b.status])).toStrictEqual([
			["ATL-2", "done"],
			["ATL-3", "todo"],
		]);
		expect(shown.blocks.map((b) => b.id)).toStrictEqual(["ATL-6"]);
		// ATL-5's status isn't one of the states: null, as a full read says, though its row keeps "shelved".
		expect((shown.children ?? []).map((c) => [c.id, c.status])).toStrictEqual([
			["ATL-4", "done"],
			["ATL-5", null],
		]);
		expect(shown.children_progress).toStrictEqual({ done: 1, total: 2 });
	});

	it("reads every file without an index, gives the same answer, and then builds the rows", async () => {
		const t = atlas();
		const { reads } = await same(t, uid(1));
		expect(reads).toHaveLength(6);
		const rows = t.ports.index.entries.get(ATLAS_UID);
		expect([...(rows?.keys() ?? [])].sort()).toStrictEqual(
			Object.keys(files())
				.map((n) => `issue:${n}`)
				.sort(),
		);
		expect(rows?.get("issue:ATL-1-one.md")).toMatchObject({
			uid: uid(1),
			blockedBy: [uid(2), uid(3)],
			parentUid: null,
		});
		expect(rows?.get("issue:ATL-5-five.md")).toMatchObject({
			status: "shelved",
			parentUid: uid(1),
		});
		expect(t.content.writes).toBe(0);
	});

	it("stays correct when the index can't be used: reading or repairing it fails", async () => {
		const t = atlas();
		await warm(t);
		const unusable = new PortFailure({
			code: "store.index_unavailable",
			message: "no FTS5",
			details: { reason: "no_fts5" },
		});
		t.ports.index.issueLinks = async () => {
			throw unusable;
		};
		t.ports.index.open = async () => {
			throw unusable;
		};
		edit(t, "ATL-3-three.md", issueText(3, { title: '"Three, edited"' }));
		const { reads } = await same(t, uid(1));
		expect(reads).toHaveLength(6);
		expect(value(await show(t.api, uid(1))).blockers[1]?.title).toBe("Three, edited");
	});

	it("follows a hand edit: the changed file is read, and its row repaired", async () => {
		const t = atlas();
		await warm(t);
		// ATL-3 now waits on ATL-1 too, under a new title: ATL-1 blocks it, and its blocker row shows the title.
		edit(
			t,
			"ATL-3-three.md",
			issueText(3, { title: '"Three, edited"' }, ["blocked_by:", `  - "${uid(1)}"`]),
		);
		const { shown, reads } = await same(t, uid(1));
		expect(reads.sort()).toStrictEqual(["ATL-1-one.md", "ATL-3-three.md"]);
		const value1 = value(shown);
		expect(value1.blocks.map((b) => b.id)).toStrictEqual(["ATL-3", "ATL-6"]);
		expect(value1.issue.diagnostics.map((d) => d.code)).toContain("link.cycle");
		// Repaired: the next show reads only the shown file again.
		const again = await same(t, uid(1));
		expect(again.reads).toStrictEqual(["ATL-1-one.md"]);
	});

	it("follows a Git-style rename: the new name is read, the old row dropped", async () => {
		const t = atlas();
		await warm(t);
		rename(t, "ATL-2-two.md", "ATL-2-two-renamed.md");
		rename(t, "ATL-1-one.md", "ATL-1-first.md");
		const { reads } = await same(t, uid(1));
		expect(reads.sort()).toStrictEqual(["ATL-1-first.md", "ATL-2-two-renamed.md"]);
		await same(t, "ATL-1");
		const keys = [...(t.ports.index.entries.get(ATLAS_UID)?.keys() ?? [])];
		expect(keys).toContain("issue:ATL-2-two-renamed.md");
		expect(keys).not.toContain("issue:ATL-2-two.md");
		expect(keys).not.toContain("issue:ATL-1-one.md");
	});

	it("never returns the wrong issue when a UID is copied into another file, in place or as a copy", async () => {
		const t = atlas();
		await warm(t);
		// In place: ATL-3's file now says it is ATL-2's UID.
		edit(t, "ATL-3-three.md", issueText(3, { uid: `"${uid(2)}"` }));
		const ambiguous = (await same(t, uid(2))).shown;
		expect(ambiguous.ok ? null : ambiguous.error.code).toBe("identity.ambiguous_id");
		const byId = value((await same(t, "ATL-2")).shown);
		expect(byId.issue.diagnostics.map((d) => d.code)).toContain("identity.duplicate_uid");
		// ATL-1's blockers: the first file with the UID by readable number, as a full read decides.
		expect(value((await same(t, uid(1))).shown).blockers[0]?.id).toBe("ATL-2");

		// A copy: a new file with ATL-4's bytes.
		const u = atlas();
		await warm(u);
		edit(u, "ATL-40-copy.md", issueText(4, { parent_uid: `"${uid(1)}"`, status: "done" }));
		const copied = (await same(u, uid(4))).shown;
		expect(copied.ok ? null : copied.error.code).toBe("identity.ambiguous_id");
		await same(u, uid(1));
	});

	it("reads every file when a file read now no longer says what its row said", async () => {
		const t = atlas();
		await warm(t);
		// A row that names the wrong UID for a file whose stamp it holds: the shown file is read, found not to match,
		// and everything is read instead.
		const rows = t.ports.index.entries.get(ATLAS_UID);
		const row = rows?.get("issue:ATL-3-three.md");
		if (rows === undefined || row === undefined) throw new Error("no row");
		rows.set("issue:ATL-3-three.md", { ...row, uid: uid(9) });
		const { shown, reads } = await same(t, uid(9));
		expect(shown.ok ? null : shown.error.code).toBe("not_found.issue");
		expect(reads.length).toBeGreaterThan(1);
	});

	it("drops a deleted file's row, and answers not_found.issue for it", async () => {
		const t = atlas();
		await warm(t);
		t.content.issues.get(ROOT)?.delete("ATL-3-three.md");
		const gone = (await same(t, uid(3))).shown;
		expect(gone.ok ? null : gone.error.code).toBe("not_found.issue");
		expect(t.ports.index.entries.get(ATLAS_UID)?.has("issue:ATL-3-three.md")).toBe(false);
		expect(value((await same(t, uid(1))).shown).blockers[1]).toStrictEqual({
			uid: uid(3),
			resolved: false,
			id: null,
			title: null,
			status: null,
		});
	});

	it("uses rows a search wrote", async () => {
		const t = atlas();
		value(await t.api.search({ scope, query: "issue" }));
		const { reads } = await same(t, uid(1));
		expect(reads).toStrictEqual(["ATL-1-one.md"]);
	});
});

describe("the context pack through the lookup", () => {
	async function samePack(t: Atlas, ref: string): Promise<string[]> {
		const expected = await context(everyFile(t), ref);
		t.content.issueReads.length = 0;
		const pack = await context(t.api, ref);
		const reads = [...t.content.issueReads];
		expect(pack).toStrictEqual(expected);
		return reads;
	}

	it("reads only the issue and its prerequisites once the index holds the others", async () => {
		const t = atlas();
		await warm(t);
		expect((await samePack(t, uid(1))).sort()).toStrictEqual([
			"ATL-1-one.md",
			"ATL-2-two.md",
			"ATL-3-three.md",
		]);
		expect((await samePack(t, "ATL-1")).sort()).toStrictEqual([
			"ATL-1-one.md",
			"ATL-2-two.md",
			"ATL-3-three.md",
		]);
		const pack = value(await context(t.api, uid(1)));
		expect(pack.sources.filter((s) => s.kind === "issue").map((s) => s.path)).toStrictEqual([
			".shipfr/issues/ATL-1-one.md",
			".shipfr/issues/ATL-2-two.md",
			".shipfr/issues/ATL-3-three.md",
		]);
	});

	it("gives the same pack after a hand edit, a rename and a copied UID, and without an index", async () => {
		const t = atlas();
		await samePack(t, uid(1));
		await warm(t);
		edit(t, "ATL-3-three.md", issueText(3, { status: "done", title: '"Three, done"' }));
		await samePack(t, uid(1));
		rename(t, "ATL-2-two.md", "ATL-2-renamed.md");
		await samePack(t, uid(1));
		edit(t, "ATL-6-six.md", issueText(6, { uid: `"${uid(2)}"` }));
		await samePack(t, uid(1));
		await samePack(t, "ATL-6");
	});
});
