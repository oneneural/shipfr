import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseSource } from "../src/index.ts";
import { fixture } from "./cases.ts";

// The Git link examples (docs/adr/0028-git-links-are-one-markdown-file-each.md, SHIP-331.1).
const adr = fileURLToPath(
	new URL("../../../docs/adr/0028-git-links-are-one-markdown-file-each.md", import.meta.url),
);
const NAMES = ["ATL-44-g1", "ATL-44-g2", "ATL-44-g3", "ATL-44-g4", "ATL-44-g5"] as const;

/** The example the ADR shows after `<!-- fixture: <name>.md -->`, inside a four-backtick fence. */
function inlineExample(name: string): string {
	const lines = readFileSync(adr, "utf8").split("\n");
	const marker = lines.indexOf(`<!-- fixture: ${name}.md -->`);
	expect(marker, `the ADR has no example marked ${name}.md`).toBeGreaterThan(-1);
	expect(lines[marker + 1]).toMatch(/^````\w*$/);
	const end = lines.indexOf("````", marker + 2);
	expect(end).toBeGreaterThan(marker);
	return `${lines.slice(marker + 2, end).join("\n")}\n`;
}

function parsed(name: string): { data: Readonly<Record<string, unknown>>; body: string } {
	const result = parseSource(fixture(`format-v1-git-links/${name}`));
	if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
	return { data: result.data, body: result.body };
}

describe("ADR 0028's Git link examples", () => {
	it.each(NAMES)("%s is byte for byte the fixture", (name) => {
		expect(inlineExample(name)).toBe(
			new TextDecoder().decode(fixture(`format-v1-git-links/${name}`)),
		);
	});

	it("reads a branch captured from a checkout, with its head, base and paths", () => {
		const { data, body } = parsed("ATL-44-g1");
		expect(data).toMatchObject({
			schema_version: 1,
			id: "ATL-44-g1",
			kind: "branch",
			repository: "atlas",
			remote: "github.com/acme/atlas",
			branch: "atl-44-share-links",
			head: "4f2c9e1d0a7b3e5f60c1d2e3f4a5b6c7d8e9f001",
			base: "main",
			paths: ["apps/web/src/share.ts", "packages/core/src/share-token.ts"],
			source: "checkout",
			agent: "claude-code",
		});
		expect(body).toBe("");
	});

	it("reads a pull request told merged, with its number, merge commit and note", () => {
		const { data, body } = parsed("ATL-44-g2");
		expect(data).toMatchObject({
			kind: "pull_request",
			url: "https://github.com/acme/atlas/pull/812",
			number: 812,
			state: "merged",
			merge_commit: "3310adc9e1f04b7a8c2d5e6f708192a3b4c5d6e7",
			source: "told",
		});
		expect(body).toBe("Squash-merged after review.\n");
	});

	it("reads a commit and a removal, and keeps the broken values of a file with errors as written", () => {
		expect(parsed("ATL-44-g3").data).toMatchObject({ kind: "commit", commit: "9d81b07" });
		expect(parsed("ATL-44-g4").data).toMatchObject({ kind: "branch", removed: true });
		const broken = parsed("ATL-44-g5").data;
		expect(broken).toMatchObject({
			kind: "pull_request",
			branch: "two words",
			commit: "not-a-commit",
			source: "guessed",
		});
		expect(broken.url).toBeUndefined();
	});
});
