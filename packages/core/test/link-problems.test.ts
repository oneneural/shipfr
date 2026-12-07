import { type Diagnostic, MAX_DOCUMENT_BYTES, type Outcome } from "@shipfr/contracts";
import { describe, expect, it, vi } from "vitest";
import { createShipfr } from "../src/index.ts";
import {
	ATLAS_UID,
	descriptorText,
	issueText,
	MemoryContent,
	MemoryRegistry,
	memoryPorts,
} from "./memory-ports.ts";

/** Every body the link parser read for document paths, in order: doc show parses a body only when it needs its links. */
const parsed = vi.hoisted(() => [] as string[]);
vi.mock("../src/doc-links.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/doc-links.ts")>();
	return {
		...actual,
		bodyDocumentLinks: (...args: Parameters<typeof actual.bodyDocumentLinks>) => {
			parsed.push(args[0]);
			return actual.bodyDocumentLinks(...args);
		},
	};
});

// SHIP-330.3, ADR 0027: every body link to a document is checked against the documents the project lists now. One
// that names none is link.document_unresolved with a reason; one that names several is link.document_ambiguous with
// every candidate. Lines count from the top of the file. Nothing is written, and the answer is never stale.

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };

const MOUNTS = ["documentation:", "  - key: docs", "    path: docs", "    exclude: [drafts]"];

const A = [
	"---",
	"title: A",
	"---",
	"",
	"# A",
	"",
	"[gone](gone.md) and [readme](readme.md).",
	"[big](big.md), [bad](bad.md), [wip](drafts/wip.md), [link](link.md).",
	"[top](../README.md), [nowhere](../nowhere.md) and [ok](guide.md#install).",
	"[[guide]] [[decision-7]] [[decision-99]] [[nothing]] [[src/notes.md]] [[pick]] `[[code]]` [[#here]]",
	"",
].join("\n");

/** `A` without record IDs, whose lookup reads every document (they are not in the index). */
const NO_RECORDS = A.replace("[[decision-7]] [[decision-99]] ", "");

function atlas(a = A) {
	const content = new MemoryContent()
		.descriptor(ROOT, descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS))
		.issue(
			ROOT,
			"ATL-1-recover.md",
			issueText(1, { title: '"Recover imports"' }).replace(
				"Body of 1.",
				"See [the spec](docs/gone.md#scope).\n\nAnd [[guide]], [[pick]] and `[[docs/gone.md]]`.",
			),
		)
		.issue(ROOT, "ATL-2-login.md", issueText(2, { title: '"Login page"' }))
		.document(ROOT, "README.md", "# Atlas\n")
		.document(ROOT, "src/notes.md", "# Notes\n")
		.document(ROOT, "docs/README.md", "# Readme\n")
		.document(ROOT, "docs/guide.md", "# Guide\n\n## Install\n")
		.document(ROOT, "docs/old/guide.md", "# Old guide\n")
		.document(ROOT, "docs/pick.md", "# Pick\n")
		.document(ROOT, "docs/x.md", "---\nid: decision-7\ntitle: X\n---\n\n# X\n")
		.document(ROOT, "docs/y.md", "---\nid: decision-7\ntitle: Y\n---\n\n# Y\n")
		.document(ROOT, "docs/big.md", `# Big\n\n${"x".repeat(MAX_DOCUMENT_BYTES)}\n`)
		.document(ROOT, "docs/bad.md", new Uint8Array([0x23, 0x20, 0xff, 0xfe, 0x0a]))
		.document(ROOT, "docs/drafts/wip.md", "# WIP\n")
		.document(ROOT, "docs/link.md", "# Link\n")
		.document(ROOT, "docs/a.md", a)
		.document(ROOT, "docs/crlf.md", "# CRLF\r\n\r\nFirst.\r\n\r\n[gone](gone.md)\r\n");
	content.outsideMount.add(`${ROOT}/docs/link.md`);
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

/** A link diagnostic as the tests compare it: its code, line and details. */
function brief(diagnostics: readonly Diagnostic[]) {
	return diagnostics
		.filter((d) => d.code.startsWith("link.document_"))
		.map((d) => ({ code: d.code, line: d.line, ...d.details }));
}

const unresolved = (line: number, form: "relative" | "wiki", target: string, reason: string) => ({
	code: "link.document_unresolved",
	line,
	target,
	form,
	reason,
	listed_path: null,
	candidates: [],
});

const ambiguous = (line: number, target: string, candidates: string[]) => ({
	code: "link.document_ambiguous",
	line,
	target,
	form: "wiki",
	reason: null,
	listed_path: null,
	candidates,
});

const A_WARNINGS = [
	unresolved(7, "relative", "docs/gone.md", "missing"),
	{
		...unresolved(7, "relative", "docs/readme.md", "case_mismatch"),
		listed_path: "docs/README.md",
	},
	unresolved(8, "relative", "docs/big.md", "too_large"),
	unresolved(8, "relative", "docs/bad.md", "not_markdown"),
	unresolved(8, "relative", "docs/drafts/wip.md", "excluded"),
	unresolved(8, "relative", "docs/link.md", "outside_mount"),
	unresolved(9, "relative", "nowhere.md", "missing"),
	ambiguous(10, "guide", ["docs/guide.md", "docs/old/guide.md"]),
	ambiguous(10, "decision-7", ["docs/x.md", "docs/y.md"]),
	unresolved(10, "wiki", "decision-99", "no_record"),
	unresolved(10, "wiki", "nothing", "missing"),
	unresolved(10, "wiki", "src/notes.md", "outside_mount"),
];

describe("doc show and issue show warn of broken and ambiguous links (SHIP-330.3)", () => {
	it("gives each reason with its file line, and every candidate of an ambiguous link", async () => {
		const { api, content } = atlas();
		const shown = value(await api.showDoc({ scope, path: "docs/a.md" }));
		expect(brief(shown.document.diagnostics)).toStrictEqual(A_WARNINGS);
		// A link out of every mount to a file in the project, a resolved one with a section, a code span and a link
		// to a heading of the same page are no problems.
		const messages = shown.document.diagnostics.map((d) => d.message).join("\n");
		expect(messages).not.toContain("README.md names");
		expect(messages).not.toContain("code");
		expect(shown.document.diagnostics.find((d) => d.line === 7)?.message).toBe(
			"The link docs/gone.md names no document: there is no docs/gone.md.",
		);
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("counts CRLF lines as lines", async () => {
		const { api } = atlas();
		const shown = value(await api.showDoc({ scope, path: "docs/crlf.md" }));
		expect(brief(shown.document.diagnostics)).toStrictEqual([
			unresolved(5, "relative", "docs/gone.md", "missing"),
		]);
	});

	it("resolves an issue body's links from the project root, at the file's lines", async () => {
		const { api } = atlas();
		const shown = value(await api.showIssue({ scope, ref: "ATL-1" }));
		expect(brief(shown.issue.diagnostics)).toStrictEqual([
			unresolved(11, "relative", "docs/gone.md", "missing"),
			ambiguous(13, "guide", ["docs/guide.md", "docs/old/guide.md"]),
		]);
		const clean = value(await api.showIssue({ scope, ref: "ATL-2" }));
		expect(brief(clean.issue.diagnostics)).toStrictEqual([]);
	});

	it("gives the same warnings from a current index, opening no linked document it holds", async () => {
		const { api, ports, content } = atlas(NO_RECORDS);
		value(await api.rebuildIndex({ scope }));
		content.documentCalls.length = 0;
		const shown = value(await api.showDoc({ scope, path: "docs/a.md" }));
		expect(brief(shown.document.diagnostics)).toStrictEqual(
			A_WARNINGS.filter((w) => !w.target.startsWith("decision-")),
		);
		const reads = content.documentCalls.filter((call) => call.startsWith("readDocument"));
		// Only the shown document, and the one the index holds no row for (not text).
		expect(new Set(reads)).toStrictEqual(
			new Set(["readDocument docs/a.md", "readDocument docs/bad.md"]),
		);
		expect(ports.index.documentLinkReads).toBe(1);
	});
});

describe("doc links reports the project's broken and ambiguous links (SHIP-330.3)", () => {
	it("by file and line, from the files when there is no index, writing nothing", async () => {
		const { api, ports, content } = atlas();
		const report = value(await api.listDocLinks({ scope, problems: true }));
		expect(report.project.key).toBe("ATL");
		expect(report.links.map((l) => [l.file, l.line, l.target, l.state])).toStrictEqual([
			[".shipfr/issues/ATL-1-recover.md", 11, "docs/gone.md", "unresolved"],
			[".shipfr/issues/ATL-1-recover.md", 13, "guide", "ambiguous"],
			...A_WARNINGS.map((w) => [
				"docs/a.md",
				w.line,
				w.target,
				w.code === "link.document_ambiguous" ? "ambiguous" : "unresolved",
			]),
			["docs/crlf.md", 5, "docs/gone.md", "unresolved"],
		]);
		expect(report.links[0]).toStrictEqual({
			file: ".shipfr/issues/ATL-1-recover.md",
			source: "issue",
			issue: "ATL-1",
			line: 11,
			form: "relative",
			target: "docs/gone.md",
			state: "unresolved",
			path: null,
			reason: "missing",
			listed_path: null,
			candidates: [],
		});
		expect(report.links.find((l) => l.target === "docs/readme.md")).toMatchObject({
			source: "document",
			issue: null,
			reason: "case_mismatch",
			listed_path: "docs/README.md",
		});
		expect(report.checked).toStrictEqual({
			documents: 8,
			issues: 2,
			links: 18,
			unresolved: 12,
			ambiguous: 3,
		});
		expect(ports.index.opens).toStrictEqual([]);
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("lists every link without problems, the resolved ones with the document they name", async () => {
		const { api } = atlas();
		const all = value(await api.listDocLinks({ scope }));
		expect(all.links).toHaveLength(18);
		expect(
			all.links.filter((l) => l.state === "resolved").map((l) => [l.file, l.target, l.path]),
		).toStrictEqual([
			[".shipfr/issues/ATL-1-recover.md", "pick", "docs/pick.md"],
			["docs/a.md", "docs/guide.md", "docs/guide.md"],
			["docs/a.md", "pick", "docs/pick.md"],
		]);
	});

	it("gives the same answer from a current index, and reads a file edited since", async () => {
		const { api, content } = atlas(NO_RECORDS);
		const without = value(await api.listDocLinks({ scope, problems: true }));
		value(await api.rebuildIndex({ scope }));
		content.documentCalls.length = 0;
		const indexed = value(await api.listDocLinks({ scope, problems: true }));
		expect(indexed).toStrictEqual(without);
		const reads = content.documentCalls.filter((call) => call.startsWith("readDocument"));
		expect(reads).toStrictEqual(["readDocument docs/bad.md"]);

		// Fixed outside ShipFR, with no rebuild: the answer is current.
		content.document(ROOT, "docs/crlf.md", "# CRLF\r\n\r\n[ok](guide.md)\r\n");
		content.document(ROOT, "docs/gone.md", "# Back\n");
		const after = value(await api.listDocLinks({ scope, problems: true }));
		expect(after.links.map((l) => l.target)).not.toContain("docs/gone.md");
		expect(after.checked.unresolved).toBe(8);
	});

	it("reads the files when the index can't be read", async () => {
		const { api, ports } = atlas();
		const without = value(await api.listDocLinks({ scope, problems: true }));
		value(await api.rebuildIndex({ scope }));
		ports.index.documentLinks = async () => {
			throw new (await import("../src/ports.ts")).PortFailure({
				code: "store.index_unavailable",
				message: "no index",
				details: {},
			} as never);
		};
		expect(value(await api.listDocLinks({ scope, problems: true }))).toStrictEqual(without);
	});
});

describe("link reports stay fast on large projects (SHIP-330.8)", () => {
	/** What one call asked of the files: the mount walks, each document's reads, and each path's existence checks. */
	function counted(calls: readonly string[]) {
		const walks = calls.filter((call) => call.startsWith("listMount")).length;
		const reads = new Map<string, number>();
		for (const call of calls.filter((c) => c.startsWith("readDocument "))) {
			const path = call.slice("readDocument ".length);
			reads.set(path, (reads.get(path) ?? 0) + 1);
		}
		const checks = (path: string): number =>
			calls.filter((c) => c === `inspectMount ${path}`).length;
		return { walks, most: Math.max(0, ...reads.values()), reads, checks };
	}

	it("doc show walks the mounts once and reads the record IDs once, however many of its parts ask", async () => {
		const { api, content } = atlas();
		value(await api.rebuildIndex({ scope }));
		// docs/x.md has a record ID another document shares (record warnings), docs/a.md links it by that ID (a
		// backlink found through the record IDs) and itself links record IDs (its link warnings): every part that
		// needs the documents or their record IDs asks.
		for (const path of ["docs/x.md", "docs/a.md", "decision-99"]) {
			content.documentCalls.length = 0;
			await api.showDoc({ scope, path });
			const { walks, most } = counted(content.documentCalls);
			expect(walks, `${path} walks`).toBe(1);
			expect(
				most,
				`${path} reads ${JSON.stringify([...counted(content.documentCalls).reads].filter(([, n]) => n > 1))}`,
			).toBe(1);
		}
		content.documentCalls.length = 0;
		value(await api.showDoc({ scope, path: "docs/x.md" }));
		// The record IDs: every listed document read once (the index holds the links, so no backlink reads one again).
		expect(counted(content.documentCalls).reads.size).toBeGreaterThan(5);
	});

	it("doc show reads each document at most once with no current index too: the backlinks use what the record IDs read", async () => {
		const { api, content } = atlas();
		// No rebuildIndex: no index row is current, so the backlinks look at every document's links.
		const stale = new Map<string, unknown>();
		for (const path of ["docs/x.md", "docs/a.md", "decision-99", "docs/guide.md"]) {
			content.documentCalls.length = 0;
			const shown = await api.showDoc({ scope, path });
			const { walks, most, reads } = counted(content.documentCalls);
			expect(walks, `${path} walks`).toBe(1);
			expect(most, `${path} reads ${JSON.stringify([...reads].filter(([, n]) => n > 1))}`).toBe(1);
			if (path === "docs/x.md") expect(reads.size).toBeGreaterThan(5);
			stale.set(path, shown.ok ? shown.value.linked_documents : shown.error);
		}
		// The backlinks are the ones a current index gives.
		value(await api.rebuildIndex({ scope }));
		for (const [path, linked] of stale) {
			const shown = await api.showDoc({ scope, path });
			expect(shown.ok ? shown.value.linked_documents : shown.error, path).toStrictEqual(linked);
		}
		expect(stale.get("docs/guide.md")).toMatchObject([{ path: "docs/a.md" }]);
	});

	it("doc show parses no other document's links on a current index, and each one's at most once without it", async () => {
		const { api, content } = atlas();
		const others = () => parsed.filter((body) => !body.startsWith("\n# X\n"));
		parsed.length = 0;
		value(await api.showDoc({ scope, path: "docs/x.md" }));
		// No index: the backlinks need every document's links, parsed from the body the walk read.
		const stale = others();
		expect(stale.length).toBeGreaterThan(5);
		expect(new Set(stale).size).toBe(stale.length);
		value(await api.rebuildIndex({ scope }));
		parsed.length = 0;
		content.documentCalls.length = 0;
		value(await api.showDoc({ scope, path: "docs/x.md" }));
		// A current index holds every document's links: the walk reads every body for the record IDs (decision-7 is
		// shared) and parses none of them.
		expect(counted(content.documentCalls).reads.size).toBeGreaterThan(5);
		expect(others()).toStrictEqual([]);
	});

	it("the report walks the mounts once and reads the record IDs once", async () => {
		const { api, content } = atlas();
		value(await api.rebuildIndex({ scope }));
		content.documentCalls.length = 0;
		value(await api.listDocLinks({ scope, problems: true }));
		const { walks, reads } = counted(content.documentCalls);
		expect(walks).toBe(1);
		expect(JSON.stringify([...reads].filter(([, n]) => n > 1))).toBe("[]");
	});

	it("pages the report like the other lists, counting the whole project in checked", async () => {
		const { api } = atlas();
		const whole = value(await api.listDocLinks({ scope, problems: true }));
		expect(whole).toMatchObject({ total: 15, next_cursor: null });
		const first = value(await api.listDocLinks({ scope, problems: true, limit: 10 }));
		expect(first.links).toStrictEqual(whole.links.slice(0, 10));
		expect(first).toMatchObject({ total: 15, checked: whole.checked });
		if (first.next_cursor === null) throw new Error("no next page");
		const second = value(
			await api.listDocLinks({ scope, problems: true, limit: 10, cursor: first.next_cursor }),
		);
		expect(second.links).toStrictEqual(whole.links.slice(10));
		expect(second.next_cursor).toBeNull();
		// A cursor belongs to its list: another `problems` refuses it, and a bad limit is refused before any scan.
		const other = await api.listDocLinks({ scope, limit: 10, cursor: first.next_cursor });
		expect(other.ok).toBe(false);
		const bad = await api.listDocLinks({ scope, limit: 0 });
		expect(bad.ok).toBe(false);
	});

	it("checks a missing target once, however many files link it", async () => {
		const { api, content } = atlas(NO_RECORDS);
		for (let n = 0; n < 40; n += 1) {
			content.document(
				ROOT,
				`docs/many/m${n}.md`,
				`# M${n}\n\n[gone](../gone.md) and [[docs/nowhere.md]].\n`,
			);
		}
		content.documentCalls.length = 0;
		const report = value(await api.listDocLinks({ scope, problems: true }));
		expect(report.links.filter((l) => l.target === "docs/gone.md")).toHaveLength(43);
		const { checks, walks } = counted(content.documentCalls);
		expect(checks("docs/gone.md")).toBe(1);
		expect(checks("docs/nowhere.md")).toBe(1);
		expect(walks).toBe(1);
	});
});
