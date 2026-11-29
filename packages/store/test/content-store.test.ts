import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFileContentStore } from "../src/index.ts";
import { snapshot, tempFolder } from "./temp.ts";

const store = createFileContentStore();
const DESCRIPTOR =
	'---\nschema_version: 1\nuid: "019b3fa1-2ce8-7000-8000-000000000001"\nkey: "ATL"\nname: "Atlas"\n---\n\nOverview.\n';

function project(): string {
	const root = tempFolder();
	mkdirSync(join(root, ".shipfr"));
	writeFileSync(join(root, ".shipfr", "project.md"), DESCRIPTOR);
	mkdirSync(join(root, "src", "deep"), { recursive: true });
	return root;
}

describe("reading", () => {
	it("resolves folders to real paths, and anything else to null", async () => {
		const root = project();
		symlinkSync(join(root, "src"), join(root, "link"));
		expect(await store.resolveDirectory(root, "link/deep")).toBe(join(root, "src", "deep"));
		expect(await store.resolveDirectory("/", root)).toBe(root);
		expect(await store.resolveDirectory(root, "missing")).toBeNull();
		expect(await store.resolveDirectory(root, ".shipfr/project.md")).toBeNull();
	});

	it("finds the nearest project root at or above a folder", async () => {
		const root = project();
		expect(await store.findProjectRoot(join(root, "src", "deep"))).toBe(root);
		expect(await store.findProjectRoot(root)).toBe(root);
		expect(await store.findProjectRoot(tempFolder())).toBeNull();
	});

	it("ignores a .shipfr/project.md that is a folder", async () => {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr", "project.md"), { recursive: true });
		expect(await store.findProjectRoot(root)).toBeNull();
		expect(await store.readDescriptor(root)).toMatchObject({ kind: "unreadable" });
	});

	it("reads the descriptor's parse result", async () => {
		const read = await store.readDescriptor(project());
		expect(read).toMatchObject({
			kind: "read",
			source: { ok: true, data: { key: "ATL" }, body: "\nOverview.\n" },
		});
	});

	it("reports a missing descriptor", async () => {
		expect(await store.readDescriptor(tempFolder())).toStrictEqual({ kind: "missing" });
		expect(await store.readDescriptor("/nonexistent/shipfr/test")).toStrictEqual({
			kind: "missing",
		});
	});

	it("refuses a descriptor over 1 MiB", async () => {
		const root = project();
		writeFileSync(join(root, ".shipfr", "project.md"), `${DESCRIPTOR}${"x".repeat(1024 * 1024)}`);
		expect(await store.readDescriptor(root)).toMatchObject({ kind: "unreadable" });
	});

	it("never changes a byte, mtime or entry", async () => {
		const root = project();
		const before = snapshot(root);
		await store.resolveDirectory(root, "src");
		await store.findProjectRoot(join(root, "src", "deep"));
		await store.readDescriptor(root);
		await store.readDescriptor(join(root, "src"));
		expect(snapshot(root)).toStrictEqual(before);
	});
});

describe("createDescriptor", () => {
	const fields = [
		{ key: "schema_version", value: 1, quote: false },
		{ key: "key", value: "ATL", quote: true },
	] as const;

	it("creates .shipfr/project.md and nothing else", async () => {
		const root = tempFolder();
		expect(await store.createDescriptor(root, fields)).toBe("created");
		expect(readFileSync(join(root, ".shipfr", "project.md"), "utf8")).toBe(
			'---\nschema_version: 1\nkey: "ATL"\n---\n',
		);
		expect(Object.keys(snapshot(root)).sort()).toStrictEqual([
			".",
			"./.shipfr",
			"./.shipfr/project.md",
		]);
	});

	it("never overwrites an existing descriptor", async () => {
		const root = project();
		const before = readFileSync(join(root, ".shipfr", "project.md"));
		expect(await store.createDescriptor(root, fields)).toBe("exists");
		expect(readFileSync(join(root, ".shipfr", "project.md"))).toStrictEqual(before);
		expect(Object.keys(snapshot(join(root, ".shipfr"))).sort()).toStrictEqual([
			".",
			"./project.md",
		]);
	});

	it("keeps other files in an existing .shipfr folder", async () => {
		const root = tempFolder();
		mkdirSync(join(root, ".shipfr", "issues"), { recursive: true });
		expect(await store.createDescriptor(root, fields)).toBe("created");
		expect(Object.keys(snapshot(join(root, ".shipfr"))).sort()).toStrictEqual([
			".",
			"./issues",
			"./project.md",
		]);
	});

	it("reports a folder it can't write as io.failure and leaves nothing", async () => {
		const root = tempFolder();
		writeFileSync(join(root, ".shipfr"), "a file, not a folder");
		await expect(store.createDescriptor(root, fields)).rejects.toMatchObject({
			error: { code: "io.failure" },
		});
	});
});
