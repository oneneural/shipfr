import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewIssueFile, WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0028, SHIP-331.1: Git link files in .shipfr/git-links/, one per record.

const NAME = "ATL-1-g1.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-0000000000d1", quote: true },
		{ key: "id", value: "ATL-1-g1", quote: true },
		{ key: "kind", value: "branch" },
		{ key: "branch", value: "atl-1", quote: true },
		{ key: "paths", value: ["src/a.ts", "src/b.ts"] },
		{ key: "removed", value: true },
		{ key: "source", value: "told" },
	],
	body: "",
};
const CREATED =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000d1"\nid: "ATL-1-g1"\nkind: branch\nbranch: "atl-1"\npaths:\n  - src/a.ts\n  - src/b.ts\nremoved: true\nsource: told\n---\n';

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "git-links");

describe("Git link files on disk", () => {
	it("creates the folder and the file, journaled first, lists and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listGitLinkFiles(root)).toStrictEqual({ kind: "read", names: [] });
		const plans: WritePlan[] = [];
		expect(
			await store.createGitLinkFile(root, NAME, FILE, {
				begin: async (plan) => {
					plans.push(plan);
				},
			}),
		).toStrictEqual({ kind: "created", revision: revisionOf(new TextEncoder().encode(CREATED)) });
		expect(plans).toMatchObject([{ file: NAME }]);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		// A second writer that picked the same name gets `exists`; the first record stays as it was.
		expect(await store.createGitLinkFile(root, NAME, { ...FILE, body: "Theirs.\n" })).toStrictEqual(
			{
				kind: "exists",
			},
		);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		writeFileSync(join(folder(root), `.${NAME}.swp`), "x");
		writeFileSync(join(folder(root), "notes.txt"), "x");
		expect(await store.listGitLinkFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		expect(await store.readGitLinkFile(root, NAME)).toMatchObject({
			kind: "read",
			source: {
				ok: true,
				data: { id: "ATL-1-g1", removed: true, paths: ["src/a.ts", "src/b.ts"] },
			},
		});
		expect(await store.readGitLinkFile(root, "ATL-1-g2.md")).toStrictEqual({ kind: "missing" });
		expect(await store.readGitLinkFile(root, "../project.md")).toMatchObject({
			kind: "unreadable",
		});
	});

	it("settles a stopped write's temporary files back and forward", async () => {
		const root = project();
		const store = createFileContentStore();
		mkdirSync(folder(root));
		writeFileSync(join(folder(root), ".ATL-1-g1.md.1.tmp"), "partial");
		await store.settleGitLinkWrite(root, { file: NAME, temps: [".ATL-1-g1.md.1.tmp"] }, "back");
		expect(await store.listGitLinkFiles(root)).toStrictEqual({ kind: "read", names: [] });
	});
});
