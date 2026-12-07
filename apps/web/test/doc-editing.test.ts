import type { DocumentDetail, MountView, ProjectSummary } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	bodyLineOf,
	type Draft,
	draftStep,
	editBlock,
	editorText,
	headingQuery,
	isDirty,
	lineDiff,
	openDraft,
	previewText,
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

const v1 = { source: "# Guide\n\nOne.\n", revision: "sha256:1" };
const v2 = { source: "# Guide\n\nOne, by hand.\n", revision: "sha256:2" };

function edited(text: string): Draft {
	return draftStep.edit(openDraft(v1), text);
}

describe("a document's source in the editor (SHIP-305.5)", () => {
	it("is the frontmatter as in the file and the body, with CRLF read as LF and a lone CR kept", () => {
		expect(versionOf(detail("---\ntitle: G\n---\n", "Body.\n", "sha256:a"))).toStrictEqual({
			source: "---\ntitle: G\n---\nBody.\n",
			revision: "sha256:a",
		});
		expect(versionOf(detail(null, "One.\r\nTwo.\r\n", "sha256:b")).source).toBe("One.\nTwo.\n");
		expect(editorText("One.\rstill\r\nTwo.")).toBe("One.\rstill\nTwo.");
	});

	it("is unsaved only while the text differs from what it was opened or last saved from", () => {
		const draft = openDraft(v1);
		expect(isDirty(draft)).toBe(false);
		expect(isDirty(draftStep.edit(draft, "# Guide\n\nTwo.\n"))).toBe(true);
		expect(isDirty(draftStep.edit(draftStep.edit(draft, "x"), v1.source))).toBe(false);
	});
});

describe("a change on disk while editing (AC-5)", () => {
	it("is taken quietly while there is no unsaved text", () => {
		const draft = draftStep.read(openDraft(v1), v2);
		expect(draft.text).toBe(v2.source);
		expect(draft.base).toStrictEqual(v2);
		expect(draft.theirs).toBeNull();
	});

	it("never replaces unsaved text: it is offered as theirs", () => {
		const draft = draftStep.read(edited("Mine.\n"), v2);
		expect(draft.text).toBe("Mine.\n");
		expect(draft.base).toStrictEqual(v1);
		expect(draft.theirs).toStrictEqual(v2);
		expect(isDirty(draft)).toBe(true);
	});

	it("is nothing when the revision is the one the draft started from", () => {
		const draft = edited("Mine.\n");
		expect(draftStep.read(draft, v1)).toBe(draft);
	});

	it("is settled when the file now holds the text typed", () => {
		const draft = draftStep.read(edited(v2.source), v2);
		expect(draft.base).toStrictEqual(v2);
		expect(draft.theirs).toBeNull();
		expect(isDirty(draft)).toBe(false);
	});

	it("can be saved again once a removed file reads again", () => {
		const gone = draftStep.refused(edited("Mine.\n"), { kind: "gone" });
		const back = draftStep.read(gone, v2);
		expect(back.phase.kind).toBe("editing");
		expect(back.text).toBe("Mine.\n");
		expect(back.theirs).toStrictEqual(v2);
	});

	it("takes theirs, dropping mine, or keeps mine against their revision", () => {
		const offered = draftStep.read(edited("Mine.\n"), v2);
		const taken = draftStep.takeTheirs(offered);
		expect(taken.text).toBe(v2.source);
		expect(taken.base).toStrictEqual(v2);
		expect(taken.theirs).toBeNull();
		const kept = draftStep.keepMine(offered);
		expect(kept.text).toBe("Mine.\n");
		expect(kept.base).toStrictEqual(v2);
		expect(kept.theirs).toBeNull();
		expect(isDirty(kept)).toBe(true);
	});
});

describe("saving", () => {
	it("moves the base to the answer, keeping text typed while it was on its way", () => {
		const saving = draftStep.saving(edited("Mine.\n"));
		expect(saving.phase.kind).toBe("saving");
		const typed = draftStep.edit(saving, "Mine, more.\n");
		expect(typed.phase.kind).toBe("saving");
		const saved = draftStep.saved(typed, { source: "Mine.\n", revision: "sha256:3" }, 1000);
		expect(saved.base).toStrictEqual({ source: "Mine.\n", revision: "sha256:3" });
		expect(saved.text).toBe("Mine, more.\n");
		expect(saved.phase).toStrictEqual({ kind: "saved", at: 1000 });
		expect(isDirty(saved)).toBe(true);
	});

	it("ignores the event of its own save, which may come before the answer", () => {
		const mine = { source: "Mine.\n", revision: "sha256:3" };
		const own = draftStep.read(draftStep.saving(edited("Mine.\n")), mine);
		const saved = draftStep.saved(own, mine, 1000);
		expect(saved.theirs).toBeNull();
		expect(isDirty(saved)).toBe(false);
	});

	it("shows theirs on a stale revision, and says why on other refusals, keeping the text", () => {
		const draft = draftStep.saving(edited("Mine.\n"));
		const stale = draftStep.refused(draft, { kind: "conflict", theirs: v2 });
		expect(stale.phase.kind).toBe("conflict");
		expect(stale.theirs).toStrictEqual(v2);
		expect(stale.text).toBe("Mine.\n");
		const gone = draftStep.refused(draft, { kind: "gone" });
		expect(gone.phase.kind).toBe("gone");
		expect(gone.text).toBe("Mine.\n");
		const lost = draftStep.refused(draft, { kind: "failed", message: "No answer", lost: true });
		expect(lost.phase).toStrictEqual({ kind: "failed", message: "No answer", lost: true });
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

describe("the preview and the conflict's lines", () => {
	it("previews the body: the frontmatter block is left out", () => {
		expect(previewText("---\ntitle: G\n---\n# Guide\n")).toBe("# Guide\n");
		expect(previewText("# No frontmatter\n---\n")).toBe("# No frontmatter\n---\n");
		expect(previewText("---\nunclosed: yes\n")).toBe("---\nunclosed: yes\n");
	});

	it("marks the lines only theirs and only mine", () => {
		expect(lineDiff("a\nb\nc\n", "a\nB\nc\nd\n")).toStrictEqual([
			{ kind: "same", text: "a" },
			{ kind: "theirs", text: "b" },
			{ kind: "mine", text: "B" },
			{ kind: "same", text: "c" },
			{ kind: "mine", text: "d" },
			{ kind: "same", text: "" },
		]);
		expect(lineDiff("same\n", "same\n")).toStrictEqual([
			{ kind: "same", text: "same" },
			{ kind: "same", text: "" },
		]);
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
