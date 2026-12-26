import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { link, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { NewIssueFile, RegistryEntry } from "@shipfr/core";
import { PortFailure } from "@shipfr/core";
import { revisionOf } from "@shipfr/markdown";
import { describe, expect, it } from "vitest";
import { holdFile, NO_HELD_FILES } from "../../../test/held-file.ts";
import { skipped } from "../../../test/skips.ts";
import { spawns } from "../../../test/timeouts.ts";
import {
	createFileContentStore,
	createFileRegistry,
	createRestoreFolders,
	type FileOps,
	fileOpsFor,
	HELD_FILE_BOUND_MS,
	retryHeldFiles,
} from "../src/index.ts";
import { fakeClock, refusal } from "./held.ts";
import { snapshot, tempFolder } from "./temp.ts";

// ADR 0036, call 8 (SHIP-364.4): on Windows a rename, link or unlink over a file another program holds open without
// delete sharing is refused (EPERM, EACCES or EBUSY). The store tries again up to a bound, then fails with io.failure and
// a hint, the old file byte for byte and no temporary file. Here a fake refusal and a fake clock show it on every system;
// the tests named "a held file on Windows" hold the file in a real PowerShell child and run only there.

const HINT =
	"Another program may have the file open (an editor, a sync tool or a virus scanner), or the file is read-only or this user may not change it. Close it in that program, or check its permissions, then try again.";

/**
 * The real calls, except that a rename or link onto `target`, or an unlink of it, is refused with `code` while
 * `state.held`, as Windows refuses one while another program holds the file.
 */
function heldAt(target: string, code = "EBUSY"): { ops: FileOps; state: { held: boolean } } {
	const state = { held: true };
	const refused = (path: string): void => {
		if (state.held && path === target) throw refusal(code);
	};
	return {
		state,
		ops: {
			open,
			rename: async (from, to) => {
				refused(to);
				refused(from);
				await rename(from, to);
			},
			link: async (from, to) => {
				refused(to);
				await link(from, to);
			},
			unlink: async (path) => {
				refused(path);
				await unlink(path);
			},
		},
	};
}

async function failureOf(run: Promise<unknown>): Promise<PortFailure> {
	try {
		await run;
	} catch (error) {
		if (error instanceof PortFailure) return error;
		throw error;
	}
	throw new Error("expected a PortFailure");
}

describe("the held-file retry", () => {
	it("tries a refused rename again with growing waits until it goes through", async () => {
		const clock = fakeClock();
		let tries = 0;
		const ops = retryHeldFiles(
			{
				open,
				link,
				unlink,
				rename: async () => {
					tries += 1;
					if (tries <= 3) throw refusal(["EPERM", "EACCES", "EBUSY"][tries - 1] ?? "EBUSY");
				},
			},
			clock,
		);
		await ops.rename("a", "b");
		expect(tries).toBe(4);
		expect(clock.waits).toStrictEqual([10, 20, 40]);
	});

	it("gives up at the bound with the last error's code, saying how long it tried", async () => {
		const clock = fakeClock();
		const refused: unknown[] = [];
		const ops = retryHeldFiles(
			{
				open,
				link,
				rename,
				unlink: async () => {
					throw refusal("EPERM");
				},
			},
			{ ...clock, onRetry: (error) => refused.push(error) },
		);
		const error = await ops.unlink("a").then(
			() => null,
			(caught: unknown) => caught,
		);
		expect(error).toMatchObject({
			name: "HeldFileError",
			code: "EPERM",
			waitedMs: HELD_FILE_BOUND_MS,
			message: "EPERM: operation refused, rename (still refused after 1000 ms)",
		});
		expect(clock.waits).toStrictEqual([10, 20, 40, 80, 160, 250, 250, 190]);
		expect(clock.waits.reduce((sum, ms) => sum + ms, 0)).toBe(HELD_FILE_BOUND_MS);
		expect(refused).toHaveLength(clock.waits.length);
	});

	it.each(["ENOSPC", "EEXIST", "ENOENT", "EXDEV"])("fails at once on %s", async (code) => {
		const clock = fakeClock();
		const ops = retryHeldFiles(
			{
				open,
				unlink,
				rename,
				link: async () => {
					throw refusal(code);
				},
			},
			clock,
		);
		await expect(ops.link("a", "b")).rejects.toMatchObject({ code });
		expect(clock.waits).toStrictEqual([]);
	});

	it("is Windows' only: elsewhere a refused rename fails at once", async () => {
		const folder = tempFolder();
		const missing = join(folder, "missing");
		// ENOENT is never retried, so this shows only that each system's calls work; which retry is the next test's.
		for (const os of ["linux", "darwin", "win32"] as const) {
			await expect(fileOpsFor(os).rename(missing, join(folder, "b"))).rejects.toMatchObject({
				code: "ENOENT",
			});
		}
		const target = join(folder, "held.md");
		writeFileSync(target, "old\n");
		const temp = join(folder, ".held.md.tmp");
		writeFileSync(temp, "new\n");
		const held = heldAt(target);
		const clock = fakeClock();
		await expect(fileOpsFor("linux", {}, held.ops).rename(temp, target)).rejects.toMatchObject({
			code: "EBUSY",
		});
		await expect(fileOpsFor("win32", clock, held.ops).rename(temp, target)).rejects.toMatchObject({
			name: "HeldFileError",
			code: "EBUSY",
		});
		expect(clock.waits.length).toBeGreaterThan(0);
		expect(readFileSync(target, "utf8")).toBe("old\n");
	});
});

const ISSUE = [
	"---",
	"schema_version: 1",
	'uid: "019b3fa1-2ce8-7000-8000-000000000042"',
	'id: "ATL-42"',
	'project_uid: "019b3fa1-2ce8-7000-8000-000000000001"',
	'title: "Add email sign-in"',
	"status: todo",
	'created_at: "2026-11-29T10:05:00Z"',
	"---",
	"",
	"Body.",
	"",
].join("\n");
const NAME = "ATL-42-add-email-sign-in.md";
const NEW_NAME = "ATL-43-pack-the-tent.md";
const NEW_FILE: NewIssueFile = {
	fields: [
		{ key: "schema_version", value: 1 },
		{ key: "uid", value: "019b3fa1-2ce8-7000-8000-000000000043", quote: true },
		{ key: "id", value: "ATL-43", quote: true },
		{ key: "project_uid", value: "019b3fa1-2ce8-7000-8000-000000000001", quote: true },
		{ key: "title", value: "Pack the tent", quote: true },
		{ key: "status", value: "todo" },
		{ key: "created_at", value: "2026-11-29T10:05:00Z", quote: true },
	],
	body: "Body.\n",
};

function project(): { root: string; issues: string; file: string; original: Buffer } {
	const root = tempFolder();
	const issues = join(root, ".shipfr", "issues");
	mkdirSync(issues, { recursive: true });
	const file = join(issues, NAME);
	writeFileSync(file, ISSUE);
	return { root, issues, file, original: readFileSync(file) };
}

const done = (original: Uint8Array) => ({
	fields: [{ key: "status" as const, value: "done" }],
	expectedRevision: revisionOf(original),
});

describe("an issue file another program holds", () => {
	it("fails an edit after the bound with io.failure and the hint, the old bytes and no temporary file", async () => {
		const { root, issues, file, original } = project();
		const held = heldAt(file);
		const store = createFileContentStore({ fileOps: retryHeldFiles(held.ops, fakeClock()) });
		const failure = await failureOf(store.editIssueFields(root, NAME, done(original)));
		expect(failure.error).toMatchObject({
			code: "io.failure",
			hint: HINT,
			details: { path: file, errno: "EBUSY" },
		});
		expect(failure.error.message).toMatch(/^Could not write .*still refused after 1000 ms\)$/);
		expect(readFileSync(file).equals(original)).toBe(true);
		expect(readdirSync(issues)).toStrictEqual([NAME]);
	});

	it("lands an edit once when the file is let go within the bound", async () => {
		const { root, issues, file, original } = project();
		const held = heldAt(file);
		let retries = 0;
		const ops = retryHeldFiles(held.ops, {
			...fakeClock(),
			onRetry: () => {
				retries += 1;
				if (retries === 2) held.state.held = false;
			},
		});
		const result = await createFileContentStore({ fileOps: ops }).editIssueFields(
			root,
			NAME,
			done(original),
		);
		expect(result.kind).toBe("written");
		expect(retries).toBe(2);
		expect(readFileSync(file, "utf8")).toBe(ISSUE.replace("status: todo", "status: done"));
		expect(readdirSync(issues)).toStrictEqual([NAME]);
	});

	it("tries a create's clean-up again for one bound in all, since the project lock is held meanwhile (SHIP-496)", async () => {
		const { root, issues } = project();
		const clock = fakeClock();
		// Every temporary file held: its removal refused, as by a scanner looking at a new file.
		const ops = retryHeldFiles(
			{
				open,
				rename,
				link,
				unlink: async (path) => {
					if (path.endsWith(".tmp")) throw refusal("EBUSY");
					await unlink(path);
				},
			},
			clock,
		);
		const result = await createFileContentStore({ fileOps: ops }).createIssueFile(
			root,
			NEW_NAME,
			NEW_FILE,
		);
		expect(result.kind).toBe("created");
		expect(clock.waits.reduce((sum, ms) => sum + ms, 0)).toBe(HELD_FILE_BOUND_MS);
		expect(readdirSync(issues).filter((name) => !name.startsWith("."))).toStrictEqual([
			NAME,
			NEW_NAME,
		]);
	});

	it("fails a create within one bound though its temporary files are held too", async () => {
		const { root } = project();
		const clock = fakeClock();
		const refuse = async (): Promise<void> => {
			throw refusal("EBUSY");
		};
		const ops = retryHeldFiles({ open, rename: refuse, link: refuse, unlink: refuse }, clock);
		const store = createFileContentStore({ fileOps: ops });
		await failureOf(store.createIssueFile(root, NEW_NAME, NEW_FILE));
		expect(clock.waits.reduce((sum, ms) => sum + ms, 0)).toBe(HELD_FILE_BOUND_MS);
	});

	it("fails a create whose name another program holds, leaving no file and no temporary file", async () => {
		const { root, issues } = project();
		const target = join(issues, NEW_NAME);
		const held = heldAt(target, "EPERM");
		const store = createFileContentStore({ fileOps: retryHeldFiles(held.ops, fakeClock()) });
		const failure = await failureOf(store.createIssueFile(root, NEW_NAME, NEW_FILE));
		expect(failure.error).toMatchObject({
			code: "io.failure",
			hint: HINT,
			details: { path: target, errno: "EPERM" },
		});
		expect(readdirSync(issues)).toStrictEqual([NAME]);
	});
});

describe("a hard link the file system refuses (FAT32, exFAT)", () => {
	it.each(["EISDIR", "ENOTSUP", "EPERM"])(
		"fails a create with %s at once, the hint to move the folder, and nothing left",
		async (code) => {
			const { root, issues } = project();
			const clock = fakeClock();
			const refusing: FileOps = {
				open,
				rename,
				unlink,
				link: async () => {
					throw Object.assign(new Error(`${code}: refused, link`), { code, syscall: "link" });
				},
			};
			const store = createFileContentStore({ fileOps: fileOpsFor("linux", clock, refusing) });
			const failure = await failureOf(store.createIssueFile(root, NEW_NAME, NEW_FILE));
			expect(failure.error).toMatchObject({
				code: "io.failure",
				hint: "This file system may not support hard links (FAT32 and exFAT don't). Keep the folder on one that does, such as NTFS, APFS or ext4.",
				details: { errno: code },
			});
			expect(clock.waits).toStrictEqual([]);
			expect(readdirSync(issues)).toStrictEqual([NAME]);
		},
	);
});

const ENTRY: RegistryEntry = {
	uid: "019b3fa1-2ce8-7000-8000-000000000001",
	path: "/dev/atlas",
	added_at: "2026-11-29T12:00:00Z",
};
const add = (entry: RegistryEntry) => () => ({ kind: "add", entry }) as const;
const move = (entry: RegistryEntry) => () => ({ kind: "move", entry }) as const;

describe("config.json held by another program", () => {
	it("fails a registry write after the bound, the old registry kept and no temporary file", async () => {
		const data = tempFolder();
		await createFileRegistry(data).update(add(ENTRY));
		const config = join(data, "config.json");
		const before = readFileSync(config);
		const held = heldAt(config);
		const registry = createFileRegistry(data, {
			fileOps: retryHeldFiles(held.ops, fakeClock()),
		});
		const failure = await failureOf(registry.update(move({ ...ENTRY, path: "/work/atlas" })));
		expect(failure.error).toMatchObject({ code: "io.failure", hint: HINT });
		expect(readFileSync(config).equals(before)).toBe(true);
		expect(Object.keys(snapshot(data)).sort()).toStrictEqual([".", "./config.json"]);
	});

	it("lands a registry write once when it is let go within the bound", async () => {
		const data = tempFolder();
		await createFileRegistry(data).update(add(ENTRY));
		const held = heldAt(join(data, "config.json"));
		const registry = createFileRegistry(data, {
			fileOps: retryHeldFiles(held.ops, {
				...fakeClock(),
				onRetry: () => {
					held.state.held = false;
				},
			}),
		});
		await registry.update(move({ ...ENTRY, path: "/work/atlas" }));
		expect((await createFileRegistry(data).read()).entries).toStrictEqual([
			{ ...ENTRY, path: "/work/atlas" },
		]);
		expect(Object.keys(snapshot(data)).sort()).toStrictEqual([".", "./config.json"]);
	});
});

const AT = "2026-11-29T12:00:00.000Z";

describe("a restore whose folder another program holds", () => {
	it("fails the commit after the bound with the hint, the target not made; let go, the commit lands", async () => {
		const home = tempFolder();
		const target = join(home, "atlas");
		const held = heldAt(target);
		const folders = createRestoreFolders(tempFolder(), {
			fileOps: retryHeldFiles(held.ops, fakeClock()),
		});
		const staging = await folders.stage(target);
		await staging.file(".shipfr/project.md", new TextEncoder().encode("# Atlas\n"), AT);
		const failure = await failureOf(staging.commit());
		expect(failure.error).toMatchObject({ code: "io.failure", hint: HINT });
		expect(existsSync(target)).toBe(false);
		held.state.held = false;
		expect(await staging.commit()).toBe("committed");
		expect(readFileSync(join(target, ".shipfr", "project.md"), "utf8")).toBe("# Atlas\n");
		expect(readdirSync(home)).toStrictEqual(["atlas"]);
	});
});

describe.skipIf(NO_HELD_FILES !== undefined)(
	skipped("a held file on Windows", NO_HELD_FILES),
	spawns,
	() => {
		it("fails an issue edit after the bound, old bytes kept, no temporary file; let go, it lands once", async ({
			task,
		}) => {
			const { root, issues, file, original } = project();
			const holder = await holdFile(file, "Read");
			const store = createFileContentStore();
			const started = Date.now();
			const failure = await failureOf(store.editIssueFields(root, NAME, done(original)));
			const waited = Date.now() - started;
			expect(failure.error).toMatchObject({ code: "io.failure", hint: HINT });
			expect(["EPERM", "EACCES", "EBUSY"]).toContain(failure.error.details?.errno);
			expect(waited).toBeGreaterThanOrEqual(HELD_FILE_BOUND_MS);
			// How long a held edit took to fail, in the run's report (vitest.json, this test's meta), for ADR 0036's bound.
			Object.assign(task.meta, {
				held_edit_ms: waited,
				held_edit_errno: failure.error.details?.errno,
			});
			expect(readFileSync(file).equals(original)).toBe(true);
			expect(readdirSync(issues)).toStrictEqual([NAME]);

			await holder.release();
			expect((await store.editIssueFields(root, NAME, done(original))).kind).toBe("written");
			expect(readFileSync(file, "utf8")).toBe(ISSUE.replace("status: todo", "status: done"));
			expect(readdirSync(issues)).toStrictEqual([NAME]);
		});

		it("lands an issue edit once when the holder lets go within the bound", async () => {
			const { root, issues, file, original } = project();
			const holder = await holdFile(file, "Read");
			let released: Promise<void> | undefined;
			const ops = fileOpsFor("win32", {
				// Long enough for PowerShell to close the file: the first refusal lets it go.
				boundMs: 30_000,
				onRetry: () => {
					released ??= holder.release();
				},
			});
			const result = await createFileContentStore({ fileOps: ops }).editIssueFields(
				root,
				NAME,
				done(original),
			);
			expect(result.kind).toBe("written");
			expect(released).toBeDefined();
			expect(readFileSync(file, "utf8")).toBe(ISSUE.replace("status: todo", "status: done"));
			expect(readdirSync(issues)).toStrictEqual([NAME]);
		});

		it("fails a registry write while config.json is held, the old registry kept and no temporary file", async () => {
			const data = tempFolder();
			await createFileRegistry(data).update(add(ENTRY));
			const config = join(data, "config.json");
			const before = readFileSync(config);
			const holder = await holdFile(config, "Read");
			const failure = await failureOf(
				createFileRegistry(data).update(move({ ...ENTRY, path: "/work/atlas" })),
			);
			expect(failure.error).toMatchObject({ code: "io.failure", hint: HINT });
			expect(readFileSync(config).equals(before)).toBe(true);
			expect(Object.keys(snapshot(data)).sort()).toStrictEqual([".", "./config.json"]);
			await holder.release();
			await createFileRegistry(data).update(move({ ...ENTRY, path: "/work/atlas" }));
			expect((await createFileRegistry(data).read()).entries).toStrictEqual([
				{ ...ENTRY, path: "/work/atlas" },
			]);
		});

		it("fails a restore's commit while a restored file is held, then commits once let go", async () => {
			const home = tempFolder();
			const target = join(home, "atlas");
			const folders = createRestoreFolders(tempFolder());
			const staging = await folders.stage(target);
			await staging.file(".shipfr/project.md", new TextEncoder().encode("# Atlas\n"), AT);
			const holder = await holdFile(join(staging.path, ".shipfr", "project.md"), "Read");
			const failure = await failureOf(staging.commit());
			expect(failure.error).toMatchObject({ code: "io.failure", hint: HINT });
			expect(existsSync(target)).toBe(false);
			await holder.release();
			expect(await staging.commit()).toBe("committed");
			expect(readFileSync(join(target, ".shipfr", "project.md"), "utf8")).toBe("# Atlas\n");
		});
	},
);
