import { execFileSync } from "node:child_process";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { expectPrivate, NO_MODE_TO_LOOSEN } from "../../../test/private.ts";
import { skipped } from "../../../test/skips.ts";
import { BROWSER_KEY_FILE, createBrowserKey, nodeFolderGuard } from "../src/index.ts";

// ADR 0033: browser.key, the key the web app seals its private cookies with. Made once, 0600; a file that can't be
// used is never repaired or replaced.

const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function dataFolder(): { root: string; data: string; path: string } {
	const root = mkdtempSync(join(tmpdir(), "shipfr-browser-key-"));
	folders.push(root);
	const data = join(root, "data");
	return { root, data, path: join(data, BROWSER_KEY_FILE) };
}

const uid = process.getuid?.();
const NO_FIFO = process.platform === "win32" ? "Windows has no FIFOs (mkfifo)" : undefined;
const WRITES_ANYWHERE =
	uid === 0
		? "root reads and writes in any folder"
		: process.platform === "win32"
			? "Windows has no POSIX modes to take a folder's rights away (chmod)"
			: undefined;

describe("browser.key", () => {
	it("is made with the first read, 32 bytes at 0600, and read the same after", async () => {
		const { data, path } = dataFolder();
		const first = await createBrowserKey(data, { ownerUid: uid ?? 0 }).read();
		if (!first.ok) throw new Error(first.error.message);
		expect(Buffer.from(first.value.key, "base64url")).toHaveLength(32);
		expect(readFileSync(path)).toStrictEqual(Buffer.from(first.value.key, "base64url"));
		await expectPrivate(path, 0o600, nodeFolderGuard.read);
		await expectPrivate(data, 0o700, nodeFolderGuard.read);
		expect(await createBrowserKey(data).read()).toStrictEqual(first);
		// No temporary file is left.
		expect(readdirSync(data)).toStrictEqual([BROWSER_KEY_FILE]);
	});

	it("ends with one key when several readers make it at once", async () => {
		const { data } = dataFolder();
		const keys = await Promise.all(Array.from({ length: 8 }, () => createBrowserKey(data).read()));
		const values = new Set(keys.map((key) => (key.ok ? key.value.key : key.error.code)));
		expect(values.size).toBe(1);
		expect(keys[0]?.ok).toBe(true);
	});

	it.skipIf(NO_MODE_TO_LOOSEN !== undefined)(
		skipped("sets a looser mode back to 0600 once it knows the file is a key", NO_MODE_TO_LOOSEN),
		async () => {
			const { data, path } = dataFolder();
			mkdirSync(data);
			writeFileSync(path, Buffer.alloc(32, 1), { mode: 0o644 });
			chmodSync(path, 0o644);
			const read = await createBrowserKey(data).read();
			expect(read).toMatchObject({
				ok: true,
				value: { key: Buffer.alloc(32, 1).toString("base64url") },
			});
			expect(lstatSync(path).mode & 0o777).toBe(0o600);
		},
	);

	it.each([
		["not_a_file", (path: string) => mkdirSync(path)],
		["wrong_size", (path: string) => writeFileSync(path, Buffer.alloc(31), { mode: 0o600 })],
		[
			"not_a_file",
			(path: string) => {
				writeFileSync(`${path}.real`, Buffer.alloc(32), { mode: 0o600 });
				symlinkSync(`${path}.real`, path);
			},
		],
	] as const)("refuses a file that is %s, and leaves it as it was", async (reason, make) => {
		const { data, path } = dataFolder();
		mkdirSync(data);
		make(path);
		const before = readdirSync(data).sort();
		const read = await createBrowserKey(data).read();
		expect(read).toMatchObject({
			ok: false,
			error: { code: "store.browser_key_invalid", details: { path, reason } },
		});
		if (!read.ok) expect(read.error.hint).toContain(`Remove ${path}`);
		expect(readdirSync(data).sort()).toStrictEqual(before);
	});

	it("never follows a link: the file it points to keeps its mode", async () => {
		const { data, path } = dataFolder();
		mkdirSync(data);
		writeFileSync(`${path}.real`, Buffer.alloc(32, 5), { mode: 0o644 });
		chmodSync(`${path}.real`, 0o644);
		// Windows reads 0644 back as 0666: what counts is that the mode is the one it had.
		const before = lstatSync(`${path}.real`).mode;
		symlinkSync(`${path}.real`, path);
		const read = await createBrowserKey(data).read();
		expect(read).toMatchObject({ ok: false, error: { details: { reason: "not_a_file" } } });
		expect(lstatSync(`${path}.real`).mode).toBe(before);
	});

	it("refuses a link by looking at it first, where the open would follow it (Windows has no O_NOFOLLOW)", async () => {
		for (const target of ["file", "folder"] as const) {
			const { data, path } = dataFolder();
			mkdirSync(data);
			const real = join(data, `real-${target}`);
			if (target === "file") writeFileSync(real, Buffer.alloc(32, 6), { mode: 0o600 });
			else mkdirSync(real);
			symlinkSync(real, path, target === "file" ? "file" : "dir");
			const read = await createBrowserKey(data, { noFollow: false }).read();
			expect(read).toMatchObject({ ok: false, error: { details: { path, reason: "not_a_file" } } });
			expect(lstatSync(path).isSymbolicLink()).toBe(true);
		}
	});

	it.skipIf(NO_FIFO !== undefined)(
		skipped("refuses a FIFO at once, without waiting on it", NO_FIFO),
		async () => {
			const { data, path } = dataFolder();
			mkdirSync(data);
			execFileSync("mkfifo", ["-m", "600", path]);
			const read = await createBrowserKey(data).read();
			expect(read).toMatchObject({ ok: false, error: { details: { reason: "not_a_file" } } });
			expect(lstatSync(path).isFIFO()).toBe(true);
		},
	);

	it("refuses a key another user owns", async () => {
		const { data, path } = dataFolder();
		mkdirSync(data);
		writeFileSync(path, Buffer.alloc(32, 3), { mode: 0o600 });
		const read = await createBrowserKey(data, { ownerUid: (uid ?? 0) + 1 }).read();
		expect(read).toMatchObject({
			ok: false,
			error: { code: "store.browser_key_invalid", details: { reason: "not_owned" } },
		});
		expect(readFileSync(path)).toStrictEqual(Buffer.alloc(32, 3));
	});

	it.skipIf(WRITES_ANYWHERE !== undefined)(
		skipped("refuses a data folder it can't read or write in", WRITES_ANYWHERE),
		async () => {
			const { root, data } = dataFolder();
			mkdirSync(data);
			chmodSync(data, 0o500);
			const read = await createBrowserKey(data).read();
			chmodSync(data, 0o700);
			expect(read).toMatchObject({
				ok: false,
				error: { code: "store.browser_key_invalid", details: { reason: "unreadable" } },
			});
			expect(readdirSync(root)).toStrictEqual(["data"]);
		},
	);
});
