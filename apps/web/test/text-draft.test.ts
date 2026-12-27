import { describe, expect, it } from "vitest";
import {
	type Draft,
	draftStep,
	editorText,
	isDirty,
	lineDiff,
	openDraft,
} from "../src/text-draft.ts";

const v1 = { source: "# Guide\n\nOne.\n", revision: "sha256:1" };
const v2 = { source: "# Guide\n\nOne, by hand.\n", revision: "sha256:2" };

function edited(text: string): Draft {
	return draftStep.edit(openDraft(v1), text);
}

describe("a text in the editor (SHIP-305.5)", () => {
	it("reads CRLF as LF and keeps a lone CR", () => {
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

	it("takes the same file's text when it reads as less than was saved, and keeps what was typed since", () => {
		// A code block closed in the text gives the sections after it back: they are no part of it any more.
		const sent = { source: "```\ncode\n```\n\n## Notes", revision: "sha256:7" };
		const read = { source: "```\ncode\n```", revision: "sha256:7" };
		expect(draftStep.read(openDraft(sent), read)).toMatchObject({ base: read, text: read.source });
		const more = draftStep.edit(openDraft(sent), `${sent.source} more`);
		expect(draftStep.read(more, read)).toMatchObject({ base: read, text: more.text, theirs: null });
	});

	it("isn't theirs to settle when only another part of the file changed: a save goes over the new revision", () => {
		const elsewhere = { ...v1, revision: "sha256:9" };
		const draft = draftStep.read(edited("Mine.\n"), elsewhere);
		expect(draft).toMatchObject({ base: elsewhere, text: "Mine.\n", theirs: null });
		// Changed and changed back while a conflict was shown.
		const conflict = draftStep.refused(edited("Mine.\n"), { kind: "conflict", theirs: v2 });
		expect(draftStep.read(conflict, elsewhere)).toMatchObject({
			theirs: null,
			phase: { kind: "editing" },
		});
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

describe("the conflict's lines", () => {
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
