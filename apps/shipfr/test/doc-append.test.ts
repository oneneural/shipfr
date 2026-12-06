import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DocAppendResult, DocShow, Envelope } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, success } from "./harness.ts";
import { startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// ADR 0027, append under a heading (SHIP-330.7): from the CLI and MCP, every other byte kept.

type M = ReturnType<typeof machine>;

const LOG =
	"﻿---\r\ntitle: Log\r\n---\r\n# Log\r\n\r\n## Setup\r\n\r\nFirst.\r\n\r\n## Linux\r\n\r\nUse apt.\r\n\r\n### Linux\r\nNested.";

/** A project beside its code with `docs` mounted, holding a CRLF log with a byte order mark and no final newline. */
async function atlas(m: M): Promise<string> {
	const root = m.project("atlas");
	expect((await m.run(["project", "add"], root)).code).toBe(0);
	mkdirSync(join(root, "docs"));
	writeFileSync(join(root, "docs", "log.md"), LOG);
	expect((await m.run(["doc", "mount", "docs"], root)).code).toBe(0);
	return root;
}

describe("appending under a heading", () => {
	it("from the CLI: keeps every other byte, refuses an ambiguous heading with its candidates and takes its line", async () => {
		const m = machine();
		const root = await atlas(m);
		const done = success<DocAppendResult>(
			await m.run(
				["doc", "append", "docs/log.md", "--heading", "setup", "--body-file", "-", "--json"],
				root,
				undefined,
				"Second.\n",
			),
		);
		expect(done.data).toMatchObject({
			change: "updated",
			heading: { line: 6, level: 2, text: "Setup", parents: ["Log"] },
			line: 10,
		});
		const once = LOG.replace("First.\r\n", "First.\r\n\r\nSecond.\r\n");
		expect(readFileSync(join(root, "docs", "log.md"), "utf8")).toBe(once);

		const ambiguous = failed(
			await m.run(
				["doc", "append", "docs/log.md", "--heading", "Linux", "--body-file", "-", "--json"],
				root,
				undefined,
				"x\n",
			),
		);
		expect(ambiguous.error).toMatchObject({
			code: "invalid_input",
			details: {
				reason: "ambiguous_heading",
				candidates: [
					{ line: 12, level: 2, text: "Linux", parents: ["Log"] },
					{ line: 16, level: 3, text: "Linux", parents: ["Log", "Linux"] },
				],
			},
		});
		const human = await m.run(
			["doc", "append", "docs/log.md", "--heading", "Linux", "--body-file", "-"],
			root,
			undefined,
			"x\n",
		);
		expect(human.code).toBe(2);
		expect(human.stderr).toMatch(/line 16\s+### Linux\s+\(under Log > Linux\)/);
		expect(readFileSync(join(root, "docs", "log.md"), "utf8")).toBe(once);

		success<DocAppendResult>(
			await m.run(
				[
					"doc",
					"append",
					"docs/log.md",
					"--heading",
					"Linux",
					"--heading-line",
					"16",
					"--body-file",
					"-",
					"--json",
				],
				root,
				undefined,
				"Or dnf.",
			),
		);
		expect(readFileSync(join(root, "docs", "log.md"), "utf8")).toBe(`${once}\r\n\r\nOr dnf.`);

		const missing = failed(
			await m.run(
				["doc", "append", "docs/log.md", "--heading", "Install", "--body-file", "-", "--json"],
				root,
				undefined,
				"x\n",
			),
		);
		expect(missing.error.code).toBe("not_found.heading");
		expect(missing.error.details).toMatchObject({
			headings: [
				{ line: 4, text: "Log" },
				{ line: 6, text: "Setup" },
				{ line: 12, text: "Linux" },
				{ line: 16, text: "Linux" },
			],
		});

		const shown = success<DocShow>(await m.run(["doc", "show", "docs/log.md", "--json"], root));
		writeFileSync(join(root, "docs", "log.md"), `${LOG}\r\nChanged by hand.`);
		const stale = failed(
			await m.run(
				[
					"doc",
					"append",
					"docs/log.md",
					"--heading",
					"Setup",
					"--expected-revision",
					shown.data.document.revision,
					"--body-file",
					"-",
					"--json",
				],
				root,
				undefined,
				"Mine.\n",
			),
		);
		expect(stale.error.code).toBe("conflict.stale_revision");
		expect(readFileSync(join(root, "docs", "log.md"), "utf8")).toBe(`${LOG}\r\nChanged by hand.`);
	});

	it("refuses a read-only mount, writing nothing", async () => {
		const m = machine();
		const root = await atlas(m);
		const descriptor = join(root, ".shipfr", "project.md");
		const text = readFileSync(descriptor, "utf8");
		writeFileSync(
			descriptor,
			text.replace("    path: docs\n", "    path: docs\n    editable: false\n"),
		);
		const refused = failed(
			await m.run(
				["doc", "append", "docs/log.md", "--heading", "Setup", "--body-file", "-", "--json"],
				root,
				undefined,
				"x\n",
			),
		);
		expect(refused.error).toMatchObject({
			code: "invalid_input",
			details: { reason: "read_only" },
		});
		expect(readFileSync(join(root, "docs", "log.md"), "utf8")).toBe(LOG);
	});

	it("from MCP, through the service, with the revision required", async () => {
		const m = machine();
		const root = await atlas(m);
		await startService(m);
		type Result = { structuredContent: Envelope<DocAppendResult>; isError?: boolean };
		const without = (await mcpCall(m, root, "doc_append", {
			path: "docs/log.md",
			heading: "Setup",
			text: "x",
		})) as Result;
		expect(without.isError).toBe(true);
		const shown = success<DocShow>(await m.run(["doc", "show", "docs/log.md", "--json"], root));
		const appended = (await mcpCall(m, root, "doc_append", {
			path: "docs/log.md",
			expected_revision: shown.data.document.revision,
			heading: "## Setup",
			text: "From MCP.\n",
		})) as Result;
		if (!appended.structuredContent.ok) throw new Error(JSON.stringify(appended));
		expect(appended.structuredContent.data).toMatchObject({
			heading: { line: 6, text: "Setup" },
			line: 10,
		});
		expect(readFileSync(join(root, "docs", "log.md"), "utf8")).toBe(
			LOG.replace("First.\r\n", "First.\r\n\r\nFrom MCP.\r\n"),
		);
	});
});
