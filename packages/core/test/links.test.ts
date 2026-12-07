import type { EditIssueInput, Outcome, ShipfrError } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { createShipfr, PortFailure } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
	uid,
} from "./memory-ports.ts";

// SHIP-13.4, ADR 0010, decision-31: an issue links documents through its `documents` list, edited like labels; the
// document lists the issues that link to it, derived from the index and the issue files, never stored on it.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const decoder = new TextDecoder();
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-998877665544";

const MOUNTS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"    exclude:",
	"      - drafts",
];

function atlas(issueExtra: readonly string[] = [], twoExtra: readonly string[] = []) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS))
		.issue(ROOT, "ATL-1-recover.md", issueText(1, { title: '"Recover imports"' }, issueExtra))
		.issue(ROOT, "ATL-2-login.md", issueText(2, { title: '"Login page"' }, twoExtra))
		.issue(ROOT, "ATL-10-later.md", issueText(10, { title: '"Later"' }))
		.document(ROOT, "docs/spec.md", "# The spec\n")
		.document(ROOT, "docs/café.md", "# Café\n")
		.document(ROOT, "docs/Guide.md", "# Guide\n")
		.document(ROOT, "docs/drafts/wip.md", "# WIP\n")
		.document(ROOT, "docs/notes.txt", "not markdown\n")
		.document(ROOT, "docs/big.md", "#".repeat(1024 * 1024 + 1));
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const text = (name = "ATL-1-recover.md"): string =>
		decoder.decode(content.issueBytes(ROOT, name));
	const edit = (input: Omit<EditIssueInput, "scope" | "ref"> & { ref?: string }) =>
		api.editIssue({ scope, ref: "ATL-1", ...input });
	return { ports, content, api, text, edit };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("linking documents with issue edit", () => {
	it("adds the key as one flow line when missing, then one line per link, and publishes the field", async () => {
		const { edit, text, ports } = atlas();
		const before = text();
		const first = value(await edit({ add_documents: ["docs/spec.md"] }));
		expect(first.changes).toStrictEqual([
			{ field: "documents", previous: [], value: ["docs/spec.md"] },
		]);
		expect(text()).toBe(
			before.replace(
				'created_at: "2026-11-29T10:00:00Z"\n',
				'created_at: "2026-11-29T10:00:00Z"\ndocuments: [docs/spec.md]\n',
			),
		);
		expect(ports.events.changes.at(-1)).toMatchObject({
			kind: "issue.edited",
			origin: "shipfr",
			fields: ["documents"],
		});
	});

	it("keeps existing links byte for byte, appends new ones, and leaves one already linked in place", async () => {
		const { edit, text } = atlas(["documents:", "  - docs/spec.md", '  - "docs/gone.md"']);
		const result = value(await edit({ add_documents: ["docs/café.md", "docs/spec.md"] }));
		expect(result.changes).toStrictEqual([
			{
				field: "documents",
				previous: ["docs/spec.md", "docs/gone.md"],
				value: ["docs/spec.md", "docs/gone.md", "docs/café.md"],
			},
		]);
		expect(text()).toContain(
			'documents:\n  - docs/spec.md\n  - "docs/gone.md"\n  - docs/café.md\n---',
		);
	});

	it("stores a path given in NFD in NFC, the listed spelling", async () => {
		const { edit } = atlas();
		const result = value(await edit({ add_documents: ["docs/café.md"] }));
		expect(result.changes[0]).toMatchObject({ value: ["docs/café.md"] });
	});

	it("removes a link by its NFC form, even one that no longer resolves, and writes null for the last", async () => {
		const { edit, text } = atlas(["documents:", "  - docs/gone.md", "  - docs/café.md"]);
		value(await edit({ remove_documents: ["docs/gone.md"] }));
		expect(text()).toContain("documents:\n  - docs/café.md\n---");
		value(await edit({ remove_documents: ["docs/café.md"] }));
		expect(text()).toContain("documents: null\n---");
	});

	it("sets the whole list, checking only the paths not linked yet", async () => {
		const { edit } = atlas(["documents:", "  - docs/gone.md"]);
		const result = value(await edit({ documents: ["docs/gone.md", "docs/spec.md"] }));
		expect(result.changes[0]).toMatchObject({ value: ["docs/gone.md", "docs/spec.md"] });
		const cleared = value(await edit({ documents: null }));
		expect(cleared.changes[0]).toMatchObject({ value: [] });
	});

	it("refuses a path that is not a document, with its reason, writing nothing", async () => {
		const cases: [string, string][] = [
			["../x.md", "path_form"],
			["docs/nope.md", "missing"],
			["docs/drafts/wip.md", "excluded"],
			["docs/notes.txt", "not_markdown"],
			["README.md", "outside_mount"],
			["docs/big.md", "too_large"],
			[".shipfr/project.md", "excluded"],
		];
		for (const [path, reason] of cases) {
			const { edit, text, content } = atlas();
			const before = text();
			const failed = error(await edit({ add_documents: [path] }));
			expect(failed).toMatchObject({ code: "not_found.document", details: { path, reason } });
			expect(failed.hint).toBeDefined();
			expect(text()).toBe(before);
			expect(content.issueWrites).toStrictEqual([]);
		}
	});

	it("refuses a path that differs from the listed one only in case, naming it", async () => {
		const { edit } = atlas();
		const failed = error(await edit({ add_documents: ["docs/guide.md"] }));
		expect(failed).toMatchObject({
			code: "not_found.document",
			details: { reason: "missing", listed_path: "docs/Guide.md" },
		});
	});

	it("checks the shape of the asked paths before anything is read", async () => {
		const { edit, content } = atlas();
		expect(
			error(await edit({ documents: ["docs/spec.md"], add_documents: ["docs/café.md"] })),
		).toMatchObject({ code: "invalid_input", details: { field: "documents" } });
		expect(
			error(await edit({ add_documents: ["docs/spec.md"], remove_documents: ["docs/spec.md"] })),
		).toMatchObject({ code: "invalid_input" });
		expect(error(await edit({ documents: ["docs/spec.md", "docs/spec.md"] }))).toMatchObject({
			code: "invalid_input",
		});
		expect(content.issueReads).toStrictEqual([]);
	});

	it("checks the expected revision, and answers a keyed repeat from its receipt even after the document goes", async () => {
		const { edit, content, ports } = atlas();
		const stale = error(
			await edit({
				add_documents: ["docs/spec.md"],
				expected_revision: `sha256:${"0".repeat(64)}`,
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		const first = value(await edit({ add_documents: ["docs/spec.md"], idempotency_key: KEY }));
		expect(ports.runtime.calls).toContain("begin issue.edit ATL-1-recover.md");
		content.documents.delete(`${ROOT}/docs/spec.md`);
		const again = value(await edit({ add_documents: ["docs/spec.md"], idempotency_key: KEY }));
		expect(again).toStrictEqual(first);
		expect(content.issueWrites).toHaveLength(1);
	});
});

// SHIP-305.1: `issue create` links documents at creation, with the same rules and refusals as `issue edit`.
describe("linking documents with issue create", () => {
	const create = (api: ReturnType<typeof atlas>["api"], input: Record<string, unknown> = {}) =>
		api.createIssue({ scope, title: "Write the spec", ...input });

	it("writes `documents` as a block list after the other keys, in the listed spelling, and shows them", async () => {
		const { api, content } = atlas();
		const created = value(
			await create(api, { due: "2026-12-31", documents: ["docs/spec.md", "docs/café.md"] }),
		);
		expect(created.issue.id).toBe("ATL-11");
		expect(created.issue.documents).toStrictEqual(["docs/spec.md", "docs/café.md"]);
		const text = decoder.decode(content.issueBytes(ROOT, "ATL-11-write-the-spec.md"));
		expect(text).toContain(
			'due: "2026-12-31"\ndocuments:\n  - docs/spec.md\n  - docs/café.md\n---\n',
		);
		expect(content.issueCreates).toMatchObject([{ locked: true }]);
		const shown = value(await api.showIssue({ scope, ref: "ATL-11" }));
		expect(shown.documents.map((d) => [d.path, d.resolved, d.title])).toStrictEqual([
			["docs/spec.md", true, "The spec"],
			["docs/café.md", true, "Café"],
		]);
		expect(shown.issue.diagnostics).toStrictEqual([]);
	});

	it("writes no key for an empty list", async () => {
		const { api, content } = atlas();
		value(await create(api, { documents: [] }));
		expect(decoder.decode(content.issueBytes(ROOT, "ATL-11-write-the-spec.md"))).not.toContain(
			"documents",
		);
	});

	it("refuses a path that is not a document, with its reason, creating no file", async () => {
		const cases: [string, string][] = [
			["../x.md", "path_form"],
			["docs/nope.md", "missing"],
			["docs/drafts/wip.md", "excluded"],
			["docs/notes.txt", "not_markdown"],
			["README.md", "outside_mount"],
			["docs/big.md", "too_large"],
			[".shipfr/project.md", "excluded"],
			["docs/guide.md", "missing"],
		];
		for (const [path, reason] of cases) {
			const { api, content, ports } = atlas();
			const failed = error(await create(api, { documents: ["docs/spec.md", path] }));
			expect(failed).toMatchObject({ code: "not_found.document", details: { path, reason } });
			expect(failed.hint).toBeDefined();
			expect(content.issueCreates).toStrictEqual([]);
			expect(() => content.issueBytes(ROOT, "ATL-11-write-the-spec.md")).toThrow();
			expect(ports.events.changes).toStrictEqual([]);
		}
	});

	it("checks the shape before anything is read: a repeat, NUL, or not a list", async () => {
		const asked = [
			["docs/spec.md", "docs/spec.md"],
			["docs/café.md", "docs/café.md"],
			["docs/a\0.md"],
			"docs/spec.md",
		];
		for (const documents of asked) {
			const { api, content } = atlas();
			expect(error(await create(api, { documents }))).toMatchObject({
				code: "invalid_input",
				details: { field: "documents" },
			});
			expect(content.documentCalls).toStrictEqual([]);
			expect(content.issueCreates).toStrictEqual([]);
		}
	});

	it("makes the same check in a dry run, writing nothing", async () => {
		const { api, content } = atlas();
		const would = value(await create(api, { documents: ["docs/spec.md"], dry_run: true }));
		expect(would).toMatchObject({ dry_run: true, issue: { documents: ["docs/spec.md"] } });
		expect(error(await create(api, { documents: ["docs/nope.md"], dry_run: true })).code).toBe(
			"not_found.document",
		);
		expect(content.issueCreates).toStrictEqual([]);
	});

	it("answers a keyed repeat from its receipt, and refuses the key for other documents", async () => {
		const { api, content } = atlas();
		const first = value(await create(api, { documents: ["docs/spec.md"], idempotency_key: KEY }));
		const again = value(await create(api, { documents: ["docs/spec.md"], idempotency_key: KEY }));
		expect(again).toStrictEqual(first);
		expect(content.issueCreates).toHaveLength(1);
		expect(
			error(await create(api, { documents: ["docs/café.md"], idempotency_key: KEY })).code,
		).toBe("conflict.idempotency_reused");
	});
});

describe("issue show lists linked documents", () => {
	it("with each one's title and mount, and a warning for each that doesn't resolve", async () => {
		const { api } = atlas([
			"documents:",
			"  - docs/spec.md",
			"  - docs/guide.md",
			"  - ../x.md",
			"  - docs/drafts/wip.md",
			"  - docs/gone.md",
		]);
		const outcome = await api.showIssue({ scope, ref: "ATL-1" });
		const shown = value(outcome);
		expect(shown.issue.documents).toStrictEqual([
			"docs/spec.md",
			"docs/guide.md",
			"../x.md",
			"docs/drafts/wip.md",
			"docs/gone.md",
		]);
		expect(shown.documents).toStrictEqual([
			{ path: "docs/spec.md", resolved: true, mount: "docs", title: "The spec", reason: null },
			{ path: "docs/guide.md", resolved: false, mount: null, title: null, reason: "missing" },
			{ path: "../x.md", resolved: false, mount: null, title: null, reason: "path_form" },
			{ path: "docs/drafts/wip.md", resolved: false, mount: null, title: null, reason: "excluded" },
			{ path: "docs/gone.md", resolved: false, mount: null, title: null, reason: "missing" },
		]);
		// The issue stays valid and writable: unresolved links are warnings on it.
		expect(shown.issue.state).toBe("ok");
		const unresolved = shown.issue.diagnostics.filter((d) => d.code === "link.document_unresolved");
		expect(unresolved).toHaveLength(4);
		expect(unresolved.every((d) => d.severity === "warning" && d.key === "documents")).toBe(true);
		expect(unresolved[0]?.message).toContain("docs/Guide.md");
		expect(unresolved[0]?.line).toBeGreaterThan(0);
	});

	it("resolves an entry stored in NFD, as its NFC form is the listed path", async () => {
		const { api } = atlas(["documents:", "  - docs/café.md"]);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.documents[0]).toMatchObject({ resolved: true, title: "Café" });
	});

	it("reads no mount for an issue without links", async () => {
		const { api, content } = atlas();
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.documents).toStrictEqual([]);
		expect(content.documentCalls).toStrictEqual([]);
	});

	it("treats a documents value that isn't a list of strings as an error on the issue", async () => {
		const { api, edit } = atlas(["documents: docs/spec.md"]);
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(shown.issue.state).toBe("invalid");
		expect(shown.issue.diagnostics[0]).toMatchObject({
			code: "validation.wrong_type",
			key: "documents",
		});
		expect(error(await edit({ add_documents: ["docs/spec.md"] })).code).toBe("validation.failed");
	});

	it("leaves issue list alone: no mount is read for links", async () => {
		const { api, content } = atlas(["documents:", "  - docs/gone.md"]);
		const list = value(await api.listIssues({ scope }));
		expect(list.issues[0]?.diagnostics).toStrictEqual([]);
		expect(content.documentCalls).toStrictEqual([]);
	});
});

describe("doc show lists the issues that link to it", () => {
	it("by readable number, from the files when there is no index, writing nothing", async () => {
		const { api, ports } = atlas(["documents:", "  - docs/spec.md"], ["documents: [docs/spec.md]"]);
		const shown = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(shown.linked_issues).toStrictEqual([
			{
				uid: uid(1),
				id: "ATL-1",
				title: "Recover imports",
				status: "todo",
				file: ".shipfr/issues/ATL-1-recover.md",
			},
			{
				uid: uid(2),
				id: "ATL-2",
				title: "Login page",
				status: "todo",
				file: ".shipfr/issues/ATL-2-login.md",
			},
		]);
		expect(ports.index.opens).toStrictEqual([]);
		expect(ports.index.commits).toStrictEqual([]);
		expect(ports.content.issueWrites).toStrictEqual([]);
	});

	it("answers in the listed spelling: a link must match it exactly", async () => {
		const { api } = atlas(["documents:", "  - docs/guide.md"], ["documents: [docs/Guide.md]"]);
		const shown = value(await api.showDoc({ scope, path: "docs/Guide.md" }));
		expect(shown.linked_issues.map((issue) => issue.id)).toStrictEqual(["ATL-2"]);
		expect(value(await api.showDoc({ scope, path: "docs/café.md" })).linked_issues).toStrictEqual(
			[],
		);
	});

	it("reads no issue file when the index is current, and only the changed ones when it isn't", async () => {
		const { api, content, ports, edit } = atlas(["documents:", "  - docs/spec.md"]);
		value(await api.search({ scope, query: "spec" }));
		content.issueReads.length = 0;
		const warm = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(warm.linked_issues.map((issue) => issue.id)).toStrictEqual(["ATL-1"]);
		expect(content.issueReads).toStrictEqual([]);
		expect(ports.index.linkReads).toBe(1);

		// A link made after the index was built shows at once: only that issue file is read.
		value(await edit({ ref: "ATL-2", add_documents: ["docs/spec.md"] }));
		content.issueReads.length = 0;
		const after = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(after.linked_issues.map((issue) => issue.id)).toStrictEqual(["ATL-1", "ATL-2"]);
		expect(content.issueReads).toStrictEqual(["ATL-2-login.md"]);
	});

	it("gives the same issues after the index is emptied and rebuilt", async () => {
		const { api, ports } = atlas(["documents:", "  - docs/spec.md"], ["documents: [docs/spec.md]"]);
		value(await api.search({ scope, query: "spec" }));
		const before = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		ports.index.entries.clear();
		const without = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		value(await api.rebuildIndex({ scope }));
		const rebuilt = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(without).toStrictEqual(before);
		expect(rebuilt).toStrictEqual(before);
		const stored = ports.index.entries.get(ATLAS_UID)?.get("issue:ATL-2-login.md");
		expect(stored?.links).toStrictEqual(["docs/spec.md"]);
	});
});

// SHIP-330.1, ADR 0027: a document also shows the documents whose body links it with a relative Markdown link, and
// the issues whose body does (resolved against the project root), derived the same way: never stale, never written.
describe("doc show lists the documents and issue bodies that link to it", () => {
	function linked() {
		const content = new MemoryContent()
			.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS))
			.issue(
				ROOT,
				"ATL-1-recover.md",
				issueText(1, { title: '"Recover imports"' }).replace(
					"Body of 1.",
					"See [the spec](docs/spec.md#scope) and `[not](docs/guide.md)`.",
				),
			)
			.issue(ROOT, "ATL-2-login.md", issueText(2, { title: '"Login page"' }))
			.document(ROOT, "docs/spec.md", "# The spec\n\nSee [itself](spec.md) and [top](#scope).\n")
			.document(ROOT, "docs/guide.md", "# Guide\n\nRead [the spec](./spec.md) first.\n")
			.document(
				ROOT,
				"docs/how/deep.md",
				"---\ntitle: Deep dive\n---\n\n[spec][s] and [web](https://example.com/spec.md).\n\n[s]: ../spec.md\n",
			)
			.document(
				ROOT,
				"docs/how/other.md",
				"# Other\n\n[not this one](spec.md) and `[code](../spec.md)`.\n",
			)
			.document(ROOT, "docs/drafts/wip.md", "# WIP\n\n[spec](../spec.md)\n");
		const ports = memoryPorts(
			content,
			new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
		);
		return { ports, content, api: createShipfr(ports) };
	}

	it("by path, from the files when there is no index, leaving out the document itself and excluded ones", async () => {
		const { api, ports } = linked();
		const shown = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(shown.linked_documents).toStrictEqual([
			{ path: "docs/guide.md", mount: "docs", title: "Guide" },
			{ path: "docs/how/deep.md", mount: "docs", title: "Deep dive" },
		]);
		expect(shown.linked_issues.map((issue) => issue.id)).toStrictEqual(["ATL-1"]);
		expect(ports.index.opens).toStrictEqual([]);
		expect(ports.index.commits).toStrictEqual([]);
		expect(ports.content.documentWrites).toStrictEqual([]);
	});

	it("lists an issue once when both its documents list and its body link the document", async () => {
		const { api, content } = linked();
		content.issue(
			ROOT,
			"ATL-2-login.md",
			issueText(2, { title: '"Login page"' }, ["documents: [docs/guide.md]"]).replace(
				"Body of 2.",
				"[guide](docs/guide.md)",
			),
		);
		const shown = value(await api.showDoc({ scope, path: "docs/guide.md" }));
		expect(shown.linked_issues.map((issue) => issue.id)).toStrictEqual(["ATL-2"]);
		expect(shown.linked_documents).toStrictEqual([]);
	});

	it("reads no document when the index is current, and only a changed one after an outside edit", async () => {
		const { api, content, ports } = linked();
		value(await api.search({ scope, query: "spec" }));
		const reads = (): string[] =>
			content.documentCalls.filter((call) => call.startsWith("readDocument"));
		content.documentCalls.length = 0;
		const warm = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(warm.linked_documents.map((d) => d.path)).toStrictEqual([
			"docs/guide.md",
			"docs/how/deep.md",
		]);
		expect(reads()).toStrictEqual(["readDocument docs/spec.md"]);
		expect(ports.index.documentLinkReads).toBe(1);

		// Edited outside ShipFR, after the index was built: only that file is read, and the answer is current.
		content.document(ROOT, "docs/how/other.md", "# Other, now linking\n\n[the spec](../spec.md)\n");
		content.documentCalls.length = 0;
		const after = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(after.linked_documents).toStrictEqual([
			{ path: "docs/guide.md", mount: "docs", title: "Guide" },
			{ path: "docs/how/deep.md", mount: "docs", title: "Deep dive" },
			{ path: "docs/how/other.md", mount: "docs", title: "Other, now linking" },
		]);
		expect(reads()).toStrictEqual(["readDocument docs/spec.md", "readDocument docs/how/other.md"]);
	});

	it("gives the same answer without an index, from a stale one and after a rebuild", async () => {
		const { api, ports } = linked();
		const without = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		value(await api.rebuildIndex({ scope }));
		const rebuilt = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(rebuilt).toStrictEqual(without);
		// Lines count from the top of the file, its frontmatter included (SHIP-330.3).
		const stored = ports.index.entries.get(ATLAS_UID);
		expect(stored?.get("document:docs/how/deep.md")?.bodyLinks).toStrictEqual([
			{ path: "docs/spec.md", line: 7 },
		]);
		expect(stored?.get("issue:ATL-1-recover.md")?.bodyLinks).toStrictEqual([
			{ path: "docs/spec.md", line: 11 },
		]);
	});

	it("reads the files when the index can't be read", async () => {
		const { api, ports } = linked();
		value(await api.search({ scope, query: "spec" }));
		ports.index.documentLinks = async () => {
			throw new PortFailure({
				code: "store.index_unavailable",
				message: "no index",
				details: {},
			} as ShipfrError);
		};
		const shown = value(await api.showDoc({ scope, path: "docs/spec.md" }));
		expect(shown.linked_documents.map((d) => d.path)).toStrictEqual([
			"docs/guide.md",
			"docs/how/deep.md",
		]);
	});
});
