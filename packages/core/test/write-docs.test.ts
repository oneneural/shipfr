import type { DocWriteResult, Outcome, ShipfrError } from "@shipfr/contracts";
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

// ADR 0017: writable documents, record IDs and `doc create --series` (SHIP-282.7).

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";

const MOUNTS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"    exclude:",
	"      - drafts",
	"  - key: decisions",
	"    path: decisions",
	"  - key: archive",
	"    path: archive",
	"    editable: false",
	"  - key: odd",
	"    path: odd",
	'    editable: "yes"',
];

const DECISION_1 = [
	"---",
	"id: decision-1",
	'title: "Use one email provider"',
	'date: "2026-12-01"',
	"status: accepted",
	"---",
	"",
	"## Context",
	"",
	"Codes must arrive within a minute.",
	"",
].join("\n");

function atlas() {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS),
	);
	content
		.document(ROOT, "docs/doc-1-roadmap.md", "---\nid: doc-1\ntitle: Roadmap\n---\n\nThe plan.\n")
		.document(ROOT, "docs/plain.md", "No frontmatter.\r\nSecond line.\r\n")
		.document(ROOT, "decisions/decision-1-use-one-email-provider.md", DECISION_1)
		// Numbered by its file name only: the next decision is 8, not 2.
		.document(ROOT, "decisions/decision-7-old.md", "# An old note\n")
		.document(ROOT, "archive/old.md", "---\ntitle: Old\n---\nKept.\n")
		.folder(`${ROOT}/odd`);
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

describe("createDoc", () => {
	it("creates a document inside a mount under the lock, journaled, and says so with origin shipfr", async () => {
		const { api, ports, content, text } = atlas();
		const created = value(
			await api.createDoc({ scope, path: "docs/guides/setup.md", body: "# Setup\n\nRun it.\n" }),
		);
		expect(created.change).toBe("created");
		expect(created.previous_revision).toBeNull();
		expect(created.document).toMatchObject({
			path: "docs/guides/setup.md",
			mount: "docs",
			title: "Setup",
			id: null,
			revision: revisionOf(encoder.encode("# Setup\n\nRun it.\n")),
		});
		expect(text("docs/guides/setup.md")).toBe("# Setup\n\nRun it.\n");
		expect(content.documentWrites).toStrictEqual([
			{ path: "docs/guides/setup.md", kind: "create", locked: true },
		]);
		expect(content.plans.map((plan) => plan.file)).toStrictEqual(["docs/guides/setup.md"]);
		expect(ports.runtime.calls).toContain("begin doc.create docs/guides/setup.md");
		expect(ports.events.changes).toStrictEqual([
			{
				kind: "document.changed",
				origin: "shipfr",
				project: { uid: ATLAS_UID, key: "ATL", path: ROOT },
				issue: null,
				document: { path: "docs/guides/setup.md", mount: "docs", previous_path: null },
				revision: created.document.revision,
				fields: null,
			},
		]);
	});

	it.each([
		["notes/a.md", "outside_mount"],
		["../a.md", "path_form"],
		["/etc/a.md", "path_form"],
		["docs/.hidden/a.md", "excluded"],
		["docs/drafts/a.md", "excluded"],
		["docs/a.txt", "not_markdown"],
		["archive/new.md", "read_only"],
		["odd/new.md", "read_only"],
		// Names Windows can't hold, refused on every system (ADR 0036, SHIP-364.3).
		["docs/con.md", "windows_name"],
		["docs/nul.md", "windows_name"],
		["docs/CON.md", "windows_name"],
		["docs/Lpt9.notes.md", "windows_name"],
		["docs/con/a.md", "windows_name"],
		["docs/notes./a.md", "windows_name"],
		["docs/notes /a.md", "windows_name"],
		["docs/what?.md", "windows_name"],
		["docs/a<b>.md", "windows_name"],
	])("refuses %s (%s) and writes nothing", async (path, reason) => {
		const { api, content } = atlas();
		const failed = error(await api.createDoc({ scope, path, body: "x\n" }));
		expect(failed.code).toBe("invalid_input");
		expect(failed.details?.reason).toBe(reason);
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("puts a document in a folder already there whatever its name, and refuses only the folders it makes (SHIP-364.3)", async () => {
		const { api, content, text } = atlas();
		// A mount's folders made before the rule, or on another system: the person's, used as they are.
		content.document(ROOT, "docs/Notes: inbox/old.md", "old\n").folder(`${ROOT}/docs/drafts.`);
		const made = value(await api.createDoc({ scope, path: "docs/Notes: inbox/a.md", body: "a\n" }));
		expect(made.document.path).toBe("docs/Notes: inbox/a.md");
		expect(text("docs/Notes: inbox/a.md")).toBe("a\n");
		value(await api.createDoc({ scope, path: "docs/drafts./b.md", body: "b\n" }));
		// A folder it would make below one already there is still checked, and so is the file's own name.
		for (const path of ["docs/Notes: inbox/new: one/c.md", "docs/Notes: inbox/con.md"]) {
			expect(error(await api.createDoc({ scope, path, body: "x\n" })).details).toMatchObject({
				reason: "windows_name",
				path,
			});
		}
	});

	it("never writes over a file: conflict.document_exists", async () => {
		const { api, text } = atlas();
		const failed = error(await api.createDoc({ scope, path: "docs/plain.md", body: "new\n" }));
		expect(failed.code).toBe("conflict.document_exists");
		expect(failed.details).toStrictEqual({ path: "docs/plain.md" });
		expect(text("docs/plain.md")).toBe("No frontmatter.\r\nSecond line.\r\n");
	});

	it("refuses a folder whose link leads out of its mount", async () => {
		const { api, content } = atlas();
		content.outsideMount.add(`${ROOT}/docs/linked`);
		const failed = error(await api.createDoc({ scope, path: "docs/linked/a.md", body: "x\n" }));
		expect(failed.details?.reason).toBe("outside_mount");
	});

	it("numbers a new decision after the highest in any id or file name, with its frontmatter", async () => {
		const { api, ports, text } = atlas();
		const today = ports.clock.now().toISOString().slice(0, 10);
		const created = value(
			await api.createDoc({
				scope,
				path: "decisions",
				series: "decision",
				title: "Keep codes for ten minutes",
				body: "## Context\n\nLong enough to switch apps.\n",
			}),
		);
		const path = "decisions/decision-8-keep-codes-for-ten-minutes.md";
		expect(created.document).toMatchObject({ path, id: "decision-8", status: "proposed" });
		expect(text(path)).toBe(
			[
				"---",
				"id: decision-8",
				'title: "Keep codes for ten minutes"',
				`date: "${today}"`,
				"status: proposed",
				"---",
				"",
				"## Context",
				"",
				"Long enough to switch apps.",
				"",
			].join("\n"),
		);
		const next = value(
			await api.createDoc({
				scope,
				path: "decisions",
				series: "decision",
				title: "Accept it",
				status: "accepted",
			}),
		);
		expect(next.document).toMatchObject({ id: "decision-9", status: "accepted" });
	});

	it("checks a record's series, title and status before anything", async () => {
		const { api, content } = atlas();
		const cases = [
			{ series: "Decision", title: "x" },
			{ series: "decision" },
			{ series: "decision", title: "x", status: "maybe" },
		];
		for (const ask of cases) {
			expect(error(await api.createDoc({ scope, path: "decisions", ...ask })).code).toBe(
				"invalid_input",
			);
		}
		expect(
			error(await api.createDoc({ scope, path: "docs/a.md", title: "x" })).details?.reason,
		).toBe("title");
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("repeats a keyed create once", async () => {
		const { api, content } = atlas();
		const ask = { scope, path: "docs/once.md", body: "Once.\n", idempotency_key: KEY };
		const first = value(await api.createDoc(ask));
		const again = value(await api.createDoc(ask));
		expect(again).toStrictEqual(first);
		expect(content.documentWrites).toHaveLength(1);
	});
});

describe("record IDs", () => {
	it("shows a document by its record ID", async () => {
		const { api } = atlas();
		expect(value(await api.showDoc({ scope, path: "decision-1" })).document.path).toBe(
			"decisions/decision-1-use-one-email-provider.md",
		);
		expect(value(await api.showDoc({ scope, path: "doc-1" })).document).toMatchObject({
			path: "docs/doc-1-roadmap.md",
			id: "doc-1",
		});
		const none = error(await api.showDoc({ scope, path: "decision-99" }));
		expect(none.code).toBe("not_found.document");
		expect(none.details).toStrictEqual({ id: "decision-99", reason: "no_record" });
	});

	it("reports a duplicate ID with both paths, on lookup, show and list", async () => {
		const { api, content } = atlas();
		content.document(ROOT, "docs/copy.md", DECISION_1);
		const failed = error(await api.showDoc({ scope, path: "decision-1" }));
		expect(failed.code).toBe("not_found.document");
		expect(failed.details).toStrictEqual({
			id: "decision-1",
			reason: "duplicate",
			paths: ["decisions/decision-1-use-one-email-provider.md", "docs/copy.md"],
		});
		const shown = value(await api.showDoc({ scope, path: "docs/copy.md" }));
		const duplicate = shown.document.diagnostics.find((d) => d.code === "document.duplicate_id");
		expect(duplicate?.message).toContain(
			"decisions/decision-1-use-one-email-provider.md, docs/copy.md",
		);
		const listed = await api.listDocs({ scope });
		expect(listed.ok && listed.warnings.map((w) => w.code)).toContain("document.duplicate_id");
	});

	it("filters the list by series and status, and warns of a bad value", async () => {
		const { api, content } = atlas();
		content.document(
			ROOT,
			"decisions/decision-2-x.md",
			"---\nid: decision-2\ntitle: X\nstatus: proposed\n---\n",
		);
		content.document(
			ROOT,
			"decisions/decision-3-y.md",
			"---\nid: decision-3\ntitle: Y\nstatus: maybe\n---\n",
		);
		const proposed = value(await api.listDocs({ scope, series: "decision", status: "proposed" }));
		expect(proposed.documents.map((d) => d.path)).toStrictEqual(["decisions/decision-2-x.md"]);
		expect(proposed.total).toBe(1);
		const decisions = value(await api.listDocs({ scope, series: "decision" }));
		expect(decisions.documents.map((d) => [d.id, d.status])).toStrictEqual([
			["decision-1", "accepted"],
			["decision-2", "proposed"],
			["decision-3", null],
		]);
		const shown = value(await api.showDoc({ scope, path: "decision-3" }));
		expect(shown.document.diagnostics.map((d) => [d.code, d.key])).toStrictEqual([
			["document.bad_value", "status"],
		]);
		expect(error(await api.listDocs({ scope, series: "Decision" })).code).toBe("invalid_input");
	});
});

describe("updateDoc", () => {
	it("replaces the body and keeps the frontmatter byte for byte", async () => {
		const { api, ports, text } = atlas();
		const path = "decisions/decision-1-use-one-email-provider.md";
		const read = value(await api.showDoc({ scope, path: "decision-1" })).document;
		const updated = value(
			await api.updateDoc({
				scope,
				path: "decision-1",
				expected_revision: read.revision,
				body: "\n## Context\n\nChanged.\n",
				status: "superseded",
				superseded_by: "decision-7",
			}),
		);
		expect(updated.change).toBe("updated");
		expect(updated.previous_revision).toBe(read.revision);
		expect(text(path)).toBe(
			[
				"---",
				"id: decision-1",
				'title: "Use one email provider"',
				'date: "2026-12-01"',
				"status: superseded",
				"superseded_by: decision-7",
				"---",
				"",
				"## Context",
				"",
				"Changed.",
				"",
			].join("\n"),
		);
		expect(ports.events.changes.map((c) => [c.kind, c.origin])).toStrictEqual([
			["document.changed", "shipfr"],
		]);
	});

	it("replaces the whole text of a document without frontmatter, in its own newline", async () => {
		const { api, text } = atlas();
		const read = value(await api.showDoc({ scope, path: "docs/plain.md" })).document;
		value(
			await api.updateDoc({
				scope,
				path: "docs/plain.md",
				expected_revision: read.revision.slice(0, 19),
				body: "New text.\nTwo.\n",
			}),
		);
		expect(text("docs/plain.md")).toBe("New text.\r\nTwo.\r\n");
		const refused = error(
			await api.updateDoc({
				scope,
				path: "docs/plain.md",
				expected_revision: revisionOf(encoder.encode("New text.\r\nTwo.\r\n")),
				title: "Plain",
			}),
		);
		expect(refused.code).toBe("edit.refused");
	});

	it("refuses a stale revision, and a change made outside ShipFR between the read and the write", async () => {
		const { api, content, text } = atlas();
		const path = "docs/doc-1-roadmap.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const stale = error(
			await api.updateDoc({
				scope,
				path,
				expected_revision: `sha256:${"0".repeat(64)}`,
				body: "x\n",
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(stale.details).toMatchObject({ path, current_revision: read.revision });

		content.beforeDocumentWrite = (root, at) => {
			content.document(root, at, "---\nid: doc-1\ntitle: Roadmap\n---\n\nEdited by hand.\n");
		};
		const raced = error(
			await api.updateDoc({ scope, path, expected_revision: read.revision, body: "Mine.\n" }),
		);
		expect(raced.code).toBe("conflict.stale_revision");
		expect(text(path)).toContain("Edited by hand.");
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("needs the revision read, a change, valid values, and a writable mount", async () => {
		const { api, content } = atlas();
		const path = "archive/old.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const ask = { scope, path, expected_revision: read.revision };
		expect(error(await api.updateDoc({ ...ask, body: "x\n" })).details?.reason).toBe("read_only");
		expect(error(await api.updateDoc({ ...ask })).details?.reason).toBe("empty");
		expect(
			error(await api.updateDoc({ scope, path: "decision-1", body: "x" } as never)).details?.field,
		).toBe("expected_revision");
		const decision = value(await api.showDoc({ scope, path: "decision-1" })).document;
		const bad = { scope, path: "decision-1", expected_revision: decision.revision };
		expect(error(await api.updateDoc({ ...bad, status: "maybe" })).details?.reason).toBe("status");
		expect(error(await api.updateDoc({ ...bad, date: "yesterday" })).details?.reason).toBe("date");
		expect(error(await api.updateDoc({ ...bad, superseded_by: "seven" })).details?.reason).toBe(
			"superseded_by",
		);
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("answers unchanged when nothing changes, and repeats a keyed update once", async () => {
		const { api, content } = atlas();
		const path = "docs/doc-1-roadmap.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const same = value(
			await api.updateDoc({ scope, path, expected_revision: read.revision, body: "\nThe plan.\n" }),
		);
		expect(same.change).toBe("unchanged");
		const ask = {
			scope,
			path,
			expected_revision: read.revision,
			body: "New plan.\n",
			idempotency_key: KEY,
		};
		const first: DocWriteResult = value(await api.updateDoc(ask));
		expect(value(await api.updateDoc(ask))).toStrictEqual(first);
		expect(content.documentWrites).toHaveLength(1);
	});
});

describe("updateDoc with a whole source (SHIP-305.5)", () => {
	const path = "docs/doc-1-roadmap.md";

	it("reads the source as frontmatter_source and body, and writes the text exactly as given", async () => {
		const { api, ports, text } = atlas();
		const read = value(await api.showDoc({ scope, path })).document;
		expect(read.frontmatter_source).toBe("---\nid: doc-1\ntitle: Roadmap\n---\n");
		expect((read.frontmatter_source ?? "") + read.body).toBe(text(path));
		const plain = value(await api.showDoc({ scope, path: "docs/plain.md" })).document;
		expect(plain.frontmatter_source).toBeNull();
		const source =
			"---\nid: doc-1\ntitle: Roadmap, fixed\nowner: dana\n---\n\nThe plan, and more.\n";
		const updated = value(
			await api.updateDoc({ scope, path, expected_revision: read.revision, source }),
		);
		expect(updated.change).toBe("updated");
		expect(updated.previous_revision).toBe(read.revision);
		expect(updated.document.revision).toBe(revisionOf(encoder.encode(source)));
		expect(updated.document.title).toBe("Roadmap, fixed");
		expect(text(path)).toBe(source);
		expect(ports.events.changes.map((c) => [c.kind, c.origin])).toStrictEqual([
			["document.changed", "shipfr"],
		]);
	});

	it("keeps a CRLF file's line endings, and answers unchanged for only other line endings", async () => {
		const { api, content, text } = atlas();
		const read = value(await api.showDoc({ scope, path: "docs/plain.md" })).document;
		const same = value(
			await api.updateDoc({
				scope,
				path: "docs/plain.md",
				expected_revision: read.revision,
				source: "No frontmatter.\nSecond line.\n",
			}),
		);
		expect(same.change).toBe("unchanged");
		expect(content.documentWrites).toStrictEqual([]);
		value(
			await api.updateDoc({
				scope,
				path: "docs/plain.md",
				expected_revision: read.revision,
				source: "No frontmatter.\nSecond line, edited.\nThird.\n",
			}),
		);
		expect(text("docs/plain.md")).toBe("No frontmatter.\r\nSecond line, edited.\r\nThird.\r\n");
	});

	it("refuses a stale revision, and a change made outside ShipFR between the read and the write", async () => {
		const { api, content, text } = atlas();
		const read = value(await api.showDoc({ scope, path })).document;
		const stale = error(
			await api.updateDoc({
				scope,
				path,
				expected_revision: `sha256:${"0".repeat(64)}`,
				source: "Mine.\n",
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		expect(stale.details).toMatchObject({ path, current_revision: read.revision });
		content.beforeDocumentWrite = (root, at) => {
			content.document(root, at, "---\nid: doc-1\ntitle: Roadmap\n---\n\nEdited by hand.\n");
		};
		const raced = error(
			await api.updateDoc({ scope, path, expected_revision: read.revision, source: "Mine.\n" }),
		);
		expect(raced.code).toBe("conflict.stale_revision");
		expect(text(path)).toContain("Edited by hand.");
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("refuses a file removed meanwhile, writing nothing", async () => {
		const { api, content } = atlas();
		const read = value(await api.showDoc({ scope, path })).document;
		content.beforeDocumentWrite = (root, at) => {
			content.documents.delete(`${root}/${at}`);
		};
		const gone = error(
			await api.updateDoc({ scope, path, expected_revision: read.revision, source: "Mine.\n" }),
		);
		expect(gone.code).toBe("not_found.document");
		expect(gone.details).toMatchObject({ path, reason: "missing" });
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("refuses a read-only mount, a source with a body or a key, a NUL and too large a text", async () => {
		const { api, content } = atlas();
		const old = value(await api.showDoc({ scope, path: "archive/old.md" })).document;
		expect(
			error(
				await api.updateDoc({
					scope,
					path: "archive/old.md",
					expected_revision: old.revision,
					source: "x\n",
				}),
			).details?.reason,
		).toBe("read_only");
		const read = value(await api.showDoc({ scope, path })).document;
		const ask = { scope, path, expected_revision: read.revision };
		expect(error(await api.updateDoc({ ...ask, source: "x", body: "y" })).details?.reason).toBe(
			"source_with_others",
		);
		expect(error(await api.updateDoc({ ...ask, source: "x", title: "T" })).details?.reason).toBe(
			"source_with_others",
		);
		expect(error(await api.updateDoc({ ...ask, source: "a\0b" })).details?.reason).toBe("source");
		expect(error(await api.updateDoc({ ...ask, source: 7 } as never)).details?.reason).toBe(
			"source",
		);
		expect(
			error(await api.updateDoc({ ...ask, source: "x".repeat(1024 * 1024 + 1) })),
		).toMatchObject({
			code: "limit.exceeded",
			details: { limit: "document_bytes", max: 1024 * 1024 },
		});
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("refuses a document of an archived project", async () => {
		const { api, ports } = atlas();
		const read = value(await api.showDoc({ scope, path })).document;
		value(await api.archiveProject({ cwd: ROOT, ref: "ATL" }));
		const refused = error(
			await api.updateDoc({ scope, path, expected_revision: read.revision, source: "Mine.\n" }),
		);
		expect(refused.code).toBe("project.archived");
		expect(ports.events.changes.filter((c) => c.kind === "document.changed")).toStrictEqual([]);
	});

	it("repeats a keyed save once, and a killed save is rolled forward for the retry", async () => {
		const { api, ports, content, text } = atlas();
		const read = value(await api.showDoc({ scope, path })).document;
		const ask = {
			scope,
			path,
			expected_revision: read.revision,
			source: "# Landed\n",
			idempotency_key: KEY,
		};
		ports.runtime.endFailure = new PortFailure({
			code: "store.locked",
			message: "the process stopped here",
		});
		expect(error(await api.updateDoc(ask)).code).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		expect(text(path)).toBe("# Landed\n");
		const again = await api.updateDoc(ask);
		expect(value(again)).toMatchObject({ change: "updated", previous_revision: read.revision });
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(value(await api.updateDoc(ask)).change).toBe("updated");
		expect(content.documentWrites).toHaveLength(1);
		expect(content.settledDocuments).toStrictEqual([{ file: path, direction: "forward" }]);
	});
});

describe("a document write that stopped mid-way", () => {
	const stopped = (): PortFailure =>
		new PortFailure({ code: "store.locked", message: "the process stopped here" });

	it("that landed is rolled forward: the keyed retry gets the receipt, and nothing is written twice", async () => {
		const { api, ports, content, text } = atlas();
		const path = "docs/doc-1-roadmap.md";
		const read = value(await api.showDoc({ scope, path })).document;
		const ask = {
			scope,
			path,
			expected_revision: read.revision,
			body: "Landed.\n",
			idempotency_key: KEY,
		};
		ports.runtime.endFailure = stopped();
		expect(error(await api.updateDoc(ask)).code).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		const landed = text(path);
		const again = await api.updateDoc(ask);
		expect(value(again)).toMatchObject({ change: "updated", previous_revision: read.revision });
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(text(path)).toBe(landed);
		expect(content.documentWrites).toHaveLength(1);
		expect(content.settledDocuments).toStrictEqual([{ file: path, direction: "forward" }]);
	});

	it("whose file was changed meanwhile blocks that document until a write names its revision now", async () => {
		const { api, ports, content } = atlas();
		const path = "docs/doc-1-roadmap.md";
		const read = value(await api.showDoc({ scope, path })).document;
		ports.runtime.endFailure = stopped();
		await api.updateDoc({ scope, path, expected_revision: read.revision, body: "Landed.\n" });
		ports.runtime.endFailure = undefined;
		content.document(ROOT, path, "Changed by hand.\n");
		const blocked = error(
			await api.updateDoc({ scope, path, expected_revision: read.revision, body: "Mine.\n" }),
		);
		expect(blocked.code).toBe("conflict.write_interrupted");
		expect(blocked.hint).toContain("shipfr doc show docs/doc-1-roadmap.md");
		const now = revisionOf(encoder.encode("Changed by hand.\n"));
		const cleared = value(
			await api.updateDoc({ scope, path, expected_revision: now, body: "Mine.\n" }),
		);
		expect(cleared.change).toBe("updated");
	});
});
