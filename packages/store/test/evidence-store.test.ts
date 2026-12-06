import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewIssueFile, WritePlan } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0026, SHIP-329.3: evidence files in .shipfr/evidence/, one per record, never replaced.

const NAME = "ATL-1-ev1.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "id", value: "ATL-1-ev1", quote: true },
		{
			key: "criteria",
			value: [{ id: "AC-1", text_sha256: `sha256:${"a".repeat(64)}` }],
			quote: true,
		},
		{ key: "plan_revision", value: null, quote: true },
		{ key: "outcome", value: "passed" },
	],
	body: "14 passed.\n",
};
const CREATED = `---\nschema_version: 1\nid: "ATL-1-ev1"\ncriteria:\n  - id: "AC-1"\n    text_sha256: "sha256:${"a".repeat(64)}"\nplan_revision: null\noutcome: passed\n---\n14 passed.\n`;

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "evidence");

describe("evidence files on disk", () => {
	it("creates the folder and the file, journaled first, lists, stamps and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		const plans: WritePlan[] = [];
		const created = await store.createEvidenceFile(root, NAME, FILE, {
			begin: async (plan) => {
				plans.push(plan);
			},
		});
		expect(created.kind).toBe("created");
		expect(plans).toMatchObject([{ file: NAME }]);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		expect(await store.listEvidenceFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		const stamps = await store.stampEvidenceFiles(root);
		expect(stamps.kind === "read" ? stamps.files.map((f) => f.name) : stamps).toStrictEqual([NAME]);
		const read = await store.readEvidenceFile(root, NAME);
		expect(read.kind === "read" && read.source.ok ? read.source.data.criteria : read).toStrictEqual(
			[{ id: "AC-1", text_sha256: `sha256:${"a".repeat(64)}` }],
		);
		expect(
			await store.createEvidenceFile(root, NAME, { fields: FILE.fields, body: "Theirs.\n" }),
		).toStrictEqual({ kind: "exists" });
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});

	it("lists a missing folder as empty, refuses a name that isn't an evidence file's, and doesn't follow a link", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listEvidenceFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect((await store.readEvidenceFile(root, "../issues/x.md")).kind).toBe("unreadable");
		expect((await store.readEvidenceFile(root, ".hidden.md")).kind).toBe("unreadable");
		expect((await store.readEvidenceFile(root, NAME)).kind).toBe("missing");
		mkdirSync(folder(root));
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), NAME));
		expect(await store.readEvidenceFile(root, NAME)).toMatchObject({
			kind: "unreadable",
			message: expect.stringContaining("symbolic link"),
		});
	});

	it("settles a killed write by removing its temporary files, keeping the record", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createEvidenceFile(root, NAME, FILE);
		const temp = `.${NAME}.123.0000abcd.tmp`;
		writeFileSync(join(folder(root), temp), "partial");
		await store.settleEvidenceWrite(root, { file: NAME, temps: [temp] }, "back");
		expect(existsSync(join(folder(root), temp))).toBe(false);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		// A temporary file is never listed as a record.
		writeFileSync(join(folder(root), temp), "partial");
		expect(await store.listEvidenceFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
	});
});
