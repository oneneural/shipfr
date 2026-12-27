import type { IssueEdit, IssueShow } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	duplicateChanged,
	keptText,
	LINK_LINE,
	linkInput,
	linkMade,
	unchangedText,
} from "../src/linking.ts";

// ADR 0031: what the issue page and the palette send for a link change, and what an answer that wrote nothing says.

const answer = (over: Partial<IssueEdit> = {}): IssueEdit =>
	({
		project: { uid: "p", key: "ATL", name: "Atlas", path: "/dev/atlas" },
		issue: { id: "ATL-42" },
		change: "unchanged",
		changes: [],
		previous_status: "todo",
		previous_revision: "sha256:a",
		revision: "sha256:a",
		...over,
	}) as IssueEdit;

const web7 = { uid: "u-7", resolved: true, id: "WEB-7", title: "Sign-in", status: "todo" };

describe("link changes", () => {
	it("tells from a read whether a change that may have been saved was", () => {
		const show = (over: Partial<IssueShow>): IssueShow =>
			({ blockers: [], documents: [], ...over }) as unknown as IssueShow;
		const doc = { path: "docs/a.md" } as IssueShow["documents"][number];
		const cases = [
			["wait", "unwait", "web-7", show({ blockers: [web7] })],
			["wait", "unwait", "u-7", show({ blockers: [web7] })],
			["relate", "unrelate", "WEB-7", show({ related: [web7] })],
			["document", "undocument", "docs/a.md", show({ documents: [doc] })],
		] as const;
		for (const [make, remove, ref, held] of cases) {
			expect(linkMade(held, { kind: make, ref }), make).toBe(true);
			expect(linkMade(held, { kind: remove, ref }), remove).toBe(false);
			expect(linkMade(show({}), { kind: make, ref }), make).toBe(false);
			expect(linkMade(show({}), { kind: remove, ref }), remove).toBe(true);
		}
		const marked = show({ duplicate_of: web7 });
		expect(linkMade(marked, { kind: "duplicate", ref: "WEB-7" })).toBe(true);
		expect(linkMade(marked, { kind: "duplicate", ref: "WEB-8" })).toBe(false);
		expect(linkMade(marked, { kind: "duplicate", ref: null })).toBe(false);
		expect(linkMade(show({}), { kind: "duplicate", ref: null })).toBe(true);
		expect(linkMade(show({}), { kind: "duplicate", ref: "WEB-7" })).toBe(false);
	});

	it("says when somebody else changed the duplicate, and never for a list", () => {
		const show = (duplicate_of?: typeof web7): IssueShow =>
			({
				issue: { id: "ATL-42" },
				blockers: [],
				documents: [],
				duplicate_of,
			}) as unknown as IssueShow;
		const mark = { kind: "duplicate", ref: "ATL-7" } as const;
		expect(duplicateChanged(show(web7), mark, null)).toBe(
			"ATL-42 was marked a duplicate of WEB-7 meanwhile, so this wasn't saved.",
		);
		expect(duplicateChanged(show(), mark, "u-7")).toBe(
			"ATL-42 was unmarked as a duplicate meanwhile, so this wasn't saved.",
		);
		expect(duplicateChanged(show(web7), mark, "u-7")).toBeNull();
		expect(duplicateChanged(show(web7), { kind: "duplicate", ref: "WEB-7" }, null)).toBeNull();
		expect(duplicateChanged(show(web7), mark, undefined)).toBeNull();
		expect(duplicateChanged(show(web7), { kind: "wait", ref: "ATL-7" }, null)).toBeNull();
	});

	it("says what a change kept to send again was to do", () => {
		expect(keptText({ kind: "wait", ref: "u-7" }, "WEB-7")).toBe("WEB-7");
		expect(keptText({ kind: "undocument", ref: "docs/a.md" }, "docs/a.md")).toBe(
			"without docs/a.md",
		);
		expect(keptText({ kind: "duplicate", ref: null }, null)).toBe("None");
	});

	it("sends each change as editIssue's keys, keep_status only with a duplicate set", () => {
		expect(linkInput({ kind: "relate", ref: "WEB-7" })).toStrictEqual({ add_related: ["WEB-7"] });
		expect(linkInput({ kind: "unrelate", ref: "ATL-7" })).toStrictEqual({
			remove_related: ["ATL-7"],
		});
		expect(linkInput({ kind: "duplicate", ref: "ATL-7" })).toStrictEqual({ duplicate_of: "ATL-7" });
		expect(linkInput({ kind: "duplicate", ref: "ATL-7", keepStatus: true })).toStrictEqual({
			duplicate_of: "ATL-7",
			keep_status: true,
		});
		expect(linkInput({ kind: "duplicate", ref: null, keepStatus: true })).toStrictEqual({
			duplicate_of: null,
		});
	});

	it("says what an answer that wrote nothing means, and nothing when it wrote", () => {
		const already = answer({ related: { changed: [], already: [web7], related: [] } });
		expect(unchangedText(already, { kind: "relate", ref: "WEB-7" })).toBe(
			"ATL-42 is already related to WEB-7.",
		);
		expect(unchangedText(already, { kind: "unrelate", ref: "WEB-7" })).toBe(
			"ATL-42 isn't related to WEB-7.",
		);
		expect(unchangedText(answer(), { kind: "duplicate", ref: null })).toBe(
			"ATL-42 isn't marked a duplicate.",
		);
		expect(unchangedText(answer(), { kind: "duplicate", ref: "ATL-7" })).toBe(
			"ATL-42 is already a duplicate of ATL-7.",
		);
		expect(unchangedText(answer({ change: "replaced" }), { kind: "relate", ref: "WEB-7" })).toBe(
			null,
		);
		// The other issue held the link and was written: something changed.
		expect(
			unchangedText(answer({ other_sides: [answer({ change: "replaced" })] }), {
				kind: "unrelate",
				ref: "WEB-7",
			}),
		).toBe(null);
	});

	it("sends what it waits on and its documents one at a time, and says where each belongs", () => {
		expect(linkInput({ kind: "wait", ref: "WEB-7" })).toStrictEqual({ add_blocked_by: ["WEB-7"] });
		expect(linkInput({ kind: "unwait", ref: "u-7" })).toStrictEqual({
			remove_blocked_by: ["u-7"],
		});
		expect(linkInput({ kind: "document", ref: "docs/a.md" })).toStrictEqual({
			add_documents: ["docs/a.md"],
		});
		expect(linkInput({ kind: "undocument", ref: "docs/a.md" })).toStrictEqual({
			remove_documents: ["docs/a.md"],
		});
		expect(
			(
				["relate", "unrelate", "duplicate", "wait", "unwait", "document", "undocument"] as const
			).map((kind) => LINK_LINE[kind]),
		).toStrictEqual([
			"related",
			"related",
			"duplicate",
			"waits",
			"waits",
			"documents",
			"documents",
		]);
	});

	it("says so when it already waits on the issue, or has the document", () => {
		const waits = answer({ dependencies: { changed: [], already: [web7], blockers: [] } });
		expect(unchangedText(waits, { kind: "wait", ref: "WEB-7" })).toBe(
			"ATL-42 already waits on WEB-7.",
		);
		expect(unchangedText(waits, { kind: "unwait", ref: "u-7" })).toBe(
			"ATL-42 doesn't wait on WEB-7.",
		);
		expect(unchangedText(answer(), { kind: "document", ref: "docs/a.md" })).toBe(
			"ATL-42 already links docs/a.md.",
		);
		expect(unchangedText(answer(), { kind: "undocument", ref: "docs/a.md" })).toBe(
			"ATL-42 doesn't link docs/a.md.",
		);
	});
});
