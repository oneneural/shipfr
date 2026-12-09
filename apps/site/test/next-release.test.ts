import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// SHIP-353: a released docs section that changes at the next release says so in one of two forms the release step in
// docs/releasing.md knows how to edit: the words "from the next release", deleted at the release, or an aside starting
// "until the next release", deleted whole. Any other mention would be left behind, describing the wrong release.

const PAGES = join(import.meta.dirname, "..", "src", "content", "docs", "docs");

test("every next-release note is one the release step edits", () => {
	const stray: string[] = [];
	for (const name of readdirSync(PAGES).filter((file) => /\.mdx?$/.test(file))) {
		for (const [index, line] of readFileSync(join(PAGES, name), "utf8").split("\n").entries()) {
			const rest = line
				.replaceAll(/<ComingSoon \/>/g, "")
				.replaceAll(/\bfrom the next release\b/g, "")
				.replaceAll(/\(until the next release\b/gi, "");
			if (/next release/i.test(rest)) stray.push(`${name}:${index + 1}: ${line.trim()}`);
		}
	}
	expect(stray).toEqual([]);
});
