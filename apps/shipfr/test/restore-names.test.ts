import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BackupRestored } from "@shipfr/contracts";
import { createZipWriter, openZipFile } from "@shipfr/store";
import { describe, expect, it } from "vitest";
import { skipped } from "../../../test/skips.ts";
import { main } from "../src/compose.ts";
import { failed, machine, type Run, success } from "./harness.ts";
import { listFile } from "./restore-craft.ts";

// SHIP-498: a restore never writes a file under a name its system can't hold. NTFS reads the text after a colon as a
// stream of another file, so `Plan 1:2.md` was written into an empty `Plan 1` and the restore said it worked. The dry
// run and the restore refuse alike, before anything is written, and name every such file.
// The names are put into a backup by the zip writer, since Windows can't hold the files to back up. On Linux and macOS
// the same runs with the store's restore told it is on Windows; on Windows (the platform suite) it is.

type M = ReturnType<typeof machine>;

/** Each name Windows can't hold, and what the refusal says of it. */
const NOT_HELD = {
	"docs/Plan 1:2.md": ":",
	"docs/aux.md": "device",
	"docs/end ./n.md": "dot",
	"docs/why?.md": "?",
} as const;

/** `shipfr <args>` in-process, with a restore that judges names as `platform` does. */
async function runAs(m: M, platform: NodeJS.Platform, args: readonly string[]): Promise<Run> {
	let stdout = "";
	let stderr = "";
	const code = await main({
		argv: args,
		cwd: m.home,
		env: { HOME: m.home, SHIPFR_HOME: m.data, NO_COLOR: "1", SHIPFR_ACTOR: "dana" },
		platform: process.platform,
		restorePlatform: platform,
		home: m.home,
		stdin: { isTTY: false, async *[Symbol.asyncIterator]() {} },
		stdout: { write: (text: string) => (stdout += text), isTTY: false },
		stderr: { write: (text: string) => (stderr += text), isTTY: false },
		clock: { now: () => new Date("2026-11-29T12:00:00.500Z") },
	});
	return { code, stdout, stderr };
}

/** A backup of the atlas fixture with a document at each of `paths` added. */
async function backupWith(paths: readonly string[]): Promise<string> {
	const m = machine();
	const root = m.project("atlas");
	expect((await m.run(["project", "add"], root)).code).toBe(0);
	const plain = join(m.home, "plain.zip");
	const made = await m.run(["backup", "create", "--output", plain], root);
	expect(made.code, made.stderr).toBe(0);
	const archive = await openZipFile(plain, { maxTopFolders: 2, collisions: "list" });
	const entries = new Map<string, Uint8Array | null>();
	try {
		for (const entry of archive.entries)
			entries.set(
				entry.path,
				entry.kind === "folder" ? null : await archive.read(entry, entry.size),
			);
	} finally {
		await archive.close();
	}
	for (const path of paths) listFile(entries, path, "document", Buffer.from(`# ${path}\n`));
	const out = join(m.home, "b.zip");
	const opened = await createZipWriter().open(out, { private: true });
	if (opened.kind !== "opened") throw new Error(`${out} exists`);
	for (const [path, bytes] of entries)
		await opened.sink.add({ path, bytes, modifiedAt: "2026-11-29T12:00:00Z" });
	expect((await opened.sink.commit()).kind).toBe("written");
	return out;
}

/** The dry run and the restore of `zip`, which must refuse alike and leave `home` as it was. */
async function refusedAlike(zip: string, platform: NodeJS.Platform) {
	const m = machine();
	const before = readdirSync(m.home);
	const args = ["backup", "restore", zip, "--into", join(m.home, "new"), "--json"];
	const dry = failed(await runAs(m, platform, [...args, "--dry-run"])).error;
	const real = failed(await runAs(m, platform, args)).error;
	expect(real).toStrictEqual(dry);
	expect(readdirSync(m.home)).toStrictEqual(before);
	expect((m.registry() as { projects?: unknown[] } | null)?.projects ?? []).toStrictEqual([]);
	return real;
}

describe("a restore and the names its system can't hold", () => {
	it("on Windows, refuses a colon, a device's name, a dot at the end and a question mark, naming each", async () => {
		const zip = await backupWith(["docs/fine.md", ...Object.keys(NOT_HELD)]);
		const error = await refusedAlike(zip, "win32");
		expect(error).toMatchObject({
			code: "restore.invalid_backup",
			details: {
				reason: "name_not_held",
				problem: "windows_name",
				paths: ["docs/Plan 1:2.md", "docs/aux.md", "docs/end ./", "docs/why?.md"],
			},
		});
		for (const [path, says] of Object.entries(NOT_HELD)) {
			expect(error.message).toContain(path.replace(/n\.md$/, ""));
			expect(error.message).toContain(says);
		}
		expect(error.message).not.toContain("fine.md");
	});

	it("restores the others on Windows, and all of them elsewhere", async () => {
		const m = machine();
		const into = join(m.home, "new");
		const fine = await backupWith(["docs/fine.md"]);
		success<BackupRestored>(
			await runAs(m, "win32", ["backup", "restore", fine, "--into", into, "--json"]),
		);
		expect(readFileSync(join(into, "docs/fine.md"), "utf8")).toBe("# docs/fine.md\n");
	});

	const elsewhere =
		process.platform === "win32" ? "Windows can't hold a file by these names" : undefined;
	it.skipIf(elsewhere !== undefined)(
		skipped("restores each such name on a system that holds it", elsewhere),
		async () => {
			const m = machine();
			const into = join(m.home, "new");
			const zip = await backupWith(Object.keys(NOT_HELD));
			success<BackupRestored>(
				await runAs(m, process.platform, ["backup", "restore", zip, "--into", into, "--json"]),
			);
			for (const path of Object.keys(NOT_HELD))
				expect(readFileSync(join(into, path), "utf8")).toBe(`# ${path}\n`);
		},
	);

	it("on Windows, refuses a target folder it can't hold, with --into to give another", async () => {
		const m = machine();
		const zip = await backupWith([]);
		for (const more of [["--dry-run"], []]) {
			const args = ["backup", "restore", zip, "--into", join(m.home, "aux"), "--json", ...more];
			const { error } = failed(await runAs(m, "win32", args));
			expect(error).toMatchObject({
				code: "invalid_input",
				hint: expect.stringContaining("--into"),
				details: { problem: "windows_name" },
			});
		}
		expect(existsSync(join(m.home, "aux", ".shipfr"))).toBe(false);
	});

	it.skipIf(process.platform !== "linux")(
		skipped(
			"on macOS, the dry run says it can't tell whether the disk holds two forms of one name, and the restore finds out",
			process.platform === "linux" ? undefined : "it needs a disk that holds both, as Linux's do",
		),
		async () => {
			const m = machine();
			const zip = await backupWith(["docs/caf\u00e9.md", "docs/cafe\u0301.md"]);
			const args = ["backup", "restore", zip, "--into", join(m.home, "new"), "--json"];
			const dry = success(await runAs(m, "darwin", [...args, "--dry-run"]));
			expect(dry.meta.warnings).toMatchObject([
				{ code: "backup.name_collision", message: expect.stringContaining("dry run can't tell") },
			]);
			success(await runAs(m, "darwin", args));
			expect(readdirSync(join(m.home, "new", "docs"))).toHaveLength(2);
		},
	);

	/** Whether this machine's temporary folder tells `A` and `a` apart: Windows and macOS usually don't. */
	const folds = (): boolean => {
		const m = machine();
		mkdirSync(join(m.home, "Probe"));
		return existsSync(join(m.home, "probe"));
	};

	it("refuses two names that differ only in case where the disk can't tell them apart, in the dry run too", async () => {
		const zip = await backupWith(["docs/Guide.md", "docs/guide.md"]);
		if (folds()) {
			const error = await refusedAlike(zip, process.platform);
			expect(error).toMatchObject({
				code: "restore.invalid_backup",
				details: { reason: "name_collision", problem: "case" },
			});
			expect(error.message).toContain("docs/Guide.md");
			expect(error.message).toContain("docs/guide.md");
			return;
		}
		const m = machine();
		const into = join(m.home, "new");
		success(await runAs(m, process.platform, ["backup", "restore", zip, "--into", into, "--json"]));
		expect(readdirSync(join(into, "docs"))).toEqual(
			expect.arrayContaining(["Guide.md", "guide.md"]),
		);
	});
});
