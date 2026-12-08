import type { AppendDocInput, DocAppendResult, Outcome, ShipfrError } from "@shipfr/contracts";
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

// ADR 0027, append under a heading (SHIP-330.7).

const ROOT = "/dev/atlas";
const scope = { cwd: ROOT };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const KEY = "0b5c2f4e-7a1d-4c3b-9e8f-112233445566";
const MOUNTS = [
	"documentation:",
	"  - key: docs",
	"    path: docs",
	"  - key: archive",
	"    path: archive",
	"    editable: false",
];

const GUIDE = [
	"---",
	"title: Guide",
	"---",
	"",
	"# Guide",
	"",
	"Intro.",
	"",
	"## Setup",
	"",
	"Install it.",
	"",
	"### Linux",
	"",
	"Use apt.  ",
	"",
	"",
	"## Notes",
	"",
	"## Linux",
	"",
	"Elsewhere.",
	"",
].join("\n");

function atlas(files: Readonly<Record<string, string | Uint8Array>> = {}) {
	const content = new MemoryContent().descriptor(
		ROOT,
		descriptorText(ATLAS_UID, "ATL", "Atlas", MOUNTS),
	);
	content.document(ROOT, "docs/guide.md", GUIDE).document(ROOT, "archive/old.md", "# Old\n");
	for (const [path, text] of Object.entries(files)) content.document(ROOT, path, text);
	const ports = memoryPorts(
		content,
		new MemoryRegistry().with({ uid: ATLAS_UID, path: ROOT, added_at: "2026-11-01T09:00:00Z" }),
	);
	const api = createShipfr(ports);
	const bytes = (path: string): Uint8Array => {
		const held = content.documents.get(`${ROOT}/${path}`);
		if (held === undefined) throw new Error(`no document ${path}`);
		return held;
	};
	const text = (path: string): string => decoder.decode(bytes(path));
	const revision = async (path: string): Promise<string> =>
		value(await api.showDoc({ scope, path })).document.revision;
	const append = async (
		path: string,
		ask: Omit<AppendDocInput, "scope" | "path" | "expected_revision"> & {
			readonly expected_revision?: string;
		},
	): Promise<Outcome<DocAppendResult>> =>
		api.appendDoc({ scope, path, expected_revision: await revision(path), ...ask });
	return { ports, content, api, bytes, text, revision, append };
}

function value<T>(outcome: Outcome<T>): T {
	if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
	return outcome.value;
}

function error<T>(outcome: Outcome<T>): ShipfrError {
	if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
	return outcome.error;
}

describe("appendDoc", () => {
	it("appends at the end of the section, after its subsections, one blank line before, journaled", async () => {
		const { append, text, ports, content, revision } = atlas();
		const before = await revision("docs/guide.md");
		const done = value(await append("docs/guide.md", { heading: "Setup", text: "Then run it.\n" }));
		expect(text("docs/guide.md")).toBe(
			GUIDE.replace("Use apt.  \n", "Use apt.  \n\nThen run it.\n"),
		);
		expect(done).toMatchObject({
			change: "updated",
			previous_revision: before,
			heading: { line: 9, level: 2, text: "Setup", parents: ["Guide"] },
			line: 17,
		});
		expect(done.document.revision).toBe(revisionOf(encoder.encode(text("docs/guide.md"))));
		expect(text("docs/guide.md").split("\n")[16]).toBe("Then run it.");
		expect(content.documentWrites).toStrictEqual([
			{ path: "docs/guide.md", kind: "edit", locked: true },
		]);
		expect(ports.runtime.calls).toContain("begin doc.append docs/guide.md");
		expect(ports.events.changes).toMatchObject([
			{
				kind: "document.changed",
				origin: "shipfr",
				document: { path: "docs/guide.md", mount: "docs", previous_path: null },
				revision: done.document.revision,
			},
		]);
	});

	it("appends under an empty section, the last one, and a setext heading", async () => {
		const { append, text } = atlas({
			"docs/setext.md": "Title\n=====\n\nWords.\n\nPart\n----\n",
		});
		value(await append("docs/guide.md", { heading: "Notes", text: "A note." }));
		expect(text("docs/guide.md")).toContain("## Notes\n\nA note.\n\n## Linux\n");
		value(await append("docs/guide.md", { heading: "## Linux", text: "Last." }));
		expect(text("docs/guide.md").endsWith("Elsewhere.\n\nLast.\n")).toBe(true);
		value(await append("docs/setext.md", { heading: "title", text: "More." }));
		expect(text("docs/setext.md")).toBe("Title\n=====\n\nWords.\n\nPart\n----\n\nMore.\n");
		value(await append("docs/setext.md", { heading: "Part", text: "Under part." }));
		expect(text("docs/setext.md")).toBe(
			"Title\n=====\n\nWords.\n\nPart\n----\n\nMore.\n\nUnder part.\n",
		);
	});

	it("keeps every other byte: CRLF, a byte order mark, no final newline, mixed endings", async () => {
		const crlf = "﻿# Log\r\n\r\nFirst.\r\n\r\n# Other\r\nTail";
		const mixed = "# A\nOne.\r\n\n# B\r\nTwo.";
		const { append, bytes } = atlas({ "docs/crlf.md": crlf, "docs/mixed.md": mixed });
		value(await append("docs/crlf.md", { heading: "Log", text: "Second.\nThird.\n" }));
		expect(bytes("docs/crlf.md")).toStrictEqual(
			encoder.encode("﻿# Log\r\n\r\nFirst.\r\n\r\nSecond.\r\nThird.\r\n\r\n# Other\r\nTail"),
		);
		value(await append("docs/crlf.md", { heading: "Other", text: "End." }));
		expect(bytes("docs/crlf.md")).toStrictEqual(
			encoder.encode(
				"﻿# Log\r\n\r\nFirst.\r\n\r\nSecond.\r\nThird.\r\n\r\n# Other\r\nTail\r\n\r\nEnd.",
			),
		);
		value(await append("docs/mixed.md", { heading: "a", text: "New.\r\n" }));
		// A pure insertion: the lines around it keep their own endings, and the new ones take the file's first.
		expect(decoder.decode(bytes("docs/mixed.md"))).toBe("# A\nOne.\r\n\nNew.\n\n# B\r\nTwo.");
	});

	it("matches trimmed, case and Unicode form ignored, closing #s dropped, inline markup as text", async () => {
		const { append, text } = atlas({
			"docs/match.md": "## Install `pnpm` ##\n\n## Café\n",
		});
		value(await append("docs/match.md", { heading: "  install PNPM ", text: "One." }));
		value(await append("docs/match.md", { heading: "## Install `pnpm` ##", text: "Two." }));
		value(await append("docs/match.md", { heading: "café", text: "Three." }));
		expect(text("docs/match.md")).toBe(
			"## Install `pnpm` ##\n\nOne.\n\nTwo.\n\n## Café\n\nThree.\n",
		);
		const level = error(await append("docs/match.md", { heading: "### Café", text: "x" }));
		expect(level.code).toBe("not_found.heading");
	});

	it("refuses an ambiguous heading with its candidates, and takes one by its line", async () => {
		const { append, text, revision } = atlas();
		const before = await revision("docs/guide.md");
		const ambiguous = error(await append("docs/guide.md", { heading: "linux", text: "x" }));
		expect(ambiguous.code).toBe("invalid_input");
		expect(ambiguous.details).toMatchObject({
			reason: "ambiguous_heading",
			candidates: [
				{ line: 13, level: 3, text: "Linux", parents: ["Guide", "Setup"] },
				{ line: 20, level: 2, text: "Linux", parents: ["Guide"] },
			],
		});
		expect(await revision("docs/guide.md")).toBe(before);
		value(await append("docs/guide.md", { heading: "linux", heading_line: 13, text: "Or dnf." }));
		expect(text("docs/guide.md")).toContain("Use apt.  \n\nOr dnf.\n\n\n## Notes");
		value(await append("docs/guide.md", { heading: "## Linux", text: "Only level 2." }));
		const wrongLine = error(
			await append("docs/guide.md", { heading: "linux", heading_line: 14, text: "x" }),
		);
		expect(wrongLine.code).toBe("not_found.heading");
		expect(wrongLine.hint).toContain("at lines 13, 22");
	});

	it("lists the document's headings when none matches", async () => {
		const { append } = atlas();
		const missing = error(await append("docs/guide.md", { heading: "Install", text: "x" }));
		expect(missing.code).toBe("not_found.heading");
		expect(missing.details).toMatchObject({
			path: "docs/guide.md",
			heading: "Install",
			headings: [
				{ line: 5, level: 1, text: "Guide", parents: [] },
				{ line: 9, level: 2, text: "Setup", parents: ["Guide"] },
				{ line: 13, level: 3, text: "Linux", parents: ["Guide", "Setup"] },
				{ line: 18, level: 2, text: "Notes", parents: ["Guide"] },
				{ line: 20, level: 2, text: "Linux", parents: ["Guide"] },
			],
		});
		expect(missing.hint).toContain('"Setup"');
	});

	it("refuses a heading in the text at the section's level or higher, but takes a deeper one", async () => {
		const { append, text } = atlas();
		for (const heading of ["## Next", "# Top", "Next\n----"]) {
			const refused = error(await append("docs/guide.md", { heading: "Setup", text: heading }));
			expect(refused.details).toMatchObject({ reason: "heading_in_text", heading_level: 2 });
		}
		value(await append("docs/guide.md", { heading: "Setup", text: "### macOS\n\nUse brew." }));
		expect(text("docs/guide.md")).toContain("Use apt.  \n\n### macOS\n\nUse brew.\n");
	});

	it("refuses a fence left open in the text, or in the document's last section", async () => {
		const { append } = atlas({ "docs/open.md": "# A\n\nText.\n\n# B\n\n```js\nlet a;\n" });
		const inText = error(
			await append("docs/guide.md", { heading: "Setup", text: "```sh\napt install\n" }),
		);
		expect(inText.details).toMatchObject({ reason: "unclosed_fence", where: "text", line: 1 });
		const inDocument = error(await append("docs/open.md", { heading: "B", text: "More." }));
		expect(inDocument.details).toMatchObject({
			reason: "unclosed_fence",
			where: "document",
			line: 7,
		});
		value(await append("docs/open.md", { heading: "A", text: "Fine." }));
	});

	it("refuses blank text, a NUL, too much text, a bad heading or line, and a missing revision", async () => {
		const { append, api } = atlas();
		const reason = async (ask: Parameters<typeof append>[1]): Promise<unknown> =>
			error(await append("docs/guide.md", ask)).details?.reason;
		expect(await reason({ heading: "Setup", text: " \n\t\n" })).toBe("blank");
		expect(await reason({ heading: "Setup", text: "a\0b" })).toBe("text");
		const tooMuch = error(
			await append("docs/guide.md", { heading: "Setup", text: "x".repeat(2_000_000) }),
		);
		expect(tooMuch.code).toBe("limit.exceeded");
		expect(tooMuch.details).toEqual({
			limit: "document_bytes",
			max: 1024 * 1024,
			size: 2_000_000,
			path: "docs/guide.md",
		});
		expect(await reason({ heading: " ", text: "x" })).toBe("heading");
		expect(await reason({ heading: "A\nB", text: "x" })).toBe("heading");
		expect(await reason({ heading: "##", text: "x" })).toBe("heading");
		expect(await reason({ heading: "Setup", heading_line: 0, text: "x" })).toBe("heading_line");
		const unread = error(
			await api.appendDoc({
				scope,
				path: "docs/guide.md",
				heading: "Setup",
				text: "x",
			} as unknown as AppendDocInput),
		);
		expect(unread.details).toMatchObject({ field: "expected_revision" });
	});

	it("refuses a read-only mount, a stale revision and a change made between the read and the write", async () => {
		const { append, api, content, text } = atlas();
		const readOnly = error(await append("archive/old.md", { heading: "Old", text: "x" }));
		expect(readOnly.details).toMatchObject({ reason: "read_only", mount: "archive" });
		const stale = error(
			await api.appendDoc({
				scope,
				path: "docs/guide.md",
				expected_revision: `sha256:${"0".repeat(64)}`,
				heading: "Setup",
				text: "x",
			}),
		);
		expect(stale.code).toBe("conflict.stale_revision");
		content.beforeDocumentWrite = (root, at) => {
			content.document(root, at, "# Guide\n\nEdited by hand.\n");
		};
		const raced = error(await append("docs/guide.md", { heading: "Setup", text: "Mine." }));
		expect(raced.code).toBe("conflict.stale_revision");
		expect(text("docs/guide.md")).toBe("# Guide\n\nEdited by hand.\n");
		expect(content.documentWrites).toStrictEqual([]);
	});

	it("repeats a keyed append once, and a killed append is rolled forward for the retry", async () => {
		const { api, ports, content, text, revision } = atlas();
		const ask = {
			scope,
			path: "docs/guide.md",
			expected_revision: await revision("docs/guide.md"),
			heading: "Notes",
			text: "Once.",
			idempotency_key: KEY,
		};
		ports.runtime.endFailure = new PortFailure({
			code: "store.locked",
			message: "the process stopped here",
		});
		expect(error(await api.appendDoc(ask)).code).toBe("store.locked");
		ports.runtime.endFailure = undefined;
		const landed = text("docs/guide.md");
		expect(landed).toContain("## Notes\n\nOnce.\n");
		const again = await api.appendDoc(ask);
		// The journal keeps the file, not where in it the text went.
		expect(value(again)).toMatchObject({ change: "updated", heading: null, line: null });
		expect(again.ok && again.warnings.map((w) => w.code)).toStrictEqual(["idempotency.replayed"]);
		expect(text("docs/guide.md")).toBe(landed);
		expect(content.documentWrites).toHaveLength(1);
		expect(content.settledDocuments).toStrictEqual([
			{ file: "docs/guide.md", direction: "forward" },
		]);
		const third = value(await api.appendDoc(ask));
		expect(third).toMatchObject({ heading: null, line: null });
	});

	it("repeats a keyed append that finished with its receipt, heading and line included", async () => {
		const { api, content, revision } = atlas();
		const ask = {
			scope,
			path: "docs/guide.md",
			expected_revision: await revision("docs/guide.md"),
			heading: "Notes",
			text: "Once.",
			idempotency_key: KEY,
		};
		const first = value(await api.appendDoc(ask));
		const again = await api.appendDoc(ask);
		expect(value(again)).toStrictEqual(first);
		expect(first).toMatchObject({ heading: { text: "Notes", line: 18 }, line: 20 });
		expect(content.documentWrites).toHaveLength(1);
	});
});
