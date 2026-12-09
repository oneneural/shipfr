import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DocShow, Envelope, IssueEdit, IssueShow } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, type Run, revisionIn, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-13.4, ADR 0010, decision-31: an issue links documents through its `documents` list, written like labels; the
// document lists the issues that link to it, derived from the index and the issue files, never written on it.

type M = ReturnType<typeof machine>;

const ISSUE = join(".shipfr", "issues", "ATL-42-add-email-sign-in.md");

/** Atlas, registered, with a mounted docs folder holding a spec, an ADR and a draft. */
async function atlasWithDocs(m: M): Promise<string> {
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs", "adr"), { recursive: true });
	mkdirSync(join(atlas, "docs", "drafts"));
	writeFileSync(join(atlas, "docs", "spec.md"), "# Sign-in spec\n\nEmail links.\n");
	writeFileSync(
		join(atlas, "docs", "adr", "0001-sessions.md"),
		"---\ntitle: Sessions\n---\nWhy.\n",
	);
	writeFileSync(join(atlas, "docs", "drafts", "wip.md"), "# Draft\n");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	expect((await m.run(["doc", "mount", "docs", "--exclude", "drafts"], atlas)).code).toBe(0);
	return atlas;
}

const issueText = (atlas: string): string => readFileSync(join(atlas, ISSUE), "utf8");

/** The data of a `--json` run that succeeded. */
function data<T>(run: Run): T {
	return success<T>(run).data;
}

describe("linking a document from the CLI", () => {
	it("writes only the documents lines, and both sides show the link", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const before = issueText(atlas);
		const docsBefore = snapshot(join(atlas, "docs"));

		const edit = data<IssueEdit>(
			await m.run(
				[
					"issue",
					"edit",
					"ATL-42",
					"--add-doc",
					"docs/spec.md",
					"--add-doc",
					"docs/adr/0001-sessions.md",
					"--json",
				],
				atlas,
			),
		);
		expect(edit.changes).toStrictEqual([
			{ field: "documents", previous: [], value: ["docs/spec.md", "docs/adr/0001-sessions.md"] },
		]);
		const added = issueText(atlas);
		expect(added).toBe(
			before.replace(
				'    cost_center: "eng-7"\n---',
				'    cost_center: "eng-7"\ndocuments: [docs/spec.md, docs/adr/0001-sessions.md]\n---',
			),
		);

		const shown = data<IssueShow>(await m.run(["issue", "show", "ATL-42", "--json"], atlas));
		expect(shown.documents).toStrictEqual([
			{ path: "docs/spec.md", resolved: true, mount: "docs", title: "Sign-in spec", reason: null },
			{
				path: "docs/adr/0001-sessions.md",
				resolved: true,
				mount: "docs",
				title: "Sessions",
				reason: null,
			},
		]);
		const human = await m.run(["issue", "show", "ATL-42"], atlas);
		expect(human.stdout).toContain("Documents  docs/spec.md  Sign-in spec\n");

		const doc = data<DocShow>(await m.run(["doc", "show", "docs/spec.md", "--json"], atlas));
		expect(doc.linked_issues).toStrictEqual([
			{
				uid: "019b3fa1-2ce8-7000-8000-000000000042",
				id: "ATL-42",
				title: "Add email sign-in",
				status: "todo",
				file: ".shipfr/issues/ATL-42-add-email-sign-in.md",
			},
		]);
		expect((await m.run(["doc", "show", "docs/spec.md"], atlas)).stdout).toContain(
			"Linked issues  ATL-42  Add email sign-in  (To Do)\n",
		);

		const removed = data<IssueEdit>(
			await m.run(["issue", "edit", "ATL-42", "--remove-doc", "docs/spec.md", "--json"], atlas),
		);
		expect(removed.changes[0]).toMatchObject({ value: ["docs/adr/0001-sessions.md"] });
		expect(issueText(atlas)).toBe(
			added.replace("[docs/spec.md, docs/adr/0001-sessions.md]", "[docs/adr/0001-sessions.md]"),
		);
		expect(
			data<DocShow>(await m.run(["doc", "show", "docs/spec.md", "--json"], atlas)).linked_issues,
		).toStrictEqual([]);
		await m.run(["issue", "edit", "ATL-42", "--clear", "documents"], atlas);
		expect(issueText(atlas)).toBe(
			added.replace("[docs/spec.md, docs/adr/0001-sessions.md]", "null"),
		);
		// The documents themselves never changed.
		expect(snapshot(join(atlas, "docs"))).toStrictEqual(docsBefore);
	});

	it("refuses a path that is not a document, exit 3 with the reason, writing nothing", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const before = issueText(atlas);
		const cases: readonly (readonly [string, string])[] = [
			["docs/drafts/wip.md", "excluded"],
			["docs/nope.md", "missing"],
			["README.md", "outside_mount"],
			["../secret.md", "path_form"],
		];
		for (const [path, reason] of cases) {
			const refused = await m.run(["issue", "edit", "ATL-42", "--add-doc", path, "--json"], atlas);
			expect(refused.code, path).toBe(3);
			expect(failed(refused).error, path).toMatchObject({
				code: "not_found.document",
				details: { path, reason },
			});
		}
		const human = await m.run(["issue", "edit", "ATL-42", "--add-doc", "docs/nope.md"], atlas);
		expect(human.stderr).toContain("shipfr doc list");
		expect(issueText(atlas)).toBe(before);
	});

	it("keeps an issue with a hand-written broken link usable, with a warning naming it", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		writeFileSync(
			join(atlas, ISSUE),
			issueText(atlas).replace("---\n\n## Goal", "documents:\n  - docs/gone.md\n---\n\n## Goal"),
		);
		const shown = await m.run(["issue", "show", "ATL-42", "--json"], atlas);
		expect(shown.code).toBe(0);
		const value = data<IssueShow>(shown);
		expect(value.issue.state).toBe("ok");
		expect(value.documents).toStrictEqual([
			{ path: "docs/gone.md", resolved: false, mount: null, title: null, reason: "missing" },
		]);
		expect(value.issue.diagnostics).toContainEqual(
			expect.objectContaining({ code: "link.document_unresolved", severity: "warning" }),
		);
		expect((await m.run(["issue", "show", "ATL-42"], atlas)).stdout).toContain(
			"docs/gone.md  (not a document: no such document)",
		);
		// Still writable, and the broken link can be removed.
		expect((await m.run(["issue", "edit", "ATL-42", "--status", "in_progress"], atlas)).code).toBe(
			0,
		);
		expect(
			(await m.run(["issue", "edit", "ATL-42", "--remove-doc", "docs/gone.md"], atlas)).code,
		).toBe(0);
		expect(issueText(atlas)).toContain("documents: null\n");
	});
});

describe("reverse links and the index", () => {
	it("survive deleting index.sqlite and rebuilding it; issue files, documents and claims are unchanged", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		await m.run(["issue", "edit", "ATL-42", "--add-doc", "docs/spec.md"], atlas);
		await m.run(["issue", "edit", "ATL-43", "--add-doc", "docs/spec.md"], atlas);
		await m.run(["issue", "claim", "ATL-42", "--actor", "ship-cl"], atlas);
		await m.run(["search", "sign-in"], atlas);
		const index = join(m.data, "index.sqlite");
		expect(existsSync(index)).toBe(true);
		const project = snapshot(atlas);
		const runtime = snapshot(join(m.data, "runtime.sqlite"));
		const linked = (): Promise<unknown> =>
			m
				.run(["doc", "show", "docs/spec.md", "--json"], atlas)
				.then((run) => data<DocShow>(run).linked_issues.map((issue) => issue.id));

		expect(await linked()).toStrictEqual(["ATL-42", "ATL-43"]);
		rmSync(index);
		expect(await linked()).toStrictEqual(["ATL-42", "ATL-43"]);
		// doc show is a read: it never makes the index again.
		expect(existsSync(index)).toBe(false);
		expect((await m.run(["index", "rebuild"], atlas)).code).toBe(0);
		expect(await linked()).toStrictEqual(["ATL-42", "ATL-43"]);

		expect(snapshot(atlas)).toStrictEqual(project);
		expect(snapshot(join(m.data, "runtime.sqlite"))).toStrictEqual(runtime);
	});
});

describe("every client", () => {
	it("links and shows the same through the service and over MCP", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		await startService(m);
		const viaService = JSON.parse(
			shipfr(["issue", "edit", "ATL-42", "--add-doc", "docs/spec.md", "--json"], atlas, m).stdout,
		) as Envelope<IssueEdit>;
		expect(viaService).toMatchObject({ ok: true, data: { changes: [{ field: "documents" }] } });

		const editMcp = (await mcpCall(m, atlas, "issue_edit", {
			ref: "ATL-43",
			expected_revision: data<IssueShow>(await m.run(["issue", "show", "ATL-43", "--json"], atlas))
				.issue.revision,
			add_documents: ["docs/spec.md", "docs/adr/0001-sessions.md"],
		})) as { structuredContent: Envelope<IssueEdit> };
		expect(editMcp.structuredContent).toMatchObject({
			ok: true,
			data: {
				changes: [{ field: "documents", value: ["docs/spec.md", "docs/adr/0001-sessions.md"] }],
			},
		});
		const refusedMcp = (await mcpCall(m, atlas, "issue_edit", {
			ref: "ATL-43",
			expected_revision: data<IssueShow>(await m.run(["issue", "show", "ATL-43", "--json"], atlas))
				.issue.revision,
			add_documents: ["docs/drafts/wip.md"],
		})) as { structuredContent: Envelope<IssueEdit> };
		expect(refusedMcp.structuredContent).toMatchObject({
			ok: false,
			error: { code: "not_found.document", details: { reason: "excluded" } },
		});

		const showMcp = (await mcpCall(m, atlas, "issue_show", { ref: "ATL-43" })) as {
			structuredContent: Envelope<IssueShow>;
		};
		expect(showMcp.structuredContent).toMatchObject({
			ok: true,
			data: {
				documents: [
					{ path: "docs/spec.md", resolved: true, title: "Sign-in spec" },
					{ path: "docs/adr/0001-sessions.md", resolved: true, title: "Sessions" },
				],
			},
		});
		const docMcp = (await mcpCall(m, atlas, "doc_show", { path: "docs/spec.md" })) as {
			structuredContent: Envelope<DocShow>;
		};
		if (!docMcp.structuredContent.ok) throw new Error(JSON.stringify(docMcp.structuredContent));
		expect(docMcp.structuredContent.data.linked_issues.map((issue) => issue.id)).toStrictEqual([
			"ATL-42",
			"ATL-43",
		]);
		const docService = JSON.parse(
			shipfr(["doc", "show", "docs/spec.md", "--json"], atlas, m).stdout,
		) as Envelope<DocShow>;
		const docInProcess = JSON.parse(
			(await m.run(["doc", "show", "docs/spec.md", "--json"], atlas)).stdout,
		) as Envelope<DocShow>;
		expect(docService).toStrictEqual(docInProcess);
	});
});

// SHIP-330.1, ADR 0027: a document also lists the documents and the issue bodies that link to it with a relative
// Markdown link, the same in-process, through the service and over MCP, current after an outside edit and without an
// index.
describe("documents and issue bodies that link a document", () => {
	it("are listed by every client, current after an outside edit, and without an index", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		writeFileSync(
			join(atlas, "docs", "index.md"),
			"# Atlas docs\n\nStart with [the spec](spec.md#scope), then [why](adr/0001-sessions.md).\n",
		);
		writeFileSync(join(atlas, "docs", "drafts", "linking.md"), "[spec](../spec.md)\n");
		const bodyFile = join(m.home, "body.md");
		writeFileSync(bodyFile, "Built from [the spec](docs/spec.md); not `[this](docs/index.md)`.\n");
		const read = await revisionIn(m, "issue", "ATL-43", atlas);
		const edit = ["issue", "edit", "ATL-43", "--body-file", bodyFile, "--expected-revision", read];
		expect((await m.run(edit, atlas)).code).toBe(0);
		await m.run(["issue", "edit", "ATL-42", "--add-doc", "docs/spec.md"], atlas);
		await m.run(["search", "spec"], atlas);
		const show = async (path: string): Promise<DocShow> =>
			data<DocShow>(await m.run(["doc", "show", path, "--json"], atlas));

		const spec = await show("docs/spec.md");
		expect(spec.linked_documents).toStrictEqual([
			{ path: "docs/index.md", mount: "docs", title: "Atlas docs" },
		]);
		expect(spec.linked_issues.map((issue) => issue.id)).toStrictEqual(["ATL-42", "ATL-43"]);
		expect((await show("docs/index.md")).linked_documents).toStrictEqual([]);

		// Edited outside ShipFR after the index was built: shown at once, with no rebuild.
		writeFileSync(
			join(atlas, "docs", "adr", "0001-sessions.md"),
			"---\ntitle: Sessions\n---\nWhy, after [the spec](../spec.md).\n",
		);
		expect((await show("docs/spec.md")).linked_documents.map((d) => d.path)).toStrictEqual([
			"docs/adr/0001-sessions.md",
			"docs/index.md",
		]);
		const human = await m.run(["doc", "show", "docs/spec.md"], atlas);
		expect(human.stdout).toContain(
			"Linked from    docs/adr/0001-sessions.md  Sessions\n               docs/index.md  Atlas docs\n",
		);

		// No index: the same answer from the files, and the read makes no index.
		const index = join(m.data, "index.sqlite");
		rmSync(index);
		const without = await show("docs/spec.md");
		expect(existsSync(index)).toBe(false);
		expect((await m.run(["index", "rebuild"], atlas)).code).toBe(0);
		expect(await show("docs/spec.md")).toStrictEqual(without);

		await startService(m);
		const viaService = JSON.parse(
			shipfr(["doc", "show", "docs/spec.md", "--json"], atlas, m).stdout,
		) as Envelope<DocShow>;
		expect(viaService).toMatchObject({
			ok: true,
			data: { linked_documents: without.linked_documents },
		});
		const viaMcp = (await mcpCall(m, atlas, "doc_show", { path: "docs/spec.md" })) as {
			structuredContent: Envelope<DocShow>;
		};
		expect(viaMcp.structuredContent).toMatchObject({
			ok: true,
			data: {
				linked_documents: without.linked_documents,
				linked_issues: without.linked_issues,
			},
		});
	});
});
