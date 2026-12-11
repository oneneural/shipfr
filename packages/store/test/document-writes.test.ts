import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { WritePlan } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// ADR 0017: the store creates and edits documents inside their mount, never through a link out of it, never over an
// existing file, and settles a write that stopped mid-way.

const encoder = new TextEncoder();

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, "docs"), { recursive: true });
	writeFileSync(join(root, "docs", "guide.md"), "---\ntitle: Guide\n---\nOld body.\n");
	return root;
}

function journal(plans: WritePlan[]) {
	return { begin: async (plan: WritePlan) => void plans.push(plan) };
}

const read = (path: string): string => readFileSync(path, "utf8");

describe("createDocument", () => {
	it("creates the missing folders, the mount's own included, and journals the plan first", async () => {
		const root = project();
		const store = createFileContentStore();
		const plans: WritePlan[] = [];
		const created = await store.createDocument(
			root,
			{ mount: "decisions", path: "decisions/2026/decision-1-x.md" },
			{
				fields: [
					{ key: "id", value: "decision-1" },
					{ key: "title", value: "X", quote: true },
				],
				body: "\nWhy.\n",
			},
			journal(plans),
		);
		const text = '---\nid: decision-1\ntitle: "X"\n---\n\nWhy.\n';
		expect(created).toStrictEqual({ kind: "created", revision: revisionOf(encoder.encode(text)) });
		expect(read(join(root, "decisions", "2026", "decision-1-x.md"))).toBe(text);
		expect(plans.map((p) => [p.file, p.temps.length])).toStrictEqual([
			["decisions/2026/decision-1-x.md", 2],
		]);
		// No temporary file is left behind.
		expect(readdirSync(join(root, "decisions", "2026"))).toStrictEqual(["decision-1-x.md"]);
	});

	it("writes a plain document's text as given, and never over anything", async () => {
		const root = project();
		const store = createFileContentStore();
		const target = { mount: "docs", path: "docs/guide.md" };
		expect(await store.createDocument(root, target, { fields: null, body: "New\n" })).toStrictEqual(
			{
				kind: "exists",
			},
		);
		expect(read(join(root, "docs", "guide.md"))).toBe("---\ntitle: Guide\n---\nOld body.\n");
		symlinkSync(join(root, "nowhere.md"), join(root, "docs", "dangling.md"));
		expect(
			(
				await store.createDocument(
					root,
					{ mount: "docs", path: "docs/dangling.md" },
					{ fields: null, body: "x" },
				)
			).kind,
		).toBe("exists");
		expect(existsSync(join(root, "nowhere.md"))).toBe(false);
	});

	it("refuses a folder that leads out of its mount or the root through a link, and makes nothing", async () => {
		const root = project();
		const outside = tempFolder();
		symlinkSync(outside, join(root, "docs", "away"));
		mkdirSync(join(root, "shared"));
		symlinkSync(join(root, "shared"), join(root, "docs", "sideways"));
		symlinkSync(outside, join(root, "linked-mount"));
		const store = createFileContentStore();
		const body = { fields: null, body: "x\n" };
		expect(
			await store.createDocument(root, { mount: "docs", path: "docs/away/new/a.md" }, body),
		).toStrictEqual({
			kind: "refused",
			reason: "outside_mount",
		});
		expect(
			await store.createDocument(root, { mount: "docs", path: "docs/sideways/a.md" }, body),
		).toStrictEqual({
			kind: "refused",
			reason: "outside_mount",
		});
		expect(
			await store.createDocument(root, { mount: "linked-mount", path: "linked-mount/a.md" }, body),
		).toStrictEqual({ kind: "refused", reason: "outside_root" });
		writeFileSync(join(root, "docs", "file"), "x");
		expect(
			await store.createDocument(root, { mount: "docs", path: "docs/file/a.md" }, body),
		).toStrictEqual({
			kind: "refused",
			reason: "not_folder",
		});
		expect(readdirSync(outside)).toStrictEqual([]);
		expect(readdirSync(join(root, "shared"))).toStrictEqual([]);
	});

	it("follows a link to a folder that stays inside the mount", async () => {
		const root = project();
		mkdirSync(join(root, "docs", "real"));
		symlinkSync(join(root, "docs", "real"), join(root, "docs", "alias"));
		const store = createFileContentStore();
		const created = await store.createDocument(
			root,
			{ mount: "docs", path: "docs/alias/a.md" },
			{ fields: null, body: "A\n" },
		);
		expect(created.kind).toBe("created");
		expect(read(join(root, "docs", "real", "a.md"))).toBe("A\n");
	});
});

describe("editDocument", () => {
	it("replaces the body and keeps the frontmatter and the file's mode", async () => {
		const root = project();
		const store = createFileContentStore();
		const path = join(root, "docs", "guide.md");
		const before = revisionOf(readFileSync(path));
		const plans: WritePlan[] = [];
		const written = await store.editDocument(
			root,
			{ mount: "docs", path: "docs/guide.md" },
			{
				fields: [{ key: "status", value: "draft" }],
				body: "New body.\n",
				expectedRevision: before,
			},
			journal(plans),
		);
		expect(written.kind).toBe("written");
		expect(read(path)).toBe("---\ntitle: Guide\nstatus: draft\n---\nNew body.\n");
		expect(plans[0]?.file).toBe("docs/guide.md");
		expect(readdirSync(join(root, "docs"))).toStrictEqual(["guide.md"]);
	});

	it("is stale when the bytes changed, and writes nothing", async () => {
		const root = project();
		const store = createFileContentStore();
		const path = join(root, "docs", "guide.md");
		const stale = await store.editDocument(
			root,
			{ mount: "docs", path: "docs/guide.md" },
			{ fields: [], body: "Mine.\n", expectedRevision: `sha256:${"0".repeat(64)}` },
		);
		expect(stale).toStrictEqual({ kind: "stale", currentRevision: revisionOf(readFileSync(path)) });
		expect(read(path)).toContain("Old body.");
	});

	it("writes a whole source as given, keeping the BOM and CRLF, through a journaled temporary file (SHIP-305.5)", async () => {
		const root = project();
		const path = join(root, "docs", "guide.md");
		writeFileSync(path, "\uFEFF---\r\ntitle: Guide\r\n---\r\nOld body.\r\n");
		const store = createFileContentStore();
		const plans: WritePlan[] = [];
		const written = await store.editDocument(
			root,
			{ mount: "docs", path: "docs/guide.md" },
			{
				fields: [],
				source: "---\ntitle: Guide, fixed\n---\nOld body.\nNew line.\n",
				expectedRevision: revisionOf(readFileSync(path)),
			},
			journal(plans),
		);
		const expected = "\uFEFF---\r\ntitle: Guide, fixed\r\n---\r\nOld body.\r\nNew line.\r\n";
		expect(written).toStrictEqual({
			kind: "written",
			revision: revisionOf(encoder.encode(expected)),
		});
		expect(read(path)).toBe(expected);
		expect(plans).toHaveLength(1);
		expect(plans[0]?.newRevision).toBe(revisionOf(encoder.encode(expected)));
		expect(readdirSync(join(root, "docs"))).toStrictEqual(["guide.md"]);
	});

	it("is missing when the file was removed before a source write, and creates nothing", async () => {
		const root = project();
		const path = join(root, "docs", "guide.md");
		const revision = revisionOf(readFileSync(path));
		const store = createFileContentStore();
		rmSync(path);
		expect(
			await store.editDocument(
				root,
				{ mount: "docs", path: "docs/guide.md" },
				{ fields: [], source: "Mine.\n", expectedRevision: revision },
			),
		).toStrictEqual({ kind: "missing" });
		expect(existsSync(path)).toBe(false);
	});

	it("never writes through a link: a document link and a folder out of the mount", async () => {
		const root = project();
		const outside = tempFolder();
		writeFileSync(join(outside, "secret.md"), "secret\n");
		symlinkSync(outside, join(root, "docs", "away"));
		symlinkSync(join(root, "docs", "guide.md"), join(root, "docs", "alias.md"));
		const store = createFileContentStore();
		const revision = revisionOf(encoder.encode("secret\n"));
		expect(
			await store.editDocument(
				root,
				{ mount: "docs", path: "docs/away/secret.md" },
				{ fields: [], body: "x\n", expectedRevision: revision },
			),
		).toStrictEqual({ kind: "missing" });
		await expect(
			store.editDocument(
				root,
				{ mount: "docs", path: "docs/alias.md" },
				{
					fields: [],
					body: "x\n",
					expectedRevision: revisionOf(readFileSync(join(root, "docs", "guide.md"))),
				},
			),
		).rejects.toThrow(/symbolic link/);
		expect(read(join(outside, "secret.md"))).toBe("secret\n");
		expect(lstatSync(join(root, "docs", "alias.md")).isSymbolicLink()).toBe(true);
	});
});

describe("removeDocument", () => {
	it("removes a document that still has the revision read, and only that", async () => {
		const root = project();
		const store = createFileContentStore();
		const path = join(root, "docs", "guide.md");
		const revision = revisionOf(readFileSync(path));
		const stale = await store.removeDocument(
			root,
			{ mount: "docs", path: "docs/guide.md" },
			`sha256:${"0".repeat(64)}`,
		);
		expect(stale).toStrictEqual({ kind: "stale", currentRevision: revision });
		expect(existsSync(path)).toBe(true);
		expect(
			await store.removeDocument(root, { mount: "docs", path: "docs/guide.md" }, revision),
		).toStrictEqual({ kind: "removed" });
		expect(existsSync(path)).toBe(false);
		expect(readdirSync(join(root, "docs"))).toStrictEqual([]);
		expect(
			await store.removeDocument(root, { mount: "docs", path: "docs/guide.md" }, revision),
		).toStrictEqual({ kind: "missing" });
	});

	it("never removes through a link: a document link, or a folder out of the mount", async () => {
		const root = project();
		const outside = tempFolder();
		writeFileSync(join(outside, "secret.md"), "secret\n");
		symlinkSync(outside, join(root, "docs", "away"));
		symlinkSync(join(root, "docs", "guide.md"), join(root, "docs", "alias.md"));
		const store = createFileContentStore();
		expect(
			await store.removeDocument(
				root,
				{ mount: "docs", path: "docs/away/secret.md" },
				revisionOf(encoder.encode("secret\n")),
			),
		).toStrictEqual({ kind: "missing" });
		await expect(
			store.removeDocument(
				root,
				{ mount: "docs", path: "docs/alias.md" },
				revisionOf(readFileSync(join(root, "docs", "guide.md"))),
			),
		).rejects.toThrow(/symbolic link/);
		expect(read(join(outside, "secret.md"))).toBe("secret\n");
		expect(lstatSync(join(root, "docs", "alias.md")).isSymbolicLink()).toBe(true);
		expect(existsSync(join(root, "docs", "guide.md"))).toBe(true);
	});
});

describe("moving a document in its folder (a case-only rename's steps, ADR 0027)", () => {
	it("moves a document that still has the revision read to a free name, never over anything", async () => {
		const root = project();
		const store = createFileContentStore();
		const path = join(root, "docs", "guide.md");
		const bytes = readFileSync(path);
		const revision = revisionOf(bytes);
		const target = { mount: "docs", path: "docs/guide.md" };
		expect(
			await store.moveDocument(root, target, "docs/.guide.md.rename-0", `sha256:${"0".repeat(64)}`),
		).toStrictEqual({
			kind: "stale",
			currentRevision: revision,
		});
		writeFileSync(join(root, "docs", "taken.md"), "taken\n");
		expect(await store.moveDocument(root, target, "docs/taken.md", revision)).toStrictEqual({
			kind: "exists",
		});
		expect(read(join(root, "docs", "taken.md"))).toBe("taken\n");
		await expect(store.moveDocument(root, target, "elsewhere/guide.md", revision)).rejects.toThrow(
			/same folder/,
		);
		expect(readFileSync(path)).toStrictEqual(bytes);

		expect(
			await store.moveDocument(root, target, "docs/.guide.md.rename-0", revision),
		).toStrictEqual({
			kind: "moved",
		});
		expect(readdirSync(join(root, "docs")).sort()).toStrictEqual([
			".guide.md.rename-0",
			"taken.md",
		]);
		expect(readFileSync(join(root, "docs", ".guide.md.rename-0"))).toStrictEqual(bytes);
		expect(await store.moveDocument(root, target, "docs/other.md", revision)).toStrictEqual({
			kind: "missing",
		});
	});

	it("tells two names of one file from two files, and gives the name its folder lists", async () => {
		const root = project();
		const store = createFileContentStore();
		writeFileSync(join(root, "docs", "other.md"), "# Other\n");
		const guide = await store.documentIdentity(root, "docs/guide.md");
		expect(guide).toMatchObject({ listed: "guide.md" });
		expect(await store.documentIdentity(root, "docs/guide.md")).toStrictEqual(guide);
		expect((await store.documentIdentity(root, "docs/other.md"))?.id).not.toBe(guide?.id);
		expect(await store.documentIdentity(root, "docs/missing.md")).toBeNull();
		expect(await store.documentIdentity(root, "nowhere/missing.md")).toBeNull();
	});
});

describe("settling a document write", () => {
	it("reads the revision by path and removes only the write's own temporary files", async () => {
		const root = project();
		const store = createFileContentStore();
		const temp = `.guide.md.${process.pid}.0000000a.tmp`;
		writeFileSync(join(root, "docs", temp), "half");
		writeFileSync(join(root, "docs", ".other.tmp"), "keep");
		expect(await store.documentRevision(root, "docs/guide.md")).toStrictEqual({
			kind: "read",
			revision: revisionOf(readFileSync(join(root, "docs", "guide.md"))),
		});
		expect(await store.documentRevision(root, "docs/none.md")).toStrictEqual({ kind: "missing" });
		await store.settleDocumentWrite(
			root,
			{ file: "docs/guide.md", temps: [temp, "../escape"] },
			"back",
		);
		expect(readdirSync(join(root, "docs")).sort()).toStrictEqual([".other.tmp", "guide.md"]);
	});
});
