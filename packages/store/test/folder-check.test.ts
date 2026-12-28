import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { removeFolder } from "../../../test/temp.ts";
import { createFolderCheck } from "../src/folder-check.ts";

// SHIP-418: whether a folder is on the disk now, never waiting for a disk that doesn't answer, and never holding more
// than two of Node's file threads.

const silent = (): Promise<null> => new Promise(() => undefined);

describe("a folder on the disk now", () => {
	it("is its real path, gone when nothing or a file is there, and unknown when it can't be read", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "shipfr-folder-check-")));
		onTestFinished(() => removeFolder(root));
		mkdirSync(join(root, "code"));
		writeFileSync(join(root, "file"), "");
		const check = createFolderCheck({ timeoutMs: 60_000 });
		expect(await check(root, "code")).toStrictEqual({ state: "there", path: join(root, "code") });
		expect(await check(root, "missing")).toStrictEqual({ state: "gone" });
		expect(await check(root, "file")).toStrictEqual({ state: "gone" });
		expect(await check(root, "file/below")).toStrictEqual({ state: "gone" });
		if (process.platform !== "win32") {
			symlinkSync(join(root, "code"), join(root, "link"));
			expect(await check(root, "link")).toStrictEqual({ state: "there", path: join(root, "code") });
		}
		const refused = createFolderCheck({
			real: () => Promise.reject(Object.assign(new Error("no"), { code: "EACCES" })),
		});
		const at = join(root, "x");
		expect(await refused(root, "x")).toStrictEqual({
			state: "unknown",
			why: `${at} can't be read (EACCES)`,
		});
	});

	it("answers unknown for a disk that doesn't, asks it once, and holds two calls at most", async () => {
		const asked: string[] = [];
		const check = createFolderCheck({
			timeoutMs: 1,
			real: (path) => {
				asked.push(path);
				return silent();
			},
		});
		const folders = ["/a", "/a", "/b", "/c", "/d"];
		const answers = await Promise.all(folders.map((folder) => check(folder, ".")));
		const silence = (folder: string) => ({
			state: "unknown",
			why: `${resolve(folder)} didn't answer within 1 ms`,
		});
		expect(answers).toStrictEqual(folders.map(silence));
		expect(await check("/a", ".")).toStrictEqual(silence("/a"));
		expect(asked).toHaveLength(2);
	});

	it("goes on with the ones in line as calls end", async () => {
		const ends: (() => void)[] = [];
		const check = createFolderCheck({
			timeoutMs: 60_000,
			real: (path) => new Promise((give) => ends.push(() => give(path))),
		});
		const answers = Promise.all(["/a", "/b", "/c", "/d"].map((folder) => check(folder, ".")));
		for (let done = 0; done < 4; done++) {
			await Promise.resolve();
			while (ends[done] === undefined) await new Promise((go) => setImmediate(go));
			expect(ends.length - done).toBeLessThanOrEqual(2);
			ends[done]?.();
		}
		expect((await answers).every(({ state }) => state === "there")).toBe(true);
	});
});
