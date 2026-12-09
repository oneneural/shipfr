import { expect, test } from "vitest";
import { releasedChangelog } from "../src/lib/changelog.ts";

test("keeps only released entries and rewrites their source links", () => {
	const markdown = [
		"# Changelog",
		"",
		"Intro with [a link](docs/releasing.md).",
		"",
		"## [Unreleased]",
		"",
		"### Fixed",
		"",
		"- Still in development.",
		"",
		"## 1.0.0",
		"",
		"- Shipped with [API docs](packages/service/docs/http-api.md#routes).",
		"",
		"```md",
		"## Unreleased",
		"```",
		"",
		"## 0.9.0",
		"",
		"- Previous release.",
	].join("\n");
	const result = releasedChangelog(
		markdown,
		new Map([["packages/service/docs/http-api.md", "/docs/reference/http-api/"]]),
	);
	expect(result).not.toContain("# Changelog");
	expect(result).not.toContain("Still in development.");
	expect(result).not.toContain("## [Unreleased]");
	expect(result).toContain(
		"[a link](https://github.com/oneneural/shipfr/blob/main/docs/releasing.md)",
	);
	expect(result).toContain(
		"## 1.0.0\n\n- Shipped with [API docs](/docs/reference/http-api/#routes).",
	);
	expect(result).toContain("```md\n## Unreleased\n```");
	expect(result).toContain("## 0.9.0");
});
