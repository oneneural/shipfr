import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { PortFailure } from "@shipfr/core";
import { describe, expect, it } from "vitest";
import { spawns } from "../../../test/timeouts.ts";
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
		symlinkSync(join(parent, "nowhere"), join(parent, "dangling"));
		expect(await writer.open(join(parent, "dangling"))).toEqual({ kind: "exists" });
		expect(await writer.locate(join(parent, ".", "new"))).toBe(join(parent, "new"));
		await expect(writer.locate(join(parent, "missing", "new"))).rejects.toBeInstanceOf(PortFailure);
	});

	it("makes nothing at the target until it commits; of two exports to one target, the second gets exists", async () => {
		const parent = tempFolder();
		const target = join(parent, "site");
		const writer = createSiteFolderWriter();
		const first = await opened(target, writer);
		const second = await opened(target, writer);
		await first.add("index.html", encoder.encode("first"));
		await second.add("index.html", encoder.encode("second"));
		expect(readdirSync(parent).filter((name) => !name.startsWith("."))).toEqual([]);
		expect(await first.commit(AT)).toEqual({ kind: "written" });
		expect(await second.commit(AT)).toEqual({ kind: "exists" });
		expect(readdirSync(parent)).toEqual(["site"]);
		expect(readFileSync(join(target, "index.html"), "utf8")).toBe("first");
	});

	it(
		"removes what a killed export left beside the target, and never one whose process still runs",
		spawns,
		async () => {
			const parent = tempFolder();
			const dead = spawnSync(process.execPath, ["-e", ""]).pid;
			const stale = join(parent, `.site.${dead}.0badf00d.tmp`);
			const running = join(parent, `.site.${process.pid}.0badf00d.tmp`);
			const other = join(parent, `.other.${dead}.0badf00d.tmp`);
			for (const folder of [stale, running, other])
				mkdirSync(join(folder, "issues"), { recursive: true });
			const sink = await opened(join(parent, "site"));
			await sink.abort();
			expect(readdirSync(parent).sort()).toEqual(
				[`.other.${dead}.0badf00d.tmp`, `.site.${process.pid}.0badf00d.tmp`].sort(),
			);
		},
	);

	it("removes its hidden folder on SIGINT and SIGTERM", async () => {
		for (const signal of ["SIGINT", "SIGTERM"] as const) {
			const parent = tempFolder();
			const sink = await opened(join(parent, "site"));
			await sink.add("index.html", encoder.encode("x"));
			expect(readdirSync(parent)).toHaveLength(1);
			// What the writer's handler does, without ending the test's process: run it, then catch its re-raise.
			const raised: string[] = [];
			const kill = process.kill;
			process.kill = ((pid: number, sig?: string | number) => {
				if (pid === process.pid) raised.push(String(sig));
				else kill(pid, sig);
				return true;
			}) as typeof process.kill;
			try {
				process.emit(signal, signal);
			} finally {
				process.kill = kill;
			}
			expect(raised).toEqual([signal]);
			expect(readdirSync(parent)).toEqual([]);
			expect(process.listenerCount(signal)).toBe(0);
		}
	});

	it("never replaces what appeared at the target while it wrote, and removes its own folder", async () => {
		const parent = tempFolder();
		const target = join(parent, "site");
		const sink = await opened(target);
		await sink.add("index.html", encoder.encode("mine"));
		mkdirSync(target);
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
