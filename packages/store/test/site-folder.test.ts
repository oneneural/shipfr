import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PortFailure } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { createSiteFolderWriter } from "../src/index.ts";
import { tempFolder } from "./temp.ts";

// SHIP-357.8, ADR 0034: the static site's folder is written beside its target and renamed into place, every file with
// the one time it is given; it never replaces anything, and a failure leaves nothing.

const encoder = new TextEncoder();
const AT = "2026-12-01T10:00:00.000Z";

async function opened(target: string, writer = createSiteFolderWriter()) {
	const open = await writer.open(target);
	if (open.kind !== "opened") throw new Error("not opened");
	return open.sink;
}

describe("the site folder writer", () => {
	it("writes the files into place with the given time, and leaves nothing else", async () => {
		const parent = tempFolder();
		const target = join(parent, "atlas-site");
		const sink = await opened(target);
		await sink.add("index.html", encoder.encode("<p>index</p>"));
		await sink.add("issues/ATL-1.html", encoder.encode("<p>one</p>"));
		await sink.add("assets/docs/flow.png", new Uint8Array([1, 2, 3]));
		expect(await sink.commit(AT)).toEqual({ kind: "written" });
		expect(readdirSync(parent)).toEqual(["atlas-site"]);
		expect(readFileSync(join(target, "issues", "ATL-1.html"), "utf8")).toBe("<p>one</p>");
		for (const path of ["", "index.html", "issues", "issues/ATL-1.html", "assets/docs/flow.png"]) {
			expect(statSync(join(target, path)).mtime.toISOString()).toBe(AT);
		}
	});

	it("answers exists for anything at the target, and locates it by its parent's real path", async () => {
		const parent = tempFolder();
		const writer = createSiteFolderWriter();
		mkdirSync(join(parent, "folder"));
		writeFileSync(join(parent, "file"), "x");
		expect(await writer.open(join(parent, "folder"))).toEqual({ kind: "exists" });
		expect(await writer.open(join(parent, "file"))).toEqual({ kind: "exists" });
		expect(await writer.locate(join(parent, ".", "new"))).toBe(join(parent, "new"));
		await expect(writer.locate(join(parent, "missing", "new"))).rejects.toBeInstanceOf(PortFailure);
	});

	it("refuses a second export to the same target while the first writes", async () => {
		const parent = tempFolder();
		const target = join(parent, "site");
		const writer = createSiteFolderWriter();
		const first = await opened(target, writer);
		expect(await writer.open(target)).toEqual({ kind: "exists" });
		await first.abort();
		expect(readdirSync(parent)).toEqual([]);
	});

	it("never replaces what appeared at the target while it wrote, and removes its own folder", async () => {
		const parent = tempFolder();
		const target = join(parent, "site");
		const sink = await opened(target);
		await sink.add("index.html", encoder.encode("mine"));
		writeFileSync(join(target, "theirs.txt"), "theirs");
		expect(await sink.commit(AT)).toEqual({ kind: "exists" });
		expect(readdirSync(parent)).toEqual(["site"]);
		expect(readdirSync(target)).toEqual(["theirs.txt"]);
	});

	it("removes everything when the rename fails, and when aborted", async () => {
		const parent = tempFolder();
		const failing = createSiteFolderWriter({
			rename: async () => {
				throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
			},
		});
		const sink = await opened(join(parent, "site"), failing);
		await sink.add("index.html", encoder.encode("x"));
		await expect(sink.commit(AT)).rejects.toMatchObject({ error: { code: "io.failure" } });
		expect(readdirSync(parent)).toEqual([]);

		const aborted = await opened(join(parent, "other"));
		await aborted.add("a/b.html", encoder.encode("x"));
		await aborted.abort();
		expect(readdirSync(parent)).toEqual([]);
	});

	it("refuses a path that leaves the site", async () => {
		const parent = tempFolder();
		const sink = await opened(join(parent, "site"));
		await expect(sink.add("../out.html", encoder.encode("x"))).rejects.toBeInstanceOf(PortFailure);
		await sink.abort();
		expect(readdirSync(parent)).toEqual([]);
	});
});
