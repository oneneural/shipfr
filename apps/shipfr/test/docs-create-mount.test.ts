import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DocMountResult, Envelope, IssueCreate, IssueShow } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { failed, machine, snapshot, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-305.1: an agent links a spec while creating an issue (`issue create --add-doc`, MCP `issue_create` with
// `documents`), mounts and unmounts a docs folder over MCP as the CLI does, and the last unmount leaves the
// descriptor as if docs were never mounted.

type M = ReturnType<typeof machine>;
type Mcp<T> = { structuredContent: Envelope<T>; isError?: boolean };

const DESCRIPTOR = join(".shipfr", "project.md");

/** Atlas, registered, with a docs folder holding a spec and a draft; mounted unless `mount` is false. */
async function atlasWithDocs(m: M, mount = true): Promise<string> {
	const atlas = m.project("atlas");
	mkdirSync(join(atlas, "docs", "drafts"), { recursive: true });
	writeFileSync(join(atlas, "docs", "spec.md"), "# Sign-in spec\n\nEmail links.\n");
	writeFileSync(join(atlas, "docs", "drafts", "wip.md"), "# Draft\n");
	expect((await m.run(["project", "add"], atlas)).code).toBe(0);
	if (mount) {
		expect((await m.run(["doc", "mount", "docs", "--exclude", "drafts"], atlas)).code).toBe(0);
	}
	return atlas;
}

const issues = (atlas: string): string[] => readdirSync(join(atlas, ".shipfr", "issues")).sort();
const descriptor = (atlas: string): string => readFileSync(join(atlas, DESCRIPTOR), "utf8");

describe("linking documents when creating an issue", () => {
	it("from the CLI in a project folder: --add-doc links each one, and a refusal creates nothing", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		const before = issues(atlas);

		const created = success<IssueCreate>(
			await m.run(
				["issue", "create", "--title", "Write the spec", "--add-doc", "docs/spec.md", "--json"],
				join(atlas, "docs"),
			),
		).data;
		expect(created.issue.documents).toStrictEqual(["docs/spec.md"]);
		const id = created.issue.id ?? "";
		expect(id).toMatch(/^ATL-\d+$/);
		const name = `${id}-write-the-spec.md`;
		expect(readFileSync(join(atlas, ".shipfr", "issues", name), "utf8")).toContain(
			"\ndocuments:\n  - docs/spec.md\n---\n",
		);
		const shown = success<IssueShow>(await m.run(["issue", "show", id, "--json"], atlas)).data;
		expect(shown.documents).toStrictEqual([
			{ path: "docs/spec.md", resolved: true, mount: "docs", title: "Sign-in spec", reason: null },
		]);

		const after = issues(atlas);
		for (const [path, reason] of [
			["docs/drafts/wip.md", "excluded"],
			["docs/nope.md", "missing"],
			["README.md", "outside_mount"],
		] as const) {
			const refused = await m.run(
				[
					"issue",
					"create",
					"--title",
					"Nope",
					"--add-doc",
					"docs/spec.md",
					"--add-doc",
					path,
					"--json",
				],
				atlas,
			);
			expect(refused.code, path).toBe(3);
			expect(failed(refused).error, path).toMatchObject({
				code: "not_found.document",
				details: { path, reason },
			});
		}
		const human = await m.run(
			["issue", "create", "--title", "Nope", "--add-doc", "docs/nope.md"],
			atlas,
		);
		expect(human.code).toBe(3);
		expect(human.stderr).toContain("shipfr doc list");
		expect(issues(atlas)).toStrictEqual(after);
		expect(after).toStrictEqual([...before, name].sort());
	});

	it("through the service and over MCP's issue_create, with the same refusal as issue_edit", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		await startService(m);
		const viaService = JSON.parse(
			shipfr(
				["issue", "create", "--title", "Via service", "--add-doc", "docs/spec.md", "--json"],
				atlas,
				m,
			).stdout,
		) as Envelope<IssueCreate>;
		expect(viaService).toMatchObject({
			ok: true,
			data: { issue: { documents: ["docs/spec.md"] } },
		});

		const created = (await mcpCall(m, atlas, "issue_create", {
			title: "Via MCP",
			documents: ["docs/spec.md"],
		})) as Mcp<IssueCreate>;
		expect(created.structuredContent).toMatchObject({
			ok: true,
			data: { issue: { title: "Via MCP", documents: ["docs/spec.md"] } },
		});

		const before = issues(atlas);
		const refused = (await mcpCall(m, atlas, "issue_create", {
			title: "Refused",
			documents: ["docs/drafts/wip.md"],
		})) as Mcp<IssueCreate>;
		expect(refused.isError).toBe(true);
		const edited = (await mcpCall(m, atlas, "issue_edit", {
			ref: "ATL-42",
			expected_revision: success<IssueShow>(
				await m.run(["issue", "show", "ATL-42", "--json"], atlas),
			).data.issue.revision,
			add_documents: ["docs/drafts/wip.md"],
		})) as Mcp<unknown>;
		if (refused.structuredContent.ok || edited.structuredContent.ok) throw new Error("not refused");
		expect(refused.structuredContent.error).toStrictEqual(edited.structuredContent.error);
		expect(refused.structuredContent.error).toMatchObject({
			code: "not_found.document",
			details: { reason: "excluded" },
		});
		expect(issues(atlas)).toStrictEqual(before);
	});
});

describe("mounting documentation over MCP", () => {
	it("doc_mount and doc_unmount write what the CLI writes, and the last unmount gives back the descriptor", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m, false);
		await startService(m);
		const original = descriptor(atlas);
		const docsBefore = snapshot(join(atlas, "docs"));

		const mounted = (await mcpCall(m, atlas, "doc_mount", {
			path: "docs",
			exclude: ["drafts"],
		})) as Mcp<DocMountResult>;
		if (!mounted.structuredContent.ok) throw new Error(JSON.stringify(mounted));
		expect(mounted.structuredContent.command).toBe("doc.mount");
		expect(mounted.structuredContent.data).toMatchObject({
			change: "mounted",
			mount: { key: "docs", path: "docs", exclude: ["drafts"], landing: null },
		});
		const viaMcp = descriptor(atlas);
		expect(viaMcp).toBe(
			original.replace(
				/\n---\n/,
				"\ndocumentation:\n  - key: docs\n    path: docs\n    exclude:\n      - drafts\n---\n",
			),
		);

		const unmounted = (await mcpCall(m, atlas, "doc_unmount", {
			key: "docs",
			expected_revision: mounted.structuredContent.data.revision,
		})) as Mcp<DocMountResult>;
		if (!unmounted.structuredContent.ok) throw new Error(JSON.stringify(unmounted));
		expect(unmounted.structuredContent.data.change).toBe("unmounted");
		expect(descriptor(atlas)).toBe(original);

		// The CLI writes the same bytes for the same mount.
		expect(shipfr(["doc", "mount", "docs", "--exclude", "drafts"], atlas, m).code).toBe(0);
		expect(descriptor(atlas)).toBe(viaMcp);
		expect(shipfr(["doc", "unmount", "docs"], atlas, m).code).toBe(0);
		expect(descriptor(atlas)).toBe(original);
		expect(snapshot(join(atlas, "docs"))).toStrictEqual(docsBefore);
	});

	it("refuses what the CLI refuses, with the same error, writing nothing", async () => {
		const m = machine();
		const atlas = await atlasWithDocs(m);
		await startService(m);
		const stale = "sha256:000000000000";
		const cases: readonly [string, Record<string, unknown>, readonly string[]][] = [
			["doc_mount", { path: "nope" }, ["doc", "mount", "nope"]],
			["doc_mount", { path: ".shipfr" }, ["doc", "mount", ".shipfr"]],
			["doc_mount", { path: "../up" }, ["doc", "mount", "../up"]],
			["doc_mount", { path: "docs/drafts" }, ["doc", "mount", "docs/drafts"]],
			[
				"doc_mount",
				{ path: "README.md", key: "Bad!" },
				["doc", "mount", "README.md", "--key", "Bad!"],
			],
			[
				"doc_mount",
				{ path: "README.md", expected_revision: stale },
				["doc", "mount", "README.md", "--expected-revision", stale],
			],
			["doc_unmount", { key: "nope" }, ["doc", "unmount", "nope"]],
			[
				"doc_unmount",
				{ key: "docs", expected_revision: stale },
				["doc", "unmount", "docs", "--expected-revision", stale],
			],
		];
		const before = descriptor(atlas);
		for (const [tool, args, cli] of cases) {
			const viaMcp = (await mcpCall(m, atlas, tool, args)) as Mcp<DocMountResult>;
			const viaCli = JSON.parse(
				shipfr([...cli, "--json"], atlas, m).stdout,
			) as Envelope<DocMountResult>;
			if (viaMcp.structuredContent.ok || viaCli.ok) throw new Error(`${tool} was not refused`);
			expect(viaMcp.isError, tool).toBe(true);
			// The same error, but where core gave no hint the CLI names the code's next step (ADR 0034) and MCP gives none.
			const fromMcp = viaMcp.structuredContent.error;
			expect(fromMcp, JSON.stringify(args)).toStrictEqual({
				...viaCli.error,
				hint: fromMcp.hint === null ? null : viaCli.error.hint,
			});
			expect(viaCli.error.hint, JSON.stringify(args)).toEqual(expect.any(String));
		}
		expect(descriptor(atlas)).toBe(before);
	});
});
