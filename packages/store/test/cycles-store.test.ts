import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewIssueFile, WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0031: cycle files in .shipfr/cycles/, written as epic files are.

const NAME = "cycle-1-launch.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-0000000000c1", quote: true },
		{ key: "id", value: "cycle-1", quote: true },
		{ key: "title", value: "Launch", quote: true },
		{ key: "starts", value: "2026-11-23", quote: true },
		{ key: "ends", value: "2026-12-06", quote: true },
	],
	body: "",
};
const CREATED =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000c1"\nid: "cycle-1"\ntitle: "Launch"\nstarts: "2026-11-23"\nends: "2026-12-06"\n---\n';

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "cycles");

describe("cycle files on disk", () => {
	it("makes no folder until the first cycle, then creates the folder and the file, lists and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listCycleFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect(existsSync(folder(root))).toBe(false);
		const plans: WritePlan[] = [];
		expect(
			await store.createCycleFile(root, NAME, FILE, {
				begin: async (plan) => {
					plans.push(plan);
				},
			}),
		).toStrictEqual({ kind: "created", revision: revisionOf(new TextEncoder().encode(CREATED)) });
		expect(plans).toMatchObject([
			{ file: NAME, edited: ["schema_version", "uid", "id", "title", "starts", "ends"] },
		]);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		expect(await store.createCycleFile(root, NAME, FILE)).toStrictEqual({ kind: "exists" });
		writeFileSync(join(folder(root), `.${NAME}.swp`), "x");
		writeFileSync(join(folder(root), "notes.txt"), "x");
		expect(await store.listCycleFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		expect(await store.readCycleFile(root, NAME)).toMatchObject({
			kind: "read",
			source: { ok: true, data: { id: "cycle-1" }, body: "" },
		});
		expect(await store.readCycleFile(root, "cycle-2.md")).toStrictEqual({ kind: "missing" });
		expect(await store.readCycleFile(root, "../project.md")).toMatchObject({
			kind: "unreadable",
		});
	});

	it("doesn't follow a symbolic link", async () => {
		const root = project();
		mkdirSync(folder(root));
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), NAME));
		expect(await createFileContentStore().readCycleFile(root, NAME)).toMatchObject({
			kind: "unreadable",
			message: expect.stringContaining("symbolic link"),
		});
	});

	it("splices a value into the bytes it read, journaled first, and only at the revision read", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createCycleFile(root, NAME, FILE);
		const revision = revisionOf(readFileSync(join(folder(root), NAME)));
		const plans: WritePlan[] = [];
		const written = await store.editCycleFields(
			root,
			NAME,
			{ fields: [{ key: "ends", value: "2026-12-13", quote: true }], expectedRevision: revision },
			{
				begin: async (plan) => {
					plans.push(plan);
				},
			},
		);
		const after = CREATED.replace('ends: "2026-12-06"', 'ends: "2026-12-13"');
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(after);
		expect(written).toMatchObject({
			kind: "written",
			revision: revisionOf(new TextEncoder().encode(after)),
			edited: ["ends"],
		});
		expect(plans).toMatchObject([{ file: NAME, edited: ["ends"] }]);
		expect(
			await store.editCycleFields(root, NAME, {
				fields: [{ key: "ends", value: "2026-12-06", quote: true }],
				expectedRevision: revision,
			}),
		).toMatchObject({ kind: "stale" });
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(after);
		expect(
			await store.editCycleFields(root, "cycle-9.md", {
				fields: [{ key: "ends", value: "2026-12-06", quote: true }],
				expectedRevision: revision,
			}),
		).toStrictEqual({ kind: "missing" });
	});

	it("settles an interrupted write by removing its temporary files", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createCycleFile(root, NAME, FILE);
		const temp = `.${NAME}.123.0000abcd.tmp`;
		writeFileSync(join(folder(root), temp), "partial");
		await store.settleCycleWrite(root, { file: NAME, temps: [temp] }, "back");
		expect(existsSync(join(folder(root), temp))).toBe(false);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});
});
