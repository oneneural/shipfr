import type { Outcome } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-330.2, ADR 0027: wiki links count as backlinks, resolved when read (a record ID, then a path from the project
// root, then a file name), from the index's raw rows while a file's stamp holds and from the file otherwise.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };

const MOUNTS = ["documentation:", "  - key: docs", "    path: docs"];

function wiki() {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS))
		.issue(
			ROOT,
			"ATL-1-recover.md",
			issueText(1, { title: '"Recover imports"' }).replace("Body of 1.", "See [[RELEASING]]."),
		)
		.issue(ROOT, "ATL-2-login.md", issueText(2, { title: '"Login page"' }))
		.document(ROOT, "docs/pick.md", "---\nid: decision-34\ntitle: The pick\n---\n\n# Pick\n")
		.document(ROOT, "docs/releasing.md", "# Releasing\n\n## Tags\n")
		.document(ROOT, "docs/Café Notes.md", "# Café notes\n")
		.document(ROOT, "docs/guide.md", "# Guide\n")
		.document(ROOT, "docs/old/guide.md", "# Old guide\n")
		.document(
			ROOT,
			"docs/a.md",
			"# A\r\n\r\nBy [[decision-34]], see [[releasing#tags|how to tag]] and `[[guide]]`.\r\n",
		)
		.document(
			ROOT,
			"docs/b.md",
			"# B\n\n```\n[[releasing]]\n```\n\n\\[[releasing]] and [[pick.md]]\n",
		)
		.document(ROOT, "docs/c.md", "# C\n\n[[café notes]]\n")
		.document(ROOT, "docs/d.md", "# D\n\n[[guide]]\n")
		.document(ROOT, "docs/e.md", "# E\n\n[[docs/guide.md|the guide]]\n");
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	return { ports, content, api: createShipfr(ports) };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

type Api = ReturnType<typeof wiki>["api"];

async function backlinks(api: Api, path: string): Promise<[string[], (string | null)[]]> {
	const shown = value(await api.showDoc({ scope, path }));
	return [shown.linked_documents.map((d) => d.path), shown.linked_issues.map((i) => i.id)];
}

describe("doc show counts wiki links (SHIP-330.2)", () => {
	it("by record ID, path and file name, never in code or after an escape, from the files with no index", async () => {
		const { api, ports } = wiki();
		expect(await backlinks(api, "docs/releasing.md")).toStrictEqual([["docs/a.md"], ["ATL-1"]]);
		expect(await backlinks(api, "docs/pick.md")).toStrictEqual([["docs/a.md", "docs/b.md"], []]);
		expect(await backlinks(api, "docs/Café Notes.md")).toStrictEqual([["docs/c.md"], []]);
		// `[[guide]]` names two documents, so it links neither; the path names one.
		expect(await backlinks(api, "docs/guide.md")).toStrictEqual([["docs/e.md"], []]);
		expect(await backlinks(api, "docs/old/guide.md")).toStrictEqual([[], []]);
		expect(ports.index.opens).toStrictEqual([]);
		expect(ports.content.documentWrites).toStrictEqual([]);
	});

	it("keeps the raw targets in the index and gives the same answers from it", async () => {
		const { api, ports } = wiki();
		const without = await Promise.all(
			["docs/releasing.md", "docs/pick.md", "docs/guide.md"].map((path) => backlinks(api, path)),
		);
		value(await api.rebuildIndex({ scope }));
		const stored = ports.index.entries.get(ATLAS_UID);
		expect(stored?.get("document:docs/a.md")?.wikiLinks).toStrictEqual([
			{ target: "decision-34", line: 3 },
			{ target: "releasing", line: 3 },
		]);
		expect(stored?.get("document:docs/c.md")?.wikiLinks).toStrictEqual([
			{ target: "café notes", line: 3 },
		]);
		expect(stored?.get("issue:ATL-1-recover.md")?.wikiLinks).toStrictEqual([
			{ target: "RELEASING", line: 11 },
		]);
		const indexed = await Promise.all(
			["docs/releasing.md", "docs/pick.md", "docs/guide.md"].map((path) => backlinks(api, path)),
		);
		expect(indexed).toStrictEqual(without);
	});

	it("resolves when read: a new document with the same name makes a name link ambiguous, without a rebuild", async () => {
		const { api, content } = wiki();
		value(await api.search({ scope, query: "releasing" }));
		const reads = (): string[] =>
			content.documentCalls.filter((call) => call.startsWith("readDocument"));
		content.documentCalls.length = 0;
		expect(await backlinks(api, "docs/releasing.md")).toStrictEqual([["docs/a.md"], ["ATL-1"]]);
		// The index is current: only the document shown is read, and no record ID is looked up for these targets.
		expect(reads()).toStrictEqual(["readDocument docs/releasing.md"]);

		content.document(ROOT, "docs/old/releasing.md", "# Releasing, before\n");
		expect(await backlinks(api, "docs/releasing.md")).toStrictEqual([[], []]);
		// A path still names one document.
		content.document(ROOT, "docs/e.md", "# E\n\n[[docs/releasing.md]]\n");
		expect(await backlinks(api, "docs/releasing.md")).toStrictEqual([["docs/e.md"], []]);
	});

	it("takes a record ID before a file name, and a duplicate ID names no document", async () => {
		const { api, content } = wiki();
		content.document(ROOT, "docs/decision-34.md", "# Named like the ID\n");
		expect(await backlinks(api, "docs/pick.md")).toStrictEqual([["docs/a.md", "docs/b.md"], []]);
		expect((await backlinks(api, "docs/decision-34.md"))[0]).toStrictEqual([]);
		content.document(ROOT, "docs/again.md", "---\nid: decision-34\n---\n\n# Again\n");
		expect((await backlinks(api, "docs/pick.md"))[0]).toStrictEqual(["docs/b.md"]);
	});
});
