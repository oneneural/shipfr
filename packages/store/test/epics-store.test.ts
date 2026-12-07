import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewIssueFile, WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0031: epic files in .shipfr/epics/, written as milestone files are.

const NAME = "epic-1-sign-in.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-0000000000e1", quote: true },
		{ key: "id", value: "epic-1", quote: true },
		{ key: "title", value: "Sign in", quote: true },
		{ key: "status", value: "open" },
	],
	body: "\nWhat it delivers.\n",
};
const CREATED =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000e1"\nid: "epic-1"\ntitle: "Sign in"\nstatus: open\n---\n\nWhat it delivers.\n';

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "epics");

describe("epic files on disk", () => {
	it("makes no folder until the first epic, then creates the folder and the file, lists and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listEpicFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect(existsSync(folder(root))).toBe(false);
		const plans: WritePlan[] = [];
		expect(
			await store.createEpicFile(root, NAME, FILE, {
				begin: async (plan) => {
					plans.push(plan);
				},
			}),
		).toStrictEqual({ kind: "created", revision: revisionOf(new TextEncoder().encode(CREATED)) });
		expect(plans).toMatchObject([
			{ file: NAME, edited: ["schema_version", "uid", "id", "title", "status"] },
		]);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		expect(await store.createEpicFile(root, NAME, FILE)).toStrictEqual({ kind: "exists" });
		writeFileSync(join(folder(root), `.${NAME}.swp`), "x");
		writeFileSync(join(folder(root), "notes.txt"), "x");
		expect(await store.listEpicFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		expect(await store.readEpicFile(root, NAME)).toMatchObject({
			kind: "read",
			source: { ok: true, data: { id: "epic-1" }, body: "\nWhat it delivers.\n" },
		});
		expect(await store.readEpicFile(root, "epic-2.md")).toStrictEqual({ kind: "missing" });
		expect(await store.readEpicFile(root, "../project.md")).toMatchObject({
			kind: "unreadable",
		});
	});

	it("doesn't follow a symbolic link", async () => {
		const root = project();
		mkdirSync(folder(root));
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), NAME));
		expect(await createFileContentStore().readEpicFile(root, NAME)).toMatchObject({
			kind: "unreadable",
			message: expect.stringContaining("symbolic link"),
		});
	});

	it("splices a value into the bytes it read, journaled first, and only at the revision read", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createEpicFile(root, NAME, FILE);
		const revision = revisionOf(readFileSync(join(folder(root), NAME)));
		const plans: WritePlan[] = [];
		const written = await store.editEpicFields(
			root,
			NAME,
			{ fields: [{ key: "status", value: "done" }], expectedRevision: revision },
			{
				begin: async (plan) => {
					plans.push(plan);
				},
			},
		);
		const after = CREATED.replace("status: open", "status: done");
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(after);
		expect(written).toMatchObject({
			kind: "written",
			revision: revisionOf(new TextEncoder().encode(after)),
			edited: ["status"],
		});
		expect(plans).toMatchObject([{ file: NAME, edited: ["status"] }]);
		expect(
			await store.editEpicFields(root, NAME, {
				fields: [{ key: "status", value: "open" }],
				expectedRevision: revision,
			}),
		).toMatchObject({ kind: "stale" });
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(after);
		expect(
			await store.editEpicFields(root, "epic-9.md", {
				fields: [{ key: "status", value: "open" }],
				expectedRevision: revision,
			}),
		).toStrictEqual({ kind: "missing" });
	});

	it("settles an interrupted write by removing its temporary files", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createEpicFile(root, NAME, FILE);
		const temp = `.${NAME}.123.0000abcd.tmp`;
		writeFileSync(join(folder(root), temp), "partial");
		await store.settleEpicWrite(root, { file: NAME, temps: [temp] }, "back");
		expect(existsSync(join(folder(root), temp))).toBe(false);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});
});
