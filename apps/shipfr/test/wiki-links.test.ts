import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DocShow, Envelope } from "@shipfr/contracts";
import { INDEX_SCHEMA_VERSION } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { machine, type Run, revisionIn, success } from "./harness.ts";
import { shipfr, startService } from "./service-harness.ts";
import { mcpCall } from "./web-harness.ts";

// SHIP-330.2, ADR 0027: wiki links count as backlinks in every client: `[[record ID]]`, `[[path]]` and `[[name]]`,
// with `#section` and `|label`, never in code or after an escape, resolved when read, with and without an index.

function data<T>(run: Run): T {
	return success<T>(run).data;
}

describe("wiki links as backlinks", () => {
	it("are listed by every client, resolved when read, current after an outside edit, and without an index", async () => {
		const m = machine();
		const atlas = m.project("atlas");
		const docs = join(atlas, "docs");
		mkdirSync(join(docs, "decisions"), { recursive: true });
		writeFileSync(
			join(docs, "decisions", "decision-3-sessions.md"),
			"---\nid: decision-3\ntitle: Sessions\nstatus: accepted\n---\n\n# Sessions\n",
		);
		writeFileSync(join(docs, "releasing.md"), "# Releasing\r\n\r\n## Tags\r\n");
		writeFileSync(join(docs, "Café Notes.md"), "# Café notes\n");
		writeFileSync(
			join(docs, "index.md"),
			"# Atlas docs\r\n\r\nPer [[decision-3]], tag as [[Releasing#Tags|the tags say]].\r\n",
		);
		writeFileSync(
			join(docs, "code.md"),
			"# Code\n\n`[[releasing]]`\n\n```md\n[[releasing]]\n```\n\n\\[[releasing]] and [[café notes]]\n",
		);
		expect((await m.run(["project", "add"], atlas)).code).toBe(0);
		expect((await m.run(["doc", "mount", "docs"], atlas)).code).toBe(0);
		const bodyFile = join(m.home, "body.md");
		writeFileSync(bodyFile, "Ship by [[docs/releasing.md]].\n");
		const read = await revisionIn(m, "issue", "ATL-43", atlas);
		const edit = ["issue", "edit", "ATL-43", "--body-file", bodyFile, "--expected-revision", read];
		expect((await m.run(edit, atlas)).code).toBe(0);
		await m.run(["search", "releasing"], atlas);
		const show = async (path: string): Promise<DocShow> =>
			data<DocShow>(await m.run(["doc", "show", path, "--json"], atlas));
		const from = async (path: string): Promise<[string[], (string | null)[]]> => {
			const shown = await show(path);
			return [shown.linked_documents.map((d) => d.path), shown.linked_issues.map((i) => i.id)];
		};

		expect(await from("docs/releasing.md")).toStrictEqual([["docs/index.md"], ["ATL-43"]]);
		expect(await from("docs/decisions/decision-3-sessions.md")).toStrictEqual([
			["docs/index.md"],
			[],
		]);
		expect(await from("docs/Café Notes.md")).toStrictEqual([["docs/code.md"], []]);
		const human = await m.run(["doc", "show", "docs/releasing.md"], atlas);
		expect(human.stdout).toContain("Linked from    docs/index.md  Atlas docs\n");

		// A second "releasing" makes the name ambiguous: the name link names neither, the path still names one.
		mkdirSync(join(docs, "old"));
		writeFileSync(join(docs, "old", "releasing.md"), "# Releasing, before\n");
		expect(await from("docs/releasing.md")).toStrictEqual([[], ["ATL-43"]]);
		rmSync(join(docs, "old"), { recursive: true });
		expect(await from("docs/releasing.md")).toStrictEqual([["docs/index.md"], ["ATL-43"]]);

		// No index, and an index built before wiki links (schema 8): the same answer from the files. Lines are the
		// file's, frontmatter counted (schema 10).
		const index = join(m.data, "index.sqlite");
		rmSync(index);
		const without = await show("docs/releasing.md");
		expect(existsSync(index)).toBe(false);
		expect((await m.run(["search", "releasing"], atlas)).code).toBe(0);
		const db = new DatabaseSync(index);
		db.exec("PRAGMA user_version = 8;");
		db.close();
		expect(await show("docs/releasing.md")).toStrictEqual(without);
		expect((await m.run(["search", "releasing", "--json"], atlas)).code).toBe(0);
		const check = new DatabaseSync(index, { readOnly: true });
		expect(check.prepare("PRAGMA user_version").get()).toMatchObject({
			user_version: INDEX_SCHEMA_VERSION,
		});
		expect(
			check
				.prepare("SELECT path, line FROM links WHERE kind = 'wiki' ORDER BY path")
				.all()
				.map((row) => ({ ...row })),
		).toStrictEqual([
			{ path: "Releasing", line: 3 },
			{ path: "café notes".normalize("NFC"), line: 9 },
			{ path: "decision-3", line: 3 },
			{ path: "docs/releasing.md", line: 10 },
		]);
		check.close();

		await startService(m);
		const viaService = JSON.parse(
			shipfr(["doc", "show", "docs/releasing.md", "--json"], atlas, m).stdout,
		) as Envelope<DocShow>;
		expect(viaService).toMatchObject({
			ok: true,
			data: { linked_documents: without.linked_documents, linked_issues: without.linked_issues },
		});
		const viaMcp = (await mcpCall(m, atlas, "doc_show", { path: "docs/releasing.md" })) as {
			structuredContent: Envelope<DocShow>;
		};
		expect(viaMcp.structuredContent).toMatchObject({
			ok: true,
			data: { linked_documents: without.linked_documents, linked_issues: without.linked_issues },
		});
	});
});
