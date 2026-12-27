import type { CommentView } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	addedTo,
	commentAnchor,
	commentAuthor,
	commentNotice,
	commentVia,
	earlierCount,
	shownComments,
} from "../src/comments.ts";

function comment(n: number, more: Partial<CommentView> = {}): CommentView {
	return {
		id: `ATL-1-c${n}`,
		uid: `u-${n}`,
		file: `.shipfr/comments/ATL-1-c${n}.md`,
		actor: "asha",
		agent: null,
		via: "cli",
		session: null,
		created_at: "2026-12-05T10:00:00Z",
		reply_to: null,
		body: `Comment ${n}.\n`,
		revision: `sha256:${n}`,
		diagnostics: [],
		...more,
	};
}

describe("an issue's comments in the browser (SHIP-300.5)", () => {
	it("names the author, and says how the comment came with the agent profile when there is one", () => {
		expect(commentAuthor(comment(1))).toBe("asha");
		expect(commentAuthor(comment(1, { actor: null }))).toBe("Unknown author");
		expect(commentVia(comment(1))).toBe("cli");
		expect(commentVia(comment(1, { via: "mcp claude-code", agent: "ship-cl" }))).toBe(
			"mcp claude-code, agent ship-cl",
		);
		expect(commentVia(comment(1, { via: null }))).toBeNull();
	});

	it("shows the latest until every comment is read, then every one", () => {
		const latest = [comment(2), comment(3)];
		expect(shownComments(latest, undefined)).toBe(latest);
		const all = [comment(1), comment(2), comment(3)];
		expect(shownComments(latest, all)).toBe(all);
		expect(earlierCount({ total: 3, latest }, undefined)).toBe(1);
		expect(earlierCount({ total: 3, latest }, all)).toBe(0);
		expect(earlierCount({ total: 2, latest }, undefined)).toBe(0);
	});

	it("says why a comment can't be shown: its file can't be read or parsed", () => {
		expect(commentNotice(comment(1))).toBeNull();
		const broken = comment(1, {
			body: null,
			diagnostics: [
				{ code: "metadata.unknown_key", severity: "note", message: "A note." },
				{
					code: "malformed.yaml",
					severity: "error",
					message: "The frontmatter isn't valid YAML.",
				},
			],
		});
		expect(commentNotice(broken)).toBe(
			"ShipFR couldn't read .shipfr/comments/ATL-1-c1.md: The frontmatter isn't valid YAML.",
		);
		expect(commentNotice(comment(1, { body: null }))).toBe(
			"ShipFR couldn't read .shipfr/comments/ATL-1-c1.md.",
		);
	});

	it("puts a comment that was just written at the end, once, and counts it", () => {
		const comments = { total: 1, latest: [comment(1)] };
		const added = addedTo(comments, comment(2));
		expect(added.total).toBe(2);
		expect(added.latest.map(({ id }) => id)).toStrictEqual([comment(1).id, comment(2).id]);
		// The read may have it already: the service said so before the answer came.
		expect(addedTo(added, comment(2))).toBe(added);
		// The latest stay as many as a read gives, so the earlier ones are still counted right.
		const latest = Array.from({ length: 20 }, (_, at) => comment(at + 3));
		const full = addedTo({ total: 22, latest }, comment(23));
		expect(full.latest).toHaveLength(20);
		expect(full.latest.at(-1)?.id).toBe(comment(23).id);
		expect(earlierCount(full, undefined)).toBe(3);
	});

	it("gives each comment an anchor", () => {
		expect(commentAnchor("ATL-1.2-c3")).toBe("comment-ATL-1.2-c3");
	});
});
