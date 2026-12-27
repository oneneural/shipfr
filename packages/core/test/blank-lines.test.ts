import { parseSource } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { cpuOf } from "../../../test/cpu.ts";
import { viewComment } from "../src/comments.ts";
import { parsePullRequestUrl, viewGitLink } from "../src/git-links.ts";
import type { SourceRead } from "../src/ports.ts";
import { changelogMarkdown } from "../src/release-notes.ts";

// A run of blank lines inside a record's text, or of slashes in an address, that doesn't end it: read once, whatever
// its length.

const OWNER = { uid: null, key: null } as unknown as Parameters<typeof viewComment>[2];

function read(body: string): Extract<SourceRead, { kind: "read" }> {
	const bytes = new TextEncoder().encode(`---\nschema_version: 1\n---\n${body}`);
	return { kind: "read", source: parseSource(bytes), modifiedAt: "2026-12-27T10:00:00Z", bytes };
}

const release = (body: string): Parameters<typeof changelogMarkdown>[0][number] => ({
	id: "ATL-R1",
	uid: null,
	file: "ATL-R1.md",
	status: "released",
	version: "1.0.0",
	released_at: "2026-12-27",
	body,
});

describe("a text with very many blank lines inside", () => {
	const inside = `Hello${"\n".repeat(60_000)}x\n`;
	const words = `Hello${"\na".repeat(30_000)}x\n`;
	const readers: [string, (body: string) => unknown][] = [
		["a comment", (body) => viewComment("ATL-1-c1.md", read(body), OWNER)],
		["a Git link's note", (body) => viewGitLink("ATL-1-g1.md", read(body), OWNER)],
		["a release's notes", (body) => changelogMarkdown([release(body)])],
	];

	it.each(readers)("doesn't hold up reading %s", (_, view) => {
		const plain = Math.max(
			3,
			cpuOf(() => view(words)),
		);
		expect(cpuOf(() => view(inside), 1)).toBeLessThan(plain * 20);
	});

	it("keeps them, and leaves out those at its start and end", () => {
		const view = viewComment("ATL-1-c1.md", read("\n \n  Hi\r\n\n\n\nthere\n\t\n\n"), OWNER);
		expect(view.body).toBe("  Hi\n\n\n\nthere");
		expect(viewComment("ATL-1-c1.md", read(" \n\t"), OWNER).body).toBe("");
	});
});

it("reads a pull request's address with very many slashes in one pass", () => {
	const address = (path: string): string => `https://example.invalid/${path}a/pull/1`;
	const plain = Math.max(
		3,
		cpuOf(() => parsePullRequestUrl(address("a/".repeat(20_000)))),
	);
	expect(cpuOf(() => parsePullRequestUrl(address("/".repeat(40_000))), 1)).toBeLessThan(plain * 20);
});
