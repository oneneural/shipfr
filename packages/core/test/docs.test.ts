import type { Diagnostic, DocMountResult, Outcome, ShipfrError } from "@shipfr/contracts";
import { MAX_DOCUMENT_BYTES } from "@shipfr/contracts";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import { keyFor } from "../src/mount-docs.ts";
import {
	ATLAS_UID,
	descriptorText,
	MEMORY_MTIME,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

// SHIP-13.2, ADR 0010: listing and showing documents (read-only), mounting and unmounting (one descriptor write).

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
	"  - key: readme",
	"    path: README.md",
];

function atlas(extra: readonly string[] = MOUNTS) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", extra),
	);
	content
		.document(ROOT, "README.md", "# Atlas\n\nRead me.\n")
		.document(ROOT, "docs/guide.md", "---\ntitle: The guide\n---\nBody.\n")
		.document(ROOT, "docs/api/http.md", "# HTTP API\n")
		.document(ROOT, "docs/plain.md", "No heading.\n")
		.document(ROOT, "docs/drafts/wip.md", "# WIP\n")
		.document(ROOT, "docs/notes.txt", "not markdown\n")
		.document(ROOT, "docs/.hidden/a.md", "# hidden\n");
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const descriptor = (): string => decoder.decode(content.descriptors.get(ROOT));
	return { ports, content, api, descriptor };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

/** The warnings of an outcome that succeeded. */
function warnings<T>(outcome: Outcome<T>): readonly Diagnostic[] {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.warnings;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("listDocs", () => {
	it("lists every mount's documents by path, titled, with no write", async () => {
		const { api, content, ports } = atlas();
		const outcome = await api.listDocs({ scope });
		const list = value(outcome);
		expect(warnings(outcome)).toStrictEqual([]);
		expect(list.mounts).toStrictEqual([
			{
				key: "docs",
				path: "docs",
				exclude: ["drafts"],
				landing: null,
				state: "ok",
				document_count: 3,
			},
			{
				key: "readme",
				path: "README.md",
				exclude: [],
				landing: null,
				state: "ok",
				document_count: 1,
			},
		]);
		expect(list.documents.map((d) => [d.path, d.mount, d.title, d.title_from])).toStrictEqual([
			["README.md", "readme", "Atlas", "heading"],
			["docs/api/http.md", "docs", "HTTP API", "heading"],
			["docs/guide.md", "docs", "The guide", "frontmatter"],
			["docs/plain.md", "docs", "plain", "file_name"],
		]);
		expect(list.documents[0]).toStrictEqual({
			path: "README.md",
			mount: "readme",
			title: "Atlas",
			title_from: "heading",
			revision: revisionOf(encoder.encode("# Atlas\n\nRead me.\n")),
			size: 18,
			modified_at: MEMORY_MTIME,
			id: null,
			status: null,
			type: null,
			owner: null,
			reviewed_at: null,
			review_state: null,
			superseded_by: null,
			archived_at: null,
		});
		expect(list.skipped).toStrictEqual([]);
		expect(content.descriptorWrites).toStrictEqual([]);
		expect(ports.locks.taken).toStrictEqual([]);
		expect(ports.runtime.calls).toStrictEqual([]);
	});

	it("filters by mount, and refuses an unknown one", async () => {
		const { api } = atlas();
		const list = value(await api.listDocs({ scope, mount: "readme" }));
		expect(list.mounts.map((m) => m.key)).toStrictEqual(["readme"]);
		expect(list.documents.map((d) => d.path)).toStrictEqual(["README.md"]);
		const refused = error(await api.listDocs({ scope, mount: "nope" }));
		expect(refused).toMatchObject({
			code: "not_found.mount",
			details: { key: "nope", mounts: ["docs", "readme"] },
		});
	});

	it("reports too-large, non-UTF-8 and escaping files as skipped, never excluded ones", async () => {
		const { api, content } = atlas();
		content.document(ROOT, "docs/big.md", new Uint8Array(MAX_DOCUMENT_BYTES + 1).fill(97));
		content.document(ROOT, "docs/binary.md", new Uint8Array([0x23, 0x20, 0xff, 0xfe]));
		content.document(ROOT, "docs/link.md", "# elsewhere\n");
		content.outsideMount.add(`${ROOT}/docs/link.md`);
		const list = value(await api.listDocs({ scope }));
		expect(list.skipped).toStrictEqual([
			{
				path: "docs/big.md",
				mount: "docs",
				reason: "too_large",
				limit: "document_bytes",
				max: MAX_DOCUMENT_BYTES,
			},
			{ path: "docs/binary.md", mount: "docs", reason: "not_markdown" },
			{ path: "docs/link.md", mount: "docs", reason: "outside_mount" },
		]);
		// Too large is known from its size: its bytes are never read.
		expect(content.documentCalls).not.toContain("readDocument docs/big.md");
	});

	it("warns, never fails, for a mount that is missing or leaves the root, and an unresolved landing", async () => {
		const { api, content } = atlas([
			"documentation:",
			"  - key: gone",
			"    path: gone",
			"  - key: out",
			"    path: out",
			"  - key: docs",
			"    path: docs",
			"    landing: index.md",
		]);
		content.folder(`${ROOT}/out`);
		content.outsideRoot.add(`${ROOT}/out`);
		const outcome = await api.listDocs({ scope });
		const list = value(outcome);
		expect(list.mounts.map((m) => [m.key, m.state, m.document_count])).toStrictEqual([
			["gone", "missing", 0],
			["out", "outside_root", 0],
			["docs", "ok", 4],
		]);
		expect(warnings(outcome).map((w) => w.code)).toStrictEqual([
			"documentation.missing",
			"documentation.outside_root",
			"documentation.landing_unresolved",
		]);
		expect(warnings(outcome).every((w) => w.severity === "warning")).toBe(true);
	});

	it("lists a document under two mounts once, under the first", async () => {
		const { api } = atlas([
			"documentation:",
			"  - key: docs",
			"    path: docs",
			"  - key: api",
			"    path: docs/api",
		]);
		const outcome = await api.listDocs({ scope });
		const list = value(outcome);
		expect(list.documents.filter((d) => d.path === "docs/api/http.md")).toMatchObject([
			{ mount: "docs" },
		]);
		expect(list.mounts.map((m) => m.document_count)).toStrictEqual([4, 0]);
	});

	it("lists nothing, without error, when nothing is mounted", async () => {
		const { api } = atlas([]);
		const outcome = await api.listDocs({ scope });
		expect(value(outcome)).toMatchObject({ mounts: [], documents: [], skipped: [] });
	});
});

describe("showDoc", () => {
	it("shows a document: frontmatter, body, title and revision", async () => {
		const { api } = atlas();
		const shown = value(await api.showDoc({ scope, path: "docs/guide.md" }));
		expect(shown.document).toStrictEqual({
			path: "docs/guide.md",
			mount: "docs",
			title: "The guide",
			title_from: "frontmatter",
			revision: revisionOf(encoder.encode("---\ntitle: The guide\n---\nBody.\n")),
			size: 31,
			modified_at: MEMORY_MTIME,
			id: null,
			status: null,
			type: null,
			owner: null,
			reviewed_at: null,
			review_state: null,
			superseded_by: null,
			archived_at: null,
			frontmatter: { title: "The guide" },
			frontmatter_source: "---\ntitle: The guide\n---\n",
			body: "Body.\n",
			diagnostics: [],
		});
	});

	it.each([
		["../secret.md", "path_form"],
		["/etc/passwd.md", "path_form"],
		["docs\\guide.md", "path_form"],
		["docs/%2e%2e/x.md", "path_form"],
		[".shipfr/project.md", "excluded"],
		["docs/.hidden/a.md", "excluded"],
		["docs/drafts/wip.md", "excluded"],
		["docs/notes.txt", "not_markdown"],
		["src/code.md", "outside_mount"],
		["docs/nope.md", "missing"],
	])("refuses %j as %s", async (path, reason) => {
		const { api } = atlas();
		expect(error(await api.showDoc({ scope, path }))).toMatchObject({
			code: "not_found.document",
			details: { path, reason },
		});
	});

	it("reads nothing at all for a path refused by its form", async () => {
		const { api, content } = atlas();
		error(await api.showDoc({ scope, path: "../../etc/passwd" }));
		expect(content.documentCalls).toStrictEqual([]);
	});

	it("never reads the bytes of a document it refuses", async () => {
		const { api, content } = atlas();
		content.document(ROOT, "docs/big.md", new Uint8Array(MAX_DOCUMENT_BYTES + 1));
		content.document(ROOT, "docs/link.md", "x");
		content.outsideMount.add(`${ROOT}/docs/link.md`);
		expect(error(await api.showDoc({ scope, path: "docs/big.md" })).details).toMatchObject({
			reason: "too_large",
		});
		expect(error(await api.showDoc({ scope, path: "docs/link.md" })).details).toMatchObject({
			reason: "outside_mount",
		});
		expect(content.documentCalls.filter((c) => c.startsWith("readDocument"))).toStrictEqual([]);
	});

	it("names the listed path when the asked one differs only in case", async () => {
		const { api } = atlas();
		const refused = error(await api.showDoc({ scope, path: "docs/Guide.md" }));
		expect(refused).toMatchObject({
			code: "not_found.document",
			hint: expect.stringContaining("docs/guide.md"),
			details: { path: "docs/Guide.md", reason: "missing", listed_path: "docs/guide.md" },
		});
	});

	it("refuses a document of a mount that leaves the root", async () => {
		const { api, content } = atlas(["documentation:", "  - key: out", "    path: out"]);
		content.document(ROOT, "out/a.md", "# a\n");
		content.outsideRoot.add(`${ROOT}/out`);
		expect(error(await api.showDoc({ scope, path: "out/a.md" })).details).toMatchObject({
			reason: "outside_root",
		});
	});

	it("shows a file mount's own file", async () => {
		const { api } = atlas();
		expect(value(await api.showDoc({ scope, path: "README.md" })).document).toMatchObject({
			mount: "readme",
			title: "Atlas",
			body: "# Atlas\n\nRead me.\n",
		});
	});
});

describe("showProject", () => {
	it("returns the mounts and warns for one that lists nothing", async () => {
		const { api } = atlas([...MOUNTS, "  - key: gone", "    path: gone"]);
		const outcome = await api.showProject({ cwd: ROOT });
		expect(value(outcome).documentation.map((m) => m.key)).toStrictEqual([
			"docs",
			"readme",
			"gone",
		]);
		expect(warnings(outcome).map((w) => w.code)).toStrictEqual(["documentation.missing"]);
	});
});

describe("mountDocs", () => {
	it("appends one item to `documentation`, under the lock and the journal, and publishes the change", async () => {
		const { api, content, ports, descriptor } = atlas([]);
		const before = descriptor();
		const result = value(await api.mountDocs({ scope, path: "docs", exclude: ["drafts"] }));
		const after = descriptor();
		expect(after).toBe(
			before.replace(
				"\n---\n",
				"\ndocumentation:\n  - key: docs\n    path: docs\n    exclude:\n      - drafts\n---\n",
			),
		);
		expect(result).toStrictEqual({
			project: { uid: ATLAS_UID, key: "ATL", name: "Atlas", path: ROOT, state: "ok" },
			change: "mounted",
			mount: { key: "docs", path: "docs", exclude: ["drafts"], landing: null },
			previous_revision: revisionOf(encoder.encode(before)),
			revision: revisionOf(encoder.encode(after)),
		} satisfies DocMountResult);
		expect(content.descriptorWrites).toMatchObject([{ root: ROOT, locked: true }]);
		expect(ports.runtime.calls).toStrictEqual([
			`interrupted ${ATLAS_UID}`,
			"begin doc.mount project.md",
			"end 1",
		]);
		expect(ports.events.changes).toMatchObject([
			{
				kind: "project.edited",
				origin: "shipfr",
				issue: null,
				fields: ["documentation"],
				revision: result.revision,
			},
		]);
		expect(ports.events.publishedWhileLocked).toStrictEqual([true]);
	});

	it("derives the key from the path, `root` for `.`", async () => {
		expect([
			keyFor("docs"),
			keyFor("README.md"),
			keyFor("."),
			keyFor("docs/User Guide"),
			keyFor("2024"),
		]).toStrictEqual(["docs", "readme", "root", "user-guide", null]);
		const { api } = atlas([]);
		expect(value(await api.mountDocs({ scope, path: "README.md" })).mount.key).toBe("readme");
	});

	it("takes a key and a landing page that is one of the mount's documents", async () => {
		const { api, descriptor } = atlas([]);
		value(await api.mountDocs({ scope, path: "docs", key: "handbook", landing: "guide.md" }));
		expect(descriptor()).toContain("  - key: handbook\n    path: docs\n    landing: guide.md\n");
	});

	it.each([
		[{ path: "../up" }, "path_form"],
		[{ path: "/abs" }, "path_form"],
		[{ path: ".shipfr" }, "excluded"],
		[{ path: "node_modules/x" }, "excluded"],
		[{ path: "docs", key: "Docs" }, "key"],
		[{ path: "2024" }, "key"],
		[{ path: "docs", exclude: ["../x"] }, "exclude"],
		[{ path: "docs", landing: "a.txt" }, "landing"],
		[{ path: "docs", landing: "missing.md" }, "landing"],
		[{ path: "docs", landing: "drafts/wip.md", exclude: ["drafts"] }, "landing"],
		[{ path: "README.md", landing: "x.md" }, "landing"],
		[{ path: "gone" }, "missing"],
		[{ path: "docs/notes.txt" }, "not_markdown"],
	])("refuses %j as %s, writing nothing", async (input, reason) => {
		const { api, content, descriptor } = atlas([]);
		const before = descriptor();
		expect(error(await api.mountDocs({ scope, ...input }))).toMatchObject({
			code: "invalid_input",
			details: { reason },
		});
		expect(descriptor()).toBe(before);
		expect(content.descriptorWrites).toStrictEqual([]);
	});

	it("refuses a path that leaves the root through a link", async () => {
		const { api, content } = atlas([]);
		content.folder(`${ROOT}/out`);
		content.outsideRoot.add(`${ROOT}/out`);
		expect(error(await api.mountDocs({ scope, path: "out" })).details).toMatchObject({
			reason: "outside_root",
		});
	});

	it.each([
		[{ path: "README.md", key: "other" }, "readme"],
		[{ path: "docs/api" }, "docs"],
		[{ path: "." }, "docs"],
		[{ path: "docs", key: "docs2" }, "docs"],
		// The key is checked before the disk: `guides` needn't exist to clash.
		[{ path: "guides", key: "readme" }, "readme"],
	])("refuses %j that clashes with mount %s", async (input, key) => {
		const { api, descriptor } = atlas();
		const before = descriptor();
		expect(error(await api.mountDocs({ scope, ...input }))).toMatchObject({
			code: "conflict.mount_exists",
			details: { key },
		});
		expect(descriptor()).toBe(before);
	});

	it("checks the expected revision of the descriptor", async () => {
		const { api, descriptor } = atlas([]);
		const before = descriptor();
		expect(
			error(
				await api.mountDocs({ scope, path: "docs", expected_revision: "sha256:00000000000000" }),
			),
		).toMatchObject({
			code: "conflict.stale_revision",
			details: { file: ".shipfr/project.md" },
		});
		const revision = revisionOf(encoder.encode(before));
		value(await api.mountDocs({ scope, path: "docs", expected_revision: revision }));
	});

	it("repeats a keyed mount from its receipt, and refuses the key for another input", async () => {
		const { api, content } = atlas([]);
		const first = await api.mountDocs({ scope, path: "docs", idempotency_key: KEY });
		const again = await api.mountDocs({ scope, path: "docs", idempotency_key: KEY });
		expect(again).toStrictEqual({
			...first,
			warnings: [expect.objectContaining({ code: "idempotency.replayed" })],
		});
		expect(content.descriptorWrites).toHaveLength(1);
		expect(
			error(await api.mountDocs({ scope, path: "README.md", idempotency_key: KEY })).code,
		).toBe("conflict.idempotency_reused");
	});

	it("refuses a `documentation` written as a flow list, unchanged", async () => {
		const { api, descriptor } = atlas(["documentation: [{key: docs, path: docs}]"]);
		const before = descriptor();
		expect(error(await api.mountDocs({ scope, path: "README.md" })).code).toBe("edit.refused");
		expect(descriptor()).toBe(before);
	});
});

describe("unmountDocs", () => {
	it("removes the item's lines only, and leaves the folder alone", async () => {
		const { api, descriptor, content } = atlas();
		const before = descriptor();
		const result = value(await api.unmountDocs({ scope, key: "docs" }));
		expect(descriptor()).toBe(
			before.replace("  - key: docs\n    path: docs\n    exclude:\n      - drafts\n", ""),
		);
		expect(result).toMatchObject({
			change: "unmounted",
			mount: { key: "docs", path: "docs", exclude: ["drafts"], landing: null },
		});
		expect(content.documents.has(`${ROOT}/docs/guide.md`)).toBe(true);
	});

	it("removes the `documentation` key when the last mount goes, as if it was never mounted (SHIP-305.1)", async () => {
		const { api, descriptor, content } = atlas([
			"documentation:",
			"  - key: docs",
			"    path: docs",
		]);
		const result = value(await api.unmountDocs({ scope, key: "docs" }));
		expect(descriptor()).toBe(descriptorText(ATLAS_UID, "ATL", "Atlas"));
		expect(result.revision).toBe(revisionOf(encoder.encode(descriptor())));
		expect(content.descriptorWrites).toMatchObject([
			{ edit: { key: "documentation", removeAt: 0, removeKeyWhenEmpty: true }, locked: true },
		]);
	});

	it("gives back the descriptor's bytes after a mount and an unmount on a project without the key", async () => {
		const { api, descriptor } = atlas([]);
		const before = descriptor();
		value(await api.mountDocs({ scope, path: "docs", exclude: ["drafts"] }));
		expect(descriptor()).not.toBe(before);
		value(await api.unmountDocs({ scope, key: "docs" }));
		expect(descriptor()).toBe(before);
	});

	it("leaves the last mount in place when the expected revision is stale", async () => {
		const { api, descriptor, content } = atlas([
			"documentation:",
			"  - key: docs",
			"    path: docs",
		]);
		const before = descriptor();
		expect(
			error(
				await api.unmountDocs({ scope, key: "docs", expected_revision: "sha256:00000000000000" }),
			),
		).toMatchObject({ code: "conflict.stale_revision", details: { file: ".shipfr/project.md" } });
		expect(descriptor()).toBe(before);
		expect(content.descriptorWrites).toStrictEqual([]);
	});

	it("writes nothing when the descriptor changes outside ShipFR between its read and its write", async () => {
		const { api, descriptor, content } = atlas([
			"documentation:",
			"  - key: docs",
			"    path: docs",
		]);
		const outside = descriptorText(ATLAS_UID, "ATL", "Atlas", [
			"documentation:",
			"  - key: docs",
			"    path: docs",
			"# added by hand",
		]);
		const edit = content.editDescriptorList.bind(content);
		content.editDescriptorList = async (root, asked, journal) => {
			content.descriptors.set(ROOT, encoder.encode(outside));
			return edit(root, asked, journal);
		};
		const failed = error(await api.unmountDocs({ scope, key: "docs" }));
		expect(failed).toMatchObject({
			code: "conflict.stale_revision",
			details: { current_revision: revisionOf(encoder.encode(outside)) },
		});
		expect(descriptor()).toBe(outside);
		expect(content.descriptorWrites).toStrictEqual([]);
	});

	it("refuses to remove a last mount whose value holds a comment, unchanged", async () => {
		const { api, descriptor } = atlas([
			"documentation:",
			"  # the only mount",
			"  - key: docs",
			"    path: docs",
		]);
		const before = descriptor();
		expect(error(await api.unmountDocs({ scope, key: "docs" }))).toMatchObject({
			code: "edit.refused",
			details: { diagnostics: [{ code: "refused.value_comment" }] },
		});
		expect(descriptor()).toBe(before);
	});

	it("refuses a key that isn't mounted, or isn't a key", async () => {
		const { api } = atlas();
		expect(error(await api.unmountDocs({ scope, key: "nope" }))).toMatchObject({
			code: "not_found.mount",
			details: { key: "nope", mounts: ["docs", "readme"] },
		});
		// The hint shows the command as it is typed: only `doc mount` has a `--key` (SHIP-403).
		expect(error(await api.unmountDocs({ scope, key: "No!" }))).toMatchObject({
			code: "invalid_input",
			hint: "Run `shipfr doc unmount <key>` with the mount's key, as `shipfr doc list` shows it.",
			details: { reason: "key" },
		});
	});

	it("removes a mount ShipFR skipped as invalid, by its key", async () => {
		const { api, descriptor } = atlas([
			"documentation:",
			"  - key: docs",
			"    path: docs",
			"  - key: bad",
			"    path: ../up",
		]);
		value(await api.unmountDocs({ scope, key: "bad" }));
		expect(descriptor()).not.toContain("bad");
	});
});

describe("a descriptor write that stopped mid-way", () => {
	it("is settled by the next one: a landed mount is kept and its keyed retry gets the receipt", async () => {
		const { api, ports, content } = atlas([]);
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped" });
		expect(error(await api.mountDocs({ scope, path: "docs", idempotency_key: KEY })).code).toBe(
			"store.locked",
		);
		ports.runtime.endFailure = undefined;
		expect([...ports.runtime.writes.values()]).toMatchObject([
			{ operation: "doc.mount", file: "project.md", issueUid: null, state: "open" },
		]);
		const retried = value(await api.mountDocs({ scope, path: "docs", idempotency_key: KEY }));
		expect(retried.change).toBe("mounted");
		expect(content.descriptorWrites).toHaveLength(1);
		expect([...ports.runtime.writes.values()]).toStrictEqual([]);
		expect(content.settledDescriptors).toMatchObject([
			{ root: ROOT, temps: [".project.md.1.0000000a.tmp"] },
		]);
	});

	it("that never landed is rolled back, and the next mount writes", async () => {
		const { api, ports, content, descriptor } = atlas([]);
		content.failAfterBegin = new Error("killed");
		ports.runtime.endFailure = new PortFailure({ code: "store.locked", message: "stopped" });
		error(await api.mountDocs({ scope, path: "docs" }));
		content.failAfterBegin = undefined;
		ports.runtime.endFailure = undefined;
		value(await api.mountDocs({ scope, path: "docs" }));
		expect(descriptor()).toContain("  - key: docs\n");
	});
});
