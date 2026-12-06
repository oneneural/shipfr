import type { GitLinkView } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	ADD_KINDS,
	addInput,
	canMarkMerged,
	changeNotice,
	derivedText,
	linkAuthor,
	linkProof,
	linkTarget,
	mergedInput,
	recordText,
	refusedField,
	removeInput,
} from "../src/git-links.ts";

// SHIP-331.4, ADR 0028: what the issue page's Git links say, and what its writes send.

function link(overrides: Partial<GitLinkView>): GitLinkView {
	return {
		id: "ATL-1-g1",
		uid: "019b4a10-7c00-7000-8000-000000000301",
		file: ".shipfr/git-links/ATL-1-g1.md",
		kind: "branch",
		repository: null,
		remote: null,
		branch: "atl-1-work",
		head: null,
		base: null,
		commit: null,
		subject: null,
		url: null,
		number: null,
		state: null,
		merge_commit: null,
		paths: [],
		paths_truncated: 0,
		removed: false,
		source: "told",
		actor: "dana",
		agent: null,
		via: "web",
		session: null,
		created_at: "2026-12-06T10:00:00Z",
		note: null,
		revision: null,
		diagnostics: [],
		...overrides,
	};
}

const PR = link({
	kind: "pull_request",
	branch: null,
	url: "https://github.com/acme/atlas/pull/812",
	number: 812,
});
const scope = { cwd: "/", project: "p-1" };

describe("what a Git link says", () => {
	it("names its target as the CLI does", () => {
		expect(linkTarget(link({ head: "4f2c9e1d0a7b11aa" }))).toBe(
			"branch atl-1-work at 4f2c9e1d0a7b",
		);
		expect(linkTarget(link({ kind: "commit", branch: null, commit: "3310adc9e1f0aabbcc" }))).toBe(
			"commit 3310adc9e1f0",
		);
		expect(linkTarget(PR)).toBe("PR #812");
		expect(linkTarget({ ...PR, number: null })).toBe("PR https://github.com/acme/atlas/pull/812");
	});

	it("words its proof from the read, else as told, and never a branch as merged", () => {
		expect(linkProof({ ...PR, proof: "merged (told by dana)" })).toBe("merged (told by dana)");
		expect(linkProof(PR)).toBe("state not told");
		expect(linkProof({ ...PR, state: "merged", merge_commit: "3310adc9e1f0aabb" })).toBe(
			"merged (told); merge commit 3310adc9e1f0",
		);
		expect(linkProof(link({}))).toBe("");
		expect(recordText(link({ removed: true }))).toBe("removed");
		expect(recordText({ ...PR, state: "open", proof: "ignored" })).toBe("open (told)");
		expect(recordText(link({ source: "checkout" }))).toBe("read from a checkout");
		expect(
			recordText(
				link({
					diagnostics: [{ code: "validation.missing_key", severity: "error", message: "bad" }],
				}),
			),
		).toBe("has errors, not counted");
	});

	it("names who told it, with an agent other than the actor and the surface", () => {
		expect(linkAuthor({ actor: "ship-cl", agent: "claude-1", via: "mcp" })).toBe(
			"ship-cl (claude-1) via mcp",
		);
		expect(linkAuthor({ actor: "dana", agent: "dana", via: null })).toBe("dana");
		expect(linkAuthor({ actor: null, agent: null, via: null })).toBe("unknown");
	});

	it("words a derived link without merged, and offers Mark merged only on a pull request not merged", () => {
		expect(
			derivedText({
				execution: "ATL-1-e2",
				entry: "Submitted",
				at: null,
				branch: "atl-1-work",
				revision: null,
				local: null,
				proof: "no revision recorded",
			}),
		).toBe("Submitted · branch atl-1-work · no revision recorded");
		expect(canMarkMerged(PR)).toBe(true);
		expect(canMarkMerged({ ...PR, state: "merged" })).toBe(false);
		expect(canMarkMerged(link({}))).toBe(false);
	});
});

describe("what the page sends", () => {
	it("adds a branch, a commit or a pull request's URL as told, trimmed, with a note only when given", () => {
		expect(ADD_KINDS.map((each) => each.kind)).toStrictEqual(["branch", "commit", "pull_request"]);
		expect(addInput(scope, "ATL-1", "branch", " atl-1-work ", "  ", "k1")).toStrictEqual({
			scope,
			ref: "ATL-1",
			kind: "branch",
			branch: "atl-1-work",
			author: { actor: "web", via: "web" },
			idempotency_key: "k1",
		});
		expect(addInput(scope, "ATL-1", "commit", "3310adc", "", "k2")).toMatchObject({
			kind: "commit",
			commit: "3310adc",
		});
		expect(
			addInput(scope, "ATL-1", "pull_request", "https://x.test/pull/1", " Opened. ", "k3"),
		).toMatchObject({ kind: "pull_request", url: "https://x.test/pull/1", note: "Opened." });
	});

	it("marks merged by the link's ID, with the merge commit when given, and removes by it", () => {
		expect(mergedInput(scope, "ATL-1", "ATL-1-g1", " ", "k4")).toStrictEqual({
			scope,
			ref: "ATL-1",
			link: "ATL-1-g1",
			state: "merged",
			author: { actor: "web", via: "web" },
			idempotency_key: "k4",
		});
		expect(mergedInput(scope, "ATL-1", "ATL-1-g1", "3310adc", "k5")).toMatchObject({
			merge_commit: "3310adc",
		});
		expect(removeInput(scope, "ATL-1", "ATL-1-g1", "k6")).toStrictEqual({
			scope,
			ref: "ATL-1",
			link: "ATL-1-g1",
			removed: true,
			author: { actor: "web", via: "web" },
			idempotency_key: "k6",
		});
	});

	it("finds the field a refusal names, and says when the same facts wrote nothing", () => {
		expect(refusedField({ field: "url" })).toBe("value");
		expect(refusedField({ field: "branch" })).toBe("value");
		expect(refusedField({ field: "note" })).toBe("note");
		expect(refusedField({ field: "merge_commit" })).toBe("merge_commit");
		expect(refusedField({ field: "author.actor" })).toBeNull();
		expect(refusedField(undefined)).toBeNull();
		expect(changeNotice("unchanged")).toContain("nothing was written");
		expect(changeNotice("added")).toBeNull();
	});
});
