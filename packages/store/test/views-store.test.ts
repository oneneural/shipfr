import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewIssueFile } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0031: saved view files in .shipfr/views/, written as epic files are, and removed one file at a time.

const NAME = "view-1-open-bugs.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-0000000000f1", quote: true },
		{ key: "id", value: "view-1", quote: true },
		{ key: "name", value: "Open bugs", quote: true },
		{ key: "query", value: { status: ["todo"], type: ["bug"] }, flowLists: true },
	],
	body: "",
};
const CREATED =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000f1"\nid: "view-1"\nname: "Open bugs"\nquery:\n  status: [todo]\n  type: [bug]\n---\n';

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "views");

describe("saved view files on disk", () => {
	it("makes no folder until the first view, then creates it, lists and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listViewFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect(existsSync(folder(root))).toBe(false);
		expect(await store.createViewFile(root, NAME, FILE)).toStrictEqual({
			kind: "created",
			revision: revisionOf(new TextEncoder().encode(CREATED)),
		});
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		expect(await store.createViewFile(root, NAME, FILE)).toStrictEqual({ kind: "exists" });
		writeFileSync(join(folder(root), `.${NAME}.swp`), "x");
		expect(await store.listViewFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		expect(await store.readViewFile(root, NAME)).toMatchObject({
			kind: "read",
			source: { ok: true, data: { id: "view-1", query: { status: ["todo"], type: ["bug"] } } },
		});
		expect(await store.readViewFile(root, "../project.md")).toMatchObject({
			kind: "unreadable",
		});
	});

	it("doesn't follow a symbolic link", async () => {
		const root = project();
		mkdirSync(folder(root));
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), NAME));
		expect(await createFileContentStore().readViewFile(root, NAME)).toMatchObject({
			kind: "unreadable",
			message: expect.stringContaining("symbolic link"),
		});
	});

	it("replaces the whole query in place, keeping the rest of the bytes, only at the revision read", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createViewFile(root, NAME, FILE);
		const revision = revisionOf(readFileSync(join(folder(root), NAME)));
		const written = await store.editViewFields(root, NAME, {
			fields: [{ key: "query", value: { status: ["todo", "review"] }, whole: true }],
			expectedRevision: revision,
		});
		const after = CREATED.replace(
			"  status: [todo]\n  type: [bug]\n",
			"  status: [todo, review]\n",
		);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(after);
		expect(written).toMatchObject({ kind: "written", edited: ["query"] });
		expect(
			await store.editViewFields(root, NAME, {
				fields: [{ key: "name", value: "Again" }],
				expectedRevision: revision,
			}),
		).toMatchObject({ kind: "stale" });
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(after);
	});

	it("removes the file only at the revision read, and says when it is gone", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createViewFile(root, NAME, FILE);
		writeFileSync(join(folder(root), "view-2-kept.md"), CREATED);
		const revision = revisionOf(readFileSync(join(folder(root), NAME)));
		expect(await store.removeViewFile(root, NAME, "sha256:0")).toStrictEqual({
			kind: "stale",
			currentRevision: revision,
		});
		expect(existsSync(join(folder(root), NAME))).toBe(true);
		// Changed in an editor since it was read: left as it is.
		writeFileSync(join(folder(root), NAME), `${CREATED}\nA note.\n`);
		expect(await store.removeViewFile(root, NAME, revision)).toMatchObject({ kind: "stale" });
		writeFileSync(join(folder(root), NAME), CREATED);
		expect(await store.removeViewFile(root, NAME, revision)).toStrictEqual({ kind: "removed" });
		expect(existsSync(join(folder(root), NAME))).toBe(false);
		expect(existsSync(join(folder(root), "view-2-kept.md"))).toBe(true);
		expect(await store.removeViewFile(root, NAME, revision)).toStrictEqual({ kind: "missing" });
		await expect(store.removeViewFile(root, "../project.md", revision)).rejects.toMatchObject({
			error: { code: "io.failure" },
		});
		expect(existsSync(join(root, ".shipfr", "project.md"))).toBe(true);
	});
});
