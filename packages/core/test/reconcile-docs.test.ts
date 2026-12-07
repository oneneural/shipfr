import { type Change, MAX_DOCUMENT_BYTES } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createReconciler, createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-13.12: the reconciler compares a project's mounted documents with what it saw and publishes one
// `document.changed` per difference; mount changes re-baseline silently, and the watch list follows the mounts.

const ROOT = "/dev/atlas";
const ENTRY = { uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" };
const encoder = new TextEncoder();
const rev = (text: string): string => revisionOf(encoder.encode(text));
const project = { uid: ATLAS_UID, key: "ATL", path: ROOT };

const DOCS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"    exclude:",
	"      - drafts",
];
const DOCS_AND_README = [...DOCS, "  - key: readme", "    path: README.md"];

function setup(mounts: readonly string[] = DOCS) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", mounts),
	);
	content
		.document(ROOT, "README.md", "# Atlas\n")
		.document(ROOT, "docs/guide.md", "# Guide\n")
		.document(ROOT, "docs/api/http.md", "# HTTP\n")
		.document(ROOT, "docs/drafts/wip.md", "# WIP\n")
		.document(ROOT, "docs/.hidden/a.md", "# hidden\n");
	const ports = memoryPorts(content, new MemoryRegistry().with(ENTRY));
	const reconciler = createReconciler(ports);
	const api = createShipfr({ ...ports, events: reconciler.sink });
	const changes = ports.events.changes;
	const documents = (): Change[] => changes.filter((c) => c.kind === "document.changed");
	const describe = (mounts: readonly string[]): void => {
		content.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", mounts));
	};
	return { content, ports, reconciler, api, changes, documents, describe };
}

const doc = (
	path: string,
	revision: string | null,
	previous: string | null = null,
	mount = "docs",
): Change => ({
	kind: "document.changed",
	origin: "external",
	project,
	issue: null,
	document: { path, mount, previous_path: previous },
	revision,
	fields: null,
});

const abs = (path: string): string => `${ROOT}/${path}`;

describe("the reconciler's documents", () => {
	it("reports ShipFR's own document writes once, as shipfr, and an edit after them as external (ADR 0017)", async () => {
		const { reconciler, api, documents } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const created = await api.createDoc({
			scope: { cwd: ROOT },
			path: "docs/new.md",
			body: "# New\n",
		});
		if (!created.ok) throw new Error(JSON.stringify(created.error));
		const guide = await api.showDoc({ scope: { cwd: ROOT }, path: "docs/guide.md" });
		if (!guide.ok) throw new Error(JSON.stringify(guide.error));
		const updated = await api.updateDoc({
			scope: { cwd: ROOT },
			path: "docs/guide.md",
			expected_revision: guide.value.document.revision,
			body: "# Guide\n\nMore.\n",
		});
		if (!updated.ok) throw new Error(JSON.stringify(updated.error));
		expect(await reconciler.reconcile(ENTRY, "all")).toMatchObject({ published: 0 });
		expect(
			documents().map((c) => [c.origin, c.kind === "document.changed" && c.document.path]),
		).toStrictEqual([
			["shipfr", "docs/new.md"],
			["shipfr", "docs/guide.md"],
		]);
	});

	it("reports a ShipFR rename once, as shipfr, never the old path's removal (ADR 0027)", async () => {
		const { reconciler, api, documents, content } = setup();
		await reconciler.reconcile(ENTRY, "all");
		const renamed = await api.renameDoc({
			scope: { cwd: ROOT },
			from: "docs/api/http.md",
			to: "docs/http.md",
		});
		if (!renamed.ok) throw new Error(JSON.stringify(renamed.error));
		expect(content.documents.has(abs("docs/api/http.md"))).toBe(false);
		expect(await reconciler.reconcile(ENTRY, "all")).toMatchObject({ published: 0 });
		expect(
			documents().map((c) => [
				c.origin,
				c.kind === "document.changed" && c.document.path,
				c.kind === "document.changed" && c.document.previous_path,
			]),
		).toStrictEqual([["shipfr", "docs/http.md", "docs/api/http.md"]]);
		// A file made at the old path later is reported, as any other.
		content.document(ROOT, "docs/api/http.md", "# Back\n");
		expect(await reconciler.reconcile(ENTRY, "all")).toMatchObject({ published: 1 });
	});

	it("takes a rename killed after its last step as ShipFR's own once the next write settles it (SHIP-336)", async () => {
		const { reconciler, api, documents, content, ports } = setup();
		await reconciler.reconcile(ENTRY, "all");
		// The rename removes the old path, then dies before its own journal entry ends: nothing is published.
		const endWrite = ports.runtime.endWrite.bind(ports.runtime);
		let armed = true;
		ports.runtime.endWrite = (async (...args: Parameters<typeof endWrite>) => {
			if (armed && ports.runtime.writes.get(args[0])?.operation === "doc.rename") {
				armed = false;
				throw new Error("killed");
			}
			return endWrite(...args);
		}) as typeof ports.runtime.endWrite;
		const renamed = await api
			.renameDoc({ scope: { cwd: ROOT }, from: "docs/api/http.md", to: "docs/http.md" })
			.catch(() => null);
		expect(renamed?.ok ?? false).toBe(false);
		expect(content.documents.has(abs("docs/api/http.md"))).toBe(false);
		expect(documents()).toStrictEqual([]);
		// The next write settles it and tells the move, so the walk reports neither path.
		const next = await api.createDoc({
			scope: { cwd: ROOT },
			path: "docs/new.md",
			body: "# New\n",
		});
		if (!next.ok) throw new Error(JSON.stringify(next.error));
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(await reconciler.reconcile(ENTRY, "all")).toMatchObject({ published: 0 });
		expect(
			documents().map((c) => [
				c.origin,
				c.kind === "document.changed" && c.document.path,
				c.kind === "document.changed" && c.document.previous_path,
			]),
		).toStrictEqual([
			["shipfr", "docs/http.md", "docs/api/http.md"],
			["shipfr", "docs/new.md", null],
		]);
	});

	it("publishes nothing for the baseline, and gives the mounts to watch with the walk's own filter", async () => {
		const { reconciler, changes } = setup();
		const result = await reconciler.reconcile(ENTRY, "all");
		expect(result).toMatchObject({ kind: "reconciled", published: 0 });
		expect(changes).toStrictEqual([]);
		const mounts = result.kind === "reconciled" ? result.mounts : undefined;
		expect(mounts?.map((m) => m.path)).toStrictEqual(["docs"]);
		const filter = mounts?.[0]?.filter;
		expect(filter?.excluded("drafts/wip.md")).toBe(true);
		expect(filter?.excluded("drafts")).toBe(true);
		expect(filter?.excluded(".hidden")).toBe(true);
		expect(filter?.excluded("node_modules/x")).toBe(true);
		expect(filter?.excluded("guide.md")).toBe(false);
		expect(filter?.wanted("guide.md")).toBe(true);
		expect(filter?.wanted("notes.txt")).toBe(false);
		expect(reconciler.watchMounts(ATLAS_UID)).toBe(mounts);
		// Unchanged since: nothing published, no new mounts.
		expect(await reconciler.reconcile(ENTRY, "all")).toStrictEqual({
			kind: "reconciled",
			published: 0,
		});
	});

	it("gives no mounts for a project that has none", async () => {
		const { reconciler } = setup([]);
		expect(await reconciler.reconcile(ENTRY, "all")).toStrictEqual({
			kind: "reconciled",
			published: 0,
		});
		expect(reconciler.watchMounts(ATLAS_UID)).toStrictEqual([]);
	});

	it("publishes one change for a created, an edited and a deleted document, in path order", async () => {
		const { content, reconciler, documents } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.document(ROOT, "docs/new.md", "# New\n");
		content.document(ROOT, "docs/guide.md", "# Guide, edited\n");
		content.documents.delete(abs("docs/api/http.md"));
		expect(await reconciler.reconcile(ENTRY, [], { documents: true })).toMatchObject({
			published: 3,
		});
		expect(documents()).toStrictEqual([
			doc("docs/api/http.md", null),
			doc("docs/guide.md", rev("# Guide, edited\n")),
			doc("docs/new.md", rev("# New\n")),
		]);
		expect(await reconciler.reconcile(ENTRY, [], { documents: true })).toMatchObject({
			published: 0,
		});
	});

	it("leaves the documents out of a baseline asked without them, and takes them as seen at the next reconcile", async () => {
		const { content, reconciler, documents } = setup();
		expect(await reconciler.reconcile(ENTRY, "all", { documents: false })).toStrictEqual({
			kind: "reconciled",
			published: 0,
		});
		expect(content.documentCalls).toStrictEqual([]);
		expect(reconciler.watchMounts(ATLAS_UID)).toStrictEqual([]);
		content.document(ROOT, "docs/new.md", "# New\n");
		// Even a reconcile not asked for documents takes them, since none were seen: silently, with the mounts.
		const next = await reconciler.reconcile(ENTRY, []);
		expect(next).toMatchObject({ kind: "reconciled", published: 0 });
		expect(next.kind === "reconciled" ? next.mounts?.map((m) => m.path) : null).toStrictEqual([
			"docs",
		]);
		expect(documents()).toStrictEqual([]);
		content.document(ROOT, "docs/new.md", "# New, edited\n");
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(documents()).toStrictEqual([doc("docs/new.md", rev("# New, edited\n"))]);
	});

	it("compares documents only when asked, or on a full reconcile", async () => {
		const { content, reconciler, documents } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.document(ROOT, "docs/guide.md", "# Edited\n");
		await reconciler.reconcile(ENTRY, []);
		expect(documents()).toStrictEqual([]);
		await reconciler.reconcile(ENTRY, "all");
		expect(documents()).toStrictEqual([doc("docs/guide.md", rev("# Edited\n"))]);
	});

	it("reads only the files whose stamp changed, and nothing for a touch that keeps the bytes", async () => {
		const { content, reconciler, documents } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.documentCalls.length = 0;
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(content.documentCalls.filter((c) => c.startsWith("readDocument"))).toStrictEqual([]);

		content.stamps.set(abs("docs/guide.md"), "touched");
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(content.documentCalls.filter((c) => c.startsWith("readDocument"))).toStrictEqual([
			"readDocument docs/guide.md",
		]);
		expect(documents()).toStrictEqual([]);
	});

	it("gives one change with previous_path for a rename, and deletes and creates when it is ambiguous", async () => {
		const { content, reconciler, documents } = setup();
		content.document(ROOT, "docs/a.md", "same\n").document(ROOT, "docs/b.md", "same\n");
		await reconciler.reconcile(ENTRY, "all");

		content.documents.delete(abs("docs/guide.md"));
		content.document(ROOT, "docs/api/guide.md", "# Guide\n");
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(documents()).toStrictEqual([
			doc("docs/api/guide.md", rev("# Guide\n"), "docs/guide.md"),
		]);

		// Two files with the same bytes moved at once: which went where can't be told.
		content.documents.delete(abs("docs/a.md"));
		content.documents.delete(abs("docs/b.md"));
		content.document(ROOT, "docs/c.md", "same\n").document(ROOT, "docs/d.md", "same\n");
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(documents().slice(1)).toStrictEqual([
			doc("docs/a.md", null),
			doc("docs/b.md", null),
			doc("docs/c.md", rev("same\n")),
			doc("docs/d.md", rev("same\n")),
		]);
	});

	it("says a document is gone when it grows past the size limit or stops being text, and back when it returns", async () => {
		const { content, reconciler, documents } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.document(ROOT, "docs/guide.md", "x".repeat(MAX_DOCUMENT_BYTES + 1));
		content.document(ROOT, "docs/api/http.md", new Uint8Array([0x23, 0xff, 0xfe, 0x00]));
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(documents()).toStrictEqual([doc("docs/api/http.md", null), doc("docs/guide.md", null)]);

		// Still not documents after another change: nothing more.
		content.document(ROOT, "docs/guide.md", "y".repeat(MAX_DOCUMENT_BYTES + 1));
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(documents()).toHaveLength(2);

		content.document(ROOT, "docs/guide.md", "# Guide\n");
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(documents().at(-1)).toStrictEqual(doc("docs/guide.md", rev("# Guide\n")));
	});

	it("never reports a file its mount excludes, a hidden one or one that is not Markdown", async () => {
		const { content, reconciler, documents } = setup();
		await reconciler.reconcile(ENTRY, "all");
		content.document(ROOT, "docs/drafts/wip.md", "# WIP, edited\n");
		content.document(ROOT, "docs/drafts/more.md", "# More\n");
		content.document(ROOT, "docs/.hidden/a.md", "# hidden, edited\n");
		content.document(ROOT, "docs/node_modules/x/README.md", "# x\n");
		content.document(ROOT, "docs/notes.txt", "text\n");
		content.document(ROOT, "README.md", "# Outside any mount\n");
		await reconciler.reconcile(ENTRY, "all");
		expect(documents()).toStrictEqual([]);
	});

	it("reports a document under two mounts once, under the first", async () => {
		const { content, reconciler, documents } = setup([
			...DOCS,
			"  - key: api",
			"    path: docs/api",
		]);
		await reconciler.reconcile(ENTRY, "all");
		content.document(ROOT, "docs/api/http.md", "# HTTP, edited\n");
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(documents()).toStrictEqual([doc("docs/api/http.md", rev("# HTTP, edited\n"))]);
	});

	it("takes documents that come into or leave view by a mount change as seen, and gives the new mounts", async () => {
		const { content, reconciler, changes, documents, describe } = setup();
		await reconciler.reconcile(ENTRY, "all");

		// An outside edit of `documentation`: README.md is mounted, and drafts no longer excluded.
		describe([
			"documentation:",
			"  - key: docs",
			"    path: docs",
			"  - key: readme",
			"    path: README.md",
		]);
		content.document(ROOT, "docs/guide.md", "# Guide, edited meanwhile\n");
		const result = await reconciler.reconcile(ENTRY, []);
		expect(result.kind === "reconciled" ? result.mounts?.map((m) => m.path) : null).toStrictEqual([
			"docs",
			"README.md",
		]);
		expect(changes.map((c) => c.kind)).toStrictEqual(["project.edited", "document.changed"]);
		// The edit of a document listed before and after is still reported; the newly listed ones aren't.
		expect(documents()).toStrictEqual([doc("docs/guide.md", rev("# Guide, edited meanwhile\n"))]);

		// Unmounting docs: its documents leave view silently; README.md is still compared.
		describe(["documentation:", "  - key: readme", "    path: README.md"]);
		content.document(ROOT, "README.md", "# Atlas, edited\n");
		await reconciler.reconcile(ENTRY, []);
		expect(documents().slice(1)).toStrictEqual([
			doc("README.md", rev("# Atlas, edited\n"), null, "readme"),
		]);
		expect(reconciler.watchMounts(ATLAS_UID).map((m) => m.path)).toStrictEqual(["README.md"]);
	});

	it("follows the service's own mount and unmount, telling the watching, with no document event", async () => {
		const { reconciler, api, changes } = setup([]);
		await reconciler.reconcile(ENTRY, "all");
		const told: string[] = [];
		reconciler.onMountsChanged((uid) => told.push(uid));

		const mounted = await api.mountDocs({
			scope: { cwd: ROOT },
			path: "docs",
			exclude: ["drafts"],
		});
		expect(mounted.ok).toBe(true);
		expect(told).toStrictEqual([ATLAS_UID]);
		const result = await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(result).toMatchObject({ published: 0 });
		expect(result.kind === "reconciled" ? result.mounts?.map((m) => m.path) : null).toStrictEqual([
			"docs",
		]);
		expect(changes.map((c) => [c.kind, c.origin])).toStrictEqual([["project.edited", "shipfr"]]);

		const unmounted = await api.unmountDocs({ scope: { cwd: ROOT }, key: "docs" });
		expect(unmounted.ok).toBe(true);
		expect(told).toStrictEqual([ATLAS_UID, ATLAS_UID]);
		const after = await reconciler.reconcile(ENTRY, []);
		expect(after.kind === "reconciled" ? after.mounts : null).toStrictEqual([]);
		expect(changes.map((c) => c.kind)).toStrictEqual(["project.edited", "project.edited"]);
	});

	it("reports documents that appear with a mount folder made later, and keeps them while the project is gone", async () => {
		const { content, reconciler, documents } = setup();
		for (const path of [...content.documents.keys()]) {
			if (path.startsWith(abs("docs"))) content.documents.delete(path);
		}
		content.folders.delete(abs("docs"));
		await reconciler.reconcile(ENTRY, "all");
		content.document(ROOT, "docs/first.md", "# First\n");
		await reconciler.reconcile(ENTRY, [], { documents: true });
		expect(documents()).toStrictEqual([doc("docs/first.md", rev("# First\n"))]);

		content.descriptors.delete(ROOT);
		await reconciler.reconcile(ENTRY, "all");
		content.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", DOCS));
		await reconciler.reconcile(ENTRY, "all");
		expect(documents()).toHaveLength(1);
	});

	it("never writes", async () => {
		const { content, reconciler } = setup(DOCS_AND_README);
		await reconciler.reconcile(ENTRY, "all");
		content.document(ROOT, "docs/guide.md", "# Edited\n");
		await reconciler.reconcile(ENTRY, "all");
		expect(content.descriptorWrites).toStrictEqual([]);
		expect(content.plans).toStrictEqual([]);
	});
});
