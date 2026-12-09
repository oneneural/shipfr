import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	DocLinks,
	DocShow,
	Envelope,
	IssueShow,
	LinkDiagnosticDetails,
	Outcome,
} from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine, type Run, revisionIn, snapshot, success } from "./harness.ts";
import { serviceFiles, shipfr, startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-330.3, ADR 0027: broken and ambiguous links to documents are reported where a person or an agent reads them
// (doc show and issue show, as warnings with the file's line, reason and candidates) and for the whole project
// (`doc links`, MCP doc_links, HTTP listDocLinks), always current, writing nothing.

type M = ReturnType<typeof machine>;

const INDEX = [
	"---",
	"title: Atlas docs",
	"---",
	"",
	"# Atlas docs",
	"",
	"Read [the spec](spec.md), [the old one](gone.md) and [sessions](ADR/0001-sessions.md).",
	"See [[guide]] and [[decision-9]].",
	"Back to [the readme](../README.md).",
	"",
].join("\n");

async function atlas(m: M): Promise<string> {
	const root = m.project("atlas");
	mkdirSync(join(root, "docs", "adr"), { recursive: true });
	mkdirSync(join(root, "docs", "old"));
	writeFileSync(join(root, "README.md"), "# Atlas\n");
	writeFileSync(join(root, "docs", "spec.md"), "# Sign-in spec\n");
	writeFileSync(join(root, "docs", "adr", "0001-sessions.md"), "# Sessions\n");
	writeFileSync(join(root, "docs", "guide.md"), "# Guide\n");
	writeFileSync(join(root, "docs", "old", "guide.md"), "# Old guide\n");
	writeFileSync(join(root, "docs", "index.md"), INDEX);
	expect((await m.run(["project", "add"], root)).code).toBe(0);
	expect((await m.run(["doc", "mount", "docs"], root)).code).toBe(0);
	const body = join(m.home, "body.md");
	writeFileSync(body, "Follow [the spec](docs/spec.md) and [the plan](docs/plan.md).\n");
	const read = await revisionIn(m, "issue", "ATL-42", root);
	expect(
		(
			await m.run(
				["issue", "edit", "ATL-42", "--body-file", body, "--expected-revision", read],
				root,
			)
		).code,
	).toBe(0);
	return root;
}

function data<T>(run: Run): T {
	return success<T>(run).data;
}

/** The report as the tests compare it: each link's file, line, target, state, reason or candidates. */
function rows(report: DocLinks): string[] {
	return report.links.map(
		(l) =>
			`${l.file}:${l.line} ${l.target} ${l.state} ${l.reason ?? ""}${l.listed_path === null ? "" : ` ${l.listed_path}`}${l.candidates.length === 0 ? "" : ` ${l.candidates.join(",")}`}`,
	);
}

const PROBLEMS = [
	".shipfr/issues/ATL-42-add-email-sign-in.md:__ docs/plan.md unresolved missing",
	"docs/index.md:7 docs/gone.md unresolved missing",
	"docs/index.md:7 docs/ADR/0001-sessions.md unresolved case_mismatch docs/adr/0001-sessions.md",
	"docs/index.md:8 guide ambiguous  docs/guide.md,docs/old/guide.md",
	"docs/index.md:8 decision-9 unresolved no_record",
];

describe("broken and ambiguous links (SHIP-330.3)", () => {
	it("are warnings on doc show and issue show, and the project report, by file and line", async () => {
		const m = machine();
		const root = await atlas(m);
		const before = snapshot(root);

		const shown = data<DocShow>(await m.run(["doc", "show", "docs/index.md", "--json"], root));
		const warnings = shown.document.diagnostics
			.filter((d) => d.code.startsWith("link."))
			.map((d) => ({ ...d, details: d.details as LinkDiagnosticDetails | undefined }));
		expect(warnings.map((d) => [d.code, d.line, d.details?.reason ?? null])).toStrictEqual([
			["link.document_unresolved", 7, "missing"],
			["link.document_unresolved", 7, "case_mismatch"],
			["link.document_ambiguous", 8, null],
			["link.document_unresolved", 8, "no_record"],
		]);
		expect(warnings[2]?.details?.candidates).toStrictEqual(["docs/guide.md", "docs/old/guide.md"]);
		const human = await m.run(["doc", "show", "docs/index.md"], root);
		expect(human.stdout).toContain("Problems");
		expect(human.stdout).toMatch(
			/warning\s+line 8\s+The link \[\[guide\]\] names more than one document: docs\/guide\.md, docs\/old\/guide\.md\./,
		);

		const issue = data<IssueShow>(await m.run(["issue", "show", "ATL-42", "--json"], root));
		const broken = issue.issue.diagnostics.filter((d) => d.code === "link.document_unresolved");
		expect(broken).toHaveLength(1);
		expect(broken[0]?.details).toStrictEqual({
			target: "docs/plan.md",
			form: "relative",
			reason: "missing",
			listed_path: null,
			candidates: [],
		});
		const line = broken[0]?.line as number;
		expect(line).toBeGreaterThan(1);
		const problems = PROBLEMS.map((row) => row.replace("__", String(line)));

		const report = data<DocLinks>(await m.run(["doc", "links", "--problems", "--json"], root));
		expect(rows(report)).toStrictEqual(problems);
		expect(report.checked).toStrictEqual({
			documents: 5,
			issues: 5,
			links: 7,
			unresolved: 4,
			ambiguous: 1,
		});
		const all = data<DocLinks>(await m.run(["doc", "links", "--json"], root));
		expect(
			all.links.filter((l) => l.state === "resolved").map((l) => `${l.file} ${l.path}`),
		).toStrictEqual([
			".shipfr/issues/ATL-42-add-email-sign-in.md docs/spec.md",
			"docs/index.md docs/spec.md",
		]);
		const table = await m.run(["doc", "links", "--problems"], root);
		expect(table.code).toBe(0);
		expect(table.stdout).toMatch(/docs\/index\.md:7\s+docs\/gone\.md\s+no such document/);
		expect(table.stdout).toContain("7 links in 5 documents and 5 issues: 4 broken, 1 ambiguous.");

		expect(snapshot(root)).toStrictEqual(before);

		// Fixed outside ShipFR: the next answer is current, from the files, with no rebuild.
		writeFileSync(join(root, "docs", "gone.md"), "# Back\n");
		const after = data<DocLinks>(await m.run(["doc", "links", "--problems", "--json"], root));
		expect(rows(after)).toStrictEqual(problems.filter((row) => !row.includes("docs/gone.md")));
		rmSync(join(root, "docs", "gone.md"));

		// No index: the same answer, and the read makes none.
		const index = join(m.data, "index.sqlite");
		rmSync(index, { force: true });
		expect(
			rows(data<DocLinks>(await m.run(["doc", "links", "--problems", "--json"], root))),
		).toStrictEqual(problems);
		expect(existsSync(index)).toBe(false);
		expect((await m.run(["index", "rebuild"], root)).code).toBe(0);
		expect(
			rows(data<DocLinks>(await m.run(["doc", "links", "--problems", "--json"], root))),
		).toStrictEqual(problems);

		// The same report through the service, over MCP, and over HTTP with the token and from the app's page.
		const service = await startService(m);
		const record = serviceFiles(m).read();
		if (record === null) throw new Error("no service record");
		const viaService = JSON.parse(
			shipfr(["doc", "links", "--problems", "--json"], root, m).stdout,
		) as Envelope<DocLinks>;
		if (!viaService.ok) throw new Error(JSON.stringify(viaService.error));
		expect(rows(viaService.data)).toStrictEqual(problems);
		const mcp = (await mcpCall(m, root, "doc_links", {})) as {
			structuredContent: Envelope<DocLinks>;
		};
		if (!mcp.structuredContent.ok) throw new Error(JSON.stringify(mcp.structuredContent.error));
		expect(mcp.structuredContent.command).toBe("doc.links");
		expect(rows(mcp.structuredContent.data)).toStrictEqual(problems);
		// Paged like the other list tools (SHIP-330.8): a page at a time, the cursor leading on, the same rows in all.
		const paged: string[] = [];
		let cursor: string | null | undefined;
		do {
			const page = (await mcpCall(m, root, "doc_links", {
				limit: 2,
				...(cursor === undefined || cursor === null ? {} : { cursor }),
			})) as { structuredContent: Envelope<DocLinks> };
			if (!page.structuredContent.ok) throw new Error(JSON.stringify(page.structuredContent.error));
			expect(page.structuredContent.data.links.length).toBeLessThanOrEqual(2);
			expect(page.structuredContent.data.total).toBe(problems.length);
			paged.push(...rows(page.structuredContent.data));
			cursor = page.structuredContent.data.next_cursor;
		} while (cursor !== null);
		expect(paged).toStrictEqual(problems);
		const post = async (headers: Record<string, string>): Promise<Outcome<DocLinks>> => {
			const response = await fetch(`${service.address}/v1/listDocLinks`, {
				method: "POST",
				headers: { connection: "close", "content-type": "application/json", ...headers },
				body: JSON.stringify({ scope: { cwd: root }, problems: true }),
			});
			return (await response.json()) as Outcome<DocLinks>;
		};
		for (const headers of [
			{ authorization: `Bearer ${record.token}` },
			{ origin: service.address, "sec-fetch-site": "same-origin" },
		]) {
			const outcome = await post(headers);
			if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
			expect(rows(outcome.value)).toStrictEqual(problems);
		}
	});
});
