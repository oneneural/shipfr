import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewIssueFile, WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0031: release files in .shipfr/releases/, written as epic files are, a ship's lists one entry per line.

const NAME = "release-1-0-12-0.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-0000000000f1", quote: true },
		{ key: "id", value: "release-1", quote: true },
		{ key: "version", value: "0.12.0", quote: true },
		{ key: "status", value: "planned" },
	],
	body: "",
};
const CREATED =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-0000000000f1"\nid: "release-1"\nversion: "0.12.0"\nstatus: planned\n---\n';
const COMMIT = "9f2c4e1d0a7b3c5e8f6a1b2c3d4e5f6a7b8c9d0e";
const ISSUE = "019b3fa1-2ce8-7000-8000-000000000042";

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "releases");

describe("release files on disk", () => {
	it("makes no folder until the first release, then creates it, lists and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listReleaseFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect(existsSync(folder(root))).toBe(false);
		expect(await store.createReleaseFile(root, NAME, FILE)).toStrictEqual({
			kind: "created",
			revision: revisionOf(new TextEncoder().encode(CREATED)),
		});
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		expect(await store.createReleaseFile(root, NAME, FILE)).toStrictEqual({ kind: "exists" });
		writeFileSync(join(folder(root), `.${NAME}.swp`), "x");
		expect(await store.listReleaseFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		expect(await store.readReleaseFile(root, NAME)).toMatchObject({
			kind: "read",
			source: { ok: true, data: { id: "release-1", version: "0.12.0" } },
		});
		expect(await store.readReleaseFile(root, "../project.md")).toMatchObject({
			kind: "unreadable",
		});
	});

	it("doesn't follow a symbolic link", async () => {
		const root = project();
		mkdirSync(folder(root));
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), NAME));
		expect(await createFileContentStore().readReleaseFile(root, NAME)).toMatchObject({
			kind: "unreadable",
			message: expect.stringContaining("symbolic link"),
		});
	});

	it("writes a ship in one splice, its source and shipped list one entry per line, only at the revision read", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createReleaseFile(root, NAME, FILE);
		const revision = revisionOf(readFileSync(join(folder(root), NAME)));
		const plans: WritePlan[] = [];
		const written = await store.editReleaseFields(
			root,
			NAME,
			{
				fields: [
					{ key: "status", value: "released" },
					{ key: "released_at", value: "2026-12-19T16:20:00Z", quote: true },
					{ key: "source", value: { repository: "app", commit: COMMIT }, block: true },
					{ key: "shipped", value: [ISSUE], block: true },
				],
				expectedRevision: revision,
			},
			{
				begin: async (plan) => {
					plans.push(plan);
				},
			},
		);
		const after = CREATED.replace("status: planned", "status: released").replace("---\n", "");
		const expected = `---\n${after.slice(0, -4)}released_at: "2026-12-19T16:20:00Z"\nsource:\n  repository: app\n  commit: ${COMMIT}\nshipped:\n  - ${ISSUE}\n---\n`;
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(expected);
		expect(written).toMatchObject({
			kind: "written",
			edited: ["status", "released_at", "source", "shipped"],
		});
		expect(plans).toHaveLength(1);
		const parsed = await store.readReleaseFile(root, NAME);
		expect(parsed).toMatchObject({
			kind: "read",
			source: { data: { source: { repository: "app", commit: COMMIT }, shipped: [ISSUE] } },
		});
		expect(
			await store.editReleaseFields(root, NAME, {
				fields: [{ key: "status", value: "planned" }],
				expectedRevision: revision,
			}),
		).toMatchObject({ kind: "stale" });
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(expected);
	});

	it("settles an interrupted write by removing its temporary files", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createReleaseFile(root, NAME, FILE);
		const temp = `.${NAME}.123.0000abcd.tmp`;
		writeFileSync(join(folder(root), temp), "partial");
		await store.settleReleaseWrite(root, { file: NAME, temps: [temp] }, "back");
		expect(existsSync(join(folder(root), temp))).toBe(false);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});
});
