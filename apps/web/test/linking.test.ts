import type { IssueEdit } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { linkInput, unchangedText } from "../src/linking.ts";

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
});
