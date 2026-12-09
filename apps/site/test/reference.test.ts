import { expect, test } from "vitest";
import { cliReference, rewriteLink, toDocsPage } from "../src/lib/reference.ts";

const FROM = "packages/mcp/docs/tools.md";
const PAGES = new Map([
	[FROM, "/docs/reference/mcp-tools/"],
	["packages/service/docs/http-api.md", "/docs/reference/http-api/"],
]);

test("resolves links from the source file", () => {
	expect(rewriteLink("https://example.com/x", FROM, PAGES)).toBe("https://example.com/x");
	expect(rewriteLink("#the-tools", FROM, PAGES)).toBe("#the-tools");
	expect(rewriteLink("/docs/", FROM, PAGES)).toBe("/docs/");
	expect(rewriteLink("../../service/docs/http-api.md#the-web-app", FROM, PAGES)).toBe(
		"/docs/reference/http-api/#the-web-app",
	);
	expect(rewriteLink("../../../docs/adr/0019-importing-from-any-source.md", FROM, PAGES)).toBe(
		"https://github.com/oneneural/shipfr/blob/main/docs/adr/0019-importing-from-any-source.md",
	);
});

test("adds edit metadata and rewrites Markdown links without editing code", () => {
	const page = toDocsPage({
		markdown: [
			"# Source title",
			"",
			"| Field | Value |",
			"| --- | --- |",
			"| API | [HTTP API][http] |",
			"",
			"[http]: ../../service/docs/http-api.md#routes",
			"",
			"```md",
			"[Example](../../service/docs/http-api.md)",
			"```",
		].join("\n"),
		sourcePath: FROM,
		title: "MCP tools",
		description: "Tools for coding agents.",
		things: "tools",
		pages: PAGES,
	});
	expect(page).toContain('title: "MCP tools"');
	expect(page).toContain(`editUrl: "https://github.com/oneneural/shipfr/edit/main/${FROM}"`);
	expect(page).not.toContain("# Source title");
	// The note on unreleased tools comes first, under the front matter.
	expect(page.split("---\n")[2]?.trimStart()).toMatch(
		/^:::note\[Built from the latest code\]\nThis page follows the code on `main`, so it can list tools that no release has yet\. Those are under Unreleased in \[`CHANGELOG\.md`\]\(https:\/\/github\.com\/oneneural\/shipfr\/blob\/main\/CHANGELOG\.md#unreleased\)\.\n:::\n/,
	);
	expect(page).toContain("[HTTP API][http]");
	expect(page).toContain("[http]: /docs/reference/http-api/#routes");
	expect(page).toContain("[Example](../../service/docs/http-api.md)");
});

test("walks the CLI's command groups, including nested commands", async () => {
	const help: Record<string, string> = {
		help: "Usage: shipfr\n\nIssues:\n  issue      work on issues\n             more text\n  help [command]  display help\n\nExamples:\n  shipfr example  shows an example\n",
		"issue --help": "Commands:\n  next [options]  find work\n  dep  manage dependencies\n",
		"issue next --help": "Options:\n  --claim  take the issue",
		"issue dep --help": "Commands:\n  add <ref>  add a dependency",
		"issue dep add --help": "Usage: shipfr issue dep add <ref>",
	};
	const page = await cliReference(async (argv) => {
		const output = help[argv.join(" ")];
		if (output === undefined) throw new Error(`Unexpected help request: ${argv.join(" ")}`);
		return output;
	});
	expect(page).toContain("## shipfr issue\n");
	expect(page).toContain("### shipfr issue next\n\n```text\nOptions:\n  --claim");
	expect(page).toContain("#### shipfr issue dep add\n");
});
