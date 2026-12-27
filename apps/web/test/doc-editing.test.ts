import type { DocumentDetail, MountView, ProjectSummary } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	bodyLineOf,
	editBlock,
	headingQuery,
	lineEndingOf,
	previewText,
	sourceToSend,
	versionOf,
} from "../src/doc-editing.ts";

const detail = (
	frontmatter_source: string | null,
	body: string,
	revision: string,
): DocumentDetail => ({
	path: "docs/guide.md",
	mount: "docs",
	title: "Guide",
	title_from: "heading",
	revision,
	size: body.length,
	modified_at: "2026-12-05T08:00:00Z",
	id: null,
	status: null,
	type: null,
	owner: null,
	reviewed_at: null,
	review_state: null,
	superseded_by: null,
	archived_at: null,
	frontmatter: null,
	frontmatter_source,
	body,
	diagnostics: [],
});

describe("a document's source in the editor (SHIP-305.5)", () => {
	it("is the frontmatter as in the file and the body, with CRLF read as LF and a lone CR kept", () => {
		expect(versionOf(detail("---\ntitle: G\n---\n", "Body.\n", "sha256:a"))).toStrictEqual({
			source: "---\ntitle: G\n---\nBody.\n",
			revision: "sha256:a",
		});
		expect(versionOf(detail(null, "One.\r\nTwo.\r\n", "sha256:b")).source).toBe("One.\nTwo.\n");
	});
});

describe("a document's line endings (SHIP-704)", () => {
	const of = (body: string): DocumentDetail => detail(null, body, "sha256:1");
	const crlf = lineEndingOf(of("# T\r\n\r\nup\r\n"), null);

	it("are remembered once the file has none left: emptied, then written again", () => {
		expect(crlf).toBe("\r\n");
		expect(lineEndingOf(of(""), crlf)).toBe("\r\n");
		expect(sourceToSend("# T\n\nup\n", "", crlf)).toBe("# T\r\n\r\nup\r\n");
	});

	it("are the file's own to keep while it has any, and those it has now once it changed", () => {
		expect(sourceToSend("# T\n\nup\n", "# T\n", crlf)).toBe("# T\n\nup\n");
		expect(lineEndingOf(of("# T\n"), crlf)).toBe("\n");
		expect(lineEndingOf(detail("---\r\n---\r\n", "", "sha256:1"), null)).toBe("\r\n");
		expect(sourceToSend("up\ndown", "", null)).toBe("up\ndown");
	});
});

describe("why a document can't be edited", () => {
	const project = {
		uid: "p1",
		key: "ATL",
		state: "ok",
		archived_at: null,
	} as unknown as ProjectSummary;
	const mount = { key: "docs", path: "docs", editable: undefined } as unknown as MountView;

	it("is nothing for a writable mount in a writable project", () => {
		expect(editBlock(project, mount)).toBeNull();
		expect(editBlock(project, { ...mount, editable: true })).toBeNull();
	});

	it("names a read-only mount, an archived project, a newer format and an invalid descriptor", () => {
		expect(editBlock(project, { ...mount, editable: false })).toContain("`docs`");
		expect(editBlock({ ...project, archived_at: "2026-12-01T00:00:00Z" }, mount)).toContain(
			"archived",
		);
		expect(editBlock({ ...project, state: "read_only" }, mount)).toContain("newer");
		expect(editBlock({ ...project, state: "invalid" }, mount)).toContain("problems");
		expect(editBlock(project, undefined)).not.toBeNull();
	});
});

describe("the preview", () => {
	it("previews the body: the frontmatter block is left out", () => {
		expect(previewText("---\ntitle: G\n---\n# Guide\n")).toBe("# Guide\n");
		expect(previewText("# No frontmatter\n---\n")).toBe("# No frontmatter\n---\n");
		expect(previewText("---\nunclosed: yes\n")).toBe("---\nunclosed: yes\n");
	});
});

describe("appending under a heading (ADR 0027)", () => {
	it("names the file line a body starts on", () => {
		expect(bodyLineOf(null)).toBe(1);
		expect(bodyLineOf("---\ntitle: Guide\n---\n")).toBe(4);
		expect(bodyLineOf("---\r\ntitle: Guide\r\n---\r\n")).toBe(4);
	});

	it("names a heading by its own line, or a setext heading's text with its level", () => {
		const body = "# Guide ##\r\n\r\nSetup\r\n-----\r\n   ### `pnpm` *now*\n";
		expect(headingQuery(body, { line: 1, level: 1, text: "Guide" })).toBe("# Guide ##");
		expect(headingQuery(body, { line: 3, level: 2, text: "Setup" })).toBe("## Setup");
		expect(headingQuery(body, { line: 5, level: 3, text: "pnpm now" })).toBe("### `pnpm` *now*");
	});
});
