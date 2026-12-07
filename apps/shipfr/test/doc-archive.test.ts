import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DocList, DocShow, DocWriteResult, Envelope, SearchResult } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { machine, success } from "./harness.ts";
import { startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-330.5, ADR 0027: archiving a document writes only its `archived_at`, the file staying where it is; doc list
// hides it unless asked, and search, through the index on disk, marks it and ranks it after active hits.

type M = ReturnType<typeof machine>;

const RUNBOOK = "---\ntitle: Recovery runbook\nowner: ada\n---\n\nRestore the backup.\r\n";

/** A project with three documents about recovery, one without frontmatter, under a `docs` mount. */
async function atlas(m: M): Promise<string> {
	const root = m.project("atlas");
	expect((await m.run(["project", "add"], root)).code).toBe(0);
	mkdirSync(join(root, "docs"));
	writeFileSync(join(root, "docs", "a-recovery.md"), RUNBOOK);
	writeFileSync(join(root, "docs", "b-recovery.md"), "# Recovery notes\n\nOlder steps.");
	writeFileSync(join(root, "docs", "c-recovery.md"), "# Recovery plan\n\nThe current plan.\n");
	expect((await m.run(["doc", "mount", "docs"], root)).code).toBe(0);
	return root;
}

const paths = (list: DocList): string[] => list.documents.map((document) => document.path);

const documentHits = (result: SearchResult): [string, string | null][] =>
	result.hits.flatMap((hit) => (hit.kind === "document" ? [[hit.path, hit.archived_at]] : []));

describe("archiving a document", () => {
	it("from the CLI writes only archived_at, hides it from doc list, and search ranks it last and marks it", async () => {
		const m = machine();
		const root = await atlas(m);
		const runbook = join(root, "docs", "a-recovery.md");
		const notes = join(root, "docs", "b-recovery.md");

		// All three match in their titles, one band; their order there is the index's (links, then bm25).
		const before = documentHits(
			success<SearchResult>(await m.run(["search", "recovery", "--json"], root)).data,
		);
		expect(before.map(([, at]) => at)).toStrictEqual([null, null, null]);
		// The shortest, b, is first: archiving it must move it, so the order below is the archive's doing.
		expect(before[0]?.[0]).toBe("docs/b-recovery.md");
		/** The order before, the archived ones moved after the rest, each keeping its place among its own. */
		const ranked = (archived: readonly string[], day: string): [string, string | null][] => [
			...before.filter(([path]) => !archived.includes(path)),
			...before
				.filter(([path]) => archived.includes(path))
				.map(([path]): [string, string] => [path, day]),
		];

		const archived = success<DocWriteResult>(
			await m.run(["doc", "archive", "docs/a-recovery.md", "--json"], root),
		);
		expect(archived.command).toBe("doc.archive");
		const day = archived.data.document.archived_at;
		expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(readFileSync(runbook, "utf8")).toBe(
			RUNBOOK.replace("owner: ada\n", `owner: ada\narchived_at: "${day}"\n`),
		);
		// No frontmatter and no final newline: a new block, every other byte kept.
		expect((await m.run(["doc", "archive", "docs/b-recovery.md"], root)).code).toBe(0);
		expect(readFileSync(notes, "utf8")).toBe(
			`---\narchived_at: "${day}"\n---\n# Recovery notes\n\nOlder steps.`,
		);
		expect(existsSync(runbook) && existsSync(notes)).toBe(true);

		const listed = success<DocList>(await m.run(["doc", "list", "--json"], root));
		expect(paths(listed.data)).toStrictEqual(["docs/c-recovery.md"]);
		expect(listed.data).toMatchObject({ total: 1, archived_left_out: 2 });
		const human = await m.run(["doc", "list"], root);
		expect(human.stdout).toContain("2 archived documents not shown; --archived lists them.");
		const all = success<DocList>(await m.run(["doc", "list", "--archived", "--json"], root));
		expect(paths(all.data)).toStrictEqual([
			"docs/a-recovery.md",
			"docs/b-recovery.md",
			"docs/c-recovery.md",
		]);
		expect((await m.run(["doc", "list", "--archived"], root)).stdout).toMatch(
			/PATH\s+OWNER\s+ARCHIVED\s+TITLE/,
		);

		// Search, through index.sqlite, puts the archived documents after the active one and marks them.
		const after = success<SearchResult>(await m.run(["search", "recovery", "--json"], root));
		expect(documentHits(after.data)).toStrictEqual(
			ranked(["docs/a-recovery.md", "docs/b-recovery.md"], day ?? ""),
		);
		expect(after.data.hits.every((hit) => !hit.archived)).toBe(true);
		const text = await m.run(["search", "recovery"], root);
		expect(text.stdout).toMatch(
			new RegExp(`^docs/a-recovery\\.md {2}Recovery runbook.* {2}archived ${day}$`, "m"),
		);
		expect(text.stdout).not.toMatch(/^docs\/c-recovery\.md .*archived/m);

		// Archived, it still shows and takes writes; archiving again changes nothing; unarchiving clears it in place.
		expect((await m.run(["doc", "show", "docs/a-recovery.md"], root)).stdout).toMatch(
			new RegExp(`Archived\\s+${day}\\n`),
		);
		const again = success<DocWriteResult>(
			await m.run(["doc", "archive", "docs/a-recovery.md", "--json"], root),
		);
		expect(again.data.change).toBe("unchanged");
		const restored = success<DocWriteResult>(
			await m.run(["doc", "unarchive", "docs/a-recovery.md", "--json"], root),
		);
		expect(restored.command).toBe("doc.unarchive");
		expect(restored.data.document.archived_at).toBeNull();
		expect(readFileSync(runbook, "utf8")).toBe(
			RUNBOOK.replace("owner: ada\n", "owner: ada\narchived_at: null\n"),
		);
		const back = success<SearchResult>(await m.run(["search", "recovery", "--json"], root));
		expect(documentHits(back.data)).toStrictEqual(ranked(["docs/b-recovery.md"], day ?? ""));
	});

	it("over MCP takes archived on doc_update and doc_list, with the revision required", async () => {
		const m = machine();
		const root = await atlas(m);
		await startService(m);
		const shown = (await mcpCall(m, root, "doc_show", { path: "docs/c-recovery.md" })) as {
			structuredContent: Envelope<DocShow>;
		};
		if (!shown.structuredContent.ok) throw new Error(JSON.stringify(shown));
		const updated = (await mcpCall(m, root, "doc_update", {
			path: "docs/c-recovery.md",
			expected_revision: shown.structuredContent.data.document.revision,
			archived: true,
		})) as { structuredContent: Envelope<DocWriteResult> };
		if (!updated.structuredContent.ok) throw new Error(JSON.stringify(updated));
		expect(readFileSync(join(root, "docs", "c-recovery.md"), "utf8")).toMatch(
			/^---\narchived_at: "\d{4}-\d{2}-\d{2}"\n---\n# Recovery plan\n\nThe current plan\.\n$/,
		);

		const list = async (args: Record<string, unknown>): Promise<DocList> => {
			const answer = (await mcpCall(m, root, "doc_list", args)) as {
				structuredContent: Envelope<DocList>;
			};
			if (!answer.structuredContent.ok) throw new Error(JSON.stringify(answer));
			return answer.structuredContent.data;
		};
		expect(paths(await list({}))).toStrictEqual(["docs/a-recovery.md", "docs/b-recovery.md"]);
		expect((await list({})).archived_left_out).toBe(1);
		expect(paths(await list({ archived: true }))).toHaveLength(3);

		// Unarchiving with the revision from before the archive is refused, and the file keeps its bytes.
		const archived = readFileSync(join(root, "docs", "c-recovery.md"), "utf8");
		const stale = (await mcpCall(m, root, "doc_update", {
			path: "docs/c-recovery.md",
			expected_revision: shown.structuredContent.data.document.revision,
			archived: false,
		})) as { structuredContent: Envelope<DocWriteResult> };
		if (stale.structuredContent.ok) throw new Error(JSON.stringify(stale));
		expect(stale.structuredContent.error.code).toBe("conflict.stale_revision");
		expect(readFileSync(join(root, "docs", "c-recovery.md"), "utf8")).toBe(archived);
	});
});
