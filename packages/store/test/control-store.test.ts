import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewIssueFile, WritePlan } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0030: controls and their acknowledgements in .shipfr/controls/, one file each, never replaced.

const NAME = "ATL-1-e1-c1.md";
const ACK = "ATL-1-e1-c1-ack.md";
const FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "id", value: "ATL-1-e1-c1", quote: true },
		{ key: "kind", value: "cancel" },
		{ key: "via", value: "cli", quote: true },
	],
	body: "Port clash.\n",
};
const CREATED = `---\nschema_version: 1\nid: "ATL-1-e1-c1"\nkind: cancel\nvia: "cli"\n---\nPort clash.\n`;

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), "---\nschema_version: 1\n---\n");
	return root;
}

const folder = (root: string): string => join(root, ".shipfr", "controls");

describe("control files on disk", () => {
	it("creates the folder and the file, journaled first, lists and reads it, and never replaces one", async () => {
		const root = project();
		const store = createFileContentStore();
		const plans: WritePlan[] = [];
		const created = await store.createControlFile(root, NAME, FILE, {
			begin: async (plan) => {
				plans.push(plan);
			},
		});
		expect(created.kind).toBe("created");
		expect(plans).toMatchObject([{ file: NAME }]);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
		expect(await store.listControlFiles(root)).toStrictEqual({ kind: "read", names: [NAME] });
		// Stamped for the reconciler, as request files are.
		const stamps = await store.stampControlFiles(root);
		expect(stamps.kind === "read" ? stamps.files.map((f) => f.name) : stamps).toStrictEqual([NAME]);
		const read = await store.readControlFile(root, NAME);
		expect(read.kind === "read" && read.source.ok ? read.source.data.kind : read).toBe("cancel");
		expect(
			await store.createControlFile(root, NAME, { fields: FILE.fields, body: "Theirs.\n" }),
		).toStrictEqual({ kind: "exists" });
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});

	it("lets only the first acknowledgement take its fixed name", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createControlFile(root, NAME, FILE);
		const first: NewIssueFile = { fields: [{ key: "outcome", value: "accepted" }], body: "" };
		const second: NewIssueFile = {
			fields: [{ key: "outcome", value: "refused" }],
			body: "Busy.\n",
		};
		const results = await Promise.all([
			store.createControlFile(root, ACK, first),
			store.createControlFile(root, ACK, second),
		]);
		expect(results.map((r) => r.kind).sort()).toStrictEqual(["created", "exists"]);
		const names = await store.listControlFiles(root);
		expect(names.kind === "read" ? [...names.names].sort() : names).toStrictEqual([ACK, NAME]);
	});

	it("lists a missing folder as empty, refuses a name that isn't a control file's, and doesn't follow a link", async () => {
		const root = project();
		const store = createFileContentStore();
		expect(await store.listControlFiles(root)).toStrictEqual({ kind: "read", names: [] });
		expect((await store.readControlFile(root, "../issues/x.md")).kind).toBe("unreadable");
		expect((await store.readControlFile(root, ".hidden.md")).kind).toBe("unreadable");
		expect((await store.readControlFile(root, NAME)).kind).toBe("missing");
		mkdirSync(folder(root));
		writeFileSync(join(root, "elsewhere.md"), CREATED);
		symlinkSync(join(root, "elsewhere.md"), join(folder(root), NAME));
		expect(await store.readControlFile(root, NAME)).toMatchObject({
			kind: "unreadable",
			message: expect.stringContaining("symbolic link"),
		});
	});

	it("settles a write killed before the hard link by removing its temporary file, leaving no control", async () => {
		const root = project();
		const store = createFileContentStore();
		mkdirSync(folder(root));
		const temp = `.${NAME}.123.0000abcd.tmp`;
		writeFileSync(join(folder(root), temp), CREATED);
		expect(await store.listControlFiles(root)).toStrictEqual({ kind: "read", names: [] });
		await store.settleControlWrite(root, { file: NAME, temps: [temp] }, "back");
		expect(existsSync(join(folder(root), temp))).toBe(false);
		expect(existsSync(join(folder(root), NAME))).toBe(false);
	});

	it("settles a write killed after the hard link by keeping the control and removing its temporary file", async () => {
		const root = project();
		const store = createFileContentStore();
		await store.createControlFile(root, NAME, FILE);
		const temp = `.${NAME}.123.0000abcd.tmp`;
		writeFileSync(join(folder(root), temp), CREATED);
		await store.settleControlWrite(root, { file: NAME, temps: [temp] }, "forward");
		expect(existsSync(join(folder(root), temp))).toBe(false);
		expect(readFileSync(join(folder(root), NAME), "utf8")).toBe(CREATED);
	});
});
