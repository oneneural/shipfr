import type { Outcome, ShipfrError } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// ADR 0027: a document's optional lifecycle (type, status, owner, a review and supersession).

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
const sha = (text: string): string => revisionOf(encoder.encode(text));

const MOUNTS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"  - key: decisions",
	"    path: decisions",
];

const SPEC = [
	"---",
	"title: Search spec # the one we ship",
	"type: spec",
	"status: in review",
	"owner: ada",
	"superseded_by: docs/search-v2.md",
	"---",
	"",
	"Search finds issues.",
	"",
].join("\n");

function atlas() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS),
	);
	content
		.document(ROOT, "docs/spec.md", SPEC)
		.document(ROOT, "docs/search-v2.md", "# Search, again\n")
		.document(ROOT, "docs/plain.md", "﻿No frontmatter.\r\nSecond line.\r\n")
		.document(ROOT, "docs/broken.md", "---\ntitle: [unclosed\n---\nBody.\n")
		.document(
			ROOT,
			"docs/odd.md",
			[
				"---",
				"type: Not A Slug",
				"owner: 3",
				"reviewed_at: someday",
				"reviewed_revision: abc",
				"superseded_by: ../outside.md",
				"status: [a, b]",
				"---",
				"Odd.",
				"",
			].join("\n"),
		)
		.document(ROOT, "docs/gone.md", "---\nsuperseded_by: docs/nowhere.md\n---\nText.\n")
		.document(
			ROOT,
			"decisions/decision-1-one.md",
			"---\nid: decision-1\ntitle: One\nstatus: accepted\n---\nWe chose.\n",
		);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const text = (path: string): string => {
		const bytes = content.documents.get(`${ROOT}/${path}`);
		if (bytes === undefined) throw new Error(`no document ${path}`);
		return decoder.decode(bytes);
	};
	return { ports, content, api, text };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("reading a document's lifecycle", () => {
	it("lists and shows type, status, owner and supersession, for any document", async () => {
		const { api } = atlas();
		const listed = await api.listDocs({ scope });
		const list = value(listed);
		const spec = list.documents.find((d) => d.path === "docs/spec.md");
		expect(spec).toMatchObject({
			type: "spec",
			status: "in review",
			owner: "ada",
			reviewed_at: null,
			review_state: null,
			superseded_by: "docs/search-v2.md",
		});
		expect(
			listed.ok && listed.warnings.filter((w) => w.code === "link.document_unresolved"),
		).toStrictEqual([
			expect.objectContaining({
				message: expect.stringContaining("docs/gone.md is superseded by docs/nowhere.md"),
			}),
		]);
		const plain = list.documents.find((d) => d.path === "docs/plain.md");
		expect(plain).toMatchObject({
			status: null,
			type: null,
			owner: null,
			reviewed_at: null,
			review_state: null,
			superseded_by: null,
		});
		expect(
			value(await api.listDocs({ scope, status: "in review" })).documents.map((d) => d.path),
		).toStrictEqual(["docs/spec.md"]);
	});

	it("warns about each key of the wrong form and ignores it, keeping the document", async () => {
		const { api } = atlas();
		const odd = value(await api.showDoc({ scope, path: "docs/odd.md" })).document;
		expect(odd).toMatchObject({
			type: null,
			status: null,
			owner: null,
			reviewed_at: null,
			review_state: null,
			superseded_by: null,
			body: "Odd.\n",
		});
		expect(
			odd.diagnostics.filter((d) => d.code === "document.bad_value").map((d) => d.key),
		).toStrictEqual([
			"status",
			"superseded_by",
			"type",
			"owner",
			"reviewed_at",
			"reviewed_revision",
		]);
		const gone = value(await api.showDoc({ scope, path: "docs/gone.md" })).document;
		expect(gone.diagnostics.map((d) => d.code)).toStrictEqual(["link.document_unresolved"]);
		const spec = value(await api.showDoc({ scope, path: "docs/spec.md" })).document;
		expect(spec.diagnostics).toStrictEqual([]);
	});
});

describe("changing a document's lifecycle", () => {
	it("sets and clears each key with one value splice, keeping every other byte", async () => {
		// A clear writes `null`, as `doc update --clear` always has: the key reads as unset.
		const { api, text } = atlas();
		const path = "docs/spec.md";
		let read = value(await api.showDoc({ scope, path })).document;
		value(
			await api.updateDoc({
				scope,
				path,
				expected_revision: read.revision,
				type: "guide",
				status: "accepted",
				owner: "grace: ops",
				superseded_by: "decision-1",
			}),
		);
		expect(text(path)).toBe(
			SPEC.replace("type: spec", "type: guide")
				.replace("status: in review", "status: accepted")
				.replace("owner: ada", 'owner: "grace: ops"')
				.replace("superseded_by: docs/search-v2.md", "superseded_by: decision-1"),
		);
		read = value(await api.showDoc({ scope, path })).document;
		expect(read).toMatchObject({ type: "guide", status: "accepted", owner: "grace: ops" });
		value(
			await api.updateDoc({
				scope,
				path,
				expected_revision: read.revision,
				type: null,
				owner: null,
				status: null,
				superseded_by: null,
			}),
		);
		expect(text(path)).toBe(
			SPEC.replace("type: spec", "type: null")
				.replace("status: in review", "status: null")
				.replace("owner: ada", "owner: null")
				.replace("superseded_by: docs/search-v2.md", "superseded_by: null"),
		);
		expect(value(await api.showDoc({ scope, path })).document).toMatchObject({
			type: null,
			status: null,
			owner: null,
			superseded_by: null,
			diagnostics: [],
		});
	});

	it("gives a document with no frontmatter a new block for a lifecycle key, keeping its BOM and every byte", async () => {
		const { api, text } = atlas();
		const path = "docs/plain.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const updated = value(
			await api.updateDoc({
				scope,
				path,
				expected_revision: read.revision,
				owner: "ada",
				type: "note",
			}),
		);
		expect(updated.change).toBe("updated");
		expect(text(path)).toBe(
			"﻿---\r\ntype: note\r\nowner: ada\r\n---\r\nNo frontmatter.\r\nSecond line.\r\n",
		);
		expect(updated.document).toMatchObject({ type: "note", owner: "ada", title: "plain" });
	});

	it("still refuses a title on a document with no frontmatter, and any key on a broken one", async () => {
		const { api, content } = atlas();
		const plain = value(await api.showDoc({ scope, path: "docs/plain.md" })).document;
		const title = error(
			await api.updateDoc({
				scope,
				path: "docs/plain.md",
				expected_revision: plain.revision,
				title: "Plain",
				type: "note",
			}),
		);
		expect(title.code).toBe("edit.refused");
		const broken = value(await api.showDoc({ scope, path: "docs/broken.md" })).document;
		const refused = error(
			await api.updateDoc({
				scope,
				path: "docs/broken.md",
				expected_revision: broken.revision,
				type: "note",
			}),
		);
		expect(refused.code).toBe("edit.refused");
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("answers unchanged when a document with no frontmatter has a key cleared", async () => {
		const { api, content } = atlas();
		const read = value(await api.showDoc({ scope, path: "docs/plain.md" })).document;
		const same = value(
			await api.updateDoc({
				scope,
				path: "docs/plain.md",
				expected_revision: read.revision,
				owner: null,
			}),
		);
		expect(same.change).toBe("unchanged");
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("refuses values of the wrong form, writing nothing", async () => {
		const { api, content } = atlas();
		const read = value(await api.showDoc({ scope, path: "docs/spec.md" })).document;
		const ask = { scope, path: "docs/spec.md", expected_revision: read.revision };
		expect(error(await api.updateDoc({ ...ask, type: "Big Spec" })).details?.reason).toBe("type");
		expect(error(await api.updateDoc({ ...ask, owner: "two\nlines" })).details?.reason).toBe(
			"owner",
		);
		expect(error(await api.updateDoc({ ...ask, superseded_by: "../out.md" })).details?.reason).toBe(
			"superseded_by",
		);
		expect(error(await api.updateDoc({ ...ask, review: "yes" } as never)).details?.reason).toBe(
			"review",
		);
		expect(error(await api.updateDoc({ ...ask, review: true, body: "x\n" })).details?.reason).toBe(
			"review",
		);
		expect(
			error(await api.updateDoc({ ...ask, source: "x\n", owner: "ada" })).details?.reason,
		).toBe("source_with_others");
		const decision = value(await api.showDoc({ scope, path: "decision-1" })).document;
		expect(
			error(
				await api.updateDoc({
					scope,
					path: "decision-1",
					expected_revision: decision.revision,
					status: "done",
				}),
			).details?.reason,
		).toBe("status");
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("refuses a stale revision, and a change made outside ShipFR before the write", async () => {
		const { api, content, text } = atlas();
		const path = "docs/spec.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const stale = error(
			await api.updateDoc({ scope, path, expected_revision: sha("other"), owner: "grace" }),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		content.beforeDocumentWrite = (root, at) => {
			content.document(root, at, SPEC.replace("Search finds issues.", "Edited by hand."));
		};
		const raced = error(
			await api.updateDoc({ scope, path, expected_revision: read.revision, review: true }),
		);
		expect(raced.code).toBe("conflict.stale_revision");
		expect(text(path)).toContain("Edited by hand.");
		expect(text(path)).not.toContain("reviewed_at");
		expect(content.documentWrites).toStrictEqual([]);
	});
});

describe("reviewing a document", () => {
	it("records the date and the body's revision in one write, and shows a body edit as changed since review", async () => {
		const { api, text } = atlas();
		const path = "docs/spec.md";
		let read = value(await api.showDoc({ scope, path })).document;
		const reviewed = value(
			await api.updateDoc({ scope, path, expected_revision: read.revision, review: true }),
		);
		const body = "\nSearch finds issues.\n";
		expect(text(path)).toBe(
			SPEC.replace(
				"superseded_by: docs/search-v2.md\n",
				`superseded_by: docs/search-v2.md\nreviewed_at: "2026-11-29"\nreviewed_revision: ${sha(body)}\n`,
			),
		);
		expect(reviewed.document).toMatchObject({ reviewed_at: "2026-11-29", review_state: "current" });

		// A frontmatter change keeps the review current; a body change makes it a hint, never an error.
		read = value(await api.showDoc({ scope, path })).document;
		value(await api.updateDoc({ scope, path, expected_revision: read.revision, owner: "grace" }));
		read = value(await api.showDoc({ scope, path })).document;
		expect(read.review_state).toBe("current");
		value(
			await api.updateDoc({ scope, path, expected_revision: read.revision, body: "\nChanged.\n" }),
		);
		read = value(await api.showDoc({ scope, path })).document;
		expect(read.review_state).toBe("changed");
		expect(read.diagnostics).toStrictEqual([]);
		const listed = value(await api.listDocs({ scope })).documents.find((d) => d.path === path);
		expect(listed?.review_state).toBe("changed");

		// Reviewing again makes it current; clearing the review clears both keys.
		value(await api.updateDoc({ scope, path, expected_revision: read.revision, review: true }));
		read = value(await api.showDoc({ scope, path })).document;
		expect(read.review_state).toBe("current");
		value(await api.updateDoc({ scope, path, expected_revision: read.revision, review: false }));
		read = value(await api.showDoc({ scope, path })).document;
		expect(read).toMatchObject({ reviewed_at: null, review_state: null });
		expect(text(path)).toContain("reviewed_at: null\nreviewed_revision: null\n");
	});

	it("reviews a document with no frontmatter by giving it one, the body unchanged", async () => {
		const { api, text } = atlas();
		const path = "docs/plain.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const updated = value(
			await api.updateDoc({ scope, path, expected_revision: read.revision, review: true }),
		);
		expect(text(path)).toBe(
			`﻿---\r\nreviewed_at: "2026-11-29"\r\nreviewed_revision: ${sha(read.body)}\r\n---\r\n${read.body}`,
		);
		expect(updated.document).toMatchObject({ review_state: "current", body: read.body });
	});

	it("repeats a keyed review once, and a review stopped mid-way rolls forward", async () => {
		const { api, ports, content } = atlas();
		const path = "docs/spec.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const ask = {
			scope,
			path,
			expected_revision: read.revision,
			review: true,
			idempotency_key: KEY,
		};
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped here" });
		expect(error(await api.updateDoc(ask)).code).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		const again = await api.updateDoc(ask);
		expect(value(again)).toMatchObject({ change: "updated", previous_revision: read.revision });
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(content.documentWrites).toHaveLength(1);
		expect(value(await api.showDoc({ scope, path })).document.review_state).toBe("current");
	});
});

describe("archiving a document", () => {
	it("writes only archived_at, keeps the file where it is, and keeps the first day on a repeat", async () => {
		const { api, text, content } = atlas();
		const path = "docs/spec.md";
		const before = [...content.documents.keys()].sort();
		let read = value(await api.showDoc({ scope, path })).document;
		const archived = value(
			await api.updateDoc({ scope, path, expected_revision: read.revision, archived: true }),
		);
		expect(archived.change).toBe("updated");
		expect(text(path)).toBe(
			SPEC.replace(
				"superseded_by: docs/search-v2.md\n",
				'superseded_by: docs/search-v2.md\narchived_at: "2026-11-29"\n',
			),
		);
		expect(archived.document.archived_at).toBe("2026-11-29");
		expect([...content.documents.keys()].sort()).toStrictEqual(before);

		// Archived, it is still read and written; archiving it again keeps its day and writes nothing.
		read = value(await api.showDoc({ scope, path })).document;
		expect(read).toMatchObject({ archived_at: "2026-11-29", diagnostics: [] });
		const again = value(
			await api.updateDoc({ scope, path, expected_revision: read.revision, archived: true }),
		);
		expect(again.change).toBe("unchanged");
		value(
			await api.updateDoc({
				scope,
				path,
				expected_revision: read.revision,
				body: "\nStill here.\n",
			}),
		);
		read = value(await api.showDoc({ scope, path })).document;
		expect(read).toMatchObject({ archived_at: "2026-11-29", body: "\nStill here.\n" });

		// Unarchiving clears it in place.
		const restored = value(
			await api.updateDoc({ scope, path, expected_revision: read.revision, archived: false }),
		);
		expect(restored.document.archived_at).toBeNull();
		expect(text(path)).toContain("archived_at: null\n");
		expect([...content.documents.keys()].sort()).toStrictEqual(before);
	});

	it("refuses to archive or unarchive in a read-only mount, writing nothing", async () => {
		const { api, text, content } = atlas();
		content
			.descriptor(
				ROOT,
				descriptorText(ATLAS_UID, "ATL", "Atlas", [
					...MOUNTS,
					"  - key: shelf",
					"    path: shelf",
					"    editable: false",
				]),
			)
			.document(ROOT, "shelf/old.md", "---\ntitle: Old\n---\nKept.\n")
			.document(ROOT, "shelf/gone.md", '---\narchived_at: "2026-11-01"\n---\nGone.\n');
		for (const [path, archived] of [
			["shelf/old.md", true],
			["shelf/gone.md", false],
		] as const) {
			const before = text(path);
			const read = value(await api.showDoc({ scope, path })).document;
			const refused = error(
				await api.updateDoc({ scope, path, expected_revision: read.revision, archived }),
			);
			expect(refused.details?.reason).toBe("read_only");
			expect(text(path)).toBe(before);
		}
		expect(content.documentWrites).toHaveLength(0);
	});

	it("gives a document with no frontmatter a new block, keeping its BOM and every byte", async () => {
		const { api, text } = atlas();
		const path = "docs/plain.md";
		const read = value(await api.showDoc({ scope, path })).document;
		value(await api.updateDoc({ scope, path, expected_revision: read.revision, archived: true }));
		expect(text(path)).toBe(
			'﻿---\r\narchived_at: "2026-11-29"\r\n---\r\nNo frontmatter.\r\nSecond line.\r\n',
		);
	});

	it("is left out of doc list unless asked, and counted", async () => {
		const { api } = atlas();
		const allOutcome = await api.listDocs({ scope });
		const all = value(allOutcome);
		const read = value(await api.showDoc({ scope, path: "docs/search-v2.md" })).document;
		value(
			await api.updateDoc({
				scope,
				path: "docs/search-v2.md",
				expected_revision: read.revision,
				archived: true,
			}),
		);
		const listedOutcome = await api.listDocs({ scope });
		const listed = value(listedOutcome);
		expect(listed.documents.map((d) => d.path)).toStrictEqual(
			all.documents.map((d) => d.path).filter((p) => p !== "docs/search-v2.md"),
		);
		expect(listed).toMatchObject({ total: all.total - 1, archived_left_out: 1 });
		// The superseded_by that names it still resolves: the warnings see every document.
		expect(listedOutcome.ok && listedOutcome.warnings).toStrictEqual(
			allOutcome.ok && allOutcome.warnings,
		);
		expect(allOutcome.ok && allOutcome.warnings.length).toBeGreaterThan(0);
		expect(listed.mounts).toStrictEqual(all.mounts);

		const asked = value(await api.listDocs({ scope, archived: true }));
		expect(asked.documents.map((d) => d.path)).toStrictEqual(all.documents.map((d) => d.path));
		expect(asked).toMatchObject({ total: all.total, archived_left_out: 0 });
		expect(asked.documents.find((d) => d.path === "docs/search-v2.md")?.archived_at).toBe(
			"2026-11-29",
		);
		// The filters apply first: only archived documents they keep are counted.
		expect(value(await api.listDocs({ scope, series: "decision" })).archived_left_out).toBe(0);
	});

	it("reads an archived_at of the wrong form as not archived, with a warning", async () => {
		const { api, content } = atlas();
		content.document(ROOT, "docs/when.md", "---\narchived_at: last week\n---\nText.\n");
		const shown = value(await api.showDoc({ scope, path: "docs/when.md" })).document;
		expect(shown.archived_at).toBeNull();
		expect(shown.diagnostics).toMatchObject([{ code: "document.bad_value", key: "archived_at" }]);
		expect(value(await api.listDocs({ scope })).documents.map((d) => d.path)).toContain(
			"docs/when.md",
		);
	});

	it("refuses an archived that is not true or false, writing nothing", async () => {
		const { api, text } = atlas();
		const path = "docs/spec.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const refused = error(
			await api.updateDoc({
				scope,
				path,
				expected_revision: read.revision,
				archived: "yes" as unknown as boolean,
			}),
		);
		expect(refused).toMatchObject({ code: "invalid_input", details: { reason: "archived" } });
		expect(text(path)).toBe(SPEC);
		expect(
			error(await api.listDocs({ scope, archived: 1 as unknown as boolean })).details,
		).toMatchObject({ field: "archived" });
	});

	it("is still found by search, marked, and ranked after the active hits of its band", async () => {
		const { api } = atlas();
		const titles = async (): Promise<[string, string | null][]> =>
			value(await api.search({ scope, query: "search" })).hits.flatMap((hit) =>
				hit.kind === "document" ? [[hit.path, hit.archived_at] as [string, string | null]] : [],
			);
		expect(await titles()).toStrictEqual([
			["docs/search-v2.md", null],
			["docs/spec.md", null],
		]);
		const read = value(await api.showDoc({ scope, path: "docs/search-v2.md" })).document;
		value(
			await api.updateDoc({
				scope,
				path: "docs/search-v2.md",
				expected_revision: read.revision,
				archived: true,
			}),
		);
		expect(await titles()).toStrictEqual([
			["docs/spec.md", null],
			["docs/search-v2.md", "2026-11-29"],
		]);
	});
});
