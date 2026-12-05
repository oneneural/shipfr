import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewIssueFile, WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0021, SHIP-300.4: comment files in .shipfr/comments/, one per comment.

const NAME = "ATL-1-c1.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-0000000000c1", quote: true },
		{ key: "id", value: "ATL-1-c1", quote: true },
		{ key: "actor", value: "dana", quote: true },
		{ key: "via", value: "cli", quote: true },
	],
	body: "Looks good.\n",
};
const CREATED =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000c1"\nid: "ATL-1-c1"\nactor: "dana"\nvia: "cli"\n---\nLooks good.\n';

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "comments");

describe("comment files on disk", () => {
	it("creates a comment file from given bytes, as an import writes it (SHIP-293.6), and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		const bytes = new TextEncoder().encode(CREATED);
		const plans: WritePlan[] = [];
		expect(
			await store.createCommentFile(
				root,
				NAME,
				{ bytes },
				{
					begin: async (plan) => {
						plans.push(plan);
					},
				},
			),
		).toStrictEqual({ kind: "created", revision: revisionOf(bytes) });
		expect(plans).toMatchObject([{ file: NAME, newRevision: revisionOf(bytes) }]);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		expect(
			await store.createCommentFile(root, NAME, {
				bytes: new TextEncoder().encode("---\n---\nTheirs.\n"),
			}),
		).toStrictEqual({ kind: "exists" });
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});

	it("creates the folder and the file, journaled first, lists, stamps and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listCommentFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect(await store.stampCommentFiles(root)).toStrictEqual({ kind: "read", files: [] });
		const plans: WritePlan[] = [];
		expect(
			await store.createCommentFile(root, NAME, FILE, {
				begin: async (plan) => {
					plans.push(plan);
				},
			}),
		).toStrictEqual({ kind: "created", revision: revisionOf(new TextEncoder().encode(CREATED)) });
		expect(plans).toMatchObject([
			{ file: NAME, edited: ["schema_version", "uid", "id", "actor", "via"] },
		]);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		// A second writer that picked the same name gets `exists`; the first comment stays as it was.
		expect(await store.createCommentFile(root, NAME, { ...FILE, body: "Theirs.\n" })).toStrictEqual(
			{
				kind: "exists",
			},
		);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		writeFileSync(join(folder(root), `.${NAME}.swp`), "x");
		writeFileSync(join(folder(root), "notes.txt"), "x");
		expect(await store.listCommentFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		const stamped = await store.stampCommentFiles(root);
		expect(stamped).toMatchObject({ kind: "read", files: [{ name: NAME }] });
		expect(await store.readCommentFile(root, NAME)).toMatchObject({
			kind: "read",
			source: { ok: true, data: { id: "ATL-1-c1" }, body: "Looks good.\n" },
		});
		expect(await store.readCommentFile(root, "ATL-1-c2.md")).toStrictEqual({ kind: "missing" });
		expect(await store.readCommentFile(root, "../project.md")).toMatchObject({
			kind: "unreadable",
		});
	});

	it("doesn't follow a symbolic link", async () => {
		const root = project();
		mkdirSync(folder(root));
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), NAME));
		expect(await createFileContentStore().readCommentFile(root, NAME)).toMatchObject({
			kind: "unreadable",
			message: expect.stringContaining("symbolic link"),
		});
	});

	it("settles an interrupted write by removing its temporary files", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createCommentFile(root, NAME, FILE);
		const temp = `.${NAME}.123.0000abcd.tmp`;
		writeFileSync(join(folder(root), temp), "partial");
		await store.settleCommentWrite(root, { file: NAME, temps: [temp] }, "back");
		expect(existsSync(join(folder(root), temp))).toBe(false);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});
});
